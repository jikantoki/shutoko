/**
 * 自然環境（空・霧・雨・水面・樹木・地形・土地利用）の純粋関数のテスト。
 * 使い方: node tools/test-muse-nature.ts
 */
import { readFileSync } from 'node:fs'
import {
  cloudAlpha,
  fogDensityFactor,
  glitterExponent,
  gustFactor,
  landUseVertexTint,
  puddleMaskValue,
  rainActiveFraction,
  rainSpeedScale,
  terrainTint,
  treeSwayAmount,
  twilightFactor,
  waterBodyMix,
  wetGroundStep,
} from '../apps/client/src/game/world/natureMath.ts'
import { shoreFoamStrength, waterKind } from '../apps/client/src/game/world/waterShader.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// ブルーアワー: 昼と真夜中では0、太陽が地平線の少し下で最大
check('ブルーアワーは昼に0', twilightFactor(0.5) === 0)
check('ブルーアワーは真夜中に0', twilightFactor(-0.8) === 0)
check('ブルーアワーは日没直後に強い', twilightFactor(-0.06) > 0.8)
check('ブルーアワーは滑らかに変化する',
  Math.abs(twilightFactor(-0.1) - twilightFactor(-0.11)) < 0.05)

// 霧: 昼<夜<曇り<雨 の順に濃く、上限を超えない
const fogDay = fogDensityFactor({ day: 1, night: 0, cloud: 0, rain: 0, twilight: 0 })
const fogNight = fogDensityFactor({ day: 0, night: 1, cloud: 0, rain: 0, twilight: 0 })
const fogCloud = fogDensityFactor({ day: 1, night: 0, cloud: 1, rain: 0, twilight: 0 })
const fogRain = fogDensityFactor({ day: 1, night: 0, cloud: 1, rain: 1, twilight: 0 })
check('霧は昼が一番薄い', fogDay < fogNight && fogDay < fogCloud)
check('霧は雨が一番濃い', fogRain > fogCloud && fogRain > fogNight)
check('霧の倍率に上限がある', fogRain <= 2.6)
check('霧は従来の昼の倍率を保つ', near(fogDay, 0.65, 1e-9))

// 雨粒: 本数と速度で雨量を表す（濃さは変えない）
check('雨なしは0本', rainActiveFraction(0) === 0)
check('弱い雨でも3割は描く', rainActiveFraction(0.05) > 0.3)
check('強い雨は全部描く', near(rainActiveFraction(1), 1))
check('雨量で本数が単調に増える',
  rainActiveFraction(0.2) < rainActiveFraction(0.5) &&
  rainActiveFraction(0.5) < rainActiveFraction(0.9))
check('強い雨ほど速い', rainSpeedScale(1) > rainSpeedScale(0))

// 突風: 範囲内に収まり、時間で変化する
let gustMin = Infinity
let gustMax = -Infinity
for (let t = 0; t < 120; t += 0.37) {
  const g = gustFactor(t)
  gustMin = Math.min(gustMin, g)
  gustMax = Math.max(gustMax, g)
}
check('突風は0.65〜1.25に収まる', gustMin >= 0.65 && gustMax <= 1.25)
check('突風は時間で変化する', gustMax - gustMin > 0.15)

// 地面の濡れ: 速く濡れ、ゆっくり乾く
let wet = 0
for (let i = 0; i < 10; i++) wet = wetGroundStep(wet, 1, 1)
check('雨が続けば地面は濡れる', wet > 0.95)
let dried = wet
for (let i = 0; i < 10; i++) dried = wetGroundStep(dried, 0, 1)
check('雨上がり10秒ではまだ濡れている', dried > 0.7)
for (let i = 0; i < 300; i++) dried = wetGroundStep(dried, 0, 1)
check('長く降らなければ乾く', dried < 0.05)

// 水たまり: 乾くにつれて縮む（同じノイズ値でもマスクが下がる）
check('濡れているほど水たまりが広い',
  puddleMaskValue(0.2, 1) > puddleMaskValue(0.2, 0.3))
check('乾いた路面に水たまりはない', puddleMaskValue(-0.5, 0) === 0)
check('水たまりの中心は1', near(puddleMaskValue(1.5, 1), 1))

// 樹木の揺れ: 根元は0、樹冠ほど大きい
check('幹の根元は揺れない', treeSwayAmount(0.5, 1) === 0)
check('樹冠は揺れる', treeSwayAmount(6, 1) > 0.04)
check('揺れ幅は約5cm以内', treeSwayAmount(10, 1) <= 0.056)

