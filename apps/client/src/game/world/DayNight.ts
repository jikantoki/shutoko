/**
 * 時刻から「太陽の位置・空の色・光の色と強さ」を計算する。
 *
 * 太陽は 6時に東から昇り、12時に南の空（高さ55度）、18時に西へ沈む簡易モデル。
 * 夜は太陽の反対側に月がある想定で、青白い弱い光にする。
 */
import * as THREE from 'three'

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
}

export function createSkyState(): SkyState {
  return {
    hour: 0,
    sunDir: new THREE.Vector3(),
    night: 1,
    day: 0,
    sunset: 0,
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

const TILT = (55 * Math.PI) / 180

export function computeSky(hour: number, out: SkyState): SkyState {
  out.hour = hour
  // 6時 = 東（+x）、12時 = 南（+z）、18時 = 西（-x）
  const a = ((hour - 6) / 12) * Math.PI
  out.sunDir.set(Math.cos(a), Math.sin(a) * Math.sin(TILT), Math.sin(a) * Math.cos(TILT)).normalize()
  const e = out.sunDir.y

  out.day = smooth(-0.05, 0.25, e)
  out.night = 1 - smooth(-0.12, 0.05, e)
  out.sunset = smooth(-0.15, 0.0, e) * (1 - smooth(0.04, 0.3, e))

  out.zenith.copy(NIGHT_ZENITH).lerp(DAY_ZENITH, out.day).lerp(SUNSET_ZENITH, out.sunset * 0.5)
  out.horizon.copy(NIGHT_HORIZON).lerp(DAY_HORIZON, out.day).lerp(SUNSET_HORIZON, out.sunset)

  // 太陽の光（地平線の下に沈むと 0）、沈んだあとは月の光
  const sunI = 3.2 * smooth(-0.03, 0.15, e)
  const moonI = 0.55 * (1 - smooth(-0.15, -0.03, e))
  if (sunI >= moonI) {
    out.lightDir.copy(out.sunDir)
    out.lightColor.copy(SUN_LOW).lerp(SUN_DAY, smooth(0.0, 0.3, e))
    out.lightIntensity = sunI
  } else {
    out.lightDir.set(-out.sunDir.x, Math.max(0.35, -out.sunDir.y), -out.sunDir.z).normalize()
    out.lightColor.copy(MOON)
    out.lightIntensity = moonI
  }

  out.hemiSky.copy(HEMI_SKY_NIGHT).lerp(HEMI_SKY_DAY, out.day)
  out.hemiGround.copy(HEMI_GROUND_NIGHT).lerp(HEMI_GROUND_DAY, out.day)
  out.hemiIntensity = 0.9 + 0.4 * out.day
  out.fog.copy(out.horizon).multiplyScalar(0.95)

  const vis = smooth(-0.04, 0.02, e)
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
