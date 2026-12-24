/**
 * クライアント向け道路 CSR（packages/shared/src/csr/）の互換性検証。
 *
 * 通常構築した RoadNetwork と CSR 詰め替え後で、全エッジの属性・next/prev・
 * 車線・信号・規制・折れ線・sample・経路探索が一致すること、チャンクの
 * 追加／破棄・オーバーレイ・墓標・長距離移動／連続ジャンプの常駐管理、
 * 空間格子、既存交通シミュレーション（compactForSimulation 経路）が
 * 従来どおり動くことを合成データで確認する。
 *
 * 使い方: node tools/test-r2-csr-network.ts
 */
import {
  RoadNetwork,
  RoadCsrChunk,
  ChunkedRoadCsr,
  Edge,
  TrafficSim,
  createSample,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

let checks = 0
function assert(cond: boolean, msg: string): void {
  checks++
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
function assertSilent(cond: boolean, msg: string): void {
  checks++
  if (!cond) throw new Error(`NG: ${msg}`)
}

// ---- 合成ネットワーク（格子＋首都高環状＋信号・一時停止・方向規制・規制類） ----
function makeData(n = 12, spacing = 200, offsetX = 0, offsetZ = 0): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const nodeId = (gx: number, gz: number) => gz * n + gx
  const road = (
    from: number, to: number, fx: number, fz: number, tx: number, tz: number,
    kind: EdgeData['kind'], opts: Partial<EdgeData> = {},
  ): void => {
    const mx = (fx + tx) / 2 + (tz - fz) * 0.02
    const mz = (fz + tz) / 2 + (fx - tx) * 0.02
    edges.push({
      id: id++, from, to,
      pts: [fx + offsetX, 1.5, fz + offsetZ, mx + offsetX, 2.25, mz + offsetZ, tx + offsetX, 1.5, tz + offsetZ],
      lanes: kind === 'primary' ? 4 : kind === 'motorway' ? 2 : 2,
      width: kind === 'primary' ? 14.5 : kind === 'motorway' ? 10.25 : 7,
      limit: kind === 'primary' ? 50 : kind === 'motorway' ? 60 : 30,
      kind, link: false, oneway: false, bridge: id % 17 === 0, tunnel: id % 23 === 0, next: [],
      ...opts,
    })
  }
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      const x = gx * spacing
      const z = gz * spacing
      if (gx < n - 1) {
        road(nodeId(gx, gz), nodeId(gx + 1, gz), x, z, x + spacing, z,
          gz === 5 ? 'primary' : gz === 0 ? 'residential' : 'tertiary',
          gz === 5
            ? { name: '幹線通り', ref: '国道1号', dest: '都心方面', np: 1, npt: [800, 2000], bus: 2, bust: [700, 900], ls: 1, nu: 1 }
            : gz === 3 ? { name: '東西通り' } : {})
      }
      if (gz < n - 1) {
        road(nodeId(gx, gz), nodeId(gx, gz + 1), x, z, x, z + spacing,
          gx === 5 ? 'primary' : 'tertiary',
          gx === 5 ? { name: '南北通り', ref: '都道2号' } : {})
      }
    }
  }
  const mwStart = id
  const mw: [number, number][] = [[-200, -200], [n * spacing, -200], [n * spacing, n * spacing], [-200, n * spacing]]
  for (let i = 0; i < 4; i++) {
    const [fx, fz] = mw[i]
    const [tx, tz] = mw[(i + 1) % 4]
    road(10000 + i, 10000 + ((i + 1) % 4), fx, fz, tx, tz, 'motorway', {
      oneway: true, name: '環状線', ref: 'C1', next: [mwStart + ((i + 1) % 4)],
    })
  }
  const points: NetworkData['points'] = []
  for (const gx of [3, 5, 8]) {
    for (const gz of [3, 5, 8]) {
      points.push({ kind: 'traffic_signals', x: gx * spacing + offsetX, z: gz * spacing + offsetZ, name: `交差点${gx}-${gz}` })
    }
  }
  points.push({ kind: 'stop', x: 2 * spacing + offsetX, z: 4 * spacing + offsetZ })
  return {
    version: 1,
    origin: { lat: 35.68, lon: 139.76 },
    edges,
    points,
    turns: [{ x: 5 * spacing + offsetX, z: 5 * spacing + offsetZ, ax: 4.5 * spacing + offsetX, az: 5 * spacing + offsetZ, allow: [[6 * spacing + offsetX, 5 * spacing + offsetZ], [5 * spacing + offsetX, 4 * spacing + offsetZ]] }],
  } as NetworkData
}
const cloneData = (d: NetworkData): NetworkData => JSON.parse(JSON.stringify(d)) as NetworkData

