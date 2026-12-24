/**
 * MOB の動き・舵角・灯火・路面照射の回帰テスト（docs/r3-claude-mob-realism.md）。
 * 本物の TrafficSim と TrafficRenderer を合成の道路で動かす。時計は仮想時刻なので計測機の速さに左右されない。
 *
 * 使い方: node --experimental-transform-types tools/test-r3-mob-realism.ts
 */
import { RoadNetwork, TrafficSim, VEHICLE_TYPES, createSample, type TrafficSnapshot } from '../packages/shared/src/index.ts'
import { installDomStub, virtualClock } from './r3-mob-stub.ts'
import { makeNet, road, scenes } from './r3-mob-scenes.ts'

installDomStub()
const { run } = await import('./bench-r3-mob-realism.ts')
const { TrafficRenderer } = await import('../apps/client/src/game/vehicles/TrafficRenderer.ts')
const { ackermann } = await import('../apps/client/src/game/vehicles/mob/mobSpec.ts')
const { beamPattern, BEAM_REACH } = await import('../apps/client/src/game/vehicles/mob/mobHeadlights.ts')

let failed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) failed++
  console.log(`${cond ? 'OK' : 'NG'}: ${msg}`)
}
const f2 = (n: number): string => n.toFixed(2)

// ---- 1. 場面ごとの動き（横滑り・瞬間回転・横加速度・サーバーの位置との差） ----
for (const [name, limit] of Object.entries({
  '直角交差点・片側1車線（30〜40km/h）': { yaw: 80, ay: 5 },
  '鋭角・鈍角の交差点': { yaw: 110, ay: 5.5 },
  '短い交差点の連続（18m間隔）': { yaw: 95, ay: 7 },
  '首都高の車線変更（80km/h・3車線）': { yaw: 14, ay: 3.2 },
  'カーブ中の車線変更（半径120m・2車線）': { yaw: 18, ay: 3.6 },
  '渋滞中の車線変更': { yaw: 35, ay: 2.5 },
  '合流と分岐（首都高）': { yaw: 30, ay: 4.5 },
})) {
  const s = scenes[name]
  const net = makeNet(s)
  const r = run(net, s.sims(net), { sec: 25, warm: 20, fps: 60, x: s.x, z: s.z })
  assert(r.最大の向き変化_度per1f < 3, `${name}: 1フレームの向き変化 ${f2(r.最大の向き変化_度per1f)}°（変更前は交差点で 90°）`)
  assert(r.横滑り角_max < 0.5, `${name}: 後車軸の横滑り角の最大 ${f2(r.横滑り角_max)}°`)
  assert(r.yaw_max < limit.yaw && r.横加速度_p99 < limit.ay, `${name}: 旋回 最大${f2(r.yaw_max)}°/s・横加速度 p99 ${f2(r.横加速度_p99)}m/s²`)
  assert(r.ワープ === 0 && r.後退フレーム === 0, `${name}: ワープ・後退なし`)
  assert(r.誤差_p50 < 0.7, `${name}: 描いた先端とサーバーの位置の差 中央値 ${f2(r.誤差_p50)}m`)
}

// ---- 2. 通信の遅れ・揺れ・欠落 ----
{
  const s = scenes['直角交差点・片側1車線（30〜40km/h）']
  const net = makeNet(s)
  const r = run(net, s.sims(net), { sec: 25, warm: 20, fps: 60, x: s.x, z: s.z, compact: true, wire: { latency: 0.12, jitter: 0.1, loss: 0.2 } })
  assert(r.最大の向き変化_度per1f < 4 && r.ワープ === 0 && r.後退フレーム === 0,
    `遅延120ms±100ms・欠落20%: 向き変化 ${f2(r.最大の向き変化_度per1f)}°・ワープ ${r.ワープ}・後退 ${r.後退フレーム}`)
}

