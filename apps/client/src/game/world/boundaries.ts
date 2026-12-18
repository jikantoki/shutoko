/**
 * 行政界（都県・市区町村・政令市区）の内包判定。
 *
 * データは extras/boundaries.json（tools/osm/extract_boundaries.py が
 * OSM の boundary=administrative から作る派生ファイル。形式は
 * {areas: [[都県, 市区町村, admin_level], ...],
 *  rings: [[areasの番号, [x, z, ...]], ...]}。リングは外側・内側を
 * 区別せず、偶奇判定で内包を見る）。
 *
 * 使い道は2つ:
 *   - カントリーサイン（CountrySigns.ts）: 国道・都道・県道が
 *     区界・市界・県境をまたぐ場所を探す
 *   - 東京都道の緑色ガードレール（RoadBuilder.ts）: 東京都内かどうか
 *
 * 判定は25m格子へ焼き込んだラスタで引く（道路に沿って数十万回引くため。
 * 格子の中心で判定するので境界から最大で格子の半対角ぶんずれる。
 * 標識の位置は遷移を見つけた後に正確なポリゴン判定で詰める）。
 * 格子は都県（4）→市区町村（7）→政令市区（8）の順に重ね塗りするので、
 * 政令市の中では区が、市の中では市が勝つ。
 */

export interface BoundaryArea {
  /** 都県（例: 東京都、神奈川県） */
  prefecture: string
  /** 市区町村（例: 千代田区、川崎市川崎区。都県そのものは空文字） */
  municipality: string
  /** admin_level（4=都県、7=市区町村・特別区、8=政令市区） */
  level: number
}

export interface BoundaryData {
  areas: [string, string, number][]
  rings: [number, number[]][]
}

/** 格子の一辺（m） */
export const BOUNDARY_CELL_M = 25

export class BoundaryIndex {
  readonly areas: BoundaryArea[]
  /** 格子（areas の番号。-1 = どの行政界にも入らない） */
  private grid: Int16Array
  private gx0: number
  private gz0: number
  private gw: number
  private gh: number
  /** 正確な判定用に areas ごとにまとめたリング */
  private ringsByArea: number[][][]

  constructor(data: BoundaryData) {
    this.areas = data.areas.map(([prefecture, municipality, level]) => ({
      prefecture,
      municipality,
      level,
    }))
    this.ringsByArea = this.areas.map(() => [])
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    for (const [idx, flat] of data.rings) {
      if (!this.ringsByArea[idx]) continue
      this.ringsByArea[idx].push(flat)
      for (let i = 0; i < flat.length; i += 2) {
        if (flat[i] < minX) minX = flat[i]
        if (flat[i] > maxX) maxX = flat[i]
        if (flat[i + 1] < minZ) minZ = flat[i + 1]
        if (flat[i + 1] > maxZ) maxZ = flat[i + 1]
      }
    }
    this.gx0 = Math.floor(minX / BOUNDARY_CELL_M)
    this.gz0 = Math.floor(minZ / BOUNDARY_CELL_M)
    this.gw = Math.floor(maxX / BOUNDARY_CELL_M) - this.gx0 + 1
    this.gh = Math.floor(maxZ / BOUNDARY_CELL_M) - this.gz0 + 1
    this.grid = new Int16Array(this.gw * this.gh).fill(-1)
    // 都県 → 市区町村 → 政令市区の順に重ね塗り（細かい方が勝つ）
    const order = this.areas
      .map((a, i) => [a.level, i] as const)
      .sort((a, b) => a[0] - b[0])
    for (const [, idx] of order) this.paint(idx)
  }

  /** 1つの行政界を格子へ焼き込む（走査線の偶奇塗り） */
  private paint(idx: number): void {
    const rings = this.ringsByArea[idx]
    if (!rings.length) return
    // 辺を行（格子の z）ごとに振り分ける。辺がまたぐ行だけ交点を数える
    const rows = new Map<number, number[]>()
    for (const flat of rings) {
      const n = flat.length / 2
      for (let i = 0; i < n; i++) {
        const x1 = flat[i * 2], z1 = flat[i * 2 + 1]
        const x2 = flat[((i + 1) % n) * 2], z2 = flat[((i + 1) % n) * 2 + 1]
        if (z1 === z2) continue
        const lo = Math.min(z1, z2), hi = Math.max(z1, z2)
        // 格子の中心 z = (gz + 0.5) * CELL が [lo, hi) に入る行
        const gzFrom = Math.max(this.gz0, Math.ceil(lo / BOUNDARY_CELL_M - 0.5))
        const gzTo = Math.min(this.gz0 + this.gh - 1, Math.ceil(hi / BOUNDARY_CELL_M - 0.5) - 1)
        for (let gz = gzFrom; gz <= gzTo; gz++) {
          const zc = (gz + 0.5) * BOUNDARY_CELL_M
          const x = x1 + ((zc - z1) * (x2 - x1)) / (z2 - z1)
          const list = rows.get(gz)
          if (list) list.push(x)
          else rows.set(gz, [x])
        }
      }
    }
    for (const [gz, xs] of rows) {
      xs.sort((a, b) => a - b)
      const rowBase = (gz - this.gz0) * this.gw
      for (let i = 0; i + 1 < xs.length; i += 2) {
        // 中心が [xs[i], xs[i+1]) に入る格子を塗る
        const gxFrom = Math.max(this.gx0, Math.ceil(xs[i] / BOUNDARY_CELL_M - 0.5))
        const gxTo = Math.min(
          this.gx0 + this.gw - 1,
          Math.ceil(xs[i + 1] / BOUNDARY_CELL_M - 0.5) - 1,
        )
        for (let gx = gxFrom; gx <= gxTo; gx++) {
          this.grid[rowBase + (gx - this.gx0)] = idx
        }
      }
    }
  }

  /** その地点の行政界の番号（格子引き。無ければ -1） */
  areaIndexAt(x: number, z: number): number {
    const gx = Math.floor(x / BOUNDARY_CELL_M) - this.gx0
    const gz = Math.floor(z / BOUNDARY_CELL_M) - this.gz0
    if (gx < 0 || gz < 0 || gx >= this.gw || gz >= this.gh) return -1
    return this.grid[gz * this.gw + gx]
  }

  /** その地点の行政界（格子引き。無ければ null） */
  areaAt(x: number, z: number): BoundaryArea | null {
    const idx = this.areaIndexAt(x, z)
    return idx >= 0 ? this.areas[idx] : null
  }

  /** その地点が東京都内か（格子引き） */
  inTokyo(x: number, z: number): boolean {
    return this.areaAt(x, z)?.prefecture === '東京都'
  }

  /** 正確なポリゴン判定で、その行政界の中か（標識位置の詰め用） */
  contains(idx: number, x: number, z: number): boolean {
    let inside = false
    for (const flat of this.ringsByArea[idx] ?? []) {
      const n = flat.length / 2
      for (let i = 0; i < n; i++) {
        const x1 = flat[i * 2], z1 = flat[i * 2 + 1]
        const x2 = flat[((i + 1) % n) * 2], z2 = flat[((i + 1) % n) * 2 + 1]
        if ((z1 > z) !== (z2 > z) && x < x1 + ((z - z1) * (x2 - x1)) / (z2 - z1)) {
          inside = !inside
        }
      }
    }
    return inside
  }
}
