/**
 * 一般道の交差点（道路どうしがぶつかる所・信号のある所）の形。
 *
 * OSM の道路は中心線しかないので、幅を付けて描くと交差点では道路の帯がぶつかり合い、
 * 相手の車線の上に歩道や白線や電柱が出てしまう。ここでは交差点ごとに次を決める。
 *
 *   交差点の床（ring）… 交差点に入ってくる道路（腕）の「口」の車道の角を結んだ凸多角形。白線のない舗装で描く
 *   腕の口（mouth）     … 交差点の中心から、その腕の歩道が他の道路の車道にかからなくなるまでの距離。
 *                         道路の帯（歩道・白線つき）はここから先だけを描く（trimStart / trimEnd）
 *   横断歩道・停止線    … 口のすぐ外に横断歩道、その手前に停止線（入ってくる側の車線だけ）
 *   歩道の角（corners） … 隣り合う腕の歩道の端どうしをつなぐコンクリート
 *
 * 点に集まる道路（腕）を、細い角度（40°未満）で並ぶものどうしの「束」にまとめる。束になるのは
 *   取付道路（左折専用レーンなどの link）・対面通行の道路から細い角度で分かれる一方通行・
 *   向きが逆の一方通行どうし（上下線が分かれ始める所）。束の数が3つ以上の点を交差点とし、
 *   2つ以下で束に2本以上入っている点は「合流・分岐」として、床と横断歩道を作らず、分かれていく道路の根元の
 *   すき間を舗装で埋めるだけにする。
 * 道路でつながった交差点どうしが 20m 以内ならまとめて1つの交差点にする（どの2点も 20m 以内。取付道路ではつながない）。
 * 信号だけがある点（道路が2本）は、20m 以内の交差点の信号とみなす。近くに交差点がなければ、
 * 道路の途中の横断歩道（押しボタン信号など）として横断歩道と停止線だけを描く。
 *
 * 横断歩道と停止線の決まり（実際の道路に合わせる）:
 *   信号あり … 横断歩道は取付道路・細すぎる角（隣の道路と 30° 未満の格下の道路）・15m 未満のつなぎ以外のすべての入口。
 *               停止線は入ってくる側の車線（取付道路・短いつなぎを除く）
 *   信号なし … 横断歩道は引かない。停止線は一時停止のある入口と、格下の道路（種類・車線数・制限速度で比べる）の入口だけ
 *
 * MOB の停止位置（停止線）もここで決めるので、サーバーとクライアントの両方で同じ結果になる。
 */
import { MEDIAN_GAP_MAX, isDividedPair, type Edge, type RoadKind, type RoadNetwork } from './network.ts'

/** 交差点どうしをまとめる距離（m） */
export const JUNCTION_MERGE = 20
/** 交差点のない所の停止線（交差点の手前 m。今までの値） */
export const DEFAULT_STOP_LINE = 4

/** 歩道の幅（m。0 = 歩道なし）。路面の絵と同じ */
export function sidewalkWidth(e: Edge): number {
  if (e.kind === 'motorway' || e.kind === 'service' || e.bridge || e.tunnel) return 0
  switch (e.kind) {
    case 'trunk': return 2.4
    case 'primary': return 2.2
    case 'secondary': return 1.9
    case 'tertiary': return 1.4
    case 'residential': return e.width >= 7 ? 0.8 : 0
    default: return 0
  }
}

/** 交差点に入ってくる1本の道路（腕） */
export interface JunctionArm {
  edge: Edge
  /** 交差点がエッジの始点側か */
  atStart: boolean
  /** 車道の半幅 */
  hw: number
  /** 歩道の幅 */
  walk: number
  /** 交差点の床の端（口）までの距離。エッジの端から */
  mouth: number
  /** 横断歩道の範囲（エッジの端から）。描かないときは cw0 = cw1 */
  cw0: number
  cw1: number
  /** 停止線の中心（エッジの端から）。描かないときは NaN */
  stop: number
  /** 停止線の横の範囲（エッジの向きの右がプラス） */
  stopLat0: number
  stopLat1: number
}

export interface Junction {
  x: number
  y: number
  z: number
  /** 交差点の床（x, y, z の並び。反時計回りとは限らない凸多角形） */
  ring: number[]
  arms: JunctionArm[]
  /** 歩道の角のコンクリート（4点 = x, y, z ×4 ずつ） */
  corners: number[]
  /** 信号のある交差点か */
  signal: boolean
  /** 道路の途中の横断歩道（信号だけ。床を描かず、道路も切らない） */
  midblock: boolean
}

export interface JunctionData {
  junctions: Junction[]
  /** エッジ（net.edges の番号）の始点側・終点側で、道路の帯を描かない長さ */
  trimStart: Float32Array
  trimEnd: Float32Array
  /** エッジ（net.allEdges の番号。逆向きも含む）の終点の停止線までの距離 */
  stopEnd: Float32Array
  /** 点が交差点の床（と横断歩道）の中か（pad だけ広げて判定） */
  contains(x: number, z: number, pad?: number): boolean
  /**
   * 点が交差点の床の中か（横断歩道と、道路途中の横断歩道は含まない。pad だけ広げて判定）。
   * 自転車 MOB の当たり判定を交差点内だけ有効にするのに使う
   */
  containsJunction(x: number, z: number, pad?: number): boolean
  /**
   * 点が交差点の床の中か（高さも見る。床の高さの範囲 ±1.5m 以内だけ）。
   * プレイヤーの壁の当たり判定を交差点内だけ無効にするのに使う。
   * 平面だけで見ると、地上の交差点の上を通る高架・首都高の上でも
   * 壁判定が消えてしまうため、高さで区別する
   */
  containsJunctionAt(x: number, z: number, y: number, pad?: number): boolean
  /**
   * 上下線が分かれた道路の、中央分離帯の側（net.edges の番号ごと。1 = エッジの向きの左、2 = 右、3 = 両方）。
   * その側には歩道・縁石・街路樹・電柱などを置かない
   */
  median: Uint8Array
}

