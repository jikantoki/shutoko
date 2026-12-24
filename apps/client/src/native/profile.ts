/**
 * ネイティブ環境のメモリ予算判定（純粋関数）。
 * Electron 側 nativeProfile.cjs と同じ考え方を Web 側でも使えるようにし、
 * ブラウザ / Capacitor でも搭載メモリ推定から常駐量の目安を出す。
 *
 * 注意: navigator.deviceMemory は 8GB で頭打ちに丸められる。
 * Electron では getInfo().totalMemoryBytes が実値なのでそちらを優先し、
 * 「ヒープ上限 6GB 以上」のような到達不能な条件で分岐しないこと
 * （ポインタ圧縮ケージで JS ヒープ上限は約4GBが天井）。
 */
import type { MobileMemoryInfo, NativeMemoryProfile } from './types.ts'

const MB = 1024 * 1024

export function profileForTotalMemoryBytes(totalBytes: number | null, cpuCount = 4): NativeMemoryProfile {
  const totalMb =
    totalBytes !== null && Number.isFinite(totalBytes) && totalBytes > 0
      ? Math.floor(totalBytes / MB)
      : 0
  const cpus = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 4
  let tier: string
  let heapOldSpaceMb: number
  let externalBudgetMb: number
  if (totalMb === 0) {
    tier = 'unknown'
    heapOldSpaceMb = 2048
    externalBudgetMb = 1024
  } else if (totalMb <= 4608) {
    tier = '4gb'
    heapOldSpaceMb = 1536
    externalBudgetMb = 768
  } else if (totalMb <= 6656) {
    tier = '6gb'
    heapOldSpaceMb = 2560
    externalBudgetMb = 1024
  } else if (totalMb <= 9216) {
    tier = '8gb'
    heapOldSpaceMb = 3328
    externalBudgetMb = 1536
  } else if (totalMb <= 13312) {
    tier = '12gb'
    heapOldSpaceMb = 3840
    externalBudgetMb = 2560
  } else if (totalMb <= 20480) {
    tier = '16gb'
    heapOldSpaceMb = 4096
    externalBudgetMb = 4096
  } else if (totalMb <= 40960) {
    tier = '32gb'
    heapOldSpaceMb = 4096
    externalBudgetMb = 8192
  } else {
    tier = '64gb+'
    heapOldSpaceMb = 4096
    externalBudgetMb = 12288
  }
  const workerCap = totalMb > 0 && totalMb <= 4608 ? 2 : totalMb > 0 && totalMb <= 9216 ? 4 : 8
  return {
    tier,
    totalMb,
    heapOldSpaceMb,
    heapLimitApproxMb: Math.min(4192, heapOldSpaceMb + 192),
    externalBudgetMb,
    cacheQuotaMb: totalMb === 0 ? 512 : Math.min(4096, Math.max(256, Math.floor(totalMb / 16))),
    maxCacheFileMb: 256,
    suggestedWorkers: Math.min(workerCap, Math.max(2, cpus - 2)),
  }
}

/** Android / iOS ブリッジの JSON を検証して読む。壊れていれば null */
export function parseMobileMemoryInfo(raw: string | null | undefined): MobileMemoryInfo | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
    const thermal =
      o.thermalState === 'nominal' ||
      o.thermalState === 'fair' ||
      o.thermalState === 'serious' ||
      o.thermalState === 'critical'
        ? o.thermalState
        : null
    return {
      totalMemoryBytes: num(o.totalMemoryBytes),
      availableMemoryBytes: num(o.availableMemoryBytes),
      lowMemory: o.lowMemory === true,
      thermalState: thermal,
      refreshRateHz: num(o.refreshRateHz),
    }
  } catch {
    return null
  }
}

/** WebGL レンダラー名がソフトウェア描画か（SwiftShader 等） */
export function isSoftwareRendererName(name: string | null | undefined): boolean {
  if (!name) return false
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(name)
}

/**
 * rAF の間隔サンプル（ms）からリフレッシュレートを推定する。
 * 高リフレッシュレート端末（120Hz 等）の判定と、フレームペーシング
 * 異常（60Hz 固定に落ちている等）の切り分けに使う。
 */
export function estimateRefreshRateHz(frameIntervalsMs: readonly number[]): number | null {
  const samples = frameIntervalsMs
    .filter((v) => Number.isFinite(v) && v >= 2 && v <= 100)
    .sort((a, b) => a - b)
  if (samples.length < 10) return null
  // 中央値を使う（GC 等の外れ値を避ける）
  const median = samples[Math.floor(samples.length / 2)]
  if (!median) return null
  const hz = 1000 / median
  // よくある値へ寄せる（59.94→60、119.88→120 等）
  for (const known of [30, 60, 90, 120, 144, 165, 240]) {
    if (Math.abs(hz - known) / known < 0.06) return known
  }
  return Math.round(hz)
}

/** 発熱状態から描画負荷を落とすべき段階を返す（0=通常、2=大きく落とす） */
export function thermalThrottleStage(
  state: MobileMemoryInfo['thermalState'],
): 0 | 1 | 2 {
  if (state === 'critical' || state === 'serious') return 2
  if (state === 'fair') return 1
  return 0
}
