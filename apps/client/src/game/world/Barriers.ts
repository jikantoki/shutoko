/**
 * 生垣・フェンス・門（G8）と bollard（車止め、K8）の描画（2026-12-26）。
 * 配置計画は barrierPlan.ts。
 *
 * データ: extras/barrier-tiles/ の1kmタイル（tools/osm/tile_points.py が
 * extras/barrier*.json から hedge/fence/gate/bollard だけに絞って切る）を
 * プレイヤー近傍だけ遅延読み込みし、離れたら捨てる（pointTiles.ts、
 * BusStops.ts と同じ流儀。load には実ファイルの無い extras/barrier.json を
 * 渡す）。中画質以上だけ有効（barrierGate）。描画は250m内部タイル単位・
 * 種類ごとの InstancedMesh（タイルあたり最大10描画命令）で、タイル上限と
 * 表示距離で抑える。bollard は本体＋反射帯の2描画命令で、区間とは別上限
 * （中60・高90・最高120/250mタイル）・近距離だけ（中150m・高190m・最高230m）。
 *
 * データ不在時の扱い（重要）: barrier の抽出自体は extract_extras.py に
 * 既にあるが、タイル化は G8 で足したばかりで、生成済みデータに
 * barrier-tiles/ が在るかはこの環境では確認できていない（sparse コピーで
 * public/data が無い）。manifest が無ければ available=false のまま
 * 何も描かず、エラーにもしない。全域 barrier.json の一括読み込みへは
 * 落とさない。再生成（ユーザー側、データのある環境で）:
 *   python3 tools/osm/extract_extras.py apps/client/public/data/extras --only barrier
 *   python3 tools/osm/tile_points.py apps/client/public/data/extras
 * （2行目は extras フォルダ渡しで bus と barrier の両方をタイル化する。
 *  barrier だけなら barrier.json / barrier-01.json 等を直接渡してもよい）
 * K8 注意: bollard は barrier*.json には入っている（ENOMAIN 生成分で1,307件）
 * が、旧 tile_points.py がタイル化で落としていたため、生成済み
 * barrier-tiles/ には入っていない。bollard を出すには上記2行目
 * （tile_points.py の再実行）だけが要る。旧タイルのままでは bollard は
 * 0件で、他は従来どおり描かれる（フォールバック）。
 *
 * 接続（統合担当向け。Game.ts / Props.ts / docs はこのモジュールからは触らない）:
 * - 生成: `const barriers = await Barriers.load(`${DATA}/extras/barrier.json`,
 *   this.terrain, this.net, qualityLevel)` して `scene.add(barriers.group)`。
 *   terrain / net は null 可（net が無いと向き不明の点門だけ出ない）。
 *   qualityLevel が無い場合は { treeDensity, lite } でもよい。
 *   データが無くてもインスタンスは返る（available=false）ので分岐不要。
 * - 更新: ストリーム更新で `barriers.update(streamCx, streamCz, detail(), front)`
 *   （radius/front は省略可。radius はゲートの表示距離で頭打ちになる）
 * - 画質変更: `barriers.setQuality(level, lite)`（作ったタイルは作り直す）
 * - 破棄: `barriers.dispose()`（group は呼び出し側で scene から外す）
 * - docs/world.md の見送り集計（barrier=* 15,446件）は統合時に
 *   「hedge/fence/gate は G8 で取り込み（中画質以上・近傍タイル）」へ更新すること。
 *
 * 見た目: hedge は頂点を決定的にずらした緑の体積（ノイズシルエット＋
 * 頂点色の明暗）、fence は支柱＋上下レール＋金網（斜め格子のアルファ
 * テクスチャ。板塀/金属板は不透明パネル）、gate は両柱＋上桟＋扉板、
 * bollard は円柱本体（colour タグ優先の個体色）＋上部の反射帯。
 * どれもデータの線分の上に中心を置き、横へは広げない。
 */
