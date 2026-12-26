/**
 * 歩道と車道の間のガードレールの、設置判定と断面。
 *
 * 国道・他県の県道は実写（白い塗装のWビーム、等間隔の丸支柱、端部は
 * 巻き込んだ袖部）に合わせ、東京都道の区間だけ実写（濃い緑の細い金属
 * フェンス。支柱の間に逆U字のアーチが繰り返される横断防止柵）にする。
 * 東京の幹線道路では歩道の車道側に横断防止柵やガードレールが連続し、
 * 交差点・横断歩道の所だけ途切れる。ここでも同じ形にする:
 *   - 対象は歩道のある幹線（国道・主要都道・都道 = trunk / primary / secondary）の両側。
 *     区道クラス（tertiary、歩道1.4m）と生活道路は歩道が狭く、実物でもほぼ無いので付けない
 *   - 中央分離帯の側（歩道がない）と、アンダーパスの出入口の坂（擁壁がある）は付けない
 *   - 横断歩道の範囲は途切れさせる（歩行者が渡る所を塞がない）。交差点の中は
 *     道路の帯自体を描かない範囲（trim）で既に切れている
 *   - 隣の車道が近くて歩道が細くなっている所は、支柱の後ろに歩く幅が残らないので付けない
 *
 * 当たり判定は付けない（中央分離帯の植え込み・警告灯と同じ扱い。車が歩道へ
 * 乗り上げると見た目だけ通り抜ける）。壁の当たり判定は首都高・トンネル等の
 * RoadLayout の壁だけが持つ。
 */

/** ガードレールを付ける道路の種類 */
export const GUARDRAIL_KINDS = ['trunk', 'primary', 'secondary'] as const

/**
 * 東京都道の歩道ガードレールの色（濃い緑）。
 * 東京都道は歩道の横断防止柵が濃い緑の細い金属フェンスなのが実物の
 * 特徴で、国道・区道や、埼玉・神奈川・千葉の県道は白い波型ビームのまま。
 * 将来一都三県へ広がっても、緑のフェンスにするのは東京都内の都道区間だけ。
 */
export const GUARDRAIL_TOKYO_GREEN = 0x1b5434
/** 東京都道フェンスの高さ（路面から m）と、車道の端からの距離（m） */
export const GUARDRAIL_FENCE_TOP = 0.88
export const GUARDRAIL_FENCE_LAT = 0.42
/** 東京都道フェンスのアーチ1つ分の長さ（m。支柱間隔。絵の繰り返し） */
export const GUARDRAIL_FENCE_SPAN = 2

/**
 * その区間のガードレールを東京都道の緑フェンスにするか。
 * 主要都道（primary）・都道（secondary）で、東京都内にある区間だけ。
 * 国道（trunk）は東京都内でも白いまま。都県の判定は行政界データ
 * （boundaries.ts）で、データが無い場合は白いままにする。
 */
export function guardrailTokyoGreen(kind: string, prefecture: string | null | undefined): boolean {
  return (kind === 'primary' || kind === 'secondary') && prefecture === '東京都'
}

/** ビームの断面（車道の端からの外向き距離 m、路面からの高さ m）。上から下へ、W型の2つの山 */
export const GUARDRAIL_PROFILE: readonly { lat: number; y: number }[] = [
  { lat: 0.48, y: 0.82 }, // 上端（歩道側へ折り返す）
  { lat: 0.3, y: 0.76 }, // 上の山（車道側へ出る）
  { lat: 0.4, y: 0.63 }, // 谷
  { lat: 0.3, y: 0.5 }, // 下の山
  { lat: 0.48, y: 0.45 }, // 下端
]
/** 支柱の中心（車道の端から m）と半径・上端の高さ（路面から m） */
export const GUARDRAIL_POST_LAT = 0.56
export const GUARDRAIL_POST_R = 0.07
export const GUARDRAIL_POST_TOP = 0.8
/** 支柱の間隔（m。実物の標準は4m） */
export const GUARDRAIL_POST_STEP = 4
/** 支柱の後ろに残す歩く幅も含め、車道の端から必要なすき間（m） */
export const GUARDRAIL_MIN_ROOM = 0.95
/** これより短い区間には立てない（m。短い切れ端が並ぶのを防ぐ） */
export const GUARDRAIL_MIN_RUN = 6
/** 区間の端を横断歩道・交差点の口から離す距離（m。袖部の分） */
export const GUARDRAIL_END_INSET = 0.3

