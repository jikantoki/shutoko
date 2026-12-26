/**
 * K5 積雲（平らな底＋盛り上がる頂）検証（数値・合成）。
 *
 * - 密度の鉛直分布 cumulusProfile: 底より下は0、底で急に立ち上がり、
 *   中層（h=0.15〜0.45）が山、頂（h=1）で0.08まで減衰し連続であること
 * - 効き cumulusFactor: 夏の昼・快晴で最大、冬の昼は約0.22、
 *   夜・曇天・雨では弱まる／消えること（すべて連続）
 * - 3高度合成（シェーダーと同じ重み・閾値の再現）で、底だけの所に
 *   平らな棚が出て、頂は強い柱でだけ盛り上がること
 * - GLSL 鏡像: 定数が cumulus.ts から生成され、Environment.ts の
 *   中画質以上（#ifndef LITE）側にだけ入り、低画質は従来どおりであること
 * を数値で確かめる。GLSL のコンパイルと実画面の確認ではない。
 * 使い方: node tools/test-k5-cumulus.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CUMULUS_GLSL,
  CUMULUS_PROFILE,
  CUMULUS_SAMPLES,
  cumulusFactor,
  cumulusProfile,
  cumulusSeasonFactor,
} from '../apps/client/src/game/world/cumulus.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures++
    console.log(`NG: ${msg}`)
  } else {
    console.log(`OK: ${msg}`)
  }
}
const near = (a: number, b: number, eps = 1e-9): boolean => Math.abs(a - b) <= eps

// ---- 密度の鉛直分布 ----
console.log('密度分布 cumulusProfile(h)（h=0が底、1が頂）')
console.log(
  [-0.1, 0, 0.05, 0.08, 0.1, 0.16, 0.3, 0.42, 0.6, 0.82, 0.95, 1, 1.2]
    .map((h) => `h=${h}:${cumulusProfile(h).toFixed(3)}`)
    .join(' '),
)
assert(
  cumulusProfile(-0.5) === 0 && cumulusProfile(0) === 0 && cumulusProfile(Number.NaN) === 0,
  '底より下（h<=0）と不正値は密度0（雲は底で急に始まる）',
)
assert(
  cumulusProfile(0.05) < 0.25 &&
    cumulusProfile(0.1) > 0.7 &&
    cumulusProfile(CUMULUS_PROFILE.baseRise) > 0.99,
  `底の立ち上がりは狭い（h=0.05で${cumulusProfile(0.05).toFixed(3)}、0.10で${cumulusProfile(0.1).toFixed(3)}、${CUMULUS_PROFILE.baseRise}でほぼ最大）＝平らな底`,
)
let peakH = 0
let peakV = 0
for (let h = 0; h <= 1.2; h += 0.001) {
  const v = cumulusProfile(h)
  if (v > peakV) {
    peakV = v
    peakH = h
  }
}
assert(
  peakV > 0.999 && peakH >= 0.15 && peakH <= 0.45 && cumulusProfile(0.3) > 0.999,
  `山は中層（最大${peakV.toFixed(3)} が h=${peakH.toFixed(2)} 付近、h=0.30でもほぼ最大）`,
)
assert(
  near(cumulusProfile(1), CUMULUS_PROFILE.topResidual, 1e-9) &&
    cumulusProfile(0.82) < 0.35 &&
    cumulusProfile(1.2) === 0 &&
    cumulusProfile(2) === 0,
  `頂へ向けて減衰（h=0.82で${cumulusProfile(0.82).toFixed(3)}、h=1で${cumulusProfile(1).toFixed(3)}、h>=1.2で0）`,
)
let maxJump = 0
let risesOk = true
let fallsOk = true
for (let h = -0.2; h < 1.4; h += 0.001) {
  const a = cumulusProfile(h)
  const b = cumulusProfile(h + 0.001)
  maxJump = Math.max(maxJump, Math.abs(b - a))
  if (h < 0.15 && b < a - 1e-12) risesOk = false
  if (h >= 0.45 && b > a + 1e-12) fallsOk = false
}
assert(
  maxJump < 0.02 && risesOk && fallsOk,
  `分布は連続（刻み0.001の最大変化${maxJump.toFixed(4)}、傾き上限は底の急峻さ由来の約12/h）で、底側は単調増加・頂側は単調減少`,
)

// 3高度サンプルの重み（シェーダーが使う値）
const wBase = cumulusProfile(CUMULUS_SAMPLES.baseH)
const wMid = cumulusProfile(CUMULUS_SAMPLES.midH)
const wTop = cumulusProfile(CUMULUS_SAMPLES.topH)
const wSum = wBase + wMid + wTop
console.log(
  `3高度の重み: 底(h=${CUMULUS_SAMPLES.baseH})=${wBase.toFixed(3)} ` +
    `中(h=${CUMULUS_SAMPLES.midH})=${wMid.toFixed(3)} 頂(h=${CUMULUS_SAMPLES.topH})=${wTop.toFixed(3)}` +
    `（正規化 ${(wBase / wSum).toFixed(3)}/${(wMid / wSum).toFixed(3)}/${(wTop / wSum).toFixed(3)}）`,
)
assert(
  wMid > wBase && wBase > wTop && wTop > 0.15,
  '重みは中＞底＞頂（底は山の約半分、頂は約1/4で消えはしない）',
)
assert(
  CUMULUS_SAMPLES.baseUvScale > 1 && CUMULUS_SAMPLES.topUvScale < 1,
  `投影UVの視差（底×${CUMULUS_SAMPLES.baseUvScale}は地平線寄り、頂×${CUMULUS_SAMPLES.topUvScale}は天頂寄り）`,
)

// ---- 3高度合成の再現（シェーダーと同じ閾値・重み、快晴 cover=0.3） ----
const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
function compose(densityBase: number, densityMid: number, densityTop: number, cover = 0.3) {
  const aBase = smoothstep(0.96 - cover, 1.03 - cover, densityBase)
  const aMid = smoothstep(1.02 - cover, 1.28 - cover, densityMid)
  const aTop = smoothstep(1.10 - cover, 1.32 - cover, densityTop)
  const alpha = Math.min(
    1,
    Math.max(0, ((wBase * aBase + wMid * aMid + wTop * aTop) / wSum) * 1.08),
  )
  return { aBase, aMid, aTop, alpha }
}
// 密度の平均は約0.57、強い柱で0.85前後（Environment.ts の係数から）
const fringe = compose(0.72, 0.7, 0.7) // 底だけ閾値を超える縁
const body = compose(0.85, 0.85, 0.72) // 本体だが頂は弱い
const tower = compose(0.9, 0.92, 0.95) // 強い柱（頂まで届く）
console.log(
  `合成（快晴）: 縁 alpha=${fringe.alpha.toFixed(3)}(底${fringe.aBase.toFixed(2)}/中${fringe.aMid.toFixed(2)}/頂${fringe.aTop.toFixed(2)}) ` +
    `本体 alpha=${body.alpha.toFixed(3)}(頂${body.aTop.toFixed(2)}) 塔 alpha=${tower.alpha.toFixed(3)}(頂${tower.aTop.toFixed(2)})`,
)
assert(
  fringe.aBase > 0.9 && fringe.aTop === 0 && fringe.alpha > 0.25 && fringe.alpha < 0.45,
  '底だけの縁は鋭く立ち上がって平らな棚になる（頂は出ない）',
)
assert(
  body.aTop < 0.05 && tower.aTop > 0.5 && tower.alpha > body.alpha,
  '頂は強い柱でだけ盛り上がる（弱い本体ではほぼ出ない）',
)
assert(compose(0.5, 0.5, 0.5).alpha === 0, '薄い所（密度0.5）は快晴では雲にならない')

// ---- 季節・昼・天候のゲーティング ----
const summerNoon = cumulusFactor({ dayOfYear: 213, sunElevationDeg: 72, cloud: 0, rain: 0 })
const winterNoon = cumulusFactor({ dayOfYear: 15, sunElevationDeg: 31, cloud: 0, rain: 0 })
const springNoon = cumulusFactor({ dayOfYear: 92, sunElevationDeg: 55, cloud: 0, rain: 0 })
const summerMorning = cumulusFactor({ dayOfYear: 213, sunElevationDeg: 20, cloud: 0, rain: 0 })
const summerNight = cumulusFactor({ dayOfYear: 213, sunElevationDeg: -10, cloud: 0, rain: 0 })
const summerOvercast = cumulusFactor({ dayOfYear: 213, sunElevationDeg: 72, cloud: 0.95, rain: 0 })
const summerRain = cumulusFactor({ dayOfYear: 213, sunElevationDeg: 72, cloud: 0.4, rain: 1 })
console.log(
  `効き: 夏の正午=${summerNoon.toFixed(3)} 夏の朝(高度20度)=${summerMorning.toFixed(3)} ` +
    `夏の夜=${summerNight.toFixed(3)} 春の正午=${springNoon.toFixed(3)} 冬の正午=${winterNoon.toFixed(3)} ` +
    `夏の曇天=${summerOvercast.toFixed(3)} 夏の雨=${summerRain.toFixed(3)}`,
)
assert(near(summerNoon, 1), '夏の昼・快晴で最大（1）')
assert(
  winterNoon > 0.15 && winterNoon < 0.3 && springNoon < 0.3,
  `冬・春の昼は約0.22残る（冬=${winterNoon.toFixed(3)}、春=${springNoon.toFixed(3)}。形は年中少し効き、夏に強調）`,
)
assert(
  summerMorning > winterNoon && summerMorning < summerNoon && summerNight < 0.1,
  `朝は昼より弱く、夜はほぼ消える（朝=${summerMorning.toFixed(3)}、夜=${summerNight.toFixed(3)}）`,
)
assert(
  summerOvercast === 0 && summerRain === 0,
  '曇天（雲量0.95）・雨では0（従来の雲に戻る）',
)
assert(
  cumulusSeasonFactor(185) === 1 &&
    cumulusSeasonFactor(245) === 1 &&
    cumulusSeasonFactor(92) === 0 &&
    cumulusSeasonFactor(15) === 0,
  '季節係数は7月初め〜9月初めが最大、春・冬は0',
)
let gateJump = 0
for (let d = 1; d < 365; d++) {
  gateJump = Math.max(
    gateJump,
    Math.abs(
      cumulusFactor({ dayOfYear: d + 1, sunElevationDeg: 50, cloud: 0, rain: 0 }) -
        cumulusFactor({ dayOfYear: d, sunElevationDeg: 50, cloud: 0, rain: 0 }),
    ),
  )
}
for (let el = -20; el < 80; el += 0.5) {
  gateJump = Math.max(
    gateJump,
    Math.abs(
      cumulusFactor({ dayOfYear: 213, sunElevationDeg: el + 0.5, cloud: 0, rain: 0 }) -
        cumulusFactor({ dayOfYear: 213, sunElevationDeg: el, cloud: 0, rain: 0 }),
    ),
  )
}
assert(gateJump < 0.05, `効きは通日・太陽高度に対して連続（最大変化${gateJump.toFixed(4)}）`)

// ---- GLSL 鏡像と低画質の分離 ----
assert(
  CUMULUS_GLSL.includes('float cumulusProfile(float h)') &&
    CUMULUS_GLSL.includes(`h / ${CUMULUS_PROFILE.baseRise}`) &&
    CUMULUS_GLSL.includes(`(h - ${CUMULUS_PROFILE.topTaperStart})`) &&
    CUMULUS_GLSL.includes(`1.0 - ${1 - CUMULUS_PROFILE.topResidual} *`),
  'GLSL の密度分布は TS の定数（底の幅・減衰開始・頂の残り）から生成されている',
)
const env = readFileSync(join(root, 'apps/client/src/game/world/Environment.ts'), 'utf8')
const skyStart = env.indexOf('const skyFragment')
const skyEnd = env.indexOf('export class Environment')
const sky = env.slice(skyStart, skyEnd)
const liteSplit = sky.indexOf('#else')
const midPlus = sky.slice(0, liteSplit)
const lite = sky.slice(liteSplit)
assert(
  sky.includes('#ifndef LITE\n${CUMULUS_GLSL}\n#endif') &&
    midPlus.includes('cumulusProfile(${CUMULUS_SAMPLES.baseH.toFixed(2)})') &&
    midPlus.includes('cumulusProfile(${CUMULUS_SAMPLES.midH.toFixed(2)})') &&
    midPlus.includes('cumulusProfile(${CUMULUS_SAMPLES.topH.toFixed(2)})'),
  '密度分布と3高度サンプルは中画質以上（#ifndef LITE）側に入っている',
)
assert(
  !lite.includes('cumulusProfile') && !lite.includes('densityBase') && lite.includes('liteDensity'),
  '低画質（LITE）は従来の軽い雲のまま（積雲の計算なし）',
)
assert(
  sky.includes('uniform float cumulus;') &&
    env.includes('cumulus: { value: 0 }') &&
    env.includes('u.cumulus.value = cumulusFactor({') &&
    env.includes('dayOfYear: sky.dayOfYear') &&
    env.includes('sunElevationDeg: sky.sunElevationDeg'),
  'cumulus uniform は季節（通日）と太陽高度から毎フレーム渡される',
)
// 底の縁は頂より鋭い（閾値の幅で確認）
const baseWidth = 1.03 - 0.96
const topWidth = 1.32 - 1.1
assert(
  sky.includes('smoothstep(0.96 - cover, 1.03 - cover, densityBase)') &&
    sky.includes('smoothstep(1.10 - cover, 1.32 - cover, densityTop)') &&
    baseWidth < topWidth / 2,
  `底の縁は鋭く（幅${baseWidth.toFixed(2)}）、頂の縁は広い（幅${topWidth.toFixed(2)}）`,
)

if (failures > 0) {
  console.log(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
