/**
 * MOB の運転の自然さ（合流・右折の譲り合い・一時停止・減速・車線変更・個性）の数値検証。
 * 合成した小さな道路網で動かす。変更前のコードと比べるときは SHARED に index.ts の場所を渡す
 * （比較のときは合否を判定せず数値だけ出す）。
 *
 * 使い方: node tools/test-traffic-driving.ts
 *         SHARED=/path/to/old/packages/shared/src/index.ts node tools/test-traffic-driving.ts
 */
import type { EdgeData, NetworkData, TrafficSim as Sim, Vehicle } from '../packages/shared/src/index.ts'
const compare = process.env.SHARED
const { RoadNetwork, TrafficSim, VEHICLE_TYPES } = (await import(
  compare ?? '../packages/shared/src/index.ts'
)) as typeof import('../packages/shared/src/index.ts')

let failed = 0
function assert(cond: boolean, msg: string): void {
  if (compare) return
  if (!cond) failed++
  console.log(`${cond ? 'OK' : 'NG'}: ${msg}`)
}
function road(
  id: number, from: number, to: number, pts: [number, number][], kind: EdgeData['kind'],
  o: { lanes?: number; limit?: number; oneway?: boolean; link?: boolean } = {},
): EdgeData {
  const lanes = o.lanes ?? 2
  return {
    id, from, to, pts: pts.flatMap(([x, z]) => [x, 0, z]), lanes, width: lanes * 3.5, limit: o.limit ?? 60, kind,
    link: o.link ?? false, oneway: o.oneway ?? true, bridge: false, tunnel: false, next: [],
  }
}
// 首都高のつながり（next）は道路データに入っているものを使うので、ここで作る（一般道は RoadNetwork が作る）
const netOf = (edges: EdgeData[], points: unknown[] = []) => {
  for (const e of edges) if (e.kind === 'motorway') e.next = edges.filter((n) => n.from === e.to).map((n) => n.id)
  return build(edges, points)
}
const build = (edges: EdgeData[], points: unknown[]) => new RoadNetwork({ edges, points } as unknown as NetworkData)

/** 重なり・急減速・流量を数えながら進める */
function measure(sim: Sim, sec: number, warm = 30) {
  const m = { overlap: 0, deep: 0, hard: 0, samples: 0, jerk: 0, speed: 0, exits: 0, maxDecel: 0 }
  const lastEdge = new Map<number, number>()
  const lastA = new Map<number, number>()
  for (let t = 0; t < (sec + warm) * 10; t++) {
    sim.step(0.1)
    if (t < warm * 10) continue
    const lanes = new Map<number, Vehicle[]>()
    for (const v of sim.vehicles) {
      if (!v.active) { lastEdge.delete(v.id); continue }
      m.samples++
      m.speed += v.v
      const a = Math.max(-9, v.a)
      if (a < -4.5 && v.v > 1) m.hard++
      if (v.v > 1) m.maxDecel = Math.max(m.maxDecel, -a)
      m.jerk += Math.abs(a - (lastA.get(v.id) ?? a)) / 0.1
      lastA.set(v.id, a)
      const k = v.edge * 8 + v.lane
      if (!lanes.has(k)) lanes.set(k, [])
      lanes.get(k)!.push(v)
      if (lastEdge.has(v.id) && lastEdge.get(v.id) !== v.edge) m.exits++
      lastEdge.set(v.id, v.edge)
    }
    for (const l of lanes.values()) {
      l.sort((a, b) => a.s - b.s)
      for (let i = 1; i < l.length; i++) {
        const gap = l[i].s - VEHICLE_TYPES[l[i].type].length - l[i - 1].s
        if (gap < -0.1) m.overlap++
        if (gap < -1.5) m.deep++
      }
    }
  }
  const per = (n: number) => (1e4 * n) / Math.max(1, m.samples)
  return { overlap: per(m.overlap), deep: per(m.deep), hard: per(m.hard), jerk: m.jerk / m.samples, kmh: (m.speed / m.samples) * 3.6, flow: (m.exits / sec) * 3600, maxDecel: m.maxDecel }
}
const show = (name: string, r: ReturnType<typeof measure>) =>
  console.log(`[${name}] 重なり ${r.overlap.toFixed(1)}・深い重なり ${r.deep.toFixed(1)}・急減速 ${r.hard.toFixed(1)}（/1万台時点） 加速度の変化 ${r.jerk.toFixed(2)}m/s³ 平均 ${r.kmh.toFixed(1)}km/h 通過 ${r.flow.toFixed(0)}台/時 最大減速 ${r.maxDecel.toFixed(1)}m/s²`)

