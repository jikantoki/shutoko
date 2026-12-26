/**
 * サーバーの1tick（10Hz・予算100ms）と同じ手順で負荷と交通の質を測るベンチマーク。
 *
 * tools/bench-traffic.ts との違い:
 * - 道路網を本番サーバーと同じ simOnly＋compactForSimulation() で作る（常駐約1/3。
 *   通常構築のままだと8GBの環境では一都三県を読み込めない）
 * - 信号優先制御・感応制御（SignalPriority.tick）も含める。本番では一般道の時間に入っている
 * - 速さだけでなく、重なり（接触）・急減速・詰まり・救済台数を同時に出す。
 *   「速くなったが車が重なる」変更を見逃さないため
 *
 * 使い方:
 *   node --max-old-space-size=6144 tools/bench-server-tick.ts [倍率|首都高,一般道,自転車]
 *   環境変数: FOCUS=5（基準点の人数） WARM=300 TICKS=600 JSON=結果の書き出し先
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RoadNetwork, TrafficSim, CongestionTracker, SignalPriority, VEHICLE_TYPES,
  decodeNetwork, encodeSimsNearMulti, MOB_ENTITY_CAP, MOB_COUNT_DEFAULT,
} from '../packages/shared/src/index.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TICK = 0.1
const arg = process.argv[2] ?? '1'
const counts = arg.includes(',')
  ? arg.split(',').map(Number)
  : [MOB_COUNT_DEFAULT.express, MOB_COUNT_DEFAULT.ground, MOB_COUNT_DEFAULT.bicycle].map((n) => Math.round(n * Number(arg)))
const focusN = Math.max(1, Number(process.env.FOCUS ?? 5))
const WARM = Number(process.env.WARM ?? 300)
const TICKS = Number(process.env.TICKS ?? 600)

const load = () => {
  const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
  return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
}
const t0 = performance.now()
const net = new RoadNetwork(load(), { simOnly: true })
const sim = new TrafficSim(net, { count: counts[0], entityCap: MOB_ENTITY_CAP.express })
const ground = new TrafficSim(net, { count: counts[1], mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground })
const bicycle = new TrafficSim(net, { count: counts[2], mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle })
const signals = new SignalPriority(net)
signals.demandProvider = () => ground.signalQueueDemand()
ground.signalControl = signals.control
bicycle.signalControl = signals.control
const congestion = new CongestionTracker(net)
net.compactForSimulation()
for (const s of [sim, ground, bicycle]) s.refreshEdgeRefs()
signals.refreshEdgeRefs()
const sims = [sim, ground, bicycle]
console.log(`起動 ${((performance.now() - t0) / 1000).toFixed(1)}秒 / 台数 首都高${counts[0]}・一般道${counts[1]}・自転車${counts[2]}・合計${counts.reduce((a, c) => a + c, 0)} / 基準点${focusN}人`)

// 基準点は首都高と一般道に半々で散らす（プレイヤーは毎秒約16.7m＝時速60kmで動くとみなす）
const mSorted = [...net.simEdges].sort((a, c) => a.cx - c.cx)
const gSorted = net.groundEdges.filter((e) => e.kind === 'trunk' || e.kind === 'primary')
  .filter((e) => Math.hypot(e.cx, e.cz) < 25000).sort((a, c) => a.cx - c.cx)
const focus = Array.from({ length: focusN }, (_, i) => {
  const arr = i % 2 === 0 ? mSorted : gSorted
  const e = arr[Math.floor(((i + 0.5) / focusN) * arr.length)]
  return { x: e.cx, z: e.cz }
})
const PHASES = ['express', 'ground', 'bicycle', 'signal', 'congestion', 'encode'] as const
const acc: Record<(typeof PHASES)[number], number> = { express: 0, ground: 0, bicycle: 0, signal: 0, congestion: 0, encode: 0 }
function tick(i: number): void {
  for (const f of focus) f.x += 16.7 * TICK
  for (const s of sims) s.setFocus(focus)
  let p = performance.now()
  const lap = (k: keyof typeof acc) => { const n = performance.now(); acc[k] += n - p; p = n }
  sim.step(TICK); lap('express')
  signals.tick(ground.time); lap('signal')
  ground.step(TICK); lap('ground')
  bicycle.step(TICK); lap('bicycle')
  congestion.sample([sim, ground], 2, i % 20, 20)
  if (i % 20 === 0) congestion.segments()
  lap('congestion')
  if (i % 2 === 0) encodeSimsNearMulti(net, sims, focus.slice(0, 64).map((f) => ({ ...f, compact: true })), 1677, 977)
  lap('encode')
}
/** 交通の質: 近距離（描画範囲）の実体だけで数える */
const q = { samples: 0, veh: 0, overlap: 0, deep: 0, hard: 0, stopped: 0, speed: 0, wrongRed: 0 }
function quality(s: TrafficSim): void {
  const lanes = new Map<number, typeof s.vehicles>()
  for (const v of s.vehicles) {
    if (!v.active || v.lod !== 1) continue
    q.veh++
    q.speed += v.v
    if (v.v < 0.3) q.stopped++
    if (v.a < -4.5 && v.v > 1) q.hard++
    const k = v.edge * 8 + v.lane
    const l = lanes.get(k)
    if (l) l.push(v)
    else lanes.set(k, [v])
  }
  for (const l of lanes.values()) {
    l.sort((a, b) => a.s - b.s)
    for (let i = 1; i < l.length; i++) {
      const gap = l[i].s - VEHICLE_TYPES[l[i].type].length - l[i - 1].s
      if (gap < -0.1) q.overlap++
      if (gap < -1.5) q.deep++
    }
  }
}
for (let i = 0; i < WARM; i++) tick(i)
for (const k of PHASES) acc[k] = 0
const rescued0 = ground.stuckRescued
const times: number[] = []
for (let i = 0; i < TICKS; i++) {
  const s = performance.now()
  tick(i)
  times.push(performance.now() - s)
  if (i % 20 === 0) { q.samples++; quality(sim); quality(ground) }
}
times.sort((a, c) => a - c)
const pick = (p: number) => times[Math.min(TICKS - 1, Math.floor(TICKS * p))]
const mean = times.reduce((a, c) => a + c, 0) / TICKS
let stuck60 = 0, active = 0
for (const v of ground.vehicles) if (v.active) { active++; if ((v.stuck ?? 0) > 60) stuck60++ }
const mem = process.memoryUsage()
const out = {
  counts, focusN, mean, p50: pick(0.5), p95: pick(0.95), p99: pick(0.99), max: times[TICKS - 1],
  over100: times.filter((t) => t > 100).length / TICKS,
  phases: Object.fromEntries(PHASES.map((k) => [k, acc[k] / TICKS])),
  represented: { express: sim.activeCount, ground: ground.activeCount, bicycle: bicycle.activeCount },
  entities: { express: sim.entityActiveCount, ground: ground.entityActiveCount },
  densityCells: ground.densityCells,
  quality: {
    near: q.veh / q.samples, meanKmh: (q.speed / q.veh) * 3.6, stoppedPct: (100 * q.stopped) / q.veh,
    overlapPer10k: (1e4 * q.overlap) / q.veh, deepOverlapPer10k: (1e4 * q.deep) / q.veh, hardBrakePer10k: (1e4 * q.hard) / q.veh,
    stuck60Pct: (100 * stuck60) / Math.max(1, active), rescued: ground.stuckRescued - rescued0,
  },
  congestionSegments: congestion.segments().length,
  heapMb: mem.heapUsed / 1048576, rssMb: mem.rss / 1048576,
}
console.log(`平均 ${mean.toFixed(1)}  p50 ${out.p50.toFixed(1)}  p95 ${out.p95.toFixed(1)}  p99 ${out.p99.toFixed(1)}  最大 ${out.max.toFixed(1)} ms/tick  100ms超過 ${(out.over100 * 100).toFixed(1)}%`)
console.log(JSON.stringify(out, (_, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v), 1))
if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify(out, null, 1))
