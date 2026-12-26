/**
 * 時刻から「太陽・月の位置、空の色、光の色と強さ、影の強さ」を計算する。
 *
 * 太陽・月は東京（原点 35.6795, 139.7625）の実際の軌道を解析近似で求める
 * （daynight/solar.ts）。日付は season.ts の設定（既定は現実の日付に同期、
 * 春固定・手動指定も可）で決まり、日の出・南中高度・日没が季節で変わる。
 * 春分付近では日の出5時52分ごろ・南中11時48分ごろ（高度約54度）・日没17時45分ごろ。
 *
 * 連続性の要点（実測と変更前後比較は docs/r2-muse-daynight.md）:
 * - すべての係数は太陽高度の滑らかな関数で、朝/昼/夕/夜の段階切替はない。
 * - 太陽光と月光は独立に計算し、どちらも0になる薄明の帯
 *   （太陽高度-1.5〜-2度）でのみ主光源の方向を切り替える。
 *   従来は明るさ比較で切り替え、影の向きが1フレームで約165度跳んでいた。
 * - 光の色は太陽・月の寄与で重み付けして混ぜるので、交代時も跳ばない。
 * - 表示時刻の補間は daynight/clock.ts（サーバー時刻と分離）。
 */
import * as THREE from 'three'
import { twilightFactor } from './natureMath.ts'
import {
  DEFAULT_DAY_OF_YEAR,
  createBodyPosition,
  moonPosition,
  sunPosition,
  type BodyPosition,
} from './daynight/solar.ts'
import { DisplayClock, wrapHour } from './daynight/clock.ts'
import { bloomFactor, currentDayOfYear } from './season.ts'

export { wrapHour, hourDelta, DisplayClock } from './daynight/clock.ts'
export {
  DEFAULT_DAY_OF_YEAR,
  TOKYO_LAT_DEG,
  TOKYO_LON_DEG,
  solarNoonHour,
  sunriseSunsetHours,
  sunPosition,
  moonPosition,
  createBodyPosition,
  type BodyPosition,
} from './daynight/solar.ts'

export interface SkyState {
  hour: number
  /** 季節の通日（1〜365。season.ts の設定で決まる。太陽軌道・開花の基準） */
  dayOfYear: number
  /** サクラの開花度 0〜1（season.ts の山。花色・花びらの量に使う） */
  bloom: number
  /** 太陽の方向（単位ベクトル。+x東・+y上・+z南） */
  sunDir: THREE.Vector3
  /** 太陽高度（度、地平線で0） */
  sunElevationDeg: number
  /** 太陽方位角（度、北0・東90・南180・西270） */
  sunAzimuthDeg: number
  /** 月高度（度） */
  moonElevationDeg: number
  /** 0 = 昼、1 = 夜（太陽高度-9〜-1度で滑らかに遷移） */
  night: number
  /** 0 = 夜、1 = 昼（太陽高度-6〜18度で滑らかに遷移） */
  day: number
  /** 夕焼け・朝焼けの強さ（太陽高度-7〜14度で山型） */
  sunset: number
  /** ゴールデンアワー（太陽高度-2〜16度で山型、影が長く暖色） */
  goldenHour: number
  /** ブルーアワー（日没直後・夜明け前）の強さ 0〜1。沈んだ後の深い青と残照 */
  twilight: number
  /** 街灯・窓明かり・看板が点く度合い 0〜1（太陽高度2〜-4度で点灯） */
  cityLights: number
  /** 星の見え方 0〜1（夜・雲量で決まる） */
  stars: number
  zenith: THREE.Color
  horizon: THREE.Color
  /** 主な光（太陽か月）の方向・色・強さ。影はこの方向と逆向きに伸びる */
  lightDir: THREE.Vector3
  lightColor: THREE.Color
  lightIntensity: number
  /** 太陽光だけの強さ（月光と独立。薄明の交代を他担当が読めるように） */
  sunIntensity: number
  /** 月光だけの強さ */
  moonIntensity: number
  /**
   * 影の濃さの目安 0〜1（直射光と拡散光の比）。
   * 曇天・雨天・薄明では下がり、主光源交代時は0付近を通る。
   */
  shadowStrength: number
  /** 直射光の割合 0〜1（1=快晴の昼、0=曇天・夜の拡散光のみ） */
  directRatio: number
  hemiSky: THREE.Color
  hemiGround: THREE.Color
  hemiIntensity: number
  fog: THREE.Color
  /** 空に描く太陽の色（沈んでいれば黒） */
  sunDisc: THREE.Color
  /** 雲の量 0 = 快晴、1 = 雨雲で全面 */
  cloud: number
  /** 雨の強さ 0〜1（路面の濡れ・雨粒・霧の濃さに使う） */
  rain: number
  /** 月の方向（夜に空へ月を描く用） */
  moonDir: THREE.Vector3
  /** 月の明るさ 0〜1（雲で隠れると下がる） */
  moon: number
}

