/**
 * MOB（自動運転の車）の交通シミュレーション。
 *
 * - 車は「どのエッジの、どの車線の、始点から何m地点か」だけで管理する（物理エンジンは使わない）
 * - 前の車との距離で加減速を決める IDM（Intelligent Driver Model）
 * - 車線変更は「得をするなら移る」簡易版 MOBIL。空いていれば左車線に戻る
 * - 合流・車線減少では、合流点に近い車を先に行かせる（ファスナー合流）→ ここで自然に渋滞が起きる
 *
 * 一般道（mode: 'ground'）では、交差点でランダムに曲がり、赤信号と一時停止で止まる。
 * 首都高と一般道は別々の TrafficSim で動かし、送るときに encodeSims で1つにまとめる。
 *
 * サーバー（Docker）でも、ブラウザのWeb Worker（オフライン時）でも同じコードが動く。
 */
import { MAJOR_KINDS, signalState, type Edge, type RoadNetwork } from './network.ts'
import type { SignalControl } from './signals.ts'
import { DEFAULT_STOP_LINE, junctionsOf } from './junctions.ts'

export interface VehicleType {
  name: 'sedan' | 'kei' | 'minivan' | 'truck' | 'bus' | 'bike' | 'kei-wagon' | 'sport-sedan' | 'kei-truck' | 'taxi' | 'classic-sedan' | 'matsuroku' | 'kei-van' | 'kei-offroad' | 'kei-special' | 'kei-basic' | 'luxury-minivan' | 'one-box' | 'compact-sport' | 'eco-car' | 'compact-car'
  length: number
  width: number
  height: number
  /** 出現する割合 */
  weight: number
}

export const VEHICLE_TYPES: VehicleType[] = [
  { name: 'sedan', length: 4.7, width: 1.8, height: 1.45, weight: 16 },
  { name: 'kei', length: 3.4, width: 1.48, height: 1.75, weight: 4 },
  { name: 'minivan', length: 4.8, width: 1.8, height: 1.85, weight: 10 },
  { name: 'truck', length: 7.6, width: 2.2, height: 3.2, weight: 12 },
  { name: 'bus', length: 10.5, width: 2.5, height: 3.1, weight: 6 },
  // 番号は通信で使うので、新しい車種は必ず最後に足す
  { name: 'bike', length: 2.1, width: 0.8, height: 1.6, weight: 6 },
  { name: 'kei-wagon', length: 3.4, width: 1.48, height: 1.74, weight: 9 },
  { name: 'sport-sedan', length: 4.91, width: 1.8, height: 1.46, weight: 6 },
  { name: 'kei-truck', length: 3.395, width: 1.475, height: 1.78, weight: 7 },
  { name: 'taxi', length: 3.96, width: 1.695, height: 1.75, weight: 8 },
  { name: 'classic-sedan', length: 4.59, width: 1.695, height: 1.525, weight: 5 },
  { name: 'matsuroku', length: 4.865, width: 1.84, height: 1.45, weight: 5 },
  { name: 'kei-van', length: 3.395, width: 1.475, height: 1.915, weight: 8 },
  { name: 'kei-offroad', length: 3.395, width: 1.475, height: 1.725, weight: 5 },
  { name: 'kei-special', length: 3.395, width: 1.475, height: 1.535, weight: 4 },
  { name: 'kei-basic', length: 3.395, width: 1.475, height: 1.53, weight: 4 },
  { name: 'luxury-minivan', length: 4.995, width: 1.85, height: 1.935, weight: 6 },
  { name: 'one-box', length: 4.695, width: 1.695, height: 2.24, weight: 10 },
  { name: 'compact-sport', length: 3.89, width: 1.735, height: 1.5, weight: 5 },
  { name: 'eco-car', length: 4.48, width: 1.745, height: 1.49, weight: 12 },
  { name: 'compact-car', length: 3.79, width: 1.645, height: 1.745, weight: 8 },
]

/**
 * MOB の希望速度（制限速度に対する倍率）の分布。
 * 30% が制限速度厳守、30% が10%超過、20% が20%超過、15% が30%超過、5% が50%超過。
 * 車種による差は付けず、車ごとに生成時に1回だけ抽選して固定する。
 */
