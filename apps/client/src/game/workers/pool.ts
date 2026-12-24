/**
 * Worker Pool + タスクスケジューラー。
 *
 * - Worker は必要になった分だけ遅延生成し、再利用する（起動コスト削減）
 * - 優先度（レーン・画面内・距離）＋ aging で飢餓を防ぐ
 * - dedupe / キャンセル（AbortSignal）/ 世代管理 / バックプレッシャー
 * - メモリ予算で同時実行を絞る。Worker が使えない環境では inline 実行
 * - 結果の配送を tick ごとに分散し、メインスレッドの集中を避ける
 * - Worker 障害時は再生成し、retryable なタスクだけ再投入する
 */
import { OwnedBuffer } from './bufferPool.ts'
import { executeTask } from './tasks.ts'
import {
  BackpressureError,
  LANE_PRIORITY,
  StaleGenerationError,
  TaskTimeoutError,
  WorkerCrashError,
  abortError,
  estimateBytes,
  isDetached,
  type TaskOptions,
  type WorkerFactory,
  type WorkerLike,
  type WorkerResponse,
} from './types.ts'

export interface WorkerPlanInput {
  hardwareConcurrency?: number
  deviceMemoryGb?: number | null
  /** Pool 全体で使ってよいメモリ予算(byte)。 */
  memoryBudgetBytes?: number
  /** Worker 1本あたりの見込みメモリ(byte)。既定 64MB。 */
  perWorkerMemoryBytes?: number
  maxWorkers?: number
  /** メインスレッド＋描画用に残すコア数。既定 1。 */
  reserveCores?: number
}

/**
 * Worker 本数を決める純粋関数。
 * コア数・端末メモリ・予算のうち最も厳しい制約に合わせ、上限 8 本。
 * スマホ（コア少・メモリ少）では 1〜2 本、使えない場合は 0（inline）。
 */
export function planWorkerCount(input: WorkerPlanInput): number {
  const cores = Math.max(1, Math.floor(input.hardwareConcurrency ?? 4))
  const reserve = input.reserveCores ?? 1
  let byCores = Math.max(0, cores - reserve)
  // 低メモリ端末では Worker 自体のヒープが負担になるため絞る
  const mem = input.deviceMemoryGb
  if (mem !== null && mem !== undefined && Number.isFinite(mem)) {
    if (mem <= 2) byCores = Math.min(byCores, 1)
    else if (mem <= 4) byCores = Math.min(byCores, 2)
    else if (mem <= 6) byCores = Math.min(byCores, 4)
  }
  let byBudget = Number.POSITIVE_INFINITY
  if (input.memoryBudgetBytes !== undefined) {
    const per = input.perWorkerMemoryBytes ?? 64 * 1024 * 1024
    byBudget = Math.floor(input.memoryBudgetBytes / Math.max(1, per))
  }
  const cap = input.maxWorkers ?? 8
  return Math.max(0, Math.min(byCores, byBudget, cap))
}

export interface PoolOptions extends WorkerPlanInput {
  /** Worker 生成関数。null/省略かつブラウザ Worker 不可なら inline 実行。 */
  workerFactory?: WorkerFactory | null
  /** キュー上限。既定 512。 */
  maxQueue?: number
  /** キュー満杯時の方針。'drop-lowest' は低優先度を落として高優先度を通す。 */
  backpressure?: 'reject' | 'drop-lowest'
  /** 待機1msあたりの優先度加算（aging）。既定 0.5、上限 +800（約1.6秒待てば background でも visible を追い越す）。 */
  agingPerMs?: number
  /** アイドル Worker を止めるまでの時間(ms)。0 で止めない。既定 30秒。 */
  idleTimeoutMs?: number
  /** 常に残す Worker 本数。既定 0。 */
  minWorkers?: number
  /** 1 tick で配送する結果の上限。既定 16。Infinity で分散なし。 */
  deliveryMaxPerTick?: number
  /** 1 tick の配送に使う時間予算(ms)。既定 4。 */
  deliveryBudgetMs?: number
  /** retryable タスクの最大再試行回数。既定 1。 */
  maxRetries?: number
  /** 予測待ち時間がこれを超えたら prefetch/background を拒否する(ms)。 */
  maxPredictedWaitMs?: number
  /** テスト用に時刻を差し替える。 */
  now?: () => number
}

