/**
 * 自分の車の運動計算（四輪）。描画にも道路データにも依存しない。
 *
 * 前後2軸のタイヤが路面に出す力から、速さ・横滑り・向きの変わる速さを求める。
 *   - 荷重移動: 加減速で前後の、旋回で左右の荷重が移り、軽くなった側のタイヤは力が落ちる
 *   - スリップ角: タイヤは向きと進む方向のずれ（スリップ角）に応じて横力を出し、
 *     最大を過ぎるとゆるやかに落ちる（Pacejka の式の形。限界を越えても突然すべらない）
 *   - 摩擦円: 1つのタイヤが出せる力は前後と横で分け合う。強く踏みながら・ブレーキしながらでは
 *     曲がる力が減る。駆動輪が前（FF）なら踏むと外へふくらみ、後ろ（FR）なら踏むと後ろが出る
 *   - ABS・TCS・横滑り防止: 分け合いを自動で調整し、初心者が普通に操作しても破綻しない
 *
 * 力はすべて「車重1kgあたり」（= 加速度 m/s²）で持つ。座標は前がプラス x、左がプラス y、
 * 左回りがプラス。時速15km以下はタイヤの式が不安定になるので、切れ角どおりに曲がる
 * 幾何の式へなめらかに切り替える
 */
import type { DynamicsSpec } from './dynamicsSpec.ts'

export const GRAVITY = 9.8

/** 駆動力だけに認める摩擦の割り増し。FF の発進が実車どおり大きく負けて爽快感をなくすのを防ぐ */
const DRIVE_GRIP_BONUS = 1.42
/** タイヤの横力の形: sin(C·atan(B·x))。x = 1（最大のスリップ角）でちょうど 1 になる */
const TIRE_C = 1.5
const TIRE_B = Math.tan(Math.PI / 2 / TIRE_C)

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)

/** スリップ角（最大を出す角度に対する比）→ 横力（最大に対する比） */
export function tireCurve(x: number): number {
  return Math.sin(TIRE_C * Math.atan(TIRE_B * x))
}

/** 雨の日のグリップの割合（wet 0〜1）。速いほど水膜に乗って落ちる（22m/s = 時速80km から） */
export function wetGrip(wet: number, speed: number): number {
  const film = clamp((Math.abs(speed) - 22) / 45, 0, 1)
  return 1 - clamp(wet, 0, 1) * (0.24 + 0.16 * film)
}

/** 運転の補助。すべて既定で入 */
export interface DrivingAssists {
  abs: boolean
  tcs: boolean
  esc: boolean
}

export interface DynamicsInput {
  /** 前輪の切れ角（rad。左がプラス） */
  steer: number
  /** 駆動の強さ（m/s²。後退はマイナス） */
  drive: number
  /** ブレーキの強さ（m/s²。0以上） */
  brake: number
  handbrake: boolean
  /** 坂・空気抵抗・エンジンブレーキなど、向きに沿ってかかるその他の加速度（m/s²） */
  resist: number
  /** 路面の濡れ（0〜1） */
  wet: number
}

export class VehicleDynamics {
  /** 前向き・左向きの速度（m/s） */
  vx = 0
  vy = 0
  /** 向きの変わる速さ（rad/s。左回りがプラス） */
  yawRate = 0
  /** ならした加速度（m/s²。荷重移動と車体の姿勢に使う） */
  ax = 0
  ay = 0
  /** 前後のタイヤのスリップ角（最大を出す角度に対する比。1を越えると滑り出している） */
  slipFront = 0
  slipRear = 0
  /** 電子制御が働いているか（表示・音・振動用） */
  absActive = false
  tcsActive = false
  escActive = false
  readonly assists: DrivingAssists = { abs: true, tcs: true, esc: true }
  spec: DynamicsSpec
  wheelbase: number
  grip: number
  brakeMax: number
  /** サイドブレーキで滑らせた直後は横滑り防止を休ませる（秒） */
  private driftHold = 0

