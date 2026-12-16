/**
 * 半地下道路で地面・水面・予備平面が車に被らないための判定テスト。
 * 使い方: node tools/test-ground-mask.ts
 */
import { BACKUP_GROUND_Y, GROUND_MASK_DEPTH, TUNNEL_BACKUP_MASK_STENCIL, needsGroundHeightMask, needsTunnelBackupMask } from '../apps/client/src/game/world/groundMask.ts'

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

// 予備平面（-2.6m）がトンネルの箱（路面〜天井5.5m）の中を横切る区間だけ、
// トンネル専用の型（値2）が要る。路面標高-8.1〜-2.6mが該当する
check('山手トンネル最深部（路面10.0m）では要らない', !needsTunnelBackupMask(10.0, 5.5))
check('路面が平面より上（-2.0m）では要らない', !needsTunnelBackupMask(-2.0, 5.5))
check('路面が平面と同じ高さでは要らない', !needsTunnelBackupMask(BACKUP_GROUND_Y, 5.5))
check('浅い深いトンネル（路面-3.0m）で要る', needsTunnelBackupMask(-3.0, 5.5))
check('湾岸線級（路面-6.0m）で要る', needsTunnelBackupMask(-6.0, 5.5))
check('天井が平面に届く境目（路面-8.0m）で要る', needsTunnelBackupMask(-8.0, 5.5))
check('天井が平面より下（路面-8.2m）では要らない', !needsTunnelBackupMask(-8.2, 5.5))
check('最低部（路面-13.6m）では要らない', !needsTunnelBackupMask(-13.6, 5.5))
check('低い天井（4.2m）でも横切れば要る', needsTunnelBackupMask(-5.0, 4.2))
check('低い天井が平面より下なら要らない', !needsTunnelBackupMask(-7.0, 4.2))
check('トンネル専用の型は値2（地面を消す値1と別）', TUNNEL_BACKUP_MASK_STENCIL === 2)

if (fail) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