export interface PoolStats {
  submitted: number
  completed: number
  failed: number
  cancelled: number
  deduped: number
  droppedBackpressure: number
  staleDiscarded: number
  workerRestarts: number
  inlineFallback: boolean
  workersAlive: number
  queued: number
  running: number
  peakQueued: number
  peakInFlightMemoryBytes: number
  transferBytes: number
  copiedBytesEstimate: number
  generation: number
}

interface Entry {
  id: number
  kind: string
  payload: unknown
  transfer: ArrayBuffer[]
  basePriority: number
  lane: string
  enqueuedAt: number
  generation: number
  memoryBytes: number
  retryable: boolean
  attempts: number
  dedupeKey?: string
  settled: boolean
  cancelled: boolean
  resolve: (value: never) => void
  reject: (err: unknown) => void
  timeoutTimer?: ReturnType<typeof setTimeout>
  abortListener?: () => void
  signal?: AbortSignal
}

interface Slot {
  id: number
  worker: WorkerLike | null // null は inline スロット
  entry: Entry | null
  idleTimer?: ReturnType<typeof setTimeout>
}

export class WorkerPool {
  private options: PoolOptions
  private now: () => number
  private maxWorkers: number
  private memoryBudgetBytes: number
  private queue: Entry[] = []
  private slots: Slot[] = []
  private nextId = 1
  private nextSlotId = 1
  private generation = 0
  private dedupe = new Map<string, Entry>()
  private ema = new Map<string, { ms: number; count: number }>()
  private deliveryQueue: { entry: Entry; value: unknown }[] = []
  private deliveryScheduled = false
  private transferredOnce = new WeakSet<ArrayBuffer>()
  private inlineMode: boolean
  private shuttingDown = false
  private shutdownWaiters: (() => void)[] = []
  private counters = {
    submitted: 0, completed: 0, failed: 0, cancelled: 0, deduped: 0,
    droppedBackpressure: 0, staleDiscarded: 0, workerRestarts: 0,
    peakQueued: 0, peakInFlightMemoryBytes: 0,
    transferBytes: 0, copiedBytesEstimate: 0,
  }

  constructor(options: PoolOptions = {}) {
    this.options = options
    this.now = options.now ?? (() => performance.now())
    this.memoryBudgetBytes = options.memoryBudgetBytes ?? 256 * 1024 * 1024
    const planned = planWorkerCount({ ...options, memoryBudgetBytes: this.memoryBudgetBytes })
    this.maxWorkers = planned
    this.inlineMode = !options.workerFactory || planned === 0
    if (this.inlineMode) this.maxWorkers = 1 // inline スロット1本
  }

  get stats(): PoolStats {
    return {
      ...this.counters,
      inlineFallback: this.inlineMode,
      workersAlive: this.slots.filter((s) => s.worker !== null).length,
      queued: this.queue.length,
      running: this.slots.filter((s) => s.entry !== null).length,
      generation: this.generation,
    }
  }

  /** メモリ予算を変更する（memoryGuard の劣化段階などから呼ぶ想定）。 */
  setMemoryBudget(bytes: number): void {
    this.memoryBudgetBytes = Math.max(0, bytes)
    if (!this.inlineMode) {
      const planned = planWorkerCount({ ...this.options, memoryBudgetBytes: this.memoryBudgetBytes })
      this.maxWorkers = Math.max(1, planned)
    }
    this.dispatch()
  }

  /**
   * 世代を進める。古い世代の待機タスクは即破棄し、実行中は完了時に破棄する。
   * 長距離ジャンプ・タイル範囲の大幅変更時に呼ぶ。
   */
  setGeneration(generation: number): void {
    if (generation <= this.generation) return
    this.generation = generation
    const kept: Entry[] = []
    for (const entry of this.queue) {
      if (entry.generation < generation) {
        this.counters.staleDiscarded++
        this.settleReject(entry, new StaleGenerationError())
      } else {
        kept.push(entry)
      }
    }
    this.queue = kept
  }

