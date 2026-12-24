/**
 * network.bin から道路網イメージを直接作る（初回起動・地図更新後・事前生成用）。
 *
 * 結果は「RoadNetwork(simOnly) → TrafficSim×3 → compactForSimulation()」で得られる値と
 * 全区画でバイト一致する（tools/test-r3-sim-image.ts）。違いは作り方だけで、
 * 有向エッジ342万本ぶんの Edge オブジェクトを経由しない。
 *
 * 規則を二重に持たないため、道路網の意味を決める処理は network.ts のものをそのまま使う。
 *   - 首都高の中心線（JCT・ランプのずらし）: 首都高とその周りの道路だけの小さな RoadNetwork を作る
 *   - 信号・一時停止・方向規制: 点の近くで終わるエッジだけを取り出して assignControls() へ渡す
 *   - 密度・渋滞・出現の表: できあがった道路網に対して各モジュールの関数を呼ぶ
 * ここで書き直しているのは、折れ線・長さ・つながりの組み立てと停止線（stopLines.ts）だけ。
 */
import { Edge, NO_TURN_BANS, RoadNetwork, type EdgeData, type PointData, type RoadKind, type TurnData } from '../network.ts'
import { NETWORK_KINDS } from '../networkCodec.ts'
import { edgeGeom, trafficPools, type TrafficMode } from '../traffic.ts'
import { buildDensityStatics, trafficSliceTable } from '../density.ts'
import { congestionGeom } from '../congestion.ts'
import { FLAT_BRIDGE, FLAT_LINK, FLAT_ONEWAY, FLAT_TUNNEL, decodeFlatNetwork, type FlatNetwork } from './flatNetwork.ts'
import { computeStopLines } from './stopLines.ts'
import { STATE_BANS, STATE_INNER_SIGNAL, STATE_SIM, STATE_STOP_SIGN, SimRoadNetwork, type SimStore } from './simNetwork.ts'
import type { SimArray, SimImage } from './simImage.ts'

export interface BuildSimImageOptions {
  /** イベント地点の候補にしてよい所か（立体の建物がある地域か）。省略時は全域 */
  isEventArea?: (x: number, z: number) => boolean
  /** 工程が終わるたびに呼ぶ（計測用）。input / output は扱った件数 */
  onPhase?: (name: string, input: number, output: number) => void
}

const MOTORWAY = 0, SERVICE = 6
/**
 * assignControls が点からエッジの終点を探す半径（m。network.ts の実際の値に1m足したもの）。
 * 信号 = 14m（交差点の点）と 40m（進入路の停止線の位置にある点）、一時停止 = 24m、方向規制 = 32m
 */
const CONTROL_REACH = { signal: 41, stop: 25, turn: 33 } as const
/** alignRamps がつなぎ目からたどる距離（211m）と、その前後の中心線のずれの余裕 */
const RAMP_WALK = 320

