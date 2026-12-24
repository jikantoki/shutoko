/**
 * 土地利用データの読み込み（タイル分割・遅延読み込み、docs/r4-muse41.md）。
 *
 * エリアは今後も拡大していくため、全域の地図データを一括で読む処理は
 * 基本的に避ける（2026-12-23 ユーザー方針）。土地利用も従来の
 * landuse.json 一括（202,836面・35,109,612バイト・JSON解析後の
 * ヒープ増分約47.6MBが解放されず常駐）をやめ、生成側
 * （tools/osm/split_landuse_rail_tiles.py）で 2km 四方のタイルへ切り分けた:
 *
 *   data/landuse/manifest.json … タイル一覧とセル大きさ
 *   data/landuse/tiles/{tx}_{tz}.json … そのセルのポリゴン
 *     （重心のセルへ1回だけ。セルより大きい面は交わる全タイルへ
 *       id 付きで入れて、描画側が TileDedup で重複を除く）
 *   data/landuse/coarse.json … 地図の全体表示用に簡略化した全域ポリゴン
 *
 * 3D（LandUse.ts）は近傍タイルだけ読み・構築し、離れたら捨てる。
 * 地図（landuseLayer.ts）は全体表示では coarse、拡大時は表示範囲の
 * タイルを読む。manifest が無い古いデータでは従来の landuse.json を
 * 1回だけ読み、型付き配列へ compact 化して解析済み JSON を解放する
 * フォールバックで動く（3D 構築と地図描画は近傍・表示範囲だけに絞る。
 * compact 化済みデータ自体は全域分が残るため、タイル形式への
 * 再生成が本命。生成コマンドは docs/development.md）。
 *
 * URL は従来どおり landuse.json の URL を受け取り、同じフォルダの
 * manifest.json / tiles/ / coarse.json を導く（呼び出し側の変更なし）。
 */
import { BoundedLruCache, tilesInRadius } from './tileResident.ts'

export interface LandUsePolygon {
  /** カテゴリ（0 緑地 / 1 農地 / 2 工業 / 3 商業 / 4 住宅地 / 5 学校・病院 / 6 鉄道 / 7 墓地 / 8 砂浜 / 9 空き地） */
  k: number
  /** x, z の並び（ゲーム内座標） */
  pts: number[]
  /** 元データでの通し番号（タイル境界の重複排除用。旧形式には無い） */
  id?: number
}

export interface LandUseData {
  polygons: LandUsePolygon[]
}

/** カテゴリごとの色（3D） */
export const LANDUSE_COLORS = [
  0x3d6b35, // 緑地
  0x8a9a4a, // 農地
  0x6b6259, // 工業・倉庫
  0x7a6a72, // 商業
  0x5d5f66, // 住宅地
  0x6a7a6e, // 学校・病院
  0x55504c, // 鉄道用地
  0x4c5a4a, // 墓地
  0xc2b28a, // 砂浜・砂地
  0x7d7466, // 建設中・空き地
]

/** カテゴリごとの色（地図） */
export const LANDUSE_MAP_COLORS = [
  'rgba(74, 140, 74, 0.55)',
  'rgba(160, 175, 90, 0.5)',
  'rgba(150, 135, 120, 0.45)',
  'rgba(180, 140, 160, 0.4)',
  'rgba(140, 145, 160, 0.28)',
  'rgba(130, 170, 150, 0.45)',
  'rgba(120, 115, 110, 0.5)',
  'rgba(100, 130, 100, 0.5)',
  'rgba(220, 205, 160, 0.7)',
  'rgba(170, 155, 130, 0.45)',
]

// ---- compact 化（解析済み JSON を解放して型付き配列だけ残す） ----

/**
 * ポリゴン群の compact 表現。pts は [x, z, x, z, ...] の Float32、
 * offsets[i]〜offsets[i+1] が i 番目の点範囲、bbox は面ごとの
 * [minX, maxX, minZ, maxZ]。JSON のオブジェクト群より小さく、
 * 3D と地図で共有できる。
 */
