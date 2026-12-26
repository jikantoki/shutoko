/**
 * 一般道の交差点（道路どうしがぶつかる所・信号のある所）の形。
 *
 * OSM の道路は中心線しかないので、幅を付けて描くと交差点では道路の帯がぶつかり合い、
 * 相手の車線の上に歩道や白線や電柱が出てしまう。ここでは交差点ごとに次を決める。
 *
 *   交差点の床（ring）… 腕を角度順に並べ、隣り合う腕の車道の縁線の交点を角として結んだ凹多角形。
 *                         白線のない舗装で描く。交点が取れない角は口の角どうしの弦でつなぎ、
 *                         輪郭が自己交差する・交差点の中の道路を切り落とす場合は従来の凸包に戻す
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
  /**
   * 横断歩道の両端に点字ブロックを置いてよいか。
   * 置く場所が他の道路の車道の上になる所（近くの別交差点・合流路が食い込む所）では false。
   * 点字ブロックの島が車道の中に浮くのを防ぐ
   */
  tactile: boolean
}

export interface Junction {
  x: number
  y: number
  z: number
  /**
   * 交差点の床（x, y, z の並び。凹多角形のことがある。向きは一定でない）。
   * 全交差点で共有する大きな Float32Array の切り出し（subarray）で、読むたびに新しいビューが返る。
   * 書き換えたり、同一性（===）に頼ったりしないこと
   */
  ring: Float32Array
  /** 腕の一覧。読むたびに型付き配列（SoA）から軽いビューを作って返す（同一性には頼らないこと） */
  arms: JunctionArm[]
  /** 歩道の角のコンクリート（4点 = x, y, z ×4 ずつ。ring と同じく共有配列の切り出し） */
  corners: Float32Array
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
  /**
   * 歩道・縁石を描かない範囲（エッジごと4つ: 始点側左・始点側右・終点側左・終点側右。
   * 端からの距離 m）。合流部など、口を下げると床が巨大な板になってしまう所で、
   * 車道へ入り込む側の歩道だけを止めるのに使う
   */
  walkBlock: Float32Array
  /**
   * 床の輪郭の内訳（全域計算時点。extendJunctions の範囲再計算では更新しない）。
   * concave = 凹多角形で作れた交差点・分岐の数、fallback = 凸包に戻した数、
   * cornerFallback = 縁線の交点が取れず弦でつないだ角の数（凹多角形で作れた分だけ）。
   * 計測は tools/measure-junction-floor.ts
   */
  floorStats: { concave: number; fallback: number; cornerFallback: number }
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

/** 床の輪郭の頂点（arm = 腕の番号、side = その腕の横位置の符号。交点・内部の点は arm = -1） */
interface FloorPt { x: number; y: number; z: number; arm: number; side: number }
/** 腕の口の面（中心・外向き・車道の両角） */
interface FloorFace {
  arm: number
  cx: number
  cz: number
  /** 外向き（交差点から腕へ出ていく向き） */
  dx: number
  dz: number
  hw: number
  /** 口までの距離（交点が中心側へ入り込みすぎていないかの上限に使う） */
  mouth: number
  corners: [FloorPt, FloorPt]
}
/** 隣り合う腕の角の組（歩道の角を作る相手。c は縁線の交点、取れなければ null で弦） */
interface FloorCornerPair { u: FloorPt; v: FloorPt; c: FloorPt | null }

/**
 * 床の輪郭を凹多角形で作る（2026-12-26、P1）。
 * 腕の口の面を交差点中心の周りに角度順に並べ、隣り合う腕の車道の縁線
 * （口の角を通り腕の向きに伸びる直線）の交点を輪郭の角にする。
 * 凸包だと T字・斜交・上下線分離・複合交差点の凹部を直線で塞いで
 * 歩道や島の場所まで舗装が張り出していた。
 *
 * 交点が遠い・縁線が平行に近い・口より外へ大きく出る・中心を越えて
 * 食い込む角は交点を使わず、口の角どうしの弦でつなぐ（cornerFallback に数える）。
 * 輪郭が自己交差する、mustContain（交差点のノード・内部の道路の角）を
 * 切り落とす場合は null を返し、呼び出し側が従来の凸包に戻す。
 */
function buildConcaveRing(
  center: { x: number; z: number },
  faces: FloorFace[],
  mustContain: { x: number; z: number }[],
): { ring: FloorPt[]; pairs: FloorCornerPair[]; cornerFallback: number } | null {
  if (faces.length < 2) return null
  const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
  const sorted = faces
    .map((f) => ({ f, ang: Math.atan2(f.cz - center.z, f.cx - center.x) }))
    .sort((a, b) => a.ang - b.ang)
    .map(({ f, ang }) => {
      // 面の両角を、角度が小さい側（trailing）→大きい側（leading）にそろえる
      const off = f.corners.map((c) => norm(Math.atan2(c.z - center.z, c.x - center.x) - ang))
      const trail = off[0] <= off[1] ? f.corners[0] : f.corners[1]
      const lead = off[0] <= off[1] ? f.corners[1] : f.corners[0]
      return { f, trail, lead }
    })
  const ring: FloorPt[] = []
  const pairs: FloorCornerPair[] = []
  let cornerFallback = 0
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]
    const nxt = sorted[(i + 1) % sorted.length]
    ring.push(cur.trail, cur.lead)
    const u = cur.lead
    const v = nxt.trail
    // 縁線どうしの交点: u - tA * 外向きA = v - tB * 外向きB（t は口から中心側への距離）
    const ax = cur.f.dx, az = cur.f.dz, bx = nxt.f.dx, bz = nxt.f.dz
    const det = ax * bz - az * bx
    let c: FloorPt | null = null
    if (Math.abs(det) > Math.sin((8 * Math.PI) / 180)) {
      const wx = v.x - u.x, wz = v.z - u.z
      const tA = -(wx * bz - wz * bx) / det
      const tB = -(wx * az - wz * ax) / det
      const x = u.x - tA * ax
      const z = u.z - tA * az
      const maxDist = Math.max(
        Math.hypot(cur.f.cx - center.x, cur.f.cz - center.z),
        Math.hypot(nxt.f.cx - center.x, nxt.f.cz - center.z),
      ) + Math.max(cur.f.hw, nxt.f.hw) + 2
      if (
        tA >= -1 && tB >= -1 &&
        tA <= cur.f.mouth + cur.f.hw + 2 &&
        tB <= nxt.f.mouth + nxt.f.hw + 2 &&
        Math.hypot(x - center.x, z - center.z) <= maxDist
      ) {
        c = { x, y: (u.y + v.y) / 2, z, arm: -1, side: 0 }
      }
    }
    if (c) {
      // 口の角とほぼ同じ所なら頂点を増やさない
      if (Math.hypot(c.x - u.x, c.z - u.z) > 0.05 && Math.hypot(c.x - v.x, c.z - v.z) > 0.05) ring.push(c)
      else c = null
    }
    if (!c) cornerFallback++
    pairs.push({ u, v, c })
  }
  // 検証: 面積・自己交差・mustContain の切り落とし
  let area2 = 0
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length]
    area2 += p.x * q.z - q.x * p.z
  }
  if (Math.abs(area2) < 1) return null
  const cross = (a: FloorPt, b: FloorPt, p: { x: number; z: number }) =>
    (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    for (let k = i + 2; k < ring.length; k++) {
      if (i === 0 && k === ring.length - 1) continue
      const c2 = ring[k], d = ring[(k + 1) % ring.length]
      const d1 = cross(c2, d, a), d2 = cross(c2, d, b), d3 = cross(a, b, c2), d4 = cross(a, b, d)
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return null
    }
  }
  for (const p of mustContain) {
    let inside = false
    let near = false
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const a = ring[i], b = ring[k]
      if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside
      if (!near && segDist(p.x, p.z, a.x, a.z, b.x, b.z) < 0.1) near = true
    }
    if (!inside && !near) return null
  }
  return { ring, pairs, cornerFallback }
}

/** 腕の口の面を作る */
function floorFace(e: Edge, atStart: boolean, mouth: number, hw: number, arm: number): FloorFace {
  const p = pointAt(e, atStart, mouth)
  const dx = atStart ? p.dx : -p.dx
  const dz = atStart ? p.dz : -p.dz
  const corner = (side: number): FloorPt => ({ ...offsetAt(e, atStart, mouth, side * hw), arm, side })
  return { arm, cx: p.x, cz: p.z, dx, dz, hw, mouth, corners: [corner(-1), corner(1)] }
}

const cache = new WeakMap<RoadNetwork, JunctionData>()

type Containment = Pick<JunctionData, 'contains' | 'containsJunction' | 'containsJunctionAt'>

/**
 * 交差点データの可変状態（連続走行化）。走行中にタイルを追加すると
 * その範囲の交差点を再計算して差し替えるため、判定（contains）は
 * 「土台の判定＋範囲ごとの上書きレイヤー」で持つ。点が上書き範囲の
 * 中にあれば最新のレイヤーだけを見て、古い交差点の床が残らないようにする。
 */
interface JunctionState {
  data: JunctionData
  base: Containment
  overlays: { x: number; z: number; radius: number; c: Containment }[]
}
const states = new WeakMap<RoadNetwork, JunctionState>()

