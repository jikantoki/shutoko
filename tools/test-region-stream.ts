/**
 * 連続走行化（走行中のタイル追加・破棄）の検証（合成データ）。
 * - 部分構築（粗グラフ＋近傍タイル）へ残りのタイルを addEdges で足すと、
 *   全域構築とエッジ集合・つながり（next / prev）・信号割当が一致する
 * - extendJunctions で範囲の交差点を差し替えると trim / stopEnd が
 *   全域計算と一致する（範囲の内側）
 * - evictEdges で遠方の詳細エッジを捨てても、残りのつながりが壊れない
 * - 長距離走行の模擬: 中心を移動しながらタイル追加・破棄を繰り返し、
 *   常駐エッジ数が有界に収まることと、1タイル統合の所要時間を測る
 * 使い方: node tools/test-region-stream.ts
 */
import {
  RoadNetwork, splitNetworkData, mergeNetworkData, NetworkTileLoader,
  networkTilesInRadius, junctionsOf, extendJunctions, evictJunctions,
  type EdgeData, type NetworkData,
} from '../packages/shared/src/index.ts'
import { RegionStream } from '../apps/client/src/game/regionStream.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

/** 格子状の街（幹線＋生活道路、信号・一時停止・方向規制つき） */
function makeData(n = 12, step = 400): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const node = (i: number, j: number) => j * 1000 + i
  const add = (from: number, to: number, pts: number[], kind: EdgeData['kind'], extra: Partial<EdgeData> = {}) => {
    edges.push({
      id: id++, from, to, pts, lanes: kind === 'primary' ? 4 : 2,
      width: kind === 'primary' ? 14 : 7, limit: kind === 'primary' ? 50 : 30, kind,
      link: false, oneway: false, bridge: false, tunnel: false, next: [], ...extra,
    })
  }
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i < n; i++) {
      add(node(i, j), node(i + 1, j),
        [i * step, 0, j * step, (i + 1) * step, 0, j * step],
        j % 4 === 0 ? 'primary' : 'residential',
        j % 4 === 0 ? { name: `幹線${j}` } : {})
    }
  }
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j < n; j++) {
      add(node(i, j), node(i, j + 1),
        [i * step, 0, j * step, i * step, 0, (j + 1) * step],
        i % 4 === 0 ? 'primary' : 'residential')
    }
  }
  const points: NetworkData['points'] = []
  for (let j = 0; j <= n; j += 2) {
    for (let i = 0; i <= n; i += 2) {
      points.push({ kind: 'traffic_signals', x: i * step, z: j * step, name: `交差点${i}-${j}` })
    }
  }
  for (let j = 1; j <= n; j += 4) {
    for (let i = 1; i <= n; i += 4) {
      points.push({ kind: 'stop', x: i * step - 3, z: j * step })
    }
  }
  const turns: NonNullable<NetworkData['turns']> = [
    // 交差点 (4,4) で西から来て右折禁止
    { x: 4 * step, z: 4 * step, ax: 4 * step - 30, az: 4 * step, ban: 'R' },
    { x: 8 * step, z: 8 * step, ax: 8 * step, az: 8 * step - 30, ban: 'L' },
  ]
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points, turns }
}

const data = makeData()
const split = splitNetworkData(data, 1000)
const full = new RoadNetwork(structuredClone(data))
const fullJ = junctionsOf(full)

// 部分構築: 粗グラフ＋原点半径1,500m のタイル
const loader = new NetworkTileLoader(
  split.manifest,
  async (key) => split.tiles.get(key) ?? null,
  async () => split.coarse,
)
await loader.loadCoarse()
await loader.ensureAround(0, 0, 1500)
const net = new RoadNetwork(loader.data(), {
  partial: true,
  totalEdges: split.manifest.totalEdges,
  totalAllEdges: split.manifest.totalAllEdges,
  focus: { x: 0, z: 0, radius: 2500 },
})
const j0 = junctionsOf(net)
check('部分構築は全域より少ない', net.edges.length < full.edges.length,
  `常駐 ${net.edges.length} / 全域 ${full.edges.length}`)
