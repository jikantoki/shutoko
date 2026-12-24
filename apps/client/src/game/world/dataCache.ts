/**
 * データJSONの共有キャッシュ。同じファイルを複数の仕組みが読む
 * （shops.json は店看板・施設看板・建物名看板・小物が読む）ため、
 * 取得とJSON解析を1回だけにして使い回す。
 * 都区内全域化でデータが増えても、初回読み込みが重複で膨らまないようにする。
 *
 * 低画質（lite）では dataGating.ts の対象データ（バス停・建物名看板・
 * 屋上広告・小物POI・営業時間・住所）を fetch せず null を返す
 * （Android OOM 対策・Issue #1 項目11）。各ローダーはデータが
 * なければ何も出さない前提なので、そのまま機能が消える形になる。
 * ゲートで返した null はキャッシュに入れない（画質を上げて
 * 読み直す経路が将来できても、古い null を掴まないため）。
 */
import { liteDataGatingEnabled, shouldSkipLiteData } from './dataGating.ts'

const cache = new Map<string, Promise<unknown | null>>()

export function loadJsonCached<T>(url: string): Promise<T | null> {
  if (shouldSkipLiteData(url, liteDataGatingEnabled())) return Promise.resolve(null)
  let p = cache.get(url)
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
      .catch(() => null)
    cache.set(url, p)
    // 失敗だけ再試行可。解放後に開始した別リクエストは消さない。
    void p.then(data => {
      if (data === null && cache.get(url) === p) cache.delete(url)
    })
  }
  return p as Promise<T | null>
}

/**
 * 解析済みJSONをキャッシュから外す。店・施設・看板などの遅延読み込みが
 * 一通り終わったら呼ぶ（ジオメトリ化済みのデータを持ち続けないため。
 * 再び必要になれば取得し直す）。
 */
export function releaseJsonCache(urls?: string[]): void {
  if (!urls) {
    cache.clear()
    return
  }
  for (const u of urls) cache.delete(u)
}

/** キャッシュ中の解析済みJSON件数（解放要求の診断用。バイト量は推定しない） */
export function jsonCacheEntryCount(): number {
  return cache.size
}
