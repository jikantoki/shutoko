/**
 * Web Worker 並列処理基盤（Muse 15）のベンチマーク。
 * 使い方: node tools/bench-r2-workers-pool.ts
 *
 * 測るもの:
 * 1. 各タスクの inline 実行時間（メインスレッド占有の目安）
 * 2. Pool の並列度 1/2/4/8/16（fake worker の遅延シミュレーション。
 *    スケジューラの振り分け効率を見るもので、実CPU並列ではない）
 * 3. Node worker_threads による実並列（ブラウザ Worker の代替計測。
 *    実行環境のコア数を超える並列度は頭打ちになる）
 * 4. 転送量・メモリ使用量の変化
 *
 * 実ブラウザでの FPS / 1% LOW / Long Task は未測定（docs/r2-muse-workers.md）。
 */
import { fakeWorkerFactory } from '../apps/client/src/game/workers/fakeWorker.ts'
import { WorkerPool } from '../apps/client/src/game/workers/pool.ts'
import { encodePoints, executeTask } from '../apps/client/src/game/workers/tasks.ts'

const g = globalThis as unknown as {
  process?: { memoryUsage: () => { rss: number; heapUsed: number }; cwd: () => string }
}
const rssMb = () => (g.process ? Math.round(g.process.memoryUsage().rss / 1024 / 1024) : -1)
const fmt = (ms: number) => `${ms.toFixed(1)}ms`

function benchInline(label: string, kind: string, payload: unknown, bytes: number): number {
  const started = performance.now()
  executeTask(kind, payload)
  const ms = performance.now() - started
  console.log(`inline ${label}: ${fmt(ms)}（入力 ${(bytes / 1024 / 1024).toFixed(1)}MB）`)
  return ms
}

// ---- 1. inline 実行時間 -------------------------------------------------------
console.log(`開始時 RSS ${rssMb()}MB`)
{
  const coords = new Float64Array(2_000_000)
  for (let i = 0; i < coords.length; i++) coords[i] = 139 + (i % 1000) / 1000
  benchInline('座標変換 100万点', 'transformCoords', { coords, matrix: [111000, 0, 0, 91000], origin: [0, 0] }, coords.byteLength)

  const boxes = new Float32Array(50_000 * 6)
  for (let i = 0; i < 50_000; i++) boxes.set([i % 1000, i % 700, 10, 12, 20, 0], i * 6)
  benchInline('箱メッシュ 5万箱', 'buildBoxMesh', { boxes }, boxes.byteLength)

  const points = new Float32Array(200_000 * 2)
  for (let i = 0; i < points.length; i++) points[i] = (i * 7919) % 10000
  benchInline('地点グループ化 20万点', 'groupPointsByCell', { points, cellSize: 250, originX: 0, originZ: 0 }, points.byteLength)

  const n = 500_000
  const buf = encodePoints(new Float32Array(n), new Float32Array(n), new Uint16Array(n), new Uint16Array(n))
  benchInline('地点デコード 50万件', 'decodePoints', { buffer: buf }, buf.byteLength)

  const heights = new Float32Array(1024 * 1024)
  for (let i = 0; i < heights.length; i++) heights[i] = Math.sin(i / 1000) * 50
  benchInline('地形勾配 1024x1024', 'terrainGradient', { heights, width: 1024, height: 1024, cellSize: 10 }, heights.byteLength)
}
console.log(`inline後 RSS ${rssMb()}MB`)

// ---- 2. Pool 並列度（遅延シミュレーション） -------------------------------------
console.log('\nPool 並列度（fake worker・各タスク20ms遅延・64件。スケジューラ効率の計測）')
for (const parallel of [1, 2, 4, 8, 16]) {
  const pool = new WorkerPool({
    workerFactory: fakeWorkerFactory({ latencyMs: 20 }),
    hardwareConcurrency: parallel + 1,
    maxWorkers: parallel,
    memoryBudgetBytes: 1024 * 1024 * 1024,
    perWorkerMemoryBytes: 1024 * 1024,
    maxQueue: 1024,
    deliveryMaxPerTick: Number.POSITIVE_INFINITY,
  })
  const started = performance.now()
  const ps: Promise<unknown>[] = []
  for (let i = 0; i < 64; i++) {
    ps.push(pool.submit('transformCoords', { coords: new Float64Array([i, i]), matrix: [1, 0, 0, 1], origin: [0, 0] }))
  }
  await Promise.all(ps)
  const ms = performance.now() - started
  console.log(`並列${parallel}: ${fmt(ms)}（理論値 ${fmt((64 / parallel) * 20)}、Worker ${pool.stats.workersAlive}本）`)
  await pool.shutdown()
}

