/**
 * 時刻から「太陽の位置・空の色・光の色と強さ」を計算する。
 *
 * 太陽は 6時に東から昇り、12時に南の空（高さ55度）、18時に西へ沈む簡易モデル。
 * 夜は太陽の反対側に月がある想定で、青白い弱い光にする。
 */
import * as THREE from 'three'
import { twilightFactor } from './natureMath.ts'

export interface SkyState {
  hour: number
  /** 太陽の方向（単位ベクトル。y が太陽の高さ） */
  sunDir: THREE.Vector3
  /** 0 = 昼、1 = 夜 */
  night: number
  /** 0 = 夜、1 = 昼（夕方は中間） */
  day: number
  /** 夕焼けの強さ */
  sunset: number
  /** ブルーアワー（日没直後・夜明け前）の強さ 0〜1。沈んだ後の深い青と残照 */
  twilight: number
  zenith: THREE.Color
  horizon: THREE.Color
  /** 主な光（太陽か月）の方向・色・強さ */
  lightDir: THREE.Vector3
  lightColor: THREE.Color
  lightIntensity: number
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
    sunDir: new THREE.Vector3(),
    night: 1,
    day: 0,
    sunset: 0,
    twilight: 0,
    zenith: new THREE.Color(),
    horizon: new THREE.Color(),
    lightDir: new THREE.Vector3(),
    lightColor: new THREE.Color(),
    lightIntensity: 0,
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

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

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

const TILT = (55 * Math.PI) / 180

/**
 * cloud / rain は 0〜1 のなめらかな値（天候の切り替えを数秒かけて混ぜるため）。
 * 省略すれば快晴。
 */
export function computeSky(hour: number, out: SkyState, cloud = 0, rain = 0): SkyState {
  out.cloud = Math.min(1, Math.max(0, cloud))
  out.rain = Math.min(1, Math.max(0, rain))
  out.hour = hour
  // 6時 = 東（+x）、12時 = 南（+z）、18時 = 西（-x）
  const a = ((hour - 6) / 12) * Math.PI
  out.sunDir.set(Math.cos(a), Math.sin(a) * Math.sin(TILT), Math.sin(a) * Math.cos(TILT)).normalize()
  const e = out.sunDir.y

  out.day = smooth(-0.05, 0.25, e)
  out.night = 1 - smooth(-0.12, 0.05, e)
  out.sunset = smooth(-0.15, 0.0, e) * (1 - smooth(0.04, 0.3, e))
  // ブルーアワーは夕焼けと重ならず、太陽が沈んだ後（昇る前）に立つ。
  // 夕焼けの橙が消えた直後に空全体が真っ黒へ落ちるのを防ぎ、
  // 写真で一番美しい「青い時間」を滑らかに通す
  out.twilight = twilightFactor(e)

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

  // 太陽の光（地平線の下に沈むと 0）、沈んだあとは月の光
  // 雲が太陽を隠すと直射光はほぼ消え、拡散光（半球光）だけが残る
  const sunI = 3.2 * smooth(-0.03, 0.15, e) * (1 - 0.88 * out.cloud)
  const moonI = 0.55 * (1 - smooth(-0.15, -0.03, e)) * (1 - 0.8 * out.cloud)
  out.moonDir.set(-out.sunDir.x, Math.max(0.3, -out.sunDir.y), -out.sunDir.z).normalize()
  out.moon = (1 - smooth(-0.15, -0.03, e)) * (1 - out.cloud)
  if (sunI >= moonI) {
    out.lightDir.copy(out.sunDir)
    out.lightColor.copy(SUN_LOW).lerp(SUN_DAY, smooth(0.0, 0.3, e))
    out.lightIntensity = sunI
  } else {
    out.lightDir.copy(out.moonDir)
    out.lightColor.copy(MOON)
    out.lightIntensity = moonI
  }

  out.hemiSky.copy(HEMI_SKY_NIGHT).lerp(HEMI_SKY_DAY, out.day)
  out.hemiGround.copy(HEMI_GROUND_NIGHT).lerp(HEMI_GROUND_DAY, out.day)
  if (out.sunset > 0) {
    // 夕方の照り返し: 空側は青紫に沈み、地面側は暖色を返す。
    // 空だけ夕方で建物・路面・車体が昼色のまま、という不一致を解消する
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
  out.hemiIntensity = (0.9 + 0.4 * out.day) * (1 - 0.28 * out.cloud) * (1 - 0.12 * out.rain)
  // 霧色は地平線色が基本。夕方は地平線が太陽側だけ橙に焼けるのに対し霧は単色のため、
  // そのままだと反対側で霧だけ明るく浮く。天頂側へ寄せて少し暗くし、遠景シルエットを
  // 夕空へ自然に溶かす（霧は450mより先だけなので標識の可読性には影響しない）
  out.fog.copy(out.horizon).lerp(out.zenith, out.sunset * 0.25).multiplyScalar(0.95 - 0.11 * out.sunset)
  // 夜の遠景は都市の光がにじんで暖色に霞む。曇りでは雲底の反射でさらに強まる。
  // 空の地平線の街明かり（Environment のシェーダー）と色をそろえ、
  // 遠くの建物が空から浮かないようにする
  if (out.night > 0) {
    out.fog.lerp(FOG_NIGHT_CITY, out.night * (0.3 + 0.25 * out.cloud))
  }

  const vis = smooth(-0.04, 0.02, e) * (1 - 0.96 * out.cloud)
  out.sunDisc.copy(SUN_LOW).lerp(SUN_DAY, smooth(0.0, 0.3, e)).multiplyScalar(vis)
  return out
}

/**
 * ゲーム内の時計。サーバーから時刻が届けば合わせ、あいだは自分で進める。
 */
export class GameClock {
  hour = 17
  /** 現実の1秒で進む時間（時間単位） */
  rate = 24 / (20 * 60)

  update(dt: number): void {
    this.hour = (((this.hour + this.rate * dt) % 24) + 24) % 24
  }

  /** サーバーの時刻に合わせる（少しのずれは、なめらかに寄せる） */
  sync(hour: number, rate: number): void {
    this.rate = rate
    let d = hour - this.hour
    if (d > 12) d -= 24
    if (d < -12) d += 24
    if (Math.abs(d) > 0.05) this.hour = hour
    else this.hour = (this.hour + d * 0.5 + 24) % 24
  }

  get label(): string {
    const h = Math.floor(this.hour)
    const m = Math.floor((this.hour - h) * 60)
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  }
}
