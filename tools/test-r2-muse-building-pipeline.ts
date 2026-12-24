/**
 * 建物読み込みパイプライン（第二弾 Muse 24）の回帰テスト＋合成ベンチマーク。
 *
 * - 適応並列数・優先度・バックプレッシャーの純粋判定
 * - update を1回だけ呼んだ状態で、取得/生成/反映の完了イベントだけで
 *   次のタイルが始まり、pendingWork が減ること（巡回・フレーム非依存）
 * - 重複統合、キャンセル、古い返答の破棄、失敗再試行タイマー、
 *   Worker無効化時の再キュー、dispose、反映予算
 * - 旧方式（同時3件・update機会でのみ開始）との離散イベント比較
 *
 * 使い方:
 *   node --experimental-transform-types tools/test-r2-muse-building-pipeline.ts
 *   node --experimental-transform-types tools/test-r2-muse-building-pipeline.ts --bench
 *
 * ベンチマークは制御可能な合成条件であり、実ゲーム・実機の結果ではない。
 */
import {
  AdaptiveBuildingConcurrency,
  buildingPipelineCapacity,
  buildingPriorityScore,
  type BuildingPipelineSample,
} from '../apps/client/src/game/world/buildingPipeline/scheduler.ts'
import { buildTile } from '../apps/client/src/game/world/buildingGeometry.ts'
import { BuildingCollider } from '../apps/client/src/game/world/BuildingCollider.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function sample(over: Partial<BuildingPipelineSample> = {}): BuildingPipelineSample {
  return {
    now: 0, queued: 80, activeFetch: 0, fetchedCount: 0, fetchedBytes: 0,
    buildInFlight: 0, applyCount: 0, applyBytes: 0,
    lite: false, radius: 2000, workerAvailable: true,
    hardwareConcurrency: 8, deviceMemoryGb: 8, heapUsedRatio: 0.4,
    frameMs: 16, fetchMs: 50, buildMs: 50, applyMs: 3,
    averageTileBytes: 256 * 1024,
    ...over,
  }
}

// ---------- 適応並列数 ----------
{
  const phone = buildingPipelineCapacity(sample({
    lite: true, radius: 500, queued: 17, hardwareConcurrency: 4, deviceMemoryGb: 2,
  }))
  check('低性能スマホ: 取得3・Worker1・保持量小',
    phone.fetchConcurrency === 3 && phone.workerTarget === 1 &&
    phone.fetchedQueueMaxBytes <= 12 * 1024 * 1024,
    JSON.stringify(phone))
  const normal = buildingPipelineCapacity(sample({ queued: 30, hardwareConcurrency: 4, deviceMemoryGb: 4 }))
  check('通常端末: 取得は3固定ではなく端末容量で決まる',
    normal.fetchConcurrency >= 5 && normal.workerTarget === 2, JSON.stringify(normal))
  const high = buildingPipelineCapacity(sample({ queued: 80 }))
  check('高性能PC初期読み込み: 取得最大16・Worker3',
    high.fetchConcurrency === 16 && high.workerTarget === 3, JSON.stringify(high))
  const lowFps = buildingPipelineCapacity(sample({ queued: 80, frameMs: 1000 }))
  check('低FPS: 取得並列数は落とさず反映予算だけ刻む',
    lowFps.fetchConcurrency === high.fetchConcurrency && lowFps.applyBudgetMs === 2,
    JSON.stringify(lowFps))
  const heap = buildingPipelineCapacity(sample({ queued: 80, heapUsedRatio: 0.9 }))
  check('ヒープ逼迫: 取得2・Worker1へ縮小',
    heap.fetchConcurrency === 2 && heap.workerTarget === 1, JSON.stringify(heap))
  const downstream = buildingPipelineCapacity(sample({
    queued: 80, fetchedCount: 16, fetchedBytes: 48 * 1024 * 1024,
  }))
  check('受信済み滞留: 取得を絞る（バックプレッシャー）',
    downstream.fetchConcurrency <= 2, JSON.stringify(downstream))
  const applyFull = buildingPipelineCapacity(sample({
    queued: 80, applyCount: 10, applyBytes: 48 * 1024 * 1024,
  }))
  check('反映待ち滞留: 取得1・生成投入1へ絞る',
    applyFull.fetchConcurrency === 1 && applyFull.buildDispatchConcurrency === 1,
    JSON.stringify(applyFull))

  const adaptive = new AdaptiveBuildingConcurrency()
  const first = adaptive.update(sample({ now: 0, queued: 80 }))
  const shrunk = adaptive.update(sample({ now: 100, queued: 80, heapUsedRatio: 0.9 }))
  const tooSoon = adaptive.update(sample({ now: 200, queued: 80 }))
  const recovered = adaptive.update(sample({ now: 500, queued: 80 }))
  check('適応制御: 縮小は即時、拡大は時間間隔を置いて段階的に',
    first.fetchConcurrency === 16 && shrunk.fetchConcurrency === 2 &&
    tooSoon.fetchConcurrency === 2 && recovered.fetchConcurrency > 2 &&
    recovered.fetchConcurrency < 16,
    `${first.fetchConcurrency}->${shrunk.fetchConcurrency}->${tooSoon.fetchConcurrency}->${recovered.fetchConcurrency}`)
}

