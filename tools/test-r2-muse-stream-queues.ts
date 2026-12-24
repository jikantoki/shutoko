/**
 * Muse 09「地域ストリーミング」第二弾の再現・計測・回帰テスト（合成データ）。
 * - 静止: 同じ範囲を繰り返し要求しても同一タイルを再取得・再統合しない
 * - 連続方向転換: 取得済みだが未統合のタイルは、向き直して戻れば再取得しない
 *   （有界の保持キャッシュ）。取得中のタイルは共有利用者がいる間中断しない
 * - 長距離ジャンプ: prepareArea の重複呼び出しでも取得・統合は1回だけ。
 *   準備中の目的地は退避から保護され、待機 Promise は失敗・dispose でも解決する
 * - 統合中のタイルを退避しない（統合完了後に退避すると詳細エッジが消え、
 *   残りの next が破棄先を指さない＝道路グラフ整合性）
 * - 経路保護: protectedEdgeIds を含むタイルは退避しない
 * - 後退時先読み: 後方エリア（優先度高）が遠方リングより先に取得される
 * - キュー計測: stats() が取得待ち／取得中／統合待ち／累計カウンタを返す
 * - manifest 検証: tileSize 不正・タイル項目不正はフォールバック（null）
 * 使い方: node tools/test-r2-muse-stream-queues.ts
 */
import {
  RoadNetwork, splitNetworkData, NetworkTileLoader, networkTilesInRadius,
  type EdgeData, type NetworkData,
} from '../packages/shared/src/index.ts'
import { RegionStream, type StreamArea } from '../apps/client/src/game/regionStream.ts'
import { fetchTilesManifest } from '../apps/client/src/game/networkTilesClient.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const metric = (name: string, value: Record<string, number>) =>
  console.log(`[r2] ${name} ${JSON.stringify(value)}`)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function makeData(n = 24, step = 400): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const node = (i: number, j: number) => j * 10000 + i
  const add = (from: number, to: number, pts: number[], kind: EdgeData['kind']) => {
    edges.push({
      id: id++, from, to, pts, lanes: 2, width: 7, limit: 40, kind,
      link: false, oneway: false, bridge: false, tunnel: false, next: [],
    })
  }
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i < n; i++) {
      add(node(i, j), node(i + 1, j),
        [i * step, 0, j * step, (i + 1) * step, 0, j * step],
        j % 4 === 0 ? 'primary' : 'residential')
    }
  }
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j < n; j++) {
      add(node(i, j), node(i, j + 1),
        [i * step, 0, j * step, i * step, 0, (j + 1) * step],
        i % 4 === 0 ? 'primary' : 'residential')
    }
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points: [], turns: [] }
}

interface Harness {
  stream: RegionStream
  net: RoadNetwork
  split: ReturnType<typeof splitNetworkData>
  fetchCount: Map<string, number>
  fetchOrder: string[]
  integrated: string[]
  evictedCalls: { ids: number[] }[]
  totalFetches: () => number
}

async function makeHarness(opts: {
  dense?: boolean
  delayMs?: number
  failKeys?: Set<string>
  fetchConcurrency?: number
} = {}): Promise<Harness> {
  const data = opts.dense ? makeData(96, 100) : makeData()
  const split = splitNetworkData(data, 2000)
  const fetchCount = new Map<string, number>()
  const fetchOrder: string[] = []
  const loader = new NetworkTileLoader(
    split.manifest,
    async (key) => {
      fetchCount.set(key, (fetchCount.get(key) ?? 0) + 1)
      fetchOrder.push(key)
      if (opts.delayMs) await sleep(opts.delayMs)
      if (opts.failKeys?.has(key)) return null
      const tile = split.tiles.get(key)
      return tile ? structuredClone(tile) : null
    },
    async () => structuredClone(split.coarse),
  )
  await loader.loadCoarse()
  await loader.ensureAround(4800, 4800, 1500)
  const net = new RoadNetwork(loader.data(), {
    partial: true,
    totalEdges: split.manifest.totalEdges,
    totalAllEdges: split.manifest.totalAllEdges,
    focus: { x: 4800, z: 4800, radius: 7000 },
  })
  const integrated: string[] = []
  const evictedCalls: { ids: number[] }[] = []
  const stream = new RegionStream(
    net, loader, split.manifest,
    new Set(split.coarse.edges.map((e) => e.id)),
    loader.residentKeys(),
    {
      tier: 'standard', prefetchRadius: 4500, keepRadius: 7200, junctionRadius: 6500,
      cacheBytes: 64 * 1024 * 1024,
      fetchConcurrency: opts.fetchConcurrency ?? 3, integrationBudgetMs: 3,
    },
    {
      onIntegrated: (_r, key) => integrated.push(key),
      onEvict: (ids) => evictedCalls.push({ ids: [...ids] }),
    },
  )
  // 初期常駐分の取得は数えない
  fetchCount.clear()
  fetchOrder.length = 0
  return {
    stream, net, split, fetchCount, fetchOrder, integrated, evictedCalls,
    totalFetches: () => [...fetchCount.values()].reduce((a, b) => a + b, 0),
  }
}

