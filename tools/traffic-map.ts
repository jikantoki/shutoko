/**
 * 交通マッピング検証ハーネス。
 *
 * 実データ（network.bin）でサーバーと同じ交通シミュレーションをヘッドレスで回し、
 * エッジごとの交通量（推定）・平均速度・遅れ・渋滞時間を集計して、
 * 「どこが混むか」を数値と上位リストで出す。信号制御・密度容量・種別重みの
 * 変更前後は、同じ条件で2回回して --compare で比べる。
 *
 * 使い方:
 *   node tools/traffic-map.ts                          既定（暖機300秒+計測900秒、既定台数）
 *   node tools/traffic-map.ts --warmup 120 --measure 300   クイック
 *   node tools/traffic-map.ts --out before.json        結果をJSONへ保存
 *   node tools/traffic-map.ts --compare before.json after.json   前後比較（シミュレーションなし）
 *   node tools/traffic-map.ts --counts 15000,85000,0 --seed 1 --focus 5 --hour 17 --top 30
 *
 * 条件（台数・シード・基準点・時刻）は比較ランで必ず揃えること。結果JSONの
 * meta に条件を残す。乱数は TrafficSim のシードで決定的だが、パラメータ変更で
 * 乱数の消費列は変わるため、僅差は複数シードの平均で判定するのが安全。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RoadNetwork,
  TrafficSim,
  SignalPriority,
  decodeNetwork,
  localToLonLat,
  MOB_ENTITY_CAP,
  MOB_COUNT_DEFAULT,
} from '../packages/shared/src/index.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

interface EdgeStat {
  edge: number
  kind: string
  ref: string
  name: string
  lanes: number
  limit: number
  length: number
  lon: number
  lat: number
  /** 平均台数（実体＋密度） */
  avgCount: number
  /** 密度（台/km/車線） */
  density: number
  /** 空間平均速度（km/h） */
  avgSpeedKmh: number
  /** 推定交通量（台/時）= 密度×速度×車線数 */
  flowPerHour: number
  /** 遅れ（台・時。自由速度との差） */
  delayVehHour: number
  /** 渋滞条件（速度比<0.35 かつ密度>=18）を満たした秒数 */
  congestedSec: number
}

interface MapResult {
  meta: Record<string, unknown>
  summary: {
    vehKm: number
    vehHour: number
    avgSpeedKmh: number
    delayVehHour: number
    congestedEdgeKm: number
    adaptiveExtensions: number
    adaptiveExtendedSec: number
    byKind: Record<string, { vehKm: number; avgSpeedKmh: number; delayVehHour: number; congestedEdgeKm: number }>
    signals: { groups: number; green0Avg: number; green0Max: number; green0Min: number; linkedApproaches: number }
  }
  edges: EdgeStat[]
}

function compare(aPath: string, bPath: string): void {
  const a = JSON.parse(readFileSync(aPath, 'utf8')) as MapResult
  const b = JSON.parse(readFileSync(bPath, 'utf8')) as MapResult
  const pct = (x: number, y: number) => (x === 0 ? '-' : `${(((y - x) / x) * 100).toFixed(1)}%`)
  console.log(`比較 ${aPath} → ${bPath}`)
  for (const k of ['vehKm', 'vehHour', 'avgSpeedKmh', 'delayVehHour', 'congestedEdgeKm'] as const) {
    console.log(`  ${k}: ${a.summary[k].toFixed(1)} → ${b.summary[k].toFixed(1)} (${pct(a.summary[k], b.summary[k])})`)
  }
  for (const kind of Object.keys(b.summary.byKind)) {
    const ka = a.summary.byKind[kind]
    const kb = b.summary.byKind[kind]
    if (!ka) continue
    console.log(
      `  ${kind}: 平均速度 ${ka.avgSpeedKmh.toFixed(1)}→${kb.avgSpeedKmh.toFixed(1)}km/h 遅れ ${ka.delayVehHour.toFixed(1)}→${kb.delayVehHour.toFixed(1)}台時 (${pct(ka.delayVehHour, kb.delayVehHour)}) 渋滞 ${ka.congestedEdgeKm.toFixed(1)}→${kb.congestedEdgeKm.toFixed(1)}km`,
    )
  }
  const byId = new Map(a.edges.map((e) => [e.edge, e]))
  const diffs = b.edges
    .map((e) => ({ e, d: e.delayVehHour - (byId.get(e.edge)?.delayVehHour ?? 0) }))
    .sort((x, y) => y.d - x.d)
  const show = (label: string, list: typeof diffs) => {
    console.log(label)
    for (const { e, d } of list) {
      console.log(
        `  ${d >= 0 ? '+' : ''}${d.toFixed(2)}台時 ${e.kind} ${e.ref} ${e.name} 速度${e.avgSpeedKmh.toFixed(0)}km/h 交通量${e.flowPerHour.toFixed(0)}台/時 (${e.lat.toFixed(4)},${e.lon.toFixed(4)})`,
      )
    }
  }
  show('悪化上位（遅れ増）:', diffs.slice(0, 15))
  show('改善上位（遅れ減）:', diffs.slice(-15).reverse())
}