const data = makeData()
const net = new RoadNetwork(cloneData(data))
// テーパーは構築後に付く属性。CSR が保持できるか確認するため手で付ける
const mwEdge = net.edges.find((e) => e.kind === 'motorway')!
mwEdge.taperStart = { side: -1, amount: 1.75 }
mwEdge.taperEnd = { side: 1, amount: 3.5 }

// ---- 単一チャンク: 全エッジ一致 ----
const chunk = new RoadCsrChunk(net.allEdges)
assert(chunk.edgeCount === net.allEdges.length, `エッジ数が一致（${chunk.edgeCount}本）`)
const sampleA = createSample()
const sampleB = createSample()
let maxSampleErr = 0
for (let i = 0; i < net.allEdges.length; i++) {
  const a = net.allEdges[i]
  const b = chunk.materializeView(i)
  assertSilent(
    a.id === b.id && a.from === b.from && a.to === b.to && a.lanes === b.lanes &&
    a.width === b.width && a.limit === b.limit && a.kind === b.kind &&
    a.link === b.link && a.oneway === b.oneway && a.bridge === b.bridge && a.tunnel === b.tunnel &&
    a.name === b.name && a.ref === b.ref && a.dest === b.dest &&
    a.sim === b.sim && a.reverseOf === b.reverseOf && a.reverseId === b.reverseId &&
    a.signal === b.signal && a.signalOffset === b.signalOffset && a.signalGreen === b.signalGreen &&
    a.signalStart === b.signalStart && a.signalGroup === b.signalGroup &&
    a.innerSignal === b.innerSignal && a.stopSign === b.stopSign &&
    a.noParking === b.noParking && a.busLane === b.busLane && a.noUturn === b.noUturn &&
    a.limitSrc === b.limitSrc && a.simLanes === b.simLanes && a.pointCount === b.pointCount &&
    a.length === b.length &&
    // 外接円は sim CSR と同じく Float32 保持（カリング用途。座標そのものは厳密一致を別途確認）
    Math.abs(a.cx - b.cx) < 0.01 && Math.abs(a.cz - b.cz) < 0.01 && Math.abs(a.radius - b.radius) < 0.01,
    `エッジ${a.id} のスカラー属性が一致`,
  )
  assertSilent(
    JSON.stringify(a.noParkingTime ?? null) === JSON.stringify(b.noParkingTime ?? null) &&
    JSON.stringify(a.busTime ?? null) === JSON.stringify(b.busTime ?? null) &&
    JSON.stringify(a.taperStart) === JSON.stringify(b.taperStart) &&
    JSON.stringify(a.taperEnd) === JSON.stringify(b.taperEnd),
    `エッジ${a.id} の規制時間帯・テーパーが一致`,
  )
  assertSilent(
    a.next.length === b.next.length && a.next.every((v, k) => v === b.next[k]) &&
    a.prev.length === b.prev.length && a.prev.every((v, k) => v === b.prev[k]),
    `エッジ${a.id} の next/prev が一致`,
  )
  assertSilent(
    a.xs.every((v, k) => v === b.xs[k]) && a.ys.every((v, k) => v === b.ys[k]) &&
    a.zs.every((v, k) => v === b.zs[k]) && a.cum.every((v, k) => v === b.cum[k]),
    `エッジ${a.id} の折れ線座標・累積距離が厳密一致`,
  )
  assertSilent(
    JSON.stringify(a.turnBans) === JSON.stringify(b.turnBans),
    `エッジ${a.id} の方向規制が一致`,
  )
  for (const to of a.next) {
    for (const hour of [0, 7.5, 8, 12, 20, 23.5]) {
      assertSilent(a.banned(to, hour) === b.banned(to, hour), `エッジ${a.id}→${to} の規制判定が一致（${hour}時）`)
    }
  }
  for (const s of [0, a.length * 0.3, a.length * 0.7, a.length]) {
    assertSilent(a.segmentAt(s) === b.segmentAt(s), `エッジ${a.id} の segmentAt が一致`)
    net.sample(a, s, 1.5, sampleA)
    chunk.sampleAt(i, s, 1.5, sampleB)
    maxSampleErr = Math.max(maxSampleErr,
      Math.abs(sampleA.x - sampleB.x), Math.abs(sampleA.y - sampleB.y), Math.abs(sampleA.z - sampleB.z),
      Math.abs(sampleA.dx - sampleB.dx), Math.abs(sampleA.dz - sampleB.dz), Math.abs(sampleA.grade - sampleB.grade))
    assertSilent(
      RoadNetwork.laneOffset(a, 0.5) === chunk.laneOffsetAt(i, 0.5),
      `エッジ${a.id} の車線オフセットが一致`,
    )
  }
}
console.log(`OK: 全${net.allEdges.length}エッジの属性・next/prev・車線・信号・規制・折れ線が一致`)
assert(maxSampleErr === 0, `サンプリング座標誤差が 0（最大 ${maxSampleErr}）`)
const stats = chunk.stats()
console.log(
  `CSR: ${stats.edges}本・${stats.points}点・ArrayBuffer ${(stats.arrayBufferBytes / 1024).toFixed(1)}KiB` +
  `・辞書見積もり ${(stats.dictHeapEstimateBytes / 1024).toFixed(1)}KiB・${stats.bytesPerEdge.toFixed(1)}B/エッジ` +
  `・信号行${stats.signalRows}・疎行${stats.extrasRows}・規制行${stats.banRows}・辞書${stats.dictStrings}語`,
)
assert(stats.widthExact && stats.denseIds, 'width は mm 厳密保持、ID は連番で配列なし')
assert(
  Object.values(stats.breakdown).reduce((a, b) => a + b, 0) === stats.arrayBufferBytes,
  'メモリ内訳の合計が ArrayBuffer 総量と一致（総メモリの見落としなし）',
)

