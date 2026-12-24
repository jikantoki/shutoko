/**
 * 巨大読込防止ガード（Muse40 / L9）。
 *
 * 背景: 道路・地形はタイル manifest が無い／壊れていると、従来形式の
 * 全域ファイル（network.bin・heightmap.bin）へ静かにフォールバックする。
 * 一都三県級ではそれが数十〜百MB級の取得＋全域常駐になり、データ配置
 * ミス1つで OOM する。ここでは取得側の共通ガードとして次を担う。
 *
 * - manifest の取得結果を「正常 / 欠落(404) / 破損 / 旧版・未対応版 /
 *   一時的な通信失敗 / サイズ超過」に分類する。一時的な失敗
 *   （通信断・5xx）だけ短い間隔で再試行し、欠落・破損は再試行しない。
 * - フォールバック先のサイズを HEAD / Range で先に確かめ、閾値超え・
 *   容量不明では巨大取得へ落ちず、軽量なエラー（DataLoadGuardError）
 *   にする。呼び出し側の既存の失敗表示＋再読み込みボタンに乗る。
 * - 本体取得はストリームで読み、Content-Length の事前判定と受信中の
 *   上限判定で打ち切る。受信中は定期的にイベントループへ譲るので、
 *   大きなファイルの初回要求でも画面が固まらない。
 *
 * 既存の小規模データ（23区級）は閾値以下なので従来どおり読める。
 */

/** ガードで止めた理由。表示文は message に入れる */
export type DataLoadGuardCode =
  | 'manifest-missing'
  | 'manifest-corrupt'
  | 'manifest-unsupported'
  | 'manifest-unavailable'
  | 'fallback-too-large'
  | 'fallback-size-unknown'
  | 'response-too-large'
  | 'response-unavailable'

/** 軽量な失敗表示用のエラー。再読み込みで再試行できる前提の文面にする */
export class DataLoadGuardError extends Error {
  readonly code: DataLoadGuardCode
  readonly url: string
  readonly bytes?: number
  readonly limitBytes?: number
  constructor(code: DataLoadGuardCode, url: string, message: string, extra?: { bytes?: number; limitBytes?: number }) {
    super(message)
    this.name = 'DataLoadGuardError'
    this.code = code
    this.url = url
    this.bytes = extra?.bytes
    this.limitBytes = extra?.limitBytes
  }
}

export function isDataLoadGuardError(e: unknown): e is DataLoadGuardError {
  return e instanceof DataLoadGuardError
}

const MiB = 1024 * 1024
/**
 * 従来形式フォールバックを許す上限。
 * 道路: 23区 network.bin 約19.6MB（docs/development.md 実測）を許し、
 * 一都三県級（推定70MB超）を止める。地形: 23区 heightmap.bin
 * 約11.9MBを許し、一都三県約110MBを止める。
 */
export const LEGACY_NETWORK_MAX_BYTES = 32 * MiB
export const LEGACY_TERRAIN_MAX_BYTES = 24 * MiB
/** manifest 自体の上限。タイル一覧でも数百KB級なので十分な余裕 */
export const MANIFEST_MAX_BYTES = 4 * MiB
/** dataCache 経由 JSON の上限（landuse.json 約35MB級まで許す） */
export const JSON_MAX_BYTES = 64 * MiB

