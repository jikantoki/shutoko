/**
 * 土地利用（公園・農地・工業地帯など）の色分け面。
 * カテゴリごとに3種類の地面テクスチャを用意し、面ごとにどれかを使う
 * （同じ公園ばかり同じ絵にならないように）。地形の標高に沿わせて地面のすぐ上に重ねる。
 *
 * 常駐削減（L3、docs/r4-muse41.md）: 従来は全域（202,836面）を
 * 同期で三角分割して全タイル分のジオメトリを常駐させていた。
 * 現在は 2km タイル単位で、カメラ近傍（半径6km）だけ取得・構築し、
 * 離れたタイルはジオメトリごと破棄する（上限64タイル）。
 * タイル形式データ（manifest あり）では初期ダウンロードも近傍分だけ。
 * 旧形式データでは landuse.json を1回読んで compact 化し（解析済み
 * JSON は解放）、構築・常駐だけを近傍に絞るフォールバックで動く。
 * カメラ追従は Environment.update が毎フレーム、描画の前に tick() を
 * 呼んで進める。onBeforeRender など描画の途中で更新してはいけない:
 * 描く予定のタイルを捨てて例外になり、反射用カメラ（position が常に
 * 原点の CubeCamera の子など）の位置でも動いてしまう（docs/r4-muse41.md）。
 */
import * as THREE from 'three'
import {
  loadLandUseLegacyCompact,
  loadLandUseManifest,
  loadLandUseTile,
  type CompactLandUse,
  type LandUseManifest,
} from './landuseData.ts'
import { TileDedup, tileCenterDistance, tileKeyAt, tilesInRadius } from './tileResident.ts'
import { landuseTexture } from './textures.ts'
import { releaseAfterUpload } from './gpuOnly.ts'
import { landUseVertexTint } from './natureMath.ts'
import {
  logisticsCaps,
  planLogistics,
  type LogisticsQualityLevel,
} from './logisticsPlan.ts'
import type { Terrain } from './Terrain.ts'

export type { LogisticsQualityLevel } from './logisticsPlan.ts'

/** テクスチャ1枚が何m分か */
const TILE_M = 24
/** 詳細タイルを構築する半径（m）。遠景は地形・地面の色で受ける */
const DETAIL_RADIUS = 6000
/** 常駐タイル上限（L5）。半径6km・2kmセルで約29枚＋復帰用マージン */
const MAX_RESIDENT_TILES = 64
/** 1回の update で構築に使う時間予算（ms）。ジャンプ直後も固まらない */
const BUILD_BUDGET_MS = 6
/** 同時に取得するタイル数 */
const MAX_CONCURRENT_FETCH = 4

interface Bucket {
  positions: number[]
  normals: number[]
  uvs: number[]
  colors: number[]
  indices: number[]
}

/** compact の i 番目ポリゴンの点列を [x, z, ...] の通常配列で取り出す */
function polyPts(data: CompactLandUse, i: number): number[] {
  const start = data.offsets[i] * 2
  const end = data.offsets[i + 1] * 2
  const out = new Array<number>(end - start)
  for (let j = start; j < end; j++) out[j - start] = data.pts[j]
  return out
}

