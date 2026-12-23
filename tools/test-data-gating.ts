/**
 * 低画質データゲーティング判定（dataGating.ts）の検証
 * （Android OOM 対策・Issue #1 項目11）。
 * 低画質（lite）ではバス停・建物名看板・屋上広告・小物POI・営業時間・
 * 住所を読まず、中画質以上では全部従来どおり読むこと。
 * 店・施設・駐車場・大型施設など街の核は低画質でも読むことを確認する。
 *
 * 使い方: node tools/test-data-gating.ts
 */
import {
  isLiteGatedUrl,
  liteDataGatingEnabled,
  setLiteDataGating,
  shouldSkipLiteData,
} from '../apps/client/src/game/world/dataGating.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const DATA = '/data'
// Game.ts の遅延タスクが実際に渡す形の URL
const GATED = [
  `${DATA}/extras/bus-01.json`,
  `${DATA}/extras/bus-06.json`,
  `${DATA}/extras/bus.json`,
  `${DATA}/buildings/signs.json`,
  `${DATA}/buildings/billboards.json`,
  `${DATA}/facilities/poi.json`,
  `${DATA}/extras/opening-hours.json`,
  `${DATA}/extras/address.json`,
]
const KEPT = [
  `${DATA}/shops/shops.json`,
  `${DATA}/shops/fronts.json`,
  `${DATA}/facilities/facilities.json`,
  `${DATA}/facilities/auto.json`,
  `${DATA}/facilities/large.json`,
  `${DATA}/parking/parking.json`,
  `${DATA}/extras/index.json`,
  `${DATA}/extras/subway.json`,
  `${DATA}/buildings/building-names.json`,
  `${DATA}/buildings/osm-buildings.json`,
  `${DATA}/landuse/landuse.json`,
  `${DATA}/water/water.json`,
  `${DATA}/rail/rail.json`,
  `${DATA}/rail/stations.json`,
]

for (const url of GATED) {
  assert(isLiteGatedUrl(url), `ゲート対象: ${url}`)
  assert(shouldSkipLiteData(url, true), `低画質では読まない: ${url}`)
  assert(!shouldSkipLiteData(url, false), `中画質以上では読む: ${url}`)
}
for (const url of KEPT) {
  assert(!isLiteGatedUrl(url), `ゲート対象外: ${url}`)
  assert(!shouldSkipLiteData(url, true), `低画質でも読む: ${url}`)
  assert(!shouldSkipLiteData(url, false), `中画質以上でも読む: ${url}`)
}

// 相対パス・クエリ付き・別ホストの絶対URLでも末尾で判定できる
assert(isLiteGatedUrl('data/extras/bus-03.json'), '相対パスのバス停も対象')
assert(isLiteGatedUrl('/data/buildings/signs.json?v=2'), 'クエリ付きの建物名看板も対象')
assert(isLiteGatedUrl('https://example.com/data/extras/address.json'), '絶対URLの住所も対象')
// 似た名前を誤って止めない
assert(isLiteGatedUrl('/data/extras/bus.json'), 'bus.json（タイル取得の入口）も対象')
assert(!isLiteGatedUrl('/data/buildings/signs-backup.json'), 'signs-backup.json は対象外')
assert(!isLiteGatedUrl('/data/facilities/poi-extra.json'), 'poi-extra.json は対象外')

// 状態の出し入れ（RoadBuilder.setLite から入る想定）
assert(liteDataGatingEnabled() === false, '初期状態はゲーティング無効（中画質以上と同じ）')
setLiteDataGating(true)
assert(liteDataGatingEnabled() === true, 'lite で有効になる')
setLiteDataGating(false)
assert(liteDataGatingEnabled() === false, 'lite を切ると無効に戻る')

console.log('全て合格')