// ---- 手で作った交通データで1台ずつ確かめる ----
type Car = { id: number; e: number; s: number; v: number; next?: number; lane?: number; type?: number; ind?: number; brake?: number }
function snapOf(tick: number, cars: Car[]): TrafficSnapshot {
  const n = cars.length
  const a = <T>(C: new (n: number) => T, g: (c: Car) => number): T => { const o = new C(n) as unknown as number[]; cars.forEach((c, i) => (o[i] = g(c))); return o as unknown as T }
  return {
    tick, time: tick / 10, count: n, id: a(Uint32Array, (c) => c.id), edge: a(Uint32Array, (c) => c.e), next: a(Int32Array, (c) => c.next ?? -1),
    s: a(Float32Array, (c) => c.s), v: a(Float32Array, (c) => c.v), lanePos: a(Float32Array, (c) => c.lane ?? 0), type: a(Uint8Array, (c) => c.type ?? 0),
    braking: a(Uint8Array, (c) => c.brake ?? 0), indicator: a(Uint8Array, (c) => c.ind ?? 0),
  }
}
/** cars(t) の車を 5Hz で流し、fps で描く */
function play(net: RoadNetwork, sec: number, fps: number, cars: (t: number) => Car[], each?: (tr: InstanceType<typeof TrafficRenderer>, t: number) => void, prep?: (tr: InstanceType<typeof TrafficRenderer>) => void, at = { x: 0, z: 0 }) {
  const tr = new TrafficRenderer(net)
  prep?.(tr)
  let sent = -1
  for (let f = 1; f <= Math.round(sec * fps); f++) {
    const t = f / fps
    virtualClock.ms += 1000 / fps
    const k = Math.floor(t * 5 + 1e-6)
    if (k > sent) { sent = k; tr.setSnapshot(snapOf(k * 2, cars(k / 5)), t) }
    tr.update(t, at.x, 0, at.z, 700, null)
    each?.(tr, t)
  }
  return tr
}
const poseOf = (tr: unknown, id: number): { steer: number; roll: number } & Record<string, number> => {
  const m = (tr as { motion: { slots: Map<number, number>; steer: Float32Array; roll: Float32Array; pitch: Float32Array; qd: Float32Array } }).motion
  const k = m.slots.get(id) ?? -1
  return { steer: m.steer[k], roll: m.roll[k], pitch: m.pitch[k], lane: m.qd[k] }
}

// ---- 3. 車線変更: 切り始め → 逆操舵 → 平行に戻る ----
{
  const net = makeNet({ edges: () => [road(0, 1, [[-400, 0], [400, 0]], { lanes: 3, limit: 80, oneway: true, kind: 'motorway' })] })
  const cars = (t: number): Car[] => [{ id: 1, e: 0, s: 230 + 20 * t, v: 20, lane: Math.min(1, Math.max(0, (t - 3) * 0.8)), ind: t > 0.5 && t < 4.3 ? 2 : 0 }]
  const steers: number[] = [], heads: number[] = [], zs: number[] = []
  let start = -1, end = -1, indOff = -1
  play(net, 11, 60, cars, (tr, t) => {
    const o = tr.obstacles[0]
    if (!o) return
    steers.push(poseOf(tr, 1).steer); heads.push(Math.atan2(o.dz, o.dx)); zs.push(o.z)
    if (start < 0 && zs.length > 2 && o.z - zs[0] > 0.03) start = t
    if (start > 0 && end < 0 && o.z - zs[0] > 3.45) end = t
    const lit = (tr as unknown as { lastIndicator: Uint8Array }).lastIndicator[0]
    if (lit === 2) indOff = t
  })
  const d = zs[zs.length - 1] - zs[0]
  assert(Math.abs(d - 3.5) < 0.02, `車線変更で隣の車線の中心へ移る（${f2(d)}m）`)
  assert(end - start > 2.5 && end - start < 5.5, `車線変更に ${f2(end - start)} 秒かける（サーバーは 1.25 秒）`)
  const right = Math.max(...steers), left = Math.min(...steers)
  assert(right > 0.004 && left < -0.004 && steers.indexOf(right) < steers.indexOf(left), `前輪は右へ切ってから左へ戻す（${f2(right * 57.3)}° → ${f2(left * 57.3)}°）`)
  assert(Math.abs(heads[heads.length - 1]) < 1e-3, '終わりに車線と平行に戻る')
  let lastSide = 0
  for (let i = 1; i < zs.length; i++) lastSide = Math.max(lastSide, Math.abs((zs[i] - zs[i - 1]) * 60 - 20 * Math.tan(heads[i])))
  assert(lastSide < 0.35, `横の速さと車体の向きが合う（ずれ ${f2(lastSide)}m/s）`)
  assert(indOff > end - 1.2 && indOff < end + 0.8, `ウィンカーは車線変更が終わる頃に消える（動き終わり ${f2(end)}s・消灯 ${f2(indOff)}s）`)
}
// 途中で元の車線へ戻る（中断）
{
  const net = makeNet({ edges: () => [road(0, 1, [[-400, 0], [400, 0]], { lanes: 3, limit: 80, oneway: true, kind: 'motorway' })] })
  const lane = (t: number): number => (t < 2 ? 0 : t < 2.8 ? (t - 2) * 0.8 : Math.max(0, 0.64 - (t - 2.8) * 0.8))
  let z0 = NaN, peak = 0, jump = 0, prev = NaN, last = 0
  play(net, 10, 60, (t) => [{ id: 1, e: 0, s: 280 + 15 * t, v: 15, lane: lane(t) }], (tr) => {
    const o = tr.obstacles[0]; if (!o) return
    const h = Math.atan2(o.dz, o.dx)
    if (Number.isNaN(z0)) z0 = o.z
    if (!Number.isNaN(prev)) jump = Math.max(jump, Math.abs(h - prev) * 57.3)
    prev = h; peak = Math.max(peak, o.z - z0); last = o.z - z0
  })
  assert(peak > 0.1 && peak < 3 && Math.abs(last) < 0.02 && jump < 0.3, `車線変更の中断: 最大 ${f2(peak)}m まで寄って元へ戻る（1フレームの向き変化 ${f2(jump)}°）`)
}
// 止まっている車は、車線の合図が来ても横へ滑らない
{
  const net = makeNet({ edges: () => [road(0, 1, [[-400, 0], [400, 0]], { lanes: 3, limit: 80, oneway: true, kind: 'motorway' })] })
  let z0 = NaN, moved = 0
  play(net, 6, 60, (t) => [{ id: 1, e: 0, s: 300, v: 0, lane: Math.min(1, Math.max(0, t - 2)) }], (tr) => {
    const o = tr.obstacles[0]; if (!o) return
    if (Number.isNaN(z0)) z0 = o.z
    moved = Math.max(moved, Math.abs(o.z - z0))
  })
  assert(moved < 1e-6, '停車中は横へ滑らない（車線変更は進んだ距離で動く）')
}

