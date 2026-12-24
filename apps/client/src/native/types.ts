/**
 * ネイティブ連携 API の型定義（正本）。
 *
 * 実装側:
 * - Electron: apps/client/electron/preload.cjs が window.shutokoNative を公開
 * - Android / iOS: ネイティブプロジェクト側が window.ShutokoNativeMemory
 *   （JSON 文字列を返す）を注入する契約。手順は docs/r2-muse-native.md
 * - ブラウザ: どちらも無く、performance.memory 等のフォールバックで動く
 *
 * プライバシー: 端末固有 ID・アカウント情報は一切含めない。
 * 渡すのは搭載メモリ・CPU 数・GPU 状態など性能判断に必要な値だけ。
 */

export type NativeEnvironmentKind = 'electron' | 'capacitor-android' | 'capacitor-ios' | 'browser'

export interface NativeMemoryProfile {
  tier: string
  totalMb: number
  heapOldSpaceMb: number
  heapLimitApproxMb: number
  externalBudgetMb: number
  cacheQuotaMb: number
  maxCacheFileMb: number
  suggestedWorkers: number
}

export interface NativeGpuStatus {
  webgl: string
  gpuCompositing: string
  rasterization: string
  softwareWebgl: boolean
  softwareCompositing: boolean
  hardwareAccelerated: boolean
}

export interface NativeInfo {
  version: number
  platform: string
  arch: string
  versions: { electron?: string; chrome?: string; v8?: string; node?: string }
  cpuCount: number
  totalMemoryBytes: number
  profile: NativeMemoryProfile
  hardwareAccelerationEnabled?: boolean
  gpu?: {
    featureStatus: NativeGpuStatus
    info: {
      auxAttributes: { glRenderer: string | null; glVendor: string | null; glVersion: string | null }
      gpuDevice: { vendorId: number | null; deviceId: number | null; active: boolean | null }[]
    } | null
  }
  displays?: { width: number; height: number; scaleFactor: number; displayFrequency: number | null }[]
}

export interface NativeMemorySnapshot {
  totalMemoryBytes: number
  freeMemoryBytes: number | null
  freeRatio: number | null
  profile: NativeMemoryProfile | null
  mainProcess: {
    rssBytes: number
    heapUsedBytes: number
    heapTotalBytes: number
    externalBytes: number
    arrayBuffersBytes: number
    heapSizeLimitBytes: number
  } | null
  /** プロセス種別ごとのワーキングセット（Browser / Tab / GPU / Utility 等） */
  processesBytes: Record<string, number>
  pressureLevel: 'normal' | 'warning' | 'critical'
}

export type NativeEvent =
  | { type: 'memory-pressure'; level: 'normal' | 'warning' | 'critical' }
  | { type: 'gpu-software-rendering'; [k: string]: unknown }
  | { type: 'child-process-gone'; processType: string; reason: string }
  | { type: 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen' }

export interface NativeCacheStat {
  key: string
  bytes: number
  modifiedAt: number
}

export interface ShutokoNativeBridge {
  version: number
  getInfo(): Promise<NativeInfo>
  getMemory(): Promise<NativeMemorySnapshot>
  onEvent(cb: (event: NativeEvent) => void): () => void
  cache: {
    stat(key: string): Promise<NativeCacheStat | null>
    readRange(
      key: string,
      offset: number,
      length: number,
    ): Promise<{ data: Uint8Array; bytes: number; eof: boolean }>
    writeChunk(
      key: string,
      offset: number,
      data: Uint8Array,
      truncate?: boolean,
    ): Promise<NativeCacheStat | null>
    remove(key: string): Promise<boolean>
  }
  utility: {
    sha256Cache(key: string): Promise<{ sha256: string; bytes: number }>
    gunzipCache(key: string, outKey: string): Promise<{ bytes: number }>
  }
}

/**
 * Android / iOS ネイティブ側が注入するメモリ情報ブリッジの契約。
 * getMemoryInfoJson は JSON 文字列を返す（JavascriptInterface /
 * WKScriptMessageHandler の制約に合わせ、同期で小さく返す）。
 * 形式: {"totalMemoryBytes":n,"availableMemoryBytes":n|null,
 *        "lowMemory":bool,"thermalState":"nominal|fair|serious|critical|null",
 *        "refreshRateHz":n|null}
 */
export interface MobileNativeMemoryBridge {
  getMemoryInfoJson(): string
}

export interface MobileMemoryInfo {
  totalMemoryBytes: number | null
  availableMemoryBytes: number | null
  lowMemory: boolean
  thermalState: 'nominal' | 'fair' | 'serious' | 'critical' | null
  refreshRateHz: number | null
}
