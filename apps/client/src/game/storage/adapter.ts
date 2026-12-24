/**
 * 既存 fetch 処理への接続アダプター。
 *
 * 道路タイル（networkTilesClient）と地形タイル（Terrain）は接続済み。
 * それ以外の既存コード向けには「差し替え可能な口」を用意する:
 *
 * - cachedFetch: fetch 互換。GET の地図データ（.bin / .json）だけ
 *   永続キャッシュ経由にし、それ以外（POST・API・認証付き）は素通しする。
 *   アカウント情報や認証ヘッダー付き要求は絶対にキャッシュしない。
 * - loadBinaryCached / loadJsonCachedPersistent: 既存の
 *   `fetch(url).then(r => r.arrayBuffer())` / dataCache.loadJsonCached と
 *   同じ形で呼べる置き換え先。失敗時は null（既存ローダーの前提に合わせる）。
 * - loadNetworkCached: network.bin / タイル .bin をキャッシュ経由で取得し
 *   decodeNetwork まで行う。復号に失敗したらキャッシュを破棄して 1 回だけ
 *   取り直す（破損キャッシュで起動できなくならないため）。
 *
 * Service Worker との二重キャッシュ注意: 現行 vite.config.ts の
 * runtimeCaching は /data/ を StaleWhileRevalidate で掴むため、そのまま
 * 統合すると SW 側が先に古い応答を返しうる。統合時は SW 側の /data/
 * runtimeCaching を外す（または対象を絞る）こと。詳細は
 * docs/r2-muse-storage.md。
 */
import { decodeNetwork, peekNetworkHeader } from '../../../../../packages/shared/src/networkCodec.ts'
import type { NetworkData } from '../../../../../packages/shared/src/network.ts'
import type { FetchCachedOptions, MapDataCache } from './mapCache.ts'
import { getMapCache } from './mapCachePolicy.ts'

/** キャッシュ対象にしてよい URL か（地図データの静的ファイルだけ） */
export function isCacheableMapUrl(url: string): boolean {
  let pathname: string
  try {
    pathname = new URL(url, 'http://shutoko.invalid').pathname
  } catch {
    return false
  }
  if (pathname.includes('/account-api/') || pathname.includes('/admin/')) return false
  return /\.(bin|json)$/i.test(pathname)
}

function hasAuthHeader(headers: HeadersInit | undefined): boolean {
  if (!headers) return false
  const h = new Headers(headers)
  return h.has('authorization') || h.has('cookie')
}

/**
 * fetch 互換アダプター。既存の `fetch(url)` を `cachedFetch(url)` に
 * 置き換えるだけで永続キャッシュが効く。対象外の要求は元の fetch へ素通し。
 */
export function createCachedFetch(
  cache: MapDataCache = getMapCache(),
  opts: FetchCachedOptions = {},
): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (method !== 'GET' || !isCacheableMapUrl(url) || hasAuthHeader(init?.headers)) {
      return globalThis.fetch(input, init)
    }
    try {
      const data = await cache.fetchBytes(url, { ...opts, signal: init?.signal ?? undefined })
      // Response へ渡すときにコピーが起きないよう、ちょうどの範囲の view を渡す
      const body = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? data
        : data.slice()
      return new Response(body as BodyInit, {
        status: 200,
        headers: { 'content-type': url.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
      })
    } catch (e) {
      if (init?.signal?.aborted) throw e
      // キャッシュ経路の失敗で既存動作を壊さない: 通常 fetch に戻す
      return globalThis.fetch(input, init)
    }
  }
}

/** 既定キャッシュを使う fetch 互換（呼び出し側はこれを import するだけ） */
export const cachedFetch: typeof fetch = createCachedFetch()

/**
 * バイナリ取得の置き換え先。失敗時は null
 * （networkTilesClient.fetchBin 等の「取れなければ従来方式へ」に合わせる）。
 */
export async function loadBinaryCached(
  url: string,
  opts: FetchCachedOptions = {},
  cache: MapDataCache = getMapCache(),
): Promise<Uint8Array | null> {
  try {
    return await cache.fetchBytes(url, opts)
  } catch {
    return null
  }
}

/**
 * JSON 取得の置き換え先（world/dataCache.loadJsonCached と同形）。
 * 解析済みオブジェクトは保持せず、生バイト列だけを永続化するので
 * 常駐メモリは呼び出し側が手放せば解放される。
 */
export async function loadJsonCachedPersistent<T>(
  url: string,
  opts: FetchCachedOptions = {},
  cache: MapDataCache = getMapCache(),
): Promise<T | null> {
  const data = await loadBinaryCached(url, opts, cache)
  if (!data) return null
  try {
    return JSON.parse(new TextDecoder().decode(data)) as T
  } catch {
    // 壊れた JSON を掴み続けないよう、キャッシュごと捨てて次回取り直させる
    await cache.evict(url, opts).catch(() => undefined)
    return null
  }
}

/**
 * network.bin / 道路タイル .bin をキャッシュ経由で取得して復号する。
 * ヘッダーだけ先に検証し（peekNetworkHeader）、壊れていれば
 * キャッシュを破棄してネットワークから 1 回だけ取り直す。
 */
export async function loadNetworkCached(
  url: string,
  opts: FetchCachedOptions = {},
  cache: MapDataCache = getMapCache(),
): Promise<NetworkData | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = await loadBinaryCached(
      url,
      attempt === 0 ? opts : { ...opts, revalidate: 'always' },
      cache,
    )
    if (!data) return null
    try {
      peekNetworkHeader(data)
      return decodeNetwork(data)
    } catch {
      if (attempt === 1) return null
      // 破損キャッシュの可能性: 次の周回で必ず取り直す
    }
  }
  return null
}
