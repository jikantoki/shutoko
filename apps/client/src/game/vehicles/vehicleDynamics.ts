/**
 * 自分の車の運動計算（四輪）。描画にも道路データにも依存しない。
 *
 * 前後2軸のタイヤが路面に出す力から、速さ・横滑り・向きの変わる速さを求める。
 *   - 車輪の回転: 軸ごとに車輪の速さを持ち、路面との速さの差（スリップ率）から前後の力を出す。
 *     駆動・ブレーキの力がタイヤの限界を越えた分だけ車輪が空転・ロックへ向かう
 *   - スリップ角: タイヤの変形が追いつくのに少し転がる距離が要る（緩和長）。切った瞬間に横力は出ない
 *   - 複合スリップ: スリップ率とスリップ角をまとめた1つの滑りの大きさで力の合計が決まり、
 *     滑っている向きに分かれる（摩擦楕円）。踏みすぎ・ロックで横力が自然に抜け、戻せば自然に戻る
 *   - 荷重移動: 加減速で前後の、旋回で左右の荷重が、足まわりの硬さに応じた遅れで移る。
 *     左右の偏りが大きい軸ほど横力が落ちる（荷重感度。前後のロール剛性の配分で曲がりやすさが変わる）
 *   - ABS・TCS・横滑り防止: 滑りすぎを抑え、初心者が普通に操作しても破綻しない。
 *     横滑り防止は実車と同じく出せる力に上限があり、車体の向きを直接決めることはしない
 *
 * 力はすべて「車重1kgあたり」（= 加速度 m/s²）で持つ。座標は前がプラス x、左がプラス y、
 * 左回りがプラス。時速15km以下はタイヤの式が不安定になるので、切れ角どおりに曲がる
 * 幾何の式へなめらかに切り替える
 */
import type { DynamicsSpec } from './dynamicsSpec.ts'

export const GRAVITY = 9.8

/** 駆動力だけに認める摩擦の割り増し。FF の発進が実車どおり大きく負けて爽快感をなくすのを防ぐ */
const DRIVE_GRIP_BONUS = 1.42
/** タイヤの力の形: sin(C·atan(B·x))。x = 1（最大のスリップ）でちょうど 1 になる */
const TIRE_C = 1.5
const TIRE_B = Math.tan(Math.PI / 2 / TIRE_C)
/** 前後の力が最大になるスリップ率 */
const SLIP_RATIO_PEAK = 0.1
/** スリップ率の分母の下限（m/s）。停止の近くで力が振動しない */
const SLIP_SPEED_MIN = 3
/** 左右の荷重の偏りで横力が落ちる強さ（荷重感度） */
const LOAD_SENSITIVITY = 0.5
/** 車輪1軸・エンジンと変速機の回る重さ（車重に対する比）。空転のしやすさを決める */
const WHEEL_MASS = 0.02
const ENGINE_MASS = 0.05

const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x)

/** 滑り（最大を出す量に対する比）→ タイヤの力（最大に対する比） */
export function tireCurve(x: number): number {
  return Math.sin(TIRE_C * Math.atan(TIRE_B * x))
}
/** tireCurve(x) ÷ x。x = 0 でも割れない（x は 0 以上） */
function tireSecant(x: number): number {
  return x < 1e-3 ? TIRE_C * TIRE_B : tireCurve(x) / x
}

/** 雨の日のグリップの割合（wet 0〜1）。速いほど水膜に乗って落ちる（22m/s = 時速80km から） */
export function wetGrip(wet: number, speed: number): number {
  const film = clamp((Math.abs(speed) - 22) / 45, 0, 1)
  return 1 - clamp(wet, 0, 1) * (0.24 + 0.16 * film * film * (3 - 2 * film))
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
  /** 駆動の強さ（m/s²。後退と、前進中のエンジンブレーキはマイナス） */
  drive: number
  /** ブレーキの強さ（m/s²。0以上） */
  brake: number
  handbrake: boolean
  /** 坂・空気抵抗など、車体に直接かかる前後の加速度（m/s²） */
  resist: number
  /** 路面の濡れ（0〜1） */
  wet: number
  /** 横風など、車体を横に押す加速度（m/s²。左がプラス） */
  side?: number
}