export const MOB_SPEED_DISTRIBUTION: ReadonlyArray<{ desire: number; share: number }> = [
  { desire: 1.0, share: 0.3 },
  { desire: 1.1, share: 0.3 },
  { desire: 1.2, share: 0.2 },
  { desire: 1.3, share: 0.15 },
  { desire: 1.5, share: 0.05 },
]

/** 分布表から希望速度の倍率を1つ抽選する（r は 0 以上 1 未満） */
export function pickMobDesire(r: number): number {
  let acc = 0
  for (const d of MOB_SPEED_DISTRIBUTION) {
    acc += d.share
    if (r < acc) return d.desire
  }
  return MOB_SPEED_DISTRIBUTION[MOB_SPEED_DISTRIBUTION.length - 1].desire
}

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
  /** 赤信号・一時停止で止まろうとしている（ほかの車はこの車に譲らない） */
  held?: boolean
  /** 一時停止を済ませた */
  stopped?: boolean
  /** 信号でもないのに止まったままの時間（一般道で動けなくなった車を片付ける） */
  stuck?: number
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
  /** motorway = 首都高（既定）、ground = 一般道 */
  mode?: 'motorway' | 'ground'
  /** 車の番号の始まり（首都高と一般道で番号が重ならないように） */
  idBase?: number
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
  /** エッジ（allEdges の番号）の終点の停止線までの距離（一般道だけ。首都高は使わない） */
  private stopLine: Float32Array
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
  readonly mode: 'motorway' | 'ground'
  /** ゲーム内の時刻（時間帯つきの規制に使う。サーバーが毎回入れる） */
  hour = 12
  /** 信号優先制御の実効色（サーバー／オフラインWorkerが入れる。なければ通常周期） */
  signalControl: SignalControl | null = null
  /** 走るエッジ */
  private pool: Edge[]
  /** 一般道: 長さの累積（どこからでも出てくる） */
  private poolWeights: number[] = []
  private poolTotal = 0

  constructor(net: RoadNetwork, opts: TrafficOptions) {
    this.net = net
    this.mode = opts.mode ?? 'motorway'
    this.nextId = opts.idBase ?? 1
    this.rng = makeRng((opts.seed ?? 12345) + (this.mode === 'ground' ? 777 : 0))
    this.pool = this.mode === 'ground' ? net.groundEdges.filter((e) => MAJOR_KINDS.includes(e.kind)) : net.simEdges
    this.stopLine = this.mode === 'ground' ? junctionsOf(net).stopEnd : new Float32Array(net.allEdges.length).fill(DEFAULT_STOP_LINE)
    if (this.mode === 'ground') {
      // 一般道は道が細かいので、出口で消えた車は道路網のどこからでも出し直す
      this.entries = this.pool
      for (const e of this.pool) this.poolWeights.push((this.poolTotal += e.length * e.simLanes))
    } else {
      // 入口 = 手前につながる道がない高速道路（範囲外から入ってくる本線・一般道からの入口ランプ）
      this.entries = net.simEdges.filter((e) => e.prev.length === 0 && e.next.length > 0)
      if (this.entries.length === 0) this.entries = net.simEdges
    }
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
      const desire = pickMobDesire(this.rng())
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
      const e = this.net.allEdges[g.edge]
      if (!e || !e.sim || !Number.isFinite(g.s)) continue
      // 自分の受け持ち（首都高・一般道）のエッジだけ
      if ((e.kind === 'motorway') !== (this.mode === 'motorway')) continue
      const lp = Math.max(0, Math.min(e.simLanes - 1, g.lanePos))
      const lanes = new Set([Math.round(lp)])
      const frac = lp - Math.floor(lp)
      if (frac > 0.25 && frac < 0.75) {
        lanes.add(Math.floor(lp))
        lanes.add(Math.min(e.simLanes - 1, Math.ceil(lp)))
      }
      for (const lane of lanes) {
        this.ghosts.push({
          id: 0, active: true, edge: e.id, next: -1, lane, lanePos: lane, s: g.s, v: Math.max(0, g.v),
          type: 0, desire: 1, cooldown: 1e9, braking: false, a: 0, ghost: true,
        })
      }
    }
  }

  /**
   * プレイヤーの車に押された車を動かす（ぶつかった勢いで、進む向きに dv だけ速く・ds だけ前へ。後ろ向きはマイナス）。
   * MOB は道路に沿ってしか動かないので、横向きの押し出しはプレイヤーの車の側で受け持つ。見つかれば true
   */
  push(id: number, dv: number, ds: number): boolean {
    for (const v of this.vehicles) {
      if (v.id !== id || !v.active) continue
      v.v = Math.max(0, Math.min(v.v + dv, 45))
      v.s = Math.max(0, v.s + ds)
      v.stuck = 0
      return true
    }
    return false
  }

  /** 最初に全体へばらまく */
  private scatter(): void {
    const edges = this.pool
    if (edges.length === 0) return
    let total = 0
    const weights = edges.map((e) => (total += e.length * e.simLanes))
    for (const v of this.vehicles) {
      const r = this.rng() * total
      let i = 0
      while (weights[i] < r) i++
      const e = edges[i]
      v.edge = e.id
      v.lane = Math.floor(this.rng() * e.simLanes)
      v.lanePos = v.lane
      v.s = this.rng() * e.length
      v.v = this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.8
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
    if (this.mode === 'ground') {
      // 一般道: まっすぐ行く車が多く、ときどき曲がる。幹線から細い道へはあまり曲がらない。
      // 指定方向外進行禁止・右左折禁止の先へは行かない
      const m = e.pointCount - 1
      const a0 = Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      let total = 0
      const w = n.map((id) => {
        const c = this.net.allEdges[id]
        if (e.banned(id, this.hour)) return total
        const a1 = Math.atan2(c.zs[1] - c.zs[0], c.xs[1] - c.xs[0])
        const straight = Math.cos(a1 - a0) > 0.85
        const kindW = MAJOR_KINDS.includes(c.kind) ? (c.kind === 'tertiary' && e.kind !== 'tertiary' ? 0.4 : 1) : 0.02
        return (total += (straight ? 5 : 1) * kindW)
      })
      if (total <= 0) return -1
      const r = this.rng() * total
      for (let i = 0; i < n.length; i++) if (w[i] >= r && (i === 0 ? w[i] > 0 : w[i] > w[i - 1])) return n[i]
      return -1
    }
    // 本線を優先、ランプ（出口・JCT）は少なめ
    let total = 0
    const w = n.map((id) => (total += this.net.allEdges[id].link && !e.link ? 1 : 3))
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
    const edges = this.net.allEdges
    for (const v of this.vehicles) {
      if (!v.active || v.next < 0 || v.held) continue
      const e = edges[v.edge]
      if (e.length - v.s > 100) continue
      const ne = edges[v.next]
      const k = laneKey(ne.id, Math.min(v.lane, ne.simLanes - 1))
      let list = this.approach.get(k)
      if (!list) this.approach.set(k, (list = []))
      list.push(v)
    }
    for (const list of this.approach.values()) {
      if (list.length > 1) list.sort((a, b) => edges[a.edge].length - a.s - (edges[b.edge].length - b.s))
    }
  }

  private desiredSpeed(v: Vehicle, e: Edge): number {
    // 希望速度は車ごとの抽選値（MOB_SPEED_DISTRIBUTION）。首都高・一般道とも同じ分布
    return (e.limit / 3.6) * v.desire * (this.slow.get(e.id) ?? 1)
  }

  /** 前の車までの距離と速度差 */
  private leader(v: Vehicle, list: Vehicle[], idx: number, e: Edge): [number, number] {
    let gap = NO_GAP
    let dv = 0
    // 一般道: 赤信号・黄信号（止まれるとき）・一時停止は、停止線に止まっている車があるとみなす
    v.held = false
    if (this.mode === 'ground') {
      const remain = e.length - v.s
      // 停止線（交差点の手前。横断歩道の手前に引いた線。junctions.ts で決める）
      const toLine = remain - this.stopLine[e.id]
      if (toLine > -1 && toLine < 80) {
        let hold = false
        if (e.signal >= 0) {
          const st = this.signalControl ? this.signalControl.state(e, this.time) : signalState(e, this.time)
          hold = st === 2 || (st === 1 && toLine > (v.v * v.v) / (2 * 3.5))
        } else if (e.stopSign && !v.stopped) {
          hold = true
          if (toLine < 3 && v.v < 0.4) v.stopped = true
        }
        if (hold) {
          v.held = true
          gap = Math.max(0.1, toLine) + IDM_S0
          dv = v.v
        }
      }
    }
    const ahead = list[idx + 1]
    if (ahead) {
      const g = ahead.s - VEHICLE_TYPES[ahead.type].length - v.s
      if (g < gap) {
        gap = g
        dv = v.v - ahead.v
      }
      return [gap, dv]
    }
    if (v.held) return [gap, dv]
    const remain = e.length - v.s
    if (v.next >= 0) {
      const ne = this.net.allEdges[v.next]
      const nl = Math.min(v.lane, ne.simLanes - 1)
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
            const pRemain = this.net.allEdges[p.edge].length - p.s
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
    let e = this.entries[Math.floor(this.rng() * this.entries.length)]
    let s0 = 0
    if (this.mode === 'ground') {
      const r = this.rng() * this.poolTotal
      let lo = 0, hi = this.poolWeights.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (this.poolWeights[mid] < r) lo = mid + 1
        else hi = mid
      }
      e = this.pool[lo]
      s0 = this.rng() * e.length * 0.5
    }
    const lane = Math.floor(this.rng() * e.simLanes)
    const list = this.lanesMap.get(laneKey(e.id, lane))
    if (list) {
      for (const o of list) {
        if (Math.abs(o.s - s0) < 14 + VEHICLE_TYPES[o.type].length) return false
      }
    }
    v.edge = e.id
    v.lane = lane
    v.lanePos = lane
    v.s = s0
    v.stopped = false
    v.held = false
    v.v = this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.7
    v.next = this.chooseNext(e)
    v.active = true
    v.cooldown = 2
    if (list) {
      list.push(v)
      list.sort((a, b) => a.s - b.s)
    } else this.lanesMap.set(laneKey(e.id, lane), [v])
    return true
  }

  step(dt: number): void {
    const edges = this.net.allEdges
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
        if (v.cooldown <= 0 && e.simLanes > 1 && e.length - v.s > 60) {
          v.cooldown = 0.6 + this.rng() * 0.6
          const v0 = this.desiredSpeed(v, e)
          let best = 0
          let bestLane = -1
          let bestAcc = a
          for (const nl of [v.lane - 1, v.lane + 1]) {
            if (nl < 0 || nl >= e.simLanes) continue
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
      // 一般道で、交差点の譲り合いなどで動けなくなった車は、しばらくしたら別の場所から出し直す
      if (this.mode === 'ground') {
        v.stuck = !v.held && v.v < 0.3 ? (v.stuck ?? 0) + dt : 0
        if (v.stuck > 40) {
          v.active = false
          v.stuck = 0
          continue
        }
      }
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
        v.lane = Math.min(v.lane, e.simLanes - 1)
        v.lanePos = Math.min(v.lanePos, e.simLanes - 1)
        v.next = this.chooseNext(e)
        v.stopped = false
      }
    }
    this.time += dt
    this.tick++
  }

  /**
   * 送信用のバイナリにまとめる。visible を渡すと、そのエッジ上の車だけを入れる。
   */
  encode(visible?: Uint8Array): ArrayBuffer {
    return encodeSims([this], visible)
  }
}

