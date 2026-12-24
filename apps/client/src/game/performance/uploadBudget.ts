/**
 * 生成・GPU アップロード作業の、1フレームあたりの共通予算。
 *
 * タイル生成や転送が同じフレームに集中すると、そのフレームだけ数十〜数百ms
 * 止まる（1% Low を下げる主因。docs/r4-opus5.md に実測）。作業を待ち行列へ入れ、
 * 時間（ms）とバイト数の両方の予算で少しずつ消化する。各系統が別々に予算を持つと
 * 合計が1フレームを超えるため、行列は Game が1つだけ持つ。
 *
 * - 優先度: 小さいほど先（距離[m]をそのまま渡す想定）。待った時間だけ繰り上がる
 * - 分割: run が false を返した作業は「まだ途中」。次の順番でまた呼ばれる
 * - 飢餓防止: 重い先頭が何フレームも続いても、長く待った作業を1フレーム1回は進める
 * - 世代: ジャンプ等で advanceGeneration を呼ぶと、もう要らない古い作業だけを取り消す
 * - 解放: 取り消し・破棄のときは cancel が必ず1回呼ばれる（途中の形状を捨てる場所）
 *
 * 予算が0でも1回は必ず進める（進まない状態を作らない）。
 */

export interface BudgetTask {
  /** 優先度（小さいほど先。距離[m]をそのまま渡す想定） */
  priority: number
  /** 次の1回で GPU へ送る概算バイト数（不明なら 0）。分割する作業は関数で渡す */
  bytes: number | (() => number)
  /** 1回ぶん進める。false を返すと未完了として行列に残る */
  run: () => void | boolean
  /** 系統名（統計と、1回の時間の見積もりに使う） */
  kind?: string
  /** 世代が進んだときにまだ必要か。無ければ「必要」とみなす */
  relevant?: () => boolean
  /** 取り消されたときの後始末（完了した作業では呼ばれない） */
  cancel?: () => void
}

export interface DrainResult {
  /** 実行した回数（分割した作業は1回ずつ数える） */
  ran: number
  bytes: number
  elapsedMs: number
  remaining: number
}

export interface BudgetStats {
  queued: number
  completed: number
  cancelled: number
  failed: number
  /** 行列に入ってから終わるまでの最長（ms） */
  maxWaitMs: number
  /** 1回の実行の最長（ms）と、その系統 */
  maxStepMs: number
  maxStepKind: string
  /** 1回の drain の最長（ms）とバイト数 */
  maxDrainMs: number
  maxDrainBytes: number
}

interface Entry {
  task: BudgetTask
  /** 並べ替えの鍵。全員が同じ速さで繰り上がるので、投入時刻を足せば並べ直しは要らない */
  key: number
  enqueuedAt: number
  lastRunAt: number
  seq: number
}

/** 1秒待つごとに繰り上がる優先度（m）。建物の読み込み（buildingPriorityScore）と同じ */
export const AGING_PER_SEC = 50
/** これ以上進んでいない作業は、重い先頭より先に1回だけ進める */
export const STARVE_MS = 1500

const NO_KIND = 'other'

export class UploadBudgetQueue {
  private entries: Entry[] = []
  private sorted = true
  private seq = 0
  private costEma = new Map<string, number>()
  private counters = { completed: 0, cancelled: 0, failed: 0, maxWaitMs: 0, maxStepMs: 0, maxStepKind: '', maxDrainMs: 0, maxDrainBytes: 0 }

  get size(): number {
    return this.entries.length
  }

  enqueue(task: BudgetTask, now: number = performance.now()): void {
    this.entries.push({ task, key: this.keyOf(task, now), enqueuedAt: now, lastRunAt: now, seq: ++this.seq })
    this.sorted = false
  }

  private keyOf(task: BudgetTask, enqueuedAt: number): number {
    return task.priority + (enqueuedAt / 1000) * AGING_PER_SEC
  }

  /** 優先度を付け直す（移動・ジャンプで近さが変わったとき）。待った時間は引き継ぐ */
  reprioritize(task: BudgetTask, priority: number): void {
    const e = this.entries.find((v) => v.task === task)
    if (!e || task.priority === priority) return
    task.priority = priority
    e.key = this.keyOf(task, e.enqueuedAt)
    this.sorted = false
  }

