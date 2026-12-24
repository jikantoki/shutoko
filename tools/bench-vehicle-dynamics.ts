/**
 * 全車種の走行性能の計測。本物の PlayerCar を平らな地面・試験用の道路の上で動かして測る（描画なし）。
 * 変更前と比べるときは ROOT に変更前のソースの場所を渡して2回測り、--compare で表にする。
 *
 * 使い方:
 *   node --experimental-transform-types tools/bench-vehicle-dynamics.ts --out after.json
 *   ROOT=/path/to/old node --experimental-transform-types tools/bench-vehicle-dynamics.ts --out before.json
 *   node --experimental-transform-types tools/bench-vehicle-dynamics.ts --compare before.json after.json
 */
import { readFileSync, writeFileSync } from 'node:fs'
import type { EdgeData, NetworkData } from '../packages/shared/src/index.ts'
import type { CarModel } from '../packages/shared/src/index.ts'
import type { InputState } from '../apps/client/src/game/input/Input.ts'

const args = process.argv.slice(2)
type Row = Record<string, number | null>
type Result = { cars: Record<string, Row>; fps: Record<string, Row>; hitch: Record<string, Row>; cost: Row }
const f = (x: number | null | undefined, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toFixed(d))

if (args[0] === '--compare') {
  const [a, b] = [args[1], args[2]].map((p) => JSON.parse(readFileSync(p, 'utf8')) as Result)
  const table = (title: string, cols: [string, string, number][]) => {
    console.log(`\n${title}\n`)
    console.log(`| 車種 | ${cols.map((c) => c[1]).join(' | ')} |\n|---|${cols.map(() => '---').join('|')}|`)
    for (const m of Object.keys(b.cars)) console.log(`| ${m} | ${cols.map(([k, , d]) => `${f(a.cars[m]?.[k], d)}→${f(b.cars[m][k], d)}`).join(' | ')} |`)
  }
  table('加速（秒）・最高速（km/h）', [['t30', '0-30', 2], ['t60', '0-60', 2], ['t100', '0-100', 2], ['t160', '0-160', 1], ['t200', '0-200', 1], ['mid', '60-100', 2], ['top', '最高速', 0]])
  table('制動距離（m）・惰行の減速（m/s²）', [['stop80', '80-0', 1], ['stop100', '100-0', 1], ['stop200', '200-0', 1], ['wetStop', '雨の100-0', 1], ['coast100', '100km/hで離す', 2], ['coast40', '40km/hで離す', 2]])
  table('旋回', [['radius', '最小半径m', 1], ['lat', '最大横G', 2], ['wetLat', '雨の横G', 2], ['beta', '限界の横滑り角°', 1], ['resp', '操舵応答 秒', 2], ['over', 'ヨーの行き過ぎ%', 0], ['yawGain', '80km/hヨーゲイン 1/s', 2]])
  table('キー操作の横移動と安定性', [['tap100', '100km/hちょん押し m', 2], ['tap150', '150km/h', 2], ['tap200', '200km/h', 2], ['tapLat', '100km/hちょん押しの最大横G', 2], ['laneBeta', '車線変更の横滑り角°', 1], ['laneLate', '車線変更後の残りヨー°/s', 2], ['slalomBeta', 'スラローム横滑り角°', 1], ['slalomV', 'スラローム後km/h', 0]])
  table('駆動方式・姿勢', [['power', '旋回中全開の横G比', 2], ['powerBeta', '同・横滑り角°', 1], ['lift', '旋回中に戻したヨー比', 2], ['dive', '制動の前下がり°', 2], ['squat', '加速の後ろ下がり°', 2], ['roll', '旋回の傾き°', 2], ['bump', '段差の上下mm', 0], ['bumpTime', '段差の収まり秒', 2]])
  for (const [k, t] of [['fps', 'FPS'], ['hitch', '停止']] as const) {
    console.log(`\n| ${t} | 位置の差m | 速度の差km/h | 向きの差° |\n|---|---|---|---|`)
    for (const n of Object.keys(b[k])) console.log(`| ${n} | ${['pos', 'v', 'h'].map((c) => `${f(a[k][n]?.[c], 2)}→${f(b[k][n][c], 2)}`).join(' | ')} |`)
  }
  console.log('\n処理時間 µs/刻み（平均・p50・p95・p99・最大）・割り当て B/刻み')
  for (const [n, r] of [['前', a], ['後', b]] as const) console.log(`${n}: ${Object.entries(r.cost).map(([k, v]) => `${k} ${f(v, 2)}`).join(' / ')}`)
  process.exit(0)
}

