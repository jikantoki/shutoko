/**
 * ハンドルの切れ角を、入力の種類に合わせて人の手の動きに近づける。物理の刻み（120Hz）で進めるので、
 * 画面のフレームレートで操作感が変わらない。
 *
 * 「いっぱい」の切れ角は、その速さでタイヤが使い切れる分だけにする（steerLimit）。
 * 時速100kmで曲がるのに要る切れ角は2〜3度しかなく、従来の上限（11度）では入力の大半が
 * 限界の外にあり、軽く触れただけで車体が振られていた。上限を必要な分に合わせると、
 * どの速さでも「入力の量 ≒ 曲がる強さ」になる。低速の上限（34度）は変わらない
 *
 * 入力の種類（InputState.device）ごとに別のならし方をする:
 * - key（キーボード・十字キー）・touch（画面のボタン）: 0か1しかないので、押している時間で切れ角を作る。
 *   押した瞬間から動き始め、押し続けるほど速く切れる（ちょん押しで車線の中の微調整、高速では約0.5秒でいっぱい）。
 *   離したら戻し、反対へ切り返すときは一番速い
 * - stick（スティック）: 量をそのまま使い、震えと急な弾きだけをならす
 * - slide（画面のスライド式ハンドル）: 指の動きをほぼそのまま
 * - wheel（ハンドルコントローラー）: ならさない。上限も広いまま（実物の舵角の感覚を変えない）
 * - 自動運転（noReverse）: 計算された切れ角をそのまま使う（上限の式も autopilot.ts と同じもの）
 *
 * 後輪が滑り出したら、車が実際に進んでいる向きへ少しだけ自動で当て舵をする（手で操作しているときだけ）。
 * 滑っている向きへ切ったときは、滑りの角度の分だけ上限を広げる（カウンターが足りなくならない）
 */
import type { InputState } from './Input.ts'

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)

/** 切れ角の上限（rad） */
const MAX_LOCK = 0.6

/** 自動運転が使う上限（autopilot.ts と同じ式。変えるときは両方直すこと） */
export function autopilotSteerLimit(speed: number): number {
  return MAX_LOCK / (1 + Math.abs(speed) / 14)
}

/**
 * その速さで使い切れる切れ角（rad）。曲がるのに要る角度（軸距 × 横加速度 ÷ 速さ²）に、
 * 前輪のスリップ角の分（margin）を足したもの
 */
export function steerLimit(speed: number, wheelbase: number, latMax: number, margin: number): number {
  return Math.min(MAX_LOCK, (wheelbase * latMax) / Math.max(1, speed * speed) + margin)
}

export class SteeringFilter {
  /** ハンドルの量（-1 = 左いっぱい 〜 1 = 右いっぱい） */
  amount = 0
  /** ボタンを同じ向きに押し続けている時間（秒） */
  private held = 0
  private assist = 0

  reset(): void {
    this.amount = 0
    this.held = 0
    this.assist = 0
  }

  /**
   * dt = 刻み、speed = 速さ（m/s）、maxSteer = その速さでの最大の切れ角（rad）、
   * rearSlip = 後輪のスリップ（最大を出す角度に対する比。左へ流れるとマイナス）、
   * drift = 車の進む向きと車体の向きのずれ（rad。左へ進むとプラス）。
   * 前輪の切れ角（rad。左がプラス）を返す
   */
  update(dt: number, input: InputState, speed: number, maxSteer: number, rearSlip = 0, drift = 0): number {
    const want = clamp(input.steer, -1, 1)
    if (input.noReverse) {
      this.held = this.assist = 0
      this.amount += (want - this.amount) * (1 - Math.exp(-dt / 0.03))
      return -this.amount * maxSteer
    }
    if (input.analog) {
      this.held = 0
      const device = input.device ?? 'stick'
      if (device === 'wheel') this.amount = want
      else {
        // スティックは指で弾くと一瞬で端まで動く。端から端まで最短 約0.2秒（高速では約0.3秒）に抑える
        const goal = (want - this.amount) * (1 - Math.exp(-dt / (device === 'slide' ? 0.025 : 0.04)))
        const most = (device === 'slide' ? 18 : 10 - 3.5 * Math.min(1, speed / 45)) * dt
        this.amount += clamp(goal, -most, most)
      }
    } else this.button(dt, want, speed, input.touch ? 0.8 : 1)

    // ---- 当て舵 ----
    let assist = 0
    if (speed > 8 && Math.abs(rearSlip) > 0.9 && drift * rearSlip < 0) {
      const over = Math.min(1, (Math.abs(rearSlip) - 0.9) * 1.5)
      assist = drift * over * (Math.abs(want) < 0.1 ? 0.55 : 0.25)
    }
    this.assist += (assist - this.assist) * (1 - Math.exp(-dt / 0.06))
    // 滑っている向きへ切るとき（カウンター）は、その角度の分だけ余分に切れる
    const counter = -this.amount * drift > 0 && Math.abs(rearSlip) > 0.7 ? Math.min(0.5, Math.abs(drift)) : 0
    return clamp(-this.amount * (maxSteer + counter) + this.assist, -MAX_LOCK, MAX_LOCK)
  }

  /** 0か1の入力から切れ角を作る。pace = 切る速さの倍率（指はキーより大ざっぱなので少し遅い） */
  private button(dt: number, want: number, speed: number, pace: number): void {
    const k = Math.min(1, speed / 28)
    const a = this.amount
    let rate: number
    if (want === 0) {
      this.held = 0
      // 戻り: 切れているほど速く（セルフアライニング）。高速ではゆっくり戻し、
      // 断続的に押して緩いカーブをなぞるときに車体が左右へ揺れないようにする
      rate = (1.2 + 4 * Math.abs(a)) * (1.9 - 0.9 * k)
    } else if (a * want < 0) {
      // 切り返し: まず素早く真ん中へ。越えた後もすぐ効くよう、少し押し続けた状態から始める
      this.held = 0.1
      rate = (6.5 - 1.5 * k) * pace
    } else {
      this.held += dt
      // 押し始めは毎秒1.2、0.3秒で毎秒2.1。停車〜低速ではその2.3倍（駐車・交差点で待たせない）
      rate = (1.2 + 3 * Math.min(0.3, this.held)) * (2.3 - (2.3 - 1) * k) * pace
    }
    this.amount = a + clamp(want - a, -rate * dt, rate * dt)
  }
}