  /** 1件だけ取り消す。行列に無ければ何もしない */
  cancel(task: BudgetTask): boolean {
    const i = this.entries.findIndex((v) => v.task === task)
    if (i < 0) return false
    const [e] = this.entries.splice(i, 1)
    this.drop(e)
    return true
  }

  /** 世代を進め、もう要らない作業（relevant が false）だけを取り消す。戻り値は取り消した件数 */
  advanceGeneration(): number {
    const stale = this.entries.filter((e) => e.task.relevant && !e.task.relevant())
    if (!stale.length) return 0
    const gone = new Set(stale)
    this.entries = this.entries.filter((e) => !gone.has(e))
    for (const e of stale) this.drop(e)
    return stale.length
  }

  /** 全部取り消す（画面を離れるとき） */
  clear(): void {
    const all = this.entries
    this.entries = []
    this.sorted = true
    for (const e of all) this.drop(e)
  }

  private drop(e: Entry): void {
    this.counters.cancelled++
    try {
      e.task.cancel?.()
    } catch (err) {
      console.warn('[予算] 取り消しの後始末に失敗しました', err)
    }
  }

  /** いちばん長く待っている作業の待ち時間（ms） */
  oldestWaitMs(now: number = performance.now()): number {
    let at = Infinity
    for (const e of this.entries) if (e.enqueuedAt < at) at = e.enqueuedAt
    return at === Infinity ? 0 : Math.max(0, now - at)
  }

  stats(): BudgetStats {
    return { queued: this.entries.length, ...this.counters }
  }

  /** 最大値の記録だけを戻す（定期サンプルで区間ごとの値にするため） */
  resetPeaks(): void {
    Object.assign(this.counters, { maxWaitMs: 0, maxStepMs: 0, maxStepKind: '', maxDrainMs: 0, maxDrainBytes: 0 })
  }

  /**
   * 予算内で作業を進める。now は performance.now 互換（テストで差し替え可能）。
   * 2回目以降は、その系統の1回の平均時間を足して予算を超えるなら次へ回す。
   */
  drain(budgetMs: number, budgetBytes: number, now: () => number = () => performance.now()): DrainResult {
    const started = now()
    let ran = 0
    let bytes = 0
    if (!this.entries.length) return { ran, bytes, elapsedMs: 0, remaining: 0 }
    let starved = this.takeStarved(started)
    while (this.entries.length) {
      if (!this.sorted) {
        this.entries.sort((a, b) => a.key - b.key || a.seq - b.seq)
        this.sorted = true
      }
      const e = starved ?? this.entries[0]
      // 長く待った作業は先に1回進めるだけ。残りの予算は優先度順へ戻す
      starved = null
      const next = typeof e.task.bytes === 'function' ? e.task.bytes() : e.task.bytes
      const kind = e.task.kind ?? NO_KIND
      if (ran > 0) {
        const spent = now() - started
        // 系統名の無い作業は、費用が揃っている保証がないので見積もらない
        if (spent >= budgetMs || (e.task.kind && spent + (this.costEma.get(kind) ?? 0) > budgetMs)) break
        if (budgetBytes > 0 && bytes + next > budgetBytes) break
      }
      ran++
      bytes += next
      const t0 = now()
      let done = true
      try {
        done = e.task.run() !== false
      } catch (err) {
        // 1件の失敗で残り全部を止めない。後始末をして次へ進む
        console.warn(`[予算] ${kind} の作業に失敗しました`, err)
        this.counters.failed++
        this.remove(e)
        this.drop(e)
        continue
      }
      const t1 = now()
      const step = t1 - t0
      const old = this.costEma.get(kind)
      this.costEma.set(kind, old === undefined ? step : old + (step - old) * 0.2)
      if (step > this.counters.maxStepMs) { this.counters.maxStepMs = step; this.counters.maxStepKind = kind }
      e.lastRunAt = t1
      if (done && this.remove(e)) {
        this.counters.completed++
        this.counters.maxWaitMs = Math.max(this.counters.maxWaitMs, t1 - e.enqueuedAt)
      }
    }
    const elapsedMs = now() - started
    this.counters.maxDrainMs = Math.max(this.counters.maxDrainMs, elapsedMs)
    this.counters.maxDrainBytes = Math.max(this.counters.maxDrainBytes, bytes)
    return { ran, bytes, elapsedMs, remaining: this.entries.length }
  }

