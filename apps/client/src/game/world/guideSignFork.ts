/**
 * 緑看板（門型）を立てる分岐か。首都高本線（motorway・ランプでない）の
 * 分岐だけ。一般道の二又分岐にも立てていたため、制限40km/h の一般道に
 * 高速道路式の緑色門型案内標識が立っていた（2026-12-24 東部センター通り
 * の実画面）。一般道の案内は青看板が担当する。
 */
export function isGreenSignFork(main: { kind: string; link: boolean }): boolean {
  return main.kind === 'motorway' && !main.link
}

/**
 * PA・SA（休憩施設）の名前か。出口ではないので「出口 EXIT」看板にしない。
 * 「幕張PA（下り）」のように方向が後ろに付く名前や全角の「ＰＡ」、
 * 「辰巳第一PA」「守谷SA（上り）」も拾う。以前は `PA$` の終端一致だけで
 * 判定していたため「幕張PA（下り）」が出口看板になっていた
 * （2026-12-24 実画面）。SA は判定自体が無かった。
 */
export function isRestAreaName(name?: string | null): boolean {
  if (!name) return false
  const t = name.replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  if (/パーキングエリア|サービスエリア|パーキング|休憩施設/.test(t)) return true
  if (/parking\s*area|service\s*area/i.test(t)) return true
  return /(^|[^A-Za-z])(PA|SA)(?=$|[（(・/;|入口出口方面])/.test(t)
}

/**
 * 都道府県道標識の上下の文字。所在地の都道府県に合わせる
 * （埼玉なら上に「県道」、下に「埼玉」。東京は「都道」「東京」）。
 * 以前は所在地によらず「都道」「東京」と固定で、埼玉県内に
 * 東京都道の標識が立っていた（2026-12-24 環状線通りの実画面）。
 */
export function prefRouteLabel(prefecture?: string | null): { top: string; bottom: string } {
  const pref = prefecture?.trim() || '東京都'
  if (pref === '北海道') return { top: '道道', bottom: '北海道' }
  const suffix = pref.slice(-1)
  const top = suffix === '都' ? '都道' : suffix === '府' ? '府道' : '県道'
  return { top, bottom: pref.replace(/[都府県]$/, '') }
}

/** 方向規制1件（Edge.turnBans の要素。t は時間帯 [開始時, 終了時]） */
export interface TurnBanLike {
  to: number
  t?: [number, number]
}

/**
 * 流出エッジが常時（時間帯なしで）禁止されているか。
 * 時間帯規制は時刻で可否が変わるため、案内標識では除外しない
 * （標識は常設で、規制が無い時間帯にも案内が必要なため）。
 */
export function isAlwaysTurnBanned(bans: readonly TurnBanLike[], to: number): boolean {
  return bans.some((b) => b.to === to && !b.t)
}

/**
 * 統合した進入エッジ全部から見て、その流出方向を案内してよいか。
 * 近接交差点の統合では奥側の交差点で曲がる方向も手前の看板に含めるため、
 * どれか1つの進入エッジから常時禁止でなければ案内する。
 * 進入エッジが無い場合は案内しない（根拠のない案内を出さない）。
 */
export function exitGuidableFromAny(
  sources: readonly (readonly TurnBanLike[])[],
  to: number,
): boolean {
  return sources.length > 0 && sources.some((bans) => !isAlwaysTurnBanned(bans, to))
}

/** 緑看板の分岐先候補（選択に必要な属性だけ） */
export interface GreenForkOut {
  link: boolean
  lanes: number
  name: string
  ref: string
  /** 分岐点から60m先の、本線右方向へのずれ（m。正が右） */
  side: number
}

/**
 * 緑看板に出す2方向を選ぶ。
 * 2分岐はそのまま。3分岐以上（本線＋出口＋JCT が同一ノード等）は
 * 従来は無言で看板が一切立たなかったため、本線の続き
 * （ランプでなく、路線名・番号が一致し、車線数が多く、ずれが小さいもの）と、
 * 最も大きく分かれる分岐の2枚構成に落としてでも案内する。
 * 候補が2未満なら null（分岐でない）。
 */
export function selectGreenForkOuts<T extends GreenForkOut>(
  outs: readonly T[],
  main: { name: string; ref: string },
): [T, T] | null {
  if (outs.length < 2) return null
  if (outs.length === 2) return [outs[0], outs[1]]
  const continuationScore = (e: T): number =>
    (e.link ? -100 : 0) +
    (main.name && e.name === main.name ? 40 : 0) +
    (main.ref && e.ref === main.ref ? 20 : 0) +
    e.lanes * 2 -
    Math.min(30, Math.abs(e.side))
  const continuation = [...outs].sort((a, b) => continuationScore(b) - continuationScore(a))[0]
  const branch = outs
    .filter((e) => e !== continuation)
    .sort((a, b) => Math.abs(b.side) - Math.abs(a.side) || b.lanes - a.lanes)[0]
  return branch ? [continuation, branch] : null
}
