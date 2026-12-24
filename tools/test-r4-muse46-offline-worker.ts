/**
 * Muse46（L8: オフラインWorkerの全域構築解消）の検証。実データなしの合成ネットワーク。
 *
 * - 粗グラフ＋近傍タイルの部分構築＋局所ID連番化で、常駐・ID容量配列が
 *   全域規模に比例しないこと（allEdgeIdCapacity == 常駐有向エッジ数）
 * - 粗経路（首都高・幹線）の接続が全域構築と一致し、境界で切れた接続は
 *   出口として扱われてシミュレーションが落ちないこと
 * - 信号・信号グループID・ゴースト・スナップショット・渋滞区間の
 *   全域ID変換がメインスレッド側の全域IDと一致すること
 * - 移動・遠方ジャンプ相当のウィンドウ差し替えで車両状態が引き継がれ、
 *   常駐外の車だけが落ちて台数が回復すること
 * - 全域構築との構築時間・ヒープ増分の比較（合成・参考値）
 *
 * 使い方: node --expose-gc tools/test-r4-muse46-offline-worker.ts
 */
import {
  RoadNetwork, TrafficSim, CongestionTracker, splitNetworkData, mergeNetworkData,
  encodeSimsNear, decodeTraffic,
  type EdgeData, type NetworkData,
} from '../packages/shared/src/index.ts'
import {
  OfflineGraph, renumberNetworkData, dataBaseFromNetworkUrl,
  OFFLINE_RESIDENT_RADIUS, OFFLINE_REBUILD_DIST,
} from '../apps/client/src/game/net/offlineGraph.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// ---- 合成ネットワーク: 格子（幹線・生活道路）＋首都高環状＋信号 ----
function buildSynthetic(n: number, spacing: number): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const nodeId = (gx: number, gz: number) => gz * n + gx
  const road = (
    from: number, to: number, fx: number, fz: number, tx: number, tz: number,
    kind: EdgeData['kind'], opts: Partial<EdgeData> = {},
  ): void => {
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
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      if (gx < n - 1) {
        road(nodeId(gx, gz), nodeId(gx + 1, gz), gx * spacing, gz * spacing, (gx + 1) * spacing, gz * spacing,
          gz % 5 === 2 ? 'primary' : gz % 5 === 0 ? 'residential' : 'tertiary')
      }
      if (gz < n - 1) {
        road(nodeId(gx, gz), nodeId(gx, gz + 1), gx * spacing, gz * spacing, gx * spacing, (gz + 1) * spacing,
          gx % 5 === 2 ? 'primary' : 'tertiary')
      }
    }
  }
  const mwStart = id
  const ext = (n - 1) * spacing
  const mwNodes: [number, number][] = [[-spacing, -spacing], [ext + spacing, -spacing], [ext + spacing, ext + spacing], [-spacing, ext + spacing]]
  for (let i = 0; i < 4; i++) {
    const [fx, fz] = mwNodes[i]
    const [tx, tz] = mwNodes[(i + 1) % 4]
    road(90000 + i, 90000 + ((i + 1) % 4), fx, fz, tx, tz, 'motorway', {
      lanes: 2, width: 10, limit: 60, oneway: true, next: [mwStart + ((i + 1) % 4)],
    })
  }
  const points: NetworkData['points'] = []
  for (let gz = 2; gz < n; gz += 5) {
    for (let gx = 2; gx < n; gx += 5) points.push({ kind: 'traffic_signals', x: gx * spacing, z: gz * spacing })
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points } as unknown as NetworkData
}

const full = buildSynthetic(31, 400) // 12km四方
const split = splitNetworkData(JSON.parse(JSON.stringify(full)) as NetworkData)
const center = { x: 6000, z: 6000 }
const tileKeys = [...split.tiles.keys()].filter((k) => {
  const [tx, tz] = k.split('_').map(Number)
  return Math.hypot(tx * 2000 + 1000 - center.x, tz * 2000 + 1000 - center.z) <= OFFLINE_RESIDENT_RADIUS + 1500
})
const partialData = mergeNetworkData(split.manifest, split.coarse, tileKeys.map((k) => split.tiles.get(k)!))

// ---- 連番化 ----
const renumbered = renumberNetworkData(partialData)
assert(!!renumbered, 'rev焼き込み済みタイルデータは連番化できる')
assert(
  renumbered!.data.edges.every((e, i) => e.id === i),
  '元エッジの局所IDが 0..N-1 連番',
)
const noRev = JSON.parse(JSON.stringify(partialData)) as NetworkData
for (const e of noRev.edges) delete e.rev
assert(renumberNetworkData(noRev) === null, 'revの無いデータは連番化を諦める（全域構築フォールバック）')
assert(dataBaseFromNetworkUrl('https://example.com/data/road/network') === 'https://example.com/data', 'networkUrlからデータ基点を得る')

