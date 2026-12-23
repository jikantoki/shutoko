/**
 * 地上の道路・トンネル・掘割・ランプが狭い所に何本も並ぶ場所の、すき間と高さの判定。
 *
 * 昭和通りのアンダーパスのように、本線のトンネルの出入口のすぐ脇を側道が通る所では、
 * 道路ごとに歩道・法面・天井を作ると隣の道路の車道に重なる。ここでは次を調べて、
 * RoadBuilder が「置ける幅だけ作る」「置けない所では作らない」を決められるようにする。
 *
 *   tunnel(e)        … トンネルの天井の高さと、天井を作らない区間（出入口の開いた掘割）
 *   surfaceY(x, z)   … その場所の地表の高さ（地形と、上を通る地上の道路の高い方）
 *   beside(e, side)  … 車道の端から隣の車道（または開いた掘割）までの距離
 */
import type { Edge, RoadNetwork } from '@shutoko/shared'
import type { RoadOccupancy } from './RoadLayout.ts'

/** トンネルの天井の高さ（路面から） */
export const TUNNEL_H = 5.5
/** 地面との間にこれだけ高さが取れる所から天井を作る。浅い所は空の見える掘割にする */
const OPEN_BELOW = 4
/** 出入口からこの長さまで（m）を掘割にする。高さの推定が浅すぎる長いトンネルの屋根がなくならないように */
const OPEN_MAX = 110
/** 掘割の先もまだ浅い所の天井の高さ。地面の上に少し出る屋根になる */
const LOW_CEIL = 4.2
/** これより浅い所には屋根も付けない（地上に箱が立ってしまう） */
const ROOF_MIN = 1.5
/** 上を横切る道路の下をくぐる所で、天井を作る最低の高さ。これより低いと開口にする */
const MIN_CEIL = 2.3
/** 天井と地面の間に残す厚み */
const COVER = 0.2
const STEP = 4

export interface TunnelProfile {
  /** 区切りの位置（始点からの距離） */
  s: Float32Array
  /** 天井の高さ（路面から） */
  ceil: Float32Array
  /** 天井を作らない区切りか */
  open: Uint8Array
}

export interface Beside {
  /** 車道の端から隣の車道・掘割までの距離（なければ Infinity） */
  d: number
  /** 隣が同じ高さの、壁のない道路か（間に縁石の島を作り、半分ずつ受け持つ） */
  level: boolean
}

export class Underpass {
  private profiles = new Map<number, TunnelProfile>()
  private atNode: Map<number, Edge[]> | null = null

  constructor(
    private net: RoadNetwork,
    private occupancy: RoadOccupancy,
    private groundY: (x: number, z: number) => number,
  ) {}

  addEdges(edges: Edge[]): void {
    if (!edges.length) return
    // トンネル端ノード索引は必要になったら常駐分から作り直す。詳細追加で
    // 出入口判定が変わるため、近傍プロファイルも捨てる
    this.atNode = null
    for (const id of [...this.profiles.keys()]) {
      const e = this.net.edgeById(id)
      if (!e || edges.some((a) => Math.hypot(e.cx - a.cx, e.cz - a.cz) <= e.radius + a.radius + 160)) {
        this.profiles.delete(id)
      }
    }
  }

  evictEdges(ids: ReadonlySet<number>): void {
    if (!ids.size) return
    this.atNode = null
    for (const id of ids) this.profiles.delete(id)
  }

  private around(node: number): Edge[] {
    if (!this.atNode) {
      // トンネルの端のノードだけ覚える
      const m = new Map<number, Edge[]>()
      for (const e of this.net.edges) if (e.tunnel) for (const k of [e.from, e.to]) if (!m.has(k)) m.set(k, [])
      for (const e of this.net.edges) {
        m.get(e.from)?.push(e)
        if (e.to !== e.from) m.get(e.to)?.push(e)
      }
      this.atNode = m
    }
    return this.atNode.get(node) ?? []
  }

  /** トンネルにつながる一般道で、地面より 1m 以上低くなる道路か（アンダーパスの出入口の坂） */
  isApproach(e: Edge): boolean {
    if (e.tunnel || e.bridge || e.kind === 'motorway' || e.pointCount < 2) return false
    if (![e.from, e.to].some((k) => this.around(k).some((f) => f.tunnel))) return false
    for (let i = 0; i < e.pointCount; i++) if (this.groundY(e.xs[i], e.zs[i]) - e.ys[i] > 1) return true
    return false
  }

