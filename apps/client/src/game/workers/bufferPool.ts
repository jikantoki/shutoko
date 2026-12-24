/**
 * ArrayBuffer の所有権管理と Buffer Pool。
 *
 * Transferable で Worker へ渡したバッファは送信側で detach され使えなくなる。
 * 「同じバッファを二重に転送する」「detach 済みを読み書きする」事故を、
 * 所有権の状態遷移（owned → transferred → released）で検出する。
 */
import { isDetached } from './types.ts'

export type BufferState = 'owned' | 'transferred' | 'released'

/**
 * 所有権つきバッファ。transfer() は一度だけ呼べ、二度目は例外。
 * Pool の submit(..., { transfer: [owned.take()] }) のように使うか、
 * OwnedBuffer 自体を渡して Pool に take させる（pool.ts が対応）。
 */
export class OwnedBuffer {
  readonly buffer: ArrayBuffer
  private state: BufferState = 'owned'

  constructor(buffer: ArrayBuffer) {
    if (isDetached(buffer)) throw new Error('detach 済みバッファは所有できません')
    this.buffer = buffer
  }

  get byteLength(): number {
    return this.buffer.byteLength
  }

  get currentState(): BufferState {
    return this.state
  }

  /** 読み書き用ビュー。転送後は例外（detach 済みへのアクセス防止）。 */
  view<T extends ArrayBufferView>(ctor: new (buffer: ArrayBuffer) => T): T {
    this.assertOwned('view')
    return new ctor(this.buffer)
  }

  /** 転送用にバッファを取り出す。一度だけ成功し、二度目は例外。 */
  take(): ArrayBuffer {
    this.assertOwned('take')
    this.state = 'transferred'
    return this.buffer
  }

  /** 所有権を手放す（Pool へ返す等）。転送済みでも呼べる。 */
  release(): void {
    this.state = 'released'
  }

  private assertOwned(op: string): void {
    if (this.state !== 'owned') {
      throw new Error(`OwnedBuffer.${op}: 既に ${this.state} 状態です（二重転送・detach 後アクセスの防止）`)
    }
    if (isDetached(this.buffer)) {
      this.state = 'transferred'
      throw new Error(`OwnedBuffer.${op}: バッファは detach 済みです`)
    }
  }
}

/**
 * サイズクラス別の Buffer Pool。
 * Worker から戻ってきたバッファや、使い終わった作業バッファを再利用し、
 * 巨大 TypedArray の確保・GC スパイクを減らす。
 * 保持上限を超えた分は捨てる（メモリを際限なく抱えない）。
 */
export class BufferPool {
  private buckets = new Map<number, ArrayBuffer[]>()
  private pooledBytes = 0
  private readonly maxPooledBytes: number
  stats = { acquired: 0, reused: 0, released: 0, dropped: 0, droppedBytes: 0 }

  constructor(maxPooledBytes = 32 * 1024 * 1024) {
    this.maxPooledBytes = maxPooledBytes
  }

  /** サイズクラス（2の冪へ切り上げ、最小 256B）。 */
  static sizeClass(bytes: number): number {
    let size = 256
    while (size < bytes) size *= 2
    return size
  }

  /** bytes 以上入るバッファを取る。再利用時は中身は不定（ゼロクリアしない）。 */
  acquire(bytes: number): ArrayBuffer {
    this.stats.acquired++
    const cls = BufferPool.sizeClass(bytes)
    const bucket = this.buckets.get(cls)
    if (bucket && bucket.length > 0) {
      const buf = bucket.pop() as ArrayBuffer
      this.pooledBytes -= buf.byteLength
      if (!isDetached(buf) && buf.byteLength >= bytes) {
        this.stats.reused++
        return buf
      }
      // detach 済みが混ざっていたら捨てて新規確保へ
      this.stats.dropped++
    }
    return new ArrayBuffer(cls)
  }

  /** バッファを Pool へ返す。detach 済み・上限超過分は捨てる。 */
  release(buffer: ArrayBuffer): void {
    if (isDetached(buffer) || buffer.byteLength === 0) {
      this.stats.dropped++
      this.stats.droppedBytes += buffer.byteLength
      return
    }
    if (this.pooledBytes + buffer.byteLength > this.maxPooledBytes) {
      this.stats.dropped++
      this.stats.droppedBytes += buffer.byteLength
      return
    }
    const cls = BufferPool.sizeClass(buffer.byteLength)
    // サイズクラスちょうどのものだけ保持（半端な大きさは再利用率が低い）
    if (cls !== buffer.byteLength) {
      this.stats.dropped++
      this.stats.droppedBytes += buffer.byteLength
      return
    }
    let bucket = this.buckets.get(cls)
    if (!bucket) {
      bucket = []
      this.buckets.set(cls, bucket)
    }
    bucket.push(buffer)
    this.pooledBytes += buffer.byteLength
    this.stats.released++
  }

  get pooledByteLength(): number {
    return this.pooledBytes
  }

  /** 保持中のバッファを全て捨てる（メモリ逼迫時・終了時）。 */
  clear(): void {
    this.buckets.clear()
    this.pooledBytes = 0
  }
}
