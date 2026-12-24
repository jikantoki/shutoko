/**
 * パレットSW の基本寸法と、ボディ各面の曲面定義。
 *
 * 写真から読み取った要点（白車両を基準）:
 * - 全長 3.40m・全幅 1.48m・全高 1.735m・ホイールベース 2.40m の背高・幅狭な比率
 * - フロントオーバーハングは短く（前輪中心から鼻先まで約 0.45m）、ボンネットも短い
 * - フロントガラスは大きく立ち、ルーフはほぼ水平で後端まで長い
 * - リアゲートはほぼ垂直だが上ほど前に倒れ、リアガラス下端は中央が下がる
 * - 側面はドア中央が膨らみ、ベルトラインへ向けて絞り込み、サイドシルでも内へ回り込む
 * - 前後フェンダーはドアから滑らかに膨らみ、タイヤとの隙間は上部で約 6cm
 *
 * 側面・前面・後面・上面はすべて連続な関数で定義し、部品（ライト・グリル・
 * ハンドル・レール等）は同じ関数を参照して面に沿わせる。こうすると部品と
 * ボディの間に隙間や埋没が出ず、反射も面をまたいで連続する。
 */
import { clamp, curve, mix, smooth, type Pt } from './geometry.ts'

export const LENGTH = 3.4
export const WIDTH = 1.48
export const HEIGHT = 1.735
export const HALF_L = LENGTH / 2
export const HALF_W = WIDTH / 2
/** 車軸位置（後輪・前輪）。ホイールベース 2.40m */
export const WHEEL_X: readonly [number, number] = [-1.15, 1.25]
export const WHEEL_R = 0.29
/** 車軸の高さ（タイヤ半径 + 路面ぶんの浮かせ 0.035。CarFactory の WHEEL_LIFT と同じ） */
export const WHEEL_Y = WHEEL_R + 0.035
/** タイヤハウス開口の半径（横・縦）。旧 ARCH_SCALE 1.32 倍 = 0.383m は過大だった */
export const ARCH_RX = 0.362
export const ARCH_RY = 0.352

/** ベルトライン（窓の下端）の高さ。前へ向けてわずかに下がる */
export function beltY(x: number): number {
  return curve(
    [
      [-1.62, 1.055],
      [-0.9, 1.048],
      [0.2, 1.04],
      [0.9, 1.028],
      [1.35, 0.995],
      [1.62, 0.95],
    ],
    x,
  )
}

/** 側面の半幅。ドア中央で最大、上下と前後端で絞り込む */
export function sideZ(x: number, y: number): number {
  let z = curve(
    [
      [0.14, 0.622],
      [0.24, 0.678],
      [0.38, 0.726],
      [0.58, 0.74],
      [0.78, 0.734],
      [0.94, 0.706],
      [1.06, 0.684],
    ],
    y,
  )
  // 前後端の回り込み（コーナーの平面視の丸み）
  z *= 1 - 0.115 * smooth((x - 1.12) / 0.52) ** 2
  z *= 1 - 0.085 * smooth((-1.24 - x) / 0.4) ** 2
  // フェンダーの膨らみ（車軸の上あたりで外へ張る）
  for (const wx of WHEEL_X) {
    z += 0.02 * Math.exp(-(((x - wx) / 0.46) ** 2)) * Math.exp(-(((y - 0.6) / 0.34) ** 2))
  }
  // ショルダーのプレスライン（ベルトライン少し下の細い張り）
  z += 0.0085 * Math.exp(-(((y - 0.945) / 0.028) ** 2)) * smooth((1.45 - Math.abs(x + 0.05)) / 0.5)
  // ドア中央の膨らみ（側面を平面にしない）
  z += 0.009 * Math.exp(-(((x - 0.05) / 0.85) ** 2)) * Math.exp(-(((y - 0.62) / 0.3) ** 2))
  // ドア下部の彫り込み（サイドシルへ向けて面が落ちる）
  z -= 0.007 * Math.exp(-(((y - 0.4) / 0.09) ** 2)) * smooth((1.3 - Math.abs(x - 0.05)) / 0.6)
  return Math.min(z, HALF_W + 0.002)
}