// ---- 3. Pool オーバーヘッド（小タスク1000件） -----------------------------------
{
  const pool = new WorkerPool({
    workerFactory: fakeWorkerFactory(),
    hardwareConcurrency: 9,
    maxQueue: 4096,
    deliveryMaxPerTick: Number.POSITIVE_INFINITY,
  })
  const started = performance.now()
  const ps: Promise<unknown>[] = []
  for (let i = 0; i < 1000; i++) {
    ps.push(pool.submit('transformCoords', { coords: new Float64Array([i, i]), matrix: [1, 0, 0, 1], origin: [0, 0] }))
  }
  await Promise.all(ps)
  const ms = performance.now() - started
  console.log(`\n小タスク1000件（fake worker）: ${fmt(ms)}、1件あたり ${(ms / 1000).toFixed(3)}ms、転送 ${pool.stats.transferBytes}B、コピー推定 ${pool.stats.copiedBytesEstimate}B`)
  await pool.shutdown()
}

// ---- 4. 実並列（Node worker_threads） --------------------------------------------
console.log('\n実並列（Node worker_threads、座標変換 合計100万点を16分割）')
try {
  const wt = (await import('node:worker_threads' as string)) as {
    Worker: new (code: string, opts: { eval: boolean; workerData: unknown }) => {
      on: (ev: string, fn: (v: unknown) => void) => void
      postMessage: (v: unknown, transfer?: ArrayBuffer[]) => void
      terminate: () => Promise<number>
    }
  }
  const tasksUrl = new URL('../apps/client/src/game/workers/tasks.ts', import.meta.url).href
  const workerCode = `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const tasks = await import(workerData.tasksUrl);
      parentPort.on('message', (msg) => {
        const { result, transfer } = tasks.executeTask(msg.kind, msg.payload);
        parentPort.postMessage({ id: msg.id, result }, transfer);
      });
      parentPort.postMessage({ ready: true });
    })();
  `
  const totalPoints = 1_000_000
  const chunks = 16
  const perChunk = totalPoints / chunks
  const makeChunk = () => {
    const coords = new Float64Array(perChunk * 2)
    for (let i = 0; i < coords.length; i++) coords[i] = 139 + (i % 1000) / 1000
    return coords
  }
  // inline 基準（同じ16分割を順に実行）
  {
    const started = performance.now()
    for (let c = 0; c < chunks; c++) {
      executeTask('transformCoords', { coords: makeChunk(), matrix: [111000, 0, 0, 91000], origin: [0, 0] })
    }
    console.log(`inline（分割なし相当）: ${fmt(performance.now() - started)}`)
  }
  for (const parallel of [1, 2, 4, 8, 16]) {
    const workers = Array.from({ length: parallel }, () => new wt.Worker(workerCode, { eval: true, workerData: { tasksUrl } }))
    await Promise.all(workers.map((w) => new Promise<void>((resolve) => {
      const onMsg = (v: unknown) => { if ((v as { ready?: boolean }).ready) resolve() }
      w.on('message', onMsg)
    })))
    const started = performance.now()
    let next = 0
    let done = 0
    await new Promise<void>((resolveAll) => {
      const send = (w: (typeof workers)[number]) => {
        if (next >= chunks) return
        const id = next++
        const coords = makeChunk()
        w.postMessage(
          { id, kind: 'transformCoords', payload: { coords, matrix: [111000, 0, 0, 91000], origin: [0, 0] } },
          [coords.buffer as ArrayBuffer],
        )
      }
      for (const w of workers) {
        w.on('message', (v: unknown) => {
          if ((v as { ready?: boolean }).ready) return
          done++
          if (done >= chunks) resolveAll()
          else send(w)
        })
        send(w)
      }
    })
    const ms = performance.now() - started
    console.log(`実並列${parallel}: ${fmt(ms)}（RSS ${rssMb()}MB）`)
    await Promise.all(workers.map((w) => w.terminate()))
  }
} catch (err) {
  console.log(`実並列ベンチは実行できませんでした: ${err instanceof Error ? err.message : String(err)}`)
}
console.log(`終了時 RSS ${rssMb()}MB`)