export function buildSimImage(input: Uint8Array, opts: BuildSimImageOptions = {}): SimImage {
  const phase = opts.onPhase ?? (() => {})
  const flat = decodeFlatNetwork(input)
  phase('decode', input.length, flat.edgeCount)
  const E = flat.edgeCount

  // ---- 首都高の中心線（元の処理をそのまま使う） ----
  const motorway = motorwayEdges(flat)
  phase('motorway-align', flat.xs.length, motorway.size)

  // ---- 折れ線・長さ・範囲。逆向きのエッジは一般道の対面通行だけに付く ----
  const fwdStart = new Uint32Array(E + 1)
  for (let i = 0; i < E; i++) {
    fwdStart[i + 1] = fwdStart[i] + (motorway.get(i)?.pointCount ?? flat.ptStart[i + 1] - flat.ptStart[i])
  }
  const P = fwdStart[E]
  const xs = new Float32Array(P), ys = new Float32Array(P), zs = new Float32Array(P)
  for (let i = 0, run = 0; i <= E; i++) {
    // 首都高以外は点の数が変わらないので、続いている分をまとめて写す
    const m = i < E ? motorway.get(i) : undefined
    if (i < E && !m) continue
    const a = flat.ptStart[run], b = flat.ptStart[i]
    xs.set(flat.xs.subarray(a, b), fwdStart[run])
    ys.set(flat.ys.subarray(a, b), fwdStart[run])
    zs.set(flat.zs.subarray(a, b), fwdStart[run])
    if (m) {
      xs.set(m.xs, fwdStart[i])
      ys.set(m.ys, fwdStart[i])
      zs.set(m.zs, fwdStart[i])
    }
    run = i + 1
  }
  flat.xs = flat.ys = flat.zs = new Float32Array(0)
  const fwdLength = new Float64Array(E), fwdCum = new Float32Array(P)
  const isGround = new Uint8Array(E)
  const reverseId = new Int32Array(E).fill(-1)
  let A = E
  let reversePoints = 0
  for (let i = 0; i < E; i++) {
    const m = motorway.get(i)
    if (m) {
      fwdCum.set(m.cum, fwdStart[i])
      fwdLength[i] = m.length
      continue
    }
    let len = 0
    for (let p = fwdStart[i] + 1; p < fwdStart[i + 1]; p++) {
      len += Math.hypot(xs[p] - xs[p - 1], zs[p] - zs[p - 1])
      fwdCum[p] = len
    }
    fwdLength[i] = Math.max(len, 0.01)
    // 一般道は motorway 以外の全種類（buildGround と同じ条件）
    if (flat.kind[i] === MOTORWAY || fwdLength[i] < 1) continue
    isGround[i] = 1
    if (flat.flags[i] & FLAT_ONEWAY) continue
    reverseId[i] = A++
    reversePoints += fwdStart[i + 1] - fwdStart[i]
  }
  const reverseOf = new Int32Array(A - E)
  for (let i = 0; i < E; i++) if (reverseId[i] >= 0) reverseOf[reverseId[i] - E] = i
  const ptStart = new Uint32Array(A + 1)
  ptStart.set(fwdStart)
  const cum = new Float32Array(P + reversePoints)
  cum.set(fwdCum)
  const length = new Float64Array(A)
  length.set(fwdLength)
  // 中心と半径は、分割の表・密度セルの計算が元の精度（倍精度）を使うので、最後に単精度へ落とす
  const cx = new Float64Array(A), cz = new Float64Array(A), radius = new Float64Array(A)
  for (let i = 0; i < E; i++) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let p = fwdStart[i]; p < fwdStart[i + 1]; p++) {
      if (xs[p] < x0) x0 = xs[p]
      if (xs[p] > x1) x1 = xs[p]
      if (zs[p] < z0) z0 = zs[p]
      if (zs[p] > z1) z1 = zs[p]
    }
    const m = motorway.get(i)
    cx[i] = m ? m.cx : (x0 + x1) / 2
    cz[i] = m ? m.cz : (z0 + z1) / 2
    radius[i] = m ? m.radius : Math.hypot(x1 - x0, z1 - z0) / 2
  }
  for (let r = E, w = P; r < A; r++) {
    const i = reverseOf[r - E]
    cx[r] = cx[i]
    cz[r] = cz[i]
    radius[r] = radius[i]
    // 逆からたどると丸めの順が変わるので、長さは元の向きを使い回さず測り直す
    let len = 0
    w++
    for (let p = fwdStart[i + 1] - 2; p >= fwdStart[i]; p--, w++) {
      len += Math.hypot(xs[p] - xs[p + 1], zs[p] - zs[p + 1])
      cum[w] = len
    }
    length[r] = Math.max(len, 0.01)
    ptStart[r + 1] = w
  }
  phase('polyline', P, cum.length)

  // ---- つながり（next / prev）。buildGround と同じ順に並べる ----
  const from = (id: number) => (id < E ? flat.from[id] : flat.to[reverseOf[id - E]])
  const to = (id: number) => (id < E ? flat.to[id] : flat.from[reverseOf[id - E]])
  const { nextStart, nextIds, prevStart, prevIds } = linkEdges(flat, isGround, reverseId, A, from, to)
  phase('links', A, nextIds.length)

  // ---- 信号・一時停止・方向規制（元の処理を、点の近くのエッジだけに適用する） ----
  const state = new Uint8Array(A)
  for (let i = 0; i < E; i++) {
    if (isGround[i] || (flat.kind[i] === MOTORWAY && flat.flags[i] & FLAT_ONEWAY)) state[i] = STATE_SIM
    if (reverseId[i] >= 0) state[reverseId[i]] = STATE_SIM
  }
  const shape: BuildShape = { flat, E, A, ptStart, xs, zs, cum, length, reverseId, reverseOf, nextStart, nextIds, prevStart, prevIds, state, from, to }
  const controls = new ControlNetwork(shape)
  const touchedCount = controls.run()
  const signal = new Int8Array(A).fill(-1)
  const signalGroup = new Int32Array(A).fill(-1)
  const signalRow = new Int32Array(A).fill(-1)
  const sigOffset: number[] = [], sigGreen: number[] = [], sigStart: number[] = []
  const banEdge: number[] = [], banTo: number[] = [], banT0: number[] = [], banT1: number[] = []
  const stopSign = new Uint8Array(A), innerSignal = new Uint8Array(A), signalled = new Uint8Array(A)
  for (const e of controls.touchedInOrder()) {
    signal[e.id] = e.signal
    signalGroup[e.id] = e.signalGroup
    if (e.signalOffset !== 0 || e.signalGreen !== 26 || e.signalStart !== -1) {
      signalRow[e.id] = sigOffset.length
      sigOffset.push(e.signalOffset)
      sigGreen.push(e.signalGreen)
      sigStart.push(e.signalStart)
    }
    if (e.stopSign) state[e.id] |= STATE_STOP_SIGN
    if (e.innerSignal) state[e.id] |= STATE_INNER_SIGNAL
    stopSign[e.id] = e.stopSign ? 1 : 0
    innerSignal[e.id] = e.innerSignal ? 1 : 0
    signalled[e.id] = e.signal >= 0 || e.innerSignal ? 1 : 0
    if (e.turnBans.length) state[e.id] |= STATE_BANS
    for (const b of e.turnBans) {
      banEdge.push(e.id)
      banTo.push(b.to)
      banT0.push(b.t ? b.t[0] : -1)
      banT1.push(b.t ? b.t[1] : -1)
    }
  }
  const info = { origin: { lat: 0, lon: 0 }, turnRulesApplied: controls.turnRulesApplied, signalStats: controls.signalStats }
  controls.release()
  flat.points = []
  flat.turns = []
  phase('signals-rules', touchedCount, sigOffset.length)

  // ---- 停止線 ----
  const stopLine = computeStopLines({
    ...flat, allEdgeCount: A, length, reverseId, ptStart, xs, ys, zs, cum, signalled, stopSign, innerSignal,
  })
  phase('stop-lines', E, A)

  // ---- 道路網にして、残りの表は各モジュールの関数で作る ----
  const width = new Float32Array(E)
  for (let i = 0; i < E; i++) width[i] = flat.widthCm[i] / 100
  const store: SimStore = {
    from: flat.from, to: flat.to, kind: flat.kind, flags: flat.flags, lanes: flat.lanes, width, limit: flat.limit,
    reverseId, reverseOf, state, length, cx, cz, radius, signal, signalGroup, signalRow,
    signalOffset: Float64Array.from(sigOffset), signalGreen: Float64Array.from(sigGreen), signalStart: Float64Array.from(sigStart),
    ptStart, nextStart, nextIds, prevStart, prevIds,
    banEdge: Int32Array.from(banEdge), banTo: Int32Array.from(banTo), banT0: Int16Array.from(banT0), banT1: Int16Array.from(banT1),
    xs, ys, zs, cum,
  }
  const net = new SimRoadNetwork(store, info)
  const sections: Record<string, SimArray> = {}
  const add = (prefix: string, arrays: object, skip: readonly string[] = []): void => {
    for (const [k, v] of Object.entries(arrays)) if (ArrayBuffer.isView(v) && !skip.includes(k)) sections[prefix + k] = v as SimArray
  }
  const geom = edgeGeom(net)
  phase('edge-geometry', A, A)
  sections.slice = trafficSliceTable(net)
  phase('traffic-slices', A, A)
  let poolSize = 0
  for (const mode of ['motorway', 'ground', 'bicycle'] as TrafficMode[]) {
    const pools = trafficPools(net, mode)
    poolSize += pools.pool.length
    add(`pool.${mode}.`, pools, pools.entries === pools.pool ? ['entries'] : [])
    if (mode !== 'bicycle') add(`density.${mode}.`, buildDensityStatics(net, pools.pool, mode))
  }
  phase('spawn-density', A, poolSize)
  add('congestion.', congestionGeom(net), ['length'])
  phase('congestion-geometry', A, A)

  // ---- 抜き打ちイベントの候補（道路ごと。サーバーの従来の条件と同じ） ----
  const eventIds: number[] = [], eventName: number[] = [], names: string[] = []
  const nameIndex = new Map<string, number>()
  for (let i = 0; i < E; i++) {
    if (!isGround[i] || flat.kind[i] === SERVICE || flat.flags[i] & (FLAT_LINK | FLAT_TUNNEL) || length[i] < 60) continue
    if (nextStart[i + 1] === nextStart[i]) continue
    if (opts.isEventArea && !opts.isEventArea(cx[i], cz[i])) continue
    const name = flat.strings[flat.nameId[i]] || flat.strings[flat.refId[i]] || '一般道'
    let k = nameIndex.get(name)
    if (k === undefined) {
      nameIndex.set(name, (k = names.length))
      names.push(name)
    }
    eventIds.push(i)
    eventName.push(k)
  }
  sections['event.ids'] = Int32Array.from(eventIds)
  sections['event.name'] = Int32Array.from(eventName)
  sections['event.names'] = new TextEncoder().encode(JSON.stringify(names))
  phase('event-candidates', E, eventIds.length)

  add('geom.', geom)
  sections.stopLine = stopLine
  // 交通側の表と同じ値（長さ・中心・半径・信号）は geom.* の1本だけにする
  add('store.', store, ['length', 'cx', 'cz', 'radius', 'signal', 'signalGroup'])
  return {
    meta: { ...info, edges: E, allEdges: A, points: P, eventCandidates: eventIds.length },
    sections,
  }
}

