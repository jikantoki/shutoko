/**
 * 建物タイルから、描画用の形状データを作る。
 * ふだんは Web Worker（buildingWorker.ts）で動かし、Worker が使えない環境ではメインの処理で動かす。
 *
 *   BLU1（LOD1）… 足元の形＋高さから「豆腐」を組み立てる（用途クラス＋建物分類付き）
 *   BLU3（LOD2）… 変換ツールが作った三角形をそのまま使う（位置は 2cm 単位の整数）
 *   旧形式 BLD1 / BLD2（用途なし）・BLU2（分類なし）も読める。
 *   分類が無い旧データは用途と高さ・足元面積から推定する（確度C）
 *
 * 窓の位置はシェーダーで「面の向き」と位置から計算する。面の向き（法線）はここで三角形から求める。
 * （シェーダーで位置の変化から求めると、座標が大きい場所で誤差が出て窓がザラつくため）
 * seed = 建物の高さ(m) × 256 + 乱数上位4bit × 16 + 用途クラス(0〜11)。外壁パターンを選ぶのに使う。
 * seed2 = 建物ごとの16bit値。上位3bitが建物分類（一軒家／アパート寄り／
 * マンション寄り／その他）、次の2bitが規模、次の5bitが公共施設詳細分類
 * （R4 Muse52。LOD1は用途フィールド bits11-15、LOD2/旧データは用途6/7/8から
 * 汎用公共施設を導く）、残り6bitが乱数。
 * seed の乱数が4bit（16通り）しかなく壁色・窓格子の位相が繰り返して見えたため、
 * 足元の外接矩形の中心から作って足した。
 * データ形式は変えず、形状づくりのときに生成する。LOD1 は足元の外接矩形、
 * LOD2 は三角形でつながった頂点の塊（≒1棟）の外接矩形から作るので、
 * 中心が1m単位で一致する限り LOD 切替でも同じ値になる。
 *
 * 航空写真の平均色（P5、2026-12-26）: タイル末尾の append-only trailer
 * （packages/shared/src/aerialTint.ts。LOD1 は建物ごと、LOD2 は頂点ごとの
 * 壁・屋根 RGB565）を頂点属性 aerial へ配る。trailer の無い旧データは
 * 全頂点 0（色なし）で、シェーダーが手続き色へフォールバックする。
 * 旧クライアントは trailer を読まないので、新データでもそのまま表示できる。
 */
import { ShapeUtils, Vector2 } from 'three'
import { insideLandmarkHide } from './landmarkRegistry.ts'
import { insideTollBoothZone, TOLL_BOOTHS } from './tollBoothsData.ts'
import { footprintCoversTollZone, triangleHitsTollZoneWide } from './tollZone.ts'
import { insideRoadStructure, isRoadStructureBuilding } from './roadStructuresData.ts'
import {
  buildingScale,
  classifyBuilding,
  packSeed2,
  unpackUsageField,
} from '../../../../../packages/shared/src/buildingClass.ts'
import { kindFromUsage } from '../../../../../packages/shared/src/publicFacility.ts'
import {
  openingStyleFor,
  packFacadeSegments,
  type FacadeSegment,
} from './facadeRelief.ts'
import {
  AERIAL_KIND_PER_BUILDING,
  AERIAL_KIND_PER_VERTEX,
  parseAerialTrailer,
} from '../../../../../packages/shared/src/aerialTint.ts'

export interface BuildingRequest {
  key: string
  buffer: ArrayBuffer
  /** Worker内待ちの2枚目以降だけ、処理開始を通知させる（滞留判定を正確にする） */
  ack?: boolean
}

/** Worker からの返答。形状づくりに失敗したタイルは error だけを返す
 * （1枚の破損タイルで Worker 全体を無効化しないため。2026-12-24） */
export type BuildingResponse =
  | BuildingResult
  | { key: string; error: string }
  | { key: string; started: true }

export interface BuildingResult {
  key: string
  count: number
  /** LOD1 は Float32（m）、LOD2 は Uint16（2cm 単位。scale と origin で戻す） */
  position: Float32Array | Uint16Array
  /** 面の向き（-32767〜32767 で -1〜1） */
  normal: Int16Array
  seed: Uint16Array
  /** 上位3bit分類＋2bit規模＋5bit公共施設詳細分類＋6bit乱数（R4 Muse52） */
  seed2: Uint16Array
  /** 航空写真の平均色（P5）: 頂点ごとに (壁 RGB565, 屋根 RGB565)。0 は色なし */
  aerial: Uint16Array
  index: Uint32Array
  /** Uint16 の位置を m に戻すための倍率と原点（LOD1 は 1 と 0） */
  scale: number
  /** 位置の原点（m）。タイルの近くを原点にして、座標を小さく保つ */
  originX: number
  originZ: number
  /** 屋上の航空障害灯（高さ60m以上の建物）: x, y, z の並び */
  beacons: Float32Array
  /** 屋上設備の置き場所（LOD1 のみ）: 中心x, 屋上高さ, 中心z, 乱数, 中心から壁までの最短距離 の並び */
  rooftops: Float32Array
  /**
   * 近距離ファサードレリーフ（G5）の壁面（LOD2 のみ）:
   * facadeRelief.ts の FACADE_SEGMENT_STRIDE ごとに1面。
   * 地面に接する垂直な壁の下辺で、外向きが確かな面だけ。
   */
  facades: Float32Array
}

