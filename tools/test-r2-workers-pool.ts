/**
 * Web Worker 並列処理基盤（Muse 15）の検証。
 * 使い方: node tools/test-r2-workers-pool.ts
 *
 * fake worker（structuredClone transfer で detach 再現）で Pool 全体を検証する。
 * 実ブラウザの Worker 起動・COOP/COEP 下の SAB はここでは検証できない（docs 参照）。
 */
import { BufferPool, OwnedBuffer } from '../apps/client/src/game/workers/bufferPool.ts'
import { FakeWorker, fakeWorkerFactory } from '../apps/client/src/game/workers/fakeWorker.ts'
import { laneForDistance, submitBoxMesh, submitDecodePoints, submitGroupPoints } from '../apps/client/src/game/workers/index.ts'
import { WorkerPool, planWorkerCount } from '../apps/client/src/game/workers/pool.ts'
import { ByteRingBuffer, detectSharedArrayBuffer } from '../apps/client/src/game/workers/sharedRing.ts'
import { encodePoints, executeTask } from '../apps/client/src/game/workers/tasks.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function rejects(p: Promise<unknown>, name: string): Promise<boolean> {
  try {
    await p
    return false
  } catch (e) {
    return e instanceof Error && e.name === name
  }
}
const eqArr = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) < 1e-6)

// ---- Worker 本数の計画 -------------------------------------------------------
check('16コアでも上限8本', planWorkerCount({ hardwareConcurrency: 16 }) === 8)
check('8コアはメイン用1コア残して7本', planWorkerCount({ hardwareConcurrency: 8 }) === 7)
check('2コアは1本', planWorkerCount({ hardwareConcurrency: 2 }) === 1)
check('1コアは0本（inline）', planWorkerCount({ hardwareConcurrency: 1 }) === 0)
check('端末2GBは1本まで', planWorkerCount({ hardwareConcurrency: 8, deviceMemoryGb: 2 }) === 1)
check('端末4GBは2本まで', planWorkerCount({ hardwareConcurrency: 8, deviceMemoryGb: 4 }) === 2)
check('メモリ予算128MB・1本64MBなら2本', planWorkerCount({ hardwareConcurrency: 16, memoryBudgetBytes: 128 * 1024 * 1024 }) === 2)
check('予算不足なら0本', planWorkerCount({ hardwareConcurrency: 16, memoryBudgetBytes: 1024 }) === 0)

// ---- タスク単体の正しさ（参照計算との一致） -----------------------------------
{
  const coords = new Float64Array([139.7, 35.6, 139.8, 35.7])
  const r = executeTask('transformCoords', { coords, matrix: [1000, 0, 0, 1000], origin: [139700, 35600] }).result as { coords: Float32Array }
  check('座標変換', eqArr(r.coords, [0, 0, 100, 100]), Array.from(r.coords).join(','))
}
{
  const points = new Float32Array([0, 0, 10, 10, 150, 0, 160, 10, 10, 150])
  const r = executeTask('groupPointsByCell', { points, cellSize: 100, originX: 0, originZ: 0 }).result as {
    order: Uint32Array; cellKeys: Int32Array; cellOffsets: Uint32Array; cellCount: number
  }
  check('地点グループ化: セル数3', r.cellCount === 3)
  check('地点グループ化: 全点が1回ずつ', eqArr([...r.order].sort((a, b) => a - b), [0, 1, 2, 3, 4]))
  check('地点グループ化: offsets末尾=点数', r.cellOffsets[r.cellCount] === 5)
}
{
  const boxes = new Float32Array([0, 0, 10, 20, 30, 0, 100, 0, 10, 10, 5, 2])
  const r = executeTask('buildBoxMesh', { boxes }).result as { position: Float32Array; normal: Float32Array; index: Uint32Array; boxCount: number }
  check('箱メッシュ: 頂点数', r.position.length === 2 * 24 * 3 && r.index.length === 2 * 36)
  // 上面の法線は +Y、上面の高さは baseY+height
  check('箱メッシュ: 上面法線と高さ', r.normal[1] === 1 && r.position[1] === 30)
  check('箱メッシュ: インデックス範囲内', Math.max(...r.index) < 48)
}
{
  // x方向にだけ傾く平面 h = x（cellSize=1）→ gx=1, gz=0, slope=1
  const heights = new Float32Array([0, 1, 2, 0, 1, 2, 0, 1, 2])
  const r = executeTask('terrainGradient', { heights, width: 3, height: 3, cellSize: 1 }).result as { normals: Float32Array; slope: Float32Array }
  check('地形勾配: slope=1', Math.abs(r.slope[4] - 1) < 1e-6, String(r.slope[4]))
  check('地形勾配: 法線が単位長', Math.abs(Math.hypot(r.normals[12], r.normals[13], r.normals[14]) - 1) < 1e-6)
}
{
  const buf = encodePoints(new Float32Array([1.5, -2]), new Float32Array([3, 4]), new Uint16Array([7, 8]), new Uint16Array([1, 2]))
  const r = executeTask('decodePoints', { buffer: buf }).result as { x: Float32Array; type: Uint16Array; count: number }
  check('地点バイナリデコード', r.count === 2 && r.x[0] === 1.5 && r.type[1] === 8)
}