check('初期交差点が計算されている', j0.junctions.length > 0, `${j0.junctions.length}件`)

// 残りのタイルを全部追加する（走行して全域を常駐させる模擬）
const residentKeys = new Set(loader.residentKeys())
let addedTotal = 0
const t0 = performance.now()
for (const [key, tile] of split.tiles) {
  if (residentKeys.has(key)) continue
  const r = net.addEdges(structuredClone(tile))
  addedTotal += r.added.length
}
const addMs = performance.now() - t0
check('追加で全エッジが常駐する', net.edges.length === full.edges.length,
  `常駐 ${net.edges.length} / 全域 ${full.edges.length}、追加 ${addedTotal}本、${addMs.toFixed(1)}ms`)
check('有向エッジ数も一致', net.allEdges.length === full.allEdges.length,
  `${net.allEdges.length} / ${full.allEdges.length}`)

// つながり（next / prev）の一致
let linkMismatch = 0
for (const e of full.allEdges) {
  const a = net.allEdgeById(e.id)
  if (!a) { linkMismatch++; continue }
  const eq = (x: number[], y: number[]) =>
    x.length === y.length && [...x].sort((p, q) => p - q).join() === [...y].sort((p, q) => p - q).join()
  if (!eq(a.next, e.next) || !eq(a.prev, e.prev)) linkMismatch++
}
check('next / prev が全域構築と一致', linkMismatch === 0, `不一致 ${linkMismatch}本`)

// 信号割当の一致（位相・グループ。周期のずれは連動の起点が違いうるため件数だけ見る）
let sigMismatch = 0
let sigCount = 0
for (const e of full.allEdges) {
  const a = net.allEdgeById(e.id)!
  if (e.signal >= 0) sigCount++
  if ((a.signal >= 0) !== (e.signal >= 0)) sigMismatch++
  else if (e.signal >= 0 && a.signal !== e.signal) sigMismatch++
}
check('信号の有無・位相が全域構築と一致', sigMismatch === 0,
  `信号 ${sigCount}本、不一致 ${sigMismatch}本`)
let stopMismatch = 0
for (const e of full.allEdges) {
  if (net.allEdgeById(e.id)!.stopSign !== e.stopSign) stopMismatch++
}
check('一時停止が全域構築と一致', stopMismatch === 0, `不一致 ${stopMismatch}本`)
let banMismatch = 0
for (const e of full.allEdges) {
  const a = net.allEdgeById(e.id)!
  const eq = a.turnBans.map((b) => b.to).sort().join() === e.turnBans.map((b) => b.to).sort().join()
  if (!eq) banMismatch++
}
check('方向規制が全域構築と一致', banMismatch === 0, `不一致 ${banMismatch}本`)

// 交差点を全域分へ拡張して trim / stopEnd を比べる（中心 2,400,2,400 半径 4,000）
const ext = extendJunctions(net, 2400, 2400, 4000)
check('extendJunctions で交差点が増える', ext.added.length > 0,
  `追加 ${ext.added.length}件、除去 ${ext.removed.length}件、合計 ${junctionsOf(net).junctions.length}件`)
let trimMismatch = 0
let trimChecked = 0
for (const e of full.edges) {
  if (Math.hypot(e.cx - 2400, e.cz - 2400) > 3000) continue
  trimChecked++
  const d = Math.abs(junctionsOf(net).trimStart[e.id] - fullJ.trimStart[e.id])
    + Math.abs(junctionsOf(net).trimEnd[e.id] - fullJ.trimEnd[e.id])
  if (d > 0.01) trimMismatch++
}
check('trim が全域計算と一致（範囲内側）', trimMismatch === 0,
  `対象 ${trimChecked}本、不一致 ${trimMismatch}本`)
