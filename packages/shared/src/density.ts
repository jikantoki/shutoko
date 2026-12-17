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
 * 自転車は密度化しない（左端を走る実体のまま。台数も上限2万台で足りる）。
 */
import { MAJOR_KINDS, SIGNAL_CYCLE, roadKindWeight, type Edge, type RoadNetwork } from './network.ts'

/** セルの長さの目安（m。渋滞集計の区間と同じ） */
export const DENSITY_BIN_M = 150
/** 実体化する半径（m。配信範囲1500m・一般道800mより広く取り、境界で車列が途切れないようにする） */
export const DENSITY_MATERIALIZE_M = 1800
/** 密度へ戻す半径（m。実体化より広くして、境界を行き来しても出し入れが繰り返されないようにする） */
export const DENSITY_DEMATERIALIZE_M = 2400
/** 詰まった状態の車間（m/台/車線。約125台/km/車線） */
const JAM_SPACING_M = 8
/** 希望速度の倍率の平均（MOB_SPEED_DISTRIBUTION の期待値） */
const MEAN_DESIRE = 1.14
/**
 * 渋滞波の速度（km/h。三角型の基本図の渋滞側の傾き）。
 * 以前の基本図（v = 自由速度/(1+(ρ/28)²)）は密度28台/km/車線で速度が
 * 自由速度の半分まで落ち、最大流量が制限40km/hで約640台/時/車線しかなく、
 * 信号では周期平均150〜270台/時/車線と実体側（約650）の2〜4分の1だった。
 * そのため遠方では流入が合わさる場所・信号の上流がほぼ必然的に滞留し、
 * 現実の渋滞名所と無関係に色が付いていた。三角型
 * （v = min(自由速度, 波速度×(詰まり密度-ρ)/ρ)）にすると、密度30台/km/車線
 * 程度までは速度を保ち、最大流量は約1,400台/時/車線（信号の青比率を掛けて
 * 周期平均約590台/時/車線）で実体側（約650）とほぼ揃う。波速度を上げすぎると
 * 密度50台/km/車線でも速度比が0.6を超えて渋滞表示のしきい値に届かなくなるため、
 * 15km/h に置く
 */
const WAVE_SPEED_KMH = 15
/** 詰まった状態の密度（台/km/車線。JAM_SPACING_M から） */
const JAM_RHO = 1000 / JAM_SPACING_M
/** 車線容量（台/秒/車線。首都高は合流・分岐の多い都市高速、一般道は信号交差点込みの実効値） */
const CAPACITY_PER_LANE = { motorway: 0.55, ground: 0.43 } as const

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
}

export class DensityField {
  readonly cellCount: number
  /** 直近の step の所要時間（ms。計測用） */
  lastStepMs = 0
  /** 密度として持っている台数の合計（小数） */
  total = 0
  /** 出口で消えて、入口へ戻しきれていない台数（下流が詰まっているときだけ残る） */
  private recycleBacklog = 0
  private readonly mode: 'motorway' | 'ground'
  private edgeOf: Int32Array
  private binOf: Uint8Array
  private cx: Float32Array
  private cz: Float32Array
  private s0: Float32Array
  private s1: Float32Array
  private binLen: Float32Array
  private lanes: Uint8Array
  private jam: Float32Array
  private freeSpeed: Float32Array
  private limitMs: Float32Array
  private rhoFactor: Float32Array
  private invBinLen: Float32Array
  private count: Float64Array
  private speed: Float32Array
  /** 最後の区間か（信号・一時停止の容量制限はここだけにかける） */
  private lastBin: Uint8Array
  private signal: Int8Array
  private signalOffset: Float32Array
  private signalGreen: Float32Array
  private signalStart: Float32Array
  private stopSign: Uint8Array
  /** 下流セル（内部区間は次区間、最後の区間は次のエッジの先頭区間を重みで分ける） */
  private downOffset: Int32Array
  private downTarget: Int32Array
  private downWeight: Float32Array
  /** 出口（下流なし・対象外の道へ出る）へ流れる割合 */
  private exitWeight: Float32Array
  /** 台数を配る重み（車線長×道路種別。初期配置・増台に使う） */
  private sourceWeight: Float32Array
  /** 出口で消えた台数を戻す重み（首都高は入口だけ、一般道は幹線全体） */
  private recycleWeight: Float32Array
  private recycleCells: number[] = []
  /** エッジ番号 → 先頭セル（-1 = 対象外） */
  private firstCell: Int32Array
  private binsOf: Uint8Array
  /** 台数のあるセル（毎回全セルを回さない） */
  private active: number[] = []
  private activeFlag: Uint8Array
  /** 空間格子（実体化の候補探し。格子は実体化半径の半分） */
  private grid = new Map<number, number[]>()
  // step の作業用（確保を繰り返さない）
  private outflow: Float64Array
  private delta: Float64Array
  private demand: Float64Array
  private demandTouched: number[] = []
  private deltaTouched: number[] = []

