/**
 * 電柱まわりの電線（G7）の純粋判定。Props.ts の配置・描画から切り離して
 * tools/test-utility-wires.ts で検証できるようにする（lampSpacing.ts と同じ形）。
 *
 * 意図: 幹線（trunk / primary / secondary）では電線を5〜7本に増やし、
 * 生活道路側は3〜5本に抑えて道路の格の違いが空の配線密度に出るようにする。
 * 6・7本目と建物への引き込み線、碍子・柱上変圧器の金物は「近距離・中画質以上」
 * の詳細として扱い、低画質と遠方では従来の5本＋電柱だけに戻す。
 * 画質の判定は Props が受け取る propDensity で行う（低0.05 / 中0.35 / 高0.7 /
 * 最高1。quality.ts）。詳細分のしきい値に下限 DETAIL_DENSITY_FLOOR を敷くと、
 * 低画質では決して出ず、中画質以上では電柱自体が出る区間だけに出る。
 */

export type WireRoadKind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'

/** 電柱を立てる道路か（高速・施設内道路には立てない。橋・トンネルは Props 側で除外） */
export function hasUtilityPoles(kind: WireRoadKind): boolean {
  return kind !== 'motorway' && kind !== 'service'
}

/** 幹線（電線5〜7本・背の高い電柱・変圧器多め）か */
export function isArterial(kind: WireRoadKind): boolean {
  return kind === 'trunk' || kind === 'primary' || kind === 'secondary'
}

/**
 * 1区間（電柱と電柱の間）に張る電線の本数。seed は 0〜1 の決定的乱数で、
 * エッジ単位で決める（同じ道の途中で本数がころころ変わらない）。
 * 幹線5〜7本（trunk / primary は6〜7本）、tertiary 4〜5本、residential 3〜5本。
 */
export function wireCountFor(kind: WireRoadKind, seed: number): number {
  const s = clamp01(seed)
  switch (kind) {
    case 'trunk':
    case 'primary':
      return s < 0.45 ? 6 : 7
    case 'secondary':
      return s < 0.4 ? 5 : s < 0.75 ? 6 : 7
    case 'tertiary':
      return s < 0.45 ? 4 : 5
    case 'residential':
      return s < 0.3 ? 3 : s < 0.72 ? 4 : 5
    default:
      return 0
  }
}

/** 腕木への取り付け位置 [横ずれ（腕木方向 m）, 高さ（足元から m）]。電柱の倍率は Props 側で掛ける */
export type WireAttachment = readonly [number, number]

const TOP_L: WireAttachment = [-0.85, 9.9]
const TOP_R: WireAttachment = [0.85, 9.9]
const TOP_C: WireAttachment = [0, 9.9]
const MID_L: WireAttachment = [-0.65, 9.25]
const MID_R: WireAttachment = [0.65, 9.25]
const MID_C: WireAttachment = [0, 9.25]
const LOW_L: WireAttachment = [-0.65, 8.55]
const LOW_R: WireAttachment = [0.65, 8.55]

/**
 * 本数ごとの取り付け位置。左右対称を保ち、5本は従来の配置そのまま
 * （上段両端・中段中央・下段両端）。6本目は柱頂のピン碍子、7本は中段を
 * 両端＋中央の3本にして段ごとに本数が増える形にする。
 * 先頭5本までが「基本」、6本目以降が近距離・中画質以上の詳細分。
 */
export function attachmentsFor(count: number): WireAttachment[] {
  switch (count) {
    case 3: return [TOP_L, TOP_R, MID_C]
    case 4: return [TOP_L, TOP_R, LOW_L, LOW_R]
    case 5: return [TOP_L, TOP_R, MID_C, LOW_L, LOW_R]
    case 6: return [TOP_L, TOP_R, MID_C, LOW_L, LOW_R, TOP_C]
    case 7: return [TOP_L, TOP_R, MID_C, LOW_L, LOW_R, MID_L, MID_R]
    default: return []
  }
}

/** 碍子を置く全取り付け位置（本数によらず金物は同じ形で使い回す） */
export const INSULATOR_POINTS: WireAttachment[] = [TOP_L, TOP_C, TOP_R, MID_L, MID_C, MID_R, LOW_L, LOW_R]

/** 基本分として常に出す電線の本数（これを超えた分が詳細分） */
export const BASE_WIRE_COUNT = 5

/** 詳細分（6・7本目、引き込み線、碍子・変圧器金物）の表示距離（m。近距離だけ） */
export const WIRE_DETAIL_VIEW_DIST = 420
/** 基本の電線の表示距離（m。従来どおり） */
export const WIRE_VIEW_DIST = 750

/**
 * 詳細分の密度しきい値の下限。propDensity がこれ未満（低画質0.05）では
 * 詳細分は決して出ず、中画質0.35以上では電柱のしきい値を下回る区間で出る。
 */
export const DETAIL_DENSITY_FLOOR = 0.2

/** 詳細分のしきい値（電柱自体のしきい値より小さくならない＝金物だけ浮かない） */
export function detailThreshold(poleThreshold: number): number {
  return Math.max(poleThreshold, DETAIL_DENSITY_FLOOR)
}