export interface CompactLandUse {
  count: number
  k: Uint8Array
  ids: Uint32Array
  offsets: Uint32Array
  pts: Float32Array
  bbox: Float32Array
  /** 型付き配列の合計バイト数（常駐ヒープ内訳の実測用） */
  bytes: number
}

export function compactLandUse(data: LandUseData): CompactLandUse {
  const polys = data.polygons
  const count = polys.length
  const k = new Uint8Array(count)
  const ids = new Uint32Array(count)
  const offsets = new Uint32Array(count + 1)
  const bbox = new Float32Array(count * 4)
  let totalPts = 0
  for (let i = 0; i < count; i++) {
    offsets[i] = totalPts
    totalPts += Math.floor(polys[i].pts.length / 2)
  }
  offsets[count] = totalPts
  const pts = new Float32Array(totalPts * 2)
  for (let i = 0; i < count; i++) {
    const poly = polys[i]
    k[i] = poly.k
    ids[i] = poly.id ?? i
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    const base = offsets[i] * 2
    const n = offsets[i + 1] - offsets[i]
    for (let j = 0; j < n; j++) {
      const x = poly.pts[j * 2]
      const z = poly.pts[j * 2 + 1]
      pts[base + j * 2] = x
      pts[base + j * 2 + 1] = z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    bbox[i * 4] = minX
    bbox[i * 4 + 1] = maxX
    bbox[i * 4 + 2] = minZ
    bbox[i * 4 + 3] = maxZ
  }
  const bytes =
    k.byteLength + ids.byteLength + offsets.byteLength + pts.byteLength + bbox.byteLength
  return { count, k, ids, offsets, pts, bbox, bytes }
}

// ---- タイル形式 ----

export interface LandUseManifest {
  version: 1
  /** タイル1辺（m） */
  cell: number
  /** 存在するタイルのキー "tx_tz" 一覧 */
  tiles: string[]
}

/** manifest JSON の検証。形が合わなければ null（旧形式フォールバックへ） */
export function parseLandUseManifest(raw: unknown): LandUseManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  if (m.version !== 1) return null
  if (typeof m.cell !== 'number' || !Number.isFinite(m.cell) || m.cell <= 0) return null
  if (!Array.isArray(m.tiles) || !m.tiles.every((t) => typeof t === 'string')) return null
  return { version: 1, cell: m.cell, tiles: m.tiles as string[] }
}

/** landuse.json の URL から同じフォルダ（タイル形式の置き場所）を導く */
export function landUseBaseUrl(url: string): string {
  return url.replace(/\/[^/]*(\?.*)?$/, '')
}

export { tilesInRadius }

// ---- 取得キャッシュ（3D と地図で共用。すべて上限つき） ----

/** 詳細タイルの常駐上限（L5）。2kmタイル64枚＝最大でも近傍＋復帰用 */
export const LANDUSE_TILE_CACHE_MAX_ENTRIES = 64
export const LANDUSE_TILE_CACHE_MAX_BYTES = 24 * 1024 * 1024

const manifestCache = new Map<string, Promise<LandUseManifest | null>>()
const tileCache = new BoundedLruCache<Promise<CompactLandUse | null>>(
  LANDUSE_TILE_CACHE_MAX_ENTRIES,
  LANDUSE_TILE_CACHE_MAX_BYTES,
)
const tileBytes = new Map<string, number>()
const coarseCache = new Map<string, Promise<CompactLandUse | null>>()
const legacyCache = new Map<string, Promise<CompactLandUse | null>>()

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

function toCompact(raw: unknown): CompactLandUse | null {
  const data = raw as LandUseData | null
  if (!data || !Array.isArray(data.polygons)) return null
  return compactLandUse(data)
}

