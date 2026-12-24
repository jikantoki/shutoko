/**
 * クライアント向け道路 CSR の性能・メモリベンチマーク（合成グリッド）。
 *
 * 実データ（network.bin）はこの環境に無いため、格子ネットワークを
 * 小→大へ段階的に作り、以下を実測する:
 * - RoadNetwork 構築時間と常駐（ヒープ＋外部。ArrayBuffer は外部に含まれる）
 * - CSR 詰め替え時間、CSR 常駐（RoadNetwork を捨てた後）
 * - ID 引き・サンプリング・経路探索の速度
 * - sim CSR（compactForSimulation）との総量比較
 * メモリは --expose-gc 付きで実行すると GC 後に測れる（無くても参考値として出る）。
 *
 * 使い方: node --expose-gc tools/bench-r2-csr-network.ts [--large]
 *   既定は格子 80 / 160 / 240（有向エッジ約2.5万 / 10万 / 23万本）。
 *   --large で 400（約64万本）も測る。
 */
import {
  RoadNetwork,
  RoadCsrChunk,
  createSample,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

const gc = (globalThis as { gc?: () => void }).gc
function forceGc(): void {
  gc?.()
  gc?.()
}
interface Mem { heap: number; external: number; arrayBuffers: number; rss: number; total: number }
function mem(): Mem {
  const m = process.memoryUsage()
  return {
    heap: m.heapUsed,
    external: m.external,
    arrayBuffers: m.arrayBuffers,
    rss: m.rss,
    total: m.heapUsed + m.external,
  }
}
const mib = (b: number): string => `${(b / 1048576).toFixed(1)}MiB`
const ms = (v: number): string => `${v.toFixed(1)}ms`

function makeGrid(n: number): NetworkData {
  const spacing = 120
  const edges: EdgeData[] = []
  let id = 0
  const kinds: EdgeData['kind'][] = ['tertiary', 'residential', 'secondary', 'primary']
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      const x = gx * spacing
      const z = gz * spacing
      if (gx < n - 1) {
        const kind = gz % 10 === 0 ? 'primary' : kinds[(gx + gz) % 3]
        edges.push({
          id: id++, from: gz * n + gx, to: gz * n + gx + 1,
          pts: [x, 0, z, x + spacing / 2, 0.5, z + 3, x + spacing, 0, z],
          lanes: kind === 'primary' ? 4 : 2, width: kind === 'primary' ? 14 : 7,
          limit: kind === 'primary' ? 50 : 30, kind,
          link: false, oneway: false, bridge: false, tunnel: false, next: [],
          ...(gz % 10 === 0 ? { name: `東西幹線${gz / 10}`, ref: '国道1号', dest: '都心' } : {}),
        })
      }
      if (gz < n - 1) {
        const kind = gx % 10 === 0 ? 'primary' : kinds[(gx + gz + 1) % 3]
        edges.push({
          id: id++, from: gz * n + gx, to: (gz + 1) * n + gx,
          pts: [x, 0, z, x + 3, 0.5, z + spacing / 2, x, 0, z + spacing],
          lanes: kind === 'primary' ? 4 : 2, width: kind === 'primary' ? 14 : 7,
          limit: kind === 'primary' ? 50 : 30, kind,
          link: false, oneway: false, bridge: false, tunnel: false, next: [],
          ...(gx % 10 === 0 ? { name: `南北幹線${gx / 10}` } : {}),
        })
      }
    }
  }
  const points: NetworkData['points'] = []
  for (let gz = 10; gz < n; gz += 10) {
    for (let gx = 10; gx < n; gx += 10) {
      points.push({ kind: 'traffic_signals', x: gx * spacing, z: gz * spacing })
    }
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points } as NetworkData
}

interface PhaseResult {
  directed: number
  roads: number
  buildMs: number
  netMem: Mem
  csrBuildMs: number
  bothMem: Mem
  csrMem: Mem
  csrBytes: number
  bytesPerEdge: number
  lookupNs: number
  sampleNs: number
  routeMs: number
  routeEdges: number
}