const root = process.env.ROOT ?? new URL('..', import.meta.url).pathname
const ctx: object = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx), set: () => true })
;(globalThis as Record<string, unknown>).document = { createElement: () => ({ width: 1, height: 1, getContext: () => ctx, style: {} }) }
const shared = (await import(`${root}/packages/shared/src/index.ts`)) as typeof import('../packages/shared/src/index.ts')
const { PlayerCar } = (await import(`${root}/apps/client/src/game/vehicles/PlayerCar.ts`)) as typeof import('../apps/client/src/game/vehicles/PlayerCar.ts')
const { RoadIndex } = (await import(`${root}/apps/client/src/game/world/RoadIndex.ts`)) as typeof import('../apps/client/src/game/world/RoadIndex.ts')
const { RoadLayout } = (await import(`${root}/apps/client/src/game/world/RoadLayout.ts`)) as typeof import('../apps/client/src/game/world/RoadLayout.ts')

const DT = 1 / 120
const BASE: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }
type P3 = [number, number, number]
function world(pts: P3[]) {
  const e: EdgeData = { id: 0, from: 100, to: 101, pts: pts.flat(), lanes: 3, width: 12, limit: 80, kind: 'motorway', link: false, oneway: true, bridge: true, tunnel: false, next: [] }
  const net = new shared.RoadNetwork({ edges: [e], points: [] } as unknown as NetworkData)
  return { net, index: new RoadIndex(net), layout: new RoadLayout(net) }
}
// 平らな広い地面: 道路は遠くに1本だけ置き、道路の外（地面の高さ0）を走る
const flat = world([[90000, 0, 90000], [90100, 0, 90000]])
const bumpy = world([[0, 20, 0], [150, 20, 0], [150.4, 20.05, 0], [900, 20.05, 0]])
const plate = { region: '品川', classNo: '330', kana: 'さ', number: '1234', kind: 'private' }
type Body = { suspension: { pitch: number; roll: number; heave: number }; pitch: number }

class Rig {
  car: InstanceType<typeof PlayerCar>
  yaw = 0
  constructor(model: CarModel, kmh = 0, w = flat) {
    this.car = new PlayerCar(w.index, w.layout, model, '#ffffff', plate as never, shared.sanitizeCarOptions({}, 'sedan'))
    if (w === flat) this.car.placeAt(0, 0, 0, 0)
    else this.car.placeOn(w.net.edges[0], 5, 0)
    // 段・回転数を速さに合わせてから始める
    if (kmh > 0) {
      const pt = this.car.powertrain
      for (let i = 0; i < 900; i++) pt.update(DT, kmh / 3.6, 0.25, 0, false)
      this.car.vx = kmh / 3.6
    }
  }
  step(i: Partial<InputState>, dt = DT): void {
    const h = this.car.heading
    this.car.update(dt, { ...BASE, ...i }, [])
    this.yaw = (this.car.heading - h) / dt
  }
  get kmh() { return this.car.speed * 3.6 }
  get lat() { return this.car.speed * this.yaw }
  get beta() {
    const c = this.car
    const f0 = c.vx * Math.cos(c.heading) - c.vz * Math.sin(c.heading)
    const l0 = -(c.vx * Math.sin(c.heading) + c.vz * Math.cos(c.heading))
    return Math.abs(f0) < 1 ? 0 : Math.atan2(l0, f0) * 57.2958
  }
  get body() { return (this.car as unknown as Body).suspension }
}

