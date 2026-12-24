/**
 * 一時バッファプール（R2 Muse 13）。
 *
 * ヒープ削減の具体機構その1。タイル統合・ジオメトリ生成などで
 * フレームごとに確保→破棄される ArrayBuffer / TypedArray を
 * サイズクラス別に再利用し、確保回数と GC 圧を下げる。
 * 保持量には上限（maxRetainedBytes）を設け、reclaimer 経由で
 * trim できる。プール自体が常駐を膨らませないことが前提。
 *
 * 使い方:
 *   const buf = pool.acquireFloat32(n)   // n 要素以上入る配列
 *   ... buf.subarray(0, n) を使う ...
 *   pool.release(buf)                    // 使い終わったら返す
 * 返却後の参照を使わないこと（次回 acquire で再利用される）。
 */

type AnyTypedArray = Float32Array | Float64Array | Uint8Array | Uint16Array | Uint32Array | Int32Array

const SIZE_CLASSES = [256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304]

function sizeClassFor(bytes: number): number {
  for (const c of SIZE_CLASSES) if (bytes <= c) return c
  // 最大クラス超は 1MB 単位に丸める
  return Math.ceil(bytes / 1048576) * 1048576
}

export interface PoolStats {
  acquires: number
  reuses: number
  allocations: number
  releases: number
  retainedBytes: number
  retainedCount: number
  /** 再利用率（reuses / acquires）。GC圧削減の目安 */
  reuseRate: number
}

export class BufferPool {
  private free = new Map<string, ArrayBuffer[]>()
  private retained = 0
  private acquires = 0
  private reuses = 0
  private allocations = 0
  private releases = 0
  readonly maxRetainedBytes: number

  constructor(maxRetainedBytes = 32 * 1024 * 1024) {
    this.maxRetainedBytes = maxRetainedBytes
  }

  private key(kind: string, bytes: number): string {
    return `${kind}:${sizeClassFor(bytes)}`
  }

  private acquireBuffer(kind: string, bytes: number): ArrayBuffer {
    this.acquires++
    const k = this.key(kind, bytes)
    const list = this.free.get(k)
    if (list && list.length > 0) {
      const buf = list.pop() as ArrayBuffer
      this.retained -= buf.byteLength
      this.reuses++
      return buf
    }
    this.allocations++
    return new ArrayBuffer(sizeClassFor(bytes))
  }

  acquireFloat32(elements: number): Float32Array {
    return new Float32Array(this.acquireBuffer('f32', elements * 4), 0, Math.max(0, elements))
  }
  acquireUint8(elements: number): Uint8Array {
    return new Uint8Array(this.acquireBuffer('u8', elements), 0, Math.max(0, elements))
  }
  acquireUint32(elements: number): Uint32Array {
    return new Uint32Array(this.acquireBuffer('u32', elements * 4), 0, Math.max(0, elements))
  }
  acquireInt32(elements: number): Int32Array {
    return new Int32Array(this.acquireBuffer('i32', elements * 4), 0, Math.max(0, elements))
  }

  /** 返却。保持上限を超える分は捨てる（GC に任せる） */
  release(view: AnyTypedArray): void {
    this.releases++
    const buf = view.buffer as ArrayBuffer
    if (this.retained + buf.byteLength > this.maxRetainedBytes) return
    const kind =
      view instanceof Float32Array ? 'f32' : view instanceof Uint8Array ? 'u8' : view instanceof Uint32Array ? 'u32' : 'i32'
    const k = this.key(kind, buf.byteLength)
    const list = this.free.get(k) ?? []
    // 同一バッファの二重返却を防ぐ
    if (list.includes(buf)) return
    list.push(buf)
    this.free.set(k, list)
    this.retained += buf.byteLength
  }

  /** 保持分を捨てる。捨てたバイト数を返す（reclaimer 接続用） */
  trim(level: 1 | 2 | 3 = 3): number {
    const keepRatio = level === 1 ? 0.5 : level === 2 ? 0.25 : 0
    const target = this.maxRetainedBytes * keepRatio
    let freed = 0
    for (const [k, list] of this.free) {
      while (list.length > 0 && this.retained > target) {
        const buf = list.pop() as ArrayBuffer
        this.retained -= buf.byteLength
        freed += buf.byteLength
      }
      if (list.length === 0) this.free.delete(k)
    }
    return freed
  }

  stats(): PoolStats {
    let count = 0
    for (const list of this.free.values()) count += list.length
    return {
      acquires: this.acquires,
      reuses: this.reuses,
      allocations: this.allocations,
      releases: this.releases,
      retainedBytes: this.retained,
      retainedCount: count,
      reuseRate: this.acquires === 0 ? 0 : this.reuses / this.acquires,
    }
  }
}

/**
 * 期限付きキャッシュ（ヒープ削減の具体機構その2）。
 * Map の際限ない増加を、件数上限＋TTL＋バイト上限で防ぐ。
 * 期限切れ・上限超過は古い順に捨て、reclaimer からも解放できる。
 */
export class BoundedCache<V> {
  private map = new Map<string, { value: V; bytes: number; expiresAt: number }>()
  private totalBytes = 0
  readonly maxEntries: number
  readonly maxBytes: number
  readonly ttlMs: number

  constructor(opts: { maxEntries: number; maxBytes: number; ttlMs: number }) {
    this.maxEntries = opts.maxEntries
    this.maxBytes = opts.maxBytes
    this.ttlMs = opts.ttlMs
  }

  get(key: string, nowMs: number): V | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    if (nowMs >= e.expiresAt) {
      this.delete(key)
      return undefined
    }
    // LRU: 参照したら末尾へ
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }

  set(key: string, value: V, bytes: number, nowMs: number): void {
    this.delete(key)
    this.map.set(key, { value, bytes: Math.max(0, bytes), expiresAt: nowMs + this.ttlMs })
    this.totalBytes += Math.max(0, bytes)
    this.evict(nowMs)
  }

  delete(key: string): boolean {
    const e = this.map.get(key)
    if (!e) return false
    this.totalBytes -= e.bytes
    return this.map.delete(key)
  }

  /** 期限切れを捨てる。捨てた推定バイト数を返す */
  purgeExpired(nowMs: number): number {
    let freed = 0
    for (const [k, e] of this.map) {
      if (nowMs >= e.expiresAt) {
        freed += e.bytes
        this.totalBytes -= e.bytes
        this.map.delete(k)
      }
    }
    return freed
  }

  private evict(nowMs: number): void {
    this.purgeExpired(nowMs)
    while (this.map.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldest = this.map.keys().next()
      if (oldest.done) break
      this.delete(oldest.value)
    }
  }

  /** 全解放（reclaimer 用）。推定バイト数を返す */
  clear(): number {
    const freed = this.totalBytes
    this.map.clear()
    this.totalBytes = 0
    return freed
  }

  stats(): { entries: number; bytes: number } {
    return { entries: this.map.size, bytes: this.totalBytes }
  }
}