/** 交差点の形（道路網ごとに1回だけ計算する。以後は extendJunctions で範囲を差し替える） */
export function junctionsOf(net: RoadNetwork): JunctionData {
  let d = cache.get(net)
  if (!d) cache.set(net, (d = computeJunctions(net)))
  return d
}

export interface ExtendJunctionsResult {
  added: Junction[]
  removed: Junction[]
  /** trim / stopEnd / median が変わりうるエッジID（描画タイルの作り直し判定用） */
  touchedEdgeIds: Set<number>
}

/**
 * 中心 (x, z) 半径 radius の交差点を再計算して既存データへ差し替える
 * （連続走行化: タイル追加で新しく常駐した範囲用）。範囲内の古い交差点は
 * 捨て、新しい計算結果に置き換える。trim / stopEnd / median / walkBlock は
 * 全域ID添字の配列をその場で書き換えるので、保持している側はそのまま使える。
 * 既に作られた描画タイルは呼び出し側で作り直すこと（touchedEdgeIds 参照）。
 */
export function extendJunctions(
  net: RoadNetwork,
  x: number,
  z: number,
  radius: number,
): ExtendJunctionsResult {
  const gen = extendJunctionsSteps(net, x, z, radius)
  let r = gen.next()
  while (!r.done) r = gen.next()
  return r.value
}

/**
 * extendJunctions の分割実行版。半径2,600mの再計算は密な市街地で
 * 1回数百ms級になり、ジャンプ準備でタイルごとに同じフレームへ
 * 積み上がるとブラウザが固まって見える（2026-12-24 実画面）。
 * 呼び出し側が1フレーム予算で少しずつ進められるよう yield する。
 * 途中で止めると差し替えが中途半端になるため必ず最後まで回すこと
 */
export function* extendJunctionsSteps(
  net: RoadNetwork,
  x: number,
  z: number,
  radius: number,
): Generator<void, ExtendJunctionsResult, void> {
  const data = junctionsOf(net)
  const state = states.get(net)!
  const core = yield* computeJunctionCoreSteps(net, { x, z, radius })
  const added = yield* packJunctionsSteps(net, core.junctions)
  const removed: Junction[] = []
  const keep: Junction[] = []
  let scan = 0
  for (const j of data.junctions) {
    if (++scan % 4000 === 0) yield
    if (Math.hypot(j.x - x, j.z - z) <= radius + 60) removed.push(j)
    else keep.push(j)
  }
  for (const j of added) keep.push(j)
  ;(data as { junctions: Junction[] }).junctions = keep
  const touched = new Set<number>()
  // 再計算で消えた交差点の腕に古い trim / stopEnd / walkBlock を残さない。
  // 新しい計算結果に同じ腕があれば下で上書きされる
  scan = 0
  for (const j of removed) {
    if (++scan % 1000 === 0) yield
    for (const a of j.arms) {
      const id = a.edge.id
      touched.add(id)
      if (a.atStart) {
        data.trimStart[id] = 0
        data.walkBlock[id * 4] = 0
        data.walkBlock[id * 4 + 1] = 0
        if (a.edge.reverseId >= 0) data.stopEnd[a.edge.reverseId] = DEFAULT_STOP_LINE
      } else {
        data.trimEnd[id] = 0
        data.walkBlock[id * 4 + 2] = 0
        data.walkBlock[id * 4 + 3] = 0
        data.stopEnd[id] = DEFAULT_STOP_LINE
      }
    }
  }
  scan = 0
  for (const [key, v] of core.trimMap!) {
    if (++scan % 4000 === 0) yield
    const id = Math.floor(key / 2)
    const atStart = key % 2 === 0
    touched.add(id)
    if (atStart) data.trimStart[id] = v.mouth
    else data.trimEnd[id] = v.mouth
    const k = id * 4 + (atStart ? 0 : 2)
    data.walkBlock[k] = v.walkBlock[0]
    data.walkBlock[k + 1] = v.walkBlock[1]
  }
  scan = 0
  for (const [id, v] of core.stopMap!) {
    if (++scan % 4000 === 0) yield
    data.stopEnd[id] = v
    touched.add(id)
  }
  scan = 0
  for (const id of core.medianIds!) {
    if (++scan % 4000 === 0) yield
    data.median[id] = core.median[id]
    touched.add(id)
  }
  state.overlays.push({ x, z, radius: radius + 60, c: buildContainment(added) })
  // レイヤーが増えすぎたら土台へ畳む（判定の走査を増やさない）
  if (state.overlays.length > 8) {
    state.base = buildContainment(data.junctions)
    state.overlays = []
  }
  return { added, removed, touchedEdgeIds: touched }
}

/**
 * 中心から keepRadius より遠い交差点を捨てる（連続走行化のメモリ上限）。
 * 捨てた分が多ければ判定の土台を作り直して上書きレイヤーを畳む。
 */
export function evictJunctions(
  net: RoadNetwork,
  x: number,
  z: number,
  keepRadius: number,
): { removed: Junction[] } {
  const data = cache.get(net)
  if (!data) return { removed: [] }
  const state = states.get(net)!
  const removed: Junction[] = []
  const keep: Junction[] = []
  for (const j of data.junctions) {
    if (Math.hypot(j.x - x, j.z - z) > keepRadius) removed.push(j)
    else keep.push(j)
  }
  if (!removed.length) return { removed }
  ;(data as { junctions: Junction[] }).junctions = keep
  state.overlays = state.overlays.filter(
    (o) => Math.hypot(o.x - x, o.z - z) <= keepRadius + o.radius,
  )
  // 少量でも土台に古い床を残すと、破棄した交差点が判定・メモリに残る。
  // 破棄は定期処理なので、残った分で土台を作り直して上書きも畳む
  state.base = buildContainment(keep)
  state.overlays = []
  return { removed }
}

const stopCache = new WeakMap<RoadNetwork, Float32Array>()

/** 事前に計算した停止線を使わせる（サーバーの道路網イメージ simnet/ 用。以後 stopLinesOf は計算しない） */
export function primeStopLines(net: RoadNetwork, stopEnd: Float32Array): void {
  stopCache.set(net, stopEnd)
}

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
  // 形の詰め直し（SoA化）・当たり判定の索引・中央分離帯の判定は描画専用なので、
  // 停止線だけのときは計算そのものを省く（サーバー・Worker の構築ピークと起動時間の削減）
  if (!s) stopCache.set(net, (s = computeJunctionCore(net).stopEnd as Float32Array))
  return s
}

/**
 * 腕の口を決めるときに相手にする車道の区間の索引。
 *
 * 以前は同じ交差点の腕と交差点の中の道路だけを相手にしていたため、近くにある別の交差点の道路・
 * 合流路・浅い角度で交わる道路（取付道路や上下線が分かれる所）が相手に入らず、歩道・点字ブロック・
 * 歩道の角のコンクリートが相手の車道の中へ入り込んでいた（霞が関出口・桜田門付近など、
 * 交差点が密集して上下線・合流路が絡む場所で目立つ）。そこで地上の車道ぜんぶを索引に入れ、
 * 腕の進む範囲（回廊）にかかる区間を相手にする。高さの違う区間（橋・高架・掘割の上を通る道路）は
 * 当たり判定のときに高さで除く。施設内の道（service）は、交差点に直接つながっているものだけを
 * 相手にする（沿道の出入口のたびに口が遠くへ行かないように）。
 * 区間は中心線に沿って約16mごとに格子へ登録し、引くときは回廊の外接矩形の格子を見る。
 */
interface SegIndex {
  grid: Map<number, number[]>
  stamp: Int32Array
  gen: number
  edgeId: Int32Array
  ax: Float32Array; az: Float32Array; bx: Float32Array; bz: Float32Array
  ay: Float32Array; by: Float32Array; hw: Float32Array
  minX: Float32Array; maxX: Float32Array; minZ: Float32Array; maxZ: Float32Array
}
const SEG_CELL = 40
const segKey = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)

/**
 * 部分構築（net.focus あり）では交差点形状を中心半径内だけ計算する。
 * 粗い全体グラフは全域分が常駐するが、走行中の先読み（extendJunctions）で画面へ出る前に計算するため、
 * 遠方の交差点まで起動時に計算しない。遠方の trim / stopEnd / median は
 * 既定値のまま残り、タイル追加時に範囲計算で書き換えられる
 */
export interface JunctionArea {
  x: number
  z: number
  radius: number
}

function nearFocus(net: RoadNetwork, x: number, z: number, pad = 0, area?: JunctionArea): boolean {
  const f = area ?? net.focus
  if (!f) return true
  const r = f.radius + pad
  const dx = x - f.x
  const dz = z - f.z
  return dx * dx + dz * dz <= r * r
}
function edgeNearFocus(net: RoadNetwork, e: Edge, pad = 0, area?: JunctionArea): boolean {
  const f = area ?? net.focus
  if (!f) return true
  return Math.hypot(e.cx - f.x, e.cz - f.z) - e.radius <= f.radius + pad
}