let stopEndMismatch = 0
for (const e of full.allEdges) {
  if (Math.hypot(e.cx - 2400, e.cz - 2400) > 3000) continue
  if (Math.abs(junctionsOf(net).stopEnd[e.id] - fullJ.stopEnd[e.id]) > 0.01) stopEndMismatch++
}
check('stopEnd が全域計算と一致（範囲内側）', stopEndMismatch === 0, `不一致 ${stopEndMismatch}本`)
check('contains が交差点中心で真', junctionsOf(net).contains(2400, 2400, 1))

// 破棄: 原点から遠い生活道路を捨てる（幹線=粗グラフ分は残す）
const evictIds = new Set<number>()
for (const e of net.edges) {
  if (e.kind === 'residential' && Math.hypot(e.cx, e.cz) > 2500) evictIds.add(e.id)
}
const beforeEvict = net.edges.length
const ev = net.evictEdges(evictIds)
check('evictEdges で常駐が減る', net.edges.length === beforeEvict - ev.removed.length,
  `${beforeEvict} → ${net.edges.length}`)
check('破棄したエッジは引けない', [...evictIds].every((id) => !net.edgeById(id)))
// 残りのつながりが破棄先を指していない
let dangling = 0
for (const e of net.allEdges) {
  for (const id of e.next) if (!net.allEdgeById(id) && full.allEdgeById(id)?.kind !== 'motorway') dangling++
}
check('破棄後に宙ぶらりんの next がない（常駐外の幹線先を除く）', dangling === 0, `${dangling}件`)
const evJ = evictJunctions(net, 0, 0, 2500)
check('evictJunctions で遠方の交差点が減る', evJ.removed.length > 0,
  `除去 ${evJ.removed.length}件、残り ${junctionsOf(net).junctions.length}件`)

// ---- 長距離走行の模擬（中心を東へ移動し、追加・破棄を繰り返す） ----
{
  const big = makeData(60, 400) // 24km四方
  const bigSplit = splitNetworkData(big, 2000)
  const l2 = new NetworkTileLoader(
    bigSplit.manifest,
    async (key) => bigSplit.tiles.get(key) ?? null,
    async () => bigSplit.coarse,
  )
  await l2.loadCoarse()
  await l2.ensureAround(0, 12000, 3500)
  const n2 = new RoadNetwork(l2.data(), {
    partial: true,
    totalEdges: bigSplit.manifest.totalEdges,
    totalAllEdges: bigSplit.manifest.totalAllEdges,
    focus: { x: 0, z: 12000, radius: 7000 },
  })
  junctionsOf(n2)
  const coarseIds = new Set(bigSplit.coarse.edges.map((e) => e.id))
  const tileOf = new Map<number, string[]>()
  for (const [key, tile] of bigSplit.tiles) {
    for (const e of tile.edges) {
      const l = tileOf.get(e.id)
      if (l) l.push(key)
      else tileOf.set(e.id, [key])
    }
  }
  const resident = new Set(l2.residentKeys())
  let maxResident = 0
  let integrateMs = 0
  let tilesIntegrated = 0
  let evictedTotal = 0
  const heap0 = process.memoryUsage().heapUsed
  for (let cx = 0; cx <= 24000; cx += 1000) {
    const cz = 12000
    // 先読み: 中心半径 4,500m のタイルを追加
    for (const key of networkTilesInRadius(cx, cz, 4500, 2000)) {
      if (resident.has(key) || !bigSplit.tiles.has(key)) continue
      const t = performance.now()
      n2.addEdges(structuredClone(bigSplit.tiles.get(key)!))
      extendJunctions(n2, cx, cz, 4500)
      integrateMs += performance.now() - t
      tilesIntegrated++
      resident.add(key)
    }
    // 破棄: 中心半径 6,500m の外のタイルだけに属する詳細エッジ
    const keepTiles = new Set(networkTilesInRadius(cx, cz, 6500, 2000))
    const drop = new Set<number>()
    for (const e of n2.edges) {
      if (coarseIds.has(e.id)) continue
      const keys = tileOf.get(e.id) ?? []
      if (keys.length && keys.every((k) => !keepTiles.has(k))) drop.add(e.id)
    }
    if (drop.size) {
      evictedTotal += n2.evictEdges(drop).removed.length
      for (const key of [...resident]) if (!keepTiles.has(key)) resident.delete(key)
      evictJunctions(n2, cx, cz, 7000)
    }
    maxResident = Math.max(maxResident, n2.edges.length)
  }
  const heap1 = process.memoryUsage().heapUsed
  console.log(
    `[模擬] 24km走行: 統合タイル ${tilesIntegrated}枚、統合合計 ${integrateMs.toFixed(0)}ms` +
    `（1枚平均 ${(integrateMs / Math.max(1, tilesIntegrated)).toFixed(1)}ms）、` +
    `常駐最大 ${maxResident}本、最終 ${n2.edges.length}本、破棄累計 ${evictedTotal}本、` +
    `ヒープ増分 ${((heap1 - heap0) / 1048576).toFixed(1)}MB`,
  )
  check('長距離走行でも常駐が有界（全域の半分未満）',
    maxResident < big.edges.length / 2,
    `最大 ${maxResident} / 全域 ${big.edges.length}`)
  check('破棄が働いている', evictedTotal > 0, `${evictedTotal}本`)
}