// ---- Buffer Pool / 所有権 ------------------------------------------------------
{
  const bp = new BufferPool(1024 * 1024)
  const a = bp.acquire(100)
  check('BufferPool: サイズクラス切り上げ', a.byteLength === 256)
  bp.release(a)
  const b = bp.acquire(200)
  check('BufferPool: 再利用', b === a && bp.stats.reused === 1)
  const owned = new OwnedBuffer(new ArrayBuffer(64))
  owned.take()
  let threw = false
  try { owned.take() } catch { threw = true }
  check('OwnedBuffer: 二重takeは例外', threw)
}

// ---- SAB 判定とリングバッファ ---------------------------------------------------
check('SAB判定: isolation無しは不可', !detectSharedArrayBuffer({ hasSharedArrayBuffer: true, hasAtomics: true, crossOriginIsolated: false }).supported)
check('SAB判定: isolation有りは可', detectSharedArrayBuffer({ hasSharedArrayBuffer: true, hasAtomics: true, crossOriginIsolated: true }).supported)
{
  const ring = new ByteRingBuffer(64, true)
  check('リング: push/pop一致', ring.tryPush(new Uint8Array([1, 2, 3])) && eqArr(ring.tryPop() ?? [], [1, 2, 3]))
  // 折り返しを跨ぐ
  for (let i = 0; i < 20; i++) {
    ring.tryPush(new Uint8Array([i, i, i, i, i, i, i, i]))
    const got = ring.tryPop()
    if (!got || got[0] !== i) { check('リング: 折り返し', false, `i=${i}`); break }
    if (i === 19) check('リング: 折り返し', true)
  }
  const full = new ByteRingBuffer(64)
  let pushed = 0
  while (full.tryPush(new Uint8Array(16))) pushed++
  check('リング: 満杯でfalse（ブロックしない）', pushed >= 1 && pushed <= 3, `pushed=${pushed}`)
  const wrapped = ByteRingBuffer.wrap(ring.buffer)
  ring.tryPush(new Uint8Array([9]))
  check('リング: wrap経由で読める', eqArr(wrapped.tryPop() ?? [], [9]))
}

// ---- Pool: 基本動作と結果一致 ---------------------------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory(), hardwareConcurrency: 8 })
  const boxes = new Float32Array([0, 0, 10, 10, 20, 0])
  const expected = executeTask('buildBoxMesh', { boxes: boxes.slice() }).result as { position: Float32Array }
  const got = await submitBoxMesh(pool, { boxes })
  check('Pool: Worker経由の結果がinlineと一致', eqArr(got.position, expected.position))
  check('Pool: transferで入力がdetachされる', boxes.buffer.byteLength === 0)
  check('Pool: 転送量が計測される', pool.stats.transferBytes > 0, `${pool.stats.transferBytes}B`)
  check('Pool: 処理時間予測が更新される', pool.estimateMs('buildBoxMesh') > 0)
  // 二重転送の防止
  const buf = new ArrayBuffer(48)
  const p1 = pool.submit('decodePoints', { buffer: buf }, { transfer: [buf] })
  const p2 = pool.submit('decodePoints', { buffer: buf }, { transfer: [buf] })
  check('Pool: 同じバッファの二重転送を拒否', await rejects(p2, 'Error'))
  await p1
  await pool.shutdown()
}

