/**
 * 高速料金の単価と、首都高速／それ以外の高速道路の判別。
 *
 * 首都高速は直線1kmあたり100コイン、それ以外の高速道路
 * （第三京浜・東名・中央道・京葉道路・東京湾アクアライン等）は
 * その25%の25コイン。首都高と他高速を乗り継いだ場合は、
 * 乗り継ぎ地点で区間を分け、それぞれの直線距離に単価を掛けて合算する
 * （区間の分け方・精算は Game.ts）。
 */

export type HighwayTollKind = 'shutoko' | 'other'

/** 首都高速の高速料金（直線1kmあたりのコイン） */
export const HIGHWAY_TOLL_PER_KM = 100
/** 首都高速以外の高速道路の高速料金（首都高の25%） */
export const HIGHWAY_TOLL_OTHER_PER_KM = HIGHWAY_TOLL_PER_KM / 4

export function highwayTollPerKm(kind: HighwayTollKind): number {
  return kind === 'other' ? HIGHWAY_TOLL_OTHER_PER_KM : HIGHWAY_TOLL_PER_KM
}

/** 直線距離と区分から高速料金を出す（1コイン単位に丸める） */
export function highwayTollFor(straightM: number, kind: HighwayTollKind = 'shutoko'): number {
  if (!Number.isFinite(straightM) || straightM <= 0) return 0
  return Math.round((straightM / 1000) * highwayTollPerKm(kind))
}

/** 区間ごとの直線距離（m）。乗り継ぎで区切った分を区分ごとに足したもの */
export interface HighwayTollSegments {
  shutokoM: number
  otherM: number
}

export function emptyHighwayTollSegments(): HighwayTollSegments {
  return { shutokoM: 0, otherM: 0 }
}

/** 区間ごとの直線距離から合計料金を出す（区分ごとに丸めてから足す） */
export function highwayTollForSegments(segments: HighwayTollSegments): number {
  return highwayTollFor(segments.shutokoM, 'shutoko') + highwayTollFor(segments.otherM, 'other')
}

export interface HighwayTollEdgeLike {
  kind: string
  name?: string
  ref?: string
  dest?: string
}

/**
 * 首都高速以外の高速道路として名前で分かる路線。
 * 名前に「首都高速」を含まない高速道路・自動車道・有料道路は
 * まとめて other に倒すため、ここには名前だけでは高速と分からない
 * 路線（京葉道路・第三京浜・アクアライン等）を挙げる。
 */
const OTHER_HIGHWAY_NAME =
  /(第三京浜|京葉道路|東京湾アクアライン|アクアライン|東京高速道路|横浜横須賀道路|横浜新道|新湘南バイパス|西湘バイパス|小田原厚木道路|圏央道|外環道|東京外環|首都圏中央連絡|さがみ縦貫|館山自動車道|富津館山道路|千葉東金道路|九十九里有料道路|銚子連絡道路|東金九十九里有料道路|山陰|バイパス|連絡道|横断道路|有料道路)/

/**
 * エッジが首都高速か、それ以外の高速道路かを判別する。
 * 判別できない（入口ランプで名前が「○○入口」だけ、名前なし等）場合は
 * null を返し、呼び出し側で直前の区分を引き継ぐ／本線に入ってから決める。
 * motorway でないエッジも null。
 */
export function highwayTollKindOf(edge: HighwayTollEdgeLike): HighwayTollKind | null {
  if (edge.kind !== 'motorway') return null
  const name = (edge.name ?? '').trim()
  const ref = (edge.ref ?? '').trim()
  if (/首都高速|首都高/.test(name)) return 'shutoko'
  // 高速道路ナンバリング（E1 東名、E14 京葉道路、E51 東関東道など）は首都高以外
  if (/(^|[;,\s])E\d/.test(ref)) return 'other'
  // 首都高の環状線の記号（C1 都心環状線・C2 中央環状線）
  if (/(^|[;,\s])C[12]($|[;,\s])/.test(ref)) return 'shutoko'
  if (name && OTHER_HIGHWAY_NAME.test(name)) return 'other'
  // 「東名高速道路」「中央自動車道」等、首都高でない高速・自動車道
  if (/(高速道路|自動車道|高速道)$/.test(name)) return 'other'
  if (/高速/.test(name)) return 'other'
  return null
}
