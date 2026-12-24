/**
 * 自動運転。全体地図で選んだ目的地まで、交通規則を守って自車を運転する。
 *
 * - 経路探索: 向きのあるエッジ（net.allEdges の sim エッジ）のグラフを A* でたどる。
 *   一方通行はエッジの向きそのもので守り、指定方向外進行禁止・右左折禁止
 *   （Edge.turnBans）と転回禁止の U ターンは遷移から除く。
 *   一般道と首都高の接続は、ランプ（link）を介したノード接続だけを許す
 *   （next には一般道⇔首都高の接続が入っていないため）。
 * - 制御: 経路上の少し先の点を狙う純追跡（pure pursuit）でハンドルを切り、
 *   制限速度・カーブ・交差点の右左折・信号・一時停止・前車・目的地の
 *   それぞれに「その地点で出してよい速度」を置き、快適な減速度で
 *   間に合うよう手前から速度を落とす（速度プロファイル方式）。
 *   MOB の TrafficSim と同じく、信号は停止線（junctions の stopEnd）で止まり、
 *   黄信号は止まれる距離があるときだけ止まる。一時停止は一度止まってから進む。
 *   前車追従の目標車間は1秒車間（前車の速度×1秒、停車時は5m。followGap.ts）で、
 *   詰まったら前車より少し落として開け直す。
 * - 巡航速度は制限速度+15km/h程度（流れに乗る速度。速度違反の基準は
 *   一般道+30km/h・高速+40km/h以上なので、通常の自動運転で違反にはならない。
 *   住宅街は+10km/h、施設内の道は制限どおりに抑える）。
 *   カーブは曲率を速度に応じた窓で平滑化して測り（折れ線の頂点で曲率が
 *   跳ねて落としすぎないため）、許す横加速度は首都高で少し高く取る
 *   （autopilotPlan.ts）。右左折・信号・一時停止・前車追従・目的地での
 *   停止は従来どおり安全側に速度を落とす。
 * - オプション（options）: 「速度制限を無視する」は巡航速度の頭打ち自体を
 *   外し、カーブで許す横加速度も実走寄りに上げる。右左折・前車追従・
 *   目的地での停止は維持する（高速域でも間に合うよう先読み距離を伸ばす）。
 *   「信号を無視する」は信号による停止だけをやめ、一時停止・右折時の対向車への譲り・前車追従は維持する。
 *   どちらも既定はオフで、違反判定は通常どおり（無視して走れば記録される）。
 * - 車線: 基本は一番左（路線バス等専用通行帯の時間帯はその隣）。
 *   右折が近づいたら一番右へ寄る。車線変更はゆっくり行い、隣に車がいる間は待つ。
 * - 追い越し: 2車線以上の道で出したい速度より遅い前車がいたら、追いついて
 *   減速する前に判定を始める（開始距離は速度差から、確認＋ウィンカー3秒＋
 *   横移動の間に詰まる分を見込んで決める。autopilotPlan.ts）。右隣の車線の
 *   前後が空いているか・対向車線でないか・交差点や右左折が近くないかを
 *   確認してから右へ移って追い越し、抜いたら元の車線へ戻る（左からの追い越しは
 *   しない）。右隣が詰まっている・前が信号待ちの列などのときは試行せず追従する。
 * - 道を間違えたとき: 経路から大きく外れた・逆向きに走っている状態が
 *   続いたら、元の経路上の点を狙って直線で戻ろうとせず、status 'reroute' を
 *   返して呼び出し側（Game）に現在位置からの経路引き直しを任せる。
 *   引き直せれば新しい経路で自動運転を続け、引き直せなければ解除する。
 *   曲がり損ね・平行路の早めの検出は Game 側のナビ追跡（offRoute.ts）が行い、
 *   ここはナビ側で拾えない逸脱（道路外へ押し出された等）の受け皿になる。
 *
 * ここは描画に依存しない（Three.js を使わない）ので、Node でそのまま
 * シミュレーション検証できる。入力は InputState と同じ形で返す。
 */
import {
  RoadNetwork,
  createSample,
  isBicycleType,
  inTime,
  SIGNAL_PASS_GRACE_M,
  SIGNAL_YELLOW,
  signalPhase,
  type SignalControl,
  turnType,
  type Edge,
  type Sample,
} from '@shutoko/shared'
import { PedalControl } from './pedalControl.ts'
import { followGapTarget, followSpeedLimit, stopSpeedLimit } from './followGap.ts'
import {
  curveSpeedLimit,
  curveWindowM,
  desiredCruiseSpeed,
  latAccelLimit,
  overtakeTriggerGap,
  OVERTAKE_CONFIRM_SEC,
  smoothedCurvature,
} from './autopilotPlan.ts'

/** 前車・他車両（MOB の Obstacle と同じ形。type は自転車の判定にだけ使う） */
export interface AutoObstacle {
  x: number
  y: number
  z: number
  /** 向き（進行方向の単位ベクトル） */
  dx: number
  dz: number
  len: number
  width: number
  /** 速度（m/s、進む向き） */
  v: number
  /** MOB の車種番号（VEHICLE_TYPES の番号。他プレイヤーは省略） */
  type?: number
}

export interface AutoInput {
  steer: number
  throttle: number
  brake: number
  handbrake: boolean
  horn: boolean
  /** パッシング（自動運転では使わない。手動入力と形をそろえる） */
  flash: boolean
  /** ウィンカー（-1 = 左、1 = 右、0 = なし） */
  indicator: -1 | 0 | 1
  analog: boolean
  /** ブレーキで後退しない（自動運転は後退しないため常に入れる） */
  noReverse: boolean
}

export interface RouteLeg {
  edge: Edge
  /** このエッジで走る範囲（始点からの距離） */
  sFrom: number
  sTo: number
}

export interface PlannedRoute {
  legs: RouteLeg[]
  /** 経路の全長（m） */
  totalLength: number
  destName: string
}

export type PlanResult = { ok: true; route: PlannedRoute } | { ok: false; reason: string }

/** 自動運転のオプション。どちらも既定はオフ（巡航は制限+15km/h程度・信号を守る） */
export interface AutopilotOptions {
  /** 巡航速度（制限+15km/h程度）の頭打ちを外す（車両性能・カーブ減速・前車追従は維持） */
  ignoreSpeedLimit: boolean
  /** 信号による停止をしない（一時停止・右折時の対向車待ち・前車追従は維持） */
  ignoreSignals: boolean
}

export interface AutoState {
  x: number
  y: number
  z: number
  /** 向き。前方 = (cos h, -sin h) */
  heading: number
  /** 前向きの速度（m/s） */
  speed: number
}

export interface AutoUpdate {
  input: AutoInput
  /** reroute = 道を間違えたので現在位置から経路を引き直してほしい（active は維持） */
  status: 'driving' | 'arrived' | 'failed' | 'reroute'
  /** arrived / failed の理由（画面表示用） */
  reason: string
  /** 目的地までの残り距離（m） */
  remaining: number
  /** 今の目標速度（m/s） */
  targetSpeed: number
}

/** 速度プロファイルの減速度（快適に止まれる程度） */
const PROFILE_DECEL = 2.2
/** 先の経路を見る点の数の上限（カーブは10mおきに最大960m、前車は5mおきに最大260m） */
const PREVIEW_MAX = 100
/** 速度制限を無視するときの目標速度の上限（m/s）。実質は車両性能が頭打ちになる値 */
const NO_LIMIT_SPEED = 80

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 巡航速度（m/s）。制限速度+15km/h程度で流れに乗る（住宅街は+10、施設内の道は制限どおり） */
function cruiseSpeed(e: Edge): number {
  const over = e.kind === 'service' ? 0 : e.kind === 'residential' ? 10 : 15
  return Math.max(2.5, (e.limit + over) / 3.6)
}

/**
 * 経路探索のコスト（秒/m）。細い道は遠回り扱いにして幹線を優先する。
 * エッジごとに決まる値なので、探索側でキャッシュして使い回す
 * （展開のたびに kind の文字列比較を繰り返さないため）
 */