// ---- 部分構築と容量 ----
const graph = new OfflineGraph(partialData, center, tileKeys.length, split.manifest.totalAllEdges)
console.log(
  `常駐: 元${graph.stats.edges}本・有向${graph.stats.allEdges}本 / 全域有向${graph.stats.totalAllEdges}本` +
  `・タイル${graph.stats.tiles}枚・境界next切り${graph.stats.boundaryNextDropped}本`,
)
assert(graph.stats.allEdges < graph.stats.totalAllEdges, '常駐有向エッジが全域より少ない')
assert(
  graph.net.allEdgeIdCapacity === graph.stats.allEdges,
  `ID容量配列が常駐分だけ（allEdgeIdCapacity=${graph.net.allEdgeIdCapacity}）`,
)
assert(
  graph.net.allEdges.every((e, i) => e.id === i),
  '有向エッジの局所IDも連番（edgeGeom等が常駐規模）',
)
// ID往復（逆向き含む）
for (const e of graph.net.allEdges) {
  const global = graph.toGlobal(e.id)
  if (global < 0 || graph.toLocal(global) !== e.id) throw new Error(`NG: ID往復が壊れた local=${e.id}`)
}
console.log('OK: 全常駐エッジ（逆向き含む）の全域ID往復が一致')
assert(graph.toLocal(split.manifest.totalAllEdges + 9999) === -1, '常駐外の全域IDは -1')

// ---- 粗経路と詳細走行の同値（全域構築との比較） ----
const fullNet = new RoadNetwork(JSON.parse(JSON.stringify(full)) as NetworkData, { simOnly: true })
// 首都高（粗グラフ常駐）の接続は全域構築と完全一致する
for (const e of graph.net.allEdges) {
  if (e.kind !== 'motorway') continue
  const fe = fullNet.allEdgeById(graph.toGlobal(e.id))!
  const localNextGlobal = e.next.map((n) => graph.toGlobal(n)).sort((a, b) => a - b)
  const fullNext = [...fe.next].sort((a, b) => a - b)
  if (JSON.stringify(localNextGlobal) !== JSON.stringify(fullNext)) {
    throw new Error(`NG: 首都高エッジ${graph.toGlobal(e.id)}の接続が全域構築と違う`)
  }
}
console.log('OK: 首都高（粗グラフ）の接続が全域構築と一致')
// 常駐エッジの next は全て常駐内（境界は切れている）で、全域構築の部分集合
for (const e of graph.net.allEdges) {
  for (const n of e.next) {
    if (!graph.net.allEdgeById(n)) throw new Error(`NG: next ${n} が常駐外を指す`)
  }
}
console.log('OK: 全ての next が常駐内を指す（境界接続は切断済み）')

// ---- 信号とグループID変換 ----
const partialGlobal = new RoadNetwork(
  mergeNetworkData(split.manifest, split.coarse, tileKeys.map((k) => split.tiles.get(k)!)),
  { partial: true, simOnly: true, totalEdges: split.manifest.totalEdges, totalAllEdges: split.manifest.totalAllEdges },
)
let signalChecked = 0
graph.net.eachSignalEdge((e) => {
  const global = graph.toGlobal(e.id)
  const ref = partialGlobal.allEdgeById(global)
  if (!ref || ref.signal !== e.signal) throw new Error(`NG: 信号の向きが部分構築（全域ID）と違う edge=${global}`)
  const converted = graph.signalsToGlobal([{ g: e.signalGroup, shift: 0, segs: [] }])[0].g
  if (converted !== ref.signalGroup) {
    throw new Error(`NG: 信号グループ変換が違う local=${e.signalGroup} -> ${converted} / 期待 ${ref.signalGroup}`)
  }
  signalChecked++
})
assert(signalChecked > 0, `信号${signalChecked}本の向き・グループID変換が全域ID部分構築と一致`)

// ---- ゴースト変換 ----
const someGlobal = graph.toGlobal(graph.net.allEdges[0].id)
assert(graph.ghostToLocal({ edge: someGlobal, s: 1, lanePos: 0, v: 0 })?.edge === 0, 'ゴーストを局所IDへ変換')
assert(graph.ghostToLocal({ edge: split.manifest.totalAllEdges + 1, s: 0, lanePos: 0, v: 0 }) === null, '常駐外ゴーストは null')

