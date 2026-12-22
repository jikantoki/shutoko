/**
 * 一般道のオーバーパス（陸橋）の、設置判定と寸法。
 *
 * 実写リファレンス（京葉陸橋、2026-12-22 ユーザー提示）に合わせる:
 *   - 両側はコンクリート壁の上に灰色の金属パネルの防音壁が連続する
 *     （壁の上端からパネル上端まで。支柱が等間隔に入る）
 *   - 中央線はオレンジ色（黄色）の実線
 *   - 中央分離帯は高さ10cm程度の低いコンクリートで、その上に
 *     オレンジ色のラバーポール（視線誘導標）が等間隔に立つ
 *   - 路面は通常のアスファルト（リファレンス右側の赤い路面表示は
 *     その場所だけのものなので再現しない）
 *
 * 対象は幹線（国道・主要都道・都道 = trunk / primary / secondary）の
 * 橋区間だけにする。区道・生活道路の小さな橋まで防音壁で囲うと
 * 実物より過密になるため付けず、高速道路（首都高の遮音壁は区間を
 * 間引く既存仕様）とトンネル・ランプも対象外。
 * 上下線が分かれた一方通行の橋では、外側だけ防音壁にし、中央分離帯の
 * 側は従来のコンクリート壁のままにする（分離帯の低いコンクリートと
 * ラバーポールは、対面通行の1枚の橋の中央に出す）。
 */

/** オーバーパスのデザインを付ける道路の種類 */
export const OVERPASS_KINDS = ['trunk', 'primary', 'secondary'] as const

/** 防音壁パネルの上端（路面から m）。下はコンクリート壁の上端（約1m） */
export const OVERPASS_BARRIER_TOP = 2.3
/** 防音壁の支柱の間隔（m。パネルの継ぎ目に合わせる） */
export const OVERPASS_BARRIER_POST_STEP = 4
/** 中央分離帯のコンクリートの高さ（m。実写どおり10cm程度） */
export const OVERPASS_MEDIAN_H = 0.1
/** 中央分離帯の半分の幅（m。全体で0.5m） */
export const OVERPASS_MEDIAN_HALF = 0.25
/** ラバーポールの高さ（m）と半径（m）、間隔（m） */
export const OVERPASS_POLE_H = 0.8
export const OVERPASS_POLE_R = 0.04
export const OVERPASS_POLE_STEP = 4
/** 中央線のオレンジ（路面テクスチャの実線の色） */
export const OVERPASS_CENTER_LINE = '#e8862a'
/**
 * 分離帯の両脇に引くオレンジ線の位置（中心から m）と幅（m）。
 * 路面の絵の中央線は分離帯コンクリートの下に隠れるため、実写どおり
 * 分離帯のすぐ脇に見える線を別に引く。
 */
export const OVERPASS_LINE_LAT = OVERPASS_MEDIAN_HALF + 0.1
export const OVERPASS_LINE_W = 0.15

export interface OverpassEdge {
  kind: string
  bridge: boolean
  tunnel: boolean
  link: boolean
  oneway: boolean
  lanes: number
}

/** 一般道のオーバーパスとして防音壁などを付けるか */
export function overpassEligible(e: OverpassEdge): boolean {
  if (!e.bridge || e.tunnel || e.link) return false
  return (OVERPASS_KINDS as readonly string[]).includes(e.kind)
}

/**
 * 中央に低いコンクリート分離帯とラバーポールを出すか。
 * 対面通行（中央線のある橋）だけ。上下線が分かれた一方通行の橋は
 * 分離帯の側に既にコンクリート壁があるので出さない。
 */
export function overpassMedian(e: OverpassEdge): boolean {
  return overpassEligible(e) && !e.oneway && e.lanes >= 2
}

/** 中央線をオレンジ色の実線にするか（対面通行のオーバーパスだけ） */
export function overpassCenterLineOrange(e: OverpassEdge): boolean {
  return overpassMedian(e)
}

/**
 * 区間 [s0, s1]（エッジの始点からの距離 m）の中の、等間隔の位置。
 * エッジ座標で step ごとに揃えるので、隣のエッジと間隔が崩れにくい。
 * 端に近すぎる位置は落とす（橋の端で分離帯が切れる所に立てない）。
 */
export function overpassPositions(s0: number, s1: number, step: number): number[] {
  const out: number[] = []
  for (let s = Math.ceil(s0 / step) * step; s <= s1; s += step) {
    if (s - s0 >= 1 && s1 - s >= 1) out.push(s)
  }
  return out
}