function* buildSegIndexSteps(net: RoadNetwork, area?: JunctionArea): Generator<void, SegIndex, void> {
  const list: Edge[] = []
  let scan0 = 0
  for (const e of net.edges) {
    if (++scan0 % 4000 === 0) yield
    if (!e.tunnel && !(e.kind === 'motorway' && !e.link) && e.pointCount >= 2 && edgeNearFocus(net, e, 100, area)) {
      list.push(e)
    }
  }
  let count = 0
  for (const e of list) count += e.pointCount - 1
  const ix: SegIndex = {
    grid: new Map(), stamp: new Int32Array(count), gen: 0,
    edgeId: new Int32Array(count),
    ax: new Float32Array(count), az: new Float32Array(count),
    bx: new Float32Array(count), bz: new Float32Array(count),
    ay: new Float32Array(count), by: new Float32Array(count), hw: new Float32Array(count),
    minX: new Float32Array(count), maxX: new Float32Array(count),
    minZ: new Float32Array(count), maxZ: new Float32Array(count),
  }
  let id = 0
  let scan = 0
  for (const e of list) {
    if (++scan % 2000 === 0) yield
    const hw = e.width / 2
    for (let i = 0; i < e.pointCount - 1; i++, id++) {
      ix.edgeId[id] = e.id
      ix.ax[id] = e.xs[i]; ix.az[id] = e.zs[i]; ix.bx[id] = e.xs[i + 1]; ix.bz[id] = e.zs[i + 1]
      ix.ay[id] = e.ys[i]; ix.by[id] = e.ys[i + 1]; ix.hw[id] = hw
      ix.minX[id] = Math.min(e.xs[i], e.xs[i + 1]) - hw; ix.maxX[id] = Math.max(e.xs[i], e.xs[i + 1]) + hw
      ix.minZ[id] = Math.min(e.zs[i], e.zs[i + 1]) - hw; ix.maxZ[id] = Math.max(e.zs[i], e.zs[i + 1]) + hw
      const len = Math.hypot(e.xs[i + 1] - e.xs[i], e.zs[i + 1] - e.zs[i])
      const n = Math.max(1, Math.ceil(len / 16))
      let lastKey = NaN
      for (let k = 0; k <= n; k++) {
        const u = k / n
        const gx = Math.floor((e.xs[i] + (e.xs[i + 1] - e.xs[i]) * u) / SEG_CELL)
        const gz = Math.floor((e.zs[i] + (e.zs[i + 1] - e.zs[i]) * u) / SEG_CELL)
        const key = segKey(gx, gz)
        if (key === lastKey) continue
        lastKey = key
        ;(ix.grid.get(key) ?? ix.grid.set(key, []).get(key)!).push(id)
      }
    }
  }
  return ix
}

/**
 * 腕（エッジの端から maxT まで、横 hw + walk）の回廊にかかりうる相手の区間。
 * connected は交差点に直接つながっているエッジ（施設内の道はこれだけを相手にする）
 */
function armCandidates(
  ix: SegIndex, net: RoadNetwork, e: Edge, atStart: boolean, maxT: number,
  hw: number, walk: number, connected: Set<number>,
): number[] {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (let t = 0; t <= maxT + 0.01; t += 8) {
    const p = pointAt(e, atStart, Math.min(t, maxT))
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x)
    z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z)
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y)
  }
  const pad = hw + walk + 14
  x0 -= pad; x1 += pad; z0 -= pad; z1 += pad
  const gen = ++ix.gen
  const out: number[] = []
  for (let gx = Math.floor(x0 / SEG_CELL); gx <= Math.floor(x1 / SEG_CELL); gx++) {
    for (let gz = Math.floor(z0 / SEG_CELL); gz <= Math.floor(z1 / SEG_CELL); gz++) {
      const cell = ix.grid.get(segKey(gx, gz))
      if (!cell) continue
      for (const id of cell) {
        if (ix.stamp[id] === gen) continue
        ix.stamp[id] = gen
        const eid = ix.edgeId[id]
        if (eid === e.id) continue
        if (net.edgeById(eid)?.kind === 'service' && !connected.has(eid)) continue
        if (ix.minX[id] > x1 || ix.maxX[id] < x0) continue
        if (ix.minZ[id] > z1 || ix.maxZ[id] < z0) continue
        if (Math.min(ix.ay[id], ix.by[id]) > y1 + 3 || Math.max(ix.ay[id], ix.by[id]) < y0 - 3) continue
        out.push(id)
      }
    }
  }
  return out
}

/** 点が相手の車道の上か（margin だけ広げて判定。高さが 2m 以上違う区間は立体交差として除く） */
function hitsSegs(
  ix: SegIndex, cand: number[], x: number, y: number, z: number, margin = 0.2,
  dir?: { dx: number; dz: number }, parallelCos = 2,
): boolean {
  for (const id of cand) {
    const hw = ix.hw[id] + margin
    if (x < ix.minX[id] - margin || x > ix.maxX[id] + margin) continue
    if (z < ix.minZ[id] - margin || z > ix.maxZ[id] + margin) continue
    const vx = ix.bx[id] - ix.ax[id], vz = ix.bz[id] - ix.az[id]
    const l2 = vx * vx + vz * vz
    if (dir && l2 > 0 && Math.abs((vx * dir.dx + vz * dir.dz) / Math.sqrt(l2)) > parallelCos) continue
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ix.ax[id]) * vx + (z - ix.az[id]) * vz) / l2)) : 0
    const dx = x - ix.ax[id] - vx * t, dz = z - ix.az[id] - vz * t
    if (dx * dx + dz * dz >= hw * hw) continue
    if (Math.abs(ix.ay[id] + (ix.by[id] - ix.ay[id]) * t - y) < 2) return true
  }
  return false
}

/** 腕の断面（端から t、横 lats の点ぜんぶ）が相手の車道にかかっていないか */
function sectionClear(
  ix: SegIndex, cand: number[], e: Edge, atStart: boolean, t: number, lats: number[],
  margin = 0.2, parallelCos = 2,
): boolean {
  const p = pointAt(e, atStart, t)
  for (const lat of lats) {
    if (hitsSegs(ix, cand, p.x - p.dz * lat, p.y, p.z + p.dx * lat, margin, p, parallelCos)) return false
  }
  return true
}

/**
 * 腕の口までの距離を探す。
 * 車道の断面（innerLats）が相手の車道から外れる所を最低条件とし、歩道の外端（outerLats）まで
 * 外れる所があればそこを口にする。歩道の外端が並んで走る道路（上下線の向かい・側道）の車道に
 * かかり続けて最後まで外れない場合は、車道の断面が外れた所で妥協する
 * （口を上限まで押し出して横断歩道や床が異常に遠く・大きくなるのを防ぐ）。
 * 以前は向きがほぼ同じ道路を相手から外していたため、浅い角度で合流・分岐する道路の
 * 車道へ歩道が入り込んでいた。中央分離帯の側は歩道がないので outerLats に入れないこと。
 */
function findMouth(
  ix: SegIndex, cand: number[], e: Edge, atStart: boolean, maxT: number,
  innerLats: number[], outerLats: { lat: number; side: number }[], limit = 32,
): { mouth: number; firstClear: number; walkBlock: [number, number] } {
  // 最初に外れた所のすぐ先（10m以内）で再び相手の車道へ入る所は、その当たりが終わる所まで
  // 口を下げる。近くの別交差点・合流路が腕の根元を横切る所で、歩道や白線が車道に出るのを防ぐため。
  // それより先の当たりは別の交差点・沿道の事情なので口には含めない
  // （含めると床と横断歩道が交差点から異常に遠くなる）。
  // 歩道の外端だけが当たり続ける場合は、並んで走る道路にかかっている疑いが強いので、
  // 車道の断面が外れてから 18m たっても外れなければ車道の断面が外れた所で妥協する
  const search = (parallelCos: number): { mouth: number; firstClear: number; firstInner: number } => {
    let lastHit = -1
    let firstClear = -1
    let firstInner = -1
    let hitRun = false
    for (let t = 1; t < maxT; t += 0.5) {
      if (firstClear >= 0 && t > firstClear + 10 && !hitRun) break
      if (firstClear < 0 && firstInner >= 0 && t > firstInner + 18) {
        return { mouth: firstInner, firstClear: firstInner, firstInner }
      }
      const inner = sectionClear(ix, cand, e, atStart, t, innerLats, 0.2, parallelCos)
      if (inner && firstInner < 0) firstInner = t
      const outer = !inner || !outerLats.length ||
        sectionClear(ix, cand, e, atStart, t, outerLats.map((o) => o.lat), 0.2, parallelCos)
      if (inner && outer) {
        if (firstClear < 0) firstClear = t
        hitRun = false
      } else {
        hitRun = true
        lastHit = t
      }
    }
    const mouth = Math.max(1, Math.min(maxT, lastHit + 0.5))
    return { mouth: mouth > limit ? -1 : mouth, firstClear, firstInner }
  }
  const found = search(2)
  if (found.mouth >= 0) {
    return { mouth: found.mouth, firstClear: found.firstClear >= 0 ? found.firstClear : found.mouth, walkBlock: [0, 0] }
  }
  // 並んで走る道路（上下線の向かい・側道・重なって描かれた取付道路）の車道に断面が
  // かかり続けると口が異常に遠くなる。その場合はほぼ平行な相手（8°未満）だけを除いて探し直す。
  // 浅い角度でも交わる・合流する道路（8°以上）は相手のままなので、歩道の入り込みは防げる
  const alt = search(Math.cos((8 * Math.PI) / 180))
  if (alt.mouth >= 0) {
    return { mouth: alt.mouth, firstClear: alt.firstClear >= 0 ? alt.firstClear : alt.mouth, walkBlock: [0, 0] }
  }
  // 合流部などで断面が最後まで外れない所。口を上限まで下げると床が巨大な板になるため、
  // 口は小さく保ち、相手の車道へ入り込む側の歩道・縁石だけを止める範囲を返す
  const walkBlock: [number, number] = [0, 0]
  for (const o of outerLats) {
    let last = 0
    for (let t = 1; t < Math.min(maxT, limit + 24); t += 1) {
      if (!sectionClear(ix, cand, e, atStart, t, [o.lat], -0.1)) last = t
    }
    if (last > 0) walkBlock[o.side < 0 ? 0 : 1] = last + 0.5
  }
  const fallback = alt.firstInner >= 0 ? alt.firstInner : found.firstClear >= 0 ? found.firstClear : 1
  return { mouth: fallback, firstClear: fallback, walkBlock }
}

