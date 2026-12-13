/**
 * 車種ごとのエンジンと、疑似AT（自動変速）の回転数の計算。エンジン音（audio.ts の EngineSound）に使う。
 *
 * 変速は「何km/h から何km/h までが何速か」を車種ごとに決めた表で行う（gears = 各段の上限の速さ）。
 *   - アクセルの踏み込みと加速の度合いから「狙う回転数」を決め、その回転数に一番近い段を選ぶ。
 *     巡行（踏み込みが小さい・加速していない）では狙う回転数が低くなり、早めにシフトアップして
 *     低回転で巡行する。踏み込んで加速すると狙う回転数が上がり、高回転まで引っ張る／キックダウンする
 *   - 段の上下動（ハンチング）を防ぐため、変速後しばらくは次の変速をしない保持時間と、
 *     狙う回転数への近さに差が小さいときは今の段を保つヒステリシスを入れる。
 *     ただし今の段の上限の速さを超えたら（redline に達したら）即座に1段上げる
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
import type { ExhaustSpec } from './engineSynth.ts'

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
  /** 最終段で巡航しているときの回転数（rpm。既定 2000） */
  cruise?: number
  /** 吹き上がりの高い音の強さ（1 が標準。回るエンジンは強め、実用車・ディーゼルは弱め） */
  high?: number
  /** 排気系の形と音の性格（engineSynth.ts。省略した所は気筒数などから決める既定値） */
  sound?: Partial<ExhaustSpec>
  /** 説明（README・設定画面用） */
  name: string
}

const KEI_SOUND: Partial<ExhaustSpec> = { runner: 0.32, pipe: 1.6, muffler: 0.32, mufflerRatio: 7, absorb: 0.45, tail: 0.35, rasp: 0.7, airbox: 210, level: 0.85 }

const KEI: EngineSpec = { cyl: 3, layout: 'inline', idle: 1000, redline: 7000, gears: [30, 60, 95, 140], sound: KEI_SOUND, name: '660cc 直列3気筒' }