/** 1つの軸（左右のタイヤをまとめたもの）の状態 */
interface Axle {
  /** 車輪の速さと車の速さの差（m/s。プラス = 空転、マイナス = ロック気味） */
  slipV: number
  /** スリップ角（最大を出す角度に対する比。緩和長の分だけ遅れる） */
  lat: number
  /** 前後・横の滑りをまとめた大きさ */
  total: number
  fx: number
  fy: number
}
const axle = (): Axle => ({ slipV: 0, lat: 0, total: 0, fx: 0, fy: 0 })
const clearAxle = (a: Axle): void => { a.slipV = a.lat = a.total = a.fx = a.fy = 0 }

/**
 * 1軸分のタイヤの力を求めて車輪の速さを進める。drive・brake は軸にかかる力（m/s²）、
 * capX・capY は出せる最大の力、inertia は車輪と駆動系の回る重さ（車重に対する比）。
 * 車輪の速さは陰的に解くので、低速・大きな刻みでも振動しない
 */
function solveAxle(a: Axle, dt: number, v: number, drive: number, brake: number, capX: number, capY: number, inertia: number): void {
  const ref = Math.max(Math.abs(v), SLIP_SPEED_MIN)
  const sx = a.slipV / (ref * SLIP_RATIO_PEAK)
  const total = Math.hypot(sx, a.lat)
  const k = tireSecant(total)
  const stiff = (capX * k) / (ref * SLIP_RATIO_PEAK)
  const wheel = v + a.slipV
  // 空転して車輪だけ速く回ると、同じ出力でも力は減る（エンジンの出力には限りがある）
  const spun = a.slipV * Math.sign(drive) > 0 ? (ref + 2) / (ref + 2 + Math.abs(a.slipV)) : 1
  const dir = Math.abs(wheel) > 1e-4 ? Math.sign(wheel) : Math.sign(v)
  let next = (wheel * inertia + dt * (drive * spun - brake * dir + stiff * v)) / (inertia + dt * stiff)
  // ブレーキは車輪を止めるところまで（逆へは回さない）
  if (brake > Math.abs(drive) && next * dir < 0) next = 0
  a.slipV = clamp(next - v, -Math.abs(v) - 25, 25)
  a.fx = clamp(stiff * a.slipV, -capX, capX)
  a.fy = capY * k * a.lat
  a.total = total
}

export class VehicleDynamics {
  /** 前向き・左向きの速度（m/s） */
  vx = 0
  vy = 0
  /** 向きの変わる速さ（rad/s。左回りがプラス） */
  yawRate = 0
  /** 足まわりを通して伝わった加速度（m/s²。荷重移動と車体の姿勢に使う） */
  ax = 0
  ay = 0
  /** 前後のタイヤのスリップ角（最大を出す角度に対する比。1を越えると滑り出している） */
  get slipFront(): number { return this.front.lat }
  get slipRear(): number { return this.rear.lat }
  /** 前後・横を合わせたタイヤの滑り（1を越えると滑っている。空転・ロックも含む） */
  get skid(): number { return Math.max(this.front.total, this.rear.total) }
  /** 電子制御が働いているか（表示・音・振動用） */
  absActive = false
  tcsActive = false
  escActive = false
  readonly assists: DrivingAssists = { abs: true, tcs: true, esc: true }
  spec: DynamicsSpec
  wheelbase: number
  grip: number
  brakeMax: number
  /** 自分から滑らせている間（サイドブレーキ・踏み続けたドリフト）は横滑り防止を休ませる（秒） */
  private driftHold = 0
  /** 横滑り防止が目標にする向きの変わる速さ（車体の反応と同じくらい遅らせる） */
  private wanted = 0
  private readonly front = axle()
  private readonly rear = axle()

  /** wheelbase = 前後のタイヤの間隔（m）、grip = 横のグリップ（m/s²）、brakeMax = ブレーキの最大（m/s²） */
  constructor(spec: DynamicsSpec, wheelbase: number, grip: number, brakeMax: number) {
    this.spec = spec
    this.wheelbase = wheelbase
    this.grip = grip
    this.brakeMax = brakeMax
  }

  reset(): void {
    this.vx = this.vy = this.yawRate = this.ax = this.ay = 0
    clearAxle(this.front)
    clearAxle(this.rear)
    this.driftHold = this.wanted = 0
    this.absActive = this.tcsActive = this.escActive = false
  }

