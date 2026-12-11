/**
 * 点から一番近い一般道の場所を探す小さな索引（駐車場・施設の看板を
 * 道路の方へ向けるため）。Shops.ts の店先向き付けと同じ考え方で、
 * 道路の中心線を25mごとに格子へ入れて近傍だけ調べる。
 */
import type { RoadNetwork } from '@shutoko/shared'

export interface NearestRoad {
  x: number
  z: number
  /** 道路の進行方向 */
  dx: number
  dz: number
  dist: number
}

export class NearestRoadIndex {
  private grid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
  private cell = 60

  constructor(net: RoadNetwork) {
    for (const e of net.edges) {
      if (e.kind === 'motorway') continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const dx = e.xs[i + 1] - e.xs[i]
        const dz = e.zs[i + 1] - e.zs[i]
        const len = Math.hypot(dx, dz) || 1
        const steps = Math.max(1, Math.floor(len / 25))
        for (let s = 0; s <= steps; s++) {
          const x = e.xs[i] + (dx * s) / steps
          const z = e.zs[i] + (dz * s) / steps
          const key = `${Math.floor(x / this.cell)}_${Math.floor(z / this.cell)}`
          let list = this.grid.get(key)
          if (!list) this.grid.set(key, (list = []))
          list.push({ x, z, dx: dx / len, dz: dz / len })
        }
      }
    }
  }

  query(x: number, z: number): NearestRoad | null {
    let best: NearestRoad | null = null
    const gx = Math.floor(x / this.cell)
    const gz = Math.floor(z / this.cell)
    // 3×3升目（180m四方）まで探す。見つからなければ null
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const p of this.grid.get(`${gx + i}_${gz + j}`) ?? []) {
          const dist = Math.hypot(p.x - x, p.z - z)
          if (!best || dist < best.dist) best = { ...p, dist }
        }
      }
    }
    return best
  }
}