export interface GuardedFetchOptions {
  /** 受信上限（バイト）。Content-Length と受信実績の両方で判定する */
  maxBytes: number
  fetchFn?: typeof fetch
  /** 一時的な失敗（通信断・5xx）の再試行回数（既定2。4xx・破損は再試行しない） */
  retries?: number
  /** 再試行の初回待ち（ms。既定250、以降2倍） */
  retryDelayMs?: number
  signal?: AbortSignal
  headers?: Record<string, string>
  /** 受信中にイベントループへ譲る間隔（バイト。既定4MiB） */
  yieldEveryBytes?: number
  /** 表示名（エラー文用。例: 「道路データ」） */
  label?: string
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function contentLengthOf(res: Response): number | null {
  const raw = res.headers.get('content-length')
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * 応答本文を上限つきストリームで読む。
 * - Content-Length が上限超えなら本文を読まずに打ち切る
 * - 長さ不明でも受信実績が上限を超えた時点で打ち切る
 * - yieldEveryBytes ごとに setTimeout(0) で譲り、長時間の同期処理にしない
 *   （チャンク結合も最後に1回だけ。結合自体は memcpy で短い）
 */
export async function readBodyGuarded(
  res: Response,
  url: string,
  opts: Pick<GuardedFetchOptions, 'maxBytes' | 'yieldEveryBytes' | 'label'>,
): Promise<Uint8Array> {
  const label = opts.label ?? 'データ'
  const declared = contentLengthOf(res)
  if (declared !== null && declared > opts.maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new DataLoadGuardError(
      'response-too-large', url,
      `${label}が大きすぎるため読み込みを止めました（約${Math.ceil(declared / MiB)}MB）。データ配置を確認して再読み込みしてください`,
      { bytes: declared, limitBytes: opts.maxBytes },
    )
  }
  const reader = res.body?.getReader()
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > opts.maxBytes) {
      throw new DataLoadGuardError(
        'response-too-large', url,
        `${label}が大きすぎるため読み込みを止めました（約${Math.ceil(buf.byteLength / MiB)}MB）。データ配置を確認して再読み込みしてください`,
        { bytes: buf.byteLength, limitBytes: opts.maxBytes },
      )
    }
    return buf
  }
  const chunks: Uint8Array[] = []
  let received = 0
  let sinceYield = 0
  const yieldEvery = opts.yieldEveryBytes ?? 4 * MiB
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    received += value.byteLength
    sinceYield += value.byteLength
    if (received > opts.maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new DataLoadGuardError(
        'response-too-large', url,
        `${label}が大きすぎるため読み込みを止めました（${Math.ceil(opts.maxBytes / MiB)}MB超）。データ配置を確認して再読み込みしてください`,
        { bytes: received, limitBytes: opts.maxBytes },
      )
    }
    chunks.push(value)
    if (sinceYield >= yieldEvery) {
      sinceYield = 0
      await sleep(0)
    }
  }
  if (chunks.length === 1) return chunks[0]
  const buf = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    buf.set(chunk, offset)
    offset += chunk.byteLength
  }
  return buf
}

/**
 * 上限つきでバイト列を取得する。一時的な失敗だけ再試行する。
 * 404 等の 4xx は DataLoadGuardError('response-unavailable') で即座に返す
 * （呼び出し側が「無い」と「壊れている」を区別できるように）。
 */
export async function fetchBytesGuarded(url: string, opts: GuardedFetchOptions): Promise<Uint8Array> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const retries = opts.retries ?? 2
  const label = opts.label ?? 'データ'
  let lastError: unknown = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep((opts.retryDelayMs ?? 250) * 2 ** (attempt - 1))
    try {
      const res = await fetchFn(url, { signal: opts.signal, headers: opts.headers })
      if (res.status >= 500) {
        await res.body?.cancel().catch(() => undefined)
        lastError = new Error(`HTTP ${res.status}`)
        continue
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw new DataLoadGuardError(
          'response-unavailable', url,
          `${label}が見つかりませんでした（HTTP ${res.status}）。再読み込みしてください`,
        )
      }
      return await readBodyGuarded(res, url, opts)
    } catch (e) {
      if (opts.signal?.aborted) throw e
      if (e instanceof DataLoadGuardError) throw e
      lastError = e
    }
  }
  throw new DataLoadGuardError(
    'response-unavailable', url,
    `${label}を取得できませんでした（通信エラー）。接続を確認して再読み込みしてください`,
  )
}

/** manifest 取得の分類結果 */
export type ManifestProbe<T> =
  | { status: 'ok'; manifest: T; etag: string | null; bytes: number; attempts: number }
  | { status: 'missing'; httpStatus: number; attempts: number }
  | { status: 'corrupt'; reason: string; attempts: number }
  | { status: 'unsupported'; reason: string; attempts: number }
  | { status: 'unavailable'; reason: string; attempts: number }

