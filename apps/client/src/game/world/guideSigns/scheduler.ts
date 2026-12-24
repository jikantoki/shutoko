/**
 * 案内標識の生成ジョブを、実時間予算で少しずつ進めるための待ち行列。
 *
 * ジョブ本体はジェネレータで、重い走査の途中で yield して制御を返す。
 * ここでは「1回の pump で予算を超えない」「予算が0でも最低1区間は進む」
 * 「失敗したジョブで後ろを止めない」「dispose で残りを全部捨てる」だけを
 * 保証する。描画や標識そのものの知識は持たない（Node のテストで単体検証できる）。
 *
 * 優先度は小さい方が先。実行中のジョブは途中で割り込まれない
 * （生成順序に依存する重複判定・間隔判定を壊さないため）。
 * 後から来た高優先度ジョブは、実行中ジョブの次に回る。
 */

export type GuideSignJobState = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface GuideSignJob {
  readonly id: number
  readonly label: string
  readonly priority: number
  state: GuideSignJobState
}

interface JobEntry extends GuideSignJob {
  seq: number
  gen: Generator<void, void, void>
  onSettled?: (state: GuideSignJobState, error?: unknown) => void
}

export interface GuideSignPumpResult {
  /** 進めたジェネレータ区間の数 */
  steps: number
  /** この pump にかかった実時間（ms） */
  elapsedMs: number
  /** この pump で完了したジョブ数 */
  completed: number
  /** この pump で失敗したジョブ数 */
  failed: number
  /** 残り（待ち＋実行中） */
  remaining: number
}

export interface GuideSignQueueStats {
  queued: number
  running: number
  completed: number
  failed: number
  cancelled: number
  /** pump 呼び出し回数 */
  pumps: number
  /** 進めた区間の総数 */
  steps: number
  /** 生成に使った実時間の合計（ms） */
  totalMs: number
  /** 1回の pump の最大実時間（ms）。予算＋最後の1区間分まで伸びうる */
  maxPumpMs: number
  /** ジェネレータ1区間の最大実時間（ms）。yield の粒度が足りているかの目安 */
  maxStepMs: number
  /** ジョブ名ごとの1区間の最大実時間（ms）。長い区間がどの工程か切り分ける */
  maxStepMsByLabel: Record<string, number>
  lastError: string | null
}

export class GuideSignJobQueue {
  private entries: JobEntry[] = []
  private running: JobEntry | null = null
  private nextId = 1
  private seq = 0
  private completedCount = 0
  private failedCount = 0
  private cancelledCount = 0
  private pumps = 0
  private steps = 0
  private totalMs = 0
  private maxPumpMs = 0
  private maxStepMs = 0
  private maxStepMsByLabel = new Map<string, number>()
  private lastError: string | null = null
  private disposed = false

  constructor(private readonly now: () => number = () => performance.now()) {}

  enqueue(
    label: string,
    priority: number,
    gen: Generator<void, void, void>,
    onSettled?: (state: GuideSignJobState, error?: unknown) => void,
  ): GuideSignJob {
    const entry: JobEntry = {
      id: this.nextId++,
      label,
      priority,
      state: this.disposed ? 'cancelled' : 'queued',
      seq: this.seq++,
      gen,
      onSettled,
    }
    if (this.disposed) {
      this.cancelledCount++
      entry.onSettled?.('cancelled')
      return entry
    }
    // 優先度順に挿入する（同優先度は投入順）。件数は少ないので線形で足りる
    let at = this.entries.length
    while (at > 0) {
      const prev = this.entries[at - 1]
      if (prev.priority < priority || (prev.priority === priority && prev.seq < entry.seq)) break
      at--
    }
    this.entries.splice(at, 0, entry)
    return entry
  }

  /** 待ち＋実行中。最終読み込みの残作業にそのまま足せる */
  get pendingWork(): number {
    return this.entries.length + (this.running ? 1 : 0)
  }

  get idle(): boolean {
    return this.pendingWork === 0
  }

  /** 待ち行列にあるジョブのラベル（診断用） */
  queuedLabels(): string[] {
    const labels = this.running ? [this.running.label] : []
    for (const e of this.entries) labels.push(e.label)
    return labels
  }

  /**
   * 予算（ms）までジョブを進める。予算が0以下でも最低1区間は進めるので、
   * 低fps・小予算でも処理が永久に止まることはない。
   * 1区間が予算より長い場合は、その区間が終わった時点で止まる
   * （区間の長さ自体は生成側の yield 粒度で抑える）。
   */
  pump(budgetMs: number): GuideSignPumpResult {
    const started = this.now()
    let steps = 0
    let completed = 0
    let failed = 0
    if (!this.disposed) {
      for (;;) {
        if (!this.running) {
          const next = this.entries.shift()
          if (!next) break
          next.state = 'running'
          this.running = next
        }
        const job = this.running
        const stepStarted = this.now()
        let done = false
        let error: unknown
        let threw = false
        try {
          done = job.gen.next().done === true
        } catch (e) {
          threw = true
          error = e
        }
        const stepMs = this.now() - stepStarted
        steps++
        this.steps++
        if (stepMs > this.maxStepMs) this.maxStepMs = stepMs
        if (stepMs > (this.maxStepMsByLabel.get(job.label) ?? 0)) {
          this.maxStepMsByLabel.set(job.label, stepMs)
        }
        if (threw) {
          job.state = 'failed'
          this.failedCount++
          failed++
          this.lastError = error instanceof Error ? error.message : String(error)
          this.running = null
          job.onSettled?.('failed', error)
        } else if (done) {
          job.state = 'completed'
          this.completedCount++
          completed++
          this.running = null
          job.onSettled?.('completed')
        }
        if (this.disposed) break
        if (this.now() - started >= budgetMs) break
        if (!this.running && this.entries.length === 0) break
      }
    }
    const elapsedMs = this.now() - started
    this.pumps++
    this.totalMs += elapsedMs
    if (elapsedMs > this.maxPumpMs) this.maxPumpMs = elapsedMs
    return { steps, elapsedMs, completed, failed, remaining: this.pendingWork }
  }

  /** 残りを全部捨てる。以後の enqueue は即キャンセル扱いになる */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const rest: JobEntry[] = []
    if (this.running) rest.push(this.running)
    rest.push(...this.entries)
    this.running = null
    this.entries = []
    for (const job of rest) {
      job.state = 'cancelled'
      this.cancelledCount++
      // ジェネレータを閉じて finally 等があれば走らせる。閉じる側の例外は握る
      try {
        job.gen.return(undefined)
      } catch {
        /* 破棄中の例外で後続の破棄を止めない */
      }
      job.onSettled?.('cancelled')
    }
  }

  stats(): GuideSignQueueStats {
    return {
      queued: this.entries.length,
      running: this.running ? 1 : 0,
      completed: this.completedCount,
      failed: this.failedCount,
      cancelled: this.cancelledCount,
      pumps: this.pumps,
      steps: this.steps,
      totalMs: this.totalMs,
      maxPumpMs: this.maxPumpMs,
      maxStepMs: this.maxStepMs,
      maxStepMsByLabel: Object.fromEntries(this.maxStepMsByLabel),
      lastError: this.lastError,
    }
  }
}
