/**
 * 道路ネットワーク。
 *
 * - 「エッジ」= 交差点やJCTの間をつなぐ1本の道路（一方通行なら進行方向の向き）
 * - 形は折れ線（点の並び）で持ち、各点に高さ（y）がある
 * - 車線0 が一番左の車線（日本は左側通行）
 *
 * network.json は tools/road/build-network.ts が OSM から作る。
 */

/**
 * 道路の種類
 *   motorway 首都高・高速道路 / trunk 主要国道 / primary 国道・主要都道 / secondary 都道
 *   tertiary 区道などの幹線 / residential 区道・生活道路 / service 施設内・ビルの間の道
 */
export type RoadKind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'

/** network.json に入っている1本分のデータ */
export interface EdgeData {
  id: number
  /** 始点・終点のノード番号（OSMのノードID） */
  from: number
  to: number
  /** 折れ線の座標 [x0, y0, z0, x1, y1, z1, ...]（メートル） */
  pts: number[]
  /** 車線数（一方通行なら進行方向の車線数、対面通行なら合計） */
  lanes: number
  /** 道路の幅（路肩込み、m） */
  width: number
  /** 制限速度（km/h） */
  limit: number
  kind: RoadKind
  /** ランプ・JCTの渡り線 */
  link: boolean
  oneway: boolean
  bridge: boolean
  tunnel: boolean
  name?: string
  ref?: string
  /** 行き先（OSM の destination。案内標識に使う） */
  dest?: string
  /** この先に進めるエッジ（一方通行の高速道路のみ） */
  next: number[]
}

export interface PointData {
  kind: 'traffic_signals' | 'stop' | 'motorway_junction'
  x: number
  z: number
  name?: string
}

export interface NetworkData {
  version: 1
  origin: { lat: number; lon: number }
  edges: EdgeData[]
  points: PointData[]
}

/** 1車線の幅（m） */
export const LANE_WIDTH = 3.5

export class Edge {
  readonly id: number
  readonly from: number
  readonly to: number
  readonly lanes: number
  readonly width: number
  readonly limit: number
  readonly kind: RoadKind
  readonly link: boolean
  readonly oneway: boolean
  readonly bridge: boolean
  readonly tunnel: boolean
  readonly name: string
  readonly ref: string
  /** 行き先（案内標識用。なければ空） */
  readonly dest: string
  readonly next: number[]
  /** 前から入ってくるエッジ（シミュレーション用） */
  readonly prev: number[] = []
  /** 折れ線の点 */
  readonly xs: Float32Array
  readonly ys: Float32Array
  readonly zs: Float32Array
  /** 始点からの距離（各点） */
  readonly cum: Float32Array
  readonly length: number
  /** 外接円（ざっくりした範囲判定用） */
  readonly cx: number
  readonly cz: number
  readonly radius: number
  /** 交通シミュレーションの対象か（一方通行の高速道路・ランプ、MOB が走る一般道） */
  sim: boolean
  /** 対面通行の道路を逆向きにたどるための「逆向きのエッジ」なら、元のエッジの番号（それ以外は -1） */
  reverseOf = -1
  /** 対面通行の道路なら、逆向きのエッジの番号（それ以外は -1） */
  reverseId = -1
  /** 終点の信号（-1 = なし、0 / 1 = どちらの向きの青に従うか） */
  signal = -1
  /** 信号の周期のずれ（秒） */
  signalOffset = 0
  /** 終点で一時停止 */
  stopSign = false

  constructor(d: EdgeData) {
    this.id = d.id
    this.from = d.from
    this.to = d.to
    this.lanes = Math.max(1, d.lanes)
    this.width = d.width
    this.limit = d.limit
    this.kind = d.kind
    this.link = d.link
    this.oneway = d.oneway
    this.bridge = d.bridge
    this.tunnel = d.tunnel
    this.name = d.name ?? ''
    this.ref = d.ref ?? ''
    this.dest = d.dest ?? ''
    this.next = d.next
    const n = d.pts.length / 3
    this.xs = new Float32Array(n)
    this.ys = new Float32Array(n)
    this.zs = new Float32Array(n)
    this.cum = new Float32Array(n)
    let len = 0
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      const x = d.pts[i * 3], y = d.pts[i * 3 + 1], z = d.pts[i * 3 + 2]
      this.xs[i] = x
      this.ys[i] = y
      this.zs[i] = z
      if (i > 0) len += Math.hypot(x - this.xs[i - 1], z - this.zs[i - 1])
      this.cum[i] = len
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    this.length = Math.max(len, 0.01)
    this.cx = (minX + maxX) / 2
    this.cz = (minZ + maxZ) / 2
    this.radius = Math.hypot(maxX - minX, maxZ - minZ) / 2
    this.sim = this.oneway && this.kind === 'motorway'
  }