  constructor(net: RoadNetwork, edges: Edge[], mode: 'motorway' | 'ground') {
    this.mode = mode
    this.firstCell = new Int32Array(net.allEdges.length).fill(-1)
    this.binsOf = new Uint8Array(net.allEdges.length)
    let cells = 0
    for (const e of edges) {
      const nb = Math.max(1, Math.ceil(e.length / DENSITY_BIN_M))
      this.firstCell[e.id] = cells
      this.binsOf[e.id] = nb
      cells += nb
    }
    this.cellCount = cells
    this.edgeOf = new Int32Array(cells)
    this.binOf = new Uint8Array(cells)
    this.cx = new Float32Array(cells)
    this.cz = new Float32Array(cells)
    this.s0 = new Float32Array(cells)
    this.s1 = new Float32Array(cells)
    this.binLen = new Float32Array(cells)
    this.lanes = new Uint8Array(cells)
    this.jam = new Float32Array(cells)
    this.freeSpeed = new Float32Array(cells)
    this.limitMs = new Float32Array(cells)
    this.rhoFactor = new Float32Array(cells)
    this.invBinLen = new Float32Array(cells)
    this.count = new Float64Array(cells)
    this.speed = new Float32Array(cells)
    this.lastBin = new Uint8Array(cells)
    this.signal = new Int8Array(cells)
    this.signalOffset = new Float32Array(cells)
    this.signalGreen = new Float32Array(cells)
    this.signalStart = new Float32Array(cells)
    this.stopSign = new Uint8Array(cells)
    this.exitWeight = new Float32Array(cells)
    this.sourceWeight = new Float32Array(cells)
    this.recycleWeight = new Float32Array(cells)
    this.activeFlag = new Uint8Array(cells)
    this.outflow = new Float64Array(cells)
    this.delta = new Float64Array(cells)
    this.demand = new Float64Array(cells)
    const downLists: { target: number; weight: number }[][] = new Array(cells)
    for (const e of edges) {
      const first = this.firstCell[e.id]
      const nb = this.binsOf[e.id]
      const binLen = e.length / nb
      // 首都高は入口（手前につながる道がない本線・入口ランプ）から戻し、
      // 一般道は幹線のどこからでも戻す（実体のスポーンと同じ考え方）
      const isSource = mode === 'ground' || e.prev.length === 0
      for (let b = 0; b < nb; b++) {
        const c = first + b
        this.edgeOf[c] = e.id
        this.binOf[c] = b
        // セルの中心はエッジ中心から進行方向へずらして近似する（実体化の距離判定用）
        const m = e.pointCount - 1
        const dx = e.xs[m] - e.xs[0]
        const dz = e.zs[m] - e.zs[0]
        const len = Math.hypot(dx, dz) || 1
        const off = ((b + 0.5) / nb - 0.5) * e.length
        this.cx[c] = e.cx + (dx / len) * off
        this.cz[c] = e.cz + (dz / len) * off
        this.s0[c] = binLen * b
        this.s1[c] = binLen * (b + 1)
        this.binLen[c] = binLen
        this.lanes[c] = e.simLanes
        this.jam[c] = (binLen * e.simLanes) / JAM_SPACING_M
        this.limitMs[c] = e.limit / 3.6
        this.freeSpeed[c] = this.limitMs[c] * MEAN_DESIRE
        this.rhoFactor[c] = 1000 / (binLen * e.simLanes)
        this.invBinLen[c] = 1 / binLen
        this.speed[c] = this.freeSpeed[c]
        this.lastBin[c] = b === nb - 1 ? 1 : 0
        this.signal[c] = e.signal
        this.signalOffset[c] = e.signalOffset
        this.signalGreen[c] = e.signalGreen
        this.signalStart[c] = e.signalStart >= 0 ? e.signalStart : e.signal === 1 ? SIGNAL_CYCLE / 2 : 0
        this.stopSign[c] = e.stopSign ? 1 : 0
        // 幹線ほど交通量が多い形に寄せる（全セルへ薄く配ると密度が立たないため）
        // 実体のスポーンと同じ種別重み（国道＞都道＞区道幹線）
        const kindW = mode === 'motorway' ? (e.link ? 0.3 : 1) : roadKindWeight(e.kind)
        this.sourceWeight[c] = binLen * e.simLanes * kindW
        if (isSource) {
          this.recycleWeight[c] = this.sourceWeight[c]
          this.recycleCells.push(c)
        }
        const key = gridKey(this.cx[c], this.cz[c])
        const gridList = this.grid.get(key)
        if (gridList) gridList.push(c)
        else this.grid.set(key, [c])
        if (b + 1 < nb) {
          downLists[c] = [{ target: c + 1, weight: 1 }]
          continue
        }
        // 最後の区間: 次のエッジへ、実体の経路選択（chooseNext）と同じ重みで分ける
        const list: { target: number; weight: number }[] = []
        let totalW = 0
        let exitW = 0
        for (const nid of e.next) {
          const ne = net.allEdges[nid]
          const w = this.routeWeight(e, ne)
          totalW += w
          const target = this.firstCell[nid]
          if (target < 0) exitW += w
          else list.push({ target, weight: w })
        }
        if (totalW <= 0) {
          downLists[c] = []
          this.exitWeight[c] = 1
        } else {
          for (const d of list) d.weight /= totalW
          downLists[c] = list
          this.exitWeight[c] = exitW / totalW
        }
      }
    }
    if (this.recycleCells.length === 0) {
      // 入口が見つからない場合は全セルを戻し先にする
      for (let c = 0; c < cells; c++) {
        this.recycleWeight[c] = this.sourceWeight[c]
        this.recycleCells.push(c)
      }
    }
    this.downOffset = new Int32Array(cells + 1)
    let links = 0
    for (let c = 0; c < cells; c++) {
      this.downOffset[c] = links
      links += downLists[c].length
    }
    this.downOffset[cells] = links
    this.downTarget = new Int32Array(links)
    this.downWeight = new Float32Array(links)
    for (let c = 0; c < cells; c++) {
      const list = downLists[c]
      for (let i = 0; i < list.length; i++) {
        this.downTarget[this.downOffset[c] + i] = list[i].target
        this.downWeight[this.downOffset[c] + i] = list[i].weight
      }
    }
  }

