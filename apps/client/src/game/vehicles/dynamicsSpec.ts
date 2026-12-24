/**
 * 車種ごとの運動性能の諸元（駆動方式・重心・荷重・タイヤ・足まわり・電子制御・トルク曲線）。
 *
 * 最高速・加速・グリップの基準は従来どおり CarFactory.ts の PLAYER_CARS が持ち、ここでは
 * 「その性能がどう出るか」を決める。数値は再現元の実車の公表値（車重・軸距・駆動方式・
 * 最大トルクの回転数）と、同じ形の車の一般的な値（重心の高さ・前後の重さの割合）から取った推定。
 * 描画に依存しないので Node からそのまま検証できる（tools/test-vehicle-dynamics.ts）
 */
import type { CarModel } from '@shutoko/shared'

/** 駆動方式（FR には荷台・床下エンジンの後輪駆動も含む。2W = 二輪） */
export type DriveLayout = 'FF' | 'FR' | '4WD' | '2W'

/** 変速機（変速の間の力の抜け方・音の性格） */
export type Transmission = 'at' | 'dct' | 'cvt' | 'seq'

export interface TorqueCurve {
  /** 最大トルクの回転数（redline に対する割合） */
  peak: number
  /** アイドリング付近のトルク（最大に対する割合。低速の粘り） */
  low: number
  /** redline でのトルク（最大に対する割合。高回転の伸び） */
  top: number
}

export interface DynamicsSpec {
  /** 車重（kg。衝突の計算にも使う） */
  mass: number
  drive: DriveLayout
  /** 前輪にかかる重さの割合 */
  frontWeight: number
  /** 重心の高さ（m） */
  cgHeight: number
  /** 左右のタイヤの間隔（m） */
  track: number
  /** 4WD の前輪へ送る力の割合 */
  frontDrive: number
  /**
   * タイヤが最大の横力を出すスリップ角（rad。前・後ろ）。小さいほど切り始めの反応が鋭い。
   * 前の方を大きくすると限界で外へふくらむ（アンダーステア。安定）
   */
  slipFront: number
  slipRear: number
  /** 足まわり: ばね上の固有振動数（Hz）と減衰比 */
  rideHz: number
  damping: number
  /** 1m/s² あたりの車体の傾き（rad。加減速で前後・旋回で左右） */
  pitchPerG: number
  rollPerG: number
  /** 横滑り防止の強さ（0〜1。小さいほど後輪を滑らせる余地が残る） */
  esc: number
  /** 速さの2乗に比例して増えるタイヤの荷重（m/s² ÷ (m/s)²。空力） */
  downforce: number
  /** 向きの変わりにくさ（ヨー慣性モーメント ÷ 車重·重心〜前後輪の距離の積）。1 前後。鼻先・荷室が重い車ほど大きい */
  yawInertia: number
  /** ロール剛性のうち前が受け持つ割合。大きいほど旋回で前の横力が先に落ち、外へふくらむ */
  rollFront: number
  /** タイヤの緩和長（m）。横力が立ち上がるまでに転がる距離。背の高いタイヤほど長い */
  relaxation: number
  /** 差動制限の強さ（0 = なし、1 = 左右直結）。旋回中に踏んだときの空転しにくさ */
  lsd: number
  /** 空気抵抗（全車共通の値に対する倍率。箱型ほど大きい） */
  drag: number
  /** 横風の受けやすさ（横風 × 走行風 1m²/s² あたりの m/s²） */
  windSide: number
  torque: TorqueCurve
  transmission: Transmission
}

const NA: TorqueCurve = { peak: 0.62, low: 0.68, top: 0.84 }
const TURBO: TorqueCurve = { peak: 0.42, low: 0.55, top: 0.72 }
const KEI_NA: TorqueCurve = { peak: 0.58, low: 0.62, top: 0.78 }

const BASE: DynamicsSpec = {
  mass: 1450, drive: 'FR', frontWeight: 0.54, cgHeight: 0.54, track: 1.55, frontDrive: 0,
  slipFront: 0.125, slipRear: 0.112, rideHz: 1.5, damping: 0.42, pitchPerG: 0.0028, rollPerG: 0.0045,
  esc: 0.8, downforce: 0, yawInertia: 1.05, rollFront: 0.58, relaxation: 0.42, lsd: 0.1, drag: 1, windSide: 0.002, torque: NA, transmission: 'at',
}
const KEI: DynamicsSpec = {
  ...BASE, mass: 850, drive: 'FF', frontWeight: 0.63, cgHeight: 0.56, track: 1.3, slipFront: 0.135, slipRear: 0.112,
  rideHz: 1.6, damping: 0.36, pitchPerG: 0.0036, rollPerG: 0.0066, esc: 0.9, yawInertia: 0.94, rollFront: 0.67, relaxation: 0.36, drag: 1.25, windSide: 0.0032, torque: KEI_NA, transmission: 'cvt',
}
const BIKE: DynamicsSpec = {
  ...BASE, mass: 240, drive: '2W', frontWeight: 0.5, cgHeight: 0.62, track: 0.1, rideHz: 2.2, damping: 0.5,
  pitchPerG: 0.006, rollPerG: 0, esc: 1, drag: 1, windSide: 0.0035, torque: { peak: 0.72, low: 0.45, top: 0.86 }, transmission: 'seq',
}