export const ENGINES: Record<CarModel, EngineSpec> = {
  sedan: { cyl: 6, layout: 'inline', idle: 1000, redline: 6800, gears: [55, 95, 135, 180, 225, 260], sound: { runner: 0.55, runnerSpread: 0.02, pipe: 2.4, muffler: 0.55, mufflerRatio: 12, absorb: 0.65, tail: 0.6, rasp: 0.35, airbox: 140, level: 0.9 }, name: '3.0L 直列6気筒・6速AT' },
  'sedan-round': { cyl: 6, layout: 'inline', idle: 1000, redline: 6800, gears: [55, 95, 135, 180, 225, 260], sound: { runner: 0.55, runnerSpread: 0.02, pipe: 2.4, muffler: 0.55, mufflerRatio: 12, absorb: 0.65, tail: 0.6, rasp: 0.35, airbox: 140, level: 0.9 }, name: '3.0L 直列6気筒・6速AT' },
  'sport-sedan': { cyl: 6, layout: 'v', idle: 1000, redline: 7000, gears: [50, 85, 120, 155, 190, 225, 255, 275], high: 1.15, sound: { runner: 0.5, runnerSpread: 0.05, pipe: 2.2, mufflerRatio: 9, absorb: 0.5, rasp: 0.5, pops: 0.4, level: 1.05 }, name: '3.5L V型6気筒・8速AT' },
  'classic-sedan': { cyl: 6, layout: 'inline', idle: 1000, redline: 6000, gears: [50, 95, 150, 200], high: 0.8, sound: { runner: 0.55, pipe: 2.3, mufflerRatio: 11, absorb: 0.55, rasp: 0.45, mech: 1.3, level: 0.9 }, name: '2.0L 直列6気筒・4速AT' },
  matsuroku: { cyl: 4, layout: 'inline', idle: 1000, redline: 6500, gears: [50, 90, 130, 175, 220, 270], high: 1.1, sound: { runner: 0.5, mufflerRatio: 10, absorb: 0.55, level: 0.95 }, name: '2.5L 直列4気筒・6速AT' },
  'compact-sport': { cyl: 4, layout: 'inline', idle: 1000, redline: 6500, gears: [45, 80, 115, 150, 185, 210], turbo: true, high: 1.2, sound: { runner: 0.42, mufflerRatio: 7, absorb: 0.4, rasp: 0.6, pops: 0.6, level: 1.1 }, name: '1.4L 直列4気筒ターボ・6速AT' },
  'eco-car': { cyl: 4, layout: 'inline', idle: 1000, redline: 5200, gears: [40, 75, 115, 150, 180], high: 0.65, sound: { mufflerRatio: 14, absorb: 0.75, level: 0.75 }, name: '1.8L 直列4気筒・5速AT（疑似）' },
  'compact-car': { cyl: 3, layout: 'inline', idle: 1000, redline: 6000, gears: [35, 65, 100, 135, 170], high: 0.85, sound: { runner: 0.38, pipe: 2.0, mufflerRatio: 9, absorb: 0.55, rasp: 0.6, airbox: 190, level: 0.85 }, name: '1.0L 直列3気筒・5速AT（疑似）' },
  kei: KEI,
  'kei-round': KEI,
  'kei-wagon': KEI,
  'kei-truck': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [25, 50, 85, 130], high: 0.8, sound: { ...KEI_SOUND, absorb: 0.4, mech: 1.4 }, name: '660cc 直列3気筒・4速AT' },
  'kei-van': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [28, 55, 90, 140], high: 0.8, sound: { ...KEI_SOUND, absorb: 0.4, mech: 1.4 }, name: '660cc 直列3気筒・4速AT' },
  'kei-offroad': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [28, 58, 95, 140], turbo: true, sound: { ...KEI_SOUND, mufflerRatio: 8, rasp: 0.6 }, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-special': { cyl: 3, layout: 'inline', idle: 1000, redline: 7000, gears: [30, 62, 100, 150], turbo: true, high: 1.15, sound: { ...KEI_SOUND, mufflerRatio: 6, absorb: 0.4, pops: 0.3, level: 0.95 }, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-basic': KEI,
  minivan: { cyl: 4, layout: 'inline', idle: 1000, redline: 6000, gears: [40, 70, 105, 140, 170, 190], high: 0.7, sound: { mufflerRatio: 12, absorb: 0.65, level: 0.85 }, name: '2.0L 直列4気筒・6速AT' },
  'luxury-minivan': { cyl: 6, layout: 'v', idle: 1000, redline: 6600, gears: [40, 65, 95, 120, 145, 170, 190, 200], high: 0.8, sound: { mufflerRatio: 14, absorb: 0.75, level: 0.8 }, name: '3.5L V型6気筒・8速AT' },
  'one-box': { cyl: 4, layout: 'inline', idle: 1000, redline: 4200, gears: [30, 55, 85, 120, 155, 180], diesel: true, turbo: true, high: 0.35, sound: { runner: 0.4, pipe: 2.6, mufflerRatio: 10, absorb: 0.5, pulseDeg: 90, mech: 2.2, rasp: 0.4, level: 1 }, name: '2.8L 直列4気筒ディーゼルターボ・6速AT' },
  taxi: { cyl: 4, layout: 'inline', idle: 1000, redline: 5500, gears: [35, 65, 100, 140, 170], high: 0.65, sound: { mufflerRatio: 11, absorb: 0.6, level: 0.85 }, name: '1.5L 直列4気筒（LPG）・5速AT（疑似）' },
  coupe: { cyl: 8, layout: 'v8cross', idle: 1000, redline: 7200, gears: [55, 90, 125, 160, 200, 235, 265, 290], high: 0.9, sound: { runner: 0.6, runnerSpread: 0.12, pipe: 1.9, dual: true, muffler: 0.45, mufflerRatio: 6, absorb: 0.35, tail: 0.55, rasp: 0.6, pops: 0.7, airbox: 110, level: 1.3 }, name: '5.0L V型8気筒・8速AT' },
  bike: { cyl: 4, layout: 'inline', idle: 1000, cruise: 4500, redline: 13000, gears: [70, 110, 150, 190, 235, 280], high: 1.5, sound: { runner: 0.55, runnerSpread: 0.03, pipe: 0.5, muffler: 0.3, mufflerRatio: 5, absorb: 0.35, tail: 0.2, rasp: 0.75, intake: 1.6, mech: 1.6, airbox: 230, pops: 0.3, level: 1.3 }, name: '1000cc 直列4気筒・6速（自動変速）' },
}

/** 排気系の形と音の性格（既定値に車種ごとの sound を重ねる） */
export function exhaustSpecOf(e: EngineSpec): ExhaustSpec {
  return {
    cyl: e.cyl,
    layout: e.layout,
    diesel: !!e.diesel,
    turbo: !!e.turbo,
    idle: e.idle,
    redline: e.redline,
    runner: 0.45,
    runnerSpread: 0.04,
    pipe: 2.0,
    muffler: 0.45,
    mufflerRatio: 9,
    absorb: 0.5,
    tail: 0.5,
    dual: false,
    pulseDeg: 110,
    rasp: 0.5,
    intake: 1,
    mech: 1,
    airbox: 160,
    pops: 0,
    imbalance: e.layout === 'v8cross' ? 0.1 : e.diesel ? 0.08 : e.cyl === 3 ? 0.08 : 0.05,
    level: 1,
    ...e.sound,
  }
}