  /** 実体の経路選択（TrafficSim.chooseNext）と同じ重み */
  private routeWeight(e: Edge, ne: Edge): number {
    if (this.mode === 'motorway') return ne.link && !e.link ? 1 : 3
    const m = e.pointCount - 1
    const a0 = Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
    const a1 = Math.atan2(ne.zs[1] - ne.zs[0], ne.xs[1] - ne.xs[0])
    const straight = Math.cos(a1 - a0) > 0.85
    const kindW = MAJOR_KINDS.includes(ne.kind) ? Math.sqrt(roadKindWeight(ne.kind)) : 0.02
    return (straight ? 5 : 1) * kindW
  }

  /** そのエッジが密度セルの対象か */
  hasEdge(edge: number): boolean {
    return edge >= 0 && this.firstCell[edge] >= 0
  }

  /** 台数のあるセルの数 */
  get activeCells(): number {
    return this.active.length
  }

  /** 詰まった状態まで入れた場合の上限台数（見た目台数の飽和判定用） */
  get jamTotal(): number {
    let n = 0
    for (let c = 0; c < this.cellCount; c++) n += this.jam[c]
    return n
  }

  private activate(c: number): void {
    if (!this.activeFlag[c]) {
      this.activeFlag[c] = 1
      this.active.push(c)
    }
  }

