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
 *
 * セル上限は jam の85%で統一する（流入・初期配置・実体戻し）。短いエッジが
 * 環状に並ぶ格子では全セルが上限に張り付くと受け入れゼロで固定されるため、
 * 上限付近に長時間張り付き流出がほぼゼロのセルは、少量を全体へ分散して
 * 戻す漏れ口を開く（DENSITY_DEADLOCK_* のコメント参照。台数は保存する）。
 */
import { MAJOR_KINDS, SIGNAL_CYCLE, roadKindWeight, type Edge, type RoadNetwork } from './network.ts'
import { edgeGeom } from './traffic.ts'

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
/**
 * MOB の平均トリップ長（m。OD-lite の目的地到達＝流れの漏れ口）。
 * 以前は一般道の車が目的地を持たず、直進優先＋幹線優先のランダムウォークで
 * 永久に循環していた。そのため放射幹線を都心へ入ってきた流れが都心の格子に
 * 溜まり続け（実測: 東京駅2km圏の遅れシェア13.9%対車線キロシェア3.5%、
 * 密度モデル単体でも遅れは300秒→1800秒で増え続け平衡しない）、
 * 「いつも東京駅周辺だけ混む」状態になっていた。
 * そこでセルを通過する流れのうち binLen/平均トリップ長 の割合を
 * 「目的地に着いた」として出口へ回し、台数は入口・幹線全体へ分散して戻す
 * （実体側も同じ平均長の指数分布でトリップ終了する。traffic.ts）。
 * 止まっている流れからは漏れない（流出に比例するため）ので、
 * 環状ジャムの固定状態や信号待ちの列が勝手に薄くなることはない。
 * 一般道6kmは都区内の平均的な車の移動距離の目安。首都高は出口選択の
 * 既存確率でも降りていくうえ、戻し先が入口に寄るため短くすると
 * 範囲端の入口に流入が集中して詰まる（15kmで実測し首都高の遅れが悪化）。
 * そのため30kmと長めにして、C1環状の循環を緩める程度に留める
 */
export const MOB_TRIP_MEAN_M = { motorway: 30000, ground: 6000 } as const
/**
 * 混雑回避の経路選択の強さ。下流セルの jam 比がこの値のとき重みが半分になる。
 * 以前は経路選択が直進・種別だけの静的重みで、詰まった幹線へも同じ割合で
 * 流れ込み続け、並行する空いた道へ逃げなかった。実体側（chooseNext）も
 * 同じ考え方で候補エッジの密度により重みを落とす
 */
export const ROUTE_CONGESTION_HALF_JAM_RATIO = 0.45
/**
 * セルへ入れられる上限（詰まった状態 jam に対する比）。
 * 以前は流入だけ92%まで許し、初期配置・増台（addDistributed）は85%だった。
 * 92%（密度115台/km/車線・車間約8.7m）では供給流量が約150台/時/車線まで落ち、
 * 短いエッジ（1セル＝街区全体）が環状に並ぶ銀座・霞が関のような格子では
 * 全セルが上限に張り付くと受け入れゼロで固定される（デッドロック）。
 * 85%（密度約106台/km/車線・車間約9.4m）に揃えると供給は約280台/時/車線残り、
 * 配置・流入・実体戻しの上限が1つになる。ただし85%でも環状に全セルが
 * 張り付けば空きはゼロなので、解消は下の漏れ口（長時間張り付き時の分散）と
 * セットで初めて効く
 */
export const DENSITY_CELL_CAP_RATIO = 0.85
/**
 * デッドロック漏れ口の発火条件: 上限85%の5ポイント手前（80%＝密度100台/km/車線、
 * 速度約3.8km/h）以上に張り付き、かつ実際の流出がほぼゼロの状態が続くこと。
 * 信号周期64秒の赤（約34秒）や1周期分の滞留では発火させないため、
 * 継続時間は約2周期分の120秒を要求する。青で吐ければ流出が立って
 * 張り付き時間は4倍速で減るので、通常の信号待ち・渋滞では漏れない
 */