function travelCostPerM(e: Edge): number {
  const factor =
    e.kind === 'service' ? 2.5 : e.kind === 'residential' ? 1.6 : e.kind === 'tertiary' ? 1.15 : 1
  return factor / Math.max(3, e.limit / 3.6)
}

/** 自車の近くにいる他車両（経路の今のレッグへの投影で求めた位置） */
interface NearVehicle {
  /** 自車中心からの前後距離（m、前がプラス） */
  lon: number
  /** 車線の位置（小数。0 = 一番左。対向車線は simLanes 以上になる） */
  lane: number
  /** 進行方向の速度（m/s） */
  v: number
  len: number
  bicycle: boolean
  /** 対向向きか */
  oncoming: boolean
}

export class Autopilot {
  active = false
  /** 設定画面・地図ポップアップのオプション。ゲーム側が毎フレーム設定から写す */
  options: AutopilotOptions = { ignoreSpeedLimit: false, ignoreSignals: false }
  /** 遅い前車の追い越しをするか（他プレイヤー追従・ベンチマーク中はゲーム側が切る） */
  allowOvertake = true
  /** 信号優先制御の実効色（ゲーム側が入れる。なければ通常周期で判断する） */
  signalControl: SignalControl | null = null
  /** 経路上で次に来る信号（停止線までの距離と到着予測。信号優先要求に使う） */
  nextSignal: { edge: Edge; dist: number; eta: number } | null = null
  remaining = 0
  destName = ''
  private route: PlannedRoute | null = null
  private legIndex = 0
  private legS = 0
  /** 今の車線の位置（0 = 一番左。小数は車線変更中） */
  private lanePos = 0
  /** 一時停止で止まったレッグ（番号） */
  private stoppedLegs = new Set<number>()
  private offRouteTime = 0
  /** 車線変更の予告（ウィンカーを出して3秒待ってから移る） */
  private laneWaitDir = 0
  private laneWaitT = 0
  /**
   * 追い越しの状態。out = 右隣へ移る途中、pass = 右隣を走って抜いている途中、
   * back = 元の車線へ戻る途中。from が元の車線、to が右隣の車線
   */
  private overtake: {
    from: number
    to: number
    phase: 'out' | 'pass' | 'back'
    /** その段階に入ってからの時間（秒） */
    t: number
    /** 抜く相手が横〜後ろに来たか（戻り始める条件） */
    sawAlongside: boolean
    /** 戻れる状態が続いている時間（秒） */
    clearT: number
  } | null = null
  /** 追い越しを終えた・諦めた直後の再試行までの待ち（秒。車線の往復を防ぐ） */
  private overtakeCooldown = 0
  /** 追い越し条件が続いている時間（秒。一瞬の減速に反応しないため） */
  private overtakeCandidateT = 0
  /** 追い越しが長引いたときに落とす速度の上限（m/s。相手の横から離れるため） */
  private overtakeSpeedCap = Infinity
  /** 追い越しで移る先が詰まっていて横移動を止めているか（ウィンカーは出したまま待つ） */
  private overtakeLaneBlocked = false
  /**
   * 追い越しを決めた間、元の車線の前車への追従の速度上限を緩めるか。
   * 追従の上限は快適な減速度で前車速度に合わせる形なので、開始距離の
   * 時点でも既に効いて減速してしまう。移る先が空いていて横移動が
   * 進む間は上限を外し、車間が緊急水準まで詰まったら戻す
   */
  private overtakeRelaxFollow = false
  /** 曲がり終わるまでのウィンカー保持 */
  private turnHoldT = 0
  private turnHoldDir: -1 | 0 | 1 = 0
  private wrongWayTime = 0
  private stallTime = 0
  /** アクセル・ブレーキ制御（ブレフラ・停車中の後退を抑制する状態つき制御） */
  private pedal = new PedalControl()
  /**
   * 青信号を通過したあとの猶予（残り距離がこの値以上＝通過地点から
   * SIGNAL_PASS_GRACE_M 以内の間は、次の信号で止まらない）。
   * 中央分離帯のある道路の右折で交差点内に止まらないため
   */
  private signalGraceUntilRemaining = -Infinity
  /** レッグごとの「そのレッグの終わりから目的地までの距離」 */
  private suffix: number[] = []
  /** 一般道⇔首都高の接続（ランプ経由）。エッジ番号 → 進める先 */
  private crossAdj = new Map<number, number[]>()
  /**
   * 経路探索の作業配列（全エッジ分）。探索のたびに確保・初期化すると
   * 全域化後の約83万エッジで約10MBの確保になるため使い回す。
   * 有効範囲は世代印（planStamp）で管理する: 値が世代番号なら到達済み、
   * -世代番号なら展開済みで、dist/prev は印が合うときだけ読む。
   * これで探索前後の初期化・復元（触ったエッジ数に比例する一括処理と
   * その記録用配列の確保）がなくなり、分割実行の1回分が長くならない。
   * 分割実行（planSteps）中に別の探索が割り込んだ場合は、そちらは
   * 自前の配列を確保して競合を避ける。
   */
  private planDist: Float64Array | null = null
  private planPrev: Int32Array | null = null
  private planStamp: Int32Array | null = null
  private planGen = 0
  /** エッジごとの走行費用（秒/m、travelCostPerM のキャッシュ。0 = 未計算） */
  private planCostPerM: Float32Array | null = null
  private planBusy = false
  private sample: Sample = createSample()

  private net: RoadNetwork
  /** エッジ終点の停止線までの距離（junctionsOf(net).stopEnd） */
  private stopEnd: Float32Array

  constructor(net: RoadNetwork, stopEnd: Float32Array) {
    this.net = net
    this.stopEnd = stopEnd
    // next には一般道⇔首都高の接続が入っていないので、同じノードで
    // つながるランプ（link）との接続だけを補う
    const fromNode = new Map<number, Edge[]>()
    for (const e of net.allEdges) {
      if (!e.sim) continue
      const l = fromNode.get(e.from)
      if (l) l.push(e)
      else fromNode.set(e.from, [e])
    }
    for (const e of net.allEdges) {
      if (!e.sim) continue
      for (const c of fromNode.get(e.to) ?? []) {
        if ((e.kind === 'motorway') === (c.kind === 'motorway')) continue
        if (!e.link && !c.link) continue
        const l = this.crossAdj.get(e.id)
        if (l) l.push(c.id)
        else this.crossAdj.set(e.id, [c.id])
      }
    }
  }

  /**
   * 経路を探索する。start は今いる向きのあるエッジとその上の位置、
   * dest は地図で選んだ道路（net.edges の番号）とその上の位置。
   */
  plan(
    start: { edge: Edge; s: number },
    dest: { edgeId: number; s: number; name: string },
    hour: number,
  ): PlanResult {
    const gen = this.planSteps(start, dest, hour)
    let r = gen.next()
    while (!r.done) r = gen.next()
    return r.value
  }