/** 側面の下端。タイヤハウスでは楕円アーチに沿って上がる */
export function sideBottomY(x: number): number {
  let y = 0.195
  for (const wx of WHEEL_X) {
    const dx = (x - wx) / ARCH_RX
    if (Math.abs(dx) < 1) y = Math.max(y, WHEEL_Y + ARCH_RY * Math.sqrt(1 - dx * dx))
  }
  // 前後端はバンパー下端へ向けて少し上がる
  y += 0.05 * smooth((Math.abs(x) - 1.42) / 0.2)
  return y
}

/** 角丸矩形の内側で 1 になる重み（グリル等の凹み用） */
function roundedRectWeight(y: number, z: number, cy: number, cz: number, hy: number, hz: number, r: number): number {
  const dy = Math.abs(y - cy) - (hy - r)
  const dz = Math.abs(z - cz) - (hz - r)
  const d = Math.hypot(Math.max(dy, 0), Math.max(dz, 0)) + Math.min(Math.max(dy, dz), 0)
  return smooth((r - d) / (r * 1.6))
}

/** 下部グリル開口の中心と大きさ */
export const LOWER_GRILLE = { cy: 0.52, hy: 0.17, hz: 0.46 }
/** 上部グリルの中心と大きさ */
export const UPPER_GRILLE = { cy: 0.875, hy: 0.055, hz: 0.295 }
/** フォグランプ中心 */
export const FOG_Y = 0.365
export const FOG_Z = 0.545

/**
 * 前面の x。中央が張り出し、左右コーナーは大きく回り込む。
 * 下部グリル・上部グリル・フォグ・ヘッドライトの受け皿は面自体を凹ませて作る。
 */
export function frontX(y: number, z: number): number {
  let x = curve(
    [
      [0.14, 1.575],
      [0.24, 1.655],
      [0.4, 1.692],
      [0.62, 1.7],
      [0.8, 1.694],
      [0.92, 1.662],
      [1.0, 1.585],
    ],
    y,
  )
  const t = Math.abs(z) / HALF_W
  x -= 0.34 * t ** 14 * (0.25 + 0.75 * smooth((y - 0.12) / 0.4))
  // 凹み: 下部グリル（奥まった開口。上ほど広い台形）
  const lgT = clamp((y - (LOWER_GRILLE.cy - LOWER_GRILLE.hy)) / (2 * LOWER_GRILLE.hy), 0, 1)
  x -= 0.068 * roundedRectWeight(y, z, LOWER_GRILLE.cy, 0, LOWER_GRILLE.hy, LOWER_GRILLE.hz * mix(0.8, 1.04, lgT), 0.1)
  // 凹み: 上部グリル（浅い受け皿）
  x -= 0.026 * roundedRectWeight(y, z, UPPER_GRILLE.cy, 0, UPPER_GRILLE.hy, UPPER_GRILLE.hz, 0.05)
  // 凹み: フォグランプの受け皿
  for (const s of [-1, 1]) {
    const d = Math.hypot(y - FOG_Y, z - s * FOG_Z)
    x -= 0.034 * smooth((0.105 - d) / 0.07)
  }
  // 凹み: ヘッドライトの受け皿（左右）
  for (const s of [-1, 1]) {
    const d = Math.hypot((y - 0.868) / 0.125, (z - s * 0.5) / 0.245)
    x -= 0.02 * smooth((1.05 - d) / 0.45)
  }
  return x
}

/** 後面の x（負値）。ゲート中央が膨らみ、コーナーは前へ回り込む */
export function rearX(y: number, z: number): number {
  let x = -curve(
    [
      [0.14, 1.565],
      [0.26, 1.655],
      [0.46, 1.688],
      [0.72, 1.692],
      [1.0, 1.668],
      [1.3, 1.628],
      [1.62, 1.588],
    ],
    y,
  )
  const t = Math.abs(z) / HALF_W
  x += 0.26 * t ** 16 * (0.25 + 0.75 * smooth((y - 0.12) / 0.4))
  // ゲート中央の膨らみ
  x -= 0.02 * (1 - t * t) * smooth((y - 0.45) / 0.35) * (1 - smooth((y - 1.02) / 0.18))
  // ナンバープレートの凹部（右寄り）
  x += 0.03 * roundedRectWeight(y, z, 0.92, 0.19, 0.115, 0.2, 0.05)
  // ゲートハンドルの凹み（中央、ナンバー凹部の下）
  x += 0.022 * roundedRectWeight(y, z, 0.735, 0, 0.045, 0.085, 0.04)
  return x
}

