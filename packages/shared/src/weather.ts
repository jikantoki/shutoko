/**
 * 天気（気まぐれに変わる。サーバーで決め、全員に同じ天気を配る。オフラインではブラウザ内で同じものを動かす）。
 *
 * - 晴れ・曇り・雨の3つ。2〜12分ごとの「変わり目」に次をランダムに決める（同じ天気のまま続くこともある）
 * - 変わり目の抽選は今の天気で重みが変わる（雨の次は曇りになりやすい、など）。
 *   長い目で見ると 晴れ約47%・曇り約33%・雨約20% の割合になる
 * - 見た目の切り替え（雲・雨粒・路面の濡れ）はクライアント側で数秒かけて混ぜるので、急には変わらない
 */

/** 天気の種類 */
export type WeatherKind = 'clear' | 'cloudy' | 'rain'

export const WEATHER_KINDS: WeatherKind[] = ['clear', 'cloudy', 'rain']

export function sanitizeWeatherKind(v: unknown): WeatherKind | undefined {
  return v === 'clear' || v === 'cloudy' || v === 'rain' ? v : undefined
}

/** 天気の今の様子（サーバー → クライアント） */
export interface WeatherState {
  weather: WeatherKind
}

/** 変わり目に次を選ぶ重み（行 = 今の天気、列 = clear / cloudy / rain） */
const NEXT_WEIGHTS: Record<WeatherKind, [number, number, number]> = {
  clear: [0.55, 0.3, 0.15],
  cloudy: [0.45, 0.3, 0.25],
  rain: [0.3, 0.45, 0.25],
}

export class WeatherModel {
  private kind: WeatherKind
  /** 管理画面で固定された天気（null = 気まぐれに変わる通常運転） */
  private fixed: WeatherKind | null = null
  /** 次の変わり目までの残り時間（s） */
  private left: number
  private r: () => number

  constructor(seed = Date.now()) {
    let h = seed >>> 0 || 1
    this.r = () => {
      h ^= h << 13
      h ^= h >>> 17
      h ^= h << 5
      return (h >>> 0) / 4294967296
    }
    // 起動直後の天気は、長い目で見た割合（晴れ47%・曇り33%・雨20%）で決める
    const p = this.r()
    this.kind = p < 0.47 ? 'clear' : p < 0.8 ? 'cloudy' : 'rain'
    // 最初の変わり目までの時間は短めにばらす（起動のたびに同じ長さ続かない）
    this.left = this.period() * this.r()
  }

  /** 次の変わり目までの時間（2〜12分） */
  private period(): number {
    return 120 + this.r() * 600
  }

  /** dt 秒進める */
  /** 天気を固定する（null で通常の気まぐれに戻す）。管理画面用 */
  setFixed(kind: WeatherKind | null): void {
    this.fixed = kind
    if (kind) this.kind = kind
    else this.left = this.period()
  }
  get fixedKind(): WeatherKind | null {
    return this.fixed
  }

  step(dt: number): void {
    if (this.fixed) return
    this.left -= dt
    while (this.left <= 0) {
      const w = NEXT_WEIGHTS[this.kind]
      const p = this.r()
      this.kind = p < w[0] ? 'clear' : p < w[0] + w[1] ? 'cloudy' : 'rain'
      this.left += this.period()
    }
  }

  get state(): WeatherState {
    return { weather: this.kind }
  }
}