export function createSkyState(): SkyState {
  return {
    hour: 0,
    dayOfYear: DEFAULT_DAY_OF_YEAR,
    bloom: 0,
    sunDir: new THREE.Vector3(),
    sunElevationDeg: -90,
    sunAzimuthDeg: 0,
    moonElevationDeg: -90,
    night: 1,
    day: 0,
    sunset: 0,
    goldenHour: 0,
    twilight: 0,
    cityLights: 1,
    stars: 0,
    zenith: new THREE.Color(),
    horizon: new THREE.Color(),
    lightDir: new THREE.Vector3(0, 1, 0),
    lightColor: new THREE.Color(),
    lightIntensity: 0,
    sunIntensity: 0,
    moonIntensity: 0,
    shadowStrength: 0,
    directRatio: 0,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 1,
    fog: new THREE.Color(),
    sunDisc: new THREE.Color(),
    cloud: 0,
    rain: 0,
    moonDir: new THREE.Vector3(0, 1, 0),
    moon: 0,
  }
}

/** 5次スムースステップ（両端で1階・2階微分が0。係数の折れ目を作らない） */
const smoother = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * t * (t * (t * 6 - 15) + 10)
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

// 色（リニア）
const NIGHT_ZENITH = new THREE.Color(0.004, 0.006, 0.018)
const NIGHT_HORIZON = new THREE.Color(0.05, 0.04, 0.075)
const DAY_ZENITH = new THREE.Color(0.05, 0.16, 0.52)
const DAY_HORIZON = new THREE.Color(0.42, 0.54, 0.72)
const SUNSET_ZENITH = new THREE.Color(0.16, 0.18, 0.4)
const SUNSET_HORIZON = new THREE.Color(0.95, 0.42, 0.16)
const SUN_DAY = new THREE.Color(1, 0.96, 0.9)
const SUN_LOW = new THREE.Color(1, 0.5, 0.22)
const MOON = new THREE.Color(0.62, 0.7, 1)
const HEMI_SKY_NIGHT = new THREE.Color(0.29, 0.35, 0.53)
const HEMI_SKY_DAY = new THREE.Color(0.55, 0.65, 0.85)
const HEMI_GROUND_NIGHT = new THREE.Color(0.14, 0.1, 0.07)
const HEMI_GROUND_DAY = new THREE.Color(0.34, 0.3, 0.25)
const SUNSET_HEMI_SKY = new THREE.Color(0.3, 0.32, 0.55)
const SUNSET_HEMI_GROUND = new THREE.Color(0.42, 0.24, 0.14)
// ブルーアワー: 天頂は深い青、地平線は青に橙の残照が混ざる
const BLUEHOUR_ZENITH = new THREE.Color(0.008, 0.022, 0.1)
const BLUEHOUR_HORIZON = new THREE.Color(0.06, 0.095, 0.26)
const BLUEHOUR_HEMI_SKY = new THREE.Color(0.2, 0.26, 0.48)
const BLUEHOUR_HEMI_GROUND = new THREE.Color(0.2, 0.14, 0.12)
// 薄明で直射光が消えた瞬間の光色（太陽の橙と月の青の橋渡し）
const TWILIGHT_LIGHT = new THREE.Color(0.45, 0.42, 0.62)
// 夜の霧に混ざる都市の光のにじみ（ナトリウム灯と窓明かりの暖色）
const FOG_NIGHT_CITY = new THREE.Color(0.085, 0.052, 0.03)