  /** 種別ごとの処理時間予測(ms)。実測 EMA、未計測は 10ms とみなす。 */
  estimateMs(kind: string): number {
    return this.ema.get(kind)?.ms ?? 10
  }

  /** キュー全体の予測待ち時間(ms)。 */
  predictedWaitMs(): number {
    const total = this.queue.reduce((sum, e) => sum + this.estimateMs(e.kind), 0)
    return total / Math.max(1, this.maxWorkers)
  }

  submit<R>(kind: string, payload: unknown, options: TaskOptions & { transfer?: (ArrayBuffer | OwnedBuffer)[] } = {}): Promise<R> {
    if (this.shuttingDown) return Promise.reject(new Error('WorkerPool は終了処理中です'))
    if (options.signal?.aborted) return Promise.reject(abortError())
    const generation = options.generation ?? this.generation
    if (generation < this.generation) {
      this.counters.staleDiscarded++
      return Promise.reject(new StaleGenerationError())
    }
    if (options.dedupeKey) {
      const existing = this.dedupe.get(options.dedupeKey)
      if (existing && !existing.settled) {
        this.counters.deduped++
        return existingPromise<R>(existing)
      }
    }
    // バックプレッシャー判定（バッファ所有権を取る前に行い、拒否時は呼び側に残す）
    const basePriority = this.basePriority(options)
    const maxQueue = this.options.maxQueue ?? 512
    if (this.queue.length >= maxQueue) {
      const policy = this.options.backpressure ?? 'drop-lowest'
      const lowest = this.lowestQueued()
      if (policy === 'drop-lowest' && lowest && basePriority > this.effectivePriority(lowest)) {
        this.queue = this.queue.filter((e) => e !== lowest)
        this.counters.droppedBackpressure++
        this.settleReject(lowest, new BackpressureError('より優先度の高いタスクに押し出されました'))
      } else {
        this.counters.droppedBackpressure++
        return Promise.reject(new BackpressureError())
      }
    }
    const lane = options.lane ?? 'near'
    if (
      this.options.maxPredictedWaitMs !== undefined &&
      (lane === 'prefetch' || lane === 'background') &&
      this.predictedWaitMs() > this.options.maxPredictedWaitMs
    ) {
      this.counters.droppedBackpressure++
      return Promise.reject(new BackpressureError('予測待ち時間が上限を超えています'))
    }

    // 転送バッファの所有権チェック（二重転送・detach 済みをここで弾く）
    let transfer: ArrayBuffer[]
    try {
      transfer = this.takeTransferBuffers(options.transfer ?? [])
    } catch (err) {
      return Promise.reject(err)
    }
    const transferBytes = transfer.reduce((s, b) => s + b.byteLength, 0)
    this.counters.transferBytes += transferBytes
    this.counters.copiedBytesEstimate += Math.max(0, estimateBytes(payload) - transferBytes)
    this.counters.submitted++

    let resolveFn: (value: never) => void = () => {}
    let rejectFn: (err: unknown) => void = () => {}
    const promise = new Promise<R>((resolve, reject) => {
      resolveFn = resolve as (value: never) => void
      rejectFn = reject
    })
    const entry: Entry = {
      id: this.nextId++,
      kind,
      payload,
      transfer,
      basePriority,
      lane,
      enqueuedAt: this.now(),
      generation,
      memoryBytes: options.memoryBytes ?? Math.max(estimateBytes(payload), transferBytes),
      retryable: options.retryable ?? false,
      attempts: 0,
      dedupeKey: options.dedupeKey,
      settled: false,
      cancelled: false,
      resolve: resolveFn,
      reject: rejectFn,
      signal: options.signal,
    }
    ;(entry as Entry & { promise?: Promise<unknown> }).promise = promise
    if (options.dedupeKey) this.dedupe.set(options.dedupeKey, entry)
    if (options.signal) {
      const listener = () => this.cancelEntry(entry)
      entry.abortListener = listener
      options.signal.addEventListener('abort', listener, { once: true })
    }
    if (options.timeoutMs && options.timeoutMs > 0) {
      entry.timeoutTimer = setTimeout(() => {
        if (!entry.settled) {
          entry.cancelled = true
          this.removeQueued(entry)
          this.counters.failed++
          this.settleReject(entry, new TaskTimeoutError())
        }
      }, options.timeoutMs)
    }
    this.queue.push(entry)
    this.counters.peakQueued = Math.max(this.counters.peakQueued, this.queue.length)
    this.dispatch()
    return promise
  }

