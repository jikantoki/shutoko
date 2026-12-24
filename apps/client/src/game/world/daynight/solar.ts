/**
 * 東京の太陽・月の軌道（解析的近似、割り当てなし）。
 *
 * 座標系（道路データ・Three.js 共通）:
 *   +x = 東、-z = 北、+z = 南、+y = 上。
 * 方位角は北を0度として時計回り（東90度・南180度・西270度）。
 * 方向ベクトルは方位角・高度から直接作るので、0/360度境界でも
 * 逆回転したり長さが0になったりしない。
 *
 * ゲーム内日付・季節はまだ無いため、代表日（春分付近、通日80）を
 * 既定とし、通日を渡せば季節差（日の出・南中高度・日没）が出る
 * 拡張可能な形にした。時刻は日本標準時（東経135度基準）として扱い、
 * 東京駅付近（原点 35.6795, 139.7625）の経度差と均時差を含める。
 * そのため南中は12時ちょうどではなく11時48分ごろ、日の出は5時52分ごろ、
 * 日没は17時45分ごろになる（現実の東京の春分付近とほぼ同じ）。
 * 現実の現在時刻には同期しない。ゲーム内時刻の進み方は従来どおり。
 */

export const TOKYO_LAT_DEG = 35.6795
export const TOKYO_LON_DEG = 139.7625
/** 日本標準時の基準経度 */
export const JST_MERIDIAN_DEG = 135
/** 代表日（春分付近）。季節を入れる場合は computeSky の第5引数で渡す */
export const DEFAULT_DAY_OF_YEAR = 80

const DEG = Math.PI / 180

export interface BodyPosition {
  /** 高度（度、地平線で0） */
  elevationDeg: number
  /** 方位角（度、北0・東90・南180・西270） */
  azimuthDeg: number
  /** 方向ベクトル（単位ベクトル。+x東・+y上・+z南） */
  x: number
  y: number
  z: number
}

export function createBodyPosition(): BodyPosition {
  return { elevationDeg: 0, azimuthDeg: 0, x: 0, y: 1, z: 0 }
}

/** 太陽赤緯（度）。Cooper の近似 */
export function solarDeclinationDeg(dayOfYear: number): number {
  return 23.45 * Math.sin(((284 + dayOfYear) / 365) * 2 * Math.PI)
}

/** 均時差（分）。真太陽時 = 平均太陽時 + 均時差 */
export function equationOfTimeMin(dayOfYear: number): number {
  const b = ((dayOfYear - 81) / 365) * 2 * Math.PI
  return 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)
}

/**
 * 時角・赤緯から高度・方位角・方向ベクトルを求める共通処理。
 * hourAngleDeg は南中で0、午前が負、午後が正（1時間で15度）。
 */
function bodyFromHourAngle(
  hourAngleDeg: number,
  declinationDeg: number,
  latDeg: number,
  out: BodyPosition,
): BodyPosition {
  const phi = latDeg * DEG
  const delta = declinationDeg * DEG
  const h = hourAngleDeg * DEG
  const sinEl =
    Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.cos(h)
  const el = Math.asin(Math.min(1, Math.max(-1, sinEl)))
  // 方位角（北基準・時計回り）。atan2 で全周を連続に扱う
  const az =
    Math.atan2(
      Math.sin(h),
      Math.cos(h) * Math.sin(phi) - Math.tan(delta) * Math.cos(phi),
    ) +
    Math.PI
  const cosEl = Math.cos(el)
  out.elevationDeg = el / DEG
  out.azimuthDeg = ((az / DEG) % 360 + 360) % 360
  out.x = cosEl * Math.sin(az)
  out.y = Math.sin(el)
  out.z = -cosEl * Math.cos(az)
  return out
}

/**
 * JST の時刻（0〜24）から太陽位置を求める。
 * 真太陽時 = JST + 4分×(経度−135) + 均時差。
 */
export function sunPosition(
  hourJst: number,
  dayOfYear: number,
  out: BodyPosition,
  latDeg = TOKYO_LAT_DEG,
  lonDeg = TOKYO_LON_DEG,
): BodyPosition {
  const solarHour =
    hourJst + (4 * (lonDeg - JST_MERIDIAN_DEG) + equationOfTimeMin(dayOfYear)) / 60
  const hourAngle = 15 * (solarHour - 12)
  return bodyFromHourAngle(hourAngle, solarDeclinationDeg(dayOfYear), latDeg, out)
}

/**
 * 月の位置。月齢・日付が無いゲーム仕様に合わせ、満月相当として
 * 太陽のほぼ反対側を回る（日没ごろ東から昇り、深夜に南中し、夜明けに沈む）。
 * 赤緯は太陽と逆符号寄りにし、地平線で張り付くような clamp はしないので
 * 高度・方位・方向はすべて連続に変化する。
 */
export function moonPosition(
  hourJst: number,
  dayOfYear: number,
  out: BodyPosition,
  latDeg = TOKYO_LAT_DEG,
  lonDeg = TOKYO_LON_DEG,
): BodyPosition {
  const solarHour =
    hourJst + (4 * (lonDeg - JST_MERIDIAN_DEG) + equationOfTimeMin(dayOfYear)) / 60
  const hourAngle = 15 * (solarHour - 12) + 180
  const declination = -solarDeclinationDeg(dayOfYear) * 0.7
  return bodyFromHourAngle(hourAngle, declination, latDeg, out)
}

/** 南中時刻（JST、時）。真太陽時12時になる JST */
export function solarNoonHour(dayOfYear: number, lonDeg = TOKYO_LON_DEG): number {
  return 12 - (4 * (lonDeg - JST_MERIDIAN_DEG) + equationOfTimeMin(dayOfYear)) / 60
}

/**
 * 日の出・日没時刻（JST、時）。太陽中心が地平線（高度0）に来る時刻。
 * 大気差・太陽半径（約-0.83度）は含めない近似。
 */
export function sunriseSunsetHours(
  dayOfYear: number,
  latDeg = TOKYO_LAT_DEG,
  lonDeg = TOKYO_LON_DEG,
): { sunrise: number; sunset: number } {
  const phi = latDeg * DEG
  const delta = solarDeclinationDeg(dayOfYear) * DEG
  const cosH = Math.min(1, Math.max(-1, -Math.tan(phi) * Math.tan(delta)))
  const halfDayHours = Math.acos(cosH) / DEG / 15
  const noon = solarNoonHour(dayOfYear, lonDeg)
  return { sunrise: noon - halfDayHours, sunset: noon + halfDayHours }
}