// 曇り・雨の空（彩度を落として灰色へ寄せる）
const CLOUD_ZENITH_DAY = new THREE.Color(0.16, 0.19, 0.24)
const CLOUD_HORIZON_DAY = new THREE.Color(0.38, 0.41, 0.45)
const RAIN_ZENITH_DAY = new THREE.Color(0.11, 0.13, 0.17)
const RAIN_HORIZON_DAY = new THREE.Color(0.3, 0.33, 0.37)
const CLOUD_ZENITH_NIGHT = new THREE.Color(0.012, 0.014, 0.022)
const CLOUD_HORIZON_NIGHT = new THREE.Color(0.055, 0.05, 0.06)
const GREY = new THREE.Color()
const TMP_COLOR = new THREE.Color()

// 作業用（毎フレーム確保しない）
const SUN_POS: BodyPosition = createBodyPosition()
const MOON_POS: BodyPosition = createBodyPosition()

/**
 * cloud / rain は 0〜1 のなめらかな値（天候の切り替えを数秒かけて混ぜるため）。
 * 省略すれば快晴。dayOfYear は季節（1〜365）。省略時は season.ts の
 * 現在設定（既定は現実の日付に同期）を使うので、呼び出し側が渡さなくても
 * 日の出・南中高度・日没が季節で変わる（2026-12-26 P1）。
 * hour は有限でない値を渡されても NaN を伝播させない（12時として扱う）。
 */
