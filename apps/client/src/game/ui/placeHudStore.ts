/**
 * G12: 場所・時刻・天気 HUD の状態と、ゲーム本体（Game.ts）からの入口。
 *
 * Game.ts 側の接続は3か所だけ（詳細は統合担当への報告参照）:
 * - HUD 更新のたび（hud.clock を書く所）: updatePlaceHud(x, z, serverWeather)
 * - スポーン完了後・ジャンプで実際に移った直後:
 *   showPlaceCard('spawn' | 'jump', x, z, clock.label, serverWeather)
 * - dispose 時: resetPlaceHud()
 *
 * 時刻そのものは既存の hud.clock（サーバー時刻）を表示側が読む。
 * 天気はサーバーの天気（serverWeather）を渡す想定で、「晴れ固定」設定で
 * 自分の画面だけ晴れにしていても、表示はサーバーの天気のままになる
 * （HUD の時計が「昼固定」でもサーバー時刻なのと同じ扱い）。
 * 住所引きは PlaceLookupThrottle で間引くので、毎フレーム呼んでもよい。
 */
import { reactive, watch } from 'vue'
import { lookupAddress, lookupAddressSync } from '../address.ts'
import { hud } from '../state.ts'
import {
  formatPlaceFull,
  formatPlaceShort,
  PlaceCardMachine,
  PlaceLookupThrottle,
  PLACE_CARD_OUT_MS,
  weatherGlyph,
  weatherLabel,
  type PlaceParts,
  type PlaceWeatherKind,
} from './placeHud.ts'

export type PlaceCardReason = 'spawn' | 'jump'

export const placeHud = reactive({
  /** 常時表示の場所名（例: 千代田区丸の内一丁目）。初回引き前は空 */
  placeShort: '',
  /** カード用の場所名（例: 東京都千代田区丸の内一丁目） */
  placeFull: '',
  /** 天気の表示名（晴れ／曇り／雨）。未受信・未知は空 */
  weather: '',
  /** 天気の記号（☀／☁／☔） */
  weatherGlyph: '',
  /** スポーン／ジャンプ時カード */
  card: {
    visible: false,
    /** フェードアウト中か（表示側の opacity 遷移用） */
    fadingOut: false,
    /** 出し直しの通し番号（Vue の key 用） */
    key: 0,
    /** 見出し（正式な場所名。引けなければ「場所不明」） */
    place: '',
    /** 補足（例: 現在地 · 17:30 · 晴れ） */
    sub: '',
  },
})

const throttle = new PlaceLookupThrottle()
const cardMachine = new PlaceCardMachine()
let cardTimers: ReturnType<typeof setTimeout>[] = []
/** 読み込み画面の裏で呼ばれたカード（読み込み完了後にそのまま出す） */
let pendingCard: {
  reason: PlaceCardReason
  x: number
  z: number
  clock: string
  weather: PlaceWeatherKind | string | null | undefined
} | null = null
let stopLoadingWatch: (() => void) | null = null

function applyPlace(parts: PlaceParts | null): void {
  placeHud.placeShort = formatPlaceShort(parts)
  placeHud.placeFull = formatPlaceFull(parts)
}

function applyWeather(weather: PlaceWeatherKind | string | null | undefined): void {
  placeHud.weather = weatherLabel(weather)
  placeHud.weatherGlyph = weatherGlyph(weather)
}

/**
 * HUD 更新のたびに呼ぶ。天気表示は毎回更新し（安い）、住所引きは
 * 120m以上動いたとき等だけ行う。引けない場所では「場所不明」になり、
 * 前の場所名を残して嘘の表示にはしない。
 */
export function updatePlaceHud(
  x: number,
  z: number,
  weather: PlaceWeatherKind | string | null | undefined,
): void {
  applyWeather(weather)
  const now = Date.now()
  if (!throttle.shouldLookup(x, z, now)) return
  throttle.record(x, z, now)
  applyPlace(lookupAddressSync(x, z))
}

function clearCardTimers(): void {
  for (const t of cardTimers) clearTimeout(t)
  cardTimers = []
}

function cardSub(reason: PlaceCardReason, clock: string, weather: string): string {
  const head = reason === 'spawn' ? '現在地' : 'ジャンプ先'
  return [head, clock.trim(), weather].filter(Boolean).join(' · ')
}

/**
 * スポーン／ジャンプの場所カードを出す（操作は塞がない。数秒で消える）。
 * 住所をその場で引き直し、常時表示も同じ結果にそろえる。
 * 住所データがまだ読み込めていない場合は、読み込み完了を待って
 * カード表示中に見出しだけ差し替える（間に合わなければ「場所不明」のまま消える）。
 * 読み込み画面が出ている間（スポーン直後）に呼ばれたら、画面が消えてから出す。
 */
export function showPlaceCard(
  reason: PlaceCardReason,
  x: number,
  z: number,
  clock: string,
  weather: PlaceWeatherKind | string | null | undefined,
): void {
  if (hud.loading) {
    pendingCard = { reason, x, z, clock, weather }
    if (!stopLoadingWatch) {
      stopLoadingWatch = watch(
        () => hud.loading,
        (loading) => {
          if (loading || !pendingCard) return
          const p = pendingCard
          pendingCard = null
          stopLoadingWatch?.()
          stopLoadingWatch = null
          showPlaceCard(p.reason, p.x, p.z, p.clock, p.weather)
        },
      )
    }
    return
  }

  const now = Date.now()
  throttle.record(x, z, now)
  const addr = lookupAddressSync(x, z)
  applyPlace(addr)
  applyWeather(weather)

  const key = cardMachine.trigger(now)
  clearCardTimers()
  placeHud.card.key = key
  placeHud.card.place = formatPlaceFull(addr)
  placeHud.card.sub = cardSub(reason, clock, weatherLabel(weather))
  placeHud.card.fadingOut = false
  placeHud.card.visible = true

  cardTimers.push(
    setTimeout(() => {
      if (cardMachine.key !== key) return
      placeHud.card.fadingOut = true
    }, cardMachine.msUntilOut(now)),
    setTimeout(
      () => {
        if (cardMachine.key !== key) return
        placeHud.card.visible = false
        placeHud.card.fadingOut = false
      },
      cardMachine.msUntilOut(now) + PLACE_CARD_OUT_MS,
    ),
  )

  if (!addr) {
    // 住所データ未読み込みの可能性。完了を待って、同じカードが
    // まだ出ている間だけ見出しと常時表示を直す
    void lookupAddress(x, z).then((late) => {
      if (!late || cardMachine.key !== key || !placeHud.card.visible) return
      applyPlace(late)
      placeHud.card.place = formatPlaceFull(late)
    })
  }
}

/** プレイ終了時（Game.dispose）に呼ぶ。カードとタイマーを残さない */
export function resetPlaceHud(): void {
  clearCardTimers()
  cardMachine.reset()
  throttle.reset()
  pendingCard = null
  stopLoadingWatch?.()
  stopLoadingWatch = null
  placeHud.placeShort = ''
  placeHud.placeFull = ''
  placeHud.weather = ''
  placeHud.weatherGlyph = ''
  placeHud.card.visible = false
  placeHud.card.fadingOut = false
  placeHud.card.place = ''
  placeHud.card.sub = ''
}
