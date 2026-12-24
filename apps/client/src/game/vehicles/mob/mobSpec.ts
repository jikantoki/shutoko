/**
 * MOB の車種ごとの運動特性（見た目の動きに使う値だけ）。
 *
 * ホイールベース・前輪の位置・トレッドは車両モデル（CarGeometry）の実寸から取り、
 * ここでは旋回半径の好み・最大舵角・操舵の速さ・ばねの柔らかさを車種の性格で決める。
 * シミュレーション（packages/shared/src/traffic.ts）の加減速・車間には影響しない。
 */

/** 車両モデルから要る分だけ（テストで本物のモデルを作らずに済むよう最小の形にする） */
export interface MobGeometryLike {
  wheelCenters: { x: number; z: number }[]
  wheelRadius: number
  leans: boolean
}

export interface MobSpec {
  /** 全長・全幅（m。VEHICLE_TYPES の値 = 当たり判定と同じ） */
  length: number
  width: number
  /** 車の中心から前車軸まで（m） */
  frontAxle: number
  /** ホイールベース（m。後ろ2軸の車は後2軸の中間まで） */
  wheelbase: number
  /** 前輪の左右間隔（m。二輪は 0） */
  track: number
  /** 前端から前車軸まで（m） */
  frontOverhang: number
  /** 左折・右折で前車軸が描きたい円の半径（m） */
  leftRadius: number
  rightRadius: number
  /** 曲がる前に外へ振る量（m。大型だけ） */
  swing: number
  /** 前輪の最大舵角（rad） */
  maxSteer: number
  /** 前輪の切れる速さ（rad/s。停止付近。速いほど遅くする） */
  steerRate: number
  /** 横加速度 1m/s² あたりのロール（rad）・前後加速度 1m/s² あたりのピッチ（rad） */
  rollGain: number
  pitchGain: number
  /** 車体のばねの固有角振動数（rad/s）と減衰比 */
  omega: number
  zeta: number
  /** 車線変更にかける時間の倍率と最短距離（m） */
  laneTime: number
  laneMin: number
  /** 曲がるとき内側へ傾く（二輪） */
  leans: boolean
}

type Class = 'kei' | 'compact' | 'sedan' | 'sport' | 'suv' | 'minivan' | 'truck' | 'bus' | 'bike' | 'bicycle'

const CLASS_OF: Record<string, Class> = {
  kei: 'kei', 'kei-wagon': 'kei', 'kei-truck': 'kei', 'kei-van': 'kei', 'kei-special': 'kei', 'kei-basic': 'kei',
  'kei-offroad': 'suv',
  'compact-car': 'compact', 'eco-car': 'compact',
  sedan: 'sedan', taxi: 'sedan', 'classic-sedan': 'sedan', matsuroku: 'sedan',
  'sport-sedan': 'sport', 'compact-sport': 'sport',
  minivan: 'minivan', 'luxury-minivan': 'minivan', 'one-box': 'minivan',
  truck: 'truck', bus: 'bus', bike: 'bike', moped: 'bike', mamachari: 'bicycle', 'sport-bicycle': 'bicycle',
}

const DEG = Math.PI / 180

/** [左折半径, 右折半径, 外振り, 最大舵角°, 操舵速度, ロール°/(m/s²), ピッチ°/(m/s²), 固有振動数Hz, 減衰比, 車線変更時間倍率, 車線変更の最短m] */
const TABLE: Record<Class, readonly number[]> = {
  kei: [5.6, 9.5, 0, 42, 1.5, 0.62, 0.42, 1.45, 0.42, 0.95, 13],
  compact: [6.0, 10, 0, 40, 1.4, 0.5, 0.36, 1.4, 0.45, 1.0, 14],
  sedan: [6.4, 11, 0, 39, 1.3, 0.45, 0.34, 1.3, 0.45, 1.0, 15],
  sport: [6.4, 11, 0, 37, 1.5, 0.28, 0.22, 1.75, 0.55, 0.92, 15],
  suv: [6.0, 10, 0, 40, 1.3, 0.7, 0.46, 1.3, 0.4, 1.05, 14],
  minivan: [6.6, 11, 0, 39, 1.2, 0.62, 0.42, 1.2, 0.42, 1.08, 16],
  truck: [8.6, 13, 1.0, 44, 0.9, 0.5, 0.26, 1.15, 0.4, 1.3, 24],
  bus: [9.6, 14, 1.3, 48, 0.85, 0.42, 0.22, 1.0, 0.4, 1.35, 27],
  bike: [5.0, 8.5, 0, 36, 1.8, 0, 0.3, 1.9, 0.5, 0.85, 11],
  bicycle: [3.6, 6, 0, 45, 1.8, 0, 0, 2, 0.6, 1, 8],
}

export function mobSpec(name: string, length: number, width: number, geo: MobGeometryLike): MobSpec {
  const t = TABLE[CLASS_OF[name] ?? 'sedan']
  let front = -Infinity
  for (const c of geo.wheelCenters) front = Math.max(front, c.x)
  let rear = 0, rearN = 0, track = 0
  for (const c of geo.wheelCenters) {
    if (c.x < front - 0.1) { rear += c.x; rearN++ } else track = Math.max(track, Math.abs(c.z) * 2)
  }
  if (!Number.isFinite(front)) front = length * 0.3
  rear = rearN ? rear / rearN : -front
  return {
    length, width,
    frontAxle: front,
    wheelbase: Math.max(0.6, front - rear),
    track,
    frontOverhang: Math.max(0, length / 2 - front),
    leftRadius: t[0], rightRadius: t[1], swing: t[2],
    maxSteer: t[3] * DEG, steerRate: t[4],
    rollGain: t[5] * DEG, pitchGain: t[6] * DEG,
    omega: t[7] * Math.PI * 2, zeta: t[8],
    laneTime: t[9], laneMin: t[10],
    leans: geo.leans,
  }
}

/** 左右前輪の舵角（アッカーマン）。steer は中央の舵角（プラス = 右）、side は右輪 +1・左輪 -1 */
export function ackermann(steer: number, wheelbase: number, track: number, side: number): number {
  if (track <= 0 || Math.abs(steer) < 1e-4) return steer
  const t = Math.tan(steer)
  // 右へ切ると右輪が内輪 = 半径が track/2 だけ小さく、舵角は大きくなる
  return Math.atan2(wheelbase * t, Math.max(0.2 * wheelbase, wheelbase - (side * track * t) / 2))
}
