/**
 * 信号優先制御（自動運転車が近づいたら、サーバー側で位相をずらして青にする）。
 *
 * 通常の信号は network.ts の signalState が時刻から計算する固定周期だが、
 * 優先制御中の交差点だけは、サーバーが決めた「現示スケジュール」
 * （区間ごとの両方向の色）と、終了後に通常周期へ戻るときの位相のずれ
 * （shift）で上書きする。サーバーは SignalPriority でロックと遷移を管理し、
 * 変化した交差点の分だけ SignalUpdate を全クライアントへ配る。
 * クライアントは SignalControl にそれを写し、信号機の表示・自動運転の
 * 停止判断・違反判定はすべてこの実効色を見る。MOB（TrafficSim）も
 * サーバー側の同じ SignalControl を見るので、色の食い違いは起きない。
 *
 * 遷移の約束:
 * - 交差側は最低青時間（MIN_GREEN）を守り、黄 4 秒（東京都の基本）→ 全赤 1.5 秒を経て赤になる。
 *   突然赤にはしない。優先側も黄・全赤を経てから青になる。
 * - 歩行者用信号は車が赤の間に青になり、車が青になる 6.5 秒前から
 *   青点滅 5 秒（0.5秒で点灯・消灯を切り替え、1秒で1チカ）→ 赤 1.5 秒（クリアランス）を経る。優先制御で現示を
 *   短縮するときも、この点滅＋クリアランスが確保できる時刻まで
 *   優先側の青開始を遅らせる。復帰時も同様に、交差側の青開始まで
 *   黄 4 秒＋全赤 2.5 秒＝6.5 秒を確保する。
 * - ロックは交差点ごとに1人だけ（先着）。後から来た自動運転車は通常どおり
 *   赤で待つ。ロックには最大保持時間と、要求の更新が途絶えたときの
 *   解放があり、永久に固定されない。通過判定の直後に青が終わって交差側が
 *   動き出す競合を防ぐため、通過後も4秒間は優先側の青とロックを保持し
 *   （後着も取得できない）、その後に復帰遷移へ進む。保持は最大保持時間と
 *   優先青の上限を超えて延ばさない。通過後は交差側が青から始まるよう
 *   位相をずらして通常周期に復帰し、そのまま新しい位相で継続する。
 */
import {
  SIGNAL_CHANGE_TIME,
  SIGNAL_CYCLE,
  SIGNAL_GREEN,
  SIGNAL_YELLOW,
  signalPhaseShifted,
  signalStartOf,
  type Edge,
  type RoadNetwork,
} from './network.ts'

/** 信号の色（0 = 青、1 = 黄、2 = 赤） */
export type SignalColor = 0 | 1 | 2

/**
 * 青信号（止まれずに入った黄信号も含む）を通過したあと、信号を無視してよい距離（m）。
 * 中央分離帯のある道路の右折では、交差点に入った先にもう1つ信号のある短い区間があり、
 * そちらが赤だと交差点の中で信号待ちになってしまう。そういう内側の信号は network.ts の
 * markInnerSignals が道路網を作るときに外すが、信号のない道が途中につながっている交差点などでは
 * 外せずに残る。一度青で入った交差点は抜け切るのが正しいので、通過地点からこの距離以内にある信号の停止線は、MOB・自動運転とも
 * 止まる対象にせず、プレイヤーの信号無視の判定からも外す（距離で数えるので、
 * 対向車待ちで交差点内に止まっている間も猶予は消えない）
 */
export const SIGNAL_PASS_GRACE_M = 20

/** 交差側の最低青時間（秒）。これより短く青を切らない */
export const SIGNAL_MIN_GREEN = 8
/** 黄の時間（秒。通常周期と同じ） */
export const SIGNAL_YELLOW_TIME = SIGNAL_YELLOW
/** 優先側へ切り替えるときの全赤（秒） */
export const SIGNAL_ALL_RED = 1.5
/** 歩行者青の点滅時間（秒） */
export const PED_BLINK_TIME = 5
/** 歩行者青点滅の切り替え間隔（秒。点灯0.5秒・消灯0.5秒で1秒に1チカ） */
export const PED_BLINK_INTERVAL = 0.5
/** 歩行者赤になってから車が青になるまでのクリアランス（秒） */
export const PED_CLEAR_TIME = 1.5
/** 歩行者の点滅開始から車の青までの合計（秒） */
export const PED_LEAD_TIME = PED_BLINK_TIME + PED_CLEAR_TIME
/** 優先青の最大延長を含む、ロックの最大保持時間（秒） */
export const SIGNAL_LOCK_MAX = 50
/** 優先青そのものの上限（秒）。交差側が永久に待たされないため */
export const SIGNAL_PRIORITY_GREEN_MAX = 40
/** 通過後、優先側の青とロックを保持する時間（秒）。通過直後の競合防止 */
export const SIGNAL_PASS_HOLD = 4
/** 要求の更新がこの秒数途絶えたらロックを解放する（解除・切断・経路変更の検出） */
export const SIGNAL_LOCK_HEARTBEAT = 4
/**
 * 渋滞方向優先（感応制御）の青延長の上限（秒）。
 * 幹線優先の基本配分（network.ts の assignSignalTiming）に加えて、青の終わり際に
 * その向きの待ち行列が交差側より明らかに長いときだけ、交差側の青から借りて
 * ここまで延ばす。周期（64秒）と連動制御のオフセットは変えないので、
 * 青の波は崩れない。借りた分だけ交差側の青が短くなるが、下限は守る
 */
