/**
 * MOB（自動運転の車）の交通シミュレーション。
 *
 * - 車は「どのエッジの、どの車線の、始点から何m地点か」だけで管理する（物理エンジンは使わない）
 * - 前の車との距離で加減速を決める IDM（Intelligent Driver Model）
 * - 車線変更は「得をするなら移る」簡易版 MOBIL。空いていれば左車線に戻る
 * - 合流・車線減少では、合流点に近い車を先に行かせる（ファスナー合流）→ ここで自然に渋滞が起きる
 *
 * 一般道（mode: 'ground'）では、交差点でランダムに曲がり、赤信号と一時停止で止まる。
 * 自転車（mode: 'bicycle'）も別々の TrafficSim で動かす。車のシミュレーションとは
 * 前車追従の対象を共有しないので、車は自転車の後ろで止まらず左端の自転車の右を
 * 追い越せて、自転車が車の進路を塞いで渋滞やデッドロックを起こすことはない。
 * 首都高・一般道・自転車は別々の TrafficSim で動かし、送るときに encodeSims で1つにまとめる。
 *
 * サーバー（Docker）でも、ブラウザのWeb Worker（オフライン時）でも同じコードが動く。
 */
import { MAJOR_KINDS, signalState, type Edge, type RoadNetwork } from './network.ts'
import { SIGNAL_PASS_GRACE_M, type SignalControl } from './signals.ts'
import { DEFAULT_STOP_LINE, stopLinesOf } from './junctions.ts'

export interface VehicleType {
  name: 'sedan' | 'kei' | 'minivan' | 'truck' | 'bus' | 'bike' | 'kei-wagon' | 'sport-sedan' | 'kei-truck' | 'taxi' | 'classic-sedan' | 'matsuroku' | 'kei-van' | 'kei-offroad' | 'kei-special' | 'kei-basic' | 'luxury-minivan' | 'one-box' | 'compact-sport' | 'eco-car' | 'compact-car' | 'mamachari' | 'sport-bicycle' | 'moped'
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
  // 自転車（21・22番）。車のシミュレーションでは出ないよう weight は 0 で、
  // mode: 'bicycle' の TrafficSim がママチャリ65%・スポーツ自転車35%で出す。
  // 種類は配信バイトの下位5bit（0〜31）に収まるので配信形式は変えない。
  // 古いクライアントは知らない車種番号を描画時に読み飛ばすため、自転車が見えないだけで壊れない
  { name: 'mamachari', length: 1.85, width: 0.6, height: 1.7, weight: 0 },
  { name: 'sport-bicycle', length: 1.75, width: 0.45, height: 1.5, weight: 0 },
  // 原付（23番。50ccスクーター）。一般道だけに出す（首都高のシミュレーションでは
  // typeTable から外す）。希望速度は最高速度60km/hで頭打ちにする（desiredSpeed）
  { name: 'moped', length: 1.83, width: 0.66, height: 1.55, weight: 5 },
]

/** 自転車の車種番号か（描画側で左端の位置・ナンバーなし等の判定に使う） */
export function isBicycleType(type: number): boolean {
  const name = VEHICLE_TYPES[type]?.name
  return name === 'mamachari' || name === 'sport-bicycle'
}

/**
 * 自転車が走れるエッジか。首都高・橋・トンネル・ランプ（link）は通行もスポーンもしない。
 * 経路選択（chooseNext）でもこの判定を通らない先へは進まない
 */
export function bicycleAllowed(e: Edge): boolean {
  return e.kind !== 'motorway' && e.kind !== 'service' && !e.bridge && !e.tunnel && !e.link
}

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
  /** 自転車の巡航速度（m/s。生成時にママチャリ時速15〜22km・スポーツ時速22〜30kmで抽選して固定） */
  cruise?: number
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
  /** 駐車中のプレイヤー（ゴースト）を右から避けている最中（通過したら左車線へ戻る） */
  avoiding?: boolean
  /** 駐車中のプレイヤーとみなすか（ゴーストだけ。止まったまま数秒たったもの） */
  parked?: boolean
  /** ウィンカー・ハザード（0 = なし、1 = 左、2 = 右、3 = ハザード。配信にも入れる） */
  indicator?: number
  /** 車線変更の予告中（ウィンカーを出してから3秒後に移る。-1 = なし） */
  pendingLane?: number
  pendingT?: number
  /** 前に車がいないのに止まったままの時間（ハザード判定） */
  stoppedT?: number
  /** 累計走行距離（m。信号通過の猶予の判定に使う） */
  odo?: number
  /** 青信号を通過した地点から SIGNAL_PASS_GRACE_M 先の odo。この範囲内の信号は無視する */
  signalGraceUntil?: number
  /** 交差点を曲がった直後のウィンカー保持 */
  turnHoldT?: number
  turnHoldDir?: number
  /** 遠方間引きの区分（1 = 毎tick計算、5 = 2Hz、20 = 遠方の一括更新。表示・計測用） */
  lod?: number
  /** 遠方の一括更新で、まだ位置へ反映していない時間（秒）。近づいたらまとめて進める */
  coarseT?: number
  /** 遠方の一括更新で越えてはいけない前車・停止線までの距離と前車の速度（計算時に記録） */
  coarseGap?: number
  coarseLeaderV?: number
  /** buildLanes の作業用キャッシュ（同じエッジ・車線ならリストを引き直さない） */
  laneList?: Vehicle[]
  laneListKey?: number
}

/** MOB の更新間引きで「近い」とみなす距離（m、エッジの外接円までの距離）。可視範囲 1500m より広く取る */
export const MOB_LOD_NEAR_M = 1800
/** 中距離（2Hz で加速度を計算、位置は毎tick）の上限（m）。これより遠い MOB は遠方の一括更新 */
export const MOB_LOD_MID_M = 4500
/** 中距離の計算間隔（tick。10Hz tick で 5 = 2Hz） */
export const MOB_LOD_MID_TICKS = 5
/**
 * 遠方（どのプレイヤーの描画範囲にも入っていない MOB）の一括更新間隔（tick。10 = 1秒ごと）。
 * 2秒ごとにすると前車の減速に追いつけず重なりが増えた（実データで19件→263件）ため1秒にした。
 * 加速度も位置もこの間隔でまとめて進め、その間は車線変更・ウィンカー・駐車回避を考えない。
 * 前車・信号・一時停止だけは一括更新のときに見て、停止線と前車を越えないよう進む量を抑える。
 * プレイヤーが近づいて中距離・近距離に戻ったら、溜まっていた分をその場で進めてから通常処理に戻る
 */
export const MOB_LOD_FAR_TICKS = 10
/** 遠方の一括更新を何分割して進めるか（1秒を0.25秒刻み。信号の色の変化と停止線を拾うため） */
const MOB_FAR_SUBSTEPS = 4

