/**
 * サーバーの交通シミュレーション用の道路網。
 *
 * 値はすべて道路網イメージ（simImage.ts）の型付き配列にあり、エッジごとのオブジェクトは持たない。
 * RoadNetwork と同じ呼び方（allEdgeById・sample 等）ができるので、TrafficSim・SignalPriority・
 * CongestionTracker・配信の符号化はそのまま動く。エッジを Edge として引いたときだけ、
 * 番号と配列への参照を持つ小さな読み取り口（SimEdgeView）を作る。
 *
 * 逆向きのエッジは、元のエッジと同じ属性と逆順の折れ線なので、違う値（距離の累積・長さ・信号・
 * つながり）だけを別に持つ。構築後のネットワークは変更できない。
 */
import { RoadNetwork, inTime, type Edge, type RoadKind, type Sample, type SimCompactStats } from '../network.ts'
import { NETWORK_KINDS } from '../networkCodec.ts'

/** 有向エッジごとの状態（SimStore.state） */
export const STATE_SIM = 1
export const STATE_INNER_SIGNAL = 2
export const STATE_STOP_SIGN = 4
export const STATE_BANS = 8

/**
 * E = 道路の本数、A = 有向エッジの本数（A >= E。E 番以降が逆向き）、P = 元の道路の点の総数。
 * 折れ線の座標は元の道路の分だけ（ptStart[0..E] が座標と cum の両方の位置）で、
 * 逆向きは cum だけを続きに持つ
 */
export interface SimStore {
  // ---- 道路ごと（長さ E） ----
  from: Int32Array
  to: Int32Array
  kind: Uint8Array
  /** 1 = ランプ、2 = 一方通行、4 = 橋、8 = トンネル */
  flags: Uint8Array
  lanes: Uint16Array
  width: Float32Array
  limit: Uint16Array
  /** 逆向きのエッジの番号（-1 = なし） */
  reverseId: Int32Array
  /** 逆向き（番号 E + i）→ 元のエッジ（長さ A - E） */
  reverseOf: Int32Array
  // ---- 有向エッジごと（長さ A） ----
  state: Uint8Array
  length: Float64Array
  cx: Float32Array | Float64Array
  cz: Float32Array | Float64Array
  radius: Float32Array | Float64Array
  signal: Int8Array
  signalGroup: Int32Array
  /** 信号の値の行（-1 = 既定値のまま） */
  signalRow: Int32Array
  signalOffset: Float64Array
  signalGreen: Float64Array
  signalStart: Float64Array
  ptStart: Uint32Array
  nextStart: Uint32Array
  nextIds: Int32Array
  prevStart: Uint32Array
  prevIds: Int32Array
  // ---- 方向規制（エッジ番号順の行） ----
  banEdge: Int32Array
  banTo: Int32Array
  /** 時間帯（-1 = 終日） */
  banT0: Int16Array
  banT1: Int16Array
  // ---- 折れ線 ----
  xs: Float32Array
  ys: Float32Array
  zs: Float32Array
  cum: Float32Array
}

/** 引いたエッジの読み取り口を覚えておく数（超えたら捨てて作り直す。値は配列にあるので失われない） */
const VIEW_CACHE_MAX = 60_000

/** Edge と同じプロパティ名で SimStore を読む口 */
export class SimEdgeView {
  protected readonly s: SimStore
  id: number
  /** 属性を持つ元の道路の番号（逆向きでなければ id と同じ） */
  protected base: number

  constructor(s: SimStore, id: number) {
    this.s = s
    this.id = id
    this.base = id < s.from.length ? id : s.reverseOf[id - s.from.length]
  }
  /** 別のエッジを指し直す（全件を回すときにオブジェクトを作らないため） */
  moveTo(id: number): this {
    this.id = id
    this.base = id < this.s.from.length ? id : this.s.reverseOf[id - this.s.from.length]
    return this
  }

