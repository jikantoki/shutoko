/**
 * MOB（自動運転の車）の交通シミュレーション。
 *
 * - 車は「どのエッジの、どの車線の、始点から何m地点か」だけで管理する（物理エンジンは使わない）
 * - 前の車との距離で加減速を決める IDM（Intelligent Driver Model）
 * - 車線変更は「得をするなら移る」簡易版 MOBIL。空いていれば左車線に戻る
 * - 合流・車線減少では、合流点に近い車を先に行かせる（ファスナー合流）→ ここで自然に渋滞が起きる
 *
 * サーバー（Docker）でも、ブラウザのWeb Worker（オフライン時）でも同じコードが動く。
 */
import type { Edge, RoadNetwork } from './network.ts'

export interface VehicleType {
  name: 'sedan' | 'kei' | 'minivan' | 'truck' | 'bus' | 'bike'
  length: number
  width: number
  height: number
  /** 希望速度の倍率（トラックは遅め） */
  speedFactor: number
  /** 出現する割合 */
  weight: number
}

export const VEHICLE_TYPES: VehicleType[] = [
  { name: 'sedan', length: 4.7, width: 1.8, height: 1.45, speedFactor: 1.0, weight: 40 },
  { name: 'kei', length: 3.4, width: 1.48, height: 1.75, speedFactor: 0.95, weight: 22 },
  { name: 'minivan', length: 4.8, width: 1.8, height: 1.85, speedFactor: 0.97, weight: 20 },
  { name: 'truck', length: 7.6, width: 2.2, height: 3.2, speedFactor: 0.85, weight: 12 },
  { name: 'bus', length: 10.5, width: 2.5, height: 3.1, speedFactor: 0.85, weight: 6 },
  // 番号は通信で使うので、新しい車種は必ず最後に足す
  { name: 'bike', length: 2.1, width: 0.8, height: 1.6, speedFactor: 1.05, weight: 6 },
]

export interface Vehicle {
  id: number
  active: boolean
  edge: number
  /** 次に進むエッジ（-1 = 出口で消える） */
  next: number
  /** 走っている車線（整数） */
  lane: number
  /** 見た目の車線位置（車線変更中はなめらかに動く） */
  lanePos: number
  /** エッジ始点からの距離（m） */
  s: number
  /** 速度（m/s） */
  v: number
  type: number
  /** 制限速度に対する希望速度の倍率 */
  desire: number
  /** 次に車線変更を考えるまでの時間 */
  cooldown: number
  braking: boolean
  /** 今回の加速度（計算用） */
  a: number
  /** プレイヤーの車（シミュレーションでは動かさず、MOB が避ける対象としてだけ使う） */
  ghost?: boolean
}

/** MOB に「ここに車がいる」と知らせるプレイヤーの位置 */
export interface Ghost {
  edge: number
  /** 車線（小数OK。車線をまたいでいるときは両方の車線に入れる） */
  lanePos: number
  /** 車の先頭の位置（エッジ始点からの距離） */
  s: number
  v: number
}

export interface TrafficOptions {
  /** 走らせる台数 */
  count: number
  seed?: number
}

// IDM のパラメータ
const IDM_A = 1.5 // 加速度（m/s²）
const IDM_B = 2.5 // 快適な減速度（m/s²）
const IDM_S0 = 2.5 // 停止時の車間（m）
const IDM_T = 1.2 // 車間時間（秒）
const MAX_DECEL = 9

const NO_GAP = 1e9

function idm(v: number, v0: number, gap: number, dv: number): number {
  const free = 1 - Math.pow(v / Math.max(v0, 0.1), 4)
  if (gap >= NO_GAP) return IDM_A * free
  const sStar = IDM_S0 + Math.max(0, v * IDM_T + (v * dv) / (2 * Math.sqrt(IDM_A * IDM_B)))
  const inter = sStar / Math.max(gap, 0.1)
  return IDM_A * (free - inter * inter)
}