/** manifest の検証結果。旧版・未対応版は corrupt と分ける */
export type ManifestParseResult<T> =
  | { ok: true; manifest: T }
  | { ok: false; kind: 'corrupt' | 'unsupported'; reason: string }

/**
 * manifest を上限つきで取得し、分類して返す。
 * manifest は世代判定の正なので HTTP/SW キャッシュに古いものを掴ませない
 * よう cache:'no-store' で要求する（SW runtimeCaching が /data/ を掴む
 * 構成では SW 側が優先されるため、そちらの解消はオフラインWorker担当）。
 * 一時的な失敗（通信断・5xx）だけ再試行する。
 */
export async function probeManifest<T>(
  url: string,
  parse: (raw: unknown) => ManifestParseResult<T>,
  opts: { fetchFn?: typeof fetch; retries?: number; retryDelayMs?: number; maxBytes?: number } = {},
): Promise<ManifestProbe<T>> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  const retries = opts.retries ?? 2
  let lastReason = '通信エラー'
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep((opts.retryDelayMs ?? 250) * 2 ** (attempt - 1))
    let res: Response
    try {
      res = await fetchFn(url, { cache: 'no-store' })
    } catch (e) {
      lastReason = e instanceof Error ? e.message : String(e)
      continue
    }
    if (res.status >= 500) {
      await res.body?.cancel().catch(() => undefined)
      lastReason = `HTTP ${res.status}`
      continue
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      // 404/410 は「タイル形式でない旧データ」の正常な合図。再試行しない
      return { status: 'missing', httpStatus: res.status, attempts: attempt + 1 }
    }
    let body: Uint8Array
    try {
      if (!res.body && typeof res.json === 'function' && typeof res.arrayBuffer !== 'function') {
        // body を持たない応答（テスト用スタブ等）への互換経路
        const rawJson = await res.json()
        body = new TextEncoder().encode(JSON.stringify(rawJson))
        if (body.byteLength > (opts.maxBytes ?? MANIFEST_MAX_BYTES)) {
          return { status: 'corrupt', reason: 'manifest が大きすぎます', attempts: attempt + 1 }
        }
      } else {
        body = await readBodyGuarded(res, url, {
          maxBytes: opts.maxBytes ?? MANIFEST_MAX_BYTES,
          label: 'データ一覧（manifest）',
        })
      }
    } catch (e) {
      if (e instanceof DataLoadGuardError && e.code === 'response-too-large') {
        return { status: 'corrupt', reason: e.message, attempts: attempt + 1 }
      }
      lastReason = e instanceof Error ? e.message : String(e)
      continue
    }
    let raw: unknown
    try {
      raw = JSON.parse(new TextDecoder().decode(body))
    } catch {
      // SPA フォールバックで HTML が返る配置もここに来る
      return { status: 'corrupt', reason: 'JSONとして読めません', attempts: attempt + 1 }
    }
    const parsed = parse(raw)
    if (!parsed.ok) {
      return { status: parsed.kind, reason: parsed.reason, attempts: attempt + 1 }
    }
    return {
      status: 'ok',
      manifest: parsed.manifest,
      etag: res.headers?.get?.('etag') ?? null,
      bytes: body.byteLength,
      attempts: attempt + 1,
    }
  }
  return { status: 'unavailable', reason: lastReason, attempts: retries + 1 }
}

export type RemoteFileProbe =
  | { status: 'ok'; bytes: number }
  | { status: 'missing'; httpStatus: number }
  | { status: 'unknown' }

/**
 * フォールバック先ファイルのサイズだけを確かめる（本文は読まない）。
 * HEAD → 駄目なら Range: bytes=0-0 の順。「無い」と「容量不明」を分ける。
 */
