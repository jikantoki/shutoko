/**
 * 天候の見た目（雨粒）。
 *
 * 雨粒はカメラの周りの箱（約70m四方）の中だけに線分で描き、
 * 落ちきったら上へ戻す。車が動いても箱がカメラについてくるので、
 * 数千本でも毎フレームの計算は軽い。
 * 曇り・雨の空色と光量は DayNight.computeSky() 側、路面の濡れは Game 側で扱う。
 */
import * as THREE from 'three'

/** 雨が降る範囲（カメラ中心、m） */
const BOX_X = 76
const BOX_Y = 38
const BOX_Z = 76

export class Weather {
  readonly root = new THREE.Group()
  private lines: THREE.LineSegments | null = null
  private material: THREE.LineBasicMaterial
  private positions: Float32Array | null = null
  /** 雨粒の位置（箱の中の相対座標）と落下速度 */
  private drops: Float32Array | null = null
  private count = 0
  /** 風（横流れ。m/s）。雨粒が斜めに落ちる。サーバーの風（setWind）に合わせる */
  private windX = 0
  private windZ = 0

  constructor() {
    this.material = new THREE.LineBasicMaterial({
      color: 0xaec6dd,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    })
    this.root.frustumCulled = false
  }

  /** 風（風が吹いていく向き × 風速、m/s）。雨粒がこの速さで横に流れる */
  setWind(x: number, z: number): void {
    this.windX = x
    this.windZ = z
  }

  /** 雨粒の数を画質に合わせる（0 = 描かない）。変わったときだけ作り直す */
  setCount(count: number): void {
    const n = Math.max(0, Math.floor(count))
    if (n === this.count) return
    this.count = n
    if (this.lines) {
      this.root.remove(this.lines)
      this.lines.geometry.dispose()
      this.lines = null
    }
    this.positions = null
    this.drops = null
    if (n === 0) return
    this.positions = new Float32Array(n * 6)
    this.drops = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) {
      this.drops[i * 4] = (Math.random() - 0.5) * BOX_X
      this.drops[i * 4 + 1] = Math.random() * BOX_Y
      this.drops[i * 4 + 2] = (Math.random() - 0.5) * BOX_Z
      this.drops[i * 4 + 3] = 17 + Math.random() * 9 // 落下速度 m/s
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3))
    this.lines = new THREE.LineSegments(geo, this.material)
    this.lines.frustumCulled = false
    this.lines.renderOrder = 20
    this.root.add(this.lines)
  }

  /**
   * rain: 雨の強さ 0〜1（なめらかに混ぜた値）。night: 夜ほど雨粒は街灯で光って見える。
   * center: カメラ（または車）の位置。
   */
  update(dt: number, center: THREE.Vector3, rain: number, night: number): void {
    const visible = rain > 0.02 && this.lines !== null
    this.root.visible = visible
    if (!visible || !this.positions || !this.drops || !this.lines) return
    // 昼は空に溶けて薄く、夜はヘッドライトや街灯で白く光る
    // 主張しすぎないよう、元の15%の濃さ（透明度85%。従来の30%からさらに半分）
    this.material.opacity = rain * (0.16 + 0.3 * night) * 0.15
    this.material.color.setRGB(0.62 + 0.25 * night, 0.72 + 0.22 * night, 0.86 + 0.14 * night)
    const pos = this.positions
    const drops = this.drops
    const tailX = this.windX * 0.028
    const tailZ = this.windZ * 0.028
    const baseY = center.y - 6
    for (let i = 0; i < this.count; i++) {
      const j = i * 4
      let x = drops[j]
      let y = drops[j + 1]
      let z = drops[j + 2]
      const v = drops[j + 3]
      y -= v * dt
      x += this.windX * dt
      z += this.windZ * dt
      // 箱の外に出たら反対側・上へ戻す（カメラが動いた分もここで吸収する）
      if (y < 0) {
        y += BOX_Y
        x = (Math.random() - 0.5) * BOX_X
        z = (Math.random() - 0.5) * BOX_Z
      }
      if (x > BOX_X / 2) x -= BOX_X
      else if (x < -BOX_X / 2) x += BOX_X
      if (z > BOX_Z / 2) z -= BOX_Z
      else if (z < -BOX_Z / 2) z += BOX_Z
      drops[j] = x
      drops[j + 1] = y
      drops[j + 2] = z
      // 線分の長さは落下速度に比例（速い雨粒ほど長い筋になる）。
      // カメラ至近（水平2m以内）の粒は巨大な筋になって標識・信号を一瞬隠すため描かない
      const k = i * 6
      const nearCut = x * x + z * z < 4
      pos[k] = center.x + x
      pos[k + 1] = baseY + y
      pos[k + 2] = center.z + z
      pos[k + 3] = nearCut ? pos[k] : pos[k] - tailX
      pos[k + 4] = nearCut ? pos[k + 1] : pos[k + 1] + 0.028 * v
      pos[k + 5] = nearCut ? pos[k + 2] : pos[k + 2] - tailZ
    }
    this.lines.geometry.attributes.position.needsUpdate = true
  }

  dispose(): void {
    this.setCount(0)
    this.material.dispose()
  }
}