  step(dt: number, i: DynamicsInput): void {
    const s = this.spec
    const { front, rear } = this
    const L = this.wheelbase
    const a = L * (1 - s.frontWeight) // 重心から前輪まで
    const b = L * s.frontWeight
    const speed = Math.abs(this.vx)
    const wet = wetGrip(i.wet, speed)
    // 前後が同時に最大を出すことはなく、荷重の偏りでも落ちるので、定常旋回で PLAYER_CARS の grip に届くよう足す
    const muY = ((this.grip * 1.1) / GRAVITY) * wet
    // ブレーキの最大がそのまま縦のグリップになるようにする（ABSが介入しない乾いた直線で最大まで出る）
    const muX = (Math.max(this.brakeMax * 1.05, this.grip) / GRAVITY) * wet
    // ---- 荷重 ----
    const aero = s.downforce * this.vx * this.vx
    const shift = clamp((this.ax * s.cgHeight) / L, -3.2, 3.2)
    const nf = Math.max(1, GRAVITY * s.frontWeight + aero * 0.45 - shift)
    const nr = Math.max(1, GRAVITY * (1 - s.frontWeight) + aero * 0.55 + shift)
    // 左右の荷重移動。ロール剛性の高い軸ほど多く受け持ち、その軸の横力が落ちる
    const roll = (Math.abs(this.ay) * s.cgHeight) / s.track
    const tiltF = Math.min(0.5, (roll * s.rollFront) / nf)
    const tiltR = Math.min(0.5, (roll * (1 - s.rollFront)) / nr)
    const gripF = 1 - LOAD_SENSITIVITY * tiltF * tiltF
    const gripR = 1 - LOAD_SENSITIVITY * tiltR * tiltR

    // ---- スリップ角（緩和長の分だけ遅れて付いてくる） ----
    const moving = this.vx >= 0 ? 1 : -1
    const vxs = Math.max(speed, 1.5)
    const steer = i.steer
    const wantF = (steer * moving - Math.atan2(this.vy + a * this.yawRate, vxs)) / s.slipFront
    const wantR = -Math.atan2(this.vy - b * this.yawRate, vxs) / s.slipRear
    const relax = 1 - Math.exp((-dt * Math.max(9, speed)) / s.relaxation)
    front.lat += (wantF - front.lat) * relax
    rear.lat += (wantR - rear.lat) * relax
    const latF = Math.abs(front.lat) >= 1 ? 1 : tireCurve(Math.abs(front.lat))
    const latR = Math.abs(rear.lat) >= 1 ? 1 : tireCurve(Math.abs(rear.lat))

    // ---- ブレーキ ----
    const capF = muX * nf
    const capR = muX * nr
    // 荷重に比例して前後へ配る（電子制御の前後配分）
    let brakeF = (i.brake * nf) / (nf + nr)
    let brakeR = i.brake - brakeF
    // エンジンブレーキも同じタイヤの力を使う（ABS の余地から引く）
    const frontShare = s.drive === 'FF' ? 1 : s.drive === '4WD' ? s.frontDrive : 0
    const drag = Math.max(0, -i.drive * moving)
    this.absActive = false
    if (this.assists.abs) {
      // ABS は曲がる力を残すため、旋回中はブレーキを早めにゆるめる。後ろはより早く（向きが乱れないように）
      const limitF = capF * 0.97 * Math.sqrt(1 - 0.6 * latF * latF) / Math.max(1, Math.abs(front.lat)) - drag * frontShare
      const limitR = capR * 0.97 * Math.sqrt(1 - 0.88 * latR * latR) / Math.max(1, Math.abs(rear.lat)) - drag * (1 - frontShare)
      if (brakeF > limitF) { brakeF = Math.max(0, limitF); this.absActive = speed > 2 }
      if (brakeR > limitR) { brakeR = Math.max(0, limitR); this.absActive = speed > 2 }
    }
    if (i.handbrake) {
      // サイドブレーキ: 後輪だけを滑らせる（横力が抜けるのはタイヤの式の結果）。
      // 完全にロックさせると一気に回ってしまうので、上手な人が引き加減を合わせるように滑りを半ばに保つ
      const lock = -rear.slipV * moving / (Math.max(speed, SLIP_SPEED_MIN) * SLIP_RATIO_PEAK)
      brakeR = Math.max(brakeR, capR * 1.15 * clamp(2.6 - lock, 0, 1))
      this.driftHold = 0.9
    }

    // ---- 駆動 ----
    let driveF = i.drive * frontShare
    let driveR = i.drive * (1 - frontShare)
    // 旋回中は荷重の抜けた内側の車輪が先に空転する（差動制限の強い車ほど抜けにくい）
    const drvF = capF * (driveF * moving > 0 ? DRIVE_GRIP_BONUS * (1 - (1 - s.lsd) * 0.7 * tiltF) : 1)
    const drvR = capR * (driveR * moving > 0 ? DRIVE_GRIP_BONUS * (1 - (1 - s.lsd) * 0.7 * tiltR) : 1)
    this.tcsActive = false
    // 滑らせている間・横滑り防止の弱い車（スポーツ系）は、後輪の空転を多めに許す
    const loose = this.driftHold > 0 ? 1 : 1 - s.esc
    if (this.assists.tcs) {
      const maxF = drvF * 0.97 * Math.sqrt(1 - 0.72 * latF * latF)
      const maxR = drvR * 0.97 * Math.sqrt(1 - Math.max(0, 0.9 - 1.3 * loose) * latR * latR)
      if (Math.abs(driveF) > maxF) { driveF = maxF * Math.sign(driveF); this.tcsActive = true }
      if (Math.abs(driveR) > maxR) { driveR = maxR * Math.sign(driveR); this.tcsActive = true }
      // それでも空転が増えたら絞る
      const ref = Math.max(speed, SLIP_SPEED_MIN) * SLIP_RATIO_PEAK
      driveF *= clamp(1.9 - Math.abs(front.slipV) / ref, 0, 1)
      driveR *= clamp(1.9 + 1.4 * loose - Math.abs(rear.slipV) / ref, 0, 1)
    }

    // ---- タイヤの力 ----
    // 駆動の割り増しは前に進む力だけのもの。踏んだ分だけ曲がる力は本来の摩擦どおりに減る（後ろが出る・前がふくらむ）
    const pushF = Math.max(0, front.fx * moving) / drvF
    const pushR = Math.max(0, rear.fx * moving) / drvR
    const sideF = muY * nf * gripF * (1 - 0.2 * pushF * pushF)
    const sideR = muY * nr * gripR * (1 - 0.45 * pushR * pushR)
    // 駆動・ブレーキの値は車を加減速させる力なので、車輪と駆動系を一緒に回す・止める分をそれぞれの軸に足す
    const massF = WHEEL_MASS + ENGINE_MASS * frontShare
    const massR = WHEEL_MASS + ENGINE_MASS * (1 - frontShare)
    const push = driveF + driveR
    const pull = brakeF + brakeR
    solveAxle(front, dt, this.vx, driveF + massF * push, brakeF + massF * pull, drvF, sideF, massF)
    solveAxle(rear, dt, this.vx, driveR + massR * push, brakeR + massR * pull, drvR, sideR, massR)

    // ---- 横滑り防止 ----
    let guard = 0
    this.escActive = false
    const slide = Math.abs(rear.lat)
    // 滑らせながら踏み続けている間はドリフトとみなし、介入を待つ。アクセルを戻せば補助が戻る
    if (!i.handbrake) {
      // 後輪で押す車が、滑りながらカウンターを当てて踏んでいる = 自分でドリフトを保とうとしている
      const counter = steer * this.vy > 0 && Math.abs(steer) > 0.03
      const keep = slide > 1.1 && i.drive > 2 && (this.driftHold > 0 || (counter && s.drive === 'FR' && s.esc < 0.7 && wet > 0.9))
      this.driftHold = keep ? Math.max(this.driftHold, 0.45) : Math.max(0, this.driftHold - dt)
    }
    // 目標: 切れ角どおりに曲がる速さを、タイヤの限界で頭打ちにしたもの
    const limit = (muY * GRAVITY * 0.93) / Math.max(6, speed)
    const want = clamp((this.vx * Math.tan(steer)) / L, -limit, limit)
    this.wanted += (want - this.wanted) * (1 - Math.exp(-dt / 0.07))
    if (this.assists.esc && speed > 6) {
      const over = this.yawRate - this.wanted
      // 目標より速く回っている（または逆向きに回っている）ときだけ止める
      if (Math.abs(this.yawRate) > Math.abs(this.wanted) || this.yawRate * this.wanted < 0) {
        const k = this.driftHold > 0 ? 0.1 * (1 - this.driftHold) : 0.35 + 0.65 * s.esc
        // 少し後ろが出るまでは介入しない（スポーツ系ほど待つ）。後輪が限界を越えて滑るほど待たない
        const slack = 0.04 + (1 - s.esc) * 0.25 * clamp(2.4 - slide, 0, 1)
        const excess = Math.sign(over) * Math.max(0, Math.abs(over) - slack)
        // 1輪ずつのブレーキで出せる力には限りがある
        guard = -k * 10 * excess
        // 後輪が滑り、曲がる力より速く向きが変わっている（横滑り角が増え続けている）分も止める
        const spin = this.yawRate - this.ay / Math.max(6, speed)
        if (slide > 0.9 && spin * this.yawRate > 0) guard -= k * 7 * spin * Math.min(1, (slide - 0.9) * 2)
        guard = clamp(guard, -5.5 * wet, 5.5 * wet)
        this.escActive = Math.abs(excess) > 0.08 && k > 0.2
      }
      // ドリフト中でも、立て直せない角度（約32度）を越えてさらに回り続けるときだけ回転を弱める
      const angle = Math.abs(Math.atan2(this.vy, vxs))
      if (this.driftHold > 0 && angle > 0.55 && this.yawRate * this.vy < 0) guard -= clamp(this.yawRate * 5 * Math.min(1, (angle - 0.55) * 4), -3.5 * wet, 3.5 * wet)
    }
    // 高速での直進安定（車体まわりの空気が向きの変化を抑える）
    guard -= this.yawRate * speed * 0.006

    // ---- 進める ----
    const cos = Math.cos(steer)
    const sin = Math.sin(steer)
    const side = i.side ?? 0
    // 低速（ふつうの後退を含む）は切れ角どおりの幾何の式へ。スピンして後ろ向きに滑っている間はタイヤの式のまま
    const w = Math.max(this.vx < 0 ? 0 : clamp((speed - 2.2) / 2.8, 0, 1), clamp((Math.abs(this.vy) - 1.5) / 2, 0, 1))
    const axNow = front.fx * cos - front.fy * sin * w + rear.fx + i.resist
    const ayNow = front.fy * cos + front.fx * sin + rear.fy + side
    let vx = this.vx + axNow * dt
    // ブレーキだけで止まるときは 0 で止め、行き過ぎて逆へ動かさない
    if (pull > Math.abs(i.drive + i.resist) && (vx * this.vx < 0 || Math.abs(vx) < 0.06)) {
      vx = 0
      front.slipV = rear.slipV = 0
    }
    // 横滑り中は、向きが変わった分だけ前後と横の速度が入れ替わる
    vx += this.vy * this.yawRate * dt
    let vy = this.vy + (ayNow - this.vx * this.yawRate) * dt
    const inertia = a * b * s.yawInertia
    let yaw = this.yawRate + ((a * (front.fy * cos + front.fx * sin) - b * rear.fy) / inertia + guard) * dt
    if (w < 1) {
      const kin = (vx * Math.tan(steer)) / L
      const k = 1 - Math.exp(-22 * dt)
      const yawKin = this.yawRate + (kin - this.yawRate) * k
      const vyKin = this.vy + (kin * b - this.vy) * k
      yaw = yawKin + (yaw - yawKin) * w
      vy = vyKin + (vy - vyKin) * w
    }
    // 車輪の速さは車の速さとの差で持っているので、車が加減速した分を引く
    const dv = vx - this.vx
    front.slipV -= dv
    rear.slipV -= dv
    this.vx = vx
    this.vy = vy
    this.yawRate = yaw
    // 柔らかい足ほど、荷重が移りきるまで時間がかかる
    const lag = 1 - Math.exp((-dt * s.rideHz) / 0.13)
    this.ax += (clamp(axNow - i.resist, -40, 40) - this.ax) * lag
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
  /** 横のグリップをどれだけ使っているか（1 で限界の一歩手前を越える。音・振動用） */
  use = 0

  constructor(wheelbase: number, grip: number) {
    this.wheelbase = wheelbase
    this.grip = grip
  }

  reset(): void {
    this.lean = this.leanRate = this.yawRate = this.use = 0
  }

  /** v = 前向きの速度、steer = 切れ角（左がプラス）、wet = 路面の濡れ、side = 横風で押される加速度。yawRate と lean を進める */
  step(dt: number, v: number, steer: number, wet: number, handbrake: boolean, side = 0): void {
    const speed = Math.abs(v)
    this.wetScale = wetGrip(wet, speed)
    const maxLat = this.grip * this.wetScale * (handbrake ? 0.6 : 1)
    const want = clamp((v * v * Math.tan(steer)) / this.wheelbase, -maxLat, maxLat)
    const target = Math.atan((want + side * 0.4) / GRAVITY)
    // 速いほど車輪の回る力で起き上がろうとし、倒し込みが重くなる
    const omega = 9.5 - Math.min(3, speed / 22)
    this.leanRate += (omega * omega * (target - this.lean) - 2 * omega * this.leanRate) * dt
    this.leanRate = clamp(this.leanRate, -3.4, 3.4)
    this.lean += this.leanRate * dt
    this.use = Math.min(1.5, (GRAVITY * Math.tan(Math.abs(this.lean))) / maxLat) * 0.9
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