  /** 実体1台ぶんを密度へ戻す。対象外のエッジなら false */
  addVehicle(edge: number, s: number): boolean {
    const first = this.firstCell[edge]
    if (first < 0) return false
    const nb = this.binsOf[edge]
    const bin = Math.min(nb - 1, Math.max(0, Math.floor((s / (this.s1[first + nb - 1] || 1)) * nb)))
    const c = first + bin
    this.count[c] += 1
    this.total += 1
    this.activate(c)
    return true
  }

  /**
   * 台数を車線長に比例して配る（初期配置・台数を増やしたとき）。
   * セルごとの上限は詰まった状態の85%までとし、配りきれない分は返り値で知らせる
   * （見た目台数が道路容量を超えた状態。呼び出し側は飽和として扱う）
   */
  addDistributed(amount: number, recycle = false): number {
    if (amount <= 0) return 0
    let left = amount
    // 空きの少ないセルから先に上限へ当たるので、数回に分けて配り直す
    for (let round = 0; round < 4 && left > 0.01; round++) {
      const weights = recycle ? this.recycleWeight : this.sourceWeight
      const targets = recycle ? this.recycleCells : null
      let weightSum = 0
      const scan = (fn: (c: number) => void): void => {
        if (targets) for (const c of targets) fn(c)
        else for (let c = 0; c < this.cellCount; c++) fn(c)
      }
      scan((c) => {
        if (weights[c] > 0 && this.count[c] < this.jam[c] * 0.85) weightSum += weights[c]
      })
      if (weightSum <= 0) break
      const give = left
      left = 0
      scan((c) => {
        const w = weights[c]
        if (w <= 0) return
        const room = this.jam[c] * 0.85 - this.count[c]
        if (room <= 0) return
        const add = Math.min(room, (give * w) / weightSum)
        if (add > 0) {
          this.count[c] += add
          this.total += add
          this.activate(c)
        }
        left += (give * w) / weightSum - add
      })
    }
    return left
  }

  /** 全セルを空にする（管理画面の MOB 全削除。速度も自由速度へ戻す） */
  clear(): void {
    this.count.fill(0)
    this.speed.set(this.freeSpeed)
    this.outflow.fill(0)
    this.delta.fill(0)
    this.demand.fill(0)
    this.demandTouched.length = 0
    this.deltaTouched.length = 0
    this.active.length = 0
    this.activeFlag.fill(0)
    this.total = 0
    this.recycleBacklog = 0
  }

  /** 台数を全体から比例して減らす（台数を減らしたとき） */
  removeDistributed(amount: number): void {
    if (amount <= 0 || this.total <= 0) return
    const f = Math.max(0, 1 - amount / this.total)
    for (const c of this.active) this.count[c] *= f
    this.total *= f
    this.recycleBacklog *= f
  }

  /** セルから台数を取る（実体化）。実際に取れた台数を返す */
  take(cell: number, amount: number): number {
    const got = Math.min(amount, this.count[cell])
    this.count[cell] -= got
    this.total -= got
    return got
  }

  view(cell: number): DensityCellView {
    return {
      cell,
      edge: this.edgeOf[cell],
      bin: this.binOf[cell],
      count: this.count[cell],
      speed: this.speed[cell],
      cx: this.cx[cell],
      cz: this.cz[cell],
      s0: this.s0[cell],
      s1: this.s1[cell],
      lanes: this.lanes[cell],
    }
  }