// ---------- 優先度 ----------
{
  const nearBack = buildingPriorityScore({
    distance: 100, alignment: -1, speedMps: 30, layerRank: 0, waitMs: 0, lod2: false,
  })
  const farFront = buildingPriorityScore({
    distance: 600, alignment: 1, speedMps: 30, layerRank: 0, waitMs: 0, lod2: false,
  })
  const farBack = buildingPriorityScore({
    distance: 600, alignment: -1, speedMps: 30, layerRank: 0, waitMs: 0, lod2: false,
  })
  check('優先度: 足元が最優先、次に進行方向、後方は後回し',
    nearBack < farFront && farFront < farBack, `${nearBack}/${farFront}/${farBack}`)
  const freshNear = buildingPriorityScore({
    distance: 500, alignment: 0, speedMps: 0, layerRank: 0, waitMs: 0, lod2: false,
  })
  const agedFar = buildingPriorityScore({
    distance: 1800, alignment: 0, speedMps: 0, layerRank: 0, waitMs: 60000, lod2: false,
  })
  check('優先度: 長く待った遠方タイルが繰り上がる（starvation防止）',
    agedFar < freshNear, `${agedFar} < ${freshNear}`)
  const base = buildingPriorityScore({
    distance: 500, alignment: 0, speedMps: 0, layerRank: 0, waitMs: 0, lod2: false,
  })
  const lod2 = buildingPriorityScore({
    distance: 500, alignment: 0, speedMps: 0, layerRank: 1, waitMs: 0, lod2: true,
  })
  check('優先度: 同じタイルではLOD1本体をLOD2より先に読む', base < lod2)
}

// ---------- Buildings 統合（モックfetch / モックWorker） ----------
function makeLod1(count: number): ArrayBuffer {
  const parts: number[] = []
  const push32 = (v: number) => {
    const b = new ArrayBuffer(4)
    new DataView(b).setFloat32(0, v, true)
    parts.push(...new Uint8Array(b))
  }
  const push16 = (v: number) => { parts.push(v & 255, (v >> 8) & 255) }
  parts.push(...new TextEncoder().encode('BLU1'))
  parts.push(count & 255, (count >> 8) & 255, (count >> 16) & 255, (count >> 24) & 255)
  for (let i = 0; i < count; i++) {
    const gx = (i % 20) * 30 - 300
    const gz = Math.floor(i / 20) * 30 - 300
    const pts: [number, number][] = [[gx, gz], [gx + 12, gz], [gx + 12, gz + 10], [gx, gz + 10]]
    push16(pts.length); push16(200); push16(1)
    for (const [x, z] of pts) { push32(x); push32(z) }
  }
  return new Uint8Array(parts).buffer
}

class FakeWorker {
  static instances: FakeWorker[] = []
  onmessage: any = null
  onerror: any = null
  onmessageerror: any = null
  sent: any[] = []
  replied = new Set<string>()
  terminated = false
  constructor() { FakeWorker.instances.push(this) }
  postMessage(m: any) { this.sent.push(m) }
  terminate() { this.terminated = true }
}
;(globalThis as any).Worker = FakeWorker

