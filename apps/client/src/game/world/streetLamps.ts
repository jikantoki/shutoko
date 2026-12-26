/**
 * 実在の街灯（OSM highway=street_lamp）の実位置と、等間隔配置との併用判定（P6）。
 *
 * データは tools/osm/extract_street_lamps.py が作る
 * facilities/street-lamps.json（{"lamps":[[x,z],...]}、0.1m 精度）を
 * tools/osm/tile_points.py で 1km タイル（street-lamps-tiles/）に切り分けたもの。
 * 読み込みは RoadBuilder が pointTiles.ts の近傍タイル方式で行い、
 * ここは THREE に依存しない純粋な索引・判定だけを持つ（tools/test-props-p6p8.ts）。
 *
 * 併用の約束:
 *   - 実位置がある所では実位置の街灯を立て、近くの等間隔街灯（柱も光だまりも）
 *     は立てない（二重にしない）。抑制半径は等間隔の半分強（20m）。
 *     実位置の間隔がまばらな所では、抑制半径の外の等間隔街灯が残るので
 *     道路が暗くならない（実データは網羅的でないため全置換はしない）。
 *   - データが無い・読めない・低画質（dataGating で読まない）では索引が空で、
 *     従来の等間隔配置そのままになる。
 *   - 実位置同士が 3m 以内に重なっていたら 1 本にまとめる
 *     （OSM の二重登録対策。生成側でも同じ間引きをする）。
 */

/** 等間隔街灯を抑制する、実位置からの距離（m）。等間隔 34m の半分強 */
export const REAL_LAMP_SUPPRESS_M = 20
/** 実位置同士を同一とみなす距離（m） */
export const REAL_LAMP_DEDUPE_M = 3
/** 1 データタイル（1km 四方）から受け入れる実位置の上限（壊れたデータの暴走防止） */
export const REAL_LAMP_TILE_CAP = 4000

export interface LampPoint {
  x: number
  z: number
}

/** タイル JSON（{"lamps":[[x,z],...]}）を検証して点列にする。形が違えば空 */
export function parseStreetLampTile(data: unknown): LampPoint[] {
  const lamps = (data as { lamps?: unknown } | null)?.lamps
  if (!Array.isArray(lamps)) return []
  const out: LampPoint[] = []
  for (const p of lamps) {
    if (!Array.isArray(p) || p.length < 2) continue
    const x = p[0]
    const z = p[1]
    if (typeof x !== 'number' || typeof z !== 'number') continue
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue
    out.push({ x, z })
    if (out.length >= REAL_LAMP_TILE_CAP) break
  }
  return out
}

/** 3m 以内に重なる点を 1 つにまとめる（先勝ち。入力順は保つ） */
export function dedupeLampPoints(points: readonly LampPoint[], minDist = REAL_LAMP_DEDUPE_M): LampPoint[] {
  const cell = Math.max(minDist, 0.01)
  const grid = new Map<string, LampPoint[]>()
  const out: LampPoint[] = []
  for (const p of points) {
    const gx = Math.floor(p.x / cell)
    const gz = Math.floor(p.z / cell)
    let dup = false
    for (let i = -1; i <= 1 && !dup; i++) {
      for (let j = -1; j <= 1 && !dup; j++) {
        for (const q of grid.get(`${gx + i}_${gz + j}`) ?? []) {
          if (Math.hypot(q.x - p.x, q.z - p.z) < minDist) {
            dup = true
            break
          }
        }
      }
    }
    if (dup) continue
    out.push(p)
    const key = `${gx}_${gz}`
    const list = grid.get(key)
    if (list) list.push(p)
    else grid.set(key, [p])
  }
  return out
}

/**
 * 等間隔配置の候補から、実位置の近くにあるものを落とす。
 * 実位置が空なら候補そのまま（従来表示）。抑制半径の境界（ちょうど）は残す。
 */
export function suppressFallbackLamps<T extends LampPoint>(
  fallback: readonly T[],
  real: readonly LampPoint[],
  radius = REAL_LAMP_SUPPRESS_M,
): T[] {
  if (real.length === 0) return [...fallback]
  return fallback.filter((f) => real.every((r) => Math.hypot(r.x - f.x, r.z - f.z) >= radius))
}

const CELL = 50

/**
 * 読み込み済みデータタイル分の実位置索引。タイル単位で足し引きでき、
 * 近傍判定（等間隔街灯の抑制）と矩形内の列挙（道路タイル生成時の配置）ができる。
 * 保持するのは近傍タイル分だけなので点数は数千程度に収まる。
 */
export class RealLampIndex {
  private byTile = new Map<string, LampPoint[]>()
  private grid = new Map<string, LampPoint[]>()

  get size(): number {
    let n = 0
    for (const list of this.byTile.values()) n += list.length
    return n
  }

  get tileCount(): number {
    return this.byTile.size
  }

  /** データタイル 1 枚分を足す。同じキーは二重に入れない。足した点数を返す */
  addTile(key: string, points: readonly LampPoint[]): number {
    if (this.byTile.has(key)) return 0
    // タイル内・既存タイルとの重なり（タイル境界の二重登録）を落とす
    const kept = dedupeLampPoints(points).filter((p) => !this.hasNear(p.x, p.z, REAL_LAMP_DEDUPE_M))
    this.byTile.set(key, kept)
    for (const p of kept) {
      const gk = `${Math.floor(p.x / CELL)}_${Math.floor(p.z / CELL)}`
      const list = this.grid.get(gk)
      if (list) list.push(p)
      else this.grid.set(gk, [p])
    }
    return kept.length
  }

  /** データタイル 1 枚分を外す。外した点数を返す */
  removeTile(key: string): number {
    const kept = this.byTile.get(key)
    if (!kept) return 0
    this.byTile.delete(key)
    for (const p of kept) {
      const gk = `${Math.floor(p.x / CELL)}_${Math.floor(p.z / CELL)}`
      const list = this.grid.get(gk)
      if (!list) continue
      const i = list.indexOf(p)
      if (i >= 0) list.splice(i, 1)
      if (list.length === 0) this.grid.delete(gk)
    }
    return kept.length
  }

  /** (x, z) から radius 未満に実位置があるか */
  hasNear(x: number, z: number, radius: number): boolean {
    if (this.grid.size === 0) return false
    const gx0 = Math.floor((x - radius) / CELL)
    const gx1 = Math.floor((x + radius) / CELL)
    const gz0 = Math.floor((z - radius) / CELL)
    const gz1 = Math.floor((z + radius) / CELL)
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        for (const p of this.grid.get(`${gx}_${gz}`) ?? []) {
          if (Math.hypot(p.x - x, p.z - z) < radius) return true
        }
      }
    }
    return false
  }

  /** 矩形 [x0, x1) × [z0, z1) の中の実位置（道路タイル 1 枚分の配置用） */
  pointsInRect(x0: number, z0: number, x1: number, z1: number): LampPoint[] {
    const out: LampPoint[] = []
    const gx0 = Math.floor(x0 / CELL)
    const gx1 = Math.floor((x1 - 0.001) / CELL)
    const gz0 = Math.floor(z0 / CELL)
    const gz1 = Math.floor((z1 - 0.001) / CELL)
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        for (const p of this.grid.get(`${gx}_${gz}`) ?? []) {
          if (p.x >= x0 && p.x < x1 && p.z >= z0 && p.z < z1) out.push(p)
        }
      }
    }
    return out
  }
}
