/**
 * 土地利用（公園・農地・工業地帯など）の色分け面と、工業用地のコンテナ・
 * クレーンの配置を作る純粋計算（Worker と同期実行で共用）。
 *
 * 計算の中身は world/LandUse.ts の buildBuckets / buildYards と同じで、
 * 頂点・添字・色・並び順まで一致させてある（tools/test-r4-opus6-landuse-worker.ts
 * が実データで突き合わせる）。違いは入出力だけ:
 * - 入力は landuse.json の生バイト列。JSON解析もここで行う
 * - 出力は TypedArray。GPU 用の配列をそのまま transfer で返す
 *
 * three 本体を読むと Worker のファイルが約0.8MBになるため、必要な
 * モジュールだけを three/src から読む（中身は本体と同じ）。
 */
import { Earcut } from 'three/src/extras/Earcut.js'
import { Color } from 'three/src/math/Color.js'
import { landUseVertexTint } from '../world/natureMath.ts'
import {
  sampleCoarseCm,
  sampleGridCm,
  sampleTileCm,
  type HeightGridMeta,
  type TerrainTileData,
  type TerrainTilesManifest,
} from '../world/terrainData.ts'

/** テクスチャ1枚が何m分か（world/LandUse.ts と同じ） */
const TILE_M = 24

// ---- 地面の標高の写し -------------------------------------------------------

/**
 * Terrain.sample() と同じ値を Worker 側で引くための写し。
 * 常駐データは描画・物理が使い続けるので transfer せず、必ずコピーを渡す
 * （subarray のまま postMessage すると元のバッファ全体が複製される）。
 */
export type TerrainSnapshot =
  | { kind: 'grid'; meta: HeightGridMeta; groundCm: Int16Array }
  | { kind: 'tiled'; manifest: TerrainTilesManifest; coarseCm: Int16Array; tiles: TerrainSnapshotTile[] }

export type TerrainSnapshotTile = Omit<TerrainTileData, 'surfaceCm'>

const plainMeta = (m: HeightGridMeta): HeightGridMeta =>
  ({ originX: m.originX, originZ: m.originZ, spacing: m.spacing, cols: m.cols, rows: m.rows })

/** 従来形式（全域1枚）の地形から写しを作る */
export function snapshotGridTerrain(meta: HeightGridMeta, groundCm: Int16Array): TerrainSnapshot {
  return { kind: 'grid', meta: plainMeta(meta), groundCm: groundCm.slice() }
}

/** タイル形式（粗い全体＋近傍の詳細）の地形から写しを作る。水底側の面は使わないので渡さない */
export function snapshotTiledTerrain(
  manifest: TerrainTilesManifest,
  coarseCm: Int16Array,
  tiles: Iterable<TerrainTileData>,
): TerrainSnapshot {
  return {
    kind: 'tiled',
    manifest,
    coarseCm: coarseCm.slice(),
    tiles: Array.from(tiles, (t) => ({
      tx: t.tx, tz: t.tz, ix0: t.ix0, iz0: t.iz0, cols: t.cols, rows: t.rows, groundCm: t.groundCm.slice(),
    })),
  }
}

/** 写しから標高を引く関数を作る。値は Terrain.sample() と一致する */
export function terrainSampler(snapshot: TerrainSnapshot | null): (x: number, z: number) => number {
  if (!snapshot) return () => 0
  if (snapshot.kind === 'grid') {
    const { meta, groundCm } = snapshot
    return (x, z) => sampleGridCm(groundCm, meta, x, z)
  }
  const { manifest: m, coarseCm } = snapshot
  const tiles = new Array<TerrainTileData | undefined>(m.tileCols * m.tileRows)
  // sampleTileCm は groundCm しか読まない
  for (const t of snapshot.tiles) tiles[t.tz * m.tileCols + t.tx] = t as TerrainTileData
  return (x, z) => {
    const gx = (x - m.originX) / m.spacing
    const gz = (z - m.originZ) / m.spacing
    if (gx < 0 || gz < 0 || gx > m.cols - 1 || gz > m.rows - 1) return 0
    const tx = Math.min(Math.floor(gx / m.tileCells), m.tileCols - 1)
    const tz = Math.min(Math.floor(gz / m.tileCells), m.tileRows - 1)
    const tile = tiles[tz * m.tileCols + tx]
    return tile ? sampleTileCm(m, tile, x, z) : sampleCoarseCm(coarseCm, m, x, z)
  }
}

