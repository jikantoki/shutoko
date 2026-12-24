/**
 * 実行環境の判定と、ネイティブ／ブラウザ共通のメモリ情報取得。
 * 既存 platform.ts の判定を置き換えるものではなく、性能判断用に
 * 搭載メモリ・CPU・リフレッシュレート等を足すための層。
 * どの環境でも例外を投げず、取れない値は null で返す。
 */
import { parseMobileMemoryInfo, profileForTotalMemoryBytes } from './profile.ts'
import type {
  MobileMemoryInfo,
  NativeEnvironmentKind,
  NativeInfo,
  NativeMemoryProfile,
  ShutokoNativeBridge,
} from './types.ts'

interface NativeGlobals {
  shutokoNative?: ShutokoNativeBridge
  ShutokoNativeMemory?: { getMemoryInfoJson(): string }
  Capacitor?: {
    isNativePlatform?: () => boolean
    getPlatform?: () => string
  }
}

function globals(): NativeGlobals {
  return globalThis as unknown as NativeGlobals
}

export function electronBridge(): ShutokoNativeBridge | null {
  const b = globals().shutokoNative
  return b && typeof b.getInfo === 'function' ? b : null
}

export function mobileMemoryBridge(): MobileMemoryInfo | null {
  try {
    const b = globals().ShutokoNativeMemory
    if (!b || typeof b.getMemoryInfoJson !== 'function') return null
    return parseMobileMemoryInfo(b.getMemoryInfoJson())
  } catch {
    return null
  }
}

export function nativeEnvironmentKind(): NativeEnvironmentKind {
  if (electronBridge()) return 'electron'
  const cap = globals().Capacitor
  try {
    if (cap?.isNativePlatform?.()) {
      return cap.getPlatform?.() === 'ios' ? 'capacitor-ios' : 'capacitor-android'
    }
  } catch {
    // Capacitor 未初期化時はブラウザ扱い
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  if (/Electron/i.test(ua)) return 'electron'
  return 'browser'
}

export interface JsHeapInfo {
  usedBytes: number | null
  totalBytes: number | null
  /** performance.memory.jsHeapSizeLimit。ポインタ圧縮ケージで約4GBが天井 */
  limitBytes: number | null
}

export function jsHeapInfo(): JsHeapInfo {
  const mem = (performance as unknown as {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number }
  }).memory
  if (!mem) return { usedBytes: null, totalBytes: null, limitBytes: null }
  return {
    usedBytes: mem.usedJSHeapSize ?? null,
    totalBytes: mem.totalJSHeapSize ?? null,
    limitBytes: mem.jsHeapSizeLimit ?? null,
  }
}

export interface NativeEnvironment {
  kind: NativeEnvironmentKind
  /** 実搭載メモリ（Electron / モバイルブリッジ）。ブラウザでは null */
  totalMemoryBytes: number | null
  /** navigator.deviceMemory（GB、8で頭打ち）。取れなければ null */
  deviceMemoryGb: number | null
  cpuCount: number
  profile: NativeMemoryProfile
  heap: JsHeapInfo
  mobile: MobileMemoryInfo | null
  /** Electron の詳細情報（非 Electron では null） */
  electron: NativeInfo | null
}

/**
 * 環境情報をまとめて取る。Electron では IPC 1回、モバイルでは
 * ブリッジ同期読み取り、ブラウザでは deviceMemory からの推定。
 */
export async function getNativeEnvironment(): Promise<NativeEnvironment> {
  const kind = nativeEnvironmentKind()
  const cpuCount =
    typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4
  const deviceMemoryGb =
    typeof navigator !== 'undefined'
      ? ((navigator as unknown as { deviceMemory?: number }).deviceMemory ?? null)
      : null
  const mobile = kind === 'capacitor-android' || kind === 'capacitor-ios' ? mobileMemoryBridge() : null

  let electron: NativeInfo | null = null
  const bridge = electronBridge()
  if (bridge) {
    try {
      electron = await bridge.getInfo()
    } catch {
      electron = null
    }
  }

  const totalMemoryBytes =
    electron?.totalMemoryBytes ??
    mobile?.totalMemoryBytes ??
    (deviceMemoryGb !== null ? deviceMemoryGb * 1024 * 1024 * 1024 : null)

  return {
    kind,
    totalMemoryBytes,
    deviceMemoryGb,
    cpuCount,
    profile: electron?.profile ?? profileForTotalMemoryBytes(totalMemoryBytes, cpuCount),
    heap: jsHeapInfo(),
    mobile,
    electron,
  }
}

/**
 * measureUserAgentSpecificMemory（対応ブラウザのみ、要クロスオリジン分離）。
 * ArrayBuffer 等を含むページ全体の概算。取れなければ null。
 */
export async function measurePageMemoryBytes(): Promise<number | null> {
  const fn = (performance as unknown as {
    measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>
  }).measureUserAgentSpecificMemory
  if (typeof fn !== 'function') return null
  try {
    const r = await fn.call(performance)
    return typeof r?.bytes === 'number' ? r.bytes : null
  } catch {
    return null
  }
}
