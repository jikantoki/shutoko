/**
 * 警戒標識の判定テスト（合流・車線減少・急カーブ・信号機あり・重複抑制）。
 * 左右の取り違えと、交差点への誤配置を防ぐための検証。
 * 使い方: node tools/test-warning-signs.ts
 */
import {
  advanceFor,
  approachBend,
  curveEvents,
  curveThreshold,
  laneDecision,
  leftAngle,
  mergeDecision,
  mergeMainScore,
  signalDecision,
  warningSuppressed,
  type LaneFacts,
  type MergeFacts,
} from '../apps/client/src/game/world/warningSigns.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// 座標の約束: x東 / z南。東→北は左折で正、東→南は右折で負
check('東から北は左で正', near(leftAngle({ dx: 1, dz: 0 }, { dx: 0, dz: -1 }), Math.PI / 2))
check('東から南は右で負', near(leftAngle({ dx: 1, dz: 0 }, { dx: 0, dz: 1 }), -Math.PI / 2))
check('直進は0', near(leftAngle({ dx: 1, dz: 0 }, { dx: 1, dz: 0 }), 0))

check('予告距離は速度で伸びる', advanceFor(30) === 40 && advanceFor(50) === 55 && advanceFor(100) === 85)

// ---- 合流交通あり ----
const mergeBase: MergeFacts = {
  mainHeading: { dx: 1, dz: 0 }, // 東向き本線
  otherHeading: { dx: 0.94, dz: 0.34 }, // 左（北）側から右へ寄ってくる向き
  otherLateral: -8, // 本線の左側にいる
  mainToOutAngle: 0.05,
  otherToOutAngle: -0.35,
  crossTraffic: false,
  crossOutgoing: false,
  controlled: false,
  designatedMain: true,
}
check('左から合流はL', mergeDecision(mergeBase) === 'L')
check('右から合流はR', mergeDecision({ ...mergeBase, otherLateral: 8, otherHeading: { dx: 0.94, dz: -0.34 }, otherToOutAngle: 0.35 }) === 'R')
check('交差交通があれば立てない（交差点）', mergeDecision({ ...mergeBase, crossTraffic: true }) === null)
check('交差する流出があれば立てない', mergeDecision({ ...mergeBase, crossOutgoing: true }) === null)
check('信号・一時停止があれば立てない', mergeDecision({ ...mergeBase, controlled: true }) === null)
check('本線でない側には立てない', mergeDecision({ ...mergeBase, designatedMain: false }) === null)
check('合流側がほぼ重なれば側が決められず立てない', mergeDecision({ ...mergeBase, otherLateral: -1 }) === null)
check('本線が大きく曲がる所は合流でない', mergeDecision({ ...mergeBase, mainToOutAngle: 0.9 }) === null)
check('直角に交わる流入は合流でない', mergeDecision({ ...mergeBase, otherHeading: { dx: 0, dz: 1 } }) === null)
check('本線らしさは車線・格・直進で上がる',
  mergeMainScore(2, 3, 0) > mergeMainScore(1, 1, 0.4) && mergeMainScore(2, 3, 0) > mergeMainScore(2, 3, 0.5))

// ---- 車線数減少・幅員減少 ----
const laneBase: LaneFacts = {
  fromSimLanes: 2,
  toSimLanes: 1,
  fromDirWidth: 7.5,
  toDirWidth: 4.25,
  centerShift: 1.6, // 中心が右へ寄る = 左車線が無くなる
  straightAngle: 0.03,
  signalized: false,
  sameOneway: true,
  sameRoad: true,
  oddLanes: false,
  fork: false,
  fromLength: 120,
  toLength: 150,
}
const laneL = laneDecision(laneBase)
check('中心が右へ寄れば左車線減少', laneL?.type === 'lane' && laneL.side === 'L')
const laneR = laneDecision({ ...laneBase, centerShift: -1.6 })
check('中心が左へ寄れば右車線減少', laneR?.type === 'lane' && laneR.side === 'R')
check('ずれが無く狭くなれば幅員減少（左右を決めつけない）',
  laneDecision({ ...laneBase, centerShift: 0 })?.type === 'narrow')