export function computeSky(
  hour: number,
  out: SkyState,
  cloud = 0,
  rain = 0,
  dayOfYear = currentDayOfYear(),
): SkyState {
  out.dayOfYear = dayOfYear
  out.bloom = bloomFactor(dayOfYear)
  out.cloud = clamp01(Number.isFinite(cloud) ? cloud : 0)
  out.rain = clamp01(Number.isFinite(rain) ? rain : 0)
  const h = Number.isFinite(hour) ? wrapHour(hour) : 12
  out.hour = h

  sunPosition(h, dayOfYear, SUN_POS)
  moonPosition(h, dayOfYear, MOON_POS)
  out.sunDir.set(SUN_POS.x, SUN_POS.y, SUN_POS.z)
  out.moonDir.set(MOON_POS.x, MOON_POS.y, MOON_POS.z)
  const el = SUN_POS.elevationDeg
  out.sunElevationDeg = el
  out.sunAzimuthDeg = SUN_POS.azimuthDeg
  out.moonElevationDeg = MOON_POS.elevationDeg

  // 時間帯係数はすべて太陽高度の連続関数（段階切替なし）
  out.day = smoother(-6, 18, el)
  out.night = 1 - smoother(-9, -1, el)
  out.sunset = smoother(-7, 1, el) * (1 - smoother(3, 14, el))
  out.goldenHour = smoother(-2, 2, el) * (1 - smoother(6, 16, el))
  // ブルーアワーは夕焼けと重ならず、太陽が沈んだ後（昇る前）に立つ
  out.twilight = twilightFactor(out.sunDir.y)
  // 街灯・窓明かりは日没前（高度2度）から点き始め、薄明のうちに全点灯。
  // 夜明けは逆に、日の出直前まで点いたまま消えていく
  out.cityLights = 1 - smoother(-4, 2, el)
  out.stars = out.night * (1 - out.cloud) * (1 - out.twilight * 0.7)

  out.zenith.copy(NIGHT_ZENITH).lerp(DAY_ZENITH, out.day).lerp(SUNSET_ZENITH, out.sunset * 0.5)
  out.horizon.copy(NIGHT_HORIZON).lerp(DAY_HORIZON, out.day).lerp(SUNSET_HORIZON, out.sunset)
  if (out.twilight > 0) {
    out.zenith.lerp(BLUEHOUR_ZENITH, out.twilight * 0.65)
    out.horizon.lerp(BLUEHOUR_HORIZON, out.twilight * 0.72)
  }
  if (out.cloud > 0) {
    // 曇り: 青を灰色へ寄せ、夕焼けは雲に隠れて弱まる。雨はさらに暗く青灰色に
    GREY.copy(CLOUD_ZENITH_NIGHT).lerp(CLOUD_ZENITH_DAY, out.day).lerp(RAIN_ZENITH_DAY, out.rain * out.day)
    out.zenith.lerp(GREY, out.cloud * 0.92)
    GREY.copy(CLOUD_HORIZON_NIGHT).lerp(CLOUD_HORIZON_DAY, out.day).lerp(RAIN_HORIZON_DAY, out.rain * out.day)
    out.horizon.lerp(GREY, out.cloud * 0.9)
  }

  // ---- 直射光（太陽と月を独立に計算する） ----
  // 雲量が増えるほど直射は弱く、雨ではさらに弱まる。拡散光（半球光）は
  // それほど落とさないので、曇天では影だけが自然に薄くなる
  const directCloud = 1 - 0.92 * out.cloud
  const directRain = 1 - 0.35 * out.rain
  // 太陽光: 高度-1.5度で0、10度でほぼ全開。地平線際は大気で弱く暖色
  const sunShape = Math.pow(smoother(-1.5, 10, el), 0.65)
  out.sunIntensity = 3.3 * sunShape * directCloud * directRain
  // 月光: 月高度で決まり、太陽が-2度より下に沈むまでは出さない。
  // これで主光源の交代が「どちらも0」の薄明の帯で起き、影が跳ばない
  const moonShape = smoother(-2, 14, MOON_POS.elevationDeg)
  const moonGate = 1 - smoother(-8, -2, el)
  out.moonIntensity = 0.5 * moonShape * moonGate * (1 - 0.85 * out.cloud) * (1 - 0.3 * out.rain)
  out.moon = smoother(-3, 8, MOON_POS.elevationDeg) * out.night * (1 - out.cloud)

  // 主光源の方向: 太陽高度-1.75度を境に切り替える。この帯では
  // sunIntensity も moonIntensity も0なので、影・光量は連続なまま
  if (el > -1.75) out.lightDir.copy(out.sunDir)
  else out.lightDir.copy(out.moonDir)
  out.lightIntensity = out.sunIntensity + out.moonIntensity
  // 光色は寄与の重み付け。両方0の帯では薄明色を橋渡しにして跳ばせない
  const eps = 0.02
  TMP_COLOR.copy(SUN_LOW).lerp(SUN_DAY, smoother(0, 18, el))
  const wSum = 1 / (out.lightIntensity + eps)
  out.lightColor.setRGB(
    (TMP_COLOR.r * out.sunIntensity + MOON.r * out.moonIntensity + TWILIGHT_LIGHT.r * eps) * wSum,
    (TMP_COLOR.g * out.sunIntensity + MOON.g * out.moonIntensity + TWILIGHT_LIGHT.g * eps) * wSum,
    (TMP_COLOR.b * out.sunIntensity + MOON.b * out.moonIntensity + TWILIGHT_LIGHT.b * eps) * wSum,
  )

  out.hemiSky.copy(HEMI_SKY_NIGHT).lerp(HEMI_SKY_DAY, out.day)
  out.hemiGround.copy(HEMI_GROUND_NIGHT).lerp(HEMI_GROUND_DAY, out.day)
  if (out.sunset > 0) {
    // 夕方の照り返し: 空側は青紫に沈み、地面側は暖色を返す
    out.hemiSky.lerp(SUNSET_HEMI_SKY, out.sunset * 0.45)
    out.hemiGround.lerp(SUNSET_HEMI_GROUND, out.sunset * 0.5)
  }
  if (out.twilight > 0) {
    // ブルーアワーの環境光: 空は青く、地面は街明かりの暖色を返す
    out.hemiSky.lerp(BLUEHOUR_HEMI_SKY, out.twilight * 0.5)
    out.hemiGround.lerp(BLUEHOUR_HEMI_GROUND, out.twilight * 0.4)
  }
  if (out.cloud > 0) {
    // 曇りの拡散光は色味が薄く、地面からの照り返しも弱い
    const lum = (out.hemiSky.r + out.hemiSky.g + out.hemiSky.b) / 3
    out.hemiSky.lerp(GREY.setScalar(lum), out.cloud * 0.55)
    out.hemiGround.multiplyScalar(1 - 0.25 * out.cloud)
  }
  // 環境光: 夜でも都市の光で黒潰れさせず、薄明は青く少し持ち上げる。
  // 曇天では直射が落ちるぶん拡散光の比率が上がるよう、落とし幅を小さくする
  out.hemiIntensity =
    (0.82 + 0.5 * out.day + 0.12 * out.twilight) *
    (1 - 0.18 * out.cloud) *
    (1 - 0.1 * out.rain)
  // 影の濃さ・直射比率（他担当の接地影・反射・窓明かりの基準）
  out.shadowStrength = out.lightIntensity / (out.lightIntensity + 0.55 * out.hemiIntensity + 0.04)
  out.directRatio = out.lightIntensity / (out.lightIntensity + out.hemiIntensity + 0.04)

  // 霧色は地平線色が基本。夕方は地平線が太陽側だけ橙に焼けるのに対し霧は単色のため、
  // そのままだと反対側で霧だけ明るく浮く。天頂側へ寄せて少し暗くする
  out.fog.copy(out.horizon).lerp(out.zenith, out.sunset * 0.25).multiplyScalar(0.95 - 0.11 * out.sunset)
  // 夜の遠景は都市の光がにじんで暖色に霞む。曇りでは雲底の反射でさらに強まる
  if (out.cityLights > 0) {
    out.fog.lerp(FOG_NIGHT_CITY, out.cityLights * (0.3 + 0.25 * out.cloud))
  }

  const vis = smoother(-1.2, 0.6, el) * (1 - 0.96 * out.cloud)
  out.sunDisc.copy(SUN_LOW).lerp(SUN_DAY, smoother(0, 18, el)).multiplyScalar(vis)
  return out
}