  /** wheelbase = 前後のタイヤの間隔（m）、grip = 横のグリップ（m/s²）、brakeMax = ブレーキの最大（m/s²） */
  constructor(spec: DynamicsSpec, wheelbase: number, grip: number, brakeMax: number) {
    this.spec = spec
    this.wheelbase = wheelbase
    this.grip = grip
    this.brakeMax = brakeMax
  }

  reset(): void {
    this.vx = this.vy = this.yawRate = this.ax = this.ay = 0
    this.slipFront = this.slipRear = 0
    this.driftHold = 0
    this.absActive = this.tcsActive = this.escActive = false
  }

  step(dt: number, i: DynamicsInput): void {
    const s = this.spec
    const L = this.wheelbase
    const a = L * (1 - s.frontWeight) // 重心から前輪まで
    const b = L * s.frontWeight
    const speed = Math.abs(this.vx)
    const wet = wetGrip(i.wet, speed)
    // 前後が同時に最大を出すことはないので、定常旋回で PLAYER_CARS の grip に届くよう少し足す
    const muY = ((this.grip * 1.05) / GRAVITY) * wet
    // ブレーキの最大がそのまま縦のグリップになるようにする（ABSが介入しない乾いた直線で最大まで出る）
    const muX = (Math.max(this.brakeMax * 1.04, this.grip) / GRAVITY) * wet
    // ---- 荷重 ----
    const aero = s.downforce * this.vx * this.vx
    const shift = clamp((this.ax * s.cgHeight) / L, -3.2, 3.2)
    const nf = Math.max(1, GRAVITY * s.frontWeight + aero * 0.45 - shift)
    const nr = Math.max(1, GRAVITY * (1 - s.frontWeight) + aero * 0.55 + shift)
    // 左右の荷重移動: 荷重が偏るほど、軸全体の横力は少し落ちる（背の高い車ほど大きい）
    const lateral = clamp((Math.abs(this.ay) * s.cgHeight) / (s.track * GRAVITY), 0, 0.5)
    const spread = 1 - 0.32 * lateral * lateral
    // ---- 前後の力 ----
    const moving = this.vx >= 0 ? 1 : -1
    const latF = Math.min(1, Math.abs(tireCurve(this.slipFront)))
    const latR = Math.min(1, Math.abs(tireCurve(this.slipRear)))
    const capF = muX * nf
    const capR = muX * nr
    // ブレーキは荷重に比例して前後へ配る（電子制御の前後配分）
    const total = nf + nr
    let brakeF = (i.brake * nf) / total
    let brakeR = (i.brake * nr) / total
    this.absActive = false
    // ABS は曲がる力を残すため、旋回中はブレーキを早めにゆるめる
    const limitF = capF * Math.sqrt(1 - (0.78 * latF) ** 2)
    const limitR = capR * Math.sqrt(1 - (0.82 * latR) ** 2)
    let lockF = 1
    let lockR = 1
    if (this.assists.abs) {
      if (brakeF > limitF) { brakeF = limitF; this.absActive = speed > 2 }
      if (brakeR > limitR) { brakeR = limitR; this.absActive = speed > 2 }
    } else {
      // ロックすると止まる力は少し落ち、曲がる力はほとんどなくなる
      if (brakeF > capF * 0.97) { brakeF = capF * 0.84; lockF = 0.18 }
      if (brakeR > capR * 0.97) { brakeR = capR * 0.84; lockR = 0.25 }
    }
    const frontShare = s.drive === 'FF' ? 1 : s.drive === '4WD' ? s.frontDrive : 0
    let driveF = i.drive * frontShare
    let driveR = i.drive * (1 - frontShare)
    this.tcsActive = false
    const drvF = capF * DRIVE_GRIP_BONUS
    const drvR = capR * DRIVE_GRIP_BONUS
    if (this.assists.tcs) {
      // 直進では摩擦いっぱいまで、曲がっているほど控えめに。横滑り防止の弱い車（スポーツ系）は少し滑らせる
      const maxF = drvF * (1 - (0.72 - 0.1 * (1 - s.esc)) * latF * latF)
      const maxR = drvR * (1 - (0.85 - 0.8 * (1 - s.esc)) * latR * latR)
      if (Math.abs(driveF) > maxF) { driveF = maxF * Math.sign(driveF); this.tcsActive = true }
      if (Math.abs(driveR) > maxR) { driveR = maxR * Math.sign(driveR); this.tcsActive = true }
    } else {
      // 空転: 進む力も曲がる力も落ちる
      if (Math.abs(driveF) > drvF) { driveF = drvF * 0.85 * Math.sign(driveF); lockF = Math.min(lockF, 0.55) }
      if (Math.abs(driveR) > drvR) { driveR = drvR * 0.85 * Math.sign(driveR); lockR = Math.min(lockR, 0.5) }
    }
    // 摩擦円: 前後の力に使った残りが横の力になる
    const useF = Math.min(1, Math.max(brakeF / capF, Math.abs(driveF) / drvF))
    // 後輪駆動は踏むと曲がる力がはっきり減る（駆動の割り増しを横の力の計算には半分しか認めない）
    const useR = Math.min(1, Math.max(brakeR / capR, Math.abs(driveR) / (drvR * 0.85)))
    let latScaleF = Math.sqrt(Math.max(0.12, 1 - useF * useF)) * lockF
    let latScaleR = Math.sqrt(Math.max(0.12, 1 - useR * useR)) * lockR
    if (i.handbrake) {
      // サイドブレーキ: 後輪だけをロックさせる
      brakeR = Math.max(brakeR, capR * 0.45)
      latScaleR *= 0.42
      this.driftHold = 0.9
    } else this.driftHold = Math.max(0, this.driftHold - dt)

    // ---- 横の力 ----
    const vxs = Math.max(speed, 1.5)
    const steer = i.steer
    this.slipFront = (steer * moving - Math.atan2(this.vy + a * this.yawRate, vxs)) / s.slipFront
    this.slipRear = -Math.atan2(this.vy - b * this.yawRate, vxs) / s.slipRear
    const fyF = muY * nf * spread * latScaleF * tireCurve(this.slipFront)
    const fyR = muY * nr * spread * latScaleR * tireCurve(this.slipRear)

    // ---- 横滑り防止 ----
    let guard = 0
    this.escActive = false
    if (this.assists.esc && speed > 6) {
      // 目標: 切れ角どおりに曲がる速さを、タイヤの限界で頭打ちにしたもの
      const limit = (muY * (nf + nr) * 0.95) / speed
      const want = clamp((this.vx * Math.tan(steer)) / L, -limit, limit)
      const over = this.yawRate - want
      // 目標より速く回っている（または逆向きに回っている）ときだけ止める
      const spinning = Math.abs(this.yawRate) > Math.abs(want) || this.yawRate * want < 0
      if (spinning) {
        const k = this.driftHold > 0 ? 0.12 * (1 - this.driftHold) : 0.35 + 0.65 * s.esc
        // スポーツ系は、少し後ろが出るまでは介入しない
        const slack = (1 - s.esc) * 0.22
        const excess = Math.sign(over) * Math.max(0, Math.abs(over) - slack)
        guard = -k * 8 * excess
        this.escActive = Math.abs(excess) > 0.1 && k > 0.2
      }
    }
    // 高速での直進安定（車体まわりの空気が向きの変化を抑える）
    guard -= this.yawRate * speed * 0.006

    // ---- 進める ----
    const cos = Math.cos(steer)
    const sin = Math.sin(steer)
    const stop = brakeF + brakeR
    let force = driveF * cos + driveR + i.resist - fyF * sin * moving
    // ブレーキは止まる向きにだけ働き、行き過ぎて逆へ動かさない
    const free = this.vx + force * dt
    const braked = stop * dt
    const nextVx = Math.abs(free) <= braked && Math.sign(free || 1) === Math.sign(this.vx || free || 1) ? 0 : free - Math.sign(this.vx || free) * braked
    const axNow = (nextVx - this.vx) / dt
    const ayNow = fyF * cos + fyR
    // 横滑り中は、向きが変わった分だけ前後と横の速度が入れ替わる
    const vx = nextVx + this.vy * this.yawRate * dt
    let vy = this.vy + (ayNow - this.vx * this.yawRate) * dt
    // 慣性モーメント ÷ 車重 ≒ a·b（前後のタイヤの上に重さが載っている形）
    let yaw = this.yawRate + ((a * fyF * cos - b * fyR) / (a * b * 1.08) + guard) * dt
    // 低速（後退を含む）は切れ角どおりの幾何の式へ
    const w = this.vx < 0 ? 0 : clamp((speed - 2.2) / 2.8, 0, 1)
    if (w < 1) {
      const kin = (vx * Math.tan(steer)) / L
      const k = 1 - Math.exp(-22 * dt)
      const yawKin = this.yawRate + (kin - this.yawRate) * k
      const vyKin = this.vy + (kin * b - this.vy) * k
      yaw = yawKin + (yaw - yawKin) * w
      vy = vyKin + (vy - vyKin) * w
    }
    this.vx = vx
    this.vy = vy
    this.yawRate = yaw
    const lag = 1 - Math.exp(-dt / 0.09)
    this.ax += (clamp(axNow, -40, 40) - this.ax) * lag
    this.ay += (clamp(ayNow * w + vx * yaw * (1 - w), -40, 40) - this.ay) * lag
  }
}

