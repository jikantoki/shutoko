/**
 * 密度モデル（density.ts）の1歩ぶんの計算。
 *
 * 必要な値はすべて DensityStepMemory の型付き配列にあり、道路網や車には触れない。
 * そのため、配列を SharedArrayBuffer に置けば、そのまま別スレッドでも進められる
 * （サーバーは次の tick の1歩を、tick と tick の間に別スレッドで先に計算しておく。
 * 入力は「前の tick の終わりの状態と時刻」だけなので、結果はその場で計算した場合と同じ）。
 */
import { IntList } from './intList.ts'
import { wrapSignalCycle } from './network.ts'

/** 詰まった状態の車間（m/台/車線。約125台/km/車線） */
export const JAM_SPACING_M = 8
/**
 * 自転車の詰まった状態の車間（m/台。左端を1列で走るため車線は1つとして数える。
 * 車長約1.85m＋停止時車間2.5m（IDM_S0）＝約4.35mを少し丸めた値）
 */
export const BICYCLE_JAM_SPACING_M = 4.5
/** 区分ごとの詰まった状態の車間（m/台/列） */
export const DENSITY_JAM_SPACING_M = { motorway: JAM_SPACING_M, ground: JAM_SPACING_M, bicycle: BICYCLE_JAM_SPACING_M } as const
/**
 * 自転車の平均巡航速度（m/s。ママチャリ65%・時速15〜22kmの平均18.5km/hと
 * スポーツ35%・時速22〜30kmの平均26km/hの加重平均で約21.1km/h）。
 * 密度側の自由速度は制限速度ではなくこれを使う（実体の巡航速度と同じ分布の平均）
 */
export const BICYCLE_MEAN_CRUISE_MS = (0.65 * 18.5 + 0.35 * 26) / 3.6
/** 希望速度の倍率の平均（MOB_SPEED_DISTRIBUTION の期待値） */
export const MEAN_DESIRE = 1.14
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
export const WAVE_SPEED_KMH = 15
/**
 * 自転車の渋滞波の速度（km/h）。巡航約21km/h・詰まり密度約222台/km（車間4.5m）で、
 * 密度約60台/km（車間約17m）までは巡航速度を保ち、それ以上で緩やかに落ちる形にする。
 * 車と同じ15km/hにすると密度100台/km（車間10m）でもほぼ巡航速度のままになり、
 * 左端1列の詰まりが密度側で見えなくなるため低めに置く
 */
export const BICYCLE_WAVE_SPEED_KMH = 8
/** 区分ごとの渋滞波の速度（km/h） */
export const DENSITY_WAVE_SPEED_KMH = { motorway: WAVE_SPEED_KMH, ground: WAVE_SPEED_KMH, bicycle: BICYCLE_WAVE_SPEED_KMH } as const
/** 詰まった状態の密度（台/km/車線。JAM_SPACING_M から） */
export const JAM_RHO = 1000 / JAM_SPACING_M
/** 車線容量（台/秒/車線。首都高は合流・分岐の多い都市高速、一般道は信号交差点込みの実効値。
 * 自転車は左端1列で、三角型基本図の最大流量（密度約61台/km×巡航約21km/h＝約1,290台/時）に合わせる） */
export const CAPACITY_PER_LANE = { motorway: 0.55, ground: 0.43, bicycle: 0.36 } as const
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
 * そのため30kmと長めにして、C1環状の循環を緩める程度に留める。
 * 自転車（2026-12-26に密度化）は平均3km。実体側も同じ平均長の指数分布で
 * トリップを終え、生活道路へ曲がって目的地に着く（traffic.ts chooseNext）。
 * 密度側では生活道路への出口（経路重み0.25）でも抜けるため、車より短くても
 * 幹線の密度が薄くなりすぎない
 */
