/**
 * 性能表示の 1% Low（直近のフレーム時間のうち遅い側1%の平均から換算したfps）。
 *
 * 計測窓は直近10秒。短い窓だと遅い側1%が1〜2フレームだけになって値が跳ね、
 * 長い窓だと負荷が変わっても古いカクつきが長く残るため、その中間を取る。
 * 250msを超えるフレーム（タブ切替・大きな読み込み等）は、ベンチマーク
 * （benchmark.ts の summarizeFrames）と同じく計測から外す。含めると
 * タブを戻した直後の10秒間、1% Low が実態と関係なく崩れて見えるため。
 *
 * 毎フレーム呼ばれるので、確保は最初だけにしてリングバッファで回す。
 * 並べ替えは表示更新（4回/秒）のときだけ、使い回しの作業配列で行う。
 */

/** 1% Low の計測窓（秒） */
export const FPS_LOW1_WINDOW_SEC = 10
/** これを超えるフレーム時間（ms）は計測から外す（benchmark.ts と同じ基準） */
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

export class RollingFrameStats {
  private times = new Float64Array(CAPACITY)
  private frameMs = new Float32Array(CAPACITY)
  /** 並べ替え用の作業配列（毎回確保しない） */
  private scratch = new Float32Array(CAPACITY)
  /** 一番古いサンプルの位置 */
  private head = 0
  private count = 0

  /** フレームを1件記録する。nowMs は performance.now() 基準、frameMs は実フレーム間隔 */
  push(nowMs: number, frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > FPS_LOW1_MAX_FRAME_MS) return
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
    if (this.count < MIN_SAMPLES_LOW_FPS) return 0
    if (this.count < MIN_SAMPLES) {
      const oldest = this.times[this.head]
      const newest = this.times[(this.head + this.count - 1) % CAPACITY]
      if (newest - oldest < MIN_COVERED_MS) return 0
    }
    for (let i = 0; i < this.count; i++) {
      this.scratch[i] = this.frameMs[(this.head + i) % CAPACITY]
    }
    const sorted = this.scratch.subarray(0, this.count).sort()
    const tailCount = Math.max(1, Math.floor(this.count * 0.01))
    let tailTotal = 0
    for (let i = this.count - tailCount; i < this.count; i++) tailTotal += sorted[i]
    return 1000 / (tailTotal / tailCount)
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
