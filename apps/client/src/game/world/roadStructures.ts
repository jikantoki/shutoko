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

/**
 * ---- K1: 橋脚・桁の格上げ（2026-12-26） ----
 *
 * 従来は桁高が高速0.85m/一般0.65m固定、床版裏は平板、橋脚頭部は単純な
 * 箱梁で、橋脚の明暗も単一の濃淡だけだった。K1 では
 *   1. 橋脚頭部（梁）を張り出し形（上端が長く下端が絞れた台形＋天端リップ）にし、
 *   2. 桁高を支間（スパン）連動にし（長い支間ほど深く、上下限で頭打ち）、
 *   3. 一部のエッジをコンクリート箱桁（傾斜ウェブ＋下フランジ＋横リブ＋
 *      支点上のハンチ）に替え、
 *   4. 橋脚ごとに面単位（柱上部/下部・頭部・フーチング・前後面の雨垂れ）の
 *      汚れ・明暗を決定的にばらつかせる。
 * 支間・形式の実データは無いため、エッジIDから決定的に選ぶ（起動や
 * タイル作り直しで形が変わらない）。橋脚間隔36m・footprint・下の道路との
 * 重なり判定は従来どおり変えない。
 */

/** 桁の形式。steel=鋼I桁（ウェブ＋下フランジ）、box=コンクリート箱桁 */
export type GirderKind = 'steel' | 'box'

/** 従来の固定桁高（エッジ端ではこの値へ寄せ、隣エッジとの段差を作らない） */
export const GIRDER_BASE_DEPTH = { motorway: 0.85, ground: 0.65 } as const
/** 桁高の上下限（m）。支間が長くてもこれ以上深くしない */
export const GIRDER_DEPTH_BOUNDS = {
  motorway: { min: 0.68, max: 1.28 },
  ground: { min: 0.52, max: 0.98 },
} as const
/** 支点上ハンチで桁高を増やす割合の上限（箱桁は大きく、鋼桁は控えめ） */
export const GIRDER_HAUNCH_AMP = { box: 0.2, steel: 0.07 } as const
/** 箱桁の横リブ（横隔壁リブ）間隔（m）。支点（36m倍数）と重ならない位相 */
export const BOX_RIB_STEP = 6
export const BOX_RIB_OFFSET = 3

/**
 * エッジの設計支間（m）。実測が無いため決定的に4段階から選ぶ。
 * 橋脚の実配置間隔は従来どおり36mで、これは桁高を決めるための
 * 「その橋らしい支間」の推定値（長い橋ほど深い桁、という関係だけを使う）。
 */
export function girderSpanForEdge(edgeId: number, motorway: boolean): number {
  const v = roadHash01(edgeId, 601, motorway ? 1 : 0)
  if (motorway) return v < 0.3 ? 28 : v < 0.65 ? 36 : v < 0.88 ? 45 : 54
  return v < 0.35 ? 20 : v < 0.7 ? 28 : v < 0.92 ? 36 : 44
}

/** 支間→桁高（m）。長い支間ほど深く、上下限で頭打ち（単調非減少） */
export function girderDepthForSpan(span: number, motorway: boolean): number {
  const b = motorway ? GIRDER_DEPTH_BOUNDS.motorway : GIRDER_DEPTH_BOUNDS.ground
  const raw = motorway ? 0.42 + span * 0.014 : 0.34 + span * 0.011
  return Math.min(b.max, Math.max(b.min, raw))
}

/**
 * エッジの桁形式。広い本線・一般道橋の一部を箱桁にする。
 * 狭いランプ（幅6.5m未満）は箱が潰れるため鋼桁のまま。
 */
export function girderKindForEdge(edgeId: number, motorway: boolean, width: number): GirderKind {
  if (width < 6.5) return 'steel'
  return roadHash01(edgeId, 602, motorway ? 1 : 0) < (motorway ? 0.38 : 0.55) ? 'box' : 'steel'
}

/**
 * 位置 s での桁高（m）。
 * - 支間連動の深さを基本に、エッジ両端18mでは従来の固定値へ滑らかに寄せる
 *   （隣エッジと桁下端が段差にならない）。
 * - detail（中画質以上）では支点（36m倍数）近くでハンチ状に深くする。
 *   低画質・遠方は平坦な深さのまま（far simplified）。
 * 戻り値は [bounds.min, bounds.max*(1+haunchAmp)] の範囲に収まる。
 */
export function girderDepthAt(
  edgeId: number, s: number, s0: number, s1: number,
  motorway: boolean, kind: GirderKind, detail: boolean,
): number {
  const spanDepth = girderDepthForSpan(girderSpanForEdge(edgeId, motorway), motorway)
  const base = motorway ? GIRDER_BASE_DEPTH.motorway : GIRDER_BASE_DEPTH.ground
  const edgeDist = Math.min(s - s0, s1 - s)
  const t = Math.min(1, Math.max(0, edgeDist / 18))
  const blend = t * t * (3 - 2 * t) // smoothstep
  let depth = base + (spanDepth - base) * blend
  if (detail) {
    const phase = ((s % PIER_STEP) + PIER_STEP) % PIER_STEP
    const d = Math.min(phase, PIER_STEP - phase) // 支点までの距離
    const fall = Math.max(0, 1 - d / 12)
    depth *= 1 + GIRDER_HAUNCH_AMP[kind] * fall * fall * blend
  }
  const b = motorway ? GIRDER_DEPTH_BOUNDS.motorway : GIRDER_DEPTH_BOUNDS.ground
  return Math.min(b.max * (1 + GIRDER_HAUNCH_AMP[kind]), Math.max(b.min, depth))
}