  get reversed(): boolean { return this.id !== this.base }
  get from(): number { return this.reversed ? this.s.to[this.base] : this.s.from[this.base] }
  get to(): number { return this.reversed ? this.s.from[this.base] : this.s.to[this.base] }
  get lanes(): number { return this.s.lanes[this.base] }
  get width(): number { return this.s.width[this.base] }
  get limit(): number { return this.s.limit[this.base] }
  get kind(): RoadKind { return NETWORK_KINDS[this.s.kind[this.base]] }
  get link(): boolean { return (this.s.flags[this.base] & 1) !== 0 }
  get oneway(): boolean { return (this.s.flags[this.base] & 2) !== 0 }
  get bridge(): boolean { return (this.s.flags[this.base] & 4) !== 0 }
  get tunnel(): boolean { return (this.s.flags[this.base] & 8) !== 0 }
  /** 表示用の文字列は持たない（compactForSimulation 後の Edge と同じ） */
  get name(): string { return '' }
  get ref(): string { return '' }
  get dest(): string { return '' }
  get next(): Int32Array { return this.s.nextIds.subarray(this.s.nextStart[this.id], this.s.nextStart[this.id + 1]) }
  get prev(): Int32Array { return this.s.prevIds.subarray(this.s.prevStart[this.id], this.s.prevStart[this.id + 1]) }
  private line(a: Float32Array): Float32Array {
    const part = a.subarray(this.s.ptStart[this.base], this.s.ptStart[this.base + 1])
    return this.reversed ? part.slice().reverse() : part
  }
  get xs(): Float32Array { return this.line(this.s.xs) }
  get ys(): Float32Array { return this.line(this.s.ys) }
  get zs(): Float32Array { return this.line(this.s.zs) }
  get cum(): Float32Array { return this.s.cum.subarray(this.s.ptStart[this.id], this.s.ptStart[this.id + 1]) }
  px(i: number): number { return this.s.xs[this.pointIndex(i)] }
  pz(i: number): number { return this.s.zs[this.pointIndex(i)] }
  private pointIndex(i: number): number {
    return this.reversed ? this.s.ptStart[this.base + 1] - 1 - i : this.s.ptStart[this.base] + i
  }
  get pointCount(): number { return this.s.ptStart[this.id + 1] - this.s.ptStart[this.id] }
  get length(): number { return this.s.length[this.id] }
  get cx(): number { return this.s.cx[this.id] }
  get cz(): number { return this.s.cz[this.id] }
  get radius(): number { return this.s.radius[this.id] }
  get reverseOf(): number { return this.reversed ? this.base : -1 }
  get reverseId(): number { return this.reversed ? -1 : this.s.reverseId[this.base] }
  get sim(): boolean { return (this.s.state[this.id] & STATE_SIM) !== 0 }
  get innerSignal(): boolean { return (this.s.state[this.id] & STATE_INNER_SIGNAL) !== 0 }
  get stopSign(): boolean { return (this.s.state[this.id] & STATE_STOP_SIGN) !== 0 }
  get signal(): number { return this.s.signal[this.id] }
  get signalGroup(): number { return this.s.signalGroup[this.id] }
  get signalOffset(): number {
    const r = this.s.signalRow[this.id]
    return r < 0 ? 0 : this.s.signalOffset[r]
  }
  get signalGreen(): number {
    const r = this.s.signalRow[this.id]
    return r < 0 ? 26 : this.s.signalGreen[r]
  }
  get signalStart(): number {
    const r = this.s.signalRow[this.id]
    return r < 0 ? -1 : this.s.signalStart[r]
  }
  get turnBans(): { to: number; t?: [number, number] }[] {
    const out: { to: number; t?: [number, number] }[] = []
    const { banEdge, banTo, banT0, banT1 } = this.s
    if (!(this.s.state[this.id] & STATE_BANS)) return out
    for (let i = firstBan(banEdge, this.id); banEdge[i] === this.id; i++) {
      out.push(banT0[i] < 0 ? { to: banTo[i] } : { to: banTo[i], t: [banT0[i], banT1[i]] })
    }
    return out
  }
  get noParking(): number { return 0 }
  get noParkingTime(): undefined { return undefined }
  get busLane(): number { return 0 }
  get busTime(): undefined { return undefined }
  get noUturn(): boolean { return false }
  get limitSrc(): number { return 0 }
  get taperStart(): null { return null }
  get taperEnd(): null { return null }

  /** 終点から to へ進むのが禁止されているか（Edge.banned と同じ） */
  banned(to: number, hour: number): boolean {
    if (!(this.s.state[this.id] & STATE_BANS)) return false
    const { banEdge, banTo, banT0, banT1 } = this.s
    for (let i = firstBan(banEdge, this.id); banEdge[i] === this.id; i++) {
      if (banTo[i] === to && (banT0[i] < 0 || inTime([banT0[i], banT1[i]], hour))) return true
    }
    return false
  }
  get simLanes(): number { return this.oneway ? this.lanes : Math.max(1, Math.round(this.lanes / 2)) }

  /** 距離 s が何番目の区間にあるか（Edge.segmentAt と同じ二分探索） */
  segmentAt(s: number): number {
    const start = this.s.ptStart[this.id]
    const cum = this.s.cum
    let lo = 0
    let hi = this.pointCount - 2
    if (s <= 0) return 0
    if (s >= cum[start + hi + 1]) return hi
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cum[start + mid] <= s) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  subdivide(): never { throw new Error('道路網イメージのエッジは変更できません') }
  shiftLateral(): never { throw new Error('道路網イメージのエッジは変更できません') }
}

/** 方向規制の行のうち、edge の最初の行（なければ次のエッジの行） */
function firstBan(banEdge: Int32Array, edge: number): number {
  let lo = 0, hi = banEdge.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (banEdge[mid] < edge) lo = mid + 1
    else hi = mid
  }
  return lo
}

export interface SimNetworkInfo {
  origin: { lat: number; lon: number }
  turnRulesApplied: number
  signalStats: { groups: number; linkedLinks: number }
}

export class SimRoadNetwork extends RoadNetwork {
  readonly store: SimStore
  private readonly views = new Map<number, SimEdgeView>()

