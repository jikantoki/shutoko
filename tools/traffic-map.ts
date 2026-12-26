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
 *   node tools/traffic-map.ts --counts 12000,55000,0 --seed 1 --focus 5 --hour 17 --top 30
 *   node tools/traffic-map.ts --area ginza --warmup 300 --measure 900 --out ginza-before.json
 *   node tools/traffic-map.ts --area kasumigaseki --radius 1500
 *   node tools/traffic-map.ts --near 35.6717,139.7649,1500
 *   node tools/traffic-map.ts --region 35.66,139.75,35.68,139.78
 *
 * 地域指定（--area / --near / --region）時は、エッジ集計とデッドロック指標
 * （停止継続・待ち閉路・stuck/held推移・密度jam環。tools/deadlock-analysis.ts）を
 * その地域に絞り、focus点も地域中心周辺へ置く（実体化させるため）。
 * 従来どおり全国へ focus を散らす場合は --focus-spread。デッドロック解析を
 * 切る場合は --no-deadlock、サンプリング間隔は --deadlock-interval 秒（既定1）。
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
  lonLatToLocal,
  createSample,
  VEHICLE_TYPES,
  DENSITY_BIN_M,
  MOB_ENTITY_CAP,
  MOB_COUNT_DEFAULT,
} from '../packages/shared/src/index.ts'
import {
  DeadlockAnalyzer,
  areaPreset,
  compareDeadlockLines,
  deadlockHeadlineLines,
  describeRegion,
  parseNearArg,
  parseRegionArg,
  regionCenter,
  regionContains,
  type DeadlockSamplePoint,
  type DeadlockSummary,
  type DensityCellSample,
  type RegionSpec,
  type VehicleSample,
} from './deadlock-analysis.ts'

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
    /** 出口詰まりで感応延長を見送った回数（旧JSONには無い） */
    adaptiveSkippedExitBlocked?: number
    /** 詰まり救済で間引いた台数（旧JSONには無い） */
    stuckRescued?: number
    byKind: Record<string, { vehKm: number; avgSpeedKmh: number; delayVehHour: number; congestedEdgeKm: number }>
    signals: { groups: number; green0Avg: number; green0Max: number; green0Min: number; linkedApproaches: number }
  }
  edges: EdgeStat[]
  /** デッドロック指標（旧JSONには無い） */
  deadlock?: DeadlockSummary
}

