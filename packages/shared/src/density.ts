/**
 * 遠方 MOB の密度モデル（「遠方は密度、近傍だけ実体」）。
 *
 * プレイヤーから遠い車は1台ずつ持たず、道路を約150m区間（渋滞集計と同じ区切り）に
 * 分けたセルごとの「台数（小数）」として持つ。セル間は Cell Transmission Model の
 * 考え方で流す:
 * - 流出は「セル内の車が速度ぶん進む量」と「車線容量（信号・一時停止で落とす）」の小さい方
 * - 流入は下流セルの空き容量で制限する（詰まれば上流へ渋滞が伸びる）
 * - 速度は密度から決める（密度が上がるほど遅くなる基本図）
 * - 合流では下流の受け入れ容量を、入ってくるセル同士で分け合う
 *
 * プレイヤーが近づいたセルの台数は TrafficSim が実体（Vehicle）へ戻し、
 * 遠ざかった実体はここへ戻す。台数の合計は、出口で消えた分を入口・幹線へ
 * 戻すことで保つ（実体側の「出口で消えて入口から出し直す」と同じ扱い）。
 *
 * セルは対象エッジ（首都高・一般道の幹線）だけに作る。生活道路へ曲がる分は
 * 密度側では出口として扱い、幹線へ戻す（経路選択の重みでは全体の0.4%程度）。
 * 自転車も2026-12-26から同じ方式で密度化する（セルは自転車が走れる幹線だけ。
 * 首都高・橋・トンネル・ランプ・施設内の道にはセルを作らず、そちらへの流れも
 * 経路重み0で作らない。生活道路へ曲がる分は出口として幹線へ戻す。
 * 左端1列として数え、自由速度・詰まり車間・容量・トリップ長は自転車用の値
 * （densityStep.ts）を使う。実体化した自転車は必ず lane 0 に置く）
 *
 * セル上限は jam の85%で統一する（流入・初期配置・実体戻し）。短いエッジが
 * 環状に並ぶ格子では全セルが上限に張り付くと受け入れゼロで固定されるため、
 * 上限付近に長時間張り付き流出がほぼゼロのセルは、少量を全体へ分散して
 * 戻す漏れ口を開く（DENSITY_DEADLOCK_* のコメント参照。台数は保存する）。
 */
import {
  BICYCLE_MEAN_CRUISE_MS, CAPACITY_PER_LANE, DENSITY_CELL_CAP_RATIO, DENSITY_JAM_SPACING_M, DYN, D_COUNT, D_JAM, D_LANES, D_RHO, D_STUCK, DensityStepper, FIX, F_CAP, F_FREE_RATE, F_GATE_AT, F_GREEN,
  F_JAM, F_LIMIT, F_RHO, F_TRIP, GATE_NONE, GATE_STOP, MEAN_DESIRE, MOB_TRIP_MEAN_M, SLICE_LISTS, SUMS, S_ACTIVE, S_BACKLOG,
  S_COMPACTED_AT, S_EPOCH, S_STEP_MS, S_TOTAL, type DensityStepMemory,
} from './densityStep.ts'
import { MAJOR_KINDS, SIGNAL_CYCLE, roadKindWeight, type Edge, type RoadNetwork } from './network.ts'
import { bicycleAllowed, edgeGeom } from './traffic.ts'

export {
  DENSITY_CELL_CAP_RATIO, DENSITY_DEADLOCK_DELAY_SEC, DENSITY_DEADLOCK_LEAK_PER_SEC, DENSITY_DEADLOCK_RELEASE_RATIO, DENSITY_DEADLOCK_STUCK_RATIO,
  DensityStepper, MOB_TRIP_MEAN_M, ROUTE_CONGESTION_HALF_JAM_RATIO, type DensityStepMemory,
} from './densityStep.ts'

/** セルの長さの目安（m。渋滞集計の区間と同じ） */
export const DENSITY_BIN_M = 150
/** 実体化する半径（m。配信範囲1500m・一般道800mより広く取り、境界で車列が途切れないようにする） */
export const DENSITY_MATERIALIZE_M = 1800
/** 密度へ戻す半径（m。実体化より広くして、境界を行き来しても出し入れが繰り返されないようにする） */
export const DENSITY_DEMATERIALIZE_M = 2400
/** 分割の単位にする地図の升目（m） */
const SLICE_TILE_M = 1000

interface SliceTable {
  /** エッジ番号 → 分割の番号（0〜SLICE_LISTS-1） */
  slice: Uint8Array
  /** エッジ番号 → 並び順の鍵（同じ升目・近い場所ほど近い値） */
  order: Float64Array
}
const sliceTables = new WeakMap<RoadNetwork, SliceTable>()

/** 2つの16bit整数のビットを交互に並べる（Z階数曲線。近い場所ほど近い値になる） */
function morton(x: number, z: number): number {
  return (spreadBits(x) | (spreadBits(z) << 1)) >>> 0
}
/** 16bit整数のビットの間を1つずつ空ける */
function spreadBits(v: number): number {
  v = (v | (v << 8)) & 0x00ff00ff
  v = (v | (v << 4)) & 0x0f0f0f0f
  v = (v | (v << 2)) & 0x33333333
  return (v | (v << 1)) & 0x55555555
}