export const SIGNAL_ADAPTIVE_MAX_EXTEND = 12
/** 渋滞方向優先で交差側に残す最低青時間（秒） */
export const SIGNAL_ADAPTIVE_MIN_CROSS_GREEN = 10
/** 渋滞方向優先の判定を行う、青の残り時間の範囲（秒） */
export const SIGNAL_ADAPTIVE_DECIDE_REMAIN: [number, number] = [3, 10]

/** 感応制御の判定の予約表: 区切りの長さ（秒）と数。全体で128秒＝周期64秒の2倍を覆う */
const DECIDE_SLOT_SEC = 0.25
const DECIDE_SLOTS = 512

/** 現示スケジュールの1区間。c[現示] = その現示の色 */
export interface SignalSegment {
  t0: number
  t1: number
  c: [SignalColor, SignalColor]
}

/** 交差点1つ分の実効信号の更新（サーバー → 全クライアント。変化した分だけ送る） */
export interface SignalUpdate {
  /** 交差点グループID（Edge.signalGroup） */
  g: number
  /** 通常周期へ戻るときの位相のずれ（秒） */
  shift: number
  /** これからの現示スケジュール（空なら通常周期のみ） */
  segs: SignalSegment[]
}

/**
 * 実効信号の写し。サーバー側では SignalPriority が書き込み、
 * クライアント側では受信した SignalUpdate を apply する。
 */
export class SignalControl {
  private shifts = new Map<number, number>()
  private segs = new Map<number, SignalSegment[]>()

  apply(u: SignalUpdate): void {
    if (u.shift === 0) this.shifts.delete(u.g)
    else this.shifts.set(u.g, u.shift)
    if (u.segs.length === 0) this.segs.delete(u.g)
    else this.segs.set(u.g, u.segs.map((s) => ({ t0: s.t0, t1: s.t1, c: [s.c[0], s.c[1]] })))
  }

  /** 今の状態を更新として取り出す（途中参加したクライアントへの初期配信用） */
  snapshot(now: number): SignalUpdate[] {
    const out: SignalUpdate[] = []
    const groups = new Set([...this.shifts.keys(), ...this.segs.keys()])
    for (const g of groups) {
      const segs = (this.segs.get(g) ?? []).filter((s) => s.t1 > now)
      const shift = this.shifts.get(g) ?? 0
      if (shift !== 0 || segs.length) out.push({ g, shift, segs })
    }
    return out
  }

  shiftOf(group: number): number {
    return this.shifts.get(group) ?? 0
  }

  segmentsOf(group: number): SignalSegment[] {
    return this.segs.get(group) ?? []
  }

