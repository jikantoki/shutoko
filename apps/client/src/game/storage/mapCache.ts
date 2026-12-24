/**
 * 地図データの永続キャッシュ本体（世代管理・LRU・整合性・差分取得）。
 *
 * 背景: 地図は一都三県で約1.3GB・約3.6万ファイルあり、将来は日本全国へ
 * 広がる。毎回ネットワークから取り直すと起動・長距離ジャンプ・再訪が遅く、
 * 解析済みを RAM に常駐させると地図全体の大きさに比例してメモリを食う。
 * ここでは生バイト列を OPFS / IndexedDB に残し、必要なタイルだけを
 * その都度読み出す形にする（常駐メモリは「今いる地域」分だけ）。
 *
 * 絶対条件の守り方:
 * - キャッシュ破損・不在・容量不足・自動消去のどれでも通常 fetch に戻る
 * - 世代（packVersion / ETag / sha256）が違う古いデータは、更新が確認
 *   できている場合は返さない（古い道路・建物の誤表示防止）
 * - 容量予算は navigator.storage.estimate() から端末ごとに決める。
 *   固定値を全端末に強制しない（明示指定された場合だけその値を使う）
 * - 保存対象は地図データの URL と生バイト列だけ。アカウント・認証情報は
 *   対象外で、clear() も地図キャッシュの名前空間しか消さない
 *   （ゲームのセーブデータには触れない）
 */
import { DataLoadGuardError, readBodyGuarded } from './fetchGuard.ts'
import {
  createDefaultBackend,
  sha256Hex,
  storageEstimate,
  storageFileName,
  type MapCacheBackend,
  type MapCacheBackendKind,
} from './backends.ts'

export interface MapCacheEntryMeta {
  /** キャッシュキー（URL + 世代識別子） */
  key: string
  url: string
  bytes: number
  /** 内容ハッシュ（取得時 or manifest 由来。検証に使う） */
  sha256?: string
  etag?: string
  /** データパックの世代（packVersion）。混在防止と一括破棄に使う */
  generation?: string
  storedAt: number
  lastAccessAt: number
}

interface IndexFile {
  version: 1
  /** 現在有効な世代。これと違う世代のエントリは原則返さない */
  generation?: string
  entries: Record<string, MapCacheEntryMeta>
}

export interface MapCacheOptions {
  backend?: MapCacheBackend
  /**
   * 容量予算（バイト）。省略時は storage.estimate() の空きから決める。
   * estimate が取れない環境では予算なし（容量エラー時の回収だけ行う）。
   */
  budgetBytes?: number
  /** estimate の空き容量のうち地図キャッシュに使ってよい割合（既定 0.8） */
  budgetFraction?: number
  /** 予算の上限（バイト）。estimate が大きくてもここで頭打ちにする */
  maxBudgetBytes?: number
  /** fetch の差し替え（テスト・接続アダプター用） */
  fetchFn?: typeof fetch
  /** 通信失敗時の再試行回数（既定 2。4xx は再試行しない） */
  retries?: number
  /** 現在時刻の差し替え（テスト用） */
  now?: () => number
}

export interface FetchCachedOptions {
  /** manifest 由来の期待ハッシュ。合わなければ破損として取り直す */
  sha256?: string
  /** manifest 由来の期待サイズ */
  bytes?: number
  /** データパック世代。指定時は他世代のキャッシュを返さない */
  generation?: string
  /**
   * 再検証の方式。
   * - 'never'（既定）: キャッシュがあればネットワークに出ない（最速）
   * - 'etag': If-None-Match で条件付き取得し、304 ならキャッシュを使う
   * - 'always': 常に取り直してキャッシュを更新する（通信失敗時は同世代のみ代替）
   */
  revalidate?: 'never' | 'etag' | 'always'
  /**
   * 通信失敗時に他世代の古いキャッシュで代替してよいか（既定 false）。
   * true は「古くても起動を優先」する明示的な選択のときだけ使う。
   */
  allowStaleOnError?: boolean
  /** 保存完了まで待つか（既定 false。保存は裏で行い flush() で待てる） */
  awaitStore?: boolean
  /** 受信上限（バイト）。Content-Length・受信実績のどちらでも超えたら打ち切る */
  maxBytes?: number
  signal?: AbortSignal
  headers?: Record<string, string>
}