  /**
   * 経路探索を分割実行できる形（ジェネレータ）。
   * 全域化後は配達先が遠いと探索だけで0.5〜2秒かかることがあり、
   * そのまま実行すると画面が固まる。呼び出し側が1フレームあたりの
   * 時間予算を決めて next() を進めれば、固まらずに同じ経路が得られる。
   * 途中でやめる場合は return() を呼ぶこと（作業配列の使用中フラグを
   * 下ろすため。呼ばなくても、次回以降の探索が自前配列に切り替わる
   * だけで壊れない）。
   */
  *planSteps(
    start: { edge: Edge; s: number },
    dest: { edgeId: number; s: number; name: string },
    hour: number,
  ): Generator<void, PlanResult, void> {
    const destEdge = this.net.edgeById(dest.edgeId)
    if (!destEdge) return { ok: false, reason: '目的地の道路が見つかりません' }
    // 目的地の向きのあるエッジ（対面通行は両方向から到達できればよい）
    const destCands: { edge: Edge; s: number }[] = []
    if (destEdge.sim) destCands.push({ edge: destEdge, s: clamp(dest.s, 0, destEdge.length) })
    if (!destEdge.oneway && destEdge.reverseId >= 0) {
      const r = this.net.allEdgeById(destEdge.reverseId)!
      if (!r) return { ok: false, reason: '目的地の道路が読み込み範囲外です' }
      destCands.push({ edge: r, s: clamp(r.length - dest.s, 0, r.length) })
    }
    if (destCands.length === 0) return { ok: false, reason: '目的地の道路には車で入れません' }
    const destById = new Map(destCands.map((d) => [d.edge.id, d.s]))
    const destPoint = this.net.sample(destEdge, clamp(dest.s, 0, destEdge.length), 0, createSample())

    const startEdge = start.edge
    const startS = clamp(start.s, 0, startEdge.length)
    // 目的地が同じエッジの後ろにあるときは、一度回って戻ってくる必要がある
    const loopRequired =
      destById.has(startEdge.id) && (destById.get(startEdge.id) ?? 0) < startS - 3 &&
      destCands.length === 1

    const n = this.net.allEdgeIdCapacity
    // 作業配列は使い回す（分割実行中に割り込んだ探索だけ自前で確保する）。
    // 世代印で有効範囲を管理するので、初期化・復元の一括処理はない
    const shared = !this.planBusy
    if (shared) {
      this.planBusy = true
      if (!this.planDist || this.planDist.length !== n) {
        this.planDist = new Float64Array(n)
        this.planPrev = new Int32Array(n)
        this.planStamp = new Int32Array(n)
        this.planCostPerM = new Float32Array(n)
        this.planGen = 0
      }
      if (++this.planGen >= 0x7fffffff) {
        this.planStamp!.fill(0)
        this.planGen = 1
      }
    }
    const dist = shared ? this.planDist! : new Float64Array(n)
    const prev = shared ? this.planPrev! : new Int32Array(n)
    const stamp = shared ? this.planStamp! : new Int32Array(n)
    const gen = shared ? this.planGen : 1
    // 走行費用（秒/m）のキャッシュは探索間で共有してよい（同じ値しか入らない）
    if (!this.planCostPerM || this.planCostPerM.length !== n) this.planCostPerM = new Float32Array(n)
    const costPerMCache = this.planCostPerM
    const costPerM = (e: Edge): number => {
      let v = costPerMCache[e.id]
      if (v === 0) {
        v = travelCostPerM(e)
        costPerMCache[e.id] = v
      }
      return v
    }
    // 二分ヒープ（f 値とエッジ番号）。型付き配列で持ち、入れ替えで
    // 一時配列を作らない（通常の配列＋分割代入だと探索中に大量の
    // 割り当てが発生し、GCで数十ms止まることがあった）
    let heapF = new Float64Array(1024)
    let heapE = new Int32Array(1024)
    let heapN = 0
    const push = (f: number, e: number) => {
      if (heapN === heapF.length) {
        const nf = new Float64Array(heapF.length * 2)
        nf.set(heapF)
        heapF = nf
        const ne = new Int32Array(heapE.length * 2)
        ne.set(heapE)
        heapE = ne
      }
      let i = heapN++
      heapF[i] = f
      heapE[i] = e
      while (i > 0) {
        const p = (i - 1) >> 1
        if (heapF[p] <= heapF[i]) break
        const tf = heapF[p]
        heapF[p] = heapF[i]
        heapF[i] = tf
        const te = heapE[p]
        heapE[p] = heapE[i]
        heapE[i] = te
        i = p
      }
    }
    const heuristic = (e: Edge) => {
      const m = e.pointCount - 1
      const dx = e.xs[m] - destPoint.x
      const dz = e.zs[m] - destPoint.z
      return Math.sqrt(dx * dx + dz * dz) / 23
    }

    try {
    stamp[startEdge.id] = gen
    dist[startEdge.id] = 0
    prev[startEdge.id] = -1
    push(heuristic(startEdge), startEdge.id)
    let bestGoal = Infinity
    let goalEdge = -1
    let reentered = false
    let expansions = 0

    let pops = 0
    while (heapN > 0) {
      const f = heapF[0]
      const eid = heapE[0]
      heapN--
      if (heapN > 0) {
        heapF[0] = heapF[heapN]
        heapE[0] = heapE[heapN]
        let i = 0
        for (;;) {
          const l = i * 2 + 1
          const r = l + 1
          let m = i
          if (l < heapN && heapF[l] < heapF[m]) m = l
          if (r < heapN && heapF[r] < heapF[m]) m = r
          if (m === i) break
          const tf = heapF[m]
          heapF[m] = heapF[i]
          heapF[i] = tf
          const te = heapE[m]
          heapE[m] = heapE[i]
          heapE[i] = te
          i = m
        }
      }
      // 分割実行用に一定回数ごとに呼び出し側へ戻す（plan() はそのまま回し切る）。
      // 展開数ではなく pop 数で数える（閉じたエッジの再popが大量に続くと
      // 展開数が増えず、1回の next() が長くなるため）。間隔は小さくして
      // 呼び出し側の時間予算を細かく守れるようにする
      if (++pops % 128 === 0) yield
      if (f > bestGoal) break
      const e = this.net.allEdgeById(eid)
      if (!e) continue
      const g = dist[eid]
      const isReentry = loopRequired && eid === startEdge.id && reentered && stamp[eid] === -gen
      if (stamp[eid] === -gen && !isReentry) continue
      stamp[eid] = -gen
      if (++expansions > 600000) break

      // 目的地のエッジに着いたら、目的地の地点までの費用でゴール候補にする
      const destS = destById.get(eid)
      if (destS !== undefined && !(loopRequired && eid === startEdge.id && !reentered)) {
        const entryS = eid === startEdge.id && !isReentry ? startS : 0
        if (destS >= entryS - 1) {
          const total = g + Math.max(0, Math.max(entryS, destS) - entryS) * costPerM(e)
          if (total < bestGoal) {
            bestGoal = total
            goalEdge = eid
          }
        }
      }
      if (isReentry) continue // 回って戻ってきた出発エッジからは先へ広げない

      const entryS = eid === startEdge.id ? startS : 0
      const base = g + Math.max(0, e.length - entryS) * costPerM(e)
      // 信号・一時停止のある交差点は少し遠回り扱い（待ち時間の見込み）
      const wait = e.signal >= 0 ? 5 : e.stopSign ? 3 : 0
      // 一般道⇔首都高の接続（crossAdj）も含めて進める先を全部見る。
      // 配列を結合して作ると展開ごとに割り当てが発生するので、そのまま2つ回す
      const cross = this.crossAdj.get(eid)
      const nextCount = e.next.length + (cross ? cross.length : 0)
      for (let ni = 0; ni < nextCount; ni++) {
        const cid = ni < e.next.length ? e.next[ni] : cross![ni - e.next.length]
        const c = this.net.allEdgeById(cid)
        if (!c || !c.sim || c === e) continue
        if (e.banned(cid, hour)) continue // 指定方向外進行禁止・右左折禁止
        const turn = turnType(e, c)
        if (turn === 'U' && e.noUturn) continue
        const turnCost = turn === 'U' ? 20 : turn === 'R' ? 8 : turn === 'L' ? 4 : 0
        const ng = base + wait + turnCost
        if (loopRequired && cid === startEdge.id && !reentered) {
          // 出発エッジへ回って戻る道を1回だけ許す
          reentered = true
          dist[cid] = ng
          prev[cid] = eid
          push(ng + heuristic(c), cid)
          continue
        }
        const st = stamp[cid]
        const cur = st === gen || st === -gen ? dist[cid] : Infinity
        if (ng < cur - 1e-9) {
          if (st !== -gen) stamp[cid] = gen
          dist[cid] = ng
          prev[cid] = eid
          push(ng + heuristic(c), cid)
        }
      }
    }

    if (goalEdge < 0) {
      return { ok: false, reason: '目的地までの経路が見つかりません（到達できない場所かもしれません）' }
    }
    // 経路を復元する
    const chain: Edge[] = []
    for (let cur = goalEdge; cur >= 0; cur = prev[cur]) {
      chain.push(this.net.allEdgeById(cur)!)
      if (cur === startEdge.id && chain.length > 1 && !loopRequired) break
      if (chain.length > 100000) break
    }
    chain.reverse()
    const legs: RouteLeg[] = chain.map((edge, i) => ({
      edge,
      sFrom: i === 0 ? startS : 0,
      sTo: i === chain.length - 1 ? Math.max(i === 0 ? startS : 0, destById.get(edge.id) ?? edge.length) : edge.length,
    }))
    // 長さゼロのレッグ（目的地がすぐそこ等）は除く。ただし全部消えたら到着済みとして1つ残す
    const kept = legs.filter((l) => l.sTo - l.sFrom > 0.5)
    const finalLegs = kept.length > 0 ? kept : legs.slice(0, 1)
    const totalLength = finalLegs.reduce((a, l) => a + (l.sTo - l.sFrom), 0)
    return { ok: true, route: { legs: finalLegs, totalLength, destName: dest.name } }
    } finally {
      if (shared) {
        this.planBusy = false
      }
    }
  }