export interface GuardrailSide {
  kind: string
  /** 歩道の幅（m。0 = 歩道なし。橋・トンネルも0） */
  walk: number
  /** 中央分離帯の側か */
  median: boolean
  /** アンダーパスの出入口の坂か（擁壁がある） */
  approach: boolean
}

/** その側にガードレールを付けるか */
export function guardrailEligible(s: GuardrailSide): boolean {
  if (s.walk <= 0 || s.median || s.approach) return false
  return (GUARDRAIL_KINDS as readonly string[]).includes(s.kind)
}

/**
 * 立てる区間 [start, end]（エッジの始点からの距離 m）を、描く範囲 [s0, s1] から
 * 途切れさせる範囲（横断歩道など。エッジ座標）を引いて取り出す。
 * 端は袖部の分だけ内側へ寄せ、短すぎる区間は落とす
 */
export function guardrailRuns(
  s0: number,
  s1: number,
  gaps: readonly (readonly [number, number])[],
): [number, number][] {
  let runs: [number, number][] = [[s0 + GUARDRAIL_END_INSET, s1 - GUARDRAIL_END_INSET]]
  for (const [g0, g1] of gaps) {
    const next: [number, number][] = []
    for (const [a, b] of runs) {
      if (g1 <= a || g0 >= b) {
        next.push([a, b])
        continue
      }
      if (g0 > a) next.push([a, g0])
      if (g1 < b) next.push([g1, b])
    }
    runs = next
  }
  return runs.filter(([a, b]) => b - a >= GUARDRAIL_MIN_RUN)
}

/**
 * 区間内の支柱の位置（エッジの始点からの距離 m）。
 * 4m おきをエッジ座標で揃え（隣のエッジと間隔が崩れにくい）、
 * 両端（袖部）の近くにも1本ずつ置く
 */
export function guardrailPosts(a: number, b: number): number[] {
  const out: number[] = []
  const push = (s: number) => {
    if (s >= a && s <= b && out.every((t) => Math.abs(t - s) >= 1.2)) out.push(s)
  }
  push(a + 0.25)
  for (let s = Math.ceil(a / GUARDRAIL_POST_STEP) * GUARDRAIL_POST_STEP; s <= b; s += GUARDRAIL_POST_STEP) push(s)
  push(b - 0.25)
  return out.sort((x, y) => x - y)
}

/**
 * 断面の各点の法線（外向き成分 lat、高さ成分 y）。
 * 隣り合う辺の法線を平均する。車道側を向く面では lat が負になる
 */
export function guardrailProfileNormals(): { lat: number; y: number }[] {
  const p = GUARDRAIL_PROFILE
  const edgeNormal = (i: number) => {
    // 点 i → i+1 の辺。進行方向（道なり）と直角な面なので、法線は断面の中で決まる
    const dLat = p[i + 1].lat - p[i].lat
    const dY = p[i + 1].y - p[i].y
    const l = Math.hypot(dLat, dY) || 1
    // 車道側（lat が小さい側）を向く向き
    return { lat: dY / l, y: -dLat / l }
  }
  return p.map((_, i) => {
    const a = i > 0 ? edgeNormal(i - 1) : edgeNormal(0)
    const b = i < p.length - 1 ? edgeNormal(i) : edgeNormal(p.length - 2)
    const lat = a.lat + b.lat
    const y = a.y + b.y
    const l = Math.hypot(lat, y) || 1
    return { lat: lat / l, y: y / l }
  })
}

