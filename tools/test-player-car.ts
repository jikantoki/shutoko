/**
 * PlayerCar を本物の道路索引・壁（RoadIndex・RoadLayout）の上で動かす検証。
 * 接地・段差・坂・壁・追突・自動運転の追従を数値で見る。
 * 変更前と比べるときは ROOT に変更前のソースの場所を渡す（合否は判定しない）。
 *
 * 使い方: node --experimental-transform-types tools/test-player-car.ts
 */
import type { EdgeData, NetworkData } from '../packages/shared/src/index.ts'
import type { InputState } from '../apps/client/src/game/input/Input.ts'
import type { Obstacle } from '../apps/client/src/game/vehicles/PlayerCar.ts'

const compare = process.env.ROOT
const root = compare ?? new URL('..', import.meta.url).pathname
// 文字を描く先だけの代わり（ナンバープレートの絵は検証に関係ない）
const ctx = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx), set: () => true })
;(globalThis as Record<string, unknown>).document = { createElement: () => ({ width: 1, height: 1, getContext: () => ctx, style: {} }) }
const shared = (await import(`${root}/packages/shared/src/index.ts`)) as typeof import('../packages/shared/src/index.ts')
const { PlayerCar } = (await import(`${root}/apps/client/src/game/vehicles/PlayerCar.ts`)) as typeof import('../apps/client/src/game/vehicles/PlayerCar.ts')
const { RoadIndex } = (await import(`${root}/apps/client/src/game/world/RoadIndex.ts`)) as typeof import('../apps/client/src/game/world/RoadIndex.ts')
const { RoadLayout } = (await import(`${root}/apps/client/src/game/world/RoadLayout.ts`)) as typeof import('../apps/client/src/game/world/RoadLayout.ts')
const { Autopilot } = (await import(`${root}/apps/client/src/game/autopilot.ts`)) as typeof import('../apps/client/src/game/autopilot.ts')
const { WHEELBASE } = (await import(`${root}/apps/client/src/game/vehicles/CarFactory.ts`)) as typeof import('../apps/client/src/game/vehicles/CarFactory.ts')

let failed = 0
const check = (ok: boolean, msg: string) => {
  if (compare) return
  if (!ok) failed++
  console.log(`${ok ? 'OK' : 'NG'}: ${msg}`)
}
const DT = 1 / 120
const IN: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: true }
type P3 = [number, number, number]
function world(roads: { pts: P3[]; lanes?: number; bridge?: boolean; from?: number; to?: number; kind?: EdgeData['kind']; limit?: number; next?: number[] }[]) {
  const edges = roads.map((r, id): EdgeData => ({
    id, from: r.from ?? id * 2 + 100, to: r.to ?? id * 2 + 101, pts: r.pts.flat(), lanes: r.lanes ?? 3, width: (r.lanes ?? 3) * 3.5 + 1.5,
    limit: r.limit ?? 80, kind: r.kind ?? 'motorway', link: false, oneway: true, bridge: r.bridge ?? true, tunnel: false, next: r.next ?? [],
  }))
  const net = new shared.RoadNetwork({ edges, points: [] } as unknown as NetworkData)
  return { net, index: new RoadIndex(net), layout: new RoadLayout(net) }
}
const plate = { region: '品川', classNo: '330', kana: 'さ', number: '1234', kind: 'private' }
const opts = shared.sanitizeCarOptions({}, 'sedan')
function carOn(w: ReturnType<typeof world>, model: Parameters<typeof WHEELBASE extends Record<infer K, number> ? (k: K) => void : never>[0], s = 5, lateral = 0) {
  const car = new PlayerCar(w.index, w.layout, model, '#ffffff', plate as never, opts)
  car.placeOn(w.net.edges[0], s, lateral)
  return car
}

