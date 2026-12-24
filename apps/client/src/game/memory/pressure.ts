/**
 * 適応型メモリ圧迫コントローラ（R2 Muse 13）。
 *
 * 旧方式（7.5秒ごとの単発サンプル→段階は単調増加で戻らない）の
 * 問題を解消する判定器:
 *  - 一時ピーク（GC前のゴミ等）と持続的圧迫を区別する:
 *    劣化は「実効予算超過が連続サンプルで持続」した場合のみ。
 *    ただしハード上限近傍（危険域）は即時に劣化する（クラッシュ防止優先）。
 *  - 画質を落とす前に reclaimer へ解放要求を出す。解放後に
 *    圧迫が解ければ段階を上げない。
 *  - ヒステリシス＋クールダウン付きで段階を戻せる:
 *    回復判定は劣化閾値より低い圧迫が持続した場合のみ、1段階ずつ。
 *    戻すことでタイル再生成が走るため、クールダウンを長めに取る。
 *  - 直近の増加傾向（線形回帰の傾き）から、ハード上限到達までの
 *    予測時間とリーク疑い（解放後も増え続ける）を検出する。
 *  - GPU側（台帳推定）とCPU側（ヒープ）を個別に判定し、
 *    どちらが逼迫しているかを返す。
 *
 * 純粋ロジック（時刻は引数で受ける）なので Node で合成テストできる。
 */
import { MB, type MemoryStage } from './types.ts'
import type { AdaptiveBudget } from './budget.ts'
import type { ReclaimRegistry } from './reclaimer.ts'

export interface PressureSample {
  atMs: number
  heapUsedBytes: number | null
  heapLimitBytes: number | null
  /** 台帳由来のGPU推定バイト数（不明なら null） */
  gpuEstimatedBytes: number | null
  geometries: number
  textures: number
}

export type PressureAction =
  | 'none'
  | 'reclaim' // 解放要求のみ（画質維持）
  | 'degrade' // 段階を上げた
  | 'recover' // 段階を下げた
  | 'warn-leak' // リーク疑い（段階は変えない）

export interface PressureDecision {
  stage: MemoryStage
  action: PressureAction
  /** 実効予算に対する逼迫度（CPU） */
  cpuPressure: number
  /** GPU推定予算に対する逼迫度 */
  gpuPressure: number
  /** ソフト予算超過か（解放要求のトリガ） */
  overSoft: boolean
  /** ハード上限近傍か（即時劣化域） */
  danger: boolean
  /** ヒープ増加率（bytes/秒、回帰推定。不明なら null） */
  growthBytesPerSec: number | null
  /** 現在の増加率でハード上限へ達するまでの秒数（予測不能なら null） */
  secondsToHardLimit: number | null
  /** 解放要求で推定解放できた量 */
  reclaimedBytes: number
  reason: string
}

export interface PressureControllerOptions {
  /** 持続判定に必要な連続超過サンプル数（既定3。7.5秒間隔なら約22秒） */
  sustainedSamples?: number
  /** 回復判定に必要な連続サンプル数（既定4） */
  recoverySamples?: number
  /** 段階変更後のクールダウン ms（既定60秒。回復側のみ適用） */
  cooldownMs?: number
  /** 回復を認める圧迫度の上限（ヒステリシス。既定0.8） */
  recoveryPressure?: number
  /** リーク疑いとする増加率 bytes/秒（既定 1MB/秒を10分持続相当の判定は別途） */
  leakGrowthBytesPerSec?: number
  reclaimRegistry?: ReclaimRegistry
  /** 解放要求の時間予算 ms（既定4） */
  reclaimTimeBudgetMs?: number
}

interface HistoryPoint {
  atMs: number
  heapUsedBytes: number
}

const STAGE_THRESHOLDS: [number, MemoryStage][] = [
  [1.55, 4],
  [1.35, 3],
  [1.18, 2],
  [1.0, 1],
]

export function stageForPressure(pressure: number): MemoryStage {
  for (const [t, s] of STAGE_THRESHOLDS) if (pressure >= t) return s
  return 0
}

