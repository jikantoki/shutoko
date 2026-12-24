/**
 * 地図データ永続キャッシュの保存層（OPFS / IndexedDB / メモリ）。
 *
 * 意図: 一都三県〜将来の日本全国規模では、地図タイルを毎回ネットワークから
 * 取り直す・解析済みデータを RAM に常駐させる構造が起動時間とメモリを圧迫する。
 * ここは「URL 単位の生バイト列を端末に残す」だけの薄い層で、世代管理・LRU・
 * 整合性は mapCache.ts が持つ。保存層が使えない環境（Safari の古い版・
 * WebView・プライベートモード等）では例外を投げずに null / false を返し、
 * 呼び出し側が通常 fetch に戻れるようにする（キャッシュが無くても動く、が絶対条件）。
 *
 * 名前空間は地図キャッシュ専用（OPFS の専用ディレクトリ / 専用 IndexedDB）。
 * ゲームのセーブデータ（localStorage 等）やアカウント情報には一切触れない。
 * clear() が消すのはこの名前空間の中だけ。
 */

/** 保存層の種類。統計表示とフォールバック判定に使う */
export type MapCacheBackendKind = 'opfs' | 'indexeddb' | 'memory' | 'none'

export interface MapCacheBackend {
  readonly kind: MapCacheBackendKind
  /** キーの生バイト列。無ければ・読めなければ null（破損も null 扱いで再取得へ） */
  get(key: string): Promise<Uint8Array | null>
  /** 保存できたら true。容量不足等で保存できなくても例外にしない */
  put(key: string, data: Uint8Array): Promise<boolean>
  delete(key: string): Promise<void>
  /** keys() が返した生の名前で消す（孤児掃除用） */
  deleteRaw?(name: string): Promise<void>
  /** この名前空間の全キー */
  keys(): Promise<string[]>
  /** 名前空間内だけを全消去する */
  clear(): Promise<void>
}