/** 首都高と一般道など、複数のシミュレーションの車を1つのバイナリにまとめる */
export function encodeSims(sims: TrafficSim[], visible?: Uint8Array): ArrayBuffer {
  let n = 0
  for (const sim of sims) for (const v of sim.vehicles) if (v.active && (!visible || visible[v.edge])) n++
  n = Math.min(n, 65535)
  const buf = new ArrayBuffer(SNAPSHOT_HEADER + n * SNAPSHOT_RECORD)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_TRAFFIC)
  dv.setUint8(1, SNAPSHOT_VERSION)
  dv.setUint16(2, n, true)
  dv.setUint32(4, sims[0]?.tick ?? 0, true)
  dv.setFloat32(8, sims[0]?.time ?? 0, true)
  let o = SNAPSHOT_HEADER
  let k = 0
  for (const sim of sims) {
    for (const v of sim.vehicles) {
      if (!v.active || (visible && !visible[v.edge]) || k >= n) continue
      dv.setUint32(o, v.id, true)
      dv.setUint32(o + 4, v.edge, true)
      dv.setUint32(o + 8, v.next < 0 ? 0xffffffff : v.next, true)
      dv.setFloat32(o + 12, v.s, true)
      dv.setUint16(o + 16, Math.min(65535, Math.round(v.v * 100)), true)
      dv.setUint8(o + 18, Math.min(255, Math.round(v.lanePos * 32)))
      dv.setUint8(o + 19, v.type | (v.braking ? 0x80 : 0))
      o += SNAPSHOT_RECORD
      k++
    }
  }
  return buf
}