export const DENSITY_DEADLOCK_STUCK_RATIO = 0.8
export const DENSITY_DEADLOCK_DELAY_SEC = 120
/**
 * 漏れ口が止まる比（ヒステリシス）。発火後は80%を切っても72%
 * （密度90台/km/車線、速度約5.8km/h。表示は十分に渋滞のまま）までは
 * 少量ずつ漏らし続け、環状の張り付きが再び上限へ戻らないようにする。
 * 72%まで下がれば供給は約530台/時/車線まで回復し、通常の流れで解ける
 */
export const DENSITY_DEADLOCK_RELEASE_RATIO = 0.72
/**
 * 漏れ口の流量（セル内台数に対する毎秒の比。0.07%/秒）。
 * 典型セル（150m・2車線・約32台）で約0.022台/秒、流入がなければ
 * 85%→72%まで約4分。信号1周期あたりでも約4%しか減らないので、
 * 誤発火しても渋滞表示が急に薄くなることはない。漏れた分は消さず
 * recycleBacklog 経由で入口・幹線全体へ分散して戻す（台数保存）
 */
export const DENSITY_DEADLOCK_LEAK_PER_SEC = 0.0007
/**
 * 流出が「ほぼゼロ」とみなす上限（セル内台数の0.3%/秒との大きい方で 0.005台/秒）。
 * セル滞留時間が約5分を超える流れは実質止まっているものとして扱う。
 * 上限付近でも空きがあれば供給流量（85%で約0.08台/秒/車線）ぶん流れるので、
 * 通常の這うような渋滞はこの上限を大きく上回り、張り付き判定にはならない
 */
const DEADLOCK_OUTFLOW_EPS = 0.005
const DEADLOCK_OUTFLOW_EPS_RATIO = 0.003
/**
 * 発火後に漏れ口を閉じる「回復した流れ」（セル内台数の2%/秒との大きい方で
 * 0.05台/秒）。漏れ口が作った空きへ上流が流れ込む量は漏れ量程度しかなく、
 * それで張り付き判定が自己解除すると上限付近で再び固定されるため、
 * 発火後はこの流量（セル滞留約50秒。信号の青の吐け方に近い水準）に
 * 達するか72%まで下がるまでは漏らし続ける
 */
const DEADLOCK_RECOVERED_RATIO = 0.02
const DEADLOCK_RECOVERED_MIN = 0.05

/** 分割の数。密度の10分割・渋滞集計の20分割の両方を割り切れる数にする */
const SLICE_LISTS = 20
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