import * as THREE from 'three'
import {
  barrierGate,
  barrierGateForDensity,
  barrierTileKey,
  filterBarriersByGate,
  planBarriers,
  BARRIER_TILE,
  type BarrierGate,
  type BarrierQualityLevel,
  type BarrierSegment,
} from './barrierPlan.ts'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import { inFrontRect, showTile, sortByDistance, type FrontDir } from './frontFilter.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import type { RoadNetwork } from '@shutoko/shared'
import type { Terrain } from './Terrain.ts'

export type { BarrierQualityLevel } from './barrierPlan.ts'

const MAX_BUILDS_PER_UPDATE = 3

interface PlacedSegment extends BarrierSegment {
  y: number
  src: string
}

interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
  items: PlacedSegment[]
  built: boolean
  meshes: THREE.InstancedMesh[]
}

export interface BarrierGeometries {
  hedge: THREE.BufferGeometry
  post: THREE.BufferGeometry
  rail: THREE.BufferGeometry
  meshPanel: THREE.BufferGeometry
  woodPanel: THREE.BufferGeometry
  gatePost: THREE.BufferGeometry
  gateSlab: THREE.BufferGeometry
  gateRail: THREE.BufferGeometry
  bollard: THREE.BufferGeometry
  bollardBand: THREE.BufferGeometry
}

/** 決定的な乱数（ジオメトリ生成専用。Shrubs.ts と同じ形） */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 単位ジオメトリ群。長さ方向は Z（インスタンスの yaw=atan2(dx,dz) で
 * 区間方向へ向く）、高さは Y 0..1（scale.y=height）、厚みは X。
 */
export function buildBarrierGeometries(): BarrierGeometries {
  // 生垣: 箱の頂点をずらして剪定面のノイズシルエットにする。底面は接地のため固定
  const hedge = new THREE.BoxGeometry(0.62, 1, 1, 1, 2, 3).translate(0, 0.5, 0)
  {
    const pos = hedge.attributes.position
    const rand = rng(20261226)
    const colors = new Float32Array(pos.count * 3)
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      if (y > 0.01) {
        pos.setX(i, pos.getX(i) + (rand() - 0.5) * 0.16)
        pos.setY(i, y + (rand() - 0.5) * 0.14 * y)
        pos.setZ(i, pos.getZ(i) + (rand() - 0.5) * 0.08)
      }
      const shade = 0.55 + y * 0.55 + rand() * 0.25
      colors[i * 3] = 0.16 * shade
      colors[i * 3 + 1] = 0.34 * shade
      colors[i * 3 + 2] = 0.13 * shade
    }
    hedge.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    hedge.computeVertexNormals()
  }
  const post = new THREE.BoxGeometry(0.07, 1, 0.07).translate(0, 0.5, 0)
  const rail = new THREE.BoxGeometry(0.04, 0.05, 1)
  const meshPanel = new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2).translate(0, 0.5, 0)
  const woodPanel = new THREE.BoxGeometry(0.05, 1, 1).translate(0, 0.5, 0)
  const gatePost = new THREE.BoxGeometry(0.13, 1, 0.13).translate(0, 0.5, 0)
  const gateSlab = new THREE.BoxGeometry(0.06, 1, 1).translate(0, 0.5, 0)
  const gateRail = new THREE.BoxGeometry(0.09, 0.09, 1)
  // bollard: 直径約15cm・高さ1の円柱（scale.y=実高さ）。反射帯は上部に巻く輪
  const bollard = new THREE.CylinderGeometry(0.07, 0.082, 1, 10).translate(0, 0.5, 0)
  const bollardBand = new THREE.CylinderGeometry(0.079, 0.079, 0.09, 10)
  return { hedge, post, rail, meshPanel, woodPanel, gatePost, gateSlab, gateRail, bollard, bollardBand }
}