/**
 * 分割更新（密度の進行・渋滞集計）で、エッジを何番目の分割に入れるかの表（道路網ごとに1回）。
 *
 * 以前は区間キー（エッジ×64+区間）の剰余で分け、毎tick全セルを舐めて自分の番だけを
 * 選んでいた。一都三県では台数のあるセルが約61万個あり、選ぶだけの走査を1tickに
 * 4回（密度3回＋渋滞集計1回）していたのがサーバーtick超過の主因だった（棚卸しL6）。
 * さらに、剰余で分けると同じ番のセルがメモリ上に散らばり、下流セルも遠くにあるため、
 * 走査をなくしても1セル約600nsの大半がキャッシュミスだった。
 * そこで1km升目ごとに丸ごと同じ番にし、升目の中も近い順に並べる。下流セルの大半が
 * 同じ升目に入るので、つながった道が同じ番に同時に進み、メモリ上でも隣り合う。
 * 番ごとの台数が偏らないよう、升目は道路の量の多い順に、空いている番へ割り当てる
 */
function sliceTable(net: RoadNetwork): SliceTable {
  let t = sliceTables.get(net)
  if (t) return t
  t = { slice: new Uint8Array(net.allEdgeIdCapacity), order: new Float64Array(net.allEdgeIdCapacity) }
  const tiles = new Map<number, number>()
  const tileOf = (e: Edge) => (Math.floor(e.cx / SLICE_TILE_M) + 32768) * 65536 + (Math.floor(e.cz / SLICE_TILE_M) + 32768)
  const { slice, order } = t
  net.eachEdge((e) => {
    const k = tileOf(e)
    tiles.set(k, (tiles.get(k) ?? 0) + Math.max(1, Math.ceil(e.length / DENSITY_BIN_M)))
    // 約15m刻みのZ階数曲線（±490km まで）
    order[e.id] = morton((Math.floor(e.cx / 15) + 32768) & 0xffff, (Math.floor(e.cz / 15) + 32768) & 0xffff)
  })
  const load = new Float64Array(SLICE_LISTS)
  const sliceOfTile = new Map<number, number>()
  for (const [k, n] of [...tiles].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    let best = 0
    for (let i = 1; i < SLICE_LISTS; i++) if (load[i] < load[best]) best = i
    load[best] += n
    sliceOfTile.set(k, best)
  }
  net.eachEdge((e) => {
    slice[e.id] = sliceOfTile.get(tileOf(e))!
  })
  sliceTables.set(net, t)
  return t
}

/**
 * エッジ番号 → 分割の番号の表。slices 分割のときの番は「表の値 % slices」。
 * 密度・渋滞集計の実体側と密度側は必ずこの同じ表で分けること（同じ区間の実体と密度が
 * 別々の回に集計されると、台数が半分ずつに見えてしまう）。slices は20の約数を使う
 */
export function trafficSliceTable(net: RoadNetwork): Uint8Array {
  return primedSlices.get(net) ?? sliceTable(net).slice
}
const primedSlices = new WeakMap<RoadNetwork, Uint8Array>()
/** 事前に計算した分割の表を使わせる（サーバーの道路網イメージ simnet/ 用） */
export function primeTrafficSliceTable(net: RoadNetwork, slice: Uint8Array): void {
  primedSlices.set(net, slice)
}

export interface DensityCellView {
  cell: number
  edge: number
  bin: number
  /** セル内の台数（小数） */
  count: number
  /** 平均速度（m/s） */
  speed: number
  /** セルの中心 */
  cx: number
  cz: number
  /** セルが受け持つ距離の範囲 [s0, s1]（m） */
  s0: number
  s1: number
  lanes: number
  /** 詰まった状態 jam に対する台数の比（1 = 車間8mで満杯。診断用） */
  jamRatio: number
  /**
   * 上限付近（jamRatio 80%以上）に張り付き、流出がほぼゼロのまま続いた秒数。
   * 120秒を超えると漏れ口が開く。検証ハーネスの張り付き環検出用
   */
  jamStuckSec: number
  /** 直近の step で実際に下流・出口へ流れた量（台/秒。診断用） */
  outflowPerSec: number
  /** デッドロック漏れ口が開いているか（診断用） */
  deadlockLeaking: boolean
}

/**
 * 密度モデルの静的な表。道路網と mode だけで決まり、走行中は変わらない。
 * サーバーは道路網イメージ（simnet/）から復元し、毎回の起動では作り直さない
 */
export interface DensityStatics {
  edgeOf: Int32Array
  binOf: Uint8Array
  cx: Float32Array
  cz: Float32Array
  s0: Float32Array
  s1: Float32Array
  lanes: Uint8Array
  freeSpeed: Float32Array
  fix: Float32Array
  downOffset: Int32Array
  downTarget: Int32Array
  downWeight: Float32Array
  exitWeight: Float32Array
  sourceWeight: Float32Array
  recycleWeight: Float32Array
  recycleCells: Int32Array
  firstCell: Int32Array
  binsOf: Uint8Array
  sliceStart: Int32Array
  /** 分割ごとの戻し先の重みの合計（初期値。走行中は写しを更新する） */
  sliceOpenWeight: Float64Array
  /** 空間格子（CSR）: 升目の鍵と、その升目に入るセル */
  gridKeys: Float64Array
  gridStart: Int32Array
  gridItems: Int32Array
}