  /** 基準点の半径内にある、台数のあるセル（実体化の候補） */
  cellsNear(points: { x: number; z: number }[], radius: number, out: DensityCellView[]): DensityCellView[] {
    out.length = 0
    if (points.length > 32) {
      // 基準点が多いとき（同時接続1000人）は、基準点を格子に入れてセル側から探す
      const grid = new Map<number, { x: number; z: number }[]>()
      for (const p of points) {
        const key = (Math.floor(p.x / radius) + 32768) * 65536 + (Math.floor(p.z / radius) + 32768)
        const list = grid.get(key)
        if (list) list.push(p)
        else grid.set(key, [p])
      }
      for (const c of this.active) {
        if (this.count[c] < 1) continue
        const gx = Math.floor(this.cx[c] / radius)
        const gz = Math.floor(this.cz[c] / radius)
        let near = false
        for (let ix = gx - 1; ix <= gx + 1 && !near; ix++) {
          for (let iz = gz - 1; iz <= gz + 1 && !near; iz++) {
            const list = grid.get((ix + 32768) * 65536 + (iz + 32768))
            if (!list) continue
            for (const p of list) {
              const dx = this.cx[c] - p.x
              const dz = this.cz[c] - p.z
              if (dx * dx + dz * dz <= radius * radius) {
                near = true
                break
              }
            }
          }
        }
        if (near) out.push(this.view(c))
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
          const list = this.grid.get((gx + 32768) * 65536 + (gz + 32768))
          if (!list) continue
          for (const c of list) {
            if (seen.has(c) || this.count[c] < 1) continue
            const dx = this.cx[c] - p.x
            const dz = this.cz[c] - p.z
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
    for (const c of this.active) {
      if (this.count[c] >= 0.05) fn(this.view(c))
    }
  }

  /** 台数のあるセルを、オブジェクトを作らずに見る（渋滞集計の高速経路） */
  forEachCellRaw(
    minCount: number,
    fn: (edge: number, bin: number, count: number, speed: number) => void,
    slice = 0,
    slices = 1,
  ): void {
    for (const c of this.active) {
      // 区間キー（edge×64+bin）の剰余で分ける（渋滞集計の実体側と同じ分け方にする）
      if (slices > 1 && (this.edgeOf[c] * 64 + this.binOf[c]) % slices !== slice) continue
      const n = this.count[c]
      if (n >= minCount) fn(this.edgeOf[c], this.binOf[c], n, this.speed[c])
    }
  }

  /** 密度から平均速度を決める基本図（三角型。WAVE_SPEED_KMH のコメント参照） */
  private speedMs(rhoPerLaneKm: number, limitMs: number): number {
    const free = limitMs * MEAN_DESIRE
    if (rhoPerLaneKm <= 1) return free
    const congested = (WAVE_SPEED_KMH / 3.6) * ((JAM_RHO - rhoPerLaneKm) / rhoPerLaneKm)
    return Math.max(0.4, Math.min(free, congested))
  }

  /**
   * 密度を dt 秒進める。time はシミュレーション時刻（秒。信号の色は通常周期で見る。
   * 信号優先制御はプレイヤー近傍だけの話で、近傍は実体が受け持つため密度側では使わない）。
   * 呼び出しは1秒ごとを想定する（セル長150mに対して流出割合は速度ぶんに抑える）
   */
  step(dt: number, time: number, slice = 0, slices = 1): void {
    if (dt <= 0) return
    const t0 = performance.now()
    const substeps = Math.max(1, Math.round(dt / 1))
    const h = dt / substeps
    for (let sub = 0; sub < substeps; sub++) this.stepOnce(h, time + sub * h, slice, slices)
    if (slice === 0) this.recycle()
    this.lastStepMs = performance.now() - t0
  }

  private stepOnce(h: number, time: number, slice: number, slices: number): void {
    const capPerLane = CAPACITY_PER_LANE[this.mode]
    const touched = this.demandTouched
    touched.length = 0
    // 1) 各セルの希望流出量と、下流ごとの流入希望を集める
    //    セルを slices 分割して毎tick少しずつ進める（1秒に1回全セルを回すスパイクを避ける。
    //    各セルは1秒に1回、位相をずらして進む）
    for (const c of this.active) {
      // 区間キー（edge×64+bin）の剰余で分ける（渋滞集計の実体側と同じ分け方にする）
      if (slices > 1 && (this.edgeOf[c] * 64 + this.binOf[c]) % slices !== slice) continue
      const n = this.count[c]
      this.outflow[c] = 0
      if (n <= 0.001) continue
      const rho = n * this.rhoFactor[c]
      const v = this.speedMs(rho, this.limitMs[c])
      this.speed[c] = v
      let factor = 1
      if (this.lastBin[c]) {
        if (this.signal[c] >= 0) {
          // signalState と同じ通常周期（青の配分は交差点ごとに幹線優先。
          // 渋滞方向優先の延長はプレイヤー近傍の話なので密度側では見ない）
          const t = (((time + this.signalOffset[c]) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
          const local = (((t - this.signalStart[c]) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
          const green = this.signalGreen[c] > 0 ? this.signalGreen[c] : 26
          factor = local < green ? 1 : local < green + 4 ? 0.25 : 0
        } else if (this.stopSign[c]) factor = 0.3
      }
      // 需要流量: 自由速度で進む量を車線容量で頭打ちにする（CTMの需要関数）。
      // 混雑側の基本図の速度で流出を決めると、赤信号で溜まった列が青になっても
      // 吐けなくなるため、表示速度と流出は分離する
      const demandFlow = Math.min(n * this.freeSpeed[c] * h * this.invBinLen[c], this.lanes[c] * capPerLane * h)
      const capacity = this.lanes[c] * capPerLane * h * factor
      const out = Math.min(n, demandFlow, capacity)
      this.outflow[c] = out
      if (out <= 0) continue
      const o0 = this.downOffset[c]
      const o1 = this.downOffset[c + 1]
      for (let i = o0; i < o1; i++) {
        const t = this.downTarget[i]
        if (this.demand[t] === 0) touched.push(t)
        this.demand[t] += out * this.downWeight[i]
      }
    }
    // 2) 下流の受け入れ容量を超える流入は、入ってくる側で比例して絞る（合流の分け合い）
    //    絞り率は demand に上書きして持つ（1 = そのまま入れる）
    for (const t of touched) {
      const space = Math.max(0, this.jam[t] * 0.92 - this.count[t])
      // 供給流量: 下流が混むほど受け入れを絞り、渋滞を上流へ伝播させる（CTMの供給関数）
      const rhoDown = this.count[t] * this.rhoFactor[t]
      const supplyPerLane = Math.min(capPerLane, (WAVE_SPEED_KMH / 3.6) * Math.max(0, JAM_RHO - rhoDown) / 1000)
      const receive = Math.min(space, this.lanes[t] * supplyPerLane * h)
      const d = this.demand[t]
      this.demand[t] = d > receive && d > 0 ? receive / d : 1
    }
    // 3) 流れを適用する
    for (const c of this.active) {
      // 区間キー（edge×64+bin）の剰余で分ける（渋滞集計の実体側と同じ分け方にする）
      if (slices > 1 && (this.edgeOf[c] * 64 + this.binOf[c]) % slices !== slice) continue
      const out = this.outflow[c]
      if (out <= 0) continue
      let moved = out * this.exitWeight[c]
      this.recycleBacklog += moved
      this.total -= moved
      const o0 = this.downOffset[c]
      const o1 = this.downOffset[c + 1]
      for (let i = o0; i < o1; i++) {
        const t = this.downTarget[i]
        const flow = out * this.downWeight[i] * this.demand[t]
        if (flow <= 0) continue
        this.delta[t] += flow
        moved += flow
        this.activate(t)
      }
      this.delta[c] -= moved
    }
    for (const c of this.active) {
      if (this.delta[c] !== 0) {
        this.count[c] = Math.max(0, this.count[c] + this.delta[c])
        this.delta[c] = 0
      }
    }
    for (const t of touched) this.demand[t] = 0
    // 空になったセルを active から外す（たまにでよいので、増えすぎたときだけ詰め直す）
    if (this.active.length > this.cellCount * 0.9) {
      this.active = this.active.filter((c) => {
        const keep = this.count[c] > 0.001
        if (!keep) this.activeFlag[c] = 0
        return keep
      })
    }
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