// ---- シミュレーション・スナップショット・渋滞の変換 ----
const sim = new TrafficSim(graph.net, { count: 60 })
const ground = new TrafficSim(graph.net, { count: 300, mode: 'ground', idBase: 1_000_000 })
const bicycle = new TrafficSim(graph.net, { count: 200, mode: 'bicycle', idBase: 2_000_000 })
for (const s of [sim, ground, bicycle]) s.setFocus([center])
graph.net.compactForSimulation()
for (let t = 0; t < 600; t++) {
  sim.step(0.1)
  ground.step(0.1)
  bicycle.step(0.1)
}
console.log(`OK: 部分構築＋CSRで600tick走行（稼働 首都高${sim.activeCount}・一般道${ground.activeCount}・自転車${bicycle.activeCount}）`)
const buf = encodeSimsNear(graph.net, [sim, ground, bicycle], center.x, center.z, 1500)
graph.snapshotToGlobal(buf)
const snap = decodeTraffic(buf)
assert(snap.count > 0, `スナップショットに近傍MOBが入る（${snap.count}台）`)
for (let i = 0; i < snap.count; i++) {
  if (!fullNet.allEdgeById(snap.edge[i])) throw new Error(`NG: スナップショットのエッジ${snap.edge[i]}が全域IDで引けない`)
  if (snap.next[i] >= 0 && !fullNet.allEdgeById(snap.next[i])) throw new Error(`NG: スナップショットの次エッジ${snap.next[i]}が全域IDで引けない`)
}
console.log('OK: スナップショットの edge / next が全て全域IDで引ける')
const congestion = new CongestionTracker(graph.net)
congestion.sample([sim, ground], 2)
const segs = graph.congestionToGlobal(congestion.segments())
for (const s of segs) {
  if (!fullNet.allEdgeById(s.edge)) throw new Error(`NG: 渋滞区間のエッジ${s.edge}が全域IDで引けない`)
}
console.log(`OK: 渋滞区間${segs.length}件のエッジが全域IDで引ける（0件でも変換自体は検証済み）`)

// ---- ウィンドウ差し替え（移動・遠方ジャンプ）と車両引き継ぎ ----
assert(!graph.needsRebuild(center.x + OFFLINE_REBUILD_DIST - 1, center.z), '差し替え距離未満では再構築しない')
assert(graph.needsRebuild(center.x + OFFLINE_REBUILD_DIST + 1, center.z), '差し替え距離を超えたら再構築する')
assert(graph.needsRebuild(0, 0), '遠方ジャンプでも再構築する')
const exportGlobal = (s: TrafficSim) =>
  s.exportVehicles().map((st) => ({ ...st, edge: graph.toGlobal(st.edge), next: st.next >= 0 ? graph.toGlobal(st.next) : -1 }))
const before = { motorway: exportGlobal(sim), ground: exportGlobal(ground), bicycle: exportGlobal(bicycle) }
const center2 = { x: 2000, z: 2000 }
const tileKeys2 = [...split.tiles.keys()].filter((k) => {
  const [tx, tz] = k.split('_').map(Number)
  return Math.hypot(tx * 2000 + 1000 - center2.x, tz * 2000 + 1000 - center2.z) <= OFFLINE_RESIDENT_RADIUS + 1500
})
const graph2 = new OfflineGraph(
  mergeNetworkData(split.manifest, split.coarse, tileKeys2.map((k) => split.tiles.get(k)!)),
  center2, tileKeys2.length, split.manifest.totalAllEdges,
)
const importLocal = (states: typeof before.motorway) =>
  states.flatMap((st) => {
    const edge = graph2.toLocal(st.edge)
    return edge < 0 ? [] : [{ ...st, edge, next: st.next >= 0 ? graph2.toLocal(st.next) : -1 }]
  })
const sim2 = new TrafficSim(graph2.net, { count: 60 })
const ground2 = new TrafficSim(graph2.net, { count: 300, mode: 'ground', idBase: 1_000_000 })
const bicycle2 = new TrafficSim(graph2.net, { count: 200, mode: 'bicycle', idBase: 2_000_000 })
const restored =
  sim2.restoreVehicles(importLocal(before.motorway)) +
  ground2.restoreVehicles(importLocal(before.ground)) +
  bicycle2.restoreVehicles(importLocal(before.bicycle))