/** 再現できる乱数（mulberry32） */
function makeRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const laneKey = (edge: number, lane: number) => edge * 8 + lane

export class TrafficSim {
  readonly net: RoadNetwork
  readonly vehicles: Vehicle[] = []
  time = 0
  tick = 0
  private rng: () => number
  private entries: Edge[]
  private slow = new Map<number, number>()
  private nextId = 1
  private lanesMap = new Map<number, Vehicle[]>()
  private approach = new Map<number, Vehicle[]>()
  private typeTable: number[] = []
  private ghosts: Vehicle[] = []

  constructor(net: RoadNetwork, opts: TrafficOptions) {
    this.net = net
    this.rng = makeRng(opts.seed ?? 12345)
    // 入口 = 手前につながる道がない高速道路（範囲外から入ってくる本線・一般道からの入口ランプ）
    this.entries = net.simEdges.filter((e) => e.prev.length === 0 && e.next.length > 0)
    if (this.entries.length === 0) this.entries = net.simEdges
    VEHICLE_TYPES.forEach((t, i) => {
      for (let k = 0; k < t.weight; k++) this.typeTable.push(i)
    })
    this.setCount(opts.count)
    this.scatter()
  }

  get activeCount(): number {
    let n = 0
    for (const v of this.vehicles) if (v.active) n++
    return n
  }

  /** 台数を変える */
  setCount(count: number): void {
    while (this.vehicles.length < count) {
      const type = this.typeTable[Math.floor(this.rng() * this.typeTable.length)]
      const t = VEHICLE_TYPES[type]
      const desire = Math.min(1.35, Math.max(0.85, (1.08 + (this.rng() - 0.5) * 0.3) * t.speedFactor))
      this.vehicles.push({
        id: this.nextId++, active: false, edge: 0, next: -1, lane: 0, lanePos: 0,
        s: 0, v: 0, type, desire, cooldown: this.rng() * 2, braking: false, a: 0,
      })
    }
    if (this.vehicles.length > count) this.vehicles.length = count
  }

  /** 指定エッジの希望速度を下げる（意図的に渋滞を起こす場所）。factor=1 で解除 */
  setSlowZone(edgeId: number, factor: number): void {
    if (factor >= 1) this.slow.delete(edgeId)
    else this.slow.set(edgeId, factor)
  }

  /** プレイヤーの車の位置を伝える（MOB はプレイヤーの後ろで止まり、追い越す） */
  setGhosts(list: Ghost[]): void {
    this.ghosts = []
    for (const g of list) {
      const e = this.net.edges[g.edge]
      if (!e || !e.sim || !Number.isFinite(g.s)) continue
      const lp = Math.max(0, Math.min(e.lanes - 1, g.lanePos))
      const lanes = new Set([Math.round(lp)])
      const frac = lp - Math.floor(lp)
      if (frac > 0.25 && frac < 0.75) {
        lanes.add(Math.floor(lp))
        lanes.add(Math.min(e.lanes - 1, Math.ceil(lp)))
      }
      for (const lane of lanes) {
        this.ghosts.push({
          id: 0, active: true, edge: e.id, next: -1, lane, lanePos: lane, s: g.s, v: Math.max(0, g.v),
          type: 0, desire: 1, cooldown: 1e9, braking: false, a: 0, ghost: true,
        })
      }
    }
  }