/** 中央分離帯の側か（side: -1 = エッジの向きの左、1 = 右） */
export function isMedianSide(d: JunctionData, e: Edge, side: number): boolean {
  const m = d.median[e.id] ?? 0
  return side < 0 ? (m & 1) !== 0 : (m & 2) !== 0
}

const RANK: Record<RoadKind, number> = {
  motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, residential: 1, service: 0,
}
/** 道路の格（種類 → 車線数 → 制限速度） */
const priority = (e: Edge) => RANK[e.kind] * 1000 + Math.min(e.lanes, 9) * 100 + Math.min(e.limit, 99)
const eligible = (e: Edge) => e.kind !== 'motorway' && !e.tunnel && !e.bridge && e.pointCount >= 2 && e.from !== e.to

/** エッジの端から t の所（点・高さ・エッジの向き） */
function pointAt(e: Edge, atStart: boolean, t: number) {
  const s = Math.max(0, Math.min(e.length, atStart ? t : e.length - t))
  const n = e.pointCount
  let i = 0
  // 二分探索で区間を探す
  let lo = 0, hi = n - 1
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1
    if (e.cum[m] <= s) lo = m
    else hi = m
  }
  i = lo
  const segLen = e.cum[i + 1] - e.cum[i] || 1
  const u = Math.max(0, Math.min(1, (s - e.cum[i]) / segLen))
  const dx = (e.xs[i + 1] - e.xs[i]) / segLen
  const dz = (e.zs[i + 1] - e.zs[i]) / segLen
  const l = Math.hypot(dx, dz) || 1
  return {
    x: e.xs[i] + (e.xs[i + 1] - e.xs[i]) * u,
    y: e.ys[i] + (e.ys[i + 1] - e.ys[i]) * u,
    z: e.zs[i] + (e.zs[i + 1] - e.zs[i]) * u,
    dx: dx / l,
    dz: dz / l,
  }
}

/** エッジの端から t、横 lat（エッジの向きの右がプラス）の点 */
function offsetAt(e: Edge, atStart: boolean, t: number, lat: number) {
  const p = pointAt(e, atStart, t)
  return { x: p.x - p.dz * lat, y: p.y, z: p.z + p.dx * lat }
}

/** 線分への距離 */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0
  return Math.hypot(px - ax - vx * t, pz - az - vz * t)
}

/** 2次元の凸包（x, z）。点は元の配列の番号で返す */
function convexHull(pts: { x: number; z: number }[]): number[] {
  const idx = pts.map((_, i) => i).sort((a, b) => pts[a].x - pts[b].x || pts[a].z - pts[b].z)
  if (idx.length < 3) return idx
  const cross = (o: number, a: number, b: number) =>
    (pts[a].x - pts[o].x) * (pts[b].z - pts[o].z) - (pts[a].z - pts[o].z) * (pts[b].x - pts[o].x)
  const lower: number[] = []
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop()
    lower.push(i)
  }
  const upper: number[] = []
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop()
    upper.push(i)
  }
  upper.pop()
  lower.pop()
  return lower.concat(upper)
}

const cache = new WeakMap<RoadNetwork, JunctionData>()

/** 交差点の形（道路網ごとに1回だけ計算する） */
export function junctionsOf(net: RoadNetwork): JunctionData {
  let d = cache.get(net)
  if (!d) cache.set(net, (d = computeJunctions(net)))
  return d
}

const stopCache = new WeakMap<RoadNetwork, Float32Array>()

/**
 * エッジ終点の停止線までの距離（junctionsOf(net).stopEnd と同じ値）だけがほしいとき用。
 * 交差点の形（床・腕・角・当たり判定の索引）は描画にしか使わず、23区全域では数百MBになるため、
 * 交通シミュレーション（サーバー・オフラインの Worker）では停止線の配列だけを残して残りは捨てる。
 * 既に junctionsOf で計算済みならそれを使う
 */
export function stopLinesOf(net: RoadNetwork): Float32Array {
  const d = cache.get(net)
  if (d) return d.stopEnd
  let s = stopCache.get(net)
  if (!s) stopCache.set(net, (s = computeJunctions(net).stopEnd))
  return s
}

