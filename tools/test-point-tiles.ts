/**
 * 点データタイル（pointTiles.ts）のテスト。
 * 使い方: node tools/test-point-tiles.ts
 *
 * 2026-12-24 L2（点データタイル化）。signs と building-names の
 * 出力先衝突がクライアント側でも起きないこと、半径内タイル選択、
 * manifest 検証を確認する。
 */
import {
  parsePointManifest,
  pointTileDirUrl,
  pointTileDistance,
  pointTilesInRadius,
  LEGACY_TILE_KEY,
} from '../apps/client/src/game/world/pointTiles.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// 出力先の分離（tile_points.py と同じ規則）
check('shops は tiles/', pointTileDirUrl('data/shops/shops.json') === 'data/shops/tiles')
check('facilities は tiles/', pointTileDirUrl('data/facilities/facilities.json') === 'data/facilities/tiles')
check('building-names は tiles/', pointTileDirUrl('data/buildings/building-names.json') === 'data/buildings/tiles')
check('signs は signs-tiles/', pointTileDirUrl('data/buildings/signs.json') === 'data/buildings/signs-tiles')
check('auto は auto-tiles/', pointTileDirUrl('data/facilities/auto.json') === 'data/facilities/auto-tiles')
check('large は large-tiles/', pointTileDirUrl('data/facilities/large.json') === 'data/facilities/large-tiles')
check('poi は poi-tiles/', pointTileDirUrl('data/facilities/poi.json') === 'data/facilities/poi-tiles')
check('parking は parking-tiles/', pointTileDirUrl('data/parking/parking.json') === 'data/parking/parking-tiles')
check('billboards は billboards-tiles/', pointTileDirUrl('data/buildings/billboards.json') === 'data/buildings/billboards-tiles')
check('opening-hours は opening-hours-tiles/', pointTileDirUrl('data/extras/opening-hours.json') === 'data/extras/opening-hours-tiles')
check('bus は bus-tiles/', pointTileDirUrl('data/extras/bus.json') === 'data/extras/bus-tiles')

// manifest 検証
const good = parsePointManifest({ version: 2, tileSize: 1000, key: 'shops', total: 3, tiles: { '0_0': 3 } })
check('manifest 正常', good !== null && good.total === 3)
check('manifest 旧形式（versionなし）も可', parsePointManifest({ tileSize: 1000, key: 'shops', total: 0, tiles: {} }) !== null)
check('manifest 不正は null', parsePointManifest({ tileSize: 'x' }) === null && parsePointManifest(null) === null)
check('manifest tiles配列は null', parsePointManifest({ tileSize: 1000, key: 'k', total: 0, tiles: [] }) === null)

// 半径内タイル選択（manifest に在るものだけ）
const manifest = { tileSize: 1000, key: 'shops', total: 4, tiles: { '0_0': 1, '1_0': 1, '5_5': 1, '-1_-1': 1 } }
const near = pointTilesInRadius(manifest, 500, 500, 600)
check('半径600mは中心と隣だけ', near.includes('0_0') && near.includes('1_0') && !near.includes('5_5'))
check('半径0でも中心タイル', pointTilesInRadius(manifest, 500, 500, 0).join() === '0_0')
check('データの無いセルは読まない', pointTilesInRadius(manifest, 2500, 500, 400).length === 0)

// 破棄判定の距離
check('中心タイル距離は負', pointTileDistance('0_0', 1000, 500, 500) < 0)
check('遠いタイル距離は大きい', pointTileDistance('5_5', 1000, 500, 500) > 4000)
check('疑似タイルは常に0', pointTileDistance(LEGACY_TILE_KEY, 1000, 99999, 99999) === 0)

console.log(fail ? `NG fail=${fail}` : '全て合格')
process.exit(fail ? 1 : 0)