function buildBuckets(
  data: CompactLandUse,
  owned: ReadonlySet<number>,
  terrain: Terrain | null,
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>()
  for (const i of owned) {
    const k = data.k[i]
    const contour: THREE.Vector2[] = []
    let cx = 0
    let cz = 0
    const start = data.offsets[i]
    const end = data.offsets[i + 1]
    for (let j = start; j < end; j++) {
      const v = new THREE.Vector2(data.pts[j * 2], data.pts[j * 2 + 1])
      cx += v.x
      cz += v.y
      if (contour.length === 0 || !contour[contour.length - 1].equals(v)) contour.push(v)
    }
    if (contour.length < 3) continue
    cx /= contour.length
    cz /= contour.length
    // 面の中心から決定的にテクスチャの種類と明るさを選ぶ
    const h = Math.imul(Math.round(cx) | 0, 73856093) ^ Math.imul(Math.round(cz) | 0, 19349663)
    const variant = ((h >>> 8) % 3 + 3) % 3
    const tint = 0.88 + (((h >>> 16) % 100) / 100) * 0.2
    const tintR = tint * (0.94 + (((h >>> 3) % 100) / 100) * 0.11)
    const tintG = tint * (0.94 + (((h >>> 11) % 100) / 100) * 0.11)
    const tintB = tint * (0.94 + (((h >>> 19) % 100) / 100) * 0.11)
    const key = `${k}_${variant}`
    let b = buckets.get(key)
    if (!b) buckets.set(key, (b = { positions: [], normals: [], uvs: [], colors: [], indices: [] }))
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    let faces: number[][]
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, [])
    } catch {
      continue
    }
    const base = b.positions.length / 3
    for (const v of contour) {
      const y = (terrain?.sample(v.x, v.y) ?? 0) + 0.04
      b.positions.push(v.x, y, v.y)
      b.normals.push(0, 1, 0)
      b.uvs.push(v.x / TILE_M, v.y / TILE_M)
      const tinted = landUseVertexTint(k, v.x, v.y, [tintR, tintG, tintB])
      b.colors.push(tinted[0], tinted[1], tinted[2])
    }
    for (const face of faces) {
      const [a, bb, c] = face.map((idx) => contour[idx])
      const crossY = (bb.y - a.y) * (c.x - a.x) - (bb.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) b.indices.push(base + face[0], base + face[1], base + face[2])
      else b.indices.push(base + face[0], base + face[2], base + face[1])
    }
  }
  return buckets
}

interface YardPart {
  x: number
  y: number
  z: number
  yaw: number
  sx: number
  sy: number
  sz: number
  color: THREE.Color
}

function hash01(x: number, z: number, k: number): number {
  let h =
    Math.imul(Math.round(x * 10) | 0, 374761393) ^
    Math.imul(Math.round(z * 10) | 0, 668265263) ^
    Math.imul(k, 974634211)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function pointInPoly(pts: number[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i]
    const zi = pts[i + 1]
    const xj = pts[j]
    const zj = pts[j + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function distToEdge(pts: number[], x: number, z: number, limit = Infinity): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i]
    const az = pts[i + 1]
    const bx = pts[i + 2]
    const bz = pts[i + 3]
    const dx = bx - ax
    const dz = bz - az
    const t = Math.max(
      0,
      Math.min(1, ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-6)),
    )
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)))
    if (best < limit) return best
  }
  return best
}

/**
 * 工業・倉庫用地（カテゴリ2）の大きな面にヤード部品を置く（推定配置）。
 * タイル単位で構築するため上限もタイル単位（従来の全域上限3500個・40基に
 * 対し、近傍タイル約29枚で同程度に収まるよう1タイル900個・6基）。
 *
 * mode='generic' は従来の32m格子コンテナ積み（低画質用）。
 * mode='logistics' は K10（2026-12-26）: 面の最長辺を倉庫前面として
 * ドック列・トラック・前面平行コンテナ列・作業車両を置く
 * （logisticsPlan.ts。中画質以上だけ表示。建物 style 16 はシェーダー内
 * 判定でここからは読めないため前面は landuse 面からの推定）。
 * 物流配置が何も置けなかった面は格子配置で補う。クレーンは両モード共通。
 */
