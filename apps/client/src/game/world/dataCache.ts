/**
 * データJSONの共有キャッシュ。同じファイルを複数の仕組みが読む
 * （shops.json は店看板・施設看板・建物名看板・小物が読む）ため、
 * 取得とJSON解析を1回だけにして使い回す。
 * 都区内全域化でデータが増えても、初回読み込みが重複で膨らまないようにする。
 */
const cache = new Map<string, Promise<unknown | null>>()

export function loadJsonCached<T>(url: string): Promise<T | null> {
  let p = cache.get(url)
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
      .catch(() => null)
    cache.set(url, p)
  }
  return p as Promise<T | null>
}