/** その密度で詳細分が出うるか（中画質以上か） */
export function wireDetailEnabled(propDensity: number): boolean {
  return propDensity > DETAIL_DENSITY_FLOOR
}

/** 電柱の高さ倍率（幹線は背が高く、生活道路は低め。seed は決定的乱数） */
export function poleScaleFor(kind: WireRoadKind, seed: number): number {
  const s = clamp01(seed)
  if (kind === 'trunk' || kind === 'primary') return 1.04 + s * 0.12
  if (kind === 'secondary') return 1.0 + s * 0.1
  if (kind === 'tertiary') return 0.96 + s * 0.1
  return 0.9 + s * 0.12
}

/**
 * 柱上変圧器の缶の数（0 / 1 / 2）。幹線ほど多く、2缶は幹線中心。
 * 従来は全電柱に1缶だったのを、近距離の金物として密度にばらつきを持たせる。
 */
export function transformerVariantFor(kind: WireRoadKind, seed: number): 0 | 1 | 2 {
  const s = clamp01(seed)
  if (kind === 'trunk' || kind === 'primary') return s < 0.25 ? 2 : s < 0.72 ? 1 : 0
  if (kind === 'secondary') return s < 0.18 ? 2 : s < 0.62 ? 1 : 0
  if (kind === 'tertiary') return s < 0.08 ? 2 : s < 0.48 ? 1 : 0
  return s < 0.04 ? 2 : s < 0.38 ? 1 : 0
}

/** たるみの下限・上限（m） */
export const SAG_MIN = 0.12
export const SAG_MAX = 0.85

/**
 * 電線のたるみ（区間中央での沈み込み m）。区間が長いほど、また seed により
 * 0.010〜0.022 の率でばらつく。引き込み線（service drop）は短く張るので率を下げる。
 */
export function sagFor(spanM: number, seed: number, drop = false): number {
  const rate = drop ? 0.006 + clamp01(seed) * 0.008 : 0.01 + clamp01(seed) * 0.012
  return Math.min(SAG_MAX, Math.max(SAG_MIN, Math.max(0, spanM) * rate))
}

/** 電線の最低点が路面・地面から保つ高さ（m。大型車の車高＋余裕） */
export const WIRE_CLEARANCE_M = 5.4

/**
 * たるみを、区間中央の地面（路面）から WIRE_CLEARANCE_M を切らない範囲に抑える。
 * 坂の頂上をまたぐ区間などで電線が路面に近づきすぎるのを防ぐ。
 * 両端自体が低い場合はたるみを最小限（0.04m）まで詰める。
 */
export function clampSagForClearance(sag: number, y1: number, y2: number, groundMidY: number): number {
  const budget = (y1 + y2) / 2 - (groundMidY + WIRE_CLEARANCE_M)
  return Math.max(0.04, Math.min(sag, budget))
}

/** 引き込み線を張る電柱と建物（店データの点）の距離の範囲（m） */
export const DROP_MIN_DIST = 7
export const DROP_MAX_DIST = 30
/** 建物が範囲内でも引き込み線を張る割合（全戸に張ると線だらけになる） */
export const DROP_RATE = 0.42
/** 店データタイル1枚あたりの引き込み線の上限（密集地の線数キャップ） */
export const MAX_DROPS_PER_SHOP_TILE = 140

/** 引き込み線を張るか（距離と決定的乱数で決める。建物が近くに無い所には張らない） */
export function serviceDropWanted(distM: number, seed: number): boolean {
  return distM >= DROP_MIN_DIST && distM <= DROP_MAX_DIST && clamp01(seed) < DROP_RATE
}

/** 300mタイル1枚あたりに描く電線区間の上限（基本分 / 詳細分。超えた分は決定的順序で切り捨てる） */
export const MAX_BASE_WIRES_PER_TILE = 2400
export const MAX_DETAIL_WIRES_PER_TILE = 700
/** 300mタイル1枚あたりの電柱金物（碍子・変圧器）インスタンス上限 */
export const MAX_POLE_HW_PER_TILE = 220

/** 上限で切り取る件数（負・非有限は0） */
export function cappedCount(count: number, cap: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0
  return Math.min(Math.floor(count), cap)
}

/**
 * 高速道路（高架）を横切る電線の高さが妥当か。
 * 路面の上を通るなら車両クリアランス（5.5m）以上、高架の下を通るなら
 * 桁下（路面-2.2m）より下。その中間は桁や車両に当たるので張らない。
 */
export function expresswayClearanceOk(wireY: number, deckY: number): boolean {
  return wireY >= deckY + 5.5 || wireY <= deckY - 2.2
}

/**
 * 線分 AB と CD の交点が AB 上のどこか（0〜1）。交わらなければ null。
 * 平行・重なりは null（Props 側の標本点判定で拾う）。
 */
export function segmentIntersectT(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): number | null {
  const abx = bx - ax
  const abz = bz - az
  const cdx = dx - cx
  const cdz = dz - cz
  const den = abx * cdz - abz * cdx
  if (Math.abs(den) < 1e-9) return null
  const t = ((cx - ax) * cdz - (cz - az) * cdx) / den
  const u = ((cx - ax) * abz - (cz - az) * abx) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null
}

/** 点と線分の距離（m） */
export function pointSegmentDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2)) : 0
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t))
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v || 0))
}