// ---- 首都高の中心線 ----

/** 折れ線の点を [x, y, z, ...] で取り出す */
function pointsOf(flat: FlatNetwork, i: number): Float32Array {
  const a = flat.ptStart[i], n = flat.ptStart[i + 1] - a
  const pts = new Float32Array(n * 3)
  for (let j = 0; j < n; j++) {
    pts[j * 3] = flat.xs[a + j]
    pts[j * 3 + 1] = flat.ys[a + j]
    pts[j * 3 + 2] = flat.zs[a + j]
  }
  return pts
}

function edgeDataOf(flat: FlatNetwork, i: number): EdgeData {
  const f = flat.flags[i]
  return {
    id: i, from: flat.from[i], to: flat.to[i], pts: pointsOf(flat, i),
    lanes: flat.lanes[i], width: flat.widthCm[i] / 100, limit: flat.limit[i], kind: NETWORK_KINDS[flat.kind[i]],
    link: (f & FLAT_LINK) !== 0, oneway: (f & FLAT_ONEWAY) !== 0, bridge: (f & FLAT_BRIDGE) !== 0, tunnel: (f & FLAT_TUNNEL) !== 0,
    next: Array.from(flat.nextIds.subarray(flat.nextStart[i], flat.nextStart[i + 1])),
  }
}