/** 箱桁断面（中心からの半幅）。上端は床版端より内側、下フランジはさらに絞る */
export function boxGirderSection(width: number): { topHalf: number; bottomHalf: number } {
  const topHalf = Math.max(1.1, Math.min(width / 2 - 0.9, width * 0.36))
  const bottomHalf = Math.max(0.8, topHalf * 0.62)
  return { topHalf, bottomHalf }
}

/** 箱桁の横リブ位置（[start,end) 内、6m間隔・支点と重ならない位相） */
export function boxRibPositions(start: number, end: number): number[] {
  return positionsInRange(start, end, BOX_RIB_STEP, BOX_RIB_OFFSET)
}

/**
 * 橋脚頭部（梁）の張り出し計画。
 * length は従来の梁長（across+2.4）のまま（下の道路との重なり判定を変えない）。
 * 上端が length、下端がその72%の台形で、柱（shaftAcross）より両端へ
 * 張り出す。天端リップは detail のときだけ足す薄い張り出し板。
 */
export function pierCapPlan(across: number, shaftAcross: number): {
  length: number
  bottomLength: number
  thickness: number
  height: number
  overhang: number
  lipLength: number
  lipThickness: number
  lipHeight: number
} {
  const length = across + 2.4
  const bottomLength = length * 0.72
  return {
    length,
    bottomLength,
    thickness: 2.6,
    height: 1.1,
    overhang: (length - shaftAcross) / 2,
    lipLength: length + 0.3,
    lipThickness: 2.9,
    lipHeight: 0.22,
  }
}

/** 柱の横幅（橋脚形式ごと。頭部の張り出し量と雨垂れ面の幅に使う） */
export function pierShaftAcross(kind: PierKind, across: number): number {
  if (kind === 'twin') {
    const [l, r] = twinPierOffsets(across)
    return r - l + 1.5
  }
  if (kind === 'round') return 2.0
  if (kind === 't') return Math.min(across, 2.4)
  return across
}

/** 柱の道路方向の厚さ（雨垂れ面を柱面へ貼る位置に使う） */
export function pierShaftThickness(kind: PierKind): number {
  return kind === 'twin' ? 1.5 : kind === 'round' ? 2.0 : kind === 't' ? 1.9 : 2.2
}

export interface PierTint {
  /** 柱上部の明暗（RGB倍率） */
  shaft: [number, number, number]
  /** 柱下部（跳ね返り汚れで暗い） */
  lower: [number, number, number]
  /** 頭部（梁） */
  cap: [number, number, number]
  /** フーチング（最も暗い） */
  footing: [number, number, number]
  /** 前面の雨垂れ面 */
  faceFront: [number, number, number]
  /** 背面の雨垂れ面（前面と別に引く＝面単位のばらつき） */
  faceBack: [number, number, number]
}

/**
 * 橋脚ごとの汚れ・明暗（面単位）。同じ橋脚でも柱上部/下部・頭部・
 * フーチング・前後面で明るさが違い、橋脚同士でもばらつく。
 * 汚れは茶系（R>G>B）か灰系を決定的に混ぜる。値は 0.55〜1.02 に収める
 * （白飛びも真っ黒もしない）。
 */
export function pierTintPlan(edgeId: number, pierIndex: number): PierTint {
  const tone = (salt: number, lo: number, hi: number): [number, number, number] => {
    const v = lo + roadHash01(edgeId, salt, pierIndex) * (hi - lo)
    const warm = roadHash01(edgeId, salt + 40, pierIndex) // 1に近いほど茶系の汚れ
    const r = v
    const g = v * (1 - 0.05 * warm)
    const b = v * (1 - 0.11 * warm)
    return [r, g, b]
  }
  return {
    shaft: tone(611, 0.8, 1.0),
    lower: tone(612, 0.66, 0.86),
    cap: tone(613, 0.76, 0.97),
    footing: tone(614, 0.6, 0.8),
    faceFront: tone(615, 0.58, 0.82),
    faceBack: tone(616, 0.58, 0.82),
  }
}

/**
 * 雨垂れ面（柱の前後面に貼る薄い汚れ板）の寸法。箱断面の橋脚（T形・壁式）
 * だけに付け、円柱・2柱式では浮いて見えるため付けない（count=0）。
 */
export function pierStreakPlan(kind: PierKind, across: number, height: number): {
  count: number
  width: number
  height: number
} {
  if (kind !== 't' && kind !== 'wall') return { count: 0, width: 0, height: 0 }
  return {
    count: 2,
    width: Math.min(pierShaftAcross(kind, across) * 0.62, 1.7),
    height: Math.min(4.5, Math.max(1.2, height * 0.55)),
  }
}