// ---- 入出力 -----------------------------------------------------------------

export interface BuildLandUsePayload {
  /** landuse.json の生バイト列（UTF-8）。transfer で渡す */
  json: ArrayBuffer
  terrain: TerrainSnapshot | null
  /** 地図でも使う輪郭データを結果に含めるか */
  wantPolygons: boolean
}

/** 面の輪郭を1本の配列に詰めたもの。面 i は pts[offsets[i]] 〜 pts[offsets[i + 1]] の手前 */
export interface PackedPolygons {
  k: Uint8Array
  offsets: Uint32Array
  /** x, z の並び。JSONの値をそのまま持つため Float64 */
  pts: Float64Array
}

export interface LandUseBucketMesh {
  /** カテゴリ */
  k: number
  /** テクスチャの種類（0〜2） */
  variant: number
  position: Float32Array
  normal: Float32Array
  uv: Float32Array
  color: Float32Array
  index: Uint16Array | Uint32Array
  /** 包み球 [中心x, y, z, 半径] */
  sphere: [number, number, number, number]
  /** 包み箱 [最小x, y, z, 最大x, y, z] */
  box: [number, number, number, number, number, number]
}

export interface LandUseYardBatch {
  count: number
  /** 1個につき [x, y, z, yaw, sx, sy, sz] */
  transforms: Float64Array
  /** 1個につき [r, g, b]（作業用の線形色） */
  colors: Float32Array
}

export interface BuildLandUseResult {
  /** 三角形のあるものだけ。並びは面の出現順（描画順を変えない） */
  buckets: LandUseBucketMesh[]
  /** 2kmごとのまとまり */
  yards: LandUseYardBatch[]
  polygons: PackedPolygons | null
}

// ---- 伸びる配列 -------------------------------------------------------------

/** 倍々に伸ばす TypedArray。number[] に溜めてから写すより最大メモリが小さい */
class Grow<T extends Float32Array | Float64Array | Uint32Array> {
  length = 0
  data: T
  private make: (n: number) => T
  constructor(make: (n: number) => T, capacity = 1024) {
    this.make = make
    this.data = make(capacity)
  }
  reserve(extra: number): void {
    const need = this.length + extra
    if (need <= this.data.length) return
    const next = this.make(Math.max(need, this.data.length * 2))
    next.set(this.data.subarray(0, this.length))
    this.data = next
  }
  /** 使った分だけの独立した配列（余りの領域を転送しない） */
  finish(): T {
    return this.data.slice(0, this.length) as T
  }
}
const f32 = (n: number) => new Float32Array(n)
const f64 = (n: number) => new Float64Array(n)
const u32 = (n: number) => new Uint32Array(n)

// ---- 解析 -------------------------------------------------------------------

export function packPolygons(polygons: { k: number; pts: ArrayLike<number> }[]): PackedPolygons {
  const k = new Uint8Array(polygons.length)
  const offsets = new Uint32Array(polygons.length + 1)
  let total = 0
  for (let i = 0; i < polygons.length; i++) {
    const p = polygons[i]
    if (!Number.isInteger(p.k) || p.k < 0 || p.k > 255) throw new Error(`土地利用のカテゴリが不正です: ${p.k}`)
    k[i] = p.k
    total += p.pts.length
    offsets[i + 1] = total
  }
  const pts = new Float64Array(total)
  for (let i = 0; i < polygons.length; i++) pts.set(polygons[i].pts, offsets[i])
  return { k, offsets, pts }
}

/**
 * 詰めた輪郭を、地図側が読む { k, pts } の並びに見せる。座標は複製しない。
 * 普通の配列へ写すと保持ヒープは数MB減るが、約20万面では写す間に
 * メインスレッドが50msを超えて塞がるため subarray にしている（docs/r4-opus6.md）。
 */
export function unpackPolygons(p: PackedPolygons): { k: number; pts: Float64Array }[] {
  const out = new Array<{ k: number; pts: Float64Array }>(p.k.length)
  for (let i = 0; i < p.k.length; i++) out[i] = { k: p.k[i], pts: p.pts.subarray(p.offsets[i], p.offsets[i + 1]) }
  return out
}

