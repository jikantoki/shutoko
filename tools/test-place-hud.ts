/**
 * G12 場所・時刻・天気 HUD の検証。実行: node tools/test-place-hud.ts
 *
 * - 場所名の組み立て（短い形／正式な形、欠けた要素、引けない場合）
 * - 時刻 HH:MM（巻き戻し・切り捨て・異常値）と天気ラベル
 * - 住所引きの間引き（距離・時間・強制）
 * - スポーン／ジャンプ時カードのフェードのタイミングと出し直し
 */
import {
  formatClock,
  formatPlaceFull,
  formatPlaceHudLine,
  formatPlaceShort,
  PlaceCardMachine,
  PlaceLookupThrottle,
  PLACE_CARD_HOLD_MS,
  PLACE_CARD_IN_MS,
  PLACE_CARD_OUT_MS,
  UNKNOWN_PLACE,
  weatherGlyph,
  weatherLabel,
} from '../apps/client/src/game/ui/placeHud.ts'

let failures = 0
function check(name: string, ok: boolean): void {
  if (!ok) {
    failures++
    console.error(`失敗: ${name}`)
  }
}

// 場所名: 通常（23区・政令市・県内の市）
const marunouchi = { prefecture: '東京都', municipality: '千代田区', town: '丸の内一丁目' }
check('短い形は市区町村＋町名', formatPlaceShort(marunouchi) === '千代田区丸の内一丁目')
check('正式な形は都県から', formatPlaceFull(marunouchi) === '東京都千代田区丸の内一丁目')
check(
  '政令市は区まで含む',
  formatPlaceShort({ prefecture: '神奈川県', municipality: '横浜市都筑区', town: '中川中央一丁目' }) ===
    '横浜市都筑区中川中央一丁目',
)
check(
  '県内の市',
  formatPlaceFull({ prefecture: '埼玉県', municipality: '川口市', town: '西川口六丁目' }) ===
    '埼玉県川口市西川口六丁目',
)

// 場所名: 欠けた要素・重なり・引けない場合
check('町名なしは市区町村だけ', formatPlaceShort({ prefecture: '東京都', municipality: '千代田区', town: '' }) === '千代田区')
check('市区町村なしは町名だけ', formatPlaceShort({ prefecture: '東京都', municipality: '', town: '丸の内一丁目' }) === '丸の内一丁目')
check('都県だけなら都県', formatPlaceShort({ prefecture: '東京都', municipality: null, town: undefined }) === '東京都')
check('全部なしは場所不明', formatPlaceShort({ prefecture: ' ', municipality: '', town: '' }) === UNKNOWN_PLACE)
check('null は場所不明', formatPlaceShort(null) === UNKNOWN_PLACE && formatPlaceFull(null) === UNKNOWN_PLACE)
check('undefined は場所不明', formatPlaceShort(undefined) === UNKNOWN_PLACE)
check(
  '市区町村と町名が同じなら重ねない',
  formatPlaceShort({ prefecture: '東京都', municipality: '千代田区', town: '千代田区' }) === '千代田区',
)
check(
  '都県が市区町村の頭にあれば重ねない',
  formatPlaceFull({ prefecture: '東京', municipality: '東京都心', town: '丸の内' }) === '東京都心丸の内',
)
check('前後の空白は落とす', formatPlaceShort({ municipality: ' 千代田区 ', town: ' 丸の内一丁目 ' }) === '千代田区丸の内一丁目')

// 時刻 HH:MM
check('17:30', formatClock(17.5) === '17:30')
check('9時はゼロ埋め', formatClock(9 + 5 / 60) === '09:05')
check('0時', formatClock(0) === '00:00')
check('23:59台は切り捨て', formatClock(23.999) === '23:59')
check('24時は0時へ巻き戻す', formatClock(24) === '00:00')
check('25.5時は1:30', formatClock(25.5) === '01:30')
check('負数は前日へ巻き戻す', formatClock(-0.5) === '23:30')
check('NaN は --:--', formatClock(Number.NaN) === '--:--')
check('Infinity は --:--', formatClock(Number.POSITIVE_INFINITY) === '--:--')

