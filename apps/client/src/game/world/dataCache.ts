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
 *
 * 永続化はしない（Muse40 の二重化整理）: JSON は HTTP キャッシュ／
 * Service Worker が正で、ここはメモリ内共有だけ担う。取得は
 * fetchGuard の上限つきストリーム読みで、想定外に大きな JSON
 * （タイル化漏れの全域JSON等）は解析前に打ち切って null を返す。
 * 失敗理由は lastJsonLoadFailure() で引ける（軽量な失敗表示・診断用）。
 * 失敗はキャッシュに残さないので、次に呼べば再試行になる。
 */
import {
  DataLoadGuardError,
  JSON_MAX_BYTES,
  fetchBytesGuarded,
} from '../storage/fetchGuard.ts'
import { liteDataGatingEnabled, shouldSkipLiteData } from './dataGating.ts'

const cache = new Map<string, Promise<unknown | null>>()
const failures = new Map<string, { code: string; message: string; at: number }>()

export interface LoadJsonOptions {
  /** 受信上限（バイト。既定 JSON_MAX_BYTES=64MiB） */
  maxBytes?: number
}

export function loadJsonCached<T>(url: string, opts: LoadJsonOptions = {}): Promise<T | null> {
  if (shouldSkipLiteData(url, liteDataGatingEnabled())) return Promise.resolve(null)
  let p = cache.get(url)
  if (!p) {
    p = (async (): Promise<unknown | null> => {
      try {
        const bytes = await fetchBytesGuarded(url, {
          maxBytes: opts.maxBytes ?? JSON_MAX_BYTES,
          // 失敗時の再試行は呼び出し側の次回呼び出しに任せる
          // （従来の「失敗だけ再試行可」の意味を変えない）
          retries: 0,
          label: '地図データ',
        })
        failures.delete(url)
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown
      } catch (e) {
        const failure = e instanceof DataLoadGuardError
          ? { code: e.code, message: e.message }
          : { code: 'parse-or-network', message: e instanceof Error ? e.message : String(e) }
        failures.set(url, { ...failure, at: Date.now() })
        console.warn(`[データ] ${url} を読めませんでした（${failure.code}）: ${failure.message}`)
        return null
      }
    })()
    cache.set(url, p)
    // 失敗だけ再試行可。解放後に開始した別リクエストは消さない。
    void p.then(data => {
      if (data === null && cache.get(url) === p) cache.delete(url)
    })
  }
  return p as Promise<T | null>
}

/** 直近の取得失敗（URLごと。成功したら消える）。表示・診断用 */
export function lastJsonLoadFailure(url: string): { code: string; message: string; at: number } | null {
  return failures.get(url) ?? null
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
