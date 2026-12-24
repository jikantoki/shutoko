/**
 * 自分の車の物理の数値検証（加速・制動・旋回・操舵・荷重移動・雨・駆動方式・二輪・フレームレート）。
 * 道路や描画は使わず、PlayerCar と同じ部品（vehicleDynamics・powertrain・steering）を
 * PlayerCar と同じ順で進める。変更前の式（1本の加速曲線＋切れ角どおりの旋回）も並べて比べる。
 *
 * 使い方: node tools/test-vehicle-dynamics.ts [--table]
 */
import { PLAYER_CARS, WHEELBASE } from '../apps/client/src/game/vehicles/CarFactory.ts'
import { DYNAMICS } from '../apps/client/src/game/vehicles/dynamicsSpec.ts'
import { BikeDynamics, VehicleDynamics, tireCurve, wetGrip } from '../apps/client/src/game/vehicles/vehicleDynamics.ts'
import { Powertrain } from '../apps/client/src/game/vehicles/powertrain.ts'
import { ENGINES, Gearbox } from '../apps/client/src/game/vehicles/engine.ts'
import { SteeringFilter, steerLimit } from '../apps/client/src/game/input/steering.ts'
import type { InputState } from '../apps/client/src/game/input/Input.ts'
import { CAR_MODELS, type CarModel } from '../packages/shared/src/protocol.ts'
import { isTwoWheelModel } from '../packages/shared/src/plate.ts'

let failed = 0
const check = (ok: boolean, msg: string) => {
  if (!ok) failed++
  console.log(`${ok ? 'OK' : 'NG'}: ${msg}`)
}
const DT = 1 / 120
const NEUTRAL: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }

