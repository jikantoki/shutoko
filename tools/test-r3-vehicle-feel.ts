/**
 * 運転フィールの検証（R3）。本物の PlayerCar を平らな地面と試験用の道路で動かし、
 * 操作の試験（車線変更・スラローム・長いコーナー・駐車・坂・ドリフト・横風・雨・二輪・長時間）を数値で見る。
 * 数値で分かるのは破綻しないことと傾向だけで、楽しいかどうかは画面で走って確かめること。
 *
 * 使い方: node --experimental-transform-types tools/test-r3-vehicle-feel.ts
 */
import type { CarModel, EdgeData, NetworkData } from '../packages/shared/src/index.ts'
import type { InputState } from '../apps/client/src/game/input/Input.ts'

const ctx: object = new Proxy({}, { get: (_, k) => (k === 'measureText' ? () => ({ width: 10 }) : () => ctx), set: () => true })
;(globalThis as Record<string, unknown>).document = { createElement: () => ({ width: 1, height: 1, getContext: () => ctx, style: {} }) }
const shared = await import('../packages/shared/src/index.ts')
const { PlayerCar, tunedSpec } = await import('../apps/client/src/game/vehicles/PlayerCar.ts')
const { PLAYER_CARS } = await import('../apps/client/src/game/vehicles/CarFactory.ts')
const { DYNAMICS } = await import('../apps/client/src/game/vehicles/dynamicsSpec.ts')
const { RoadIndex } = await import('../apps/client/src/game/world/RoadIndex.ts')
const { RoadLayout } = await import('../apps/client/src/game/world/RoadLayout.ts')