export const MOB_TRIP_MEAN_M = { motorway: 30000, ground: 6000, bicycle: 3000 } as const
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
export const DEADLOCK_OUTFLOW_EPS = 0.005
export const DEADLOCK_OUTFLOW_EPS_RATIO = 0.003
/**
 * 発火後に漏れ口を閉じる「回復した流れ」（セル内台数の2%/秒との大きい方で
 * 0.05台/秒）。漏れ口が作った空きへ上流が流れ込む量は漏れ量程度しかなく、
 * それで張り付き判定が自己解除すると上限付近で再び固定されるため、
 * 発火後はこの流量（セル滞留約50秒。信号の青の吐け方に近い水準）に
 * 達するか72%まで下がるまでは漏らし続ける
 */
export const DEADLOCK_RECOVERED_RATIO = 0.02
export const DEADLOCK_RECOVERED_MIN = 0.05

/** 分割の数。密度の10分割・渋滞集計の20分割の両方を割り切れる数にする */
export const SLICE_LISTS = 20
/** よく使う定数（fix）と変わる値（dyn）の、1セルあたりの並び */
export const FIX = 8
export const F_RHO = 0, F_LIMIT = 1, F_FREE_RATE = 2, F_CAP = 3, F_JAM = 4, F_TRIP = 5, F_GATE_AT = 6, F_GREEN = 7
export const DYN = 8
export const D_COUNT = 0, D_OUT = 1, D_DELTA = 2, D_DEMAND = 3
/**
 * 下流のセルとして見られるときに要る定数の写し（fix・lanes と同じ値）と、張り付き時間。
 * 下流のセルはメモリ上で離れていることが多く、fix と dyn の両方を読むとキャッシュミスが2回になる。
 * 1セル64バイトにまとめて、1回の読み込みで済ませる
 */
export const D_JAM = 4, D_RHO = 5, D_LANES = 6, D_STUCK = 7
/** F_GREEN の特別な値: 信号なし・一時停止 */
export const GATE_NONE = -1
export const GATE_STOP = -2

/** 合計などの1個だけの値（DensityStepMemory.sums の並び） */
export const S_TOTAL = 0, S_BACKLOG = 1, S_ACTIVE = 2, S_COMPACTED_AT = 3, S_STEP_MS = 4, S_EPOCH = 5
export const SUMS = 8

export interface DensityStepMemory {
  mode: 'motorway' | 'ground' | 'bicycle'
  cellCount: number
  // ---- 道路網で決まる値 ----
  fix: Float32Array
  downOffset: Int32Array
  downTarget: Int32Array
  downWeight: Float32Array
  exitWeight: Float32Array
  recycleWeight: Float32Array
  sliceStart: Int32Array
  // ---- 変わる値 ----
  /**
   * セルごとの値（DYN 個ずつ。D_*）。1セルの計算で必ず一緒に使う値を隣り合わせに置き、
   * キャッシュの読み込みを1〜2回で済ませる
   */
  dyn: Float64Array
  speed: Float32Array
  /** 混雑回避を反映した今stepの配分（downWeight と同じ並び） */
  downDyn: Float32Array
  /** 直近の step の実流出（台/秒。診断用） */
  lastOutflowPerSec: Float32Array
  activeFlag: Uint8Array
  /** 台数のあるセル（先頭から sums[S_ACTIVE] 個） */
  active: Int32Array
  /** 分割ごとの「戻し先として空きのあるセルの重みの合計」（前回通ったときの値） */
  sliceOpenWeight: Float64Array
  sums: Float64Array
  /** 先に計算した1歩で変わったセルの、変わる前の台数と速さ（使わないときは null） */
  before: DensityBefore | null
}

/** stamp[c] が sums[S_EPOCH] と同じセルだけ、count / speed が有効 */
export interface DensityBefore {
  stamp: Int32Array
  count: Float64Array
  speed: Float32Array
}

export class DensityStepper {
  private readonly m: DensityStepMemory
  /** 今stepで流入希望のあった下流セル（確保を繰り返さない） */
  private readonly demandTouched = new IntList(4096)

  constructor(memory: DensityStepMemory) {
    this.m = memory
  }