  /** 地面の下にどれだけ潜っているか（区切りごと。両端と真ん中で一番浅い所） */
  private depths(e: Edge): { s: Float32Array; d: Float32Array } {
    const n = Math.max(2, Math.ceil(e.length / STEP) + 1)
    const s = new Float32Array(n), d = new Float32Array(n)
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    for (let i = 0; i < n; i++) {
      s[i] = (e.length * i) / (n - 1)
      d[i] = Infinity
      for (const k of [-1, 0, 1]) {
        this.net.sample(e, s[i], (k * e.width) / 2, smp)
        d[i] = Math.min(d[i], this.groundY(smp.x, smp.z) - smp.y)
      }
    }
    return { s, d }
  }

  /** トンネルの node 側の端が、浅いまま外の道路へ出ているか（短いトンネルが続くときは先まで見る） */
  private opensAt(e: Edge, node: number, hops = 0): boolean {
    const list = this.around(node)
    if (list.some((f) => !f.tunnel)) return true
    if (hops >= 4) return false
    return list.some((f) => {
      if (f === e) return false
      if (this.depths(f).d.some((v) => v - COVER >= OPEN_BELOW)) return false
      return this.opensAt(f, f.from === node ? f.to : f.from, hops + 1)
    })
  }

  /** ひと続きのトンネルの、一番深い所の深さ */
  private deepest(e: Edge): number {
    const seen = new Set<Edge>([e])
    const queue = [e]
    let max = -Infinity
    while (queue.length && seen.size < 12) {
      const f = queue.pop()!
      max = Math.max(max, ...this.depths(f).d)
      for (const k of [f.from, f.to]) for (const g of this.around(k)) if (g.tunnel && !seen.has(g)) {
        seen.add(g)
        queue.push(g)
      }
    }
    return max
  }

  tunnel(e: Edge): TunnelProfile {
    const hit = this.profiles.get(e.id)
    if (hit) return hit
    const { s, d } = this.depths(e)
    const n = s.length
    const ceil = new Float32Array(n).fill(TUNNEL_H)
    const open = new Uint8Array(n)
    const over = new Float32Array(n).fill(Infinity)
    /** 上を横切る道路が、トンネルの真ん中まで覆っているか */
    const crossed = new Uint8Array(n)
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    for (let i = 0; i < n; i++) {
      for (let k = -2; k <= 2; k++) {
        this.net.sample(e, s[i], (k * e.width) / 4, smp)
        const y = this.occupancy.lowestOverhead(smp.x, smp.z, smp.y, e)
        if (y === Infinity) continue
        over[i] = Math.min(over[i], y - smp.y - 0.12)
        if (k === 0) crossed[i] = 1
      }
      ceil[i] = Math.min(TUNNEL_H, over[i])
    }
    // 出入口から続く浅い区間（OPEN_MAX まで）は、天井を作らず掘割にする（地面の上に箱や法面が出ないように）。
    // 地面の下にほとんど潜っていない「トンネル」（地上の覆い）と、途中だけ浅い所は箱のまま
    if (this.deepest(e) >= 2.5) {
      const shallow = (i: number) => d[i] - COVER < OPEN_BELOW
      const run = (from: number, dir: number) => {
        for (let i = from; i >= 0 && i < n && shallow(i) && Math.abs(s[i] - s[from]) <= OPEN_MAX; i += dir) {
          if (!crossed[i]) open[i] = 1
        }
      }
      // 端がほとんど地上まで上がっていれば、先の道路がトンネル扱いのままでも出入口とみなす
      if (shallow(0) && (d[0] < 2 || this.opensAt(e, e.from))) run(0, 1)
      if (shallow(n - 1) && (d[n - 1] < 2 || this.opensAt(e, e.to))) run(n - 1, -1)
      for (let i = 0; i < n; i++) {
        if (!shallow(i)) ceil[i] = Math.min(ceil[i], d[i] - COVER)
        else if (crossed[i]) continue
        else if (d[i] < ROOF_MIN) open[i] = 1
        // 脇の道路が端に少しかぶるだけなら、天井は下げない
        else ceil[i] = LOW_CEIL
      }
    }
    for (let i = 0; i < n; i++) if (ceil[i] < MIN_CEIL) open[i] = 1
    // 開口にはさまれた短い天井の切れ端は、上を横切る道路の下でなければ作らない
    for (let i = 0; i < n; ) {
      if (open[i]) {
        i++
        continue
      }
      let j = i
      let road = false
      for (; j < n && !open[j]; j++) if (crossed[j]) road = true
      if (i > 0 && j < n && !road && s[j] - s[i] < 12) open.fill(1, i, j)
      i = j
    }
    // 天井の高さは前後でなめらかに
    for (let i = 1; i < n; i++) if (!open[i] && !open[i - 1]) ceil[i] = Math.min(ceil[i], ceil[i - 1] + 0.3 * (s[i] - s[i - 1]))
    for (let i = n - 2; i >= 0; i--) if (!open[i] && !open[i + 1]) ceil[i] = Math.min(ceil[i], ceil[i + 1] + 0.3 * (s[i + 1] - s[i]))
    const p = { s, ceil, open }
    this.profiles.set(e.id, p)
    return p
  }