// ---- 首都高の合流 ----
{
  const net = netOf([
    road(0, 0, 1, [[0, 0], [800, 0]], 'motorway', { limit: 60 }),
    road(1, 1, 2, [[800, 0], [1800, 0]], 'motorway', { limit: 60 }),
    road(2, 3, 1, [[300, 120], [500, 60], [800, 0]], 'motorway', { lanes: 1, limit: 60, link: true }),
  ])
  const r = measure(new TrafficSim(net, { count: 70, seed: 5 }), 400)
  show('首都高の合流', r)
  assert(r.deep < 5, '合流で車が重ならない')
  assert(r.hard < 30, '合流で急ブレーキを踏まない')
}
// ---- 車線減少（2→1） ----
{
  const net = netOf([
    road(0, 0, 1, [[0, 0], [900, 0]], 'motorway', { limit: 60 }),
    road(1, 1, 2, [[900, 0], [1800, 0]], 'motorway', { lanes: 1, limit: 60 }),
  ])
  const r = measure(new TrafficSim(net, { count: 45, seed: 9 }), 400)
  show('車線減少 2→1', r)
  assert(r.deep < 5, '車線減少で車が重ならない')
}
// ---- 制限速度の境目（80→40km/h） ----
{
  const net = netOf([
    road(0, 0, 1, [[0, 0], [1000, 0]], 'motorway', { limit: 80 }),
    road(1, 1, 2, [[1000, 0], [1500, 0]], 'motorway', { limit: 40 }),
  ])
  const r = measure(new TrafficSim(net, { count: 10, seed: 2 }), 300)
  show('制限80→40km/h', r)
  assert(r.maxDecel < 4.5, `境目で急ブレーキにならない（最大 ${r.maxDecel.toFixed(1)}m/s²）`)
}
// ---- 首都高のカーブ（半径60m） ----
{
  const arc: [number, number][] = [[0, 0], [300, 0]]
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * (Math.PI / 2)
    arc.push([300 + 60 * Math.sin(a), 60 - 60 * Math.cos(a)])
  }
  arc.push([360, 400])
  const net = netOf([road(0, 0, 1, [[-600, 0], [0, 0]], 'motorway', { limit: 60 }), road(1, 1, 2, arc, 'motorway', { limit: 60 })])
  const sim = new TrafficSim(net, { count: 4, seed: 4 })
  let max = 0
  for (let i = 0; i < 3000; i++) {
    sim.step(0.1)
    for (const v of sim.vehicles) if (v.active && v.edge === 1 && v.s > 310 && v.s < 385) max = Math.max(max, v.v)
  }
  console.log(`[カーブ半径60m] 最高 ${(max * 3.6).toFixed(1)}km/h（横加速度 ${((max * max) / 60).toFixed(1)}m/s²）`)
  assert((max * max) / 60 < 4.5, 'きついカーブでは速度を落とす')
}

