/**
 * 公園・緑地・運動場データの型と分類（tools/osm/extract_parks.py と対応）。
 *
 * 土地利用（landuse.json）は公園・森林・草地・運動場を全部カテゴリ0に
 * 潰しているため、公園内部の構造（野球場の土と芝・園路・樹林・防球ネット）は
 * この専用データ（data/parks/ の1kmタイル）から作る。データが無い場所では
 * 従来の土地利用面がそのまま出る（フォールバック）。
 */

/** parks[].k（extract_parks.py の PARK_KIND と同じ並び） */
export const PARK_KIND = {
  park: 0,
  garden: 1,
  playground: 2,
  recreation: 3,
  pitch: 4,
  sportsCentre: 5,
  stadium: 6,
  track: 7,
  wood: 8,
  grassland: 9,
  scrub: 10,
  parking: 11,
  water: 12,
  fitness: 13,
  golf: 14,
  flowerbed: 15,
} as const

/** paths[].k */
export const PATH_KIND = {
  footway: 0, path: 1, pedestrian: 2, cycleway: 3, steps: 4, service: 5, track: 6,
} as const

/** lines[].k */
export const LINE_KIND = { treeRow: 0, fence: 1, hedge: 2, wall: 3 } as const

/** points[].k */
export const POINT_KIND = {
  tree: 0, bench: 1, toilets: 2, drinkingWater: 3, wasteBasket: 4,
  shelter: 5, bicycleParking: 6, streetLamp: 7, gate: 8, bollard: 9,
} as const

/** surface コード（extract_parks.py の SURFACE と同じ並び） */
export const SURFACE = {
  grass: 0, artificialTurf: 1, dirt: 2, gravel: 3, sand: 4,
  asphalt: 5, pavingStones: 6, wood: 7, court: 8, ground: 9,
} as const

export interface ParkPolygon {
  /** 安定ID（OSM の way/relation ID 由来。生成シードにも使う） */
  id: string
  k: number
  /** 公園名（あれば） */
  n?: string
  /** sport タグ（baseball / soccer / tennis 等） */
  s?: string
  /** surface コード */
  f?: number
  /** 面積 m² */
  a: number
  /** 外周（タイル原点からの相対デシメートル、x,z の並び） */
  pts: number[]
  holes?: number[][]
}

export interface ParkPath {
  k: number
  f?: number
  /** 幅 m（OSM の width タグ） */
  w?: number
  pts: number[]
}

export interface ParkLine {
  k: number
  pts: number[]
}

export interface ParkPoint {
  k: number
  /** タイル原点からの相対デシメートル */
  x: number
  z: number
}

export interface ParkTileData {
  v: number
  tx: number
  tz: number
  parks: ParkPolygon[]
  paths: ParkPath[]
  lines: ParkLine[]
  points: ParkPoint[]
}

export interface ParkManifest {
  version: number
  tileSize: number
  generatedAt?: string
  source?: string
  attribution?: string
  coverage?: string
  bbox?: number[]
  counts?: Record<string, number>
  tiles: Record<string, { parks: number; bytes: number }>
  /** bbox が大きい公園（重心タイルの先読み用） */
  large?: { id: string; tile: string; bbox: [number, number, number, number] }[]
}

/** 復号済みの公園（ワールド座標 m） */
export interface DecodedPark {
  id: string
  k: number
  name: string
  sport: string
  surface: number
  area: number
  /** 外周 [x,z,x,z,...] ワールド座標 */
  pts: Float64Array
  /** 判定用の簡略外周（最大約140点。配置判定の高速化） */
  simplePts: Float64Array
  holes: Float64Array[]
  cx: number
  cz: number
  minX: number
  minZ: number
  maxX: number
  maxZ: number
  /** 公園タイプ（面積と種別からの分類。配置密度の決定に使う） */
  type: ParkType
  /** 決定的シード */
  seed: number
}

export type ParkType =
  | 'playground'   // 児童公園・遊具広場
  | 'block'        // 街区公園（小）
  | 'neighborhood' // 近隣公園
  | 'district'     // 地区公園
  | 'large'        // 大型総合公園
  | 'sports'       // 運動公園・運動場
  | 'riverside'    // 河川敷（細長い大きな緑地）
  | 'greenway'     // 緑道（細長い）
  | 'garden'       // 庭園
  | 'woodland'     // 樹林地
  | 'lawn'         // 芝生広場
  | 'other'

/**
 * 公園タイプの分類。実データの種別を優先し、一般の公園は面積と形状
 * （細長さ）で分ける。細長い緑地を大規模森林として扱わないための判定。
 */
export function classifyPark(k: number, area: number, w: number, d: number): ParkType {
  const long = Math.max(w, d)
  const short = Math.max(1, Math.min(w, d))
  const elongated = long / short > 4.5
  switch (k) {
    case PARK_KIND.playground: return 'playground'
    case PARK_KIND.garden: return 'garden'
    case PARK_KIND.pitch:
    case PARK_KIND.sportsCentre:
    case PARK_KIND.stadium:
    case PARK_KIND.track: return 'sports'
    case PARK_KIND.wood: return 'woodland'
    case PARK_KIND.grassland: return elongated && area > 30000 ? 'riverside' : 'lawn'
    case PARK_KIND.scrub: return 'woodland'
    case PARK_KIND.park:
    case PARK_KIND.recreation:
      if (elongated && short < 45) return area > 40000 ? 'riverside' : 'greenway'
      if (area < 1200) return 'playground'
      if (area < 6000) return 'block'
      if (area < 25000) return 'neighborhood'
      if (area < 90000) return 'district'
      return 'large'
    default: return 'other'
  }
}