function buildYards(
  data: CompactLandUse,
  owned: ReadonlySet<number>,
  terrain: Terrain | null,
  mode: 'generic' | 'logistics' = 'generic',
  level: LogisticsQualityLevel = 'mid',
): YardPart[] {
  const parts: YardPart[] = []
  const palette = [0x2456a6, 0xb03a2e, 0x2e7d5b, 0xc96a1e, 0x6b7280, 0x7a3b69, 0x1f7a8c, 0x8c6d1f].map(
    (c) => new THREE.Color(c),
  )
  let containers = 0
  let cranes = 0
  const caps = logisticsCaps(level) ?? logisticsCaps('mid')!
  let berthsLeft = caps.berths
  let trucksLeft = caps.trucks
  let vehiclesLeft = caps.vehicles
  for (const i of owned) {
    if (data.k[i] !== 2 || data.offsets[i + 1] - data.offsets[i] < 4) continue
    const pts = polyPts(data, i)
    const minX = data.bbox[i * 4]
    const maxX = data.bbox[i * 4 + 1]
    const minZ = data.bbox[i * 4 + 2]
    const maxZ = data.bbox[i * 4 + 3]
    let area2 = 0
    let longLen = 0
    let longYaw = 0
    for (let j = 0; j + 1 < pts.length; j += 2) {
      const x = pts[j]
      const z = pts[j + 1]
      const n = (j + 2) % pts.length
      area2 += x * pts[n + 1] - pts[n] * z
      const dx = pts[n] - x
      const dz = pts[n + 1] - z
      const len = Math.hypot(dx, dz)
      if (len > longLen) {
        longLen = len
        longYaw = Math.atan2(-dz, dx)
      }
    }
    const area = Math.abs(area2) / 2
    const genericEligible = area >= 12000 && maxX - minX >= 70 && maxZ - minZ >= 70
    if (!genericEligible && mode === 'generic') continue
    const cx = (minX + maxX) / 2
    const cz = (minZ + maxZ) / 2
    const cos = Math.cos(-longYaw)
    const sin = Math.sin(-longYaw)
    // K10: 前面整列の物流配置。置けたら格子配置はしない（置換）。
    // 置けなかった面だけ従来の格子で補う（補完）
    let logisticsPlaced = false
    if (mode === 'logistics') {
      const plan = planLogistics(pts, {
        containers: Math.max(0, caps.containers - containers),
        berths: berthsLeft,
        trucks: trucksLeft,
        vehicles: vehiclesLeft,
        density: caps.density,
      })
      if (plan.parts.length > 0) {
        logisticsPlaced = true
        containers += plan.counts.containers
        berthsLeft -= plan.counts.berths
        trucksLeft -= plan.counts.trucks
        vehiclesLeft -= plan.counts.vehicles
        for (const p of plan.parts) {
          parts.push({
            x: p.x,
            y: (terrain?.sample(p.x, p.z) ?? 0) + p.yOff,
            z: p.z,
            yaw: p.yaw,
            sx: p.sx,
            sy: p.sy,
            sz: p.sz,
            color: new THREE.Color(p.color),
          })
        }
      }
    }
    if (!genericEligible) continue
    for (
      let gx = -Math.floor((maxX - minX) / 64) * 32;
      !logisticsPlaced && gx <= (maxX - minX) / 2 && containers < 900;
      gx += 32
    ) {
      for (
        let gz = -Math.floor((maxZ - minZ) / 64) * 32;
        gz <= (maxZ - minZ) / 2 && containers < 900;
        gz += 32
      ) {
        const x = cx + gx * cos - gz * sin
        const z = cz + gx * sin + gz * cos
        if (hash01(x, z, 1) > 0.42) continue
        if (!pointInPoly(pts, x, z) || distToEdge(pts, x, z, 18) < 18) continue
        const gy = terrain?.sample(x, z) ?? 0
        const levels = 1 + Math.floor(hash01(x, z, 2) * 3)
        const col = palette[Math.floor(hash01(x, z, 3) * palette.length)]
        for (let lv = 0; lv < levels; lv++) {
          parts.push({
            x,
            y: gy + 1.3 + lv * 2.62,
            z,
            yaw: longYaw,
            sx: 12.2,
            sy: 2.6,
            sz: 2.44,
            color: col.clone().multiplyScalar(0.85 + hash01(x, z, 10 + lv) * 0.3),
          })
          containers++
        }
      }
    }
    if (area > 60000 && cranes < 6 && hash01(cx, cz, 7) < 0.75) {
      outer: for (let gx = -90; gx <= 90; gx += 45) {
        for (let gz = -90; gz <= 90; gz += 45) {
          const x = cx + gx * cos - gz * sin
          const z = cz + gx * sin + gz * cos
          if (!pointInPoly(pts, x, z) || distToEdge(pts, x, z, 45) < 45) continue
          const gy = terrain?.sample(x, z) ?? 0
          const col = new THREE.Color(hash01(x, z, 8) < 0.5 ? 0x8a9299 : 0xc7a23a)
          const fx = Math.cos(longYaw)
          const fz = -Math.sin(longYaw)
          const rx = -fz
          const rz = fx
          for (const a of [-16, 16])
            for (const b of [-11, 11]) {
              parts.push({
                x: x + fx * a + rx * b,
                y: gy + 14,
                z: z + fz * a + rz * b,
                yaw: longYaw,
                sx: 1.4,
                sy: 28,
                sz: 1.4,
                color: col,
              })
            }
          for (const b of [-11, 11]) {
            parts.push({
              x: x + rx * b,
              y: gy + 28.6,
              z: z + rz * b,
              yaw: longYaw,
              sx: 36,
              sy: 1.6,
              sz: 1.6,
              color: col,
            })
          }
          parts.push({ x, y: gy + 30.2, z, yaw: longYaw, sx: 1.8, sy: 1.8, sz: 52, color: col })
          parts.push({
            x: x + rx * 14,
            y: gy + 28.8,
            z: z + rz * 14,
            yaw: longYaw,
            sx: 3.2,
            sy: 2.2,
            sz: 3.2,
            color: col.clone().multiplyScalar(0.7),
          })
          parts.push({
            x: x + rx * 14,
            y: gy + 19,
            z: z + rz * 14,
            yaw: longYaw,
            sx: 0.14,
            sy: 17,
            sz: 0.14,
            color: new THREE.Color(0x222528),
          })
          parts.push({
            x: x + rx * 14,
            y: gy + 10.2,
            z: z + rz * 14,
            yaw: longYaw,
            sx: 12.2,
            sy: 0.5,
            sz: 2.44,
            color: col.clone().multiplyScalar(0.8),
          })
          cranes++
          break outer
        }
      }
    }
  }
  return parts
}