/** 密度の1歩を別スレッドへ頼む口（サーバーの apps/server/src/densityThread.ts） */
export interface DensityRemote {
  /** 計算を始めさせる。前の依頼が終わっていること */
  begin(h: number, time: number, slice: number, slices: number): void
  /** 終わるまで待つ。相手が応答しなければ false（状態は途中まで進んでいるかもしれない） */
  finish(): boolean
}

export class DensityField {
  readonly cellCount: number
  private readonly st: DensityStatics
  private readonly mem: DensityStepMemory
  private readonly stepper: DensityStepper
  // よく引く配列（mem・st と同じもの）
  private readonly fix: Float32Array
  private readonly dyn: Float64Array
  private readonly speed: Float32Array
  private readonly sums: Float64Array
  private readonly firstCell: Int32Array
  private readonly binsOf: Uint8Array
  /** 空間格子（実体化の候補探し。格子は実体化半径の半分） */
  private grid = new Map<number, number>()
  private remote: DensityRemote | null = null
  /** 先に計算させている（または終わって、まだ step で受け取っていない）1歩 */
  private ahead: { dt: number; time: number; slice: number; slices: number; running: boolean } | null = null

  /** shared にすると、別スレッドと共有できる場所（SharedArrayBuffer）に状態を置く */
  constructor(net: RoadNetwork, edgeList: Edge[] | Int32Array, mode: 'motorway' | 'ground' | 'bicycle', statics?: DensityStatics, shared = false) {
    const st = (this.st = statics ?? buildDensityStatics(net, edgeList, mode))
    const cells = (this.cellCount = st.edgeOf.length)
    const room = (bytes: number): ArrayBuffer => (shared ? (new SharedArrayBuffer(bytes) as unknown as ArrayBuffer) : new ArrayBuffer(bytes))
    const share = <T extends Float32Array | Int32Array>(a: T): T => {
      if (!shared || (a.buffer as unknown) instanceof SharedArrayBuffer) return a
      const copy = new (a.constructor as new (b: ArrayBuffer) => T)(room(a.byteLength))
      copy.set(a)
      return copy
    }
    this.mem = {
      mode, cellCount: cells,
      fix: share(st.fix), downOffset: share(st.downOffset), downTarget: share(st.downTarget), downWeight: share(st.downWeight),
      exitWeight: share(st.exitWeight), recycleWeight: share(st.recycleWeight), sliceStart: share(st.sliceStart),
      dyn: new Float64Array(room(cells * DYN * 8)), speed: new Float32Array(room(cells * 4)), downDyn: new Float32Array(room(st.downWeight.length * 4)),
      lastOutflowPerSec: new Float32Array(room(cells * 4)), activeFlag: new Uint8Array(room(cells)), active: new Int32Array(room(cells * 4)),
      sliceOpenWeight: new Float64Array(room(SLICE_LISTS * 8)), sums: new Float64Array(room(SUMS * 8)),
      before: shared ? { stamp: new Int32Array(room(cells * 4)), count: new Float64Array(room(cells * 8)), speed: new Float32Array(room(cells * 4)) } : null,
    }
    this.stepper = new DensityStepper(this.mem)
    this.fix = this.mem.fix
    this.dyn = this.mem.dyn
    this.speed = this.mem.speed
    this.sums = this.mem.sums
    this.firstCell = st.firstCell
    this.binsOf = st.binsOf
    this.mem.sliceOpenWeight.set(st.sliceOpenWeight)
    this.sums[S_COMPACTED_AT] = -Infinity
    this.speed.set(st.freeSpeed)
    this.resetRows()
    for (let i = 0; i < st.gridKeys.length; i++) this.grid.set(st.gridKeys[i], i)
  }

  /** 密度として持っている台数の合計（小数） */
  get total(): number { return this.sums[S_TOTAL] }
  private set total(v: number) { this.sums[S_TOTAL] = v }
  /** 出口で消えて、入口へ戻しきれていない台数（下流が詰まっているときだけ残る） */
  private get recycleBacklog(): number { return this.sums[S_BACKLOG] }
  private set recycleBacklog(v: number) { this.sums[S_BACKLOG] = v }
  /** 直近の step の所要時間（ms。計測用。別スレッドで計算したときはその時間） */
  get lastStepMs(): number { return this.sums[S_STEP_MS] }

  /** 1歩の計算に使う配列（別スレッドへ渡す。shared で作った場合だけ共有できる） */
  get stepMemory(): DensityStepMemory { return this.mem }

  /** 以後の step を別スレッドで先に計算できるようにする（null で元に戻す） */
  setRemote(remote: DensityRemote | null): void {
    this.settle()
    this.remote = remote
  }

