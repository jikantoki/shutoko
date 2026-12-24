/**
 * QA 計測の統計集計（純粋関数）。ブラウザ QA（browser-qa.mjs）と
 * tools/test-muse-qa-stats.ts の両方から使う。
 *
 * フレーム時間の扱いは既存の benchmark.ts / frameStats.ts と揃える:
 * 250ms を超えるフレーム（タブ切替・大きな読み込み等）は fps 系の集計から
 * 外すが、長時間フレームの件数としては別に数える（握り潰さない）。
 */

/** fps 集計から外すフレーム時間の上限（ms）。benchmark.ts と同じ基準 */
export const MAX_FRAME_MS = 250

function percentile(sorted, p) {
  if (sorted.length === 0) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

/**
 * フレーム時間（ms）の配列を集計する。
 * 戻り値の各値はサンプル不足なら null（未測定として扱う。0 で埋めない）。
 */
export function summarizeFrameTimes(frameMs) {
  const all = frameMs.filter((v) => Number.isFinite(v) && v > 0)
  const used = all.filter((v) => v <= MAX_FRAME_MS)
  const longFrames = {
    over50ms: all.filter((v) => v > 50).length,
    over100ms: all.filter((v) => v > 100).length,
    over250ms: all.filter((v) => v > MAX_FRAME_MS).length,
  }
  if (used.length === 0) {
    return {
      samples: 0,
      excludedOver250ms: all.length,
      avgFps: null,
      low1Fps: null,
      medianMs: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
      longFrames,
    }
  }
  const sorted = [...used].sort((a, b) => a - b)
  const total = used.reduce((a, b) => a + b, 0)
  const tailCount = Math.max(1, Math.floor(used.length * 0.01))
  const tail = sorted.slice(used.length - tailCount)
  const tailAvg = tail.reduce((a, b) => a + b, 0) / tail.length
  return {
    samples: used.length,
    excludedOver250ms: all.length - used.length,
    avgFps: 1000 / (total / used.length),
    low1Fps: 1000 / tailAvg,
    medianMs: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1],
    longFrames,
  }
}

/** 数値配列の中央値（サンプルなしは null） */
export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (v.length === 0) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/**
 * スクリーンショット（RGBA バイト列）が「真っ黒／単色で描画停止」を
 * 疑う状態かを判定する。平均輝度と輝度の標準偏差で見る。
 * 夜景でも街明かり・HUD で分散は出るため、分散がほぼ無い場合だけ疑う。
 */
export function analyzePixels(rgba, width, height) {
  const pixels = Math.min(width * height, Math.floor(rgba.length / 4))
  if (pixels === 0) return { meanLuma: null, lumaStdDev: null, blackRatio: null, suspectBlank: true }
  // 全画素は重いので最大で約 5 万画素を等間隔サンプルする
  const step = Math.max(1, Math.floor(pixels / 50000))
  let n = 0
  let sum = 0
  let sumSq = 0
  let black = 0
  for (let i = 0; i < pixels; i += step) {
    const o = i * 4
    const luma = 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]
    sum += luma
    sumSq += luma * luma
    if (luma < 8) black++
    n++
  }
  const mean = sum / n
  const variance = Math.max(0, sumSq / n - mean * mean)
  const stdDev = Math.sqrt(variance)
  return {
    meanLuma: mean,
    lumaStdDev: stdDev,
    blackRatio: black / n,
    // 平均がほぼ黒、または単色（分散ほぼ無し）なら描画停止を疑う
    suspectBlank: mean < 4 || stdDev < 1.5,
  }
}
