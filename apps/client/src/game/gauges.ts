/**
 * 二眼メーターの演出用モデル（架空の燃料）。
 * 実在の車両データではなく、走行状態からそれらしく動かすだけ。
 * 燃料とオドメーター（総走行距離）はサーバーDB（player_state）に保存して次回も続きから。
 * localStorage には保存しない（オドメーターの巻き戻し・水増し防止のためサーバー側で検証する）。
 * 燃料は空になっても走れなくはならず、残りわずか（5%）で減り止まる。
 */

export interface GaugeInput {
  /** アクセルの踏み込み（0〜1。巡航中は軽い扱い） */
  load: number
  /** 速さ（km/h。絶対値） */
  speedKmh: number
}

/** 燃料の下限（ここで減り止まる。走れなくはならない） */
export const FUEL_MIN = 0.05

export class GaugeModel {
  /** 燃料（0〜1） */
  fuel: number
  /** オドメーター（総走行距離 km）。ページ離脱後も保持 */
  odometerKm: number
  private saveTimer = 0

  constructor(initial?: { fuel: number; odometerKm: number }) {
    this.fuel = initial?.fuel ?? 0.82
    this.odometerKm = initial?.odometerKm ?? 0
  }

  /** サーバーから取得した値で初期化する（ログイン直後・ゲーム開始時） */
  setInitial(fuel: number, odometerKm: number): void {
    if (Number.isFinite(fuel)) this.fuel = Math.max(FUEL_MIN, Math.min(1, fuel))
    if (Number.isFinite(odometerKm)) this.odometerKm = Math.max(this.odometerKm, odometerKm)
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

    // 燃料とオドメーターは10秒ごとにサーバーへ保存（次回も続きから）
    this.saveTimer += dt
    if (this.saveTimer >= 10) {
      this.saveTimer = 0
      this.save()
    }
  }

  save(): void {
    saver?.(this.fuel, this.odometerKm)
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

type GaugeSaver = (fuel: number, odometerKm: number) => void
let saver: GaugeSaver | null = null
/** サーバーへの保存フック（Game.ts が現在位置と一緒に送る） */
export function setGaugeSaver(fn: GaugeSaver | null): void {
  saver = fn
}