  isLeaking(c: number): boolean {
    const { dyn, lastOutflowPerSec } = this.m
    const n = dyn[c * DYN + D_COUNT]
    return (
      dyn[c * DYN + D_STUCK] >= DENSITY_DEADLOCK_DELAY_SEC &&
      n >= dyn[c * DYN + D_JAM] * DENSITY_DEADLOCK_RELEASE_RATIO &&
      lastOutflowPerSec[c] < Math.max(DEADLOCK_RECOVERED_MIN, n * DEADLOCK_RECOVERED_RATIO)
    )
  }

  activate(c: number): void {
    const { activeFlag, active, sums } = this.m
    if (activeFlag[c]) return
    activeFlag[c] = 1
    active[sums[S_ACTIVE]++] = c
  }

  /**
   * 分割 slice（全 slices 分割のうち）に入るセルの範囲 [from, to) を順に渡す。
   * slices は SLICE_LISTS（20）の約数であること。1 なら全セル
   */
  forSlice(slice: number, slices: number, fn: (from: number, to: number, list: number) => void): void {
    if (SLICE_LISTS % slices !== 0) throw new Error(`分割数は${SLICE_LISTS}の約数にしてください（${slices}）`)
    for (let k = slice; k < SLICE_LISTS; k += slices) fn(this.m.sliceStart[k], this.m.sliceStart[k + 1], k)
  }

  /** 密度から平均速度を決める基本図（三角型。WAVE_SPEED_KMH のコメント参照） */
  private speedMs(rhoPerLaneKm: number, limitMs: number): number {
    const mode = this.m.mode
    // 自転車の自由速度は制限速度ではなく巡航速度の平均（実体と同じ分布の平均）
    const free = mode === 'bicycle' ? BICYCLE_MEAN_CRUISE_MS : limitMs * MEAN_DESIRE
    if (rhoPerLaneKm <= 1) return free
    const jamRho = 1000 / DENSITY_JAM_SPACING_M[mode]
    const congested = (DENSITY_WAVE_SPEED_KMH[mode] / 3.6) * ((jamRho - rhoPerLaneKm) / rhoPerLaneKm)
    return Math.max(0.4, Math.min(free, congested))
  }