  private remove(e: Entry): boolean {
    const i = this.entries.indexOf(e)
    if (i < 0) return false
    this.entries.splice(i, 1)
    return true
  }

  /** STARVE_MS 以上進んでいない作業のうち、いちばん古いもの */
  private takeStarved(now: number): Entry | null {
    let worst: Entry | null = null
    for (const e of this.entries) {
      if (now - e.lastRunAt < STARVE_MS) continue
      if (!worst || e.lastRunAt < worst.lastRunAt) worst = e
    }
    return worst
  }
}

export interface FrameBudgetInput {
  /** 周囲の読み込み全体に使ってよい時間（ms。Game.frameBudget の値） */
  baseMs: number
  /** 同じフレームで、ほかの読み込み処理がもう使った時間（ms） */
  usedMs: number
  /** 前のフレームとの間に、フレームの外で走った処理の時間（ms。建物の反映・標識の計画） */
  offFrameMs: number
  /** 直近のフレーム間隔（ms） */
  frameMs: number
  /** いちばん長く待っている作業（ms） */
  oldestWaitMs: number
  /** 足元やジャンプ先の路面がまだ無いなど、見た目に穴があくもの待ちか */
  urgent: boolean
  /** 足元の路面が、古いまま作り直し待ちか（穴はあかないが、新しい道路がまだ描けていない） */
  stale?: boolean
  /** 最終読み込み中（ダイアログが出ていて、早く終えることを優先する） */
  loading: boolean
}

const MB = 1024 * 1024

/**
 * 共通予算の、このフレームの割り当て。
 *
 * ふだんは残り時間だけを使う。滞留したとき・足元に穴があくときだけ増やすが、
 * フレーム時間に対する割合で上限を持つ。遅い端末では固定の数msが相対的に
 * 小さすぎて行列が減らないため、割合で決めないと滞留が解けない。
 */
export function uploadFrameBudget(i: FrameBudgetInput): { ms: number; bytes: number } {
  const frame = Math.max(4, Math.min(i.frameMs, 400))
  let ms = Math.max(0, i.baseMs - i.usedMs - i.offFrameMs)
  // 他の系統が毎フレーム予算を使い切っても、最低限は進める
  ms = Math.max(ms, Math.min(1, i.baseMs * 0.4))
  if (i.loading) ms = Math.max(ms, Math.min(40, frame * 0.2))
  else if (i.urgent) ms = Math.max(ms, Math.min(60, Math.max(4, frame * 0.3)))
  else if (i.stale) ms = Math.max(ms, Math.min(30, Math.max(3, frame * 0.15)))
  else if (i.oldestWaitMs > 3000) ms = Math.max(ms, Math.min(12, Math.max(2, frame * 0.08)))
  // 転送は CPU 時間に出ない分があるので、時間とは別にバイトでも止める
  const bytes = i.loading ? 16 * MB : i.urgent ? 8 * MB : frame > 25 ? 2 * MB : 4 * MB
  return { ms, bytes }
}

/**
 * フレームの外（Worker の返答・タイマー・別の rAF）で走る処理の時間を集める。
 * 共通予算から差し引くためと、「未帰属」のうち分かっている分を名前つきで出すため。
 */
export class OffFrameMeter {
  /** ゲームのループを実行中か。中で呼ばれた分は二重に数えない */
  inFrame = false
  private pending = new Map<string, number>()
  private depth = 0

  run<T>(name: string, fn: () => T): T {
    if (this.inFrame || this.depth > 0) return fn()
    this.depth++
    const t0 = performance.now()
    try {
      return fn()
    } finally {
      this.depth--
      this.pending.set(name, (this.pending.get(name) ?? 0) + performance.now() - t0)
    }
  }

  /** 前回からの合計（ms）と内訳を渡して0へ戻す */
  take(): { ms: number; detail: string } {
    if (!this.pending.size) return { ms: 0, detail: '' }
    let ms = 0
    let detail = ''
    for (const [k, v] of this.pending) {
      ms += v
      if (v >= 0.5) detail += `${detail ? '・' : ''}${k}${v.toFixed(1)}`
    }
    this.pending.clear()
    return { ms, detail }
  }
}