type Source =
  | { kind: 'tiles'; url: string; manifest: LandUseManifest; tileSet: Set<string> }
  | { kind: 'legacy'; compact: CompactLandUse; cell: number; index: Map<string, number[]> }

/** 旧形式 compact をタイル索引へ振り分ける（生成器と同じ規則） */
function buildLegacyIndex(compact: CompactLandUse, cell: number): Map<string, number[]> {
  const index = new Map<string, number[]>()
  const push = (key: string, i: number) => {
    let arr = index.get(key)
    if (!arr) index.set(key, (arr = []))
    arr.push(i)
  }
  for (let i = 0; i < compact.count; i++) {
    const minX = compact.bbox[i * 4]
    const maxX = compact.bbox[i * 4 + 1]
    const minZ = compact.bbox[i * 4 + 2]
    const maxZ = compact.bbox[i * 4 + 3]
    if (maxX - minX > cell || maxZ - minZ > cell) {
      // セルより大きい面は交わる全タイルへ（描画側で重複排除）
      const tx0 = Math.floor(minX / cell)
      const tx1 = Math.floor(maxX / cell)
      const tz0 = Math.floor(minZ / cell)
      const tz1 = Math.floor(maxZ / cell)
      for (let tx = tx0; tx <= tx1; tx++)
        for (let tz = tz0; tz <= tz1; tz++) push(`${tx}_${tz}`, i)
    } else {
      push(tileKeyAt((minX + maxX) / 2, (minZ + maxZ) / 2, cell), i)
    }
  }
  return index
}