/** よく使う定数（fix）と変わる値（dyn）の、1セルあたりの並び */
const FIX = 8
const F_RHO = 0, F_LIMIT = 1, F_FREE_RATE = 2, F_CAP = 3, F_JAM = 4, F_TRIP = 5, F_GATE_AT = 6, F_GREEN = 7
const DYN = 4
const D_COUNT = 0, D_OUT = 1, D_DELTA = 2, D_DEMAND = 3
/** F_GREEN の特別な値: 信号なし・一時停止 */
const GATE_NONE = -1
const GATE_STOP = -2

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
  private lanes: Uint8Array
  private freeSpeed: Float32Array
  /**
   * セルごとの定数（FIX 個ずつ。F_*）と変わる値（DYN 個ずつ。D_*）。
   * 1セルの計算で必ず一緒に使う値を隣り合わせに置き、キャッシュの読み込みを1〜2回で済ませる
   */
  private fix: Float32Array
  private dyn: Float64Array
  private speed: Float32Array
  /** 上限付近に張り付き流出ほぼゼロが続いた秒数（漏れ口の発火判定・診断用） */
  private jamStuckSec: Float32Array
  /** 直近の step の実流出（台/秒。診断用） */
  private lastOutflowPerSec: Float32Array
  /** 下流セル（内部区間は次区間、最後の区間は次のエッジの先頭区間を重みで分ける） */
  private downOffset: Int32Array
  private downTarget: Int32Array
  private downWeight: Float32Array
  /** 混雑回避を反映した今stepの配分（downWeight と同じ並び。stepOnce の1→3で使う） */
  private downDyn: Float32Array
  /** 出口（下流なし・対象外の道へ出る）へ流れる割合 */
  private exitWeight: Float32Array
  /** 台数を配る重み（車線長×道路種別。初期配置・増台に使う） */
  private sourceWeight: Float32Array
  /** 出口で消えた台数を戻す重み（首都高は入口だけ、一般道は幹線全体） */
  private recycleWeight: Float32Array
  private recycleCells: Int32Array
  /** エッジ番号 → 先頭セル（-1 = 対象外） */
  private firstCell: Int32Array
  private binsOf: Uint8Array
  /** 台数のあるセル（毎回全セルを回さない） */
  private active: number[] = []
  private activeFlag: Uint8Array
  /** 空間格子（実体化の候補探し。格子は実体化半径の半分） */
  private grid = new Map<number, number>()
  private gridStart: Int32Array
  private gridItems: Int32Array
  // step の作業用（確保を繰り返さない）
  private demandTouched: number[] = []
  /** 分割ごとのセルの範囲（番号 k のセルは sliceStart[k]〜sliceStart[k+1]-1） */
  private sliceStart: Int32Array
  /** 分割ごとの「戻し先として空きのあるセルの重みの合計」（前回通ったときの値） */
  private sliceOpenWeight: Float64Array
  private compactedAt = -Infinity

  constructor(net: RoadNetwork, edgeList: Edge[] | Int32Array, mode: 'motorway' | 'ground', statics?: DensityStatics) {
    this.mode = mode
    const st = statics ?? buildDensityStatics(net, edgeList, mode)
    const cells = (this.cellCount = st.edgeOf.length)
    this.edgeOf = st.edgeOf
    this.binOf = st.binOf
    this.cx = st.cx
    this.cz = st.cz
    this.s0 = st.s0
    this.s1 = st.s1
    this.lanes = st.lanes
    this.freeSpeed = st.freeSpeed
    this.fix = st.fix
    this.downOffset = st.downOffset
    this.downTarget = st.downTarget
    this.downWeight = st.downWeight
    this.downDyn = new Float32Array(st.downWeight.length)
    this.exitWeight = st.exitWeight
    this.sourceWeight = st.sourceWeight
    this.recycleWeight = st.recycleWeight
    this.recycleCells = st.recycleCells
    this.firstCell = st.firstCell
    this.binsOf = st.binsOf
    this.sliceStart = st.sliceStart
    this.sliceOpenWeight = st.sliceOpenWeight.slice()
    this.dyn = new Float64Array(cells * DYN)
    this.speed = st.freeSpeed.slice()
    this.jamStuckSec = new Float32Array(cells)
    this.lastOutflowPerSec = new Float32Array(cells)
    this.activeFlag = new Uint8Array(cells)
    this.gridItems = st.gridItems
    this.gridStart = st.gridStart
    for (let i = 0; i < st.gridKeys.length; i++) this.grid.set(st.gridKeys[i], i)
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
    return c >= 0 && this.dyn[c * DYN + D_COUNT] >= Math.max(0.05, minCount) && this.speed[c] < maxSpeed
  }

  /** エッジの最後の区間が maxSpeed より遅ければ、その台数（信号待ちの列。速ければ0） */
  tailQueue(edge: number, maxSpeed: number): number {
    const first = edge >= 0 ? this.firstCell[edge] : -1
    if (first < 0) return 0
    const c = first + this.binsOf[edge] - 1
    return this.dyn[c * DYN + D_COUNT] >= 0.05 && this.speed[c] < maxSpeed ? this.dyn[c * DYN + D_COUNT] : 0
  }

  /**
   * 台数を戻し待ちへ預ける。次の1秒ほどで入口・幹線全体へ分けて入る。
   * その場で全セルへ配る addDistributed は全セルを何度も回すため、
   * 走行中に少数の車を戻す用途ではこちらを使う（台数は total + pendingRecycle で保存される）
   */
  giveBack(amount: number): void {
    if (amount > 0) this.recycleBacklog += amount
  }

  /** 台数のあるセルの数 */
  get activeCells(): number {
    return this.active.length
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
    for (const c of this.active) if (this.isLeaking(c)) n++
    return n
  }

  /** 上限付近への張り付き継続時間の最大値（秒。診断用。走査は上と同じ） */
  get maxJamStuckSec(): number {
    let m = 0
    for (const c of this.active) if (this.jamStuckSec[c] > m) m = this.jamStuckSec[c]
    return m
  }

  private isLeaking(c: number): boolean {
    return (
      this.jamStuckSec[c] >= DENSITY_DEADLOCK_DELAY_SEC &&
      this.dyn[c * DYN + D_COUNT] >= this.fix[c * FIX + F_JAM] * DENSITY_DEADLOCK_RELEASE_RATIO &&
      this.lastOutflowPerSec[c] < Math.max(DEADLOCK_RECOVERED_MIN, this.dyn[c * DYN + D_COUNT] * DEADLOCK_RECOVERED_RATIO)
    )
  }

  /** 詰まった状態まで入れた場合の上限台数（見た目台数の飽和判定用） */
  get jamTotal(): number {
    let n = 0
    for (let c = 0; c < this.cellCount; c++) n += this.fix[c * FIX + F_JAM]
    return n
  }

  private activate(c: number): void {
    if (!this.activeFlag[c]) {
      this.activeFlag[c] = 1
      this.active.push(c)
    }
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
    const first = this.firstCell[edge]
    if (!(first >= 0)) return false
    const nb = this.binsOf[edge]
    const bin = Math.min(nb - 1, Math.max(0, Math.floor((s / (this.s1[first + nb - 1] || 1)) * nb)))
    const c = first + bin
    if (this.dyn[c * DYN + D_COUNT] + 1 > this.fix[c * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO) return false
    this.dyn[c * DYN + D_COUNT] += 1
    this.total += 1
    this.activate(c)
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
          this.activate(c)
        }
        left += (give * w) / weightSum - add
      })
    }
    return left
  }

  /** 全セルを空にする（管理画面の MOB 全削除。速度も自由速度へ戻す） */
  clear(): void {
    this.dyn.fill(0)
    this.speed.set(this.freeSpeed)
    this.jamStuckSec.fill(0)
    this.lastOutflowPerSec.fill(0)
    this.demandTouched.length = 0
    this.active.length = 0
    this.activeFlag.fill(0)
    this.total = 0
    this.recycleBacklog = 0
  }

  /** 台数を全体から比例して減らす（台数を減らしたとき） */
  removeDistributed(amount: number): void {
    const held = this.total + this.recycleBacklog
    if (amount <= 0 || held <= 0) return
    const f = Math.max(0, 1 - amount / held)
    for (const c of this.active) this.dyn[c * DYN + D_COUNT] *= f
    this.total *= f
    this.recycleBacklog *= f
  }

  /** セルから台数を取る（実体化）。実際に取れた台数を返す */
  take(cell: number, amount: number): number {
    const got = Math.min(amount, this.dyn[cell * DYN + D_COUNT])
    this.dyn[cell * DYN + D_COUNT] -= got
    this.total -= got
    return got
  }

  view(cell: number): DensityCellView {
    return {
      cell,
      edge: this.edgeOf[cell],
      bin: this.binOf[cell],
      count: this.dyn[cell * DYN + D_COUNT],
      speed: this.speed[cell],
      cx: this.cx[cell],
      cz: this.cz[cell],
      s0: this.s0[cell],
      s1: this.s1[cell],
      lanes: this.lanes[cell],
      jamRatio: this.fix[cell * FIX + F_JAM] > 0 ? this.dyn[cell * DYN + D_COUNT] / this.fix[cell * FIX + F_JAM] : 0,
      jamStuckSec: this.jamStuckSec[cell],
      outflowPerSec: this.lastOutflowPerSec[cell],
      deadlockLeaking: this.isLeaking(cell),
    }
  }

  /** 基準点の半径内にある、台数のあるセル（実体化の候補） */
  cellsNear(points: { x: number; z: number }[], radius: number, out: DensityCellView[]): DensityCellView[] {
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
        for (let gi = this.gridStart[g]; gi < this.gridStart[g + 1]; gi++) {
          const c = this.gridItems[gi]
          if (this.dyn[c * DYN + D_COUNT] < 1) continue
          for (const p of near) {
            const dx = this.cx[c] - p.x
            const dz = this.cz[c] - p.z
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
          for (let gi = this.gridStart[g]; gi < this.gridStart[g + 1]; gi++) {
            const c = this.gridItems[gi]
            if (seen.has(c) || this.dyn[c * DYN + D_COUNT] < 1) continue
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
      if (this.dyn[c * DYN + D_COUNT] >= 0.05) fn(this.view(c))
    }
  }

  /** 台数のあるセルを、オブジェクトを作らずに見る（渋滞集計の高速経路） */
  forEachCellRaw(
    minCount: number,
    fn: (edge: number, bin: number, count: number, speed: number) => void,
    slice = 0,
    slices = 1,
  ): void {
    this.forSlice(slice, slices, (from, to) => {
      for (let c = from; c < to; c++) {
        const n = this.dyn[c * DYN + D_COUNT]
        if (n >= minCount) fn(this.edgeOf[c], this.binOf[c], n, this.speed[c])
      }
    })
  }

  /**
   * 分割 slice（全 slices 分割のうち）に入るセルの範囲 [from, to) を順に渡す。
   * slices は SLICE_LISTS（20）の約数であること。1 なら全セル
   */
  private forSlice(slice: number, slices: number, fn: (from: number, to: number, list: number) => void): void {
    if (SLICE_LISTS % slices !== 0) throw new Error(`分割数は${SLICE_LISTS}の約数にしてください（${slices}）`)
    for (let k = slice; k < SLICE_LISTS; k += slices) fn(this.sliceStart[k], this.sliceStart[k + 1], k)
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
    // 分割更新では戻し待ちを stepOnce の中で少しずつ配る（全セル走査を1tickに集めない）
    if (slices <= 1) this.recycle()
    this.lastStepMs = performance.now() - t0
  }

  private stepOnce(h: number, time: number, slice: number, slices: number): void {
    const capPerLane = CAPACITY_PER_LANE[this.mode]
    const touched = this.demandTouched
    touched.length = 0
    // 1) 各セルの希望流出量と、下流ごとの流入希望を集める
    //    セルを slices 分割して毎tick少しずつ進める（1秒に1回全セルを回すスパイクを避ける。
    //    各セルは1秒に1回、位相をずらして進む。番ごとの一覧を使うので他の番は見ない）
    this.forSlice(slice, slices, (from, to) => this.collectDemand(from, to, h, time))
    // 2) 下流の受け入れ容量を超える流入は、入ってくる側で比例して絞る（合流の分け合い）
    //    絞り率は demand に上書きして持つ（1 = そのまま入れる）
    for (const t of touched) {
      const space = Math.max(0, this.fix[t * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO - this.dyn[t * DYN + D_COUNT])
      // 供給流量: 下流が混むほど受け入れを絞り、渋滞を上流へ伝播させる（CTMの供給関数）
      const rhoDown = this.dyn[t * DYN + D_COUNT] * this.fix[t * FIX + F_RHO]
      const supplyPerLane = Math.min(capPerLane, (WAVE_SPEED_KMH / 3.6) * Math.max(0, JAM_RHO - rhoDown) / 1000)
      const receive = Math.min(space, this.lanes[t] * supplyPerLane * h)
      const d = this.dyn[t * DYN + D_DEMAND]
      this.dyn[t * DYN + D_DEMAND] = d > receive && d > 0 ? receive / d : 1
    }
    // 3) 流れを適用し、4) 増減をまとめて反映する
    this.forSlice(slice, slices, (from, to) => this.applyFlow(from, to, h))
    for (const t of touched) {
      const o = t * DYN
      if (this.dyn[o + D_DELTA] !== 0) {
        this.dyn[o + D_COUNT] = Math.max(0, this.dyn[o + D_COUNT] + this.dyn[o + D_DELTA])
        this.dyn[o + D_DELTA] = 0
      }
    }
    let openTotal = 0
    for (let k = 0; k < SLICE_LISTS; k++) openTotal += this.sliceOpenWeight[k]
    // 1周期（slices 回）で戻し待ちの大半（1-e^-2 ≒ 86%）が入る速さで配る。
    // 全セルを一度に進めるとき（slices = 1）は従来どおり step の最後にまとめて配る
    const pool = slices > 1 && openTotal > 0 ? Math.max(0, this.recycleBacklog) * Math.min(1, 2 * h) : 0
    this.forSlice(slice, slices, (from, to, k) => this.commit(from, to, k, (pool * this.sliceOpenWeight[k]) / (openTotal || 1)))
    for (const t of touched) this.dyn[t * DYN + D_DEMAND] = 0
    // 空になったセルを active から外す（たまにでよいので、増えすぎたときだけ詰め直す）
    if (slice === 0 && this.active.length > this.cellCount * 0.9 && time - this.compactedAt > 60) {
      this.compactedAt = time
      this.active = this.active.filter((c) => {
        const keep = this.dyn[c * DYN + D_COUNT] > 0.001
        if (!keep) this.activeFlag[c] = 0
        return keep
      })
    }
  }

  /** 1) 希望流出量を求め、下流ごとの流入希望へ足す */
  private collectDemand(from: number, to: number, h: number, time: number): void {
    const touched = this.demandTouched
    for (let c = from; c < to; c++) {
      const f = c * FIX
      const n = this.dyn[c * DYN + D_COUNT]
      this.dyn[c * DYN + D_OUT] = 0
      if (n <= 0.001) continue
      const rho = n * this.fix[c * FIX + F_RHO]
      const v = this.speedMs(rho, this.fix[c * FIX + F_LIMIT])
      this.speed[c] = v
      let factor = 1
      const green = this.fix[f + F_GREEN]
      if (green >= 0) {
        // signalState と同じ通常周期（青の配分は交差点ごとに幹線優先。
        // 渋滞方向優先の延長はプレイヤー近傍の話なので密度側では見ない）
        const local = (((time - this.fix[f + F_GATE_AT]) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
        factor = local < green ? 1 : local < green + 4 ? 0.25 : 0
      } else if (green === GATE_STOP) factor = 0.3
      // 需要流量: 自由速度で進む量を車線容量で頭打ちにする（CTMの需要関数）。
      // 混雑側の基本図の速度で流出を決めると、赤信号で溜まった列が青になっても
      // 吐けなくなるため、表示速度と流出は分離する
      const out = Math.min(n, n * this.fix[f + F_FREE_RATE] * h, this.fix[f + F_CAP] * h * factor)
      this.dyn[c * DYN + D_OUT] = out
      if (out <= 0) continue
      const o0 = this.downOffset[c]
      const o1 = this.downOffset[c + 1]
      // トリップ終了ぶんを除いた流れを下流へ配る。分岐では下流の混雑
      // （jam比）で重みを落とし、空いた並行路へ逃がす（合計は保存する）
      const through = out * (1 - this.fix[c * FIX + F_TRIP])
      if (o1 - o0 > 1) {
        let dynSum = 0
        let baseSum = 0
        for (let i = o0; i < o1; i++) {
          const t = this.downTarget[i]
          const ratio = this.fix[t * FIX + F_JAM] > 0 ? this.dyn[t * DYN + D_COUNT] / this.fix[t * FIX + F_JAM] : 0
          const q = ratio / ROUTE_CONGESTION_HALF_JAM_RATIO
          this.downDyn[i] = this.downWeight[i] / (1 + q * q)
          dynSum += this.downDyn[i]
          baseSum += this.downWeight[i]
        }
        const scale = dynSum > 0 ? baseSum / dynSum : 1
        for (let i = o0; i < o1; i++) this.downDyn[i] *= scale
      } else if (o1 > o0) {
        this.downDyn[o0] = this.downWeight[o0]
      }
      for (let i = o0; i < o1; i++) {
        const t = this.downTarget[i]
        if (this.dyn[t * DYN + D_DEMAND] === 0) touched.push(t)
        this.dyn[t * DYN + D_DEMAND] += through * this.downDyn[i]
      }
    }
  }

  /**
   * 3) 流れを適用する。あわせて上限付近への張り付き（デッドロック）を判定する
   *    （各セルは1秒に1回だけここを通るので、張り付き時間は h ずつ積む）。
   *    流入で台数のできたセルは次の周期から扱う（二重判定を防ぐ）
   */
  private applyFlow(from: number, to: number, h: number): void {
    for (let c = from; c < to; c++) {
      if (this.dyn[c * DYN + D_COUNT] <= 0.001 && this.jamStuckSec[c] === 0 && this.dyn[c * DYN + D_OUT] === 0) continue
      const out = this.dyn[c * DYN + D_OUT]
      let moved = 0
      if (out > 0) {
        const through = out * (1 - this.fix[c * FIX + F_TRIP])
        const o0 = this.downOffset[c]
        const o1 = this.downOffset[c + 1]
        let downMoved = 0
        for (let i = o0; i < o1; i++) {
          const t = this.downTarget[i]
          const flow = through * this.downDyn[i] * this.dyn[t * DYN + D_DEMAND]
          if (flow <= 0) continue
          this.dyn[t * DYN + D_DELTA] += flow
          downMoved += flow
          this.activate(t)
        }
        // 出口（対象外の道・行き止まり）とトリップ終了（目的地到達）は
        // どちらも recycleBacklog 経由で入口・幹線全体へ分散して戻す。
        // トリップ終了は実際に下流へ進めた流れに比例させる（下流が詰まって
        // 進めない車まで目的地到達で消えると、環状ジャムが勝手に解けてしまうため）
        const exitMoved = out * this.exitWeight[c]
        const tripMoved = Math.min(
          (downMoved * this.fix[c * FIX + F_TRIP]) / Math.max(1e-9, 1 - this.fix[c * FIX + F_TRIP]),
          Math.max(0, this.dyn[c * DYN + D_COUNT] - exitMoved - downMoved),
        )
        moved = exitMoved + tripMoved + downMoved
        this.recycleBacklog += exitMoved + tripMoved
        this.total -= exitMoved + tripMoved
        this.dyn[c * DYN + D_DELTA] -= moved
      }
      // 張り付き判定は希望流出ではなく実際の流出（下流に絞られた後）で見る。
      // 環状デッドロックでは下流の空きがゼロで moved がちょうど0になる一方、
      // 信号待ちは青で moved が立って張り付き時間が4倍速で減る
      const n = this.dyn[c * DYN + D_COUNT]
      const outflowPerSec = h > 0 ? moved / h : 0
      this.lastOutflowPerSec[c] = outflowPerSec
      const jamRatio = this.fix[c * FIX + F_JAM] > 0 ? n / this.fix[c * FIX + F_JAM] : 0
      const barelyFlowing = outflowPerSec <= Math.max(DEADLOCK_OUTFLOW_EPS, n * DEADLOCK_OUTFLOW_EPS_RATIO)
      const recovered = outflowPerSec >= Math.max(DEADLOCK_RECOVERED_MIN, n * DEADLOCK_RECOVERED_RATIO)
      if (barelyFlowing && jamRatio >= DENSITY_DEADLOCK_STUCK_RATIO) {
        this.jamStuckSec[c] += h
      } else if (
        !recovered &&
        jamRatio >= DENSITY_DEADLOCK_RELEASE_RATIO &&
        this.jamStuckSec[c] >= DENSITY_DEADLOCK_DELAY_SEC
      ) {
        // 発火後は、回復した流れが戻るか72%まで下がるまでは漏らし続ける
        // （80%を切った途端や、漏れ口の空きへ流れ込む小さな流れで止めると再び張り付く）
        this.jamStuckSec[c] += h
      } else {
        this.jamStuckSec[c] = Math.max(0, this.jamStuckSec[c] - 4 * h)
      }
      if (!recovered && this.isLeaking(c)) {
        // 漏れ口: 少量を recycleBacklog へ移し、入口・幹線全体へ分散して戻す。
        // 台数は消えず（total + pendingRecycle が保存される）、漏れ先は上限85%の
        // セルには入らないので、張り付いた環へそのまま戻ることはない
        const excess = n - this.fix[c * FIX + F_JAM] * DENSITY_DEADLOCK_RELEASE_RATIO
        const leak = Math.min(excess, n * DENSITY_DEADLOCK_LEAK_PER_SEC * h)
        if (leak > 0) {
          this.dyn[c * DYN + D_DELTA] -= leak
          this.total -= leak
          this.recycleBacklog += leak
        }
      }
    }
  }

  /** 4) 増減をまとめて反映し、戻し待ちの台数を空きのあるセルへ少しずつ配る */
  private commit(from: number, to: number, sliceIndex: number, give: number): void {
    const open = this.sliceOpenWeight[sliceIndex]
    const perWeight = open > 0 ? give / open : 0
    let nextOpen = 0
    let placed = 0
    for (let c = from; c < to; c++) {
      if (this.dyn[c * DYN + D_DELTA] !== 0) {
        this.dyn[c * DYN + D_COUNT] = Math.max(0, this.dyn[c * DYN + D_COUNT] + this.dyn[c * DYN + D_DELTA])
        this.dyn[c * DYN + D_DELTA] = 0
      }
      const w = this.recycleWeight[c]
      if (w <= 0) continue
      const room = this.fix[c * FIX + F_JAM] * DENSITY_CELL_CAP_RATIO - this.dyn[c * DYN + D_COUNT]
      if (room <= 0) continue
      nextOpen += w
      const add = Math.min(room, perWeight * w)
      if (add > 0) {
        this.dyn[c * DYN + D_COUNT] += add
        placed += add
        this.activate(c)
      }
    }
    this.sliceOpenWeight[sliceIndex] = nextOpen
    // 前回より空きが増えていると予定より多く配るが、その分は戻し待ちが負になって次回差し引かれる
    this.total += placed
    this.recycleBacklog -= placed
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
  mode: 'motorway' | 'ground',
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
    const isSource = mode === 'ground' || e.prev.length === 0
    const m = e.pointCount - 1
    const dx = e.px(m) - e.px(0)
    const dz = e.pz(m) - e.pz(0)
    const len = Math.hypot(dx, dz) || 1
    // 幹線ほど交通量が多い形に寄せる（全セルへ薄く配ると密度が立たないため）。
    // 種別重みは平方根で弱める: 車線数でも既に幹線が重いため、生の重み
    // （trunk4倍）だと車線密度の高い都心へ発生が二重に集中していた
    // （実体のスポーンと同じ重み）
    const kindW = mode === 'motorway' ? (e.link ? 0.3 : 1) : Math.sqrt(roadKindWeight(e.kind))
    const simLanes = e.simLanes
    const limitMs = e.limit / 3.6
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
      st.freeSpeed[c] = limitMs * MEAN_DESIRE
      const f = c * FIX
      st.fix[f + F_RHO] = 1000 / (binLen * simLanes)
      st.fix[f + F_LIMIT] = limitMs
      st.fix[f + F_FREE_RATE] = (limitMs * MEAN_DESIRE) / binLen
      st.fix[f + F_CAP] = simLanes * CAPACITY_PER_LANE[mode]
      st.fix[f + F_JAM] = (binLen * simLanes) / JAM_SPACING_M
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
function routeWeight(mode: 'motorway' | 'ground', e: Edge, ne: Edge): number {
  if (mode === 'motorway') return ne.link && !e.link ? 1 : 3
  const m = e.pointCount - 1
  const a0 = Math.atan2(e.pz(m) - e.pz(m - 1), e.px(m) - e.px(m - 1))
  const a1 = Math.atan2(ne.pz(1) - ne.pz(0), ne.px(1) - ne.px(0))
  const straight = Math.cos(a1 - a0) > 0.85
  const kindW = MAJOR_KINDS.includes(ne.kind) ? Math.sqrt(roadKindWeight(ne.kind)) : 0.02
  return (straight ? 5 : 1) * kindW
}
