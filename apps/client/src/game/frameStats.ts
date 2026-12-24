/**
 * 性能表示の 1% Low（直近のフレーム時間のうち遅い側1%の平均から換算したfps）と、
 * 同じ記録から出す詳細統計（0.1% Low・パーセンタイル・スタッター件数）。
 *
 * 計測窓は直近10秒。短い窓だと遅い側1%が1〜2フレームだけになって値が跳ね、
 * 長い窓だと負荷が変わっても古いカクつきが長く残るため、その中間を取る。
 * 250msを超えるフレームは、従来表示（ベンチマーク benchmark.ts の
 * summarizeFrames と同じ定義）の fps 集計からは外す。含めるとタブを戻した
 * 直後の10秒間、1% Low が実態と関係なく崩れて見えるため。
 * ただし R4 Muse44 で、生のフレーム間隔をそのまま残す raw 集計を併設した。
 * raw では走行中の250ms超も最遅1%・p95/p99・最大へ入れ、非表示中と
 * 初期ロード中は別バケットに分ける。従来表示だけを見ると走行中の本物の
 * 停止が消えて見えるため、信頼性の判定は raw（走行中）で行うこと。
 * 固定解像度と動的解像度も raw 内で分ける（動的で下げて稼いだ fps を
 * 固定条件の実力と混ぜないため）。計測は画質設定を変更しない。
 *
 * 毎フレーム呼ばれるので、確保は最初だけにしてリングバッファで回す。
 * 並べ替えは表示更新（4回/秒）のときだけ、使い回しの作業配列で行う。
 */

/** 1% Low の計測窓（秒） */
export const FPS_LOW1_WINDOW_SEC = 10
/** これを超えるフレーム時間（ms）は fps 集計から外す（benchmark.ts と同じ基準。件数は別に数える） */
export const FPS_LOW1_MAX_FRAME_MS = 250
/** 表示を始める最小サンプル数（これ未満は「計測中」） */
const MIN_SAMPLES = 100
/**
 * 低fps端末向けの緩和: 窓のほぼ全体（9秒分）が埋まっていれば、
 * サンプル数が MIN_SAMPLES に届かなくても表示する。
 * 10fps未満では10秒窓に100フレーム入らず、永遠に「計測中」になるため。
 */
const MIN_SAMPLES_LOW_FPS = 30
const MIN_COVERED_MS = 9000
/** リングバッファ容量（10秒窓なら800fps超まで入る） */
const CAPACITY = 8192

/** フレームの局面。非表示・初期ロードは走行中の実力と混ぜず別集計する */
export type FramePhase = 'driving' | 'hidden' | 'initial-loading'
/** 解像度の決まり方。固定条件の計測と動的解像度込みの体験を分ける */
export type ResolutionMode = 'fixed' | 'dynamic' | 'unknown'

export interface FrameContext {
  phase?: FramePhase
  resolutionMode?: ResolutionMode
}

export interface RawFrameSample {
  frameMs: number
  phase?: FramePhase
  resolutionMode?: ResolutionMode
}

/** 生間隔そのままの集計（250ms超も含む）。空バケットは全て0 */
export interface FrameBucketStats {
  frames: number
  /** 観測時間（フレーム間隔の合計 ms） */
  observedMs: number
  avgFps: number
  /** 最遅1%の該当件数（切り捨て・最低1件。空は0） */
  low1TailCount: number
  /** 最遅1%の平均フレーム時間（ms） */
  low1TailAvgMs: number
  /** low1TailAvgMs から換算したfps */
  low1Fps: number
  p95Ms: number
  p99Ms: number
  maxMs: number
  over250: number
  over250MaxMs: number
}

export interface RawFrameSummary {
  /** 走行中（250ms超を含む生集計。1% LOW の信頼性判定はこれ） */
  driving: FrameBucketStats
  hidden: FrameBucketStats
  initialLoading: FrameBucketStats
  /** 走行中を解像度の決まり方で分けたもの（fixed+dynamic+unknown = driving） */
  fixed: FrameBucketStats
  dynamic: FrameBucketStats
  unknownResolution: FrameBucketStats
}

