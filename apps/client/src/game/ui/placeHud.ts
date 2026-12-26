/**
 * G12: 場所・時刻・天気 HUD の純粋ロジック（表示文字列の組み立て、
 * 住所引きの間引き、スポーン／ジャンプ時カードの表示タイミング）。
 *
 * Vue にも住所データにも依存しないので、tools/test-place-hud.ts で
 * そのまま検証できる。実際の状態保持と住所引きは placeHudStore.ts、
 * 表示は components/PlaceHud.vue が担う。
 *
 * 天気はサーバーが決める3種類（packages/shared/src/weather.ts の
 * WeatherKind と同じ文字列）。実在の天気との同期はしない。
 */

/** サーバーの天気（WeatherKind と同じ値。ここでは依存を切るため再宣言） */
export type PlaceWeatherKind = 'clear' | 'cloudy' | 'rain'

const WEATHER_LABELS: Record<PlaceWeatherKind, string> = {
  clear: '晴れ',
  cloudy: '曇り',
  rain: '雨',
}

const WEATHER_GLYPHS: Record<PlaceWeatherKind, string> = {
  clear: '☀',
  cloudy: '☁',
  rain: '☔',
}

function isWeatherKind(v: unknown): v is PlaceWeatherKind {
  return v === 'clear' || v === 'cloudy' || v === 'rain'
}

/** 天気の表示名（晴れ／曇り／雨）。未知の値・未受信は空文字（表示側で省く） */
export function weatherLabel(kind: string | null | undefined): string {
  return isWeatherKind(kind) ? WEATHER_LABELS[kind] : ''
}

/** 天気の小さな記号（ラベルの補助。読み上げ対象にはしない） */
export function weatherGlyph(kind: string | null | undefined): string {
  return isWeatherKind(kind) ? WEATHER_GLYPHS[kind] : ''
}

/** 住所引き（game/address.ts の Address）のうち表示に使う部分 */
export interface PlaceParts {
  prefecture?: string | null
  municipality?: string | null
  town?: string | null
}

/** 住所が引けない場所（海上・範囲外・データなし）の表示 */
export const UNKNOWN_PLACE = '場所不明'

function clean(v: string | null | undefined): string {
  return (v ?? '').trim()
}

/**
 * 常時表示用の短い場所名（例: 千代田区丸の内一丁目、横浜市都筑区○○）。
 * 都県は省く。市区町村が無ければ町名、町名が無ければ市区町村、
 * どちらも無ければ都県、それも無ければ「場所不明」。
 * 市区町村と町名が同じ文字列のときは重ねない。
 */
export function formatPlaceShort(parts: PlaceParts | null | undefined): string {
  if (!parts) return UNKNOWN_PLACE
  const prefecture = clean(parts.prefecture)
  const municipality = clean(parts.municipality)
  const town = clean(parts.town)
  if (municipality && town) return municipality === town ? municipality : `${municipality}${town}`
  return municipality || town || prefecture || UNKNOWN_PLACE
}

/**
 * カード用の正式な場所名（例: 東京都千代田区丸の内一丁目）。
 * 都県が市区町村の頭に既に含まれていれば重ねない。
 */
export function formatPlaceFull(parts: PlaceParts | null | undefined): string {
  if (!parts) return UNKNOWN_PLACE
  const prefecture = clean(parts.prefecture)
  const short = formatPlaceShort(parts)
  if (short === UNKNOWN_PLACE) return UNKNOWN_PLACE
  if (!prefecture || short.startsWith(prefecture)) return short
  return `${prefecture}${short}`
}

/**
 * ゲーム内時刻（0〜24 の小数。24以上・負数は1日で巻き戻す）を HH:MM にする。
 * 分は切り捨て（17:30:59 は 17:30）。数値でないときは --:--。
 */
export function formatClock(hour: number): string {
  if (!Number.isFinite(hour)) return '--:--'
  const wrapped = ((hour % 24) + 24) % 24
  const h = Math.floor(wrapped)
  const m = Math.floor((wrapped - h) * 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** 常時表示1行分（読み上げ用ラベルにも使う）。空の要素は省く */
export function formatPlaceHudLine(
  placeShort: string,
  clock: string,
  weather: string | null | undefined,
): string {
  return [clean(placeShort), clean(clock), weatherLabel(weather)].filter(Boolean).join(' · ')
}

/**
 * 住所引きの間引き。HUD 更新（毎フレーム〜4回/秒）から呼ばれても、
 * 前回引いた地点から十分動いたときだけ引き直す。
 *
 * - 初回は必ず引く
 * - 前回地点から moveM（既定120m）以上動いたら引く
 *   （町名の粒度は数百mなので、120m未満の移動で表示はほぼ変わらない）
 * - ゆっくりした移動でも staleM（既定30m）以上動いて staleMs（既定5秒）
 *   経てば引く（渋滞で少しずつ町境を越える場合の追随）
 * - force（スポーン／ジャンプ直後）は距離によらず引く
 */
export class PlaceLookupThrottle {
  private lastX = 0
  private lastZ = 0
  private lastAt = 0
  private hasLast = false

  private moveM: number
  private staleM: number
  private staleMs: number

  constructor(moveM = 120, staleM = 30, staleMs = 5000) {
    this.moveM = moveM
    this.staleM = staleM
    this.staleMs = staleMs
  }

  /** 今引くべきか。引くと決めたら record() で地点と時刻を記録すること */
  shouldLookup(x: number, z: number, nowMs: number, force = false): boolean {
    if (force || !this.hasLast) return true
    const dist = Math.hypot(x - this.lastX, z - this.lastZ)
    if (dist >= this.moveM) return true
    return dist >= this.staleM && nowMs - this.lastAt >= this.staleMs
  }

  record(x: number, z: number, nowMs: number): void {
    this.lastX = x
    this.lastZ = z
    this.lastAt = nowMs
    this.hasLast = true
  }

  reset(): void {
    this.hasLast = false
  }
}

/** カードのフェードイン時間（ms） */
export const PLACE_CARD_IN_MS = 250
/** カードをそのまま出す時間（ms、フェードイン後） */
export const PLACE_CARD_HOLD_MS = 3200
/** カードのフェードアウト時間（ms） */
export const PLACE_CARD_OUT_MS = 700

export type PlaceCardPhase = 'hidden' | 'in' | 'hold' | 'out'

/**
 * スポーン／ジャンプ時カードの表示タイミング。
 * trigger() のたびに最初から（連続ジャンプでは新しいカードで出し直す）。
 * 時刻は呼び出し側が渡す（テストで決定的に検証するため）。
 */
export class PlaceCardMachine {
  private startedAt: number | null = null
  /** 出し直しのたびに増える通し番号（古い非同期結果を捨てる判定にも使う） */
  key = 0

  trigger(nowMs: number): number {
    this.startedAt = nowMs
    return ++this.key
  }

  phaseAt(nowMs: number): PlaceCardPhase {
    if (this.startedAt === null) return 'hidden'
    const t = nowMs - this.startedAt
    if (t < 0) return 'in'
    if (t < PLACE_CARD_IN_MS) return 'in'
    if (t < PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS) return 'hold'
    if (t < PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS + PLACE_CARD_OUT_MS) return 'out'
    return 'hidden'
  }

  /** フェードアウト開始までの残り（ms）。既に過ぎていれば 0 */
  msUntilOut(nowMs: number): number {
    if (this.startedAt === null) return 0
    return Math.max(0, this.startedAt + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS - nowMs)
  }

  reset(): void {
    this.startedAt = null
  }
}
