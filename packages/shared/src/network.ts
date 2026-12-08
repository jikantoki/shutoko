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
  /** 交通シミュレーションの対象か（一方通行の高速道路・ランプ） */
  readonly sim: boolean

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

export class RoadNetwork {
  readonly edges: Edge[]
  readonly points: PointData[]
  readonly simEdges: Edge[]

  constructor(data: NetworkData) {
    this.edges = data.edges.map((e) => new Edge(e))
    this.points = data.points
    for (const e of this.edges) {
      for (const n of e.next) this.edges[n].prev.push(e.id)
    }
    this.simEdges = this.edges.filter((e) => e.sim)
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

  /** 車線 lanePos（0=左端、小数もOK）の中心の横オフセット */
  static laneOffset(edge: Edge, lanePos: number): number {
    const lanes = edge.oneway ? edge.lanes : Math.max(1, Math.round(edge.lanes / 2))
    return (lanePos - (lanes - 1) / 2) * LANE_WIDTH
  }
}
