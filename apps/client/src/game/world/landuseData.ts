/**
 * 土地利用データ（landuse.json）の読み込み。3Dと地図で共用し、一度だけ取得する。
 * 形は tools/osm/extract_landuse.py が OpenStreetMap から作る。
 */
export interface LandUsePolygon {
  /** カテゴリ（0 緑地 / 1 農地 / 2 工業 / 3 商業 / 4 住宅地 / 5 学校・病院 / 6 鉄道 / 7 墓地 / 8 砂浜 / 9 空き地） */
  k: number
  /** x, z の並び（ゲーム内座標） */
  pts: number[]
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

let cache: Promise<LandUseData | null> | null = null

export function loadLandUseData(url: string): Promise<LandUseData | null> {
  cache ??= fetch(url)
    .then((r) => (r.ok ? (r.json() as Promise<LandUseData>) : null))
    .catch(() => null)
  return cache
}