check('ずれが測れなくても狭くなれば幅員減少',
  laneDecision({ ...laneBase, centerShift: null })?.type === 'narrow')
check('車線タグだけ変わって幅が同じなら立てない',
  laneDecision({ ...laneBase, centerShift: 0, toDirWidth: 7.5 }) === null)
check('信号交差点では立てない（右折レーンの終わりと区別できない）',
  laneDecision({ ...laneBase, signalized: true }) === null)
check('奇数車線（右折レーン疑い）では立てない', laneDecision({ ...laneBase, oddLanes: true }) === null)
check('分岐では立てない', laneDecision({ ...laneBase, fork: true }) === null)
check('一方通行が前後で違えば立てない（分離帯の開始）',
  laneDecision({ ...laneBase, sameOneway: false }) === null)
check('別の道路への接続では立てない', laneDecision({ ...laneBase, sameRoad: false }) === null)
check('直進継続でなければ立てない', laneDecision({ ...laneBase, straightAngle: 0.8 }) === null)
check('先が短ければ立てない（ちらつき）', laneDecision({ ...laneBase, toLength: 20 }) === null)
check('車線が増える所には立てない',
  laneDecision({ ...laneBase, fromSimLanes: 1, toSimLanes: 2, fromDirWidth: 4.25, toDirWidth: 7.5 }) === null)
check('車線数が同じで幅だけ狭くなれば幅員減少',
  laneDecision({ ...laneBase, fromSimLanes: 2, toSimLanes: 2, centerShift: 0 })?.type === 'narrow')
check('幅の変化が小さければ立てない',
  laneDecision({ ...laneBase, fromSimLanes: 2, toSimLanes: 2, centerShift: 0, toDirWidth: 6.5 }) === null)

// ---- 急カーブ ----
/** 直線 lead m → 半径 R で turnRad 曲がる（正=左）→ 直線 tail m の折れ線 */
function arc(lead: number, radius: number, turnRad: number, tail: number) {
  const xs: number[] = [0]
  const zs: number[] = [0]
  const cum: number[] = [0]
  let x = 0
  let z = 0
  let a = 0 // 東向きから左へ測った角度。向きは (cos a, -sin a)
  let s = 0
  const step = (ds: number, da: number) => {
    const mid = a + da / 2
    x += Math.cos(mid) * ds
    z += -Math.sin(mid) * ds
    a += da
    s += ds
    xs.push(x)
    zs.push(z)
    cum.push(s)
  }
  for (let d = 0; d < lead; d += 5) step(5, 0)
  const arcLen = Math.abs(turnRad) * radius
  for (let d = 0; d < arcLen; d += 5) step(5, (turnRad / arcLen) * 5)
  for (let d = 0; d < tail; d += 5) step(5, 0)
  return { xs, zs, cum, length: s }
}
const leftSharp = arc(100, 50, Math.PI / 2, 100)
const evL = curveEvents(leftSharp.xs, leftSharp.zs, leftSharp.cum, leftSharp.length, curveThreshold(40))
check('左急カーブを1つ検出', evL.length === 1 && evL[0].dir === 'L')
check('カーブ開始は直線の終わり付近', evL.length === 1 && evL[0].sStart > 60 && evL[0].sStart < 115)
const rightSharp = arc(100, 50, -Math.PI / 2, 100)
const evR = curveEvents(rightSharp.xs, rightSharp.zs, rightSharp.cum, rightSharp.length, curveThreshold(40))
check('右急カーブを1つ検出', evR.length === 1 && evR[0].dir === 'R')
const straight = arc(300, 50, 0, 0)
check('直線では検出しない', curveEvents(straight.xs, straight.zs, straight.cum, straight.length, curveThreshold(40)).length === 0)
const gentle = arc(100, 300, Math.PI / 6, 100)
check('緩いカーブでは検出しない', curveEvents(gentle.xs, gentle.zs, gentle.cum, gentle.length, curveThreshold(40)).length === 0)
check('高速道路並みの速度では緩めの半径でも検出する',
  curveEvents(arc(100, 85, Math.PI / 3, 100).xs, arc(100, 85, Math.PI / 3, 100).zs,
    arc(100, 85, Math.PI / 3, 100).cum, arc(100, 85, Math.PI / 3, 100).length, curveThreshold(60)).length === 1)

