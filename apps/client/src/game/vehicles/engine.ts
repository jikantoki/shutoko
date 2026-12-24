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
 *   単気筒 … 720°に1回の爆発。「ポポポポ」という間隔の空いた音（原付）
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
  cyl: 1 | 3 | 4 | 6 | 8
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
  /** CVT（無段変速。原付）。段は1つで、回転数は速度比例ではなく踏み込みで先に上がる */
  cvt?: boolean
  /** 巡航で狙う回転数の目安（rpm。変速の選び方の下限に使う。回転数そのものを上書きはしない） */
  cruise?: number
  /** 吹き上がりの高い音の強さ（1 が標準。回るエンジンは強め、実用車・ディーゼルは弱め） */
  high?: number
  /** 排気系の形と音の性格（engineSynth.ts。省略した所は気筒数などから決める既定値） */
  sound?: Partial<ExhaustSpec>
  /** 説明（README・設定画面用） */
  name: string
}

/**
 * バイクの音は、カワサキ Ninja ZX-25R（250cc 直列4気筒、最高約16,000回転）のフル加速の車載録音（ユーザー提供）を
 * リファレンスに、約10,500→15,600回転の全開区間のオーダーと 1/3 オクターブの形が近くなるよう合わせた値
 * （README の「バイクのエンジン音のリファレンス合わせ」）
 */

/**
 * 軽（660cc 直列3気筒）の音。スズキ セルボT（ターボ）の0-100km/h 全開加速の車内録音をリファレンスに、
 * 1速全開（約2,600→6,600回転）のオーダー（回転の何倍の音か）と 1/3 オクターブの周波数の形が近くなるよう合わせた値
 * （README の「軽のエンジン音のリファレンス合わせ」）。車内で聞く音なので、排気は流れそのもの寄り（radiate 0.1）で
 * 256Hz からこもらせ、車体を伝わる3気筒の1次の揺れ（ドゥルル）を少し足す
 */
const KEI_SOUND: Partial<ExhaustSpec> = {
  runner: 0.25,
  runnerSpread: 0.26,
  pipe: 1.29,
  muffler: 0.43,
  mufflerRatio: 2.74,
  absorb: 0.6,
  tail: 0.2,
  lossy: 0.91,
  pulseDeg: 126,
  push: 0.16,
  rasp: 1.2,
  imbalance: 0.15,
  body: 0.15,
  shake: 0.3,
  mech: 0.3,
  intake: 0.1,
  turbineSmooth: 0.21,
  radiate: 0.1,
  muffle: 256,
  muffleHf: 0.33,
  tone: 2653,
  airbox: 210,
  level: 0.85,
}

/**
 * コンパクトカー・タクシーの音。トヨタ シエンタ（現行・ガソリン 1.5L 直列3気筒 M15A、CVT）の0-100km/h フル加速の
 * 車内録音（ユーザー提供）をリファレンスに、約2,300→6,400回転の全開区間のオーダーと 1/3 オクターブの形を合わせた値
 * （README の「コンパクトカー・タクシーのエンジン音のリファレンス合わせ」）
 */
const COMPACT_SOUND: Partial<ExhaustSpec> = {
  mufflerRatio: 3.48,
  absorb: 0.39,
  imbalance: 0.13,
  rasp: 1.24,
  tone: 3000,
  pipe: 1.49,
  runner: 0.35,
  muffler: 0.55,
  tail: 0.16,
  pulseDeg: 150,
  runnerSpread: 0.3,
  lossy: 0.84,
  mech: 0.21,
  intake: 0.1,
  muffle: 722,
  muffleHf: 0.23,
  push: 0.16,
  radiate: 0.0,
  airbox: 196,
  body: 0.08,
  shake: 0.3,
  level: 0.9,
}

const KEI: EngineSpec = { cyl: 3, layout: 'inline', idle: 1000, redline: 7000, gears: [30, 60, 95, 140], sound: KEI_SOUND, name: '660cc 直列3気筒' }

