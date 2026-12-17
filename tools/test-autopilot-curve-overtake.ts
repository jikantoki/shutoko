/**
 * 自動運転のカーブ速度と追い越し開始の判定テスト。
 * 使い方: node tools/test-autopilot-curve-overtake.ts
 *
 * 以前はカーブの曲率を10m刻みの向きの変化で測っていたため、折れ線の
 * 頂点で曲率が跳ねて滑らかなカーブでも落としすぎ、追い越しは車間65mを
 * 切ってから判定を始めるため前車に追いついて減速してからになっていた。
 * 平滑化した曲率・横加速度と、速度差から決める開始距離を見る。
 */
import {
  curveSpeedLimit,
  curveWindowM,
  desiredCruiseSpeed,
  latAccelLimit,
  overtakeTriggerGap,
  OVERTAKE_CONFIRM_SEC,
  OVERTAKE_INDICATOR_SEC,
  OVERTAKE_LATERAL_CLEAR_SEC,
  smoothedCurvature,
} from '../apps/client/src/game/autopilotPlan.ts'
import { followGapTarget, followSpeedLimit } from '../apps/client/src/game/followGap.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
const kmh = (v: number) => v / 3.6
const toKmh = (v: number) => v * 3.6

// 横加速度: 首都高・速度無視で上がる
check('一般道・通常の横加速度は3.0', latAccelLimit(false, false) === 3.0)
check('首都高・通常の横加速度は3.6', latAccelLimit(true, false) === 3.6)
check('一般道・速度無視の横加速度は3.8', latAccelLimit(false, true) === 3.8)
check('首都高・速度無視の横加速度は4.8', latAccelLimit(true, true) === 4.8)

// カーブ速度の目安（半径ごとの許容速度）
{
  const r200ignore = toKmh(curveSpeedLimit(1 / 200, latAccelLimit(true, true)))
  const r200normal = toKmh(curveSpeedLimit(1 / 200, latAccelLimit(true, false)))
  const r100ignore = toKmh(curveSpeedLimit(1 / 100, latAccelLimit(true, true)))
  check(`半径200m・首都高速度無視で約112km/h（実測 ${r200ignore.toFixed(0)}）`, near(r200ignore, 112, 2))
  check(`半径200m・首都高通常で約96km/h（実測 ${r200normal.toFixed(0)}）`, near(r200normal, 96, 2))
  check(`半径100m・首都高速度無視で約79km/h（実測 ${r100ignore.toFixed(0)}）`, near(r100ignore, 79, 2))
  // 旧方式（横加速度2.4・真の曲率）より速いこと
  check('旧方式より落としすぎない', r200ignore > toKmh(curveSpeedLimit(1 / 200, 2.4)) + 25)
}

// 折れ線カーブの曲率平滑化: 半径200m・頂点間隔25mの折れ線を10m刻みで測る
{
  const R = 200
  const vertexStep = 25 // 頂点間隔（m、弧長）
  // 位置 s での道路の向き。折れ線なので頂点の間は一定、頂点で一気に変わる
  const dirAt = (s: number) => Math.floor(s / vertexStep) * (vertexStep / R)
  let oldKappaMax = 0
  for (let d = 0; d <= 400; d += 10) {
    const angle = Math.abs(dirAt(d + 10) - dirAt(d))
    oldKappaMax = Math.max(oldKappaMax, angle / 10)
  }
  const window = Math.round(curveWindowM(kmh(90)) / 10) * 10
  let newKappaMax = 0
  let newKappaMin = Infinity
  for (let d = 0; d <= 400; d += 10) {
    const kappa = smoothedCurvature(dirAt(d + window) - dirAt(d), window)
    newKappaMax = Math.max(newKappaMax, kappa)
    newKappaMin = Math.min(newKappaMin, kappa)
  }
  check(`旧方式の曲率は真値0.005の2倍以上に跳ねる（実測 ${oldKappaMax.toFixed(4)}）`, oldKappaMax >= 0.01)
  check(`平滑化した曲率は真値の±30%に収まる（実測 ${newKappaMin.toFixed(4)}〜${newKappaMax.toFixed(4)}）`,
    newKappaMin >= 0.005 * 0.7 && newKappaMax <= 0.005 * 1.3)
  const oldSpeed = toKmh(curveSpeedLimit(oldKappaMax, 2.4))
  const newSpeed = toKmh(curveSpeedLimit(newKappaMax, latAccelLimit(true, true)))
  check(`同じカーブで旧約${oldSpeed.toFixed(0)}km/h→新約${newSpeed.toFixed(0)}km/hまで落とさない`,
    newSpeed > oldSpeed + 40)
}