  /** テスト・障害注入用: Worker を1本強制終了し、障害経路を通す。 */
  debugTerminateWorker(): boolean {
    const slot = this.slots.find((s) => s.worker !== null && s.entry !== null) ?? this.slots.find((s) => s.worker !== null)
    if (!slot) return false
    this.handleCrash(slot, 'debugTerminateWorker')
    return true
  }

  /**
   * 終了する。graceful=true は実行中を終えてから、false は即座に止める。
   * 待機中タスクはどちらでも破棄する。
   */
  async shutdown(graceful = true): Promise<void> {
    this.shuttingDown = true
    for (const entry of this.queue) this.settleReject(entry, abortError())
    this.queue = []
    if (!graceful) {
      for (const slot of this.slots) {
        if (slot.entry) this.settleReject(slot.entry, abortError())
        slot.entry = null
        slot.worker?.terminate()
      }
      this.slots = []
      return
    }
    if (this.slots.some((s) => s.entry !== null)) {
      await new Promise<void>((resolve) => this.shutdownWaiters.push(resolve))
    }
    for (const slot of this.slots) {
      if (slot.idleTimer) clearTimeout(slot.idleTimer)
      slot.worker?.terminate()
    }
    this.slots = []
  }

  // ---- 内部 ---------------------------------------------------------------

  private basePriority(options: TaskOptions): number {
    let p = options.priority ?? LANE_PRIORITY[options.lane ?? 'near']
    if (options.visible) p += 150
    if (options.distanceM !== undefined) p += Math.max(0, 200 - options.distanceM / 10)
    return p
  }

  private effectivePriority(entry: Entry): number {
    const waited = Math.max(0, this.now() - entry.enqueuedAt)
    const aging = Math.min(800, waited * (this.options.agingPerMs ?? 0.5))
    return entry.basePriority + aging
  }

  private lowestQueued(): Entry | null {
    let lowest: Entry | null = null
    for (const e of this.queue) {
      if (!lowest || this.effectivePriority(e) < this.effectivePriority(lowest)) lowest = e
    }
    return lowest
  }

  private takeTransferBuffers(list: (ArrayBuffer | OwnedBuffer)[]): ArrayBuffer[] {
    const out: ArrayBuffer[] = []
    for (const item of list) {
      const buf = item instanceof OwnedBuffer ? item.take() : item
      if (out.includes(buf)) throw new Error('同じバッファを二重に転送しようとしています')
      if (this.transferredOnce.has(buf)) throw new Error('転送済みバッファを再転送しようとしています')
      if (isDetached(buf)) throw new Error('detach 済みバッファは転送できません')
      this.transferredOnce.add(buf)
      out.push(buf)
    }
    return out
  }

  private inFlightMemory(): number {
    return this.slots.reduce((s, slot) => s + (slot.entry?.memoryBytes ?? 0), 0)
  }

  private dispatch(): void {
    if (this.shuttingDown) return
    while (this.queue.length > 0) {
      const slot = this.acquireSlot()
      if (!slot) return
      // 優先度最大のタスクを選ぶ（メモリ予算に入るもの優先）。
      // aging で優先度が時間変化するため固定ヒープは使わず線形走査する。
      // キュー上限（既定512）に対して O(n) で十分軽い。
      const inFlight = this.inFlightMemory()
      let entry: Entry | undefined
      let bestPriority = Number.NEGATIVE_INFINITY
      for (const e of this.queue) {
        if (inFlight !== 0 && inFlight + e.memoryBytes > this.memoryBudgetBytes) continue
        const p = this.effectivePriority(e)
        if (p > bestPriority) {
          bestPriority = p
          entry = e
        }
      }
      if (!entry) {
        this.releaseSlot(slot)
        return
      }
      this.queue = this.queue.filter((e) => e !== entry)
      this.runOnSlot(slot, entry)
    }
  }