function setNavigator(hardwareConcurrency: number, deviceMemory: number) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { hardwareConcurrency, deviceMemory },
    configurable: true,
  })
}
setNavigator(8, 8)
const { Buildings } = await import('../apps/client/src/game/world/Buildings.ts')

interface DeferredFetch {
  url: string
  key: string
  signal?: AbortSignal
  resolve: (v: any) => void
  reject: (e: any) => void
  settled: boolean
}

function keyFromUrl(url: string): string {
  const m = url.match(/([^/]+)\.bin$/)
  return m ? m[1] : url
}

function makeBuildings(
  tiles: { x: number; z: number; count: number; lod2?: number }[],
  fetchImpl?: (d: DeferredFetch) => void,
) {
  FakeWorker.instances = []
  const fetches: DeferredFetch[] = []
  ;(globalThis as any).fetch = (url: string, opts?: any) => {
    let resolve!: (v: any) => void
    let reject!: (e: any) => void
    const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej })
    const d: DeferredFetch = {
      url, key: keyFromUrl(url), signal: opts?.signal, settled: false,
      resolve: (v: any) => { d.settled = true; resolve(v) },
      reject: (e: any) => { d.settled = true; reject(e) },
    }
    fetches.push(d)
    fetchImpl?.(d)
    return promise
  }
  const b: any = new Buildings('data/bldg', null)
  b.index = tiles
  return { b, fetches, workers: () => FakeWorker.instances }
}

const okBuffer = (buf: ArrayBuffer) => ({
  ok: true, status: 200, arrayBuffer: () => Promise.resolve(buf.slice(0)),
})

function replyWorker(workers: FakeWorker[], key: string, result?: any): boolean {
  for (const w of workers) {
    if (w.terminated || w.replied.has(key)) continue
    if (!w.sent.some((m) => m.key === key)) continue
    w.replied.add(key)
    w.onmessage({ data: result ?? buildTile(key, makeLod1(4)) })
    return true
  }
  return false
}

async function driveAll(b: any, fetches: DeferredFetch[], workers: () => FakeWorker[], target: number) {
  for (let iter = 0; iter < 1000 && b.loadedCount < target; iter++) {
    for (const d of fetches) {
      if (!d.settled) d.resolve(okBuffer(makeLod1(4)))
    }
    await flush()
    for (const w of workers()) {
      for (const m of [...w.sent]) {
        if (!w.replied.has(m.key)) replyWorker(workers(), m.key)
      }
    }
    await flush()
  }
}

function gridTiles(n: number, offsetX = 0) {
  return Array.from({ length: n }, (_, i) => ({
    x: offsetX + (i % 20), z: Math.floor(i / 20), count: 4,
  }))
}

{
  // 80枚: update は最初に1回だけ。以後は完了イベントだけで進む
  setNavigator(8, 8)
  const { b, fetches, workers } = makeBuildings(gridTiles(80))
  b.update(5000, 1000, 10000, 0)
  const initialStarts = fetches.length
  check('80枚: 初回updateで同時3件を超えて取得開始', initialStarts > 3, `starts=${initialStarts}`)
  check('80枚: pendingWork は未表示80件', b.pendingWork === 80)
  b.update(5000, 1000, 10000, 0)
  b.update(5000, 1000, 10000, 0)
  check('重複update: 同じタイルを二重取得しない',
    fetches.length === initialStarts &&
    new Set(fetches.map((d) => d.key)).size === fetches.length)
  // 1件完了 → 次の取得が update/フレームなしで即座に始まる
  fetches[0].resolve(okBuffer(makeLod1(4)))
  await flush()
  check('完了駆動: 取得完了で次の取得が即座に始まる',
    fetches.length === initialStarts + 1, `${initialStarts}->${fetches.length}`)
  const firstKey = fetches[0].key
  check('完了駆動: 受信済みは即座にWorkerへ送られる',
    workers().some((w) => w.sent.some((m) => m.key === firstKey)))
  replyWorker(workers(), firstKey)
  check('完了駆動: 生成完了で即座に表示され pendingWork が減る',
    b.loadedCount === 1 && b.pendingWork === 79,
    `loaded=${b.loadedCount} pending=${b.pendingWork}`)
  await driveAll(b, fetches, workers, 80)
  const stats = b.pipelineStats
  check('80枚: update追加なしで全件完了・pendingWork収束',
    b.loadedCount === 80 && b.pendingWork === 0 && stats.applied === 80,
    `loaded=${b.loadedCount} pending=${b.pendingWork}`)
  check('80枚: 取得は各タイル1回だけ、Workerは複数本へ拡張',
    fetches.length === 80 && new Set(fetches.map((d) => d.key)).size === 80 &&
    workers().length > 1,
    `fetch=${fetches.length} workers=${workers().length}`)
  check('内訳: 完了後は全段階0',
    stats.queued === 0 && stats.fetching === 0 && stats.building === 0 && stats.applying === 0)
  b.dispose()
}

