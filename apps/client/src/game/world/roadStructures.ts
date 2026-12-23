/**
 * 道路構造物（高架・トンネル・路側設備）の配置判定と寸法。
 *
 * RoadBuilder.ts から切り出した純粋な計算だけを置く（Three.js に依存しない）。
 * 配置はすべてエッジ座標 s（m）の倍数で決めるため、150m の piece や
 * 1km タイルの境目で設備が欠けたり二重になったりしない。
 * 実在しない出口番号・距離数値・方面案内はここでは作らない。
 */

/** 決定的な 0〜1 の乱数（同じ入力なら毎回同じ配置） */
export function roadHash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 2654435761) ^ Math.imul(b + 0x85ebca6b, 1597334677) ^ Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/**
 * [start, end) の中にある step の倍数の位置。
 * offset を付けると位相をずらせる（設備同士が同じ s に重ならないように）。
 * margin より端に近い位置は除く（交差点・分岐の口に設備を立てない）。
 */
export function positionsInRange(
  start: number, end: number, step: number, offset = 0, margin = 0,
): number[] {
  if (!(step > 0) || end - start <= margin * 2) return []
  const out: number[] = []
  const first = Math.ceil((start + margin - offset) / step) * step + offset
  for (let s = first; s < end - margin; s += step) {
    if (s >= start + margin) out.push(s)
  }
  return out
}

/** 路面オーバーレイ（20m周期を崩す大判の汚れ）の位相。エッジごとにずらす */
export function asphaltOverlayPhase(edgeId: number): number {
  return roadHash01(edgeId, 401, 7) * ASPHALT_OVERLAY_LENGTH
}
/** オーバーレイ1枚が覆う長さ（m）。20m と互いに素に近い長さで周期感を消す */
export const ASPHALT_OVERLAY_LENGTH = 73
/** 舗装の新旧（0=新しい黒い舗装、1=古く白茶けた舗装）。エッジ単位で決定的 */
export function asphaltAge(edgeId: number, kind: string): number {
  const base = kind === 'residential' || kind === 'service' ? 0.45 : kind === 'motorway' ? 0.15 : 0.3
  return Math.min(1, Math.max(0, base + (roadHash01(edgeId, 402, 3) - 0.5) * 0.7))
}

export type PierKind = 'wall' | 'twin' | 'round' | 't'
/**
 * 橋脚の形式。幅の広い高架は2柱式、高い所は円柱、狭いランプは壁式、
 * それ以外は T 形（単柱＋横梁）にする。hash で少し混ぜて単調さを消す。
 */
export function pierKind(height: number, width: number, hash: number): PierKind {
  if (width >= 13 && height >= 5) return hash < 0.75 ? 'twin' : 'wall'
  if (height >= 14) return hash < 0.6 ? 'round' : 't'
  if (width <= 7.5) return hash < 0.7 ? 'wall' : 'round'
  return hash < 0.55 ? 't' : hash < 0.8 ? 'round' : 'wall'
}
/** 2柱式の柱の横位置（中心からの距離）。footprint の外へ出さない */
export function twinPierOffsets(across: number): [number, number] {
  const o = Math.max(0.8, across / 2 - 0.8)
  return [-o, o]
}

/**
 * 主桁（縦桁）の横位置。床版の端から内側へ、約2.4m間隔で並べる。
 * 狭いランプでも最低2本、広い本線でも7本まで（描画量の上限）。
 */
export function girderOffsets(width: number): number[] {
  const usable = Math.max(2.4, width - 1.6)
  const n = Math.min(7, Math.max(2, Math.round(usable / 2.4) + 1))
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(-usable / 2 + (usable * i) / (n - 1))
  return out
}
/** 横桁・対傾構の間隔（m） */
export const CROSS_GIRDER_STEP = 6
/** 伸縮継手は橋脚位置に合わせる（支点間隔） */
export const PIER_STEP = 36

export type BarrierKind = 'metal' | 'clear'
/**
 * 遮音壁の種類。高架で景色を残したい区間の一部を透明板にする。
 * 掘割は反射音を抑える金属パネル中心、地上は金属のみ。
 */
export function barrierKind(hash: number, elevated: boolean, cut: boolean): BarrierKind {
  if (elevated && !cut && hash < 0.3) return 'clear'
  return 'metal'
}

/** 路側設備の間隔（m）。実物の目安に合わせ、過密にしない */
export const EQUIPMENT_STEP = {
  /** 非常電話（首都高はおおむね500m間隔） */
  emergencyPhone: 500,
  /** 距離標・キロポスト風の小さい板（数値は出さない） */
  distanceMarker: 100,
  /** 壁面反射板（視線誘導標の間を補う低い位置） */
  wallReflector: 48,
  /** 排水ます・スカッパー */
  scupper: 20,
  /** 遮音壁の支柱 */
  barrierPost: 4,
  /** 電光掲示板（門型）。分岐案内と重ならないよう長めの間隔 */
  messageSign: 1200,
} as const

/** トンネル内設備の間隔（m） */
export const TUNNEL_STEP = {
  /** 非常口・避難誘導表示 */
  emergencyExit: 100,
  /** 消火器・非常電話の壁面ボックス */
  fireBox: 100,
  /** ジェットファン（換気） */
  jetFan: 120,
  /** 監視カメラ */
  camera: 200,
  /** 内装板の継ぎ目・照明の区切り */
  panelJoint: 12,
} as const

/** トンネル設備を置く側（左右交互。非常口は進行方向左側が基本） */
export function tunnelFixtureSide(index: number): -1 | 1 {
  return index % 2 === 0 ? -1 : 1
}

/**
 * 車線中心の横位置（道路中心からの距離）。
 * 一方通行は全車線、対面通行は指定した向きの車線だけを返す。
 * dir=1 はエッジ方向へ進む側（右半分）、dir=-1 は逆向き（左半分）。
 */
export function laneCenters(
  width: number, lanes: number, oneway: boolean, laneWidth: number, dir: 1 | -1 = 1,
): number[] {
  const out: number[] = []
  if (oneway) {
    const total = lanes * laneWidth
    const left = -total / 2
    for (let i = 0; i < lanes; i++) out.push(left + (i + 0.5) * laneWidth)
    return out.filter((c) => Math.abs(c) + laneWidth / 2 <= width / 2 + 0.01)
  }
  const perDir = Math.max(1, Math.round(lanes / 2))
  const total = perDir * laneWidth
  for (let i = 0; i < perDir; i++) {
    const c = (i + 0.5) * laneWidth
    if (c < width / 2 - 0.4) out.push(dir * Math.min(c, total - laneWidth / 2))
  }
  return out
}

/** 急カーブ判定（前後15mの方位差）。矢印板・赤舗装・クッションドラムの共通判定 */
export function curveSeverity(heading0: number, heading1: number): number {
  const dh = Math.atan2(Math.sin(heading1 - heading0), Math.cos(heading1 - heading0))
  return Math.abs(dh)
}

/**
 * ゼブラ（導流帯）の鼻先にクッションドラムを置くか。
 * 幅が十分あり、piece の境目で二重にならないよう s の倍数で判定する。
 */
export function cushionDrumAt(s: number, zebraWidth: number): boolean {
  return zebraWidth >= 1.4 && Math.abs(s % 60) < 0.01
}