/** 線形回帰の傾き（bytes/秒）。点が足りなければ null */
export function growthSlope(points: HistoryPoint[]): number | null {
  if (points.length < 3) return null
  const t0 = points[0].atMs
  const n = points.length
  let st = 0
  let sy = 0
  let stt = 0
  let sty = 0
  for (const p of points) {
    const t = (p.atMs - t0) / 1000
    st += t
    sy += p.heapUsedBytes
    stt += t * t
    sty += t * p.heapUsedBytes
  }
  const denom = n * stt - st * st
  if (denom === 0) return null
  return (n * sty - st * sy) / denom
}

export class MemoryPressureController {
  private stage: MemoryStage = 0
  private overStreak = 0
  private underStreak = 0
  private lastStageChangeMs = -Infinity
  private history: HistoryPoint[] = []
  private peakHeapBytes = 0
  private lastReclaimMs = -Infinity
  private readonly sustainedSamples: number
  private readonly recoverySamples: number
  private readonly cooldownMs: number
  private readonly recoveryPressure: number
  private readonly leakGrowth: number
  private readonly registry?: ReclaimRegistry
  private readonly reclaimBudgetMs: number

  constructor(opts: PressureControllerOptions = {}) {
    this.sustainedSamples = opts.sustainedSamples ?? 3
    this.recoverySamples = opts.recoverySamples ?? 4
    this.cooldownMs = opts.cooldownMs ?? 60000
    this.recoveryPressure = opts.recoveryPressure ?? 0.8
    this.leakGrowth = opts.leakGrowthBytesPerSec ?? 0.02 * MB // 約1.2MB/分。10分窓の回帰で見る
    this.registry = opts.reclaimRegistry
    this.reclaimBudgetMs = opts.reclaimTimeBudgetMs ?? 4
  }

  get currentStage(): MemoryStage {
    return this.stage
  }
  get peakBytes(): number {
    return this.peakHeapBytes
  }

  /** 画質手動変更・ベンチ開始時などに初期化する */
  reset(stage: MemoryStage = 0): void {
    this.stage = stage
    this.overStreak = 0
    this.underStreak = 0
    this.lastStageChangeMs = -Infinity
    this.history = []
  }