const compareIdx = process.argv.indexOf('--compare')
if (compareIdx >= 0) {
  compare(process.argv[compareIdx + 1], process.argv[compareIdx + 2])
  process.exit(0)
}

const warmup = Number(arg('warmup', '300'))
const measure = Number(arg('measure', '900'))
const seed = Number(arg('seed', '12345'))
const hour = Number(arg('hour', '17'))
const focusN = Number(arg('focus', '5'))
const topN = Number(arg('top', '30'))
const counts = arg('counts', `${MOB_COUNT_DEFAULT.express},${MOB_COUNT_DEFAULT.ground},${MOB_COUNT_DEFAULT.bicycle}`)
  .split(',')
  .map(Number)
const outPath = arg('out', '')

const tLoad = performance.now()
const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
const net = new RoadNetwork(decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
console.log(`network 読み込み+構築 ${((performance.now() - tLoad) / 1000).toFixed(1)}秒 エッジ${net.allEdges.length}`)

const sim = new TrafficSim(net, { count: counts[0], entityCap: MOB_ENTITY_CAP.express, seed })
const ground = new TrafficSim(net, { count: counts[1], mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground, seed })
const bicycle = new TrafficSim(net, { count: counts[2] ?? 0, mode: 'bicycle', idBase: 2_000_000, seed })
const signalPriority = new SignalPriority(net)
signalPriority.demandProvider = () => ground.signalQueueDemand()
ground.signalControl = signalPriority.control
bicycle.signalControl = signalPriority.control
ground.hour = hour
bicycle.hour = hour

const sorted = [...net.simEdges].sort((a, c) => a.cx - c.cx)
const focus = Array.from({ length: focusN }, (_, i) => {
  const e = sorted[Math.floor(((i + 0.5) / Math.max(1, focusN)) * sorted.length)]
  return { x: e.cx, z: e.cz }
})

// 集計対象は首都高＋幹線（生活道路・施設内の道は除く）
const eligible = (kind: string) => kind !== 'residential' && kind !== 'service'
const nEdges = net.allEdges.length
const vehSec = new Float64Array(nEdges)
const vehSpeedSec = new Float64Array(nEdges) // Σ n·v·dt（m）
const delaySec = new Float64Array(nEdges)
const congestedSec = new Float64Array(nEdges)

function tick(): void {
  for (const s of [sim, ground, bicycle]) s.setFocus(focus)
  sim.step(0.1)
  signalPriority.tick(ground.time)
  ground.step(0.1)
  bicycle.step(0.1)
}

const t0 = performance.now()
for (let i = 0; i < warmup * 10; i++) tick()
console.log(`暖機 ${warmup}秒 完了（壁時計 ${((performance.now() - t0) / 1000).toFixed(1)}秒）`)

// 1秒ごとにサンプリングしてエッジへ積む
const sampleN = new Map<number, number>()
const sampleNV = new Map<number, number>()
for (let sec = 0; sec < measure; sec++) {
  for (let i = 0; i < 10; i++) tick()
  sampleN.clear()
  sampleNV.clear()
  const add = (edge: number, n: number, v: number) => {
    if (n <= 0) return
    sampleN.set(edge, (sampleN.get(edge) ?? 0) + n)
    sampleNV.set(edge, (sampleNV.get(edge) ?? 0) + n * v)
  }
  for (const s of [sim, ground]) {
    for (const v of s.vehicles) if (v.active) add(v.edge, 1, v.v)
    s.forEachDensityCellRaw(0, (edge, _bin, count, speed) => add(edge, count, speed))
  }
  for (const [edge, n] of sampleN) {
    const e = net.allEdges[edge]
    if (!eligible(e.kind)) continue
    const v = (sampleNV.get(edge) ?? 0) / n
    vehSec[edge] += n
    vehSpeedSec[edge] += n * v
    const free = (e.limit / 3.6) * 1.14
    delaySec[edge] += n * Math.max(0, 1 - v / free)
    const density = n / ((Math.max(e.length, 60) / 1000) * e.simLanes)
    if (v / (e.limit / 3.6) < 0.35 && density >= 18) congestedSec[edge] += 1
  }
  if ((sec + 1) % 120 === 0) console.log(`計測 ${sec + 1}/${measure}秒（壁時計 ${((performance.now() - t0) / 1000).toFixed(1)}秒）`)
}

const edges: EdgeStat[] = []
const byKind: MapResult['summary']['byKind'] = {}
let totVehKm = 0
let totVehHour = 0
let totDelay = 0
let totCongestedKm = 0
for (const e of net.allEdges) {
  if (!eligible(e.kind) || vehSec[e.id] <= 0) continue
  const avgCount = vehSec[e.id] / measure
  const avgSpeed = vehSpeedSec[e.id] / vehSec[e.id]
  const density = avgCount / ((e.length / 1000) * e.simLanes)
  const [lon, lat] = localToLonLat(e.cx, e.cz)
  const st: EdgeStat = {
    edge: e.id, kind: e.kind, ref: e.ref, name: e.name, lanes: e.simLanes, limit: e.limit,
    length: Math.round(e.length), lon, lat,
    avgCount, density, avgSpeedKmh: avgSpeed * 3.6,
    flowPerHour: density * avgSpeed * 3.6 * e.simLanes,
    delayVehHour: delaySec[e.id] / 3600,
    congestedSec: congestedSec[e.id],
  }
  edges.push(st)
  const vehKm = vehSpeedSec[e.id] / 1000
  const vehHour = vehSec[e.id] / 3600
  totVehKm += vehKm
  totVehHour += vehHour
  totDelay += st.delayVehHour
  const congKm = congestedSec[e.id] > measure / 2 ? e.length / 1000 : 0
  totCongestedKm += congKm
  const k = (byKind[e.kind] ??= { vehKm: 0, avgSpeedKmh: 0, delayVehHour: 0, congestedEdgeKm: 0 })
  k.vehKm += vehKm
  k.delayVehHour += st.delayVehHour
  k.congestedEdgeKm += congKm
  ;(k as unknown as { _vehHour: number })._vehHour = ((k as unknown as { _vehHour?: number })._vehHour ?? 0) + vehHour
}
for (const k of Object.values(byKind)) {
  const vh = (k as unknown as { _vehHour?: number })._vehHour ?? 0
  k.avgSpeedKmh = vh > 0 ? k.vehKm / vh : 0
  delete (k as unknown as { _vehHour?: number })._vehHour
}

// 信号の配分・連動の統計
const groupGreen0 = new Map<number, number>()
for (const e of net.allEdges) {
  if (e.signal < 0 || e.signalGroup < 0) continue
  if (e.signal === 0) groupGreen0.set(e.signalGroup, e.signalGreen ?? 26)
}
const linkedApproaches = net.signalStats?.linkedLinks ?? 0
const greens = [...groupGreen0.values()]

const result: MapResult = {
  meta: {
    counts, seed, hour, focus, warmup, measure,
    networkBytes: b.byteLength,
    wallSec: (performance.now() - t0) / 1000,
  },
  summary: {
    vehKm: totVehKm,
    vehHour: totVehHour,
    avgSpeedKmh: totVehHour > 0 ? totVehKm / totVehHour : 0,
    delayVehHour: totDelay,
    congestedEdgeKm: totCongestedKm,
    adaptiveExtensions: signalPriority.adaptiveStats?.extensions ?? 0,
    adaptiveExtendedSec: signalPriority.adaptiveStats?.extendedSec ?? 0,
    byKind,
    signals: {
      groups: greens.length,
      green0Avg: greens.reduce((a, c) => a + c, 0) / Math.max(1, greens.length),
      green0Max: Math.max(...greens),
      green0Min: Math.min(...greens),
      linkedApproaches,
    },
  },
  edges,
}

console.log(
  `平均速度 ${result.summary.avgSpeedKmh.toFixed(1)}km/h 台km ${totVehKm.toFixed(0)} 台時 ${totVehHour.toFixed(0)} 遅れ ${totDelay.toFixed(1)}台時 渋滞エッジ ${totCongestedKm.toFixed(1)}km`,
)
for (const [kind, k] of Object.entries(byKind)) {
  console.log(`  ${kind}: 平均速度 ${k.avgSpeedKmh.toFixed(1)}km/h 台km ${k.vehKm.toFixed(0)} 遅れ ${k.delayVehHour.toFixed(1)}台時 渋滞 ${k.congestedEdgeKm.toFixed(1)}km`)
}
console.log(
  `信号 ${greens.length}交差点 青(向き0) 平均${result.summary.signals.green0Avg.toFixed(1)}秒 範囲${result.summary.signals.green0Min.toFixed(0)}〜${result.summary.signals.green0Max.toFixed(0)}秒 200m連動のつながり ${linkedApproaches}本 渋滞方向優先の延長 ${signalPriority.adaptiveStats?.extensions ?? 0}回 合計${(signalPriority.adaptiveStats?.extendedSec ?? 0).toFixed(0)}秒`,
)
const showTop = (label: string, list: EdgeStat[]) => {
  console.log(label)
  for (const e of list) {
    console.log(
      `  遅れ${e.delayVehHour.toFixed(2)}台時 渋滞${e.congestedSec}秒 ${e.kind} ${e.ref} ${e.name} 速度${e.avgSpeedKmh.toFixed(0)}/${e.limit}km/h 密度${e.density.toFixed(0)}台/km/車線 交通量${e.flowPerHour.toFixed(0)}台/時 (${e.lat.toFixed(4)},${e.lon.toFixed(4)})`,
    )
  }
}
showTop(`遅れ上位${topN}:`, [...edges].sort((a, c) => c.delayVehHour - a.delayVehHour).slice(0, topN))
showTop(
  '一般道の遅れ上位:',
  edges.filter((e) => e.kind !== 'motorway').sort((a, c) => c.delayVehHour - a.delayVehHour).slice(0, topN),
)
if (outPath) {
  writeFileSync(outPath, JSON.stringify(result))
  console.log(`保存: ${outPath}（エッジ${edges.length}本）`)
}