function computeJunctions(net: RoadNetwork): JunctionData {
  const edges = net.edges
  // ---- 点ごとの腕 ----
  interface Node {
    id: number
    x: number
    y: number
    z: number
    arms: { edge: Edge; atStart: boolean }[]
    nonService: number
    rank: number
    signal: boolean
    /** 交差点 / 合流・分岐 / どちらでもない */
    type: 'junction' | 'fork' | 'none'
    /** 腕ごとの外向きの向き */
    dirs: { dx: number; dz: number }[]
    /** 束のほかの腕（主）の番号。束の主・束に入っていない腕は -1 */
    branchOf: number[]
  }
  const nodes = new Map<number, Node>()
  const nodeOf = (id: number, x: number, y: number, z: number) => {
    let n = nodes.get(id)
    if (!n) nodes.set(id, (n = { id, x, y, z, arms: [], nonService: 0, rank: 0, signal: false, type: 'none', dirs: [], branchOf: [] }))
    return n
  }
  for (const e of edges) {
    if (!eligible(e)) continue
    const last = e.pointCount - 1
    for (const [id, atStart, i] of [[e.from, true, 0], [e.to, false, last]] as const) {
      const n = nodeOf(id, e.xs[i], e.ys[i], e.zs[i])
      n.arms.push({ edge: e, atStart })
      if (e.kind !== 'service') n.nonService++
      n.rank = Math.max(n.rank, RANK[e.kind])
    }
  }
  for (const e of net.allEdges) {
    // 内側の信号（innerSignal）は MOB には無いが、信号のある交差点の一部なので横断歩道は従来どおり引く
    if (e.signal >= 0 || e.innerSignal) {
      const n = nodes.get(e.to)
      if (n) n.signal = true
    }
  }

  // ---- 点の種類（交差点・合流分岐） ----
  for (const n of nodes.values()) {
    n.dirs = n.arms.map((a) => {
      const p = pointAt(a.edge, a.atStart, Math.min(8, a.edge.length / 2))
      const dx = p.x - n.x, dz = p.z - n.z
      const l = Math.hypot(dx, dz) || 1
      return { dx: dx / l, dz: dz / l }
    })
    n.branchOf = n.arms.map(() => -1)
    // 優先度の高い腕から順に束の主にし、細い角度で並ぶ「束にできる」腕をまとめる
    const order = n.arms.map((_, i) => i).filter((i) => n.arms[i].edge.kind !== 'service')
      .sort((a, b) => priority(n.arms[b].edge) - priority(n.arms[a].edge))
    const primaries: number[] = []
    for (const i of order) {
      const a = n.arms[i]
      let joined = -1
      for (const pi of primaries) {
        const p = n.arms[pi]
        const cos = n.dirs[i].dx * n.dirs[pi].dx + n.dirs[i].dz * n.dirs[pi].dz
        if (cos < Math.cos((40 * Math.PI) / 180)) continue
        const inward = (x: { edge: Edge; atStart: boolean }) => !x.atStart // エッジの向きで点に入ってくる
        const ok =
          a.edge.link ||
          (a.edge.oneway && !p.edge.oneway) ||
          (a.edge.oneway && p.edge.oneway && inward(a) !== inward(p))
        if (ok) {
          joined = pi
          break
        }
      }
      if (joined >= 0) n.branchOf[i] = joined
      else primaries.push(i)
    }
    const bundled = n.branchOf.some((b) => b >= 0)
    if (primaries.length >= 3) n.type = 'junction'
    else if (bundled) n.type = 'fork'
  }

  // ---- 交差点をまとめる ----
  const isJunction = (n: Node) => n.type === 'junction'
  const jnodes = [...nodes.values()].filter(isJunction)
  // 大きい交差点から順に、道路で JUNCTION_MERGE 以内につながった交差点を集める（どの2点も JUNCTION_MERGE 以内）
  jnodes.sort((a, b) => b.rank - a.rank || b.arms.length - a.arms.length || a.id - b.id)
  const clusterOf = new Map<number, number>()
  const clusters: Node[][] = []
  for (const seed of jnodes) {
    if (clusterOf.has(seed.id)) continue
    const ci = clusters.length
    const members = [seed]
    clusterOf.set(seed.id, ci)
    // 幅優先で、まとめられる隣を広げる
    for (let k = 0; k < members.length; k++) {
      for (const arm of members[k].arms) {
        const e = arm.edge
        if (e.length > JUNCTION_MERGE || e.link) continue
        const other = nodes.get(arm.atStart ? e.to : e.from)
        if (!other || !isJunction(other) || clusterOf.has(other.id)) continue
        if (members.some((m) => Math.hypot(m.x - other.x, m.z - other.z) > JUNCTION_MERGE)) continue
        clusterOf.set(other.id, ci)
        members.push(other)
      }
    }
    clusters.push(members)
  }
  // 信号だけの点: 道路で JUNCTION_MERGE 以内につながった交差点があれば、その交差点の信号
  const clusterSignal = clusters.map((c) => c.some((n) => n.signal))
  const midblocks: Node[] = []
  for (const n of nodes.values()) {
    if (n.type !== 'none' || !n.signal || n.arms.length < 2) continue
    let attached = false
    for (const arm of n.arms) {
      if (arm.edge.length > JUNCTION_MERGE) continue
      const other = arm.atStart ? arm.edge.to : arm.edge.from
      const ci = clusterOf.get(other)
      if (ci !== undefined) {
        clusterSignal[ci] = true
        attached = true
      }
    }
    if (!attached) midblocks.push(n)
  }

  const trimStart = new Float32Array(edges.length)
  const trimEnd = new Float32Array(edges.length)
  const junctions: Junction[] = []
  const armOf = new Map<number, JunctionArm>() // edge.id * 2 + (atStart ? 0 : 1)

  // 横断歩道の長さ（道路の向きの幅）
  const crossLen = (e: Edge) => (RANK[e.kind] >= 4 ? 4 : e.width < 5 ? 2.5 : 3)
  // 停止線の横の範囲（入ってくる側の車線）。エッジの向きの右がプラス
  const stopRange = (e: Edge, atStart: boolean, hw: number): [number, number] | null => {
    // 交差点へ入る向き: 終点側ならエッジの向き、始点側なら逆向き（対面通行だけ）
    if (atStart && e.oneway) return null
    if (e.oneway) return [-hw + 0.25, hw - 0.25]
    // 左側通行: 入ってくる車の左側。エッジの向きで入るなら左（マイナス）、逆向きなら右（プラス）
    return atStart ? [0.15, hw - 0.25] : [-hw + 0.25, -0.15]
  }

  for (let ci = 0; ci < clusters.length; ci++) {
    const members = clusters[ci]
    const inCluster = new Set(members.map((m) => m.id))
    const cx = members.reduce((s, m) => s + m.x, 0) / members.length
    const cz = members.reduce((s, m) => s + m.z, 0) / members.length
    const cy = members.reduce((s, m) => s + m.y, 0) / members.length
    // 交差点の中の道路（両端が同じ交差点）と、外へ出ていく腕
    const internal = new Set<Edge>()
    const ext: { edge: Edge; atStart: boolean; node: Node; idx: number }[] = []
    for (const m of members) {
      m.arms.forEach((arm, idx) => {
        const e = arm.edge
        const otherIn = inCluster.has(arm.atStart ? e.to : e.from)
        if (otherIn) internal.add(e)
        else ext.push({ ...arm, node: m, idx })
      })
    }
    const signal = clusterSignal[ci]
    // 取付道路以外の腕で、いちばん格の高いもの（信号のない交差点で、格下の道路に停止線を引くため）
    const marked = (x: (typeof ext)[number]) => x.edge.kind !== 'service' && !x.edge.link
    const prios = ext.filter(marked).map((x) => priority(x.edge))
    if (ext.length < 2) continue
    // 当たりを調べる相手（交差点の近く 80m の区間だけ）
    const segs: { e: Edge; ax: number; az: number; bx: number; bz: number; hw: number; ux: number; uz: number }[] = []
    for (const e of [...internal, ...ext.map((a) => a.edge)]) {
      const hw = e.width / 2
      for (let i = 0; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], bx = e.xs[i + 1], bz = e.zs[i + 1]
        if (segDist(cx, cz, ax, az, bx, bz) > 80) continue
        const l = Math.hypot(bx - ax, bz - az) || 1
        segs.push({ e, ax, az, bx, bz, hw, ux: (bx - ax) / l, uz: (bz - az) / l })
      }
    }
    // (x, z) が他の道路の車道の上か。向きがほぼ同じ（並んで走る上下線の片方など）の道路は相手にしない
    const hitsOther = (self: Edge, x: number, z: number, dx: number, dz: number) => {
      for (const s of segs) {
        if (s.e === self) continue
        if (Math.abs(s.ux * dx + s.uz * dz) > 0.94) continue
        if (segDist(x, z, s.ax, s.az, s.bx, s.bz) < s.hw + 0.2) return true
      }
      return false
    }

    const arms: JunctionArm[] = []
    const hullPts: { x: number; y: number; z: number; arm: number; side: number }[] = []
    for (const a of ext) {
      const e = a.edge
      const hw = e.width / 2
      const walk = sidewalkWidth(e)
      // ---- この入口に引くもの ----
      const n = a.node
      const pb = n.branchOf[a.idx]
      // 束の中の分かれていく道路（取付道路・対面通行から分かれる一方通行）には引かない
      const slip = e.link || (pb >= 0 && !n.arms[pb].edge.oneway)
      // 次の交差点までの 15m 未満のつなぎ
      const otherNode = nodes.get(a.atStart ? e.to : e.from)
      const short = e.length < 15 && !!otherNode && otherNode.type !== 'none'
      // 隣の道路（別の束）と 30° 未満で、その道路より格下（細すぎる角）
      let sliver = false
      for (let k = 0; k < n.arms.length; k++) {
        if (k === a.idx || n.branchOf[k] === a.idx || pb === k || (pb >= 0 && n.branchOf[k] === pb)) continue
        if (n.arms[k].edge.kind === 'service') continue
        const cos = n.dirs[k].dx * n.dirs[a.idx].dx + n.dirs[k].dz * n.dirs[a.idx].dz
        if (cos > Math.cos((30 * Math.PI) / 180) && priority(n.arms[k].edge) > priority(e)) sliver = true
      }
      const ok = e.kind !== 'service' && !slip && !short
      const wantCross = ok && signal && !sliver
      // 信号なし: 一時停止のある入口か、ほかの入口より格下の道路だけ停止線
      const stopSign = a.atStart ? e.reverseId >= 0 && net.allEdges[e.reverseId].stopSign : e.stopSign
      const otherMax = Math.max(-1, ...prios.filter((_, i) => ext.filter(marked)[i] !== a))
      // 交差点の内側（中央分離帯を渡る区間など）では止まらないので、停止線も引かない
      const inner = a.atStart ? e.reverseId >= 0 && net.allEdges[e.reverseId].innerSignal : e.innerSignal
      const wantStop = ok && !inner && (signal || stopSign || priority(e) < otherMax)
      const cw = wantCross ? crossLen(e) : 0
      // 向こうの端も交差点なら、半分までしか使えない
      const otherEnd = nodes.get(a.atStart ? e.to : e.from)
      const otherJ = otherEnd && (clusterOf.has(otherEnd.id) || otherEnd.signal)
      const maxT = Math.max(0.5, Math.min(40, (otherJ ? e.length / 2 : e.length - 1) - 0.5))
      const lats = [-(hw + walk + 0.3), -hw, 0, hw, hw + walk + 0.3]
      let t = 1
      for (; t < maxT; t += 0.5) {
        let ok = true
        for (const lat of lats) {
          for (const tt of [t, t + cw]) {
            const q = pointAt(e, a.atStart, Math.min(tt, maxT))
            const p = offsetAt(e, a.atStart, Math.min(tt, maxT), lat)
            if (hitsOther(e, p.x, p.z, q.dx, q.dz)) {
              ok = false
              break
            }
          }
          if (!ok) break
        }
        if (ok) break
      }
      const mouth = Math.min(t, maxT)
      let cw0 = mouth, cw1 = mouth, stop = NaN, stopLat0 = 0, stopLat1 = 0
      const room = (otherJ ? e.length / 2 : e.length - 2) - mouth
      if ((wantCross || wantStop) && room > cw + 2) {
        if (wantCross) {
          cw0 = mouth + 0.3
          cw1 = cw0 + cw
        }
        const sr = wantStop ? stopRange(e, a.atStart, hw) : null
        if (sr) {
          // 横断歩道があればその 1.5m 手前、なければ交差点の床のすぐ外
          stop = wantCross ? cw1 + 1.5 : mouth + 1.0
          ;[stopLat0, stopLat1] = sr
        }
      }
      const arm: JunctionArm = { edge: e, atStart: a.atStart, hw, walk, mouth, cw0, cw1, stop, stopLat0, stopLat1 }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
      if (a.atStart) trimStart[e.id] = Math.max(trimStart[e.id], mouth)
      else trimEnd[e.id] = Math.max(trimEnd[e.id], mouth)
      for (const side of [-1, 1]) {
        const p = offsetAt(e, a.atStart, mouth, side * hw)
        hullPts.push({ ...p, arm: arms.length - 1, side })
      }
    }
    // 交差点の中の道路は丸ごと床にする（帯は描かない）
    for (const e of internal) {
      trimStart[e.id] = e.length
      trimEnd[e.id] = e.length
      const hw = e.width / 2
      for (let i = 0; i < e.pointCount; i++) {
        const t = e.cum[i]
        for (const side of [-1, 1]) {
          const p = offsetAt(e, true, t, side * hw)
          hullPts.push({ ...p, arm: -1, side })
        }
      }
    }
    for (const m of members) hullPts.push({ x: m.x, y: m.y, z: m.z, arm: -1, side: 0 })
    const hull = convexHull(hullPts)
    const ring: number[] = []
    for (const i of hull) ring.push(hullPts[i].x, hullPts[i].y, hullPts[i].z)
    // 歩道の角: 床の縁で、別の腕の角どうしが隣り合う所
    const corners: number[] = []
    for (let k = 0; k < hull.length; k++) {
      const u = hullPts[hull[k]]
      const v = hullPts[hull[(k + 1) % hull.length]]
      if (u.arm < 0 || v.arm < 0 || u.arm === v.arm) continue
      const au = arms[u.arm], av = arms[v.arm]
      if (au.walk <= 0 && av.walk <= 0) continue
      const uo = offsetAt(au.edge, au.atStart, au.mouth, u.side * (au.hw + au.walk))
      const vo = offsetAt(av.edge, av.atStart, av.mouth, v.side * (av.hw + av.walk))
      corners.push(u.x, u.y, u.z, uo.x, uo.y, uo.z, vo.x, vo.y, vo.z, v.x, v.y, v.z)
    }
    junctions.push({ x: cx, y: cy, z: cz, ring, arms, corners, signal: clusterSignal[ci], midblock: false })
  }

  // ---- 合流・分岐: 分かれていく道路の根元だけ切り、すき間を舗装で埋める（横断歩道・停止線なし） ----
  for (const n of nodes.values()) {
    if (n.type !== 'fork') continue
    const segs = n.arms.map((a) => a.edge)
    const arms: JunctionArm[] = []
    const hullPts: { x: number; y: number; z: number }[] = [{ x: n.x, y: n.y, z: n.z }]
    n.arms.forEach((a, idx) => {
      const e = a.edge
      const pi = n.branchOf[idx]
      if (pi < 0) return
      const hw = e.width / 2
      const walk = sidewalkWidth(e)
      // 分かれていく道路の歩道と車道の端が、ほかの腕の車道にかからなくなる所まで（最大 20m）
      const otherNode = nodes.get(a.atStart ? e.to : e.from)
      const maxT = Math.max(0.5, Math.min(20, (otherNode && otherNode.type !== 'none' ? e.length / 2 : e.length - 1) - 0.5))
      const hits = (x: number, z: number) => {
        for (const o of segs) {
          if (o === e) continue
          const ohw = o.width / 2
          for (let i = 0; i < o.pointCount - 1; i++) {
            if (segDist(x, z, o.xs[i], o.zs[i], o.xs[i + 1], o.zs[i + 1]) < ohw + 0.2) return true
          }
        }
        return false
      }
      let t = 0.5
      for (; t < maxT; t += 0.5) {
        let clear = true
        for (const lat of [-(hw + walk), -hw, hw, hw + walk]) {
          const p = offsetAt(e, a.atStart, t, lat)
          if (hits(p.x, p.z)) {
            clear = false
            break
          }
        }
        if (clear) break
      }
      const mouth = Math.min(t, maxT)
      if (a.atStart) trimStart[e.id] = Math.max(trimStart[e.id], mouth)
      else trimEnd[e.id] = Math.max(trimEnd[e.id], mouth)
      const arm: JunctionArm = { edge: e, atStart: a.atStart, hw, walk, mouth, cw0: mouth, cw1: mouth, stop: NaN, stopLat0: 0, stopLat1: 0 }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
      for (const side of [-1, 1]) hullPts.push(offsetAt(e, a.atStart, mouth, side * hw))
      // 束の主（本線）の、同じ所までの車道
      const p = n.arms[pi]
      const pt = Math.min(mouth, p.edge.length / 2)
      for (const side of [-1, 1]) hullPts.push(offsetAt(p.edge, p.atStart, pt, side * (p.edge.width / 2)))
    })
    if (!arms.length) continue
    const hull = convexHull(hullPts)
    const ring: number[] = []
    for (const i of hull) ring.push(hullPts[i].x, hullPts[i].y, hullPts[i].z)
    junctions.push({ x: n.x, y: n.y, z: n.z, ring, arms, corners: [], signal: false, midblock: false })
  }

  // ---- 道路の途中の横断歩道（信号だけ） ----
  for (const n of midblocks) {
    const arms: JunctionArm[] = []
    for (const a of n.arms) {
      const e = a.edge
      if (e.kind === 'service' || e.link) continue
      const hw = e.width / 2
      const cw = crossLen(e)
      if (e.length < cw / 2 + 3) continue
      const sr = stopRange(e, a.atStart, hw)
      const arm: JunctionArm = {
        edge: e, atStart: a.atStart, hw, walk: sidewalkWidth(e), mouth: 0,
        cw0: 0, cw1: cw / 2,
        stop: sr ? cw / 2 + 1.5 : NaN,
        stopLat0: sr ? sr[0] : 0,
        stopLat1: sr ? sr[1] : 0,
      }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
    }
    if (arms.length) junctions.push({ x: n.x, y: n.y, z: n.z, ring: [], arms, corners: [], signal: true, midblock: true })
  }

  // ---- 停止線（MOB が止まる所） ----
  const stopEnd = new Float32Array(net.allEdges.length).fill(DEFAULT_STOP_LINE)
  for (const e of net.allEdges) {
    const base = e.reverseOf >= 0 ? edges[e.reverseOf] : e
    // 逆向きのエッジの終点 = 元のエッジの始点
    const arm = armOf.get(base.id * 2 + (e.reverseOf >= 0 ? 0 : 1))
    if (arm && !Number.isNaN(arm.stop)) stopEnd[e.id] = arm.stop + 0.2
    else if (arm) stopEnd[e.id] = Math.max(DEFAULT_STOP_LINE, arm.mouth + 0.5)
  }

  // 判定用の格子は別の関数で作る。ここで作るとクロージャが computeJunctions のスコープ全体
  // （点ごとの腕・束・作業用の Map など、23区全域で数百MB）を抱えたまま残り続けるため
  const { contains, containsJunction, containsJunctionAt } = buildContainment(junctions)

  return { junctions, trimStart, trimEnd, stopEnd, contains, containsJunction, containsJunctionAt, median: findMedians(net) }
}