/** 疑似ATの状態（車1台分） */
export class Gearbox {
  /** 今の段（1〜） */
  gear = 1
  /** 回転数（rpm） */
  rpm: number
  /** 変速してからの時間（s） */
  sinceShift = 10
  /** 巡航している度合い（0〜1。踏み込みが小さく加速していないほど 1） */
  cruise = 0
  /** 音に使う踏み込み（0〜1。巡航中はアクセルを踏んでいても軽く踏んでいる扱いで静かにする） */
  load = 0
  private lastKmh = 0
  private accel = 0
  /** 変速の狙う回転数を決める踏み込みの度合い（0〜1。踏むと速く上がり、緩めるとゆっくり下がる） */
  private demand = 0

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
    const pedal = Math.max(0, Math.min(1, throttle))
    // 加速の度合い（m/s²。なめらかにする）
    const a = dt > 0 ? (kmh - this.lastKmh) / 3.6 / dt : 0
    this.lastKmh = kmh
    this.accel += (a - this.accel) * Math.min(1, dt * 2.5)
    // 踏み込みの度合い。定速巡行ではアクセルを踏み続けていても（キー操作など）巡行扱いに
    // なるよう、加速していないときは上限を低くする。踏み込むと速く上がり（キックダウン用）、
    // 緩めたときはゆっくり下がる（すぐシフトアップしてハンチングしないため）
    let demandTarget = pedal
    if (kmh > 10) {
      const cap = this.accel >= 1 ? 1 : this.accel >= 0.5 ? 0.8 : this.accel >= 0.25 ? 0.45 : 0.12
      demandTarget = Math.min(pedal, cap)
    }
    const demandRate = demandTarget > this.demand ? (pedal >= 0.8 ? 6 : 1.2) : 0.8
    this.demand += (demandTarget - this.demand) * Math.min(1, dt * demandRate)
    // 段の選び方（バックは1速の表を使う）
    let gear = speed < -0.3 ? 1 : this.gear
    if (speed >= -0.3) {
      // 狙う回転数: 巡行では低回転（アイドリングの少し上）、踏み込むほど redline 近くまで
      const floorRpm = Math.max(s.idle * 1.3, s.redline * 0.2, (s.cruise ?? 0) * 0.65)
      const targetRpm = floorRpm + (s.redline * 0.88 - floorRpm) * Math.pow(this.demand, 1.3)
      const rpmAt = (i: number) => (s.redline * kmh) / g[i - 1]
      // 狙う回転数に一番近い段（redline を超える段と、回転が低すぎる段は選ばない）
      let desired = 1
      let best = Infinity
      for (let i = 1; i <= g.length; i++) {
        const r = rpmAt(i)
        if (i < g.length && r > s.redline * 0.97) continue
        if (i > 1 && r < floorRpm * 0.9) continue
        const diff = Math.abs(r - targetRpm)
        if (diff < best) {
          best = diff
          desired = i
        }
      }
      if (kmh > g[gear - 1] && gear < g.length) {
        // 今の段の上限を超えた（redline 到達）ら保持時間によらず即シフトアップ
        gear++
      } else if (desired > gear) {
        // シフトアップは1段ずつ、変速後 0.9 秒は次の変速をしない。
        // 全開で減速中（登坂など）は上げない（上げてすぐ下げるハンチング防止）
        const benefit = Math.abs(rpmAt(gear) - targetRpm) - Math.abs(rpmAt(desired) - targetRpm)
        if (this.sinceShift >= 0.9 && benefit > s.redline * 0.01 && !(pedal > 0.85 && this.accel < -0.3)) gear++
      } else if (desired < gear) {
        // シフトダウン（キックダウン）。狙う回転数への近さに十分な差があるときだけ下げ、
        // 全開時は2段飛ばしも許して保持時間を短くする
        const benefit = Math.abs(rpmAt(gear) - targetRpm) - Math.abs(rpmAt(desired) - targetRpm)
        const hold = pedal >= 0.8 ? 0.3 : 1.2
        if (this.sinceShift >= hold && (benefit > s.redline * 0.1 || rpmAt(gear) < floorRpm)) {
          gear -= pedal >= 0.85 && desired <= gear - 2 ? 2 : 1
        }
      }
    }
    if (gear !== this.gear) {
      this.gear = gear
      this.sinceShift = 0
    }
    this.sinceShift += dt
    // 踏み込みが小さく加速していない（巡航・惰性）ほど巡航扱い。踏んで加速している間は普通の回転数
    const top = speed >= -0.3 && gear === g.length
    const want = kmh > 15 ? Math.max(0, Math.min(1, 1 - (this.demand - 0.15) / 0.35)) : 0
    this.cruise += (want - this.cruise) * Math.min(1, dt * 1.5)
    this.load = Math.max(0, Math.min(1, throttle)) * (1 - 0.8 * this.cruise)
    // その段の回転数（速さに比例。上限の速さで redline）
    let target = (s.redline * kmh) / g[gear - 1]
    // 発進時: トルクコンバーターの滑りで、踏むと回転が先に上がる（1速の低い速さだけ）
    if (gear === 1) {
      const stall = s.idle + (s.redline * 0.42 - s.idle) * throttle
      const blend = Math.max(0, 1 - kmh / (g[0] * 0.7))
      target = Math.max(target, stall * blend + target * (1 - blend))
    }
    // 最終段の巡航: 2000回転くらいの静かな回転（ロックアップ・オーバードライブのつもり。速いほど少し高い）。
    // 最終段以外は段を上げて回転を下げるのが本筋なので、この上書きは最終段だけ
    if (top && this.cruise > 0) {
      const cruiseRpm = (s.cruise ?? 2000) * (0.9 + 0.2 * Math.min(1, kmh / g[g.length - 1]))
      target = target * (1 - this.cruise) + Math.min(target, cruiseRpm) * this.cruise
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
