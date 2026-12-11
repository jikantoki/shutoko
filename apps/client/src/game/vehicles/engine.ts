/**
 * 車種ごとのエンジンと、疑似AT（自動変速）の回転数の計算。エンジン音（audio.ts の EngineSound）に使う。
 *
 * 変速は「何km/h から何km/h までが何速か」を車種ごとに決めた表で行う（gears = 各段の上限の速さ）。
 *   - n 速の範囲は gears[n-2] 〜 gears[n-1] km/h（1速は 0 から）。速さが上限を超えたら1段上げ、
 *     1つ下の段の上限より 4km/h 下がったら1段下げる（行ったり来たりしないよう少し幅を持たせる）
 *   - その段の回転数は速さに比例し、上限の速さでちょうど redline（何回転まで回すか）になる
 *     → 変速すると回転数がストンと落ちる（実際のATと同じ）
 *   - 止まっていてアクセルを踏んでいるときは、トルクコンバーターの滑りぶん回転数が上がる（1速の低い所）
 *   - 最高速の段で上限を超えても redline で頭打ち（リミッター）
 * 変速の瞬間は 0.25 秒ほど音を小さくする（変速ショックの間、エンジンの力が抜ける）。
 *
 * 気筒数で音の性格が変わる（音の作り方は audio.ts）:
 *   3気筒 … 240°ごとの爆発。1回転に1.5回の「ドゥルルル」という不揃いな音（軽自動車）
 *   4気筒 … 180°ごと。単調でやや高い「ブーン」（ふつうの乗用車・ミニバン・バイク）
 *   6気筒 … 120°ごと。滑らかで澄んだ音（直6・V6）
 *   8気筒 … V8（クロスプレーン）。左右のバンクの排気が不揃いに重なる「ドロドロ」した音
 *   ディーゼル … 爆発が鋭く、ガラガラという打音が混じる。回転は低い
 *   ターボ … 回転と踏み込みに応じて高い「ヒューン」という音が乗る
 */
import type { CarModel } from '@shutoko/shared'

export interface EngineSpec {
  /** 気筒数 */
  cyl: 3 | 4 | 6 | 8
  /** エンジンの形（V型は左右のバンクで排気の音が少し違う） */
  layout: 'inline' | 'v' | 'v8cross'
  /** アイドリングの回転数（rpm） */
  idle: number
  /** 何回転まで回すか（各段の上限の速さでこの回転数になる。rpm） */
  redline: number
  /** 各段の上限の速さ（km/h）。長さ = 段数 */
  gears: number[]
  turbo?: boolean
  diesel?: boolean
  /** 説明（README・設定画面用） */
  name: string
}

const KEI: EngineSpec = { cyl: 3, layout: 'inline', idle: 800, redline: 7000, gears: [30, 60, 95, 140], name: '660cc 直列3気筒' }