// ---- 4. フレームレートによらず同じ動き ----
{
  const net = makeNet({ edges: () => [road(0, 1, [[-100, 0], [0, 0]]), road(1, 2, [[0, 0], [0, 100]])] })
  const at = (t: number): Car[] => { const s = 60 + 6 * t; return [{ id: 1, v: 6, ...(s < 100 ? { e: 0, s, next: 2 } : { e: 2, s: s - 100 }) }] }
  // エッジの番号は RoadNetwork が向きごとに振るので、行き先を調べて使う
  const e0 = net.allEdges.find((e) => e.from === 0 && e.to === 1)!, e1 = net.allEdges.find((e) => e.from === 1 && e.to === 2)!
  const cars = (t: number): Car[] => at(t).map((c) => ({ ...c, e: c.e === 0 ? e0.id : e1.id, next: c.e === 0 ? e1.id : -1 }))
  const poses = [30, 60, 120].map((fps) => {
    const out: [number, number, number][] = []
    play(net, 10, fps, cars, (tr, t) => { const o = tr.obstacles[0]; if (o && Math.abs(t * 5 - Math.round(t * 5)) < 1e-6) out.push([o.x, o.z, Math.atan2(o.dz, o.dx)]) })
    return out
  })
  let dp = 0, dh = 0
  for (const p of [poses[0], poses[2]]) p.forEach((a, i) => { const b = poses[1][i]; dp = Math.max(dp, Math.hypot(a[0] - b[0], a[1] - b[1])); dh = Math.max(dh, Math.abs(a[2] - b[2]) * 57.3) })
  assert(dp < 0.2 && dh < 1, `30・60・120fps の差: 位置 ${f2(dp)}m・向き ${f2(dh)}°`)
}