const east: StreamArea = { x: 8000, z: 4800, radius: 1500, priority: 1 }
const west: StreamArea = { x: 1600, z: 4800, radius: 1500, priority: 1 }

async function settleFetch(h: Harness): Promise<void> {
  for (let i = 0; i < 200 && h.stream.stats().pendingFetch > 0; i++) await sleep(5)
}
function drainIntegrate(h: Harness): void {
  for (let i = 0; i < 500 && h.stream.stats().pendingIntegrate > 0; i++) h.stream.step(50, 99)
}

// ---- 1. 静止: 同一範囲の繰り返し要求で再取得・再統合しない ----
{
  const h = await makeHarness()
  for (let i = 0; i < 10; i++) h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  await settleFetch(h)
  drainIntegrate(h)
  const fetches = h.totalFetches()
  const unique = h.fetchCount.size
  const hooks = h.integrated.length
  for (let i = 0; i < 10; i++) {
    h.stream.updateDesired([east], [], new Set(), 4800, 4800)
    h.stream.step(50, 99)
  }
  await settleFetch(h)
  metric('stationary', { fetches, uniqueTiles: unique, integratedHooks: hooks, refetch: h.totalFetches() - fetches })
  check('静止で同一タイルを再取得しない', fetches === unique && h.totalFetches() === fetches,
    `取得 ${fetches}回 / ${unique}枚`)
  check('静止で同一タイルを再統合しない', hooks === new Set(h.integrated).size && h.integrated.length === hooks,
    `統合 ${hooks}回`)
  const st = h.stream.stats() as unknown as Record<string, number>
  metric('stats-queues', {
    queuedFetch: st.queuedFetch ?? -1, fetching: st.fetching ?? -1,
    fetchedWaiting: st.fetchedWaiting ?? -1, fetchStartedTiles: st.fetchStartedTiles ?? -1,
    staleFetchTiles: st.staleFetchTiles ?? -1, retainedTiles: st.retainedTiles ?? -1,
  })
  check('stats がキュー内訳と累計を返す',
    ['queuedFetch', 'fetching', 'fetchedWaiting', 'fetchStartedTiles', 'staleFetchTiles', 'retainedTiles']
      .every((k) => typeof st[k] === 'number'))
  h.stream.dispose()
}

// ---- 2. 連続方向転換: 取得済み未統合タイルへ戻っても再取得しない ----
{
  const h = await makeHarness()
  h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  await settleFetch(h) // 取得済み・未統合のまま向き直す
  const eastKeys = [...h.fetchCount.keys()]
  h.stream.updateDesired([west], [], new Set(), 4800, 4800)
  await settleFetch(h)
  h.stream.updateDesired([east], [], new Set(), 4800, 4800) // 戻る
  await settleFetch(h)
  drainIntegrate(h)
  const eastFetches = eastKeys.reduce((a, k) => a + (h.fetchCount.get(k) ?? 0), 0)
  metric('flip-flop-fetched', { eastTiles: eastKeys.length, eastFetches, totalFetches: h.totalFetches() })
  check('方向転換で戻ったタイルを再取得しない', eastFetches === eastKeys.length,
    `東タイル取得 ${eastFetches}回 / ${eastKeys.length}枚`)
  check('戻ったタイルは統合される', eastKeys.every((k) => h.integrated.includes(k)))
  h.stream.dispose()
}

// ---- 3. 取得中の方向転換: 共有利用者がいる間は中断・二重取得しない ----
{
  const h = await makeHarness({ delayMs: 30 })
  h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  h.stream.updateDesired([west], [], new Set(), 4800, 4800)
  h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  await settleFetch(h)
  drainIntegrate(h)
  const dup = [...h.fetchCount.values()].filter((c) => c > 1).length
  metric('flip-flop-inflight', { totalFetches: h.totalFetches(), duplicatedKeys: dup })
  check('取得中タイルは二重取得しない（共有取得を中断しない）', dup === 0)
  h.stream.dispose()
}