export const ENGINES: Record<CarModel, EngineSpec> = {
  sedan: { cyl: 6, layout: 'inline', idle: 700, redline: 6800, gears: [55, 95, 135, 180, 225, 260], name: '3.0L 直列6気筒・6速AT' },
  'sedan-round': { cyl: 6, layout: 'inline', idle: 700, redline: 6800, gears: [55, 95, 135, 180, 225, 260], name: '3.0L 直列6気筒・6速AT' },
  'sport-sedan': { cyl: 6, layout: 'v', idle: 700, redline: 7000, gears: [50, 85, 120, 155, 190, 225, 255, 275], name: '3.5L V型6気筒・8速AT' },
  'classic-sedan': { cyl: 6, layout: 'inline', idle: 650, redline: 6000, gears: [50, 95, 150, 200], name: '2.0L 直列6気筒・4速AT' },
  matsuroku: { cyl: 4, layout: 'inline', idle: 700, redline: 6500, gears: [50, 90, 130, 175, 220, 270], name: '2.5L 直列4気筒・6速AT' },
  'compact-sport': { cyl: 4, layout: 'inline', idle: 800, redline: 6500, gears: [45, 80, 115, 150, 185, 210], turbo: true, name: '1.4L 直列4気筒ターボ・6速AT' },
  'eco-car': { cyl: 4, layout: 'inline', idle: 900, redline: 5200, gears: [40, 75, 115, 150, 180], name: '1.8L 直列4気筒・5速AT（疑似）' },
  'compact-car': { cyl: 3, layout: 'inline', idle: 800, redline: 6000, gears: [35, 65, 100, 135, 170], name: '1.0L 直列3気筒・5速AT（疑似）' },
  kei: KEI,
  'kei-round': KEI,
  'kei-wagon': KEI,
  'kei-truck': { cyl: 3, layout: 'inline', idle: 850, redline: 6500, gears: [25, 50, 85, 130], name: '660cc 直列3気筒・4速AT' },
  'kei-van': { cyl: 3, layout: 'inline', idle: 850, redline: 6500, gears: [28, 55, 90, 140], name: '660cc 直列3気筒・4速AT' },
  'kei-offroad': { cyl: 3, layout: 'inline', idle: 800, redline: 6500, gears: [28, 58, 95, 140], turbo: true, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-special': { cyl: 3, layout: 'inline', idle: 800, redline: 7000, gears: [30, 62, 100, 150], turbo: true, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-basic': KEI,
  minivan: { cyl: 4, layout: 'inline', idle: 700, redline: 6000, gears: [40, 70, 105, 140, 170, 190], name: '2.0L 直列4気筒・6速AT' },
  'luxury-minivan': { cyl: 6, layout: 'v', idle: 650, redline: 6600, gears: [40, 65, 95, 120, 145, 170, 190, 200], name: '3.5L V型6気筒・8速AT' },
  'one-box': { cyl: 4, layout: 'inline', idle: 750, redline: 4200, gears: [30, 55, 85, 120, 155, 180], diesel: true, turbo: true, name: '2.8L 直列4気筒ディーゼルターボ・6速AT' },
  taxi: { cyl: 4, layout: 'inline', idle: 800, redline: 5500, gears: [35, 65, 100, 140, 170], name: '1.5L 直列4気筒（LPG）・5速AT（疑似）' },
  coupe: { cyl: 8, layout: 'v8cross', idle: 750, redline: 7200, gears: [55, 90, 125, 160, 200, 235, 265, 290], name: '5.0L V型8気筒・8速AT' },
  bike: { cyl: 4, layout: 'inline', idle: 1300, redline: 13000, gears: [70, 110, 150, 190, 235, 280], name: '1000cc 直列4気筒・6速（自動変速）' },
}

/** 疑似ATの状態（車1台分） */
export class Gearbox {
  /** 今の段（1〜） */
  gear = 1
  /** 回転数（rpm） */
  rpm: number
  /** 変速してからの時間（s） */
  sinceShift = 10

  constructor(public spec: EngineSpec) {
    this.rpm = spec.idle
  }

  /**
   * speed = 速さ（m/s。バックは負）、throttle = アクセル（0〜1）。回転数と段を進める
   */
  update(dt: number, speed: number, throttle: number): void {
    const s = this.spec
    const kmh = Math.abs(speed) * 3.6
    const g = s.gears
    // 段の選び方（バックは1速の表を使う）
    let gear = speed < -0.3 ? 1 : this.gear
    if (speed >= -0.3) {
      while (gear < g.length && kmh > g[gear - 1]) gear++
      while (gear > 1 && kmh < g[gear - 2] - 4) gear--
    }
    if (gear !== this.gear) {
      this.gear = gear
      this.sinceShift = 0
    }
    this.sinceShift += dt
    // その段の回転数（速さに比例。上限の速さで redline）
    let target = (s.redline * kmh) / g[gear - 1]
    // 発進時: トルクコンバーターの滑りで、踏むと回転が先に上がる（1速の低い速さだけ）
    if (gear === 1) {
      const stall = s.idle + (s.redline * 0.42 - s.idle) * throttle
      const blend = Math.max(0, 1 - kmh / (g[0] * 0.7))
      target = Math.max(target, stall * blend + target * (1 - blend))
    }
    target = Math.min(s.redline, Math.max(s.idle, target))
    // 回転数は少し遅れて付いていく（変速で落ちるときは速く、踏んで上がるときは踏み込みに応じて）
    const k = target < this.rpm ? 9 : 4 + throttle * 6
    this.rpm += (target - this.rpm) * Math.min(1, k * dt)
  }

  /** 変速ショック（変速の直後 0.25 秒ほど 0 に近く、すぐ 1 に戻る） */
  get shiftDip(): number {
    return Math.min(1, 0.35 + this.sinceShift / 0.25 * 0.65)
  }
}
