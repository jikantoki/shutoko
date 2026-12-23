/**
 * 高速料金の単価と首都高速／それ以外の判別の検証。
 * 首都高速は直線1kmあたり100コイン、それ以外の高速道路はその25%の
 * 25コイン。乗り継いだ場合は区間ごとに分けて合算する。
 *
 * 使い方: node tools/test-highway-toll.ts
 */
import { readFileSync } from 'node:fs'
import {
  HIGHWAY_TOLL_OTHER_PER_KM,
  HIGHWAY_TOLL_PER_KM,
  highwayTollFor,
  highwayTollForSegments,
  highwayTollKindOf,
} from '../apps/client/src/game/highwayToll.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// 単価: 首都高100コイン/km、それ以外は25%の25コイン/km
assert(HIGHWAY_TOLL_PER_KM === 100, `首都高の単価は100コイン/km（${HIGHWAY_TOLL_PER_KM}）`)
assert(HIGHWAY_TOLL_OTHER_PER_KM === 25, `首都高以外の単価は25コイン/km（${HIGHWAY_TOLL_OTHER_PER_KM}）`)
assert(highwayTollFor(10000, 'shutoko') === 1000, '首都高10kmは1000コイン')
assert(highwayTollFor(10000, 'other') === 250, '首都高以外10kmは250コイン（25%）')
assert(highwayTollFor(10000) === 1000, '区分省略時は首都高の単価')
assert(highwayTollFor(0, 'other') === 0, '距離0は0コイン')
assert(highwayTollFor(-100, 'other') === 0, '負の距離は0コイン')

// 乗り継ぎ: 区間ごとに分けて合算する
assert(
  highwayTollForSegments({ shutokoM: 10000, otherM: 20000 }) === 1500,
  '首都高10km＋他高速20kmは1000+500=1500コイン',
)
assert(highwayTollForSegments({ shutokoM: 0, otherM: 40000 }) === 1000, '他高速40kmだけなら1000コイン')

// 判別: 首都高速
const mw = (name: string, ref = '') => highwayTollKindOf({ kind: 'motorway', name, ref })
assert(mw('首都高速都心環状線', 'C1') === 'shutoko', '首都高速都心環状線は首都高')
assert(mw('首都高速湾岸線', 'B') === 'shutoko', '首都高速湾岸線は首都高')
assert(mw('首都高速神奈川7号横浜北線') === 'shutoko', '首都高速神奈川線は首都高')
assert(mw('', 'C2') === 'shutoko', 'ref=C2は首都高')

// 判別: 首都高速以外
assert(mw('第三京浜道路') === 'other', '第三京浜道路は首都高以外')
assert(mw('東名高速道路', 'E1') === 'other', '東名高速道路は首都高以外')
assert(mw('中央自動車道', 'E20') === 'other', '中央自動車道は首都高以外')
assert(mw('京葉道路', 'E14') === 'other', '京葉道路は首都高以外')
assert(mw('東京湾アクアライン;東京湾横断・木更津東金道路') === 'other', 'アクアラインは首都高以外')
assert(mw('東京外環自動車道', 'C3') === 'other', '外環道は首都高以外（C3でも首都高にしない）')
assert(mw('首都圏中央連絡自動車道;さがみ縦貫道路') === 'other', '圏央道は首都高以外')
assert(mw('東京高速道路') === 'other', '東京高速道路（KK線）は首都高以外')
assert(mw('', 'E51') === 'other', 'E番号は首都高以外')

// 判別できないものは null（直前の区分を引き継ぐ／本線で決める）
assert(mw('飯田橋入口') === null, '入口名だけでは判別しない')
assert(mw('') === null, '名前なしは判別しない')
assert(
  highwayTollKindOf({ kind: 'primary', name: '首都高速都心環状線' }) === null,
  'motorway以外は判別しない',
)

// 配線: Game は乗り継ぎで区間を切り、区分ごとにサーバーへ申告する。
// サーバーも区分で単価を決める（クライアント申告額は信用しない）
const game = read('apps/client/src/game/Game.ts')
assert(game.includes("chargeServer('highway-other'"), '他高速区間は highway-other で申告する')
assert(game.includes('applyHighwayKindPending'), '乗り継ぎ地点で区間を切る')
assert(game.includes('classifyHighwayEdge'), 'ランプは先の本線の区分で数える')
const php = read('apps/account/src/EconomyTrait.php')
assert(php.includes("$kind === 'highway-other' ? 25 : 100"), 'サーバーの単価も首都高100・それ以外25')

console.log('全て合格')