function parsePolygons(json: ArrayBuffer): PackedPolygons {
  const data = JSON.parse(new TextDecoder().decode(json)) as { polygons?: { k: number; pts: number[] }[] }
  if (!Array.isArray(data?.polygons)) throw new Error('landuse.json に polygons がありません')
  return packPolygons(data.polygons)
}

// ---- 色分け面 ---------------------------------------------------------------

interface Bucket {
  k: number
  variant: number
  position: Grow<Float32Array>
  uv: Grow<Float32Array>
  color: Grow<Float32Array>
  index: Grow<Uint32Array>
}

function buildBuckets(polys: PackedPolygons, sample: (x: number, z: number) => number): LandUseBucketMesh[] {
  const buckets = new Map<number, Bucket>()
  const { k: kinds, offsets, pts } = polys
  for (let p = 0; p < kinds.length; p++) {
    // [x0, z0, x1, z1, ...]。続けて同じ点は1つにまとめる
    let contour: number[] = []
    let cx = 0, cz = 0
    for (let i = offsets[p]; i + 1 < offsets[p + 1]; i += 2) {
      const x = pts[i], z = pts[i + 1]
      cx += x
      cz += z
      const n = contour.length
      if (n === 0 || contour[n - 2] !== x || contour[n - 1] !== z) contour.push(x, z)
    }
    let n = contour.length / 2
    if (n < 3) continue
    cx /= n
    cz /= n
    // 面の中心から決定的にテクスチャの種類と明るさを選ぶ
    const h = Math.imul(Math.round(cx) | 0, 73856093) ^ Math.imul(Math.round(cz) | 0, 19349663)
    const variant = ((h >>> 8) % 3 + 3) % 3
    const tint = 0.88 + (((h >>> 16) % 100) / 100) * 0.2
    const base: [number, number, number] = [
      tint * (0.94 + (((h >>> 3) % 100) / 100) * 0.11),
      tint * (0.94 + (((h >>> 11) % 100) / 100) * 0.11),
      tint * (0.94 + (((h >>> 19) % 100) / 100) * 0.11),
    ]
    const k = kinds[p]
    const key = k * 3 + variant
    let b = buckets.get(key)
    if (!b) {
      buckets.set(key, (b = {
        k, variant, position: new Grow(f32), uv: new Grow(f32), color: new Grow(f32), index: new Grow(u32),
      }))
    }
    // 符号付き面積が0以上（時計回りでない）なら逆順にする
    let area = 0
    for (let a = n - 1, c = 0; c < n; a = c++) {
      area += contour[a * 2] * contour[c * 2 + 1] - contour[c * 2] * contour[a * 2 + 1]
    }
    if (!(area * 0.5 < 0)) {
      const rev = new Array<number>(contour.length)
      for (let i = 0; i < n; i++) {
        rev[i * 2] = contour[(n - 1 - i) * 2]
        rev[i * 2 + 1] = contour[(n - 1 - i) * 2 + 1]
      }
      contour = rev
    }
    // 終点が始点と同じなら落とす（ShapeUtils.triangulateShape と同じ）
    if (n > 2 && contour[(n - 1) * 2] === contour[0] && contour[(n - 1) * 2 + 1] === contour[1]) {
      contour.length -= 2
      n--
    }
    let faces: number[]
    try {
      faces = Earcut.triangulate(contour, [])
    } catch {
      continue
    }
    const first = b.position.length / 3
    b.position.reserve(n * 3)
    b.uv.reserve(n * 2)
    b.color.reserve(n * 3)
    b.index.reserve(faces.length)
    const pos = b.position.data, uv = b.uv.data, col = b.color.data, idx = b.index.data
    for (let i = 0; i < n; i++) {
      const x = contour[i * 2], z = contour[i * 2 + 1]
      let o = b.position.length
      pos[o] = x
      pos[o + 1] = sample(x, z) + 0.04
      pos[o + 2] = z
      b.position.length = o + 3
      o = b.uv.length
      uv[o] = x / TILE_M
      uv[o + 1] = z / TILE_M
      b.uv.length = o + 2
      const c = landUseVertexTint(k, x, z, base)
      o = b.color.length
      col[o] = c[0]
      col[o + 1] = c[1]
      col[o + 2] = c[2]
      b.color.length = o + 3
    }
    let w = b.index.length
    for (let f = 0; f + 2 < faces.length; f += 3) {
      const ia = faces[f], ib = faces[f + 1], ic = faces[f + 2]
      const ax = contour[ia * 2], ay = contour[ia * 2 + 1]
      const bx = contour[ib * 2], by = contour[ib * 2 + 1]
      const ccx = contour[ic * 2], ccy = contour[ic * 2 + 1]
      const crossY = (by - ay) * (ccx - ax) - (bx - ax) * (ccy - ay)
      if (Math.abs(crossY) < 1e-6) continue
      idx[w++] = first + ia
      idx[w++] = first + (crossY > 0 ? ib : ic)
      idx[w++] = first + (crossY > 0 ? ic : ib)
    }
    b.index.length = w
  }
  const out: LandUseBucketMesh[] = []
  for (const [key, b] of buckets) {
    buckets.delete(key) // 仕上げた分の作業領域から順に手放す
    if (b.index.length === 0) continue
    const position = b.position.finish()
    const normal = new Float32Array(position.length)
    for (let i = 1; i < normal.length; i += 3) normal[i] = 1
    out.push({
      k: b.k, variant: b.variant, position, normal, uv: b.uv.finish(), color: b.color.finish(),
      index: finishIndex(b.index), ...bounds(position),
    })
  }
  return out
}

