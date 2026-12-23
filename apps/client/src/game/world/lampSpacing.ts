/**
 * 街灯・電柱の等間隔配置。
 *
 * 以前はエッジの始点から step の倍数の位置に置いていたため、交差点で
 * 細切れになった短いエッジが続く区間（環七の板橋付近など）では、
 * エッジごとに位相がリセットされ、交差点の切り落としで始点側の1本が
 * 消えると次のエッジまで数十m〜100m以上空くことがあった。長いエッジでは
 * 一定間隔に見えるのに、細切れ区間だけ不規則に欠けて道路が暗くなる。
 *
 * ここでは表示範囲 [start, end] の長さを step に最も近い本数で割り、
 * 各区間の中央に置く。間隔は step の前後（最大でも約1.5倍未満）に収まり、
 * エッジの境目でも両側の半間隔どうしが合わさって約 step になる。
 * 短いエッジでも中央に1本入るので、欠落区間ができない。
 */
export function evenlySpacedPositions(start: number, end: number, step: number): number[] {
  const len = end - start
  if (!(len > 0) || !(step > 0)) return []
  const n = Math.max(1, Math.round(len / step))
  const spacing = len / n
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(start + (i + 0.5) * spacing)
  return out
}