/**
 * 料金所ゾーン判定の事前絞り込み（2026-12-24）。
 * insideTollBoothZone は料金所446件を毎回全走査するため、三角形・頂点ごとに
 * 呼ぶと LOD2 タイル1枚で数万回×446件になる。100mセルの索引で
 * 「半径 r 以内に料金所があるか」だけ先に見て、無ければ判定自体を省く。
 * insideTollBoothZone は広い方でも中心から40m（r2=1600）、狭い方は30m
 * （r2=900）より遠い料金所を対象外にするので、結果は変わらない。
 */
const TOLL_CELL = 100
let tollGrid: Map<number, number[]> | null = null
function tollNear(x: number, z: number, r: number): boolean {
  if (!tollGrid) {
    tollGrid = new Map()
    for (let i = 0; i < TOLL_BOOTHS.length; i++) {
      const b = TOLL_BOOTHS[i]
      const k = (Math.floor(b.x / TOLL_CELL) + 32768) * 65536 + (Math.floor(b.z / TOLL_CELL) + 32768)
      const list = tollGrid.get(k)
      if (list) list.push(i)
      else tollGrid.set(k, [i])
    }
  }
  const r2 = r * r
  for (let gx = Math.floor((x - r) / TOLL_CELL); gx <= Math.floor((x + r) / TOLL_CELL); gx++) {
    for (let gz = Math.floor((z - r) / TOLL_CELL); gz <= Math.floor((z + r) / TOLL_CELL); gz++) {
      const list = tollGrid.get((gx + 32768) * 65536 + (gz + 32768))
      if (!list) continue
      for (const i of list) {
        const dx = TOLL_BOOTHS[i].x - x
        const dz = TOLL_BOOTHS[i].z - z
        if (dx * dx + dz * dz <= r2) return true
      }
    }
  }
  return false
}

/**
 * 建物ごとの乱数（0〜255）。足元の中心から決めるので、LOD1 と LOD2 で同じ外壁パターンになる。
 * （tools/plateau/convert-bldg.ts の buildingRandom と同じ計算）
 */
function buildingRandom(xs: number[], zs: number[]): number {
  let cx = 0, cz = 0
  const n = xs.length
  for (let i = 0; i < n; i++) {
    cx += Math.fround(xs[i])
    cz += Math.fround(zs[i])
  }
  const h = Math.imul(Math.round(cx / n) | 0, 73856093) ^ Math.imul(Math.round(cz / n) | 0, 19349663)
  return (Math.imul(h ^ (h >>> 13), 1274126177) >>> 24) & 255
}

/**
 * LOD切替で同じ建物が同じ外壁パターンになるための乱数4bit（2026-12-25）。
 * BLU3（LOD2）の seed には buildingRandom の1bitしか残っていないため、
 * LOD2 は高さ・用途・分類から乱数4bitを作り直している。LOD1 の _h 層
 * （LOD2 がある建物の遠景）も同じ式にそろえることで、切替境界で
 * style（外壁パターン・色）が跳ばないようにする。実タイル4枚の計測では
 * 従来は一致率3〜8%（ほぼ全棟で切替時にパターンが変わっていた）。
 * seed2 の乱数は LOD2 では面の塊単位で棟内でも変わるため使わない。
 */
function lodSwitchRand4(height: number, usage: number, cls: number): number {
  return (height * 7 + usage * 5 + cls * 3) & 15
}

/**
 * 建物ごとの16bit乱数。足元の外接矩形の中心（1m単位に丸める）から決める。
 * LOD1（足元の形）と LOD2（三角形の塊）で中心がそろえば同じ値になる。
 */
function buildingSeed2(cx: number, cz: number): number {
  let h = Math.imul(Math.round(cx) | 0, 73856093) ^ Math.imul(Math.round(cz) | 0, 19349663)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return h & 0xffff
}

/**
 * LOD2 の頂点ごとに seed2 を付ける。三角形でつながった頂点の塊を1棟とみなし、
 * その外接矩形の中心から乱数を決める（隣と頂点を共有する棟はまとめて1つになる）。
 */