  private acquireSlot(): Slot | null {
    const idle = this.slots.find((s) => s.entry === null)
    if (idle) {
      if (idle.idleTimer) clearTimeout(idle.idleTimer)
      idle.idleTimer = undefined
      return idle
    }
    if (this.slots.length >= this.maxWorkers) return null
    if (this.inlineMode) {
      const slot: Slot = { id: this.nextSlotId++, worker: null, entry: null }
      this.slots.push(slot)
      return slot
    }
    try {
      const worker = (this.options.workerFactory as WorkerFactory)()
      const slot: Slot = { id: this.nextSlotId++, worker, entry: null }
      worker.onmessage = (ev) => this.onWorkerMessage(slot, ev.data)
      worker.onerror = (ev) => this.handleCrash(slot, ev.message ?? 'Worker error')
      if ('onmessageerror' in worker) {
        worker.onmessageerror = () => this.handleCrash(slot, 'Worker message error')
      }
      this.slots.push(slot)
      return slot
    } catch {
      // Worker を作れない環境は inline へ切り替える（以後は試さない）
      this.inlineMode = true
      this.maxWorkers = 1
      const slot: Slot = { id: this.nextSlotId++, worker: null, entry: null }
      this.slots.push(slot)
      return slot
    }
  }

  private releaseSlot(slot: Slot): void {
    slot.entry = null
    const idleTimeout = this.options.idleTimeoutMs ?? 30_000
    if (slot.worker && idleTimeout > 0) {
      slot.idleTimer = setTimeout(() => {
        if (slot.entry === null && this.slots.length > (this.options.minWorkers ?? 0)) {
          slot.worker?.terminate()
          this.slots = this.slots.filter((s) => s !== slot)
        }
      }, idleTimeout)
      const t = slot.idleTimer as unknown as { unref?: () => void }
      if (typeof t.unref === 'function') t.unref()
    }
    if (this.shuttingDown && !this.slots.some((s) => s.entry !== null)) {
      for (const w of this.shutdownWaiters.splice(0)) w()
    }
  }