/** 失敗（null）はキャッシュに残さない（再試行できるように） */
function evictOnNull<T>(
  cache: Map<string, Promise<T | null>>,
  key: string,
  p: Promise<T | null>,
): void {
  void p.then((data) => {
    if (data === null && cache.get(key) === p) cache.delete(key)
  })
}

/** data/landuse/manifest.json を読む。無ければ null（旧形式データ） */
export function loadLandUseManifest(url: string): Promise<LandUseManifest | null> {
  const base = landUseBaseUrl(url)
  let p = manifestCache.get(base)
  if (!p) {
    p = fetchJson(`${base}/manifest.json`).then(parseLandUseManifest)
    manifestCache.set(base, p)
    evictOnNull(manifestCache, base, p)
  }
  return p
}

/**
 * 詳細タイル1枚を読む。解析済み JSON は compact 化した時点で手放し、
 * キャッシュには型付き配列だけを上限つきで残す。
 */
export function loadLandUseTile(url: string, key: string): Promise<CompactLandUse | null> {
  const base = landUseBaseUrl(url)
  const cacheKey = `${base}|${key}`
  const hit = tileCache.get(cacheKey)
  if (hit) return hit
  const p: Promise<CompactLandUse | null> = fetchJson(`${base}/tiles/${key}.json`).then((raw) => {
    const compact = toCompact(raw)
    if (compact) {
      tileBytes.set(cacheKey, compact.bytes)
      tileCache.set(cacheKey, p, compact.bytes)
    } else if (tileCache.get(cacheKey) === p) {
      tileCache.delete(cacheKey)
    }
    return compact
  })
  tileCache.set(cacheKey, p, 0)
  return p
}

/** 地図の全体表示用 coarse.json を読む。無ければ null */
export function loadLandUseCoarse(url: string): Promise<CompactLandUse | null> {
  const base = landUseBaseUrl(url)
  let p = coarseCache.get(base)
  if (!p) {
    p = fetchJson(`${base}/coarse.json`).then(toCompact)
    coarseCache.set(base, p)
    evictOnNull(coarseCache, base, p)
  }
  return p
}

/**
 * 旧形式 landuse.json の一括読み込み（manifest が無い古いデータ用）。
 * 取得・解析は1回だけ共有し、compact 化後は解析済み JSON を解放する。
 * compact 化済みデータは全域分が常駐するため、タイル形式への再生成が本命。
 */
export function loadLandUseLegacyCompact(url: string): Promise<CompactLandUse | null> {
  let p = legacyCache.get(url)
  if (!p) {
    p = fetchJson(url).then(toCompact)
    legacyCache.set(url, p)
    evictOnNull(legacyCache, url, p)
  }
  return p
}

/**
 * 旧 API（互換用）。解析済み JSON を常駐させないため、呼ぶたびに取得する。
 * 新規コードは loadLandUseManifest / loadLandUseTile / coarse を使うこと。
 */
export async function loadLandUseData(url: string): Promise<LandUseData | null> {
  const raw = await fetchJson(url)
  const data = raw as LandUseData | null
  return data && Array.isArray(data.polygons) ? data : null
}

/** 常駐ヒープ内訳（L5 実測用）。bytes は型付き配列の合計 */
export function landUseResidentStats(): {
  tileCacheEntries: number
  tileCacheBytes: number
  tileCacheMaxEntries: number
  tileCacheMaxBytes: number
  tileCacheEvictions: number
  coarseEntries: number
  legacyEntries: number
} {
  let bytes = 0
  for (const key of tileCache.keys()) bytes += tileBytes.get(key) ?? 0
  return {
    tileCacheEntries: tileCache.size,
    tileCacheBytes: bytes,
    tileCacheMaxEntries: LANDUSE_TILE_CACHE_MAX_ENTRIES,
    tileCacheMaxBytes: LANDUSE_TILE_CACHE_MAX_BYTES,
    tileCacheEvictions: tileCache.evictions,
    coarseEntries: coarseCache.size,
    legacyEntries: legacyCache.size,
  }
}