/** 点が交差点の床・横断歩道の中かの判定（格子で引く）。computeJunctions の作業用データを抱えないよう独立させる */
function buildContainment(junctions: Junction[]): Pick<JunctionData, 'contains' | 'containsJunction' | 'containsJunctionAt'> {
  const CELL = 40
  const grid = new Map<number, number[]>()
  const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
  // 判定に使う多角形: 床と、横断歩道の範囲（floor = 交差点の床そのものか。
  // y0〜y1 は床の高さの範囲で、高さつき判定 containsJunctionAt に使う）
  const polys: { p: number[]; floor: boolean; y0: number; y1: number }[] = []
  for (const j of junctions) {
    if (j.ring.length >= 9) {
      let y0 = Infinity, y1 = -Infinity
      for (let i = 1; i < j.ring.length; i += 3) {
        y0 = Math.min(y0, j.ring[i])
        y1 = Math.max(y1, j.ring[i])
      }
      polys.push({ p: j.ring.filter((_, i) => i % 3 !== 1), floor: !j.midblock, y0, y1 })
    }
    for (const a of j.arms) {
      if (a.cw1 <= a.cw0) continue
      const w = a.hw + a.walk
      const p0 = offsetAt(a.edge, a.atStart, a.cw0, -w), p1 = offsetAt(a.edge, a.atStart, a.cw1, -w)
      const p2 = offsetAt(a.edge, a.atStart, a.cw1, w), p3 = offsetAt(a.edge, a.atStart, a.cw0, w)
      polys.push({ p: [p0.x, p0.z, p1.x, p1.z, p2.x, p2.z, p3.x, p3.z], floor: false, y0: j.y, y1: j.y })
    }
  }
  polys.forEach(({ p }, pi) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let i = 0; i < p.length; i += 2) {
      x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i])
      z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1])
    }
    for (let gx = Math.floor((x0 - 4) / CELL); gx <= Math.floor((x1 + 4) / CELL); gx++) {
      for (let gz = Math.floor((z0 - 4) / CELL); gz <= Math.floor((z1 + 4) / CELL); gz++) {
        const k = key(gx, gz)
        ;(grid.get(k) ?? grid.set(k, []).get(k)!).push(pi)
      }
    }
  })
  const inPoly = (p: number[], x: number, z: number, pad: number) => {
    // 凸多角形とは限らない（横断歩道の四角は凸）。偶奇判定＋縁からの距離
    let inside = false
    const n = p.length / 2
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = p[i * 2], zi = p[i * 2 + 1], xj = p[j * 2], zj = p[j * 2 + 1]
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
      if (pad > 0 && segDist(x, z, xi, zi, xj, zj) < pad) return true
    }
    return inside
  }
  const contains = (x: number, z: number, pad = 0) => {
    for (const pi of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      if (inPoly(polys[pi].p, x, z, pad)) return true
    }
    return false
  }
  const containsJunction = (x: number, z: number, pad = 0) => {
    for (const pi of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      if (polys[pi].floor && inPoly(polys[pi].p, x, z, pad)) return true
    }
    return false
  }
  const containsJunctionAt = (x: number, z: number, y: number, pad = 0) => {
    for (const pi of grid.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []) {
      const poly = polys[pi]
      if (!poly.floor || y < poly.y0 - 1.5 || y > poly.y1 + 1.5) continue
      if (inPoly(poly.p, x, z, pad)) return true
    }
    return false
  }

  return { contains, containsJunction, containsJunctionAt }
}