export class LandUse {
  readonly group = new THREE.Group()
  private resident = new Map<string, THREE.Group>()
  private dedup = new TileDedup()
  private queue: string[] = []
  private queued = new Set<string>()
  private fetching = new Set<string>()
  private focus = { x: 0, z: 0, radius: DETAIL_RADIUS }
  private materials = new Map<string, THREE.MeshStandardMaterial>()
  private yardGeo = new THREE.BoxGeometry(1, 1, 1)
  private yardMat = new THREE.MeshStandardMaterial({
    roughness: 0.62,
    metalness: 0.35,
    envMapIntensity: 0.55,
  })
  private disposed = false
  private tickCount = 0
  /** K10 物流配置の画質（中以上で logistics、低・lite で generic を表示） */
  private yardLevel: LogisticsQualityLevel = 'mid'
  private yardLite = false

  private constructor(
    private source: Source,
    private terrain: Terrain | null,
  ) {}

  /**
   * カメラ追従。毎フレーム、どの描画（反射・影・本描画）よりも前に
   * 本番カメラの位置で1回呼ぶ。描画の途中では呼ばないこと
   */
  tick(x: number, z: number): void {
    if (this.disposed) return
    this.tickCount++
    const moved = Math.hypot(x - this.focus.x, z - this.focus.z)
    if (moved > 250 || this.tickCount % 20 === 0) {
      this.update(x, z, this.focus.radius)
    } else if (this.queue.length > 0) {
      this.processQueue()
    }
  }

  static async load(url: string, terrain: Terrain | null): Promise<LandUse | null> {
    const manifest = await loadLandUseManifest(url)
    if (manifest) {
      const landUse = new LandUse(
        { kind: 'tiles', url, manifest, tileSet: new Set(manifest.tiles) },
        terrain,
      )
      landUse.update(0, 0)
      return landUse
    }
    // 旧形式フォールバック: 一括取得はするが compact 化して JSON を解放し、
    // 構築・常駐は近傍タイルだけに絞る
    const compact = await loadLandUseLegacyCompact(url)
    if (!compact) return null
    const cell = 2000
    const landUse = new LandUse(
      { kind: 'legacy', compact, cell, index: buildLegacyIndex(compact, cell) },
      terrain,
    )
    landUse.update(0, 0)
    return landUse
  }

  private get cell(): number {
    return this.source.kind === 'tiles' ? this.source.manifest.cell : this.source.cell
  }

  /** 最終処理ダイアログ用: 取得・構築待ちタイル数（Environment への接続は未実施） */
  get pendingWork(): number {
    return this.queue.length + this.fetching.size
  }

  /**
   * K10 の画質ゲート。中以上・lite でないとき前面整列の物流配置、
   * それ以外は従来の格子配置を表示する。両モードともタイル構築時に
   * 作って表示だけ切り替える（構築済みタイルの密度は構築時の画質の
   * まま。K6 の歩道舗装と同じ扱い）。
   */
  setQuality(level: LogisticsQualityLevel, lite = false): void {
    this.yardLevel = level
    this.yardLite = lite
    const logistics = logisticsCaps(level, lite) !== null
    for (const group of this.resident.values()) {
      for (const child of group.children) {
        const mode = child.userData.yardMode as string | undefined
        if (mode) child.visible = logistics ? mode === 'logistics' : mode === 'generic'
      }
    }
  }

  /** 常駐タイル数（上限 MAX_RESIDENT_TILES） */
  get retainedTileCount(): number {
    return this.resident.size
  }

  /** 常駐ヒープ内訳（L5 実測用） */
  residentStats(): { tiles: number; maxTiles: number; ownedPolygons: number; sourceKind: string } {
    return {
      tiles: this.resident.size,
      maxTiles: MAX_RESIDENT_TILES,
      ownedPolygons: this.dedup.ownedCount,
      sourceKind: this.source.kind,
    }
  }