/** BufferGeometry.setIndex(number[]) と同じ基準で 16bit / 32bit を選ぶ */
function finishIndex(index: Grow<Uint32Array>): Uint16Array | Uint32Array {
  for (let i = index.length - 1; i >= 0; i--) if (index.data[i] >= 65535) return index.finish()
  return new Uint16Array(index.data.subarray(0, index.length))
}

/** BufferGeometry の computeBoundingBox / computeBoundingSphere と同じ計算 */
function bounds(pos: Float32Array): Pick<LandUseBucketMesh, 'sphere' | 'box'> {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < pos.length; i += 3) {
    x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i])
    y0 = Math.min(y0, pos[i + 1]); y1 = Math.max(y1, pos[i + 1])
    z0 = Math.min(z0, pos[i + 2]); z1 = Math.max(z1, pos[i + 2])
  }
  const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5, cz = (z0 + z1) * 0.5
  let r2 = 0
  for (let i = 0; i < pos.length; i += 3) {
    const dx = cx - pos[i], dy = cy - pos[i + 1], dz = cz - pos[i + 2]
    r2 = Math.max(r2, dx * dx + dy * dy + dz * dz)
  }
  return { sphere: [cx, cy, cz, Math.sqrt(r2)], box: [x0, y0, z0, x1, y1, z1] }
}

// ---- コンテナ・クレーン -------------------------------------------------------

function hash01(x: number, z: number, k: number): number {
  let h = Math.imul(Math.round(x * 10) | 0, 374761393) ^ Math.imul(Math.round(z * 10) | 0, 668265263) ^ Math.imul(k, 974634211)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function pointInPoly(pts: Float64Array, x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/** 辺までの最短距離。limit 未満と分かった時点で打ち切る */
function distToEdge(pts: Float64Array, x: number, z: number, limit: number): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3]
    const dx = bx - ax, dz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-6)))
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)))
    if (best < limit) return best
  }
  return best
}