// 天気ラベル（サーバーの3種類だけ。未知は空で省く）
check('晴れ', weatherLabel('clear') === '晴れ')
check('曇り', weatherLabel('cloudy') === '曇り')
check('雨', weatherLabel('rain') === '雨')
check('未知の天気は空', weatherLabel('snow') === '' && weatherLabel(null) === '' && weatherLabel(undefined) === '')
check('記号', weatherGlyph('clear') === '☀' && weatherGlyph('cloudy') === '☁' && weatherGlyph('rain') === '☔')
check('未知の記号は空', weatherGlyph('snow') === '')

// 常時表示1行分
check(
  '場所・時刻・天気',
  formatPlaceHudLine('千代田区丸の内一丁目', '17:30', 'clear') === '千代田区丸の内一丁目 · 17:30 · 晴れ',
)
check('天気なしは省く', formatPlaceHudLine('千代田区丸の内一丁目', '17:30', null) === '千代田区丸の内一丁目 · 17:30')
check('場所なしは省く', formatPlaceHudLine('', '17:30', 'rain') === '17:30 · 雨')

// 住所引きの間引き
{
  const th = new PlaceLookupThrottle()
  check('初回は引く', th.shouldLookup(0, 0, 0))
  th.record(0, 0, 0)
  check('止まっていれば引かない', !th.shouldLookup(0, 0, 60_000))
  check('119mでは引かない', !th.shouldLookup(119, 0, 1000))
  check('120mで引く', th.shouldLookup(120, 0, 1000))
  check('斜めでも距離で判定', th.shouldLookup(90, 90, 1000)) // 約127m
  check('30m未満は時間が経っても引かない', !th.shouldLookup(29, 0, 60_000))
  check('30mでも5秒未満は引かない', !th.shouldLookup(30, 0, 4999))
  check('30m＋5秒で引く', th.shouldLookup(30, 0, 5000))
  check('強制は距離によらず引く', th.shouldLookup(0, 0, 0, true))
  th.record(120, 0, 1000)
  check('記録後は新しい地点が基準', !th.shouldLookup(120, 0, 2000) && th.shouldLookup(240, 0, 2000))
  th.reset()
  check('リセット後は初回扱い', th.shouldLookup(120, 0, 2000))
}

// カードのタイミング
{
  const card = new PlaceCardMachine()
  check('出す前は非表示', card.phaseAt(0) === 'hidden' && card.msUntilOut(0) === 0)
  const key1 = card.trigger(1000)
  check('直後はフェードイン', card.phaseAt(1000) === 'in')
  check('フェードイン終了で保持', card.phaseAt(1000 + PLACE_CARD_IN_MS) === 'hold')
  check(
    '保持の終わりまで表示',
    card.phaseAt(1000 + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS - 1) === 'hold',
  )
  check(
    '保持後はフェードアウト',
    card.phaseAt(1000 + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS) === 'out',
  )
  check(
    'フェードアウト後は非表示',
    card.phaseAt(1000 + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS + PLACE_CARD_OUT_MS) === 'hidden',
  )
  check('フェードアウト開始までの残り', card.msUntilOut(1000) === PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS)
  check('過ぎていれば残り0', card.msUntilOut(1000 + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS + 1) === 0)

  // 連続ジャンプ: 出し直すと最初からで、通し番号が変わる
  const key2 = card.trigger(2000)
  check('出し直しで通し番号が変わる', key2 !== key1 && card.key === key2)
  check('出し直し直後はフェードイン', card.phaseAt(2000) === 'in')
  check(
    '古い終了時刻では消えない',
    card.phaseAt(1000 + PLACE_CARD_IN_MS + PLACE_CARD_HOLD_MS + PLACE_CARD_OUT_MS) === 'hold',
  )
  card.reset()
  check('リセットで非表示', card.phaseAt(2000) === 'hidden')
}

if (failures > 0) {
  console.error(`${failures} 件失敗`)
  process.exit(1)
}
console.log('すべて合格')