/** キー→ファイル名。URL をそのままファイル名にしない（長さ・記号・衝突回避） */
export async function storageFileName(key: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    try {
      const digest = await subtle.digest('SHA-256', new TextEncoder().encode(key))
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('') + '.bin'
    } catch {
      // 非セキュアコンテキスト等では下の FNV に落とす
    }
  }
  // FNV-1a 64bit 相当を 2 系統回して衝突を実用上避ける（暗号用途ではない）
  let h1 = 0xcbf29ce484222325n
  let h2 = 0x84222325cbf29ce4n
  for (let i = 0; i < key.length; i++) {
    const c = BigInt(key.charCodeAt(i))
    h1 = ((h1 ^ c) * 0x100000001b3n) & 0xffffffffffffffffn
    h2 = ((h2 ^ (c + BigInt(i))) * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return `fnv-${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}.bin`
}

/** 内容ハッシュ（sha256 16進）。subtle が無い環境では null（検証を諦めてサイズで見る） */
export async function sha256Hex(data: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null
  try {
    // SharedArrayBuffer 由来でない通常の Uint8Array 前提。view の範囲だけを渡す
    const view = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
      ? data
      : data.slice()
    const digest = await subtle.digest('SHA-256', view as BufferSource)
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

const OPFS_DIR = 'shutoko-map-cache-v1'

interface OpfsDirHandle {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<OpfsDirHandle>
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandle>
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>
  keys(): AsyncIterable<string>
}
interface OpfsFileHandle {
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; size: number }>
  createWritable(): Promise<{
    write(data: BufferSource): Promise<void>
    close(): Promise<void>
    abort(): Promise<void>
  }>
  /** Worker 専用の同期アクセス（対応環境のみ） */
  createSyncAccessHandle?: () => Promise<{
    read(buffer: ArrayBuffer, opts?: { at?: number }): number
    write(buffer: BufferSource, opts?: { at?: number }): number
    truncate(size: number): void
    flush(): void
    close(): void
    getSize(): number
  }>
}

function opfsRoot(): Promise<OpfsDirHandle> | null {
  const storage = (globalThis.navigator as { storage?: { getDirectory?: unknown } } | undefined)?.storage
  if (!storage || typeof storage.getDirectory !== 'function') return null
  return (storage.getDirectory as () => Promise<OpfsDirHandle>).call(storage)
}

/**
 * OPFS バックエンド。ファイル単位で保存し、書き込みは一時ファイル→
 * 本ファイルへの差し替え（世代切替）で行うため、書き込み途中でタブが
 * 落ちても本ファイルは前の完全な内容か不在のどちらかになる。
 * createSyncAccessHandle が使える Worker 環境では同期読み書きを使う。
 */
export class OpfsBackend implements MapCacheBackend {
  readonly kind = 'opfs' as const
  private dirPromise: Promise<OpfsDirHandle> | null = null
  private readonly rootOverride?: () => Promise<OpfsDirHandle>

  constructor(rootOverride?: () => Promise<OpfsDirHandle>) {
    this.rootOverride = rootOverride
  }

  static supported(): boolean {
    return opfsRoot() !== null
  }

  private dir(): Promise<OpfsDirHandle> {
    this.dirPromise ??= (async () => {
      const root = this.rootOverride ? await this.rootOverride() : await opfsRoot()
      if (!root) throw new Error('OPFS unavailable')
      return root.getDirectoryHandle(OPFS_DIR, { create: true })
    })()
    // 失敗を握り続けると以後ずっと使えなくなるので、失敗したら次回再試行させる
    this.dirPromise.catch(() => { this.dirPromise = null })
    return this.dirPromise
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const dir = await this.dir()
      const handle = await dir.getFileHandle(await storageFileName(key))
      if (handle.createSyncAccessHandle) {
        const access = await handle.createSyncAccessHandle()
        try {
          const size = access.getSize()
          const buf = new ArrayBuffer(size)
          const read = access.read(buf, { at: 0 })
          return new Uint8Array(buf, 0, read)
        } finally {
          access.close()
        }
      }
      const file = await handle.getFile()
      return new Uint8Array(await file.arrayBuffer())
    } catch {
      return null
    }
  }

  async put(key: string, data: Uint8Array): Promise<boolean> {
    const name = await storageFileName(key)
    // 一時名はタブごとに分ける（多重タブで同じ一時ファイルを踏まない）
    const tmp = `${name}.tmp-${Math.random().toString(36).slice(2, 10)}`
    try {
      const dir = await this.dir()
      const tmpHandle = await dir.getFileHandle(tmp, { create: true })
      if (tmpHandle.createSyncAccessHandle) {
        const access = await tmpHandle.createSyncAccessHandle()
        try {
          access.truncate(0)
          access.write(data as BufferSource, { at: 0 })
          access.flush()
        } finally {
          access.close()
        }
      } else {
        const writable = await tmpHandle.createWritable()
        try {
          await writable.write(data as BufferSource)
          await writable.close()
        } catch (e) {
          await writable.abort().catch(() => undefined)
          throw e
        }
      }
      // 本ファイルへ差し替え。move が無い環境では本ファイルへ書き直して一時を消す。
      // どちらでも「途中まで書かれた本ファイル」を読ませないよう、
      // 差し替えは mapCache 側の Web Locks 区間内で行われる前提。
      const movable = tmpHandle as OpfsFileHandle & { move?: (name: string) => Promise<void> }
      if (typeof movable.move === 'function') {
        await movable.move(name)
      } else {
        const finalHandle = await dir.getFileHandle(name, { create: true })
        const writable = await finalHandle.createWritable()
        try {
          await writable.write(data as BufferSource)
          await writable.close()
        } catch (e) {
          await writable.abort().catch(() => undefined)
          throw e
        }
        await dir.removeEntry(tmp).catch(() => undefined)
      }
      return true
    } catch {
      // 容量不足・ロック競合等。残った一時ファイルは掃除を試みる
      try {
        const dir = await this.dir()
        await dir.removeEntry(tmp).catch(() => undefined)
      } catch { /* 消せなくても keys() 側で .tmp- を除外する */ }
      return false
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const dir = await this.dir()
      await dir.removeEntry(await storageFileName(key))
    } catch { /* 無ければそれでよい */ }
  }

  async deleteRaw(name: string): Promise<void> {
    try {
      const dir = await this.dir()
      await dir.removeEntry(name)
    } catch { /* 無ければよい */ }
  }

  async keys(): Promise<string[]> {
    try {
      const dir = await this.dir()
      const out: string[] = []
      for await (const name of dir.keys()) {
        if (name.endsWith('.bin')) out.push(name)
      }
      return out
    } catch {
      return []
    }
  }

  async clear(): Promise<void> {
    try {
      const root = this.rootOverride ? await this.rootOverride() : await opfsRoot()
      if (!root) return
      await root.removeEntry(OPFS_DIR, { recursive: true })
      this.dirPromise = null
    } catch { /* 無ければそれでよい */ }
  }
}

const IDB_NAME = 'shutoko-map-cache-v1'
const IDB_STORE = 'files'

/**
 * IndexedDB バックエンド（OPFS 非対応の Safari / WebView 向けフォールバック）。
 * 1 レコード = 1 ファイルで、put はトランザクション単位で原子的に差し替わる。
 */
export class IndexedDbBackend implements MapCacheBackend {
  readonly kind = 'indexeddb' as const
  private dbPromise: Promise<IDBDatabase> | null = null
  private readonly factory?: IDBFactory

  constructor(factory?: IDBFactory) {
    this.factory = factory
  }

  static supported(): boolean {
    return typeof globalThis.indexedDB !== 'undefined'
  }

  private db(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const factory = this.factory ?? globalThis.indexedDB
      if (!factory) { reject(new Error('IndexedDB unavailable')); return }
      const req = factory.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
      req.onblocked = () => reject(new Error('IndexedDB blocked'))
    })
    this.dbPromise.catch(() => { this.dbPromise = null })
    return this.dbPromise
  }

  private async tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db()
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(IDB_STORE, mode)
      const req = run(transaction.objectStore(IDB_STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB aborted'))
    })
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const name = await storageFileName(key)
      const value = await this.tx<unknown>('readonly', (s) => s.get(name))
      if (value instanceof Uint8Array) return value
      if (value instanceof ArrayBuffer) return new Uint8Array(value)
      return null
    } catch {
      return null
    }
  }

  async put(key: string, data: Uint8Array): Promise<boolean> {
    try {
      // view のまま渡すと余分な範囲まで保存されうるので、ちょうどの範囲にする
      const exact = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? data
        : data.slice()
      const name = await storageFileName(key)
      await this.tx('readwrite', (s) => s.put(exact, name))
      return true
    } catch {
      return false
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const name = await storageFileName(key)
      await this.tx('readwrite', (s) => s.delete(name))
    } catch { /* 無ければよい */ }
  }

  async deleteRaw(name: string): Promise<void> {
    try { await this.tx('readwrite', (s) => s.delete(name)) } catch { /* 無ければよい */ }
  }

  async keys(): Promise<string[]> {
    try {
      const all = await this.tx<IDBValidKey[]>('readonly', (s) => s.getAllKeys())
      return all.map(String)
    } catch {
      return []
    }
  }

  async clear(): Promise<void> {
    try { await this.tx('readwrite', (s) => s.clear()) } catch { /* 消せなくても例外にしない */ }
  }
}