function compare(aPath: string, bPath: string): void {
  const a = JSON.parse(readFileSync(aPath, 'utf8')) as MapResult
  const b = JSON.parse(readFileSync(bPath, 'utf8')) as MapResult
  const pct = (x: number, y: number) => (x === 0 ? '-' : `${(((y - x) / x) * 100).toFixed(1)}%`)
  console.log(`比較 ${aPath} → ${bPath}`)
  const regionA = (a.meta as { regionLabel?: string }).regionLabel ?? '全域'
  const regionB = (b.meta as { regionLabel?: string }).regionLabel ?? '全域'
  if (regionA !== regionB) console.log(`  注意: 集計地域が違う（${regionA} → ${regionB}）。エッジ集計の単純比較は不可`)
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
  for (const k of ['adaptiveExtensions', 'adaptiveExtendedSec', 'adaptiveSkippedExitBlocked', 'stuckRescued'] as const) {
    const x = a.summary[k]
    const y = b.summary[k]
    if (x === undefined && y === undefined) continue
    console.log(`  ${k}: ${x === undefined ? '-' : x.toFixed(1)} → ${y === undefined ? '-' : y.toFixed(1)}`)
  }
  for (const line of compareDeadlockLines(a.deadlock, b.deadlock)) console.log(line)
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
const areaName = arg('area', '')
const nearSpec = arg('near', '')
const regionSpec = arg('region', '')
const radiusOverride = Number(arg('radius', '0'))
const focusSpread = process.argv.includes('--focus-spread')
const deadlockEnabled = !process.argv.includes('--no-deadlock')
const deadlockInterval = Math.max(1, Math.floor(Number(arg('deadlock-interval', '1'))))
const deadlockMargin = Math.max(0, Number(arg('deadlock-margin', '300')))
let region: RegionSpec | null = null
try {
  const specified = [areaName, nearSpec, regionSpec].filter(Boolean).length
  if (specified > 1) throw new Error('--area / --near / --region はどれか1つだけ指定してください')
  if (areaName) region = areaPreset(areaName)
  else if (nearSpec) region = parseNearArg(nearSpec)
  else if (regionSpec) region = parseRegionArg(regionSpec)
  if (region && radiusOverride > 0) {
    if (region.kind !== 'circle') throw new Error('--radius は --area / --near（円形指定）でのみ使えます')
    region = { ...region, radiusM: radiusOverride }
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(2)
}
const regionLabel = areaName ? `${areaName}（${describeRegion(region)}）` : describeRegion(region)

const tLoad = performance.now()
const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
const net = new RoadNetwork(decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
console.log(`network 読み込み+構築 ${((performance.now() - tLoad) / 1000).toFixed(1)}秒 エッジ${net.allEdges.length}`)

const sim = new TrafficSim(net, { count: counts[0], entityCap: MOB_ENTITY_CAP.express, seed })
const ground = new TrafficSim(net, { count: counts[1], mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground, seed })
const bicycle = new TrafficSim(net, { count: counts[2] ?? 0, mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle, seed })
const signalPriority = new SignalPriority(net)
signalPriority.demandProvider = () => ground.signalQueueDemand()
ground.signalControl = signalPriority.control
bicycle.signalControl = signalPriority.control
ground.hour = hour
bicycle.hour = hour

const sorted = [...net.simEdges].sort((a, c) => a.cx - c.cx)
const focus =
  region && !focusSpread
    ? (() => {
        // 地域中心に実体化させるため、focus点は中心＋周囲の環に置く
        const c = regionCenter(region)
        const [cx, cz] = lonLatToLocal(c.lon, c.lat)
        const ringR =
          region.kind === 'circle'
            ? Math.min(900, region.radiusM * 0.6)
            : Math.min(
                900,
                Math.hypot((region.lat1 - region.lat0) * 110_950, (region.lon1 - region.lon0) * 90_000) / 4,
              )
        return Array.from({ length: Math.max(1, focusN) }, (_, i) =>
          i === 0
            ? { x: cx, z: cz }
            : {
                x: cx + ringR * Math.cos(((i - 1) / Math.max(1, focusN - 1)) * Math.PI * 2),
                z: cz + ringR * Math.sin(((i - 1) / Math.max(1, focusN - 1)) * Math.PI * 2),
              },
        )
      })()
    : Array.from({ length: focusN }, (_, i) => {
        const e = sorted[Math.floor(((i + 0.5) / Math.max(1, focusN)) * sorted.length)]
        return { x: e.cx, z: e.cz }
      })
if (region) console.log(`集計地域: ${regionLabel}${focusSpread ? '（focusは全国へ分散）' : '（focusは地域中心周辺）'}`)

// 集計対象は首都高＋幹線（生活道路・施設内の道は除く）。地域指定時は地域内だけ
const eligible = (kind: string) => kind !== 'residential' && kind !== 'service'
const edgeInRegion = new Uint8Array(net.allEdges.length).fill(1)
const edgeInMargin = new Uint8Array(net.allEdges.length).fill(1)
if (region) {
  for (const e of net.allEdges) {
    const [lon, lat] = localToLonLat(e.cx, e.cz)
    edgeInRegion[e.id] = regionContains(region, lat, lon, e.radius) ? 1 : 0
    edgeInMargin[e.id] = regionContains(region, lat, lon, e.radius + deadlockMargin) ? 1 : 0
  }
}
const nEdges = net.allEdges.length
const vehSec = new Float64Array(nEdges)
const vehSpeedSec = new Float64Array(nEdges) // Σ n·v·dt（m）
const delaySec = new Float64Array(nEdges)
const congestedSec = new Float64Array(nEdges)

// デッドロック解析（1秒サンプリング。暖機中も継続時間の土台として取り込む）
// 対象は首都高＋一般道の実体と密度セル。自転車は車を塞がない別simなので除く。
const deadlock = deadlockEnabled ? new DeadlockAnalyzer({ regionLabel }) : null
let deadlockMs = 0
let lastDeadlockPoint: DeadlockSamplePoint | null = null
const sampleOut = createSample()
function collectDeadlock(tSec: number, record: boolean): DeadlockSamplePoint | null {
  if (!deadlock) return null
  const tStart = performance.now()
  const vehicles: VehicleSample[] = []
  const cells: DensityCellSample[] = []
  let densityMaxOccupancy = 0
  for (const [label, s] of [
    ['express', sim],
    ['ground', ground],
  ] as const) {
    for (const v of s.vehicles) {
      if (!v.active || !edgeInMargin[v.edge]) continue
      const e = net.allEdges[v.edge]
      net.sample(e, v.s, 0, sampleOut)
      const [lon, lat] = localToLonLat(sampleOut.x, sampleOut.z)
      const inRegion = !region || regionContains(region, lat, lon)
      if (region && !inRegion && !regionContains(region, lat, lon, deadlockMargin)) continue
      vehicles.push({
        key: `${label}:${v.id}`,
        id: v.id,
        sim: label,
        edge: v.edge,
        next: v.next,
        lane: v.lane,
        s: v.s,
        edgeLength: e.length,
        v: v.v,
        held: !!v.held,
        stuck: v.stuck ?? 0,
        odo: v.odo ?? 0,
        x: sampleOut.x,
        z: sampleOut.z,
        lat,
        lon,
        inRegion,
        length: VEHICLE_TYPES[v.type]?.length ?? 5,
        label: `${e.kind} ${e.ref} ${e.name}`.trim(),
      })
    }
    s.forEachDensityCellRaw(0, (edge, bin, count, speed) => {
      if (!edgeInMargin[edge]) return
      const e = net.allEdges[edge]
      const bins = Math.max(1, Math.ceil(e.length / DENSITY_BIN_M))
      const binLen = e.length / bins
      const occupancy = count / ((binLen * e.simLanes) / 8)
      // セル中心は密度側と同じ近似（エッジ中心から進行方向へずらす）
      const m = e.pointCount - 1
      const dx = e.xs[m] - e.xs[0]
      const dz = e.zs[m] - e.zs[0]
      const len = Math.hypot(dx, dz) || 1
      const off = ((bin + 0.5) / bins - 0.5) * e.length
      const [lon, lat] = localToLonLat(e.cx + (dx / len) * off, e.cz + (dz / len) * off)
      const inRegion = !region || regionContains(region, lat, lon)
      if (inRegion && occupancy > densityMaxOccupancy) densityMaxOccupancy = occupancy
      // jam環・張り付き継続に要るのは高占有セルだけ（全セルをオブジェクト化しない）
      if (occupancy < 0.7) return
      if (region && !inRegion && !regionContains(region, lat, lon, deadlockMargin)) return
      cells.push({
        key: `${label}:${edge}:${bin}`,
        sim: label,
        edge,
        bin,
        count,
        speed,
        lat,
        lon,
        s0: binLen * bin,
        s1: binLen * (bin + 1),
        lanes: e.simLanes,
        inRegion,
        downstream:
          bin + 1 < bins ? [`${label}:${edge}:${bin + 1}`] : e.next.map((n) => `${label}:${n}:0`),
        label: `${e.kind} ${e.ref} ${e.name}`.trim(),
      })
    })
  }
  const point = deadlock.sample(tSec, vehicles, cells, { record, densityMaxOccupancy })
  deadlockMs += performance.now() - tStart
  return point
}

function tick(): void {
  for (const s of [sim, ground, bicycle]) s.setFocus(focus)
  sim.step(0.1)
  signalPriority.tick(ground.time)
  ground.step(0.1)
  bicycle.step(0.1)
}

const t0 = performance.now()
for (let sec = 0; sec < warmup; sec++) {
  for (let i = 0; i < 10; i++) tick()
  if ((sec + 1) % deadlockInterval === 0) collectDeadlock(sec + 1 - warmup, false)
  if ((sec + 1) % 120 === 0) console.log(`暖機 ${sec + 1}/${warmup}秒（壁時計 ${((performance.now() - t0) / 1000).toFixed(1)}秒）`)
}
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
    if (!eligible(e.kind) || !edgeInRegion[edge]) continue
    const v = (sampleNV.get(edge) ?? 0) / n
    vehSec[edge] += n
    vehSpeedSec[edge] += n * v
    const free = (e.limit / 3.6) * 1.14
    delaySec[edge] += n * Math.max(0, 1 - v / free)
    const density = n / ((Math.max(e.length, 60) / 1000) * e.simLanes)
    if (v / (e.limit / 3.6) < 0.35 && density >= 18) congestedSec[edge] += 1
  }
  if ((sec + 1) % deadlockInterval === 0) lastDeadlockPoint = collectDeadlock(sec + 1, true)
  if ((sec + 1) % 120 === 0) {
    const d = lastDeadlockPoint
    console.log(
      `計測 ${sec + 1}/${measure}秒（壁時計 ${((performance.now() - t0) / 1000).toFixed(1)}秒）` +
        (d
          ? ` 停止60秒超${d.stoppedOver60}台 held${d.held}台 stuck最大${d.stuckMax.toFixed(0)} 閉路${d.cycles}件/${d.cycleVehicles}台 jam環${d.jamRings}件/${d.jamRingCells}セル`
          : ''),
    )
  }
}

const edges: EdgeStat[] = []
const byKind: MapResult['summary']['byKind'] = {}
let totVehKm = 0
let totVehHour = 0
let totDelay = 0
let totCongestedKm = 0
for (const e of net.allEdges) {
  if (!eligible(e.kind) || !edgeInRegion[e.id] || vehSec[e.id] <= 0) continue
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
  if (e.signal < 0 || e.signalGroup < 0 || !edgeInRegion[e.id]) continue
  if (e.signal === 0) groupGreen0.set(e.signalGroup, e.signalGreen ?? 26)
}
const linkedApproaches = net.signalStats?.linkedLinks ?? 0
const greens = [...groupGreen0.values()]

const result: MapResult = {
  meta: {
    counts, seed, hour, focus, warmup, measure,
    area: areaName || undefined,
    region,
    regionLabel,
    focusSpread,
    deadlockInterval: deadlockEnabled ? deadlockInterval : undefined,
    deadlockMargin: deadlockEnabled ? deadlockMargin : undefined,
    deadlockMs: deadlockEnabled ? Math.round(deadlockMs) : undefined,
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
    adaptiveSkippedExitBlocked: signalPriority.adaptiveStats?.skippedExitBlocked ?? 0,
    stuckRescued: sim.stuckRescued + ground.stuckRescued + bicycle.stuckRescued,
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
  deadlock: deadlock?.summary(),
}

console.log(
  `平均速度 ${result.summary.avgSpeedKmh.toFixed(1)}km/h 台km ${totVehKm.toFixed(0)} 台時 ${totVehHour.toFixed(0)} 遅れ ${totDelay.toFixed(1)}台時 渋滞エッジ ${totCongestedKm.toFixed(1)}km`,
)
for (const [kind, k] of Object.entries(byKind)) {
  console.log(`  ${kind}: 平均速度 ${k.avgSpeedKmh.toFixed(1)}km/h 台km ${k.vehKm.toFixed(0)} 遅れ ${k.delayVehHour.toFixed(1)}台時 渋滞 ${k.congestedEdgeKm.toFixed(1)}km`)
}
console.log(
  `信号 ${greens.length}交差点 青(向き0) 平均${result.summary.signals.green0Avg.toFixed(1)}秒 範囲${result.summary.signals.green0Min.toFixed(0)}〜${result.summary.signals.green0Max.toFixed(0)}秒 200m連動のつながり ${linkedApproaches}本${region ? '（全域）' : ''} 渋滞方向優先の延長 ${signalPriority.adaptiveStats?.extensions ?? 0}回 合計${(signalPriority.adaptiveStats?.extendedSec ?? 0).toFixed(0)}秒 出口詰まり見送り ${result.summary.adaptiveSkippedExitBlocked ?? 0}回 詰まり救済 ${result.summary.stuckRescued ?? 0}台`,
)
if (result.deadlock) {
  for (const line of deadlockHeadlineLines(result.deadlock)) console.log(line)
  console.log(`デッドロック解析の所要時間 合計${(deadlockMs / 1000).toFixed(1)}秒（${deadlockInterval}秒間隔サンプリング）`)
}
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