  constructor(store: SimStore, info: SimNetworkInfo) {
    super({ version: 1, origin: info.origin, edges: [], points: [] }, { simOnly: true })
    this.store = store
    this.turnRulesApplied = info.turnRulesApplied
    this.signalStats = { ...info.signalStats }
    const ids = this as unknown as { edgeIdCapacity: number; allEdgeIdCapacity: number }
    ids.edgeIdCapacity = store.from.length
    ids.allEdgeIdCapacity = store.state.length
    const bytes = Object.values(store).reduce((sum: number, a: ArrayBufferView) => sum + a.byteLength, 0)
    this.compactStats = { edges: store.state.length, points: store.cum.length, csrBytes: bytes }
    // edges / allEdges / simEdges / groundEdges は、使われたときだけ配列を作る。
    // 全件ぶんのオブジェクトができて重いので、サーバーの通常処理では使わないこと（eachEdge 等を使う）
    const lazy = (key: string, make: () => Edge[]): void => {
      let list: Edge[] | null = null
      Object.defineProperty(this, key, { configurable: true, enumerable: true, get: () => (list ??= make()) })
    }
    const all = (): Edge[] => (this.allEdges)
    lazy('allEdges', () => Array.from({ length: store.state.length }, (_, i) => new SimEdgeView(store, i) as unknown as Edge))
    lazy('edges', () => all().slice(0, store.from.length))
    lazy('simEdges', () => all().filter((e) => e.sim && e.kind === 'motorway'))
    lazy('groundEdges', () => {
      const out: Edge[] = []
      this.eachGroundEdge((e) => out.push(all()[e.id]))
      return out
    })
  }

  override get edgeCount(): number { return this.store.from.length }
  override get allEdgeCount(): number { return this.store.state.length }

  override edgeById(id: number): Edge | undefined {
    return id < this.store.from.length ? this.allEdgeById(id) : undefined
  }
  override allEdgeById(id: number): Edge | undefined {
    let v = this.views.get(id)
    if (v === undefined) {
      if (!(id >= 0 && id < this.store.state.length) || !Number.isInteger(id)) return undefined
      if (this.views.size >= VIEW_CACHE_MAX) this.views.clear()
      this.views.set(id, (v = new SimEdgeView(this.store, id)))
    }
    return v as unknown as Edge
  }

  override eachEdge(fn: (e: Edge) => void): void {
    if (this.store.state.length === 0) return
    const v = new SimEdgeView(this.store, 0)
    for (let i = 0; i < this.store.state.length; i++) fn(v.moveTo(i) as unknown as Edge)
  }
  override eachSignalEdge(fn: (e: Edge) => void): void {
    const { signal } = this.store
    for (let i = 0; i < signal.length; i++) if (signal[i] >= 0) fn(new SimEdgeView(this.store, i) as unknown as Edge)
  }
  override eachSimEdge(fn: (e: Edge) => void): void {
    const { kind, state } = this.store
    if (kind.length === 0) return
    const v = new SimEdgeView(this.store, 0)
    for (let i = 0; i < kind.length; i++) if (kind[i] === 0 && state[i] & STATE_SIM) fn(v.moveTo(i) as unknown as Edge)
  }
  /** 並びは RoadNetwork.groundEdges と同じ（道路ごとに、元の向き・逆向きの順） */
  override eachGroundEdge(fn: (e: Edge) => void): void {
    const { kind, state, reverseId } = this.store
    if (kind.length === 0) return
    const v = new SimEdgeView(this.store, 0)
    for (let i = 0; i < kind.length; i++) {
      if (kind[i] === 0 || !(state[i] & STATE_SIM)) continue
      fn(v.moveTo(i) as unknown as Edge)
      if (reverseId[i] >= 0) fn(v.moveTo(reverseId[i]) as unknown as Edge)
    }
  }

  /** RoadNetwork.sample と同じ式。配列を直接読み、subarray を作らない */
  override sample(edge: Edge, s: number, lateral: number, out: Sample): Sample {
    const st = this.store
    const id = edge.id
    const roads = st.from.length
    const i = edge.segmentAt(s)
    const c = st.ptStart[id] + i
    let a: number, b: number
    if (id < roads) {
      a = c
      b = c + 1
    } else {
      a = st.ptStart[st.reverseOf[id - roads] + 1] - 1 - i
      b = a - 1
    }
    const x0 = st.xs[a], y0 = st.ys[a], z0 = st.zs[a]
    const x1 = st.xs[b], y1 = st.ys[b], z1 = st.zs[b]
    const segLen = Math.max(st.cum[c + 1] - st.cum[c], 1e-4)
    const t = Math.min(Math.max((s - st.cum[c]) / segLen, 0), 1)
    const dx = (x1 - x0) / segLen
    const dz = (z1 - z0) / segLen
    out.x = x0 + (x1 - x0) * t - dz * lateral
    out.z = z0 + (z1 - z0) * t + dx * lateral
    out.y = y0 + (y1 - y0) * t
    out.dx = dx
    out.dz = dz
    out.grade = (y1 - y0) / segLen
    return out
  }

  override compactForSimulation(): SimCompactStats {
    return this.compactStats!
  }
}
