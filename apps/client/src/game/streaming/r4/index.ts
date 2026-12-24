/**
 * R4 Opus7: 起動の収束と走行中の先読み。Game から使う入口。
 * 接続のしかたと実測は docs/r4-opus7.md、Game.ts への差分は docs/r4-opus7-connect.patch。
 */
import { BootLedger, type BootReport, type SystemHealth } from './bootLedger.ts'
import { FocusedSweep, guidePumpBudgetMs, ioGapMs, streamBudgetMs } from './convergence.ts'
import { planStreaming, TileThroughput, type PredictInput, type PredictPlan } from './predictive.ts'

export * from './bootLedger.ts'
export * from './convergence.ts'
export * from './predictive.ts'

/** この段階以上で、使っていない予約（取得済み・保持中のタイル）を手放す */
export const RELEASE_MEMORY_STAGE = 2

export class R4Streaming {
  private readonly throughput = new TileThroughput()
  private readonly sweep = new FocusedSweep()
  private ledger: BootLedger | null = null
  private wasPressed = false
  private wasOffRoute = false
  private lastPlan: PredictPlan | null = null

  /** 今の先読み計画（診断表示用） */
  get plan(): PredictPlan | null {
    return this.lastPlan
  }

  get secPerTile(): number | null {
    return this.throughput.secPerTile
  }

  // ---- 走行中の先読み（0.5秒ごと）

  observeTiles(nowSec: number, doneTiles: number, backlog: number): void {
    this.throughput.observe(nowSec, doneTiles, backlog)
  }

  planAreas(input: Omit<PredictInput, 'secPerTile'>): PredictPlan {
    return (this.lastPlan = planStreaming({ ...input, secPerTile: this.throughput.secPerTile }))
  }

  /**
   * 余分な予約を今すぐ手放すべきか。圧迫・逸脱に「入った瞬間」だけ true。
   * 続いている間も毎回捨てると、保持による再取得の節約が働かなくなる
   */
  shouldRelease(memoryStage: number, offRoute: boolean): boolean {
    const pressed = memoryStage >= RELEASE_MEMORY_STAGE
    const release = (pressed && !this.wasPressed) || (offRoute && !this.wasOffRoute)
    this.wasPressed = pressed
    this.wasOffRoute = offRoute
    return release
  }

  // ---- 起動の収束（最終処理の間だけ）

  guideBudgetMs(frameMs: number, prevFrameMs: number, cpuMs: number): number {
    return guidePumpBudgetMs(frameMs, prevFrameMs, cpuMs)
  }

  ioGapMs(frameMs: number, prevFrameMs: number): number {
    return ioGapMs(frameMs, prevFrameMs)
  }

  streamBudgetMs(baseMs: number, frameMs: number, prevFrameMs: number): number {
    return streamBudgetMs(baseMs, frameMs, prevFrameMs)
  }

  /** 全系統の巡回が空いているときだけ呼ぶ */
  runFocused(env: Parameters<FocusedSweep['run']>[0]): number {
    return this.sweep.run(env)
  }

  // ---- 台帳

  bootStarted(now: number, health?: () => Record<string, SystemHealth>): void {
    this.ledger = new BootLedger(now, health)
  }

  /** 打ち切り後も、裏の読み込みが終わるまで true */
  get watchingBoot(): boolean {
    return this.ledger?.watching ?? false
  }

  /** 残作業を記録する。裏での完了・観測終了に変わった瞬間だけ報告を返す */
  observeBoot(now: number, names: readonly string[], counts: ArrayLike<number>, optional?: Record<string, number>): BootReport | null {
    const l = this.ledger
    if (!l || !l.watching) return null
    l.observe(now, names, counts)
    if (optional) l.observeOptional(optional)
    return l.watching ? null : l.report()
  }

  finalEnded(now: number, timedOut: boolean): void {
    this.ledger?.finalEnded(now, timedOut)
  }

  get bootReport(): BootReport | null {
    return this.ledger?.report() ?? null
  }

  /** Game.dispose から呼ぶ。health が Game を掴んだままにならないようにする */
  dispose(): void {
    this.ledger = null
    this.lastPlan = null
  }
}
