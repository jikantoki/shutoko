/**
 * スマホ用のスライド式ハンドルとペダル（指の位置 → 入力の量）。画面の部品には依存しない。
 *
 * - ハンドル: 触れた場所が中心になり、左右へずらした量で切れる。画面を見なくても
 *   指を置いた所から始められ、ボタンと違って微調整できる。端まで動かしたら中心が
 *   指に付いてくるので、切り返しはどこからでもすぐ効く
 * - ペダル: 触れた瞬間に7割、上へずらすと全開、下へずらすと弱くなる
 *
 * Vue 側の部品は pointerdown/move/up をそのまま渡すだけでよい（docs/driving-simulation.md に例）
 */
import { shapeAxis, touchAnalog } from './Input.ts'

export class TouchSteer {
  private id = -1
  private center = 0
  private readonly range: number

  /** range = いっぱいまで切るのに動かす距離（CSS px） */
  constructor(range = 78) {
    this.range = range
  }

  down(id: number, x: number): void {
    if (this.id !== -1) return
    this.id = id
    this.center = x
    touchAnalog.steer = 0
  }

  move(id: number, x: number): void {
    if (id !== this.id) return
    const d = x - this.center
    if (Math.abs(d) > this.range) this.center = x - Math.sign(d) * this.range
    touchAnalog.steer = shapeAxis((x - this.center) / this.range, 0.05, 1.45)
  }

  up(id: number): void {
    if (id !== this.id) return
    this.id = -1
    touchAnalog.steer = null
  }
}

export class TouchPedal {
  private id = -1
  private start = 0
  private readonly axis: 'throttle' | 'brake'
  private readonly range: number

  constructor(axis: 'throttle' | 'brake', range = 60) {
    this.axis = axis
    this.range = range
  }

  down(id: number, y: number): void {
    if (this.id !== -1) return
    this.id = id
    this.start = y
    touchAnalog[this.axis] = 0.7
  }

  move(id: number, y: number): void {
    if (id !== this.id) return
    touchAnalog[this.axis] = Math.max(0.12, Math.min(1, 0.7 + ((this.start - y) / this.range) * 0.6))
  }

  up(id: number): void {
    if (id !== this.id) return
    this.id = -1
    touchAnalog[this.axis] = null
  }
}
