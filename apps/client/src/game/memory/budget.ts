/**
 * 適応型メモリ予算（R2 Muse 13）。
 *
 * 旧方式の問題:
 *  - 画質別固定予算（750/1600/3400/3800MB）と「ヒープ上限の78%」の
 *    小さい方を取るため、上限2GB級では高画質でも約1.6GBで劣化が
 *    始まり、固定予算が意味を持たなかった（「高性能PCでも約2GBしか
 *    使えない」見え方の主因候補）。
 *  - 逆に上限が大きい環境（8GB級）でも固定予算で頭打ちになり、
 *    余裕があるのに劣化した。
 *
 * 新方式:
 *  - ソフト予算 = 画質別基準（従来値）。超えたらまず解放要求
 *    （reclaimer）を出し、画質は落とさない。
 *  - ハード上限 = ヒープ上限 − 確保量（reserve）。確保量は絶対量と
 *    割合の両方で決め、小さい上限では割合が、大きい上限では
 *    絶対量の上限が効く。78%一律より、上限が大きいほど使える割合が
 *    上がり、小さい上限では従来以上に守る。
 *  - 実効予算（劣化判定用）= ソフト予算を、実測上限に余裕がある
 *    場合に限り上限の一定割合まで引き上げる。引き上げ幅は画質別に
 *    上限を設け、deviceMemory が小さい端末では引き上げない
 *    （WebView 全体で落ちるため）。
 *  - GPU 側は CPU と別予算。VRAM は取得できないため、台帳の推定
 *    バイト量に対する「推定予算」として扱い、実測とは言わない。
 *  - 上限が取得できない環境（Safari / Firefox）では固定予算の
 *    保守側（プラットフォーム安全率）で判定する。
 */
import { MB, type PlatformKind } from './types.ts'
import type { QualityLevel } from '../quality.ts'

export interface AdaptiveBudget {
  level: QualityLevel
  /** ソフト予算（超えたら解放要求。画質は落とさない） */
  softHeapBytes: number
  /** 実効予算（持続的に超えたら段階劣化の対象） */
  heapBytes: number
  /** ハード上限（ヒープ上限−確保量）。上限不明なら null */
  hardHeapBytes: number | null
  /** GPU 推定予算（台帳推定バイト量用。VRAM 実測ではない） */
  gpuBytes: number
  geometries: number
  textures: number
  /** 予算の根拠（診断表示用） */
  basis: string
}

/** 画質別基準（従来の固定予算。ソフト予算として維持） */
export const BASE_HEAP_BYTES: Record<QualityLevel, number> = {
  low: 750 * MB,
  mid: 1600 * MB,
  high: 3400 * MB,
  ultra: 3800 * MB,
}
const BASE_GEOMETRIES: Record<QualityLevel, number> = { low: 6000, mid: 12000, high: 22000, ultra: 32000 }
const BASE_TEXTURES: Record<QualityLevel, number> = { low: 900, mid: 1600, high: 2800, ultra: 4200 }
/** GPU 推定予算。テクスチャ＋ジオメトリ＋RT の台帳推定に対する目安 */
const BASE_GPU_BYTES: Record<QualityLevel, number> = {
  low: 512 * MB,
  mid: 1024 * MB,
  high: 2048 * MB,
  ultra: 2560 * MB,
}
/** 実効予算の引き上げ上限（ソフト予算比）。低画質は引き上げない */
const EXPANSION_CAP: Record<QualityLevel, number> = { low: 1, mid: 1.15, high: 1.45, ultra: 1.5 }
/** 実効予算はヒープ上限のこの割合を超えない */
const LIMIT_FRACTION = 0.6

/** プラットフォーム別の安全率（上限不明時・GPU予算に掛ける） */
export function platformSafetyFactor(platform: PlatformKind): number {
  switch (platform) {
    case 'ios-safari':
      return 0.7 // タブ単位上限が厳しく、超過で即リロードされる
    case 'android-webview':
      return 0.8 // プロセス全体（ネイティブ含む）で OOM kill される
    case 'android-chrome':
      return 0.9
    case 'electron':
      return 1.0 // 自前プロセス。上限は設定側で緩められる
    case 'desktop-browser':
      return 1.0
    default:
      return 0.85
  }
}

/**
 * ヒープ上限に対する確保量（reserve）。
 * 小さい上限では最低128MB、大きい上限では最大384MB。
 * 例: 上限700MB→確保128MB（実効572MB、旧78%の546MBと同等に守る）
 *     上限2GB→確保約246MB（実効約1.80GB、旧1.60GBより使える）
 *     上限4GB→確保384MB（実効約3.71GB、旧3.20GB）
 *     上限8GB→確保384MB（実効約7.81GB、旧6.40GB）
 */
export function heapReserveBytes(limitBytes: number): number {
  return Math.min(384 * MB, Math.max(128 * MB, limitBytes * 0.12))
}