// ---- カーソル再利用と個別ビュー ----
assert(chunk.viewAt(3) === chunk.viewAt(4), 'viewAt は再利用カーソル（アロケーションなし）')
assert(chunk.materializeView(3) !== chunk.materializeView(3), 'materializeView は保持できる個別ビュー')
assert(chunk.viewById(net.allEdges[10].id)?.id === net.allEdges[10].id, 'viewById で引ける')
assert(chunk.viewById(999999) === undefined && chunk.indexOfId(-1) === -1, '常駐外IDは undefined / -1')

// ---- 疎なID・順序の崩れたID ----
const sparseEdges = net.allEdges.filter((e) => e.id % 3 === 0)
const sparseChunk = new RoadCsrChunk(sparseEdges)
assert(
  sparseEdges.every((e) => sparseChunk.viewById(e.id)?.id === e.id) &&
  sparseChunk.viewById(sparseEdges[0].id + 1) === undefined,
  `疎な全域ID（${sparseEdges.length}本）を二分探索で引ける`,
)
const shuffled = [...sparseEdges].reverse()
const shuffledChunk = new RoadCsrChunk(shuffled)
assert(
  shuffled.every((e) => shuffledChunk.viewById(e.id)?.id === e.id),
  'ID順でないチャンクも検索用索引で引ける',
)

// ---- 大きな座標（Float32 のまま厳密一致するか） ----
const farNet = new RoadNetwork(cloneData(makeData(6, 200, 60000, -45000)))
const farChunk = new RoadCsrChunk(farNet.allEdges)
let farErr = 0
for (let i = 0; i < farNet.allEdges.length; i++) {
  const a = farNet.allEdges[i]
  farNet.sample(a, a.length / 2, 0, sampleA)
  farChunk.sampleAt(i, a.length / 2, 0, sampleB)
  farErr = Math.max(farErr, Math.abs(sampleA.x - sampleB.x), Math.abs(sampleA.z - sampleB.z))
}
assert(farErr === 0, `原点から約75km先でもサンプリング誤差 0（元の Float32 をそのまま保持）`)