/** 金網の斜め格子アルファテクスチャ（canvas が無い環境では null） */
function chainLinkTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')
  if (!g) return null
  g.clearRect(0, 0, 64, 64)
  g.strokeStyle = 'rgba(190,198,205,1)'
  g.lineWidth = 3
  for (let i = -64; i <= 64; i += 16) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 64, 64); g.stroke()
    g.beginPath(); g.moveTo(i + 64, 0); g.lineTo(i, 64); g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(6, 3)
  return tex
}

export class Barriers {
  readonly group = new THREE.Group()
  /** barrier-tiles/manifest.json が読めたか。false なら何も描かない（不在フォールバック） */
  readonly available: boolean
  private tiles = new Map<string, Tile>()
  private byDataTile = new Map<string, Set<string>>()
  private resident: PointTileResident<unknown> | null
  private terrain: Terrain | null
  private roads: NearestRoadIndex | null
  private gate: BarrierGate
  private geos: BarrierGeometries | null = null
  private mats: Record<'hedge' | 'metal' | 'mesh' | 'wood' | 'metalPanel' | 'gate' | 'slab' | 'bollard' | 'bollardBand', THREE.Material> | null = null
  private meshTex: THREE.Texture | null = null
  private pendingBuilds = 0
  private lastX = 0
  private lastZ = 0
  private hasUpdated = false
  private disposed = false

  private constructor(
    source: PointTileSource | null,
    terrain: Terrain | null,
    net: RoadNetwork | null,
    gate: BarrierGate,
  ) {
    this.available = source !== null
    this.terrain = terrain
    this.roads = net ? new NearestRoadIndex(net) : null
    this.gate = gate
    this.resident = source
      ? new PointTileResident<unknown>(
          source,
          (key, data) => { this.planDataTile(key, data) },
          (key) => this.removeDataTile(key),
        )
      : null
  }

  /**
   * url は実ファイルの無い extras/barrier.json（タイルは extras/barrier-tiles/）。
   * manifest が無い・読めない場合は available=false のインスタンスを返す
   * （例外を投げない。低画質でも manifest だけは確認し、画質を上げたときに
   * setQuality から有効化できるようにする）。
   */
  static async load(
    url: string,
    terrain: Terrain | null,
    net: RoadNetwork | null,
    quality: BarrierQualityLevel | { treeDensity: number; lite?: boolean } = 'mid',
  ): Promise<Barriers> {
    const gate = typeof quality === 'string'
      ? barrierGate(quality)
      : barrierGateForDensity(quality.treeDensity, quality.lite ?? false)
    try {
      const source = PointTileSource.for(url)
      const manifest = await source.init()
      return new Barriers(manifest ? source : null, terrain, net, gate)
    } catch {
      return new Barriers(null, terrain, net, gate)
    }
  }

  /** 配置済み区間数（計測・検証用） */
  get segmentCount(): number {
    let n = 0
    for (const t of this.tiles.values()) n += t.items.length
    return n
  }

  get pendingWork(): number {
    return this.pendingBuilds + (this.resident?.pendingWork ?? 0)
  }

  setQuality(level: BarrierQualityLevel, lite = false): void {
    this.gate = barrierGate(level, lite)
    for (const tile of this.tiles.values()) {
      if (tile.built) this.disposeTile(tile)
    }
    if (this.hasUpdated && !this.disposed) this.update(this.lastX, this.lastZ)
  }

  update(x: number, z: number, radius = this.gate.viewDist, front?: FrontDir | null): void {
    if (this.disposed) return
    this.lastX = x
    this.lastZ = z
    this.hasUpdated = true
    if (!this.available || !this.gate.enabled) {
      for (const tile of this.tiles.values()) showTile(this.group, tile.group, false)
      this.pendingBuilds = 0
      return
    }
    const view = Math.min(radius, this.gate.viewDist)
    const fetchRadius = view + 400
    this.resident?.update(x, z, fetchRadius, fetchRadius + 600)
    let budget = MAX_BUILDS_PER_UPDATE
    this.pendingBuilds = 0
    for (const tile of sortByDistance([...this.tiles.values()], x, z)) {
      const d = Math.hypot(tile.cx - x, tile.cz - z) - BARRIER_TILE * 0.71
      if (d < view) {
        showTile(this.group, tile.group, inFrontRect(tile.cx, tile.cz, BARRIER_TILE / 2, x, z, front, 250))
        // bollard は小さいので区間より近くだけ出す（K8。タイル近端距離で判定）
        for (const mesh of tile.meshes) {
          if (mesh.userData.bollard) mesh.visible = d < this.gate.bollardViewDist
        }
        if (!tile.built && budget > 0) {
          this.buildTile(tile)
          budget--
          if (!tile.built) this.pendingBuilds++
        } else if (!tile.built) {
          this.pendingBuilds++
        }
      } else {
        showTile(this.group, tile.group, false)
        if (tile.built && d > view + 500) this.disposeTile(tile)
      }
    }
  }