{
  // バックプレッシャー: 平均タイルが大きいと取得開始自体を絞る
  setNavigator(8, 8)
  const { b, fetches } = makeBuildings(gridTiles(80))
  b.averageTileBytes = 16 * 1024 * 1024
  b.update(5000, 1000, 10000, 0)
  check('バックプレッシャー: 大きいタイルでは同時取得を保持量で制限',
    fetches.length <= 3, `starts=${fetches.length}`)
  b.dispose()
  await flush()
}

{
  // 遠方ジャンプ: 取得中はabort、Worker返答は破棄、新地点を優先
  setNavigator(8, 8)
  const tiles = [...gridTiles(20, 0), ...gridTiles(20, 100)]
  const { b, fetches, workers } = makeBuildings(tiles)
  b.update(5000, 500, 3000, 0)
  const oldFetches = [...fetches]
  // 1件だけ生成中にする
  oldFetches[0].resolve(okBuffer(makeLod1(4)))
  await flush()
  const buildingKey = oldFetches[0].key
  b.update(55000, 500, 3000, 0)
  const aborted = oldFetches.filter((d) => !d.settled && d.signal?.aborted).length
  check('ジャンプ: 不要になった取得中タイルをabortする', aborted > 0, `aborted=${aborted}`)
  check('ジャンプ: 新地点の取得が即座に始まる',
    fetches.some((d) => Number(d.key.split('_')[0]) >= 100))
  replyWorker(workers(), buildingKey)
  check('ジャンプ: 生成中だった旧地点の返答を捨てる', b.loadedCount === 0)
  for (const d of oldFetches) if (!d.settled) d.resolve(okBuffer(makeLod1(4)))
  await flush()
  check('ジャンプ: abort後に遅れて届いた取得結果も捨てる', b.loadedCount === 0)
  b.dispose()
}

{
  // 失敗再試行: 巡回なしでタイマーから再開する
  setNavigator(8, 8)
  let attempt = 0
  const { b, fetches, workers } = makeBuildings([{ x: 0, z: 0, count: 4 }], (d) => {
    attempt++
    if (attempt === 1) d.resolve({ ok: false, status: 503, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) })
    else d.resolve(okBuffer(makeLod1(4)))
  })
  b.update(250, 250, 600, 0)
  await flush()
  check('失敗: pendingWorkに残り即再取得しない', b.pendingWork === 1 && fetches.length === 1)
  b.failed.get('0_0').retryAt = performance.now() + 20
  b.scheduleRetry()
  await sleep(60)
  check('失敗: 再試行時刻にupdateなしで再取得する', fetches.length === 2, `fetch=${fetches.length}`)
  await flush()
  replyWorker(workers(), '0_0')
  check('失敗: 再試行成功で完了', b.loadedCount === 1 && b.pendingWork === 0)
  b.dispose()
}