/**
 * ゲーム内の時計。
 * hour / rate はサーバー（またはオフライン設定）の正しいゲーム時刻で、
 * HUD・交通規制・報酬などのロジックはこれを使う。
 * displayHour は空・光・影の見た目専用で、同期補正・昼固定の切替・
 * 再接続・タブ復帰でも跳ばないよう滑らかに追従する（daynight/clock.ts）。
 */
export class GameClock {
  hour = 17
  /** 現実の1秒で進む時間（時間単位） */
  rate = 24 / (20 * 60)
  private display = new DisplayClock()

  constructor() {
    this.display.snap(this.hour, this.rate)
  }

  /** 見た目の時刻（0〜24）。computeSky へはこれを渡す */
  get displayHour(): number {
    return this.display.hour
  }

  /** 表示が目標からどれだけ遅れているか（時間、診断用） */
  get displayErrorHours(): number {
    return this.display.errorHours
  }

  update(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return
    // ロジック時刻は実経過ぶん進める（タブ復帰でも正しい時刻へ。
    // ただし異常な巨大値は1時間で頭打ちにし、同期で直す）
    this.hour = wrapHour(this.hour + this.rate * Math.min(dt, 3600))
    this.display.update(dt)
  }

  /**
   * サーバーの時刻に合わせる。ロジック時刻は即座に正し、
   * 表示時刻は滑らかに寄せる。snap は初回同期など場面切替時だけ。
   */
  sync(hour: number, rate: number, snap = false): void {
    if (!Number.isFinite(hour) || !Number.isFinite(rate)) return
    this.hour = wrapHour(hour)
    this.rate = rate
    if (snap) this.display.snap(this.hour, rate)
    else this.display.syncTarget(this.hour, rate)
  }

  /** オフライン設定の時刻・速さを反映する（表示は滑らかに移る） */
  setHour(hour: number, rate: number, snap = false): void {
    this.sync(hour, rate, snap)
  }

  /** 表示だけの上書き（昼固定12時など）。null でゲーム時刻へ戻る */
  setDisplayOverride(hour: number | null): void {
    this.display.setOverride(hour, this.hour, this.rate)
  }

  get label(): string {
    const h = Math.floor(this.hour)
    const m = Math.floor((this.hour - h) * 60)
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
}
