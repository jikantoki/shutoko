/**
 * テクスチャメモリ判定（textureMemory.ts）のテスト。Android OOM 対策で
 * 低画質（textureScale 0.5）だけ半解像度・小型化し、中画質以上は
 * 従来どおりであることを確認する。
 * 使い方: node tools/test-texture-memory.ts
 */
import {
  atlasLayout,
  guidePxPerM,
  isLowTextureScale,
  layerChunkBytes,
  layerSpec,
  retainedMargin,
  textureFactor,
} from '../apps/client/src/game/world/textureMemory.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

const LOW = 0.5
const MID = 1
const ULTRA = 2
const MiB = 1024 * 1024

// 低画質判定: 0.5 以下だけ低。中・高・最高は従来どおり
check('textureScale 0.5 は低', isLowTextureScale(LOW))
check('textureScale 1 は低でない', !isLowTextureScale(MID))
check('textureScale 2 は低でない', !isLowTextureScale(ULTRA))
check('倍率は低だけ0.5', textureFactor(LOW) === 0.5 && textureFactor(MID) === 1 && textureFactor(ULTRA) === 1)

// 店看板の層: 中以上 1024×192×64層、低 512×96×16層
const shopMid = layerSpec(1024, 192, 64, MID)
const shopLow = layerSpec(1024, 192, 64, LOW)
check('店看板・中は従来どおり', shopMid.width === 1024 && shopMid.height === 192 && shopMid.chunkSize === 64)
check('店看板・低は512×96・16層', shopLow.width === 512 && shopLow.height === 96 && shopLow.chunkSize === 16)
check(
  '店看板チャンクは約64MiB→約4MiB',
  Math.abs(layerChunkBytes(shopMid) / MiB - 64) < 1 && Math.abs(layerChunkBytes(shopLow) / MiB - 4) < 0.5,
)

// 施設看板の層: 中以上 512×128×64層、低 256×64×16層
const facMid = layerSpec(512, 128, 64, MID)
const facLow = layerSpec(512, 128, 64, LOW)
check('施設看板・中は従来どおり', facMid.width === 512 && facMid.height === 128 && facMid.chunkSize === 64)
check('施設看板・低は256×64・16層', facLow.width === 256 && facLow.height === 64 && facLow.chunkSize === 16)
check(
  '施設看板チャンクは約21MiB→約1.3MiB',
  Math.abs(layerChunkBytes(facMid) / MiB - 21.3) < 1 && layerChunkBytes(facLow) / MiB < 1.5,
)

// 日よけ: 低でも層数が小さい分だけチャンクは64層まで許す
const awnLow = layerSpec(128, 128, 256, LOW, 64)
check('日よけ・低は64×64・64層', awnLow.width === 64 && awnLow.height === 64 && awnLow.chunkSize === 64)
check('最高画質でも層は拡大しない', layerSpec(1024, 192, 64, ULTRA).width === 1024)

// 名前アトラス: 行数は実件数（数件でもフルサイズにしない）、低は半解像度
const shopName3 = atlasLayout(3, 6, 24, 320, 40, MID)
check('店名3件は1行だけ（1920×40）', shopName3.rows === 1 && shopName3.width === 1920 && shopName3.height === 40)
const shopNameFull = atlasLayout(144, 6, 24, 320, 40, MID)
check('店名144件は従来どおり1920×960', shopNameFull.rows === 24 && shopNameFull.width === 1920 && shopNameFull.height === 960)
const shopNameLow = atlasLayout(144, 6, 24, 320, 40, LOW)
check('店名・低は半解像度960×480', shopNameLow.width === 960 && shopNameLow.height === 480 && shopNameLow.factor === 0.5)
const bldg5 = atlasLayout(5, 4, 16, 512, 64, MID)
check('建物名5件は2行（2048×128）', bldg5.rows === 2 && bldg5.width === 2048 && bldg5.height === 128)
const bldgLow = atlasLayout(64, 4, 16, 512, 64, LOW)
check('建物名64件・低は1024×512', bldgLow.width === 1024 && bldgLow.height === 512)
check('0件でも1行は確保する', atlasLayout(0, 6, 24, 320, 40, MID).rows === 1)
check('上限行数を超えない', atlasLayout(10000, 6, 24, 320, 40, MID).rows === 24)

// 保持マージン: 低だけ200mまで短縮、中以上は従来値
check('保持マージン・中は600mのまま', retainedMargin(600, MID) === 600)
check('保持マージン・低は600→200m', retainedMargin(600, LOW) === 200)
check('保持マージン・低は300→200m', retainedMargin(300, LOW) === 200)
check('保持マージン・低でも元が短ければそのまま', retainedMargin(100, LOW) === 100)

// 案内標識: 中以上は192/256px/m、低は半分
check('青・緑看板は中192px/m・低96px/m', guidePxPerM(false, MID) === 192 && guidePxPerM(false, LOW) === 96)
check('路線番号は中256px/m・低128px/m', guidePxPerM(true, MID) === 256 && guidePxPerM(true, LOW) === 128)
check('最高画質でも案内標識は拡大しない', guidePxPerM(false, ULTRA) === 192)

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
