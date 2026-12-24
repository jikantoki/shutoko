/**
 * 解放要求レジストリ（R2 Muse 13）。
 *
 * 「画質を落とす前に実行する処理」の接続口。キャッシュ所有者が
 * registerReclaimer で解放手段を登録し、メモリ圧迫時は
 * requestReclaim が優先度の低い（再生成が安い）ものから順に、
 * 時間予算内で解放を試みる。解放で足りれば段階劣化しない。
 *
 * 規約:
 *  - reclaim は冪等であること（何度呼んでも安全）。
 *  - 推定解放量を返す（不明なら 0）。実測はヒープ差分で別途見る。
 *  - 例外は隔離し、他の reclaimer の実行を止めない。
 *  - 同期処理のみ（フレーム内で完結させる）。重い解放は所有者側で
 *    分割し、level で段階を分けること。
 */

export type ReclaimCategory =
  | 'expired' // 期限切れデータ
  | 'regenerable' // 再生成可能データ（解析済みJSON等）
  | 'cache' // 不要キャッシュ
  | 'tempBuffer' // 一時バッファ返却
  | 'offscreen' // 画面外の未使用データ
  | 'uploadQueue' // GPUアップロード待ちの破棄
  | 'background' // バックグラウンド処理の同時実行数削減

export interface Reclaimer {
  id: string
  category: ReclaimCategory
  /** 小さいほど先に解放する（安いものから）。目安: expired=0 … background=60 */
  priority: number
  /** 解放を試み、推定解放バイト数を返す。level 1=軽い解放、2=積極的、3=全解放 */
  reclaim: (level: 1 | 2 | 3) => number
  /** 現在解放できそうな推定量（任意。目標到達の見込み判定用） */
  estimate?: () => number
}

export interface ReclaimResult {
  /** 推定解放合計 */
  freedBytes: number
  /** 実行した reclaimer id（実行順） */
  ran: string[]
  /** 例外で失敗した id */
  failed: string[]
  /** 時間予算で打ち切ったか */
  truncated: boolean
  elapsedMs: number
}

const CATEGORY_PRIORITY: Record<ReclaimCategory, number> = {
  expired: 0,
  tempBuffer: 10,
  regenerable: 20,
  cache: 30,
  offscreen: 40,
  uploadQueue: 50,
  background: 60,
}

export class ReclaimRegistry {
  private reclaimers = new Map<string, Reclaimer>()
  private totalFreed = 0
  private totalRuns = 0

  register(r: Omit<Reclaimer, 'priority'> & { priority?: number }): () => void {
    const entry: Reclaimer = { ...r, priority: r.priority ?? CATEGORY_PRIORITY[r.category] }
    this.reclaimers.set(r.id, entry)
    return () => {
      if (this.reclaimers.get(r.id) === entry) this.reclaimers.delete(r.id)
    }
  }

  /** 解放見込み合計（estimate を持つものだけ） */
  estimateAvailable(): number {
    let sum = 0
    for (const r of this.reclaimers.values()) {
      try {
        sum += Math.max(0, r.estimate?.() ?? 0)
      } catch {
        /* 見積り失敗は無視 */
      }
    }
    return sum
  }

  /**
   * 目標バイト数まで、優先順に解放する。
   * timeBudgetMs を超えたら打ち切る（フレーム落ち防止）。
   * now はテスト注入用。
   */
  requestReclaim(opts: {
    targetBytes: number
    level: 1 | 2 | 3
    timeBudgetMs?: number
    now?: () => number
  }): ReclaimResult {
    const now = opts.now ?? (() => performance.now())
    const start = now()
    const budget = opts.timeBudgetMs ?? 4
    const ordered = [...this.reclaimers.values()].sort((a, b) => a.priority - b.priority)
    let freed = 0
    const ran: string[] = []
    const failed: string[] = []
    let truncated = false
    for (const r of ordered) {
      if (freed >= opts.targetBytes) break
      if (ran.length > 0 && now() - start >= budget) {
        truncated = true
        break
      }
      ran.push(r.id)
      try {
        const f = r.reclaim(opts.level)
        if (Number.isFinite(f) && f > 0) freed += f
      } catch {
        failed.push(r.id)
      }
    }
    this.totalFreed += freed
    this.totalRuns++
    return { freedBytes: freed, ran, failed, truncated, elapsedMs: now() - start }
  }

  stats(): { registered: number; totalFreedBytes: number; totalRuns: number } {
    return { registered: this.reclaimers.size, totalFreedBytes: this.totalFreed, totalRuns: this.totalRuns }
  }

  clear(): void {
    this.reclaimers.clear()
  }
}
