/**
 * 起動の残作業の台帳（R4 Opus7）。
 *
 * finalLoading.ts の診断は、完了か60秒の打ち切りで記録を終える。ここではそのあとも
 * 残作業が0になるまで追い、「打ち切ったが裏で終わった」のか「止まったまま」なのかを
 * 分けられるようにする。系統ごとの待ち時間・進みが止まっている時間・失敗・再試行も残す。
 * 数えるだけで、完了判定には使わない。位置・アカウント情報は入れない。
 */

export interface SystemHealth {
  /** 失敗の累計 */
  failed?: number
  /** 再試行を待っている件数 */
  retrying?: number
}

export interface BootSystemReport {
  name: string
  count: number
  peak: number
  /** 残作業が出てから、まだ0にならずに続いている時間（ms）。0なら null */
  waitingMs: number | null
  /** 件数が最後に変わってからの時間（ms）。長いほど止まっている疑いが強い。0なら null */
  unchangedMs: number | null
  failed: number | null
  retrying: number | null
}

export type BootPhase =
  /** 最終処理中 */
  | 'final'
  /** 60秒で打ち切ったあと、裏で続いている */
  | 'background'
  /** 残作業0で終わった（正規の完了、または裏での完了） */
  | 'settled'
  /** 打ち切り後の観測上限まで終わらなかった */
  | 'unsettled'

export interface BootReport {
  phase: BootPhase
  timedOut: boolean
  /** ページを開いてから最初の画面が出るまで（ms） */
  firstFrameMs: number
  /** 最終処理の開始から、完了・打ち切りまで（ms）。最中は null */
  finalMs: number | null
  /** 最終処理の開始から、残作業が0になって安定するまで（ms）。終わっていなければ null */
  settledMs: number | null
  /** 最も長く待っている系統 */
  oldest: { name: string; waitingMs: number } | null
  /** 残っている系統。待ち時間の長い順 */
  remaining: BootSystemReport[]
  /** 打ち切った瞬間の残り */
  atTimeout: Record<string, number> | null
  /** 起動待ちに数えない先読みの残り（参考） */
  optional: Record<string, number>
}

/** 打ち切り後に裏の読み込みを追う上限。これは観測の長さで、読み込みは止めない */
export const BACKGROUND_WATCH_MS = 300_000
/** 裏での完了とみなすまで、0が続く時間 */
export const BACKGROUND_STABLE_MS = 1_500

interface Row {
  count: number
  peak: number
  since: number
  changedAt: number
}

export class BootLedger {
  private readonly rows = new Map<string, Row>()
  private readonly startedAt: number
  private readonly firstFrameMs: number
  private phase: BootPhase = 'final'
  private lastAt: number
  private timedOut = false
  private finalAt: number | null = null
  private settledAt: number | null = null
  private zeroSince: number | null = null
  private atTimeout: Record<string, number> | null = null
  private optional: Record<string, number> = {}
  private readonly health: () => Record<string, SystemHealth>

  /** startedAt は最初の画面が出て最終処理を始めた時刻（performance.now() と同じ基準） */
  constructor(startedAt: number, health: () => Record<string, SystemHealth> = () => ({})) {
    this.startedAt = startedAt
    this.firstFrameMs = startedAt
    this.lastAt = startedAt
    this.health = health
  }

  /** まだ数える必要があるか */
  get watching(): boolean {
    return this.phase === 'final' || this.phase === 'background'
  }

  observe(now: number, names: readonly string[], counts: ArrayLike<number>): void {
    if (!this.watching) return
    this.lastAt = now
    let total = 0
    for (let i = 0; i < names.length; i++) {
      const count = Math.max(0, counts[i] || 0)
      total += count
      let row = this.rows.get(names[i])
      if (!row) {
        if (count === 0) continue
        row = { count: 0, peak: 0, since: now, changedAt: now }
        this.rows.set(names[i], row)
      }
      if (count !== row.count) {
        if (row.count === 0) row.since = now
        row.count = count
        row.changedAt = now
        row.peak = Math.max(row.peak, count)
      }
    }
    this.zeroSince = total > 0 ? null : this.zeroSince ?? now
    if (this.phase !== 'background') return
    if (this.zeroSince !== null && now - this.zeroSince >= BACKGROUND_STABLE_MS) {
      this.settledAt = now
      this.phase = 'settled'
    } else if (now - this.finalAt! >= BACKGROUND_WATCH_MS) {
      this.phase = 'unsettled'
    }
  }

  /** 起動待ちに数えない先読みの残り。完了には影響しない */
  observeOptional(counts: Record<string, number>): void {
    this.optional = { ...counts }
  }

  /** 最終処理が終わった（完了か打ち切り）ときに1回呼ぶ */
  finalEnded(now: number, timedOut: boolean): void {
    if (this.phase !== 'final') return
    this.finalAt = now
    this.lastAt = now
    this.timedOut = timedOut
    if (!timedOut) {
      this.settledAt = now
      this.phase = 'settled'
      return
    }
    this.phase = 'background'
    this.atTimeout = {}
    for (const [name, r] of this.rows) if (r.count > 0) this.atTimeout[name] = r.count
  }

  report(): BootReport {
    const now = this.lastAt
    let health: Record<string, SystemHealth> = {}
    try { health = this.health() } catch { /* 破棄の途中でも報告は返す */ }
    const remaining: BootSystemReport[] = []
    for (const [name, r] of this.rows) {
      const h = health[name]
      // 残っていなくても、失敗した系統は隠さない
      if (r.count === 0 && !h?.failed && !h?.retrying) continue
      remaining.push({
        name, count: r.count, peak: r.peak,
        waitingMs: r.count > 0 ? Math.round(now - r.since) : null,
        unchangedMs: r.count > 0 ? Math.round(now - r.changedAt) : null,
        failed: h?.failed ?? null, retrying: h?.retrying ?? null,
      })
    }
    remaining.sort((a, b) => (b.waitingMs ?? -1) - (a.waitingMs ?? -1))
    const top = remaining[0]
    return {
      phase: this.phase,
      timedOut: this.timedOut,
      firstFrameMs: Math.round(this.firstFrameMs),
      finalMs: this.finalAt === null ? null : Math.round(this.finalAt - this.startedAt),
      settledMs: this.settledAt === null ? null : Math.round(this.settledAt - this.startedAt),
      oldest: top?.waitingMs != null ? { name: top.name, waitingMs: top.waitingMs } : null,
      remaining,
      atTimeout: this.atTimeout ? { ...this.atTimeout } : null,
      optional: { ...this.optional },
    }
  }
}