/** PlayerCar.update の運動の部分と同じ手順（道路・壁・坂なし） */
class Car {
  x = 0; y = 0; heading = 0
  vx = 0; vy = 0
  steer = 0
  yaw = 0
  lat = 0
  wet = 0
  readonly d: VehicleDynamics
  readonly bike: BikeDynamics | null
  readonly engine: Powertrain
  readonly filter = new SteeringFilter()
  readonly spec: (typeof PLAYER_CARS)[CarModel]
  readonly model: CarModel
  constructor(model: CarModel, speed = 0) {
    this.model = model
    this.spec = PLAYER_CARS[model]
    this.d = new VehicleDynamics(DYNAMICS[model], WHEELBASE[model], this.spec.grip, this.spec.brake ?? 11 * Math.sqrt(this.spec.grip / 10))
    this.bike = isTwoWheelModel(model) ? new BikeDynamics(WHEELBASE[model], this.spec.grip) : null
    this.engine = new Powertrain(ENGINES[model], DYNAMICS[model])
    this.vx = speed
    // 走っている状態から始めるときは段を合わせておく
    for (let i = 0; i < 600 && speed > 0; i++) this.engine.update(DT, speed, 0.4, 0, false)
  }
  step(input: Partial<InputState>, dt = DT): void {
    const i = { ...NEUTRAL, ...input }
    const v = this.vx
    const spec = DYNAMICS[this.model]
    const limit = steerLimit(v, WHEELBASE[this.model], this.spec.grip * 0.95 * wetGrip(this.wet, v), this.bike ? 0.002 : spec.slipFront * (i.analog ? 0.5 : 0.32))
    const drift = this.bike || v < 3 ? 0 : Math.atan2(this.vy, v)
    this.steer = this.filter.update(dt, i, Math.abs(v), limit, this.bike ? 0 : this.d.slipRear, drift)
    const r = Math.min(1.2, Math.max(0, v) / this.spec.maxSpeed)
    let drive = i.throttle * (this.spec.accel * (1 - r * r) + 1.2 * (1 - r))
    if (drive > 0) drive *= this.engine.factor(v)
    const brake = v > 0 ? (Math.max(0, i.brake - 0.05) / 0.95) * this.d.brakeMax : 0
    this.engine.update(dt, v, i.throttle, i.brake, false)
    const airBase = 0.00042 * (this.spec.dragScale ?? 1) * v * Math.abs(v)
    const air = airBase * spec.drag
    if (drive > 0) drive += (air - airBase) * i.throttle
    if (Math.abs(v) > 0.1) drive -= this.engine.engineBrake(i.throttle) * Math.sign(v)
    drive = this.engine.deliver(dt, drive)
    const resist = -air - 0.15 * Math.max(-1, Math.min(1, v / 0.5))
    if (this.bike) {
      this.bike.step(dt, v, this.steer, this.wet, i.handbrake)
      const share = this.bike.longitudinal()
      const stop = brake * share * dt
      let vf = v + (drive * share + resist) * dt
      vf = Math.abs(vf) <= stop ? 0 : vf - Math.sign(vf) * stop
      this.vx = vf
      this.vy *= Math.exp(-9 * dt)
      this.yaw = this.bike.yawRate
    } else {
      this.d.vx = v
      this.d.vy = this.vy
      this.d.step(dt, { steer: this.steer, drive, brake, handbrake: i.handbrake, resist, wet: this.wet })
      this.vx = this.d.vx
      this.vy = this.d.vy
      this.yaw = this.d.yawRate
    }
    this.lat = this.vx * this.yaw
    this.heading += this.yaw * dt
    this.x += (this.vx * Math.cos(this.heading) - this.vy * Math.sin(this.heading)) * dt
    this.y += (this.vx * Math.sin(this.heading) + this.vy * Math.cos(this.heading)) * dt
  }
}
function accelTime(model: CarModel, toKmh: number, wet = 0): number {
  const c = new Car(model)
  c.wet = wet
  for (let t = 0; t < 120; t += DT) { c.step({ throttle: 1 }); if (c.vx * 3.6 >= toKmh) return t }
  return Infinity
}
/** 変更前の式 */
function oldAccelTime(model: CarModel, toKmh: number): number {
  const s = PLAYER_CARS[model]
  let v = 0
  for (let t = 0; t < 120; t += DT) {
    const r = v / s.maxSpeed
    v += (s.accel * (1 - r * r) + 1.2 * (1 - r) - 0.00042 * (s.dragScale ?? 1) * v * v - (v > 0.1 ? 0.15 : 0)) * DT
    if (v * 3.6 >= toKmh) return t
  }
  return Infinity
}
function topSpeed(model: CarModel): number {
  const c = new Car(model)
  for (let t = 0; t < 120; t += DT) c.step({ throttle: 1 })
  return c.vx * 3.6
}
function oldTop(model: CarModel): number {
  const s = PLAYER_CARS[model]
  let v = 0
  for (let t = 0; t < 120; t += DT) {
    const r = v / s.maxSpeed
    v += (s.accel * (1 - r * r) + 1.2 * (1 - r) - 0.00042 * (s.dragScale ?? 1) * v * v - (v > 0.1 ? 0.15 : 0)) * DT
  }
  return v * 3.6
}
function stopping(model: CarModel, fromKmh: number, wet = 0): number {
  const c = new Car(model, fromKmh / 3.6)
  c.wet = wet
  for (let t = 0; t < 60 && c.vx > 0; t += DT) c.step({ brake: 1 })
  return c.x
}
/** その速さを保って、ハンドルを量 amount だけ切り続けたときの落ち着いた旋回 */
function corner(model: CarModel, kmh: number, amount: number, o: { wet?: number; throttle?: number; brake?: number } = {}) {
  const v0 = kmh / 3.6
  const c = new Car(model, v0)
  c.wet = o.wet ?? 0
  let yaw = 0, slip = 0, n = 0, maxYaw = 0
  for (let t = 0; t < 4; t += DT) {
    const hold = Math.max(0, Math.min(1, (v0 - c.vx) * 0.8 + 0.1))
    c.step({ steer: -amount, analog: true, throttle: o.throttle ?? hold, brake: o.brake ?? 0 })
    maxYaw = Math.max(maxYaw, c.yaw)
    if (t > 2.5) { yaw += c.yaw; slip += Math.atan2(c.vy, c.vx); n++ }
  }
  return { car: c, yaw: yaw / n, radius: c.vx / (yaw / n), lat: (yaw / n) * c.vx, slip: slip / n, overshoot: maxYaw / (yaw / n) }
}