  private planDataTile(key: string, data: unknown): void {
    if (this.byDataTile.has(key)) this.removeDataTile(key)
    const segments = planBarriers(data, {
      gateDirFor: (x, z) => {
        // 点の門は最寄り道路と平行に置く（門は通常、道路沿いの塀の中にある）。
        // 道路から遠い門は向きが信用できないので置かない
        const road = this.roads?.query(x, z)
        return road && road.dist <= 30 ? { dx: road.dx, dz: road.dz } : null
      },
    })
    const touched = new Set<string>()
    this.byDataTile.set(key, touched)
    for (const s of segments) {
      const tkey = barrierTileKey(s.x, s.z)
      let tile = this.tiles.get(tkey)
      if (!tile) {
        const [tx, tz] = tkey.split('_').map(Number)
        tile = {
          key: tkey,
          cx: (tx + 0.5) * BARRIER_TILE,
          cz: (tz + 0.5) * BARRIER_TILE,
          group: new THREE.Group(),
          items: [],
          built: false,
          meshes: [],
        }
        tile.group.visible = false
        this.tiles.set(tkey, tile)
      }
      tile.items.push({ ...s, y: (this.terrain?.sample(s.x, s.z) ?? 0) - 0.12, src: key })
      touched.add(tkey)
    }
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (tile?.built) this.disposeTile(tile)
    }
  }

  private removeDataTile(key: string): void {
    const touched = this.byDataTile.get(key)
    this.byDataTile.delete(key)
    if (!touched) return
    for (const tkey of touched) {
      const tile = this.tiles.get(tkey)
      if (!tile) continue
      tile.items = tile.items.filter((it) => it.src !== key)
      if (tile.built) this.disposeTile(tile)
      if (tile.items.length === 0) {
        this.group.remove(tile.group)
        this.tiles.delete(tkey)
      }
    }
  }

  private ensureAssets(): BarrierGeometries {
    if (!this.geos) {
      this.geos = buildBarrierGeometries()
      this.meshTex = chainLinkTexture()
      this.mats = {
        hedge: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }),
        metal: new THREE.MeshStandardMaterial({ color: 0x9aa2a8, roughness: 0.45, metalness: 0.7 }),
        mesh: new THREE.MeshStandardMaterial({
          color: 0xb8bfc6, roughness: 0.5, metalness: 0.6,
          map: this.meshTex ?? undefined,
          transparent: this.meshTex !== null,
          alphaTest: this.meshTex ? 0.3 : 0,
          opacity: this.meshTex ? 1 : 0.35,
          side: THREE.DoubleSide,
        }),
        wood: new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.9 }),
        metalPanel: new THREE.MeshStandardMaterial({ color: 0x7e8891, roughness: 0.55, metalness: 0.55 }),
        gate: new THREE.MeshStandardMaterial({ color: 0x4c565e, roughness: 0.5, metalness: 0.6 }),
        slab: new THREE.MeshStandardMaterial({ color: 0x5d6a72, roughness: 0.6, metalness: 0.45 }),
        // 本体色はインスタンス色で付けるため白地。反射帯は夜も少し光る
        bollard: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.35 }),
        bollardBand: new THREE.MeshStandardMaterial({
          color: 0xffffff, roughness: 0.35, metalness: 0.1,
          emissive: 0x888888, emissiveIntensity: 0.35,
        }),
      }
    }
    return this.geos
  }

  private buildTile(tile: Tile): void {
    try {
      this.buildTileInner(tile)
      tile.built = true
    } catch (e) {
      console.warn('[生垣・フェンス・門] タイルの構築に失敗', e)
      this.disposeTile(tile)
    }
  }

  private buildTileInner(tile: Tile): void {
    const geos = this.ensureAssets()
    const items = filterBarriersByGate(tile.items, this.gate) as PlacedSegment[]
    const hedges = items.filter((s) => s.kind === 'hedge')
    const fences = items.filter((s) => s.kind === 'fence')
    const gates = items.filter((s) => s.kind === 'gate')
    const bollards = items.filter((s) => s.kind === 'bollard')
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const col = new THREE.Color()

    const make = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      count: number,
    ): THREE.InstancedMesh | null => {
      if (count === 0) return null
      const mesh = new THREE.InstancedMesh(geo, mat, count)
      tile.group.add(mesh)
      tile.meshes.push(mesh)
      return mesh
    }
    const finish = (mesh: THREE.InstancedMesh | null): void => {
      if (!mesh) return
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
    }
    const setSeg = (
      mesh: THREE.InstancedMesh, i: number, s: PlacedSegment,
      yOff: number, sx: number, sy: number, sz: number, along = 0,
    ): void => {
      e.set(0, Math.atan2(s.dx, s.dz), 0)
      q.setFromEuler(e)
      pos.set(s.x + s.dx * along, s.y + yOff, s.z + s.dz * along)
      scl.set(sx, sy, sz)
      m.compose(pos, q, scl)
      mesh.setMatrixAt(i, m)
    }

    // 生垣（体積＋個体ごとの色味）
    const hedgeMesh = make(geos.hedge, this.mats!.hedge, hedges.length)
    hedges.forEach((s, i) => {
      setSeg(hedgeMesh!, i, s, 0, 1, s.height, s.len + 0.25)
      const v = 0.85 + s.threshold * 0.4
      hedgeMesh!.setColorAt(i, col.setRGB(v, v * (0.95 + s.priority * 0.1), v * 0.9))
    })
    finish(hedgeMesh)

    // フェンス: 支柱（区間端を重複排除）＋レール2本＋パネル
    const postKeys = new Set<string>()
    const posts: Array<{ s: PlacedSegment; along: number }> = []
    for (const s of fences) {
      for (const along of [-s.len / 2, s.len / 2]) {
        const px = s.x + s.dx * along
        const pz = s.z + s.dz * along
        const k = `${Math.round(px * 2)}_${Math.round(pz * 2)}`
        if (postKeys.has(k)) continue
        postKeys.add(k)
        posts.push({ s, along })
      }
    }
    const postMesh = make(geos.post, this.mats!.metal, posts.length)
    posts.forEach((p, i) => setSeg(postMesh!, i, p.s, 0, 1, p.s.height, 1, p.along))
    finish(postMesh)

    const railMesh = make(geos.rail, this.mats!.metal, fences.length * 2)
    fences.forEach((s, i) => {
      setSeg(railMesh!, i * 2, s, s.height * 0.92, 1, 1, s.len)
      setSeg(railMesh!, i * 2 + 1, s, s.height * 0.35, 1, 1, s.len)
    })
    finish(railMesh)

    const meshFences = fences.filter((s) => s.variant === 'mesh')
    const meshMesh = make(geos.meshPanel, this.mats!.mesh, meshFences.length)
    meshFences.forEach((s, i) => setSeg(meshMesh!, i, s, 0, 1, s.height, s.len))
    finish(meshMesh)

    const woodFences = fences.filter((s) => s.variant === 'wood')
    const woodMesh = make(geos.woodPanel, this.mats!.wood, woodFences.length)
    woodFences.forEach((s, i) => {
      setSeg(woodMesh!, i, s, 0, 1, s.height, s.len)
      const v = 0.8 + s.threshold * 0.45
      woodMesh!.setColorAt(i, col.setRGB(v, v * 0.92, v * 0.82))
    })
    finish(woodMesh)

    const metalFences = fences.filter((s) => s.variant === 'metal')
    const metalMesh = make(geos.woodPanel, this.mats!.metalPanel, metalFences.length)
    metalFences.forEach((s, i) => setSeg(metalMesh!, i, s, 0, 1.6, s.height, s.len))
    finish(metalMesh)

    // 門: 両柱＋上桟＋扉板
    const gatePostMesh = make(geos.gatePost, this.mats!.gate, gates.length * 2)
    gates.forEach((s, i) => {
      setSeg(gatePostMesh!, i * 2, s, 0, 1, s.height + 0.15, 1, -s.len / 2)
      setSeg(gatePostMesh!, i * 2 + 1, s, 0, 1, s.height + 0.15, 1, s.len / 2)
    })
    finish(gatePostMesh)

    const gateRailMesh = make(geos.gateRail, this.mats!.gate, gates.length)
    gates.forEach((s, i) => setSeg(gateRailMesh!, i, s, s.height + 0.1, 1, 1, s.len + 0.15))
    finish(gateRailMesh)

    // bollard（K8）: 円柱本体＋反射帯。帯は明るい本体では赤、暗い本体では白
    const bollardMesh = make(geos.bollard, this.mats!.bollard, bollards.length)
    const bandMesh = make(geos.bollardBand, this.mats!.bollardBand, bollards.length)
    bollards.forEach((s, i) => {
      setSeg(bollardMesh!, i, s, 0, 1, s.height, 1)
      setSeg(bandMesh!, i, s, s.height - 0.15, 1, 1, 1)
      const tint = s.tint ?? 0x3a3f42
      bollardMesh!.setColorAt(i, col.setHex(tint))
      const lum = ((tint >> 16) & 255) * 0.3 + ((tint >> 8) & 255) * 0.59 + (tint & 255) * 0.11
      bandMesh!.setColorAt(i, col.setHex(lum > 150 ? 0xc23a30 : 0xe8ecee))
    })
    if (bollardMesh) bollardMesh.userData.bollard = true
    if (bandMesh) bandMesh.userData.bollard = true
    // 構築直後（次の update 前）も表示距離を守る
    if (this.hasUpdated) {
      const d = Math.hypot(tile.cx - this.lastX, tile.cz - this.lastZ) - BARRIER_TILE * 0.71
      if (bollardMesh) bollardMesh.visible = d < this.gate.bollardViewDist
      if (bandMesh) bandMesh.visible = d < this.gate.bollardViewDist
    }
    finish(bollardMesh)
    finish(bandMesh)

    const slabMesh = make(geos.gateSlab, this.mats!.slab, gates.length)
    gates.forEach((s, i) => {
      setSeg(slabMesh!, i, s, 0.04, 1, s.height * 0.9, Math.max(0.4, s.len - 0.25))
      const v = 0.75 + s.threshold * 0.5
      slabMesh!.setColorAt(i, col.setRGB(v, v, v * 1.05))
    })
    finish(slabMesh)
  }

  private disposeTile(tile: Tile): void {
    for (const mesh of tile.meshes) {
      tile.group.remove(mesh)
      mesh.dispose()
    }
    tile.meshes = []
    tile.built = false
  }

  dispose(): void {
    this.disposed = true
    for (const tile of this.tiles.values()) {
      this.disposeTile(tile)
      this.group.remove(tile.group)
    }
    this.tiles.clear()
    this.byDataTile.clear()
    if (this.geos) for (const g of Object.values(this.geos)) g.dispose()
    this.geos = null
    if (this.mats) for (const mat of Object.values(this.mats)) mat.dispose()
    this.mats = null
    this.meshTex?.dispose()
    this.meshTex = null
  }
}