  /**
   * h 秒進める。keepBefore にすると、変わるセルの元の値を memory.before に残す
   * （先に計算している間に、まだ進んでいないはずの状態を読む処理のため）
   */
  stepOnce(h: number, time: number, slice: number, slices: number, keepBefore = false): void {
    const capPerLane = CAPACITY_PER_LANE[this.m.mode]
    const touched = this.demandTouched
    touched.clear()
    const before = keepBefore ? this.m.before : null
    if (before) {
      const { dyn, speed, sums } = this.m
      const epoch = ++sums[S_EPOCH]
      this.forSlice(slice, slices, (from, to) => {
        for (let c = from; c < to; c++) {
          before.stamp[c] = epoch
          before.count[c] = dyn[c * DYN + D_COUNT]
          before.speed[c] = speed[c]
        }
      })
    }
    // 1) 各セルの希望流出量と、下流ごとの流入希望を集める
    //    セルを slices 分割して毎tick少しずつ進める（1秒に1回全セルを回すスパイクを避ける。
    //    各セルは1秒に1回、位相をずらして進む。番ごとの一覧を使うので他の番は見ない）
    this.forSlice(slice, slices, (from, to) => this.collectDemand(from, to, h, time))
    if (before) {
      // 台数が変わるのは、この番のセル（下で記録済み）と、流入のあった下流のセルだけ
      const epoch = this.m.sums[S_EPOCH]
      for (let i = 0; i < touched.count; i++) {
        const c = touched.items[i]
        if (before.stamp[c] === epoch) continue
        before.stamp[c] = epoch
        before.count[c] = this.m.dyn[c * DYN + D_COUNT]
        before.speed[c] = this.m.speed[c]
      }
    }
    // 2) 下流の受け入れ容量を超える流入は、入ってくる側で比例して絞る（合流の分け合い）
    //    絞り率は demand に上書きして持つ（1 = そのまま入れる）
    const { dyn, sums, sliceOpenWeight, active, activeFlag, cellCount } = this.m
    for (let i = 0; i < touched.count; i++) {
      const o = touched.items[i] * DYN
      const n = dyn[o + D_COUNT]
      const space = Math.max(0, dyn[o + D_JAM] * DENSITY_CELL_CAP_RATIO - n)
      // 供給流量: 下流が混むほど受け入れを絞り、渋滞を上流へ伝播させる（CTMの供給関数）
      const supplyPerLane = Math.min(
        capPerLane,
        (DENSITY_WAVE_SPEED_KMH[this.m.mode] / 3.6) *
          Math.max(0, 1000 / DENSITY_JAM_SPACING_M[this.m.mode] - n * dyn[o + D_RHO]) /
          1000,
      )
      const receive = Math.min(space, dyn[o + D_LANES] * supplyPerLane * h)
      const d = dyn[o + D_DEMAND]
      dyn[o + D_DEMAND] = d > receive && d > 0 ? receive / d : 1
    }
    // 3) 流れを適用し、4) 増減をまとめて反映する
    this.forSlice(slice, slices, (from, to) => this.applyFlow(from, to, h))
    // 流入の率（D_DEMAND）は 3) で使い終わっているので、ここで一緒に消す
    for (let i = 0; i < touched.count; i++) {
      const o = touched.items[i] * DYN
      dyn[o + D_DEMAND] = 0
      if (dyn[o + D_DELTA] !== 0) {
        dyn[o + D_COUNT] = Math.max(0, dyn[o + D_COUNT] + dyn[o + D_DELTA])
        dyn[o + D_DELTA] = 0
      }
    }
    let openTotal = 0
    for (let k = 0; k < SLICE_LISTS; k++) openTotal += sliceOpenWeight[k]
    // 1周期（slices 回）で戻し待ちの大半（1-e^-2 ≒ 86%）が入る速さで配る。
    // 全セルを一度に進めるとき（slices = 1）は従来どおり step の最後にまとめて配る
    const pool = slices > 1 && openTotal > 0 ? Math.max(0, sums[S_BACKLOG]) * Math.min(1, 2 * h) : 0
    this.forSlice(slice, slices, (from, to, k) => this.commit(from, to, k, (pool * sliceOpenWeight[k]) / (openTotal || 1)))
    // 空になったセルを active から外す（たまにでよいので、増えすぎたときだけ詰め直す）
    if (slice === 0 && sums[S_ACTIVE] > cellCount * 0.9 && time - sums[S_COMPACTED_AT] > 60) {
      sums[S_COMPACTED_AT] = time
      let kept = 0
      for (let i = 0; i < sums[S_ACTIVE]; i++) {
        const c = active[i]
        if (dyn[c * DYN + D_COUNT] > 0.001) active[kept++] = c
        else activeFlag[c] = 0
      }
      sums[S_ACTIVE] = kept
    }
  }