// ---- 4. 統合中タイルの退避禁止と、完了後の退避＋グラフ整合性 ----
{
  const h = await makeHarness({ dense: true })
  h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  await settleFetch(h)
  h.stream.step(0, 1) // 統合を開始するが予算0で完了させない（密タイルは yield する）
  const integrating = h.stream.stats().pendingIntegrate
  h.stream.updateDesired([], [{ x: 0, z: 4800, radius: 0 }], new Set(), 0, 4800)
  const residentBefore = h.stream.stats().residentTiles
  h.stream.evict(0, 4800)
  const evictDuring = h.evictedCalls.length
  metric('evict-during-integrate', { pendingIntegrate: integrating, residentBefore, evictCalls: evictDuring })
  const evictedDuringIds = new Set(h.evictedCalls.flatMap((c) => c.ids))
  drainIntegrate(h)
  // 最初に統合完了したタイル＝統合中だったタイル。その詳細エッジが
  // 統合中の退避で消えていないこと（他タイルの退避フックは許容）
  const integratingKey = h.integrated[0]
  const coarseIds2 = new Set(h.split.coarse.edges.map((e) => e.id))
  const integratingDetail = (h.split.tiles.get(integratingKey)?.edges ?? [])
    .map((e) => e.id).filter((id) => !coarseIds2.has(id))
  const lostDuring = integratingDetail.filter((id) => evictedDuringIds.has(id)).length
  check('統合中のタイルを退避しない', lostDuring === 0,
    `統合中 ${integratingKey}、退避フック ${evictDuring}回、喪失 ${lostDuring}本`)
  // 完了後は遠方退避で詳細が消え、残りの next が破棄先を指さない
  const removedIds = new Set<number>()
  h.stream.updateDesired([], [{ x: -4000, z: 4800, radius: 0 }], new Set(), -4000, 4800)
  for (let i = 0; i < 20; i++) {
    const before = h.evictedCalls.length
    h.stream.evict(-4000, 4800)
    for (const c of h.evictedCalls.slice(before)) for (const id of c.ids) removedIds.add(id)
  }
  const dangling = h.net.allEdges.reduce(
    (a, e) => a + e.next.filter((id) => removedIds.has(id)).length, 0)
  const stillThere = [...removedIds].filter((id) => h.net.edgeById(id)).length
  metric('evict-after-integrate', { removed: removedIds.size, stillThere, dangling })
  check('統合完了後の退避で詳細エッジが消える', removedIds.size > 0 && stillThere === 0,
    `破棄 ${removedIds.size}本、残存 ${stillThere}本`)
  check('退避後に next が破棄先を指さない', dangling === 0, `${dangling}件`)
  h.stream.dispose()
}

// ---- 5. ジャンプ準備: 重複呼び出し・目的地保護・待機 Promise ----
{
  const h = await makeHarness()
  const preps = [0, 1, 2].map(() => h.stream.prepareArea(east.x, east.z, 1500, 0))
  let resolved = 0
  for (const p of preps) void p.then(() => resolved++)
  for (let i = 0; i < 500 && resolved < 3; i++) {
    h.stream.step(50, 99)
    await sleep(2)
  }
  const oks = await Promise.all(preps)
  const dupFetch = [...h.fetchCount.values()].filter((c) => c > 1).length
  const dupHook = h.integrated.length - new Set(h.integrated).size
  metric('prepare-duplicate', { fetches: h.totalFetches(), dupFetch, dupHook })
  check('prepareArea 重複でも全て解決し取得・統合は1回', oks.every(Boolean) && dupFetch === 0 && dupHook === 0)
  // 準備中の目的地（prepareAreas 有効期間内）は遠方退避から保護される
  const coarseIds = new Set(h.split.coarse.edges.map((e) => e.id))
  const detail = h.net.edges.find((e) => !coarseIds.has(e.id) && e.cx > 7000)
  h.stream.updateDesired([], [{ x: 0, z: 4800, radius: 0 }], new Set(), 0, 4800)
  for (let i = 0; i < 20; i++) h.stream.evict(0, 4800)
  check('準備中の目的地タイルは退避されない', !!detail && !!h.net.edgeById(detail.id))
  h.stream.dispose()
}
{
  // 取得失敗タイルがあっても待機 Promise は false で解決する（固まらない）
  const eastKeys = networkTilesInRadius(east.x, east.z, 1500, 2000)
  const h = await makeHarness({ failKeys: new Set([eastKeys[0]]) })
  const prep = h.stream.prepareArea(east.x, east.z, 1500, 0)
  const raced = await Promise.race([
    (async () => {
      for (let i = 0; i < 500; i++) {
        h.stream.step(50, 99)
        await sleep(2)
        if (h.stream.stats().pendingFetch === 0 && h.stream.stats().pendingIntegrate === 0) break
      }
      return prep
    })(),
    sleep(5000).then(() => 'timeout' as const),
  ])
  metric('prepare-failure', { result: raced === 'timeout' ? -1 : raced ? 1 : 0 })
  check('取得失敗でも待機 Promise は解決する', raced === false, `結果 ${String(raced)}`)
  h.stream.dispose()
}
{
  const h = await makeHarness({ delayMs: 50 })
  const prep = h.stream.prepareArea(east.x, east.z, 1500, 0)
  h.stream.dispose()
  check('dispose で待機 Promise は false 解決する', (await prep) === false)
}