// ---- 経路探索の一致（参照 Dijkstra vs チャンク vs チャンク管理） ----
function referenceRoute(startId: number, goalId: number, hour: number): { ids: number[]; cost: number } | null {
  const dist = new Map<number, number>()
  const prev = new Map<number, number>()
  const done = new Set<number>()
  const costOf = (e: Edge) => e.length / Math.max(1, e.limit) * 3.6
  dist.set(startId, costOf(net.allEdgeById(startId)!))
  for (;;) {
    let cur = -1
    let best = Infinity
    for (const [id, d] of dist) {
      if (!done.has(id) && (d < best || (d === best && id < cur))) { best = d; cur = id }
    }
    if (cur < 0) break
    done.add(cur)
    if (cur === goalId) break
    const e = net.allEdgeById(cur)!
    for (const nid of e.next) {
      if (e.banned(nid, hour)) continue
      const ne = net.allEdgeById(nid)
      if (!ne) continue
      const nd = best + costOf(ne)
      if (nd < (dist.get(nid) ?? Infinity)) {
        dist.set(nid, nd)
        prev.set(nid, cur)
      }
    }
  }
  if (!done.has(goalId)) return null
  const ids: number[] = []
  for (let cur = goalId; ; cur = prev.get(cur)!) {
    ids.push(cur)
    if (cur === startId) break
  }
  return { ids: ids.reverse(), cost: dist.get(goalId)! }
}
const startEdge = net.groundEdges.find((e) => e.from === 0)!
const goalEdge = net.groundEdges.find((e) => e.to === 11 * 12 + 11)!
for (const hour of [8, 23]) {
  const ref = referenceRoute(startEdge.id, goalEdge.id, hour)!
  const csr = chunk.route(chunk.indexOfId(startEdge.id), chunk.indexOfId(goalEdge.id), { hour })!
  assert(
    JSON.stringify(ref.ids) === JSON.stringify(csr.edgeIds) && ref.cost === csr.cost,
    `経路探索が参照実装と一致（${hour}時・${ref.ids.length}エッジ・費用${ref.cost.toFixed(2)}秒）`,
  )
}
const chunked = net.toChunkedCsr(37)
assert(chunked.stats().chunks > 10, `toChunkedCsr で分割される（${chunked.stats().chunks}チャンク）`)
{
  const ref = referenceRoute(startEdge.id, goalEdge.id, 12)!
  const got = chunked.route(startEdge.id, goalEdge.id, { hour: 12 })!
  assert(
    JSON.stringify(ref.ids) === JSON.stringify(got.edgeIds) && ref.cost === got.cost,
    'チャンク分割をまたいだ経路探索も一致',
  )
  assert(chunked.sampleById(startEdge.id, 10, 0, sampleB) !== undefined, 'sampleById が引ける')
  assert(chunked.route(startEdge.id, 999999) === null, '常駐外への経路は null')
}

// ---- 空間格子 ----
{
  const gridInfo = chunk.buildGrid(500)
  const brute: number[] = []
  for (let i = 0; i < chunk.edgeCount; i++) {
    const dx = chunk.cxAt(i) - 1000
    const dz = chunk.czAt(i) - 1000
    const rr = 700 + chunk.radiusAt(i)
    if (dx * dx + dz * dz <= rr * rr) brute.push(i)
  }
  const viaGrid: number[] = []
  chunk.queryRadius(1000, 1000, 700, (i) => viaGrid.push(i))
  assert(
    JSON.stringify([...viaGrid].sort((a, b) => a - b)) === JSON.stringify(brute),
    `空間格子の半径検索が総当たりと一致（${brute.length}本・格子${gridInfo.cells}セル/${gridInfo.entries}件）`,
  )
  chunk.disposeGrid()
  assert(!chunk.hasGrid, '格子を破棄できる')
}

// ---- 信号の書き戻し ----
{
  const sigIdx = net.allEdges.findIndex((e) => e.signal >= 0)
  const view = chunk.materializeView(sigIdx)
  const before = view.signalGreen
  view.signalGreen = before + 2
  assert(chunk.signalGreenAt(sigIdx) === before + 2, '信号位相をビュー経由で書き戻せる')
  view.signalGreen = before
  const noSigIdx = net.allEdges.findIndex((e) => e.signal < 0 && e.signalGroup < 0 && e.signalOffset === 0)
  let threw = false
  try {
    chunk.materializeView(noSigIdx).signal = 0
  } catch {
    threw = true
  }
  assert(threw, '信号行の無いエッジへの信号書き込みは例外（黙って壊れない）')
}