/** MOB の更新頻度を決める基準点（プレイヤーの位置） */
export interface FocusPoint {
  x: number
  z: number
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
  /** motorway = 首都高（既定）、ground = 一般道、bicycle = 自転車（一般道の左端） */
  mode?: 'motorway' | 'ground' | 'bicycle'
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
  const r = v / Math.max(v0, 0.1)
  const free = 1 - r * r * r * r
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
/** 車線リスト（buildLanes の回数と、並び替え確認が要る回数をリスト自体に覚えさせる） */
type LaneList = Vehicle[] & { round?: number; sortRound?: number }

/**
 * エッジの中心・半径・長さ・種類を型付き配列に写したもの（道路網ごとに1回だけ作る）。
 * 23区全域ではエッジが80万本あり、毎tick車ごとに Edge オブジェクトを引くと
 * ヒープ上に散らばったオブジェクトと箱入りの小数を読みに行くキャッシュミスが主コストになる。
 * 遠方間引きの距離判定・停止線の判定・配信範囲の判定はこの配列だけで済ませる
 */
interface EdgeGeomCache {
  cx: Float32Array
  cz: Float32Array
  radius: Float32Array
  length: Float64Array
  motorway: Uint8Array
}
const edgeGeomCache = new WeakMap<RoadNetwork, EdgeGeomCache>()

export function edgeGeom(net: RoadNetwork): EdgeGeomCache {
  let g = edgeGeomCache.get(net)
  if (!g) {
    const n = net.allEdges.length
    g = {
      cx: new Float32Array(n), cz: new Float32Array(n), radius: new Float32Array(n),
      length: new Float64Array(n), motorway: new Uint8Array(n),
    }
    for (const e of net.allEdges) {
      g.cx[e.id] = e.cx
      g.cz[e.id] = e.cz
      g.radius[e.id] = e.radius
      g.length[e.id] = e.length
      g.motorway[e.id] = e.kind === 'motorway' ? 1 : 0
    }
    edgeGeomCache.set(net, g)
  }
  return g
}

/**
 * 車のオブジェクトを作る。省略可能なフィールドも含めて全部を同じ順番で初期化する。
 * 途中でフィールドを足すと V8 の隠しクラスが車ごとにばらけ、step の中のプロパティ参照が
 * メガモーフィック（遅い辞書引き）になる。全車を同じ形に揃えるだけで step が大きく速くなる
 */
function makeVehicle(id: number, type: number, desire: number, cruise: number | undefined, cooldown: number, ghost: boolean): Vehicle {
  return {
    id, active: ghost, edge: 0, next: -1, lane: 0, lanePos: 0, s: 0, v: 0, type, desire, cruise, cooldown,
    braking: false, a: 0, ghost, held: false, stopped: false, stuck: 0, avoiding: false, parked: false,
    indicator: 0, pendingLane: -1, pendingT: 0, stoppedT: 0, odo: 0, signalGraceUntil: undefined,
    turnHoldT: 0, turnHoldDir: 0, lod: undefined, coarseT: 0, coarseGap: undefined, coarseLeaderV: 0,
    laneList: undefined, laneListKey: -1,
  }
}
/** 車線内の並び替え（毎回クロージャを作らない） */
const byS = (a: Vehicle, b: Vehicle) => a.s - b.s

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
  private readonly idBase: number
  private lanesMap = new Map<number, LaneList>()
  private lanesRound = 0
  private approach = new Map<number, Vehicle[]>()
  /** 前回の buildLanes / buildApproach で使ったリスト（全キーを毎回消さないため） */
  private lanesUsed: LaneList[] = []
  private sortLists: LaneList[] = []
  private approachUsed: Vehicle[][] = []
  /** 合流点までの距離順の並び替え（クロージャを使い回す） */
  private byRemain = (a: Vehicle, b: Vehicle) =>
    this.net.allEdges[a.edge].length - a.s - (this.net.allEdges[b.edge].length - b.s)
  /** 加速度を計算する車の印（遠方間引き） */
  private due = new Uint8Array(0)
  /** この tick に加速度を計算する車の番号（合流判定で全車を走査しないため） */
  private dueList: number[] = []
  /** この tick に位置を進める車の番号（遠方の計算しない車は入れない） */
  private moveList: number[] = []
  private moveFlag = new Uint8Array(0)
  /**
   * 遠方 MOB の一括更新（簡略化）を使うか。切ると従来どおり遠方も 1Hz で加速度を計算し
   * 位置は毎tick進める（管理画面の「遠方MOBの簡略化」。サーバーが入れる）
   */
  farSaver = true
  /** 更新頻度の基準点（null = 全車毎tick計算、空 = 全車遠方扱い） */
  private focus: FocusPoint[] | null = null
  /** 前回区分を全車再判定したときの基準点（大きく動いたら再判定する） */
  private focusSnapshot: FocusPoint[] | null = null
  /** 直近の step での区分ごとの台数（/stats 用） */
  readonly lodCounts = { near: 0, mid: 0, far: 0 }
  // 毎tickのアロケーションを避けるための作業用
  private leaderGap = 0
  private leaderDv = 0
  private nbAhead: Vehicle | undefined
  private nbBehind: Vehicle | undefined
  private chooseWeights = new Float64Array(16)
  private typeTable: number[] = []
  private ghosts: Vehicle[] = []
  /** ゴーストが止まったままの記録（キー = エッジ×車線。駐車中かどうかの判定用） */
  private ghostStill = new Map<number, { s: number; since: number }>()
  readonly mode: 'motorway' | 'ground' | 'bicycle'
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
    this.idBase = this.nextId
    this.rng = makeRng((opts.seed ?? 12345) + (this.mode === 'ground' ? 777 : this.mode === 'bicycle' ? 4242 : 0))
    this.pool =
      this.mode === 'bicycle'
        ? // 自転車は幹線（国道・都道・区道の幹線）のうち、橋・トンネル・ランプでない所から出る。
          // 交差点では生活道路へ曲がることもある（chooseNext）が、スポーンは幹線だけ
          net.groundEdges.filter((e) => MAJOR_KINDS.includes(e.kind) && bicycleAllowed(e))
        : this.mode === 'ground'
          ? net.groundEdges.filter((e) => MAJOR_KINDS.includes(e.kind))
          : net.simEdges
    this.stopLine =
      this.mode === 'motorway' ? new Float32Array(net.allEdges.length).fill(DEFAULT_STOP_LINE) : stopLinesOf(net)
    if (this.mode !== 'motorway') {
      // 一般道は道が細かいので、出口で消えた車は道路網のどこからでも出し直す
      this.entries = this.pool
      for (const e of this.pool)
        this.poolWeights.push((this.poolTotal += e.length * (this.mode === 'bicycle' ? 1 : e.simLanes)))
    } else {
      // 入口 = 手前につながる道がない高速道路（範囲外から入ってくる本線・一般道からの入口ランプ）
      this.entries = net.simEdges.filter((e) => e.prev.length === 0 && e.next.length > 0)
      if (this.entries.length === 0) this.entries = net.simEdges
    }
    VEHICLE_TYPES.forEach((t, i) => {
      // 原付は高速道路に入れないので、首都高のシミュレーションでは出さない
      if (this.mode === 'motorway' && t.name === 'moped') return
      for (let k = 0; k < t.weight; k++) this.typeTable.push(i)
    })
    this.setCount(opts.count)
    this.scatter()
  }

  /** 目標台数（増やした直後はスポーン待ちの分だけ activeCount より多い） */
  get targetCount(): number {
    return this.vehicles.length
  }

  get activeCount(): number {
    let n = 0
    for (const v of this.vehicles) if (v.active) n++
    return n
  }

  /** 台数を変える */
  setCount(count: number): void {
    while (this.vehicles.length < count) {
      if (this.mode === 'bicycle') {
        // ママチャリ65%（巡航 時速15〜22km）・スポーツ自転車35%（時速22〜30km）
        const sport = this.rng() < 0.35
        const type = VEHICLE_TYPES.findIndex((t) => t.name === (sport ? 'sport-bicycle' : 'mamachari'))
        const cruise = (sport ? 22 + this.rng() * 8 : 15 + this.rng() * 7) / 3.6
        this.vehicles.push(makeVehicle(this.nextId++, type, 1, cruise, this.rng() * 2, false))
        continue
      }
      const type = this.typeTable[Math.floor(this.rng() * this.typeTable.length)]
      const desire = pickMobDesire(this.rng())
      this.vehicles.push(makeVehicle(this.nextId++, type, desire, undefined, this.rng() * 2, false))
    }
    if (this.vehicles.length > count) this.vehicles.length = count
    if (this.due.length < this.vehicles.length) {
      this.due = new Uint8Array(this.vehicles.length)
      this.moveFlag = new Uint8Array(this.vehicles.length)
    }
  }

  /**
   * 更新頻度の基準点（プレイヤーの位置）を入れる。
   * 近い MOB は毎tick、中距離は加速度だけ間引き、遠方（4500m超）は加速度も位置も
   * 1秒ごとにまとめて進める簡略更新にする（farSaver が有効なとき）。
   * null を入れると全車毎tick計算（従来どおり）、空配列だと全車が遠方扱いになる。
   */
  setFocus(points: FocusPoint[] | null): void {
    this.focus = points
  }

  /** 指定エッジの希望速度を下げる（意図的に渋滞を起こす場所）。factor=1 で解除 */
  setSlowZone(edgeId: number, factor: number): void {
    if (factor >= 1) this.slow.delete(edgeId)
    else this.slow.set(edgeId, factor)
  }

  /**
   * プレイヤーの車の位置を伝える（MOB はプレイヤーの後ろで止まる。
   * 2車線以上の道の一番左の車線に駐車している場合は、右から避けて通行を試みる）
   */
  setGhosts(list: Ghost[]): void {
    let gi = 0
    const stillKeys = new Set<number>()
    for (const g of list) {
      const e = this.net.allEdges[g.edge]
      if (!e || !e.sim || !Number.isFinite(g.s)) continue
      // 自分の受け持ち（首都高・一般道）のエッジだけ
      if ((e.kind === 'motorway') !== (this.mode === 'motorway')) continue
      const lp = Math.max(0, Math.min(e.simLanes - 1, g.lanePos))
      const frac = lp - Math.floor(lp)
      const laneA = frac > 0.25 && frac < 0.75 ? Math.floor(lp) : Math.round(lp)
      const laneB = frac > 0.25 && frac < 0.75 ? Math.min(e.simLanes - 1, Math.ceil(lp)) : laneA
      for (let li = 0; li < (laneB === laneA ? 1 : 2); li++) {
        const lane = li === 0 ? laneA : laneB
        let gv = this.ghosts[gi]
        if (!gv) {
          gv = makeVehicle(0, 0, 1, undefined, 1e9, true)
          this.ghosts.push(gv)
        }
        gv.edge = e.id
        gv.lane = lane
        gv.lanePos = lane
        gv.s = g.s
        gv.v = Math.max(0, g.v)
        // 駐車中かどうか: 止まったまま数秒たったら駐車とみなす。
        // ただし赤・黄信号や一時停止の手前で止まっているのは信号待ちなので駐車にしない
        const key = laneKey(e.id, lane)
        stillKeys.add(key)
        let still = this.ghostStill.get(key)
        if (gv.v > 0.5 || !still || Math.abs(still.s - g.s) > 2) {
          still = { s: g.s, since: this.time }
          this.ghostStill.set(key, still)
        }
        let waiting = false
        if (this.mode !== 'motorway') {
          const toLine = e.length - g.s - this.stopLine[e.id]
          if (toLine > -2 && toLine < 45) {
            if (e.signal >= 0) {
              const st = this.signalControl ? this.signalControl.state(e, this.time) : signalState(e, this.time)
              waiting = st !== 0
            } else if (e.stopSign) waiting = true
          }
        }
        gv.parked = !waiting && this.time - still.since > 2.5
        gi++
      }
    }
    this.ghosts.length = gi
    for (const key of this.ghostStill.keys()) if (!stillKeys.has(key)) this.ghostStill.delete(key)
  }

  /**
   * プレイヤーの車に押された車を動かす（ぶつかった勢いで、進む向きに dv だけ速く・ds だけ前へ。後ろ向きはマイナス）。
   * MOB は道路に沿ってしか動かないので、横向きの押し出しはプレイヤーの車の側で受け持つ。見つかれば true
   */
  push(id: number, dv: number, ds: number): boolean {
    for (const v of this.vehicles) {
      if (v.id !== id || !v.active) continue
      // 自転車は押されても時速30kmを超えない（巡航速度の上限に合わせる）
      v.v = Math.max(0, Math.min(v.v + dv, this.mode === 'bicycle' ? 30 / 3.6 : 45))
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
    const weights = edges.map((e) => (total += e.length * (this.mode === 'bicycle' ? 1 : e.simLanes)))
    for (const v of this.vehicles) {
      const r = this.rng() * total
      let i = 0
      while (weights[i] < r) i++
      const e = edges[i]
      v.edge = e.id
      // 自転車は必ず一番左（lane 0。描画側で道路の左端から0.5mの位置に置く）
      v.lane = this.mode === 'bicycle' ? 0 : Math.floor(this.rng() * e.simLanes)
      v.lanePos = v.lane
      v.s = this.rng() * e.length
      v.v = this.mode === 'bicycle' ? (v.cruise ?? 5) : this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.8
      v.next = this.chooseNext(e)
      v.odo = 0
      v.signalGraceUntil = undefined
      v.active = true
    }
    // 重なっている車は一旦しまう（あとで入口から出てくる）。
    // 初回は全リストの並び替え確認が要るので moveFlag を全部立てる
    this.moveFlag.fill(1)
    this.buildLanes()
    this.moveFlag.fill(0)
    for (const list of this.lanesUsed) {
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i]
        if (b.s - VEHICLE_TYPES[b.type].length - a.s < 4) b.active = false
      }
    }
  }

  private chooseNext(e: Edge): number {
    const n = e.next
    if (n.length === 0) return -1
    if (this.mode === 'bicycle') {
      // 自転車は首都高・橋・トンネル・ランプ・施設内の道へは進まない。
      // 進める先がなければ出口で消えて、別の場所から出し直す
      const ok = n.filter((id) => bicycleAllowed(this.net.allEdges[id]))
      if (ok.length === 0) return -1
      if (ok.length === 1) return ok[0]
      const m = e.pointCount - 1
      const a0 = Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      let total = 0
      if (this.chooseWeights.length < ok.length) this.chooseWeights = new Float64Array(ok.length)
      const w = this.chooseWeights
      for (let i = 0; i < ok.length; i++) {
        const id = ok[i]
        const c = this.net.allEdges[id]
        if (e.banned(id, this.hour)) { w[i] = total; continue }
        const a1 = Math.atan2(c.zs[1] - c.zs[0], c.xs[1] - c.xs[0])
        const straight = Math.cos(a1 - a0) > 0.85
        // 幹線を主に走り、生活道路へはときどき曲がる（ママチャリらしい寄り道）
        const kindW = MAJOR_KINDS.includes(c.kind) ? (c.kind === 'tertiary' && e.kind !== 'tertiary' ? 0.4 : 1) : 0.25
        w[i] = total += (straight ? 5 : 1) * kindW
      }
      if (total <= 0) return -1
      const r = this.rng() * total
      for (let i = 0; i < ok.length; i++) if (w[i] >= r && (i === 0 ? w[i] > 0 : w[i] > w[i - 1])) return ok[i]
      return -1
    }
    if (n.length === 1) return n[0]
    if (this.mode === 'ground') {
      // 一般道: まっすぐ行く車が多く、ときどき曲がる。幹線から細い道へはあまり曲がらない。
      // 指定方向外進行禁止・右左折禁止の先へは行かない
      const m = e.pointCount - 1
      const a0 = Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      let total = 0
      if (this.chooseWeights.length < n.length) this.chooseWeights = new Float64Array(n.length)
      const w = this.chooseWeights
      for (let i = 0; i < n.length; i++) {
        const id = n[i]
        const c = this.net.allEdges[id]
        if (e.banned(id, this.hour)) { w[i] = total; continue }
        const a1 = Math.atan2(c.zs[1] - c.zs[0], c.xs[1] - c.xs[0])
        const straight = Math.cos(a1 - a0) > 0.85
        const kindW = MAJOR_KINDS.includes(c.kind) ? (c.kind === 'tertiary' && e.kind !== 'tertiary' ? 0.4 : 1) : 0.02
        w[i] = total += (straight ? 5 : 1) * kindW
      }
      if (total <= 0) return -1
      const r = this.rng() * total
      for (let i = 0; i < n.length; i++) if (w[i] >= r && (i === 0 ? w[i] > 0 : w[i] > w[i - 1])) return n[i]
      return -1
    }
    // 本線を優先、ランプ（出口・JCT）は少なめ
    let total = 0
    if (this.chooseWeights.length < n.length) this.chooseWeights = new Float64Array(n.length)
    const w = this.chooseWeights
    for (let i = 0; i < n.length; i++) w[i] = total += this.net.allEdges[n[i]].link && !e.link ? 1 : 3
    const r = this.rng() * total
    for (let i = 0; i < n.length; i++) if (w[i] >= r) return n[i]
    return n[n.length - 1]
  }

  private buildLanes(): void {
    // 前回使ったリストだけ空にする（Map には過去の全キーが残るので、全部回ると無駄が大きい）。
    // スポーンは buildLanes の後で車線リストへ直接入れるため、空でないリストが
    // lanesUsed に入っていないことがある。そのまま使うとその車線の加速度が
    // 二度と計算されなくなるので、この回で初めて触るリストは必ず空にして登録する
    for (const list of this.lanesUsed) list.length = 0
    this.lanesUsed.length = 0
    this.sortLists.length = 0
    const round = ++this.lanesRound
    const listFor = (edge: number, lane: number): LaneList => {
      const k = laneKey(edge, lane)
      let list = this.lanesMap.get(k)
      if (!list) this.lanesMap.set(k, (list = []))
      if (list.round !== round) {
        list.round = round
        list.length = 0
        this.lanesUsed.push(list)
      }
      return list
    }
    for (let vi = 0; vi < this.vehicles.length; vi++) {
      const v = this.vehicles[vi]
      if (!v.active) continue
      // 大半の車は前回と同じエッジ・車線にいるので、リストの参照を車に覚えさせて
      // Map 引き直しを避ける（毎tick全車ぶん引くのが buildLanes の主コストだった）
      const k = laneKey(v.edge, v.lane)
      let list = (v.laneListKey === k ? v.laneList : undefined) as LaneList | undefined
      if (!list) {
        list = listFor(v.edge, v.lane)
        v.laneList = list
        v.laneListKey = k
      } else if (list.round !== round) {
        list.round = round
        list.length = 0
        this.lanesUsed.push(list)
      }
      list.push(v)
      // 位置が動く車がいるリストだけ並び替えを確認する（遠方の止まっている車だけの
      // リストは前回の並びのままなので確認自体が無駄）
      if (this.moveFlag[vi] && list.sortRound !== round) {
        list.sortRound = round
        this.sortLists.push(list)
      }
    }
    for (const g of this.ghosts) {
      const list = listFor(g.edge, g.lane)
      list.push(g)
      if (list.sortRound !== round) {
        list.sortRound = round
        this.sortLists.push(list)
      }
    }
    for (const list of this.sortLists) {
      // 前回とほぼ同じ並びなので、崩れているリストだけ並び替える
      for (let i = 1; i < list.length; i++) {
        if (list[i].s < list[i - 1].s) {
          list.sort(byS)
          break
        }
      }
    }
  }

  /** 合流点に向かっている車を、合流先の車線ごとに集める */
  private buildApproach(): void {
    for (const list of this.approachUsed) list.length = 0
    this.approachUsed.length = 0
    const edges = this.net.allEdges
    // 加速度を計算する車だけ見る（遠方の大半はこの tick では計算しないので全車走査は無駄）
    for (const i of this.dueList) {
      const v = this.vehicles[i]
      if (!v.active || v.next < 0 || v.held) continue
      const e = edges[v.edge]
      if (e.length - v.s > 100) continue
      const ne = edges[v.next]
      const k = laneKey(ne.id, Math.min(v.lane, ne.simLanes - 1))
      let list = this.approach.get(k)
      if (!list) this.approach.set(k, (list = []))
      if (list.length === 0) this.approachUsed.push(list)
      list.push(v)
    }
    for (const list of this.approachUsed) {
      if (list.length > 1) list.sort(this.byRemain)
    }
  }

  private desiredSpeed(v: Vehicle, e: Edge): number {
    // 自転車は制限速度によらず、生成時に抽選した巡航速度（時速15〜30km）で走る
    if (this.mode === 'bicycle') return v.cruise ?? 5
    // 希望速度は車ごとの抽選値（MOB_SPEED_DISTRIBUTION）。首都高・一般道とも同じ分布。
    // 原付だけは最高速度60km/hで頭打ち（制限60km/hの道で希望速度の倍率が効いても超えない）
    const want = (e.limit / 3.6) * v.desire * (this.slow.size ? (this.slow.get(e.id) ?? 1) : 1)
    return VEHICLE_TYPES[v.type].name === 'moped' ? Math.min(want, 60 / 3.6) : want
  }

  /** 信号の色（信号優先制御があれば実効色。at は遠方の一括更新で先の時刻を見るため） */
  private signalColor(e: Edge, at: number = this.time): number {
    return this.signalControl ? this.signalControl.state(e, at) : signalState(e, at)
  }

  /**
   * 青信号を通過した直後で、停止線が猶予距離（SIGNAL_PASS_GRACE_M）以内にある信号か。
   * 中央分離帯のある道路の右折で、交差点に入った先の信号で交差点内に止まらないため
   */
  private signalInGrace(v: Vehicle, toLine: number): boolean {
    return v.signalGraceUntil !== undefined && (v.odo ?? 0) + toLine <= v.signalGraceUntil + 0.01
  }

  /** 前の車までの距離と速度差（結果は leaderGap / leaderDv に入る） */
  private leader(v: Vehicle, list: Vehicle[], idx: number, e: Edge): void {
    let gap = NO_GAP
    let dv = 0
    // 一般道: 赤信号・黄信号（止まれるとき）・一時停止は、停止線に止まっている車があるとみなす
    v.held = false
    if (this.mode !== 'motorway') {
      const remain = e.length - v.s
      // 停止線（交差点の手前。横断歩道の手前に引いた線。junctions.ts で決める）
      const toLine = remain - this.stopLine[e.id]
      if (toLine > -1 && toLine < 80) {
        let hold = false
        if (e.signal >= 0) {
          const st = this.signalColor(e)
          hold = !this.signalInGrace(v, toLine) && (st === 2 || (st === 1 && toLine > (v.v * v.v) / (2 * 3.5)))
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
      this.leaderGap = gap
      this.leaderDv = dv
      return
    }
    if (v.held) {
      this.leaderGap = gap
      this.leaderDv = dv
      return
    }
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
    this.leaderGap = gap
    this.leaderDv = dv
  }

  /** 隣の車線での前後の車（結果は nbAhead / nbBehind に入る） */
  private neighbors(list: Vehicle[] | undefined, s: number): void {
    if (!list || list.length === 0) {
      this.nbAhead = undefined
      this.nbBehind = undefined
      return
    }
    let lo = 0, hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].s < s) lo = mid + 1
      else hi = mid
    }
    this.nbAhead = list[lo]
    this.nbBehind = list[lo - 1]
  }

  /**
   * 隣の車線へ移れるか（前後の車との間隔と、後ろの車に急ブレーキを踏ませないか）。
   * 移れる場合は移った先の前車までの距離、移れない場合は -1。前後の車は nbAhead / nbBehind に残る
   */
  private laneChangeGap(v: Vehicle, e: Edge, nl: number): number {
    this.neighbors(this.lanesMap.get(laneKey(e.id, nl)), v.s)
    const ahead = this.nbAhead
    const behind = this.nbBehind
    const gapAhead = ahead ? ahead.s - VEHICLE_TYPES[ahead.type].length - v.s : NO_GAP
    const gapBehind = behind ? v.s - VEHICLE_TYPES[v.type].length - behind.s : NO_GAP
    if (gapAhead < 5 + v.v * 0.4) return -1
    if (gapBehind < 4 + (behind ? behind.v * 0.8 : 0)) return -1
    if (behind && idm(behind.v, behind.v + 5, gapBehind, behind.v - v.v) < -3.5) return -1
    return gapAhead
  }

  private spawn(v: Vehicle): boolean {
    let e = this.entries[Math.floor(this.rng() * this.entries.length)]
    let s0 = 0
    if (this.mode !== 'motorway') {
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
    const lane = this.mode === 'bicycle' ? 0 : Math.floor(this.rng() * e.simLanes)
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
    v.odo = 0
    v.signalGraceUntil = undefined
    v.pendingLane = -1
    v.indicator = 0
    v.stoppedT = 0
    v.avoiding = false
    v.coarseT = 0
    v.coarseGap = undefined
    v.laneList = undefined
    v.laneListKey = -1
    v.v = this.mode === 'bicycle' ? (v.cruise ?? 5) * 0.8 : this.mode === 'ground' ? 0 : (e.limit / 3.6) * 0.7
    v.next = this.chooseNext(e)
    v.active = true
    v.a = 0
    v.cooldown = 2
    if (list) {
      list.push(v)
      list.sort(byS)
      v.laneList = list
    } else {
      const nl = [v]
      this.lanesMap.set(laneKey(e.id, lane), nl)
      v.laneList = nl
    }
    v.laneListKey = laneKey(e.id, lane)
    return true
  }

  step(dt: number): void {
    const edges = this.net.allEdges
    // 遠方間引き: 基準点（プレイヤー）から遠い車ほど計算を間引く。
    // 近距離（描画範囲＋余裕）は毎tick、中距離は加速度だけ2Hz（位置は毎tick）、
    // 遠方（どのプレイヤーの描画範囲にも入っていない）は加速度も位置も1秒ごとに
    // まとめて進める簡略更新にする（farSaver を切ると遠方も従来どおり1Hz＋位置毎tick）
    const focus = this.focus
    const farTicks = this.farSaver ? MOB_LOD_FAR_TICKS : 10
    // 基準点が大きく動いた（ジャンプ・参加・離脱）ら区分を全車再判定する。
    // 遠方だった車が描画範囲に入ったのに固まって見えるのを防ぐ
    let forceTier = false
    if (focus && this.focusSnapshot) {
      if (focus.length !== this.focusSnapshot.length) forceTier = true
      else
        for (let i = 0; i < focus.length; i++) {
          const dx = focus[i].x - this.focusSnapshot[i].x
          const dz = focus[i].z - this.focusSnapshot[i].z
          if (dx * dx + dz * dz > 300 * 300) forceTier = true
        }
    } else if (focus) forceTier = true
    if (forceTier && focus) this.focusSnapshot = focus.map((f) => ({ x: f.x, z: f.z }))
    this.lodCounts.near = 0
    this.lodCounts.mid = 0
    this.lodCounts.far = 0
    this.dueList.length = 0
    for (const i of this.moveList) this.moveFlag[i] = 0
    this.moveList.length = 0
    const geom = edgeGeom(this.net)
    const gcx = geom.cx, gcz = geom.cz, grad = geom.radius
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i]
      if (!v.active) {
        this.due[i] = 0
        continue
      }
      // 区分の再判定は5tickに1回だけ（車ごとにずらす）。近距離の余裕は描画範囲より
      // 300m広く取ってあるので、プレイヤーが近づいても0.5秒の遅れで破綻しない
      let k = v.lod ?? 1
      if (!focus) k = 1
      else if (forceTier || v.lod === undefined || (this.tick + i) % 5 === 0) {
        const ei = v.edge
        const nearR = MOB_LOD_NEAR_M + grad[ei]
        const midR = MOB_LOD_MID_M + grad[ei]
        const ecx = gcx[ei], ecz = gcz[ei]
        k = farTicks
        for (const f of focus) {
          const dx = ecx - f.x
          const dz = ecz - f.z
          const d2 = dx * dx + dz * dz
          if (d2 <= nearR * nearR) {
            k = 1
            break
          }
          if (d2 <= midR * midR) k = MOB_LOD_MID_TICKS
        }
      }
      v.lod = k
      if (k === 1) this.lodCounts.near++
      else if (k === MOB_LOD_MID_TICKS) this.lodCounts.mid++
      else this.lodCounts.far++
      // 車ごとに位相をずらして、同じtickに計算が集中しないようにする。
      // 遠方から中・近距離へ戻った車は、溜まっていた移動をこの tick で進めるため必ず計算する
      const due = (this.tick + i) % k === 0 || (k < farTicks && (v.coarseT ?? 0) > 0)
      this.due[i] = due ? 1 : 0
      if (due) this.dueList.push(i)
      if (k < farTicks || due || !this.farSaver) {
        this.moveList.push(i)
        this.moveFlag[i] = 1
      }
      else v.coarseT = (v.coarseT ?? 0) + dt
    }
    this.buildLanes()
    // 出口から出た車を入口から出し直す（1回の更新で多すぎないように）
    let spawned = 0
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i]
      if (v.active || spawned > 15) continue
      if (this.spawn(v)) {
        spawned++
        if (!this.due[i]) {
          this.due[i] = 1
          this.dueList.push(i)
        }
        this.moveList.push(i)
        this.moveFlag[i] = 1
      }
    }
    this.buildApproach()

    // 1) 加速度を計算（この tick に計算する車だけ。間引き中の車は前回の加速度のまま進む）
    for (const vi of this.dueList) {
        const v = this.vehicles[vi]
        if (!v.active || v.ghost) continue
        const list = v.laneList
        if (!list) continue
        const i = list.indexOf(v)
        if (i < 0) continue
        const e = edges[v.edge]
        this.leader(v, list, i, e)
        const gap = this.leaderGap
        const dv = this.leaderDv
        v.cooldown -= dt * (v.lod ?? 1)
        // 遠方から戻って溜まった移動を進める車も、前車・停止線を越えないよう上限を記録する
        if ((v.coarseT ?? 0) > 0) {
          v.coarseGap = gap
          v.coarseLeaderV = Math.max(0, v.v - dv)
        }
        let a = idm(v.v, this.desiredSpeed(v, e), gap, dv)
        if (this.mode === 'bicycle') {
          // 自転車は車線変更もウィンカーもハザードもしない（常に左端）。
          // 前の自転車・赤信号・一時停止・プレイヤーの車には IDM で止まる。
          // 加速はママチャリ 0.7m/s²・スポーツ 1.1m/s² までに抑える（車の 1.5 より緩やか）
          const accelCap = VEHICLE_TYPES[v.type].name === 'sport-bicycle' ? 1.1 : 0.7
          if (a > accelCap) a = accelCap
          v.indicator = 0
          v.pendingLane = -1
          v.a = a
          if (this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS) {
            v.coarseGap = gap
            v.coarseLeaderV = Math.max(0, v.v - dv)
          }
          continue
        }
        if (this.farSaver && (v.lod ?? 1) >= MOB_LOD_FAR_TICKS) {
          // 遠方の一括更新: 前車・信号・一時停止への IDM だけ計算し、車線変更・
          // ウィンカー・駐車回避・ハザードは考えない（誰の描画範囲にも入っていないため。
          // 車線はそのままなので交通量・渋滞の統計は保たれる）。進む量の上限は位置側で使う
          v.indicator = 0
          v.pendingLane = -1
          v.avoiding = false
          v.a = a
          v.coarseGap = gap
          v.coarseLeaderV = Math.max(0, v.v - dv)
          continue
        }

        // 2) ウィンカーと車線変更。車線変更は決めてから3秒間ウィンカーを出してから移る
        //    （アクション3秒前から完了まで。移る直前に安全を再確認し、危なければ待つ）
        const stepT = dt * (v.lod ?? 1)
        let indicator = 0
        if (v.pendingLane !== undefined && v.pendingLane >= 0 && v.pendingLane !== v.lane) {
          indicator = v.pendingLane > v.lane ? 2 : 1
          v.pendingT = (v.pendingT ?? 0) - stepT
          if (e.length - v.s < 25) {
            // 交差点の直前では車線変更をやめる
            v.pendingLane = -1
            indicator = 0
          } else if (v.pendingT <= 0) {
            const gapAhead = this.laneChangeGap(v, e, v.pendingLane)
            const ahead = this.nbAhead
            // 左へ戻る場合は、左の前方に駐車中のプレイヤーがいないことも確認する
            const parkedAhead =
              v.pendingLane < v.lane &&
              ahead?.ghost &&
              ahead.parked &&
              ahead.s - VEHICLE_TYPES[ahead.type].length - v.s < 60
            if (gapAhead >= 0 && !parkedAhead && (v.pendingLane > v.lane || gapAhead > 12)) {
              v.lane = v.pendingLane
              v.pendingLane = -1
              v.cooldown = 3 + this.rng() * 2
              a = idm(v.v, this.desiredSpeed(v, e), gapAhead, ahead ? v.v - ahead.v : 0)
            } else if (v.pendingT < -6) {
              // 6秒待っても入れなければ諦める（その間は従来どおり止まる／走る）
              v.pendingLane = -1
              v.cooldown = 2
              indicator = 0
            }
          }
        } else {
          v.pendingLane = -1
        }
        const laneChangePending = v.pendingLane !== undefined && v.pendingLane >= 0

        // 2a) 駐車中のプレイヤーを右から避ける（2車線以上の道の一番左の車線に駐車している場合だけ。
        //     1車線の道や左端以外の車線で止まっている場合は避けず、従来どおり後ろで止まる→クラクション）
        const aheadVeh = list[i + 1]
        // 駐車中のプレイヤーが交差点の先（次のエッジ）の一番左にいる場合も対象にする
        let parkedGap = aheadVeh?.ghost && aheadVeh.parked ? aheadVeh.s - VEHICLE_TYPES[aheadVeh.type].length - v.s : -1
        let parkedS = aheadVeh?.ghost && aheadVeh.parked ? aheadVeh.s : -1
        if (parkedGap < 0 && !aheadVeh && v.next >= 0) {
          const ne = edges[v.next]
          if (ne.simLanes >= 2) {
            const first = this.lanesMap.get(laneKey(ne.id, 0))?.[0]
            if (first?.ghost && first.parked) {
              parkedGap = e.length - v.s + first.s - VEHICLE_TYPES[first.type].length
              parkedS = e.length + first.s
            }
          }
        }
        if (
          v.lane === 0 &&
          e.simLanes >= 2 &&
          parkedGap >= 0 &&
          parkedGap < Math.max(95, v.v * 6) &&
          e.length - v.s > 30 &&
          !laneChangePending
        ) {
          // 右車線が駐車車両の先まで詰まっている場合は、入っても進めないので避けにいかない
          const rightList = this.lanesMap.get(laneKey(e.id, 1)) ?? []
          const rightBlocked = rightList.some((o) => o.s > v.s - 5 && o.s < parkedS + 15 && o.v < 2)
          const gapAhead = rightBlocked ? -1 : this.laneChangeGap(v, e, 1)
          if (gapAhead >= 0) {
            // 右ウィンカーを3秒出してから移る（pending の処理で実行される）
            v.pendingLane = 1
            v.pendingT = 3
            v.avoiding = true
            indicator = 2
          } else if (v.cooldown > 0.4) {
            // 右車線が詰まっていて避けられない間は、短い間隔で入り直せるか試し続ける
            // （無理に突っ込まず、その間は従来どおり後ろで止まる）
            v.cooldown = 0.4
          }
        } else if (v.avoiding && v.lane > 0 && v.cooldown <= 0 && e.length - v.s > 40 && !laneChangePending) {
          // 2b) 駐車車両を通過したら左車線へ戻る（左が十分空いていて、駐車中のプレイヤーが
          //     まだ左の前方にいない場合だけ）
          const gapAhead = this.laneChangeGap(v, e, v.lane - 1)
          const leftAhead = this.nbAhead
          const parkedAhead =
            leftAhead?.ghost && leftAhead.parked && leftAhead.s - VEHICLE_TYPES[leftAhead.type].length - v.s < 60
          if (gapAhead > 25 && !parkedAhead) {
            // 左ウィンカーを3秒出してから戻る
            v.pendingLane = v.lane - 1
            v.pendingT = 3
            indicator = 1
          }
        }
        if (v.lane === 0 && !(v.pendingLane !== undefined && v.pendingLane > 0)) v.avoiding = false

        // 2c) 車線変更（簡易MOBIL）
        if (v.cooldown <= 0 && e.simLanes > 1 && e.length - v.s > 60 && !laneChangePending) {
          v.cooldown = 0.6 + this.rng() * 0.6
          const v0 = this.desiredSpeed(v, e)
          let best = 0
          let bestLane = -1
          let bestAcc = a
          for (const nl of [v.lane - 1, v.lane + 1]) {
            if (nl < 0 || nl >= e.simLanes) continue
            this.neighbors(this.lanesMap.get(laneKey(e.id, nl)), v.s)
            const ahead = this.nbAhead
            const behind = this.nbBehind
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
            // ウィンカーを3秒出してから移る（bestAcc は移った後の加速の目安として使わない）
            void bestAcc
            v.pendingLane = bestLane
            v.pendingT = 3
            if (bestLane > v.lane && parkedGap >= 0) v.avoiding = true
            indicator = bestLane > v.lane ? 2 : 1
          }
        }
        // 右左折のウィンカー（曲がる3秒前から、曲がり終わるまで）
        if (v.turnHoldT !== undefined && v.turnHoldT > 0) {
          v.turnHoldT -= stepT
          if (!indicator) indicator = v.turnHoldDir ?? 0
        }
        if (!indicator && v.next >= 0) {
          const remain = e.length - v.s
          if (remain < Math.max(25, v.v * 3.5)) {
            const ne = edges[v.next]
            const m = e.pointCount - 1
            const a0 = Math.atan2(-(e.zs[m] - e.zs[m - 1]), e.xs[m] - e.xs[m - 1])
            const a1 = Math.atan2(-(ne.zs[1] - ne.zs[0]), ne.xs[1] - ne.xs[0])
            let diff = a1 - a0
            diff = Math.atan2(Math.sin(diff), Math.cos(diff))
            if (diff > 0.42) indicator = 1
            else if (diff < -0.42) indicator = 2
          }
        }
        // 車線変更中（見た目の車線位置が移っている間）も出し続ける
        if (!indicator && Math.abs(v.lane - v.lanePos) > 0.05) indicator = v.lane > v.lanePos ? 2 : 1
        // ハザード: 信号待ちでも前車の列でもないのに止まったままの車（動けない・駐車状態）。
        // 信号待ちと渋滞の列では出さない
        if (v.v < 0.3 && !v.held && gap > 15) v.stoppedT = (v.stoppedT ?? 0) + stepT
        else v.stoppedT = 0
        if ((v.stoppedT ?? 0) > 5) indicator = 3
        v.indicator = indicator
        v.a = a
    }

    // 3) 位置を進める。近・中距離は毎tick（中距離の間引き中は前回の加速度で進む）。
    //    遠方は計算する tick まで位置も止めておき、溜まった分を分割してまとめて進める。
    //    遠方から近づいて戻った車も、溜まった分をこの tick で進めてから通常処理に戻る
    for (const i of this.moveList) {
      const v = this.vehicles[i]
      if (!v.active) continue
      const advanceT = dt + (v.coarseT ?? 0)
      v.coarseT = 0
      const bulk = advanceT > dt + 1e-9
      const a = Math.max(-MAX_DECEL, v.a)
      v.braking = a < -1.2
      // 一般道で、交差点の譲り合いなどで動けなくなった車は、しばらくしたら別の場所から出し直す
      if (this.mode !== 'motorway') {
        v.stuck = !v.held && v.v < 0.3 ? (v.stuck ?? 0) + advanceT : 0
        if (v.stuck > 40) {
          v.active = false
          v.stuck = 0
          continue
        }
      }
      // 一括で進める量の上限: 計算時点の前車・停止線までの距離＋前車がその間に進む分。
      // これで一括更新でも前車に重なったり停止線を越えたりしない
      let travelCap = Infinity
      const coarseGap0 = bulk ? v.coarseGap : undefined
      if (coarseGap0 !== undefined && coarseGap0 < NO_GAP / 2) {
        travelCap = Math.max(
          0,
          coarseGap0 - (v.held ? IDM_S0 : 6) + (v.coarseLeaderV ?? 0) * advanceT * 0.7,
        )
      }
      v.coarseGap = undefined
      // 一括更新の分割ごとに前車との距離で加速度を計算し直すための希望速度
      const bulkV0 = bulk ? this.desiredSpeed(v, edges[v.edge]) : 0
      let aCur = a
      const substeps = bulk ? MOB_FAR_SUBSTEPS : 1
      const h = advanceT / substeps
      let traveled = 0
      for (let sub = 0; sub < substeps && v.active; sub++) {
        if (bulk && coarseGap0 !== undefined && coarseGap0 < NO_GAP / 2 && !v.held) {
          // 前車が途中で止まっても追いつきすぎないよう、残りの車間で IDM を計算し直す
          const gapNow = coarseGap0 - traveled + (v.coarseLeaderV ?? 0) * sub * h
          aCur = idm(v.v, bulkV0, Math.max(gapNow, 0.1), v.v - (v.coarseLeaderV ?? 0))
          if (this.mode === 'bicycle') {
            const cap = VEHICLE_TYPES[v.type].name === 'sport-bicycle' ? 1.1 : 0.7
            if (aCur > cap) aCur = cap
          }
          aCur = Math.max(-MAX_DECEL, aCur)
        }
        v.v = Math.max(0, v.v + aCur * h)
        // 自転車は押されても時速30kmを超えない
        if (this.mode === 'bicycle' && v.v > 30 / 3.6) v.v = 30 / 3.6
        if ((!this.due[i] || bulk) && aCur > 0 && !this.slow.size) {
          // 間引き・一括更新中は希望速度を超えて加速し続けないようにする
          // （desiredSpeed の呼び出しを避けるため中身を直接書く。自転車は巡航速度が上限）
          const v0 =
            this.mode === 'bicycle'
              ? (v.cruise ?? 5)
              : Math.min((edges[v.edge].limit / 3.6) * v.desire, VEHICLE_TYPES[v.type].name === 'moped' ? 60 / 3.6 : Infinity)
          if (v.v > v0) v.v = Math.max(v0, v.v - IDM_B * h)
        }
        if (this.mode !== 'motorway' && (!this.due[i] || bulk)) {
          // 間引き・一括更新中でも赤信号・一時停止の停止線は越えない。
          // 一括更新では分割した先の時刻の色を見るので、途中で青になれば進み出せる。
          // 停止線から遠い大半の車は型付き配列だけで判定し、Edge オブジェクトは引かない
          const toLine = geom.length[v.edge] - v.s - this.stopLine[v.edge]
          if (toLine > -0.5 && toLine < v.v * h + 0.5) {
            const e = edges[v.edge]
            let hold = false
            if (e.signal >= 0) {
              const st = this.signalColor(e, this.time + sub * h)
              hold =
                !this.signalInGrace(v, toLine) &&
                (st === 2 || (st === 1 && toLine > (v.v * v.v) / (2 * 3.5)))
            } else if (e.stopSign && !v.stopped) hold = true
            if (hold) {
              const move = Math.max(0, Math.min(toLine, travelCap - traveled))
              v.s += move
              v.odo = (v.odo ?? 0) + move
              traveled += move
              v.v = 0
              v.held = true
              // 一括更新の残りの分割で青に変われば、その場で動き出せるよう待つ
              if (bulk && sub + 1 < substeps) continue
              break
            }
            if (bulk && v.held && toLine < 1 && v.v < 0.1) {
              // 停止線で待っている間に青になった（または一時停止を済ませた）
              v.held = false
              v.stopped = true
              aCur = Math.max(aCur, 0.8)
              v.v = Math.max(v.v, aCur * h)
            }
          }
        }
        let move = v.v * h
        if (traveled + move > travelCap) {
          move = Math.max(0, travelCap - traveled)
          // 前車に追いついたら前車の速度に合わせる（重ならず、列として進む）
          v.v = Math.min(v.v, v.coarseLeaderV ?? 0)
        }
        v.s += move
        v.odo = (v.odo ?? 0) + move
        traveled += move
        // 見た目の車線位置を少しずつ寄せる
        const d = v.lane - v.lanePos
        const step = 0.8 * h
        v.lanePos += Math.abs(d) < step ? d : Math.sign(d) * step

        // エッジの終わりを越えたときだけ Edge オブジェクトを引く（大半の車は越えない）
        let e = v.s > geom.length[v.edge] ? edges[v.edge] : null
        while (e && v.s > e.length) {
          if (v.next < 0) {
            v.active = false
            break
          }
          v.s -= e.length
          // 青信号（止まれずに入った黄も）を通過したら、そこから SIGNAL_PASS_GRACE_M 以内の信号は無視する。
          // odo にはエッジ終点からの行き過ぎ分（v.s）も入っているので、その分を引いて数える。
          // 赤で通過した場合は猶予を付けない（既存の猶予はそのまま残す）
          if (e.signal >= 0 && this.signalColor(e, this.time + sub * h) !== 2) {
            v.signalGraceUntil = (v.odo ?? 0) - v.s + SIGNAL_PASS_GRACE_M
          }
          // 曲がり終わるまでウィンカーを保持する
          if (v.indicator === 1 || v.indicator === 2) {
            v.turnHoldDir = v.indicator
            v.turnHoldT = 1.2
          }
          v.pendingLane = -1
          e = edges[v.next]
          v.edge = e.id
          v.lane = Math.min(v.lane, e.simLanes - 1)
          v.lanePos = Math.min(v.lanePos, e.simLanes - 1)
          v.next = this.chooseNext(e)
          v.stopped = false
        }
        if (traveled >= travelCap) break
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
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  u8[0] = MSG_TRAFFIC
  u8[1] = SNAPSHOT_VERSION
  u16[1] = n
  u32[1] = sims[0]?.tick ?? 0
  f32[2] = sims[0]?.time ?? 0
  let o = SNAPSHOT_HEADER
  let k = 0
  for (const sim of sims) {
    for (const v of sim.vehicles) {
      if (!v.active || (visible && !visible[v.edge]) || k >= n) continue
      const w = o >> 2
      u32[w] = v.id
      u32[w + 1] = v.edge
      u32[w + 2] = v.next < 0 ? 0xffffffff : v.next
      f32[w + 3] = v.s
      u16[(o >> 1) + 8] = Math.min(65535, Math.round(v.v * 100))
      u8[o + 18] = Math.min(255, Math.round(v.lanePos * 32))
      // 種類は下位5bit（自転車は21・22番）、ウィンカー・ハザードは bit5-6、ブレーキは bit7（通信量は増えない）。
      // 自転車の車線は常に0で、左端の横位置は描画側が車種から決める（配信形式は従来どおり）
      u8[o + 19] = (v.type & 0x1f) | ((v.indicator ?? 0) << 5) | (v.braking ? 0x80 : 0)
      o += SNAPSHOT_RECORD
      k++
    }
  }
  return buf
}

/**
 * encodeSims(sims, visibleEdges(net, x, z, radius, …, groundRadius)) と同じ結果を、
 * 全エッジ（80万本）を回さずに車（2万台）ごとの判定だけで作る。
 * 可視判定用にエッジ本数ぶんの配列を持つ必要もない（サーバーは格子ごとに約0.8MBを最大256個保持していた）
 */
const nearScratch: { v: Vehicle[]; n: number } = { v: [], n: 0 }
export function encodeSimsNear(
  net: RoadNetwork,
  sims: TrafficSim[],
  x: number,
  z: number,
  radius: number,
  groundRadius = 800,
): ArrayBuffer {
  const { cx, cz, radius: er, motorway } = edgeGeom(net)
  const list = nearScratch.v
  let n = 0
  for (const sim of sims) {
    for (const v of sim.vehicles) {
      if (!v.active) continue
      const i = v.edge
      const r = (motorway[i] ? radius : groundRadius) + er[i]
      const dx = cx[i] - x
      if (dx > r || dx < -r) continue
      const dz = cz[i] - z
      if (dx * dx + dz * dz >= r * r) continue
      if (n < 65535) list[n++] = v
    }
  }
  const buf = new ArrayBuffer(SNAPSHOT_HEADER + n * SNAPSHOT_RECORD)
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  const f32 = new Float32Array(buf)
  u8[0] = MSG_TRAFFIC
  u8[1] = SNAPSHOT_VERSION
  u16[1] = n
  u32[1] = sims[0]?.tick ?? 0
  f32[2] = sims[0]?.time ?? 0
  let o = SNAPSHOT_HEADER
  for (let k = 0; k < n; k++) {
    const v = list[k]
    const w = o >> 2
    u32[w] = v.id
    u32[w + 1] = v.edge
    u32[w + 2] = v.next < 0 ? 0xffffffff : v.next
    f32[w + 3] = v.s
    u16[(o >> 1) + 8] = Math.min(65535, Math.round(v.v * 100))
    u8[o + 18] = Math.min(255, Math.round(v.lanePos * 32))
    u8[o + 19] = (v.type & 0x1f) | ((v.indicator ?? 0) << 5) | (v.braking ? 0x80 : 0)
    o += SNAPSHOT_RECORD
  }
  // 参照を残さない（止まった車を GC から守らないため）
  for (let k = 0; k < n; k++) list[k] = undefined as unknown as Vehicle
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
  /** ウィンカー・ハザード（0 = なし、1 = 左、2 = 右、3 = ハザード） */
  indicator: Uint8Array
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
    indicator: new Uint8Array(n),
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
    snap.type[i] = t & 0x1f
    snap.indicator[i] = (t >> 5) & 3
    snap.braking[i] = t >> 7
    o += v1 ? SNAPSHOT_RECORD_V1 : SNAPSHOT_RECORD
  }
  return snap
}

/**
 * 指定位置から半径 radius に入るエッジに 1 を立てる。
 * 一般道は車が多いので、groundRadius（既定 800m）までにして送る量を減らす。
 * エッジは80万本あるので、中心・半径・種類を型付き配列に写してから回す
 * （オブジェクトのプロパティ参照と Math.hypot を避ける）。
 * 配信用には全エッジを回さない encodeSimsNear の方が軽い。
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
  const { cx, cz, radius: er, motorway } = edgeGeom(net)
  for (let i = 0; i < cx.length; i++) {
    const r = (motorway[i] ? radius : groundRadius) + er[i]
    const dx = cx[i] - x
    if (dx > r || dx < -r) {
      vis[i] = 0
      continue
    }
    const dz = cz[i] - z
    vis[i] = dx * dx + dz * dz < r * r ? 1 : 0
  }
  return vis
}