  /**
   * 近傍タイルの取得・構築と遠方タイルの破棄。
   * ジャンプ・復帰でも同じ経路（遠方は捨て、近傍はキュー先頭から）。
   */
  update(x: number, z: number, radius = DETAIL_RADIUS): void {
    if (this.disposed) return
    this.focus = { x, z, radius }
    const cell = this.cell
    const tileSet =
      this.source.kind === 'tiles'
        ? this.source.tileSet
        : new Set(this.source.index.keys())
    const wanted = tilesInRadius(cell, tileSet, x, z, radius)
    const wantedSet = new Set(wanted)
    // 遠方破棄（半径＋1.5セル超）と上限超過分の遠い順破棄
    const evictRadius = radius + cell * 1.5
    const residentKeys = [...this.resident.keys()].sort(
      (a, b) => tileCenterDistance(b, cell, x, z) - tileCenterDistance(a, cell, x, z),
    )
    let excess = this.resident.size + wanted.filter((k) => !this.resident.has(k)).length - MAX_RESIDENT_TILES
    for (const key of residentKeys) {
      const d = tileCenterDistance(key, cell, x, z)
      if (d > evictRadius || (excess > 0 && !wantedSet.has(key))) {
        this.evictTile(key)
        excess--
      }
    }
    // 再構築待ちのまま対象外になった登録を掃除する（所有権の残留で
    // 大きな面が欠けたり所有数が増えたりしないように）
    for (const key of this.dedup.keys()) {
      if (!this.resident.has(key) && !wantedSet.has(key)) {
        for (const rebuildKey of this.dedup.release(key)) {
          if (this.resident.has(rebuildKey) && !this.queued.has(rebuildKey)) {
            // 常駐タイルへ所有権が移った分は再構築で描き直す
            const old = this.resident.get(rebuildKey)!
            this.resident.delete(rebuildKey)
            this.group.remove(old)
            old.traverse((obj) => {
              if (obj instanceof THREE.Mesh && obj.geometry !== this.yardGeo) obj.geometry.dispose()
            })
          }
        }
      }
    }
    // キューは近傍優先で作り直す（ジャンプ先が先に揃う）
    this.queue = wanted.filter((k) => !this.resident.has(k) && !this.fetching.has(k))
    this.queued = new Set(this.queue)
    this.processQueue()
  }

  private processQueue(): void {
    if (this.disposed) return
    const deadline = performance.now() + BUILD_BUDGET_MS
    while (this.queue.length > 0) {
      const key = this.queue[0]
      if (this.resident.has(key)) {
        this.queue.shift()
        this.queued.delete(key)
        continue
      }
      if (this.source.kind === 'legacy') {
        this.queue.shift()
        this.queued.delete(key)
        const indices = this.source.index.get(key) ?? []
        this.buildTile(key, this.source.compact, indices)
        if (performance.now() > deadline) break
      } else {
        if (this.fetching.size >= MAX_CONCURRENT_FETCH) break
        this.queue.shift()
        this.queued.delete(key)
        this.fetching.add(key)
        const url = this.source.url
        void loadLandUseTile(url, key)
          .then((compact) => {
            this.fetching.delete(key)
            if (this.disposed || !compact || this.resident.has(key)) return
            // 取得中に遠くへ移動していたら構築しない（キャッシュには残る）
            const d = tileCenterDistance(key, this.cell, this.focus.x, this.focus.z)
            if (d > this.focus.radius + this.cell * 1.5) return
            this.buildTile(
              key,
              compact,
              Array.from({ length: compact.count }, (_, i) => i),
            )
            this.processQueue()
          })
          .catch(() => {
            this.fetching.delete(key)
          })
      }
    }
  }