  /** 経路に沿って運転を始める。lanePos は今の車線の位置（小数） */
  start(route: PlannedRoute, lanePos: number): void {
    this.route = route
    this.destName = route.destName
    this.legIndex = 0
    this.legS = route.legs[0].sFrom
    this.lanePos = clamp(lanePos, 0, Math.max(0, route.legs[0].edge.simLanes - 1))
    this.stoppedLegs.clear()
    this.signalGraceUntilRemaining = -Infinity
    this.offRouteTime = 0
    this.wrongWayTime = 0
    this.stallTime = 0
    this.overtake = null
    this.overtakeCooldown = 0
    this.overtakeCandidateT = 0
    this.overtakeSpeedCap = Infinity
    this.pedal.reset()
    this.suffix = new Array(route.legs.length).fill(0)
    for (let i = route.legs.length - 2; i >= 0; i--) {
      const l = route.legs[i + 1]
      this.suffix[i] = this.suffix[i + 1] + (l.sTo - l.sFrom)
    }
    this.remaining = route.totalLength
    this.active = true
  }

  cancel(): void {
    this.active = false
    this.route = null
    this.nextSignal = null
    this.overtake = null
    this.overtakeCandidateT = 0
    this.overtakeSpeedCap = Infinity
  }

  /** 経路上の dist m 先の点（車線 lanePos の中心） */
  private pointAhead(dist: number, lanePos: number, out: Sample): Sample {
    const route = this.route!
    let d = dist
    for (let i = this.legIndex; i < route.legs.length; i++) {
      const leg = route.legs[i]
      const from = i === this.legIndex ? Math.max(this.legS, leg.sFrom) : leg.sFrom
      const avail = leg.sTo - from
      if (d <= avail || i === route.legs.length - 1) {
        const s = clamp(from + d, leg.sFrom, leg.sTo)
        const lane = clamp(lanePos, 0, Math.max(0, leg.edge.simLanes - 1))
        return this.net.sample(leg.edge, s, RoadNetwork.laneOffset(leg.edge, lane), out)
      }
      d -= avail
    }
    const last = route.legs[route.legs.length - 1]
    return this.net.sample(last.edge, last.sTo, 0, out)
  }

  /** 先の経路を等間隔に見た点（位置と向き）。毎フレーム使い回す */
  private readonly pathX = new Float64Array(PREVIEW_MAX)
  private readonly pathZ = new Float64Array(PREVIEW_MAX)
  private readonly pathDx = new Float64Array(PREVIEW_MAX)
  private readonly pathDz = new Float64Array(PREVIEW_MAX)
  private readonly pathSample: Sample = createSample()

  /** 経路上の 0, step, 2·step, ... m 先を count 点見て pathX などへ入れる */
  private previewPath(count: number, step: number): void {
    for (let i = 0; i < count; i++) {
      const s = this.pointAhead(i * step, this.lanePos, this.pathSample)
      this.pathX[i] = s.x
      this.pathZ[i] = s.z
      this.pathDx[i] = s.dx
      this.pathDz[i] = s.dz
    }
  }

  /** 点 (x, z) をエッジに投影する（s の範囲内） */
  private project(e: Edge, x: number, z: number, sMin: number, sMax: number) {
    let bestS = clamp(sMin, 0, e.length)
    let bestD = Infinity
    const i0 = e.segmentAt(clamp(sMin, 0, e.length))
    const i1 = Math.min(e.pointCount - 2, e.segmentAt(clamp(sMax, 0, e.length)) + 1)
    for (let i = i0; i <= i1; i++) {
      const ax = e.xs[i], az = e.zs[i]
      const sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const t = clamp(((x - ax) * sx + (z - az) * sz) / l2, 0, 1)
      const px = ax + sx * t, pz = az + sz * t
      const d = Math.hypot(x - px, z - pz)
      if (d < bestD) {
        bestD = d
        bestS = e.cum[i] + Math.sqrt(l2) * t
      }
    }
    return { s: bestS, dist: bestD }
  }

  /** 基本の車線（一番左。バス専用通行帯の時間帯はその隣） */
  private defaultLane(e: Edge, hour: number): number {
    if (e.busLane === 1 && e.simLanes > 1 && inTime(e.busTime, hour)) return 1
    return 0
  }

  /**
   * 近くの他車両を、今のレッグの道路への投影で「前後距離と車線」に直す。
   * 追い越しの判断用。交差する道路の車（向きがほぼ直角）と道路の外の車は除く。
   * 対向車は oncoming 付きで残す（移る先の車線に対向車がいないかの確認用）
   */
  private nearVehicles(edge: Edge, st: AutoState, obstacles: AutoObstacle[]): NearVehicle[] {
    const out: NearVehicle[] = []
    const smp = createSample()
    for (const o of obstacles) {
      if (Math.abs(o.y - st.y) > 3.5) continue
      // 追い越しを減速前に始められるよう、前車は190m先まで見る
      // （障害物の収集範囲も TrafficRenderer 側で190mまで広げてある）
      if (Math.hypot(o.x - st.x, o.z - st.z) > 195) continue
      const proj = this.project(edge, o.x, o.z, this.legS - 40, this.legS + 195)
      if (proj.dist > edge.width / 2 + 2.5) continue
      this.net.sample(edge, proj.s, 0, smp)
      const dot = o.dx * smp.dx + o.dz * smp.dz
      if (Math.abs(dot) < 0.5) continue
      // 右方向は (-dz, dx)。laneOffset と同じ向き
      const lat = (o.x - smp.x) * -smp.dz + (o.z - smp.z) * smp.dx
      out.push({
        lon: proj.s - this.legS,
        lane: RoadNetwork.lanePosOf(edge, lat),
        v: Math.max(0, o.v * dot),
        len: o.len,
        bicycle: o.type !== undefined && isBicycleType(o.type),
        oncoming: dot < 0,
      })
    }
    return out
  }

  /**
   * 車線 lane へ移ってもよいか（前後の車との間隔）。
   * 前は速度差で詰まる分、後ろは後続が速い分だけ余分に空いていることを求める
   */
  private laneClear(near: NearVehicle[], lane: number, v: number): boolean {
    for (const n of near) {
      if (n.oncoming || Math.abs(n.lane - lane) > 0.45) continue
      if (n.lon >= 0) {
        const gap = n.lon - n.len / 2 - 2.4
        // 移った先でも1秒車間を保てる間隔を求める（移った直後に詰まらないため）
        if (gap < Math.max(7, followGapTarget(n.v)) + Math.max(0, v - n.v) * 1.5) return false
      } else {
        const clearance = -2.4 - (n.lon + n.len / 2)
        if (clearance < 7 + Math.max(0, n.v - v) * 2) return false
      }
    }
    return true
  }

  /**
   * 青信号を通過した直後（または通過する見込み）で、停止線が猶予距離以内にある信号か。
   * prevGreenToLine は経路上で手前にある青・黄信号の停止線までの距離（なければ null）。
   * 中央分離帯のある道路の右折で、交差点に入った先の信号で交差点内に止まらないため
   */
  private signalInGrace(toLine: number, prevGreenToLine: number | null): boolean {
    if (Number.isFinite(this.signalGraceUntilRemaining) && toLine <= this.remaining - this.signalGraceUntilRemaining + 0.01) return true
    return prevGreenToLine !== null && toLine - prevGreenToLine <= SIGNAL_PASS_GRACE_M
  }