/**
 * 橋の高欄（P8）。一般道の橋は、従来のコンクリート壁（高さ1mの帯）の代わりに
 * 低い地覆（縁石）＋支柱＋横桟の高欄にする。橋ごとの実測再現はせず、
 * 道路クラスで 3 型に分ける代表形:
 *   - steel:    国道・主要都道（trunk / primary）。横桟3本・上端1.1m・支柱2mおき
 *   - standard: 都道・区道クラス（secondary / tertiary）。横桟2本・上端1.0m・支柱2.5mおき
 *   - slim:     生活道路・施設内（residential / service）。横桟2本・上端0.9m・支柱3mおき・細身
 * 高速道路（motorway）の橋と、一般道オーバーパスの防音壁区間、中央分離帯の側は
 * 従来の壁のまま（対象外）。描画は RoadBuilder が detail 扱い（近距離のみ）で出し、
 * 地覆だけは遠くでも残る。高画質以上でのみ高欄に替える判定は RoadBuilder 側。
 */
export type BridgeRailingType = 'steel' | 'standard' | 'slim'

export interface BridgeRailingSpec {
  type: BridgeRailingType
  /** 地覆（低いコンクリート縁石）の上端高さ（路面から m）。支柱はここから立つ */
  curbTop: number
  /** 横桟の中心高さ（路面から m）。上から下へ */
  railHeights: readonly number[]
  /** 横桟の太さ（高さ方向 m） */
  railThick: number
  /** 支柱の間隔（m） */
  postStep: number
  /** 支柱の太さ（m） */
  postSize: number
  /** 色（鋼製高欄の代表色。型で分ける） */
  color: number
}

export const BRIDGE_RAILING_SPECS: Record<BridgeRailingType, BridgeRailingSpec> = {
  steel: {
    type: 'steel', curbTop: 0.3, railHeights: [1.08, 0.78, 0.5],
    railThick: 0.09, postStep: 2, postSize: 0.11, color: 0x8f979e,
  },
  standard: {
    type: 'standard', curbTop: 0.28, railHeights: [0.98, 0.62],
    railThick: 0.08, postStep: 2.5, postSize: 0.09, color: 0x7e8a8f,
  },
  slim: {
    type: 'slim', curbTop: 0.25, railHeights: [0.88, 0.55],
    railThick: 0.06, postStep: 3, postSize: 0.07, color: 0x6d7a72,
  },
}

/**
 * そのエッジの橋側面を高欄にするか、するなら型。対象外は null。
 * bridge でない・トンネル・高速道路は対象外（従来の壁・ガードレールのまま）。
 */
export function bridgeRailingType(e: {
  kind: string
  bridge: boolean
  tunnel: boolean
}): BridgeRailingType | null {
  if (!e.bridge || e.tunnel) return null
  if (e.kind === 'trunk' || e.kind === 'primary') return 'steel'
  if (e.kind === 'secondary' || e.kind === 'tertiary') return 'standard'
  if (e.kind === 'residential' || e.kind === 'service') return 'slim'
  return null
}

/**
 * 区間 [s0, s1]（エッジ座標 m）内の支柱位置。間隔の倍数に揃えて
 * piece 境界で二重・欠落しないようにし、区間の端から 0.4m 以内は落とす
 * （橋の端で地覆が切れる所に支柱だけ立たないように）。
 */
export function bridgeRailingPosts(s0: number, s1: number, step: number): number[] {
  if (!(s1 > s0) || !(step > 0)) return []
  const out: number[] = []
  for (let s = Math.ceil(s0 / step) * step; s <= s1; s += step) {
    if (s - s0 < 0.4 || s1 - s < 0.4) continue
    out.push(s)
  }
  return out
}
