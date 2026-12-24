/**
 * Long Tasks（50ms以上メインスレッドを塞いだタスク）の観測。
 *
 * フレーム時間の内訳（CPU/描画提出/GPU）だけでは、読み込み・生成・GC等の
 * どれがフレームを塞いだか分からない場面がある。PerformanceObserver の
 * longtask は「メインスレッドが50ms以上占有された」事実と長さを教えて
 * くれるため、スタッターの切り分け材料として件数と最大値だけを残す。
 *
 * 観測自体が負荷にならないよう、エントリは集計だけして捨てる
 * （配列に溜めない）。対応していないブラウザでは何もしない。
 */

export interface LongTaskStats {
  /** 観測開始からの Long Task 件数 */
  count: number
  /** 合計占有時間（ms） */
  totalMs: number
  /** 最大の Long Task（ms） */
  maxMs: number
  /** 100ms以上の件数 */
  over100: number
}

interface LongTaskEntry {
  duration: number
}

interface LongTaskObserver {
  observe(options: { type: string; buffered?: boolean }): void
  disconnect(): void
}

export class LongTaskMonitor {
  private observer: LongTaskObserver | null = null
  private stats: LongTaskStats = { count: 0, totalMs: 0, maxMs: 0, over100: 0 }

  /** 観測を始める。longtask 非対応環境では false（何もしない） */
  start(): boolean {
    if (this.observer) return true
    const Observer = (globalThis as { PerformanceObserver?: unknown }).PerformanceObserver as
      | (new (cb: (list: { getEntries(): LongTaskEntry[] }) => void) => LongTaskObserver)
      | undefined
    if (!Observer) return false
    try {
      this.observer = new Observer((list) => {
        for (const entry of list.getEntries()) {
          const d = entry.duration
          if (!(d > 0)) continue
          this.stats.count++
          this.stats.totalMs += d
          if (d > this.stats.maxMs) this.stats.maxMs = d
          if (d >= 100) this.stats.over100++
        }
      })
      // buffered は付けない。起動前の読み込みタスクを数えると、
      // プレイ中のスタッター件数として読めなくなるため
      this.observer.observe({ type: 'longtask' })
      return true
    } catch {
      this.observer = null
      return false
    }
  }

  /** 現在の集計（コピーを返す。呼び出しは定期サンプル程度の頻度を想定） */
  snapshot(): LongTaskStats {
    return { ...this.stats }
  }

  /** 集計を戻す（定期サンプルで区間ごとの値にしたいとき） */
  reset(): void {
    this.stats.count = 0
    this.stats.totalMs = 0
    this.stats.maxMs = 0
    this.stats.over100 = 0
  }

  dispose(): void {
    this.observer?.disconnect()
    this.observer = null
  }
}
