/**
 * Muse35 夜景エミッシブ統一の検証（docs/r4-muse35.md）。
 *
 * 使い方: node tools/test-r4-muse35-night-emission.ts
 *
 * 確認すること:
 * - 発光度が日照（cityLights/night）と天候（曇り・雨）に連続追随し、
 *   夕暮れ・夜明け・0時跨ぎに段差がない
 * - 広い面の発光上限がブルーム閾値（夜1.35）を下回る（白飛び防止）
 * - 繁華街の窓点灯密度が上がり、住宅地は静かなまま（上限は据え置き）
 * - 建物名看板の用途係数が安定し、店舗・宿泊 > 住宅・倉庫
 * - シェーダー内定数が nightEmission.ts と一致する（文字列照合の回帰）
 */
import { readFileSync } from 'node:fs'
import {
  buildingLitRatio,
  buildingSignEmissive,
  buildingSignUsageFactor,
  buildingWindowGlow,
  deepNightFactor,
  EMISSIVE_CAPS,
  emissionFactor,
  lateActivityFactor,
  nightEmissionUniform,
  setNightEmissionFromSky,
  shopSignEmissive,
  windowBusyFactor,
} from '../apps/client/src/game/world/nightEmission.ts'
import { bloomParams, shopGlassEmissive } from '../apps/client/src/game/glare.ts'

let passed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  passed++
  console.log(`OK: ${msg}`)
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

// ---- 発光度の基本（昼/夕暮れ/夜/天候） ----
const dayClear = { night: 0, cityLights: 0, day: 1, cloud: 0, rain: 0 }
const dayCloudy = { ...dayClear, cloud: 0.72 }
const dayRain = { ...dayClear, cloud: 1, rain: 1 }
const dusk = { night: 0.3, cityLights: 0.7, day: 0.25, cloud: 0, rain: 0 }
const night = { night: 1, cityLights: 1, day: 0, cloud: 0, rain: 0 }
assert(emissionFactor(dayClear) === 0, '昼・快晴は発光度0')
assert(emissionFactor(night) === 1, '夜は発光度1')
assert(
  emissionFactor(dayCloudy) > 0.1 && emissionFactor(dayCloudy) < 0.25,
  `曇りの昼は少し早めに点く（${emissionFactor(dayCloudy).toFixed(3)}）`,
)
assert(
  emissionFactor(dayRain) > emissionFactor(dayCloudy) && emissionFactor(dayRain) <= 0.3,
  `雨の昼は曇りより少し強く、上限0.3（${emissionFactor(dayRain).toFixed(3)}）`,
)
assert(emissionFactor(dusk) === 0.7, '夕暮れは cityLights 主軸（night より前倒し）')
assert(
  emissionFactor({ night: Number.NaN, cityLights: 2, day: -1, cloud: 9, rain: 9 }) === 1,
  '異常入力でも0〜1に収まる',
)

// 夕暮れの連続性: cityLights を細かく刻んでも段差がない
let maxStep = 0
let prev = emissionFactor({ night: 0, cityLights: 0, day: 1, cloud: 0.3, rain: 0 })
for (let i = 1; i <= 1000; i++) {
  const cl = i / 1000
  const e = emissionFactor({ night: Math.max(0, cl * 1.4 - 0.4), cityLights: cl, day: 1 - cl, cloud: 0.3, rain: 0 })
  maxStep = Math.max(maxStep, Math.abs(e - prev))
  prev = e
}
assert(maxStep < 0.005, `夕暮れの発光度に段差なし（最大刻み ${maxStep.toFixed(4)}）`)

// 0時跨ぎの連続性（深夜係数・繁華街活動度）
for (const [name, fn] of [
  ['deepNightFactor', deepNightFactor],
  ['lateActivityFactor', lateActivityFactor],
] as const) {
  let step = 0
  let p = fn(22)
  for (let m = 1; m <= 8 * 60; m++) {
    const v = fn(22 + m / 60)
    step = Math.max(step, Math.abs(v - p))
    p = v
  }
  // 48〜90分かけて移る勾配は1分で最大0.032。段差（従来の0.53跳び）とは分ける
  assert(step < 0.04, `${name} は22時→6時に段差なし（最大1分刻み ${step.toFixed(4)}）`)
  assert(near(fn(23.999), fn(0), 0.01), `${name} は0時跨ぎで連続`)
}
assert(deepNightFactor(12) === 0 && deepNightFactor(1) > 0.9, '深夜係数は昼0・深夜ほぼ1')
assert(lateActivityFactor(20) === 1 && lateActivityFactor(3) === 0, '繁華街活動度は20時1・3時0')

// ---- 看板・店先の昼夜ランプと上限 ----
assert(near(shopSignEmissive(0), 0.07), '店看板は昼0.07（従来0.22固定から沈める）')
assert(near(shopSignEmissive(1), 0.36), '店看板は夜0.36（従来0.22から密度を上げる）')
assert(near(buildingSignEmissive(0), 0.08), '建物名看板は昼0.08（従来0.4固定）')
assert(near(buildingSignEmissive(1), 0.52), '建物名看板は夜0.52')
assert(near(shopGlassEmissive(1), EMISSIVE_CAPS.shopGlassNight), 'ガラス店先の夜上限が基準表と一致')
let mono = true
let prevSign = -1
for (let i = 0; i <= 100; i++) {
  const v = shopSignEmissive(i / 100)
  if (v < prevSign) mono = false
  prevSign = v
}
assert(mono, '店看板の発光は発光度に対して単調')