  /** 最初に全体へばらまく */
  private scatter(): void {
    const edges = this.net.simEdges
    if (edges.length === 0) return
    let total = 0
    const weights = edges.map((e) => (total += e.length * e.lanes))
    for (const v of this.vehicles) {
      const r = this.rng() * total
      let i = 0
      while (weights[i] < r) i++
      const e = edges[i]
      v.edge = e.id
      v.lane = Math.floor(this.rng() * e.lanes)
      v.lanePos = v.lane
      v.s = this.rng() * e.length
      v.v = (e.limit / 3.6) * 0.8
      v.next = this.chooseNext(e)
      v.active = true
    }
    // 重なっている車は一旦しまう（あとで入口から出てくる）
    this.buildLanes()
    for (const list of this.lanesMap.values()) {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i]
        if (b.s - VEHICLE_TYPES[b.type].length - a.s < 4) b.active = false
      }
    }
  }

  private chooseNext(e: Edge): number {
    const n = e.next
    if (n.length === 0) return -1
    if (n.length === 1) return n[0]
    // 本線を優先、ランプ（出口・JCT）は少なめ
    let total = 0
    const w = n.map((id) => (total += this.net.edges[id].link && !e.link ? 1 : 3))
    const r = this.rng() * total
    for (let i = 0; i < n.length; i++) if (w[i] >= r) return n[i]
    return n[n.length - 1]
  }

  private buildLanes(): void {
    for (const list of this.lanesMap.values()) list.length = 0
    for (const v of this.vehicles) {
      if (!v.active) continue
      const k = laneKey(v.edge, v.lane)
      let list = this.lanesMap.get(k)
      if (!list) this.lanesMap.set(k, (list = []))
      list.push(v)
    }
    for (const g of this.ghosts) {
      const k = laneKey(g.edge, g.lane)
      let list = this.lanesMap.get(k)
      if (!list) this.lanesMap.set(k, (list = []))
      list.push(g)
    }
    for (const list of this.lanesMap.values()) if (list.length > 1) list.sort((a, b) => a.s - b.s)
  }

  /** 合流点に向かっている車を、合流先の車線ごとに集める */
  private buildApproach(): void {
    for (const list of this.approach.values()) list.length = 0
    const edges = this.net.edges
    for (const v of this.vehicles) {
      if (!v.active || v.next < 0) continue
      const e = edges[v.edge]
      if (e.length - v.s > 100) continue
      const ne = edges[v.next]
      const k = laneKey(ne.id, Math.min(v.lane, ne.lanes - 1))
      let list = this.approach.get(k)
      if (!list) this.approach.set(k, (list = []))
      list.push(v)
    }
    for (const list of this.approach.values()) {
      if (list.length > 1) list.sort((a, b) => edges[a.edge].length - a.s - (edges[b.edge].length - b.s))
    }
  }

  private desiredSpeed(v: Vehicle, e: Edge): number {
    return (e.limit / 3.6) * v.desire * (this.slow.get(e.id) ?? 1)
  }

  /** 前の車までの距離と速度差 */
  private leader(v: Vehicle, list: Vehicle[], idx: number, e: Edge): [number, number] {
    let gap = NO_GAP
    let dv = 0
    const ahead = list[idx + 1]
    if (ahead) {
      gap = ahead.s - VEHICLE_TYPES[ahead.type].length - v.s
      dv = v.v - ahead.v
      return [gap, dv]
    }
    const remain = e.length - v.s
    if (v.next >= 0) {
      const ne = this.net.edges[v.next]
      const nl = Math.min(v.lane, ne.lanes - 1)
      const nlist = this.lanesMap.get(laneKey(ne.id, nl))
      if (nlist && nlist.length > 0) {
        const lead = nlist[0]
        gap = remain + lead.s - VEHICLE_TYPES[lead.type].length
        dv = v.v - lead.v
      }
      // 合流：合流点に自分より近い、別の道（別の車線）から来る車に譲る
      const alist = this.approach.get(laneKey(ne.id, nl))
      if (alist) {
        const i = alist.indexOf(v)
        if (i > 0) {
          const p = alist[i - 1]
          if (p.edge !== v.edge || p.lane !== v.lane) {
            const pRemain = this.net.edges[p.edge].length - p.s
            const g = remain - pRemain - VEHICLE_TYPES[p.type].length
            if (g < gap) {
              gap = g
              dv = v.v - p.v
            }
          }
        }
      }
    }
    return [gap, dv]
  }

  /** 隣の車線での前後の車 */
  private neighbors(list: Vehicle[] | undefined, s: number): [Vehicle | undefined, Vehicle | undefined] {
    if (!list || list.length === 0) return [undefined, undefined]
    let lo = 0, hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].s < s) lo = mid + 1
      else hi = mid
    }
    return [list[lo], list[lo - 1]]
  }

  private spawn(v: Vehicle): boolean {
    const e = this.entries[Math.floor(this.rng() * this.entries.length)]
    const lane = Math.floor(this.rng() * e.lanes)
    const list = this.lanesMap.get(laneKey(e.id, lane))
    if (list && list.length > 0 && list[0].s - VEHICLE_TYPES[list[0].type].length < 12) return false
    v.edge = e.id
    v.lane = lane
    v.lanePos = lane
    v.s = 0
    v.v = (e.limit / 3.6) * 0.7
    v.next = this.chooseNext(e)
    v.active = true
    v.cooldown = 2
    if (list) list.unshift(v)
    else this.lanesMap.set(laneKey(e.id, lane), [v])
    return true
  }

  step(dt: number): void {
    const edges = this.net.edges
    this.buildLanes()
    // 出口から出た車を入口から出し直す（1回の更新で多すぎないように）
    let spawned = 0
    for (const v of this.vehicles) {
      if (v.active || spawned > 15) continue
      if (this.spawn(v)) spawned++
    }
    this.buildApproach()

    // 1) 加速度を計算
    for (const list of this.lanesMap.values()) {
      for (let i = 0; i < list.length; i++) {
        const v = list[i]
        if (v.ghost) continue
        const e = edges[v.edge]
        const [gap, dv] = this.leader(v, list, i, e)
        v.cooldown -= dt
        let a = idm(v.v, this.desiredSpeed(v, e), gap, dv)

        // 2) 車線変更（簡易MOBIL）
        if (v.cooldown <= 0 && e.lanes > 1 && e.length - v.s > 60) {
          v.cooldown = 0.6 + this.rng() * 0.6
          const v0 = this.desiredSpeed(v, e)
          let best = 0
          let bestLane = -1
          let bestAcc = a
          for (const nl of [v.lane - 1, v.lane + 1]) {
            if (nl < 0 || nl >= e.lanes) continue
            const [ahead, behind] = this.neighbors(this.lanesMap.get(laneKey(e.id, nl)), v.s)
            const myLen = VEHICLE_TYPES[v.type].length
            const gapAhead = ahead ? ahead.s - VEHICLE_TYPES[ahead.type].length - v.s : NO_GAP
            const gapBehind = behind ? v.s - myLen - behind.s : NO_GAP
            if (gapAhead < 5 || gapBehind < 3 + (behind ? behind.v * 0.6 : 0)) continue
            if (behind && idm(behind.v, behind.v + 5, gapBehind, behind.v - v.v) < -3) continue
            const newAcc = idm(v.v, v0, gapAhead, ahead ? v.v - ahead.v : 0)
            // 左車線（番号が小さい）に戻りたがる
            const gain = newAcc - a + (nl < v.lane ? 0.25 : -0.25)
            if (gain > 0.35 && gain > best) {
              best = gain
              bestLane = nl
              bestAcc = newAcc
            }
          }
          if (bestLane >= 0) {
            v.lane = bestLane
            v.cooldown = 3 + this.rng() * 3
            a = bestAcc
          }
        }
        v.a = a
      }
    }

    // 3) 位置を進める
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i]
      if (!v.active) continue
      const a = Math.max(-MAX_DECEL, v.a)
      v.braking = a < -1.2
      v.v = Math.max(0, v.v + a * dt)
      v.s += v.v * dt
      // 見た目の車線位置を少しずつ寄せる
      const d = v.lane - v.lanePos
      const step = 0.8 * dt
      v.lanePos += Math.abs(d) < step ? d : Math.sign(d) * step

      let e = edges[v.edge]
      while (v.s > e.length) {
        if (v.next < 0) {
          v.active = false
          break
        }
        v.s -= e.length
        e = edges[v.next]
        v.edge = e.id
        v.lane = Math.min(v.lane, e.lanes - 1)
        v.lanePos = Math.min(v.lanePos, e.lanes - 1)
        v.next = this.chooseNext(e)
      }
    }
    this.time += dt
    this.tick++
  }

  /**
   * 送信用のバイナリにまとめる。visible を渡すと、そのエッジ上の車だけを入れる。
   */
  encode(visible?: Uint8Array): ArrayBuffer {
    let n = 0
    for (const v of this.vehicles) if (v.active && (!visible || visible[v.edge])) n++
    const buf = new ArrayBuffer(SNAPSHOT_HEADER + n * SNAPSHOT_RECORD)
    const dv = new DataView(buf)
    dv.setUint8(0, MSG_TRAFFIC)
    dv.setUint8(1, 1)
    dv.setUint16(2, n, true)
    dv.setUint32(4, this.tick, true)
    dv.setFloat32(8, this.time, true)
    let o = SNAPSHOT_HEADER
    for (const v of this.vehicles) {
      if (!v.active || (visible && !visible[v.edge])) continue
      dv.setUint32(o, v.id, true)
      dv.setUint16(o + 4, v.edge, true)
      dv.setUint16(o + 6, v.next < 0 ? 0xffff : v.next, true)
      dv.setFloat32(o + 8, v.s, true)
      dv.setUint16(o + 12, Math.min(65535, Math.round(v.v * 100)), true)
      dv.setUint8(o + 14, Math.min(255, Math.round(v.lanePos * 32)))
      dv.setUint8(o + 15, v.type | (v.braking ? 0x80 : 0))
      o += SNAPSHOT_RECORD
    }
    return buf
  }
}