/**
 * 首都高のエッジ（JCT・出入口で中心線をずらし終えたもの）。
 * ずらし方は周りの一般道にも依る（ランプが車道に重ならないようにする）ので、
 * 影響しうる道路だけを集めた小さな RoadNetwork を作り、alignJunctions / alignRamps をそのまま使う
 */
function motorwayEdges(flat: FlatNetwork): Map<number, Edge> {
  const E = flat.edgeCount
  const picked = new Uint8Array(E)
  const mw: { edge: Edge; id: number }[] = []
  /** 首都高の端のノード */
  const mwNode = new Set<number>()
  for (let i = 0; i < E; i++) {
    if (flat.kind[i] !== MOTORWAY) continue
    picked[i] = 1
    mw.push({ id: i, edge: new Edge(edgeDataOf(flat, i), true) })
    mwNode.add(flat.from[i]).add(flat.to[i])
  }
  if (!mw.length) return new Map()
  // 一般道とのつなぎ目
  const joint = new Set<number>()
  for (let i = 0; i < E; i++) {
    if (picked[i]) continue
    for (const n of [flat.from[i], flat.to[i]]) {
      if (!mwNode.has(n)) continue
      picked[i] = 1
      joint.add(n)
    }
  }
  // つなぎ目から RAMP_WALK 以内の首都高（両方向にたどる。分岐で止まらないので元の処理より広い）
  const at = new Map<number, Edge[]>()
  for (const { edge } of mw) {
    for (const n of [edge.from, edge.to]) {
      const l = at.get(n)
      if (l) l.push(edge)
      else at.set(n, [edge])
    }
  }
  const dist = new Map<number, number>()
  const queue = [...joint]
  for (const n of queue) dist.set(n, 0)
  const near = new Set<Edge>()
  for (let q = 0; q < queue.length; q++) {
    const d = dist.get(queue[q])!
    for (const e of at.get(queue[q]) ?? []) {
      near.add(e)
      const other = e.from === queue[q] ? e.to : e.from
      if (d + e.length < RAMP_WALK && d + e.length < (dist.get(other) ?? Infinity)) {
        dist.set(other, d + e.length)
        queue.push(other)
      }
    }
  }
  // その周り 2〜3 升（40m升）にかかる道路を拾う（alignRamps は1升。ずらしの分だけ広く取る）
  const CELL = 40
  const cells = new Set<number>()
  const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
  for (const e of near) {
    for (let i = 0; i < e.pointCount - 1; i++) {
      const n = Math.max(1, Math.ceil(Math.hypot(e.xs[i + 1] - e.xs[i], e.zs[i + 1] - e.zs[i]) / CELL))
      for (let k = 0; k <= n; k++) {
        const gx = Math.floor((e.xs[i] + ((e.xs[i + 1] - e.xs[i]) * k) / n) / CELL)
        const gz = Math.floor((e.zs[i] + ((e.zs[i + 1] - e.zs[i]) * k) / n) / CELL)
        if (k > 0 && k < n && cells.has(key(gx, gz)) && cells.has(key(gx + 3, gz + 3)) && cells.has(key(gx - 3, gz - 3))) continue
        for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) cells.add(key(gx + a, gz + b))
      }
    }
  }
  const { xs, zs } = flat
  for (let i = 0; i < E; i++) {
    if (picked[i] || flat.kind[i] === SERVICE || flat.flags[i] & FLAT_TUNNEL) continue
    const h = flat.widthCm[i] / 200
    for (let p = flat.ptStart[i]; p < flat.ptStart[i + 1] - 1 && !picked[i]; p++) {
      const x0 = Math.floor((Math.min(xs[p], xs[p + 1]) - h) / CELL), x1 = Math.floor((Math.max(xs[p], xs[p + 1]) + h) / CELL)
      const z0 = Math.floor((Math.min(zs[p], zs[p + 1]) - h) / CELL), z1 = Math.floor((Math.max(zs[p], zs[p + 1]) + h) / CELL)
      for (let gx = x0; gx <= x1 && !picked[i]; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          if (!cells.has(key(gx, gz))) continue
          picked[i] = 1
          break
        }
      }
    }
  }
  const edges: EdgeData[] = []
  for (let i = 0; i < E; i++) if (picked[i]) edges.push(edgeDataOf(flat, i))
  const mini = new RoadNetwork({ version: 1, origin: { lat: 0, lon: 0 }, edges, points: [] }, { simOnly: true, partial: true })
  const out = new Map<number, Edge>()
  for (const e of mini.edges) if (e.kind === 'motorway') out.set(e.id, e)
  return out
}

