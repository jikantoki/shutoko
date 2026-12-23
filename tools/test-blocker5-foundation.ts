/**
 * ブロッカー5対応の基盤（/view粗グラフ化・データ取得先抽象化・
 * オフラインWorkerタイル化の前提改修）の検証。実データなしの合成ネットワーク。
 *
 * - /view: 全域エッジ数しきい値と明示指定（?viewMap=）の判定
 * - データパックmanifest: 検証（正常・版違い・危険なパス）と合計サイズ
 * - 部分構築（粗グラフ＋近傍タイル）＋ compactForSimulation:
 *   CSR添字と全域IDがずれても、ID引き・つながり・折れ線が壊れず、
 *   TrafficSim が境界で落ちずに回り続けること
 *
 * 使い方: node tools/test-blocker5-foundation.ts
 */
import {
  RoadNetwork,
  TrafficSim,
  splitNetworkData,
  mergeNetworkData,
  type EdgeData,
  type NetworkData,
  type NetworkTilesManifest,
} from '../packages/shared/src/index.ts'
import {
  shouldUseCoarseForView,
  VIEW_COARSE_EDGE_THRESHOLD,
} from '../apps/client/src/game/networkTilesClient.ts'
import {
  parseDataPackManifest,
  dataPackTotalBytes,
  dataUrl,
} from '../apps/client/src/game/dataSource.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// ---- /view 粗グラフ判定 ----
const manifestOf = (totalEdges: number): NetworkTilesManifest =>
  ({ version: 1, totalEdges }) as NetworkTilesManifest
assert(!shouldUseCoarseForView(null), 'manifestが無ければ従来方式（全域構築）')
assert(!shouldUseCoarseForView(manifestOf(464_310)), '23区級（464,310本）は従来方式で生活道路を保つ')
assert(shouldUseCoarseForView(manifestOf(943_742)), '東京都内全域級（943,742本）は粗グラフのみ')
assert(
  !shouldUseCoarseForView(manifestOf(VIEW_COARSE_EDGE_THRESHOLD)),
  'しきい値ちょうどは従来方式',
)
assert(shouldUseCoarseForView(manifestOf(464_310), 'coarse'), '?viewMap=coarse は明示で粗グラフ')
assert(!shouldUseCoarseForView(manifestOf(943_742), 'full'), '?viewMap=full は明示で全域構築')
assert(!shouldUseCoarseForView(null, 'coarse'), 'manifestが無ければ明示指定でも従来方式')

// ---- データパックmanifest ----
const pack = parseDataPackManifest({
  version: 1,
  packVersion: '2026-12-23',
  files: [
    { path: 'road/tiles/coarse.bin', bytes: 100, sha256: 'abc' },
    { path: 'terrain/heightmap.bin', bytes: 250 },
  ],
})
assert(!!pack && pack.files.length === 2, '正常なpack manifestを受け付ける')
assert(!!pack && dataPackTotalBytes(pack) === 350, '合計バイト数を数える')
assert(parseDataPackManifest(null) === null, 'nullは弾く')
assert(parseDataPackManifest({ version: 2, packVersion: 'x', files: [] }) === null, '版違いは弾く')
assert(
  parseDataPackManifest({ version: 1, packVersion: 'x', files: [{ path: '../secret', bytes: 1 }] }) === null,
  '親参照パスは弾く',
)
assert(
  parseDataPackManifest({ version: 1, packVersion: 'x', files: [{ path: '/etc/passwd', bytes: 1 }] }) === null,
  '絶対パスは弾く',
)
assert(
  parseDataPackManifest({ version: 1, packVersion: 'x', files: [{ path: 'a.bin', bytes: -1 }] }) === null,
  '負のサイズは弾く',
)
assert(dataUrl('/road/network.bin', 'https://example.com/data') === 'https://example.com/data/road/network.bin',
  'dataUrl が基点と相対パスをつなぐ')

