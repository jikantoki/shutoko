/**
 * リソース台帳（R2 Muse 13）。
 *
 * ジオメトリ／テクスチャの「個数」ではなく「推定バイト量」で
 * 逼迫を判定するための登録簿。Three.js オブジェクト自体は保持せず
 * （保持するとリーク源になる）、バイト数と種別だけを数える。
 * 登録は冪等な dispose トークンを返し、二重解放で負にならない。
 *
 * 注意（重複計上）: ArrayBuffer の実体は JS ヒープ実測にも含まれる。
 * 台帳は「内訳の推定」であり、ヒープ実測へ加算してはいけない。
 * GPU 側（テクスチャ・RT・GPUバッファ）はヒープ外の推定として
 * 別予算（budget.gpuBytes）と比較する。
 */
import { estimated, unavailable, type MemoryValue } from './types.ts'

export type ResourceKind =
  | 'arrayBuffer'
  | 'gpuBuffer'
  | 'texture'
  | 'renderTarget'
  | 'canvas'
  | 'worker'

export interface LedgerEntry {
  kind: ResourceKind
  bytes: number
  label: string
  /** Worker の場合の識別名（Worker別推定用） */
  owner?: string
}

export interface LedgerSnapshot {
  atMs: number
  byKind: Record<ResourceKind, MemoryValue>
  counts: Record<ResourceKind, number>
  /** GPU側推定合計（gpuBuffer+texture+renderTarget）。ヒープとは別予算 */
  gpuEstimatedBytes: number
  /** Worker別推定 */
  workers: { owner: string; bytes: number; count: number }[]
  /** セッション中のピーク（GPU推定 / ArrayBuffer推定） */
  peakGpuBytes: number
  peakArrayBufferBytes: number
}

const KINDS: ResourceKind[] = ['arrayBuffer', 'gpuBuffer', 'texture', 'renderTarget', 'canvas', 'worker']

/** テクスチャ推定バイト数。ミップマップ込みは約4/3倍 */
export function textureBytes(width: number, height: number, bytesPerPixel = 4, mipmaps = true): number {
  if (!(width > 0) || !(height > 0)) return 0
  const base = width * height * bytesPerPixel
  return Math.round(mipmaps ? base * (4 / 3) : base)
}

/** RenderTarget 推定（カラー＋深度/ステンシル＋MSAAサンプル） */
export function renderTargetBytes(
  width: number,
  height: number,
  opts?: { bytesPerPixel?: number; depthBytesPerPixel?: number; samples?: number },
): number {
  if (!(width > 0) || !(height > 0)) return 0
  const color = opts?.bytesPerPixel ?? 4
  const depth = opts?.depthBytesPerPixel ?? 4
  const samples = Math.max(1, opts?.samples ?? 1)
  return Math.round(width * height * (color * samples + depth))
}

/** Canvas 推定（2Dキャンバスは RGBA 4byte/px が目安） */
export function canvasBytes(width: number, height: number): number {
  return width > 0 && height > 0 ? width * height * 4 : 0
}

export class ResourceLedger {
  private entries = new Map<number, LedgerEntry>()
  private nextId = 1
  private peakGpu = 0
  private peakArrayBuffer = 0

  /**
   * 登録して dispose 関数を返す。dispose は何度呼んでも安全（冪等）。
   * bytes が不正なら登録せず no-op を返す。
   */
  register(entry: LedgerEntry): () => void {
    if (!Number.isFinite(entry.bytes) || entry.bytes < 0) return () => {}
    const id = this.nextId++
    this.entries.set(id, { ...entry, bytes: Math.round(entry.bytes) })
    this.updatePeaks()
    let done = false
    return () => {
      if (done) return
      done = true
      this.entries.delete(id)
    }
  }

  /** ラベル単位の一括解放（シーン遷移・ジャンプ後の整理用）。解放した推定バイト数を返す */
  releaseByLabel(label: string): number {
    let freed = 0
    for (const [id, e] of this.entries) {
      if (e.label === label) {
        freed += e.bytes
        this.entries.delete(id)
      }
    }
    return freed
  }

  private totals(): { bytes: Record<ResourceKind, number>; counts: Record<ResourceKind, number> } {
    const bytes = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<ResourceKind, number>
    const counts = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<ResourceKind, number>
    for (const e of this.entries.values()) {
      bytes[e.kind] += e.bytes
      counts[e.kind]++
    }
    return { bytes, counts }
  }

  private gpuBytes(bytes: Record<ResourceKind, number>): number {
    return bytes.gpuBuffer + bytes.texture + bytes.renderTarget
  }

  private updatePeaks(): void {
    const { bytes } = this.totals()
    this.peakGpu = Math.max(this.peakGpu, this.gpuBytes(bytes))
    this.peakArrayBuffer = Math.max(this.peakArrayBuffer, bytes.arrayBuffer)
  }

  snapshot(nowMs: number): LedgerSnapshot {
    const { bytes, counts } = this.totals()
    const byKind = Object.fromEntries(
      KINDS.map((k) => [k, counts[k] === 0 && bytes[k] === 0 ? unavailable(`ledger:${k}`) : estimated(bytes[k], `ledger:${k}`)]),
    ) as Record<ResourceKind, MemoryValue>
    const workerMap = new Map<string, { owner: string; bytes: number; count: number }>()
    for (const e of this.entries.values()) {
      if (e.kind !== 'worker') continue
      const owner = e.owner ?? e.label
      const w = workerMap.get(owner) ?? { owner, bytes: 0, count: 0 }
      w.bytes += e.bytes
      w.count++
      workerMap.set(owner, w)
    }
    return {
      atMs: nowMs,
      byKind,
      counts,
      gpuEstimatedBytes: this.gpuBytes(bytes),
      workers: [...workerMap.values()].sort((a, b) => b.bytes - a.bytes),
      peakGpuBytes: this.peakGpu,
      peakArrayBufferBytes: this.peakArrayBuffer,
    }
  }

  get size(): number {
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }
}
