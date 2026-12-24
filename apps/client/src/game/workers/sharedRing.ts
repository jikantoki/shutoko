/**
 * SharedArrayBuffer + Atomics のリングバッファ（任意経路）。
 *
 * SharedArrayBuffer は cross-origin isolation（COOP/COEP）が無いと使えない。
 * 判定を満たす場合だけ SAB 経路を使い、満たさなければ Transferable 方式へ
 * 戻す。メインスレッドでは Atomics.wait を絶対に呼ばない（ブロック禁止）。
 * 設定案と影響調査は docs/r2-muse-workers.md。
 */

export interface SharedMemorySupport {
  supported: boolean
  reason: string
}

/**
 * SAB が使えるか判定する。env を渡すとテスト用に条件を差し替えられる。
 * ブラウザでは crossOriginIsolated === true が必須条件。
 */
export function detectSharedArrayBuffer(env?: {
  hasSharedArrayBuffer?: boolean
  hasAtomics?: boolean
  crossOriginIsolated?: boolean
}): SharedMemorySupport {
  const g = globalThis as { SharedArrayBuffer?: unknown; Atomics?: unknown; crossOriginIsolated?: unknown }
  const hasSAB = env?.hasSharedArrayBuffer ?? typeof g.SharedArrayBuffer === 'function'
  const hasAtomics = env?.hasAtomics ?? typeof g.Atomics === 'object'
  const isolated = env?.crossOriginIsolated ?? g.crossOriginIsolated === true
  if (!hasSAB) return { supported: false, reason: 'SharedArrayBuffer が無い環境' }
  if (!hasAtomics) return { supported: false, reason: 'Atomics が無い環境' }
  if (!isolated) return { supported: false, reason: 'crossOriginIsolated でない（COOP/COEP 未設定）' }
  return { supported: true, reason: 'cross-origin isolation 有効' }
}

/**
 * バイト列のリングバッファ。先頭 16B がヘッダ（head/tail/capacity/seq の Int32）。
 * 各メッセージは [長さ u32][本文] で、末尾で足りなければ先頭へ回る。
 * push は満杯なら false（ブロックしない＝バックプレッシャーを呼び側へ返す）。
 * SAB 上でも通常 ArrayBuffer 上でも同じコードで動く（後者は単一スレッド用）。
 */
export class ByteRingBuffer {
  readonly buffer: ArrayBuffer | SharedArrayBuffer
  private header: Int32Array
  private data: Uint8Array
  private capacity: number

  /** capacityBytes はデータ部容量。SAB が使える環境では useShared=true で共有メモリ化。 */
  constructor(capacityBytes: number, useShared = false) {
    this.capacity = Math.max(64, capacityBytes)
    const total = 16 + this.capacity
    if (useShared && detectSharedArrayBuffer().supported) {
      this.buffer = new SharedArrayBuffer(total)
    } else if (useShared && typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object') {
      // Node 等、crossOriginIsolated 概念が無いが SAB 自体は使える環境向け。
      // ブラウザで isolation 無しに SAB を作ろうとすると例外になるため try で守る。
      try {
        this.buffer = new SharedArrayBuffer(total)
      } catch {
        this.buffer = new ArrayBuffer(total)
      }
    } else {
      this.buffer = new ArrayBuffer(total)
    }
    this.header = new Int32Array(this.buffer, 0, 4)
    this.data = new Uint8Array(this.buffer, 16, this.capacity)
    Atomics.store(this.header, 2, this.capacity)
  }

  /** 既存バッファ（Worker から受け取った SAB 等）を包む。 */
  static wrap(buffer: ArrayBuffer | SharedArrayBuffer): ByteRingBuffer {
    const ring = Object.create(ByteRingBuffer.prototype) as ByteRingBuffer
    const r = ring as unknown as { buffer: ArrayBuffer | SharedArrayBuffer; header: Int32Array; data: Uint8Array; capacity: number }
    r.buffer = buffer
    r.header = new Int32Array(buffer, 0, 4)
    r.capacity = Atomics.load(r.header, 2)
    r.data = new Uint8Array(buffer, 16, r.capacity)
    return ring
  }

  get isShared(): boolean {
    return typeof SharedArrayBuffer === 'function' && this.buffer instanceof SharedArrayBuffer
  }

  /** 使用中バイト数（ヘッダ分除く）。 */
  get usedBytes(): number {
    const head = Atomics.load(this.header, 0)
    const tail = Atomics.load(this.header, 1)
    return (tail - head + this.capacity) % this.capacity
  }

  /** 空きバイト数。満杯と空を区別するため 1B は常に空けておく。 */
  get freeBytes(): number {
    return this.capacity - 1 - this.usedBytes
  }

  /** メッセージを積む。入らなければ false（待たない）。 */
  tryPush(message: Uint8Array): boolean {
    const need = 4 + message.byteLength
    if (need > this.freeBytes) return false
    let tail = Atomics.load(this.header, 1)
    const writeByte = (b: number) => {
      this.data[tail] = b
      tail = (tail + 1) % this.capacity
    }
    const len = message.byteLength
    writeByte(len & 0xff)
    writeByte((len >> 8) & 0xff)
    writeByte((len >> 16) & 0xff)
    writeByte((len >> 24) & 0xff)
    for (let i = 0; i < len; i++) writeByte(message[i])
    // 本文を書き終えてから tail を公開する（読み側が半端なデータを見ない）
    Atomics.store(this.header, 1, tail)
    Atomics.add(this.header, 3, 1)
    return true
  }

  /** メッセージを1件取り出す。空なら null（待たない）。 */
  tryPop(): Uint8Array | null {
    let head = Atomics.load(this.header, 0)
    const tail = Atomics.load(this.header, 1)
    if (head === tail) return null
    const readByte = (): number => {
      const b = this.data[head]
      head = (head + 1) % this.capacity
      return b
    }
    const len = readByte() | (readByte() << 8) | (readByte() << 16) | (readByte() << 24)
    const out = new Uint8Array(len)
    for (let i = 0; i < len; i++) out[i] = readByte()
    Atomics.store(this.header, 0, head)
    return out
  }

  /** 積まれた総メッセージ数（seq）。 */
  get sequence(): number {
    return Atomics.load(this.header, 3)
  }
}
