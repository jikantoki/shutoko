/**
 * GPU アップロード／生成作業のフレーム予算スケジューラ。
 *
 * タイル生成やテクスチャ転送が同じフレームに集中すると、そのフレームだけ
 * 数十msかかる（周期的なカクつきの主因の一つ。docs/graphics.md 参照）。
 * 作業を待ち行列に入れ、1フレームあたりの予算（ms とバイト数の両方）で
 * 少しずつ消化するための共通部品。ストリーミング各系統（地点タイル・
 * 建物・道路・テクスチャ担当）が個別に予算を持つと合計が予算を超えるため、
 * 横断担当としてここに1つ用意する。採用は各系統の担当判断で、
 * この部品自体は作業を捨てない（予算超過分は次フレームへ回すだけ）。
 *
 * 優先度は「近い順」を想定した数値（小さいほど先）。同優先度は投入順。
 * 1件だけでも予算を超える作業は、飢餓を避けるため先頭なら必ず実行する。
 */

export interface BudgetTask {
  /** 優先度（小さいほど先。距離[m]をそのまま渡す想定） */
  priority: number
  /** GPU へ送る概算バイト数（不明なら 0） */
  bytes: number
  run: () => void
}

export interface DrainResult {
  ran: number
  bytes: number
  elapsedMs: number
  remaining: number
}

export class UploadBudgetQueue {
  private tasks: BudgetTask[] = []
  private head = 0
  private sorted = true

  get size(): number {
    return this.tasks.length - this.head
  }

  enqueue(task: BudgetTask): void {
    this.tasks.push(task)
    this.sorted = false
  }

  /** 待ち行列を空にする（ジャンプで古い中心の作業が不要になったとき等。実行はしない） */
  clear(): void {
    this.tasks.length = 0
    this.head = 0
    this.sorted = true
  }

  /**
   * 予算内で作業を消化する。now は performance.now 互換（テストで差し替え可能）。
   * budgetMs<=0 でも先頭の1件だけは実行する（進まない状態を作らない）。
   */
  drain(budgetMs: number, budgetBytes: number, now: () => number = () => performance.now()): DrainResult {
    const started = now()
    let ran = 0
    let bytes = 0
    if (this.size === 0) return { ran, bytes, elapsedMs: 0, remaining: 0 }
    if (!this.sorted) {
      // 残り分だけを優先度順に並べ替える（消化済みの頭は触らない）
      const rest = this.tasks.slice(this.head)
      rest.sort((a, b) => a.priority - b.priority)
      this.tasks = rest
      this.head = 0
      this.sorted = true
    }
    while (this.head < this.tasks.length) {
      const task = this.tasks[this.head]
      if (ran > 0) {
        if (now() - started >= budgetMs) break
        if (budgetBytes > 0 && bytes + task.bytes > budgetBytes) break
      }
      this.head++
      ran++
      bytes += task.bytes
      task.run()
    }
    // 消化済みが大半を占めたら詰め直す（配列を際限なく伸ばさない）
    if (this.head > 64 && this.head * 2 >= this.tasks.length) {
      this.tasks = this.tasks.slice(this.head)
      this.head = 0
    }
    if (this.head >= this.tasks.length) this.clear()
    return { ran, bytes, elapsedMs: now() - started, remaining: this.size }
  }
}
