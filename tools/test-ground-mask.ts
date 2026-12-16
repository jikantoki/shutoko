/**
 * 半地下道路で地面・水面・予備平面が車に被らないための判定テスト。
 * 使い方: node tools/test-ground-mask.ts
 */
import { BACKUP_GROUND_Y, GROUND_MASK_DEPTH, needsGroundHeightMask } from '../apps/client/src/game/world/groundMask.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// 地面が路面より高い所は、深い掘割でなくても地面の高さの型が要る
check('地面が路面と同じ高さでは型は路面の高さでよい', !needsGroundHeightMask(0))
check('地面が0.3m高いだけではまだ要らない', !needsGroundHeightMask(0.3))
check('半地下（0.5m）で地面の高さの型が要る', needsGroundHeightMask(0.5))
check('半地下（1.5m）で地面の高さの型が要る', needsGroundHeightMask(1.5))
check('深い掘割（6m）でも要る', needsGroundHeightMask(6))
check('高架（地面が下）では要らない', !needsGroundHeightMask(-6))
check('しきい値は0.3m', GROUND_MASK_DEPTH === 0.3)

// 予備の大きな平面は地形の最低標高（-2mで切り取り）より下にあること。
// 以前の -1.6m では、路面がそれより低い区間で平面が車を横切っていた
check('予備平面は地形の最低標高-2mより下', BACKUP_GROUND_Y < -2)
check('予備平面は以前の-1.6mより下', BACKUP_GROUND_Y < -1.6)

if (fail) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
