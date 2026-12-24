/**
 * Worker で実際に処理できる計算タスク群。
 *
 * すべて「TypedArray を受け取り TypedArray を返す」純粋関数で、
 * Worker 内でも inline フォールバックでも同じ関数を実行する。
 * だから結果は経路によらず一致する（tools/test-r2-workers-pool.ts で検証）。
 * 入力バッファは transfer で渡す前提（呼び側では detach される）。
 * 残したい入力はコピーしてから渡すこと。
 */
import { buildLandUseMesh } from './landUseMesh.ts'
import { collectTransferables } from './types.ts'

// ---- 1. 大量座標変換 -------------------------------------------------------
// 緯度経度由来の大きな座標を、原点相対の Float32 へ落とす用途。
// Float64 のまま描画へ渡すと精度が落ちるため、タイル原点を引いてから変換する。

export interface TransformCoordsPayload {
  /** [x0,y0,x1,y1,...] Float64 */
  coords: Float64Array
  /** アフィン変換 [a,b,c,d] : x' = a*x + b*y, y' = c*x + d*y */
  matrix: [number, number, number, number]
  /** 変換後に引く原点 [ox,oy]（タイル原点など） */
  origin: [number, number]
}

export interface TransformCoordsResult {
  coords: Float32Array
  count: number
}

export function transformCoords(p: TransformCoordsPayload): TransformCoordsResult {
  const src = p.coords
  const count = Math.floor(src.length / 2)
  const out = new Float32Array(count * 2)
  const [a, b, c, d] = p.matrix
  const [ox, oy] = p.origin
  for (let i = 0; i < count; i++) {
    const x = src[i * 2]
    const y = src[i * 2 + 1]
    out[i * 2] = a * x + b * y - ox
    out[i * 2 + 1] = c * x + d * y - oy
  }
  return { coords: out, count }
}

// ---- 2. 空間インデックス構築 / 地点グループ化 -------------------------------
// 点群をセル単位にまとめ、セル順に並んだ添字列を返す。
// 店舗・施設・バス停などの「タイル内グループ化」の土台。

export interface GroupPointsPayload {
  /** [x0,z0,x1,z1,...] */
  points: Float32Array
  cellSize: number
  /** セル座標の原点 */
  originX: number
  originZ: number
}

export interface GroupPointsResult {
  /** セル順に並んだ点の添字 */
  order: Uint32Array
  /** セルキー（cx, cz の組を1つに詰めたもの。cells[i] が i 番目のセル） */
  cellKeys: Int32Array
  /** 各セルの開始位置（長さ = セル数+1） */
  cellOffsets: Uint32Array
  cellCount: number
}