// ---- つながり ----

function linkEdges(
  flat: FlatNetwork, isGround: Uint8Array, reverseId: Int32Array, A: number,
  from: (id: number) => number, to: (id: number) => number,
): { nextStart: Uint32Array; nextIds: Int32Array; prevStart: Uint32Array; prevIds: Int32Array } {
  const E = flat.edgeCount
  /** 一般道エッジを buildGround の out と同じ順（道路ごとに元の向き・逆向き）で回す */
  const eachGround = (fn: (id: number) => void): void => {
    for (let i = 0; i < E; i++) {
      if (!isGround[i]) continue
      fn(i)
      if (reverseId[i] >= 0) fn(reverseId[i])
    }
  }
  // ノードごとの、そこから出ていくエッジ（CSR）
  const nodeStart = new Int32Array(flat.nodeCount + 2)
  eachGround((id) => { nodeStart[from(id) + 2]++ })
  for (let i = 2; i < nodeStart.length; i++) nodeStart[i] += nodeStart[i - 1]
  const nodeItems = new Int32Array(nodeStart[flat.nodeCount + 1])
  eachGround((id) => { nodeItems[nodeStart[from(id) + 1]++] = id })
  const eachLink = (fn: (a: number, b: number) => void): void => {
    eachGround((e) => {
      const node = to(e), back = from(e)
      const a = nodeStart[node], b = nodeStart[node + 1]
      // Uターンは、ほかに行き先がないときだけ
      let others = 0
      for (let k = a; k < b; k++) if (to(nodeItems[k]) !== back) others++
      for (let k = a; k < b; k++) {
        const c = nodeItems[k]
        if (c === e || (others > 0 && to(c) === back)) continue
        fn(e, c)
      }
    })
  }
  const nextStart = new Uint32Array(A + 1), prevStart = new Uint32Array(A + 1)
  // データに入っている next（首都高）が先、一般道のつながりが後
  for (let i = 0; i < E; i++) {
    nextStart[i + 1] = flat.nextStart[i + 1] - flat.nextStart[i]
    for (let k = flat.nextStart[i]; k < flat.nextStart[i + 1]; k++) {
      const t = flat.nextIds[k]
      if (t >= 0 && t < E) prevStart[t + 1]++
    }
  }
  eachLink((a, b) => { nextStart[a + 1]++; prevStart[b + 1]++ })
  for (let i = 0; i < A; i++) {
    nextStart[i + 1] += nextStart[i]
    prevStart[i + 1] += prevStart[i]
  }
  const nextIds = new Int32Array(nextStart[A]), prevIds = new Int32Array(prevStart[A])
  const nextAt = nextStart.slice(0, A), prevAt = prevStart.slice(0, A)
  for (let i = 0; i < E; i++) {
    for (let k = flat.nextStart[i]; k < flat.nextStart[i + 1]; k++) {
      const t = flat.nextIds[k]
      nextIds[nextAt[i]++] = t
      if (t >= 0 && t < E) prevIds[prevAt[t]++] = i
    }
  }
  eachLink((a, b) => {
    nextIds[nextAt[a]++] = b
    prevIds[prevAt[b]++] = a
  })
  return { nextStart, nextIds, prevStart, prevIds }
}