  /**
   * 次の step(dt, time, slice, slices) を別スレッドで先に始める。
   * 次の step までの間も、信号の需要（tailQueue・headBlocked）は進む前の値を返す。
   * ほかの読み書きは、終わるのを待ってから行う（1歩進んだ状態を見る）
   */
  begin(dt: number, time: number, slice: number, slices: number): void {
    if (!this.remote || dt <= 0) return
    this.settle()
    this.ahead = { dt, time, slice, slices, running: true }
    this.remote.begin(dt, time, slice, slices)
  }

  /** 先に始めた計算が動いていれば、終わるまで待つ */
  private settle(): void {
    const a = this.ahead
    if (!a?.running) return
    a.running = false
    if (this.remote!.finish()) return
    // 応答がない。途中まで進んだ状態は使えないので、同じ台数を配り直して、以後はこのスレッドで進める
    this.remote = null
    this.ahead = null
    const n = this.total + this.recycleBacklog
    console.error('[密度] 別スレッドの計算が応答しないため、このスレッドでの計算に切り替えます')
    this.clear()
    this.addDistributed(Number.isFinite(n) ? n : 0)
  }

  /** 変わる値を空にし、定数の写しを入れ直す */
  private resetRows(): void {
    const { dyn, fix } = this
    const { lanes } = this.st
    dyn.fill(0)
    for (let c = 0; c < this.cellCount; c++) {
      dyn[c * DYN + D_JAM] = fix[c * FIX + F_JAM]
      dyn[c * DYN + D_RHO] = fix[c * FIX + F_RHO]
      dyn[c * DYN + D_LANES] = lanes[c]
    }
  }

  /** そのエッジが密度セルの対象か */
  hasEdge(edge: number): boolean {
    return edge >= 0 && this.firstCell[edge] >= 0
  }

  /**
   * そのエッジの密度分の混雑度（jam比。対象外・空なら0）。
   * 実体の経路選択（chooseNext）が候補先の詰まり具合を見るために使う。
   * 近傍は実体化されて密度から抜けている分があるため、実体側の台数と
   * 合わせて見ること
   */
  edgeJamRatio(edge: number): number {
    this.settle()
    const first = edge >= 0 ? this.firstCell[edge] : -1
    if (first < 0) return 0
    let count = 0
    let jam = 0
    for (let c = first; c < first + this.binsOf[edge]; c++) {
      count += this.dyn[c * DYN + D_COUNT]
      jam += this.fix[c * FIX + F_JAM]
    }
    return jam > 0 ? count / jam : 0
  }

  /** エッジの先頭区間が遅くて濃いか（交差点の出口として詰まっているか。minCount 台以上） */
  headBlocked(edge: number, maxSpeed: number, minCount: number): boolean {
    const c = edge >= 0 ? this.firstCell[edge] : -1
    if (c < 0) return false
    this.readCurrent(c)
    return this.readCount >= Math.max(0.05, minCount) && this.readSpeed < maxSpeed
  }

  /** エッジの最後の区間が maxSpeed より遅ければ、その台数（信号待ちの列。速ければ0） */
  tailQueue(edge: number, maxSpeed: number): number {
    const first = edge >= 0 ? this.firstCell[edge] : -1
    if (first < 0) return 0
    this.readCurrent(first + this.binsOf[edge] - 1)
    return this.readCount >= 0.05 && this.readSpeed < maxSpeed ? this.readCount : 0
  }

  private readCount = 0
  private readSpeed = 0
  /**
   * セルの今の台数と速さ（結果は readCount / readSpeed）。次の1歩を先に計算させてあるときは、
   * 進む前の値を返す（信号の感応制御は、一般道の step より前に密度を見るため）
   */
  private readCurrent(c: number): void {
    if (this.ahead) {
      this.settle()
      const before = this.mem.before
      if (this.ahead && before && before.stamp[c] === this.sums[S_EPOCH]) {
        this.readCount = before.count[c]
        this.readSpeed = before.speed[c]
        return
      }
    }
    this.readCount = this.dyn[c * DYN + D_COUNT]
    this.readSpeed = this.speed[c]
  }

  /**
   * 台数を戻し待ちへ預ける。次の1秒ほどで入口・幹線全体へ分けて入る。
   * その場で全セルへ配る addDistributed は全セルを何度も回すため、
   * 走行中に少数の車を戻す用途ではこちらを使う（台数は total + pendingRecycle で保存される）
   */
  giveBack(amount: number): void {
    this.settle()
    if (amount > 0) this.recycleBacklog += amount
  }

  /** 台数のあるセルの数 */
  get activeCells(): number {
    return this.sums[S_ACTIVE]
  }

  /**
   * 出口・漏れ口から戻し待ちの台数（total には含まれない）。
   * 台数保存の確認は total + pendingRecycle で見る
   */
  get pendingRecycle(): number {
    return this.recycleBacklog
  }

  /** 漏れ口が開いているセルの数（診断用。呼ぶたび台数のあるセルを走査する） */
  get deadlockLeakingCells(): number {
    let n = 0
    for (let i = 0; i < this.activeCells; i++) if (this.stepper.isLeaking(this.mem.active[i])) n++
    return n
  }

  /** 上限付近への張り付き継続時間の最大値（秒。診断用。走査は上と同じ） */
  get maxJamStuckSec(): number {
    let m = 0
    for (let i = 0; i < this.activeCells; i++) m = Math.max(m, this.dyn[this.mem.active[i] * DYN + D_STUCK])
    return m
  }