// ---- 5. 停車中の震え・出現し直し・再接続 ----
{
  const net = makeNet({ edges: () => [road(0, 1, [[-100, 0], [100, 0]]), road(2, 3, [[-100, 80], [100, 80]])] })
  const e = net.allEdges.filter((x) => x.xs[0] < x.xs[1])
  let shake = 0, prevX = NaN, maxJump = 0, mid = 0
  play(net, 10, 60, (t) => [t < 6 ? { id: 1, e: e[0].id, s: 80 + (Math.floor(t * 5) % 2) * 0.1, v: 0 } : { id: 1, e: e[1].id, s: 80 + 8 * (t - 6), v: 8 }], (tr, t) => {
    const o = tr.obstacles[0]; if (!o) { prevX = NaN; return }
    if (t > 1 && t < 5.5 && !Number.isNaN(prevX)) shake = Math.max(shake, Math.abs(o.x - prevX))
    if (o.z > 5 && o.z < 70) mid++
    prevX = o.x
    maxJump = Math.max(maxJump, o.z)
  })
  assert(shake < 0.01, `停車中に位置の刻み（0.1m）が揺れても震えない（1フレーム ${(shake * 1000).toFixed(1)}mm）`)
  assert(mid === 0 && maxJump > 70, '別の道路へ出現し直した車が、途中の空間を飛ばない')
}

// ---- 6. 舵角・ブレーキランプ・照射 ----
assert(ackermann(0.4, 2.7, 1.5, 1) > 0.4 && ackermann(0.4, 2.7, 1.5, -1) < 0.4, '右へ切ると右（内側）の前輪の方が大きく切れる')
assert(ackermann(-0.4, 2.7, 1.5, -1) < -0.4 && Math.abs(ackermann(-0.4, 2.7, 1.5, 1)) < 0.4, '左へ切ると左（内側）の前輪の方が大きく切れる')
{
  let monotone = true
  for (let d = 9; d < BEAM_REACH - 1; d++) if (beamPattern(d + 1, 0, 0.66) > beamPattern(d, 0, 0.66)) monotone = false
  assert(monotone && beamPattern(7, 0, 0.66) > 3 * beamPattern(22, 0, 0.66), '照射は距離とともに弱まる')
  assert(beamPattern(BEAM_REACH, 0, 0.66) === 0 && beamPattern(10, 8, 0.66) === 0, '照射は板の端でゼロになる（四角い境目が出ない）')
}
{
  const net = makeNet({ edges: () => [road(0, 1, [[-100, 0], [0, 0]], { y: () => 5 }), road(1, 2, [[0, 0], [100, 0]], { y: (x) => 5 + x * 0.05, tunnel: true })] })
  const a = net.allEdges.find((e) => e.from === 0 && e.to === 1)!, b = net.allEdges.find((e) => e.from === 1 && e.to === 2)!
  const cars = (): Car[] => [{ id: 1, e: a.id, s: 60, v: 0, next: b.id }, { id: 2, e: a.id, s: 80, v: 0, next: b.id }, { id: 3, e: b.id, s: 60, v: 0 }]
  type Beams = { count: number; clip: Float32Array; level: Float32Array; mesh: { visible: boolean } }
  const beamsOf = (tr: unknown): Beams => (tr as { beams: Beams }).beams
  // 低画質（ホイールの絵なし・ガラス不透明）
  const low = (tr: InstanceType<typeof TrafficRenderer>): void => { tr.setWheelsEnabled(false); tr.setHighDetail(false) }
  let grow = 0, prev = 0
  const night = play(net, 3, 60, cars, (tr) => { tr.setNight(1); const l = beamsOf(tr).level[0] ?? 0; grow = Math.max(grow, l - prev); prev = l }, low, { x: -20, z: 0 })
  assert(beamsOf(night).count === 3 && beamsOf(night).mesh.visible, '最低画質の設定でも、夜は全車が路面を照らす')
  assert(grow < 0.05, `点灯はなだらか（1フレームの変化 ${f2(grow)}）`)
  assert(Math.abs(beamsOf(night).clip[0] - (20 - VEHICLE_TYPES[0].length)) < 0.5, `前の車の後ろで光が止まる（${f2(beamsOf(night).clip[0])}m）`)
  const geo = (beamsOf(night).mesh as unknown as { geometry: { getAttribute(n: string): { array: Float32Array } } }).geometry
  const pos = geo.getAttribute('iPos').array, h = geo.getAttribute('iHeight').array
  assert(Math.abs(pos[1] - 5) < 0.05 && Math.abs(pos[9] - 8) < 0.1, `照射の高さは高架・坂の路面に合う（${f2(pos[1])}m・${f2(pos[9])}m）`)
  assert(h[8 + 2] > 0.7 && h[8 + 2] < 1.1, `坂では先の路面の高さに沿って曲がる（18m先で +${f2(h[8 + 2])}m）`)
  const day = play(net, 3, 60, cars, (tr) => tr.setNight(0), low, { x: -20, z: 0 })
  assert(beamsOf(day).count === 1, '昼はトンネルの中の車だけが点ける')
  const off = play(net, 6, 60, () => cars().map((c) => ({ ...c })), (tr, t) => tr.setNight(t < 2 ? 1 : 0), low, { x: -20, z: 0 })
  assert(beamsOf(off).count === 1, '夜から昼へ変わると消える')
  const mesh = beamsOf(night).mesh as unknown as { onBeforeRender(...a: unknown[]): void; material: { uniforms: { uGain: { value: number } } } }
  const gainAt = (y: number): number => { mesh.onBeforeRender({ getRenderTarget: () => null }, null, { matrixWorld: { elements: Array.from({ length: 16 }, (_, i) => (i === 13 ? y : 0)) } }); return mesh.material.uniforms.uGain.value }
  assert(gainAt(3) > 0 && gainAt(-3) === 0, '濡れた路面・水面の映り込み（下から見上げるカメラ）には照射の板を写さない')
  const hold = (night as unknown as { brakeHold: Float32Array }).brakeHold
  assert(hold[0] > 0, '停車中はブレーキランプが点く')
}