// ---- 信号・一時停止・方向規制 ----

interface BuildShape {
  flat: FlatNetwork
  E: number
  A: number
  ptStart: Uint32Array
  xs: Float32Array
  zs: Float32Array
  cum: Float32Array
  length: Float64Array
  reverseId: Int32Array
  reverseOf: Int32Array
  nextStart: Uint32Array
  nextIds: Int32Array
  prevStart: Uint32Array
  prevIds: Int32Array
  state: Uint8Array
  from: (id: number) => number
  to: (id: number) => number
}



/** assignControls が読み書きする項目だけを持つエッジ。信号などの結果はこのオブジェクトに残る */
class ControlEdge {
  readonly id: number
  readonly from: number
  readonly to: number
  readonly lanes: number
  readonly limit: number
  readonly width: number
  readonly kind: RoadKind
  readonly link: boolean
  readonly oneway: boolean
  readonly length: number
  signal = -1
  signalOffset = 0
  signalGreen = 26
  signalStart = -1
  signalGroup = -1
  innerSignal = false
  stopSign = false
  turnBans = NO_TURN_BANS
  private readonly s: BuildShape
  private readonly base: number
  // 大半のエッジは終点を見るだけなので、折れ線とつながりは使われたときに作る
  private _xs: Float32Array | null = null
  private _zs: Float32Array | null = null
  private _next: number[] | null = null
  private _prev: number[] | null = null