  private slot(p: TunnelProfile, e: Edge, s: number): number {
    return Math.max(0, Math.min(p.s.length - 1, Math.round((s / e.length) * (p.s.length - 1))))
  }

  /** トンネルの距離 s の所が、天井のない掘割か */
  openAt(e: Edge, s: number): boolean {
    const p = this.tunnel(e)
    return p.open[this.slot(p, e, s)] === 1
  }

  /** トンネルの距離 s での天井の高さ（路面から） */
  private ceilAt(e: Edge, s: number): number {
    const p = this.tunnel(e)
    return p.ceil[this.slot(p, e, s)]
  }

  /** 高さ y の点が通っているトンネルの天井の高さ（路面から。トンネルの外・掘割は null） */
  ceilingOver(x: number, z: number, y: number): number | null {
    let c: number | null = null
    this.occupancy.each(x, z, 0, (f, s, fy) => {
      if (f.tunnel && Math.abs(fy - y) < 0.6 && !this.openAt(f, s)) c = Math.min(c ?? Infinity, this.ceilAt(f, s))
    })
    return c
  }

  /** 路面の高さ y の道路から見た、(x, z) の地表の高さ（すぐ脇を通る地上の道路があればその路面） */
  surfaceY(x: number, z: number, y: number, self: Edge): number {
    let top = this.groundY(x, z)
    this.occupancy.each(x, z, 0.4, (f, _s, fy) => {
      if (f !== self && !f.tunnel && !f.bridge && f.kind !== 'motorway' && fy > y + 0.3 && fy < y + 8) top = Math.max(top, fy)
    })
    return top
  }

  /** 点 (x, z) に、高さ y の歩道・縁石を置くとふさいでしまう車道（なければ null） */
  private carriageway(x: number, z: number, y: number, self: Edge): { level: boolean } | null {
    let hit: { level: boolean } | null = null
    this.occupancy.each(x, z, 0, (f, s, fy) => {
      if (f === self || f.kind === 'service') return
      const dy = fy - y
      if (f.tunnel) {
        // 天井のあるトンネルの上には置ける。開いた所は掘割、天井が地上に出ている所は箱の中
        if (dy > 1 || dy < -TUNNEL_H - 1 || (!this.openAt(f, s) && dy < -this.ceilAt(f, s))) return
        hit = { level: false }
      } else if (dy > -6 && dy < 3.2) {
        const level = Math.abs(dy) < 0.35 && f.kind !== 'motorway' && !f.bridge
        if (!hit || !level) hit = { level }
      }
    })
    return hit
  }

  /** 点 (x, z) が、自分以外の車道・開いた掘割の中か */
  blocked(x: number, z: number, y: number, self: Edge): boolean {
    return this.carriageway(x, z, y, self) !== null
  }

  /** 道路 e の距離 s で、side 側の車道の端から隣の車道・掘割までの距離（max まで探す） */
  beside(e: Edge, side: number, s: number, max: number, out: Beside): Beside {
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    out.d = Infinity
    out.level = false
    for (let d = 0.1; d <= max; d += 0.4) {
      this.net.sample(e, s, side * (e.width / 2 + d), smp)
      const c = this.carriageway(smp.x, smp.z, smp.y, e)
      if (!c) continue
      out.d = Math.max(0, d - 0.2)
      out.level = c.level
      break
    }
    return out
  }
}
