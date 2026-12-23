/**
 * スーパーバイク（2026-12-24追加）の検証。
 * 見た目はバイクと同じで、最高速500km/h・加速とブレーキ減速度はバイクの3倍。
 * PlayerCar と同じ加減速の式で模擬し、500km/h近くまで上がることと、
 * ブレーキでバイクの約1/3の距離で止まることを確認する。
 *
 * 使い方: node tools/test-super-bike.ts
 */
import { PLAYER_CARS } from '../apps/client/src/game/vehicles/CarFactory.ts'
import { CAR_MODELS, sanitizeModel } from '../packages/shared/src/protocol.ts'
import { isTwoWheelModel } from '../packages/shared/src/plate.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const bike = PLAYER_CARS.bike
const superBike = PLAYER_CARS['super-bike']

assert((CAR_MODELS as readonly string[]).includes('super-bike'), 'CAR_MODELS に super-bike がある')
assert(sanitizeModel('super-bike') === 'super-bike', 'sanitizeModel が super-bike を通す')
assert(isTwoWheelModel('super-bike'), '2輪ナンバーの扱いになる')
assert(superBike.label === 'スーパーバイク', '表示名はスーパーバイク')
assert(Math.abs(superBike.maxSpeed * 3.6 - 500) < 0.01, `最高速は500km/h（${(superBike.maxSpeed * 3.6).toFixed(1)}km/h）`)
assert(superBike.accel === bike.accel * 3, `加速はバイクの3倍（${bike.accel} → ${superBike.accel}）`)
assert((superBike.brake ?? 11) === 33, 'ブレーキ減速度は共通11の3倍（33）')
assert(superBike.grip === bike.grip, 'グリップはバイクと同じ')

// PlayerCar.update と同じ式（平坦路・全開）で最高速まで模擬する
function simulateTopSpeed(spec: typeof superBike, seconds: number): number {
  let vf = 0
  const dt = 1 / 120
  for (let t = 0; t < seconds; t += dt) {
    const r = Math.max(0, vf) / spec.maxSpeed
    let acc = spec.accel * (1 - r * r) + 1.2 * (1 - r)
    acc -= 0.00042 * (spec.dragScale ?? 1) * vf * Math.abs(vf)
    if (Math.abs(vf) > 0.1) acc -= 0.15
    vf += acc * dt
  }
  return vf * 3.6
}

const topKmh = simulateTopSpeed(superBike, 60)
assert(topKmh > 490, `全開60秒で490km/hを超える（${topKmh.toFixed(1)}km/h）`)
assert(topKmh <= 500.5, `500km/hを大きく超えない（${topKmh.toFixed(1)}km/h）`)

// ブレーキ制動距離（空気抵抗込み、同じ初速から）
function brakingDistance(spec: typeof superBike, fromKmh: number): number {
  let vf = fromKmh / 3.6
  let dist = 0
  const dt = 1 / 120
  while (vf > 0) {
    let acc = -(spec.brake ?? 11)
    acc -= 0.00042 * (spec.dragScale ?? 1) * vf * vf
    acc -= 0.15
    vf = Math.max(0, vf + acc * dt)
    dist += vf * dt
  }
  return dist
}

const bikeStop = brakingDistance(bike, 100)
const superStop = brakingDistance(superBike, 100)
assert(superStop < bikeStop / 2.5, `100km/hからの制動距離はバイクの約1/3（${bikeStop.toFixed(1)}m → ${superStop.toFixed(1)}m）`)

console.log('全件合格')
