/**
 * R4 Opus7（起動の収束・走行中の先読み）の単体テスト。描画なし・時刻は外から渡す。
 * 使い方: node tools/test-r4-opus7-streaming.ts
 */
import { readFileSync } from 'node:fs'
import {
  BACKGROUND_STABLE_MS, BACKGROUND_WATCH_MS, BootLedger, FOCUSED_MAX_PASSES, FOCUSED_SWEEP_MS, FocusedSweep, GUIDE_MAX_MS,
  HORIZON_DEFAULT_SEC, HORIZON_MAX_SEC, HORIZON_MIN_SEC, IO_GAP_MAX_MS, R4Streaming, REBUILD_REACH_M, STREAM_MAX_MS, STREAM_TASK_NAMES, TileThroughput,
  guidePumpBudgetMs, ioGapMs, lookaheadSeconds, planStreaming, pointsAlong, streamBudgetMs, type PredictInput,
} from '../apps/client/src/game/streaming/r4/index.ts'
import { NetworkTileLoader, RoadNetwork, type NetworkData, type NetworkTilesManifest } from '../packages/shared/src/index.ts'
import { RegionStream } from '../apps/client/src/game/regionStream.ts'
import { FINAL_LOADING_STABLE_MS, FINAL_LOADING_TIMEOUT_MS } from '../apps/client/src/game/finalLoading.ts'
import {
  FETCH_RETRY_DELAYS_MS, fetchJsonWithProgress, fetchNetworkWithProgress, finalLoadingRatio, isRetryableStatus,
} from '../apps/client/src/game/loadingProgress.ts'