// ---- 合成ネットワーク（6×6格子＋首都高環状） ----
const edges: EdgeData[] = []
let id = 0
const nodeId = (gx: number, gz: number) => gz * 6 + gx
function road(
  from: number, to: number, fx: number, fz: number, tx: number, tz: number,
  kind: EdgeData['kind'], opts: Partial<EdgeData> = {},
): void {
  edges.push({
    id: id++, from, to,
    pts: [fx, 0, fz, (fx + tx) / 2, 0, (fz + tz) / 2, tx, 0, tz],
    lanes: kind === 'primary' ? 4 : 2,
    width: kind === 'primary' ? 14 : 7,
    limit: kind === 'primary' ? 50 : 30,
    kind, link: false, oneway: false, bridge: false, tunnel: false, next: [],
    ...opts,
  })
}
for (let gz = 0; gz < 6; gz++) {
  for (let gx = 0; gx < 6; gx++) {
    if (gx < 5) {
      road(nodeId(gx, gz), nodeId(gx + 1, gz), gx * 400, gz * 400, (gx + 1) * 400, gz * 400,
        gz === 2 ? 'primary' : gz === 0 ? 'residential' : 'tertiary')
    }
    if (gz < 5) {
      road(nodeId(gx, gz), nodeId(gx, gz + 1), gx * 400, gz * 400, gx * 400, (gz + 1) * 400,
        gx === 2 ? 'primary' : 'tertiary')
    }
  }
}
const mwStart = id
const mwNodes: [number, number][] = [[-400, -400], [2400, -400], [2400, 2400], [-400, 2400]]
for (let i = 0; i < 4; i++) {
  const [fx, fz] = mwNodes[i]
  const [tx, tz] = mwNodes[(i + 1) % 4]
  road(100 + i, 100 + ((i + 1) % 4), fx, fz, tx, tz, 'motorway', {
    lanes: 2, width: 10, limit: 60, oneway: true,
    next: [mwStart + ((i + 1) % 4)],
  })
}
const full = {
  version: 1,
  origin: { lat: 35.68, lon: 139.76 },
  edges,
  points: [{ kind: 'traffic_signals', x: 800, z: 800 }],
} as unknown as NetworkData

// 粗グラフ＋原点付近の1タイルだけを常駐させる部分構築
const split = splitNetworkData(JSON.parse(JSON.stringify(full)) as NetworkData)
const nearTile = split.tiles.get('0_0')
assert(!!nearTile, '原点タイルが分割で生まれる')
const partialData = mergeNetworkData(split.manifest, split.coarse, nearTile ? [nearTile] : [])
assert(
  partialData.edges.length < full.edges.length,
  `部分構築は全域より少ない（${partialData.edges.length}/${full.edges.length}本）`,
)
const net = new RoadNetwork(partialData, {
  partial: true,
  simOnly: true,
  totalEdges: split.manifest.totalEdges,
  totalAllEdges: split.manifest.totalAllEdges,
})
assert(net.partial, '部分構築フラグが立つ')
assert(
  net.allEdges.some((e, i) => e.id !== i),
  '常駐分の添字と全域IDがずれている（この前提で検証する）',
)

// 詰め替え前後で、ID引きしたエッジの中身が一致すること
const before = new Map(
  net.allEdges.map((e) => [e.id, {
    length: e.length, next: [...e.next], xs: [...e.xs], signal: e.signal,
  }]),
)
const sim = new TrafficSim(net, { count: 40 })
const ground = new TrafficSim(net, { count: 200, mode: 'ground', idBase: 1_000_000 })
sim.setFocus([{ x: 800, z: 800 }])
ground.setFocus([{ x: 800, z: 800 }])
const stats = net.compactForSimulation()
sim.refreshEdgeRefs()
ground.refreshEdgeRefs()
assert(stats.edges === net.allEdges.length, `CSR詰め替え完了（${stats.edges}本）`)
for (const [edgeId, b] of before) {
  const e = net.allEdgeById(edgeId)
  if (!e || e.id !== edgeId || e.length !== b.length || e.signal !== b.signal ||
      e.next.length !== b.next.length || e.next.some((v, i) => v !== b.next[i]) ||
      e.xs.some((v, i) => v !== b.xs[i])) {
    throw new Error(`NG: 詰め替え後にエッジ${edgeId} がID引きで一致しない`)
  }
}
console.log('OK: 詰め替え後も全常駐エッジが全域ID引きで一致する')
assert(net.allEdgeById(split.manifest.totalAllEdges + 1000) === undefined,
  '常駐外IDは undefined（境界判定に使える）')
assert(
  net.edges.every((e) => net.allEdgeById(e.id) === e),
  'edges と allEdges で同一インスタンスを共有する',
)

// 部分構築＋詰め替えのままシミュレーションを回す（境界で落ちない・車が動く）
for (let t = 0; t < 600; t++) {
  sim.step(0.1)
  ground.step(0.1)
}
const demand = ground.signalQueueDemand()
assert(demand instanceof Map, '信号需要の集計が部分構築でも動く')
console.log('OK: 部分構築＋CSR詰め替えで TrafficSim が600tick回った')

console.log('全項目OK')