// ---- Pool: 優先度と aging -------------------------------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 30 }), hardwareConcurrency: 2 })
  const order: string[] = []
  const mk = (label: string, lane: 'background' | 'visible' | 'critical') =>
    pool.submit('transformCoords', { coords: new Float64Array([1, 2]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { lane })
      .then(() => order.push(label))
  const blocker = mk('blocker', 'critical')
  const bg = mk('background', 'background')
  const vis = mk('visible', 'visible')
  await Promise.all([blocker, bg, vis])
  check('優先度: visibleがbackgroundより先', order.join(',') === 'blocker,visible,background', order.join(','))
  await pool.shutdown()
}
{
  let fakeNow = 0
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 30 }), hardwareConcurrency: 2, now: () => fakeNow })
  const order: string[] = []
  const mk = (label: string, lane: 'background' | 'visible' | 'critical') =>
    pool.submit('transformCoords', { coords: new Float64Array([1, 2]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { lane })
      .then(() => order.push(label))
  const blocker = mk('blocker', 'critical')
  const bg = mk('background', 'background')
  fakeNow += 5000 // background が長く待ったことにする（aging）
  const vis = mk('visible', 'visible')
  await Promise.all([blocker, bg, vis])
  check('aging: 長く待った低優先度が飢餓しない', order.join(',') === 'blocker,background,visible', order.join(','))
  await pool.shutdown()
}
check('レーン判定', laneForDistance(100, true) === 'visible' && laneForDistance(3000, false) === 'prefetch' && laneForDistance(9000, false) === 'background')

// ---- Pool: dedupe / キャンセル / 世代 --------------------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 20 }), hardwareConcurrency: 4 })
  const payload = () => ({ points: new Float32Array([0, 0, 10, 10]), cellSize: 100, originX: 0, originZ: 0 })
  const a = submitGroupPoints(pool, payload(), { dedupeKey: 'tile:1' })
  const b = submitGroupPoints(pool, payload(), { dedupeKey: 'tile:1' })
  const [ra, rb] = await Promise.all([a, b])
  check('dedupe: 統合されて同じ結果', ra === rb && pool.stats.deduped === 1)

  // 待機中キャンセル
  const pool1 = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 40 }), hardwareConcurrency: 2 })
  const blocker = pool1.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  const ac = new AbortController()
  const queued = pool1.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { signal: ac.signal })
  ac.abort()
  check('キャンセル: 待機中はAbortError', await rejects(queued, 'AbortError'))
  await blocker
  // 実行中キャンセル（結果破棄、Poolは壊れない）
  const ac2 = new AbortController()
  const running = pool1.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { signal: ac2.signal })
  ac2.abort()
  check('キャンセル: 実行中もAbortError', await rejects(running, 'AbortError'))
  const after = await pool1.submit<{ count: number }>('transformCoords', { coords: new Float64Array([3, 4]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('キャンセル後もPoolが使える', after.count === 1)
  await pool1.shutdown()

  // 世代管理（長距離ジャンプ相当）
  const pool2 = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 30 }), hardwareConcurrency: 2 })
  const oldRunning = pool2.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { generation: 0 })
  const oldQueued = pool2.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { generation: 0 })
  pool2.setGeneration(1)
  check('世代: 待機中の旧世代は破棄', await rejects(oldQueued, 'StaleGenerationError'))
  check('世代: 実行中の旧世代は完了時に破棄', await rejects(oldRunning, 'StaleGenerationError'))
  check('世代: 旧世代の新規投入も拒否', await rejects(
    pool2.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { generation: 0 }),
    'StaleGenerationError',
  ))
  const fresh = await pool2.submit<{ count: number }>('transformCoords', { coords: new Float64Array([1, 1]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('世代: 新世代は通常処理', fresh.count === 1)
  await pool2.shutdown()
  await pool.shutdown()
}

// ---- Pool: バックプレッシャー / メモリ予算 ---------------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 50 }), hardwareConcurrency: 2, maxQueue: 2, backpressure: 'reject' })
  const mk = () => pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  const ps = [mk(), mk(), mk()] // 1実行 + 2待機で満杯
  check('バックプレッシャー: 上限超過を拒否', await rejects(mk(), 'BackpressureError'))
  await Promise.all(ps)
  await pool.shutdown()
}
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 50 }), hardwareConcurrency: 2, maxQueue: 1, backpressure: 'drop-lowest' })
  const blocker = pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { lane: 'critical' })
  const low = pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { lane: 'background' })
  const high = pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { lane: 'critical' })
  check('バックプレッシャー: 低優先度を落として高優先度を通す', await rejects(low, 'BackpressureError'))
  await Promise.all([blocker, high])
  await pool.shutdown()
}
{
  // メモリ予算 100B・各タスク 60B → Worker が4本あっても同時実行は1件
  const pool = new WorkerPool({
    workerFactory: fakeWorkerFactory({ latencyMs: 30 }),
    hardwareConcurrency: 16, maxWorkers: 4,
    memoryBudgetBytes: 100, perWorkerMemoryBytes: 10,
  })
  const mk = () => pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { memoryBytes: 60 })
  const ps = [mk(), mk(), mk(), mk()]
  check('メモリ予算: 同時実行が予算内に絞られる', pool.stats.running === 1 && pool.stats.queued === 3,
    `running=${pool.stats.running} queued=${pool.stats.queued}`)
  await Promise.all(ps)
  check('メモリ予算: ピークが予算内', pool.stats.peakInFlightMemoryBytes <= 100, `${pool.stats.peakInFlightMemoryBytes}B`)
  await pool.shutdown()
}