// S字（逆向きが近接）は1枚だけ、離れた同方向カーブは2枚
function joinArcs(parts: { lead: number; radius: number; turnRad: number; tail: number }[]) {
  // arc() を連結する代わりに、向きを引き継いで一続きに作る
  const xs: number[] = [0]
  const zs: number[] = [0]
  const cum: number[] = [0]
  let x = 0
  let z = 0
  let a = 0
  let s = 0
  const step = (ds: number, da: number) => {
    const mid = a + da / 2
    x += Math.cos(mid) * ds
    z += -Math.sin(mid) * ds
    a += da
    s += ds
    xs.push(x)
    zs.push(z)
    cum.push(s)
  }
  for (const p of parts) {
    for (let d = 0; d < p.lead; d += 5) step(5, 0)
    const arcLen = Math.abs(p.turnRad) * p.radius
    for (let d = 0; d < arcLen; d += 5) step(5, (p.turnRad / arcLen) * 5)
    for (let d = 0; d < p.tail; d += 5) step(5, 0)
  }
  return { xs, zs, cum, length: s }
}
const sCurve = joinArcs([
  { lead: 80, radius: 50, turnRad: Math.PI / 3, tail: 10 },
  { lead: 0, radius: 50, turnRad: -Math.PI / 3, tail: 100 },
])
check('S字で逆向き標識を近接させない',
  curveEvents(sCurve.xs, sCurve.zs, sCurve.cum, sCurve.length, curveThreshold(40)).length === 1)
const twoCurves = joinArcs([
  { lead: 80, radius: 50, turnRad: Math.PI / 3, tail: 220 },
  { lead: 0, radius: 50, turnRad: Math.PI / 3, tail: 100 },
])
check('離れたカーブはそれぞれ検出',
  curveEvents(twoCurves.xs, twoCurves.zs, twoCurves.cum, twoCurves.length, curveThreshold(40)).length === 2)

// ---- 信号機あり ----
const bent = arc(60, 60, Math.PI / 3, 40) // 終点の手前で曲がる進入路
const bend = approachBend(bent.xs, bent.zs, bent.cum, bent.length)
check('手前の屈曲を測れる', bend.angle > 0.5)
check('幹線・屈曲あり・信号の近くなら立てる',
  signalDecision({ kind: 'primary', limit: 50, length: 200, bendAngle: bend.angle, bendFromEnd: bent.length - bend.sPeak }))
check('屈曲が無ければ立てない',
  !signalDecision({ kind: 'primary', limit: 50, length: 200, bendAngle: 0.05, bendFromEnd: 40 }))
check('屈曲が信号から遠ければ立てない',
  !signalDecision({ kind: 'primary', limit: 50, length: 300, bendAngle: 0.6, bendFromEnd: 160 }))
check('生活道路には立てない',
  !signalDecision({ kind: 'residential', limit: 30, length: 200, bendAngle: 0.6, bendFromEnd: 40 }))
check('短い進入路には立てない',
  !signalDecision({ kind: 'primary', limit: 50, length: 80, bendAngle: 0.6, bendFromEnd: 40 }))

// ---- 重複抑制 ----
const placed = [{ x: 100, z: 200, fx: 1, fz: 0 }]
check('同じ向きで近くは重ねない', warningSuppressed(placed, 110, 205, 1, 0))
check('離れていれば立てる', !warningSuppressed(placed, 140, 200, 1, 0))
check('反対向きは抑制しない', !warningSuppressed(placed, 102, 200, -1, 0))
check('何も無ければ抑制しない', !warningSuppressed([], 0, 0, 1, 0))

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