function bucketStats(values: number[]): FrameBucketStats {
  const empty: FrameBucketStats = {
    frames: 0, observedMs: 0, avgFps: 0, low1TailCount: 0, low1TailAvgMs: 0,
    low1Fps: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, over250: 0, over250MaxMs: 0,
  }
  if (values.length === 0) return empty
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  let total = 0
  for (const v of sorted) {
    total += v
    if (v > FPS_LOW1_MAX_FRAME_MS) {
      empty.over250++
      if (v > empty.over250MaxMs) empty.over250MaxMs = v
    }
  }
  const tailCount = Math.max(1, Math.floor(n * 0.01))
  let tailTotal = 0
  for (let i = n - tailCount; i < n; i++) tailTotal += sorted[i]
  const tailAvg = tailTotal / tailCount
  return {
    frames: n,
    observedMs: total,
    avgFps: (n / total) * 1000,
    low1TailCount: tailCount,
    low1TailAvgMs: tailAvg,
    low1Fps: 1000 / tailAvg,
    p95Ms: sorted[Math.min(n - 1, Math.floor(n * 0.95))],
    p99Ms: sorted[Math.min(n - 1, Math.floor(n * 0.99))],
    maxMs: sorted[n - 1],
    over250: empty.over250,
    over250MaxMs: empty.over250MaxMs,
  }
}

/**
 * 生フレーム間隔の列を局面・解像度モード別に集計する純粋関数。
 * 走行中は250ms超も残す。数値だけの要素は走行中・解像度不明として扱う。
 * tools/qa/r4/analyze.mjs が同じ定義を実装し、テストで一致を確認する。
 */
export function summarizeRawFrames(samples: Iterable<RawFrameSample | number>): RawFrameSummary {
  const driving: number[] = []
  const hidden: number[] = []
  const initial: number[] = []
  const fixed: number[] = []
  const dynamic: number[] = []
  const unknown: number[] = []
  for (const s of samples) {
    const ms = typeof s === 'number' ? s : s.frameMs
    if (!Number.isFinite(ms) || ms <= 0) continue
    const phase = typeof s === 'number' ? 'driving' : (s.phase ?? 'driving')
    if (phase === 'hidden') { hidden.push(ms); continue }
    if (phase === 'initial-loading') { initial.push(ms); continue }
    driving.push(ms)
    const mode = typeof s === 'number' ? 'unknown' : (s.resolutionMode ?? 'unknown')
    if (mode === 'fixed') fixed.push(ms)
    else if (mode === 'dynamic') dynamic.push(ms)
    else unknown.push(ms)
  }
  return {
    driving: bucketStats(driving),
    hidden: bucketStats(hidden),
    initialLoading: bucketStats(initial),
    fixed: bucketStats(fixed),
    dynamic: bucketStats(dynamic),
    unknownResolution: bucketStats(unknown),
  }
}

export interface FrameStatsSnapshot {
  /** 窓内の集計対象フレーム数（250ms以下） */
  samples: number
  /** 窓が実際に覆っている時間（ms。最古〜最新） */
  coveredMs: number
  /** 平均fps（集計対象のみ） */
  avgFps: number
  /** 遅い側1%の平均から換算したfps。サンプル不足は 0 */
  low1Fps: number
  /** 遅い側0.1%の平均から換算したfps。サンプル不足は 0 */
  low01Fps: number
  /** フレーム時間パーセンタイル（ms、集計対象のみ） */
  p50Ms: number
  p95Ms: number
  p99Ms: number
  p999Ms: number
  /** 集計対象内の最大フレーム時間（ms） */
  maxMs: number
  /** 窓内のスタッター件数（集計対象内。50/100ms以上） */
  stalls50: number
  stalls100: number
  /** 250ms超で fps 集計から外したフレームの累計件数と最大値（隠さず残す記録） */
  excludedOver250: number
  excludedMaxMs: number
  /** 生間隔の別集計（直近10秒窓。走行中250ms超を含む） */
  raw: RawFrameSummary
}