function computeJunctions(net: RoadNetwork): JunctionData {
  const core = computeJunctionCore(net)
  const junctions = packJunctions(net, core.junctions)
  // 判定用の格子は別の関数で作る。ここで作るとクロージャが計算途中の作業データ
  // （点ごとの腕・束・作業用の Map など、23区全域で数百MB）を抱えたまま残り続けるため
  const state: JunctionState = {
    data: null as unknown as JunctionData,
    base: buildContainment(junctions),
    overlays: [],
  }
  // 点が上書き範囲（extendJunctions で再計算した範囲）の中にあれば
  // 最新のレイヤーだけを見る。範囲外は土台の判定を使う
  const pick = (x: number, z: number): Containment => {
    for (let i = state.overlays.length - 1; i >= 0; i--) {
      const o = state.overlays[i]
      if (Math.hypot(x - o.x, z - o.z) <= o.radius) return o.c
    }
    return state.base
  }
  const data: JunctionData = {
    junctions,
    trimStart: core.trimStart as Float32Array,
    trimEnd: core.trimEnd as Float32Array,
    stopEnd: core.stopEnd as Float32Array,
    contains: (x, z, pad) => pick(x, z).contains(x, z, pad),
    containsJunction: (x, z, pad) => pick(x, z).containsJunction(x, z, pad),
    containsJunctionAt: (x, z, y, pad) => pick(x, z).containsJunctionAt(x, z, y, pad),
    median: core.median,
    walkBlock: core.walkBlock as Float32Array,
    floorStats: core.floorStats,
  }
  state.data = data
  states.set(net, state)
  return data
}

/** 計算直後の交差点（詰め直す前。ring / corners は素の number[]、arms は素のオブジェクト） */
interface RawJunction {
  x: number
  y: number
  z: number
  ring: number[]
  arms: JunctionArm[]
  corners: number[]
  signal: boolean
  midblock: boolean
}

interface JunctionCore {
  junctions: RawJunction[]
  /** 全域計算のときだけ配列。範囲計算では null で trimMap / stopMap を使う
   *  （全域ID容量の配列を範囲計算のたびに確保すると数十MBのGCになるため） */
  trimStart: Float32Array | null
  trimEnd: Float32Array | null
  stopEnd: Float32Array | null
  median: Uint8Array
  walkBlock: Float32Array | null
  /** 範囲計算: エッジID×2＋(始点側0/終点側1) → 口と歩道ブロック */
  trimMap: Map<number, { mouth: number; walkBlock: [number, number] }> | null
  /** 範囲計算: 有向エッジID → 停止線までの距離 */
  stopMap: Map<number, number> | null
  /** 範囲計算: median を書き換えたエッジID */
  medianIds: number[] | null
  floorStats: { concave: number; fallback: number; cornerFallback: number }
}

function computeJunctionCore(net: RoadNetwork, area?: JunctionArea): JunctionCore {
  const gen = computeJunctionCoreSteps(net, area)
  let r = gen.next()
  while (!r.done) r = gen.next()
  return r.value
}

/**
 * 注意: 停止線（stopEnd）に効く規則（腕・束・まとめ方・口の探し方・横断歩道と停止線の位置）を変えたら、
 * サーバー用に停止線だけを型付き配列で求める simnet/stopLines.ts も同じように直すこと。
 * 食い違いは tools/test-r3-sim-image.ts が全エッジの一致で検出する
 */