// ---- 坂の折れ目（0% → 8% → 0%）を 120km/h で越える ----
{
  const w = world([{ pts: [[0, 20, 0], [200, 20, 0], [300, 28, 0], [600, 28, 0]] }])
  const car = carOn(w, 'sedan')
  car.vx = 120 / 3.6
  let gap = 0, jerk = 0, lastY = car.position.y, lastV = 0
  for (let t = 0; t < 14 && car.position.x < 560; t += DT) {
    car.update(DT, { ...IN, throttle: car.speed < 33 ? 0.4 : 0 }, [])
    const hit = w.index.query(car.position.x, car.position.z, car.position.y, 3)
    if (hit) gap = Math.max(gap, Math.abs(hit.y - car.position.y))
    const v = (car.position.y - lastY) / DT
    jerk = Math.max(jerk, Math.abs(v - lastV))
    lastY = car.position.y
    lastV = v
  }
  console.log(`[坂の折れ目] 路面からの最大のずれ ${(gap * 100).toFixed(1)}cm・上下の速さの急変 ${jerk.toFixed(2)}m/s`)
  check(gap < 0.35, '路面から浮かない・めり込まない')
}
// ---- 壁に浅い角度（8度）・深い角度（35度）で当たる ----
for (const [deg, kmh] of [[8, 120], [35, 80]] as const) {
  const w = world([{ pts: [[0, 20, 0], [400, 20, 0], [900, 20, 0]] }])
  const car = carOn(w, 'sedan', 50)
  car.heading = (-deg * Math.PI) / 180
  car.vx = (kmh / 3.6) * Math.cos(car.heading)
  car.vz = -(kmh / 3.6) * Math.sin(car.heading)
  const start = kmh
  let after = NaN, maxLat = 0, spin = 0, contact = 0, h0 = car.heading
  let firstHit = -1
  for (let t = 0; t < 3; t += DT) {
    car.update(DT, { ...IN, throttle: 0.3 }, [])
    maxLat = Math.max(maxLat, Math.abs(car.position.z))
    if (car.crashed > 0) contact++
    if (firstHit < 0 && car.crashed > 0) firstHit = t
    spin = Math.max(spin, Math.abs(car.heading - h0) / DT)
    h0 = car.heading
    if (firstHit >= 0 && t > firstHit + 1.5 && Number.isNaN(after)) after = Math.hypot(car.vx, car.vz) * 3.6
  }
  console.log(`[壁 ${deg}度・${kmh}km/h] 1.5秒後 ${after.toFixed(0)}km/h（当たる前 ${start}） 横の最大 ${maxLat.toFixed(2)}m 向きの最大の変化 ${(spin * 57.3).toFixed(0)}度/秒 向き ${(car.heading * 57.3).toFixed(0)}度`)
  check(maxLat < 6.2, '壁を突き抜けない')
  check(Math.abs(Math.atan2(Math.sin(car.heading), Math.cos(car.heading))) < 0.9, '壁に当たっても後ろを向かない')
  if (deg === 8) check(after > start * 0.75, '浅い接触なら速さの大半を残して滑っていく')
}
// ---- 前の車へ追突（端に当たる） ----
{
  const w = world([{ pts: [[0, 20, 0], [900, 20, 0]] }])
  const car = carOn(w, 'sedan', 50)
  car.vx = 60 / 3.6
  const o: Obstacle = { x: 62, y: 20, z: 0.9, dx: 1, dz: 0, len: 4.7, width: 1.8, id: 1, type: 0, v: 30 / 3.6 }
  let overlap = 0, turn = 0, n = 0
  for (let t = 0; t < 4; t += DT) {
    o.x += o.v * DT
    car.update(DT, IN, [o])
    for (const im of car.impacts) { o.v = Math.max(0, o.v + im.dv); o.x += im.ds; if (im.speed > 0.5) n++ }
    car.impacts.length = 0
    turn = Math.max(turn, Math.abs(car.heading))
    overlap = Math.max(overlap, 0)
  }
  console.log(`[追突 60→30km/h] 自分 ${(car.speed * 3.6).toFixed(0)}km/h・相手 ${(o.v * 3.6).toFixed(0)}km/h・衝突の記録 ${n}回・向きの変化 ${(turn * 57.3).toFixed(1)}度`)
  check(turn < 0.8 && car.speed > 0, '追突しても回転しない・跳ね飛ばされない')
  check(o.v * 3.6 > 38, '相手は前へ押し出される')
}
// ---- 自動運転: カーブ・前車への追従・停止 ----
{
  // 直線も細かく打つ（長い直線とカーブの境目では、中心線の平滑化で点が前後することがあるため）
  const arc: P3[] = Array.from({ length: 31 }, (_, i): P3 => [i * 10, 20, 0])
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * (Math.PI / 2)
    arc.push([300 + 90 * Math.sin(a), 20, 90 - 90 * Math.cos(a)])
  }
  for (let z = 100; z <= 900; z += 10) arc.push([390, 20, z])
  for (const model of ['sedan', 'one-box', 'coupe', 'bike', 'kei-truck'] as const) {
    const w = world([{ pts: arc, limit: 60, lanes: 2 }])
    const car = carOn(w, model, 5, shared.RoadNetwork.laneOffset(w.net.edges[0], 0))
    const ap = new Autopilot(w.net, new Float32Array(w.net.allEdgeIdCapacity).fill(4))
    const e = w.net.edges[0]
    const plan = ap.plan({ edge: e, s: 5 }, { edgeId: 0, s: e.length - 10, name: '終点' }, 12)
    if (!plan.ok) throw new Error(plan.reason)
    ap.start(plan.route, 0)
    ap.allowOvertake = false
    let off = 0, decel = 0, jerk = 0, jerkN = 0, lastA = 0, lastV = 0, lamps = 0, lampOn = false, status = '', minGap = Infinity
    // 前を走る車: 40km/h で走り、途中で止まって、また走り出す
    const lead: Obstacle = { x: 0, y: 20, z: 0, dx: 1, dz: 0, len: 4.7, width: 1.8, id: 2, type: 0, v: 11 }
    let ls = 120
    const smp = shared.createSample()
    let input: InputState = IN
    let k = 0
    for (let t = 0; t < 160 && status !== 'arrived'; t += DT, k++) {
      const lv = t > 25 && t < 40 ? 0 : 11
      lead.v += Math.max(-2.5 * DT, Math.min(1.5 * DT, lv - lead.v))
      ls += lead.v * DT
      w.net.sample(e, Math.min(ls, e.length - 1), shared.RoadNetwork.laneOffset(e, 0), smp)
      Object.assign(lead, { x: smp.x, z: smp.z, dx: smp.dx, dz: smp.dz })
      const obs = ls < e.length - 2 ? [lead] : []
      if (k % 2 === 0) {
        const r = ap.update(DT * 2, { x: car.position.x, y: car.position.y, z: car.position.z, heading: car.heading, speed: car.speed }, t, 12, obs, WHEELBASE[model])
        status = r.status
        input = r.input as InputState
        if (status !== 'driving') { if (status !== 'arrived') break }
      }
      car.update(DT, input, obs)
      const hit = w.index.query(car.position.x, car.position.z, car.position.y, 3)
      if (hit && car.speed > 1) off = Math.max(off, Math.abs(hit.lateral - shared.RoadNetwork.laneOffset(e, 0)))
      if (obs.length) minGap = Math.min(minGap, Math.hypot(lead.x - car.position.x, lead.z - car.position.z) - 4.7)
      if (k % 12 === 0) {
        const a = (car.speed - lastV) / (DT * 12)
        lastV = car.speed
        if (t > 1) { decel = Math.max(decel, -a); jerk += Math.abs(a - lastA) / (DT * 12); jerkN++ }
        lastA = a
        if (car.braking !== lampOn) { lamps++; lampOn = car.braking }
      }
    }
    console.log(`[自動運転 ${model}] ${status}・車線からのずれ 最大${off.toFixed(2)}m・最大減速 ${decel.toFixed(1)}m/s²・加速度の変化 ${(jerk / jerkN).toFixed(2)}m/s³・ブレーキランプの切替 ${lamps}回・前車との最小の間隔 ${minGap.toFixed(1)}m`)
    check(status === 'arrived', `${model}: 目的地で止まる`)
    check(off < 0.9, `${model}: 半径90mのカーブで車線からはみ出さない`)
    check(minGap > 2, `${model}: 止まった前車に近づきすぎない`)
  }
}
// ---- 1刻みの計算時間 ----
{
  const w = world([{ pts: [[0, 20, 0], [900, 20, 0]] }])
  const car = carOn(w, 'sedan', 50)
  for (let i = 0; i < 20000; i++) { if (car.position.x > 800) car.placeOn(w.net.edges[0], 50, 0); car.update(DT, { ...IN, throttle: 0.5 }, []) }
  const m0 = process.memoryUsage().heapUsed
  const t0 = performance.now()
  const N = 100000
  const input = { ...IN, throttle: 0.5 }
  const none: Obstacle[] = []
  for (let i = 0; i < N; i++) { if (car.position.x > 800) car.placeOn(w.net.edges[0], 50, 0); car.update(DT, input, none) }
  console.log(`[計算時間] ${(((performance.now() - t0) / N) * 1000).toFixed(2)}µs/刻み（60FPSの1フレーム = 2刻み） ヒープの増え ${((process.memoryUsage().heapUsed - m0) / N).toFixed(0)}B/刻み（GC込みの目安）`)
}
if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
console.log('全部OK')