// ---- チャンク管理: 粗＋詳細の重複、破棄、オーバーレイ、墓標 ----
{
  const store = new ChunkedRoadCsr()
  store.addEdgesChunk('coarse', net.allEdges.filter((e) => e.kind === 'primary' || e.kind === 'motorway'))
  const detailId = net.allEdges.find((e) => e.kind === 'primary')!.id
  assert(store.viewById(detailId) !== undefined, '粗グラフだけで幹線が引ける')
  store.addEdgesChunk('detail', net.allEdges)
  assert(store.viewById(detailId) !== undefined, '詳細チャンク追加後も引ける（後勝ち）')
  let seen = 0
  const seenIds = new Set<number>()
  store.forEach((v) => { seen++; seenIds.add(v.id) })
  assert(seen === seenIds.size && seen === net.allEdges.length, '重複IDは新しいチャンク側だけ走査に出る')
  assert(store.evictChunk('detail'), '詳細チャンクを破棄できる')
  assert(store.viewById(detailId) !== undefined, '詳細破棄後は粗グラフ側が見える')
  assert(store.evictChunk('coarse') && store.viewById(detailId) === undefined, '全チャンク破棄で引けなくなる')
  assert(!store.evictChunk('coarse'), '無いチャンクの破棄は false')

  // オーバーレイ（動的追加）と墓標（削除）
  store.addEdgesChunk('base', net.allEdges)
  const dyn = new Edge({
    id: 900001, from: 1, to: 2, pts: [0, 0, 0, 100, 0, 0], lanes: 2, width: 7, limit: 30,
    kind: 'residential', link: false, oneway: false, bridge: false, tunnel: false, next: [startEdge.id],
  })
  store.addOverlayEdge(dyn)
  assert(store.viewById(900001) === dyn, 'オーバーレイの動的追加が引ける')
  const removedId = startEdge.id
  store.removeEdge(removedId)
  assert(store.viewById(removedId) === undefined, '墓標で削除扱いになる')
  store.restoreEdge(removedId)
  assert(store.viewById(removedId) !== undefined, '墓標を外すと戻る')
  const compacted = store.compactOverlay('overlay-1')
  assert(compacted !== null && store.overlaySize === 0 && store.viewById(900001)?.id === 900001,
    'オーバーレイをチャンク化して空にできる')
}

// ---- 長距離移動・連続ジャンプ（常駐ウィンドウ） ----
{
  // 20タイル分のエッジ群を用意し、中心タイル±1だけ常駐させながら移動する
  const tileEdges: Edge[][] = []
  for (let t = 0; t < 20; t++) {
    const tileNet = new RoadNetwork(cloneData(makeData(6, 200, t * 10000, 0)))
    // 全域IDがタイルごとにずれるよう、IDを付け替えた写しを作る（next/prev も付け替え）
    const base = t * 100000
    const copies = tileNet.allEdges.map((e) => {
      const c = new Edge({
        id: e.id + base, from: e.from, to: e.to,
        pts: Array.from({ length: e.pointCount * 3 }, (_, k) =>
          k % 3 === 0 ? e.xs[k / 3] : k % 3 === 1 ? e.ys[(k - 1) / 3] : e.zs[(k - 2) / 3]),
        lanes: e.lanes, width: e.width, limit: e.limit, kind: e.kind,
        link: e.link, oneway: e.oneway, bridge: e.bridge, tunnel: e.tunnel,
        name: e.name || undefined, ref: e.ref || undefined,
        next: e.next.map((v) => v + base),
      })
      ;(c as unknown as { prev: number[] }).prev = e.prev.map((v) => v + base)
      c.sim = e.sim
      if (e.reverseOf >= 0) c.reverseOf = e.reverseOf + base
      if (e.reverseId >= 0) c.reverseId = e.reverseId + base
      if (e.signal >= 0) {
        c.signal = e.signal
        c.signalOffset = e.signalOffset
        c.signalGreen = e.signalGreen
        c.signalStart = e.signalStart
        c.signalGroup = e.signalGroup >= 0 ? e.signalGroup + base : -1
      }
      return c
    })
    tileEdges.push(copies)
  }
  const store = new ChunkedRoadCsr()
  const loader = (key: string): RoadCsrChunk | null => {
    const t = Number(key.split('-')[1])
    return tileEdges[t] ? new RoadCsrChunk(tileEdges[t]) : null
  }
  let maxResident = 0
  // 長距離移動: 0 → 19 まで1タイルずつ
  for (let center = 0; center < 20; center++) {
    const keys = [center - 1, center, center + 1].filter((t) => t >= 0 && t < 20).map((t) => `tile-${t}`)
    const r = store.setResidentWindow(keys, loader)
    assertSilent(r.missing.length === 0, `タイル${center} の常駐ウィンドウが揃う`)
    maxResident = Math.max(maxResident, store.stats().residentEdges)
    assertSilent(store.viewById(center * 100000 + tileEdges[center][0].id - center * 100000) !== undefined,
      `タイル${center} のエッジが引ける`)
  }
  const oneTile = tileEdges[0].length
  assert(maxResident <= oneTile * 3, `長距離移動でも常駐は最大3タイル分（${maxResident}本 ≦ ${oneTile * 3}本、全域${oneTile * 20}本）`)
  // 連続ジャンプ: 遠方へ何度も飛ぶ
  for (const center of [2, 17, 5, 19, 0, 12]) {
    const keys = [center - 1, center, center + 1].filter((t) => t >= 0 && t < 20).map((t) => `tile-${t}`)
    store.setResidentWindow(keys, loader)
    assertSilent(store.stats().residentEdges <= oneTile * 3, `ジャンプ先${center} でも常駐が有界`)
    assertSilent(store.viewById(center * 100000 + (tileEdges[center][0].id - center * 100000)) !== undefined,
      `ジャンプ先${center} のエッジが引ける`)
  }
  console.log('OK: 連続ジャンプでも常駐が有界で、ジャンプ先が引ける')
  const r = store.setResidentWindow(['tile-3', 'tile-99'], loader, new Set(['tile-12']))
  assert(r.missing.includes('tile-99') && store.hasChunk('tile-12'), '取得失敗は missing、保護チャンクは破棄されない')
}

