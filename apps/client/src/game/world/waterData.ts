/**
 * 海・川の水面データの読み込み（タイル分割・遅延読み込み）。
 *
 * エリアは今後も拡大していくため、全域の地図データを一括で読む処理は
 * 基本的に避ける（2026-12-23 ユーザー方針）。水面も従来の water.json
 * 一括（約8.3MB・頂点約48万・三角分割の同期処理で約6〜7秒固まる）をやめ、
 * 生成側（tools/osm/extract_water.py）で 2km 四方のタイルへ切り分けた:
 *
 *   data/water/manifest.json … タイル一覧とセル大きさ
 *   data/water/tiles/{tx}_{tz}.json … そのセルの水面ポリゴン（切り分け済み）
 *   data/water/coarse.json … 地図の全体表示用に簡略化した全域ポリゴン
 *
 * 3D の水面（Water.ts）はプレイヤー近傍のタイルだけを読み、離れたら捨てる。
 * 地図（waterLayer.ts）は全体表示では coarse、拡大時は表示範囲のタイルを読む。
 * manifest が無い古いデータでは従来の water.json 一括読み込みへフォールバックする
 * （移行期・古いデータパック用。新規生成ではタイル形式だけを書く）。
 */

export interface WaterPolygon {
  outer: number[]
  holes: number[][]
  /** 水面の高さ（標高 m）。地形データ作成時に書き足される */
  y?: number
  /**
   * 切り分け前の元ポリゴンの面積（m²）。タイル境界で切られた断片は
   * 自分の面積だと「穏やかさ」（waterCalmFactor）が変わってしまうため、
   * 元の面積を保持して見た目を従来どおりにする。切られていない面には無い。
   */
  area?: number
}

export interface WaterData {
  polygons: WaterPolygon[]
}

export interface WaterManifest {
  version: 1
  /** タイル1辺（m） */
  cell: number
  /** 存在するタイルのキー "tx_tz" 一覧 */
  tiles: string[]
}

/** タイルキー。tx = floor(x / cell), tz = floor(z / cell) */
export function waterTileKey(tx: number, tz: number): string {
  return `${tx}_${tz}`
}

/**
 * 中心 (cx, cz) から radiusM 以内に少しでも入るタイルキーの一覧。
 * manifest の tiles 集合に在るものだけ返す（水の無いセルは読まない）。
 */
export function waterTilesInRadius(
  manifest: WaterManifest,
  tileSet: ReadonlySet<string>,
  cx: number,
  cz: number,
  radiusM: number,
): string[] {
  const cell = manifest.cell
  const tx0 = Math.floor((cx - radiusM) / cell)
  const tx1 = Math.floor((cx + radiusM) / cell)
  const tz0 = Math.floor((cz - radiusM) / cell)
  const tz1 = Math.floor((cz + radiusM) / cell)
  const out: string[] = []
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      // セル矩形と円が交わるか（中心から矩形への最近点で判定）
      const nx = Math.max(tx * cell, Math.min(cx, (tx + 1) * cell))
      const nz = Math.max(tz * cell, Math.min(cz, (tz + 1) * cell))
      if (Math.hypot(nx - cx, nz - cz) > radiusM) continue
      const key = waterTileKey(tx, tz)
      if (tileSet.has(key)) out.push(key)
    }
  }
  return out
}

/** manifest JSON の検証。形が合わなければ null（旧形式フォールバックへ） */
export function parseWaterManifest(raw: unknown): WaterManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  if (m.version !== 1) return null
  if (typeof m.cell !== 'number' || !Number.isFinite(m.cell) || m.cell <= 0) return null
  if (!Array.isArray(m.tiles) || !m.tiles.every((t) => typeof t === 'string')) return null
  return { version: 1, cell: m.cell, tiles: m.tiles as string[] }
}

// ---- 取得キャッシュ（3D 水面と地図で共用する） ----