// ---- 信号交差点の右折: 対向の直進に譲る ----
{
  const net = netOf([
    road(0, 0, 1, [[-300, 0], [0, 0]], 'primary', { oneway: false, limit: 50 }),
    road(1, 1, 2, [[0, 0], [300, 0]], 'primary', { oneway: false, limit: 50 }),
    road(2, 3, 1, [[0, -300], [0, 0]], 'primary', { oneway: false, limit: 50 }),
    road(3, 1, 4, [[0, 0], [0, 300]], 'primary', { oneway: false, limit: 50 }),
  ], [{ kind: 'traffic_signals', x: 0, z: 0 }])
  const sim = new TrafficSim(net, { count: 44, mode: 'ground', seed: 21 })
  let conflicts = 0, turns = 0, waits = 0
  const last = new Map<number, { edge: number; next: number }>()
  const ang = (id: number) => { const e = net.allEdges[id]; return Math.atan2(e.zs[e.pointCount - 1] - e.zs[0], e.xs[e.pointCount - 1] - e.xs[0]) }
  for (let i = 0; i < 12000; i++) {
    sim.step(0.1)
    for (const v of sim.vehicles) {
      const p = last.get(v.id)
      if (v.active && p && p.edge !== v.edge && p.next === v.edge) {
        // 右折（画面の座標では z が下向きなので、角度が増える向き）で入った瞬間に、対向の直進が2秒以内に来ていないか
        const d = Math.atan2(Math.sin(ang(v.edge) - ang(p.edge)), Math.cos(ang(v.edge) - ang(p.edge)))
        if (d > 0.8 && d < 2.4) {
          turns++
          for (const o of sim.vehicles) {
            if (!o.active || o.v < 3 || o.held || Math.cos(ang(o.edge) - ang(p.edge)) > -0.9 || net.allEdges[o.edge].signal < 0) continue
            if (o.next >= 0 && Math.cos(ang(o.next) - ang(o.edge)) < 0.7) continue
            if ((net.allEdges[o.edge].length - o.s) / o.v < 2) { conflicts++; break }
          }
        }
      }
      if (v.active && v.held && (v as { yieldT?: number }).yieldT) waits++
      if (v.active) last.set(v.id, { edge: v.edge, next: v.next })
      else last.delete(v.id)
    }
  }
  const r = measure(sim, 300, 0)
  console.log(`[右折] 右折 ${turns}回・対向の直進の直前を横切った ${conflicts}回・待った延べ ${(waits / 10).toFixed(0)}秒・詰まり救済 ${sim.stuckRescued}台`)
  show('信号交差点', r)
  assert(turns > 20, '右折できている')
  assert(conflicts <= turns * 0.05, '対向の直進の直前を横切らない')
  assert(sim.stuckRescued === 0, '右折待ちで動けなくならない')
}
// ---- 一時停止からの右左折: 優先道路の流れに譲る ----
{
  const net = netOf([
    road(0, 0, 1, [[-300, 0], [0, 0]], 'primary', { oneway: true, limit: 50, lanes: 1 }),
    road(1, 1, 2, [[0, 0], [300, 0]], 'primary', { oneway: true, limit: 50, lanes: 1 }),
    road(2, 3, 1, [[0, 200], [0, 0]], 'tertiary', { oneway: true, limit: 30, lanes: 1 }),
  ])
  net.allEdges[2].stopSign = true
  const sim = new TrafficSim(net, { count: 16, mode: 'ground', seed: 8 })
  let entered = 0, cut = 0
  const last = new Map<number, number>()
  for (let i = 0; i < 12000; i++) {
    sim.step(0.1)
    for (const v of sim.vehicles) {
      if (v.active && last.get(v.id) === 2 && v.edge === 1) {
        entered++
        if (sim.vehicles.some((o) => o.active && o.edge === 0 && o.v > 3 && (300 - o.s) / o.v < 1.5)) cut++
      }
      if (v.active) last.set(v.id, v.edge)
      else last.delete(v.id)
    }
  }
  console.log(`[一時停止] 進入 ${entered}回・優先道路の車の直前へ出た ${cut}回・詰まり救済 ${sim.stuckRescued}台`)
  assert(entered > 20 && cut <= entered * 0.05, '優先道路の車の直前へ出ない')
}
// ---- 個性: 同じ列でも車間がそろわない ----
{
  const n = 40
  const edges = Array.from({ length: n }, (_, i) => {
    const a = (k: number): [number, number] => [800 * Math.cos((k / n) * 2 * Math.PI), 800 * Math.sin((k / n) * 2 * Math.PI)]
    return road(i, i, (i + 1) % n, [a(i), a(i + 1)], 'motorway', { lanes: 1, limit: 60 })
  })
  const sim = new TrafficSim(netOf(edges), { count: 130, seed: 3 })
  for (let i = 0; i < 3000; i++) sim.step(0.1)
  const cars = sim.vehicles.filter((v) => v.active).map((v) => ({ v, at: v.edge * net0(edges[0]) + v.s })).sort((a, b) => a.at - b.at)
  const headways: number[] = []
  for (let i = 0; i + 1 < cars.length; i++) {
    const g = cars[i + 1].at - VEHICLE_TYPES[cars[i + 1].v.type].length - cars[i].at
    if (cars[i].v.v > 3 && g < 60) headways.push(g / cars[i].v.v)
  }
  const mean = headways.reduce((a, b) => a + b, 0) / headways.length
  const sd = Math.sqrt(headways.reduce((a, b) => a + (b - mean) ** 2, 0) / headways.length)
  const flow = cars.reduce((a, c) => a + c.v.v, 0) / (n * net0(edges[0])) * 3600
  console.log(`[個性] 車間時間 平均 ${mean.toFixed(2)}秒・ばらつき ${sd.toFixed(2)}秒・流量 ${flow.toFixed(0)}台/時/車線`)
  assert(sd > 0.25, '運転者ごとに車間が違う')
}
function net0(e: EdgeData): number { return Math.hypot(e.pts[3] - e.pts[0], e.pts[5] - e.pts[2]) }

if (failed) { console.error(`${failed}件 失敗`); process.exit(1) }
console.log('全部OK')
