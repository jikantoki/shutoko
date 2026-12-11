/**
 * 風（気まぐれに吹く。サーバーで動かし、全員に同じ風を配る。オフラインではブラウザ内で同じものを動かす）。
 *
 * - 「凪」と「風が吹いている時間」を交互にくり返す。凪は1〜6分、風は1〜8分続く
 * - 風が吹き始めるたびに、風向き（どこから吹いてくるか）と強さ（平均の風速）をランダムに決める。
 *   強さは 3〜8m/s がほとんど（70%）、8〜14m/s がときどき（25%）、14〜20m/s がまれ（5%）
 * - 強さは約20秒かけて変わり（急に吹き出したり止んだりしない）、風向きは吹いている間に少しずつゆれる
 * - 突風: 平均の風速のまわりで、数秒単位で強くなったり弱くなったりする（瞬間風速 gust）
 * 物理（車の動き）には使わない。音（風の音・風切り音）と雨の流れる向きに使う
 */

/** 風の今の様子 */
export interface WindState {
  /** 風向き（風が吹いてくる方角。度。0 = 北、90 = 東、180 = 南、270 = 西） */
  dir: number
  /** 平均の風速（m/s） */
  speed: number
  /** 瞬間の風速（m/s。突風込み） */
  gust: number
}

/** 風向きを16方位の日本語で（「北北西」など） */
export function windDirName(deg: number): string {
  const names = ['北', '北北東', '北東', '東北東', '東', '東南東', '南東', '南南東', '南', '南南西', '南西', '西南西', '西', '西北西', '北西', '北北西']
  return names[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]
}

/**
 * 風が吹いていく向きのワールド座標の単位ベクトル（x = 東、z = 南。風向き dir は「吹いてくる方角」なのでその反対）
 */
export function windVector(dir: number): { x: number; z: number } {
  const r = (dir * Math.PI) / 180
  // 北から吹く（dir=0）風は南（+z）へ流れる
  return { x: -Math.sin(r), z: Math.cos(r) }
}

export class WindModel {
  private calm = true
  /** 今の段階（凪・風）の残り時間（s） */
  private left = 0
  private target = 0
  private targetDir: number
  /** 今の風の元の風向き（ゆれはこのまわり ±25°） */
  private baseDir: number
  private dir: number
  private speed = 0
  private gustNow = 0
  private gustTarget = 0
  private gustLeft = 0
  private r: () => number

  constructor(seed = Date.now()) {
    let h = seed >>> 0 || 1
    this.r = () => {
      h ^= h << 13
      h ^= h >>> 17
      h ^= h << 5
      return (h >>> 0) / 4294967296
    }
    this.dir = this.targetDir = this.baseDir = this.r() * 360
    // 最初は凪か風かをランダムに（起動直後でも吹いていることがある）
    if (this.r() < 0.5) this.startWind()
    else this.startCalm()
    this.left *= this.r()
    this.speed = this.target
  }

  private startCalm(): void {
    this.calm = true
    this.left = 60 + this.r() * 300
    this.target = this.r() * 1.2
  }

  private startWind(): void {
    this.calm = false
    this.left = 60 + this.r() * 420
    const p = this.r()
    this.target = p < 0.7 ? 3 + this.r() * 5 : p < 0.95 ? 8 + this.r() * 6 : 14 + this.r() * 6
    // 新しい風向き（前の風と無関係に決める）
    this.baseDir = this.targetDir = this.r() * 360
    this.dir = this.targetDir
  }

  /** dt 秒進める */
  step(dt: number): void {
    this.left -= dt
    if (this.left <= 0) {
      if (this.calm) this.startWind()
      else this.startCalm()
    }
    // 強さは約20秒かけて目標へ
    this.speed += (this.target - this.speed) * Math.min(1, dt / 20)
    // 風向きは吹いている間に少しずつゆれる（±25°くらい）
    if (this.r() < dt / 15) this.targetDir = this.baseDir + (this.r() - 0.5) * 50
    let d = this.targetDir - this.dir
    d = ((d + 540) % 360) - 180
    this.dir = (((this.dir + d * Math.min(1, dt / 10)) % 360) + 360) % 360
    // 突風: 2〜6秒ごとに強さの倍率を決め直し、なめらかに追う（0.55〜1.6倍）
    this.gustLeft -= dt
    if (this.gustLeft <= 0) {
      this.gustLeft = 2 + this.r() * 4
      this.gustTarget = (this.r() - 0.4) * (this.r() < 0.2 ? 1.2 : 0.6)
    }
    this.gustNow += (this.gustTarget - this.gustNow) * Math.min(1, dt / 1.2)
  }

  get state(): WindState {
    const speed = Math.max(0, this.speed)
    return {
      dir: Math.round(this.dir),
      speed: Math.round(speed * 10) / 10,
      gust: Math.round(Math.max(0, speed * (1 + this.gustNow)) * 10) / 10,
    }
  }
}