  /**
   * エッジ終点の実効信号。remain は「今の色があと何秒続くか」ではなく、
   * 赤のときは青になるまでの秒数（歩行者点滅の判定に使う）、
   * 青・黄のときはその色の残り秒数。
   */
  phase(edge: Edge, time: number): { state: SignalColor; remain: number } {
    if (edge.signal < 0) return { state: 0, remain: Infinity }
    const p = edge.signal as 0 | 1
    const segs = edge.signalGroup >= 0 ? this.segs.get(edge.signalGroup) : undefined
    if (segs && segs.length) {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i]
        if (time < s.t0) break
        if (time >= s.t1) continue
        const state = s.c[p]
        if (state !== 2) {
          // 同じ色の区間が続く分まで残りに含める
          let end = s.t1
          for (let j = i + 1; j < segs.length && segs[j].t0 <= end + 1e-6 && segs[j].c[p] === state; j++) {
            end = segs[j].t1
          }
          return { state, remain: Math.max(0, end - time) }
        }
        // 赤: 次に青になる時刻を探す（区間の先は通常周期）
        for (let j = i; j < segs.length; j++) {
          if (segs[j].c[p] === 0) return { state, remain: Math.max(0, segs[j].t0 - time) }
        }
        const after = segs[segs.length - 1].t1
        const normal = signalPhaseShifted(edge, after, this.shiftOf(edge.signalGroup))
        // 復帰遷移（黄→全赤で終わる区間）の先は、位相を合わせた通常周期で
        // この向きの青がそのまま始まる。その場合は下限を足さず正確な残りを返す
        // （足すと歩行者点滅が始まらない）
        const last = segs[segs.length - 1]
        if (last.c[0] === 2 && last.c[1] === 2 && normal.state === 0) {
          return { state, remain: Math.max(0, after - time) }
        }
        const toGreen = normal.state === 0 ? 0 : normal.state === 1 ? normal.remain + SIGNAL_CYCLE - edge.signalGreen - SIGNAL_YELLOW : normal.remain
        // 優先青の区間が終わっても、復帰遷移（黄＋全赤＝歩行者点滅込みで6.5秒）を
        // 挟むまでは青にならない。歩行者点滅が早く始まって延長で戻らないよう、
        // 青までの見積もりはその分を下限にする
        return { state, remain: Math.max(0, after - time + toGreen, after + PED_LEAD_TIME - time) }
      }
      // 区間が未来にある場合は、その開始で色が変わる分だけ残りを切り詰める
      const next = segs.find((s) => s.t0 > time)
      const normal = signalPhaseShifted(edge, time, this.shiftOf(edge.signalGroup))
      if (next && normal.state !== 2) {
        return { state: normal.state, remain: Math.min(normal.remain, next.t0 - time) }
      }
      if (next && normal.state === 2) {
        // 通常周期の青と、スケジュールの青の早い方
        let best = time + normal.remain
        for (const s of segs) if (s.c[p] === 0) best = Math.min(best, s.t0)
        return { state: 2, remain: Math.max(0, best - time) }
      }
      return normal
    }
    return signalPhaseShifted(edge, time, this.shiftOf(edge.signalGroup))
  }

  state(edge: Edge, time: number): SignalColor {
    if (edge.signal < 0) return 0
    const group = edge.signalGroup
    if (group >= 0 && this.segs.size > 0 && this.segs.has(group)) return this.phase(edge, time).state
    // 上書きのない交差点（大半）は、残り時間のオブジェクトを作らずに色だけ計算する。
    // MOB が毎tick何千回も呼ぶため（結果は signalPhaseShifted と同じ）
    const shift = this.shifts.size > 0 ? (this.shifts.get(group) ?? 0) : 0
    const t = (((time + edge.signalOffset + shift) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
    const local = (((t - signalStartOf(edge)) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
    const green = edge.signalGreen > 0 ? edge.signalGreen : SIGNAL_GREEN
    return local < green ? 0 : local < green + SIGNAL_YELLOW ? 1 : 2
  }

  /**
   * 歩行者用信号の表示。車が赤の間が歩行者青で、車が青になる
   * PED_LEAD_TIME 秒前から青点滅（0.5秒で切り替え、1秒で1チカ）→ 赤になる。
   * 戻り値: 'walk'（青）/ 'blink'（青点滅中、消えている瞬間は 'off'）/ 'stop'（赤）
   */
  pedState(edge: Edge, time: number): 'walk' | 'blink' | 'off' | 'stop' {
    const ph = this.phase(edge, time)
    if (ph.state !== 2) return 'stop'
    if (ph.remain > PED_LEAD_TIME) return 'walk'
    if (ph.remain > PED_CLEAR_TIME) {
      // 点滅開始からの経過で切り替える（開始直後は点灯、0.5秒ごとに点灯・消灯）
      const elapsed = PED_LEAD_TIME - ph.remain
      return Math.floor(elapsed / PED_BLINK_INTERVAL) % 2 === 0 ? 'blink' : 'off'
    }
    return 'stop'
  }

  /** 過ぎた区間を捨てる（メモリが増え続けないように） */
  prune(now: number): void {
    for (const [g, segs] of this.segs) {
      const kept = segs.filter((s) => s.t1 > now)
      if (kept.length === 0) this.segs.delete(g)
      else if (kept.length !== segs.length) this.segs.set(g, kept)
    }
  }
}

interface Lock {
  group: number
  owner: number
  edgeId: number
  /** 優先する現示（0 / 1） */
  phase: 0 | 1
  grantedAt: number
  lastRefresh: number
  /** 優先青が始まる時刻（既に青なら grantedAt 以前） */
  greenAt: number
  /** 優先青の終了予定（スケジュールの最終区間の終わり） */
  greenEnd: number
  /** 復帰遷移に入ったか（入ったらロックは遷移完了まで保持し、新規要求は待たせる） */
  returning: boolean
  returnEnd: number
  /** 通過後の保持が終わる時刻（0 = 保持中ではない） */
  holdUntil: number
}

/** 優先要求（クライアント → サーバー）。dist は停止線までの距離（m）、eta は到着予測（秒） */
export interface SignalPriorityRequest {
  edge: number
  dist: number
  eta: number
}

/**
 * 渋滞方向優先の需要（交差点グループごと）。
 * [向き0の待ち行列（台）, 向き1の待ち行列, 向き0の出口詰まり（0/1）, 向き1の出口詰まり]。
 * 出口詰まりが立っている向きは、下流に受け入れ余地がないので青を延長しない
 * （延長しても車が交差点内に残り、交差側を塞ぐだけになるため）。
 * 後ろ2要素は省略可（省略時は出口詰まりなしとして扱う）
 */
export type SignalQueueDemand =
  | readonly [number, number]
  | readonly [number, number, number, number]

/**
 * サーバー側の優先制御。ロックの取得・遷移スケジュールの生成・解放を管理し、
 * 変化のたびに SignalUpdate を返す（呼び出し側が全クライアントへ配る）。
 */
export class SignalPriority {
  readonly control = new SignalControl()
  private locks = new Map<number, Lock>()
  /** プレイヤーごとの保持中グループ */
  private byOwner = new Map<number, number>()
  /** タイムアウト解放後の再取得禁止（キー: owner:group → 解禁時刻） */
  private cooldown = new Map<string, number>()
  /** 交差点グループ → 向きごとの代表進入エッジ（車線数が一番多いもの） */
  private groupReps = new Map<number, [Edge | null, Edge | null]>()
  /** 渋滞方向優先の判定済み（グループ → 判定した青の終了時刻） */
  private adaptiveDecided = new Map<number, number>()
  /** 渋滞方向優先の実績（検証・計測用） */
  readonly adaptiveStats = { extensions: 0, extendedSec: 0, skippedExitBlocked: 0 }
  /**
   * 渋滞方向優先の需要の供給元（サーバー／オフラインWorkerが入れる）。
   * グループID → [向き0の待ち行列（台）, 向き1の待ち行列, 向き0の出口詰まり（0/1）,
   * 向き1の出口詰まり]。TrafficSim.signalQueueDemand を渡す。
   * 出口詰まりを省略した2要素の形も受け付ける（その場合は下流を見ずに従来どおり判定する）
   */
  demandProvider: (() => Map<number, SignalQueueDemand>) | null = null

  private net: RoadNetwork

  constructor(net: RoadNetwork) {
    this.net = net
    for (const e of net.allEdges) {
      if (e.signal < 0 || e.signalGroup < 0) continue
      let reps = this.groupReps.get(e.signalGroup)
      if (!reps) this.groupReps.set(e.signalGroup, (reps = [null, null]))
      const p = e.signal as 0 | 1
      if (!reps[p] || e.simLanes > reps[p]!.simLanes) reps[p] = e
    }
  }

  /**
   * 交差点ごとの代表エッジ参照を、現在の net.allEdges へ差し替える。
   * RoadNetwork.compactForSimulation()（サーバー／オフラインWorkerのCSR詰め替え）の後に呼ぶ。
   * 詰め替え前の旧 Edge（と折れ線プールのチャンク）を生かし続けないためで、
   * 代表の選び方は同じなので制御の挙動は変わらない
   */
  refreshEdgeRefs(): void {
    for (const reps of this.groupReps.values()) {
      if (reps[0]) reps[0] = this.net.allEdgeById(reps[0].id)!
      if (reps[1]) reps[1] = this.net.allEdgeById(reps[1].id)!
    }
  }

  /** ロック中の交差点数（検証・監視用） */
  get lockCount(): number {
    return this.locks.size
  }

  lockOf(group: number): { owner: number; phase: 0 | 1; returning: boolean } | null {
    const l = this.locks.get(group)
    return l ? { owner: l.owner, phase: l.phase, returning: l.returning } : null
  }

  private updateFor(group: number): SignalUpdate {
    return {
      g: group,
      shift: this.control.shiftOf(group),
      segs: this.control.segmentsOf(group).map((s) => ({ t0: s.t0, t1: s.t1, c: [s.c[0], s.c[1]] as [SignalColor, SignalColor] })),
    }
  }

  /**
   * 優先要求を受ける。既に自分が保持していれば更新（ハートビート＋延長判定）、
   * 他人が保持していれば何もしない（後着は通常どおり待つ）。
   * 妥当性（位置・自動運転中か）の検証は呼び出し側（サーバー）で行う前提だが、
   * エッジが信号付きで距離・ETA が現実的な範囲かはここでも確認する。
   */
  request(owner: number, req: SignalPriorityRequest, now: number): SignalUpdate[] {
    const edge = this.net.allEdgeById(req.edge)
    if (!edge || edge.signal < 0 || edge.signalGroup < 0) return []
    if (!Number.isFinite(req.dist) || !Number.isFinite(req.eta)) return []
    if (req.dist < -30 || req.dist > 220 || req.eta < 0 || req.eta > 60) return []
    const group = edge.signalGroup
    const updates: SignalUpdate[] = []
    let held = this.locks.get(group)
    if (held && held.holdUntil > 0 && now >= held.holdUntil && !held.returning) {
      for (const u of this.releaseGroup(group, now, 'passed')) updates.push(u)
      held = this.locks.get(group)
    }
    if (held?.returning && now >= held.returnEnd) {
      this.locks.delete(group)
      if (this.byOwner.get(held.owner) === group) this.byOwner.delete(held.owner)
      held = undefined
    }
    if (held) {
      if (held.owner !== owner || held.returning || held.holdUntil > 0) return updates
      held.lastRefresh = now
      held.edgeId = edge.id
      return [...updates, ...this.maybeExtend(held, req, now)]
    }
    if ((this.cooldown.get(`${owner}:${group}`) ?? 0) > now) return updates
    if (this.control.segmentsOf(group).length) {
      // 渋滞方向優先の上書き中。自動運転の優先制御を優先し、上書きを消してから遷移を作る
      this.control.apply({ g: group, shift: this.control.shiftOf(group), segs: [] })
    }
    // 別の交差点を保持したまま次の交差点へ来た場合は、前のロックを解放してから取る。
    // 前の交差点が通過後の保持中なら、その保持はそのまま残して所有者対応だけ外す
    const prevGroup = this.byOwner.get(owner)
    if (prevGroup !== undefined && prevGroup !== group) {
      const prev = this.locks.get(prevGroup)
      if (prev && prev.holdUntil > now && !prev.returning) this.byOwner.delete(owner)
      else for (const u of this.releaseGroup(prevGroup, now, 'passed')) updates.push(u)
    }
    updates.push(this.grant(owner, edge, req, now))
    return updates
  }

  /**
   * 通過・解除・切断などによる解放。保持していなければ何もしない。
   * 優先側が青の状態での通過（passed）では、競合防止のため
   * SIGNAL_PASS_HOLD 秒間は青とロックを保持してから復帰遷移へ進む。
   * 保持はロック最大保持時間と優先青の上限を超えない。
   */
  release(owner: number, now: number, reason: 'passed' | 'cancel' = 'passed'): SignalUpdate[] {
    const group = this.byOwner.get(owner)
    if (group === undefined) return []
    const lock = this.locks.get(group)
    if (!lock || lock.returning) return []
    if (lock.holdUntil > 0) return [] // 通過後の保持中。解放は保持終了時の tick で行う
    if (reason === 'passed') {
      const edge = this.net.allEdgeById(lock.edgeId)!
      const cur = this.control.phase(edge, now)
      if (cur.state === 0) {
        const cap = Math.min(lock.grantedAt + SIGNAL_LOCK_MAX, lock.greenAt + SIGNAL_PRIORITY_GREEN_MAX)
        const holdUntil = Math.min(now + SIGNAL_PASS_HOLD, cap)
        if (holdUntil > now) {
          lock.holdUntil = holdUntil
          lock.lastRefresh = now
          lock.greenEnd = holdUntil
          const segs = this.control.segmentsOf(group).map((sg) => ({ ...sg, c: [sg.c[0], sg.c[1]] as [SignalColor, SignalColor] }))
          const last = segs[segs.length - 1]
          if (last && last.c[lock.phase] === 0) {
            last.t1 = holdUntil
            this.control.apply({ g: group, shift: this.control.shiftOf(group), segs })
          }
          return [this.updateFor(group)]
        }
      }
    }
    return this.releaseGroup(group, now, reason)
  }

  /** 判定の予約（区切り DECIDE_SLOT_SEC 秒ごと。中身は交差点の番号×2＋現示） */
  private decideSlots: number[][] = []
  /** 交差点×現示ごとの次の判定時刻。予約の中身と合わないものは古い予約として捨てる */
  private decideAt = new Float64Array(0)
  private decideGroups: number[] = []
  private decideLast = NaN

  /**
   * 青の残りが判定の範囲（SIGNAL_ADAPTIVE_DECIDE_REMAIN）に入った交差点だけを渡す。
   *
   * 以前は毎tick全交差点（一都三県で約3万）の両方向の位相を計算して探しており、
   * それだけで約24ms/tickかかっていた。青が終わる時刻は計算で分かるので、
   * 「次に範囲へ入る時刻」を1周期より長い輪（予約表）に入れておき、時刻が来た交差点だけを見る。
   * 自動運転の優先制御で位相がずれた・上書き中の交差点は、1秒後に見直して予約し直す
   */
  private dueForDecision(
    now: number,
    hit: (group: number, phase: 0 | 1, remain: number, rep: Edge, cross: Edge) => void,
  ): void {
    const [decideMin, decideMax] = SIGNAL_ADAPTIVE_DECIDE_REMAIN
    const book = (code: number, at: number) => {
      this.decideAt[code] = at
      this.decideSlots[Math.floor(at / DECIDE_SLOT_SEC) % DECIDE_SLOTS].push(code)
    }
    const check = (code: number) => {
      const group = this.decideGroups[code >> 1]
      const p = (code & 1) as 0 | 1
      const reps = this.groupReps.get(group)!
      const rep = reps[p]
      const cross = reps[1 - p]
      if (!rep || !cross) return // 片方向しかない交差点は判定しない（予約もしない）
      if (this.locks.has(group) || this.control.segmentsOf(group).length) {
        book(code, now + 1)
        return
      }
      const ph = signalPhaseShifted(rep, now, this.control.shiftOf(group))
      if (!Number.isFinite(ph.remain)) {
        // 信号が外された交差点（タイルの追加・破棄で割り当てが変わったなど）。1周期ごとに見直すだけにする
        book(code, now + SIGNAL_CYCLE)
        return
      }
      const green = rep.signalGreen > 0 ? rep.signalGreen : SIGNAL_GREEN
      if (ph.state === 0 && ph.remain >= decideMin && ph.remain <= decideMax) {
        hit(group, p, ph.remain, rep, cross)
        book(code, now + ph.remain + SIGNAL_CYCLE - Math.min(decideMax, green))
        return
      }
      // 次の青の始まりまで＋青に入ってから範囲に入るまで
      const enter = Math.max(0, green - decideMax)
      const wait =
        ph.state === 0 && ph.remain > decideMax
          ? ph.remain - decideMax
          : (ph.state === 0 ? ph.remain + SIGNAL_CYCLE - green : ph.state === 1 ? ph.remain + SIGNAL_CYCLE - green - SIGNAL_YELLOW : ph.remain) + enter
      book(code, now + Math.max(0.05, wait))
    }
    if (!(now >= this.decideLast) || now - this.decideLast > 5) {
      // 初回・時刻が飛んだとき（無人明けなど）は全交差点を予約し直す
      this.decideGroups = [...this.groupReps.keys()]
      this.decideAt = new Float64Array(this.decideGroups.length * 2)
      this.decideSlots = Array.from({ length: DECIDE_SLOTS }, () => [])
      this.decideLast = now
      for (let code = 0; code < this.decideAt.length; code++) check(code)
      return
    }
    const to = Math.floor(now / DECIDE_SLOT_SEC)
    for (let k = Math.floor(this.decideLast / DECIDE_SLOT_SEC); k <= to; k++) {
      const slot = this.decideSlots[k % DECIDE_SLOTS]
      if (slot.length === 0) continue
      this.decideSlots[k % DECIDE_SLOTS] = []
      for (const code of slot) {
        const at = this.decideAt[code]
        if (Math.floor(at / DECIDE_SLOT_SEC) !== k) continue // 予約し直し済み
        if (at > now) this.decideSlots[k % DECIDE_SLOTS].push(code) // 同じ区切りの少し先
        else check(code)
      }
    }
    this.decideLast = now
  }

  /**
   * 渋滞方向優先（感応制御）: 青の終わり際に、その向きの待ち行列が交差側より
   * 明らかに長ければ、交差側の青から借りて上限まで青を延ばす。
   * ただし下流出口が詰まっている向きは延長しない。出口が詰まって列が伸びる方向ほど
   * 待ち行列は長く見えるため、下流を見ないと詰まった方向へさらに送り込んで
   * 交差点内の滞留と循環待ちを育ててしまう。
   * 周期と連動オフセットは変えない（借りた分だけ交差側の青が短くなり、
   * その次の周期は通常どおり）。自動運転の優先ロック中・既に上書き中の
   * 交差点は触らない。判定は1周期に1回だけ
   */
  private adaptive(now: number): SignalUpdate[] {
    if (!this.demandProvider) return []
    interface Cand { group: number; phase: 0 | 1; greenEnd: number; remain: number; rep: Edge; cross: Edge }
    const cands: Cand[] = []
    this.dueForDecision(now, (group, phase, remain, rep, cross) => {
      const greenEnd = now + remain
      if (Math.abs((this.adaptiveDecided.get(group) ?? -Infinity) - greenEnd) < 1) return
      cands.push({ group, phase, greenEnd, remain, rep, cross })
    })
    if (!cands.length) return []
    const demand = this.demandProvider()
    const updates: SignalUpdate[] = []
    for (const c of cands) {
      this.adaptiveDecided.set(c.group, c.greenEnd)
      const q = demand.get(c.group)
      if (!q) continue
      // 車線あたりの待ち行列で比べる（両向きの進入路ぶんを代表車線数で割る）
      const qp = q[c.phase] / Math.max(1, c.rep.simLanes)
      const qq = q[1 - c.phase] / Math.max(1, c.cross.simLanes)
      if (qp < 4 || qp < qq + 1.5) continue
      const borrowable = c.cross.signalGreen - SIGNAL_ADAPTIVE_MIN_CROSS_GREEN
      let extend = Math.min(SIGNAL_ADAPTIVE_MAX_EXTEND, borrowable, 4 + (qp - qq))
      extend = Math.floor(extend * 2) / 2
      if (extend < 2) continue
      // 下流出口が詰まっている向きは、待ち行列が長くても延長しない
      if (q.length > 2 && (q[2 + c.phase] ?? 0) >= 1) {
        this.adaptiveStats.skippedExitBlocked++
        continue
      }
      const p = c.phase
      const segs: SignalSegment[] = []
      const seg = (t0: number, t1: number, cp: SignalColor, cq: SignalColor) => {
        if (t1 <= t0 + 1e-6) return
        const col: [SignalColor, SignalColor] = p === 0 ? [cp, cq] : [cq, cp]
        segs.push({ t0, t1, c: col })
      }
      const g = c.greenEnd
      seg(now, g + extend, 0, 2)
      seg(g + extend, g + extend + SIGNAL_YELLOW_TIME, 1, 2)
      seg(g + extend + SIGNAL_YELLOW_TIME, g + extend + SIGNAL_CHANGE_TIME, 2, 2)
      // 交差側の青は通常の終了時刻まで（借りた分だけ短い）。終われば通常周期に戻る
      seg(g + extend + SIGNAL_CHANGE_TIME, g + SIGNAL_CHANGE_TIME + c.cross.signalGreen, 2, 0)
      this.control.apply({ g: c.group, shift: this.control.shiftOf(c.group), segs })
      this.adaptiveStats.extensions++
      this.adaptiveStats.extendedSec += extend
      updates.push(this.updateFor(c.group))
    }
    // 判定済みの記録が増え続けないように古いものを捨てる
    if (this.adaptiveDecided.size > this.groupReps.size * 2) {
      for (const [g, t] of this.adaptiveDecided) if (t < now - SIGNAL_CYCLE) this.adaptiveDecided.delete(g)
    }
    return updates
  }

  /** 定期処理: ハートビート切れ・最大保持時間の解放、青の延長判定、渋滞方向優先 */
  tick(now: number): SignalUpdate[] {
    const updates: SignalUpdate[] = []
    for (const lock of [...this.locks.values()]) {
      if (lock.returning) {
        if (now >= lock.returnEnd) {
          this.locks.delete(lock.group)
          if (this.byOwner.get(lock.owner) === lock.group) this.byOwner.delete(lock.owner)
        }
        continue
      }
      if (lock.holdUntil > 0) {
        if (now >= lock.holdUntil) for (const u of this.releaseGroup(lock.group, now, 'passed')) updates.push(u)
        continue
      }
      if (now - lock.grantedAt > SIGNAL_LOCK_MAX) {
        this.cooldown.set(`${lock.owner}:${lock.group}`, now + 15)
        for (const u of this.releaseGroup(lock.group, now, 'cancel')) updates.push(u)
      } else if (now - lock.lastRefresh > SIGNAL_LOCK_HEARTBEAT) {
        for (const u of this.releaseGroup(lock.group, now, 'cancel')) updates.push(u)
      }
    }
    this.control.prune(now)
    for (const [k, until] of this.cooldown) if (until <= now) this.cooldown.delete(k)
    for (const u of this.adaptive(now)) updates.push(u)
    return updates
  }

  private grant(owner: number, edge: Edge, req: SignalPriorityRequest, now: number): SignalUpdate {
    const group = edge.signalGroup
    const p = edge.signal as 0 | 1
    const q = (1 - p) as 0 | 1
    const shift = this.control.shiftOf(group)
    // 現在の実効色（通常周期。ロックがない交差点に区間は残っていない想定）
    const phP = signalPhaseShifted(edge, now, shift)
    // 交差側の代表エッジは構築時に集めた groupReps から引く（全エッジ線形探索は
    // 一都三県で有向約320万本を毎回なめるため、人数×信号通過でtickスパイクになる）。
    // 同じグループ・同じ現示のエッジは signalOffset / signalGreen / signalStart が
    // 全て同じ（assignSignalTiming がグループ単位で割り当てる）ので、代表が
    // 最初に見つかるエッジと違っても位相判定は変わらない
    const crossEdge = this.groupReps.get(group)?.[q] ?? edge
    const phQ = signalPhaseShifted(crossEdge, now, shift)
    const segs: SignalSegment[] = []
    const seg = (t0: number, t1: number, cp: SignalColor, cq: SignalColor) => {
      if (t1 <= t0 + 1e-6) return
      const c: [SignalColor, SignalColor] = p === 0 ? [cp, cq] : [cq, cp]
      segs.push({ t0, t1, c })
    }
    let greenAt: number
    if (phP.state === 0) {
      // 既に優先側が青。そのまま保持（延長）する
      greenAt = now - (edge.signalGreen - phP.remain)
      const hold = Math.min(SIGNAL_PRIORITY_GREEN_MAX, Math.max(10, req.eta + 8))
      seg(now, now + hold, 0, 2)
    } else {
      // 歩行者点滅＋クリアランスを確保できる最早の青開始
      const pedEarliest = phP.remain > PED_LEAD_TIME ? now + PED_LEAD_TIME : now + phP.remain
      // 交差側の黄開始の最早時刻（最低青時間を守る）
      let yellowAt: number
      if (phQ.state === 0) {
        const elapsed = crossEdge.signalGreen - phQ.remain
        yellowAt = now + Math.max(0, SIGNAL_MIN_GREEN - elapsed)
      } else if (phQ.state === 1) {
        yellowAt = now - (SIGNAL_YELLOW - phQ.remain) // 既に黄
      } else {
        yellowAt = now // 交差側も赤（優先側が黄の終わり際など）
      }
      // 到着予測に合わせて黄開始を遅らせる（交差側を早く止めすぎない）。
      // ただし歩行者クリアランスと最低青は必ず守る
      const aimGreen = now + Math.max(0, req.eta - 2)
      greenAt = Math.max(aimGreen, pedEarliest, yellowAt + SIGNAL_YELLOW_TIME + SIGNAL_ALL_RED)
      if (phQ.state === 1) greenAt = Math.max(greenAt, now + phQ.remain + SIGNAL_ALL_RED)
      if (phP.state === 1) greenAt = Math.max(greenAt, now + phP.remain + SIGNAL_ALL_RED)
      yellowAt = greenAt - SIGNAL_YELLOW_TIME - SIGNAL_ALL_RED
      if (yellowAt > now) seg(now, yellowAt, phP.state, phQ.state)
      seg(Math.max(now, yellowAt), greenAt - SIGNAL_ALL_RED, 2, 1)
      seg(greenAt - SIGNAL_ALL_RED, greenAt, 2, 2)
      const hold = Math.min(SIGNAL_PRIORITY_GREEN_MAX, Math.max(10, req.eta - (greenAt - now) + 8))
      seg(greenAt, greenAt + hold, 0, 2)
    }
    const greenEnd = segs[segs.length - 1].t1
    const lock: Lock = {
      group,
      owner,
      edgeId: edge.id,
      phase: p,
      grantedAt: now,
      lastRefresh: now,
      greenAt,
      greenEnd,
      returning: false,
      returnEnd: 0,
      holdUntil: 0,
    }
    this.locks.set(group, lock)
    this.byOwner.set(owner, group)
    this.control.apply({ g: group, shift, segs })
    return this.updateFor(group)
  }

  /** 優先青の終了が近いのにまだ通過していない場合は、青を延長する（上限まで） */
  private maybeExtend(lock: Lock, req: SignalPriorityRequest, now: number): SignalUpdate[] {
    if (lock.returning || lock.holdUntil > 0) return []
    // 歩行者点滅が始まる前に延長を決める（点滅が始まってから戻さない）
    if (lock.greenEnd - now > PED_LEAD_TIME + 2) return []
    if (req.dist < -5) return [] // 通過済み。解放はクライアントの release かハートビート切れで
    const cap = Math.min(lock.greenAt + SIGNAL_PRIORITY_GREEN_MAX, lock.grantedAt + SIGNAL_LOCK_MAX)
    const want = Math.min(cap, now + Math.max(10, req.eta + 8))
    if (want <= lock.greenEnd + 0.5) return []
    const segs = this.control.segmentsOf(lock.group).map((s) => ({ ...s, c: [s.c[0], s.c[1]] as [SignalColor, SignalColor] }))
    if (!segs.length) return []
    segs[segs.length - 1].t1 = want
    lock.greenEnd = want
    this.control.apply({ g: lock.group, shift: this.control.shiftOf(lock.group), segs })
    return [this.updateFor(lock.group)]
  }

  /**
   * ロックを解放し、通常周期へ戻す遷移スケジュールを作る。
   * 優先青の途中なら 黄4秒 → 全赤2.5秒（歩行者点滅＋クリアランス込みで
   * 交差側の青まで6.5秒）→ 交差側が青から始まる位相で通常周期へ。
   * 遷移が始まる前（交差側がまだ青）のキャンセルは、スケジュールを消すだけ。
   */
  private releaseGroup(group: number, now: number, _reason: 'passed' | 'cancel'): SignalUpdate[] {
    const lock = this.locks.get(group)
    if (!lock || lock.returning) return []
    const p = lock.phase
    const q = (1 - p) as 0 | 1
    const edge = this.net.allEdgeById(lock.edgeId)!
    const cur = this.control.phase(edge, now)
    const segs: SignalSegment[] = []
    const seg = (t0: number, t1: number, cp: SignalColor, cq: SignalColor) => {
      if (t1 <= t0 + 1e-6) return
      const c: [SignalColor, SignalColor] = p === 0 ? [cp, cq] : [cq, cp]
      segs.push({ t0, t1, c })
    }
    let shift = this.control.shiftOf(group)
    let returnEnd = now
    if (cur.state === 0 || now >= lock.greenAt) {
      // 優先側が青（または青開始時刻を過ぎている）: 黄 → 全赤 → 交差側の青
      const yellowEnd = now + SIGNAL_YELLOW_TIME
      returnEnd = yellowEnd + (PED_LEAD_TIME - SIGNAL_YELLOW_TIME)
      seg(now, yellowEnd, 1, 2)
      seg(yellowEnd, returnEnd, 2, 2)
      // 復帰時刻に交差側（q）の青が始まるよう位相をずらす
      const target = q === 0 ? 0 : edge.signalGreen + SIGNAL_CHANGE_TIME
      shift = (((target - returnEnd - edge.signalOffset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
    } else if (cur.state === 1) {
      // 優先側が黄の途中（交差側は赤）: 黄を終えて全赤を挟み、交差側の青で復帰する
      const yellowEnd = now + cur.remain
      returnEnd = yellowEnd + (PED_LEAD_TIME - cur.remain)
      seg(now, yellowEnd, 1, 2)
      seg(yellowEnd, returnEnd, 2, 2)
      const target = q === 0 ? 0 : edge.signalGreen + SIGNAL_CHANGE_TIME
      shift = (((target - returnEnd - edge.signalOffset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
    } else if (now < lock.greenAt - SIGNAL_ALL_RED - SIGNAL_YELLOW_TIME) {
      // 交差側の黄が始まる前: 何も変えずに通常周期へ戻す
      segs.length = 0
      returnEnd = now
    } else {
      // 交差側の黄・全赤の途中: 遷移を最後まで進めてから交差側の青で復帰する
      const remainYellow = Math.max(0, lock.greenAt - SIGNAL_ALL_RED - now)
      const yellowEnd = now + remainYellow
      returnEnd = Math.max(lock.greenAt, yellowEnd + PED_LEAD_TIME - remainYellow)
      if (remainYellow > 0) seg(now, yellowEnd, 2, 1)
      seg(yellowEnd, returnEnd, 2, 2)
      const target = q === 0 ? 0 : edge.signalGreen + SIGNAL_CHANGE_TIME
      shift = (((target - returnEnd - edge.signalOffset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
    }
    lock.returning = true
    lock.returnEnd = returnEnd
    this.control.apply({ g: group, shift, segs })
    if (returnEnd <= now) {
      this.locks.delete(group)
      if (this.byOwner.get(lock.owner) === group) this.byOwner.delete(lock.owner)
    }
    return [this.updateFor(group)]
  }
}