// 地形の色: 低地は暗く、急斜面は岩色、南面は北面より明るい
const lowland = terrainTint(1, 0.01, 0, 0, 0, 0)
const plateau = terrainTint(40, 0.01, 0, 0, 0, 0)
check('低地は台地より暗い', lowland[0] < plateau[0])
const rock = terrainTint(60, 1.2, 1.2, 0, 0, 0)
check('急斜面は岩の灰色に寄る', Math.abs(rock[0] - rock[2]) < 0.08)
const south = terrainTint(30, 0.3, 0, -0.3, 100, 100)
const north = terrainTint(30, 0.3, 0, 0.3, 100, 100)
check('南向き斜面は北向きより明るく暖かい', south[0] > north[0] && south[2] < north[2] + 0.02)
// タイル境界の連続性: 座標を少し動かしても色は跳ばない
const t1 = terrainTint(10, 0.1, 0.1, 0, 999.9, 500)
const t2 = terrainTint(10, 0.1, 0.1, 0, 1000.1, 500)
check('地形色はタイル境界で跳ばない',
  Math.abs(t1[0] - t2[0]) < 0.01 && Math.abs(t1[1] - t2[1]) < 0.01)

// 土地利用: 緑地のむらは工業より強く、境界で跳ばない
const parkA = landUseVertexTint(0, 0, 0, [1, 1, 1])
const parkB = landUseVertexTint(0, 300, 200, [1, 1, 1])
const indA = landUseVertexTint(2, 0, 0, [1, 1, 1])
const indB = landUseVertexTint(2, 300, 200, [1, 1, 1])
check('緑地の色むらは工業より強い',
  Math.abs(parkA[0] - parkB[0]) > Math.abs(indA[0] - indB[0]))
const lu1 = landUseVertexTint(0, 999.9, 500, [1, 1, 1])
const lu2 = landUseVertexTint(0, 1000.1, 500, [1, 1, 1])
check('土地利用の色は境界で跳ばない', Math.abs(lu1[0] - lu2[0]) < 0.01)

// 水面: 穏やかな水ほど浅い色に寄り、遠くのきらめきは広がる
check('池は海より浅い色に寄る', waterBodyMix(1, 0.5, 0.5, 0) > waterBodyMix(0, 0.5, 0.5, 0))
check('水の色の混ぜ具合は0〜1', waterBodyMix(1, 1, 1, 1) <= 1 && waterBodyMix(0, 0, 0, -1) >= 0)
check('遠くのグリッターは指数が下がる', glitterExponent(3000, 720) < glitterExponent(100, 720))
check('近くのグリッターは鋭いまま', near(glitterExponent(50, 720), 720))
check('大きな低い水面は湾', waterKind(1000000, 0.1) === 'bay')
check('小さい水面は池', waterKind(1000, 0.1) === 'pond')
check('高い水面は池・お堀', waterKind(100000, 5) === 'pond')
check('中間の水面は河川', waterKind(50000, 0.1) === 'river')
check('泡は雨で弱まる', shoreFoamStrength(1, 100) < shoreFoamStrength(0, 100))
check('泡は遠くで消える', shoreFoamStrength(0, 2000) === 0)

// 雲: 雲量が増えるほど同じ密度でも覆う
check('雲量が多いほど覆う', cloudAlpha(0.6, 0.9) > cloudAlpha(0.6, 0.2))

// GLSL予約語の変数宣言が担当ファイルに残っていないこと
const shaderFiles = [
  'Environment.ts', 'Water.ts', 'WetRoadReflection.ts', 'Trees.ts', 'TreeBatch.ts',
]
const reserved = /\b(?:float|vec2|vec3|vec4|int|bool)\s+(?:patch|sample|filter|smooth|common|distance|texture|reflect|refract)\b/
for (const f of shaderFiles) {
  const src = readFileSync(
    new URL(`../apps/client/src/game/world/${f}`, import.meta.url), 'utf8')
  check(`${f} にGLSL予約語の変数宣言がない`, !reserved.test(src))
  // シェーダーテンプレート内のバッククォート混入（文字列が途中で終わる事故）の検出
  const backticks = (src.match(/`/g) ?? []).length
  check(`${f} のバッククォートが偶数`, backticks % 2 === 0)
}

if (fail > 0) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