export class RollingFrameStats {
  private times = new Float64Array(CAPACITY)
  private frameMs = new Float32Array(CAPACITY)
  /** 並べ替え用の作業配列（毎回確保しない） */
  private scratch = new Float32Array(CAPACITY)
  /** 一番古いサンプルの位置 */
  private head = 0
  private count = 0
  private excludedOver250 = 0
  private excludedMaxMs = 0
  /** raw 集計用リング（局面・解像度モード付き。250ms超も保持） */
  private rawTimes = new Float64Array(CAPACITY)
  private rawMs = new Float32Array(CAPACITY)
  private rawPhase = new Uint8Array(CAPACITY) // 0 driving / 1 hidden / 2 initial-loading
  private rawMode = new Uint8Array(CAPACITY) // 0 unknown / 1 fixed / 2 dynamic
  private rawHead = 0
  private rawCount = 0

  /**
   * フレームを1件記録する。nowMs は performance.now() 基準、frameMs は
   * 生の実フレーム間隔（頭打ち・除外前の値）。context 省略時は従来どおり
   * 走行中・解像度不明として扱う。非表示・初期ロードは従来表示の窓へ
   * 入れず raw の別バケットだけに残す。
   */
  push(nowMs: number, frameMs: number, context?: FrameContext): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return
    const phase = context?.phase ?? 'driving'
    this.pushRaw(nowMs, frameMs, phase, context?.resolutionMode ?? 'unknown')
    if (phase !== 'driving') return
    if (frameMs > FPS_LOW1_MAX_FRAME_MS) {
      // 従来表示の fps 集計には入れないが、件数と最大値は残す。
      // 生の値は raw.driving に残るので停止自体は消えない
      this.excludedOver250++
      if (frameMs > this.excludedMaxMs) this.excludedMaxMs = frameMs
      return
    }
    this.prune(nowMs)
    if (this.count === CAPACITY) {
      // 窓より先に容量が尽きたら一番古いものを上書きする（超高fps時のみ）
      this.head = (this.head + 1) % CAPACITY
      this.count--
    }
    const at = (this.head + this.count) % CAPACITY
    this.times[at] = nowMs
    this.frameMs[at] = frameMs
    this.count++
  }

  /**
   * 直近10秒の1% Low（fps）。サンプルが足りなければ 0（表示側で「計測中」にする）。
   * 遅い側1%の件数は benchmark.ts と同じく切り捨て・最低1件。
   */
  low1Fps(nowMs: number): number {
    this.prune(nowMs)
    if (!this.ready()) return 0
    const sorted = this.sortedCopy()
    return tailFps(sorted, this.count, 0.01)
  }

  /**
   * 窓内の詳細統計。並べ替えは作業配列の使い回しで、確保は戻り値の
   * オブジェクト1個だけ。定期サンプル（30秒ごと）やベンチマーク記録用で、
   * 毎フレーム呼ぶものではない。
   */
  snapshot(nowMs: number): FrameStatsSnapshot {
    this.prune(nowMs)
    const n = this.count
    const base: FrameStatsSnapshot = {
      samples: n,
      coveredMs: n > 0 ? this.times[(this.head + n - 1) % CAPACITY] - this.times[this.head] : 0,
      avgFps: 0,
      low1Fps: 0,
      low01Fps: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      p999Ms: 0,
      maxMs: 0,
      stalls50: 0,
      stalls100: 0,
      excludedOver250: this.excludedOver250,
      excludedMaxMs: this.excludedMaxMs,
      raw: this.rawSummary(nowMs),
    }
    if (n === 0) return base
    const sorted = this.sortedCopy()
    let total = 0
    for (let i = 0; i < n; i++) {
      const v = sorted[i]
      total += v
      if (v >= 100) base.stalls100++
      if (v >= 50) base.stalls50++
    }
    base.avgFps = (n / total) * 1000
    base.maxMs = sorted[n - 1]
    base.p50Ms = percentile(sorted, n, 0.5)
    base.p95Ms = percentile(sorted, n, 0.95)
    base.p99Ms = percentile(sorted, n, 0.99)
    base.p999Ms = percentile(sorted, n, 0.999)
    if (this.ready()) {
      base.low1Fps = tailFps(sorted, n, 0.01)
      base.low01Fps = tailFps(sorted, n, 0.001)
    }
    return base
  }

  private pushRaw(nowMs: number, frameMs: number, phase: FramePhase, mode: ResolutionMode): void {
    const cutoff = nowMs - FPS_LOW1_WINDOW_SEC * 1000
    while (this.rawCount > 0 && this.rawTimes[this.rawHead] <= cutoff) {
      this.rawHead = (this.rawHead + 1) % CAPACITY
      this.rawCount--
    }
    if (this.rawCount === CAPACITY) {
      this.rawHead = (this.rawHead + 1) % CAPACITY
      this.rawCount--
    }
    const at = (this.rawHead + this.rawCount) % CAPACITY
    this.rawTimes[at] = nowMs
    this.rawMs[at] = frameMs
    this.rawPhase[at] = phase === 'hidden' ? 1 : phase === 'initial-loading' ? 2 : 0
    this.rawMode[at] = mode === 'fixed' ? 1 : mode === 'dynamic' ? 2 : 0
    this.rawCount++
  }

  private rawSummary(nowMs: number): RawFrameSummary {
    const cutoff = nowMs - FPS_LOW1_WINDOW_SEC * 1000
    while (this.rawCount > 0 && this.rawTimes[this.rawHead] <= cutoff) {
      this.rawHead = (this.rawHead + 1) % CAPACITY
      this.rawCount--
    }
    const samples: RawFrameSample[] = []
    for (let i = 0; i < this.rawCount; i++) {
      const at = (this.rawHead + i) % CAPACITY
      samples.push({
        frameMs: this.rawMs[at],
        phase: this.rawPhase[at] === 1 ? 'hidden' : this.rawPhase[at] === 2 ? 'initial-loading' : 'driving',
        resolutionMode: this.rawMode[at] === 1 ? 'fixed' : this.rawMode[at] === 2 ? 'dynamic' : 'unknown',
      })
    }
    return summarizeRawFrames(samples)
  }

  /** 1% Low を出してよいだけサンプルが溜まっているか（従来の表示条件） */
  private ready(): boolean {
    if (this.count < MIN_SAMPLES_LOW_FPS) return false
    if (this.count < MIN_SAMPLES) {
      const oldest = this.times[this.head]
      const newest = this.times[(this.head + this.count - 1) % CAPACITY]
      if (newest - oldest < MIN_COVERED_MS) return false
    }
    return true
  }

  private sortedCopy(): Float32Array {
    for (let i = 0; i < this.count; i++) {
      this.scratch[i] = this.frameMs[(this.head + i) % CAPACITY]
    }
    return this.scratch.subarray(0, this.count).sort()
  }

  /** 窓（直近10秒）から外れた古いサンプルを捨てる */
  private prune(nowMs: number): void {
    const cutoff = nowMs - FPS_LOW1_WINDOW_SEC * 1000
    while (this.count > 0 && this.times[this.head] <= cutoff) {
      this.head = (this.head + 1) % CAPACITY
      this.count--
    }
  }
}

/** 遅い側 ratio の平均フレーム時間から換算したfps（件数は切り捨て・最低1件） */
function tailFps(sorted: Float32Array, n: number, ratio: number): number {
  const tailCount = Math.max(1, Math.floor(n * ratio))
  let tailTotal = 0
  for (let i = n - tailCount; i < n; i++) tailTotal += sorted[i]
  return 1000 / (tailTotal / tailCount)
}

/** 昇順配列のパーセンタイル（benchmark.ts の p95 と同じ切り捨て添字） */
function percentile(sorted: Float32Array, n: number, ratio: number): number {
  return sorted[Math.min(n - 1, Math.floor(n * ratio))]
}