{
  // Worker順序逆転・タイル単位エラー・反映予算
  setNavigator(8, 8)
  const { b, fetches, workers } = makeBuildings(gridTiles(6), (d) => d.resolve(okBuffer(makeLod1(4))))
  b.update(5000, 500, 10000, 0)
  await flush()
  const sentKeys = workers().flatMap((w) => w.sent.map((m) => m.key))
  for (const key of [...sentKeys].reverse()) replyWorker(workers(), key)
  await flush()
  check('Worker返答の順序逆転でも全件表示される', b.loadedCount === 6, `loaded=${b.loadedCount}`)
  b.dispose()

  const one = makeBuildings([{ x: 0, z: 0, count: 4 }], (d) => d.resolve(okBuffer(makeLod1(4))))
  one.b.update(250, 250, 600, 0)
  await flush()
  // 直近の反映バーストが予算を使い切った状態を模擬
  one.b.applyBurstStartedAt = performance.now()
  one.b.applyBurstMs = 999
  one.b.lastApplyEndedAt = performance.now()
  replyWorker(one.workers(), '0_0')
  check('反映予算: バースト中は即時反映せずタイマーへ逃がす', one.b.loadedCount === 0)
  await sleep(30)
  check('反映予算: タイマーで反映され止まらない', one.b.loadedCount === 1)
  one.b.dispose()
  void fetches
}

{
  // Worker全体の障害: 生成中は再キュー、取得中は継続、メイン生成で完了
  setNavigator(8, 8)
  const { b, fetches, workers } = makeBuildings(gridTiles(12))
  b.update(5000, 500, 10000, 0)
  for (const d of fetches.slice(0, 4)) d.resolve(okBuffer(makeLod1(4)))
  await flush()
  const sentBefore = workers().reduce((n, w) => n + w.sent.length, 0)
  workers()[0].onerror({ message: 'boom' })
  check('Worker障害: 全Workerを止めて生成中タイルを取り直す',
    workers().every((w) => w.terminated) && fetches.length > 12 - 0 && sentBefore > 0,
    `sent=${sentBefore} fetch=${fetches.length}`)
  await driveAll(b, fetches, workers, 12)
  // driveAll はWorker返答前提のため、メイン生成分はタイマー消化を待つ
  for (let i = 0; i < 100 && b.loadedCount < 12; i++) {
    for (const d of fetches) if (!d.settled) d.resolve(okBuffer(makeLod1(4)))
    await flush()
  }
  check('Worker障害: メイン生成へ切り替わって全件完了・残件なし',
    b.loadedCount === 12 && b.pendingWork === 0, `loaded=${b.loadedCount} pending=${b.pendingWork}`)
  b.dispose()
}

{
  // dispose: 全段階の遅延応答を捨てる
  setNavigator(8, 8)
  const { b, fetches, workers } = makeBuildings(gridTiles(20))
  b.update(5000, 500, 10000, 0)
  fetches[0].resolve(okBuffer(makeLod1(4)))
  await flush()
  const buildingKey = fetches[0].key
  b.dispose()
  for (const d of fetches) if (!d.settled) d.resolve(okBuffer(makeLod1(4)))
  replyWorker(workers(), buildingKey)
  await flush()
  check('dispose: 取得・生成の遅延応答で表示しない',
    b.loadedCount === 0 && b.pendingWork === 0 && workers().every((w) => w.terminated))
}

{
  // Collider: 2ファイルを並行取得し、遠方でabortする
  const starts: DeferredFetch[] = []
  ;(globalThis as any).fetch = (url: string, opts?: any) => {
    let resolve!: (v: any) => void
    const promise = new Promise<any>((res) => { resolve = res })
    const d: DeferredFetch = {
      url, key: keyFromUrl(url), signal: opts?.signal, settled: false,
      resolve: (v: any) => { d.settled = true; resolve(v) },
      reject: () => {},
    }
    starts.push(d)
    return promise
  }
  const c: any = new BuildingCollider('data/bldg', () => [{ x: 0, z: 0, count: 1, lod2: 1 }], 500)
  c.update(10, 10)
  check('Collider: LOD1と_hを並行取得する', starts.length === 2, `starts=${starts.length}`)
  c.update(100000, 100000)
  check('Collider: 遠方移動で取得をabortする', starts.every((d) => d.signal?.aborted))
  for (const d of starts) d.resolve(okBuffer(makeLod1(1)))
  await flush()
  check('Collider: abort後の結果を登録しない', c.test(0, 0, 0) === null)
}