  constructor(s: BuildShape, id: number) {
    const base = id < s.E ? id : s.reverseOf[id - s.E]
    const f = s.flat
    this.s = s
    this.base = base
    this.id = id
    this.from = s.from(id)
    this.to = s.to(id)
    this.lanes = f.lanes[base]
    this.limit = f.limit[base]
    this.width = f.widthCm[base] / 100
    this.kind = NETWORK_KINDS[f.kind[base]]
    this.link = (f.flags[base] & FLAT_LINK) !== 0
    this.oneway = (f.flags[base] & FLAT_ONEWAY) !== 0
    this.length = s.length[id]
  }
  private line(a: Float32Array): Float32Array {
    const p = this.s.ptStart[this.base], q = this.s.ptStart[this.base + 1]
    return this.id === this.base ? a.subarray(p, q) : a.slice(p, q).reverse()
  }
  get xs(): Float32Array { return (this._xs ??= this.line(this.s.xs)) }
  get zs(): Float32Array { return (this._zs ??= this.line(this.s.zs)) }
  get cum(): Float32Array { return this.s.cum.subarray(this.s.ptStart[this.id], this.s.ptStart[this.id + 1]) }
  get next(): number[] {
    return (this._next ??= Array.from(this.s.nextIds.subarray(this.s.nextStart[this.id], this.s.nextStart[this.id + 1])))
  }
  get prev(): number[] {
    return (this._prev ??= Array.from(this.s.prevIds.subarray(this.s.prevStart[this.id], this.s.prevStart[this.id + 1])))
  }
  get name(): string { return this.s.flat.strings[this.s.flat.nameId[this.base]] || '' }
  get ref(): string { return this.s.flat.strings[this.s.flat.refId[this.base]] || '' }
  get pointCount(): number { return this.s.ptStart[this.id + 1] - this.s.ptStart[this.id] }
  get simLanes(): number { return this.oneway ? this.lanes : Math.max(1, Math.round(this.lanes / 2)) }
  segmentAt(s: number): number { return Edge.prototype.segmentAt.call(this as unknown as Edge, s) }
}

/** RoadNetwork.assignControls を、点の近くで終わるエッジだけに適用するための道路網 */
class ControlNetwork extends RoadNetwork {
  private shape: BuildShape | null
  private made = new Map<number, ControlEdge>()
  private readonly turnsToApply: TurnData[]

  constructor(shape: BuildShape) {
    super({ version: 1, origin: { lat: 0, lon: 0 }, edges: [], points: [] }, { simOnly: true })
    this.shape = shape
    this.turnsToApply = shape.flat.turns
    ;(this as unknown as { points: PointData[] }).points = shape.flat.points.filter((p) => p.kind === 'traffic_signals' || p.kind === 'stop')
  }