function* computeJunctionCoreSteps(
  net: RoadNetwork,
  area?: JunctionArea,
): Generator<void, JunctionCore, void> {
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
  let scan = 0
  for (const e of edges) {
    if (++scan % 1000 === 0) yield
    if (!eligible(e)) continue
    const last = e.pointCount - 1
    for (const [id, atStart, i] of [[e.from, true, 0], [e.to, false, last]] as const) {
      if (!nearFocus(net, e.xs[i], e.zs[i], area ? 80 : 0, area)) continue
      const n = nodeOf(id, e.xs[i], e.ys[i], e.zs[i])
      n.arms.push({ edge: e, atStart })
      if (e.kind !== 'service') n.nonService++
      n.rank = Math.max(n.rank, RANK[e.kind])
    }
  }
  scan = 0
  for (const e of net.allEdges) {
    if (++scan % 2000 === 0) yield
    // 内側の信号（innerSignal）は MOB には無いが、信号のある交差点の一部なので横断歩道は従来どおり引く
    if (e.signal >= 0 || e.innerSignal) {
      const n = nodes.get(e.to)
      if (n) n.signal = true
    }
  }

  // ---- 点の種類（交差点・合流分岐） ----
  scan = 0
  for (const n of nodes.values()) {
    if (++scan % 250 === 0) yield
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

  const trimStart = area ? null : new Float32Array(net.edgeIdCapacity)
  const trimEnd = area ? null : new Float32Array(net.edgeIdCapacity)
  const walkBlock = area ? null : new Float32Array(net.edgeIdCapacity * 4)
  const trimMap = area
    ? new Map<number, { mouth: number; walkBlock: [number, number] }>()
    : null
  /** 口（trim）と歩道ブロックを書く。範囲計算では Map へ集めて後で差し替える */
  const writeTrim = (e: Edge, atStart: boolean, mouth: number, wb?: [number, number]): void => {
    if (trimMap) {
      const key = e.id * 2 + (atStart ? 0 : 1)
      const prev = trimMap.get(key)
      trimMap.set(key, {
        mouth: Math.max(prev?.mouth ?? 0, mouth),
        walkBlock: [
          Math.max(prev?.walkBlock[0] ?? 0, wb?.[0] ?? 0),
          Math.max(prev?.walkBlock[1] ?? 0, wb?.[1] ?? 0),
        ],
      })
      return
    }
    if (atStart) trimStart![e.id] = Math.max(trimStart![e.id], mouth)
    else trimEnd![e.id] = Math.max(trimEnd![e.id], mouth)
    if (wb) {
      const k = e.id * 4 + (atStart ? 0 : 2)
      walkBlock![k] = Math.max(walkBlock![k], wb[0])
      walkBlock![k + 1] = Math.max(walkBlock![k + 1], wb[1])
    }
  }
  const junctions: RawJunction[] = []
  const floorStats = { concave: 0, fallback: 0, cornerFallback: 0 }
  const armOf = new Map<number, JunctionArm>() // edge.id * 2 + (atStart ? 0 : 1)
  // 中央分離帯の側は歩道がないので、口の判定で歩道の外端として相手にしない
  const { median, medianIds } = yield* findMediansSteps(net, area)
  const segIndex = yield* buildSegIndexSteps(net, area)
  /** 歩道のある側（中央分離帯でない側）の、中心から dist の横位置 */
  const sideLats = (e: Edge, walk: number, dist: number): { lat: number; side: number }[] => {
    const lats: { lat: number; side: number }[] = []
    if (walk <= 0) return lats
    for (const side of [-1, 1]) {
      if (median[e.id] & (side < 0 ? 1 : 2)) continue
      lats.push({ lat: side * dist, side })
    }
    return lats
  }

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
    if (ci % 10 === 9) yield
    const members = clusters[ci]
    // 範囲計算では範囲＋60m の外の交差点は出さない（既存分を残す）
    if (area) {
      const ccx = members.reduce((sum, m) => sum + m.x, 0) / members.length
      const ccz = members.reduce((sum, m) => sum + m.z, 0) / members.length
      if (Math.hypot(ccx - area.x, ccz - area.z) > area.radius + 60) continue
    }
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
    // 当たりを調べる相手は、腕の回廊にかかる地上の車道ぜんぶ（近くの別交差点・合流路も含む）
    const connected = new Set<number>([...internal, ...ext.map((a) => a.edge)].map((e) => e.id))
    const candAll = new Set<number>()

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
      const stopSign = a.atStart ? e.reverseId >= 0 && net.allEdgeById(e.reverseId)!.stopSign : e.stopSign
      const otherMax = Math.max(-1, ...prios.filter((_, i) => ext.filter(marked)[i] !== a))
      // 交差点の内側（中央分離帯を渡る区間など）では止まらないので、停止線も引かない
      const inner = a.atStart ? e.reverseId >= 0 && net.allEdgeById(e.reverseId)!.innerSignal : e.innerSignal
      const wantStop = ok && !inner && (signal || stopSign || priority(e) < otherMax)
      const cw = wantCross ? crossLen(e) : 0
      // 向こうの端も交差点なら、半分までしか使えない
      const otherEnd = nodes.get(a.atStart ? e.to : e.from)
      const otherJ = otherEnd && (clusterOf.has(otherEnd.id) || otherEnd.signal)
      const maxT = Math.max(0.5, Math.min(45, (otherJ ? e.length / 2 : e.length - 1) - 0.5))
      const cand = armCandidates(segIndex, net, e, a.atStart, Math.min(maxT, 34) + cw, hw, walk, connected)
      for (const id of cand) candAll.add(id)
      const { mouth, firstClear, walkBlock: wb } = findMouth(
        segIndex, cand, e, a.atStart, maxT,
        [-hw, 0, hw], sideLats(e, walk, hw + walk + 0.3),
      )
      // 口が横切る道路の先まで下がった場合でも、横断歩道・停止線は交差点の入口
      // （最初に外れた所）に置く。遠くに置くと MOB が交差点のはるか手前で止まってしまう
      const cwBase = mouth - firstClear > 12 ? firstClear : mouth
      let cw0 = mouth, cw1 = mouth, stop = NaN, stopLat0 = 0, stopLat1 = 0, tactile = true
      const room = (otherJ ? e.length / 2 : e.length - 2) - cwBase
      if ((wantCross || wantStop) && room > cw + 2) {
        if (wantCross) {
          cw0 = cwBase + 0.3
          cw1 = cw0 + cw
          // 横断歩道の範囲が他の車道にかかる所では、縞と点字ブロックの島が車道に出るので引かない
          // （停止線と MOB の停止位置は残す）。点字ブロックだけがかかる所は点字ブロックだけ止める
          const mid = (cw0 + cw1) / 2
          // 施設内の道（出入口）を横切る横断歩道・点字ブロックは実物でもあるので相手にしない
          const candRoad = cand.filter((id) => net.edgeById(segIndex.edgeId[id])?.kind !== 'service')
          if (![cw0, mid, cw1].every((tt) => sectionClear(segIndex, candRoad, e, a.atStart, tt, [-hw, 0, hw]))) {
            cw0 = cw1 = cwBase
            tactile = false
          } else if (!sectionClear(segIndex, candRoad, e, a.atStart, mid, sideLats(e, walk, hw + 0.5).map((o) => o.lat), -0.1)) {
            tactile = false
          }
        }
        const sr = wantStop ? stopRange(e, a.atStart, hw) : null
        if (sr) {
          // 横断歩道があればその 1.5m 手前、なければ交差点の床のすぐ外
          stop = cw1 > cw0 ? cw1 + 1.5 : cwBase + 1.0
          ;[stopLat0, stopLat1] = sr
        }
      }
      const arm: JunctionArm = { edge: e, atStart: a.atStart, hw, walk, mouth, cw0, cw1, stop, stopLat0, stopLat1, tactile }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
      writeTrim(e, a.atStart, mouth, wb)
      for (const side of [-1, 1]) {
        const p = offsetAt(e, a.atStart, mouth, side * hw)
        hullPts.push({ ...p, arm: arms.length - 1, side })
      }
    }
    // 交差点の中の道路は丸ごと床にする（帯は描かない）
    for (const e of internal) {
      writeTrim(e, true, e.length)
      writeTrim(e, false, e.length)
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
    // 床の輪郭: 腕の縁線の交点を角とする凹多角形（P1）。自己交差する・
    // 交差点の中の道路やノードを切り落とす場合は従来の凸包に戻す
    const faces = arms.map((a, i) => floorFace(a.edge, a.atStart, a.mouth, a.hw, i))
    const concave = buildConcaveRing(
      { x: cx, z: cz },
      faces,
      hullPts.filter((p) => p.arm < 0),
    )
    const ring: number[] = []
    let pairs: FloorCornerPair[]
    if (concave) {
      floorStats.concave++
      floorStats.cornerFallback += concave.cornerFallback
      for (const p of concave.ring) ring.push(p.x, p.y, p.z)
      pairs = concave.pairs
    } else {
      floorStats.fallback++
      const hull = convexHull(hullPts)
      for (const i of hull) ring.push(hullPts[i].x, hullPts[i].y, hullPts[i].z)
      pairs = hull.map((h, k) => ({ u: hullPts[h], v: hullPts[hull[(k + 1) % hull.length]], c: null }))
    }
    // 歩道の角: 床の縁で、別の腕の角どうしが隣り合う所。
    // ただし角の四角が他の車道に被る所（床の縁が近くの別交差点・合流路の車道を横切る所）と、
    // 四角がねじれる（蝶結びになる）所には作らない。コンクリートの板が車道の中に浮くのを防ぐ。
    // 凹多角形では弦と交点の間の三角形も歩道の角として埋める（床から切り取った凹部）
    const corners: number[] = []
    const candList = [...candAll].filter((id) => net.edgeById(segIndex.edgeId[id])?.kind !== 'service')
    const segCross = (
      ax: number, az: number, bx: number, bz: number,
      cx2: number, cz2: number, dx: number, dz: number,
    ) => {
      const d = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
        (qx - px) * (rz - pz) - (qz - pz) * (rx - px)
      const d1 = d(cx2, cz2, dx, dz, ax, az), d2 = d(cx2, cz2, dx, dz, bx, bz)
      const d3 = d(ax, az, bx, bz, cx2, cz2), d4 = d(ax, az, bx, bz, dx, dz)
      return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    }
    for (const pair of pairs) {
      const u = pair.u
      const v = pair.v
      if (u.arm < 0 || v.arm < 0 || u.arm === v.arm) continue
      if (Math.hypot(u.x - v.x, u.z - v.z) > 60) continue
      const au = arms[u.arm], av = arms[v.arm]
      if (au.walk <= 0 && av.walk <= 0) continue
      const uo = offsetAt(au.edge, au.atStart, au.mouth, u.side * (au.hw + au.walk))
      const vo = offsetAt(av.edge, av.atStart, av.mouth, v.side * (av.hw + av.walk))
      if (segCross(u.x, u.z, uo.x, uo.z, v.x, v.z, vo.x, vo.z)) continue
      if (segCross(u.x, u.z, v.x, v.z, uo.x, uo.z, vo.x, vo.z)) continue
      let over = false
      for (const fu of [0.15, 0.5, 0.85]) {
        for (const fv of [0.3, 0.7]) {
          const x = (u.x * (1 - fu) + v.x * fu) * (1 - fv) + (uo.x * (1 - fu) + vo.x * fu) * fv
          const y = (u.y * (1 - fu) + v.y * fu) * (1 - fv) + (uo.y * (1 - fu) + vo.y * fu) * fv
          const z = (u.z * (1 - fu) + v.z * fu) * (1 - fv) + (uo.z * (1 - fu) + vo.z * fu) * fv
          if (hitsSegs(segIndex, candList, x, y, z, -0.2)) { over = true; break }
        }
        if (over) break
      }
      if (over) continue
      corners.push(u.x, u.y, u.z, uo.x, uo.y, uo.z, vo.x, vo.y, vo.z, v.x, v.y, v.z)
      // 弦と縁線交点の間の三角形（凹部）。四角と弦の反対側にあり、
      // 他の車道に被らない所だけ、退化した四角（4点目=交点）として足す
      const c = pair.c
      if (c) {
        const sideOf = (p: { x: number; z: number }) =>
          (v.x - u.x) * (p.z - u.z) - (v.z - u.z) * (p.x - u.x)
        const triArea = Math.abs(sideOf(c)) / 2
        const gx = (u.x + v.x + c.x) / 3, gy = (u.y + v.y + c.y) / 3, gz = (u.z + v.z + c.z) / 3
        if (
          triArea > 0.1 &&
          sideOf(c) * sideOf(uo) < 0 &&
          !hitsSegs(segIndex, candList, gx, gy, gz, -0.2)
        ) {
          corners.push(u.x, u.y, u.z, v.x, v.y, v.z, c.x, c.y, c.z, c.x, c.y, c.z)
        }
      }
    }
    junctions.push({ x: cx, y: cy, z: cz, ring, arms, corners, signal: clusterSignal[ci], midblock: false })
  }

  // ---- 合流・分岐: 分かれていく道路の根元だけ切り、すき間を舗装で埋める（横断歩道・停止線なし） ----
  for (const n of nodes.values()) {
    if (n.type !== 'fork') continue
    if (area && Math.hypot(n.x - area.x, n.z - area.z) > area.radius + 60) continue
    const connected = new Set<number>(n.arms.map((a) => a.edge.id))
    const arms: JunctionArm[] = []
    const hullPts: { x: number; y: number; z: number }[] = [{ x: n.x, y: n.y, z: n.z }]
    const faces: FloorFace[] = []
    n.arms.forEach((a, idx) => {
      const e = a.edge
      const pi = n.branchOf[idx]
      if (pi < 0) return
      const hw = e.width / 2
      const walk = sidewalkWidth(e)
      // 分かれていく道路の歩道と車道の端が、本線や近くの道路の車道にかからなくなる所まで（最大 40m）。
      // 浅い角度の合流・分岐では 20m では足りず、歩道が本線の車道へ入り込んでいた
      const otherNode = nodes.get(a.atStart ? e.to : e.from)
      const maxT = Math.max(0.5, Math.min(40, (otherNode && otherNode.type !== 'none' ? e.length / 2 : e.length - 1) - 0.5))
      const cand = armCandidates(segIndex, net, e, a.atStart, maxT, hw, walk, connected)
      const { mouth } = findMouth(segIndex, cand, e, a.atStart, maxT, [-hw, 0, hw], sideLats(e, walk, hw + walk), 42)
      writeTrim(e, a.atStart, mouth)
      const arm: JunctionArm = { edge: e, atStart: a.atStart, hw, walk, mouth, cw0: mouth, cw1: mouth, stop: NaN, stopLat0: 0, stopLat1: 0, tactile: false }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
      for (const side of [-1, 1]) hullPts.push(offsetAt(e, a.atStart, mouth, side * hw))
      faces.push(floorFace(e, a.atStart, mouth, hw, arms.length - 1))
      // 分かれていく道路の根元の面。口と本線の面だけだと輪郭が口先の細片になり、
      // 根元から口までの楔（切った帯の跡とゴア）が床から外れてしまう
      const root = floorFace(e, a.atStart, 0, hw, -1)
      root.cx -= root.dx
      root.cz -= root.dz
      root.dx = -root.dx
      root.dz = -root.dz
      faces.push(root)
      // 束の主（本線）の、同じ所までの車道
      const p = n.arms[pi]
      const pt = Math.min(mouth, p.edge.length / 2)
      for (const side of [-1, 1]) hullPts.push(offsetAt(p.edge, p.atStart, pt, side * (p.edge.width / 2)))
      // 本線の面は輪郭に入れない。本線の帯は切っていないので床で覆う必要がなく、
      // 入れると本線の車道の上にまで舗装の板が張る。口は本線の車道から
      // 外れた所で決まるため、本線との間のゴアの残りは細い三角形だけになる
    })
    if (!arms.length) continue
    // 交差点と同じく凹多角形（P1）。本線の帯は切っていないのでノードの包含は求めない。
    // 凸包より大きくなる輪郭（交点の突き出し）は凸包に戻す
    const hull = convexHull(hullPts)
    const hullArea = Math.abs(hull.reduce((s, h, k) => {
      const p = hullPts[h], q = hullPts[hull[(k + 1) % hull.length]]
      return s + p.x * q.z - q.x * p.z
    }, 0)) / 2
    const concave = buildConcaveRing({ x: n.x, z: n.z }, faces, [{ x: n.x, z: n.z }])
    const ring: number[] = []
    const concaveArea = concave
      ? Math.abs(concave.ring.reduce((s, p, k) => {
          const q = concave.ring[(k + 1) % concave.ring.length]
          return s + p.x * q.z - q.x * p.z
        }, 0)) / 2
      : Infinity
    if (concave && concaveArea <= hullArea * 1.05 + 1) {
      floorStats.concave++
      floorStats.cornerFallback += concave.cornerFallback
      for (const p of concave.ring) ring.push(p.x, p.y, p.z)
    } else {
      floorStats.fallback++
      for (const i of hull) ring.push(hullPts[i].x, hullPts[i].y, hullPts[i].z)
    }
    junctions.push({ x: n.x, y: n.y, z: n.z, ring, arms, corners: [], signal: false, midblock: false })
  }

  // ---- 道路の途中の横断歩道（信号だけ） ----
  scan = 0
  for (const n of midblocks) {
    if (++scan % 200 === 0) yield
    if (area && Math.hypot(n.x - area.x, n.z - area.z) > area.radius + 60) continue
    const connected = new Set<number>(n.arms.map((a) => a.edge.id))
    const arms: JunctionArm[] = []
    for (const a of n.arms) {
      const e = a.edge
      if (e.kind === 'service' || e.link) continue
      const hw = e.width / 2
      const walk = sidewalkWidth(e)
      const cw = crossLen(e)
      if (e.length < cw / 2 + 3) continue
      const sr = stopRange(e, a.atStart, hw)
      // 点字ブロックの場所が近くの道路の車道の上なら置かない
      const cand = armCandidates(segIndex, net, e, a.atStart, cw / 2 + 2, hw, walk, connected)
        .filter((id) => net.edgeById(segIndex.edgeId[id])?.kind !== 'service')
      const tactile = sectionClear(segIndex, cand, e, a.atStart, cw / 4, sideLats(e, walk, hw + 0.5).map((o) => o.lat), -0.1)
      const arm: JunctionArm = {
        edge: e, atStart: a.atStart, hw, walk, mouth: 0,
        cw0: 0, cw1: cw / 2,
        stop: sr ? cw / 2 + 1.5 : NaN,
        stopLat0: sr ? sr[0] : 0,
        stopLat1: sr ? sr[1] : 0,
        tactile,
      }
      arms.push(arm)
      armOf.set(e.id * 2 + (a.atStart ? 0 : 1), arm)
    }
    if (arms.length) junctions.push({ x: n.x, y: n.y, z: n.z, ring: [], arms, corners: [], signal: true, midblock: true })
  }

  // ---- 停止線（MOB が止まる所） ----
  const stopEnd = area ? null : new Float32Array(net.allEdgeIdCapacity).fill(DEFAULT_STOP_LINE)
  const stopMap = area ? new Map<number, number>() : null
  scan = 0
  for (const e of net.allEdges) {
    if (++scan % 2000 === 0) yield
    const base = e.reverseOf >= 0 ? (net.edgeById(e.reverseOf) ?? e) : e
    // 逆向きのエッジの終点 = 元のエッジの始点
    const arm = armOf.get(base.id * 2 + (e.reverseOf >= 0 ? 0 : 1))
    if (!arm) continue
    const v = !Number.isNaN(arm.stop)
      ? arm.stop + 0.2
      : Math.max(DEFAULT_STOP_LINE, arm.mouth + 0.5)
    if (stopMap) stopMap.set(e.id, v)
    else stopEnd![e.id] = v
  }

  // 使い終わった作業用データ（点ごとの腕・束・まとめなど、23区全域で数百MB）は、
  // 詰め直し・判定索引・中央分離帯の確保が始まる前に明示的に手放す（構築ピークを平らにする）
  nodes.clear()
  clusterOf.clear()
  armOf.clear()
  clusters.length = 0
  midblocks.length = 0
  jnodes.length = 0
  clusterSignal.length = 0

  return { junctions, trimStart, trimEnd, stopEnd, median, walkBlock, trimMap, stopMap, medianIds, floorStats }
}