export async function probeRemoteFile(
  url: string,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<RemoteFileProbe> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch
  try {
    const head = await fetchFn(url, { method: 'HEAD', cache: 'no-store' })
    await head.body?.cancel().catch(() => undefined)
    if (head.ok) {
      const n = contentLengthOf(head)
      if (n !== null) return { status: 'ok', bytes: n }
    } else if (head.status === 404 || head.status === 410) {
      return { status: 'missing', httpStatus: head.status }
    }
  } catch {
    // HEAD 非対応の配信もある。Range で試す
  }
  try {
    const res = await fetchFn(url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' })
    const range = res.headers.get('content-range')
    await res.body?.cancel().catch(() => undefined)
    if (res.status === 206 && range) {
      const total = Number(range.split('/')[1])
      if (Number.isFinite(total) && total >= 0) return { status: 'ok', bytes: total }
      return { status: 'unknown' }
    }
    if (res.ok) {
      // Range を無視して全体を返そうとした。本文は読まずに長さだけ見る
      const n = contentLengthOf(res)
      return n !== null ? { status: 'ok', bytes: n } : { status: 'unknown' }
    }
    if (res.status === 404 || res.status === 410) {
      return { status: 'missing', httpStatus: res.status }
    }
  } catch {
    // サイズ不明として扱う
  }
  return { status: 'unknown' }
}

/** サイズだけ返す簡易版（無い・不明はどちらも null） */
export async function probeRemoteSize(
  url: string,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<number | null> {
  const probe = await probeRemoteFile(url, opts)
  return probe.status === 'ok' ? probe.bytes : null
}

/**
 * 従来形式フォールバックを許してよいか判定する。
 * 候補のどれかのサイズが閾値以下と確認できたときだけそのバイト数を返す。
 * 閾値超え・容量不明では DataLoadGuardError を投げ、巨大取得へ落ちない。
 * 全候補が「無い」場合は allowMissing なら -1、でなければ
 * response-unavailable を投げる。
 * manifest 側の事情（欠落・破損・旧版・通信失敗）は reason に入れる。
 */
export async function assertLegacyFallbackAllowed(
  legacyUrls: string | readonly string[],
  opts: {
    maxBytes: number
    label: string
    reason: string
    fetchFn?: typeof fetch
    allowMissing?: boolean
  },
): Promise<number> {
  const urls = typeof legacyUrls === 'string' ? [legacyUrls] : legacyUrls
  let sawUnknown = false
  for (const url of urls) {
    const probe = await probeRemoteFile(url, { fetchFn: opts.fetchFn })
    if (probe.status === 'missing') continue
    if (probe.status === 'unknown') {
      sawUnknown = true
      continue
    }
    if (probe.bytes > opts.maxBytes) {
      throw new DataLoadGuardError(
        'fallback-too-large', url,
        `${opts.label}のタイル形式が使えず（${opts.reason}）、従来形式は約${Math.ceil(probe.bytes / MiB)}MBと大きすぎるため読み込みを止めました。データ配置を確認して再読み込みしてください`,
        { bytes: probe.bytes, limitBytes: opts.maxBytes },
      )
    }
    return probe.bytes
  }
  if (sawUnknown) {
    throw new DataLoadGuardError(
      'fallback-size-unknown', urls[0] ?? '',
      `${opts.label}のタイル形式が使えず（${opts.reason}）、従来形式の大きさも確認できないため読み込みを止めました。再読み込みしてください`,
      { limitBytes: opts.maxBytes },
    )
  }
  if (opts.allowMissing) return -1
  throw new DataLoadGuardError(
    'response-unavailable', urls[0] ?? '',
    `${opts.label}のタイル形式が使えず（${opts.reason}）、従来形式のデータも見つかりませんでした。再読み込みしてください`,
  )
}

/** manifest 世代の指紋（ETag が無い配信向け）。内容が変われば変わる簡易ハッシュ */
export function manifestFingerprint(parts: readonly (string | number)[]): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const text = parts.join('|')
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0
  }
  return `fp-${h1.toString(16)}-${h2.toString(16)}-${text.length}`
}
