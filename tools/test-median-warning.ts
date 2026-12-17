/**
 * 中央分離帯の先端の二灯式警告灯の、設置箇所と点滅の判定テスト。
 * 使い方: node tools/test-median-warning.ts
 */
import {
  MEDIAN_WARNING_BLINK_INTERVAL,
  findMedianNoses,
  medianWarningUpperLit,
} from '../apps/client/src/game/world/medianWarning.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

/** 区切り幅 10m の列を作る（値は分離帯の半分の幅。0 = 切れ目） */
const prof = (vals: number[]) => ({ cut: vals, full: vals.map((v) => (v === 0 ? 1.5 : v)), length: vals.length * 10 })
const noses = (vals: number[]) => {
  const p = prof(vals)
  return findMedianNoses(p.cut, p.full, p.length)
}

// 交差点の切れ目（9m以上）のあとに分離帯が再開する所が先端
check('切れ目のあとの再開が先端になる', noses([0, 0, 1.5, 1.5, 1.5]).length === 1)
check('先端の位置は再開した区切りの始まり', noses([0, 0, 1.5, 1.5, 1.5])[0]?.s === 20)
check('先端の半分の幅を返す', noses([0, 0, 1.2, 1.2, 1.2])[0]?.half === 1.2)
// エッジの始点から分離帯が続いている所（前のエッジからの続き）は先端ではない
check('始点から続く分離帯は先端にしない', noses([1.5, 1.5, 1.5, 1.5]).length === 0)
// 短い分離帯の島（20m未満）には立てない
check('短い島には立てない', noses([0, 0, 1.5, 0, 0]).length === 0)
check('ちょうど20mの島には立てる', noses([0, 0, 1.5, 1.5, 0, 0]).length === 1)
// データのちらつき（短い切れ目）では先端にしない（区切り2m、切れ目2m）
check('短い切れ目のあとは先端にしない', findMedianNoses([0, 0, 0, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 0, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5], new Array(25).fill(1.5), 50).length === 1)
// 細い分離帯（半分 0.5m 未満）には立てない
check('細い分離帯には立てない', noses([0, 0, 0.4, 0.4, 0.4]).length === 0)
check('半分0.5mちょうどは立てる', noses([0, 0, 0.5, 0.5, 0.5]).length === 1)
// 1本のエッジに交差点が複数あれば先端も複数
check('複数の先端を取り出す', noses([0, 0, 1.5, 1.5, 1.5, 0, 0, 1.5, 1.5, 1.5]).length === 2)
check('空の列では先端なし', findMedianNoses([], [], 0).length === 0)

// 点滅は歩行者信号の青点滅と同じ 0.5 秒ごとに上段・下段が入れ替わる
check('点滅間隔は0.5秒', MEDIAN_WARNING_BLINK_INTERVAL === 0.5)
check('0秒は上段', medianWarningUpperLit(0))
check('0.49秒は上段のまま', medianWarningUpperLit(0.49))
check('0.5秒で下段へ', !medianWarningUpperLit(0.5))
check('1.0秒で上段へ戻る', medianWarningUpperLit(1.0))
check('1.5秒で下段へ', !medianWarningUpperLit(1.5))

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