/**
 * 交差点の常駐形（SoA / CSR）。
 * 23区全域では交差点約13万件・腕約44万本あり、素のオブジェクト＋number[] のままだと
 * 腕オブジェクトと配列の管理領域だけで数百MBになる。中心・床（ring）・角（corners）・
 * 腕の数値を型付き配列に詰め、読む側には軽いビュー（JunctionView / JunctionArmView）を返す。
 * 座標・寸法は Float32（エッジの折れ線と同じ精度。判定・描画への影響は1mm未満）。
 * 停止線（stopEnd）は詰める前の値から計算済みなので、MOB の停止位置は変わらない
 */
interface JunctionStore {
  edges: Edge[]
  /** 中心 x, y, z（交差点ごと） */
  center: Float64Array
  /** bit0 = signal、bit1 = midblock */
  flags: Uint8Array
  ringStart: Int32Array
  ringData: Float32Array
  cornerStart: Int32Array
  cornerData: Float32Array
  armStart: Int32Array
  armEdge: Int32Array
  /** bit0 = atStart、bit1 = tactile（点字ブロックを置いてよい） */
  armFlags: Uint8Array
  /** 腕ごと hw, walk, mouth, cw0, cw1, stop, stopLat0, stopLat1 */
  armVals: Float32Array
}

class JunctionArmView implements JunctionArm {
  private store: JunctionStore
  private i: number
  constructor(store: JunctionStore, i: number) {
    this.store = store
    this.i = i
  }
  get edge(): Edge {
    return this.store.edges[this.store.armEdge[this.i]]
  }
  get atStart(): boolean {
    return (this.store.armFlags[this.i] & 1) !== 0
  }
  get tactile(): boolean {
    return (this.store.armFlags[this.i] & 2) !== 0
  }
  get hw(): number {
    return this.store.armVals[this.i * 8]
  }
  get walk(): number {
    return this.store.armVals[this.i * 8 + 1]
  }
  get mouth(): number {
    return this.store.armVals[this.i * 8 + 2]
  }
  get cw0(): number {
    return this.store.armVals[this.i * 8 + 3]
  }
  get cw1(): number {
    return this.store.armVals[this.i * 8 + 4]
  }
  get stop(): number {
    return this.store.armVals[this.i * 8 + 5]
  }
  get stopLat0(): number {
    return this.store.armVals[this.i * 8 + 6]
  }
  get stopLat1(): number {
    return this.store.armVals[this.i * 8 + 7]
  }
}