  /** 1) 希望流出量を求め、下流ごとの流入希望へ足す */
  private collectDemand(from: number, to: number, h: number, time: number): void {
    const { dyn, fix, speed, downOffset, downTarget, downWeight, downDyn } = this.m
    const touched = this.demandTouched
    for (let c = from; c < to; c++) {
      const f = c * FIX
      const o = c * DYN
      const n = dyn[o + D_COUNT]
      dyn[o + D_OUT] = 0
      if (n <= 0.001) continue
      speed[c] = this.speedMs(n * fix[f + F_RHO], fix[f + F_LIMIT])
      let factor = 1
      const green = fix[f + F_GREEN]
      if (green >= 0) {
        // signalState と同じ通常周期（青の配分は交差点ごとに幹線優先。
        // 渋滞方向優先の延長はプレイヤー近傍の話なので密度側では見ない）
        const local = wrapSignalCycle(time - fix[f + F_GATE_AT])
        factor = local < green ? 1 : local < green + 4 ? 0.25 : 0
      } else if (green === GATE_STOP) factor = 0.3
      // 需要流量: 自由速度で進む量を車線容量で頭打ちにする（CTMの需要関数）。
      // 混雑側の基本図の速度で流出を決めると、赤信号で溜まった列が青になっても
      // 吐けなくなるため、表示速度と流出は分離する
      const out = Math.min(n, n * fix[f + F_FREE_RATE] * h, fix[f + F_CAP] * h * factor)
      dyn[o + D_OUT] = out
      if (out <= 0) continue
      const o0 = downOffset[c]
      const o1 = downOffset[c + 1]
      // トリップ終了ぶんを除いた流れを下流へ配る。分岐では下流の混雑
      // （jam比）で重みを落とし、空いた並行路へ逃がす（合計は保存する）
      const through = out * (1 - fix[f + F_TRIP])
      if (o1 - o0 > 1) {
        let dynSum = 0
        let baseSum = 0
        for (let i = o0; i < o1; i++) {
          const t = downTarget[i] * DYN
          const jam = dyn[t + D_JAM]
          const ratio = jam > 0 ? dyn[t + D_COUNT] / jam : 0
          const q = ratio / ROUTE_CONGESTION_HALF_JAM_RATIO
          downDyn[i] = downWeight[i] / (1 + q * q)
          dynSum += downDyn[i]
          baseSum += downWeight[i]
        }
        const scale = dynSum > 0 ? baseSum / dynSum : 1
        for (let i = o0; i < o1; i++) downDyn[i] *= scale
      } else if (o1 > o0) {
        downDyn[o0] = downWeight[o0]
      }
      for (let i = o0; i < o1; i++) {
        const t = downTarget[i]
        const at = t * DYN + D_DEMAND
        const d = dyn[at]
        if (d === 0) touched.push(t)
        dyn[at] = d + through * downDyn[i]
      }
    }
  }