if (process.argv.includes('--table')) {
  console.log('| 車種 | 駆動 | 0-100km/h 前→後 | 最高速 前→後 | 100-0km/h 前→後 | 雨の100-0 | 80km/h最大横G | 60km/h一杯の半径 |\n|---|---|---|---|---|---|---|---|')
  for (const m of CAR_MODELS) {
    const s = PLAYER_CARS[m]
    const oldStop = (() => { let v = 100 / 3.6, x = 0; while (v > 0) { v -= ((s.brake ?? 11) + 0.15 + 0.00042 * v * v) * DT; x += v * DT } return x })()
    const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—')
    const slow = s.maxSpeed * 3.6 < 100
    let g = 0
    for (let a = 0.2; a <= 1; a += 0.05) g = Math.max(g, Math.abs(corner(m, slow ? 50 : 80, a).lat) / 9.8)
    console.log(`| ${s.label} | ${DYNAMICS[m].drive} | ${f(oldAccelTime(m, slow ? 50 : 100))}→${f(accelTime(m, slow ? 50 : 100))}秒 | ${f(oldTop(m), 0)}→${f(topSpeed(m), 0)}km/h | ${slow ? '—' : `${f(oldStop)}→${f(stopping(m, 100))}m`} | ${slow ? '—' : `${f(stopping(m, 100, 1))}m`} | ${g.toFixed(2)}G | ${f(corner(m, slow ? 45 : 60, 1).radius)}m |`)
  }
  process.exit(0)
}

// ---- 加速・最高速・制動（従来の速さを保つ） ----
check(Math.abs(tireCurve(1) - 1) < 1e-9 && tireCurve(3) < 0.95 && tireCurve(3) > 0.7, 'タイヤの横力は最大のあとゆるやかに落ちる')
for (const m of CAR_MODELS) {
  const slow = PLAYER_CARS[m].maxSpeed * 3.6 < 100
  const to = slow ? 50 : 100
  const a = accelTime(m, to), b = oldAccelTime(m, to)
  const top = topSpeed(m), ot = oldTop(m)
  const okA = a < b * 1.35 && a > b * 0.85
  const okT = Math.abs(top - ot) < ot * 0.04
  if (!okA || !okT) check(false, `${m}: 0-${to} ${b.toFixed(2)}→${a.toFixed(2)}秒 最高速 ${ot.toFixed(0)}→${top.toFixed(0)}km/h`)
}
check(failed === 0, '全車種で 0-100km/h が従来の0.85〜1.35倍、最高速が従来の±4%に収まる')
for (const m of ['sedan', 'coupe', 'kei', 'kei-truck', 'super-bike'] as CarModel[]) {
  const d = stopping(m, 100)
  check(d > 9 && d < 44, `${m}: 100km/h から ${d.toFixed(1)}m で止まる（雨 ${stopping(m, 100, 1).toFixed(1)}m）`)
}
check(stopping('sedan', 100, 1) > stopping('sedan', 100) * 1.25, '雨では制動距離が伸びる')

// ---- ギア・トルク ----
{
  // 高い段のまま踏み込んだ瞬間は弱く、キックダウンすると強くなる
  const p = new Powertrain(ENGINES.sedan, DYNAMICS.sedan)
  for (let i = 0; i < 1200; i++) p.update(DT, 80 / 3.6, 0.1, 0, false)
  const cruise = p.gearbox.gear
  const lazy = p.factor(80 / 3.6)
  for (let i = 0; i < 240; i++) p.update(DT, 80 / 3.6 + i * 0.03, 1, 0, false)
  const kick = p.factor(80 / 3.6)
  check(p.gearbox.gear < cruise && kick > lazy * 1.4, `キックダウンで力が出る（${cruise}速 ${lazy.toFixed(2)} → ${p.gearbox.gear}速 ${kick.toFixed(2)}）`)
  let shifts = 0, last = 1
  const c = new Car('sedan')
  for (let t = 0; t < 40; t += DT) { c.step({ throttle: 1 }); if (c.engine.gearbox.gear !== last) { shifts++; last = c.engine.gearbox.gear } }
  check(shifts <= ENGINES.sedan.gears.length, `全開加速で変速が行き来しない（${shifts}回）`)
}

