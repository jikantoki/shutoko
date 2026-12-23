/**
 * 料金所ゾーンと建物の足元・三角形の重なり判定。
 *
 * PLATEAU が料金所キャノピー（＋料金所棟）を建物として拾った棟を
 * buildingGeometry が描かないための判定。点（重心・頂点）がゾーン内か
 * だけでは足りないことが実測で分かった（2026-12-24 玉川料金所・第三京浜）:
 * 両方向の車線をまたぐ細長い棟（高さ6.9m・足元581m²・長辺約58m）が、
 * 重心も頂点も狭いゾーンの外にあったため除外されず、車線を塞ぐ箱として
 * 残っていた。足元ポリゴンとゾーン矩形の重なり面積で見る。
 *
 * LOD1（棟ごと除外）は、重なりがゾーン面積の2割以上あるか、料金所の
 * 点そのものが足元の中にある場合だけ除外する。ゾーンの角に少しだけ
 * かかる隣の実在の棟まで丸ごと消さないため（玉川の棟は重なり約5割。
 * 周辺4タイルで重なり2%超の棟はこの1棟だけだった）。
 * LOD2（三角形ごと除外）は広げたゾーンと三角形が交われば消す
 * （重心だけでは大きな屋根三角形・壁の線分が残るため）。
 */
import { TOLL_BOOTHS, type TollBoothSpot } from './tollBoothsData.ts'

/** 料金所スポットの空間索引（100mセル）。足元・三角形の近くにある分だけ見る */
const CELL = 100
const grid = new Map<string, TollBoothSpot[]>()
for (const b of TOLL_BOOTHS) {
  const key = `${Math.floor(b.x / CELL)},${Math.floor(b.z / CELL)}`
  const list = grid.get(key)
  if (list) list.push(b)
  else grid.set(key, [b])
}

function spotsNear(minX: number, maxX: number, minZ: number, maxZ: number): TollBoothSpot[] {
  const out: TollBoothSpot[] = []
  for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
    for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
      const list = grid.get(`${gx},${gz}`)
      if (list) for (const b of list) out.push(b)
    }
  }
  return out
}

type Pt = [number, number]

/** スポット基準のローカル座標（along=進行方向、side=横）へ変換 */
function toLocal(b: TollBoothSpot, xs: ArrayLike<number>, zs: ArrayLike<number>): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < xs.length; i++) {
    const rx = xs[i] - b.x
    const rz = zs[i] - b.z
    out.push([rx * b.dx + rz * b.dz, -rx * b.dz + rz * b.dx])
  }
  return out
}

/** 多角形を axis 方向の半平面（<= val / >= val）で切り取る */
function clipHalf(poly: Pt[], axis: 0 | 1, val: number, keepLe: boolean): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i]
    const prev = poly[(i + poly.length - 1) % poly.length]
    const curIn = keepLe ? cur[axis] <= val : cur[axis] >= val
    const prevIn = keepLe ? prev[axis] <= val : prev[axis] >= val
    if (curIn !== prevIn) {
      const t = (val - prev[axis]) / (cur[axis] - prev[axis])
      out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t])
    }
    if (curIn) out.push(cur)
  }
  return out
}

/** ローカル多角形とゾーン矩形（半奥行き halfDepth・半幅 halfSide）の重なり面積 */
function overlapArea(local: Pt[], halfDepth: number, halfSide: number): number {
  let poly = clipHalf(local, 0, -halfDepth, false)
  poly = clipHalf(poly, 0, halfDepth, true)
  poly = clipHalf(poly, 1, -halfSide, false)
  poly = clipHalf(poly, 1, halfSide, true)
  if (poly.length < 3) return 0
  let area2 = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    area2 += p[0] * q[1] - q[0] * p[1]
  }
  return Math.abs(area2) / 2
}

/** 点が足元ポリゴンの中か（レイキャスト） */
function pointInPolygon(x: number, z: number, xs: ArrayLike<number>, zs: ArrayLike<number>): boolean {
  let inside = false
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if (zs[i] > z !== zs[j] > z && x < ((xs[j] - xs[i]) * (z - zs[i])) / (zs[j] - zs[i]) + xs[i]) {
      inside = !inside
    }
  }
  return inside
}

/**
 * 建物の足元が料金所ゾーン（狭い方。半奥行き10m・半幅＝道路幅/2+2.5m）を
 * 実質的に覆っているか。重なりがゾーン面積の2割以上、または料金所の点が
 * 足元の中にあれば true。LOD1 の棟ごと除外と当たり判定の除外に使う
 * （高さの条件は呼び出し側で見る）。
 */
export function footprintCoversTollZone(xs: ArrayLike<number>, zs: ArrayLike<number>): boolean {
  if (xs.length < 3) return false
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] < minX) minX = xs[i]
    if (xs[i] > maxX) maxX = xs[i]
    if (zs[i] < minZ) minZ = zs[i]
    if (zs[i] > maxZ) maxZ = zs[i]
  }
  // ゾーン矩形の対角（半奥行き10m・半幅は最大でも約12m）分だけ広げて候補を拾う
  for (const b of spotsNear(minX - 16, maxX + 16, minZ - 16, maxZ + 16)) {
    if (b.x >= minX && b.x <= maxX && b.z >= minZ && b.z <= maxZ && pointInPolygon(b.x, b.z, xs, zs)) {
      return true
    }
    const halfSide = b.width / 2 + 2.5
    const area = overlapArea(toLocal(b, xs, zs), 10, halfSide)
    if (area >= 0.2 * (20 * halfSide * 2)) return true
  }
  return false
}

/** 線分がローカル矩形（半奥行き halfDepth・半幅 halfSide）と交わるか */
function segmentHitsRect(a: Pt, b: Pt, halfDepth: number, halfSide: number): boolean {
  // Liang-Barsky
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  let t0 = 0
  let t1 = 1
  const checks: [number, number][] = [
    [-dx, a[0] + halfDepth],
    [dx, halfDepth - a[0]],
    [-dy, a[1] + halfSide],
    [dy, halfSide - a[1]],
  ]
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const t = q / p
      if (p < 0) {
        if (t > t1) return false
        if (t > t0) t0 = t
      } else {
        if (t < t0) return false
        if (t < t1) t1 = t
      }
    }
  }
  return true
}

/**
 * LOD2 の三角形（XZ平面への投影）が、広げた料金所ゾーン
 * （半奥行き12m・半幅＝道路幅/2+6m）と交わるか。屋根三角形は重なり面積、
 * 壁三角形は投影が線分になるため辺と矩形の交わりで見る。
 */
export function triangleHitsTollZoneWide(
  xs: [number, number, number],
  zs: [number, number, number],
): boolean {
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minZ = Math.min(...zs), maxZ = Math.max(...zs)
  for (const b of spotsNear(minX - 18, maxX + 18, minZ - 18, maxZ + 18)) {
    const halfSide = b.width / 2 + 6
    const local = toLocal(b, xs, zs)
    if (overlapArea(local, 12, halfSide) > 0.01) return true
    for (let i = 0; i < 3; i++) {
      if (segmentHitsRect(local[i], local[(i + 1) % 3], 12, halfSide)) return true
    }
  }
  return false
}