/** 一般道の車道の区間を格子で引くための索引（区間は「エッジ番号・点の番号」の組） */
interface RoadSegIndex {
  x0: number
  z0: number
  w: number
  h: number
  start: Int32Array
  edge: Int32Array
  seg: Int32Array
}
const ROAD_CELL = 40
const roadSegs = new WeakMap<RoadNetwork, RoadSegIndex>()

function roadSegIndex(net: RoadNetwork): RoadSegIndex {
  const hit = roadSegs.get(net)
  if (hit) return hit
  const list = net.edges.filter((e) => e.kind !== 'motorway' && e.kind !== 'service' && !e.tunnel && !e.bridge && e.pointCount >= 2)
  // 分離帯の判定では、車道の端から MEDIAN_GAP_MAX 離れた所まで引けるように広げて登録する
  const padOf = (e: Edge) => e.width / 2 + (e.oneway ? MEDIAN_GAP_MAX : 0)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const e of list) {
    const p = e.radius + padOf(e)
    minX = Math.min(minX, e.cx - p); maxX = Math.max(maxX, e.cx + p)
    minZ = Math.min(minZ, e.cz - p); maxZ = Math.max(maxZ, e.cz + p)
  }
  if (!list.length) minX = maxX = minZ = maxZ = 0
  const x0 = Math.floor(minX / ROAD_CELL) - 1, z0 = Math.floor(minZ / ROAD_CELL) - 1
  const w = Math.floor(maxX / ROAD_CELL) - x0 + 2, h = Math.floor(maxZ / ROAD_CELL) - z0 + 2
  const each = (fn: (cell: number, e: Edge, i: number) => void) => {
    for (const e of list) {
      const p = padOf(e)
      for (let i = 0; i < e.pointCount - 1; i++) {
        const ax = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - p) / ROAD_CELL) - x0
        const bx = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + p) / ROAD_CELL) - x0
        const az = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - p) / ROAD_CELL) - z0
        const bz = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + p) / ROAD_CELL) - z0
        for (let gx = ax; gx <= bx; gx++) for (let gz = az; gz <= bz; gz++) fn(gx * h + gz, e, i)
      }
    }
  }
  const start = new Int32Array(w * h + 1)
  each((c) => start[c + 1]++)
  for (let i = 0; i < w * h; i++) start[i + 1] += start[i]
  const fill = start.slice(0, w * h)
  const edge = new Int32Array(start[w * h]), seg = new Int32Array(start[w * h])
  each((c, e, i) => {
    const k = fill[c]++
    edge[k] = e.id
    seg[k] = i
  })
  const index = { x0, z0, w, h, start, edge, seg }
  roadSegs.set(net, index)
  return index
}

