/**
 * ハンドルの切れ角を、入力の種類に合わせて人の手の動きに近づける。物理の刻み（120Hz）で進めるので、
 * 画面のフレームレートで操作感が変わらない。
 *
 * - キーボード・タッチのボタン: 0か1しかないので、押している時間で切れ角を作る。
 *   最初の約6割は素早く、残りはゆっくり切る（ちょん押しで車線の中の微調整、長押しで限界まで）。
 *   速いほど切るのを遅くし、離したら切るより速く戻す。反対へ切り返すときは一番速い
 *   （従来は速さに関係なく毎秒2.6radで切っていたため、時速150kmでは0.06秒で限界まで切れ、
 *   軽く触れただけで車線をはみ出していた）
 * - ゲームパッド・ハンコン: 入力の量をそのまま使い、細かい震えだけをならす
 * - 自動運転（noReverse）: 計算された切れ角をそのまま使う
 * - 後輪が滑り出したら、滑っている向きへ少しだけ自動で当て舵をする（手動のときだけ。
 *   切っている間は邪魔をしない）
 */
import type { InputState } from './Input.ts'

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)

export class SteeringFilter {
  /** ハンドルの量（-1 = 左いっぱい 〜 1 = 右いっぱい） */
  amount = 0

  reset(): void {
    this.amount = 0
  }

  /**
   * dt = 刻み、speed = 速さ（m/s）、maxSteer = その速さでの最大の切れ角（rad）、
   * rearSlip = 後輪のスリップ（最大を出す角度に対する比。左へ流れるとマイナス）。
   * 前輪の切れ角（rad。左がプラス）を返す
   */
  update(dt: number, input: InputState, speed: number, maxSteer: number, rearSlip = 0): number {
    const want = clamp(input.steer, -1, 1)
    if (input.analog || input.noReverse) {
      const tau = input.noReverse ? 0.03 : 0.045
      this.amount += (want - this.amount) * (1 - Math.exp(-dt / tau))
    } else {
      const k = Math.min(1, speed / 45)
      const touch = input.touch ? 1.25 : 1
      // いっぱいまで切るのにかかる時間（秒）。停車中0.22秒 → 時速160km以上で0.5秒
      const full = (0.22 + 0.28 * k) * touch
      const a = this.amount
      let rate: number
      if (want === 0) rate = 1 / (0.17 + 0.07 * k)
      else if (a * want < 0) rate = 1 / (0.13 + 0.05 * k)
      else rate = (Math.abs(a) < 0.6 ? 1.35 : 0.72 - 0.25 * k) / full
      this.amount = a + clamp(want - a, -rate * dt, rate * dt)
    }
    // キー・ボタンでは高速ほど切れ角の上限も下げる（時速160km以上で7割。それでもグリップの限界近くまで曲がれる）
    const authority = input.analog || input.noReverse ? 1 : 1 - 0.3 * Math.min(1, speed / 45)
    let assist = 0
    if (!input.noReverse && speed > 8 && Math.abs(rearSlip) > 0.9) {
      const over = Math.min(1.2, Math.abs(rearSlip) - 0.9)
      assist = -Math.sign(rearSlip) * over * (Math.abs(want) < 0.1 ? 0.3 : 0.12)
    }
    return clamp(-this.amount * authority + assist, -1, 1) * maxSteer
  }
}