function lod2Seed2(position: Uint16Array, index: Uint32Array, originX: number, originZ: number, clsScale: Uint16Array): Uint16Array {
  const vc = position.length / 3
  const parent = new Int32Array(vc)
  for (let i = 0; i < vc; i++) parent[i] = i
  const find = (a: number): number => {
    let r = a
    while (parent[r] !== r) r = parent[r]
    while (parent[a] !== r) { const nxt = parent[a]; parent[a] = r; a = nxt }
    return r
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    const ra = find(index[t]), rb = find(index[t + 1]), rc = find(index[t + 2])
    if (ra !== rb) parent[rb] = ra
    if (ra !== rc) parent[rc] = ra
  }
  const bounds = new Map<number, [number, number, number, number]>()
  for (let i = 0; i < vc; i++) {
    const r = find(i)
    const x = position[i * 3] * 0.02 + originX
    const z = position[i * 3 + 2] * 0.02 + originZ
    const b = bounds.get(r)
    if (!b) bounds.set(r, [x, x, z, z])
    else { if (x < b[0]) b[0] = x; if (x > b[1]) b[1] = x; if (z < b[2]) b[2] = z; if (z > b[3]) b[3] = z }
  }
  const out = new Uint16Array(vc)
  const cache = new Map<number, number>()
  for (let i = 0; i < vc; i++) {
    const r = find(i)
    let v = cache.get(r)
    if (v === undefined) {
      const b = bounds.get(r)!
      v = buildingSeed2((b[0] + b[1]) / 2, (b[2] + b[3]) / 2)
      cache.set(r, v)
    }
    out[i] = clsScale[i] | (v & 0x3f)
  }
  return out
}

/**
 * ファサードレリーフ（G5）用の壁面を LOD2 三角形から抜き出す。
 * 対象は「地面（y≦0.4m）に接する下辺を持ち、反対の頂点が2.6m以上に
 * ある垂直な壁」の三角形だけ。斜めの屋根・庇状の面・浮いた面は除く。
 * 外向きは三角形の巻き方向だけでは信用せず、建物（三角形の塊）の
 * 外接矩形中心から壁面中心へ向かう方向と法線を突き合わせる。
 * 中心から見て横向き（内庭の壁・L字の入隅など向きが曖昧）な面は
 * 捨てる。低層（3.2〜15m）以外もここで落として転送量を抑える。
 */