export interface MapCacheStats {
  backend: MapCacheBackendKind
  entries: number
  bytes: number
  generation?: string
  budgetBytes: number | null
  estimate: { usage: number; quota: number } | null
  hits: number
  misses: number
  /** ネットワークから実際に取得したバイト数 */
  networkBytes: number
  /** キャッシュ命中で取得を省けたバイト数 */
  savedBytes: number
  evictions: number
  corruptions: number
}

export interface ManifestFileLike {
  path: string
  bytes: number
  sha256?: string
}
export interface ManifestLike {
  packVersion: string
  files: ManifestFileLike[]
}
export interface ManifestSyncPlan {
  generation: string
  /** そのまま使える（ハッシュ・サイズ一致）相対パス */
  keep: string[]
  /** 取得が必要な相対パス（新規・変更・破損） */
  fetch: string[]
  /** 破棄した旧世代・対象外エントリ数 */
  pruned: number
}

const INDEX_KEY = '__shutoko_map_cache_index_v1__'
const LOCK_NAME = 'shutoko-map-cache-v1'

function cacheKey(url: string, opts?: FetchCachedOptions): string {
  // 世代・ハッシュが分かっている場合はキーに含め、旧世代と物理的に分ける。
  // 同じ URL でも内容が変われば別ファイルになり、混在が起きない。
  const tag = opts?.sha256 ?? opts?.generation ?? ''
  return tag ? `${url}\n${tag}` : url
}

function isQuotaError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'QuotaExceededError' || /quota/i.test(e.message))
}

export class MapDataCache {
  private readonly backend: MapCacheBackend
  private readonly fetchFn: typeof fetch
  private readonly retries: number
  private readonly now: () => number
  private readonly budgetOverride?: number
  private readonly budgetFraction: number
  private readonly maxBudgetBytes?: number
  private index: IndexFile | null = null
  private indexLoading: Promise<IndexFile> | null = null
  private readonly inflight = new Map<string, Promise<Uint8Array>>()
  private readonly pendingWrites = new Set<Promise<void>>()
  private hits = 0
  private misses = 0
  private networkBytes = 0
  private savedBytes = 0
  private evictions = 0
  private corruptions = 0

  constructor(opts: MapCacheOptions = {}) {
    this.backend = opts.backend ?? createDefaultBackend()
    this.fetchFn = opts.fetchFn ?? ((...args) => globalThis.fetch(...args))
    this.retries = opts.retries ?? 2
    this.now = opts.now ?? (() => Date.now())
    this.budgetOverride = opts.budgetBytes
    this.budgetFraction = opts.budgetFraction ?? 0.8
    this.maxBudgetBytes = opts.maxBudgetBytes
  }

  get backendKind(): MapCacheBackendKind {
    return this.backend.kind
  }

  // ---- インデックス（メタ情報） ----

  private async loadIndex(): Promise<IndexFile> {
    if (this.index) return this.index
    this.indexLoading ??= (async () => {
      let index: IndexFile = { version: 1, entries: {} }
      try {
        const raw = await this.backend.get(INDEX_KEY)
        if (raw) {
          const parsed = JSON.parse(new TextDecoder().decode(raw)) as IndexFile
          if (parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
            index = parsed
          }
        }
      } catch {
        // インデックス破損時は空として扱う。実ファイルは孤児として掃除され、
        // 必要なものは取り直される（起動は止めない）
        index = { version: 1, entries: {} }
      }
      this.index = index
      return index
    })()
    try {
      return await this.indexLoading
    } finally {
      this.indexLoading = null
    }
  }

  private async saveIndex(): Promise<void> {
    if (!this.index) return
    const raw = new TextEncoder().encode(JSON.stringify(this.index))
    await this.backend.put(INDEX_KEY, raw).catch(() => false)
  }