/**
 * 二輪の旋回。ハンドルではなく車体の傾き（バンク）で曲がる。
 * 操作 → 目標の傾き → 傾きが追いつく（人が倒し込む速さ）→ 傾きの分だけ曲がる、の順。
 * 倒し込みに時間がかかるので四輪より早めに寝かせる必要があり、切り返しに重さが出る
 */
export class BikeDynamics {
  /** 傾き（rad。左がプラス）と傾く速さ */
  lean = 0
  leanRate = 0
  yawRate = 0
  wheelbase: number
  grip: number
  private wetScale = 1

  constructor(wheelbase: number, grip: number) {
    this.wheelbase = wheelbase
    this.grip = grip
  }

  reset(): void {
    this.lean = this.leanRate = this.yawRate = 0
  }

  /** v = 前向きの速度、steer = 切れ角（左がプラス）、wet = 路面の濡れ。yawRate と lean を進める */
  step(dt: number, v: number, steer: number, wet: number, handbrake: boolean): void {
    const speed = Math.abs(v)
    this.wetScale = wetGrip(wet, speed)
    const maxLat = this.grip * this.wetScale * (handbrake ? 0.6 : 1)
    const want = clamp((v * v * Math.tan(steer)) / this.wheelbase, -maxLat, maxLat)
    const target = Math.atan(want / GRAVITY)
    // 速いほど車輪の回る力で起き上がろうとし、倒し込みが重くなる
    const omega = 9.5 - Math.min(3, speed / 22)
    this.leanRate += (omega * omega * (target - this.lean) - 2 * omega * this.leanRate) * dt
    this.leanRate = clamp(this.leanRate, -3.4, 3.4)
    this.lean += this.leanRate * dt
    const byLean = speed > 0.5 ? (GRAVITY * Math.tan(this.lean)) / v : 0
    // 時速15km以下は足をついて曲がる（切れ角どおり）
    const kin = (v * Math.tan(steer)) / this.wheelbase
    const w = clamp((speed - 3) / 3, 0, 1)
    this.yawRate = kin + (byLean - kin) * w
  }

  /** 寝かせている間に使えるブレーキ・駆動の割合（摩擦円） */
  longitudinal(): number {
    const use = Math.min(0.96, (GRAVITY * Math.tan(Math.abs(this.lean))) / (this.grip * this.wetScale))
    return Math.sqrt(1 - use * use) * this.wetScale
  }
}