  update(sample: PressureSample, budget: AdaptiveBudget): PressureDecision {
    const cpuPressure = this.cpuPressure(sample, budget)
    const gpuPressure =
      sample.gpuEstimatedBytes !== null && budget.gpuBytes > 0 ? sample.gpuEstimatedBytes / budget.gpuBytes : 0
    const pressure = Math.max(cpuPressure, gpuPressure)
    const overSoft =
      sample.heapUsedBytes !== null && sample.heapUsedBytes > budget.softHeapBytes
    const danger =
      budget.hardHeapBytes !== null &&
      sample.heapUsedBytes !== null &&
      sample.heapUsedBytes >= budget.hardHeapBytes * 0.97

    if (sample.heapUsedBytes !== null) {
      this.peakHeapBytes = Math.max(this.peakHeapBytes, sample.heapUsedBytes)
      this.history.push({ atMs: sample.atMs, heapUsedBytes: sample.heapUsedBytes })
      // 直近10分だけ保持（際限ない増加を防ぐ）
      const cutoff = sample.atMs - 10 * 60 * 1000
      while (this.history.length > 0 && this.history[0].atMs < cutoff) this.history.shift()
      if (this.history.length > 240) this.history.splice(0, this.history.length - 240)
    }
    const slope = growthSlope(this.history)
    const secondsToHard =
      slope !== null && slope > 0 && budget.hardHeapBytes !== null && sample.heapUsedBytes !== null
        ? Math.max(0, (budget.hardHeapBytes - sample.heapUsedBytes) / slope)
        : null

    const base: Omit<PressureDecision, 'action' | 'reason' | 'reclaimedBytes'> = {
      stage: this.stage,
      cpuPressure,
      gpuPressure,
      overSoft,
      danger,
      growthBytesPerSec: slope,
      secondsToHardLimit: secondsToHard,
    }

    const targetStage = stageForPressure(pressure)

    // 危険域: 持続判定を待たず即劣化（クラッシュ防止が画質維持に優先）
    if (danger && targetStage > this.stage) {
      const reclaimed = this.tryReclaim(sample, budget, 3)
      this.setStage(targetStage, sample.atMs)
      return { ...base, stage: this.stage, action: 'degrade', reclaimedBytes: reclaimed, reason: 'ハード上限近傍のため即時劣化' }
    }

    if (targetStage > this.stage) {
      this.overStreak++
      this.underStreak = 0
      // まず解放要求。解放見込みで圧迫が解けるなら劣化を見送る
      const reclaimed = this.tryReclaim(sample, budget, this.overStreak >= 2 ? 2 : 1)
      if (this.overStreak < this.sustainedSamples) {
        return {
          ...base,
          action: reclaimed > 0 || overSoft ? 'reclaim' : 'none',
          reclaimedBytes: reclaimed,
          reason: `一時ピークの可能性（連続超過${this.overStreak}/${this.sustainedSamples}）。解放要求のみで画質維持`,
        }
      }
      // 持続的圧迫: 1段階だけ上げる（急激な多段劣化を避ける。
      // ただし圧迫が2段階以上上なら目標まで上げる）
      const next = (targetStage - this.stage >= 2 ? targetStage : this.stage + 1) as MemoryStage
      this.setStage(next, sample.atMs)
      this.overStreak = 0
      return { ...base, stage: this.stage, action: 'degrade', reclaimedBytes: reclaimed, reason: '持続的圧迫のため段階劣化' }
    }

    this.overStreak = 0

    // ソフト予算超過（実効予算内）: 解放要求のみ
    if (overSoft || gpuPressure > 0.85) {
      const reclaimed = this.tryReclaim(sample, budget, 1)
      if (reclaimed > 0) {
        return { ...base, action: 'reclaim', reclaimedBytes: reclaimed, reason: 'ソフト予算超過のため解放要求（画質維持）' }
      }
    }

    // 回復判定: ヒステリシス＋持続＋クールダウン
    if (this.stage > 0) {
      if (pressure <= this.recoveryPressure) {
        this.underStreak++
        const cooled = sample.atMs - this.lastStageChangeMs >= this.cooldownMs
        if (this.underStreak >= this.recoverySamples && cooled) {
          this.setStage((this.stage - 1) as MemoryStage, sample.atMs)
          this.underStreak = 0
          return { ...base, stage: this.stage, action: 'recover', reclaimedBytes: 0, reason: '圧迫回復が持続したため1段階復帰' }
        }
      } else {
        this.underStreak = 0
      }
    }

    // リーク疑い: 解放後も増加率が高いまま
    if (slope !== null && slope >= this.leakGrowth && this.history.length >= 12) {
      return { ...base, action: 'warn-leak', reclaimedBytes: 0, reason: `ヒープ増加率${(slope / MB).toFixed(2)}MB/秒が持続（リーク疑い）` }
    }

    return { ...base, action: 'none', reclaimedBytes: 0, reason: '通常' }
  }

  private cpuPressure(sample: PressureSample, budget: AdaptiveBudget): number {
    let p = 0
    if (sample.heapUsedBytes !== null && budget.heapBytes > 0) {
      p = Math.max(p, sample.heapUsedBytes / budget.heapBytes)
    }
    if (budget.geometries > 0) p = Math.max(p, sample.geometries / budget.geometries)
    if (budget.textures > 0) p = Math.max(p, sample.textures / budget.textures)
    return p
  }

  private tryReclaim(sample: PressureSample, budget: AdaptiveBudget, level: 1 | 2 | 3): number {
    if (!this.registry) return 0
    // 解放要求は30秒に1回まで（毎サンプル走らせてフレームを圧迫しない）
    if (sample.atMs - this.lastReclaimMs < 30000 && level < 3) return 0
    const over =
      sample.heapUsedBytes !== null ? Math.max(0, sample.heapUsedBytes - budget.softHeapBytes) : 0
    const target = Math.max(over, 64 * MB)
    const result = this.registry.requestReclaim({ targetBytes: target, level, timeBudgetMs: this.reclaimBudgetMs })
    this.lastReclaimMs = sample.atMs
    return result.freedBytes
  }

  private setStage(stage: MemoryStage, atMs: number): void {
    this.stage = stage
    this.lastStageChangeMs = atMs
  }
}