/**
 * メモリ内バックエンド。永続化できない環境の最後の砦と、テスト用。
 * 保持上限は mapCache 側の予算管理が効く（ここでは素直に Map に入れる）。
 */
export class MemoryBackend implements MapCacheBackend {
  readonly kind = 'memory' as const
  private readonly map = new Map<string, Uint8Array>()

  async get(key: string): Promise<Uint8Array | null> {
    return this.map.get(await storageFileName(key)) ?? null
  }
  async put(key: string, data: Uint8Array): Promise<boolean> {
    this.map.set(await storageFileName(key), data)
    return true
  }
  async delete(key: string): Promise<void> {
    this.map.delete(await storageFileName(key))
  }
  async deleteRaw(name: string): Promise<void> {
    this.map.delete(name)
  }
  async keys(): Promise<string[]> {
    return [...this.map.keys()]
  }
  async clear(): Promise<void> {
    this.map.clear()
  }
}

/**
 * 環境に合った保存層を選ぶ。OPFS → IndexedDB → メモリの順。
 * どれも無ければ memory（同一セッション内の重複取得だけは防げる）。
 */
export function createDefaultBackend(): MapCacheBackend {
  if (OpfsBackend.supported()) return new OpfsBackend()
  if (IndexedDbBackend.supported()) return new IndexedDbBackend()
  return new MemoryBackend()
}

/** navigator.storage.estimate() の安全な読み取り。取れなければ null */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const storage = (globalThis.navigator as { storage?: { estimate?: unknown } } | undefined)?.storage
    if (!storage || typeof storage.estimate !== 'function') return null
    const est = await (storage.estimate as () => Promise<{ usage?: number; quota?: number }>).call(storage)
    if (typeof est.quota !== 'number' || !Number.isFinite(est.quota) || est.quota <= 0) return null
    return { usage: typeof est.usage === 'number' ? est.usage : 0, quota: est.quota }
  } catch {
    return null
  }
}

/** 永続化（自動消去されにくくする）の要求。許可されなくても通常動作する */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    const storage = (globalThis.navigator as {
      storage?: { persist?: () => Promise<boolean>; persisted?: () => Promise<boolean> }
    } | undefined)?.storage
    if (!storage?.persist) return false
    if (storage.persisted && await storage.persisted()) return true
    return await storage.persist()
  } catch {
    return false
  }
}
