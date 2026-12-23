/**
 * 料金所ゾーンと建物の重なり判定の検証。
 * 玉川料金所（第三京浜、2026-12-24 実画面）では、両方向の車線をまたぐ
 * 細長い棟（高さ6.9m・足元581m²）が重心も頂点もゾーン外だったため
 * 除外されず、車線を塞ぐ建物の箱として残っていた。
 * 足元ポリゴンとゾーン矩形の重なりで判定する（tollZone.ts）。
 *
 * 使い方: node tools/test-toll-zone.ts
 */
import {
  footprintCoversTollZone,
  triangleHitsTollZoneWide,
} from '../apps/client/src/game/world/tollZone.ts'
import { insideTollBoothZone } from '../apps/client/src/game/world/tollBoothsData.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 玉川料金所の実棟（本番建物タイル -24_17 の #136、高さ6.9m）の足元
const tamagawaXs = [-11666.9, -11673.4, -11717.5, -11711.0]
const tamagawaZs = [8839.0, 8846.7, 8809.5, 8801.8]
const cx = tamagawaXs.reduce((a, b) => a + b, 0) / 4
const cz = tamagawaZs.reduce((a, b) => a + b, 0) / 4
assert(!insideTollBoothZone(cx, cz), '玉川の棟は重心がゾーン外（従来判定では残る）')
assert(
  !tamagawaXs.some((x, i) => insideTollBoothZone(x, tamagawaZs[i])),
  '玉川の棟は頂点もゾーン外（従来判定では残る）',
)
assert(footprintCoversTollZone(tamagawaXs, tamagawaZs), '玉川の棟は足元の重なりで除外対象になる')

// 隣の実在の棟（同タイル #525、高さ10.6m。料金所の脇の建物）は消さない
const neighborXs = [-11701.4, -11713.1, -11712.2, -11732.9, -11741.4, -11719.5, -11717.2, -11715.9, -11716.9, -11707.6]
const neighborZs = [8787.0, 8801.0, 8801.8, 8826.4, 8819.2, 8793.4, 8795.3, 8793.7, 8792.9, 8781.8]
assert(!footprintCoversTollZone(neighborXs, neighborZs), '料金所脇の実在の棟は除外しない')

// ゾーンの角に少しだけかかる棟は消さない（玉川スポット (-11679.9, 8835) の脇に置いた小さい矩形）
assert(
  !footprintCoversTollZone([-11660, -11652, -11652, -11660], [8852, 8852, 8860, 8860]),
  'ゾーンから離れた棟は除外しない',
)

// LOD2: 重心が広げたゾーンの外でも、三角形がゾーンと交われば消す
// （玉川スポットを横切る大きな屋根三角形）
assert(
  triangleHitsTollZoneWide([-11730, -11630, -11680], [8790, 8880, 8835]),
  'ゾーンを横切る大きな三角形は除外対象になる',
)
// 壁三角形の投影（線分）がゾーンを横切る場合も消す
assert(
  triangleHitsTollZoneWide([-11700, -11660, -11660], [8810, 8860, 8860]),
  '壁の線分がゾーンを横切る三角形は除外対象になる',
)
assert(
  !triangleHitsTollZoneWide([-11500, -11490, -11500], [8900, 8900, 8910]),
  'ゾーンから離れた三角形は除外しない',
)
console.log('all OK')