// 広い面の上限 × aLit最大1.2 でもブルーム閾値未満
const threshold = bloomParams(0, 0, 0).threshold
assert(near(threshold, EMISSIVE_CAPS.bloomThresholdNight), 'ブルーム夜閾値が基準表と一致（1.35）')
for (const [name, cap] of Object.entries(EMISSIVE_CAPS)) {
  if (name === 'bloomThresholdNight' || name === 'windowDensity') continue
  assert(cap * 1.2 < threshold, `${name} 上限${cap}×1.2 が閾値${threshold}未満`)
}
assert(EMISSIVE_CAPS.windowDensity === 0.92, '窓点灯率の上限0.92は据え置き')

// ---- 窓の点灯（地域差と昼夜） ----
assert(near(buildingLitRatio(0), 0.08) && near(buildingLitRatio(1), 0.34), '窓点灯率の素は昼0.08→夜0.34')
assert(near(buildingWindowGlow(0), 0.18) && near(buildingWindowGlow(1), 1), '窓明かりは昼0.18→夜1.0')
assert(near(windowBusyFactor(1), 1.5), '繁華街の窓密度係数1.50（従来1.35）')
assert(near(windowBusyFactor(0), 0.82), '住宅地の窓密度係数0.82（従来0.85）')
assert(windowBusyFactor(1) / 1.35 > 1.1, '繁華街の発光密度は従来比+10%以上（上限据え置き）')

// 同じ露出での比較（住宅街 vs 繁華街、営業中 vs 閉店後）
// 窓密度の期待値 = litRatio × litScale × 地域係数（他の係数は共通として省略）
const litNight = buildingLitRatio(1)
const residential = litNight * 0.18 * windowBusyFactor(0) // 住宅・深夜の残り明かり
const downtown = litNight * 1.0 * windowBusyFactor(1) // 繁華街・営業中
assert(downtown > residential * 8, `夜の窓密度は繁華街 ${downtown.toFixed(3)} >> 住宅街深夜 ${residential.toFixed(3)}`)
const closedSign = shopSignEmissive(1) * 0.04 // 閉店後 CLOSED_LIT
const openSign = shopSignEmissive(1) * 1.0
assert(openSign > closedSign * 20, '閉店後の看板発光は営業中の1/20以下（シャッターと併せて消える）')

// ---- 建物名看板の用途係数（安定性） ----
assert(buildingSignUsageFactor(3) === 1 && buildingSignUsageFactor(5) === 0.95, '店舗・宿泊の看板は明るい')
assert(buildingSignUsageFactor(2) === 0.45 && buildingSignUsageFactor(9) === 0.35, '住宅・倉庫の看板は控えめ')
assert(buildingSignUsageFactor(99) === 0.6, '未知の用途は中間値')

// ---- 共有 uniform ----
setNightEmissionFromSky(night)
assert(nightEmissionUniform.value === 1, '共有 uniform は夜に1')
setNightEmissionFromSky(dayClear)
assert(nightEmissionUniform.value === 0, '共有 uniform は昼に0')

// ---- シェーダー内定数との一致（回帰） ----
const buildingSrc = readFileSync(
  new URL('../apps/client/src/game/world/buildingMaterial.ts', import.meta.url),
  'utf8',
)
assert(buildingSrc.includes('density *= 0.82 + 0.68 * busy;'), 'buildingMaterial の地域係数が windowBusyFactor と一致')
assert(
  buildingSrc.includes('smoothstep(23.0, 24.5, hourT) * (1.0 - smoothstep(26.0, 29.0, hourT))'),
  'buildingMaterial の深夜係数が deepNightFactor と一致',
)
assert(
  buildingSrc.includes('smoothstep(9.5, 10.0, hourL) * (1.0 - smoothstep(23.6, 24.4, hourL))'),
  'buildingMaterial の繁華街活動度が lateActivityFactor と一致',
)
assert(buildingSrc.includes('setNightEmissionFromSky(sky)'), 'applySkyToBuildings が共有発光度を更新する')
const shopsSrc = readFileSync(new URL('../apps/client/src/game/world/Shops.ts', import.meta.url), 'utf8')
assert(!shopsSrc.includes('SHOP_SIGN_EMISSIVE'), 'Shops に看板発光の固定値が残っていない')
assert(shopsSrc.includes('shopSignEmissive(e)'), 'Shops.setNight が看板発光をランプさせる')
const signsSrc = readFileSync(
  new URL('../apps/client/src/game/world/BuildingSigns.ts', import.meta.url),
  'utf8',
)
assert(!signsSrc.includes('emissiveIntensity: 0.4'), 'BuildingSigns に発光固定値0.4が残っていない')
assert(signsSrc.includes('nightEmissionUniform'), 'BuildingSigns が共有発光度を読む')
assert(signsSrc.includes("'aGlow'"), 'BuildingSigns が用途係数属性を持つ')

console.log(`\n全${passed}件 OK`)
