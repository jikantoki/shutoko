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