  /** 信号・規制を割り当てる。扱ったエッジの数を返す */
  run(): number {
    const ids = this.candidates()
    this.assignControls(ids.map((id) => this.allEdgeById(id)!), this.turnsToApply)
    return ids.length
  }

  touchedInOrder(): ControlEdge[] {
    return [...this.made.values()].sort((a, b) => a.id - b.id)
  }
  release(): void {
    this.made.clear()
    this.shape = null
  }

  override allEdgeById(id: number): Edge | undefined {
    let e = this.made.get(id)
    if (!e) {
      const s = this.shape
      if (!s || !(id >= 0 && id < s.A)) return undefined
      this.made.set(id, (e = new ControlEdge(s, id)))
    }
    return e as unknown as Edge
  }

  protected override eachEdgeTouching(nodes: ReadonlySet<number>, fn: (e: Edge) => void): void {
    const s = this.shape
    if (!s || nodes.size === 0) return
    for (let i = 0; i < s.E; i++) {
      if (nodes.has(s.flat.from[i]) || nodes.has(s.flat.to[i])) fn(this.allEdgeById(i)!)
    }
  }

  /**
   * 信号・一時停止・方向規制の点から CONTROL_REACH 以内で終わる一般道エッジ（buildGround の out と同じ順）。
   * 1本でも入ったノードは、そこへ入る全部のエッジを渡す（交差点ごとの処理が欠けないように）
   */
  private candidates(): number[] {
    const s = this.shape!
    const { ptStart, xs, zs, E, reverseId, state, flat } = s
    const C = 45
    const points = new Map<number, { x: number; z: number; r2: number }[]>()
    const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
    const put = (x: number, z: number, r: number): void => {
      const k = key(Math.floor(x / C), Math.floor(z / C))
      const l = points.get(k)
      if (l) l.push({ x, z, r2: r * r })
      else points.set(k, [{ x, z, r2: r * r }])
    }
    for (const p of this.points) put(p.x, p.z, p.kind === 'stop' ? CONTROL_REACH.stop : CONTROL_REACH.signal)
    for (const t of this.turnsToApply) put(t.x, t.z, CONTROL_REACH.turn)
    /** ノードごと: 0 = まだ見ていない、1 = 点の近く、2 = 遠い */
    const nodes = new Uint8Array(flat.nodeCount)
    const check = (p: number, node: number): void => {
      if (nodes[node] === 1) return
      const x = xs[p], z = zs[p]
      const gx = Math.floor(x / C), gz = Math.floor(z / C)
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const l = points.get(key(gx + a, gz + b))
          if (!l) continue
          for (const q of l) {
            const dx = q.x - x, dz = q.z - z
            if (dx * dx + dz * dz <= q.r2) {
              nodes[node] = 1
              return
            }
          }
        }
      }
      nodes[node] = 2
      seenAt[node] = p
    }
    // 同じノードに集まるエッジは端の座標も同じなので、同じ座標なら1回だけ調べる
    const seenAt = new Uint32Array(flat.nodeCount)
    const visit = (p: number, node: number): void => {
      if (nodes[node] === 2 && xs[p] === xs[seenAt[node]] && zs[p] === zs[seenAt[node]]) return
      check(p, node)
    }
    for (let i = 0; i < E; i++) {
      if (flat.kind[i] === MOTORWAY || !(state[i] & STATE_SIM)) continue
      visit(ptStart[i + 1] - 1, flat.to[i])
      if (reverseId[i] >= 0) visit(ptStart[i], flat.from[i])
    }
    const out: number[] = []
    for (let i = 0; i < E; i++) {
      if (flat.kind[i] === MOTORWAY || !(state[i] & STATE_SIM)) continue
      if (nodes[flat.to[i]] === 1) out.push(i)
      if (reverseId[i] >= 0 && nodes[flat.from[i]] === 1) out.push(reverseId[i])
    }
    return out
  }
}