class JunctionView implements Junction {
  private store: JunctionStore
  private i: number
  constructor(store: JunctionStore, i: number) {
    this.store = store
    this.i = i
  }
  get x(): number {
    return this.store.center[this.i * 3]
  }
  get y(): number {
    return this.store.center[this.i * 3 + 1]
  }
  get z(): number {
    return this.store.center[this.i * 3 + 2]
  }
  get ring(): Float32Array {
    return this.store.ringData.subarray(this.store.ringStart[this.i], this.store.ringStart[this.i + 1])
  }
  get corners(): Float32Array {
    return this.store.cornerData.subarray(this.store.cornerStart[this.i], this.store.cornerStart[this.i + 1])
  }
  get arms(): JunctionArm[] {
    const out: JunctionArm[] = []
    for (let k = this.store.armStart[this.i]; k < this.store.armStart[this.i + 1]; k++) {
      out.push(new JunctionArmView(this.store, k))
    }
    return out
  }
  get signal(): boolean {
    return (this.store.flags[this.i] & 1) !== 0
  }
  get midblock(): boolean {
    return (this.store.flags[this.i] & 2) !== 0
  }
}

function packJunctions(net: RoadNetwork, raw: RawJunction[]): Junction[] {
  const gen = packJunctionsSteps(net, raw)
  let r = gen.next()
  while (!r.done) r = gen.next()
  return r.value
}

function* packJunctionsSteps(
  net: RoadNetwork,
  raw: RawJunction[],
): Generator<void, Junction[], void> {
  const n = raw.length
  // armEdge は「腕に出てくるエッジだけの配列」の添字にする。net.edges の
  // 添字にすると、走行中の常駐破棄（evictEdges で配列が詰め直される）で
  // 別のエッジを引いてしまうため（連続走行化）。全域IDを添字に使うのも
  // 部分構築では添字≠全域IDで落ちる（2026-12-24 起動失敗の原因）
  const storeEdges: Edge[] = []
  const indexOf = new Map<number, number>()
  let scan = 0
  for (const j of raw) {
    if (++scan % 2000 === 0) yield
    for (const a of j.arms) {
      if (!indexOf.has(a.edge.id)) {
        indexOf.set(a.edge.id, storeEdges.length)
        storeEdges.push(a.edge)
      }
    }
  }
  let ringTotal = 0, cornerTotal = 0, armTotal = 0
  for (const j of raw) {
    ringTotal += j.ring.length
    cornerTotal += j.corners.length
    armTotal += j.arms.length
  }
  const store: JunctionStore = {
    edges: storeEdges,
    center: new Float64Array(n * 3),
    flags: new Uint8Array(n),
    ringStart: new Int32Array(n + 1),
    ringData: new Float32Array(ringTotal),
    cornerStart: new Int32Array(n + 1),
    cornerData: new Float32Array(cornerTotal),
    armStart: new Int32Array(n + 1),
    armEdge: new Int32Array(armTotal),
    armFlags: new Uint8Array(armTotal),
    armVals: new Float32Array(armTotal * 8),
  }
  for (let i = 0; i < raw.length; i++) {
    if (i % 2000 === 1999) yield
    const j = raw[i]
    store.center[i * 3] = j.x
    store.center[i * 3 + 1] = j.y
    store.center[i * 3 + 2] = j.z
    store.flags[i] = (j.signal ? 1 : 0) | (j.midblock ? 2 : 0)
    store.ringStart[i + 1] = store.ringStart[i] + j.ring.length
    store.ringData.set(j.ring, store.ringStart[i])
    store.cornerStart[i + 1] = store.cornerStart[i] + j.corners.length
    store.cornerData.set(j.corners, store.cornerStart[i])
    store.armStart[i + 1] = store.armStart[i] + j.arms.length
    j.arms.forEach((a, k) => {
      const ai = store.armStart[i] + k
      store.armEdge[ai] = indexOf.get(a.edge.id) ?? -1
      store.armFlags[ai] = (a.atStart ? 1 : 0) | (a.tactile ? 2 : 0)
      store.armVals.set([a.hw, a.walk, a.mouth, a.cw0, a.cw1, a.stop, a.stopLat0, a.stopLat1], ai * 8)
    })
    // 詰め終わった素のデータは順に手放す（詰め直しのピークで両方を抱えない）
    j.ring = []
    j.corners = []
    j.arms = []
  }
  return raw.map((_, i) => new JunctionView(store, i))
}

/**
 * 点が交差点の床・横断歩道の中かの判定（格子で引く）。計算の作業用データを抱えないよう独立させる。
 * 多角形（床と横断歩道の範囲）と格子はどちらも型付き配列の CSR で持つ
 * （以前は多角形ごとの number[] と Map<number, number[]> で、23区全域では数十MBの管理領域があった）。
 * floor = 交差点の床そのものか。y0〜y1 は床の高さの範囲で、高さつき判定 containsJunctionAt に使う
 */
function buildContainment(junctions: Junction[]): Pick<JunctionData, 'contains' | 'containsJunction' | 'containsJunctionAt'> {
  const CELL = 40
  // まず多角形の数と座標の総数を数える（確保を1回で済ませる）
  let polyCount = 0
  let coordCount = 0
  for (const j of junctions) {
    if (j.ring.length >= 9) {
      polyCount++
      coordCount += (j.ring.length / 3) * 2
    }
    for (const a of j.arms) {
      if (a.cw1 <= a.cw0) continue
      polyCount++
      coordCount += 8
    }
  }
  const coords = new Float32Array(coordCount)
  const polyStart = new Int32Array(polyCount + 1)
  const polyFloor = new Uint8Array(polyCount)
  const polyY0 = new Float32Array(polyCount)
  const polyY1 = new Float32Array(polyCount)
  let pi = 0
  let ci = 0
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  const addPoly = (floor: boolean, y0: number, y1: number, write: (put: (x: number, z: number) => void) => void) => {
    polyStart[pi] = ci
    polyFloor[pi] = floor ? 1 : 0
    polyY0[pi] = y0
    polyY1[pi] = y1
    pi++
    write((x, z) => {
      coords[ci++] = x
      coords[ci++] = z
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    })
  }
  for (const j of junctions) {
    const ring = j.ring
    if (ring.length >= 9) {
      let y0 = Infinity, y1 = -Infinity
      for (let i = 1; i < ring.length; i += 3) {
        if (ring[i] < y0) y0 = ring[i]
        if (ring[i] > y1) y1 = ring[i]
      }
      addPoly(!j.midblock, y0, y1, (put) => {
        for (let i = 0; i < ring.length; i += 3) put(ring[i], ring[i + 2])
      })
    }
    for (const a of j.arms) {
      if (a.cw1 <= a.cw0) continue
      const w = a.hw + a.walk
      const p0 = offsetAt(a.edge, a.atStart, a.cw0, -w), p1 = offsetAt(a.edge, a.atStart, a.cw1, -w)
      const p2 = offsetAt(a.edge, a.atStart, a.cw1, w), p3 = offsetAt(a.edge, a.atStart, a.cw0, w)
      addPoly(false, j.y, j.y, (put) => {
        put(p0.x, p0.z); put(p1.x, p1.z); put(p2.x, p2.z); put(p3.x, p3.z)
      })
    }
  }
  polyStart[polyCount] = ci
  // 格子（CSR）: 多角形を、縁から4m広げた範囲の升目へ登録する
  if (!polyCount) minX = maxX = minZ = maxZ = 0
  const gx0 = Math.floor((minX - 4) / CELL), gz0 = Math.floor((minZ - 4) / CELL)
  const gw = Math.floor((maxX + 4) / CELL) - gx0 + 1
  const gh = Math.floor((maxZ + 4) / CELL) - gz0 + 1
  const eachCell = (fn: (cell: number, poly: number) => void) => {
    for (let p = 0; p < polyCount; p++) {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (let i = polyStart[p]; i < polyStart[p + 1]; i += 2) {
        if (coords[i] < x0) x0 = coords[i]
        if (coords[i] > x1) x1 = coords[i]
        if (coords[i + 1] < z0) z0 = coords[i + 1]
        if (coords[i + 1] > z1) z1 = coords[i + 1]
      }
      for (let gx = Math.floor((x0 - 4) / CELL); gx <= Math.floor((x1 + 4) / CELL); gx++) {
        for (let gz = Math.floor((z0 - 4) / CELL); gz <= Math.floor((z1 + 4) / CELL); gz++) {
          fn((gx - gx0) * gh + (gz - gz0), p)
        }
      }
    }
  }
  const cellStart = new Int32Array(gw * gh + 1)
  eachCell((c) => cellStart[c + 1]++)
  for (let i = 0; i < gw * gh; i++) cellStart[i + 1] += cellStart[i]
  const cellItems = new Int32Array(cellStart[gw * gh])
  const fill = cellStart.slice(0, gw * gh)
  eachCell((c, p) => {
    cellItems[fill[c]++] = p
  })
  const inPoly = (p: number, x: number, z: number, pad: number) => {
    // 凸多角形とは限らない（横断歩道の四角は凸）。偶奇判定＋縁からの距離
    let inside = false
    const s = polyStart[p]
    const n = (polyStart[p + 1] - s) / 2
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = coords[s + i * 2], zi = coords[s + i * 2 + 1]
      const xj = coords[s + j * 2], zj = coords[s + j * 2 + 1]
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
      if (pad > 0 && segDist(x, z, xi, zi, xj, zj) < pad) return true
    }
    return inside
  }
  /** 点の升目にある多角形の範囲（cellItems の [開始, 終了)。範囲外は空） */
  const cellRange = (x: number, z: number): [number, number] => {
    const gx = Math.floor(x / CELL) - gx0
    const gz = Math.floor(z / CELL) - gz0
    if (gx < 0 || gz < 0 || gx >= gw || gz >= gh) return [0, 0]
    const c = gx * gh + gz
    return [cellStart[c], cellStart[c + 1]]
  }
  const contains = (x: number, z: number, pad = 0) => {
    const [s, e] = cellRange(x, z)
    for (let k = s; k < e; k++) if (inPoly(cellItems[k], x, z, pad)) return true
    return false
  }
  const containsJunction = (x: number, z: number, pad = 0) => {
    const [s, e] = cellRange(x, z)
    for (let k = s; k < e; k++) {
      const p = cellItems[k]
      if (polyFloor[p] && inPoly(p, x, z, pad)) return true
    }
    return false
  }
  const containsJunctionAt = (x: number, z: number, y: number, pad = 0) => {
    const [s, e] = cellRange(x, z)
    for (let k = s; k < e; k++) {
      const p = cellItems[k]
      if (!polyFloor[p] || y < polyY0[p] - 1.5 || y > polyY1[p] + 1.5) continue
      if (inPoly(p, x, z, pad)) return true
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
/**
 * 走行中に追加したエッジの沿道判定用上書き層（連続走行化）。
 * 土台の CSR は作り直さず、追加分だけ升目→(エッジID, 区間番号) の並びで持つ。
 * 遠ざかった升目は evictRoadSegCells で捨てる。破棄済みエッジの登録は
 * roadsideBlock 側で ID引きが外れたら飛ばす。
 */
const roadSegOverlay = new WeakMap<RoadNetwork, Map<number, number[]>>()
const roadSegCellKey = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)

/** 追加したエッジを沿道判定の索引へ足す（土台が未構築なら何もしない=初回構築に含まれる） */
export function addRoadSegEdges(net: RoadNetwork, edges: Edge[]): void {
  if (!roadSegs.has(net)) return
  let overlay = roadSegOverlay.get(net)
  if (!overlay) roadSegOverlay.set(net, (overlay = new Map()))
  for (const e of edges) {
    if (e.kind === 'motorway' || e.kind === 'service' || e.tunnel || e.bridge || e.pointCount < 2) continue
    const pad = e.width / 2 + (e.oneway ? MEDIAN_GAP_MAX : 0)
    for (let i = 0; i < e.pointCount - 1; i++) {
      const ax = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / ROAD_CELL)
      const bx = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / ROAD_CELL)
      const az = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / ROAD_CELL)
      const bz = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / ROAD_CELL)
      for (let gx = ax; gx <= bx; gx++) {
        for (let gz = az; gz <= bz; gz++) {
          const k = roadSegCellKey(gx, gz)
          const l = overlay.get(k)
          if (l) l.push(e.id, i)
          else overlay.set(k, [e.id, i])
        }
      }
    }
  }
}