/** ボンネット上面の高さ。中央が盛り上がり、前端はグリル上端へ落ちる */
export function hoodY(x: number, z: number): number {
  const base = curve(
    [
      [0.86, 1.045],
      [1.15, 1.022],
      [1.42, 0.992],
      [1.6, 0.955],
      [1.68, 0.905],
    ],
    x,
  )
  const t = clamp(Math.abs(z) / 0.66, 0, 1)
  return base - 0.078 * t ** 3 - 0.012 * (1 - t * t) * smooth((x - 1.3) / 0.3)
}

/** ルーフ上面。中央が緩やかに盛り上がり、前後端で落ちる */
export const ROOF_FRONT_X = 0.52
export const ROOF_REAR_X = -1.34
export const ROOF_HALF_W = 0.6
export function roofY(x: number, z: number): number {
  const t = clamp(Math.abs(z) / ROOF_HALF_W, 0, 1)
  let y = HEIGHT - 0.062 * t ** 2.4
  y -= 0.05 * smooth((x - (ROOF_FRONT_X - 0.22)) / 0.22) ** 2
  y -= 0.045 * smooth((ROOF_REAR_X + 0.2 - x) / 0.2) ** 2
  return y
}

/** フロントガラスの面。v=0 が下端（カウル）、v=1 が上端（ルーフ前端） */
export function windshield(u: number, v: number): Pt {
  const t = 2 * u - 1
  const x = mix(1.0, ROOF_FRONT_X + 0.04, v) + 0.045 * (1 - t * t) * Math.sin(Math.PI * v)
  const y = mix(1.035, 1.685, v)
  const z = t * mix(0.665, ROOF_HALF_W, v)
  return [x, y, z]
}

/** リアガラスの面。v=0 が下端、v=1 が上端。下端は中央が下がる */
export function rearWindow(u: number, v: number): Pt {
  const t = 2 * u - 1
  const yBot = 1.115 - 0.045 * (1 - t * t)
  const y = mix(yBot, 1.655, v)
  const x = mix(-1.6, -1.42, v) - 0.035 * (1 - t * t) * Math.sin(Math.PI * v) + 0.09 * t ** 4
  const z = t * mix(0.575, 0.545, v)
  return [x, y, z]
}

/**
 * 側面ガラスの面。u は前後（0=後端、1=前端寄り）、v は上下（0=ベルトライン、1=ルーフ際）。
 * 前端は A ピラーに沿って後ろへ倒れ、後端は D ピラーでほぼ垂直に落ちる。
 */
export const GLASS_REAR_X = -1.44
export const GLASS_FRONT_X = 0.94
export function sideGlass(side: number, u: number, v: number): Pt {
  const xBot = mix(GLASS_REAR_X, GLASS_FRONT_X, u)
  const xTop = mix(GLASS_REAR_X + 0.1, 0.58, u)
  const x = mix(xBot, xTop, Math.max(v, 0) ** 1.15)
  const y = mix(beltY(xBot) + 0.012, 1.662, v)
  const z = side * (mix(0.705, ROOF_HALF_W - 0.018, v) + 0.016 * Math.sin(Math.PI * v) * Math.sin(Math.PI * u))
  return [x, y, z]
}

/** 側面ガラスの u 座標変換: x（ベルトライン上）→ u */
export function glassU(x: number): number {
  return (x - GLASS_REAR_X) / (GLASS_FRONT_X - GLASS_REAR_X)
}

/**
 * 側面シートと前面／後面シートの継ぎ目 x。これより先へ側面を伸ばすと
 * バンパー面を突き抜けてタイヤに被る三角形の張り出しになるため、
 * 側面パネルはこの線で止める（下部コーナーは body.ts のコーナーパッチが埋める）。
 */
export function frontSeamX(y: number): number {
  return curve(
    [
      [0.3, 1.64],
      [0.55, 1.632],
      [0.7, 1.625],
      [0.85, 1.61],
      [1.0, 1.58],
      [1.1, 1.55],
    ],
    y,
  )
}
export function rearSeamX(y: number): number {
  return curve(
    [
      [0.3, -1.62],
      [0.55, -1.618],
      [0.75, -1.61],
      [0.95, -1.6],
      [1.1, -1.585],
    ],
    y,
  )
}
