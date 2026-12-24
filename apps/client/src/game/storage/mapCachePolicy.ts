/**
 * 永続キャッシュの二重化整理（Muse40）。
 *
 * どちらを正とするか:
 * - 道路タイル・粗グラフ・地形タイル・粗グリッド（.bin）:
 *   OPFS / IndexedDB の永続キャッシュ（MapDataCache）が正。
 *   manifest の ETag（無ければ指紋）を世代としてキーに含め、旧世代は
 *   返さない。容量は estimate の空きの50%かつ最大768MiBまでで、
 *   超えた分は LRU で追放する（mapCache.ts）。
 * - manifest: どちらにも保存しない。毎回 no-store で取り直し、世代判定
 *   の正にする（小さいので転送量は無視できる）。
 * - JSON（点データ・鉄道・境界等）: HTTP キャッシュ／Service Worker が正。
 *   解析済み・生バイトとも OPFS へは入れない（二重保持と世代混在を
 *   避ける）。dataCache.ts はメモリ内共有＋サイズ上限だけ担う。
 *
 * 残る二重保持: 現行 vite.config.ts の Workbox runtimeCaching は
 * /data/ 全体を StaleWhileRevalidate で掴むため、.bin タイルは SW の
 * Cache Storage と OPFS/IDB の両方に残りうる。fetch 側は no-store を
 * 付けているが SW が優先される。SW 側の /data/ 対象を .bin 以外へ
 * 絞る（または外す）のはオフラインWorker担当（Muse46）／配信担当
 * （B1）の範囲で、統合時にここを解消すると二重保持が消える。
 * それまでは世代判定は manifest ETag が正で、SW が古いタイルを返しても
 * サイズ検証（manifest bytes）と復号検証で弾いて取り直す。
 */
import { MapDataCache, type MapCacheStats } from './mapCache.ts'

/** 永続キャッシュの容量上限（estimate が大きくてもここで頭打ち） */
export const MAP_CACHE_MAX_BUDGET_BYTES = 768 * 1024 * 1024
/** estimate の空きのうち地図キャッシュに使ってよい割合 */
export const MAP_CACHE_BUDGET_FRACTION = 0.5

let shared: MapDataCache | null = null

/** 接続済み経路（道路・地形タイル）が使う共有インスタンス */
export function getMapCache(): MapDataCache {
  shared ??= new MapDataCache({
    budgetFraction: MAP_CACHE_BUDGET_FRACTION,
    maxBudgetBytes: MAP_CACHE_MAX_BUDGET_BYTES,
  })
  return shared
}

/** 診断用（設定画面・QA から呼ぶ想定。初期化と dispose は不要な単一実体） */
export function mapCacheStats(): Promise<MapCacheStats> {
  return getMapCache().stats()
}

/** 地図キャッシュだけを消す（セーブデータ・設定には触れない） */
export function clearMapCache(): Promise<void> {
  return getMapCache().clear()
}