const FACADE_SEGMENT_CAP = 5000
function extractFacades(
  position: Uint16Array, index: Uint32Array, seed: Uint16Array,
  clsScale: Uint16Array, aerial: Uint16Array,
  originX: number, originZ: number,
): Float32Array {
  // 低層（G5）も開口対象（K11: style15/16）も無いタイルでは塊づくり自体を省く
  let hasCandidate = false
  for (let i = 0; i < seed.length; i++) {
    const h = Math.floor(seed[i] / 256)
    if (h >= 3.2 && h <= 15) { hasCandidate = true; break }
    if (openingStyleFor({
      usage: seed[i] & 15, height: h,
      cls: (clsScale[i] >> 13) & 7, scale: (clsScale[i] >> 11) & 3,
    }) !== 0) { hasCandidate = true; break }
  }
  if (!hasCandidate) return new Float32Array(0)
  // 建物の塊は「位置が一致する頂点」でつなぐ。LOD2 は面ごとに頂点が
  // 分かれていることがあり、頂点番号だけでつなぐと壁1面が1塊になって
  // 中心が壁面の上に来てしまう（外向きを判定できない）。
  const vc = position.length / 3
  const parent = new Int32Array(vc)
  for (let i = 0; i < vc; i++) parent[i] = i
  const find = (a: number): number => {
    let r = a
    while (parent[r] !== r) r = parent[r]
    while (parent[a] !== r) { const nxt = parent[a]; parent[a] = r; a = nxt }
    return r
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let t = 0; t + 2 < index.length; t += 3) {
    union(index[t], index[t + 1])
    union(index[t], index[t + 2])
  }
  const byPos = new Map<number, number>()
  for (let i = 0; i < vc; i++) {
    const key = (position[i * 3] * 65536 + position[i * 3 + 1]) * 65536 +
      position[i * 3 + 2]
    const prev = byPos.get(key)
    if (prev === undefined) byPos.set(key, i)
    else union(prev, i)
  }
  const bounds = new Map<number, [number, number, number, number]>()
  for (let i = 0; i < vc; i++) {
    const r = find(i)
    const x = position[i * 3] * 0.02 + originX
    const z = position[i * 3 + 2] * 0.02 + originZ
    const b = bounds.get(r)
    if (!b) bounds.set(r, [x, x, z, z])
    else {
      if (x < b[0]) b[0] = x
      if (x > b[1]) b[1] = x
      if (z < b[2]) b[2] = z
      if (z > b[3]) b[3] = z
    }
  }
  const segs: FacadeSegment[] = []
  const px = (v: number) => position[v * 3] * 0.02 + originX
  const py = (v: number) => position[v * 3 + 1] * 0.02
  const pz = (v: number) => position[v * 3 + 2] * 0.02 + originZ
  for (let t = 0; t + 2 < index.length && segs.length < FACADE_SEGMENT_CAP; t += 3) {
    const v = [index[t], index[t + 1], index[t + 2]]
    const height = Math.floor(seed[v[0]] / 256)
    const lowRise = height >= 3.2 && height <= 15
    if (!lowRise && openingStyleFor({
      usage: seed[v[0]] & 15, height,
      cls: (clsScale[v[0]] >> 13) & 7, scale: (clsScale[v[0]] >> 11) & 3,
    }) === 0) continue
    // 地面に接する辺（両端 y≦0.4m）で最も長いものを下辺とする
    let bottom: [number, number] | null = null
    let bottomLen = 0
    let topY = 0
    for (let k = 0; k < 3; k++) {
      const a = v[k]
      const b = v[(k + 1) % 3]
      topY = Math.max(topY, py(a))
      if (py(a) <= 0.4 && py(b) <= 0.4) {
        const len = Math.hypot(px(b) - px(a), pz(b) - pz(a))
        if (len > bottomLen) {
          bottomLen = len
          bottom = [a, b]
        }
      }
    }
    if (!bottom || bottomLen < 2.2 || bottomLen > 60 || topY < 2.6) continue
    // 三角形の法線（巻き方向由来）。垂直な壁だけ残す
    const [a, b, c] = v
    const ux = px(b) - px(a), uy = py(b) - py(a), uz = pz(b) - pz(a)
    const vx = px(c) - px(a), vy = py(c) - py(a), vz = pz(c) - pz(a)
    let nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const nl = Math.hypot(nx, ny, nz)
    if (nl === 0 || Math.abs(ny) / nl > 0.15) continue
    const hl = Math.hypot(nx, nz)
    if (hl === 0) continue
    nx /= hl
    nz /= hl
    // 法線が下辺とほぼ直交していない面は壁として扱わない
    const tx = (px(bottom[1]) - px(bottom[0])) / bottomLen
    const tz = (pz(bottom[1]) - pz(bottom[0])) / bottomLen
    if (Math.abs(tx * nx + tz * nz) > 0.2) continue
    const mx = (px(bottom[0]) + px(bottom[1])) / 2
    const mz = (pz(bottom[0]) + pz(bottom[1])) / 2
    const bd = bounds.get(find(v[0]))
    if (!bd) continue
    const cx = (bd[0] + bd[1]) / 2
    const cz = (bd[2] + bd[3]) / 2
    const dx = mx - cx
    const dz = mz - cz
    const dist = Math.hypot(dx, dz)
    // 建物中心から壁への方向と法線がそろわない面は向きが曖昧なので捨てる。
    // 逆向き（巻きが内向き）なら法線を反転して外向きにそろえる
    const align = dist > 0 ? (dx * nx + dz * nz) / dist : 0
    if (dist < 1.2 || Math.abs(align) < 0.3) continue
    if (align < 0) {
      nx = -nx
      nz = -nz
    }
    segs.push({
      x1: px(bottom[0]), z1: pz(bottom[0]),
      x2: px(bottom[1]), z2: pz(bottom[1]),
      nx, nz,
      wallTop: Math.min(topY, height),
      height,
      usage: seed[v[0]] & 15,
      cls: (clsScale[v[0]] >> 13) & 7,
      scale: (clsScale[v[0]] >> 11) & 3,
      aerialWall: aerial[bottom[0] * 2],
      cx, cz,
    })
  }
  return packFacadeSegments(segs)
}

export function buildTile(key: string, buffer: ArrayBuffer): BuildingResult {
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4))
  const r =
    magic === 'BLD2' || magic === 'BLU2' || magic === 'BLU3'
      ? buildLod2(key, buffer, magic)
      : buildLod1(key, buffer, magic === 'BLU1')
  r.normal = computeNormals(r.position, r.index)
  return r
}

/**
 * 三角形の向きを頂点に配る。頂点は面（多角形）ごとに別々なので、結果はその面の向きになる。
 */