  /** この向きに走れる車線の数（対面通行は片側の車線数） */
  get simLanes(): number {
    return this.oneway ? this.lanes : Math.max(1, Math.round(this.lanes / 2))
  }

  get pointCount(): number {
    return this.xs.length
  }

  /** 距離 s が何番目の区間にあるか（二分探索） */
  segmentAt(s: number): number {
    const cum = this.cum
    let lo = 0, hi = cum.length - 2
    if (s <= 0) return 0
    if (s >= cum[hi + 1]) return hi
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cum[mid] <= s) lo = mid
      else hi = mid - 1
    }
    return lo
  }
}

/** sample() の結果を入れる入れ物（毎フレームの new を避けるため使い回す） */
export interface Sample {
  x: number
  y: number
  z: number
  /** 進行方向（単位ベクトル） */
  dx: number
  dz: number
  /** 勾配（上りがプラス） */
  grade: number
}

export function createSample(): Sample {
  return { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
}

/** 一般道の MOB が走る道路の種類（生活道路・施設内の道は走らない） */
const GROUND_SIM_KINDS: RoadKind[] = ['trunk', 'primary', 'secondary', 'tertiary']

/** 信号の周期（秒）。前半が向き 0 の青、後半が向き 1 の青 */
export const SIGNAL_CYCLE = 64
const GREEN = 26
const YELLOW = 3

/** 信号の色（0 = 青、1 = 黄、2 = 赤） */
export function signalState(edge: Edge, time: number): 0 | 1 | 2 {
  if (edge.signal < 0) return 0
  const t = (((time + edge.signalOffset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
  const local = edge.signal === 0 ? t : (t + SIGNAL_CYCLE / 2) % SIGNAL_CYCLE
  if (local < GREEN) return 0
  if (local < GREEN + YELLOW) return 1
  return 2
}

export class RoadNetwork {
  /** 道路（network.json のまま） */
  readonly edges: Edge[]
  /** edges ＋ 対面通行の道路の逆向き（MOB 用。番号は edges の続き） */
  readonly allEdges: Edge[]
  readonly points: PointData[]
  /** 首都高の MOB が走るエッジ */
  readonly simEdges: Edge[]
  /** 一般道の MOB が走るエッジ（向きごと） */
  readonly groundEdges: Edge[]

  constructor(data: NetworkData) {
    this.edges = data.edges.map((e) => new Edge(e))
    this.points = data.points
    for (const e of this.edges) {
      for (const n of e.next) this.edges[n].prev.push(e.id)
    }
    this.simEdges = this.edges.filter((e) => e.sim)
    this.allEdges = [...this.edges]
    this.groundEdges = this.buildGround(data)
  }

  /**
   * 一般道の MOB 用に、向きのあるエッジのつながりを作る。
   * 対面通行の道路は、逆向きのエッジを作って両方向に走れるようにする（日本は左側通行）。
   * 交差点の信号・一時停止も、ここでエッジの終点に割り当てる。
   */
  private buildGround(data: NetworkData): Edge[] {
    const out: Edge[] = []
    for (const e of this.edges) {
      if (!GROUND_SIM_KINDS.includes(e.kind) || e.length < 1) continue
      e.sim = true
      out.push(e)
      if (e.oneway) continue
      const d = data.edges[e.id]
      const pts: number[] = []
      for (let i = d.pts.length - 3; i >= 0; i -= 3) pts.push(d.pts[i], d.pts[i + 1], d.pts[i + 2])
      const r = new Edge({ ...d, id: this.allEdges.length, from: d.to, to: d.from, pts, next: [] })
      r.reverseOf = e.id
      r.sim = true
      e.reverseId = r.id
      this.allEdges.push(r)
      out.push(r)
    }
    // ノードごとに、そこから出ていくエッジ
    const fromNode = new Map<number, Edge[]>()
    for (const e of out) {
      let l = fromNode.get(e.from)
      if (!l) fromNode.set(e.from, (l = []))
      l.push(e)
    }
    for (const e of out) {
      const cands = fromNode.get(e.to) ?? []
      // Uターンは、ほかに行き先がないときだけ
      const noU = cands.filter((c) => c.to !== e.from || c.from !== e.to)
      for (const c of noU.length ? noU : cands) {
        if (c === e) continue
        e.next.push(c.id)
        c.prev.push(e.id)
      }
    }
    // ---- 信号・一時停止をエッジの終点に割り当てる ----
    const CELL = 20
    const grid = new Map<number, PointData[]>()
    const key = (x: number, z: number) => (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
    for (const p of this.points) {
      if (p.kind !== 'traffic_signals' && p.kind !== 'stop') continue
      const k = key(p.x, p.z)
      let l = grid.get(k)
      if (!l) grid.set(k, (l = []))
      l.push(p)
    }
    const near = (x: number, z: number, kind: string, r: number): boolean => {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const p of grid.get(key(x + dx * CELL, z + dz * CELL)) ?? []) {
            if (p.kind === kind && Math.hypot(p.x - x, p.z - z) < r) return true
          }
        }
      }
      return false
    }
    // 交差点（ノード）ごとに、入ってくるエッジの向きで 0 / 1 に分ける
    const intoNode = new Map<number, Edge[]>()
    for (const e of out) {
      let l = intoNode.get(e.to)
      if (!l) intoNode.set(e.to, (l = []))
      l.push(e)
    }
    for (const [node, list] of intoNode) {
      const last = list[0]
      const n = last.pointCount - 1
      const x = last.xs[n], z = last.zs[n]
      const signal = near(x, z, 'traffic_signals', 14)
      const stop = !signal && near(x, z, 'stop', 12)
      if (!signal && !stop) continue
      // 一番車線の多い道路の向きを基準にする
      const ref = list.reduce((a, b) => (b.lanes > a.lanes ? b : a))
      const angle = (e: Edge) => {
        const m = e.pointCount - 1
        return Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      }
      const ra = angle(ref)
      const offset = ((Math.imul(node | 0, 2654435761) >>> 0) % 1000) / 1000 * SIGNAL_CYCLE
      for (const e of list) {
        if (signal) {
          e.signal = Math.abs(Math.cos(angle(e) - ra)) > 0.7 ? 0 : 1
          e.signalOffset = offset
        } else if (e.kind !== ref.kind || e.lanes < ref.lanes || list.length <= 2) {
          // 一時停止は、細い方の道路だけ（太い道路が優先）
          e.stopSign = e !== ref
        }
      }
    }
    return out
  }

  /**
   * エッジ上の距離 s、中心線からの横方向オフセット lateral（右がプラス）の位置を求める。
   */
  sample(edge: Edge, s: number, lateral: number, out: Sample): Sample {
    const i = edge.segmentAt(s)
    const x0 = edge.xs[i], z0 = edge.zs[i], y0 = edge.ys[i]
    const x1 = edge.xs[i + 1], z1 = edge.zs[i + 1], y1 = edge.ys[i + 1]
    const segLen = Math.max(edge.cum[i + 1] - edge.cum[i], 1e-4)
    const t = Math.min(Math.max((s - edge.cum[i]) / segLen, 0), 1)
    const dx = (x1 - x0) / segLen
    const dz = (z1 - z0) / segLen
    // 右方向 = (-dz, dx)
    out.x = x0 + (x1 - x0) * t - dz * lateral
    out.z = z0 + (z1 - z0) * t + dx * lateral
    out.y = y0 + (y1 - y0) * t
    out.dx = dx
    out.dz = dz
    out.grade = (y1 - y0) / segLen
    return out
  }

  /** 横オフセット → 車線の番号（小数。laneOffset の逆） */
  static lanePosOf(edge: Edge, lateral: number): number {
    if (edge.oneway) return lateral / LANE_WIDTH + (edge.lanes - 1) / 2
    const per = edge.simLanes
    const w = Math.min(LANE_WIDTH, edge.width / (per * 2 + 0.6))
    return (lateral + per * w) / w - 0.5
  }

  /**
   * 車線 lanePos（0=左端、小数もOK）の中心の横オフセット。
   * 対面通行の道路は、進む向きの左半分に車線がある（日本は左側通行）
   */
  static laneOffset(edge: Edge, lanePos: number): number {
    if (edge.oneway) return (lanePos - (edge.lanes - 1) / 2) * LANE_WIDTH
    const per = edge.simLanes
    const w = Math.min(LANE_WIDTH, edge.width / (per * 2 + 0.6))
    return -per * w + (lanePos + 0.5) * w
  }
}