// 曲率の窓は速度で伸びる
check('低速では窓30m', curveWindowM(kmh(20)) === 30)
check('時速90km/hでは窓約47m', near(curveWindowM(kmh(90)), 46.5, 0.1))
check('高速でも窓は64mまで', curveWindowM(kmh(180)) === 64)

// 出したい速度: 速度無視では巡航より上を基準にする
check('通常は巡航速度そのまま', desiredCruiseSpeed(kmh(75), false, kmh(90)) === kmh(75))
check('速度無視では巡航+43km/h級が基準', near(desiredCruiseSpeed(kmh(75), true, kmh(80)), kmh(75) + 12, 0.01))
check('速度無視で既に速ければ今の速度が基準', desiredCruiseSpeed(kmh(75), true, kmh(140)) === kmh(140))

// 追い越し開始距離: 速度差が大きいほど手前から
{
  const gapFast = overtakeTriggerGap(kmh(130), kmh(80))
  const gapMid = overtakeTriggerGap(kmh(90), kmh(60))
  const gapSlow = overtakeTriggerGap(kmh(60), kmh(50))
  check(`時速130→80km/hの前車では約${gapFast.toFixed(0)}m手前から判定する`, gapFast > 110)
  check(`時速90→60km/hの前車では約${gapMid.toFixed(0)}m手前から判定する`, gapMid > 70 && gapMid < gapFast)
  check('速度差が小さいときは近くてよい', gapSlow < gapMid)
  check('開始距離は検出範囲190mを超えない', overtakeTriggerGap(kmh(200), kmh(40)) <= 175)
  check('止まっている前車でも最低32mは取る', overtakeTriggerGap(kmh(30), 0) >= 32)
}

// 開始から移り切るまで減速せずに済むか（簡易シミュレーション）
// 追い越しを決めた間は元の車線の前車への追従上限を緩める（autopilot.ts の
// overtakeRelaxFollow）ので、車間が緊急水準（1秒車間の55%）まで詰まらない
// 限り上限は掛からないものとして、速度が落ちるかを見る
function simulateOvertakeStart(egoKmh: number, leadKmh: number, triggerGap: number) {
  const dt = 0.05
  const desired = kmh(egoKmh)
  const lead = kmh(leadKmh)
  let v = desired
  let gap = triggerGap
  let minV = v
  const clearTime = OVERTAKE_CONFIRM_SEC + OVERTAKE_INDICATOR_SEC + OVERTAKE_LATERAL_CLEAR_SEC
  for (let t = 0; t < clearTime; t += dt) {
    const emergency = gap <= Math.max(7, followGapTarget(lead) * 0.55)
    const vTarget = emergency
      ? Math.min(desired, followSpeedLimit(gap, lead, 2.2))
      : desired
    const accel = Math.max(-5, Math.min(3, (vTarget - v) * 1.2))
    v = Math.max(0, v + accel * dt)
    gap += (lead - v) * dt
    minV = Math.min(minV, v)
  }
  return { minV, gap }
}
{
  const r = simulateOvertakeStart(90, 60, overtakeTriggerGap(kmh(90), kmh(60)))
  check(`時速90→60km/hでも移り切るまでほぼ減速しない（最低 ${toKmh(r.minV).toFixed(0)}km/h）`,
    r.minV > kmh(90) - 1.5)
  check(`移り切る頃の車間は1秒車間前後を保つ（実測 ${r.gap.toFixed(1)}m）`,
    r.gap > followGapTarget(kmh(60)) - 2)
  const r2 = simulateOvertakeStart(130, 80, overtakeTriggerGap(kmh(130), kmh(80)))
  check(`時速130→80km/hでも移り切るまでほぼ減速しない（最低 ${toKmh(r2.minV).toFixed(0)}km/h）`,
    r2.minV > kmh(130) - 2)
  // 旧方式（車間65mから判定・確認1秒＋ウィンカー3秒＋横移動約2.6秒）では減速する
  const old = (() => {
    const dt = 0.05
    const desired = kmh(90)
    const lead = kmh(60)
    let v = desired
    let gap = 65
    let minV = v
    for (let t = 0; t < 1 + 3 + 2.6; t += dt) {
      const vTarget = Math.min(desired, followSpeedLimit(gap, lead, 2.2))
      const accel = Math.max(-5, Math.min(3, (vTarget - v) * 1.2))
      v = Math.max(0, v + accel * dt)
      gap += (lead - v) * dt
      minV = Math.min(minV, v)
    }
    return minV
  })()
  check(`旧方式では移り切る前に減速していた（最低 ${toKmh(old).toFixed(0)}km/h）`, old < kmh(90) - 3)
}

if (fail) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
