/**
 * 自分の車の駆動力（エンジンのトルク曲線 × ギア × 変速 × ターボの遅れ）。
 *
 * 従来は「その速さで出せる加速」を車種ごとの1本の曲線（PLAYER_CARS の accel・maxSpeed）で
 * 決めており、段も回転数も加速に影響しなかった。ここでもその曲線を「一番合った段で
 * 全開にしたときの上限」として使い（最高速と全体の速さは変えない）、
 *   - 今の段が合っていなければ、トルク × ギア比の比の分だけ弱くなる（踏み込んでもキックダウンするまで鈍い）
 *   - 最大トルクの回転数に近いほど強い（段ごとに盛り上がりがある。ターボ・高回転型・ディーゼルで形が違う）
 *   - 変速の間は力が抜ける（変速機の種類で長さが違う）
 *   - ターボは踏んでから効くまで少し遅れる
 *   - 踏んだ力・戻した力は駆動系のねじれの分だけ遅れて車輪へ届く（踏み替えで加速度に段が付かない）
 * を重ねる。段と回転数の決め方は音・メーターと同じ Gearbox を使う
 */
import { Gearbox, type EngineSpec } from './engine.ts'
import { torqueAt, type DynamicsSpec, type Transmission } from './dynamicsSpec.ts'

/** 変速の間の力の抜け方: 時間（秒）と、その間に残る力の割合 */
const SHIFT: Record<Transmission, { time: number; keep: number }> = {
  at: { time: 0.24, keep: 0.5 },
  dct: { time: 0.1, keep: 0.6 },
  seq: { time: 0.08, keep: 0.4 },
  cvt: { time: 0, keep: 1 },
}

export class Powertrain {
  readonly gearbox: Gearbox
  /** ターボの効き（0〜1） */
  boost = 0
  /** 車輪へ届いている駆動力（m/s²。エンジンブレーキはマイナス） */
  private force = 0
  private engine: EngineSpec
  private dyn: DynamicsSpec

  constructor(engine: EngineSpec, dyn: DynamicsSpec) {
    this.engine = engine
    this.dyn = dyn
    this.gearbox = new Gearbox(engine)
  }

  reset(): void {
    this.boost = 0
    this.force = 0
    this.gearbox.gear = 1
    this.gearbox.rpm = this.engine.idle
  }

  update(dt: number, speed: number, throttle: number, brake: number, rev: boolean): void {
    this.gearbox.update(dt, speed, throttle, rev, brake)
    if (this.engine.turbo) {
      const x = this.gearbox.rpm / this.engine.redline
      // 低回転では排気が足りず、踏んでも過給が立ち上がらない
      const want = throttle * Math.min(1, 0.25 + x * 1.6)
      this.boost += (want - this.boost) * (1 - Math.exp(-dt / (want > this.boost ? 0.38 : 0.15)))
    }
  }

  /** 今の段・回転数で出せる力の割合（一番合った段の全開 ≒ 1） */
  factor(speed: number): number {
    const e = this.engine
    const g = e.gears
    const kmh = Math.abs(speed) * 3.6
    const curve = this.dyn.torque
    const gb = this.gearbox
    if (gb.neutral) return 0
    let match = 1
    if (!e.cvt && this.dyn.transmission !== 'cvt') {
      let best = 0
      for (let i = 0; i < g.length; i++) {
        const x = kmh / g[i]
        if (x > 1.02 && i < g.length - 1) continue
        best = Math.max(best, torqueAt(curve, Math.min(1, x)) / g[i])
      }
      const at = Math.min(g.length, Math.max(1, gb.gear)) - 1
      const now = torqueAt(curve, Math.min(1, kmh / g[at])) / g[at]
      match = best > 0 ? Math.min(1, now / best) : 1
    }
    // トルクの盛り上がり。平均が1になるよう少し持ち上げる
    const x = gb.rpm / e.redline
    const swell = this.dyn.transmission === 'cvt' ? 1 : 0.76 + 0.29 * torqueAt(curve, x)
    const shift = SHIFT[this.dyn.transmission]
    // 変速の間は力が抜け、後半でなめらかにつながる
    const u = shift.time > 0 ? Math.min(1, gb.sinceShift / shift.time) : 1
    const cut = shift.keep + (1 - shift.keep) * u * u * u
    const turbo = e.turbo ? 0.8 + 0.24 * this.boost : 1
    return match * swell * cut * turbo
  }

  /** エンジンブレーキ（m/s²。0以上）。段が低く回転が高いほど強い */
  engineBrake(throttle: number): number {
    if (this.gearbox.neutral) return 0
    const off = Math.max(0, 1 - throttle * 6)
    const x = Math.max(0, (this.gearbox.rpm - this.engine.idle * 1.15) / this.engine.redline)
    return off * x * (this.dyn.transmission === 'cvt' ? 0.9 : 1.3)
  }

  /**
   * 出したい力（m/s²）を車輪へ届く力へ。戻す方はやや遅く、加速から惰行への切り替わりをなめらかにする。
   * 発進・巡航の応答を鈍らせないよう、時定数は 0.04〜0.09 秒に抑える
   */
  deliver(dt: number, want: number): number {
    const tau = this.dyn.transmission === 'dct' || this.dyn.transmission === 'seq' ? 0.035 : 0.055
    this.force += (want - this.force) * (1 - Math.exp(-dt / (want < this.force ? tau * 1.6 : tau)))
    return this.force
  }
}