// ---- 旋回 ----
for (const m of ['sedan', 'compact-sport', 'coupe', 'kei-wagon', 'one-box', 'kei-offroad'] as CarModel[]) {
  let best = 0
  for (let a = 0.2; a <= 1.001; a += 0.05) best = Math.max(best, corner(m, 80, a).lat)
  const g = PLAYER_CARS[m].grip
  const full = corner(m, 80, 1)
  check(best > g * 0.86 && best < g * 1.05, `${m}: 80km/h の最大の横加速度 ${best.toFixed(1)}m/s²（基準 ${g}）`)
  check(Math.abs(full.slip) < 0.35 && full.lat > best * 0.75, `${m}: ハンドルをいっぱいに切っても回らない（車体の横滑り ${(full.slip * 57.3).toFixed(1)}°）`)
}
{
  const c = corner('sedan', 40, 0.25)
  const kin = 2.7 / Math.tan(c.car.steer)
  check(Math.abs(c.radius - kin) / kin < 0.15, `ゆるい旋回はほぼ切れ角どおり（半径 ${c.radius.toFixed(1)}m / 幾何 ${kin.toFixed(1)}m）`)
}
// 駆動方式: 限界の旋回中に全開にしたときの向きの変化
{
  const push = (m: CarModel) => {
    const c = new Car(m, 60 / 3.6)
    for (let t = 0; t < 2; t += DT) c.step({ steer: -0.55, analog: true, throttle: c.vx < 60 / 3.6 ? 0.5 : 0 })
    const before = c.yaw * c.vx
    let r = 0, n = 0, beta = 0
    for (let t = 0; t < 1; t += DT) { c.step({ steer: -0.55, analog: true, throttle: 1 }); if (t > 0.3) { r += c.yaw * c.vx; n++; beta = Math.min(beta, Math.atan2(c.vy, c.vx)) } }
    return { change: r / n / before, beta: beta * 57.3 }
  }
  const ff = push('compact-sport'), fr = push('coupe'), awd = push('kei-offroad')
  console.log(`旋回中に全開: FF 横加速度×${ff.change.toFixed(2)} 尻の流れ${ff.beta.toFixed(1)}° / FR ×${fr.change.toFixed(2)} ${fr.beta.toFixed(1)}° / 4WD ×${awd.change.toFixed(2)} ${awd.beta.toFixed(1)}°`)
  check(fr.beta < ff.beta - 1, 'FRは踏むと後ろが流れ、FFは流れない')
}
{
  // ブレーキを残したまま曲がると、曲がる力と止まる力を分け合う
  const plain = corner('sedan', 80, 0.6)
  const c = new Car('sedan', 100 / 3.6)
  let lat = 0, dec = 0, n = 0
  for (let t = 0; t < 1.2; t += DT) { c.step({ steer: -0.6, analog: true, brake: 1 }); if (t > 0.4) { lat += Math.abs(c.d.ay); dec += -c.d.ax; n++ } }
  lat /= n; dec /= n
  const circle = Math.hypot(lat / 10, dec / 11.4)
  check(circle < 1.12 && dec < 10.6, `摩擦円: ブレーキ＋旋回の合計が限界を越えない（横 ${lat.toFixed(1)}・縦 ${dec.toFixed(1)}m/s²、比 ${circle.toFixed(2)}）`)
  check(plain.lat > lat, '強いブレーキ中は曲がる力が減る')
}
// ---- 高速の操舵安定性 ----
for (const kmh of [100, 180, 240]) {
  const c = new Car('coupe', kmh / 3.6)
  for (let t = 0; t < 0.12; t += DT) c.step({ steer: 1, throttle: 0.4 })
  let side = 0, late = 0
  for (let t = 0; t < 2.5; t += DT) { c.step({ throttle: 0.4 }); if (t > 1.5) late = Math.max(late, Math.abs(c.yaw)); side = c.y }
  check(late < 0.01 && Math.abs(c.vy) < 0.3, `${kmh}km/h でちょん押し（0.12秒）しても揺れ残らない（横へ ${Math.abs(side).toFixed(1)}m）`)
}
{
  // 左右に激しく切り返しても（スラローム）スピンしない
  const c = new Car('sport-sedan', 120 / 3.6)
  let worst = 0
  for (let t = 0; t < 8; t += DT) { c.step({ steer: Math.sin(t * 4.2) > 0 ? 1 : -1, throttle: 0.6 }); worst = Math.max(worst, Math.abs(Math.atan2(c.vy, c.vx))) }
  check(worst < 0.5 && c.vx > 5, `120km/h のスラロームでスピンしない（最大の横滑り ${(worst * 57.3).toFixed(0)}°）`)
}
{
  // サイドブレーキで後ろを出せて、離せば戻る
  const c = new Car('coupe', 80 / 3.6)
  let drift = 0
  for (let t = 0; t < 0.7; t += DT) { c.step({ steer: -1, handbrake: true }); drift = Math.max(drift, Math.abs(Math.atan2(c.vy, c.vx))) }
  for (let t = 0; t < 2.5; t += DT) { c.step({ throttle: 0.3 }); drift = Math.max(drift, Math.abs(Math.atan2(c.vy, c.vx))) }
  check(drift > 0.3 && Math.abs(Math.atan2(c.vy, Math.max(1, c.vx))) < 0.12, `サイドブレーキで滑り（最大 ${(drift * 57.3).toFixed(0)}°）、離すと立て直せる`)
}
// ---- 雨 ----
{
  const dry = corner('sedan', 90, 0.7).lat, wet = corner('sedan', 90, 0.7, { wet: 1 }).lat
  check(wet < dry * 0.85 && wet > dry * 0.6, `雨では横のグリップが落ちる（${dry.toFixed(1)} → ${wet.toFixed(1)}m/s²）`)
  const fr = accelTime('coupe', 60, 1) / accelTime('coupe', 60)
  const awd = accelTime('kei-offroad', 60, 1) / accelTime('kei-offroad', 60)
  check(awd < fr - 0.02, `雨の発進は4WDが強い（遅くなる割合 4WD ×${awd.toFixed(2)}・後輪駆動 ×${fr.toFixed(2)}）`)
}
// ---- 二輪 ----
{
  const c = new Car('bike', 80 / 3.6)
  let at90 = NaN
  const target = Math.atan(10.5 / 9.8)
  for (let t = 0; t < 2; t += DT) { c.step({ steer: -1, throttle: 0.3 }); if (Number.isNaN(at90) && c.bike!.lean > target * 0.85) at90 = t }
  check(at90 > 0.2 && at90 < 0.8, `バイクの倒し込みに ${at90.toFixed(2)}秒かかる（最大バンク ${(c.bike!.lean * 57.3).toFixed(0)}°）`)
  check(c.lat > 9 && c.lat < 11, `バイクの横加速度 ${c.lat.toFixed(1)}m/s²`)
  let over = 0
  for (let t = 0; t < 2; t += DT) { c.step({}); over = Math.min(over, c.bike!.lean) }
  check(over > -0.08 && Math.abs(c.bike!.lean) < 0.01, '離すと行き過ぎずに起き上がる')
}
// ---- フレームレート（Game は 1/120 秒固定で進める。画面の fps で変わるのは入力を読む間隔だけ） ----
{
  const run = (fps: number) => {
    const c = new Car('sport-sedan')
    let acc = 0
    let input: Partial<InputState> = {}
    for (let f = 0; f < 12 * fps; f++) {
      const t = f / fps
      input = { throttle: t < 6 ? 1 : 0, brake: t > 9 ? 1 : 0, steer: t > 5 && t < 7 ? 0.5 : t >= 7 && t < 8.5 ? -0.4 : 0, analog: true }
      acc += 1 / fps
      while (acc >= DT - 1e-9) { c.step(input); acc -= DT }
    }
    return c
  }
  const [a, b, c] = [30, 60, 120].map(run)
  const d = Math.max(Math.hypot(a.x - c.x, a.y - c.y), Math.hypot(b.x - c.x, b.y - c.y))
  check(d < 3, `30・60・120FPS で12秒走った位置の差 ${d.toFixed(2)}m（走行 ${Math.hypot(c.x, c.y).toFixed(0)}m）`)
  const gear = (fps: number) => { const g = new Gearbox(ENGINES.sedan); let v = 0; for (let i = 0; i < 8 * fps; i++) { v += 6 / fps; g.update(1 / fps, v, 1) } return g }
  const g30 = gear(30), g120 = gear(120)
  check(g30.gear === g120.gear && Math.abs(g30.rpm - g120.rpm) < 250, `メーター・音の変速も fps で変わらない（${g30.gear}速 ${g30.rpm.toFixed(0)} / ${g120.gear}速 ${g120.rpm.toFixed(0)}rpm）`)
}
if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
console.log('全部OK')