export const ENGINES: Record<CarModel, EngineSpec> = {
  sedan: { cyl: 6, layout: 'inline', idle: 1000, redline: 6800, gears: [55, 95, 135, 180, 225, 260], sound: { runner: 0.55, runnerSpread: 0.02, pipe: 2.4, muffler: 0.55, mufflerRatio: 12, absorb: 0.65, tail: 0.6, rasp: 0.35, airbox: 140, level: 0.9 }, name: '3.0L 直列6気筒・6速AT' },
  'sedan-round': { cyl: 6, layout: 'inline', idle: 1000, redline: 6800, gears: [55, 95, 135, 180, 225, 260], sound: { runner: 0.55, runnerSpread: 0.02, pipe: 2.4, muffler: 0.55, mufflerRatio: 12, absorb: 0.65, tail: 0.6, rasp: 0.35, airbox: 140, level: 0.9 }, name: '3.0L 直列6気筒・6速AT' },
  'sport-sedan': { cyl: 6, layout: 'v', idle: 1000, redline: 7000, gears: [50, 85, 120, 155, 190, 225, 255, 275], high: 1.15, sound: { runner: 0.5, runnerSpread: 0.05, pipe: 2.2, mufflerRatio: 9, absorb: 0.5, rasp: 0.5, pops: 0.4, level: 1.05 }, name: '3.5L V型6気筒・8速AT' },
  'classic-sedan': { cyl: 6, layout: 'inline', idle: 1000, redline: 6000, gears: [50, 95, 150, 200], high: 0.8, sound: { runner: 0.55, pipe: 2.3, mufflerRatio: 11, absorb: 0.55, rasp: 0.45, mech: 1.3, level: 0.9 }, name: '2.0L 直列6気筒・4速AT' },
  matsuroku: { cyl: 4, layout: 'inline', idle: 1000, redline: 6500, gears: [50, 90, 130, 175, 220, 270], high: 1.1, sound: { runner: 0.5, mufflerRatio: 10, absorb: 0.55, level: 0.95 }, name: '2.5L 直列4気筒・6速AT' },
  'compact-sport': { cyl: 4, layout: 'inline', idle: 1000, redline: 6500, gears: [45, 80, 115, 150, 185, 210], turbo: true, high: 1.2, sound: { runner: 0.42, mufflerRatio: 7, absorb: 0.4, rasp: 0.6, pops: 0.6, level: 1.1 }, name: '1.4L 直列4気筒ターボ・6速AT' },
  'eco-car': { cyl: 4, layout: 'inline', idle: 1000, redline: 5200, gears: [40, 75, 115, 150, 180], high: 0.65, sound: { mufflerRatio: 14, absorb: 0.75, level: 0.75 }, name: '1.8L 直列4気筒・5速AT（疑似）' },
  'compact-car': { cyl: 3, layout: 'inline', idle: 1000, redline: 6000, gears: [35, 65, 100, 135, 170], high: 0.85, sound: COMPACT_SOUND, name: '1.0L 直列3気筒・5速AT（疑似）' },
  kei: KEI,
  'kei-round': KEI,
  'kei-wagon': KEI,
  'kei-truck': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [25, 50, 85, 130], high: 0.8, sound: { ...KEI_SOUND, mech: 0.6, body: 0.2 }, name: '660cc 直列3気筒・4速AT' },
  'kei-van': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [28, 55, 90, 140], high: 0.8, sound: { ...KEI_SOUND, mech: 0.6, body: 0.2 }, name: '660cc 直列3気筒・4速AT' },
  'kei-offroad': { cyl: 3, layout: 'inline', idle: 1000, redline: 6500, gears: [28, 58, 95, 140], turbo: true, sound: { ...KEI_SOUND }, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-special': { cyl: 3, layout: 'inline', idle: 1000, redline: 7000, gears: [30, 62, 100, 150], turbo: true, high: 1.15, sound: { ...KEI_SOUND, pops: 0.3, level: 0.95 }, name: '660cc 直列3気筒ターボ・4速AT' },
  'kei-basic': KEI,
  minivan: { cyl: 4, layout: 'inline', idle: 1000, redline: 6000, gears: [40, 70, 105, 140, 170, 190], high: 0.7, sound: { mufflerRatio: 12, absorb: 0.65, level: 0.85 }, name: '2.0L 直列4気筒・6速AT' },
  'luxury-minivan': { cyl: 6, layout: 'v', idle: 1000, redline: 6600, gears: [40, 65, 95, 120, 145, 170, 190, 200], high: 0.8, sound: { mufflerRatio: 14, absorb: 0.75, level: 0.8 }, name: '3.5L V型6気筒・8速AT' },
  'one-box': { cyl: 4, layout: 'inline', idle: 1000, redline: 4200, gears: [30, 55, 85, 120, 155, 180], diesel: true, turbo: true, high: 0.35, sound: { runner: 0.4, pipe: 2.6, mufflerRatio: 10, absorb: 0.5, pulseDeg: 90, mech: 2.2, rasp: 0.4, level: 1 }, name: '2.8L 直列4気筒ディーゼルターボ・6速AT' },
  taxi: { cyl: 3, layout: 'inline', idle: 1000, redline: 6000, gears: [35, 65, 100, 140, 170], high: 0.65, sound: COMPACT_SOUND, name: '1.5L 直列3気筒・5速AT（疑似）' },
  coupe: { cyl: 8, layout: 'v8cross', idle: 1000, redline: 7200, gears: [55, 90, 125, 160, 200, 235, 265, 290], high: 0.9, sound: { runner: 0.6, runnerSpread: 0.12, pipe: 1.9, dual: true, muffler: 0.45, mufflerRatio: 6, absorb: 0.35, tail: 0.55, rasp: 0.6, pops: 0.7, airbox: 110, level: 1.3 }, name: '5.0L V型8気筒・8速AT' },
  // 原付（50cc単気筒・CVT）。最高9000rpm・最高速度60km/h。無段変速なので段は1つだけ
  // （上限60km/hで9000rpm。発進時はクラッチの滑りで回転が先に上がる）。
  // 音は短く細い排気管と小さなマフラーで、単気筒らしい「ポポポポ」に寄せる
  moped: { cyl: 1, layout: 'inline', idle: 1800, cruise: 5500, redline: 9000, gears: [60], cvt: true, high: 0.9, sound: { runner: 0.32, runnerSpread: 0, pipe: 0.55, muffler: 0.34, mufflerRatio: 2.2, absorb: 0.45, tail: 0.12, pulseDeg: 130, lossy: 0.35, mech: 1.1, intake: 0.5, radiate: 1.0, muffle: 3200, muffleHf: 0.7, push: 0.3, imbalance: 0, airbox: 240, pops: 0.15, level: 1.05 }, name: '50cc 単気筒・CVT（無段変速）' },
  bike: { cyl: 4, layout: 'inline', idle: 1000, cruise: 4500, redline: 16000, gears: [70, 110, 150, 190, 235, 280], high: 1.5, sound: { mufflerRatio: 1.5, absorb: 0.22, rasp: 0.76, tone: 8899, pipe: 0.62, runner: 0.65, muffler: 0.47, tail: 0.15, pulseDeg: 95, runnerSpread: 0.18, lossy: 0.15, mech: 1.32, intake: 0.42, radiate: 1.0, muffle: 3610, muffleHf: 0.86, push: 0.34, imbalance: 0.07, airbox: 163, pops: 0.3, level: 1.3 }, name: '1000cc 直列4気筒・6速（自動変速）' },

  'super-bike': { cyl: 4, layout: 'inline', idle: 1000, cruise: 4500, redline: 16000, gears: [90, 150, 220, 300, 390, 500], high: 1.5, sound: { mufflerRatio: 1.5, absorb: 0.22, rasp: 0.76, tone: 8899, pipe: 0.62, runner: 0.65, muffler: 0.47, tail: 0.15, pulseDeg: 95, runnerSpread: 0.18, lossy: 0.15, mech: 1.32, intake: 0.42, radiate: 1.0, muffle: 3610, muffleHf: 0.86, push: 0.34, imbalance: 0.07, airbox: 163, pops: 0.3, level: 1.3 }, name: '1000cc 直列4気筒・6速（自動変速）' },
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
    push: 0.22,
    jitter: 1,
    rasp: 0.5,
    intake: 1,
    mech: 1,
    airbox: 160,
    pops: 0,
    imbalance: e.layout === 'v8cross' ? 0.1 : e.diesel ? 0.08 : e.cyl === 3 ? 0.08 : 0.05,
    body: 0.12,
    shake: 1,
    lossy: 0.2,
    turbineSmooth: 0.6,
    radiate: 1,
    muffle: 0,
    muffleHf: 0.3,
    tone: 9000,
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
  /** 最後の変速の向き（1 = シフトアップ、-1 = シフトダウン） */
  shiftDir: 1 | -1 = 1
  /** 踏み込み（0〜1。アクセルそのまま。音と燃費の計算に使う） */
  load = 0
  /**
   * N（ニュートラル）に入っているか。空ぶかし（rev）を押している間と、離してから回転がアイドリング近くまで
   * 落ちるまで（その間にアクセルを踏んだら D に戻る）。N の間は車に力を伝えず、回転だけが上下する
   */
  neutral = false
  private lastKmh = 0
  private accel = 0
  /** 変速の狙う回転数を決める踏み込みの度合い（0〜1。踏むと速く上がり、緩めるとゆっくり下がる） */
  private demand = 0

  spec: EngineSpec

  constructor(spec: EngineSpec) {
    this.spec = spec
    this.rpm = spec.idle
  }

  /**
   * speed = 速さ（m/s。バックは負）、throttle = アクセル（0〜1）。回転数と段を進める。
   * brake（0〜1）を渡すと、強いブレーキのときに早めに段を下げてエンジンブレーキを使う
   */
  update(dt: number, speed: number, throttle: number, rev = false, brake = 0): void {
    const s = this.spec
    const kmh = Math.abs(speed) * 3.6
    const g = s.gears
    const pedal = Math.max(0, Math.min(1, throttle))
    // 空ぶかし: N に入れて回転だけ上げる。押している間は上限まで吹け上がり（上限ではレブリミッター）、
    // 離すとエンジンの摩擦でアイドリングまで落ちる
    if (rev) this.neutral = true
    else if (this.neutral && (pedal > 0.05 || this.rpm < s.idle * 1.2)) this.neutral = false
    if (this.neutral) {
      if (rev) this.rpm = Math.min(s.redline, this.rpm + s.redline * 0.75 * dt)
      else this.rpm = Math.max(s.idle, s.idle + (this.rpm - s.idle) * Math.exp(-2.2 * dt) - 300 * dt)
      this.load = rev ? 1 : 0
      this.lastKmh = kmh
      this.sinceShift += dt
      return
    }
    // 加速の度合い（m/s²。なめらかにする）
    const a = dt > 0 ? (kmh - this.lastKmh) / 3.6 / dt : 0
    this.lastKmh = kmh
    this.accel += (a - this.accel) * (1 - Math.exp(-dt * 2.5))
    // 踏み込みの度合い。定速巡行ではアクセルを踏み続けていても（キー操作など）巡行扱いに
    // なるよう、加速していないときは上限を低くする。踏み込むと速く上がり（キックダウン用）、
    // 緩めたときはゆっくり下がる（すぐシフトアップしてハンチングしないため）
    let demandTarget = pedal
    if (kmh > 10) {
      const cap = this.accel >= 1 ? 1 : this.accel >= 0.5 ? 0.8 : this.accel >= 0.25 ? 0.45 : 0.12
      demandTarget = Math.min(pedal, cap)
    }
    const demandRate = demandTarget > this.demand ? (pedal >= 0.8 ? 6 : 1.2) : 0.8
    // 強いブレーキの間は、離した後にすぐ加速できるよう回転を保つ段へ下げておく
    if (brake > 0.5 && kmh > 25) demandTarget = Math.max(demandTarget, 0.35 + 0.25 * brake)
    this.demand += (demandTarget - this.demand) * (1 - Math.exp(-dt * demandRate))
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
        const hold = pedal >= 0.8 || brake > 0.5 ? 0.3 : 1.2
        if (this.sinceShift >= hold && (benefit > s.redline * 0.1 || rpmAt(gear) < floorRpm)) {
          gear -= pedal >= 0.85 && desired <= gear - 2 ? 2 : 1
        }
      }
    }
    if (gear !== this.gear) {
      this.shiftDir = gear > this.gear ? 1 : -1
      this.gear = gear
      this.sinceShift = 0
    }
    this.sinceShift += dt
    // 音は回転数（＝段と速さ）と踏み込みだけで決める（巡航だからといって音や回転数を作り替えない）
    this.load = Math.max(0, Math.min(1, throttle))
    if (!s.cvt && s.gears.length > 1 && speed > 3) {
      // シフトアップの瞬間は点火を切って回転を落とす（スポーツ系はここでパンッと鳴る）。
      // シフトダウンでは回転を合わせるために一瞬あおる（ブリッピング）
      if (this.shiftDir > 0 && this.sinceShift < 0.09) this.load *= 0.15
      else if (this.shiftDir < 0 && this.sinceShift < 0.16) this.load = Math.max(this.load, 0.45)
    }
    // その段の回転数（速さに比例。上限の速さで redline）。最高速でもそのまま（勝手に回転数を落とさない）
    let target = (s.redline * kmh) / g[gear - 1]
    // 発進時: トルクコンバーターの滑りで、踏むと回転が先に上がる（1速の低い速さだけ）
    if (gear === 1) {
      const stall = s.idle + (s.redline * 0.42 - s.idle) * throttle
      const blend = Math.max(0, 1 - kmh / (g[0] * 0.7))
      target = Math.max(target, stall * blend + target * (1 - blend))
    }
    if (s.cvt) {
      // CVT: 踏むと回転が先に上がって（クラッチがつながる回転域）、速度が上がるにつれて
      // さらに上がる。アクセルオフではクラッチが切れて回転が落ちる（速度比例の半分ほど）
      const launch = s.idle + (s.redline * 0.76 - s.idle) * Math.pow(throttle, 0.8)
      const rise = (s.redline * 0.24) * Math.min(1, kmh / g[0]) * throttle
      target = Math.max(target * 0.55, launch + rise)
    }
    target = Math.min(s.redline, Math.max(s.idle, target))
    // 回転数は少し遅れて付いていく（変速で落ちるときは速く、踏んで上がるときは踏み込みに応じて）
    // シフトダウンの直後は回転合わせで速く上がる
    const k = target < this.rpm ? 9 : this.shiftDir < 0 && this.sinceShift < 0.3 ? 14 : 4 + throttle * 6
    this.rpm += (target - this.rpm) * (1 - Math.exp(-k * dt))
  }

  /** 変速ショック（変速の直後 0.25 秒ほど 0 に近く、すぐ 1 に戻る） */
  get shiftDip(): number {
    return Math.min(1, 0.35 + this.sinceShift / 0.25 * 0.65)
  }
}
