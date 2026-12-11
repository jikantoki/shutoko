/**
 * 二眼メーターの演出用モデル（架空の油温・燃料・ドライブモード）。
 * 実在の車両データではなく、走行状態からそれらしく動かすだけ。
 * 燃料とオドメーター（総走行距離）は端末に保存して次回も続きから。
 * 燃料は空になっても走れなくはならず、残りわずか（5%）で減り止まる。
 * 油温は起動時は冷間から。
 */

export type DriveMode = 'ECO' | 'NORMAL' | 'SPORT'

export interface GaugeInput {
  /** 回転数のレッドラインに対する割合（0〜1） */
  rpmRatio: number
  /** アクセルの踏み込み（0〜1。巡航中は軽い扱い） */
  load: number
  /** 速さ（km/h。絶対値） */
  speedKmh: number
}

const FUEL_KEY = 'shutoko.gauges.v1'
/** 燃料の下限（ここで減り止まる。走れなくはならない） */
export const FUEL_MIN = 0.05

export class GaugeModel {
  /** 油温（℃）。起動時は冷間 */
  oilTemp = 35
  /** 燃料（0〜1） */
  fuel: number
  /** オドメーター（総走行距離 km）。ページ離脱後も保持 */
  odometerKm: number
  driveMode: DriveMode = 'NORMAL'
  private modeTimer = 0
  private saveTimer = 0

  constructor() {
    const saved = loadSaved()
    this.fuel = saved.fuel
    this.odometerKm = saved.odometerKm
  }

  update(dt: number, input: GaugeInput): void {
    if (dt <= 0) return
    const load = clamp01(input.load)
    const rpmRatio = clamp01(input.rpmRatio)
    const speed = Math.max(0, input.speedKmh)

    // 油温: 目標温度へゆっくり近づく。適温は90℃前後、
    // 高回転・高負荷を続けると少し上がり、止まっていると少し下がる
    const heat = Math.max(0, rpmRatio - 0.55) / 0.45 // 高回転の度合い 0〜1
    const target = 88 + heat * 22 + load * 6 - (speed < 1 ? 6 : 0)
    const tau = target > this.oilTemp ? 75 : 240 // 温まるのは速め、冷えるのはゆっくり
    this.oilTemp += (target - this.oilTemp) * (1 - Math.exp(-dt / tau))

    // 燃料: 満タンから数十時間走れるくらい緩やかに減る
    // （巡航で1時間に約3%、全開続きでも約12%）
    const perHour = 0.008 + load * 0.07 + Math.min(speed, 200) / 200 * 0.04
    this.fuel = Math.max(FUEL_MIN, this.fuel - (perHour * dt) / 3600)

    // ドライブモード: 踏み込みと回転から判定。ころころ変わらないよう
    // 同じ判定が2秒続いたら切り替える
    const want: DriveMode =
      load > 0.62 || rpmRatio > 0.78 ? 'SPORT' : load < 0.22 && rpmRatio < 0.45 ? 'ECO' : 'NORMAL'
    if (want === this.driveMode) {
      this.modeTimer = 0
    } else {
      this.modeTimer += dt
      if (this.modeTimer >= 2) {
        this.driveMode = want
        this.modeTimer = 0
      }
    }

    // オドメーター: 速度×時間で積算（後退も加算。地図ジャンプ等の
    // ワープでは速度が跳ねないので距離も跳ねない）。タブ復帰などで
    // dtが大きく跳ねた分は数えないよう1秒で頭打ちにする
    this.odometerKm += (speed * Math.min(dt, 1)) / 3600

    // 燃料とオドメーターは10秒ごとに保存（次回も続きから）
    this.saveTimer += dt
    if (this.saveTimer >= 10) {
      this.saveTimer = 0
      this.save()
    }
  }

  save(): void {
    try {
      localStorage.setItem(FUEL_KEY, JSON.stringify({ fuel: this.fuel, odometerKm: this.odometerKm }))
    } catch {
      // 保存できなくても遊べるようにする
    }
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function loadSaved(): { fuel: number; odometerKm: number } {
  let fuel = 0.82
  let odometerKm = 0
  try {
    const saved = JSON.parse(localStorage.getItem(FUEL_KEY) ?? 'null')
    if (saved && typeof saved.fuel === 'number' && saved.fuel >= FUEL_MIN && saved.fuel <= 1) fuel = saved.fuel
    if (saved && typeof saved.odometerKm === 'number' && saved.odometerKm >= 0) odometerKm = saved.odometerKm
  } catch {
    // 読めなければ初期値から
  }
  return { fuel, odometerKm }
}