// ---- ジャンプ先準備は統合完了まで待つ（統合開始で完了扱いにしない） ----
{
  const loader2 = new NetworkTileLoader(
    split.manifest,
    async (key) => split.tiles.get(key) ?? null,
    async () => split.coarse,
  )
  await loader2.loadCoarse()
  await loader2.ensureAround(0, 0, 1500)
  const net2 = new RoadNetwork(loader2.data(), {
    partial: true,
    totalEdges: split.manifest.totalEdges,
    totalAllEdges: split.manifest.totalAllEdges,
    focus: { x: 0, z: 0, radius: 2500 },
  })
  let hooks = 0
  const stream = new RegionStream(
    net2,
    loader2,
    split.manifest,
    new Set(split.coarse.edges.map((e) => e.id)),
    loader2.residentKeys(),
    {
      tier: 'compact', prefetchRadius: 3500, keepRadius: 5600, junctionRadius: 5200,
      cacheBytes: 24 * 1024 * 1024, fetchConcurrency: 3, integrationBudgetMs: 2,
    },
    { onIntegrated: () => hooks++, onEvict: () => {} },
  )
  const distant = [{ x: 4800, z: 4800, radius: 1500, priority: 2 }]
  stream.updateDesired(distant, [], new Set(), 0, 0)
  stream.updateDesired([], [], new Set(), 0, 0)
  await new Promise(r => setTimeout(r, 25))
  stream.step(5)
  check("範囲外になった取得結果は統合しない", hooks === 0)
  stream.updateDesired(distant, [], new Set(), 0, 0)
  await new Promise(r => setTimeout(r, 25))
  stream.updateDesired([], [], new Set(), 0, 0)
  stream.step(5)
  check("古い統合待ちも破棄する", hooks === 0)
  let resolved = false
  const prep = stream.prepareArea(4800, 4800, 1500, 0).then((ok) => {
    resolved = ok
    return ok
  })
  stream.updateDesired([], [], new Set(), 0, 0)
  // 取得が終わっても、統合 step を回すまでは完了しない
  await new Promise((r) => setTimeout(r, 50))
  check('ジャンプ先準備は統合前には完了しない', !resolved)
  let maxHooksPerStep = 0
  for (let i = 0; i < 2000 && !resolved; i++) {
    const before = hooks
    stream.step(2)
    maxHooksPerStep = Math.max(maxHooksPerStep, hooks - before)
    await new Promise((r) => setTimeout(r, 0))
  }
  check('ジャンプ先準備は統合完了で解決する', await prep)
  check('1回の step で完了するタイルは1枚まで', maxHooksPerStep <= 1, `最大 ${maxHooksPerStep}枚`)
  stream.dispose()
}

console.log(failures ? `\n${failures}件の失敗` : '\n全て成功')
process.exit(failures ? 1 : 0)