// ---- RoadNetwork 側: 疎IDの二分探索・追加・破棄 ----
{
  const sparseData = cloneData(data)
  sparseData.edges.forEach((e, i) => { e.id = 1000 + i * 10; e.next = e.next.map((v) => 1000 + v * 10) })
  const sparseNet = new RoadNetwork(sparseData, { partial: true, totalEdges: 100000, totalAllEdges: 200000 })
  assert(
    sparseNet.edgeById(1000)?.id === 1000 && sparseNet.edgeById(1005) === undefined,
    '疎な全域IDでも edgeById が引ける（Map常駐なしの二分探索）',
  )
  const before = sparseNet.edges.length
  const addData = cloneData(makeData(4, 200, 50000, 50000))
  addData.edges.forEach((e, i) => { e.id = 500000 + i; e.from += 90000; e.to += 90000; e.next = [] })
  addData.points = []
  addData.turns = []
  const added = sparseNet.addEdges(addData)
  assert(added.added.length > 0 && sparseNet.edges.length === before + added.added.length,
    `タイル追加（addEdges）が従来どおり動く（+${added.added.length}本）`)
  assert(sparseNet.edgeById(500000)?.id === 500000, '追加後も edgeById が引ける')
  const evictIds = new Set(added.added.map((e) => e.id))
  sparseNet.evictEdges(evictIds)
  assert(sparseNet.edgeById(500000) === undefined, '破棄（evictEdges）後は引けない')
}

// ---- 既存交通シミュレーション（compactForSimulation 経路の回帰） ----
{
  const netA = new RoadNetwork(cloneData(data))
  const netB = new RoadNetwork(cloneData(data), { simOnly: true })
  const simA = new TrafficSim(netA, { count: 50, mode: 'ground', idBase: 1000000 })
  const simB = new TrafficSim(netB, { count: 50, mode: 'ground', idBase: 1000000 })
  const compactStats = netB.compactForSimulation()
  simB.refreshEdgeRefs()
  for (let tick = 0; tick < 200; tick++) {
    simA.step(0.1)
    simB.step(0.1)
  }
  const same = simA.vehicles.every((va, i) => {
    const vb = simB.vehicles[i]
    return va.active === vb.active && va.edge === vb.edge && va.s === vb.s && va.v === vb.v
  })
  assert(same, `交通シミュレーション200tickが CSR 詰め替え前後で一致（sim CSR ${compactStats.csrBytes}バイト）`)
  // クライアントCSRと sim CSR の総量比較（同じエッジ集合・表示属性込みでも小さいか）
  const clientChunk = new RoadCsrChunk(netA.allEdges)
  console.log(
    `比較: sim CSR ${(compactStats.csrBytes / 1024).toFixed(1)}KiB（表示属性なし・フライウェイト別）` +
    ` vs クライアントCSR ${(clientChunk.stats().totalBytes / 1024).toFixed(1)}KiB（全属性・辞書見積もり込み）`,
  )
}

console.log(`全て合格（${checks}件）`)