  /**
   * 3) 流れを適用する。あわせて上限付近への張り付き（デッドロック）を判定する
   *    （各セルは1秒に1回だけここを通るので、張り付き時間は h ずつ積む）。
   *    流入で台数のできたセルは次の周期から扱う（二重判定を防ぐ）
   */
  private applyFlow(from: number, to: number, h: number): void {
    const { dyn, fix, downOffset, downTarget, downDyn, activeFlag, exitWeight, lastOutflowPerSec, sums } = this.m
    const fround = Math.fround
    // 合計は1セルずつ足し引きする順のまま、局所の変数で持って最後に書き戻す
    let backlog = sums[S_BACKLOG]
    let total = sums[S_TOTAL]
    for (let c = from; c < to; c++) {
      const o = c * DYN
      const n = dyn[o + D_COUNT]
      const out = dyn[o + D_OUT]
      const stuck0 = dyn[o + D_STUCK]
      if (n <= 0.001 && stuck0 === 0 && out === 0) continue
      let moved = 0
      if (out > 0) {
        const trip = fix[c * FIX + F_TRIP]
        const through = out * (1 - trip)
        const o1 = downOffset[c + 1]
        let downMoved = 0
        for (let i = downOffset[c]; i < o1; i++) {
          const t = downTarget[i]
          const flow = through * downDyn[i] * dyn[t * DYN + D_DEMAND]
          if (flow <= 0) continue
          dyn[t * DYN + D_DELTA] += flow
          downMoved += flow
          if (!activeFlag[t]) this.activate(t)
        }
        // 出口（対象外の道・行き止まり）とトリップ終了（目的地到達）は
        // どちらも recycleBacklog 経由で入口・幹線全体へ分散して戻す。
        // トリップ終了は実際に下流へ進めた流れに比例させる（下流が詰まって
        // 進めない車まで目的地到達で消えると、環状ジャムが勝手に解けてしまうため）
        const exitMoved = out * exitWeight[c]
        const tripMoved = Math.min(
          (downMoved * trip) / Math.max(1e-9, 1 - trip),
          Math.max(0, n - exitMoved - downMoved),
        )
        moved = exitMoved + tripMoved + downMoved
        backlog += exitMoved + tripMoved
        total -= exitMoved + tripMoved
        dyn[o + D_DELTA] -= moved
      }
      // 張り付き判定は希望流出ではなく実際の流出（下流に絞られた後）で見る。
      // 環状デッドロックでは下流の空きがゼロで moved がちょうど0になる一方、
      // 信号待ちは青で moved が立って張り付き時間が4倍速で減る
      const outflowPerSec = h > 0 ? moved / h : 0
      lastOutflowPerSec[c] = outflowPerSec
      const jam = dyn[o + D_JAM]
      const jamRatio = jam > 0 ? n / jam : 0
      const barelyFlowing = outflowPerSec <= Math.max(DEADLOCK_OUTFLOW_EPS, n * DEADLOCK_OUTFLOW_EPS_RATIO)
      const recovered = outflowPerSec >= Math.max(DEADLOCK_RECOVERED_MIN, n * DEADLOCK_RECOVERED_RATIO)
      let stuck = stuck0
      if (barelyFlowing && jamRatio >= DENSITY_DEADLOCK_STUCK_RATIO) {
        stuck = fround(stuck + h)
      } else if (
        !recovered &&
        jamRatio >= DENSITY_DEADLOCK_RELEASE_RATIO &&
        stuck >= DENSITY_DEADLOCK_DELAY_SEC
      ) {
        // 発火後は、回復した流れが戻るか72%まで下がるまでは漏らし続ける
        // （80%を切った途端や、漏れ口の空きへ流れ込む小さな流れで止めると再び張り付く）
        stuck = fround(stuck + h)
      } else if (stuck !== 0) {
        stuck = fround(Math.max(0, stuck - 4 * h))
      }
      if (stuck !== stuck0) dyn[o + D_STUCK] = stuck
      if (!recovered && stuck >= DENSITY_DEADLOCK_DELAY_SEC && this.isLeaking(c)) {
        // 漏れ口: 少量を recycleBacklog へ移し、入口・幹線全体へ分散して戻す。
        // 台数は消えず（total + pendingRecycle が保存される）、漏れ先は上限85%の
        // セルには入らないので、張り付いた環へそのまま戻ることはない
        const excess = n - jam * DENSITY_DEADLOCK_RELEASE_RATIO
        const leak = Math.min(excess, n * DENSITY_DEADLOCK_LEAK_PER_SEC * h)
        if (leak > 0) {
          dyn[o + D_DELTA] -= leak
          total -= leak
          backlog += leak
        }
      }
    }
    sums[S_BACKLOG] = backlog
    sums[S_TOTAL] = total
  }

  /** 4) 増減をまとめて反映し、戻し待ちの台数を空きのあるセルへ少しずつ配る */
  private commit(from: number, to: number, sliceIndex: number, give: number): void {
    const { dyn, recycleWeight, activeFlag, sliceOpenWeight, sums } = this.m
    const open = sliceOpenWeight[sliceIndex]
    const perWeight = open > 0 ? give / open : 0
    let nextOpen = 0
    let placed = 0
    for (let c = from; c < to; c++) {
      const o = c * DYN
      if (dyn[o + D_DELTA] !== 0) {
        dyn[o + D_COUNT] = Math.max(0, dyn[o + D_COUNT] + dyn[o + D_DELTA])
        dyn[o + D_DELTA] = 0
      }
      const w = recycleWeight[c]
      if (w <= 0) continue
      const room = dyn[o + D_JAM] * DENSITY_CELL_CAP_RATIO - dyn[o + D_COUNT]
      if (room <= 0) continue
      nextOpen += w
      const add = Math.min(room, perWeight * w)
      if (add > 0) {
        dyn[o + D_COUNT] += add
        placed += add
        if (!activeFlag[c]) this.activate(c)
      }
    }
    sliceOpenWeight[sliceIndex] = nextOpen
    // 前回より空きが増えていると予定より多く配るが、その分は戻し待ちが負になって次回差し引かれる
    sums[S_TOTAL] += placed
    sums[S_BACKLOG] -= placed
  }

}