// ---- 通信フォーマット（交通） ----

export const MSG_TRAFFIC = 1
const SNAPSHOT_HEADER = 12
const SNAPSHOT_RECORD = 16

export interface TrafficSnapshot {
  tick: number
  time: number
  count: number
  id: Uint32Array
  edge: Uint16Array
  next: Int32Array
  s: Float32Array
  v: Float32Array
  lanePos: Float32Array
  type: Uint8Array
  braking: Uint8Array
}

export function decodeTraffic(buf: ArrayBuffer): TrafficSnapshot {
  const dv = new DataView(buf)
  const n = dv.getUint16(2, true)
  const snap: TrafficSnapshot = {
    tick: dv.getUint32(4, true),
    time: dv.getFloat32(8, true),
    count: n,
    id: new Uint32Array(n),
    edge: new Uint16Array(n),
    next: new Int32Array(n),
    s: new Float32Array(n),
    v: new Float32Array(n),
    lanePos: new Float32Array(n),
    type: new Uint8Array(n),
    braking: new Uint8Array(n),
  }
  let o = SNAPSHOT_HEADER
  for (let i = 0; i < n; i++) {
    snap.id[i] = dv.getUint32(o, true)
    snap.edge[i] = dv.getUint16(o + 4, true)
    const nx = dv.getUint16(o + 6, true)
    snap.next[i] = nx === 0xffff ? -1 : nx
    snap.s[i] = dv.getFloat32(o + 8, true)
    snap.v[i] = dv.getUint16(o + 12, true) / 100
    snap.lanePos[i] = dv.getUint8(o + 14) / 32
    const t = dv.getUint8(o + 15)
    snap.type[i] = t & 0x7f
    snap.braking[i] = t >> 7
    o += SNAPSHOT_RECORD
  }
  return snap
}

/** 指定位置から半径 radius に入るエッジに 1 を立てる */
export function visibleEdges(net: RoadNetwork, x: number, z: number, radius: number, out?: Uint8Array): Uint8Array {
  const vis = out ?? new Uint8Array(net.edges.length)
  for (const e of net.edges) {
    vis[e.id] = Math.hypot(e.cx - x, e.cz - z) - e.radius < radius ? 1 : 0
  }
  return vis
}
