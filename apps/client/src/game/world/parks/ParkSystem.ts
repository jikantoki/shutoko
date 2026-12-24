/**
 * 公園システム本体: タイルの遅延読み込み・構築・LOD・メモリ圧迫連携。
 *
 * - 起動時は manifest も読まない（初回表示後の遅延タスクで start()）
 * - 近傍タイルだけ取得し、構築は時間予算で分割（1フレームで固まらない）
 * - 高速移動・ジャンプでは不要リクエストを中断し、古い世代の結果を捨てる
 * - メモリ劣化段階に応じて保持タイル数・半径・細部を段階的に落とし、
 *   近距離の主要な樹木と公園の基本構造は最後まで残す
 * - データが無い場所・取得失敗時は従来の土地利用面へフォールバック
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { buildHedgeGeometries, buildTreeGeometries } from '../Trees.ts'
import { NearestRoadIndex } from '../nearestRoad.ts'
import type { Terrain } from '../Terrain.ts'
import { TileBuildContext, decodeLines, decodePaths, decodePoints, type ParkQuality } from './parkBuild.ts'
import { buildParkGround, buildParkPaths } from './parkGround.ts'
import { buildSportsField } from './parkSports.ts'
import { buildVegetation } from './parkVegetation.ts'
import { buildFurniture } from './parkFurniture.ts'
import {
  parkGlowMaterial, parkGrassMaterial, parkGroundMaterial, parkLeafMaterial,
  parkNetMaterial, parkSolidMaterial, updateParkUniforms,
} from './parkMaterials.ts'
import {
  PARK_KIND, decodePark,
  type DecodedPark, type ParkManifest, type ParkTileData,
} from './parkTypes.ts'

export interface ParkSystemOptions {
  /** data/parks のURL（末尾スラッシュなし） */
  baseUrl: string
  terrain: Terrain | null
  /** 車道距離の判定用（無ければ公園境界だけで判断） */
  net?: RoadNetwork | null
  quality: ParkQuality
}

interface TileState {
  key: string
  tx: number
  tz: number
  cx: number
  cz: number
  status: 'fetching' | 'queued' | 'built' | 'failed'
  data?: ParkTileData
  group?: THREE.Group
  parts?: {
    ground?: THREE.Object3D
    solid?: THREE.Object3D
    net?: THREE.Object3D
    glow?: THREE.Object3D
    grass?: THREE.Object3D
    hedges: THREE.Object3D[]
    trees: THREE.Object3D[]
  }
  abort?: AbortController
  retries: number
  retryAt: number
  lastDist: number
  triangles: number
  treeCount: number
  /** 構築フェーズ（0地面+運動場 1植生 2設備 3メッシュ化）。1フレームで全部やらない */
  buildStep?: number
  ctx?: TileBuildContext
  parks?: DecodedPark[]
}

const MEMORY_RADIUS_SCALE = [1, 0.92, 0.78, 0.62, 0.48]
const MEMORY_TILE_CAP = [30, 26, 19, 13, 9]

let treeGeos: THREE.BufferGeometry[] | null = null
let hedgeGeos: THREE.BufferGeometry[] | null = null
let grassGeo: THREE.BufferGeometry | null = null