// ---- 7. 二輪の傾き・車体のロール ----
{
  const net = makeNet({ edges: () => [road(0, 1, [[-100, 0], [0, 0]]), road(1, 2, [[0, 0], [0, 100]])] })
  const a = net.allEdges.find((e) => e.from === 0 && e.to === 1)!, b = net.allEdges.find((e) => e.from === 1 && e.to === 2)!
  for (const [type, name] of [[5, 'バイク'], [0, 'セダン'], [4, 'バス']] as const) {
    let max = 0, min = 0, steer = 0
    play(net, 10, 60, (t) => { const s = 60 + 5.5 * t; return [{ id: 1, type, v: 5.5, ...(s < 100 ? { e: a.id, s, next: b.id } : { e: b.id, s: s - 100 }) }] }, (tr) => {
      const p = poseOf(tr, 1); max = Math.max(max, p.roll); min = Math.min(min, p.roll); steer = Math.max(steer, p.steer)
    })
    if (type === 5) assert(max > 0.12 && max < 0.75, `${name}は右折で右（内側）へ傾く（${f2(max * 57.3)}°）`)
    else assert(min < -0.005 && min > -0.06, `${name}は右折で外側へわずかにロールする（${f2(min * 57.3)}°）`)
    assert(steer > 0.2, `${name}の右折の舵角 ${f2(steer * 57.3)}°`)
  }
}

// ---- 8. 生成・破棄の繰り返しで溜まらない ----
{
  const net = makeNet({ edges: () => [road(0, 1, [[-150, 0], [150, 0]])] })
  const e = net.allEdges.find((x) => x.xs[0] < x.xs[1])!
  let peak = 0
  const tr = play(net, 60, 30, (t) => Array.from({ length: 40 }, (_, i) => ({ id: 1000 + Math.floor(t * 5) * 40 + i, e: e.id, s: 10 + i * 6, v: 5 })), (r) => { peak = Math.max(peak, r.motionStats.slots) })
  const st = tr.motionStats
  assert(peak <= 240 && st.capacity <= 256, `300回の入れ替え（延べ12000台）でも、覚えている車は最大 ${peak} 台・容量 ${st.capacity}`)
  assert(st.paths + st.pooledPaths <= 256, `道筋のバッファも使い回す（${st.paths + st.pooledPaths} 本）`)
  tr.setSnapshot(snapOf(1, []), 0)
  assert(tr.motionStats.slots === 0 && tr.motionStats.paths === 0, '再接続（時刻が大きく戻る）で全部手放す')
}

// ---- 9. サーバー側の交通は変えていない（描画だけの変更） ----
{
  const s = scenes['首都高の車線変更（80km/h・3車線）']
  const net = makeNet(s)
  const sim = new TrafficSim(net, { count: 50, seed: 5 })
  for (let i = 0; i < 100; i++) sim.step(0.1)
  const smp = createSample()
  const v = sim.vehicles.find((x) => x.active)!
  net.sample(net.allEdgeById(v.edge)!, v.s, 0, smp)
  assert(Number.isFinite(smp.x), 'シミュレーションの車は従来どおりエッジ・距離で引ける')
}

console.log(failed ? `${failed} 件 NG` : '全て合格')
if (failed) process.exit(1)