function accel(model: CarModel): Row {
  const r = new Rig(model)
  const out: Row = { t30: null, t60: null, t100: null, t160: null, t200: null, squat: 0 }
  let top = 0
  for (let i = 0; i < 120 * 90; i++) {
    r.step({ throttle: 1 })
    for (const k of [30, 60, 100, 160, 200]) if (out[`t${k}`] === null && r.kmh >= k) out[`t${k}`] = (i + 1) * DT
    if (i < 240) out.squat = Math.max(out.squat!, r.body.pitch * 57.3)
    top = Math.max(top, r.kmh)
  }
  out.top = top
  const m = new Rig(model, 60)
  out.mid = null
  // 一定速で走っているところから踏み込む（キックダウン込み）
  for (let i = 0; i < 120 * 40; i++) { m.step({ throttle: 1 }); if (m.kmh >= 100) { out.mid = (i + 1) * DT; break } }
  return out
}
function stopFrom(model: CarModel, kmh: number, wet = 0): { d: number; dive: number } {
  const r = new Rig(model, kmh)
  r.car.wetness = wet
  // 濡れがならされる版でも同じ条件にする
  for (let i = 0; i < 1200; i++) { r.car.vx = kmh / 3.6; r.step({ throttle: 0.2 }) }
  r.car.vx = kmh / 3.6
  const x = r.car.position.x
  let dive = 0
  for (let i = 0; i < 120 * 40 && r.car.speed > 0.01; i++) { r.step({ brake: 1 }); dive = Math.max(dive, -r.body.pitch * 57.3) }
  return { d: r.car.position.x - x, dive }
}
/** 速さを保ってハンドルを一定に切る */
function corner(model: CarModel, kmh: number, amount: number, wet = 0, seconds = 4, then?: Partial<InputState>) {
  const r = new Rig(model, kmh)
  r.car.wetness = wet
  if (wet) for (let i = 0; i < 1200; i++) { r.car.vx = kmh / 3.6; r.step({ throttle: 0.2 }) }
  const v0 = kmh / 3.6
  const trace: number[] = []
  let lat = 0, beta = 0, roll = 0, n = 0
  for (let i = 0; i < seconds * 120; i++) {
    r.step({ steer: -amount, analog: true, throttle: Math.max(0, Math.min(1, (v0 - r.car.speed) * 0.8 + 0.1)) })
    trace.push(r.yaw)
    if (i > (seconds - 1) * 120) { lat += r.lat; beta += r.beta; roll += Math.abs(r.body.roll) * 57.3; n++ }
  }
  lat /= n; beta /= n; roll /= n
  let after = 0, afterYaw = 0, afterBeta = 0
  if (then) {
    const yaw0 = r.yaw
    let k = 0
    for (let i = 0; i < 120; i++) {
      r.step({ steer: -amount, analog: true, ...then })
      if (i > 36) { after += r.lat; afterYaw += r.yaw; afterBeta = Math.min(afterBeta, r.beta); k++ }
    }
    after = after / k / lat
    afterYaw = afterYaw / k / yaw0
  }
  return { lat, beta, roll, trace, v: r.car.speed, after, afterYaw, afterBeta }
}
function turning(model: CarModel): Row {
  const slow = model === 'moped'
  const kmh = slow ? 45 : 80
  let best = { lat: 0, beta: 0, roll: 0 }, amount = 1
  for (let a = 0.1; a <= 1.001; a += 0.05) { const c = corner(model, kmh, a); if (c.lat > best.lat) { best = c; amount = a } }
  let wet = 0
  for (let a = 0.1; a <= 1.001; a += 0.1) wet = Math.max(wet, corner(model, kmh, a, 1).lat)
  // 最小回転半径（時速6km・いっぱい切り）
  const r = new Rig(model, 6)
  for (let i = 0; i < 240; i++) r.step({ steer: -1, throttle: r.kmh < 6 ? 0.12 : 0 })
  const radius = Math.abs(r.car.speed / r.yaw)
  // 0.4G のステップ操舵: 落ち着いたヨーの90%に届くまで
  let lo = 0, hi = 1
  for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (corner(model, kmh, mid, 0, 2.5).lat < 4) lo = mid; else hi = mid }
  const step = corner(model, kmh, hi, 0, 3)
  const end = step.trace[step.trace.length - 1]
  const resp = step.trace.findIndex((y) => y >= end * 0.9) * DT
  const over = (Math.max(...step.trace.slice(0, 240)) / end - 1) * 100
  const act = Math.max(0.05, amount * 0.85)
  const on = corner(model, slow ? 35 : 60, act, 0, 3, { throttle: 1 })
  const off = corner(model, kmh, act, 0, 3, { throttle: 0 })
  return { radius, lat: best.lat / 9.8, wetLat: wet / 9.8, beta: best.beta, roll: best.roll, resp, over, yawGain: end / hi, power: on.after, powerBeta: on.afterBeta, lift: off.afterYaw }
}
function keyboard(model: CarModel, top: number): Row {
  const tap = (kmh: number) => {
    if (kmh > top * 0.97) return { side: null, lat: null }
    const r = new Rig(model, kmh)
    let lat = 0
    for (let i = 0; i < 240; i++) { r.step({ steer: i < 14 ? 1 : 0, throttle: 0.35 }); lat = Math.max(lat, Math.abs(r.lat)) }
    return { side: Math.abs(r.car.position.z), lat: lat / 9.8 }
  }
  const t100 = tap(model === 'moped' ? 50 : 100)
  // 車線変更: 右へ0.45秒 → 左へ0.45秒 → 離す
  const v = Math.min(120, top * 0.9)
  const l = new Rig(model, v)
  let laneBeta = 0, laneLate = 0
  for (let i = 0; i < 360; i++) {
    l.step({ steer: i < 54 ? 1 : i < 108 ? -1 : 0, throttle: 0.4 })
    laneBeta = Math.max(laneBeta, Math.abs(l.beta))
    if (i > 230) laneLate = Math.max(laneLate, Math.abs(l.yaw) * 57.3)
  }
  const s = new Rig(model, v)
  let slalomBeta = 0
  for (let i = 0; i < 960; i++) { s.step({ steer: Math.sin(i * DT * 4.2) > 0 ? 1 : -1, throttle: 0.6 }); slalomBeta = Math.max(slalomBeta, Math.abs(s.beta)) }
  return { tap100: t100.side, tapLat: t100.lat, tap150: tap(150).side, tap200: tap(200).side, laneBeta, laneLate, slalomBeta, slalomV: s.kmh }
}
function misc(model: CarModel, top: number): Row {
  const coast = (kmh: number) => {
    if (kmh > top) return null
    const r = new Rig(model, kmh)
    for (let i = 0; i < 120; i++) { r.car.vx = kmh / 3.6; r.step({ throttle: 0.2 }) }
    const v = r.car.speed
    for (let i = 0; i < 120; i++) r.step({})
    return v - r.car.speed
  }
  const b = new Rig(model, Math.min(60, top * 0.9), bumpy)
  let bump = 0, last = 0, hit = -1
  for (let i = 0; i < 120 * 20 && b.car.position.x < 260; i++) {
    b.step({ throttle: b.kmh < 58 ? 0.3 : 0.1 })
    if (b.car.position.x < 146) continue
    if (hit < 0) hit = i
    const h = Math.abs(b.body.heave) * 1000
    bump = Math.max(bump, h)
    if (h > Math.max(4, bump * 0.15)) last = i
  }
  return { coast100: coast(100), coast40: coast(40), bump, bumpTime: (last - hit) * DT }
}