  /** 多重タブ対策: Web Locks があれば排他区間でインデックスを更新する */
  private async withLock<T>(run: () => Promise<T>): Promise<T> {
    const locks = (globalThis.navigator as {
      locks?: { request(name: string, cb: () => Promise<T>): Promise<T> }
    } | undefined)?.locks
    if (locks?.request) {
      try {
        return await locks.request(LOCK_NAME, run)
      } catch {
        // ロック取得失敗でも処理自体は続ける（最悪インデックスが古くなるだけ）
      }
    }
    return run()
  }

  /** 他タブの更新を取り込むため、書き込み前にインデックスを読み直す */
  private async reloadIndexLocked(): Promise<IndexFile> {
    this.index = null
    return this.loadIndex()
  }

  // ---- 取得 ----

  /**
   * URL の生バイト列をキャッシュ経由で取得する。
   * 命中時はネットワークに出ない（revalidate 指定時を除く）。
   * 同一キーの同時要求は 1 本に統合する。
   */
  async fetchBytes(url: string, opts: FetchCachedOptions = {}): Promise<Uint8Array> {
    const key = cacheKey(url, opts)
    const existing = this.inflight.get(key)
    if (existing && !opts.signal) return existing
    const promise = this.fetchBytesInner(url, key, opts)
    if (!opts.signal) {
      this.inflight.set(key, promise)
      void promise.catch(() => undefined).finally(() => {
        if (this.inflight.get(key) === promise) this.inflight.delete(key)
      })
    }
    return promise
  }

  private async fetchBytesInner(url: string, requestedKey: string, opts: FetchCachedOptions): Promise<Uint8Array> {
    const index = await this.loadIndex()
    // manifest 同期で世代だけ付け替えたエントリ（キーは旧世代タグ付き）も
    // 見つけられるよう、キーで無ければ URL＋世代＋ハッシュで照合する
    let key = requestedKey
    let meta = index.entries[key]
    if (!meta) {
      const found = Object.values(index.entries).find((e) =>
        e.url === url &&
        (opts.generation === undefined || e.generation === undefined || e.generation === opts.generation) &&
        (opts.sha256 === undefined || e.sha256 === undefined ||
          e.sha256.toLowerCase() === opts.sha256.toLowerCase()))
      if (found) { key = found.key; meta = found }
    }
    const expectedGeneration = opts.generation ?? index.generation
    const generationMismatch =
      expectedGeneration !== undefined && meta?.generation !== undefined &&
      meta.generation !== expectedGeneration

    let cached: Uint8Array | null = null
    if (meta && !generationMismatch) {
      cached = await this.readVerified(key, meta, opts)
      if (cached && opts.revalidate !== 'always' && opts.revalidate !== 'etag') {
        this.hits++
        this.savedBytes += cached.byteLength
        this.touch(key)
        return cached
      }
    } else if (meta && generationMismatch) {
      // 世代違いは返さない。通信失敗時の代替候補としてだけ保持する
      cached = await this.backend.get(key).catch(() => null)
    }

    try {
      const fresh = await this.fetchFromNetwork(url, opts, meta && !generationMismatch ? meta : undefined)
      if (fresh === null) {
        // 304 Not Modified: キャッシュが正
        if (cached && !generationMismatch) {
          this.hits++
          this.savedBytes += cached.byteLength
          this.touch(key)
          return cached
        }
        throw new Error(`304 but no cache: ${url}`)
      }
      this.misses++
      this.networkBytes += fresh.data.byteLength
      const store = this.store(url, key, fresh.data, { ...opts, etag: fresh.etag })
      if (opts.awaitStore) await store
      else this.trackWrite(store)
      return fresh.data
    } catch (e) {
      if (opts.signal?.aborted) throw e
      // 通信断・サーバー障害: 同世代キャッシュがあればそれで起動を続ける
      if (cached && (!generationMismatch || opts.allowStaleOnError)) {
        this.hits++
        this.savedBytes += cached.byteLength
        return cached
      }
      throw e
    }
  }

