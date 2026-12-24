/**
 * 性能表示の 1% Low（直近のフレーム時間のうち遅い側1%の平均から換算したfps）と、
 * 同じ記録から出す詳細統計（0.1% Low・パーセンタイル・スタッター件数）。
 *
 * 計測窓は直近10秒。短い窓だと遅い側1%が1〜2フレームだけになって値が跳ね、
 * 長い窓だと負荷が変わっても古いカクつきが長く残るため、その中間を取る。
 * 250msを超えるフレーム（タブ切替・大きな読み込み等）は、ベンチマーク
 * （benchmark.ts の summarizeFrames）と同じく fps 系の集計から外す。含めると
 * タブを戻した直後の10秒間、1% Low が実態と関係なく崩れて見えるため。
 * ただし外したフレームを隠さないよう、件数と最大値は snapshot() に残す
 * （計測から重いフレームを黙って消さないための記録）。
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

  /** フレームを1件記録する。nowMs は performance.now() 基準、frameMs は実フレーム間隔 */
  push(nowMs: number, frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return
    if (frameMs > FPS_LOW1_MAX_FRAME_MS) {
      // fps 集計には入れないが、件数と最大値は残す（タブ切替か本物の停止かの切り分け用）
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