let failures = 0
const check = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'OK ' : 'NG '} ${msg}`)
  if (!cond) failures++
}

// ---- 打ち切りの条件は変えていない
check(FINAL_LOADING_TIMEOUT_MS === 60_000 && FINAL_LOADING_STABLE_MS === 1_500, '60秒の打ち切りと1.5秒の安定条件は従来のまま')

// ---- 先読みの範囲
const base: PredictInput = {
  x: 0, z: 0, forwardX: 1, forwardZ: 0, speed: 0, roadRadius: 2200, prefetchRadius: 6500, memoryStage: 0,
  secPerTile: null, route: null, offRoute: false,
}
/** 進行方向に置いた範囲（自車中心の輪を除く） */
const leads = (p: ReturnType<typeof planStreaming>) => p.areas.filter((a) => a.kind === 'ahead' && (a.x !== 0 || a.z !== 0))
const covers = (p: ReturnType<typeof planStreaming>, x: number, z: number, r: number) =>
  p.areas.some((a) => Math.hypot(a.x - x, a.z - z) + r <= a.radius + 1e-6)
{
  const stop = planStreaming(base)
  check(stop.leadM === 0 && stop.areas.every((a) => a.x === 0 && a.z === 0 && a.kind !== 'optional'), '停車中は進行方向と任意の予約をしない')
  check(covers(stop, 0, 0, 2200), '停車中も表示半径の全体を含む')
  const slow = planStreaming({ ...base, speed: 10 })
  const fast = planStreaming({ ...base, speed: 50 })
  check(slow.leadM === 450 && fast.leadM === 2250, '先読み距離は速度に比例する')
  check(planStreaming({ ...base, speed: 500 }).leadM === base.prefetchRadius, '先読み距離はメモリ区分の上限を超えない')
  check(covers(fast, 2250, 0, 2200), '着いた先の表示半径まで含む')
  check(leads(fast).length > 0 && leads(fast).every((a) => a.x > 0), '背後は進行方向の予約に入れない')
  // 統合は中心から2,600m以内の路面を作り直す。表示範囲の外で済ませる
  for (const [q, r, cap] of [['低', 600, 3500], ['中', 1500, 4500], ['高', 2200, 6500], ['最高', 3200, 6500]] as const) {
    const p = planStreaming({ ...base, roadRadius: r, prefetchRadius: cap })
    // 静かな範囲のすぐ外にあるタイルの中心は、端より1,000m以上遠い
    const centre = p.quietRadius + 1000
    check(centre - REBUILD_REACH_M - 710 >= r && p.quietRadius < cap, `${q}画質: 範囲外のタイルを統合しても表示中の路面に触れない（${p.quietRadius}m、上限${cap}m）`)
  }
  check(leads(planStreaming({ ...base, speed: -10 })).every((a) => a.x < 0), '後退中は後ろを先読みする')
  const pr = (k: string) => fast.areas.filter((a) => a.kind === k).map((a) => a.priority!)
  check(Math.max(...pr('required')) < Math.min(...pr('ahead')) && Math.max(...pr('ahead')) < Math.min(...pr('optional')), '必須 → 進行方向 → 任意の順に読む')
  for (const s of [1, 2, 3, 4]) {
    const p = planStreaming({ ...base, speed: 30, memoryStage: s })
    if (p.areas.some((a) => a.kind === 'optional') || !covers(p, 0, 0, 2200) || p.leadM <= 0) check(false, `段階${s}: 任意だけを外す`)
  }
  check(true, 'メモリ圧迫（段階1〜4）では任意の先読みだけを外し、必須と進行方向は残す')
  const custom = planStreaming({ ...base, roadRadius: 4500, prefetchRadius: 3500 })
  check(covers(custom, 0, 0, 4500), '表示半径がメモリ区分より広い設定でも表示に要る分は削らない')
  const bad = planStreaming({ ...base, speed: NaN, roadRadius: NaN })
  check(bad.areas.every((a) => Number.isFinite(a.x) && Number.isFinite(a.z) && a.radius > 0), '壊れた値でも有限の範囲を返す')
}
{
  // 1km東へ進んで南へ曲がり、20km続く経路
  const route = [0, 0, 1000, 0, 1000, 20_000]
  const on = planStreaming({ ...base, speed: 50, route })
  const ahead = leads(on)
  check(ahead.some((a) => a.x === 1000 && a.z > 900), '案内中は曲がった先を先読みする')
  check(ahead.every((a) => Math.hypot(a.x, a.z) <= on.leadM + 1), '経路の先も速度で決まる距離まで（14km固定ではない）')
  const off = planStreaming({ ...base, speed: 50, route, offRoute: true })
  check(leads(off).every((a) => a.z === 0), '逸脱したら経路沿いをやめ、向いている方向を読む')
  check(planStreaming({ ...base, speed: 50, route: [0, 0, 300, 0] }).areas.every((a) => a.x <= 300), '目的地の先は読まない')
  const pts = pointsAlong([0, 0, 0, 0, 5000, 0], 3000, 1000)
  check(pts.length === 3 && pts[2].x === 3000, '点が粗い・重なる経路でも等間隔に置く')
}
{
  check(lookaheadSeconds(null) === HORIZON_DEFAULT_SEC, '未計測は45秒先')
  check(lookaheadSeconds(0.1) === HORIZON_MIN_SEC && lookaheadSeconds(10) === 60 && lookaheadSeconds(99) === HORIZON_MAX_SEC, '処理が遅いほど早めに読む（30〜90秒）')
  const t = new TileThroughput()
  t.observe(0, 0, 0)
  t.observe(100, 0, 0)
  check(t.secPerTile === null, '待ちが無い時間は数えない')
  for (let s = 101; s <= 104; s++) t.observe(s, s - 100, 5)
  check(Math.abs(t.secPerTile! - 1) < 0.01, '1枚1秒を測れる')
  for (let s = 105; s <= 134; s++) t.observe(s, 4, 5)
  check(t.secPerTile! >= 30, '1枚も終わらない間は、その時間を遅さとして使う')
  t.observe(135, 0, 5)
  check(Number.isFinite(t.secPerTile!), '累計が戻っても壊れない')
}
{
  const r = new R4Streaming()
  const seq = [[0, false], [2, false], [3, false], [1, false], [2, false], [2, true], [2, true], [2, false], [2, true]] as const
  const got = seq.map(([s, o]) => r.shouldRelease(s, o))
  check(got.join() === 'false,true,false,false,true,true,false,false,true', '圧迫・逸脱に入った瞬間だけ予約を手放す')
}

// ---- 収束の予算
{
  check(guidePumpBudgetMs(16.7, 16.7, 6) > 4 && 6 + 4 + guidePumpBudgetMs(16.7, 16.7, 6) < 16.7, '60fpsでは1フレームの空きだけを使う')
  check(guidePumpBudgetMs(16.7, 16.7, 14) === 0, '60fpsで空きが無ければ足さない')
  check(guidePumpBudgetMs(33.3, 33.3, 6) >= 4 && guidePumpBudgetMs(33.3, 33.3, 6) <= 6, '30fpsは約5ms')
  check(guidePumpBudgetMs(9999, 9999, 0) === GUIDE_MAX_MS && guidePumpBudgetMs(16.7, 9999, 6) < 8, '上限と、単発の引っかかりの直後')
  check(ioGapMs(100, 100) === 0 && ioGapMs(1000, 1000) === 120 && ioGapMs(9999, 9999) === IO_GAP_MAX_MS, '受信の合間は4fps未満だけ')
  check(streamBudgetMs(5, 11, 11) === 5 && streamBudgetMs(1.5, 9999, 9999) === STREAM_MAX_MS, '巡回の予算は速いフレームでは変わらない')
  check(ioGapMs(NaN, NaN) === 0 && Number.isFinite(streamBudgetMs(3, NaN, 1)), '壊れた値でも止まらない')
}
{
  // 標識の初期計画（実測の総量5.6秒）が何秒で終わるか
  const TOTAL = 5600
  const sim = (frameMs: number, added: boolean) => {
    let left = TOTAL
    let t = 0
    while (left > 0) {
      const own = Math.min(12, Math.max(4, frameMs * 0.08))
      left -= own + (added ? guidePumpBudgetMs(frameMs, frameMs, 6) : 0)
      t += frameMs + (added && frameMs > 20 ? guidePumpBudgetMs(frameMs, frameMs, 6) : 0)
    }
    return t / 1000
  }
  const rows = [16.7, 33.3, 100, 1300].map((f) => [f, sim(f, false), sim(f, true)] as const)
  for (const [f, b, a] of rows) console.log(`    ${(1000 / f).toFixed(1)}fps: 標識の計画 ${b.toFixed(0)}秒 → ${a.toFixed(0)}秒`)
  check(rows.every(([, b, a]) => a < b * 0.75) && rows[2][1] > 60 && rows[2][2] < 60 && rows[3][2] < 60, '低fpsで60秒を超えていた計画が収まる')
}
{
  // 公園: 1回の更新で1段階、1枚4段階。5枚で20回要る
  const run = (frameMs: number, focused: boolean) => {
    const sweep = new FocusedSweep()
    let steps = 20
    let t = 0
    let last = -Infinity
    while (steps > 0 && t < 120_000) {
      t += frameMs
      if (t - last >= 500) { last = t; steps-- }
      else if (focused) {
        let c = t
        sweep.run({ budgetMs: streamBudgetMs(1.5, frameMs, frameMs), now: () => c, recount: () => {}, work: (n) => (n === 'parks' ? steps : 0), exec: () => { steps--; c += 9 } })
      }
    }
    return t / 1000
  }
  check(run(16.7, false) > 9 && run(16.7, true) < 3, `60fps: 公園5枚 ${run(16.7, false).toFixed(1)}秒 → ${run(16.7, true).toFixed(1)}秒`)
  const s = new FocusedSweep()
  let now = 1000
  let calls = 0
  const env = (work: number, budgetMs = 1000) => ({ budgetMs, now: () => now, recount: () => {}, work: (n: string) => (n === 'parks' ? work : 0), exec: () => { calls++ } })
  check(s.run(env(0)) === 0 && calls === 0, '残作業が無ければ何もしない')
  check(s.run(env(5)) === FOCUSED_MAX_PASSES, '取得待ちで進まない系統を回し続けない（1フレーム8回まで）')
  check(s.run(env(5)) === 0, '続けては呼ばない')
  now += FOCUSED_SWEEP_MS
  check(s.run(env(5, 0)) === 0 && s.run(env(5)) > 0, '予算が無ければ進めない・間隔が空けば再開')
}

// ---- 台帳
{
  const names = ['roads', 'shops']
  const l = new BootLedger(12_000, () => ({ shops: { failed: 2, retrying: 1 }, roads: { failed: 0 } }))
  l.observe(12_000, names, [3, 0])
  l.observe(13_000, names, [2, 5])
  l.observe(20_000, names, [0, 5])
  let r = l.report()
  check(r.phase === 'final' && r.firstFrameMs === 12_000 && r.finalMs === null, '最終処理中の記録')
  check(r.oldest?.name === 'shops' && r.oldest.waitingMs === 7_000 && r.remaining[0].unchangedMs === 7_000, '最古待ちと、進みが止まっている時間')
  check(r.remaining[0].failed === 2 && r.remaining[0].retrying === 1, '失敗と再試行')
  l.observeOptional({ roadTiles: 40 })
  l.finalEnded(72_000, true)
  r = l.report()
  check(r.phase === 'background' && r.timedOut && r.finalMs === 60_000 && r.atTimeout?.shops === 5 && !('roads' in r.atTimeout), '打ち切り時の残りを残す')
  l.observe(80_000, names, [0, 0])
  check(l.watching, '一瞬0になっただけでは完了にしない')
  l.observe(80_500, names, [0, 1])
  l.observe(81_000, names, [0, 0])
  l.observe(81_000 + BACKGROUND_STABLE_MS, names, [0, 0])
  r = l.report()
  check(r.phase === 'settled' && r.timedOut && r.settledMs === 70_500, '裏で完了しても、打ち切った事実は消さない')
  check(r.optional.roadTiles === 40, '任意の先読みが40枚残っていても完了を妨げず、件数は隠さない')
  check(r.remaining.some((s) => s.name === 'shops' && s.count === 0 && s.failed === 2), '終わったあとも失敗は隠さない')

  const stuck = new BootLedger(0)
  stuck.observe(0, names, [1, 0])
  stuck.finalEnded(60_000, true)
  stuck.observe(60_000 + BACKGROUND_WATCH_MS, names, [1, 0])
  check(stuck.report().phase === 'unsettled' && stuck.report().settledMs === null, '終わらなければ「未完了」のまま報告する')

  const ok = new BootLedger(0)
  ok.observe(0, names, [1, 0])
  ok.observe(9_000, names, [0, 0])
  ok.finalEnded(10_500, false)
  check(ok.report().phase === 'settled' && !ok.report().timedOut && ok.report().settledMs === 10_500 && !ok.watching, '正規の完了')

  const facade = new R4Streaming()
  check(facade.observeBoot(0, names, [1, 1]) === null && facade.bootReport === null, '起動前は何もしない')
  facade.bootStarted(0, () => { throw new Error('破棄済み') })
  facade.observeBoot(0, names, [1, 0])
  check(facade.bootReport?.remaining.length === 1, '状態の取得が失敗しても報告は返す')
  facade.dispose()
  check(!facade.watchingBoot && facade.bootReport === null, 'dispose で手放す')
}

// ---- loadingProgress.ts
{
  check(finalLoadingRatio(0, 50, 50, 0) === 0 && finalLoadingRatio(1, 0, 50, 1) === 1, '進捗は0から1')
  check(finalLoadingRatio(1, 25, 50, 0) > finalLoadingRatio(1, 50, 50, 0), '残作業が減れば進む')
  check(finalLoadingRatio(1, 1, 50, 1) < 0.95, '残作業がある間は95%に届かない')
  check(finalLoadingRatio(0.2, 0, 0, 1) < 0.3, '遅延タスクが残っていれば見かけの0で進めない')

  const real = globalThis.fetch
  const realTimeout = globalThis.setTimeout
  const waits: number[] = []
  ;(globalThis as { setTimeout: unknown }).setTimeout = (f: () => void, ms: number) => { waits.push(ms); queueMicrotask(f) }
  const warn = console.warn
  console.warn = () => {}
  const replies = (list: (() => Response)[]) => {
    const urls: string[] = []
    globalThis.fetch = (async (u: unknown) => { urls.push(String(u)); return list[Math.min(urls.length, list.length) - 1]() }) as typeof fetch
    return urls
  }
  const good = () => new Response('{"a":1}')
  const lost = () => { throw new TypeError('network') }
  const broken = () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.error(new Error('途中で切れた')) } }))
  let u = replies([lost, () => new Response('', { status: 503 }), good])
  let r = await fetchJsonWithProgress<{ a: number }>('x', () => {})
  check(r.ok && r.data!.a === 1 && u.length === 3 && waits.join() === FETCH_RETRY_DELAYS_MS.join(), '切断と503のあと取り直して成功')
  replies([broken, good])
  r = await fetchJsonWithProgress('x', () => {})
  check(r.ok, '受信途中の中断も取り直す')
  u = replies([() => new Response('', { status: 404 })])
  r = await fetchJsonWithProgress('x', () => {})
  check(!r.ok && r.status === 404 && u.length === 1, '404は取り直さない')
  u = replies([lost])
  let threw = false
  await fetchJsonWithProgress('x', () => {}).catch(() => { threw = true })
  check(threw && u.length === 3, '3回とも切断なら失敗として返す（永久に待たない）')
  u = replies([() => new Response('', { status: 404 }), good])
  const n = await fetchNetworkWithProgress<{ a: number }>('road', () => ({ a: 2 }), () => {})
  check(n.ok && n.data!.a === 1 && u.join() === 'road.bin,road.json', 'bin が無ければ json を読む（従来どおり）')
  check(isRetryableStatus(500) && isRetryableStatus(429) && !isRetryableStatus(404), '取り直す応答の区別')
  globalThis.fetch = real
  globalThis.setTimeout = realTimeout
  console.warn = warn
}

// ---- 予約の解放（regionStream.ts への接続差分。未接続なら飛ばす）
if ('releaseReservations' in RegionStream.prototype) {
  const key = (i: number) => `${i}_0`
  const manifest = {
    version: 1, tileSize: 2000, totalEdges: 0, totalAllEdges: 0, coarse: { file: 'c' },
    tiles: Array.from({ length: 12 }, (_, i) => ({ key: key(i), file: key(i), edges: 1, bytes: 1000 })),
  } as unknown as NetworkTilesManifest
  const data = { version: 1, origin: { lat: 0, lon: 0 }, edges: [], points: [] } as unknown as NetworkData
  const loader = new NetworkTileLoader(manifest, async () => structuredClone(data), async () => structuredClone(data))
  await loader.loadCoarse()
  const profile = { tier: 'large', prefetchRadius: 6500, keepRadius: 10400, junctionRadius: 9000, cacheBytes: 1e9, fetchConcurrency: 4, integrationBudgetMs: 4 } as const
  const s = new RegionStream(new RoadNetwork(structuredClone(data)), loader, manifest, new Set(), [], profile, { onIntegrated: () => {}, onEvict: () => {} })
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)) }
  const near = { x: 1000, z: 1000, radius: 500, priority: 1 }
  const far = { x: 13_000, z: 1000, radius: 2500, priority: 5 }
  s.updateDesired([near, far], [], new Set(), 1000, 1000)
  await settle()
  const got = s.stats().fetchedWaiting
  s.updateDesired([near], [], new Set(), 1000, 1000) // 逸脱・圧迫で範囲を狭めた
  const kept = s.stats().retainedTiles
  const released = s.releaseReservations()
  const st = s.stats()
  check(got >= 3 && kept === got - 1 && released === kept && st.retainedTiles === 0 && st.retainedBytes === 0, `範囲外の予約${kept}枚だけを手放す`)
  check(st.fetchedWaiting === 1 && s.releaseReservations() === 0, '必要なタイルは残り、続けて呼んでも何も起きない')
  s.step(1e9, 9)
  check(s.stats().integratedTiles === 1, '残したタイルはそのまま統合できる')
  s.updateDesired([near, far], [], new Set(), 1000, 1000)
  await settle()
  check(s.stats().fetchedWaiting === kept, '手放したタイルも、また必要になれば読み直せる')
  s.dispose()
} else console.log('    releaseReservations: 未接続のため飛ばした')

// ---- Game.ts の並びとのずれ検出
{
  const src = readFileSync(new URL('../apps/client/src/game/Game.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('private enqueueStreamTasks()'), src.indexOf('this.streamTasks = q.slice()'))
  const order = [...body.matchAll(/this\.(\w+)\??\.update\(/g)].map((m) => m[1])
  const uncounted = new Set(['buildingCollider', 'landmarks', 'regSigns', 'countrySigns'])
  check(order.length === STREAM_TASK_NAMES.length && order.every((n, i) => (uncounted.has(n) ? null : n) === STREAM_TASK_NAMES[i]), `周囲${order.length}系統の並びが Game.ts と一致`)
  const connected = src.includes("streaming/r4/index.ts'")
  console.log(`    Game.ts への接続: ${connected ? '済み' : '未接続（docs/r4-opus7-connect.patch）'}`)
}

console.log(failures ? `失敗 ${failures}件` : 'すべて成功')
process.exit(failures ? 1 : 0)
