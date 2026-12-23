/**
 * 立体の建物が入っていない地域の判定と、その使い道の配線の検証。
 * 2026-12-24、建物の無い地域を地図でグレーアウトし、配達・タクシーの
 * 集荷地点／配送先とサーバー抜き打ちイベントの目的地に選ばないようにした。
 * 判定は建物タイル索引（500mタイル）の5×5タイル合計棟数で、
 * 都心の公園・駅まわり（単タイルは棟数0でも近傍は多い）を
 * 誤って無建物地域にしないことを固定する。
 *
 * 使い方: node tools/test-building-coverage.ts
 */
import { readFileSync } from 'node:fs'
import {
  BUILDING_COVERAGE_MIN_AROUND,
  BuildingCoverage,
} from '../packages/shared/src/buildingCoverage.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// 合成索引: 都心（中心タイルは公園で0棟、周りは密集）と、
// 郊外の孤立した数棟だけの地域、索引に無い地域
const tiles: { x: number; z: number; count: number }[] = []
for (let x = -2; x <= 2; x++) {
  for (let z = -2; z <= 2; z++) {
    if (x === 0 && z === 0) continue // 公園・駅のタイル（索引に無い）
    tiles.push({ x, z, count: 300 })
  }
}
tiles.push({ x: 20, z: 20, count: 3 }) // 孤立した数棟
tiles.push({ x: 40, z: 0, count: BUILDING_COVERAGE_MIN_AROUND }) // 閾値ちょうど
const cov = new BuildingCoverage({ tileSize: 500, tiles })

assert(cov.tileCount === tiles.length, '索引のタイル数を保持する')
assert(cov.hasBuildings(250, 250), '都心の公園タイル（単体0棟）でも近傍が密集していれば建物あり')
assert(cov.countAround(250, 250) === 24 * 300, '近傍合計は5×5タイル分')
assert(!cov.hasBuildings(20 * 500 + 250, 20 * 500 + 250), '孤立した数棟だけの地域は無建物地域')
assert(cov.hasBuildings(40 * 500 + 250, 250), '閾値ちょうどの合計は建物あり')
assert(!cov.hasBuildings(100 * 500, 100 * 500), '索引の範囲外は無建物地域')
assert(!cov.tileHasBuildings(-100, -100), '範囲外タイルは無建物地域')
assert(cov.tileHasBuildings(0, 0), 'タイル判定も近傍合計で見る')

// 空の索引ではどこも無建物地域（呼び出し側は索引が無いとき判定自体を作らない）
const empty = new BuildingCoverage({ tileSize: 500, tiles: [] })
assert(!empty.hasBuildings(0, 0), '空の索引はどこも無建物地域')

// 配線: 地図3種（全体地図・ミニマップ・/view）のグレーアウト
const worldMap = read('apps/client/src/game/ui/WorldMap.ts')
assert(worldMap.includes('buildingCoverage.draw(ctx, matrix'), '全体地図は無建物地域をグレーアウトする')
assert(worldMap.includes('this.buildingCoverage.version'), '索引の読み込み完了で静的レイヤーを描き直す')
const minimap = read('apps/client/src/game/ui/Minimap.ts')
assert(minimap.includes('this.buildingCoverage.draw('), 'ミニマップもグレーアウトする')
const layer = read('apps/client/src/game/ui/buildingCoverageLayer.ts')
assert(layer.includes("'rgba(38, 42, 52, 0.8)'"), 'グレーアウトは80%（幕の不透明度0.8）')
const viewPage = read('apps/client/src/pages/ViewPage.vue')
assert(viewPage.includes("buildingIndexUrl: `${DATA}/bldg/index.json`"), '/view もグレーアウトする')

// 配線: 配達・タクシーの集荷地点／配送先の除外
const game = read('apps/client/src/game/Game.ts')
assert(game.includes('this.buildingCoverage.hasBuildings(e.cx, e.cz)'), '配達候補エッジから無建物地域を除く')
assert(game.includes('!this.buildingCoverage.hasBuildings(smp.x, smp.z)'), '拾った集荷・配送地点でも再判定する')
assert(game.includes("buildingIndexUrl: `${DATA}/bldg/index.json`"), '全体地図へ建物タイル索引を渡す')

// 配線: サーバー抜き打ちイベントの目的地の除外
const server = read('apps/server/src/index.ts')
assert(server.includes('buildingCoverage.hasBuildings(e.cx, e.cz)'), 'イベント候補エッジから無建物地域を除く')
assert(server.includes('buildingCoverage.hasBuildings(pt.x, pt.z)'), 'イベント地点でも再判定して引き直す')

console.log('全件合格')