/** 配置の決め方と上限は world/LandUse.ts の buildYards と同じ */
function buildYards(polys: PackedPolygons, sample: (x: number, z: number) => number): LandUseYardBatch[] {
  const batches = new Map<string, { t: Grow<Float64Array>; c: Grow<Float32Array> }>()
  const palette = [0x2456a6, 0xb03a2e, 0x2e7d5b, 0xc96a1e, 0x6b7280, 0x7a3b69, 0x1f7a8c, 0x8c6d1f]
    .map((c) => new Color(c))
  let containers = 0
  let cranes = 0
  const push = (x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, color: Color) => {
    const key = `${Math.floor(x / 2000)}_${Math.floor(z / 2000)}`
    let b = batches.get(key)
    if (!b) batches.set(key, (b = { t: new Grow(f64, 70), c: new Grow(f32, 30) }))
    b.t.reserve(7)
    b.t.data.set([x, y, z, yaw, sx, sy, sz], b.t.length)
    b.t.length += 7
    b.c.reserve(3)
    b.c.data.set([color.r, color.g, color.b], b.c.length)
    b.c.length += 3
  }
  for (let p = 0; p < polys.k.length; p++) {
    if (polys.k[p] !== 2 || polys.offsets[p + 1] - polys.offsets[p] < 8) continue
    const pts = polys.pts.subarray(polys.offsets[p], polys.offsets[p + 1])
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    let area2 = 0, longLen = 0, longYaw = 0
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const x = pts[i], z = pts[i + 1]
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
      const j = (i + 2) % pts.length
      area2 += x * pts[j + 1] - pts[j] * z
      const dx = pts[j] - x, dz = pts[j + 1] - z
      const len = Math.hypot(dx, dz)
      if (len > longLen) { longLen = len; longYaw = Math.atan2(-dz, dx) }
    }
    const area = Math.abs(area2) / 2
    if (area < 12000 || maxX - minX < 70 || maxZ - minZ < 70) continue
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2
    const cos = Math.cos(-longYaw), sin = Math.sin(-longYaw)
    // コンテナ列（長辺方向にそろえた格子。辺から18m以上離れた点だけ）
    for (let gx = -Math.floor((maxX - minX) / 64) * 32; gx <= (maxX - minX) / 2 && containers < 3500; gx += 32) {
      for (let gz = -Math.floor((maxZ - minZ) / 64) * 32; gz <= (maxZ - minZ) / 2 && containers < 3500; gz += 32) {
        const x = cx + gx * cos - gz * sin
        const z = cz + gx * sin + gz * cos
        if (hash01(x, z, 1) > 0.42) continue
        if (!pointInPoly(pts, x, z) || distToEdge(pts, x, z, 18) < 18) continue
        const gy = sample(x, z)
        const levels = 1 + Math.floor(hash01(x, z, 2) * 3)
        const col = palette[Math.floor(hash01(x, z, 3) * palette.length)]
        for (let lv = 0; lv < levels; lv++) {
          push(x, gy + 1.3 + lv * 2.62, z, longYaw, 12.2, 2.6, 2.44, col.clone().multiplyScalar(0.85 + hash01(x, z, 10 + lv) * 0.3))
          containers++
        }
      }
    }
    // ガントリークレーン風フレーム（十分大きな面に最大1基、辺から45m以上）
    if (area > 60000 && cranes < 40 && hash01(cx, cz, 7) < 0.75) {
      outer: for (let gx = -90; gx <= 90; gx += 45) {
        for (let gz = -90; gz <= 90; gz += 45) {
          const x = cx + gx * cos - gz * sin
          const z = cz + gx * sin + gz * cos
          if (!pointInPoly(pts, x, z) || distToEdge(pts, x, z, 45) < 45) continue
          const gy = sample(x, z)
          const col = new Color(hash01(x, z, 8) < 0.5 ? 0x8a9299 : 0xc7a23a)
          const fx = Math.cos(longYaw), fz = -Math.sin(longYaw)
          const rx = -fz, rz = fx
          for (const a of [-16, 16]) for (const b of [-11, 11]) {
            push(x + fx * a + rx * b, gy + 14, z + fz * a + rz * b, longYaw, 1.4, 28, 1.4, col)
          }
          for (const b of [-11, 11]) push(x + rx * b, gy + 28.6, z + rz * b, longYaw, 36, 1.6, 1.6, col)
          push(x, gy + 30.2, z, longYaw, 1.8, 1.8, 52, col)
          push(x + rx * 14, gy + 28.8, z + rz * 14, longYaw, 3.2, 2.2, 3.2, col.clone().multiplyScalar(0.7))
          push(x + rx * 14, gy + 19, z + rz * 14, longYaw, 0.14, 17, 0.14, new Color(0x222528))
          push(x + rx * 14, gy + 10.2, z + rz * 14, longYaw, 12.2, 0.5, 2.44, col.clone().multiplyScalar(0.8))
          cranes++
          break outer
        }
      }
    }
  }
  return Array.from(batches.values(), (b) => ({ count: b.c.length / 3, transforms: b.t.finish(), colors: b.c.finish() }))
}

/** Worker タスク本体 */
export function buildLandUseMesh(p: BuildLandUsePayload): BuildLandUseResult {
  const polygons = parsePolygons(p.json)
  const sample = terrainSampler(p.terrain)
  const buckets = buildBuckets(polygons, sample)
  return { buckets, yards: buildYards(polygons, sample), polygons: p.wantPolygons ? polygons : null }
}
