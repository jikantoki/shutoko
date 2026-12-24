/**
 * 車体の姿勢（ばね上の動き）。タイヤは路面に付いたまま、車体だけが加減速で前後に、
 * 旋回で左右に傾き、段差で上下に揺れる。ばねと減衰で追いかけるので、
 * ブレーキを離したときの戻り・切り返しの揺れ残りが車種ごとに違って出る。
 * 見た目だけで、タイヤの荷重（vehicleDynamics.ts）とは同じ加速度を元にしている。
 *
 * 路面の細かな凹凸と橋の継ぎ目は、道路データに無いので走った距離から作る。前輪が越えてから
 * 軸距の分だけ遅れて後輪が越えるため、車体は先に前が、次に後ろが持ち上がる。
 * カメラは車体ではなく車の位置を追うので、この揺れで画面は揺れない（酔い防止。揺れも数mmに抑える）
 */
import type { DynamicsSpec } from './dynamicsSpec.ts'

class Spring {
  x = 0
  v = 0
  /** 固定刻みで進める（半陰的オイラー法。120Hz で 5Hz までのばねなら十分安定） */
  step(dt: number, target: number, omega: number, zeta: number): void {
    this.v += (omega * omega * (target - this.x) - 2 * zeta * omega * this.v) * dt
    this.x += this.v * dt
  }
  set(x: number): void {
    this.x = x
    this.v = 0
  }
}

/** 橋・高架の継ぎ目の間隔（m。桁の長さの目安） */
const JOINT_SPAN = 40
const lim = (x: number, m: number): number => (x < -m ? -m : x > m ? m : x)

/** 走った距離 d（m）での路面の細かな高さ（m。波長 3〜17m、振れ幅 約±2mm） */
export function roadRipple(d: number): number {
  return 0.0009 * Math.sin(d * 0.37) + 0.0008 * Math.sin(d * 0.83 + 1.3) + 0.0007 * Math.sin(d * 1.97 + 4.1)
}

export class Suspension {
  private p = new Spring()
  private r = new Spring()
  private h = new Spring()
  private lastGround = NaN
  private groundV = 0
  private distance = 0

  reset(): void {
    this.p.set(0)
    this.r.set(0)
    this.h.set(0)
    this.lastGround = NaN
    this.groundV = 0
  }

  /**
   * ax・ay = 加速度（m/s²。前・左がプラス）、ground = 路面の高さ（m）、travel = この刻みで進んだ距離（m）、
   * wheelbase = 軸距（m）、joints = 継ぎ目のある道（橋・高架）か
   */
  step(dt: number, s: DynamicsSpec, ax: number, ay: number, ground: number, travel = 0, wheelbase = 2.6, joints = false): void {
    const w = s.rideHz * 2 * Math.PI
    // 路面の上下の速さが急に変わった分（段差・坂の折れ目）だけ車体が遅れてついていく
    if (Number.isFinite(this.lastGround) && Math.abs(ground - this.lastGround) < 0.5) {
      const v = (ground - this.lastGround) / dt
      const smooth = this.groundV + (v - this.groundV) * (1 - Math.exp(-dt * 25))
      // 道路データの高さは推定で、勾配が区間ごとに折れている。実際の道の縦曲線の分だけ和らげる
      this.h.v -= lim((smooth - this.groundV) * 0.5, 0.3)
      this.groundV = smooth
    } else this.groundV = 0
    this.lastGround = ground
    // 細かな凹凸と継ぎ目
    const step = Math.abs(travel)
    let front = 0, rear = 0
    if (step > 1e-4 && step < 3) {
      const d0 = this.distance
      const d1 = (this.distance = (d0 + step) % 100000)
      front = roadRipple(d1)
      rear = roadRipple(d1 - wheelbase)
      if (joints && d1 > d0) {
        // 1つの軸が越えると、その側だけが小さく突き上げられる
        const kick = 0.022 * Math.min(1, step / dt / 14)
        if (Math.floor(d1 / JOINT_SPAN) !== Math.floor(d0 / JOINT_SPAN)) { this.h.v += kick; this.p.v += kick / wheelbase }
        if (Math.floor((d1 - wheelbase) / JOINT_SPAN) !== Math.floor((d0 - wheelbase) / JOINT_SPAN)) { this.h.v += kick; this.p.v -= kick / wheelbase }
      }
    }
    this.p.step(dt, lim(ax * s.pitchPerG, 0.075) + (front - rear) / wheelbase, w * 1.15, s.damping)
    this.r.step(dt, lim(ay * s.rollPerG, 0.11), w * 1.1, s.damping)
    this.h.step(dt, (front + rear) / 2, w, s.damping)
    // ばねの行き止まり（バンプストップ）に近づくほど押し返す
    if (Math.abs(this.h.x) > 0.03) this.h.v -= (this.h.x - Math.sign(this.h.x) * 0.03) * 260 * dt
    this.h.x = lim(this.h.x, 0.06)
  }

  /** 着地・衝突の衝撃（下向きの速さ m/s） */
  hit(speed: number): void {
    this.h.v -= Math.min(1.2, speed * 0.35)
  }

  /** 車体の前上がり（rad）・左旋回で右へ沈む傾き（rad）・上下（m） */
  get pitch(): number { return this.p.x }
  get roll(): number { return this.r.x }
  get heave(): number { return this.h.x }
}