  /** 詰まった状態まで入れた場合の上限台数（見た目台数の飽和判定用） */
  get jamTotal(): number {
    let n = 0
    for (let c = 0; c < this.cellCount; c++) n += this.fix[c * FIX + F_JAM]
    return n
  }

  /**
   * 実体1台ぶんを密度へ戻す。対象外のエッジ、または戻すとセル上限
   * （jam×85%）を超える場合は false。false のとき呼び出し側
   * （TrafficSim.reconcileDensity）は実体のまま残すので台数は失われず、
   * 詰まったセルへ無制限に積んで張り付きを悪化させることもない。
   * 極端に短いセル（上限が1台未満）も常に false になり、その実体は
   * 遠方でも実体のまま残る（物理的に1台ぶんの車間がないセルへは入れない）
   */
  addVehicle(edge: number, s: number): boolean {
    this.settle()
    const first = this.firstCell[edge]
    if (!(first >= 0)) return false
    const nb = this.binsOf[edge]
    const bin = Math.min(nb - 1, Math.max(0, Math.floor((s / (this.st.s1[first + nb - 1] || 1)) * nb)))
    const c = first + bin
    if (this.dyn[c * DYN + D_COUNT] + 1 > this.fix[c * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO) return false
    this.dyn[c * DYN + D_COUNT] += 1
    this.total += 1
    this.stepper.activate(c)
    return true
  }

  /**
   * 台数を車線長に比例して配る（初期配置・台数を増やしたとき）。
   * セルごとの上限は流入・実体戻しと共通の jam×85%（DENSITY_CELL_CAP_RATIO）とし、
   * 配りきれない分は返り値で知らせる
   * （見た目台数が道路容量を超えた状態。呼び出し側は飽和として扱う）
   */
  addDistributed(amount: number, recycle = false): number {
    if (amount <= 0) return 0
    this.settle()
    let left = amount
    // 空きの少ないセルから先に上限へ当たるので、数回に分けて配り直す
    for (let round = 0; round < 4 && left > 0.01; round++) {
      const weights = recycle ? this.st.recycleWeight : this.st.sourceWeight
      const targets = recycle ? this.st.recycleCells : null
      let weightSum = 0
      const scan = (fn: (c: number) => void): void => {
        if (targets) for (const c of targets) fn(c)
        else for (let c = 0; c < this.cellCount; c++) fn(c)
      }
      scan((c) => {
        if (weights[c] > 0 && this.dyn[c * DYN + D_COUNT] < this.fix[c * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO) weightSum += weights[c]
      })
      if (weightSum <= 0) break
      const give = left
      left = 0
      scan((c) => {
        const w = weights[c]
        if (w <= 0) return
        const room = this.fix[c * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO - this.dyn[c * DYN + D_COUNT]
        if (room <= 0) return
        const add = Math.min(room, (give * w) / weightSum)
        if (add > 0) {
          this.dyn[c * DYN + D_COUNT] += add
          this.total += add
          this.stepper.activate(c)
        }
        left += (give * w) / weightSum - add
      })
    }
    return left
  }

  /** 全セルを空にする（管理画面の MOB 全削除。速度も自由速度へ戻す） */
  clear(): void {
    this.settle()
    this.resetRows()
    this.speed.set(this.st.freeSpeed)
    this.mem.lastOutflowPerSec.fill(0)
    this.mem.activeFlag.fill(0)
    this.sums[S_ACTIVE] = 0
    this.total = 0
    this.recycleBacklog = 0
  }

  /** 台数を全体から比例して減らす（台数を減らしたとき） */
  removeDistributed(amount: number): void {
    this.settle()
    const held = this.total + this.recycleBacklog
    if (amount <= 0 || held <= 0) return
    const f = Math.max(0, 1 - amount / held)
    for (let i = 0; i < this.activeCells; i++) this.dyn[this.mem.active[i] * DYN + D_COUNT] *= f
    this.total *= f
    this.recycleBacklog *= f
  }

  /** セルから台数を取る（実体化）。実際に取れた台数を返す */
  take(cell: number, amount: number): number {
    this.settle()
    const got = Math.min(amount, this.dyn[cell * DYN + D_COUNT])
    this.dyn[cell * DYN + D_COUNT] -= got
    this.total -= got
    return got
  }

  view(cell: number): DensityCellView {
    return {
      cell,
      edge: this.st.edgeOf[cell],
      bin: this.st.binOf[cell],
      count: this.dyn[cell * DYN + D_COUNT],
      speed: this.speed[cell],
      cx: this.st.cx[cell],
      cz: this.st.cz[cell],
      s0: this.st.s0[cell],
      s1: this.st.s1[cell],
      lanes: this.st.lanes[cell],
      jamRatio: this.fix[cell * FIX + F_JAM] > 0 ? this.dyn[cell * DYN + D_COUNT] / this.fix[cell * FIX + F_JAM] : 0,
      jamStuckSec: this.dyn[cell * DYN + D_STUCK],
      outflowPerSec: this.mem.lastOutflowPerSec[cell],
      deadlockLeaking: this.stepper.isLeaking(cell),
    }
  }

  /** 基準点の半径内にある、台数のあるセル（実体化の候補） */
  cellsNear(points: { x: number; z: number }[], radius: number, out: DensityCellView[]): DensityCellView[] {
    this.settle()
    out.length = 0
    if (points.length > 32) {
      // 基準点が多いとき（同時接続1000人）は、先に「どの格子をどの基準点が覆うか」を集め、
      // 覆われた格子のセルだけを見る（以前は台数のある全セル約61万個を回していた）
      const cover = new Map<number, { x: number; z: number }[]>()
      for (const p of points) {
        const gx1 = Math.floor((p.x + radius) / GRID_M)
        const gz1 = Math.floor((p.z + radius) / GRID_M)
        for (let gx = Math.floor((p.x - radius) / GRID_M); gx <= gx1; gx++) {
          for (let gz = Math.floor((p.z - radius) / GRID_M); gz <= gz1; gz++) {
            const key = (gx + 32768) * 65536 + (gz + 32768)
            const list = cover.get(key)
            if (list) list.push(p)
            else if (this.grid.has(key)) cover.set(key, [p])
          }
        }
      }
      const r2 = radius * radius
      for (const [key, near] of cover) {
        const g = this.grid.get(key)!
        for (let gi = this.st.gridStart[g]; gi < this.st.gridStart[g + 1]; gi++) {
          const c = this.st.gridItems[gi]
          if (this.dyn[c * DYN + D_COUNT] < 1) continue
          for (const p of near) {
            const dx = this.st.cx[c] - p.x
            const dz = this.st.cz[c] - p.z
            if (dx * dx + dz * dz <= r2) {
              out.push(this.view(c))
              break
            }
          }
        }
      }
      return out
    }
    const seen = new Set<number>()
    const cellM = GRID_M
    for (const p of points) {
      const gx0 = Math.floor((p.x - radius) / cellM)
      const gx1 = Math.floor((p.x + radius) / cellM)
      const gz0 = Math.floor((p.z - radius) / cellM)
      const gz1 = Math.floor((p.z + radius) / cellM)
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const g = this.grid.get((gx + 32768) * 65536 + (gz + 32768))
          if (g === undefined) continue
          for (let gi = this.st.gridStart[g]; gi < this.st.gridStart[g + 1]; gi++) {
            const c = this.st.gridItems[gi]
            if (seen.has(c) || this.dyn[c * DYN + D_COUNT] < 1) continue
            const dx = this.st.cx[c] - p.x
            const dz = this.st.cz[c] - p.z
            if (dx * dx + dz * dz > radius * radius) continue
            seen.add(c)
            out.push(this.view(c))
          }
        }
      }
    }
    return out
  }

  /** 台数のあるセルを全部見る（渋滞集計・観覧配信・計測用） */
  forEachCell(fn: (v: DensityCellView) => void): void {
    this.settle()
    for (let i = 0; i < this.activeCells; i++) {
      const c = this.mem.active[i]
      if (this.dyn[c * DYN + D_COUNT] >= 0.05) fn(this.view(c))
    }
  }

  /** 台数のあるセルを、オブジェクトを作らずに見る（渋滞集計の高速経路） */
  forEachCellRaw(
    minCount: number,
    fn: (edge: number, bin: number, count: number, speed: number, cell: number) => void,
    slice = 0,
    slices = 1,
  ): void {
    this.settle()
    const { dyn, speed } = this
    const { edgeOf, binOf } = this.st
    this.stepper.forSlice(slice, slices, (from, to) => {
      for (let c = from; c < to; c++) {
        const n = dyn[c * DYN + D_COUNT]
        if (n >= minCount) fn(edgeOf[c], binOf[c], n, speed[c], c)
      }
    })
  }

  /** エッジの先頭のセルの番号（-1 = 対象外）。区間 bin のセルは、これに bin を足したもの */
  firstCellOf(edge: number): number {
    return this.firstCell[edge]
  }

  /**
   * 密度を dt 秒進める。time はシミュレーション時刻（秒。信号の色は通常周期で見る。
   * 信号優先制御はプレイヤー近傍だけの話で、近傍は実体が受け持つため密度側では使わない）。
   * 呼び出しは1秒ごとを想定する（セル長150mに対して流出割合は速度ぶんに抑える）
   */
  step(dt: number, time: number, slice = 0, slices = 1): void {
    if (dt <= 0) return
    const a = this.ahead
    if (a) {
      this.settle()
      // 先に計算させた1歩と同じなら、もう進んでいる（応答がなく作り直したときは ahead が消えている）
      const done = this.ahead === a && a.dt === dt && a.time === time && a.slice === slice && a.slices === slices
      this.ahead = null
      if (done) return
    }
    const t0 = performance.now()
    const substeps = Math.max(1, Math.round(dt / 1))
    const h = dt / substeps
    for (let sub = 0; sub < substeps; sub++) this.stepper.stepOnce(h, time + sub * h, slice, slices)
    // 分割更新では戻し待ちを stepOnce の中で少しずつ配る（全セル走査を1tickに集めない）
    if (slices <= 1) this.recycle()
    this.sums[S_STEP_MS] = performance.now() - t0
  }

  /** 出口で消えた台数を入口・幹線へ戻す（実体の出し直しと同じ扱い） */
  private recycle(): void {
    if (this.recycleBacklog <= 0.01) return
    const left = this.addDistributed(this.recycleBacklog, true)
    this.recycleBacklog = left
  }
}

const GRID_M = 900
function gridKey(x: number, z: number): number {
  return (Math.floor(x / GRID_M) + 32768) * 65536 + (Math.floor(z / GRID_M) + 32768)
}

/** 密度モデルの静的な表を作る（edgeList は対象エッジ。Int32Array ならエッジ番号） */
export function buildDensityStatics(
  net: RoadNetwork,
  edgeList: Edge[] | Int32Array,
  mode: 'motorway' | 'ground' | 'bicycle',
): DensityStatics {
  const table = sliceTable(net)
  // 分割の番 → 近い順に並べ、番ごとのセルがメモリ上で連続するようにする
  const ids = edgeList instanceof Int32Array ? edgeList.slice() : Int32Array.from(edgeList, (e) => e.id)
  ids.sort((a, b) => table.slice[a] - table.slice[b] || table.order[a] - table.order[b] || a - b)
  const capacity = net.allEdgeIdCapacity
  const lengths = edgeGeom(net).length
  const firstCell = new Int32Array(capacity).fill(-1)
  const binsOf = new Uint8Array(capacity)
  let cells = 0
  for (const id of ids) {
    const nb = Math.max(1, Math.ceil(lengths[id] / DENSITY_BIN_M))
    firstCell[id] = cells
    binsOf[id] = nb
    cells += nb
  }
  const st = {
    edgeOf: new Int32Array(cells), binOf: new Uint8Array(cells),
    cx: new Float32Array(cells), cz: new Float32Array(cells),
    s0: new Float32Array(cells), s1: new Float32Array(cells),
    lanes: new Uint8Array(cells), freeSpeed: new Float32Array(cells),
    fix: new Float32Array(cells * FIX),
    exitWeight: new Float32Array(cells), sourceWeight: new Float32Array(cells), recycleWeight: new Float32Array(cells),
    downOffset: new Int32Array(cells + 1), firstCell, binsOf,
    sliceStart: new Int32Array(SLICE_LISTS + 1), sliceOpenWeight: new Float64Array(SLICE_LISTS),
  }
  const recycleCells: number[] = []
  const downTarget: number[] = []
  const downWeight: number[] = []
  const gridOf = new Float64Array(cells)
  for (const id of ids) {
    const e = net.allEdgeById(id)!
    const first = firstCell[id]
    const nb = binsOf[id]
    const binLen = e.length / nb
    // 首都高は入口（手前につながる道がない本線・入口ランプ）から戻し、
    // 一般道は幹線のどこからでも戻す（実体のスポーンと同じ考え方）
    const isSource = mode !== 'motorway' || e.prev.length === 0
    const m = e.pointCount - 1
    const dx = e.px(m) - e.px(0)
    const dz = e.pz(m) - e.pz(0)
    const len = Math.hypot(dx, dz) || 1
    // 幹線ほど交通量が多い形に寄せる（全セルへ薄く配ると密度が立たないため）。
    // 種別重みは平方根で弱める: 車線数でも既に幹線が重いため、生の重み
    // （trunk4倍）だと車線密度の高い都心へ発生が二重に集中していた
    // （実体のスポーンと同じ重み）
    // 自転車のスポーン重みは長さだけ（trafficPools）なので、密度の配分も長さ比例に揃える
    const kindW = mode === 'motorway' ? (e.link ? 0.3 : 1) : mode === 'bicycle' ? 1 : Math.sqrt(roadKindWeight(e.kind))
    // 自転車は車線数によらず左端1列として数える（実体化も lane 0 だけ）
    const simLanes = mode === 'bicycle' ? 1 : e.simLanes
    const limitMs = e.limit / 3.6
    const freeSpeed = mode === 'bicycle' ? BICYCLE_MEAN_CRUISE_MS : limitMs * MEAN_DESIRE
    for (let b = 0; b < nb; b++) {
      const c = first + b
      st.edgeOf[c] = id
      st.binOf[c] = b
      // セルの中心はエッジ中心から進行方向へずらして近似する（実体化の距離判定用）
      const off = ((b + 0.5) / nb - 0.5) * e.length
      st.cx[c] = e.cx + (dx / len) * off
      st.cz[c] = e.cz + (dz / len) * off
      st.s0[c] = binLen * b
      st.s1[c] = binLen * (b + 1)
      st.lanes[c] = simLanes
      st.freeSpeed[c] = freeSpeed
      const f = c * FIX
      st.fix[f + F_RHO] = 1000 / (binLen * simLanes)
      st.fix[f + F_LIMIT] = limitMs
      st.fix[f + F_FREE_RATE] = freeSpeed / binLen
      st.fix[f + F_CAP] = simLanes * CAPACITY_PER_LANE[mode]
      st.fix[f + F_JAM] = (binLen * simLanes) / DENSITY_JAM_SPACING_M[mode]
      st.fix[f + F_TRIP] = 1 - Math.exp(-binLen / MOB_TRIP_MEAN_M[mode])
      // 信号・一時停止の容量制限は最後の区間だけにかける。青の始まりはオフセット込みの時刻で持つ
      const last = b === nb - 1
      st.fix[f + F_GREEN] = !last ? GATE_NONE : e.signal >= 0 ? (e.signalGreen > 0 ? e.signalGreen : 26) : e.stopSign ? GATE_STOP : GATE_NONE
      const start = e.signalStart >= 0 ? e.signalStart : e.signal === 1 ? SIGNAL_CYCLE / 2 : 0
      st.fix[f + F_GATE_AT] = (((start - e.signalOffset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
      st.sourceWeight[c] = binLen * simLanes * kindW
      if (isSource) {
        st.recycleWeight[c] = st.sourceWeight[c]
        recycleCells.push(c)
      }
      gridOf[c] = gridKey(st.cx[c], st.cz[c])
      st.downOffset[c] = downTarget.length
      if (!last) {
        downTarget.push(c + 1)
        downWeight.push(1)
        continue
      }
      // 最後の区間: 次のエッジへ、実体の経路選択（chooseNext）と同じ重みで分ける
      const from = downTarget.length
      let totalW = 0
      let exitW = 0
      const next = e.next
      for (let i = 0; i < next.length; i++) {
        const ne = net.allEdgeById(next[i])
        if (!ne) continue
        const w = routeWeight(mode, e, ne)
        totalW += w
        const target = firstCell[next[i]]
        if (target < 0) exitW += w
        else {
          downTarget.push(target)
          downWeight.push(w)
        }
      }
      if (totalW <= 0) st.exitWeight[c] = 1
      else {
        for (let i = from; i < downWeight.length; i++) downWeight[i] /= totalW
        st.exitWeight[c] = exitW / totalW
      }
    }
  }
  st.downOffset[cells] = downTarget.length
  if (recycleCells.length === 0) {
    // 入口が見つからない場合は全セルを戻し先にする
    for (let c = 0; c < cells; c++) {
      st.recycleWeight[c] = st.sourceWeight[c]
      recycleCells.push(c)
    }
  }
  for (let c = 0; c < cells; c++) {
    const k = table.slice[st.edgeOf[c]]
    st.sliceStart[k + 1] = c + 1
    st.sliceOpenWeight[k] += st.recycleWeight[c]
  }
  for (let k = 1; k <= SLICE_LISTS; k++) st.sliceStart[k] = Math.max(st.sliceStart[k], st.sliceStart[k - 1])
  // 空間格子は升目の鍵 → 並びの CSR（升目の中はセル番号順）
  const index = new Map<number, number>()
  const counts: number[] = []
  for (let c = 0; c < cells; c++) {
    let g = index.get(gridOf[c])
    if (g === undefined) {
      index.set(gridOf[c], (g = counts.length))
      counts.push(0)
    }
    counts[g]++
  }
  const gridStart = new Int32Array(counts.length + 1)
  for (let g = 0; g < counts.length; g++) gridStart[g + 1] = gridStart[g] + counts[g]
  const gridItems = new Int32Array(cells)
  const fill = gridStart.slice()
  for (let c = 0; c < cells; c++) gridItems[fill[index.get(gridOf[c])!]++] = c
  return {
    ...st,
    recycleCells: Int32Array.from(recycleCells),
    downTarget: Int32Array.from(downTarget),
    downWeight: Float32Array.from(downWeight),
    gridKeys: Float64Array.from(index.keys()),
    gridStart,
    gridItems,
  }
}

/** 実体の経路選択（TrafficSim.chooseNext）と同じ重み */
function routeWeight(mode: 'motorway' | 'ground' | 'bicycle', e: Edge, ne: Edge): number {
  if (mode === 'motorway') return ne.link && !e.link ? 1 : 3
  if (mode === 'bicycle') {
    // 実体（chooseNext）と同じく、走れない先（首都高・橋・トンネル・ランプ・
    // 施設内の道）へは流れを作らない。生活道路はセルがないため出口になる
    if (!bicycleAllowed(ne)) return 0
    const m = e.pointCount - 1
    const a0 = Math.atan2(e.pz(m) - e.pz(m - 1), e.px(m) - e.px(m - 1))
    const a1 = Math.atan2(ne.pz(1) - ne.pz(0), ne.px(1) - ne.px(0))
    const straight = Math.cos(a1 - a0) > 0.85
    const kindW = MAJOR_KINDS.includes(ne.kind) ? (ne.kind === 'tertiary' && e.kind !== 'tertiary' ? 0.4 : 1) : 0.25
    return (straight ? 5 : 1) * kindW
  }
  const m = e.pointCount - 1
  const a0 = Math.atan2(e.pz(m) - e.pz(m - 1), e.px(m) - e.px(m - 1))
  const a1 = Math.atan2(ne.pz(1) - ne.pz(0), ne.px(1) - ne.px(0))
  const straight = Math.cos(a1 - a0) > 0.85
  const kindW = MAJOR_KINDS.includes(ne.kind) ? Math.sqrt(roadKindWeight(ne.kind)) : 0.02
  return (straight ? 5 : 1) * kindW
}
