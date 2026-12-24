/**
 * メモリ計測の共通型（R2 Muse 13）。
 *
 * 原則: 取得できない RAM / VRAM を正確な値として扱わない。
 * すべての計測値は「実測 (measured) / 推定 (estimated) / 取得不能
 * (unavailable)」を明示し、取得不能は bytes=null で表す。
 * API 間の重複計上を避けるため、合計は「どの API 由来か」を
 * 保持したまま、重なる分を二重に足さない（ledger.ts / probe.ts）。
 */

export const MB = 1024 * 1024

/** 劣化段階。0 = 通常、1 = 解像度低下、2 = 表示半径縮小、3 = キャッシュ解放＋さらに縮小、4 = 省メモリ再読み込み提案 */
export type MemoryStage = 0 | 1 | 2 | 3 | 4

export type MeasurementKind = 'measured' | 'estimated' | 'unavailable'

export interface MemoryValue {
  /** バイト数。取得不能なら null（0 と混同しない） */
  bytes: number | null
  kind: MeasurementKind
  /** 由来（例: 'performance.memory', 'ledger:texture', 'measureUserAgentSpecificMemory'） */
  source: string
}

export function measured(bytes: number, source: string): MemoryValue {
  return { bytes: Math.max(0, bytes), kind: 'measured', source }
}
export function estimated(bytes: number, source: string): MemoryValue {
  return { bytes: Math.max(0, bytes), kind: 'estimated', source }
}
export function unavailable(source: string): MemoryValue {
  return { bytes: null, kind: 'unavailable', source }
}

/** 実行環境の種別。予算の安全率を変えるためだけに使う（RAM 実測ではない） */
export type PlatformKind =
  | 'ios-safari'
  | 'android-chrome'
  | 'android-webview'
  | 'electron'
  | 'desktop-browser'
  | 'unknown'

export interface HeapReading {
  /** performance.memory.usedJSHeapSize（取れなければ null） */
  usedBytes: number | null
  /** performance.memory.totalJSHeapSize */
  totalBytes: number | null
  /** performance.memory.jsHeapSizeLimit。ブラウザが決める上限で、端末 RAM ではない */
  limitBytes: number | null
  kind: MeasurementKind
}

export interface MemorySnapshot {
  atMs: number
  heap: HeapReading
  /** 台帳（ledger）由来の推定内訳。ヒープ実測とは重なるため単純加算しない */
  arrayBuffers: MemoryValue
  gpuBuffers: MemoryValue
  textures: MemoryValue
  renderTargets: MemoryValue
  canvases: MemoryValue
  workers: MemoryValue
  /** measureUserAgentSpecificMemory の総量（取れた場合のみ。ヒープと重複するので加算禁止） */
  userAgentTotal: MemoryValue
  geometries: number
  textureCount: number
}