function runPhase(n: number, baseline: Mem): PhaseResult {
  let data: NetworkData | null = makeGrid(n)
  const roads = data.edges.length
  const t0 = performance.now()
  let net: RoadNetwork | null = new RoadNetwork(data)
  const buildMs = performance.now() - t0
  data = null
  forceGc()
  const netMem = mem()
  const directed = net.allEdges.length
  const startId = net.groundEdges[0].id
  const goalId = net.groundEdges[net.groundEdges.length - 1].id

  const t1 = performance.now()
  const chunk = new RoadCsrChunk(net.allEdges)
  const csrBuildMs = performance.now() - t1
  forceGc()
  const bothMem = mem()
  const stats = chunk.stats()

  // ID 引き（疑似乱数で全域から引く）
  let seed = 123456789
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000)
  const LOOKUPS = 200000
  let sink = 0
  const t2 = performance.now()
  for (let i = 0; i < LOOKUPS; i++) {
    const idx = chunk.indexOfId(Math.floor(rnd() * directed))
    sink += idx >= 0 ? chunk.lengthAt(idx) : 0
  }
  const lookupNs = (performance.now() - t2) * 1e6 / LOOKUPS

  const sample = createSample()
  const t3 = performance.now()
  for (let i = 0; i < LOOKUPS; i++) {
    const idx = Math.floor(rnd() * directed)
    chunk.sampleAt(idx, chunk.lengthAt(idx) / 2, 1.75, sample)
    sink += sample.x
  }
  const sampleNs = (performance.now() - t3) * 1e6 / LOOKUPS

  const t4 = performance.now()
  const route = chunk.route(chunk.indexOfId(startId), chunk.indexOfId(goalId), { hour: 12 })
  const routeMs = performance.now() - t4
  if (!route) throw new Error('経路が見つからない')
  if (!Number.isFinite(sink)) throw new Error('sink 異常')

  // RoadNetwork を捨てて CSR だけ常駐させる
  net = null
  forceGc()
  const csrMem = mem()
  void baseline
  return {
    directed, roads, buildMs, netMem, csrBuildMs, bothMem, csrMem,
    csrBytes: stats.totalBytes, bytesPerEdge: stats.bytesPerEdge,
    lookupNs, sampleNs, routeMs, routeEdges: route.edgeIds.length,
  }
}

function runSimCompare(n: number): { simCsrBytes: number; directed: number } {
  const data = makeGrid(n)
  const net = new RoadNetwork(data, { simOnly: true })
  const stats = net.compactForSimulation()
  return { simCsrBytes: stats.csrBytes, directed: stats.edges }
}

const large = process.argv.includes('--large')
const sizes = large ? [80, 160, 240, 400] : [80, 160, 240]
console.log(`node ${process.version} / gc ${gc ? '有効' : '無効（メモリは参考値）'}`)
forceGc()
const baseline = mem()
console.log(`ベースライン: ヒープ ${mib(baseline.heap)} / 外部 ${mib(baseline.external)} / RSS ${mib(baseline.rss)}`)

let last: PhaseResult | null = null
for (const n of sizes) {
  const r = runPhase(n, baseline)
  last = r
  const netTotal = r.netMem.total - baseline.total
  const csrTotal = r.csrMem.total - baseline.total
  const peakTotal = r.bothMem.total - baseline.total
  console.log('')
  console.log(`== 格子 ${n}x${n}: 道路 ${r.roads.toLocaleString()}本 / 有向 ${r.directed.toLocaleString()}本 ==`)
  console.log(`  RoadNetwork 構築: ${ms(r.buildMs)} / 常駐増分 ヒープ ${mib(r.netMem.heap - baseline.heap)} + 外部 ${mib(r.netMem.external - baseline.external)} = ${mib(netTotal)}（${(netTotal / r.directed).toFixed(0)}B/有向エッジ）`)
  console.log(`  CSR 詰め替え: ${ms(r.csrBuildMs)} / CSR 総量（ArrayBuffer＋辞書見積もり） ${mib(r.csrBytes)}（${r.bytesPerEdge.toFixed(1)}B/有向エッジ）`)
  console.log(`  詰め替え直後（両方保持＝ピーク目安）: ${mib(peakTotal)}`)
  console.log(`  RoadNetwork 破棄後（CSRのみ常駐）: ヒープ ${mib(r.csrMem.heap - baseline.heap)} + 外部 ${mib(r.csrMem.external - baseline.external)} = ${mib(csrTotal)}`)
  console.log(`  常駐削減率: ${((1 - csrTotal / netTotal) * 100).toFixed(1)}%（ヒープのみ ${((1 - (r.csrMem.heap - baseline.heap) / (r.netMem.heap - baseline.heap)) * 100).toFixed(1)}%）`)
  console.log(`  ID引き: ${r.lookupNs.toFixed(0)}ns/件 / サンプリング: ${r.sampleNs.toFixed(0)}ns/件 / 経路探索（対角・${r.routeEdges}エッジ）: ${ms(r.routeMs)}`)
  forceGc()
}

// sim CSR との比較（中規模）
{
  const sim = runSimCompare(160)
  forceGc()
  console.log('')
  console.log(`sim CSR（compactForSimulation・表示属性なし・フライウェイト別）: 格子160で ${mib(sim.simCsrBytes)}（${(sim.simCsrBytes / sim.directed).toFixed(1)}B/有向エッジ）`)
}

if (last) {
  const target = 3419739 // 一都三県の有向エッジ数（docs/development.md L1 実測）
  console.log('')
  console.log(`一都三県規模（有向 ${target.toLocaleString()}本）への外挿【推定】: クライアントCSR 約 ${mib(last.bytesPerEdge * target)}`)
  console.log('※ 合成グリッドは折れ線3点/エッジ・信号密度が実データと違うため、実データでは点数比で増減する。')
  console.log('※ 構築ピークは「全域構築→詰め替え」では下がらない。タイル部分構築→チャンク化→破棄の運用でピークもタイル規模になる（docs/r2-muse-csr.md）。')
}