// ---- 6. 経路保護と後退時先読みの優先順位 ----
{
  const h = await makeHarness()
  h.stream.updateDesired([east], [], new Set(), 4800, 4800)
  await settleFetch(h)
  drainIntegrate(h)
  // 東タイル由来の詳細エッジを経路として保護し、遠方から退避を試みる
  const coarseIds = new Set(h.split.coarse.edges.map((e) => e.id))
  const detail = h.net.edges.find((e) => !coarseIds.has(e.id) && e.cx > 7000)
  check('保護対象の詳細エッジがある', !!detail)
  if (detail) {
    h.stream.updateDesired([], [{ x: 0, z: 4800, radius: 0 }], new Set([detail.id]), 0, 4800)
    for (let i = 0; i < 20; i++) h.stream.evict(0, 4800)
    check('経路エッジを含むタイルは退避されない', !!h.net.edgeById(detail.id))
  }
  h.stream.dispose()
}
{
  const h = await makeHarness({ fetchConcurrency: 1 })
  // 後退中: 後方（西、優先度1）と前方遠方リング（東、優先度2）を同時要求
  h.stream.updateDesired(
    [{ ...east, priority: 2 }, { ...west, priority: 1 }], [], new Set(), 4800, 4800)
  await settleFetch(h)
  const westKeys = new Set(networkTilesInRadius(west.x, west.z, 1500, 2000))
  metric('reverse-prefetch', { firstFetchWest: westKeys.has(h.fetchOrder[0]) ? 1 : 0 })
  check('後退時先読みが遠方リングより先に取得される', westKeys.has(h.fetchOrder[0]),
    `最初 ${h.fetchOrder[0]}`)
  h.stream.dispose()
}

// ---- 7. manifest 検証 ----
{
  const origFetch = globalThis.fetch
  const stub = (body: unknown) => {
    globalThis.fetch = (async () => ({
      ok: true, json: async () => body,
    })) as unknown as typeof fetch
  }
  try {
    stub({ version: 1, tileSize: 0, totalEdges: 10, totalAllEdges: 10, coarse: { file: 'coarse.bin' }, tiles: [] })
    check('tileSize 不正な manifest は null', (await fetchTilesManifest('data')) === null)
    stub({ version: 1, tileSize: 2000, totalEdges: 10, totalAllEdges: 10, coarse: { file: 'coarse.bin' }, tiles: [{ key: '0_0' }] })
    check('タイル項目不正な manifest は null', (await fetchTilesManifest('data')) === null)
    stub({ version: 1, tileSize: 2000, totalEdges: 10, totalAllEdges: 10, coarse: { file: 'coarse.bin' }, tiles: [{ key: '0_0', file: 'tile_0_0.bin', edges: 1 }] })
    check('正常な manifest は通る', (await fetchTilesManifest('data')) !== null)
  } finally {
    globalThis.fetch = origFetch
  }
}

// ---- 8. キュー再計算の所要（計測のみ。Game の streamAreas 相当の重なり） ----
{
  const h = await makeHarness()
  const areas: StreamArea[] = [
    { x: 4800, z: 4800, radius: 750, priority: 0 },
    { x: 4800, z: 4800, radius: 4500, priority: 2 },
    { x: 7000, z: 4800, radius: 3375, priority: 1 },
    ...Array.from({ length: 12 }, (_, i) => ({ x: 1000 + i * 700, z: 4800, radius: 1600, priority: 4 })),
  ]
  h.stream.updateDesired(areas, [{ x: 4800, z: 4800, radius: 0 }], new Set(), 4800, 4800)
  await settleFetch(h)
  const t0 = performance.now()
  for (let i = 0; i < 200; i++) h.stream.updateDesired(areas, [{ x: 4800, z: 4800, radius: 0 }], new Set(), 4800, 4800)
  const updateMs = performance.now() - t0
  const t1 = performance.now()
  for (let i = 0; i < 1000; i++) h.stream.stats()
  const statsMs = performance.now() - t1
  metric('queue-recompute', { updateDesired200Ms: Math.round(updateMs * 10) / 10, stats1000Ms: Math.round(statsMs * 10) / 10 })
  h.stream.dispose()
}

console.log(failures ? `\n${failures}件の失敗` : '\n全て成功')
process.exit(failures ? 1 : 0)