const manifestCache = new Map<string, Promise<WaterManifest | null>>()
const tileCache = new Map<string, Promise<WaterData | null>>()
const coarseCache = new Map<string, Promise<WaterData | null>>()
const legacyCache = new Map<string, Promise<WaterData | null>>()

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '')
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/**
 * 失敗（null）の結果はキャッシュに残さない。一時的な取得失敗を
 * 覚えたままだと、呼び出し側が再試行しても二度と読めなくなるため
 * （dataCache.ts の loadJsonCached と同じ扱い）。同時呼び出しの
 * 共有は保たれる。解放後に始まった別リクエストは消さない。
 */
function evictOnNull<T>(
  cache: Map<string, Promise<T | null>>,
  key: string,
  p: Promise<T | null>,
): void {
  void p.then((data) => {
    if (data === null && cache.get(key) === p) cache.delete(key)
  })
}

/** data/water/manifest.json を読む。無ければ null（旧形式データ） */
export function loadWaterManifest(baseUrl: string): Promise<WaterManifest | null> {
  const base = trimBase(baseUrl)
  let p = manifestCache.get(base)
  if (!p) {
    p = fetchJson(`${base}/manifest.json`).then(parseWaterManifest)
    manifestCache.set(base, p)
    evictOnNull(manifestCache, base, p)
  }
  return p
}

/** 水面タイル1枚を読む。失敗したら null（そのタイルは水面なしで進む） */
export function loadWaterTile(baseUrl: string, key: string): Promise<WaterData | null> {
  const base = trimBase(baseUrl)
  const cacheKey = `${base}|${key}`
  let p = tileCache.get(cacheKey)
  if (p) {
    // 最近使ったタイルを古い順の破棄から守る（境界を行き来しても再取得しない）
    tileCache.delete(cacheKey)
    tileCache.set(cacheKey, p)
    return p
  }
  p = fetchJson(`${base}/tiles/${key}.json`).then((raw) => {
    const data = raw as WaterData | null
    return data && Array.isArray(data.polygons) ? data : null
  })
  tileCache.set(cacheKey, p)
  evictOnNull(tileCache, cacheKey, p)
  // 常駐は呼び出し側が管理するが、Promise キャッシュ自体も際限なく
  // 溜めない（長距離移動で全タイル分を保持しないため上限で古い順に捨てる。
  // 捨てたタイルへ戻ったら再取得するだけで済む）
  while (tileCache.size > 256) {
    const oldest = tileCache.keys().next().value
    if (oldest === undefined || oldest === cacheKey) break
    tileCache.delete(oldest)
  }
  return p
}

/** 地図の全体表示用 coarse.json を読む。無ければ null */
export function loadWaterCoarse(baseUrl: string): Promise<WaterData | null> {
  const base = trimBase(baseUrl)
  let p = coarseCache.get(base)
  if (!p) {
    p = fetchJson(`${base}/coarse.json`).then((raw) => {
      const data = raw as WaterData | null
      return data && Array.isArray(data.polygons) ? data : null
    })
    coarseCache.set(base, p)
    evictOnNull(coarseCache, base, p)
  }
  return p
}

/**
 * 旧形式 water.json の一括読み込み（manifest が無い古いデータ用フォールバック）。
 * 新規データでは使われない。全域一括は避ける方針のため、ここ以外に増やさない。
 */
export function loadWaterLegacy(baseUrl: string): Promise<WaterData | null> {
  const base = trimBase(baseUrl)
  let p = legacyCache.get(base)
  if (!p) {
    p = fetchJson(`${base}/water.json`).then((raw) => {
      const data = raw as WaterData | null
      if (!data || !Array.isArray(data.polygons)) {
        console.warn(
          '[水面] 水面データ（data/water/manifest.json）が読み込めませんでした。npm run data:water で作成してください。',
        )
        return null
      }
      return data
    })
    legacyCache.set(base, p)
    evictOnNull(legacyCache, base, p)
  }
  return p
}
