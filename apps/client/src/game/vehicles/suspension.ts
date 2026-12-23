/**
 * 車体の姿勢（ばね上の動き）。タイヤは路面に付いたまま、車体だけが加減速で前後に、
 * 旋回で左右に傾き、段差で上下に揺れる。ばねと減衰で追いかけるので、
 * ブレーキを離したときの戻り・切り返しの揺れ残りが車種ごとに違って出る。
 * 見た目だけで、タイヤの荷重（vehicleDynamics.ts）とは同じ加速度を元にしている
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

export class Suspension {
  private p = new Spring()
  private r = new Spring()
  private h = new Spring()
  private lastGround = NaN
  private groundV = 0

  reset(): void {
    this.p.set(0)
    this.r.set(0)
    this.h.set(0)
    this.lastGround = NaN
    this.groundV = 0
  }

  /** ax・ay = 加速度（m/s²。前・左がプラス）、ground = 路面の高さ（m） */
  step(dt: number, s: DynamicsSpec, ax: number, ay: number, ground: number): void {
    const w = s.rideHz * 2 * Math.PI
    const lim = (x: number, m: number) => Math.max(-m, Math.min(m, x))
    this.p.step(dt, lim(ax * s.pitchPerG, 0.075), w * 1.15, s.damping)
    this.r.step(dt, lim(ay * s.rollPerG, 0.11), w * 1.1, s.damping)
    // 路面の上下の速さが急に変わった分（段差・坂の折れ目）だけ車体が遅れてついていく
    if (Number.isFinite(this.lastGround) && Math.abs(ground - this.lastGround) < 0.5) {
      const v = (ground - this.lastGround) / dt
      const smooth = this.groundV + (v - this.groundV) * (1 - Math.exp(-dt * 25))
      this.h.v -= lim(smooth - this.groundV, 0.6)
      this.groundV = smooth
    } else this.groundV = 0
    this.lastGround = ground
    this.h.step(dt, 0, w, s.damping)
    this.h.x = lim(this.h.x, 0.07)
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