export function hardHeapBytes(limitBytes: number | null): number | null {
  if (limitBytes === null || !Number.isFinite(limitBytes) || limitBytes <= 0) return null
  return Math.max(0, limitBytes - heapReserveBytes(limitBytes))
}

/**
 * 実効ヒープ予算。memoryGuard.memoryPressure（互換API）と
 * 適応コントローラの両方が使う単一の算出。
 *
 * - 上限不明: ソフト予算そのまま
 * - 上限あり: min(ソフト, ハード) を下限とし、余裕がある場合のみ
 *   min(ソフト×引き上げ上限, 上限×60%, ハード) まで引き上げる。
 *   ただし deviceMemory が小さい（≤4GB）端末では引き上げない。
 */
export function effectiveHeapBudgetBytes(opts: {
  level: QualityLevel
  softHeapBytes: number
  heapLimitBytes: number | null
  deviceMemoryGb: number | null
}): number {
  const soft = opts.softHeapBytes
  const hard = hardHeapBytes(opts.heapLimitBytes)
  if (hard === null || opts.heapLimitBytes === null) return soft
  const floor = Math.min(soft, hard)
  const smallDevice = opts.deviceMemoryGb !== null && opts.deviceMemoryGb <= 4
  if (smallDevice) return floor
  // R3: 中画質は引き上げ上限1.15が低すぎ、高性能PC（deviceMemory8表示・
  // ヒープ上限3GB以上）でも実効1840MBで逼迫1.38→段階が張り付いた。
  // 上限の60%（LIMIT_FRACTION）という安全枠の中でだけ引き上げを広げる
  const capableDesktop =
    opts.deviceMemoryGb !== null && opts.deviceMemoryGb >= 8 && opts.heapLimitBytes >= 3 * 1024 * MB
  const cap = opts.level === 'mid' && capableDesktop ? 1.6 : EXPANSION_CAP[opts.level]
  const expanded = Math.min(soft * cap, opts.heapLimitBytes * LIMIT_FRACTION, hard)
  return Math.max(floor, expanded)
}

/** deviceMemory によるソフト予算の切り下げ（従来 memoryBudgetFor と同じ規則） */
export function softHeapBytesFor(level: QualityLevel, deviceMemoryGb: number | null): number {
  const base = BASE_HEAP_BYTES[level]
  if (deviceMemoryGb === null || !Number.isFinite(deviceMemoryGb) || deviceMemoryGb <= 0) return base
  if ((level === 'high' || level === 'ultra') && deviceMemoryGb >= 8) return base
  const capRatio = level === 'low' ? 0.2 : level === 'mid' ? 0.22 : 0.3
  const cap = deviceMemoryGb * 1024 * MB * capRatio
  return Math.min(base, Math.max(320 * MB, cap))
}

export function adaptiveBudgetFor(opts: {
  level: QualityLevel
  deviceMemoryGb: number | null
  heapLimitBytes: number | null
  platform: PlatformKind
}): AdaptiveBudget {
  const safety = platformSafetyFactor(opts.platform)
  let soft = softHeapBytesFor(opts.level, opts.deviceMemoryGb)
  // 上限が取れない環境ではプラットフォーム安全率で保守側に寄せる。
  // 上限が取れる環境では実測上限が支配的なので二重に絞らない。
  if (opts.heapLimitBytes === null) soft = Math.round(soft * safety)
  const heap = effectiveHeapBudgetBytes({
    level: opts.level,
    softHeapBytes: soft,
    heapLimitBytes: opts.heapLimitBytes,
    deviceMemoryGb: opts.deviceMemoryGb,
  })
  const hard = hardHeapBytes(opts.heapLimitBytes)
  const basis =
    opts.heapLimitBytes === null
      ? `固定予算×安全率${safety}（${opts.platform}、ヒープ上限取得不能）`
      : `ソフト${Math.round(soft / MB)}MB / 実効${Math.round(heap / MB)}MB / ハード${hard === null ? '不明' : `${Math.round(hard / MB)}MB`}（上限${Math.round(opts.heapLimitBytes / MB)}MB−確保${Math.round(heapReserveBytes(opts.heapLimitBytes) / MB)}MB）`
  return {
    level: opts.level,
    softHeapBytes: soft,
    heapBytes: heap,
    hardHeapBytes: hard,
    // GPU推定予算は端末メモリでも絞る（VRAM実測ではない推定予算）
    gpuBytes: Math.round(
      BASE_GPU_BYTES[opts.level] * safety *
        (opts.deviceMemoryGb !== null && opts.deviceMemoryGb > 0 ? Math.min(1, opts.deviceMemoryGb / 8) : 1),
    ),
    geometries: BASE_GEOMETRIES[opts.level],
    textures: BASE_TEXTURES[opts.level],
    basis,
  }
}
