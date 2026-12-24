/**
 * 軸入力の正規化（純粋関数。ブラウザなしでテストできる）。
 *
 * 機種ごとに違う入力範囲（-1〜1 / 0〜1 / 1〜-1 / 逆方向 / 左右非対称 /
 * アクセル・ブレーキ共通軸 / 不完全な最大入力 / 中立の微小なズレ）を
 * キャリブレーション値で吸収し、ゲーム側には常に
 * ステアリング -1〜1、ペダル 0〜1 で渡す。NaN・異常値は 0 に落とす。
 */

export const clamp = (x: number, lo: number, hi: number): number =>
  !Number.isFinite(x) ? 0 : x < lo ? lo : x > hi ? hi : x

export const clamp01 = (x: number): number => clamp(x, 0, 1)
export const clamp11 = (x: number): number => clamp(x, -1, 1)

/** 軸キャリブレーション。bipolar は min/center/max、unipolar は rest/full を使う */
export interface AxisCalibration {
  /** 左いっぱい（bipolar） */
  min?: number
  /** 中央・中立位置（bipolar / 共通軸） */
  center?: number
  /** 右いっぱい（bipolar） */
  max?: number
  /** 離した位置（unipolar ペダル） */
  rest?: number
  /** 最大まで踏んだ位置（unipolar ペダル） */
  full?: number
  /** 方向を反転する */
  invert?: boolean
}

/**
 * 双方向軸（ステアリング等）を -1〜1 にする。左右で範囲が違っても
 * center を境に別々に伸ばすので、非対称な操舵範囲・中心ズレを吸収できる。
 * min > max のような逆向き軸（1〜-1）もそのまま扱える。
 */
export function calibrateBipolar(raw: number, cal: AxisCalibration = {}): number {
  if (!Number.isFinite(raw)) return 0
  const center = cal.center ?? 0
  const min = cal.min ?? -1
  const max = cal.max ?? 1
  let v: number
  if (raw >= center) {
    const span = max - center
    v = span === 0 ? 0 : (raw - center) / span
  } else {
    const span = center - min
    v = span === 0 ? 0 : (raw - center) / span
  }
  if (cal.invert) v = -v
  return clamp11(v)
}

/**
 * 単方向軸（ペダル等）を 0〜1 にする。direction は軸が増える向きが
 * 踏み込みなら 1、減る向きなら -1（共通軸のブレーキ側・逆方向ペダル）。
 * rest/full があればそれを優先し、不完全な最大入力でも 1 に届く。
 */
export function calibrateUnipolar(raw: number, cal: AxisCalibration = {}, direction: 1 | -1 = 1): number {
  if (!Number.isFinite(raw)) return 0
  const rest = cal.rest ?? cal.center ?? (direction === 1 ? -1 : 1)
  const full = cal.full ?? (direction === 1 ? 1 : -1)
  const span = full - rest
  let v = span === 0 ? 0 : (raw - rest) / span
  if (cal.invert) v = 1 - v
  return clamp01(v)
}

/**
 * 内側・外側デッドゾーンと感度曲線（双方向）。
 * inner 以下は 0、outer 以上は最大、その間を 0〜1 に伸ばしてから
 * curve（>1 で中央が細かい）と linearity（1 で直線、0 で曲線そのまま）を混ぜる。
 */
export function shapeBipolar(
  v: number,
  opts: { inner?: number; outer?: number; curve?: number; linearity?: number; sensitivity?: number } = {},
): number {
  const inner = clamp(opts.inner ?? 0, 0, 0.9)
  const outer = clamp(opts.outer ?? 1, inner + 0.01, 1)
  const a = Math.abs(clamp11(v))
  if (a <= inner) return 0
  let x = clamp01((a - inner) / (outer - inner))
  const curve = opts.curve ?? 1
  if (curve !== 1) {
    const curved = Math.pow(x, curve)
    const lin = clamp01(opts.linearity ?? 0)
    x = curved * (1 - lin) + x * lin
  }
  return Math.sign(v) * clamp01(x * (opts.sensitivity ?? 1))
}

/** ペダル用（単方向）。deadzone 以下 0、maxAt 以上 1、gamma で踏み始めの細かさを変える */
export function shapeUnipolar(
  v: number,
  opts: { deadzone?: number; maxAt?: number; gamma?: number; sensitivity?: number } = {},
): number {
  const dz = clamp(opts.deadzone ?? 0, 0, 0.9)
  const maxAt = clamp(opts.maxAt ?? 1, dz + 0.01, 1)
  const x0 = clamp01(v)
  if (x0 <= dz) return 0
  let x = clamp01((x0 - dz) / (maxAt - dz))
  const gamma = opts.gamma ?? 1
  if (gamma !== 1) x = Math.pow(x, gamma)
  return clamp01(x * (opts.sensitivity ?? 1))
}

/** 円形デッドゾーン（スティック2軸）。半径で判定し、向きは保つ */
export function circularDeadzone(x: number, y: number, dz: number): { x: number; y: number } {
  const r = Math.hypot(x, y)
  if (!Number.isFinite(r) || r <= dz || r === 0) return { x: 0, y: 0 }
  const scaled = clamp01((r - dz) / (1 - dz)) / r
  return { x: clamp11(x * scaled), y: clamp11(y * scaled) }
}

/**
 * 時間基準のスムージング（フレームレートで感度が変わらない）。
 * tauMs = 目標へ約63%近づくまでの時間。0 なら素通し（ハンコン向け）。
 */
export function smoothToward(current: number, target: number, dtSec: number, tauMs: number): number {
  if (tauMs <= 0 || dtSec <= 0) return target
  const k = 1 - Math.exp(-dtSec / (tauMs / 1000))
  return current + (target - current) * k
}

/** 速度依存の感度倍率。speedSensitivity が大きいほど高速で鈍くなる */
export function speedSensitivityScale(speedKmh: number, speedSensitivity: number): number {
  if (speedSensitivity <= 0) return 1
  return 1 / (1 + speedSensitivity * Math.max(0, speedKmh) / 100)
}

/** 回転角度プリセット（物理ハンコンの回転角と、ゲーム側マッピングは別物として扱う） */
export const ROTATION_PRESETS = [180, 270, 360, 540, 720, 900, 1080, 1440] as const

/**
 * 物理回転角 → ゲーム側の最大入力角度への換算倍率。
 * 例: 物理900°でゲーム側を540°相当にしたい場合、入力を 900/540 倍して
 * 小さい回転で最大まで切れるようにする（逆も同様）。上限は呼び出し側で clamp する。
 */
export function rotationScale(physicalDeg: number, gameDeg: number): number {
  if (!(physicalDeg > 0) || !(gameDeg > 0)) return 1
  return clamp(physicalDeg / gameDeg, 0.25, 4)
}
