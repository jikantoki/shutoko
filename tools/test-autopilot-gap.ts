/**
 * 自動運転の前車追従（1秒車間）の判定・収束テスト。
 * 使い方: node tools/test-autopilot-gap.ts
 *
 * 以前は速度によらず前車の後ろ2.5mが目標で、60km/hでも車間は
 * 約0.15秒分しかなかった。目標車間が走行時は前車の速度×1秒・停車時は5mに
 * なり、接近・割り込み・停車列のどれでもその車間に収束することを見る。
 */
import { FOLLOW_HEADWAY_SEC, FOLLOW_MIN_GAP_M, followGapTarget, followSpeedLimit } from '../apps/client/src/game/followGap.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
const kmh = (v: number) => v / 3.6
const DECEL = 2.2 // autopilot.ts の PROFILE_DECEL と同じ

check('目標車間時間は1秒', FOLLOW_HEADWAY_SEC === 1.0)
check('停車時の車間は5m', FOLLOW_MIN_GAP_M === 5.0)
check('停車した前車の後ろは5m', followGapTarget(0) === 5.0)
check('時速18km/h（5m/s）までは5mを下回らない', followGapTarget(kmh(18)) === 5.0)
check('時速36km/hでは10m（1秒車間）', near(followGapTarget(kmh(36)), 10, 1e-9))
check('時速60km/hでは約16.7m（1秒車間）', near(followGapTarget(kmh(60)), 16.67, 0.01))
check('時速100km/hでは約27.8m（1秒車間）', near(followGapTarget(kmh(100)), 27.78, 0.01))

// 目標速度: 車間が目標ちょうどなら前車と同じ、広ければ速く、狭ければ遅く
check('車間が目標ちょうどなら前車と同じ速度', near(followSpeedLimit(10, 10, DECEL), 10, 1e-9))
check('車間が広ければ前車より速く走れる', followSpeedLimit(30, 10, DECEL) > 10)
check('車間が狭ければ前車より落として開け直す', followSpeedLimit(5, 10, DECEL) < 10)
check('停車した前車の5m手前では止まる速度', followSpeedLimit(5.0, 0, DECEL) === 0)
check('停車した前車へ近づくほど目標速度が下がる',
  followSpeedLimit(25, 0, DECEL) > followSpeedLimit(15, 0, DECEL) &&
  followSpeedLimit(15, 0, DECEL) > followSpeedLimit(7, 0, DECEL))

/**
 * 簡易シミュレーション。自車は目標速度へ加速度制限つきで追従し
 * （ペダル制御＋車両の応答の近似）、前車は指定速度で走る。
 * 巡航速度の上限も掛ける（autopilot.ts の速度プロファイルと同じ形）。
 */
function simulate(opts: {
  leadSpeed: number | ((t: number) => number)
  egoSpeed: number
  gap: number
  cruise: number
  seconds: number
}) {
  const dt = 0.05
  let v = opts.egoSpeed
  let gap = opts.gap
  let minGap = gap
  let minEgoSpeed = v
  for (let t = 0; t < opts.seconds; t += dt) {
    const vLead = typeof opts.leadSpeed === 'function' ? opts.leadSpeed(t) : opts.leadSpeed
    let vTarget = Math.min(opts.cruise, followSpeedLimit(gap, vLead, DECEL))
    // 止まっている前車では autopilot.ts の停止地点への直線的な速度上限も掛かる
    // （停止線・停車列へのクリープ接近で行き過ぎないための既存の仕組み）
    if (vLead < 0.5) {
      const stopDist = gap - followGapTarget(vLead)
      if (stopDist < 14) vTarget = Math.min(vTarget, Math.max(0, (stopDist - 1.2) * 0.4))
      if (stopDist < 2.2) vTarget = 0
    }
    const accel = Math.max(-5, Math.min(3, (vTarget - v) * 1.2))
    v = Math.max(0, v + accel * dt)
    gap += (vLead - v) * dt
    minGap = Math.min(minGap, gap)
    minEgoSpeed = Math.min(minEgoSpeed, v)
  }
  const vLeadEnd = typeof opts.leadSpeed === 'function' ? opts.leadSpeed(opts.seconds) : opts.leadSpeed
  return { v, gap, minGap, minEgoSpeed, vLeadEnd }
}

// 速い自車が遅い前車に追いつく: 1秒車間で落ち着き、詰めすぎない
{
  const r = simulate({ leadSpeed: kmh(60), egoSpeed: kmh(90), gap: 80, cruise: kmh(90), seconds: 60 })
  check(`追いついたら1秒車間（約16.7m）で追従する（実測 ${r.gap.toFixed(1)}m）`,
    near(r.gap, followGapTarget(kmh(60)), 0.6))
  check(`接近中も目標車間を大きく割り込まない（最小 ${r.minGap.toFixed(1)}m）`,
    r.minGap > followGapTarget(kmh(60)) - 1.5)
  check('追従速度は前車と同じになる', near(r.v, kmh(60), 0.3))
}

// 割り込み等で詰まった状態から: 前車より落として1秒車間まで開け直す
{
  const r = simulate({ leadSpeed: kmh(80), egoSpeed: kmh(80), gap: 7, cruise: kmh(95), seconds: 60 })
  check(`詰まった車間を開け直して1秒車間（約22.2m）になる（実測 ${r.gap.toFixed(1)}m）`,
    near(r.gap, followGapTarget(kmh(80)), 0.8))
  check('開け直す間は前車より遅くなる', r.minEgoSpeed < kmh(80) - 0.5)
  check(`車間はこれ以上詰まらない（最小 ${r.minGap.toFixed(1)}m）`, r.minGap >= 6.8)
}

// 停車列の後ろ: 5mを空けて止まる
{
  const r = simulate({ leadSpeed: 0, egoSpeed: kmh(40), gap: 50, cruise: kmh(55), seconds: 60 })
  // 既存の停止制御（停止地点の2.2m手前で目標速度0）と合わせて、
  // 5m以上を空けて止まる（行き過ぎて詰めない）
  check(`停車した前車の手前で5m以上を空けて止まる（実測 ${r.gap.toFixed(1)}m）`,
    r.gap >= 5.0 && r.gap <= 7.5)
  check('止まり切る', r.v < 0.1)
  check(`5mを割り込まない（最小 ${r.minGap.toFixed(1)}m）`, r.minGap >= 5.0)
}

// 前車が減速したら、新しい速度の1秒車間に合わせ直す
{
  const r = simulate({
    // 前車は5秒目から4秒かけて80→40km/hへ減速する
    leadSpeed: (t) => kmh(80) + (kmh(40) - kmh(80)) * Math.max(0, Math.min(1, (t - 5) / 4)),
    egoSpeed: kmh(80),
    gap: followGapTarget(kmh(80)),
    cruise: kmh(95),
    seconds: 60,
  })
  check(`前車の減速後は新しい1秒車間（約11.1m）になる（実測 ${r.gap.toFixed(1)}m）`,
    near(r.gap, followGapTarget(kmh(40)), 0.6))
  check(`減速中も車間を大きく割り込まない（最小 ${r.minGap.toFixed(1)}m）`,
    r.minGap > followGapTarget(kmh(40)) - 1.5)
}

if (fail) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