function getTreeGeos(): THREE.BufferGeometry[] {
  treeGeos ??= buildTreeGeometries()
  return treeGeos
}
function getHedgeGeos(): THREE.BufferGeometry[] {
  hedgeGeos ??= buildHedgeGeometries()
  return hedgeGeos
}
/** 立体草のクロスカード（2枚交差、根元→先端の頂点色） */
function getGrassGeo(): THREE.BufferGeometry {
  if (grassGeo) return grassGeo
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const root: [number, number, number] = [0.10, 0.22, 0.08]
  const tip: [number, number, number] = [0.42, 0.62, 0.24]
  for (let card = 0; card < 2; card++) {
    const ang = card * Math.PI / 2
    const dx = Math.cos(ang) * 0.34
    const dz = Math.sin(ang) * 0.34
    const base = positions.length / 3
    const verts: [number, number, number, number, number][] = [
      [-dx, 0, -dz, 0, 0], [dx, 0, dz, 1, 0],
      [dx * 0.55, 0.45, dz * 0.55, 1, 1], [-dx * 0.55, 0.45, -dz * 0.55, 0, 1],
    ]
    for (const [x, y, z, u, v] of verts) {
      positions.push(x, y, z)
      normals.push(0, 1, 0)
      const c = v < 0.5 ? root : tip
      colors.push(c[0], c[1], c[2])
      uvs.push(u, v)
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  grassGeo = geo
  return geo
}

export class ParkSystem {
  readonly group = new THREE.Group()
  private manifest: ParkManifest | null = null
  private manifestState: 'idle' | 'loading' | 'ready' | 'failed' = 'idle'
  private tiles = new Map<string, TileState>()
  private buildQueue: TileState[] = []
  private generation = 0
  private memoryStage = 0
  private quality: ParkQuality
  private roadIndex: NearestRoadIndex | null = null
  private lastCx = NaN
  private lastCz = NaN
  private lastLodAt = 0
  private disposed = false
  /** 野球場の推定向き（検証・報告用） */
  readonly baseballLayouts: { id: string; confidence: number; method: string; baseDist: number }[] = []

  private opts: ParkSystemOptions
  constructor(opts: ParkSystemOptions) {
    this.opts = opts
    this.quality = { ...opts.quality }
    this.group.name = 'parks'
  }

  /** manifest の読み込み開始（初回表示後の遅延タスクから呼ぶ） */
  start(): void {
    if (this.manifestState !== 'idle' || this.disposed) return
    this.manifestState = 'loading'
    const gen = this.generation
    fetch(`${this.opts.baseUrl}/manifest.json`)
      .then((r) => (r.ok ? (r.json() as Promise<ParkManifest>) : null))
      .then((manifest) => {
        if (this.disposed || gen !== this.generation) return
        if (!manifest || !manifest.tiles) {
          this.manifestState = 'failed'
          return
        }
        this.manifest = manifest
        this.manifestState = 'ready'
      })
      .catch(() => {
        if (!this.disposed) this.manifestState = 'failed'
      })
  }

  /** 最終読み込みの残作業（manifest・取得中・構築待ち）。偽装しない実数 */
  get pendingWork(): number {
    if (this.manifestState === 'loading') return 1
    // manifest 完了後・初回 update 前は近傍タイルが未確定なので 1 と数える
    // （最終読み込みが公園の取得前に完了扱いになるのを防ぐ）
    if (this.manifestState === 'ready' && Number.isNaN(this.lastCx)) return 1
    let n = this.buildQueue.length
    for (const t of this.tiles.values()) if (t.status === 'fetching') n++
    return n
  }

  get stats(): { tiles: number; built: number; trees: number; triangles: number; drawCalls: number } {
    let built = 0, trees = 0, triangles = 0, drawCalls = 0
    for (const t of this.tiles.values()) {
      if (t.status !== 'built') continue
      built++
      trees += t.treeCount
      triangles += t.triangles
      t.group?.traverse((o) => {
        if (o instanceof THREE.Mesh && o.visible) drawCalls++
      })
    }
    return { tiles: this.tiles.size, built, trees, triangles, drawCalls }
  }

  setQuality(quality: ParkQuality): void {
    const detailChanged = quality.detail !== this.quality.detail
    this.quality = { ...quality }
    if (detailChanged) {
      // 細部の有無が変わったら構築済みタイルを作り直す（遠い順に破棄して再取得）
      for (const t of [...this.tiles.values()]) this.disposeTile(t)
      this.buildQueue.length = 0
    }
  }

  /** メモリ劣化段階 0〜4。遠方の草・小物から落とし、近傍の構造は残す */
  setMemoryStage(stage: number): void {
    const s = Math.max(0, Math.min(4, Math.floor(stage)))
    if (s === this.memoryStage) return
    this.memoryStage = s
    if (s >= 3) {
      // 遠いタイルから解放
      const sorted = [...this.tiles.values()].sort((a, b) => b.lastDist - a.lastDist)
      const cap = MEMORY_TILE_CAP[s]
      for (const t of sorted.slice(cap)) this.disposeTile(t)
    }
    this.applyLod(performance.now(), true)
  }

  /**
   * ストリーミング更新（Game の streamQueue から呼ばれる）。
   * radius は画質の detailRadius 由来。構築は時間予算で分割する。
   */
  update(cx: number, cz: number, radius: number): void {
    if (this.disposed || this.manifestState !== 'ready' || !this.manifest) return
    const tileSize = this.manifest.tileSize || 1000
    const scale = MEMORY_RADIUS_SCALE[this.memoryStage]
    const loadRadius = Math.max(380, Math.min(radius, 820)) * scale
    const teleported = Number.isNaN(this.lastCx)
      || Math.hypot(cx - this.lastCx, cz - this.lastCz) > 600
    if (teleported) {
      this.generation++
      // 旧地点の取得中リクエストと構築待ちを捨てる
      for (const t of [...this.tiles.values()]) {
        if (t.status === 'fetching' || t.status === 'queued') this.disposeTile(t)
      }
      this.buildQueue.length = 0
    }
    this.lastCx = cx
    this.lastCz = cz

    // 必要なタイル（中心距離順）。大きな公園は重心タイルを先読みする
    const needed = new Map<string, number>()
    const tx0 = Math.floor((cx - loadRadius) / tileSize)
    const tx1 = Math.floor((cx + loadRadius) / tileSize)
    const tz0 = Math.floor((cz - loadRadius) / tileSize)
    const tz1 = Math.floor((cz + loadRadius) / tileSize)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const key = `${tx}_${tz}`
        if (!this.manifest.tiles[key]) continue
        const d = Math.hypot((tx + 0.5) * tileSize - cx, (tz + 0.5) * tileSize - cz)
        if (d < loadRadius + tileSize * 0.42) needed.set(key, d)
      }
    }
    for (const large of this.manifest.large ?? []) {
      const [minX, minZ, maxX, maxZ] = large.bbox
      const dx = Math.max(minX - cx, 0, cx - maxX)
      const dz = Math.max(minZ - cz, 0, cz - maxZ)
      if (Math.hypot(dx, dz) < loadRadius && !needed.has(large.tile)) {
        needed.set(large.tile, Math.hypot(dx, dz))
      }
    }

    const now = performance.now()
    const sortedNeeded = [...needed.entries()].sort((a, b) => a[1] - b[1])
    const cap = MEMORY_TILE_CAP[this.memoryStage]
    let active = 0
    for (const [key, dist] of sortedNeeded) {
      let tile = this.tiles.get(key)
      if (tile) {
        tile.lastDist = dist
        active++
        if (tile.status === 'failed' && tile.retries < 2 && now >= tile.retryAt) {
          this.fetchTile(tile)
        }
        continue
      }
      if (active >= cap) break
      const [tx, tz] = key.split('_').map(Number)
      tile = {
        key, tx, tz,
        cx: (tx + 0.5) * tileSize, cz: (tz + 0.5) * tileSize,
        status: 'fetching', retries: 0, retryAt: 0, lastDist: dist,
        triangles: 0, treeCount: 0,
      }
      this.tiles.set(key, tile)
      active++
      this.fetchTile(tile)
    }

    // 遠ざかったタイルの破棄（ヒステリシスつき）
    for (const t of [...this.tiles.values()]) {
      const d = Math.hypot(t.cx - cx, t.cz - cz)
      t.lastDist = d
      if (d > loadRadius + tileSize * 1.35 && !needed.has(t.key)) {
        this.disposeTile(t)
      }
    }
    // 保持上限を超えたら遠い順に破棄
    if (this.tiles.size > cap + 6) {
      const sorted = [...this.tiles.values()].sort((a, b) => b.lastDist - a.lastDist)
      for (const t of sorted.slice(cap + 6)) this.disposeTile(t)
    }

    this.processBuildQueue()
    this.applyLod(now)
  }

  /** 毎フレーム: 夜間・濡れ・風の uniform と LOD（間引き） */
  tick(time: number, night: number, wet: number, wind: number): void {
    updateParkUniforms(time, night, wet, wind)
    const now = performance.now()
    if (now - this.lastLodAt > 400) this.applyLod(now)
  }

  private fetchTile(tile: TileState): void {
    const gen = this.generation
    const abort = new AbortController()
    tile.abort = abort
    tile.status = 'fetching'
    fetch(`${this.opts.baseUrl}/tiles/${tile.key}.json`, { signal: abort.signal })
      .then((r) => (r.ok ? (r.json() as Promise<ParkTileData>) : null))
      .then((data) => {
        if (this.disposed || gen !== this.generation || !this.tiles.has(tile.key)) return
        if (!data) {
          tile.status = 'failed'
          tile.retries++
          tile.retryAt = performance.now() + 15000
          return
        }
        tile.data = data
        tile.status = 'queued'
        // 近い順に構築
        const idx = this.buildQueue.findIndex((t) => t.lastDist > tile.lastDist)
        if (idx < 0) this.buildQueue.push(tile)
        else this.buildQueue.splice(idx, 0, tile)
      })
      .catch(() => {
        if (this.disposed || abort.signal.aborted) return
        if (!this.tiles.has(tile.key)) return
        tile.status = 'failed'
        tile.retries++
        tile.retryAt = performance.now() + 15000
      })
  }

  /**
   * 構築キューを時間予算（約8ms）で消化する。タイル構築は
   * 地面+運動場→植生→設備→メッシュ化の4フェーズに分け、
   * 大きな公園のタイルでも1フレームの同期生成を抑える。
   */
  private processBuildQueue(): void {
    const started = performance.now()
    while (this.buildQueue.length > 0) {
      const tile = this.buildQueue[0]
      if (!this.tiles.has(tile.key) || (!tile.data && !tile.ctx)) {
        this.buildQueue.shift()
        continue
      }
      const done = this.buildTileStep(tile)
      if (done) this.buildQueue.shift()
      if (performance.now() - started > 8) break
    }
  }

  private roadDist(x: number, z: number): number {
    if (!this.opts.net) return Infinity
    this.roadIndex ??= new NearestRoadIndex(this.opts.net)
    const hit = this.roadIndex.query(x, z)
    return hit ? hit.dist : Infinity
  }

  /** 1フェーズ進める。完了したら true */
  private buildTileStep(tile: TileState): boolean {
    const step = tile.buildStep ?? 0
    if (step === 0) {
    const data = tile.data!
    const tileSize = this.manifest?.tileSize || 1000
    const parks = data.parks.map((p) => decodePark(p, tileSize, tile.tx, tile.tz))
    const paths = decodePaths(data.paths, tileSize, tile.tx, tile.tz)
    const lines = decodeLines(data.lines, tileSize, tile.tx, tile.tz)
    const points = decodePoints(data.points, tileSize, tile.tx, tile.tz)
    const height = (x: number, z: number) => this.opts.terrain?.sample(x, z) ?? 0
    const quality: ParkQuality = {
      ...this.quality,
      detail: this.quality.detail && this.memoryStage < 2,
    }
    const ctx = new TileBuildContext(
      parks, paths, lines, points, height, quality,
      (x, z) => this.roadDist(x, z),
    )
    tile.ctx = ctx
    tile.parks = parks
    const dbg = (globalThis as { __parkDebug?: boolean }).__parkDebug
    const t0 = performance.now()
    buildParkGround(ctx)
    buildParkPaths(ctx)
    if (dbg) console.log(`  ground+paths ${(performance.now() - t0).toFixed(0)}ms`)
    for (const park of parks) {
      if (park.k === PARK_KIND.pitch || park.k === PARK_KIND.track
        || park.k === PARK_KIND.stadium || park.k === PARK_KIND.sportsCentre) {
        const result = buildSportsField(ctx, park)
        if (result.baseball) {
          this.baseballLayouts.push({
            id: park.id,
            confidence: result.baseball.confidence,
            method: result.baseball.method,
            baseDist: result.baseball.baseDist,
          })
        }
      }
    }
    if (dbg) console.log(`  sports ${(performance.now() - t0).toFixed(0)}ms`)
    tile.buildStep = 1
    return false
    }
    const ctx = tile.ctx!
    const parks = tile.parks!
    const quality = ctx.quality
    const height = ctx.height
    if (step === 1) {
      const t = performance.now()
      buildVegetation(ctx)
      if ((globalThis as { __parkDebug?: boolean }).__parkDebug) {
        console.log(`  vegetation ${(performance.now() - t).toFixed(0)}ms`)
      }
      tile.buildStep = 2
      return false
    }
    if (step === 2) {
      const t = performance.now()
      buildFurniture(ctx)
      if ((globalThis as { __parkDebug?: boolean }).__parkDebug) {
        console.log(`  furniture ${(performance.now() - t).toFixed(0)}ms parks=${parks.length}`)
      }
      tile.buildStep = 3
      return false
    }

    const group = new THREE.Group()
    group.name = `park-tile-${tile.key}`
    const parts: NonNullable<TileState['parts']> = { hedges: [], trees: [] }
    let triangles = 0
    const addMesh = (
      builder: typeof ctx.ground, material: THREE.Material,
      opts: { shadow?: boolean; receive?: boolean; order?: number } = {},
    ): THREE.Mesh | undefined => {
      const mesh = builder.build(material)
      if (!mesh) return undefined
      triangles += builder.triangles
      mesh.castShadow = !!opts.shadow && quality.shadows
      mesh.receiveShadow = opts.receive ?? true
      if (opts.order !== undefined) mesh.renderOrder = opts.order
      group.add(mesh)
      return mesh
    }
    parts.ground = addMesh(ctx.ground, parkGroundMaterial(), { order: -3 })
    parts.solid = addMesh(ctx.solid, parkSolidMaterial(), { shadow: true })
    parts.net = addMesh(ctx.net, parkNetMaterial(), { receive: false })
    parts.glow = addMesh(ctx.glow, parkGlowMaterial(), { receive: false, order: 6 })
    if (parts.glow) (parts.glow as THREE.Mesh).frustumCulled = true

    // 樹木（樹種ごとの InstancedMesh）
    const bySpecies = new Map<number, typeof ctx.trees>()
    for (const t of ctx.trees) {
      let arr = bySpecies.get(t.species)
      if (!arr) bySpecies.set(t.species, (arr = []))
      arr.push(t)
    }
    const m4 = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const col = new THREE.Color()
    const geos = getTreeGeos()
    for (const [species, list] of bySpecies) {
      const geo = geos[species]
      if (!geo) continue
      const mesh = new THREE.InstancedMesh(geo, parkLeafMaterial(), list.length)
      list.forEach((t, i) => {
        eul.set(0, t.yaw, 0)
        q.setFromEuler(eul)
        pos.set(t.x, height(t.x, t.z) - 0.05, t.z)
        scl.set(t.scale, t.scale * t.scaleY, t.scale)
        m4.compose(pos, q, scl)
        mesh.setMatrixAt(i, m4)
        col.setScalar(t.tint)
        mesh.setColorAt(i, col)
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.castShadow = quality.shadows
      mesh.receiveShadow = true
      triangles += (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3) * list.length
      group.add(mesh)
      parts.trees.push(mesh)
    }
    // 低木
    const byKind = new Map<number, typeof ctx.hedges>()
    for (const h of ctx.hedges) {
      let arr = byKind.get(h.kind)
      if (!arr) byKind.set(h.kind, (arr = []))
      arr.push(h)
    }
    const hedgeGeos = getHedgeGeos()
    for (const [kind, list] of byKind) {
      const geo = hedgeGeos[kind]
      if (!geo) continue
      const mesh = new THREE.InstancedMesh(geo, parkLeafMaterial(), list.length)
      list.forEach((h, i) => {
        eul.set(0, -h.yaw, 0)
        q.setFromEuler(eul)
        pos.set(h.x, height(h.x, h.z) - 0.02, h.z)
        scl.set(h.scale, h.scale, h.scale)
        m4.compose(pos, q, scl)
        mesh.setMatrixAt(i, m4)
      })
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.castShadow = quality.shadows
      mesh.receiveShadow = true
      group.add(mesh)
      parts.hedges.push(mesh)
    }
    // 立体草
    if (ctx.grass.length > 0) {
      const mesh = new THREE.InstancedMesh(getGrassGeo(), parkGrassMaterial(), ctx.grass.length)
      ctx.grass.forEach((g, i) => {
        eul.set(0, g.yaw, 0)
        q.setFromEuler(eul)
        pos.set(g.x, height(g.x, g.z) + 0.03, g.z)
        scl.set(g.scale, g.scale, g.scale)
        m4.compose(pos, q, scl)
        mesh.setMatrixAt(i, m4)
        col.setScalar(g.tint)
        mesh.setColorAt(i, col)
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.receiveShadow = true
      group.add(mesh)
      parts.grass = mesh
    }

    tile.group = group
    tile.parts = parts
    tile.triangles = triangles
    tile.treeCount = ctx.trees.length
    tile.status = 'built'
    tile.data = undefined // 解析済みJSONは持ち続けない
    tile.ctx = undefined
    tile.parks = undefined
    tile.buildStep = undefined
    this.group.add(group)
    this.applyLod(performance.now(), true)
    return true
  }

  /** 距離LOD: 草→低木→設備→ネットの順に落とし、地面と樹木は最後まで残す */
  private applyLod(now: number, force = false): void {
    if (!force && now - this.lastLodAt < 350) return
    this.lastLodAt = now
    if (Number.isNaN(this.lastCx)) return
    const stage = this.memoryStage
    for (const t of this.tiles.values()) {
      if (t.status !== 'built' || !t.parts) continue
      const d = Math.hypot(t.cx - this.lastCx, t.cz - this.lastCz)
      const p = t.parts
      if (p.grass) p.grass.visible = d < 260 && stage < 2 && this.quality.detail
      for (const h of p.hedges) h.visible = d < 430 && stage < 3
      for (const t of p.trees) t.visible = d < [800, 760, 680, 580, 470][stage]
      if (p.solid) p.solid.visible = d < 780 && stage < 4 || d < 420
      if (p.net) p.net.visible = d < 900
      if (p.glow) p.glow.visible = d < 620
      // 樹木と地面はタイルが保持されている限り表示（低画質でも構造を残す）
    }
  }

  private disposeTile(tile: TileState): void {
    tile.abort?.abort()
    const qi = this.buildQueue.indexOf(tile)
    if (qi >= 0) this.buildQueue.splice(qi, 1)
    if (tile.group) {
      tile.group.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) {
          o.dispose() // インスタンス属性のみ（共有ジオメトリは捨てない）
        } else if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
        }
      })
      this.group.remove(tile.group)
    }
    this.tiles.delete(tile.key)
  }

  dispose(): void {
    this.disposed = true
    this.generation++
    for (const t of [...this.tiles.values()]) this.disposeTile(t)
    this.buildQueue.length = 0
    this.group.clear()
  }
}
