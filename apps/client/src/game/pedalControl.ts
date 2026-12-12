/**
 * 自動運転のアクセル・ブレーキ制御（目標速度 → ペダル開度）。
 *
 * 旧実装は毎フレーム「目標速度 − 現在速度」の符号だけで
 * アクセル／ブレーキを切り替えていたため、目標速度が小刻みに揺れる
 * 前車追従や停止線へのクリープ接近でブレーキランプが点滅し（ブレフラ）、
 * 停車保持のブレーキが PlayerCar 側で「止まった状態からのブレーキ＝後退」
 * と解釈されて一瞬バックギアに入る（後ろへ転がってアクセルで止める、の
 * 繰り返し）奇妙な動きになっていた。
 *
 * ここでは状態を持ち、次で抑制する:
 * - 目標速度の平滑化（下がる方向は速く、上がる方向は緩やかに追従。
 *   障害物で急に下がったときの制動は遅らせない）
 * - アクセル／ブレーキ切替のヒステリシス（入る閾値と抜ける閾値を分ける）
 * - ペダル開度の変化率制限（踏み込み・戻しとも一気には変えない。
 *   ただし強い減速が必要なときはブレーキの踏み込みだけ速くする）
 * - モードの最低保持時間（短時間での往復切替をしない。緊急減速は除く）
 * - 停車保持はブレーキを一定開度で踏み続ける（アクセルで後退を止めない。
 *   後退自体は InputState.noReverse で PlayerCar 側が禁止する）
 */

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))

export interface PedalOutput {
  throttle: number
  brake: number
}

type Mode = 'throttle' | 'brake' | 'coast' | 'hold'

export class PedalControl {
  private mode: Mode = 'coast'
  private modeTime = 0
  private throttle = 0
  private brake = 0
  /** 平滑化した目標速度（未初期化は null） */
  private vTargetSmooth: number | null = null

  reset(): void {
    this.mode = 'coast'
    this.modeTime = 0
    this.throttle = 0
    this.brake = 0
    this.vTargetSmooth = null
  }

  update(dt: number, v: number, vTargetRaw: number): PedalOutput {
    const step = clamp(dt, 0, 0.1)
    // ---- 目標速度の平滑化 ----
    // 下がる方向は時定数0.12秒で速く追従（制動を遅らせない）、
    // 上がる方向は0.5秒で緩やかに（前車の段差や信号の揺れで
    // アクセルを小刻みに踏まない）。止まる指示（ほぼ0）は即座に受ける
    if (this.vTargetSmooth === null || vTargetRaw < 0.15) {
      this.vTargetSmooth = vTargetRaw
    } else {
      const tau = vTargetRaw < this.vTargetSmooth ? 0.12 : 0.5
      this.vTargetSmooth += (vTargetRaw - this.vTargetSmooth) * (1 - Math.exp(-step / tau))
    }
    const vTarget = this.vTargetSmooth
    const err = vTarget - v
    this.modeTime += step

    // ---- モード判定（ヒステリシス＋最低保持時間） ----
    const hold = vTargetRaw < 0.15 && Math.abs(v) < 0.8
    let next: Mode
    if (hold) next = 'hold'
    else if (this.mode === 'brake' && err < -0.12) next = 'brake'
    else if (this.mode === 'throttle' && err > 0.08) next = 'throttle'
    else if (err < -0.55) next = 'brake'
    else if (err > 0.45 || (Math.abs(v) < 0.15 && vTarget > 0.25)) next = 'throttle' // 止まった状態からのクリープ発進
    else next = 'coast'
    // 短時間の往復切替はしない。ただし強い減速が要るときと停車保持は即座に切り替える
    const urgent = next === 'hold' || (next === 'brake' && err < -2.2)
    if (next !== this.mode && (urgent || this.modeTime >= 0.35 || this.mode === 'coast')) {
      this.mode = next
      this.modeTime = 0
    }

    // ---- ペダル開度の目標 ----
    let throttleGoal = 0
    let brakeGoal = 0
    if (this.mode === 'hold') {
      // 停止保持。一定開度で踏み続け、ランプも点けっぱなしにする
      brakeGoal = 0.65
    } else if (this.mode === 'brake') {
      // 弱いブレーキでも開度の下限を置き、ランプ判定（0.05超）を
      // またいで点滅しないようにする
      brakeGoal = clamp(-err * 0.22, 0.16, 1)
    } else if (this.mode === 'throttle') {
      throttleGoal = clamp(err * 0.22, 0.06, 0.75)
      // クリープ域では踏みすぎない（渋滞で発進・停止を繰り返さない）
      if (vTarget < 1.6) throttleGoal = Math.min(throttleGoal, 0.28)
    }

    // ---- 変化率制限 ----
    // ブレーキの踏み込みは緊急時だけ速く、通常は人が踏む程度の速さに。
    // 戻しはどちらも緩やかにして、ランプの消灯・再点灯を小刻みにしない
    const brakeRate = brakeGoal > this.brake ? (err < -2.2 ? 6 : 2.2) : 1.6
    const throttleRate = throttleGoal > this.throttle ? 1.4 : 2.5
    this.brake += clamp(brakeGoal - this.brake, -brakeRate * step, brakeRate * step)
    this.throttle += clamp(throttleGoal - this.throttle, -throttleRate * step, throttleRate * step)
    // ごく小さい開度は0に丸める（中途半端な開度でランプだけ点く状態を残さない）
    if (this.brake < 0.03 && brakeGoal === 0) this.brake = 0
    if (this.throttle < 0.02 && throttleGoal === 0) this.throttle = 0
    // 同時に踏まない（片方が残っている間はもう片方を出さない）
    if (this.brake > 0.05) this.throttle = 0
    else if (this.throttle > 0.02) this.brake = 0

    return { throttle: this.throttle, brake: this.brake }
  }
}