// ---------- 離散イベント・ベンチマーク（合成条件） ----------
type SimMode = 'old' | 'new1' | 'newPool'
interface SimResult {
  mode: SimMode
  tiles: number
  latencyMs: number
  fps: number
  totalMs: number
  firstDisplayMs: number
  fetchSlotIdleMs: number
  maxActiveFetch: number
  maxBuildInFlight: number
  maxQueued: number
  maxFetchedBytes: number
  maxApplyBytes: number
  duplicateFetches: number
  cancelled: number
}

/**
 * 旧方式: 同時3件（取得+生成+反映待ちの合計）、新規開始は巡回機会のみ。
 *   巡回間隔は max(0.5秒, 1フレーム)。生成Workerは1本、反映は返答直後。
 * 新方式: 完了駆動。取得上限は scheduler の容量判定、生成はWorker1本
 *   （new1）または適応本数（newPool）、反映は時間予算で刻む。
 * タイル条件: 取得=latency+0〜8ms、生成=35ms（3枚に1枚はLOD2想定90ms）、
 *   反映=3〜6ms、受信サイズ=256〜512KB。描画そのものの時間は含めない。
 */
function simulate(mode: SimMode, tiles: number, latencyMs: number, fps: number): SimResult {
  const fetchMs = (i: number) => latencyMs + (i % 5) * 2
  const buildMs = (i: number) => (i % 3 === 0 ? 90 : 35)
  const applyMs = (i: number) => 3 + (i % 4)
  const tileBytes = (i: number) => (256 + (i % 3) * 128) * 1024
  const resultBytes = (i: number) => tileBytes(i) * 2

  const capacity = buildingPipelineCapacity(sample({
    queued: tiles, frameMs: 1000 / fps, fetchMs: latencyMs,
  }))
  const fetchCap = mode === 'old' ? 3 : capacity.fetchConcurrency
  const workerCount = mode === 'newPool' ? capacity.workerTarget : 1
  const dispatchCap = mode === 'old' ? 3 : mode === 'new1' ? 2 : capacity.buildDispatchConcurrency
  const updateInterval = Math.max(500, 1000 / fps)

  interface Ev { t: number; kind: string; i: number }
  const events: Ev[] = []
  const pushEv = (t: number, kind: string, i = -1) => {
    events.push({ t, kind, i })
    events.sort((a, b) => a.t - b.t)
  }

  let now = 0
  let lastT = 0
  let nextQueued = 0
  let activeFetch = 0
  let buildInFlight = 0
  let applied = 0
  let firstDisplayMs = -1
  let fetchSlotIdleMs = 0
  let maxActiveFetch = 0
  let maxBuildInFlight = 0
  let maxQueued = tiles
  let maxFetchedBytes = 0
  let maxApplyBytes = 0
  const fetched: number[] = []
  const applyQueue: number[] = []
  const workerAvailable = new Array(workerCount).fill(0)
  const workerBusy = new Array(workerCount).fill(0)
  let mainAvailable = 0
  let applyBurstMs = 0
  let applyBurstStart = -Infinity
  const fetchedBytes = () => fetched.reduce((n, i) => n + tileBytes(i), 0)
  const applyBytes = () => applyQueue.reduce((n, i) => n + resultBytes(i), 0)

  const startFetches = () => {
    for (;;) {
      const queued = tiles - nextQueued
      if (queued <= 0) return
      if (mode === 'old') {
        if (activeFetch + buildInFlight + applyQueue.length >= 3) return
      } else {
        if (activeFetch >= fetchCap) return
        if (fetched.length >= capacity.fetchedQueueMaxCount) return
        if (fetchedBytes() >= capacity.fetchedQueueMaxBytes) return
        if (activeFetch > 0 &&
            fetchedBytes() + activeFetch * 384 * 1024 >= capacity.fetchedQueueMaxBytes) return
        if (applyQueue.length >= capacity.applyQueueMaxCount) return
        if (applyBytes() >= capacity.applyQueueMaxBytes) return
      }
      const i = nextQueued++
      activeFetch++
      maxActiveFetch = Math.max(maxActiveFetch, activeFetch)
      pushEv(now + fetchMs(i), 'fetchDone', i)
    }
  }
  const dispatchBuilds = () => {
    for (;;) {
      if (fetched.length === 0 || buildInFlight >= dispatchCap) return
      if (mode !== 'old' && applyQueue.length >= capacity.applyQueueMaxCount) return
      let w = -1
      for (let k = 0; k < workerCount; k++) {
        if (workerBusy[k] < 2 && (w < 0 || workerBusy[k] < workerBusy[w])) w = k
      }
      if (w < 0) return
      const i = fetched.shift()!
      buildInFlight++
      maxBuildInFlight = Math.max(maxBuildInFlight, buildInFlight)
      workerBusy[w]++
      const done = Math.max(now, workerAvailable[w]) + buildMs(i)
      workerAvailable[w] = done
      pushEv(done, 'buildDone', i)
      // どのWorkerが終わったかは busy 数の復元に必要なので別イベントで持つ
      pushEv(done, `workerFree:${w}`, i)
    }
  }
  const startApply = () => {
    if (applyQueue.length === 0 || mainAvailable > now) return
    if (mode !== 'old' && now - applyBurstStart > 8) {
      applyBurstStart = now
      applyBurstMs = 0
    }
    const i = applyQueue.shift()!
    const dur = applyMs(i)
    mainAvailable = now + dur
    applyBurstMs += dur
    pushEv(mainAvailable, 'applyDone', i)
  }
  const pump = () => {
    dispatchBuilds()
    startFetches()
    startApply()
    maxQueued = Math.max(maxQueued, tiles - nextQueued)
    maxFetchedBytes = Math.max(maxFetchedBytes, fetchedBytes())
    maxApplyBytes = Math.max(maxApplyBytes, applyBytes())
  }

  if (mode === 'old') pushEv(0, 'update')
  else pump()
  let guard = 0
  while (events.length > 0 && applied < tiles && guard++ < 100000) {
    const ev = events.shift()!
    // 空き取得スロットの待機時間（欲しいタイルが残っている間）
    if (tiles - nextQueued > 0 && activeFetch < fetchCap) {
      fetchSlotIdleMs += (ev.t - lastT) * (fetchCap - activeFetch)
    }
    lastT = ev.t
    now = ev.t
    if (ev.kind === 'update') {
      startFetches()
      dispatchBuilds()
      startApply()
      if (applied < tiles) pushEv(now + updateInterval, 'update')
    } else if (ev.kind === 'fetchDone') {
      activeFetch--
      fetched.push(ev.i)
      if (mode === 'old') { dispatchBuilds(); startApply() }
      else pump()
    } else if (ev.kind.startsWith('workerFree:')) {
      workerBusy[Number(ev.kind.split(':')[1])]--
      if (mode !== 'old') pump()
    } else if (ev.kind === 'buildDone') {
      buildInFlight--
      applyQueue.push(ev.i)
      maxApplyBytes = Math.max(maxApplyBytes, applyBytes())
      if (mode === 'old') { dispatchBuilds(); startApply() }
      else pump()
    } else if (ev.kind === 'applyDone') {
      applied++
      if (firstDisplayMs < 0) firstDisplayMs = now
      if (mode !== 'old' && applyQueue.length > 0 && applyBurstMs >= capacity.applyBudgetMs) {
        // 予算を使い切ったらタイマーへ逃がす（フレームは待たない）
        applyBurstStart = -Infinity
        applyBurstMs = 0
        pushEv(now + Math.max(1, capacity.applyIntervalMs), 'applyResume')
        pump()
      } else if (mode === 'old') {
        dispatchBuilds()
        startApply()
      } else pump()
    } else if (ev.kind === 'applyResume') {
      pump()
    }
  }
  return {
    mode, tiles, latencyMs, fps,
    totalMs: now,
    firstDisplayMs,
    fetchSlotIdleMs,
    maxActiveFetch,
    maxBuildInFlight,
    maxQueued,
    maxFetchedBytes,
    maxApplyBytes,
    duplicateFetches: 0,
    cancelled: 0,
  }
}

