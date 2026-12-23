/**
 * 営業時間の開閉遷移（openingHours.ts openFractionAt）の検証。
 * シャッターが境界時刻に瞬間移動せず、12分（ゲーム内時間）かけて
 * 開く／閉まる段階表示になることを確認する。
 *
 * 使い方: node tools/test-opening-hours.ts
 */
import {
  ALWAYS_OPEN,
  DEFAULT_NON_RESIDENTIAL,
  isOpenAt,
  openFractionAt,
  parseOpeningHours,
} from '../apps/client/src/game/world/openingHours.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const mon = 0
const def = DEFAULT_NON_RESIDENTIAL // 10:00-20:00

assert(isOpenAt(def, mon, 12 * 60), '既定は昼に営業中')
assert(!isOpenAt(def, mon, 21 * 60), '既定は21時に閉店中')
assert(openFractionAt(def, mon, 12 * 60) === 1, '営業の真ん中は全開（1）')
assert(openFractionAt(def, mon, 21 * 60) === 0, '閉店の真ん中は全閉（0）')
assert(openFractionAt(def, mon, 9 * 60) === 0, '開店1時間前は全閉')

// 開店: 10:00ちょうどはまだほぼ閉まっていて、12分後に全開
const atOpen = openFractionAt(def, mon, 10 * 60)
const midOpen = openFractionAt(def, mon, 10 * 60 + 6)
const afterOpen = openFractionAt(def, mon, 10 * 60 + 12)
assert(atOpen < 0.2, `開店時刻直後は少しだけ開く（${atOpen.toFixed(2)}）`)
assert(midOpen > 0.3 && midOpen < 0.7, `開店6分後は半分ほど開く（${midOpen.toFixed(2)}）`)
assert(afterOpen === 1, '開店12分後は全開')

// 閉店: 20:00ちょうどはまだほぼ開いていて、12分後に全閉
const atClose = openFractionAt(def, mon, 20 * 60)
const midClose = openFractionAt(def, mon, 20 * 60 + 6)
const afterClose = openFractionAt(def, mon, 20 * 60 + 12)
assert(atClose > 0.8, `閉店時刻直後は少しだけ閉まる（${atClose.toFixed(2)}）`)
assert(midClose > 0.3 && midClose < 0.7, `閉店6分後は半分ほど閉まる（${midClose.toFixed(2)}）`)
assert(afterClose === 0, '閉店12分後は全閉')

// 単調性（開く方向・閉まる方向とも逆行しない）
let prev = -1
for (let m = 10 * 60; m <= 10 * 60 + 12; m += 2) {
  const v = openFractionAt(def, mon, m)
  assert(v >= prev, `開店遷移が単調（${m}分: ${v.toFixed(2)}）`)
  prev = v
}
prev = 2
for (let m = 20 * 60; m <= 20 * 60 + 12; m += 2) {
  const v = openFractionAt(def, mon, m)
  assert(v <= prev, `閉店遷移が単調（${m}分: ${v.toFixed(2)}）`)
  prev = v
}

// 24時間営業は常に全開、定休日は常に全閉
assert(openFractionAt(ALWAYS_OPEN, mon, 3 * 60) === 1, '24時間営業は深夜も全開')
const closedSunday = parseOpeningHours('Mo-Sa 10:00-20:00; Su off')!
assert(openFractionAt(closedSunday, 6, 12 * 60) === 0, '定休日（日曜）は昼も全閉')
assert(openFractionAt(closedSunday, mon, 12 * 60) === 1, '営業日（月曜）は昼に全開')

// 深夜跨ぎ（18:00-02:00）は翌1時に全開、3時に全閉
const night = parseOpeningHours('18:00-02:00')!
assert(openFractionAt(night, mon, 1 * 60) === 1, '深夜跨ぎは翌1時に全開')
assert(openFractionAt(night, mon, 3 * 60) === 0, '深夜跨ぎは翌3時に全閉')
const nightClose = openFractionAt(night, mon, 2 * 60 + 6)
assert(nightClose > 0.3 && nightClose < 0.7, `深夜跨ぎの閉店遷移も段階表示（${nightClose.toFixed(2)}）`)

console.log('test-opening-hours: 全件合格')