function computeNormals(pos: ArrayLike<number>, idx: Uint32Array): Int16Array {
  const vc = pos.length / 3
  const acc = new Float32Array(vc * 3)
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    // 外積（長さ＝面積の2倍。大きい三角形ほど重く数える）
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    acc[a] += nx; acc[a + 1] += ny; acc[a + 2] += nz
    acc[b] += nx; acc[b + 1] += ny; acc[b + 2] += nz
    acc[c] += nx; acc[c + 1] += ny; acc[c + 2] += nz
  }
  const out = new Int16Array(vc * 3)
  for (let i = 0; i < vc; i++) {
    const x = acc[i * 3], y = acc[i * 3 + 1], z = acc[i * 3 + 2]
    const l = Math.hypot(x, y, z) || 1
    out[i * 3] = Math.round((x / l) * 32767)
    out[i * 3 + 1] = Math.round((y / l) * 32767)
    out[i * 3 + 2] = Math.round((z / l) * 32767)
  }
  return out
}

function buildLod2(key: string, buffer: ArrayBuffer, magic: string): BuildingResult {
  const dv = new DataView(buffer)
  const count = dv.getUint32(4, true)
  const originX = dv.getFloat32(8, true)
  const originZ = dv.getFloat32(12, true)
  const vc = dv.getUint32(16, true)
  const ic = dv.getUint32(20, true)
  const bc = dv.getUint32(24, true)
  let o = 28
  const position = new Uint16Array(buffer.slice(o, o + vc * 6))
  o += vc * 6
  const seed = new Uint16Array(buffer.slice(o, o + vc * 2))
  // 頂点ごとの分類・規模（seed2 の上位ビットへ詰める分）
  const clsScale = new Uint16Array(vc)
  if (magic === 'BLD2') {
    // 旧形式は乱数の下位4bitが用途ではないので、不明（0）にそろえる
    for (let i = 0; i < vc; i++) seed[i] &= 0xfff0
  }
  for (let i = 0; i < vc; i++) {
    const height = Math.floor(seed[i] / 256)
    const usage = seed[i] & 15
    let cls: number
    if (magic === 'BLU3') {
      // BLU3 の seed 下位: 乱数1bit × 128 + 分類3bit × 16 + 用途
      cls = (seed[i] >> 4) & 7
    } else {
      // BLU2 / BLD2 は分類が無いため用途と高さから推定する（確度C）
      cls = classifyBuilding({ usage, usageKnown: false, height, area: 0 }).cls
    }
    // LOD2 タイルには詳細分類の空きbitが無いため、用途6/7/8から汎用公共施設を
    // 導く（既存データでも学校/庁舎/汎用公共の外観になる。詳細はLOD1側の
    // 用途フィールド bits11-15 とデータ再生成で入る）
    const publicKind = kindFromUsage(usage)?.kind ?? 0
    clsScale[i] = packSeed2(0, cls, buildingScale(height, 0), publicKind)
    // シェーダー側の seed 解釈（乱数4bit × 16 + 用途）にそろえ直す。
    // 乱数4bitは分類で上書きされていた分を作り直す（_h 層と共通の式）
    seed[i] = height * 256 + lodSwitchRand4(height, usage, cls) * 16 + usage
  }
  o += vc * 2
  if (o % 4) o += 4 - (o % 4)
  let index = new Uint32Array(buffer.slice(o, o + ic * 4))
  // ランドマーク登録簿の hide 楕円内にある三角形は描かない
  // （東京タワー・都庁など、型別生成器で作り直す建物と二重にしないため）。
  // 料金所ゾーン内の三角形も描かない（PLATEAU が料金所キャノピーを建物として
  // 拾って車線に被る分。料金所の見た目は TollBooths.ts が専用に作る）。
  // 高架・JCT の構造物そのものを建物として拾った棟（roadStructuresData.ts。
  // 京橋JCT付近・銀座南・八重洲など）の三角形も描かない
  {
    // 除外が無いタイルで全三角形を number[] に積み直さないよう、残すかどうかだけを
    // 1バイト/三角形のマスクに記録し、除外があったときだけ index を作り直す
    const triCount = Math.floor(index.length / 3)
    const keepMask = new Uint8Array(triCount)
    let keptTris = 0
    // 料金所判定用の三角形座標（毎回配列を作らない）
    const triXs: [number, number, number] = [0, 0, 0]
    const triZs: [number, number, number] = [0, 0, 0]
    for (let t = 0; t + 2 < index.length; t += 3) {
      let cx = 0
      let cz = 0
      let maxY = 0
      for (let k = 0; k < 3; k++) {
        const vi = index[t + k] * 3
        cx += position[vi] * 0.02 + originX
        cz += position[vi + 2] * 0.02 + originZ
        const y = position[vi + 1] * 0.02
        if (y > maxY) maxY = y
      }
      cx /= 3
      cz /= 3
      // 料金所ゾーンでも天端が22m超の三角形は残す（隣の高いビルの壁に穴を
      // 開けないため。キャノピー由来の建物は実測で高さ18.6m以下）。
      // 以前は重心の高さで判定していたため、高いビルの壁の三角形
      // （重心だけ22m以下）まで切れて穴が開く恐れがあった。天端で見る。
      // ゾーンは三角形単位用に広げたものを使う（tollBoothsData.ts の wide。
      // 狭いゾーンではキャノピーの側壁・屋根が外に残っていた）
      // 重心だけでなく三角形そのものがゾーンと交わるかでも見る
      // （大きな屋根三角形・壁の線分は重心が外でも車線に被るため。tollZone.ts）
      let toll = false
      if (maxY <= 22) {
        // 重心判定は料金所が40m以内にあるときだけ（tollNear の注記参照）。
        // 三角形判定は tollZone 側の空間索引で絞られるのでそのまま呼ぶ
        if (tollNear(cx, cz, 40) && insideTollBoothZone(cx, cz, true)) {
          toll = true
        } else {
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
          for (let k = 0; k < 3; k++) {
            const vi = index[t + k] * 3
            triXs[k] = position[vi] * 0.02 + originX
            triZs[k] = position[vi + 2] * 0.02 + originZ
            if (triXs[k] < minX) minX = triXs[k]
            if (triXs[k] > maxX) maxX = triXs[k]
            if (triZs[k] < minZ) minZ = triZs[k]
            if (triZs[k] > maxZ) maxZ = triZs[k]
          }
          // ゾーン矩形（半奥行き12m・半幅最大約17.3m）の点は料金所から約21m以内。
          // 三角形の外接矩形から22m以内に料金所が無ければ交わりようがない
          const halfDiag = Math.hypot(maxX - minX, maxZ - minZ) / 2
          if (tollNear((minX + maxX) / 2, (minZ + maxZ) / 2, halfDiag + 22)) {
            toll = triangleHitsTollZoneWide(triXs, triZs)
          }
        }
      }
      // 道路構造物は足元ポリゴンの中の、天端が構造物の高さ＋2m 以下の三角形だけ消す
      // （重なった隣の高いビルの壁は残す）
      const structure = !toll && maxY <= 26 ? insideRoadStructure(cx, cz) : null
      if (!insideLandmarkHide(cx, cz) && !toll && !(structure && maxY <= structure.h + 2)) {
        keepMask[t / 3] = 1
        keptTris++
      }
    }
    if (keptTris !== triCount) {
      const kept = new Uint32Array(keptTris * 3)
      let kp = 0
      for (let t = 0; t < triCount; t++) {
        if (!keepMask[t]) continue
        kept[kp++] = index[t * 3]
        kept[kp++] = index[t * 3 + 1]
        kept[kp++] = index[t * 3 + 2]
      }
      index = kept
    }
  }
  o += ic * 4
  const beacons = new Float32Array(buffer.slice(o, o + bc * 12))
  const seed2 = lod2Seed2(position, index, originX, originZ, clsScale)
  // 航空写真の平均色（P5）: 障害灯の後ろの trailer（頂点ごと）。無ければ全頂点色なし
  const aerial = parseAerialTrailer(buffer, o + bc * 12, AERIAL_KIND_PER_VERTEX, vc) ?? new Uint16Array(vc * 2)
  // ファサードレリーフ（G5）の壁面。除外済みの三角形だけから抜くので、
  // ランドマーク・料金所・道路構造物の壁には付かない
  const facades = extractFacades(
    position, index, seed, clsScale, aerial, originX, originZ)
  return { key, count, position, normal: new Int16Array(0), seed, seed2, aerial, index, scale: 0.02, originX, originZ, beacons, rooftops: new Float32Array(0), facades }
}