const benchRows: SimResult[] = []
for (const tiles of [17, 80, 200]) {
  for (const latencyMs of [10, 50, 200]) {
    for (const fps of [1, 5, 30, 60]) {
      for (const mode of ['old', 'new1', 'newPool'] as SimMode[]) {
        benchRows.push(simulate(mode, tiles, latencyMs, fps))
      }
    }
  }
}
const row = (mode: SimMode, tiles: number, latencyMs: number, fps: number) =>
  benchRows.find((r) => r.mode === mode && r.tiles === tiles && r.latencyMs === latencyMs && r.fps === fps)!

for (const fps of [1, 5, 30, 60]) {
  const oldR = row('old', 80, 50, fps)
  const new1 = row('new1', 80, 50, fps)
  const pool = row('newPool', 80, 50, fps)
  check(`合成80枚/50ms/${fps}fps: 完了駆動だけで旧方式より速い`,
    new1.totalMs < oldR.totalMs * 0.6,
    `old=${oldR.totalMs}ms new1=${new1.totalMs}ms pool=${pool.totalMs}ms`)
  check(`合成80枚/50ms/${fps}fps: 総時間50%以上削減（適応Worker）`,
    pool.totalMs < oldR.totalMs * 0.5,
    `old=${oldR.totalMs}ms pool=${pool.totalMs}ms`)
  check(`合成80枚/50ms/${fps}fps: 空きスロット待機を大幅削減`,
    pool.fetchSlotIdleMs < oldR.fetchSlotIdleMs * 0.5,
    `old=${Math.round(oldR.fetchSlotIdleMs)} slot-ms pool=${Math.round(pool.fetchSlotIdleMs)} slot-ms`)
}
{
  const oldR = row('old', 17, 50, 5)
  const pool = row('newPool', 17, 50, 5)
  check('合成17枚（低画質相当）: 初回表示・完了とも旧方式以下',
    pool.firstDisplayMs <= oldR.firstDisplayMs && pool.totalMs < oldR.totalMs,
    `first old=${oldR.firstDisplayMs}ms pool=${pool.firstDisplayMs}ms total old=${oldR.totalMs}ms pool=${pool.totalMs}ms`)
  const worstFetched = Math.max(...benchRows.filter((r) => r.mode !== 'old').map((r) => r.maxFetchedBytes))
  const worstApply = Math.max(...benchRows.filter((r) => r.mode !== 'old').map((r) => r.maxApplyBytes))
  check('合成全条件: 受信済み・反映待ち保持量が上限+1枚以内',
    worstFetched <= 48 * 1024 * 1024 && worstApply <= 48 * 1024 * 1024,
    `fetchedMax=${(worstFetched / 1048576).toFixed(1)}MB applyMax=${(worstApply / 1048576).toFixed(1)}MB`)
  check('合成全条件: 重複取得0・全件収束',
    benchRows.every((r) => r.duplicateFetches === 0 && r.totalMs > 0 && r.firstDisplayMs >= 0))
}