// ---- Pool: Worker 障害・例外・タイムアウト ---------------------------------------
{
  const made: FakeWorker[] = []
  const pool = new WorkerPool({
    workerFactory: () => { const w = new FakeWorker({ latencyMs: 30 }); made.push(w); return w },
    hardwareConcurrency: 4,
  })
  const retryable = pool.submit<{ count: number }>('transformCoords',
    { coords: new Float64Array([1, 2]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { retryable: true })
  await sleep(5)
  made[0].crash()
  const r = await retryable
  check('Worker障害: retryableは再投入されて完了', r.count === 1 && pool.stats.workerRestarts >= 1)

  const notRetryable = pool.submit('transformCoords',
    { coords: new Float64Array([1, 2]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  await sleep(5)
  pool.debugTerminateWorker()
  check('Worker障害: 非retryableはWorkerCrashError', await rejects(notRetryable, 'WorkerCrashError'))
  const after = await pool.submit<{ count: number }>('transformCoords',
    { coords: new Float64Array([1, 2]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('Worker障害: 再生成されて以降も使える', after.count === 1)
  await pool.shutdown()
}
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 60 }), hardwareConcurrency: 4 })
  check('タスク例外: 隔離されて他へ波及しない', await rejects(
    pool.submit('terrainGradient', { heights: new Float32Array(2), width: 10, height: 10, cellSize: 1 }), 'Error'))
  check('タイムアウト', await rejects(
    pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { timeoutMs: 10 }),
    'TaskTimeoutError'))
  const ok = await pool.submit<{ count: number }>('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('例外・タイムアウト後も使える', ok.count === 1)
  await pool.shutdown()
}

// ---- Pool: inline フォールバック ---------------------------------------------------
{
  const pool = new WorkerPool({ workerFactory: null, hardwareConcurrency: 8 })
  const buf = encodePoints(new Float32Array([5]), new Float32Array([6]), new Uint16Array([1]), new Uint16Array([0]))
  const r = await submitDecodePoints(pool, { buffer: buf })
  check('inline: Worker無しでも同じ結果', r.count === 1 && r.x[0] === 5 && pool.stats.inlineFallback)
  await pool.shutdown()
  const pool2 = new WorkerPool({ workerFactory: () => { throw new Error('Worker不可') }, hardwareConcurrency: 8 })
  const r2 = await pool2.submit<{ count: number }>('transformCoords', { coords: new Float64Array([1, 1]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('inline: Worker生成失敗でも落ちない', r2.count === 1 && pool2.stats.inlineFallback)
  await pool2.shutdown()
}

// ---- Pool: 大量タスク・連続キャンセル・過剰並列の上限 -------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory(), hardwareConcurrency: 16, maxQueue: 4096 })
  const N = 1200
  const ps: Promise<{ coords: Float32Array }>[] = []
  for (let i = 0; i < N; i++) {
    ps.push(pool.submit('transformCoords', { coords: new Float64Array([i, i * 2]), matrix: [1, 0, 0, 1], origin: [0, 0] }))
  }
  check('過剰並列防止: Workerは上限8本まで', pool.stats.workersAlive <= 8, `${pool.stats.workersAlive}本`)
  const results = await Promise.all(ps)
  const sum = results.reduce((s, r) => s + r.coords[0], 0)
  check('大量タスク: 1200件全て正しく完了', sum === (N - 1) * N / 2, `sum=${sum}`)
  await pool.shutdown()
}
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory({ latencyMs: 30 }), hardwareConcurrency: 2, maxQueue: 512 })
  const blocker = pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  const controllers: AbortController[] = []
  const ps: Promise<unknown>[] = []
  for (let i = 0; i < 100; i++) {
    const ac = new AbortController()
    controllers.push(ac)
    ps.push(pool.submit('transformCoords', { coords: new Float64Array([i, i]), matrix: [1, 0, 0, 1], origin: [0, 0] }, { signal: ac.signal }).catch((e: Error) => e.name))
  }
  for (const ac of controllers) ac.abort()
  const names = await Promise.all(ps)
  check('連続キャンセル: 100件全てAbortError', names.every((n) => n === 'AbortError') && pool.stats.cancelled === 100)
  await blocker
  await pool.shutdown()
}

// ---- Pool: アイドル停止と正常終了 ---------------------------------------------------
{
  const pool = new WorkerPool({ workerFactory: fakeWorkerFactory(), hardwareConcurrency: 8, idleTimeoutMs: 30 })
  await pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] })
  check('アイドル前はWorker生存', pool.stats.workersAlive >= 1)
  await sleep(90)
  check('アイドルWorkerは停止する', pool.stats.workersAlive === 0)
  await pool.shutdown()
  check('終了後は投入できない', await rejects(
    pool.submit('transformCoords', { coords: new Float64Array([0, 0]), matrix: [1, 0, 0, 1], origin: [0, 0] }), 'Error'))
}

console.log(failures === 0 ? '全て合格' : `${failures}件失敗`)
if (failures > 0) throw new Error(`${failures}件のテストが失敗しました`)