  private runOnSlot(slot: Slot, entry: Entry): void {
    slot.entry = entry
    entry.attempts++
    this.counters.peakInFlightMemoryBytes = Math.max(
      this.counters.peakInFlightMemoryBytes,
      this.inFlightMemory(),
    )
    if (slot.worker) {
      try {
        slot.worker.postMessage(
          { id: entry.id, kind: entry.kind, payload: entry.payload, generation: entry.generation },
          entry.transfer,
        )
        // 転送後はバッファが detach されるため、再試行時は payload を使えない。
        // retryable でも transfer 付きは再投入しない（handleCrash 側で判定）。
      } catch (err) {
        this.handleCrash(slot, String(err))
      }
    } else {
      // inline: 次の tick で実行し、投入直後のキャンセルを受け付ける
      setTimeout(() => {
        if (slot.entry !== entry) return
        if (entry.cancelled || entry.settled) {
          this.releaseSlot(slot)
          this.dispatch()
          return
        }
        try {
          const { result, computeMs } = executeTask(entry.kind, entry.payload)
          this.finishEntry(slot, entry, { id: entry.id, ok: true, result, computeMs })
        } catch (err) {
          this.finishEntry(slot, entry, { id: entry.id, ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }, 0)
    }
  }

  private onWorkerMessage(slot: Slot, data: WorkerResponse): void {
    const entry = slot.entry
    if (!entry || entry.id !== data.id) return // 古い応答は無視
    this.finishEntry(slot, entry, data)
  }

  private finishEntry(slot: Slot, entry: Entry, data: WorkerResponse): void {
    this.releaseSlot(slot)
    if (data.computeMs !== undefined) {
      const prev = this.ema.get(entry.kind)
      const ms = prev ? prev.ms * 0.7 + data.computeMs * 0.3 : data.computeMs
      this.ema.set(entry.kind, { ms, count: (prev?.count ?? 0) + 1 })
    }
    if (entry.settled || entry.cancelled) {
      // キャンセル・タイムアウト済み: 結果を捨てる
      this.dispatch()
      return
    }
    if (entry.generation < this.generation) {
      this.counters.staleDiscarded++
      this.settleReject(entry, new StaleGenerationError())
      this.dispatch()
      return
    }
    if (data.ok) {
      this.counters.completed++
      this.deliver(entry, data.result)
    } else {
      this.counters.failed++
      this.settleReject(entry, new Error(data.error ?? 'タスクが失敗しました'))
    }
    this.dispatch()
  }

  private handleCrash(slot: Slot, reason: string): void {
    const entry = slot.entry
    slot.entry = null
    if (slot.idleTimer) clearTimeout(slot.idleTimer)
    try {
      slot.worker?.terminate()
    } catch {
      // 終了済み Worker の terminate 失敗は無視
    }
    this.slots = this.slots.filter((s) => s !== slot)
    this.counters.workerRestarts++
    if (entry && !entry.settled && !entry.cancelled) {
      const canRetry =
        entry.retryable &&
        entry.transfer.length === 0 &&
        entry.attempts <= (this.options.maxRetries ?? 1) &&
        entry.generation >= this.generation
      if (canRetry) {
        entry.enqueuedAt = this.now() - 1000 // 再投入分は少し優先する
        this.queue.push(entry)
      } else {
        this.counters.failed++
        this.settleReject(entry, new WorkerCrashError(`Worker が終了しました: ${reason}`))
      }
    }
    this.dispatch()
  }

  private cancelEntry(entry: Entry): void {
    if (entry.settled) return
    entry.cancelled = true
    this.counters.cancelled++
    this.removeQueued(entry)
    this.settleReject(entry, abortError())
    // 実行中の場合、スロットは応答が返るまで占有されたまま（結果は破棄）
  }

  private removeQueued(entry: Entry): void {
    this.queue = this.queue.filter((e) => e !== entry)
  }

  private deliver(entry: Entry, value: unknown): void {
    const maxPerTick = this.options.deliveryMaxPerTick ?? 16
    if (!Number.isFinite(maxPerTick)) {
      this.settleResolve(entry, value)
      return
    }
    this.deliveryQueue.push({ entry, value })
    if (!this.deliveryScheduled) {
      this.deliveryScheduled = true
      setTimeout(() => this.flushDelivery(), 0)
    }
  }

  private flushDelivery(): void {
    this.deliveryScheduled = false
    const maxPerTick = this.options.deliveryMaxPerTick ?? 16
    const budgetMs = this.options.deliveryBudgetMs ?? 4
    const started = performance.now()
    let delivered = 0
    while (this.deliveryQueue.length > 0 && delivered < maxPerTick) {
      if (delivered > 0 && performance.now() - started > budgetMs) break
      const item = this.deliveryQueue.shift() as { entry: Entry; value: unknown }
      if (!item.entry.settled) this.settleResolve(item.entry, item.value)
      delivered++
    }
    if (this.deliveryQueue.length > 0 && !this.deliveryScheduled) {
      this.deliveryScheduled = true
      setTimeout(() => this.flushDelivery(), 0)
    }
  }

  private settleResolve(entry: Entry, value: unknown): void {
    if (entry.settled) return
    entry.settled = true
    this.cleanupEntry(entry)
    entry.resolve(value as never)
  }

  private settleReject(entry: Entry, err: unknown): void {
    if (entry.settled) return
    entry.settled = true
    this.cleanupEntry(entry)
    entry.reject(err)
  }

  private cleanupEntry(entry: Entry): void {
    if (entry.timeoutTimer) clearTimeout(entry.timeoutTimer)
    if (entry.signal && entry.abortListener) {
      entry.signal.removeEventListener('abort', entry.abortListener)
    }
    if (entry.dedupeKey && this.dedupe.get(entry.dedupeKey) === entry) {
      this.dedupe.delete(entry.dedupeKey)
    }
  }
}

function existingPromise<R>(entry: Entry): Promise<R> {
  return (entry as Entry & { promise?: Promise<unknown> }).promise as Promise<R>
}