  update(
    dt: number,
    st: AutoState,
    simTime: number,
    hour: number,
    obstacles: AutoObstacle[],
    wheelbase: number,
  ): AutoUpdate {
    const idle: AutoInput = { steer: 0, throttle: 0, brake: 0.7, handbrake: false, horn: false, flash: false, indicator: 0, analog: true, noReverse: true }
    if (!this.active || !this.route) {
      return { input: idle, status: 'failed', reason: '', remaining: 0, targetSpeed: 0 }
    }
    const route = this.route
    const v = st.speed

    // ---- 経路上の現在位置を更新する ----
    let leg = route.legs[this.legIndex]
    const legBefore = this.legIndex
    let proj = this.project(leg.edge, st.x, st.z, this.legS - 20, this.legS + 60)
    // 次のレッグの方が近ければ進める（交差点の中では次の道路に寄っている）
    while (this.legIndex < route.legs.length - 1) {
      const next = route.legs[this.legIndex + 1]
      const np = this.project(next.edge, st.x, st.z, next.sFrom, next.sFrom + 60)
      const legRemain = leg.sTo - proj.s
      if (legRemain < 2 || (legRemain < 18 && np.dist < proj.dist - 1)) {
        this.legIndex++
        leg = next
        proj = np
        this.legS = np.s
      } else break
    }
    if (this.legIndex > legBefore) {
      // 青信号（止まれずに入った黄も）のレッグを通過したら、そこから SIGNAL_PASS_GRACE_M 以内の信号は無視する。
      // レッグの切り替わりは交差点の少し手前で起きることがあるが、猶予の起点として十分近い
      for (let i = legBefore; i < this.legIndex; i++) {
        const pe = route.legs[i].edge
        if (pe.signal >= 0 && pe.kind !== 'motorway') {
          const st = this.signalControl ? this.signalControl.phase(pe, simTime).state : signalPhase(pe, simTime).state
          if (st !== 2) {
            // 猶予の終わりは「通過地点の残り距離 − SIGNAL_PASS_GRACE_M」。残り距離がこれ以上の間が猶予内。
            // 連続する青信号では新しい通過地点の方が猶予の終わりが先になるので上書きでよい
            this.signalGraceUntilRemaining = this.suffix[i] - SIGNAL_PASS_GRACE_M
          }
        }
      }
      // 交差点を曲がった直後は、曲がり終わるまでウィンカーを保持する
      const turn = turnType(route.legs[legBefore].edge, route.legs[legBefore + 1].edge)
      if (turn === 'L') { this.turnHoldDir = -1; this.turnHoldT = 1.5 }
      else if (turn === 'R' || turn === 'U') { this.turnHoldDir = 1; this.turnHoldT = 1.5 }
    }
    this.legS = clamp(proj.s, leg.sFrom, leg.sTo)
    const legRemain = leg.sTo - this.legS
    this.remaining = Math.max(0, legRemain + this.suffix[this.legIndex])

    // ---- 到着・逸脱の判定 ----
    if (this.legIndex === route.legs.length - 1 && this.remaining < 4 && Math.abs(v) < 0.6) {
      this.active = false
      return {
        input: idle, status: 'arrived',
        reason: `目的地（${this.destName}）に到着しました`,
        remaining: this.remaining, targetSpeed: 0,
      }
    }
    const offDist = proj.dist
    if (offDist > Math.max(14, leg.edge.width)) this.offRouteTime += dt
    else this.offRouteTime = 0
    const here = this.net.sample(leg.edge, this.legS, 0, this.sample)
    const fx = Math.cos(st.heading), fz = -Math.sin(st.heading)
    const along = fx * here.dx + fz * here.dz
    if (along < -0.5 && Math.abs(v) > 2) this.wrongWayTime += dt
    else this.wrongWayTime = 0
    if (this.offRouteTime > 2.5 || this.wrongWayTime > 2) {
      // 元の経路へ直線で戻ろうとせず、現在位置からのリルートを要求する。
      // active は維持し、引き直しの成否で続けるか解除するかは Game が決める
      // （追従・ベンチマーク等、引き直し先が別にある場合は Game が解除する）
      return {
        input: idle, status: 'reroute',
        reason: '経路から外れたため、手動運転に戻ります（案内は続けます）',
        remaining: this.remaining, targetSpeed: 0,
      }
    }

    // ---- 車線の目標（右折が近づいたら一番右へ） ----
    let desiredLane = this.defaultLane(leg.edge, hour)
    {
      let d = legRemain
      for (let i = this.legIndex; i < route.legs.length - 1 && d < 260; i++) {
        const turn = turnType(route.legs[i].edge, route.legs[i + 1].edge)
        if (turn === 'R' || turn === 'U') {
          desiredLane = Math.max(0, leg.edge.simLanes - 1)
          break
        }
        if (turn === 'L') break
        d += route.legs[i + 1].sTo - route.legs[i + 1].sFrom
      }
    }
    // ---- 追い越し（遅い前車を右隣の車線から抜いて、元の車線へ戻る） ----
    // 車線の目標を上書きする形で、ウィンカー3秒＋ゆっくり移る既存の車線変更に乗せる。
    // 左からの追い越しはしない。右折で一番右へ寄る必要がある間もそちらを優先する
    this.overtakeSpeedCap = Infinity
    this.overtakeLaneBlocked = false
    this.overtakeRelaxFollow = false
    if (this.overtakeCooldown > 0) this.overtakeCooldown -= dt
    {
      const baseDesired = desiredLane
      const near =
        leg.edge.simLanes >= 2 || this.overtake ? this.nearVehicles(leg.edge, st, obstacles) : []
      const ot = this.overtake
      if (ot) {
        ot.t += dt
        // 前提が崩れたら追い越しをやめ、通常の車線目標（基本は左・右折は右）に戻す
        if (
          !this.allowOvertake ||
          leg.edge.simLanes <= ot.to ||
          leg.edge.link ||
          this.remaining < 60 ||
          (baseDesired !== ot.from && baseDesired !== ot.to) ||
          baseDesired === ot.to
        ) {
          this.overtake = null
          this.overtakeCooldown = 4
        } else if (ot.phase === 'out') {
          desiredLane = ot.to
          this.overtakeRelaxFollow = true
          // 止まっている前車の横を、移り切る前にすり抜けないよう接近速度を抑える
          // （車線の目標位置に対して実車の横移動が遅れるため）
          if (this.lanePos < ot.from + 0.85) {
            const leadFrom = near
              .filter(
                (n) =>
                  !n.oncoming && Math.abs(n.lane - ot.from) <= 0.45 && n.lon - n.len / 2 - 2.4 > -1,
              )
              .sort((a, b) => a.lon - b.lon)[0]
            if (leadFrom && leadFrom.v < 3) {
              const gap = leadFrom.lon - leadFrom.len / 2 - 2.4
              if (gap < 30) this.overtakeSpeedCap = leadFrom.v + clamp(gap * 0.3, 0.7, 4)
            }
          }
          if (Math.abs(this.lanePos - ot.to) < 0.06) {
            ot.phase = 'pass'
            ot.t = 0
            ot.sawAlongside = false
            ot.clearT = 0
          } else if (!this.laneClear(near, ot.to, v) && this.lanePos < ot.from + 0.35) {
            // 移り始める前に右隣が詰まったら、ウィンカーを出したまま空くまで待つ
            // （後続が通り過ぎるのを待つ形。すぐ諦めると再試行までの待ちの間に
            // 前車に追いついて減速してしまう）。長く空かなければ諦めて追従する
            this.overtakeLaneBlocked = true
            this.overtakeRelaxFollow = false
            if (ot.t > 14) {
              this.overtake = null
              this.overtakeCooldown = 4
              desiredLane = baseDesired
            }
          } else if (ot.t > 14) {
            this.overtake = null
            this.overtakeCooldown = 4
            desiredLane = baseDesired
          }
        } else if (ot.phase === 'pass') {
          desiredLane = ot.to
          const fromCars = near.filter((n) => !n.oncoming && Math.abs(n.lane - ot.from) <= 0.45)
          if (fromCars.some((n) => n.lon < 2 && n.lon > -25)) ot.sawAlongside = true
          const clear = this.laneClear(near, ot.from, v)
          // 抜く相手が横〜後ろに来て元の車線が空いた／相手がいなくなった／
          // 相手が速くなって離れていった、のどれかで戻り始める
          const gone = !fromCars.some((n) => n.lon > -25 && n.lon < 45)
          const pulledAway = fromCars.every((n) => n.lon - n.len / 2 - 2.4 > 45 || n.lon < -25)
          if ((ot.sawAlongside && clear) || (gone && ot.t > 1.5) || pulledAway) ot.clearT += dt
          else ot.clearT = 0
          if (ot.clearT > 0.8) {
            ot.phase = 'back'
            ot.t = 0
          } else if (ot.t > 30) {
            // 長引いたら、元の車線が空いていれば抜かずに戻り、相手の横に
            // 張り付いている場合は少し落として後ろへ離れてから戻る
            if (clear) {
              ot.phase = 'back'
              ot.t = 0
            } else {
              const alongside = fromCars
                .filter((n) => Math.abs(n.lon) < 15)
                .sort((a, b) => Math.abs(a.lon) - Math.abs(b.lon))[0]
              if (alongside) this.overtakeSpeedCap = Math.max(2, alongside.v - 1.5)
            }
          }
        } else {
          // back: 元の車線の前後が空くまでは右隣に留まり、空いたら戻る
          if (Math.abs(this.lanePos - ot.from) < 0.06) {
            this.overtake = null
            this.overtakeCooldown = 5
            desiredLane = baseDesired
          } else if (ot.t > 20 && this.lanePos > ot.from + 0.65) {
            // 戻れないまま長引いたら、いったん抜く段階に戻して空きを待つ
            ot.phase = 'pass'
            ot.t = 20
            ot.sawAlongside = true
            ot.clearT = 0
            desiredLane = ot.to
          } else {
            desiredLane =
              this.laneClear(near, ot.from, v) || this.lanePos < ot.from + 0.65 ? ot.from : ot.to
          }
        }
      } else if (
        this.allowOvertake &&
        this.overtakeCooldown <= 0 &&
        leg.edge.simLanes >= 2 &&
        !leg.edge.link &&
        leg.edge.kind !== 'service' &&
        leg.edge.kind !== 'residential' &&
        this.remaining > 160 &&
        legRemain > 40 &&
        Math.abs(this.lanePos - Math.round(this.lanePos)) < 0.08 &&
        baseDesired === Math.round(this.lanePos)
      ) {
        const from = Math.round(this.lanePos)
        const to = from + 1
        // 出したい速度。速度制限を無視するときは巡航+15km/hよりかなり上を基準にする
        const cruise = desiredCruiseSpeed(
          cruiseSpeed(leg.edge),
          this.options.ignoreSpeedLimit,
          v,
        )
        // 自車線で一番近い前車（自転車は左端を走るので対象にしない）
        const lead = near
          .filter(
            (n) =>
              !n.oncoming && !n.bicycle && Math.abs(n.lane - from) <= 0.45 && n.lon - n.len / 2 - 2.4 > -1,
          )
          .sort((a, b) => a.lon - b.lon)[0]
        const leadGap = lead ? lead.lon - lead.len / 2 - 2.4 : Infinity
        // 右隣の前車が同じくらい遅ければ、移っても進めないので試行しない
        const targetFront = near
          .filter((n) => !n.oncoming && Math.abs(n.lane - to) <= 0.45 && n.lon > 0)
          .sort((a, b) => a.lon - b.lon)[0]
        const targetFrontGap = targetFront ? targetFront.lon - targetFront.len / 2 - 2.4 : Infinity
        const benefit =
          !targetFront ||
          targetFrontGap > clamp(45 + v * 1.5, 65, 120) ||
          targetFront.v >= cruise - 2.2 ||
          (targetFront.v > (lead?.v ?? 0) + 3 && targetFrontGap > 35)
        // 移る先に対向車がいないこと（対面通行で右隣が対向車線になる場合は
        // simLanes の範囲外になるため to の判定で既に除かれているが、念のため見る）
        const oncomingBlock = near.some(
          (n) => n.oncoming && Math.abs(n.lane - to) <= 0.45 && n.lon > -15 && n.lon < 40,
        )
        // この先しばらく直進で、車線数が減らず、ランプに入らないこと
        let routeClear = to < leg.edge.simLanes
        {
          let d = legRemain
          for (let i = this.legIndex; routeClear && i < route.legs.length - 1 && d < 180; i++) {
            if (turnType(route.legs[i].edge, route.legs[i + 1].edge) !== 'S') routeClear = false
            else if (route.legs[i + 1].edge.simLanes <= to || route.legs[i + 1].edge.link)
              routeClear = false
            d += route.legs[i + 1].sTo - route.legs[i + 1].sFrom
          }
        }
        // 信号待ちの列を抜きに行かない（赤・黄の停止線が近い間は試行しない。
        // 前車が止まっている場合は列の尾の可能性があるので、遠くても試行しない）
        let signalClear = true
        if (!this.options.ignoreSignals) {
          let d = legRemain
          for (let i = this.legIndex; i < route.legs.length && d < 180; i++) {
            const e = route.legs[i].edge
            if (i < route.legs.length - 1 && e.kind !== 'motorway') {
              const toLine = d - (this.stopEnd[e.id] ?? 4)
              if (e.signal >= 0 && toLine > -2 && (toLine < 70 || ((lead?.v ?? 99) < 2.5 && toLine < 160))) {
                const sig = this.signalControl
                  ? this.signalControl.phase(e, simTime)
                  : signalPhase(e, simTime)
                if (sig.state !== 0) signalClear = false
              }
              if (e.stopSign && toLine > -2 && toLine < 120 && (lead?.v ?? 99) < 2.5)
                signalClear = false
            }
            d += i + 1 < route.legs.length ? route.legs[i + 1].sTo - route.legs[i + 1].sFrom : 0
          }
        }
        // 急なカーブでは試行しない（70m先までの向きの変化が約32度まで。
        // 首都高の半径140m級のカーブでも追い越し自体はできる程度に緩める）
        const dirNow = this.pointAhead(0, this.lanePos, createSample())
        const dirFar = this.pointAhead(70, this.lanePos, createSample())
        const curveClear = dirNow.dx * dirFar.dx + dirNow.dz * dirFar.dz > 0.85
        // 開始距離は速度差から決める。確認＋ウィンカー3秒＋横移動の間に
        // 詰まる分を見込むので、前車に追いついて減速する前に移り始められる
        const trigger =
          lead !== undefined &&
          lead.v < cruise - 2.2 &&
          leadGap < overtakeTriggerGap(Math.max(v, cruise), lead.v) &&
          (v > lead.v + 1 || v < cruise - 2.2 || lead.v < 0.5) &&
          (v > 3 || lead.v < 0.5)
        const gates =
          benefit &&
          !oncomingBlock &&
          routeClear &&
          signalClear &&
          curveClear &&
          this.laneClear(near, to, v)
        // 開始距離の少し手前から「追い越すつもり」で追従上限を緩める。
        // 追従上限は快適な減速度で合わせる形なので、開始距離より手前でも
        // 既に効いており、緩めないと判定前に減速が始まってしまう
        if (
          gates &&
          lead !== undefined &&
          lead.v < cruise - 2.2 &&
          leadGap <
            overtakeTriggerGap(Math.max(v, cruise), lead.v) +
              clamp((cruise - lead.v) * 4, 20, 70)
        ) {
          this.overtakeRelaxFollow = true
        }
        if (trigger && gates) {
          this.overtakeCandidateT += dt
          if (this.overtakeCandidateT > OVERTAKE_CONFIRM_SEC) {
            this.overtake = { from, to, phase: 'out', t: 0, sawAlongside: false, clearT: 0 }
            this.overtakeCandidateT = 0
            desiredLane = to
          }
        } else {
          this.overtakeCandidateT = 0
        }
      } else {
        this.overtakeCandidateT = 0
      }
    }
    // 車線変更はウィンカーを3秒出してから始める。隣の車線に車がいる間も待つ
    let indicator: -1 | 0 | 1 = 0
    if (Math.abs(desiredLane - this.lanePos) > 0.05) {
      const dir = Math.sign(desiredLane - this.lanePos)
      indicator = dir as -1 | 1
      if (this.laneWaitDir !== dir) {
        this.laneWaitDir = dir
        this.laneWaitT = 3
      }
      if (this.laneWaitT > 0) this.laneWaitT -= dt
      const rx = -fz, rz = fx // 右方向
      let blocked = false
      for (const o of obstacles) {
        if (Math.abs(o.y - st.y) > 3) continue
        const lon = (o.x - st.x) * fx + (o.z - st.z) * fz
        const lat = (o.x - st.x) * rx + (o.z - st.z) * rz
        if (lon > -9 && lon < 9 && lat * dir > 1.2 && lat * dir < 5.5) {
          blocked = true
          break
        }
      }
      // 追い越しで移る先が詰まっている間は横移動を止める（ウィンカーは保持）
      if (this.overtakeLaneBlocked) blocked = true
      if (!blocked && this.laneWaitT <= 0) {
        // 横移動は実走程度（1車線を約3.6秒）。遅いと前車の横に長くいて
        // 追従の速度上限に引っかかり、追い越しのたびに速度が落ちる
        const step = 0.28 * dt
        this.lanePos += clamp(desiredLane - this.lanePos, -step, step)
      }
    } else {
      this.laneWaitDir = 0
      this.laneWaitT = 0
    }
    // 右左折のウィンカー（曲がる3秒前から曲がり終わるまで。車線変更より優先）
    if (this.turnHoldT > 0) {
      this.turnHoldT -= dt
      indicator = this.turnHoldDir
    } else {
      let d = legRemain
      for (let i = this.legIndex; i < route.legs.length - 1 && d < 400; i++) {
        const turn = turnType(route.legs[i].edge, route.legs[i + 1].edge)
        if (turn === 'L' || turn === 'R' || turn === 'U') {
          if (d <= Math.max(15, Math.abs(v) * 3)) indicator = turn === 'L' ? -1 : 1
          break
        }
        d += route.legs[i + 1].sTo - route.legs[i + 1].sFrom
      }
    }
    this.lanePos = clamp(this.lanePos, 0, Math.max(0, leg.edge.simLanes - 1))

    // ---- 次の信号（信号優先制御の要求用に、停止線までの距離と到着予測を出す） ----
    this.nextSignal = null
    {
      let d = legRemain
      let prevGreenToLine: number | null = null
      for (let i = this.legIndex; i < route.legs.length && d < 300; i++) {
        const l = route.legs[i]
        const e = l.edge
        const isLast = i === route.legs.length - 1
        if (!isLast && e.kind !== 'motorway' && e.signal >= 0) {
          const toLine = d - (this.stopEnd[e.id] ?? 4)
          const st = this.signalControl ? this.signalControl.phase(e, simTime).state : signalPhase(e, simTime).state
          // 青信号通過後10m以内の信号は止まる対象ではないので、優先要求の対象にもしない
          if (toLine > -2 && !this.signalInGrace(toLine, prevGreenToLine)) {
            // 到着予測: 今の速度と巡航速度の間。止まっていても列が動き出す前提で見積もる
            const cruise = cruiseSpeed(e)
            const pace = clamp(Math.max(Math.abs(v), cruise * 0.6), 3, Math.max(cruise, 3))
            this.nextSignal = { edge: e, dist: toLine, eta: Math.max(0, toLine) / pace }
            break
          }
          if (st !== 2 && toLine > -12) prevGreenToLine = toLine
        }
        d += i + 1 < route.legs.length ? route.legs[i + 1].sTo - route.legs[i + 1].sFrom : 0
      }
    }

    // ---- 速度プロファイル ----
    const ignoreLimit = this.options.ignoreSpeedLimit
    let vTarget = ignoreLimit ? NO_LIMIT_SPEED : cruiseSpeed(leg.edge)
    // 制限を無視して速く走るときは、カーブ・交差点の手前で間に合うよう先読みを伸ばす
    const lookahead = ignoreLimit
      ? clamp(120 + Math.abs(v) * 14, 230, 900)
      : clamp(70 + Math.abs(v) * 7, 90, 230)
    const constrain = (dist: number, vAt: number) => {
      if (dist < -1) return
      const allow = Math.sqrt(vAt * vAt + 2 * PROFILE_DECEL * Math.max(0, dist))
      if (allow < vTarget) vTarget = allow
    }
    // 止まるべき地点（信号・一時停止・目的地・止まっている前車）までの距離。
    // 近づいたら直線的に速度を落として、停止線をクリープで越えないようにする
    let stopDist = Infinity
    // 速度の上限は最後に stopSpeedLimit（止まり際をなめらかにする式）でまとめてかける
    const constrainStop = (dist: number) => {
      if (dist >= -1) stopDist = Math.min(stopDist, Math.max(0, dist))
    }
    // 目的地で止まる
    constrainStop(this.remaining - 1)
    // レッグごとの制限速度・信号・一時停止・右左折
    {
      let d = legRemain
      let prevGreenToLine: number | null = null
      for (let i = this.legIndex; i < route.legs.length; i++) {
        const l = route.legs[i]
        const e = l.edge
        // レッグの始点が先読み範囲の外なら、それより先は見ない
        // （長いレッグの先の制限速度低下を見落とさないよう、終点ではなく始点で判定する）
        if (d - (l.sTo - l.sFrom) > lookahead) break
        if (i > this.legIndex && !ignoreLimit) constrain(d - (l.sTo - l.sFrom), cruiseSpeed(e))
        const isLast = i === route.legs.length - 1
        if (!isLast && e.kind !== 'motorway') {
          const toLine = d - (this.stopEnd[e.id] ?? 4)
          // 信号を無視するときは信号で止まらない。一時停止は信号と別に維持する。
          // 青信号通過後10m以内の信号でも止まらない（交差点内で信号待ちにならないため）
          if (e.signal >= 0 && !this.options.ignoreSignals && toLine > -2 && !this.signalInGrace(toLine, prevGreenToLine)) {
            const sig = this.signalControl ? this.signalControl.phase(e, simTime) : signalPhase(e, simTime)
            if (sig.state === 2) {
              constrainStop(toLine)
            } else if (sig.state === 1) {
              // 黄: 交差点を渡りきる前に赤になり、かつ止まれる距離があるなら止まる
              const clearTime = (toLine + (this.stopEnd[e.id] ?? 4) + 8) / Math.max(v, 3)
              if (clearTime > sig.remain + 0.3 && toLine > (v * v) / (2 * 4.2)) constrainStop(toLine)
            } else {
              // 青でも、着く頃には黄が終わっているなら手前で止まる準備をする
              const arriveTime = toLine / Math.max(v, 3)
              if (arriveTime > sig.remain + SIGNAL_YELLOW - 0.8 && toLine > (v * v) / (2 * 3)) constrainStop(toLine)
            }
          } else if (e.stopSign && !this.stoppedLegs.has(i) && toLine > -2) {
            constrainStop(toLine)
            if (toLine < 8 && Math.abs(v) < 0.35) this.stoppedLegs.add(i)
          }
          if (e.signal >= 0 && toLine > -12) {
            const st = this.signalControl ? this.signalControl.phase(e, simTime).state : signalPhase(e, simTime).state
            if (st !== 2) prevGreenToLine = toLine
          }
        }
        if (!isLast) {
          const turn = turnType(e, route.legs[i + 1].edge)
          if (turn === 'L') constrain(d - 2, 4.5)
          else if (turn === 'R') constrain(d - 2, 4.0)
          else if (turn === 'U') constrain(d - 2, 2.5)
          // 右折は対向車が来ている間、交差点の手前で待つ
          if (turn === 'R' && i === this.legIndex && d < 32 && d > 1) {
            for (const o of obstacles) {
              if (Math.abs(o.y - st.y) > 3 || o.v < 1) continue
              const lon = (o.x - st.x) * fx + (o.z - st.z) * fz
              const lat = (o.x - st.x) * -fz + (o.z - st.z) * fx
              const oncoming = o.dx * fx + o.dz * fz < -0.5
              if (oncoming && lon > 2 && lon < 48 && lat > 1.2 && lat < 9) {
                constrainStop(Math.max(0, d - 4))
                break
              }
            }
          }
        }
        d += i + 1 < route.legs.length ? route.legs[i + 1].sTo - route.legs[i + 1].sFrom : 0
      }
    }
    // 一時停止を済ませた直後は、交差点を抜けるまでゆっくり
    if (leg.edge.stopSign && this.stoppedLegs.has(this.legIndex) && legRemain > 0) {
      vTarget = Math.min(vTarget, 5)
    }
    // カーブ（少し先までの向きの変化から）。曲率は速度に応じた窓で平滑化する。
    // 10m刻みの変化そのままだと、折れ線の頂点で向きが一気に変わる分だけ
    // 曲率が何倍にも跳ねて、滑らかなカーブでも落としすぎていた（autopilotPlan.ts）
    {
      const step = 10
      const windowSteps = Math.max(3, Math.round(curveWindowM(v) / step))
      const latAccel = latAccelLimit(leg.edge.kind === 'motorway', ignoreLimit)
      const count = Math.min(PREVIEW_MAX, Math.floor((lookahead + windowSteps * step) / step) + 1)
      this.previewPath(count, step)
      const dirX = this.pathDx
      const dirZ = this.pathDz
      for (let i = 0; i + windowSteps < count; i++) {
        const j = i + windowSteps
        const cross = dirX[i] * dirZ[j] - dirZ[i] * dirX[j]
        const dot = dirX[i] * dirX[j] + dirZ[i] * dirZ[j]
        const kappa = smoothedCurvature(Math.atan2(cross, dot), windowSteps * step)
        if (kappa > 0.002) {
          // 窓の前寄り（1/4の位置）に速度の上限を置く。窓の中心に置くと
          // カーブに入ってから落とす形になり、手前寄りすぎると早すぎるため
          constrain(i * step + windowSteps * step * 0.25, curveSpeedLimit(kappa, latAccel))
        }
      }
    }
    // 前車・他車両（経路の廊下の中にいる車に追従・停止する）
    {
      // 速く走るときは前車を遠くから見て、車間を保てるよう手前から落とす
      const corridor = clamp(70 + Math.abs(v) * 3, 90, ignoreLimit ? 260 : 160)
      const count = Math.min(PREVIEW_MAX, Math.floor(corridor / 5) + 1)
      this.previewPath(count, 5)
      const { pathX, pathZ, pathDx, pathDz } = this
      for (const o of obstacles) {
        if (Math.abs(o.y - st.y) > 3) continue
        const ox = o.x - st.x, oz = o.z - st.z
        if (ox * ox + oz * oz > (corridor + 12) * (corridor + 12)) continue
        let best = -1
        let bestD2 = 2.1 * 2.1 + 2.5 * 2.5
        for (let i = 0; i < count; i++) {
          const ex = o.x - pathX[i], ez = o.z - pathZ[i]
          const d2 = ex * ex + ez * ez
          if (d2 < bestD2) {
            bestD2 = d2
            best = i
          }
        }
        if (best < 0) continue
        const bx = pathDx[best], bz = pathDz[best]
        const lon = (o.x - pathX[best]) * bx + (o.z - pathZ[best]) * bz
        const lat = (o.x - pathX[best]) * -bz + (o.z - pathZ[best]) * bx
        if (Math.abs(lat) > 2.0) continue
        // 左端を走る自転車は、横に1m以上離れていれば追従せず右を追い越す
        // （狭い道で自転車が車線の真ん中寄りにいる場合は従来どおり追従する）
        if (o.type !== undefined && isBicycleType(o.type) && Math.abs(lat) > 1.0) continue
        const gap = best * 5 + lon - o.len / 2 - 2.4
        if (gap < -3) continue
        const vObs = Math.max(0, (o.dx * bx + o.dz * bz) * o.v)
        // 追い越しを決めて移る途中は、元の車線側（lat が右隣側でない）の
        // 前車への追従上限を緩める。車間が緊急水準まで詰まったら戻す
        // （移る先の前車は lat が右側になるので従来どおり上限が掛かる）
        const relax =
          this.overtakeRelaxFollow &&
          lat <= 0.8 &&
          gap > Math.max(7, followGapTarget(vObs) * 0.55) &&
          // 止まっている車へは緩めない（移り切る前に追従上限で落としておく。
          // 開始距離が遠い分、緩めると直前で急ブレーキになるため）
          (vObs >= 3 || gap > 50)
        if (!relax) {
          // 1秒車間（前車の速度×1秒、停車時は5m）を目標に追従する。
          // 詰まっているときは前車より遅い目標速度になって車間を開け直し、
          // 止まっている車の手前では5m空けて止まる（followGap.ts）
          // 止まっている・止まりかけの車には、止まり際をなめらかにする式へ移る
          // （目標車間の1.2m手前で止まる計算になるので、その分を足す）
          if (vObs < 0.5) stopDist = Math.min(stopDist, Math.max(0, gap - followGapTarget(vObs)) + 1.2)
          else vTarget = Math.min(vTarget, followSpeedLimit(gap, vObs, PROFILE_DECEL))
        }
        if (gap < 2 && v > vObs + 1) vTarget = Math.min(vTarget, vObs)
      }
    }
    if (stopDist < Infinity) vTarget = Math.min(vTarget, stopSpeedLimit(stopDist - 1.2, PROFILE_DECEL))
    if (stopDist < 1.6) vTarget = 0
    // 追い越しが長引いて相手の横から離れるときの速度上限
    if (this.overtakeSpeedCap < vTarget) vTarget = this.overtakeSpeedCap
    vTarget = Math.max(0, vTarget)

    // 進めない状態が続いたら解除する（信号・前車で止まっている間は除く）
    if (Math.abs(v) < 0.4 && vTarget > 2.5 && this.remaining > 5) this.stallTime += dt
    else this.stallTime = 0
    if (this.stallTime > 15) {
      this.active = false
      return {
        input: idle, status: 'failed',
        reason: '進めなくなったため、手動運転に戻ります（案内は続けます）',
        remaining: this.remaining, targetSpeed: 0,
      }
    }

    // ---- ハンドル（純追跡） ----
    // 高速域では先読みを伸ばす（30m固定だと時速130km/hで0.8秒分しかなく、
    // カーブで切り込みが遅れて速度を落とす要因になる）
    const ld = clamp(5 + Math.abs(v) * 0.85, 6, 42)
    const target = this.pointAhead(Math.min(ld, Math.max(3, this.remaining)), this.lanePos, createSample())
    const tx = target.x - st.x
    const tz = target.z - st.z
    const tLen = Math.hypot(tx, tz) || 1
    const alpha = Math.atan2(fz * (tx / tLen) - fx * (tz / tLen), fx * (tx / tLen) + fz * (tz / tLen))
    let steer: number
    if (Math.abs(v) > 1.5) {
      const yawRate = (2 * v * Math.sin(alpha)) / ld
      const steerAngle = Math.atan((yawRate * wheelbase) / Math.max(Math.abs(v), 1))
      const maxSteer = 0.6 / (1 + Math.abs(v) / 14)
      steer = clamp(-steerAngle / maxSteer, -1, 1)
    } else {
      steer = clamp(-alpha * 1.2, -1, 1)
    }

    // ---- アクセル・ブレーキ ----
    // 状態つき制御（目標速度の平滑化・ヒステリシス・変化率制限）で、
    // ブレーキランプの小刻みな点滅と停車中の後退を抑える（pedalControl.ts）
    const { throttle, brake } = this.pedal.update(dt, v, vTarget)

    return {
      input: { steer, throttle, brake, handbrake: false, horn: false, flash: false, indicator, analog: true, noReverse: true },
      status: 'driving',
      reason: '',
      remaining: this.remaining,
      targetSpeed: vTarget,
    }
  }
}