/**
 * 地上の点が、道路沿いの物（信号機の柱・電柱・標識・自販機など）を立ててはいけない所か。
 *   'road'   … 一般道の車道の上（縁から 0.3m 以内の誤差は許す）
 *   'median' … 上下線の分かれた道路の、上下線の車道の間（中央分離帯と、交差点の中のその延長）
 *
 * 道路ごとの「分離帯の側」（isMedianSide）だけでは、分離帯を渡る短い道路の脇や、
 * 交差する道路から分離帯の中へはみ出した物を防げないため、置く点そのものを形で調べる。
 * 左側通行なので、逆向きの一方通行2本の両方の右側にある点を分離帯とみなす。
 * 高さは見ないので、橋・トンネルの上の物には使わないこと。
 * 索引は最初に呼んだときに作る（交通シミュレーションだけのサーバーでは作られない）
 */
export function roadsideBlock(net: RoadNetwork, x: number, z: number): 'road' | 'median' | null {
  const ix = roadSegIndex(net)
  const gx = Math.floor(x / ROAD_CELL) - ix.x0, gz = Math.floor(z / ROAD_CELL) - ix.z0
  if (gx < 0 || gz < 0 || gx >= ix.w || gz >= ix.h) return null
  const c = gx * ix.h + gz
  let rights: { e: Edge; ux: number; uz: number; gap: number }[] | null = null
  for (let k = ix.start[c]; k < ix.start[c + 1]; k++) {
    const e = net.edges[ix.edge[k]], i = ix.seg[k]
    const ax = e.xs[i], az = e.zs[i]
    const vx = e.xs[i + 1] - ax, vz = e.zs[i + 1] - az
    const l = Math.hypot(vx, vz)
    if (l < 1e-3) continue
    const ux = vx / l, uz = vz / l
    const along = (x - ax) * ux + (z - az) * uz
    if (along < -1 || along > l + 1) continue
    const lat = (z - az) * ux - (x - ax) * uz // 右がプラス
    if (Math.abs(lat) < e.width / 2 - 0.3) return 'road'
    const gap = lat - e.width / 2
    if (e.oneway && !e.link && lat > 0 && gap <= MEDIAN_GAP_MAX) (rights ??= []).push({ e, ux, uz, gap })
  }
  if (!rights || rights.length < 2) return null
  for (let i = 0; i < rights.length; i++) {
    for (let j = i + 1; j < rights.length; j++) {
      const a = rights[i], b = rights[j]
      if (a.ux * b.ux + a.uz * b.uz < -0.85 && isDividedPair(a.e, b.e, a.gap + b.gap)) return 'median'
    }
  }
  return null
}