// ---- 通信フォーマット（交通） ----

export const MSG_TRAFFIC = 1
const SNAPSHOT_HEADER = 12
/**
 * 版 2: 1台 20バイト（番号 u32・エッジ u32・次のエッジ u32・位置 f32・速度 u16・車線 u8・種類 u8）。
 * 範囲を豊島区〜目黒区まで広げてエッジが 65,535 本を超えたので、エッジの番号を 32bit にした。
 * 版 1（エッジ u16、16バイト）も読める
 */
const SNAPSHOT_VERSION = 2
const SNAPSHOT_RECORD = 20
const SNAPSHOT_RECORD_V1 = 16

export interface TrafficSnapshot {
  tick: number
  time: number
  count: number
  id: Uint32Array
  edge: Uint32Array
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
    edge: new Uint32Array(n),
    next: new Int32Array(n),
    s: new Float32Array(n),
    v: new Float32Array(n),
    lanePos: new Float32Array(n),
    type: new Uint8Array(n),
    braking: new Uint8Array(n),
  }
  let o = SNAPSHOT_HEADER
  const v1 = dv.getUint8(1) === 1
  for (let i = 0; i < n; i++) {
    snap.id[i] = dv.getUint32(o, true)
    let p: number
    if (v1) {
      snap.edge[i] = dv.getUint16(o + 4, true)
      const nx = dv.getUint16(o + 6, true)
      snap.next[i] = nx === 0xffff ? -1 : nx
      p = o + 8
    } else {
      snap.edge[i] = dv.getUint32(o + 4, true)
      const nx = dv.getUint32(o + 8, true)
      snap.next[i] = nx === 0xffffffff ? -1 : nx
      p = o + 12
    }
    snap.s[i] = dv.getFloat32(p, true)
    snap.v[i] = dv.getUint16(p + 4, true) / 100
    snap.lanePos[i] = dv.getUint8(p + 6) / 32
    const t = dv.getUint8(p + 7)
    snap.type[i] = t & 0x7f
    snap.braking[i] = t >> 7
    o += v1 ? SNAPSHOT_RECORD_V1 : SNAPSHOT_RECORD
  }
  return snap
}

/**
 * 指定位置から半径 radius に入るエッジに 1 を立てる。
 * 一般道は車が多いので、groundRadius（既定 800m）までにして送る量を減らす
 */
export function visibleEdges(
  net: RoadNetwork,
  x: number,
  z: number,
  radius: number,
  out?: Uint8Array,
  groundRadius = 800,
): Uint8Array {
  const vis = out ?? new Uint8Array(net.allEdges.length)
  for (const e of net.allEdges) {
    const r = e.kind === 'motorway' ? radius : groundRadius
    vis[e.id] = Math.hypot(e.cx - x, e.cz - z) - e.radius < r ? 1 : 0
  }
  return vis
}
