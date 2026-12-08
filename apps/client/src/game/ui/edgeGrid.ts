/**
 * 地図を描くときに「この範囲にある道路」を素早く取り出すための升目（250m 四方）。
 * 細い道まで入れると道路が数万本になるので、毎回全部を調べないようにする。
 */
import type { Edge, RoadNetwork } from '@shutoko/shared'

const CELL = 250

/** 地図の道路の色（下から順に描く）。minor = 細い道（引いて見るときは省く） */
export const MAP_STYLES = [
  { kinds: ['service'], link: null, color: '#2b303d', minor: true },
  { kinds: ['residential'], link: null, color: '#323848', minor: true },
  { kinds: ['tertiary'], link: null, color: '#3a4152', minor: false },
  { kinds: ['secondary'], link: null, color: '#3f4658', minor: false },
  { kinds: ['primary'], link: null, color: '#4a5264', minor: false },
  { kinds: ['trunk'], link: null, color: '#5a6377', minor: false },
  { kinds: ['motorway'], link: true, color: '#a87b36', minor: false },
  { kinds: ['motorway'], link: false, color: '#e8a63a', minor: false },
] as const

export type MapStyle = (typeof MAP_STYLES)[number]

export function styleMatches(st: MapStyle, e: Edge): boolean {
  if (!(st.kinds as readonly string[]).includes(e.kind)) return false
  return st.link === null || e.link === st.link
}

export class EdgeGrid {
  private cells = new Map<number, Edge[]>()
  private stamp: Uint32Array
  private frame = 0

  constructor(net: RoadNetwork) {
    this.stamp = new Uint32Array(net.edges.length)
    for (const e of net.edges) {
      const x0 = Math.floor((e.cx - e.radius) / CELL), x1 = Math.floor((e.cx + e.radius) / CELL)
      const z0 = Math.floor((e.cz - e.radius) / CELL), z1 = Math.floor((e.cz + e.radius) / CELL)
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const k = (x + 32768) * 65536 + (z + 32768)
          let list = this.cells.get(k)
          if (!list) this.cells.set(k, (list = []))
          list.push(e)
        }
      }
    }
  }

  /** 中心 (x, z)・半径 r の範囲にある道路（重複なし） */
  query(x: number, z: number, r: number): Edge[] {
    this.frame++
    const out: Edge[] = []
    const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL)
    const z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const list = this.cells.get((cx + 32768) * 65536 + (cz + 32768))
        if (!list) continue
        for (const e of list) {
          if (this.stamp[e.id] === this.frame) continue
          this.stamp[e.id] = this.frame
          out.push(e)
        }
      }
    }
    return out
  }
}