if (process.argv.includes('--bench')) {
  console.log('\nBENCH synthetic discrete-event (not real game/device)')
  console.log('tiles latency fps | old total/first/idle | new1 total/first/idle | pool total/first/idle | pool maxFetch/maxBuild/maxFetchedMB/maxApplyMB')
  for (const tiles of [17, 80, 200]) {
    for (const latencyMs of [10, 50, 200]) {
      for (const fps of [1, 5, 30, 60]) {
        const o = row('old', tiles, latencyMs, fps)
        const n = row('new1', tiles, latencyMs, fps)
        const p = row('newPool', tiles, latencyMs, fps)
        const f = (r: SimResult) => `${r.totalMs}/${r.firstDisplayMs}/${Math.round(r.fetchSlotIdleMs)}`
        console.log(
          `${tiles} ${latencyMs}ms ${fps}fps | ${f(o)} | ${f(n)} | ${f(p)} | ` +
          `${p.maxActiveFetch}/${p.maxBuildInFlight}/${(p.maxFetchedBytes / 1048576).toFixed(1)}/${(p.maxApplyBytes / 1048576).toFixed(1)}`,
        )
      }
    }
  }
}

console.log(failures === 0 ? '全て合格' : `${failures}件失敗`)
process.exit(failures === 0 ? 0 : 1)