/** 中心から keepRadius より遠い上書き層の升目を捨てる */
export function evictRoadSegCells(
  net: RoadNetwork,
  x: number,
  z: number,
  keepRadius: number,
): void {
  const overlay = roadSegOverlay.get(net)
  if (!overlay) return
  for (const k of [...overlay.keys()]) {
    const gx = Math.floor(k / 65536) - 32768
    const gz = (k % 65536) - 32768
    const cx = (gx + 0.5) * ROAD_CELL
    const cz = (gz + 0.5) * ROAD_CELL
    if (Math.hypot(cx - x, cz - z) > keepRadius + ROAD_CELL) overlay.delete(k)
  }
}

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
  let rights: { e: Edge; ux: number; uz: number; gap: number }[] | null = null
  // 土台の CSR と、走行中に追加した分の上書き層の両方を見る。
  // 破棄済みエッジの登録は ID引きが外れるので飛ばす
  const pairs: [number, number][] = []
  if (gx >= 0 && gz >= 0 && gx < ix.w && gz < ix.h) {
    const c = gx * ix.h + gz
    for (let k = ix.start[c]; k < ix.start[c + 1]; k++) pairs.push([ix.edge[k], ix.seg[k]])
  }
  const overlay = roadSegOverlay.get(net)?.get(
    roadSegCellKey(Math.floor(x / ROAD_CELL), Math.floor(z / ROAD_CELL)),
  )
  if (overlay) for (let k = 0; k < overlay.length; k += 2) pairs.push([overlay[k], overlay[k + 1]])
  for (const [eid, i] of pairs) {
    const e = net.edgeById(eid)
    if (!e) continue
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
function* findMediansSteps(
  net: RoadNetwork,
  area?: JunctionArea,
): Generator<void, { median: Uint8Array; medianIds: number[] | null }, void> {
  const edges = net.edges
  const median = new Uint8Array(net.edgeIdCapacity)
  const CELL = 40
  const cand: Edge[] = []
  let scan0 = 0
  for (const e of edges) {
    if (++scan0 % 4000 === 0) yield
    if (e.oneway && e.kind !== 'motorway' && !e.tunnel && e.pointCount >= 2 && edgeNearFocus(net, e, 100, area)) {
      cand.push(e)
    }
  }
  // 区間の格子は型付き配列の CSR で作る（以前は Map<number, number[]> で、
  // 交差点データ構築の最後に大きな一時ヒープを作っていた。升目内の並びは従来と同じ）
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const e of cand) {
    minX = Math.min(minX, e.cx - e.radius); maxX = Math.max(maxX, e.cx + e.radius)
    minZ = Math.min(minZ, e.cz - e.radius); maxZ = Math.max(maxZ, e.cz + e.radius)
  }
  if (!cand.length) return { median, medianIds: area ? [] : null }
  const gx0 = Math.floor(minX / CELL), gz0 = Math.floor(minZ / CELL)
  const gw = Math.floor(maxX / CELL) - gx0 + 1
  const gh = Math.floor(maxZ / CELL) - gz0 + 1
  function* eachSteps(
    fn: (cell: number, ei: number, e: Edge, i: number) => void,
  ): Generator<void, void, void> {
    for (let ei = 0; ei < cand.length; ei++) {
      if (ei % 1000 === 999) yield
      const e = cand[ei]
      for (let i = 0; i < e.pointCount - 1; i++) {
        const x0 = Math.floor(Math.min(e.xs[i], e.xs[i + 1]) / CELL) - gx0
        const x1 = Math.floor(Math.max(e.xs[i], e.xs[i + 1]) / CELL) - gx0
        const z0 = Math.floor(Math.min(e.zs[i], e.zs[i + 1]) / CELL) - gz0
        const z1 = Math.floor(Math.max(e.zs[i], e.zs[i + 1]) / CELL) - gz0
        for (let gx = x0; gx <= x1; gx++) {
          for (let gz = z0; gz <= z1; gz++) fn(gx * gh + gz, ei, e, i)
        }
      }
    }
  }
  const cellStart = new Int32Array(gw * gh + 1)
  yield* eachSteps((c) => cellStart[c + 1]++)
  for (let i = 0; i < gw * gh; i++) cellStart[i + 1] += cellStart[i]
  const cellItems = new Int32Array(cellStart[gw * gh] * 2)
  const fill = cellStart.slice(0, gw * gh)
  yield* eachSteps((c, ei, _e, i) => {
    const k = fill[c]++ * 2
    // 全域IDではなく cand の添字（部分構築では添字≠全域ID）
    cellItems[k] = ei
    cellItems[k + 1] = i
  })
  let scan = 0
  for (const e of cand) {
    if (++scan % 200 === 0) yield
    if (e.length < 20) continue
    const hw = e.width / 2
    let total = 0, left = 0, right = 0
    for (let s = 5; s <= e.length - 5; s += 10) {
      const p = pointAt(e, true, s)
      const rx = -p.dz, rz = p.dx
      total++
      let hitL = false, hitR = false
      const gx = Math.floor(p.x / CELL) - gx0, gz = Math.floor(p.z / CELL) - gz0
      for (let ax = -1; ax <= 1; ax++) {
        for (let az = -1; az <= 1; az++) {
          const cx = gx + ax, cz = gz + az
          if (cx < 0 || cz < 0 || cx >= gw || cz >= gh) continue
          const cell = cx * gh + cz
          for (let k = cellStart[cell] * 2; k < cellStart[cell + 1] * 2; k += 2) {
            const o = cand[cellItems[k]]
            if (o === e) continue
            const i = cellItems[k + 1]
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
  return { median, medianIds: area ? cand.map((e) => e.id) : null }
}
