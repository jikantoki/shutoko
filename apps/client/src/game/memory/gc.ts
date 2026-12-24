/**
 * GC 由来と疑われる停止の分析（R2 Muse 13）。
 *
 * ブラウザは GC 停止時間を直接公開しない。フレーム時間の跳ねと
 * ヒープの急落（回収）が同時に起きたフレームを「GC疑い」として
 * 数える推定であり、実測ではない。手動 GC には依存しない。
 * 対策はプール再利用・確保削減で GC 圧自体を下げること。
 */
import { MB } from './types.ts'

export interface FrameMemoryPoint {
  atMs: number
  frameMs: number
  heapUsedBytes: number | null
}

export interface GcAnalysis {
  frames: number
  /** GC疑いフレーム数 */
  suspectedGcFrames: number
  /** GC疑い停止の合計推定 ms（フレーム超過分） */
  suspectedGcMs: number
  /** 1分あたりのGC疑い回数 */
  suspectedPerMinute: number
  frameP50Ms: number
  frameP95Ms: number
  frameP99Ms: number
  /** ヒープ急落の合計（回収量推定） */
  reclaimedBytesEstimate: number
  note: string
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.floor(q * sorted.length))
  return sorted[i]
}

export class GcStutterAnalyzer {
  private points: FrameMemoryPoint[] = []
  private readonly maxPoints: number
  /** フレーム超過とみなす閾値 ms（既定: 30fps 相当の33ms） */
  private readonly spikeMs: number
  /** 回収とみなすヒープ急落量（既定8MB） */
  private readonly dropBytes: number

  constructor(opts?: { maxPoints?: number; spikeMs?: number; dropBytes?: number }) {
    this.maxPoints = opts?.maxPoints ?? 3600
    this.spikeMs = opts?.spikeMs ?? 33
    this.dropBytes = opts?.dropBytes ?? 8 * MB
  }

  push(point: FrameMemoryPoint): void {
    this.points.push(point)
    if (this.points.length > this.maxPoints) this.points.splice(0, this.points.length - this.maxPoints)
  }

  analyze(): GcAnalysis {
    const frames = this.points.length
    const times = this.points.map((p) => p.frameMs).sort((a, b) => a - b)
    let suspected = 0
    let suspectedMs = 0
    let reclaimed = 0
    for (let i = 1; i < frames; i++) {
      const prev = this.points[i - 1]
      const cur = this.points[i]
      if (prev.heapUsedBytes !== null && cur.heapUsedBytes !== null) {
        const drop = prev.heapUsedBytes - cur.heapUsedBytes
        if (drop >= this.dropBytes) {
          reclaimed += drop
          if (cur.frameMs >= this.spikeMs) {
            suspected++
            suspectedMs += cur.frameMs - 16.7
          }
        }
      }
    }
    const spanMs = frames >= 2 ? this.points[frames - 1].atMs - this.points[0].atMs : 0
    return {
      frames,
      suspectedGcFrames: suspected,
      suspectedGcMs: Math.round(suspectedMs * 10) / 10,
      suspectedPerMinute: spanMs > 0 ? Math.round((suspected / (spanMs / 60000)) * 100) / 100 : 0,
      frameP50Ms: percentile(times, 0.5),
      frameP95Ms: percentile(times, 0.95),
      frameP99Ms: percentile(times, 0.99),
      reclaimedBytesEstimate: reclaimed,
      note: 'フレーム跳ね＋ヒープ急落の同時発生からの推定。GC停止の実測ではない',
    }
  }

  clear(): void {
    this.points = []
  }
}
