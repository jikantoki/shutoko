/**
 * サーバー交通シミュレーションの負荷ベンチマーク。
 *
 * 使い方:
 *   node tools/bench-traffic.ts              既定台数（首都高50000・一般道200000・自転車30000）
 *   node tools/bench-traffic.ts 0.54         既定台数の0.54倍（約5.6万台。本番で限界突破した条件の近似）
 *   node tools/bench-traffic.ts 20000,50000,30000   台数を直接指定（首都高,一般道,自転車）
 *   node tools/bench-traffic.ts 150000,850000,7500  見た目100万台（実体は上限まで、遠方は密度）
 *   FOCUS=1000 node tools/bench-traffic.ts ...      基準点（プレイヤー）を1000人ぶん散らす
 *
 * プレイヤー5人が散らばっている条件で、tick内訳（首都高・一般道・自転車・渋滞集計・符号化）と
 * 平均速度・停止率・渋滞区間数を出す。最適化の前後比較はこの数値で行う。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RoadNetwork,
  TrafficSim,
  CongestionTracker,
  decodeNetwork,
  encodeSimsNearMulti,
  MOB_ENTITY_CAP,
  MOB_COUNT_DEFAULT,
} from '../packages/shared/src/index.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
const net = new RoadNetwork(decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
const arg = process.argv[2] ?? '1'
const counts = arg.includes(',')
  ? arg.split(',').map(Number)
  : [MOB_COUNT_DEFAULT.express, MOB_COUNT_DEFAULT.ground, MOB_COUNT_DEFAULT.bicycle].map((n) =>
      Math.round(n * Number(arg)),
    )
console.log(`台数 首都高${counts[0]} 一般道${counts[1]} 自転車${counts[2]} 合計${counts[0] + counts[1] + counts[2]}`)
const sim = new TrafficSim(net, { count: counts[0], entityCap: MOB_ENTITY_CAP.express })
const ground = new TrafficSim(net, { count: counts[1], mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground })
const bicycle = new TrafficSim(net, { count: counts[2], mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle })
const sims = [sim, ground, bicycle]
// プレイヤー5人の基準点（首都高エッジの中心から散らばるように選ぶ）
const sorted = [...net.simEdges].sort((a, c) => a.cx - c.cx)
const focusN = Math.max(1, Number(process.env.FOCUS ?? 5))
const focus = Array.from({ length: focusN }, (_, i) => {
  const e = sorted[Math.floor(((i + 0.5) / focusN) * sorted.length)]
  return { x: e.cx, z: e.cz }
})
console.log(`基準点 ${focusN} 人`)
const congestion = new CongestionTracker(net)
const acc = { sim: 0, ground: 0, bicycle: 0, congestion: 0, encode: 0 }
function tick(i: number): void {
  for (const s of sims) s.setFocus(focus)
  let p = performance.now()
  sim.step(0.1)
  acc.sim += performance.now() - p
  p = performance.now()
  ground.step(0.1)
  acc.ground += performance.now() - p
  p = performance.now()
  bicycle.step(0.1)
  acc.bicycle += performance.now() - p
  p = performance.now()
  congestion.sample([sim, ground], 2, i % 20, 20)
  if (i % 20 === 0) congestion.encode()
  acc.congestion += performance.now() - p
  p = performance.now()
  if (i % 2 === 0) encodeSimsNearMulti(net, sims, focus.slice(0, 64), 1500 + 177, 800 + 177)
  acc.encode += performance.now() - p
}
for (let i = 0; i < 100; i++) tick(i)
for (const k of Object.keys(acc) as (keyof typeof acc)[]) acc[k] = 0
const N = 300
const times: number[] = []
for (let i = 0; i < N; i++) {
  const s = performance.now()
  tick(i)
  times.push(performance.now() - s)
}
times.sort((a, c) => a - c)
const total = Object.values(acc).reduce((a, c) => a + c, 0) / N
console.log(
  `平均 ${total.toFixed(2)}ms/tick  p50 ${times[N >> 1].toFixed(1)}  p95 ${times[Math.floor(N * 0.95)].toFixed(1)}  最大 ${times[N - 1].toFixed(1)}`,
)
for (const [k, v] of Object.entries(acc)) console.log(`  ${k}: ${(v / N).toFixed(2)} ms/tick`)
console.log(
  'active（見た目）',
  sim.activeCount,
  ground.activeCount,
  bicycle.activeCount,
  '実体',
  sim.entityActiveCount,
  ground.entityActiveCount,
  bicycle.entityActiveCount,
  '密度',
  Math.round(sim.densityCount),
  Math.round(ground.densityCount),
  '密度セル',
  sim.densityCells,
  ground.densityCells,
  'LOD 近/中/遠',
  (['near', 'mid', 'far'] as const)
    .map((k) => sim.lodCounts[k] + ground.lodCounts[k] + bicycle.lodCounts[k])
    .join('/'),
)
let vSum = 0
let vN = 0
let stopped = 0
for (const s of [sim, ground])
  for (const v of s.vehicles)
    if (v.active) {
      vSum += v.v
      vN++
      if (v.v < 0.3) stopped++
    }
let dSum = 0
let dN = 0
for (const s of [sim, ground])
  s.forEachDensityCell((c) => {
    dSum += c.speed * c.count
    dN += c.count
  })
console.log(
  `車の平均速度 実体${(vSum / vN * 3.6).toFixed(1)}km/h 密度${dN ? (dSum / dN * 3.6).toFixed(1) : '-'}km/h  停止率(実体) ${(stopped / vN * 100).toFixed(1)}%  渋滞区間 ${congestion.segments().length}`,
)
console.log('密度出し入れ直近 ms/戻し/実体化', sim.densityStats, ground.densityStats)
console.log(`ヒープ ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)}MB  RSS ${(process.memoryUsage().rss / 1048576).toFixed(0)}MB`)