  /** キャッシュ読み出し＋サイズ/ハッシュ検証。破損なら破棄して null */
  private async readVerified(
    key: string,
    meta: MapCacheEntryMeta,
    opts: FetchCachedOptions,
  ): Promise<Uint8Array | null> {
    const data = await this.backend.get(key).catch(() => null)
    if (!data) return null
    const expectedBytes = opts.bytes ?? meta.bytes
    if (data.byteLength !== expectedBytes) {
      await this.evictKey(key, true)
      return null
    }
    // ハッシュ検証は manifest 由来の期待値があるときだけ行う。
    // 保存時に自分で計算した値との照合は、命中ごとに全バイトを
    // ハッシュし直すコストに見合わない（サイズ不一致と復号側の
    // 境界チェックで破損は検出できる）
    const expectedSha = opts.sha256
    if (expectedSha) {
      const actual = await sha256Hex(data)
      if (actual && actual !== expectedSha.toLowerCase()) {
        await this.evictKey(key, true)
        return null
      }
    }
    return data
  }

  private async fetchFromNetwork(
    url: string,
    opts: FetchCachedOptions,
    meta?: MapCacheEntryMeta,
  ): Promise<{ data: Uint8Array; etag?: string } | null> {
    let lastError: unknown = null
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) {
        // 短い指数バックオフ。通信断からの復帰を待つが起動を長く止めない
        await new Promise((r) => setTimeout(r, 200 * 2 ** (attempt - 1)))
      }
      try {
        const headers: Record<string, string> = { ...(opts.headers ?? {}) }
        if (opts.revalidate === 'etag' && meta?.etag) headers['If-None-Match'] = meta.etag
        const res = await this.fetchFn(url, {
          signal: opts.signal,
          headers,
          // HTTP キャッシュ・Service Worker の二重キャッシュを避ける意図。
          // ただし SW の runtimeCaching が /data/ を掴む構成では SW 側が優先
          // されるため、統合時に SW 側の対象から外す必要がある（docs 参照）
          cache: 'no-store',
        })
        if (res.status === 304) return null
        if (!res.ok) {
          const err = new Error(`fetch ${url} failed: ${res.status}`)
          if (res.status >= 400 && res.status < 500) throw err
          lastError = err
          continue
        }
        // 上限つきストリーム読み。大きなファイルの初回要求でも
        // イベントループを止めず、上限超えは受信途中で打ち切る
        const data = await readBodyGuarded(res, url, {
          maxBytes: opts.maxBytes ?? opts.bytes ?? Number.MAX_SAFE_INTEGER,
          label: '地図データ',
        })
        // manifest の期待値と違う応答は保存しない（古い配信・途中切断の混入防止）
        if (opts.bytes !== undefined && data.byteLength !== opts.bytes) {
          throw new Error(`size mismatch ${url}: ${data.byteLength} != ${opts.bytes}`)
        }
        if (opts.sha256) {
          const actual = await sha256Hex(data)
          if (actual && actual !== opts.sha256.toLowerCase()) {
            throw new Error(`sha256 mismatch ${url}`)
          }
        }
        return { data, etag: res.headers.get('etag') ?? undefined }
      } catch (e) {
        if (opts.signal?.aborted) throw e
        lastError = e
        if (e instanceof DataLoadGuardError) throw e
        if (e instanceof Error && /failed: 4\d\d|mismatch/.test(e.message)) throw e
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`fetch ${url} failed`)
  }

  // ---- 保存・容量制御 ----

  private trackWrite(p: Promise<void>): void {
    this.pendingWrites.add(p)
    void p.catch(() => undefined).finally(() => this.pendingWrites.delete(p))
  }

  /** 裏で行っている保存の完了を待つ（テスト・終了前処理用） */
  async flush(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.allSettled([...this.pendingWrites])
    }
  }

  private touch(key: string): void {
    const meta = this.index?.entries[key]
    if (!meta) return
    const now = this.now()
    // 毎回インデックスを書くと命中が遅くなるので、1分以上古いときだけ更新する
    if (now - meta.lastAccessAt < 60_000) return
    meta.lastAccessAt = now
    this.trackWrite(this.withLock(async () => {
      const index = await this.reloadIndexLocked()
      if (index.entries[key]) index.entries[key].lastAccessAt = now
      await this.saveIndex()
    }))
  }

  private async store(
    url: string,
    key: string,
    data: Uint8Array,
    opts: FetchCachedOptions & { etag?: string },
  ): Promise<void> {
    try {
      await this.withLock(async () => {
        const index = await this.reloadIndexLocked()
        const sha = opts.sha256 ?? (await sha256Hex(data)) ?? undefined
        let ok = await this.backend.put(key, data).catch(() => false)
        if (!ok) {
          // 容量不足の可能性: LRU の古い方から 25% 回収して 1 回だけ再試行
          await this.evictLruLocked(Math.ceil(Object.keys(index.entries).length / 4), key)
          ok = await this.backend.put(key, data).catch(() => false)
          if (!ok) return // 保存できなくても取得結果は返せる（次回取り直すだけ）
        }
        const now = this.now()
        index.entries[key] = {
          key,
          url,
          bytes: data.byteLength,
          ...(sha ? { sha256: sha } : {}),
          ...(opts.etag ? { etag: opts.etag } : {}),
          ...(opts.generation ?? index.generation
            ? { generation: opts.generation ?? index.generation }
            : {}),
          storedAt: now,
          lastAccessAt: now,
        }
        await this.enforceBudgetLocked(key)
        await this.saveIndex()
      })
    } catch (e) {
      if (!isQuotaError(e)) {
        // 保存失敗はゲームを止めない。次回アクセスで取り直される
      }
    }
  }

  /** 端末ごとの予算。estimate が無ければ null（固定値を強制しない） */
  async budgetBytes(): Promise<number | null> {
    if (this.budgetOverride !== undefined) return this.budgetOverride
    const est = await storageEstimate()
    if (!est) return null
    const index = await this.loadIndex()
    const ownBytes = Object.values(index.entries).reduce((s, e) => s + e.bytes, 0)
    // 空き + 自分が既に使っている分 の一定割合まで。セーブデータ等の
    // 他用途を圧迫しないよう、quota 全量は使わない
    const available = Math.max(0, est.quota - est.usage) + ownBytes
    const budget = Math.floor(available * this.budgetFraction)
    return this.maxBudgetBytes !== undefined ? Math.min(budget, this.maxBudgetBytes) : budget
  }

  private async enforceBudgetLocked(keepKey: string): Promise<void> {
    const budget = await this.budgetBytes()
    if (budget === null || !this.index) return
    let total = Object.values(this.index.entries).reduce((s, e) => s + e.bytes, 0)
    if (total <= budget) return
    const sorted = Object.values(this.index.entries)
      .filter((e) => e.key !== keepKey)
      .sort((a, b) => a.lastAccessAt - b.lastAccessAt)
    for (const entry of sorted) {
      if (total <= budget) break
      total -= entry.bytes
      await this.evictKeyLocked(entry.key)
    }
  }

  private async evictLruLocked(count: number, keepKey: string): Promise<void> {
    if (!this.index || count <= 0) return
    const sorted = Object.values(this.index.entries)
      .filter((e) => e.key !== keepKey)
      .sort((a, b) => a.lastAccessAt - b.lastAccessAt)
      .slice(0, count)
    for (const entry of sorted) await this.evictKeyLocked(entry.key)
  }

  private async evictKeyLocked(key: string): Promise<void> {
    if (this.index) delete this.index.entries[key]
    this.evictions++
    await this.backend.delete(key).catch(() => undefined)
  }

  private async evictKey(key: string, corrupted: boolean): Promise<void> {
    if (corrupted) this.corruptions++
    await this.withLock(async () => {
      await this.reloadIndexLocked()
      await this.evictKeyLocked(key)
      await this.saveIndex()
    }).catch(() => undefined)
  }

  // ---- 世代・manifest 差分 ----

  /**
   * manifest と突き合わせて差分計画を作り、旧世代・対象外を破棄する。
   * 取得自体は lazy（必要になったタイルだけ fetchBytes で取る）にも、
   * prefetch で先回りにもできる。更新ファイルだけが fetch 対象になる。
   */
  async syncManifest(manifest: ManifestLike, baseUrl: string): Promise<ManifestSyncPlan> {
    return this.withLock(async () => {
      const index = await this.reloadIndexLocked()
      const base = baseUrl.replace(/\/+$/, '')
      const keep: string[] = []
      const fetchList: string[] = []
      const validKeys = new Set<string>()
      for (const file of manifest.files) {
        const url = `${base}/${file.path.replace(/^\/+/, '')}`
        const key = cacheKey(url, { sha256: file.sha256, generation: manifest.packVersion })
        // 前世代のキー（世代タグ付き）でも見つけられるよう URL で照合する。
        // 内容が同じなら世代だけ付け替えて再取得を省く（差分取得の要）
        const meta = index.entries[key] ??
          Object.values(index.entries).find((e) => e.url === url)
        const usable = meta && meta.bytes === file.bytes &&
          (!file.sha256 || !meta.sha256 || meta.sha256.toLowerCase() === file.sha256.toLowerCase())
        if (usable && meta) {
          keep.push(file.path)
          validKeys.add(meta.key)
          meta.generation = manifest.packVersion
        } else {
          fetchList.push(file.path)
          validKeys.add(key)
        }
      }
      // 旧世代・manifest 外のエントリは誤表示防止のため破棄する。
      // ただし世代不明（manifest 導入前の取得分）は、URL が manifest に
      // 含まれるものだけ残し、それ以外は対象外として消す
      let pruned = 0
      for (const entry of Object.values(index.entries)) {
        if (validKeys.has(entry.key)) continue
        if (entry.generation !== undefined && entry.generation !== manifest.packVersion) {
          await this.evictKeyLocked(entry.key)
          pruned++
        } else if (entry.url.startsWith(`${base}/`)) {
          await this.evictKeyLocked(entry.key)
          pruned++
        }
      }
      index.generation = manifest.packVersion
      await this.saveIndex()
      return { generation: manifest.packVersion, keep, fetch: fetchList, pruned }
    })
  }

  /** 指定世代以外のエントリを破棄する（古い地図キャッシュの安全な破棄） */
  async pruneGenerations(keepGeneration: string): Promise<number> {
    return this.withLock(async () => {
      const index = await this.reloadIndexLocked()
      let pruned = 0
      for (const entry of Object.values(index.entries)) {
        if (entry.generation !== undefined && entry.generation !== keepGeneration) {
          await this.evictKeyLocked(entry.key)
          pruned++
        }
      }
      index.generation = keepGeneration
      await this.saveIndex()
      return pruned
    })
  }

  /**
   * 先読み（長距離ジャンプ先・再訪地域の温め）。同時実行数を絞り、
   * 失敗は個別に握って全体を止めない。取得済みは命中で即返る。
   */
  async prefetch(
    urls: string[],
    opts: FetchCachedOptions & { concurrency?: number } = {},
  ): Promise<{ ok: number; failed: number }> {
    const concurrency = Math.max(1, opts.concurrency ?? 4)
    let ok = 0
    let failed = 0
    let cursor = 0
    const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
      while (cursor < urls.length) {
        const url = urls[cursor++]
        try {
          await this.fetchBytes(url, opts)
          ok++
        } catch {
          failed++
        }
      }
    })
    await Promise.all(workers)
    await this.flush()
    return { ok, failed }
  }

  /**
   * 部分読み込み。キャッシュ済みなら必要範囲の view を返す（コピーなし）。
   * 未キャッシュなら Range 取得を試み、サーバーが 200 で全量を返したら
   * 全量を保存してから範囲を切り出す（次回以降は命中で済む）。
   */
  async fetchRange(
    url: string,
    start: number,
    endExclusive: number,
    opts: FetchCachedOptions = {},
  ): Promise<Uint8Array> {
    if (start < 0 || endExclusive <= start) throw new Error(`invalid range ${start}-${endExclusive}`)
    const key = cacheKey(url, opts)
    const index = await this.loadIndex()
    const meta = index.entries[key]
    if (meta) {
      const cached = await this.readVerified(key, meta, opts)
      if (cached) {
        this.hits++
        this.savedBytes += Math.min(endExclusive, cached.byteLength) - start
        return cached.subarray(start, Math.min(endExclusive, cached.byteLength))
      }
    }
    try {
      const res = await this.fetchFn(url, {
        signal: opts.signal,
        headers: { ...(opts.headers ?? {}), Range: `bytes=${start}-${endExclusive - 1}` },
        cache: 'no-store',
      })
      if (res.status === 206) {
        // 部分だけでは全体を保存できないので、そのまま返す（保存は全量取得時）
        this.misses++
        // 上限つきストリーム読み。大きなファイルの初回要求でも
        // イベントループを止めず、上限超えは受信途中で打ち切る
        const data = await readBodyGuarded(res, url, {
          maxBytes: endExclusive - start,
          label: '地図データ',
        })
        this.networkBytes += data.byteLength
        return data
      }
      if (!res.ok) throw new Error(`fetch ${url} failed: ${res.status}`)
      const data = await readBodyGuarded(res, url, {
        maxBytes: opts.maxBytes ?? opts.bytes ?? Number.MAX_SAFE_INTEGER,
        label: '地図データ',
      })
      this.misses++
      this.networkBytes += data.byteLength
      const store = this.store(url, key, data, opts)
      if (opts.awaitStore) await store
      else this.trackWrite(store)
      return data.subarray(start, Math.min(endExclusive, data.byteLength))
    } catch (e) {
      if (opts.signal?.aborted || e instanceof DataLoadGuardError) throw e
      // Range 非対応・通信断では通常取得に落とす
      const full = await this.fetchBytes(url, opts)
      return full.subarray(start, Math.min(endExclusive, full.byteLength))
    }
  }

  // ---- 統計・掃除 ----

  async stats(): Promise<MapCacheStats> {
    const index = await this.loadIndex()
    const entries = Object.values(index.entries)
    return {
      backend: this.backend.kind,
      entries: entries.length,
      bytes: entries.reduce((s, e) => s + e.bytes, 0),
      ...(index.generation ? { generation: index.generation } : {}),
      budgetBytes: await this.budgetBytes(),
      estimate: await storageEstimate(),
      hits: this.hits,
      misses: this.misses,
      networkBytes: this.networkBytes,
      savedBytes: this.savedBytes,
      evictions: this.evictions,
      corruptions: this.corruptions,
    }
  }

  /** インデックスに無い孤児ファイル（途中終了・自動消去の残り）を掃除する */
  async sweepOrphans(): Promise<number> {
    return this.withLock(async () => {
      const index = await this.reloadIndexLocked()
      const expected = new Set<string>()
      expected.add(await storageFileName(INDEX_KEY))
      for (const key of Object.keys(index.entries)) expected.add(await storageFileName(key))
      let removed = 0
      for (const name of await this.backend.keys()) {
        if (!expected.has(name) && this.backend.deleteRaw) {
          await this.backend.deleteRaw(name)
          removed++
        }
      }
      return removed
    })
  }

  /** 指定 URL（と世代条件）のエントリだけを破棄する */
  async evict(url: string, opts: FetchCachedOptions = {}): Promise<void> {
    await this.evictKey(cacheKey(url, opts), false)
  }

  /**
   * 地図キャッシュだけを全消去する。セーブデータ・設定・アカウント情報は
   * 別名前空間なので影響しない。
   */
  async clear(): Promise<void> {
    await this.flush()
    await this.withLock(async () => {
      await this.backend.clear()
      this.index = { version: 1, entries: {} }
    })
  }
}

/** 既定の共有インスタンス（接続アダプターが使う） */
let shared: MapDataCache | null = null
export function sharedMapCache(opts?: MapCacheOptions): MapDataCache {
  shared ??= new MapDataCache(opts)
  return shared
}