const out: Result = { cars: {}, fps: {}, hitch: {}, cost: {} }
const only = args.includes('--cars') ? args[args.indexOf('--cars') + 1].split(',') : null
for (const m of shared.CAR_MODELS) {
  if (only && !only.includes(m)) continue
  const a = accel(m)
  const top = a.top!
  const s80 = top > 80 ? stopFrom(m, 80) : null, s100 = top > 100 ? stopFrom(m, 100) : null
  out.cars[m] = {
    ...a, ...turning(m), ...keyboard(m, top), ...misc(m, top),
    stop80: s80?.d ?? null, stop100: s100?.d ?? null, stop200: top > 200 ? stopFrom(m, 200).d : null,
    wetStop: top > 100 ? stopFrom(m, 100, 1).d : null, dive: s100?.dive ?? stopFrom(m, 45).dive,
  }
}

// ---- フレームレート: Game と同じ「経過時間をためて 1/120 秒ずつ進める」手順で、同じ操作を再生する ----
{
  const script = (t: number): Partial<InputState> => ({
    throttle: t < 7 ? 1 : t < 11 ? 0.4 : 0, brake: t > 12 ? 0.8 : 0,
    steer: t > 5 && t < 5.4 ? 1 : t >= 5.4 && t < 5.8 ? -1 : t > 7 && t < 9 ? -1 : t > 9.5 && t < 10.5 ? 1 : 0,
  })
  const play = (frames: Iterable<number>, model: CarModel) => {
    const r = new Rig(model)
    let acc = 0, t = 0
    for (const raw of frames) {
      acc += Math.min(raw, 0.1)
      t += raw
      const i = script(t)
      while (acc >= DT) { r.step(i); acc -= DT }
      if (t > 13.5) break
    }
    return r.car
  }
  const every = function* (d: number) { for (;;) yield d }
  const jitter = function* () { let s = 12345; for (;;) { s = (s * 1103515245 + 12345) & 0x7fffffff; yield 0.006 + (s / 0x7fffffff) * 0.034 } }
  const hitch = (ms: number) => function* () { let t = 0; for (;;) { const d = Math.abs(t - 8) < 1e-9 || (t < 8 && t + 1 / 60 > 8) ? ms / 1000 : 1 / 60; t += d; yield d } }
  const diff = (c: InstanceType<typeof PlayerCar>, ref: InstanceType<typeof PlayerCar>): Row => ({
    pos: Math.hypot(c.position.x - ref.position.x, c.position.z - ref.position.z), v: Math.abs(c.speed - ref.speed) * 3.6, h: Math.abs(c.heading - ref.heading) * 57.3,
  })
  const ref = play(every(1 / 960), 'sport-sedan')
  for (const n of [15, 20, 30, 60, 90, 120, 144, 240]) out.fps[n] = diff(play(every(1 / n), 'sport-sedan'), ref)
  out.fps['不規則6〜40ms'] = diff(play(jitter(), 'sport-sedan'), ref)
  for (const ms of [50, 100, 200]) out.hitch[`${ms}ms`] = diff(play(hitch(ms)(), 'sport-sedan'), ref)
}
// ---- 処理時間 ----
{
  const r = new Rig('sport-sedan', 100, world([[0, 20, 0], [90000, 20, 0]]))
  const c = r.car
  const input = { ...BASE, throttle: 0.4 }
  const none: never[] = []
  const N = 200000
  const run = (i: number) => { input.steer = Math.sin(i * 0.01) > 0.9 ? 0.1 : 0; if (c.position.x > 80000 || Math.abs(c.heading) > 0.4) { c.placeOn(c.edge!, 50, 0); c.vx = 28 } c.update(DT, input, none) }
  for (let i = 0; i < 30000; i++) run(i)
  const t = new Float64Array(N)
  for (let i = 0; i < N; i++) { const s = performance.now(); run(i); t[i] = (performance.now() - s) * 1000 }
  t.sort()
  ;(globalThis as { gc?: () => void }).gc?.()
  const h0 = process.memoryUsage().heapUsed
  for (let i = 0; i < 5000; i++) run(i)
  out.cost = { 平均: t.reduce((a, b) => a + b, 0) / N, p50: t[N >> 1], p95: t[Math.floor(N * 0.95)], p99: t[Math.floor(N * 0.99)], 最大: t[N - 1], 割り当て: (process.memoryUsage().heapUsed - h0) / 5000 }
}
const file = args.includes('--out') ? args[args.indexOf('--out') + 1] : null
if (file) writeFileSync(file, JSON.stringify(out, null, 1))
else console.log(JSON.stringify(out, null, 1))
