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

/**
 * エッジの地図スタイル番号（MAP_STYLES の添字。描かない場合は -1）。
 * 種別ごとにスタイルは1つだけなので、種別×リンクの分岐で一意に決まる。
 * 従来の「スタイルごとに全エッジを走査」や includes の線形探索を避け、
 * 地図描画をエッジ1パスで済ませるためのもの。showMinor=false では
 * 細い道（service / residential）を省く
 */
export function mapStyleIndex(kind: string, link: boolean, showMinor: boolean): number {
  switch (kind) {
    case 'service': return showMinor ? 0 : -1
    case 'residential': return showMinor ? 1 : -1
    case 'tertiary': return 2
    case 'secondary': return 3
    case 'primary': return 4
    case 'trunk': return 5
    case 'motorway': return link ? 6 : 7
    default: return -1
  }
}

/**
 * 地図の升目索引。ミニマップと全体地図がそれぞれ作っていたため、道路網ごとに1つを共有する
 * （new しても同じ実体が返る）。格子は型付き配列の CSR（升目ごとの開始位置＋エッジ番号の並び）で、
 * 以前の Map<number, Edge[]> の升目ごとの配列の管理領域をなくす。升目内の並びは従来と同じ
 * （エッジ番号順）なので、query の返す順序も変わらない
 */
const sharedEdgeGrids = new WeakMap<RoadNetwork, EdgeGrid>()

export class EdgeGrid {
  private gx0 = 0
  private gz0 = 0
  private gw = 0
  private gh = 0
  private start = new Int32Array(1)
  private items = new Int32Array(0)
  private stamp = new Uint32Array(0)
  private frame = 0
  /** 走行中に追加した詳細エッジ（升目キー → 全域ID）。土台は初期常駐分 */
  private overlay = new Map<number, number[]>()
  private overlayIds = new Set<number>()
  /** 詳細追加・破棄の版数（全体地図の静的キャッシュ無効化用） */
  version = 0

  private net: RoadNetwork

  constructor(net: RoadNetwork) {
    this.net = net
    const hit = sharedEdgeGrids.get(net)
    if (hit) return hit
    this.stamp = new Uint32Array(net.edgeIdCapacity)
    if (net.edges.length) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
      for (const e of net.edges) {
        minX = Math.min(minX, e.cx - e.radius); maxX = Math.max(maxX, e.cx + e.radius)
        minZ = Math.min(minZ, e.cz - e.radius); maxZ = Math.max(maxZ, e.cz + e.radius)
      }
      this.gx0 = Math.floor(minX / CELL)
      this.gz0 = Math.floor(minZ / CELL)
      this.gw = Math.floor(maxX / CELL) - this.gx0 + 1
      this.gh = Math.floor(maxZ / CELL) - this.gz0 + 1
      const each = (fn: (cell: number, e: Edge) => void) => {
        for (const e of net.edges) {
          const x0 = Math.floor((e.cx - e.radius) / CELL) - this.gx0
          const x1 = Math.floor((e.cx + e.radius) / CELL) - this.gx0
          const z0 = Math.floor((e.cz - e.radius) / CELL) - this.gz0
          const z1 = Math.floor((e.cz + e.radius) / CELL) - this.gz0
          for (let x = x0; x <= x1; x++) {
            for (let z = z0; z <= z1; z++) fn(x * this.gh + z, e)
          }
        }
      }
      const start = new Int32Array(this.gw * this.gh + 1)
      each((c) => start[c + 1]++)
      for (let i = 0; i < this.gw * this.gh; i++) start[i + 1] += start[i]
      const items = new Int32Array(start[this.gw * this.gh])
      const fill = start.slice(0, this.gw * this.gh)
      each((c, e) => {
        items[fill[c]++] = e.id
      })
      this.start = start
      this.items = items
    }
    sharedEdgeGrids.set(net, this)
  }

  addEdges(edges: Edge[]): void {
    let changed = false
    for (const e of edges) {
      if (this.overlayIds.has(e.id)) continue
      this.overlayIds.add(e.id)
      changed = true
      const x0 = Math.floor((e.cx - e.radius) / CELL)
      const x1 = Math.floor((e.cx + e.radius) / CELL)
      const z0 = Math.floor((e.cz - e.radius) / CELL)
      const z1 = Math.floor((e.cz + e.radius) / CELL)
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const k = (x + 32768) * 65536 + (z + 32768)
          const list = this.overlay.get(k)
          if (list) list.push(e.id)
          else this.overlay.set(k, [e.id])
        }
      }
    }
    if (changed) this.version++
  }

  evictEdges(ids: ReadonlySet<number>): void {
    if (!ids.size) return
    let changed = false
    for (const id of ids) if (this.overlayIds.delete(id)) changed = true
    if (!changed) return
    for (const [k, list] of this.overlay) {
      const kept = list.filter((id) => !ids.has(id))
      if (kept.length !== list.length) {
        if (kept.length) this.overlay.set(k, kept)
        else this.overlay.delete(k)
      }
    }
    this.version++
  }

  /** 中心 (x, z)・半径 r の範囲にある道路（重複なし） */
  query(x: number, z: number, r: number): Edge[] {
    this.frame++
    const out: Edge[] = []
    const x0 = Math.floor((x - r) / CELL) - this.gx0, x1 = Math.floor((x + r) / CELL) - this.gx0
    const z0 = Math.floor((z - r) / CELL) - this.gz0, z1 = Math.floor((z + r) / CELL) - this.gz0
    for (let cx = Math.max(0, x0); cx <= Math.min(this.gw - 1, x1); cx++) {
      for (let cz = Math.max(0, z0); cz <= Math.min(this.gh - 1, z1); cz++) {
        const cell = cx * this.gh + cz
        for (let k = this.start[cell]; k < this.start[cell + 1]; k++) {
          // items は全域ID（部分構築では edges の添字と一致しない）
          const e = this.net.edgeById(this.items[k])
          if (!e || this.stamp[e.id] === this.frame) continue
          this.stamp[e.id] = this.frame
          out.push(e)
        }
        const over = this.overlay.get((cx + this.gx0 + 32768) * 65536 + (cz + this.gz0 + 32768))
        if (over) {
          for (const id of over) {
            const e = this.net.edgeById(id)
            if (!e || this.stamp[e.id] === this.frame) continue
            this.stamp[e.id] = this.frame
            out.push(e)
          }
        }
      }
    }
    // 土台の格子範囲外（初期中心から遠いジャンプ先等）は上書き索引だけでも拾う
    if (x0 < 0 || z0 < 0 || x1 >= this.gw || z1 >= this.gh) {
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          if (cx >= 0 && cz >= 0 && cx < this.gw && cz < this.gh) continue
          const over = this.overlay.get((cx + this.gx0 + 32768) * 65536 + (cz + this.gz0 + 32768))
          if (!over) continue
          for (const id of over) {
            const e = this.net.edgeById(id)
            if (!e || this.stamp[e.id] === this.frame) continue
            this.stamp[e.id] = this.frame
            out.push(e)
          }
        }
      }
    }
    return out
  }
}
