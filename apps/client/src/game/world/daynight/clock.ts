/**
 * 表示時刻の連続補間（サーバーの正しいゲーム時刻と、見た目の時刻の分離）。
 *
 * 従来の問題（実測は docs/r2-muse-daynight.md）:
 * - GameClock.sync はずれが0.05時間（ゲーム内3分）を超えると時刻を
 *   即座に書き換えていた。表示側は1.5時間/秒の固定上限で追いかけるため、
 *   小さなずれは数フレームで跳び、大きなずれは太陽が最大22.5度/秒で
 *   一定速度で横切って急に止まっていた。
 * - 初回同期・ベンチ終了で displayHour を NaN に戻し、次フレームで
 *   目標時刻へ瞬間移動していた。
 * - dt の上限0.1秒でタブ復帰時の経過が切り捨てられ、次の同期で
 *   まとめて跳んでいた。
 *
 * このモジュールは表示時刻を「巻き戻らない連続量（通算時間）」として持ち、
 * 目標（サーバー時刻・昼固定・オフライン設定）へ速度・加速度を制限した
 * 追従で寄せる。通常進行中は目標と一致して遅れは出ず、同期補正のときだけ
 * 滑らかに寄る。固定刻み（1/240秒）のサブステップで積分するので、
 * フレームレートが変わっても同じ実時間で同じ表示時刻になる。
 */

/** 時刻を0〜24へ巻く */
export function wrapHour(hour: number): number {
  return ((hour % 24) + 24) % 24
}

/** a から b への最短の符号付き差（-12〜+12時間）。ちょうど12時間は正（前進） */
export function hourDelta(from: number, to: number): number {
  let d = wrapHour(to - from)
  if (d > 12) d -= 24
  return d
}

const STEP = 1 / 240
/** 1回の update で積分する実時間の上限（秒）。超えた分は目標だけ進める */
const MAX_INTEGRATE_SEC = 0.25

export class DisplayClock {
  /** 表示時刻（通算時間。24で巻かないので境界で跳ばない） */
  private total = 17
  /** 表示時刻の速度（時間/秒） */
  private velocity = 0
  /** 目標時刻（通算時間） */
  private targetTotal = 17
  /** 目標の進む速さ（時間/秒）。昼固定などの上書き中は0 */
  private targetRate = 0
  /** 上書き（昼固定など）が有効か */
  private override = false
  private accumulator = 0
  /** 一度でも初期化（snap）したか */
  initialized = false

  /** 表示時刻（0〜24） */
  get hour(): number {
    return wrapHour(this.total)
  }

  /** 目標との差（時間、正なら表示が遅れている） */
  get errorHours(): number {
    return this.targetTotal - this.total
  }

  /** 現在の表示速度（時間/秒） */
  get speed(): number {
    return this.velocity
  }

  get overridden(): boolean {
    return this.override
  }

  /** 即座に合わせる（初回同期・ベンチ開始など、場面が切り替わる時だけ） */
  snap(hour: number, rate: number): void {
    this.total = wrapHour(hour)
    this.targetTotal = this.total
    this.targetRate = rate
    this.velocity = rate
    this.override = false
    this.accumulator = 0
    this.initialized = true
  }

  /**
   * サーバー（またはオフライン設定）の時刻へ目標を合わせる。
   * 小さなずれは目標へ吸収して表示が滑らかに寄り、大きなずれ
   * （管理者変更・再接続・タブ復帰）でも表示は現在の場所から
   * 速度制限付きで追いかける。6時間を超える差は逆行させず、
   * 前進方向（早送り）で寄せる。
   */
  syncTarget(hour: number, rate: number): void {
    if (!this.initialized) {
      this.snap(hour, rate)
      return
    }
    this.override = false
    this.targetRate = rate
    const err = hourDelta(this.targetTotal, hour)
    if (Math.abs(err) <= 0.5) {
      // 通常の同期: 目標の位相だけ直す。表示は跳ばない
      this.targetTotal += err
    } else {
      // 大きな変更: 現在の表示位置を起点に目標を置き直す
      let delta = hourDelta(this.total, hour)
      if (delta < -6) delta += 24
      this.targetTotal = this.total + delta
    }
  }

  /**
   * 表示だけの上書き（「昼にする」12時固定など）。null で解除し、
   * 解除時は現在のゲーム時刻へ滑らかに戻る。同じ値の繰り返しは無効。
   */
  setOverride(hour: number | null, gameHour: number, gameRate: number): void {
    if (hour === null) {
      if (!this.override) return
      this.override = false
      this.syncTarget(gameHour, gameRate)
      return
    }
    if (this.override && Math.abs(hourDelta(this.targetTotal, hour)) < 1e-9) return
    this.override = true
    this.targetRate = 0
    // 上書きは利用者の明示操作なので最短方向で寄せる（従来挙動と同じ向き）
    this.targetTotal = this.total + hourDelta(this.total, hour)
  }

  /**
   * 実時間 dt 秒ぶん進める。dt が大きい（タブ復帰）場合は目標だけ
   * 全量進め、表示の積分は上限（0.25秒）まで行って残りは追従で吸収する。
   * 復帰した1フレームで太陽が跳ばないための上限で、5FPS程度までは影響しない。
   * フレームレート非依存のため固定刻みで積分する。
   */
  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return
    if (dt > MAX_INTEGRATE_SEC) {
      this.targetTotal += this.targetRate * (dt - MAX_INTEGRATE_SEC)
      dt = MAX_INTEGRATE_SEC
    }
    this.accumulator += dt
    while (this.accumulator >= STEP) {
      this.accumulator -= STEP
      this.step(STEP)
    }
    // 長時間の浮動小数点精度: 通算が大きくなったら24時間単位で畳む
    if (this.total > 24 * 365) {
      const fold = Math.floor(this.total / 24) * 24
      this.total -= fold
      this.targetTotal -= fold
    }
  }

  private step(h: number): void {
    this.targetTotal += this.targetRate * h
    const err = this.targetTotal - this.total
    // 目標速度: 誤差に比例し、大きな誤差では上限で頭打ち。
    // 上限は誤差が大きいほど少し上げるが、太陽が猛烈に横切らない範囲に留める
    // （最大でも約1.2時間/秒 = 太陽の見かけ18度/秒、通常同期の誤差では
    //   誤差比例の側が効いて数秒かけて静かに寄る）
    const vmax = 0.35 + Math.min(0.85, Math.abs(err) * 0.18)
    const desired =
      this.targetRate + Math.max(-vmax, Math.min(vmax, err * 1.2))
    // 加速度制限: 追従の開始・終了で速度が跳ばない
    const accel = 0.9
    const dv = Math.max(-accel * h, Math.min(accel * h, desired - this.velocity))
    this.velocity += dv
    this.total += this.velocity * h
  }
}