/**
 * 上下線が分かれた道路の中央分離帯の側を探す。
 * 一方通行の道路の横（車道の端どうしのすき間が 25m 以内）に、逆向きの一方通行の道路が並んでいる所が
 * 道のりの半分以上あれば、その側を中央分離帯とみなす（左側通行なので、ふつうは右側）
 */
function findMedians(net: RoadNetwork): Uint8Array {
  const edges = net.edges
  const median = new Uint8Array(edges.length)
  const CELL = 40
  const grid = new Map<number, number[]>()
  const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
  const cand = edges.filter((e) => e.oneway && e.kind !== 'motorway' && !e.tunnel && e.pointCount >= 2)
  for (const e of cand) {
    for (let i = 0; i < e.pointCount - 1; i++) {
      const x0 = Math.floor(Math.min(e.xs[i], e.xs[i + 1]) / CELL), x1 = Math.floor(Math.max(e.xs[i], e.xs[i + 1]) / CELL)
      const z0 = Math.floor(Math.min(e.zs[i], e.zs[i + 1]) / CELL), z1 = Math.floor(Math.max(e.zs[i], e.zs[i + 1]) / CELL)
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const k = key(gx, gz)
          ;(grid.get(k) ?? grid.set(k, []).get(k)!).push(e.id, i)
        }
      }
    }
  }
  for (const e of cand) {
    if (e.length < 20) continue
    const hw = e.width / 2
    let total = 0, left = 0, right = 0
    for (let s = 5; s <= e.length - 5; s += 10) {
      const p = pointAt(e, true, s)
      const rx = -p.dz, rz = p.dx
      total++
      let hitL = false, hitR = false
      const gx = Math.floor(p.x / CELL), gz = Math.floor(p.z / CELL)
      for (let ax = -1; ax <= 1; ax++) {
        for (let az = -1; az <= 1; az++) {
          const list = grid.get(key(gx + ax, gz + az))
          if (!list) continue
          for (let k = 0; k < list.length; k += 2) {
            const o = edges[list[k]]
            if (o === e) continue
            const i = list[k + 1]
            const vx = o.xs[i + 1] - o.xs[i], vz = o.zs[i + 1] - o.zs[i]
            const l = Math.hypot(vx, vz) || 1
            // 逆向き（ほぼ平行）
            if ((vx * p.dx + vz * p.dz) / l > -0.85) continue
            const t = Math.max(0, Math.min(1, ((p.x - o.xs[i]) * vx + (p.z - o.zs[i]) * vz) / (l * l)))
            const qx = o.xs[i] + vx * t, qz = o.zs[i] + vz * t
            const lat = (qx - p.x) * rx + (qz - p.z) * rz
            const along = (qx - p.x) * p.dx + (qz - p.z) * p.dz
            if (Math.abs(along) > 6) continue
            const gap = Math.abs(lat) - hw - o.width / 2
            if (gap > 25 || Math.abs(lat) < 1) continue
            if (lat > 0) hitR = true
            else hitL = true
          }
        }
      }
      if (hitL) left++
      if (hitR) right++
    }
    if (total === 0) continue
    if (left / total >= 0.5) median[e.id] |= 1
    if (right / total >= 0.5) median[e.id] |= 2
  }
  return median
}