/** 文字列IDから決定的シードを作る（再読み込みで同じ公園になる） */
export function seedOf(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 決定的乱数（mulberry32） */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 座標ハッシュの決定的乱数 0〜1（配置候補の間引き用） */
export function hash01(x: number, z: number, k: number): number {
  let h = Math.imul(Math.round(x * 10) | 0, 374761393)
    ^ Math.imul(Math.round(z * 10) | 0, 668265263)
    ^ Math.imul(k, 974634211)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export function pointInPoly(pts: Float64Array, x: number, z: number): boolean {
  let inside = false
  const n = pts.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], zi = pts[i * 2 + 1]
    const xj = pts[j * 2], zj = pts[j * 2 + 1]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside
    }
  }
  return inside
}

/** ポリゴンの辺までの最短距離。limit 未満と分かった時点で打ち切る */
export function distToEdge(pts: Float64Array, x: number, z: number, limit = Infinity): number {
  let best = Infinity
  const n = pts.length / 2
  for (let i = 0; i < n; i++) {
    const ax = pts[i * 2], az = pts[i * 2 + 1]
    const bx = pts[((i + 1) % n) * 2], bz = pts[((i + 1) % n) * 2 + 1]
    const dx = bx - ax, dz = bz - az
    const t = Math.max(0, Math.min(1,
      ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-6)))
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t))
    if (d < best) best = d
    if (best < limit) return best
  }
  return best
}

/** 線分までの距離 */
export function distToSegment(
  x: number, z: number, ax: number, az: number, bx: number, bz: number,
): number {
  const dx = bx - ax, dz = bz - az
  const t = Math.max(0, Math.min(1,
    ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-6)))
  return Math.hypot(x - (ax + dx * t), z - (az + dz * t))
}

export function decodePark(p: ParkPolygon, tileSize: number, tx: number, tz: number): DecodedPark {
  const ox = tx * tileSize
  const oz = tz * tileSize
  const decode = (arr: number[]): Float64Array => {
    const out = new Float64Array(arr.length)
    for (let i = 0; i < arr.length; i += 2) {
      out[i] = ox + arr[i] / 10
      out[i + 1] = oz + arr[i + 1] / 10
    }
    return out
  }
  const pts = decode(p.pts)
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  let cx = 0, cz = 0
  const n = pts.length / 2
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2], z = pts[i * 2 + 1]
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    cx += x; cz += z
  }
  return {
    id: p.id,
    k: p.k,
    name: p.n ?? '',
    sport: p.s ?? '',
    surface: p.f ?? -1,
    area: p.a,
    pts,
    simplePts: simplifyPts(pts, 140),
    holes: (p.holes ?? []).map(decode),
    cx: cx / Math.max(1, n),
    cz: cz / Math.max(1, n),
    minX, minZ, maxX, maxZ,
    type: classifyPark(p.k, p.a, maxX - minX, maxZ - minZ),
    seed: seedOf(p.id),
  }
}

/** 外周を最大 maxPts 点へ間引く（判定用。描画には使わない） */
export function simplifyPts(pts: Float64Array, maxPts: number): Float64Array {
  const n = pts.length / 2
  if (n <= maxPts) return pts
  const step = n / maxPts
  const out = new Float64Array(maxPts * 2)
  for (let i = 0; i < maxPts; i++) {
    const j = Math.floor(i * step)
    out[i * 2] = pts[j * 2]
    out[i * 2 + 1] = pts[j * 2 + 1]
  }
  return out
}

/** 主軸（PCA）の向きと長さ。運動場の向き推定に使う */
export function principalAxis(pts: Float64Array): {
  cx: number; cz: number; ux: number; uz: number; lenU: number; lenV: number
} {
  const n = pts.length / 2
  let cx = 0, cz = 0
  for (let i = 0; i < n; i++) { cx += pts[i * 2]; cz += pts[i * 2 + 1] }
  cx /= n; cz /= n
  let sxx = 0, szz = 0, sxz = 0
  for (let i = 0; i < n; i++) {
    const dx = pts[i * 2] - cx, dz = pts[i * 2 + 1] - cz
    sxx += dx * dx; szz += dz * dz; sxz += dx * dz
  }
  const theta = 0.5 * Math.atan2(2 * sxz, sxx - szz)
  let ux = Math.cos(theta), uz = Math.sin(theta)
  // 主軸が本当に長い方か確認（固有値の大小）
  const varU = sxx * ux * ux + 2 * sxz * ux * uz + szz * uz * uz
  const varV = sxx * uz * uz - 2 * sxz * ux * uz + szz * ux * ux
  if (varV > varU) { const t = ux; ux = -uz; uz = t }
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (let i = 0; i < n; i++) {
    const dx = pts[i * 2] - cx, dz = pts[i * 2 + 1] - cz
    const u = dx * ux + dz * uz
    const v = -dx * uz + dz * ux
    minU = Math.min(minU, u); maxU = Math.max(maxU, u)
    minV = Math.min(minV, v); maxV = Math.max(maxV, v)
  }
  return { cx, cz, ux, uz, lenU: maxU - minU, lenV: maxV - minV }
}
