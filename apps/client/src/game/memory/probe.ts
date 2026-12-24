/**
 * 環境検出と実測 API のラッパ（R2 Muse 13）。
 * すべて feature-detect し、非対応環境では unavailable を返す。
 * 手動 GC（window.gc 等）には一切依存しない。
 */
import { unavailable, type HeapReading, type MemoryValue, type PlatformKind } from './types.ts'

interface PerformanceMemoryLike {
  usedJSHeapSize?: unknown
  totalJSHeapSize?: unknown
  jsHeapSizeLimit?: unknown
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** performance.memory（Chromium 系のみ）。Firefox / Safari では取得不能 */
export function readHeap(perf: unknown = globalThis.performance): HeapReading {
  const mem = (perf as { memory?: PerformanceMemoryLike } | undefined)?.memory
  if (!mem) return { usedBytes: null, totalBytes: null, limitBytes: null, kind: 'unavailable' }
  const used = num(mem.usedJSHeapSize)
  const total = num(mem.totalJSHeapSize)
  const limit = num(mem.jsHeapSizeLimit)
  if (used === null && limit === null) {
    return { usedBytes: null, totalBytes: null, limitBytes: null, kind: 'unavailable' }
  }
  return { usedBytes: used, totalBytes: total, limitBytes: limit, kind: 'measured' }
}

/** navigator.deviceMemory（GB、0.25〜8 に丸められる粗い値。RAM 実測ではない） */
export function readDeviceMemoryGb(nav: unknown = globalThis.navigator): number | null {
  const v = (nav as { deviceMemory?: unknown } | undefined)?.deviceMemory
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** navigator.hardwareConcurrency（Worker 同時実行数の目安） */
export function readHardwareConcurrency(nav: unknown = globalThis.navigator): number | null {
  const v = (nav as { hardwareConcurrency?: unknown } | undefined)?.hardwareConcurrency
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null
}

/**
 * UA 文字列からの環境種別判定（純粋関数・テスト可能）。
 * 判定は予算の安全率調整だけに使い、メモリ量の推定には使わない。
 */
export function platformKindFor(userAgent: string, opts?: { electron?: boolean; capacitor?: boolean }): PlatformKind {
  if (opts?.electron || /\bElectron\//.test(userAgent)) return 'electron'
  const ua = userAgent || ''
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua))
  if (ios) return 'ios-safari' // iOS は全ブラウザが WebKit で、タブ単位の上限が厳しい
  if (/Android/.test(ua)) {
    // WebView は "; wv)" を含む。Capacitor 経由も WebView として扱う
    if (opts?.capacitor || /; wv\)/.test(ua) || /Version\/[\d.]+ Chrome\//.test(ua)) return 'android-webview'
    return 'android-chrome'
  }
  if (/Chrome\/|Chromium\/|Firefox\/|Safari\//.test(ua)) return 'desktop-browser'
  return 'unknown'
}

export function currentPlatformKind(): PlatformKind {
  const g = globalThis as { navigator?: { userAgent?: string }; Capacitor?: unknown; process?: { versions?: { electron?: string } } }
  return platformKindFor(g.navigator?.userAgent ?? '', {
    electron: typeof g.process?.versions?.electron === 'string',
    capacitor: g.Capacitor !== undefined,
  })
}

export interface UserAgentMemoryBreakdown {
  total: MemoryValue
  /** 内訳（types ごとの推定。合計と重なるため total へ加算しない） */
  parts: { types: string[]; bytes: number }[]
}

/**
 * performance.measureUserAgentSpecificMemory()。
 * cross-origin isolated かつ Chromium 系でのみ使え、呼び出し自体が
 * 重く（GC を誘発しうる）ため、定期監視ではなく低頻度の診断用。
 * 戻り値は JS ヒープ等を含む総量なので、performance.memory と
 * 加算すると二重計上になる。単独の総量として扱うこと。
 */
export async function measureUserAgentMemory(
  perf: unknown = globalThis.performance,
): Promise<UserAgentMemoryBreakdown> {
  const fn = (perf as { measureUserAgentSpecificMemory?: unknown } | undefined)?.measureUserAgentSpecificMemory
  if (typeof fn !== 'function') {
    return { total: unavailable('measureUserAgentSpecificMemory'), parts: [] }
  }
  try {
    const r = (await (fn as () => Promise<unknown>).call(perf)) as {
      bytes?: unknown
      breakdown?: { bytes?: unknown; types?: unknown }[]
    }
    const bytes = num(r?.bytes)
    if (bytes === null) return { total: unavailable('measureUserAgentSpecificMemory'), parts: [] }
    const parts = Array.isArray(r.breakdown)
      ? r.breakdown
          .filter((p) => num(p?.bytes) !== null)
          .map((p) => ({
            types: Array.isArray(p.types) ? p.types.filter((t): t is string => typeof t === 'string') : [],
            bytes: num(p.bytes) as number,
          }))
      : []
    // API 自体が「推定」として返す値なので estimated 扱い
    return { total: { bytes, kind: 'estimated', source: 'measureUserAgentSpecificMemory' }, parts }
  } catch {
    return { total: unavailable('measureUserAgentSpecificMemory'), parts: [] }
  }
}