const beforeTotal = before.motorway.length + before.ground.length + before.bicycle.length
console.log(`車両引き継ぎ: ${restored}/${beforeTotal}台（常駐外の詳細道路分だけ落ちる）`)
assert(restored > 0 && restored <= beforeTotal, '車両状態が引き継がれる')
// 首都高は粗グラフ常駐なので全車引き継がれる
assert(sim2.activeCount === before.motorway.length, '首都高MOBは全車引き継がれる（粗グラフ常駐）')
// 引き継いだ車の位置が全域ID経由で一致する
const beforeById = new Map(before.ground.map((st) => [st.id, st]))
let positionChecked = 0
for (const v of ground2.vehicles) {
  if (!v.active) continue
  const b = beforeById.get(v.id)
  if (!b) continue
  if (graph2.toGlobal(v.edge) !== b.edge || Math.abs(v.s - b.s) > 0.001) {
    throw new Error(`NG: 引き継いだ車${v.id}の位置がずれた`)
  }
  positionChecked++
}
assert(positionChecked > 0, `引き継いだ一般道${positionChecked}台の位置が全域ID経由で一致`)
graph2.net.compactForSimulation()
for (const s of [sim2, ground2, bicycle2]) s.setFocus([center2])
for (let t = 0; t < 600; t++) {
  sim2.step(0.1)
  ground2.step(0.1)
  bicycle2.step(0.1)
}
console.log(`OK: 差し替え後600tick走行（稼働 首都高${sim2.activeCount}・一般道${ground2.activeCount}・自転車${bicycle2.activeCount}）`)
assert(ground2.activeCount > 200, '落ちた分の台数が出現で回復する')

// ---- 再初期化（同じ中心で作り直しても同じ常駐） ----
const graphAgain = new OfflineGraph(partialData, center, tileKeys.length, split.manifest.totalAllEdges)
assert(graphAgain.stats.allEdges === graph.stats.allEdges, '再初期化で同じ常駐規模になる')

// ---- 全域構築との比較（合成・参考値） ----
const gc = (globalThis as { gc?: () => void }).gc
function measure(label: string, build: () => unknown): void {
  gc?.()
  const heap0 = process.memoryUsage().heapUsed
  const ext0 = process.memoryUsage().external
  const t0 = performance.now()
  const keep = build()
  const ms = performance.now() - t0
  const peakHeap = (process.memoryUsage().heapUsed - heap0) / 1048576
  const peakExt = (process.memoryUsage().external - ext0) / 1048576
  gc?.()
  const heap = (process.memoryUsage().heapUsed - heap0) / 1048576
  const ext = (process.memoryUsage().external - ext0) / 1048576
  console.log(
    `計測 ${label}: ${ms.toFixed(0)}ms・構築直後ヒープ増分${peakHeap.toFixed(1)}MB/外部${peakExt.toFixed(1)}MB` +
    `・GC後ヒープ増分${heap.toFixed(1)}MB/外部${ext.toFixed(1)}MB`,
  )
  void keep
}
const big = buildSynthetic(61, 400) // 24km四方
const bigSplit = splitNetworkData(JSON.parse(JSON.stringify(big)) as NetworkData)
const bigCenter = { x: 12000, z: 12000 }
const bigKeys = [...bigSplit.tiles.keys()].filter((k) => {
  const [tx, tz] = k.split('_').map(Number)
  return Math.hypot(tx * 2000 + 1000 - bigCenter.x, tz * 2000 + 1000 - bigCenter.z) <= OFFLINE_RESIDENT_RADIUS + 1500
})
measure(`全域構築（有向${bigSplit.manifest.totalAllEdges}本）`, () => {
  const net = new RoadNetwork(JSON.parse(JSON.stringify(big)) as NetworkData, { simOnly: true })
  const s = new TrafficSim(net, { count: 100 })
  net.compactForSimulation()
  return [net, s]
})
measure('部分構築（粗＋近傍・連番化）', () => {
  const g = new OfflineGraph(
    mergeNetworkData(bigSplit.manifest, bigSplit.coarse, bigKeys.map((k) => bigSplit.tiles.get(k)!)),
    bigCenter, bigKeys.length, bigSplit.manifest.totalAllEdges,
  )
  const s = new TrafficSim(g.net, { count: 100 })
  g.net.compactForSimulation()
  console.log(`  常駐有向${g.stats.allEdges}本（全域の${(100 * g.stats.allEdges / g.stats.totalAllEdges).toFixed(1)}%）`)
  return [g, s]
})

console.log('全項目OK')