function buildLod1(key: string, buffer: ArrayBuffer, hasUsage: boolean): BuildingResult {
  const dv = new DataView(buffer)
  const count = dv.getUint32(4, true)

  // まず必要な頂点数を数える（壁は四角形ごとに4頂点、屋根は n 頂点）
  let o = 8
  let verts = 0
  let tris = 0
  const headSize = hasUsage ? 6 : 4
  for (let i = 0; i < count; i++) {
    const n = dv.getUint16(o, true)
    o += headSize + n * 8
    verts += n * 4 + n
    tris += n * 2 + (n - 2)
  }

  // 航空写真の平均色（P5）: 建物ごとの trailer は旧形式の末尾（o）から。
  // 旧形式 BLD1（用途なし）には付かない想定だが、あれば同じく読む
  const aerialEntries = parseAerialTrailer(buffer, o, AERIAL_KIND_PER_BUILDING, count)
  const position = new Float32Array(verts * 3)
  const seed = new Uint16Array(verts)
  const seed2 = new Uint16Array(verts)
  const aerial = new Uint16Array(verts * 2)
  const index = new Uint32Array(tris * 3)
  const beacons: number[] = []
  const rooftops: number[] = []
  let vp = 0
  let ip = 0

  // 原点は最初の建物の位置（座標を小さくして、窓の計算の誤差を減らす）
  const originX = count > 0 ? Math.round(dv.getFloat32(8 + headSize, true)) : 0
  const originZ = count > 0 ? Math.round(dv.getFloat32(12 + headSize, true)) : 0
  // 今組み立てている棟の航空写真色（pushV が全頂点へ配る）
  let curAerialWall = 0
  let curAerialRoof = 0
  const pushV = (x: number, y: number, z: number, sd: number, sd2: number) => {
    position[vp * 3] = x - originX
    position[vp * 3 + 1] = y
    position[vp * 3 + 2] = z - originZ
    seed[vp] = sd
    seed2[vp] = sd2
    aerial[vp * 2] = curAerialWall
    aerial[vp * 2 + 1] = curAerialRoof
    return vp++
  }

  o = 8
  const pts: Vector2[] = []
  const xs: number[] = []
  const zs: number[] = []
  for (let b = 0; b < count; b++) {
    const n = dv.getUint16(o, true)
    // 建物ごとにばらばらの値（0〜1）。屋上の高さと壁の位置をほんの少しずらして、重なりのチラつきを防ぐ
    const jitter = ((Math.imul(b + 1, 2654435761) >>> 0) % 10007) / 10007
    const baseH = dv.getUint16(o + 2, true) / 10
    const field = hasUsage
      ? unpackUsageField(dv.getUint16(o + 4, true))
      : { usage: 0, cls: 0, scale: 0, confidence: 0, publicKind: 0 }
    const usage = field.usage
    const h = baseH + jitter * 0.6
    o += headSize
    xs.length = 0
    zs.length = 0
    let cx = 0
    let cz = 0
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      const x = dv.getFloat32(o, true)
      const z = dv.getFloat32(o + 4, true)
      o += 8
      // Vector2 は棟ごとに作り直さず使い回す（タイルで数千棟×頂点数になる）
      if (i < pts.length) pts[i].set(x, z)
      else pts.push(new Vector2(x, z))
      xs.push(x)
      zs.push(z)
      cx += x
      cz += z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    pts.length = n
    // ランドマーク登録簿の hide 楕円内にある建物は描かない（型別生成器で作り直す）
    if (insideLandmarkHide(cx / n, cz / n)) continue
    // 料金所ゾーンに足元が重なる建物は描かない（PLATEAU が料金所キャノピーを
    // 建物として拾って車線に被る分。実測では高さ6.5〜18.6m・17棟。高架下の低い
    // 建物と、推定配置がずれて隣にかかった高いビルを消さないよう、
    // 高さ4m超22m以下のものだけを対象にする）。
    // 重心・頂点がゾーン外でも、足元ポリゴンがゾーンを実質的に覆う棟は消す
    // （玉川料金所の両方向をまたぐ細長い棟が残っていた。tollZone.ts）
    if (
      baseH > 4 &&
      baseH <= 22 &&
      // 狭いゾーンは料金所から30m以内だけが対象。足元の外接矩形から30m以内に
      // 料金所が無ければ3判定とも false なので、446件全走査を省く（tollNear 参照）
      tollNear((minX + maxX) / 2, (minZ + maxZ) / 2, Math.hypot(maxX - minX, maxZ - minZ) / 2 + 30) &&
      (insideTollBoothZone(cx / n, cz / n) ||
        xs.some((x, i) => insideTollBoothZone(x, zs[i])) ||
        footprintCoversTollZone(xs, zs))
    )
      continue
    // 高架・JCT の構造物そのものを建物として拾った棟は描かない
    // （roadStructuresData.ts。中心と高さの一致で見分けるので隣の棟は消えない）
    if (isRoadStructureBuilding(cx / n, cz / n, baseH)) continue
    // 分類が詰まっていない旧タイルは用途・高さ・足元面積から推定する（確度C）
    let cls = field.cls
    let scaleTier = field.scale
    if (cls === 0) {
      let area2 = 0
      for (let i = 0, j = n - 1; i < n; j = i++) area2 += xs[j] * zs[i] - xs[i] * zs[j]
      const c = classifyBuilding({ usage, usageKnown: false, height: baseH, area: Math.abs(area2) / 2 })
      cls = c.cls
      scaleTier = c.scale
    }
    // _h 層（LOD2 がある建物の遠景）は LOD2 と同じ式で乱数4bitを作り、
    // 切替境界で外壁パターンが跳ばないようにする。切替のない通常層は
    // 従来どおり足元中心の乱数（見た目の分布を変えない）
    const heightInt = Math.min(255, Math.floor(baseH))
    const randBits = key.endsWith('_h')
      ? lodSwitchRand4(heightInt, usage, cls) * 16
      : buildingRandom(xs, zs) & 0xf0
    const sd = heightInt * 256 + randBits + usage
    // seed2 は足元の外接矩形の中心から（LOD2 の塊の外接矩形とそろえるため、縮める前に取る）
    // 詳細分類が入っていない旧タイルは用途6/7/8から汎用公共施設を導く
    const publicKind = field.publicKind || (kindFromUsage(usage)?.kind ?? 0)
    const sd2 = packSeed2(
      buildingSeed2((minX + maxX) / 2, (minZ + maxZ) / 2),
      cls,
      scaleTier,
      publicKind,
    )
    curAerialWall = aerialEntries ? aerialEntries[b * 2] : 0
    curAerialRoof = aerialEntries ? aerialEntries[b * 2 + 1] : 0
    // 隣の建物と壁がぴったり重なるとチラつくので、建物ごとに少しだけ内側へ縮める（3〜33cm）
    const shrink = 0.03 + jitter * 0.3
    const mx = cx / n, mz = cz / n
    for (const p of pts) {
      const dx = mx - p.x, dz = mz - p.y
      const d = Math.hypot(dx, dz)
      if (d > shrink * 4) {
        p.x += (dx / d) * shrink
        p.y += (dz / d) * shrink
      }
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      area2 += p.x * q.y - q.x * p.y
    }
    const ccw = area2 > 0

    // ---- 壁 ----
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n]
      const b0 = pushV(p.x, 0, p.y, sd, sd2)
      const b1 = pushV(q.x, 0, q.y, sd, sd2)
      const t1 = pushV(q.x, h, q.y, sd, sd2)
      const t0 = pushV(p.x, h, p.y, sd, sd2)
      if (!ccw) {
        index[ip] = b0; index[ip + 1] = b1; index[ip + 2] = t1
        index[ip + 3] = b0; index[ip + 4] = t1; index[ip + 5] = t0
      } else {
        index[ip] = b0; index[ip + 1] = t1; index[ip + 2] = b1
        index[ip + 3] = b0; index[ip + 4] = t0; index[ip + 5] = t1
      }
      ip += 6
    }

    // ---- 屋根 ----
    const first = vp
    for (let i = 0; i < n; i++) pushV(pts[i].x, h, pts[i].y, sd, sd2)
    let faces: number[][] = []
    try {
      faces = ShapeUtils.triangulateShape(pts.slice(), [])
    } catch {
      faces = []
    }
    for (const f of faces) {
      if (ip + 3 > index.length) break
      const a = pts[f[0]], bb = pts[f[1]], c = pts[f[2]]
      if (!a || !bb || !c) continue
      const cross = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x)
      index[ip] = first + f[0]
      if (cross < 0) { index[ip + 1] = first + f[1]; index[ip + 2] = first + f[2] }
      else { index[ip + 1] = first + f[2]; index[ip + 2] = first + f[1] }
      ip += 3
    }

    if (h >= 60) beacons.push(mx, h + 0.6, mz)
    if (h >= 8) {
      // 屋上設備を置くための情報。広さは頂点までの最大距離ではなく
      // 中心から壁（辺）までの最短距離にする（細長い建物で設備が屋上からはみ出さないため）
      let rad = Infinity
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n]
        const abx = b.x - a.x, abz = b.y - a.y
        const len2 = abx * abx + abz * abz
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((mx - a.x) * abx + (mz - a.y) * abz) / len2)) : 0
        rad = Math.min(rad, Math.hypot(mx - (a.x + abx * t), mz - (a.y + abz * t)))
      }
      rooftops.push(mx, h, mz, jitter, Number.isFinite(rad) ? rad : 0)
    }
  }

  return {
    key,
    count,
    // 除外した棟の分だけ確保した配列に未使用の尾が残る。subarray で切り詰めて
    // 法線計算と GPU アップロードを実際に描く頂点だけにする（コピーはしない。
    // Worker からの転送は buffer 全体だが、受け側も同じ長さのビューになる）
    position: position.subarray(0, vp * 3),
    normal: new Int16Array(0),
    seed: seed.subarray(0, vp),
    seed2: seed2.subarray(0, vp),
    aerial: aerial.subarray(0, vp * 2),
    index: index.slice(0, ip),
    scale: 1,
    originX,
    originZ,
    beacons: new Float32Array(beacons),
    rooftops: new Float32Array(rooftops),
    // レリーフは LOD2 範囲だけ（LOD1 の箱には付けない）
    facades: new Float32Array(0),
  }
}
