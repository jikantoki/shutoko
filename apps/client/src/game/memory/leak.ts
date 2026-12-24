/**
 * リーク検出（R2 Muse 13）。
 *
 * シーン遷移・長距離ジャンプの前後でスナップショットを取り、
 * 「戻るはずのものが戻っていない」差分を警告する。
 * 対象: イベントリスナー、BufferGeometry / Material / Texture、
 * Map / Set / 配列、タイマー、Promise、Worker。
 *
 * オブジェクト自体は保持しない（件数とラベルだけ）。保持すると
 * 検出器自体がリーク源になるため。破棄済みオブジェクトへの参照
 * 残存は、dispose トークンの未実行として検出する。
 */

export type LeakKind =
  | 'listener'
  | 'geometry'
  | 'material'
  | 'texture'
  | 'map'
  | 'set'
  | 'array'
  | 'timer'
  | 'promise'
  | 'worker'
  | 'other'

export interface LeakSnapshot {
  atMs: number
  label: string
  counts: Record<string, number>
  total: number
}

export interface LeakWarning {
  key: string
  before: number
  after: number
  delta: number
  message: string
}

export class LeakDetector {
  private counts = new Map<string, number>()
  private snapshots: LeakSnapshot[] = []

  private key(kind: LeakKind, label: string): string {
    return `${kind}:${label}`
  }

  /**
   * 登録して解除関数を返す。解除し忘れがスナップショット差分に現れる。
   * 例: const off = detector.track('listener', 'resize'); ... off()
   */
  track(kind: LeakKind, label: string): () => void {
    const k = this.key(kind, label)
    this.counts.set(k, (this.counts.get(k) ?? 0) + 1)
    let done = false
    return () => {
      if (done) return
      done = true
      const n = (this.counts.get(k) ?? 0) - 1
      if (n <= 0) this.counts.delete(k)
      else this.counts.set(k, n)
    }
  }

  /** Map/Set/配列など「件数そのもの」を報告する（増加の際限なさを見る） */
  reportSize(kind: LeakKind, label: string, size: number): void {
    const k = this.key(kind, label)
    if (size <= 0) this.counts.delete(k)
    else this.counts.set(k, size)
  }

  snapshot(label: string, atMs: number): LeakSnapshot {
    const counts = Object.fromEntries(this.counts)
    const total = [...this.counts.values()].reduce((a, b) => a + b, 0)
    const snap: LeakSnapshot = { atMs, label, counts, total }
    this.snapshots.push(snap)
    if (this.snapshots.length > 32) this.snapshots.shift()
    return snap
  }

  /**
   * 2つのスナップショットの差分。許容増加（allowance）を超えた
   * キーを警告として返す。ジャンプ前後なら allowance=0 が基本。
   */
  diff(before: LeakSnapshot, after: LeakSnapshot, allowance = 0): LeakWarning[] {
    const warnings: LeakWarning[] = []
    const keys = new Set([...Object.keys(before.counts), ...Object.keys(after.counts)])
    for (const k of keys) {
      const b = before.counts[k] ?? 0
      const a = after.counts[k] ?? 0
      if (a - b > allowance) {
        warnings.push({
          key: k,
          before: b,
          after: a,
          delta: a - b,
          message: `${k} が ${b} → ${a}（+${a - b}）残存。解放漏れの疑い`,
        })
      }
    }
    return warnings.sort((x, y) => y.delta - x.delta)
  }

  /**
   * 直近スナップショット列で単調増加しているキーを返す
   * （長時間走行での際限ない増加の検出）。
   */
  monotonicGrowth(minSnapshots = 4): LeakWarning[] {
    if (this.snapshots.length < minSnapshots) return []
    const recent = this.snapshots.slice(-minSnapshots)
    const keys = new Set(recent.flatMap((s) => Object.keys(s.counts)))
    const warnings: LeakWarning[] = []
    for (const k of keys) {
      const values = recent.map((s) => s.counts[k] ?? 0)
      const monotonic = values.every((v, i) => i === 0 || v >= values[i - 1])
      if (monotonic && values[values.length - 1] > values[0]) {
        warnings.push({
          key: k,
          before: values[0],
          after: values[values.length - 1],
          delta: values[values.length - 1] - values[0],
          message: `${k} が ${minSnapshots} 回連続で増加（${values.join('→')}）`,
        })
      }
    }
    return warnings
  }

  currentCounts(): Record<string, number> {
    return Object.fromEntries(this.counts)
  }

  clear(): void {
    this.counts.clear()
    this.snapshots = []
  }
}

/**
 * 解放後の残存チェック。解放処理の前後でヒープを比べ、
 * 「解放したはずなのに戻っていない」量を推定する。
 * GC タイミングで誤差が出るため、単発ではなく傾向で見ること。
 */
export function residualAfterRelease(opts: {
  heapBeforeBytes: number | null
  heapAfterBytes: number | null
  expectedFreedBytes: number
}): { residualBytes: number | null; note: string } {
  if (opts.heapBeforeBytes === null || opts.heapAfterBytes === null) {
    return { residualBytes: null, note: 'ヒープ取得不能のため残存量は不明' }
  }
  const actualDrop = opts.heapBeforeBytes - opts.heapAfterBytes
  const residual = Math.max(0, opts.expectedFreedBytes - actualDrop)
  return {
    residualBytes: residual,
    note:
      residual === 0
        ? '解放量どおりヒープが下がった（GC実施済みの可能性）'
        : '解放量ほどヒープが下がっていない（未GCか参照残存。次サンプルで再確認）',
  }
}
