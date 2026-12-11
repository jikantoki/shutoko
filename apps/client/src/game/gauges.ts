/**
 * 二眼メーターの演出用モデル（架空の燃料）。
 * 実在の車両データではなく、走行状態からそれらしく動かすだけ。
 * 燃料とオドメーター（総走行距離）は端末に保存して次回も続きから。
 * 燃料は空になっても走れなくはならず、残りわずか（5%）で減り止まる。
 */

export interface GaugeInput {
  /** アクセルの踏み込み（0〜1。巡航中は軽い扱い） */
  load: number
  /** 速さ（km/h。絶対値） */
  speedKmh: number
}

const FUEL_KEY = 'shutoko.gauges.v1'
/** 燃料の下限（ここで減り止まる。走れなくはならない） */
export const FUEL_MIN = 0.05

export class GaugeModel {
  /** 燃料（0〜1） */
  fuel: number
  /** オドメーター（総走行距離 km）。ページ離脱後も保持 */
  odometerKm: number
  private saveTimer = 0

  constructor() {
    const saved = loadSaved()
    this.fuel = saved.fuel
    this.odometerKm = saved.odometerKm
  }

  update(dt: number, input: GaugeInput): void {
    if (dt <= 0) return
    const load = clamp01(input.load)
    const speed = Math.max(0, input.speedKmh)

    // 燃料: 満タンから数十時間走れるくらい緩やかに減る
    // （巡航で1時間に約3%、全開続きでも約12%）
    const perHour = 0.008 + load * 0.07 + Math.min(speed, 200) / 200 * 0.04
    this.fuel = Math.max(FUEL_MIN, this.fuel - (perHour * dt) / 3600)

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