export function groupPointsByCell(p: GroupPointsPayload): GroupPointsResult {
  const count = Math.floor(p.points.length / 2)
  const cellOf = new Int32Array(count * 2)
  const buckets = new Map<string, number[]>()
  for (let i = 0; i < count; i++) {
    const cx = Math.floor((p.points[i * 2] - p.originX) / p.cellSize)
    const cz = Math.floor((p.points[i * 2 + 1] - p.originZ) / p.cellSize)
    cellOf[i * 2] = cx
    cellOf[i * 2 + 1] = cz
    const key = `${cx},${cz}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = []
      buckets.set(key, bucket)
    }
    bucket.push(i)
  }
  // セル順序を決定的にする（cz, cx の昇順）
  const cells = [...buckets.entries()]
    .map(([key, idx]) => {
      const [cx, cz] = key.split(',').map(Number)
      return { cx, cz, idx }
    })
    .sort((u, v) => u.cz - v.cz || u.cx - v.cx)
  const order = new Uint32Array(count)
  const cellKeys = new Int32Array(cells.length * 2)
  const cellOffsets = new Uint32Array(cells.length + 1)
  let pos = 0
  cells.forEach((cell, ci) => {
    cellKeys[ci * 2] = cell.cx
    cellKeys[ci * 2 + 1] = cell.cz
    cellOffsets[ci] = pos
    for (const i of cell.idx) order[pos++] = i
  })
  cellOffsets[cells.length] = pos
  return { order, cellKeys, cellOffsets, cellCount: cells.length }
}

// ---- 3. メッシュ生成（箱の集合 → 頂点/法線/インデックス） ------------------
// 建物 LOD1 の「豆腐」や駐車車両・小物の配置計画を描画用メッシュへ。
// 1箱 = 24頂点（面ごとに法線を分ける）/ 36インデックス。

export interface BuildBoxMeshPayload {
  /** 1箱6要素 [cx, cz, width, depth, height, baseY] */
  boxes: Float32Array
}

export interface BuildBoxMeshResult {
  position: Float32Array
  normal: Float32Array
  index: Uint32Array
  boxCount: number
}

const BOX_FACES: { n: [number, number, number]; corners: [number, number, number][] }[] = [
  // 上面 (+Y)
  { n: [0, 1, 0], corners: [[-1, 1, -1], [-1, 1, 1], [1, 1, 1], [1, 1, -1]] },
  // 北 (-Z)
  { n: [0, 0, -1], corners: [[-1, 0, -1], [1, 0, -1], [1, 1, -1], [-1, 1, -1]] },
  // 南 (+Z)
  { n: [0, 0, 1], corners: [[1, 0, 1], [-1, 0, 1], [-1, 1, 1], [1, 1, 1]] },
  // 西 (-X)
  { n: [-1, 0, 0], corners: [[-1, 0, 1], [-1, 0, -1], [-1, 1, -1], [-1, 1, 1]] },
  // 東 (+X)
  { n: [1, 0, 0], corners: [[1, 0, -1], [1, 0, 1], [1, 1, 1], [1, 1, -1]] },
  // 下面 (-Y)
  { n: [0, -1, 0], corners: [[-1, 0, 1], [-1, 0, -1], [1, 0, -1], [1, 0, 1]] },
]

export function buildBoxMesh(p: BuildBoxMeshPayload): BuildBoxMeshResult {
  const boxCount = Math.floor(p.boxes.length / 6)
  const position = new Float32Array(boxCount * 24 * 3)
  const normal = new Float32Array(boxCount * 24 * 3)
  const index = new Uint32Array(boxCount * 36)
  for (let b = 0; b < boxCount; b++) {
    const cx = p.boxes[b * 6]
    const cz = p.boxes[b * 6 + 1]
    const hw = p.boxes[b * 6 + 2] / 2
    const hd = p.boxes[b * 6 + 3] / 2
    const h = p.boxes[b * 6 + 4]
    const baseY = p.boxes[b * 6 + 5]
    let v = b * 24
    let ii = b * 36
    for (const face of BOX_FACES) {
      const start = v
      for (const [sx, sy, sz] of face.corners) {
        position[v * 3] = cx + sx * hw
        position[v * 3 + 1] = baseY + sy * h
        position[v * 3 + 2] = cz + sz * hd
        normal[v * 3] = face.n[0]
        normal[v * 3 + 1] = face.n[1]
        normal[v * 3 + 2] = face.n[2]
        v++
      }
      index[ii++] = start
      index[ii++] = start + 1
      index[ii++] = start + 2
      index[ii++] = start
      index[ii++] = start + 2
      index[ii++] = start + 3
    }
  }
  return { position, normal, index, boxCount }
}

// ---- 4. 地形勾配計算 --------------------------------------------------------
// 高さグリッドから法線と勾配の大きさを求める（地形メッシュ・道路勾配の土台）。

export interface TerrainGradientPayload {
  heights: Float32Array
  width: number
  height: number
  cellSize: number
}

export interface TerrainGradientResult {
  /** 頂点法線 [nx,ny,nz,...] */
  normals: Float32Array
  /** 勾配の大きさ（rise/run） */
  slope: Float32Array
}

export function terrainGradient(p: TerrainGradientPayload): TerrainGradientResult {
  const { heights, width: w, height: h, cellSize } = p
  if (heights.length < w * h) throw new Error(`heights が不足しています: ${heights.length} < ${w * h}`)
  const normals = new Float32Array(w * h * 3)
  const slope = new Float32Array(w * h)
  const at = (x: number, y: number): number => {
    const cx = Math.min(w - 1, Math.max(0, x))
    const cy = Math.min(h - 1, Math.max(0, y))
    return heights[cy * w + cx]
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = (at(x + 1, y) - at(x - 1, y)) / (2 * cellSize)
      const gz = (at(x, y + 1) - at(x, y - 1)) / (2 * cellSize)
      const inv = 1 / Math.hypot(gx, 1, gz)
      const i = y * w + x
      normals[i * 3] = -gx * inv
      normals[i * 3 + 1] = inv
      normals[i * 3 + 2] = -gz * inv
      slope[i] = Math.hypot(gx, gz)
    }
  }
  return { normals, slope }
}

// ---- 5. バイナリデコード（地点レコード → SoA） ------------------------------
// レコード形式: [x f32][z f32][type u16][flags u16] = 12B/件、リトルエンディアン。
// 地点データ（店舗・施設等）のタイル読み込みをメインスレッドから外す用途。

export const POINT_RECORD_BYTES = 12

export interface DecodePointsPayload {
  buffer: ArrayBuffer
}

export interface DecodePointsResult {
  x: Float32Array
  z: Float32Array
  type: Uint16Array
  flags: Uint16Array
  count: number
}

export function decodePoints(p: DecodePointsPayload): DecodePointsResult {
  const count = Math.floor(p.buffer.byteLength / POINT_RECORD_BYTES)
  const view = new DataView(p.buffer)
  const x = new Float32Array(count)
  const z = new Float32Array(count)
  const type = new Uint16Array(count)
  const flags = new Uint16Array(count)
  for (let i = 0; i < count; i++) {
    const off = i * POINT_RECORD_BYTES
    x[i] = view.getFloat32(off, true)
    z[i] = view.getFloat32(off + 4, true)
    type[i] = view.getUint16(off + 8, true)
    flags[i] = view.getUint16(off + 10, true)
  }
  return { x, z, type, flags, count }
}

/** テスト・ベンチ用の地点レコード生成（decodePoints の逆）。 */
export function encodePoints(x: Float32Array, z: Float32Array, type: Uint16Array, flags: Uint16Array): ArrayBuffer {
  const count = x.length
  const buffer = new ArrayBuffer(count * POINT_RECORD_BYTES)
  const view = new DataView(buffer)
  for (let i = 0; i < count; i++) {
    const off = i * POINT_RECORD_BYTES
    view.setFloat32(off, x[i], true)
    view.setFloat32(off + 4, z[i], true)
    view.setUint16(off + 8, type[i], true)
    view.setUint16(off + 10, flags[i], true)
  }
  return buffer
}

// ---- レジストリ --------------------------------------------------------------

export type TaskKind =
  | 'transformCoords'
  | 'groupPointsByCell'
  | 'buildBoxMesh'
  | 'terrainGradient'
  | 'decodePoints'
  | 'buildLandUseMesh'

export const TASK_HANDLERS: Record<string, (payload: never) => unknown> = {
  transformCoords: transformCoords as (payload: never) => unknown,
  groupPointsByCell: groupPointsByCell as (payload: never) => unknown,
  buildBoxMesh: buildBoxMesh as (payload: never) => unknown,
  terrainGradient: terrainGradient as (payload: never) => unknown,
  decodePoints: decodePoints as (payload: never) => unknown,
  // 6. 土地利用の色分け面（中身は landUseMesh.ts、呼び方は landUse.ts）
  buildLandUseMesh: buildLandUseMesh as (payload: never) => unknown,
}

/**
 * タスクを1件実行する。Worker エントリと inline フォールバックの共通経路。
 * 戻り値の transfer は結果中の ArrayBuffer 一覧（ゼロコピー返却用）。
 */
export function executeTask(kind: string, payload: unknown): { result: unknown; transfer: ArrayBuffer[]; computeMs: number } {
  const handler = TASK_HANDLERS[kind]
  if (!handler) throw new Error(`未知のタスク種別です: ${kind}`)
  const started = performance.now()
  const result = handler(payload as never)
  return { result, transfer: collectTransferables(result), computeMs: performance.now() - started }
}
