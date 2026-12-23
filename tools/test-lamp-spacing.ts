/**
 * 街灯・電柱の等間隔配置（lampSpacing.ts）の検証。
 * 短いエッジが続く区間でも欠落区間ができず、エッジ境目の間隔も
 * step 前後に収まることを確かめる（2026-12-24 環七・板橋付近で
 * 電柱が不規則に欠けて道路が暗くなった件の回帰テスト）。
 * 使い方: node tools/test-lamp-spacing.ts
 */
import { evenlySpacedPositions } from '../apps/client/src/game/world/lampSpacing.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 長いエッジ: 間隔が step 前後で一定
{
  const pos = evenlySpacedPositions(0, 325, 34)
  const gaps = pos.slice(1).map((s, i) => s - pos[i])
  check('長いエッジは等間隔', pos.length === 10 && gaps.every((g) => Math.abs(g - 32.5) < 0.01),
    `${pos.length}本 間隔${gaps[0]?.toFixed(1)}m`)
}
// 短いエッジでも中央に1本（欠落しない）
{
  const pos = evenlySpacedPositions(4, 25, 34)
  check('短いエッジでも1本入る', pos.length === 1 && Math.abs(pos[0] - 14.5) < 0.01, `${pos[0]}m`)
}
// 細切れエッジの連続: 境目の間隔も step の1.6倍以内
{
  // 環七板橋付近の実データに近い長さの並び（交差点切り落とし後の表示範囲）
  const lens = [84, 21, 58, 41, 15, 49, 62, 39, 114, 56, 43, 325, 45, 26, 61, 50]
  let at = 0
  const all: number[] = []
  for (const len of lens) {
    for (const s of evenlySpacedPositions(at, at + len, 34)) all.push(s)
    at += len
  }
  const gaps = all.slice(1).map((s, i) => s - all[i])
  const max = Math.max(...gaps)
  check('細切れ区間でも最大間隔が step の1.6倍以内', max <= 34 * 1.6,
    `最大${max.toFixed(1)}m / ${all.length}本 / 全長${at}m`)
  check('細切れ区間の本数が全長/step 前後', Math.abs(all.length - at / 34) <= lens.length * 0.5,
    `${all.length}本 vs 目安${(at / 34).toFixed(1)}本`)
}
// 電柱（38m）でも同様
{
  const pos = evenlySpacedPositions(9, 9 + 100, 38)
  check('電柱も等間隔', pos.length === 3, `${pos.map((s) => s.toFixed(0)).join(',')}m`)
}
// 空・不正入力
check('空範囲は空', evenlySpacedPositions(10, 10, 34).length === 0)
check('step不正は空', evenlySpacedPositions(0, 100, 0).length === 0)

if (failures) {
  console.error(`${failures}件失敗`)
  process.exit(1)
}
console.log('全件合格')