let failed = 0
const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'OK' : 'NG'}: ${msg}`) }
const DT = 1 / 120
const DEG = 180 / Math.PI
const BASE: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: false, horn: false, flash: false, indicator: 0, analog: false }
type P3 = [number, number, number]
function world(pts: P3[]) {
  const e: EdgeData = { id: 0, from: 100, to: 101, pts: pts.flat(), lanes: 3, width: 12, limit: 80, kind: 'motorway', link: false, oneway: true, bridge: true, tunnel: false, next: [] }
  const net = new shared.RoadNetwork({ edges: [e], points: [] } as unknown as NetworkData)
  return { net, index: new RoadIndex(net), layout: new RoadLayout(net) }
}
const flat = world([[90000, 0, 90000], [90100, 0, 90000]])
const plate = { region: '品川', classNo: '330', kana: 'さ', number: '1234', kind: 'private' }
const opts = shared.sanitizeCarOptions({}, 'sedan')
type Car = InstanceType<typeof PlayerCar>
function make(model: CarModel, kmh = 0, o: { w?: ReturnType<typeof world>; wet?: number } = {}): Car {
  const w = o.w ?? flat
  const car = new PlayerCar(w.index, w.layout, model, '#ffffff', plate as never, opts)
  if (w === flat) car.placeAt(0, 0, 0, 0)
  else car.placeOn(w.net.edges[0], 5, 0)
  for (let i = 0; i < 900 && kmh > 0; i++) car.powertrain.update(DT, kmh / 3.6, 0.25, 0, false)
  car.vx = kmh / 3.6
  if (o.wet) {
    car.wetness = o.wet
    for (let i = 0; i < 1200; i++) { car.update(DT, { ...BASE, throttle: 0.2 }, []); car.vx = kmh / 3.6 }
    if (w === flat) { car.position.set(0, 0, 0) }
  }
  return car
}
const step = (c: Car, i: Partial<InputState>, dt = DT) => c.update(dt, { ...BASE, ...i }, [])
const kmh = (c: Car) => c.speed * 3.6
/** 車体の横滑り角（度） */
const beta = (c: Car) => {
  const f = c.vx * Math.cos(c.heading) - c.vz * Math.sin(c.heading), l = -(c.vx * Math.sin(c.heading) + c.vz * Math.cos(c.heading))
  return Math.hypot(f, l) < 1 ? 0 : Math.atan2(l, f) * DEG
}
const finite = (c: Car) => [c.position.x, c.position.y, c.position.z, c.heading, c.vx, c.vz, c.speed, c.steer, c.slip, c.powertrain.gearbox.rpm, c.object.rotation.x, c.object.rotation.z].every(Number.isFinite)
const fast = shared.CAR_MODELS.filter((m) => PLAYER_CARS[m].maxSpeed * 3.6 > 120)

// ---- 高速の車線変更: 首都高の1車線（約3.25m）を、キーの短い押し・押し返しで移れて、振られない ----
for (const v of [100, 150, 200]) {
  const out: string[] = []
  let ok = true
  for (const m of fast) {
    if (PLAYER_CARS[m].maxSpeed * 3.6 < v * 1.12) continue
    const c = make(m, v)
    let worst = 0
    for (let i = 0; i < 360; i++) { step(c, { steer: i < 14 ? 1 : 0, throttle: 0.4 }); worst = Math.max(worst, Math.abs(beta(c))) }
    const side = Math.abs(c.position.z)
    if (side > 2 || side < 0.2 || worst > 2) { ok = false; out.push(`${m} ${side.toFixed(2)}m ${worst.toFixed(1)}°`) }
  }
  check(ok, `${v}km/h: 0.12秒のちょん押しで3秒後も隣の車線まで行かない ${out.join('・')}`)
}
{
  const out: string[] = []
  for (const m of fast) {
    // 二輪は倒し込みの分だけ早めに操作を決める
    const early = m === 'bike' || m === 'super-bike' ? 1.7 : 1.15
    // ダブルレーンチェンジ: 右の車線へ移って戻る。人と同じく、行きたい横位置と向きを見てキーを押す・離す
    const c = make(m, 120)
    let worst = 0, over = 0, reach = Infinity
    for (let i = 0; i < 1080; i++) {
      const t = i * DT
      const goal = t < 4 ? 3.25 : 0
      const err = goal - c.position.z - early * c.speed * Math.sin(-c.heading)
      step(c, { steer: Math.abs(err) < 0.35 ? 0 : Math.sign(err), throttle: kmh(c) < 120 ? 0.6 : 0.15 })
      worst = Math.max(worst, Math.abs(beta(c)))
      over = Math.max(over, c.position.z - 3.25, t > 5 ? -c.position.z : 0)
      if (c.position.z > 2.9) reach = Math.min(reach, t)
    }
    if (!(worst < 6.5 && over < 1.1 && reach < 2.8 && Math.abs(c.position.z) < 0.9)) out.push(`${m} 横滑り${worst.toFixed(1)}° 行き過ぎ${over.toFixed(2)}m ${reach.toFixed(1)}秒 残り${c.position.z.toFixed(2)}m`)
  }
  check(out.length === 0, `120km/h のダブルレーンチェンジをキーだけで決められる（全${fast.length}車種） ${out.join('・')}`)
}
{
  const out: string[] = []
  for (const m of fast) {
    const c = make(m, 120)
    let worst = 0
    for (let i = 0; i < 960; i++) { step(c, { steer: Math.sin(i * DT * 4.2) > 0 ? 1 : -1, throttle: 0.6 }); worst = Math.max(worst, Math.abs(beta(c))) }
    if (worst > 9 || kmh(c) < 80) out.push(`${m} ${worst.toFixed(0)}°`)
  }
  check(out.length === 0, `120km/h の高速スラロームで振り出さない ${out.join('・')}`)
}
// ---- 長い高速コーナーを細かいキー入力でなぞる ----
for (const [R, v] of [[90, 60], [250, 100], [400, 140]] as const) {
  const out: string[] = []
  let ripple = 0, most = 0
  for (const m of fast) {
    if (PLAYER_CARS[m].maxSpeed * 3.6 < v * 1.12) continue
    const bike = m === 'bike' || m === 'super-bike'
    const c = make(m, v)
    // 右カーブ（中心は右へ R m）。0.12〜0.15秒前に見えた外れ具合と曲がり方から、足りなければ押し、足りていれば離す
    const seen: [number, number][] = [], felt: number[] = []
    let off = 0, sum = 0, sq = 0, n = 0
    for (let i = 0; i < 120 * 20; i++) {
      const dx = c.position.x, dz = c.position.z - R
      const r = Math.hypot(dx, dz)
      seen.push([r - R, Math.sin(Math.atan2(dx, -dz) + c.heading) * c.speed])
      const [e, ev] = seen[Math.max(0, i - 18)]
      const want = Math.min(8, Math.max(-3, c.speed ** 2 / R + e + ev * 1.8))
      const lat = felt[i - 15] ?? 0
      const h0 = c.heading
      step(c, { steer: lat < want - 0.5 ? 1 : lat > want + 2.5 ? -1 : 0, throttle: Math.max(0, Math.min(1, (v - kmh(c)) * 0.1 + 0.1)) })
      felt.push(((h0 - c.heading) / DT) * c.speed)
      if (i > 480) { off = Math.max(off, Math.abs(r - R)); sum += felt[i]; sq += felt[i] ** 2; n++ }
    }
    ripple = Math.max(ripple, Math.sqrt(sq / n - (sum / n) ** 2))
    most = Math.max(most, off)
    // 車線の余り（車線3.25m・車幅1.7m 前後で片側約0.8m、二輪は約1.3m）。速い方は路肩まで
    if (off > (v > 120 ? 2.3 : bike ? 1.4 : 1.1)) out.push(`${m} ${off.toFixed(2)}m`)
  }
  check(out.length === 0 && ripple < 6.8, `半径${R}m・${v}km/h のコーナーをキーの断続だけでなぞれる（外れ 最大${most.toFixed(2)}m・横加速度の揺れ ${ripple.toFixed(1)}m/s²） ${out.join('・')}`)
}
// ---- 低速: 交差点・駐車・後退 ----
{
  const out: string[] = []
  for (const m of shared.CAR_MODELS) {
    const c = make(m, 20)
    let t = 0
    while (Math.abs(c.heading) < Math.PI / 2 && t < 6) { step(c, { steer: -1, throttle: kmh(c) < 20 ? 0.3 : 0 }); t += DT }
    const r = Math.max(Math.abs(c.position.x), Math.abs(c.position.z))
    if (t > 2.6 || r > 8.5) out.push(`${m} ${t.toFixed(1)}秒 ${r.toFixed(1)}m`)
  }
  check(out.length === 0, `20km/h の交差点を8.5m以内で直角に曲がれる ${out.join('・')}`)
  const p = make('minivan')
  for (let i = 0; i < 360; i++) step(p, { brake: 0.6 })
  const back = kmh(p)
  let spin = 0
  for (let i = 0; i < 120; i++) { const h = p.heading; step(p, { brake: p.speed > -1.5 ? 0.4 : 0, steer: 1 }); spin = Math.max(spin, Math.abs(p.heading - h) / DT) }
  for (let i = 0; i < 240; i++) step(p, { throttle: 0.6 })
  check(back < -10 && back > -35 && spin < 1.5 && Math.abs(kmh(p)) < 0.1, `後退は穏やかに進み（3秒で ${back.toFixed(0)}km/h）、アクセルで止まる`)
  const top = make('sedan')
  for (let i = 0; i < 120 * 30; i++) step(top, { brake: 1 })
  check(kmh(top) < -40 && kmh(top) > -51, `後退の最高速 ${kmh(top).toFixed(0)}km/h`)
}
// ---- 坂 ----
{
  const w = world([[0, 20, 0], [60, 20, 0], [360, 50, 0], [700, 50, 0]])
  const e = w.net.edges[0]
  const c = make('kei-truck', 0, { w })
  c.placeOn(e, 150, 0)
  for (let i = 0; i < 240; i++) step(c, {})
  const rolled = Math.abs(c.position.x - 150)
  let low = 0
  for (let i = 0; i < 240; i++) { step(c, { throttle: 0.1 }); low = Math.min(low, c.speed) }
  const held = c.position.x
  for (let i = 0; i < 360; i++) step(c, { throttle: 1 })
  check(rolled < 0.6 && low > -0.05 && kmh(c) > 15, `10%の上り坂: 離しても下がらず（${(rolled * 100).toFixed(0)}cm）、弱く踏んでも後退せず、踏めば登る（${kmh(c).toFixed(0)}km/h・${(c.position.x - held).toFixed(0)}m）`)
}
// ---- 急制動・アクセルオフ・踏み替え ----
{
  const out: string[] = []
  let worst = 0
  for (const m of shared.CAR_MODELS) {
    const c = make(m, Math.min(100, PLAYER_CARS[m].maxSpeed * 3))
    let last = c.speed, a = 0, jump = 0, flips = 0
    for (let i = 0; i < 120 * 8; i++) {
      const t = i * DT
      step(c, { brake: t < 0.8 ? 0.7 : 0, throttle: t > 2 && t < 3 ? 0.7 : 0 })
      const now = (c.speed - last) / DT
      last = c.speed
      // ブレーキを離した瞬間・アクセルを踏んだ瞬間に、1刻みで加速度が跳ばない
      if (t > 0.78 && t < 1.2) jump = Math.max(jump, Math.abs(now - a))
      a = now
    }
    for (let i = 0; i < 120 * 6; i++) { const v = c.speed; step(c, { brake: 1 }); if (v * c.speed < 0 || c.speed < -1e-6) flips++ }
    worst = Math.max(worst, jump / PLAYER_CARS[m].accel)
    if (jump > (PLAYER_CARS[m].brake ?? 11) * 0.7 * 0.35 || flips || Math.abs(c.speed) > 1e-3) out.push(`${m} 段差${jump.toFixed(1)} 逆行${flips}`)
  }
  check(out.length === 0, `ブレーキを離したときに加速度の段が付かず、止まる直前に前後へ震えない ${out.join('・')}`)
}
// ---- トレイルブレーキ・旋回中のアクセルオフ ----
for (const m of ['kei', 'sedan', 'coupe', 'one-box', 'kei-truck'] as CarModel[]) {
  let worst = 0
  for (const mode of ['brake', 'lift'] as const) {
    const c = make(m, 90)
    for (let i = 0; i < 300; i++) {
      const t = i * DT
      step(c, { steer: -1, throttle: t < 1 ? 0.4 : 0, brake: mode === 'brake' && t > 1 ? 0.6 : 0 })
      worst = Math.max(worst, Math.abs(beta(c)))
    }
  }
  check(worst < 21, `${m}: いっぱいに曲がりながらブレーキ・アクセルオフしても回らない（横滑り 最大${worst.toFixed(1)}°）`)
}
// ---- 駆動方式の違い ----
{
  const push = (m: CarModel) => {
    const c = make(m, 50)
    let b = 0
    for (let i = 0; i < 420; i++) { step(c, { steer: -0.8, analog: true, throttle: i < 144 ? 0.25 : 1 }); b = Math.min(b, beta(c)) }
    return b
  }
  const ff = push('compact-sport'), fr = push('coupe'), awd = push('kei-offroad')
  check(fr < -6 && fr > -20 && ff > -2 && awd > -5, `旋回中に全開: FR は後ろが流れ（${fr.toFixed(1)}°）、FF は前へ逃げ（${ff.toFixed(1)}°）、4WD は安定（${awd.toFixed(1)}°）`)
}
// ---- ドリフト: サイドブレーキで出し、カウンターとアクセルで保ち、戻せば終わる ----
for (const m of ['coupe', 'sport-sedan'] as CarModel[]) {
  const c = make(m, 80)
  let held = 0, peak = 0
  const speed0 = 80
  for (let i = 0; i < 120 * 4; i++) {
    const t = i * DT
    const b = beta(c)
    step(c, { steer: t < 0.5 ? -1 : b < -26 ? 1 : b > -16 ? -1 : 0, handbrake: t > 0.1 && t < 0.5, throttle: t > 0.5 ? 0.9 : 0 })
    peak = Math.min(peak, b)
    if (b < -8) held += DT
  }
  for (let i = 0; i < 300; i++) step(c, { throttle: 0.2 })
  check(held > 1.2 && peak > -60 && Math.abs(beta(c)) < 2, `${m}: ドリフトを ${held.toFixed(1)}秒保てて（最大 ${(-peak).toFixed(0)}°・入口 ${speed0.toFixed(0)}km/h）、戻せば収まる`)
}
for (const m of shared.CAR_MODELS) {
  // サイドを引きすぎた後、何もしなくても数秒で立て直る（回りきっても破綻しない）
  const c = make(m, Math.min(80, PLAYER_CARS[m].maxSpeed * 2.8))
  for (let i = 0; i < 84; i++) step(c, { steer: -1, handbrake: true })
  for (let i = 0; i < 480; i++) step(c, {})
  if (!(Math.abs(beta(c)) < 5 && finite(c))) check(false, `${m}: サイドを引いた後に立て直らない（${beta(c).toFixed(0)}°）`)
}
{
  // 補助を切ってスピンさせても、止まるか前を向いて落ち着く
  const c = make('coupe', 110)
  c.assists.esc = c.assists.tcs = c.assists.abs = false
  for (let i = 0; i < 60; i++) step(c, { steer: -1, handbrake: true })
  for (let i = 0; i < 90; i++) step(c, { steer: -1, throttle: 1 })
  let most = 0
  for (let i = 0; i < 120 * 8; i++) { step(c, { brake: 0.5 }); most = Math.max(most, Math.hypot(c.vx, c.vz)) }
  check(finite(c) && Math.hypot(c.vx, c.vz) < 1 && most < 40, '補助を切ってスピンしても、ブレーキで止まれる')
}
// ---- 雨・トンネル ----
{
  const out: string[] = []
  for (const m of fast) {
    const c = make(m, 90, { wet: 1 })
    let worst = 0
    for (let i = 0; i < 480; i++) { const t = i * DT; step(c, { steer: t < 1.5 ? 1 : t < 2.2 ? -1 : 0, throttle: t > 0.5 ? 1 : 0.2 }); worst = Math.max(worst, Math.abs(beta(c))) }
    if (worst > 18 || kmh(c) < 40) out.push(`${m} ${worst.toFixed(0)}°`)
  }
  check(out.length === 0, `雨で乱暴に踏んで切っても操作不能にならない ${out.join('・')}`)
  const c = make('sedan', 80, { wet: 1 })
  let last = NaN, jump = 0
  for (let i = 0; i < 480; i++) {
    c.setRoadWeather(1, 0, 0, i < 60 ? 0 : 1)
    step(c, { throttle: 0.2 })
    const w = (c as unknown as { tireWet: number }).tireWet
    if (i) jump = Math.max(jump, Math.abs(w - last) / DT)
    last = w
  }
  check(jump < 0.7 && last < 0.35, `トンネルに入ってもグリップは急に変わらない（濡れの変化 最大 毎秒${jump.toFixed(2)}・3.5秒後 ${last.toFixed(2)}）`)
}
// ---- 横風 ----
{
  const out: string[] = []
  let felt = 0
  for (const m of fast) {
    const c = make(m, 100)
    // 風速12m/s の横風が急に吹き、4秒吹き続ける
    for (let i = 0; i < 480; i++) { c.setRoadWeather(0, 0, 12, 0); step(c, { throttle: 0.35 }) }
    const side = Math.abs(c.position.z)
    felt = Math.max(felt, side)
    if (side > 2.2) out.push(`${m} ${side.toFixed(1)}m`)
  }
  check(out.length === 0 && felt > 0.2, `100km/h で12m/s の横風が吹いても、手放しで4秒間は隣の車線へ流れない（最大 ${felt.toFixed(2)}m） ${out.join('・')}`)
  const calm = make('sedan', 100)
  for (let i = 0; i < 480; i++) step(calm, { throttle: 0.35 })
  check(Math.abs(calm.position.z) < 1e-6, '風がなければまっすぐ走る')
}
// ---- 二輪 ----
for (const m of ['bike', 'super-bike'] as CarModel[]) {
  const c = make(m, m === 'bike' ? 240 : 480)
  let wob = 0
  for (let i = 0; i < 600; i++) { step(c, { steer: i > 60 && i < 75 ? 1 : 0, throttle: 1 }); if (i > 300) wob = Math.max(wob, Math.abs(c.object.rotation.x)) }
  check(finite(c) && wob < 0.02 && Math.abs(c.position.z) < 5, `${m}: 最高速の近く（${kmh(c).toFixed(0)}km/h）でちょん押ししても揺れ続けない（残りの傾き ${(wob * DEG).toFixed(2)}°・横へ ${Math.abs(c.position.z).toFixed(1)}m）`)
  const s = make(m, 60)
  let swing = 0
  for (let i = 0; i < 120; i++) step(s, { steer: -1, throttle: 0.2 })
  const left = s.object.rotation.x
  let t = 0
  while (Math.sign(s.object.rotation.x) === Math.sign(left) && t < 2) { step(s, { steer: 1, throttle: 0.2 }); t += DT; swing = t }
  check(Math.abs(left) > 0.7 && swing > 0.1 && swing < 0.6, `${m}: 深く寝かせて（${(Math.abs(left) * DEG).toFixed(0)}°）切り返すのに ${swing.toFixed(2)}秒`)
}
// ---- 車高 ----
{
  const base = DYNAMICS.sedan, low = tunedSpec(base, -50), high = tunedSpec(base, 50)
  check(tunedSpec(base, 0) === base && low.cgHeight < base.cgHeight && low.rideHz > base.rideHz && low.rollPerG < base.rollPerG && high.rollPerG > base.rollPerG, '車高を下げると重心が低く、足が硬く、傾きが小さくなる')
}
// ---- 足まわりの個性 ----
{
  const roll = (m: CarModel) => { const c = make(m, 60); for (let i = 0; i < 300; i++) step(c, { steer: -0.6, analog: true, throttle: 0.3 }); return Math.abs((c as unknown as { suspension: { roll: number } }).suspension.roll) * DEG }
  const r = (['coupe', 'sedan', 'minivan', 'kei-wagon'] as CarModel[]).map(roll)
  check(r[0] < r[1] && r[1] < r[2] && r[2] < r[3], `傾きの大きさ: クーペ ${r[0].toFixed(1)}° < セダン ${r[1].toFixed(1)}° < ミニバン ${r[2].toFixed(1)}° < 軽ハイトワゴン ${r[3].toFixed(1)}°`)
}
// ---- 刻みの細かさ・描画の補間 ----
{
  const run = (n: number) => { const c = make('sport-sedan', 90); for (let i = 0; i < 6 * n; i++) { const t = i / n; step(c, { steer: t < 2 ? -0.5 : t < 3 ? 0.6 : 0, analog: true, throttle: t < 4 ? 0.6 : 0, brake: t > 4 ? 0.5 : 0 }, 1 / n) } return c }
  const a = run(120), b = run(480)
  const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z), len = Math.hypot(b.position.x, b.position.z)
  check(d < len * 0.012, `刻みを4倍細かくしても走る線がほぼ同じ（6秒・${len.toFixed(0)}m で ${d.toFixed(2)}m）`)
  for (const fps of [50, 60, 75, 90, 144, 165, 240]) {
    // 画面に出る位置の1フレームごとの進みがそろっているか（補間なしでは 144fps で 0 と 23cm が混ざる）
    const c = make('sedan', 100)
    let acc = 0, lo = Infinity, hi = 0, last = NaN
    for (let f = 0; f < fps * 2; f++) {
      acc += 1 / fps
      while (acc >= DT) { step(c, { throttle: 0.25 }); acc -= DT }
      c.interpolate(acc / DT)
      const x = c.position.x
      if (f > 5) { lo = Math.min(lo, x - last); hi = Math.max(hi, x - last) }
      last = x
    }
    if (hi / lo > 1.06) check(false, `${fps}fps: 表示の進みがそろわない（${lo.toFixed(3)}〜${hi.toFixed(3)}m）`)
  }
  const c = make('sedan', 100), ref = make('sedan', 100)
  for (let i = 0; i < 600; i++) { step(c, { throttle: 0.4, steer: i % 90 < 20 ? 1 : 0 }); c.interpolate((i % 7) / 7); step(ref, { throttle: 0.4, steer: i % 90 < 20 ? 1 : 0 }) }
  c.interpolate(1)
  check(Math.hypot(c.position.x - ref.position.x, c.position.z - ref.position.z) < 1e-9, '描画の補間は物理の結果を変えない')
}
// ---- 長時間・でたらめな操作で NaN・Infinity・発散が出ない ----
{
  let seed = 20261224
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  let bad = ''
  for (const m of shared.CAR_MODELS) {
    const c = make(m)
    if (rnd() < 0.5) c.assists.esc = c.assists.tcs = c.assists.abs = false
    let i: Partial<InputState> = {}
    const limit = PLAYER_CARS[m].maxSpeed * 1.1 + 2
    // 1車種あたり3分
    for (let k = 0; k < 120 * 180 && !bad; k++) {
      if (k % 40 === 0) {
        const r = rnd()
        i = { steer: rnd() < 0.3 ? 0 : rnd() < 0.5 ? Math.sign(rnd() - 0.5) : rnd() * 2 - 1, analog: rnd() < 0.5, throttle: r < 0.65 ? rnd() : 0, brake: r > 0.8 ? rnd() : 0, handbrake: rnd() < 0.07, noReverse: rnd() < 0.05, rev: rnd() < 0.03 }
        c.setRoadWeather(rnd(), rnd() * 40 - 20, rnd() * 40 - 20, rnd() < 0.2 ? 1 : 0)
      }
      step(c, i)
      if (!finite(c) || Math.hypot(c.vx, c.vz) > limit) bad = `${m} ${(k * DT).toFixed(1)}秒 ${JSON.stringify(i)} v=${Math.hypot(c.vx, c.vz)}`
    }
  }
  check(!bad, `でたらめな操作を全車種3分ずつ続けても値が壊れない ${bad}`)
  // 普通に流す30分（車線を保つだけの細かい操作）
  const c = make('sedan', 80)
  for (let k = 0; k < 120 * 1800; k++) step(c, { steer: Math.abs(c.heading) > 0.004 ? Math.sign(c.heading) * 0.2 : 0, analog: true, throttle: kmh(c) < 90 ? 0.3 : 0 })
  check(finite(c) && Math.abs(c.heading) < 0.05 && kmh(c) > 80, `30分走り続けても落ち着いている（${(c.position.x / 1000).toFixed(0)}km・横のずれ ${Math.abs(c.position.z).toFixed(1)}m）`)
}
if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
console.log('全部OK')