  private material(k: number, variant: number): THREE.MeshStandardMaterial {
    const key = `${k}_${variant}`
    let m = this.materials.get(key)
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        map: landuseTexture(k, variant),
        vertexColors: true,
        roughness: 1,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
      })
      this.materials.set(key, m)
    }
    return m
  }

  private buildTile(key: string, data: CompactLandUse, indices: number[]): void {
    // タイル境界の重複排除: 他タイルが所有する面はここでは描かない
    const ownedIds = this.dedup.claim(
      key,
      indices.map((i) => data.ids[i]),
    )
    const ownedIdSet = new Set(ownedIds)
    const owned = new Set(indices.filter((i) => ownedIdSet.has(data.ids[i])))
    const group = new THREE.Group()
    group.name = `landuse_${key}`
    for (const [bucketKey, b] of buildBuckets(data, owned, this.terrain)) {
      if (b.indices.length === 0) continue
      const [k, variant] = bucketKey.split('_').map(Number)
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3))
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uvs, 2))
      geo.setAttribute('color', new THREE.Float32BufferAttribute(b.colors, 3))
      geo.setIndex(b.indices)
      geo.computeBoundingSphere()
      releaseAfterUpload(geo)
      const mesh = new THREE.Mesh(geo, this.material(k, variant))
      mesh.renderOrder = -4
      mesh.receiveShadow = true
      group.add(mesh)
    }
    // ヤード部品は generic（低画質）と logistics（K10・中以上）の両方を作り、
    // setQuality で表示を切り替える（各1描画命令/タイル）
    const logisticsOn = logisticsCaps(this.yardLevel, this.yardLite) !== null
    for (const mode of ['generic', 'logistics'] as const) {
      const parts = buildYards(data, owned, this.terrain, mode, this.yardLevel)
      if (parts.length === 0) continue
      const mesh = new THREE.InstancedMesh(this.yardGeo, this.yardMat, parts.length)
      const m4 = new THREE.Matrix4()
      const q = new THREE.Quaternion()
      const eul = new THREE.Euler()
      parts.forEach((part, i) => {
        eul.set(0, part.yaw, 0)
        q.setFromEuler(eul)
        m4.compose(
          new THREE.Vector3(part.x, part.y, part.z),
          q,
          new THREE.Vector3(part.sx, part.sy, part.sz),
        )
        mesh.setMatrixAt(i, m4)
        mesh.setColorAt(i, part.color)
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.userData.yardMode = mode
      mesh.visible = logisticsOn ? mode === 'logistics' : mode === 'generic'
      group.add(mesh)
    }
    this.resident.set(key, group)
    this.group.add(group)
  }

  private evictTile(key: string): void {
    const group = this.resident.get(key)
    if (!group) return
    this.resident.delete(key)
    this.group.remove(group)
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry !== this.yardGeo) obj.geometry.dispose()
    })
    // 所有していた大きな面が他タイルにも入っていれば、そちらを再構築して欠落を防ぐ
    for (const rebuildKey of this.dedup.release(key)) {
      const old = this.resident.get(rebuildKey)
      if (old) {
        this.resident.delete(rebuildKey)
        this.group.remove(old)
        old.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.geometry !== this.yardGeo) obj.geometry.dispose()
        })
        // 再構築はキュー先頭へ。dedup の登録は残し、buildTile の claim で
        // 移転済みの所有権を含めて再確定する
        if (!this.queued.has(rebuildKey) && !this.fetching.has(rebuildKey)) {
          this.queue.unshift(rebuildKey)
          this.queued.add(rebuildKey)
        }
      }
    }
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    this.disposed = true
    for (const key of [...this.resident.keys()]) {
      const group = this.resident.get(key)!
      this.group.remove(group)
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry !== this.yardGeo) obj.geometry.dispose()
      })
    }
    this.resident.clear()
    this.queue = []
    this.queued.clear()
    this.group.clear()
    this.yardGeo.dispose()
    this.yardMat.dispose()
    for (const m of this.materials.values()) m.dispose()
    this.materials.clear()
  }
}