export const DYNAMICS: Record<CarModel, DynamicsSpec> = {
  sedan: BASE,
  'sedan-round': { ...BASE, mass: 1400 },
  // クラウンRS: FR・前後ほぼ50:50。踏めば後輪が出るが、普段は落ち着いている
  'sport-sedan': { ...BASE, yawInertia: 1.04, rollFront: 0.55, relaxation: 0.34, lsd: 0.45, drag: 0.9, mass: 1650, frontWeight: 0.52, cgHeight: 0.52, slipFront: 0.115, slipRear: 0.108, rideHz: 1.75, damping: 0.5, pitchPerG: 0.0022, rollPerG: 0.0034, esc: 0.6, downforce: 0.00012, torque: { peak: 0.68, low: 0.66, top: 0.9 } },
  // コンフォート: 柔らかい足で大きく傾き、ゆっくり向きが変わる
  'classic-sedan': { ...BASE, yawInertia: 1.16, rollFront: 0.6, relaxation: 0.55, lsd: 0, drag: 1.25, frontWeight: 0.55, cgHeight: 0.57, track: 1.45, slipFront: 0.15, slipRear: 0.13, rideHz: 1.15, damping: 0.28, pitchPerG: 0.0048, rollPerG: 0.0085, torque: { peak: 0.55, low: 0.74, top: 0.72 } },
  // MAZDA6: FFだが荷重の乗せ方が素直
  matsuroku: { ...BASE, yawInertia: 1.02, rollFront: 0.63, relaxation: 0.36, lsd: 0.2, drag: 0.92, mass: 1550, drive: 'FF', frontWeight: 0.6, cgHeight: 0.53, slipFront: 0.12, slipRear: 0.106, rideHz: 1.65, damping: 0.48, pitchPerG: 0.0024, rollPerG: 0.0038, esc: 0.7, torque: { peak: 0.6, low: 0.74, top: 0.86 } },
  // スイフトスポーツ: 軽くて鼻先が鋭い。ターボで中回転が太い。アクセルを戻すと内へ巻き込む
  'compact-sport': { ...BASE, yawInertia: 0.92, rollFront: 0.64, relaxation: 0.3, lsd: 0.45, drag: 1.1, mass: 1020, drive: 'FF', frontWeight: 0.61, cgHeight: 0.52, track: 1.51, slipFront: 0.108, slipRear: 0.104, rideHz: 1.95, damping: 0.5, pitchPerG: 0.0022, rollPerG: 0.0034, esc: 0.5, torque: TURBO, transmission: 'dct' },
  // プリウス: モーターで発進から太く、上は伸びない
  'eco-car': { ...BASE, rollFront: 0.65, relaxation: 0.4, drag: 0.8, mass: 1380, drive: 'FF', frontWeight: 0.61, cgHeight: 0.53, slipFront: 0.138, slipRear: 0.114, torque: { peak: 0.2, low: 1, top: 0.6 }, transmission: 'cvt', esc: 0.95 },
  'compact-car': { ...BASE, yawInertia: 0.98, rollFront: 0.65, relaxation: 0.38, drag: 1.25, windSide: 0.003, mass: 1080, drive: 'FF', frontWeight: 0.61, cgHeight: 0.6, track: 1.44, slipFront: 0.14, slipRear: 0.115, damping: 0.36, pitchPerG: 0.0036, rollPerG: 0.0066, torque: KEI_NA, transmission: 'cvt', esc: 0.9 },
  kei: KEI,
  'kei-round': KEI,
  'kei-wagon': { ...KEI, yawInertia: 1, rollFront: 0.68, drag: 1.45, windSide: 0.0042, mass: 950, cgHeight: 0.66, slipFront: 0.142, rideHz: 1.45, rollPerG: 0.0086 },
  // 軽トラ: 荷台が空だと後ろが軽い後輪駆動。雨の発進で後輪が暴れやすい
  'kei-truck': { ...KEI, yawInertia: 0.9, rollFront: 0.63, relaxation: 0.4, drag: 1.5, windSide: 0.003, mass: 800, drive: 'FR', frontWeight: 0.58, cgHeight: 0.62, slipFront: 0.145, slipRear: 0.126, rideHz: 2.1, damping: 0.3, rollPerG: 0.006, esc: 0.45, transmission: 'at', torque: { peak: 0.5, low: 0.72, top: 0.7 } },
  'kei-van': { ...KEI, yawInertia: 1.05, rollFront: 0.6, relaxation: 0.4, drag: 1.45, windSide: 0.0042, mass: 950, drive: 'FR', frontWeight: 0.54, cgHeight: 0.7, slipFront: 0.145, slipRear: 0.124, rideHz: 1.7, rollPerG: 0.0088, esc: 0.7, transmission: 'at', torque: { peak: 0.5, low: 0.72, top: 0.7 } },
  // ジムニー: 背が高く揺れるが4輪で掻くので雨・坂に強い
  'kei-offroad': { ...KEI, yawInertia: 1.05, rollFront: 0.58, relaxation: 0.55, lsd: 0.3, drag: 1.45, windSide: 0.0036, mass: 1040, drive: '4WD', frontWeight: 0.55, frontDrive: 0.48, cgHeight: 0.72, slipFront: 0.155, slipRear: 0.138, rideHz: 1.3, damping: 0.3, pitchPerG: 0.005, rollPerG: 0.0098, esc: 0.8, transmission: 'at', torque: { ...TURBO, peak: 0.5 } },
  'kei-special': { ...KEI, yawInertia: 0.9, rollFront: 0.65, relaxation: 0.32, lsd: 0.2, mass: 880, cgHeight: 0.53, slipFront: 0.122, slipRear: 0.108, rideHz: 1.8, damping: 0.42, rollPerG: 0.0052, esc: 0.7, torque: { peak: 0.45, low: 0.5, top: 0.78 } },
  'kei-basic': { ...KEI, mass: 820, cgHeight: 0.53 },
  minivan: { ...BASE, yawInertia: 1.14, rollFront: 0.62, relaxation: 0.46, drag: 1.2, windSide: 0.0032, mass: 1800, drive: 'FF', frontWeight: 0.58, cgHeight: 0.68, slipFront: 0.148, slipRear: 0.12, rideHz: 1.3, damping: 0.36, pitchPerG: 0.0038, rollPerG: 0.0074, esc: 0.95, torque: { peak: 0.6, low: 0.7, top: 0.76 }, transmission: 'cvt' },
  'luxury-minivan': { ...BASE, yawInertia: 1.2, rollFront: 0.62, relaxation: 0.48, drag: 1.15, windSide: 0.003, mass: 2100, drive: 'FF', frontWeight: 0.58, cgHeight: 0.7, slipFront: 0.15, slipRear: 0.12, rideHz: 1.1, damping: 0.4, pitchPerG: 0.0036, rollPerG: 0.0068, esc: 1 },
  // ハイエース: 重くて背の高い後輪駆動。ディーゼルで低回転から太い
  'one-box': { ...BASE, yawInertia: 1.25, rollFront: 0.6, relaxation: 0.5, lsd: 0, drag: 1.35, windSide: 0.0036, mass: 1950, drive: 'FR', frontWeight: 0.56, cgHeight: 0.8, track: 1.47, slipFront: 0.155, slipRear: 0.13, rideHz: 1.55, damping: 0.32, pitchPerG: 0.0042, rollPerG: 0.0082, esc: 0.85, torque: { peak: 0.45, low: 0.72, top: 0.6 } },
  taxi: { ...BASE, yawInertia: 1.05, rollFront: 0.64, relaxation: 0.45, drag: 1.2, windSide: 0.0028, mass: 1500, drive: 'FF', frontWeight: 0.6, cgHeight: 0.62, slipFront: 0.145, slipRear: 0.118, rideHz: 1.25, damping: 0.36, pitchPerG: 0.0036, rollPerG: 0.007, esc: 0.95, torque: { peak: 0.25, low: 0.95, top: 0.62 }, transmission: 'cvt' },
  // クーペ: 5.0L V8 の後輪駆動。低い重心と太い後輪。踏みすぎると後ろが出る
  coupe: { ...BASE, yawInertia: 0.95, rollFront: 0.53, relaxation: 0.28, lsd: 0.7, drag: 0.85, windSide: 0.0015, mass: 1350, frontWeight: 0.51, cgHeight: 0.47, track: 1.6, slipFront: 0.104, slipRear: 0.1, rideHz: 2.05, damping: 0.55, pitchPerG: 0.0018, rollPerG: 0.0026, esc: 0.45, downforce: 0.0003, torque: { peak: 0.62, low: 0.74, top: 0.9 }, transmission: 'dct' },
  bike: BIKE,
  'super-bike': { ...BIKE, pitchPerG: 0.0022 },
  moped: { ...BIKE, mass: 85, cgHeight: 0.6, rideHz: 1.9, damping: 0.35, torque: { peak: 0.7, low: 0.5, top: 0.8 }, transmission: 'cvt' },
}

/** 回転数（redline に対する割合 0〜1）でのトルク（最大 = 1）。3点を通るなめらかな山 */
export function torqueAt(t: TorqueCurve, x: number): number {
  if (x <= t.peak) {
    const u = Math.max(0, Math.min(1, x / t.peak))
    return t.low + (1 - t.low) * (1 - (1 - u) * (1 - u))
  }
  const u = Math.min(1.2, (x - t.peak) / (1 - t.peak))
  return 1 - (1 - t.top) * u * u
}
