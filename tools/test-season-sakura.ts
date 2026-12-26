/**
 * 季節・サクラ（P1〜P4、2026-12-26）の検証。
 * 使い方: node tools/test-season-sakura.ts
 *
 * 太陽角度（至・分）、開花の山、街路樹抽選のサクラ率、
 * 花びらの数・描画命令の上限を数値で確かめる。
 */
import {
  bloomFactor,
  dayOfYearLabel,
  isBloomSeason,
  resolveDayOfYear,
  sanitizeDayOfYear,
  setSeasonSetting,
  SPRING_FIXED_DAY,
} from '../apps/client/src/game/world/season.ts'
import {
  createBodyPosition,
  solarDeclinationDeg,
  solarNoonHour,
  sunPosition,
  sunriseSunsetHours,
} from '../apps/client/src/game/world/daynight/solar.ts'
import { computeSky, createSkyState } from '../apps/client/src/game/world/DayNight.ts'
import { QUALITY, sanitizeQuality } from '../apps/client/src/game/quality.ts'
import { pickTreeSpecies, SAKURA_SPECIES, streetSpeciesWeights } from '../apps/client/src/game/world/Trees.ts'
import { MAX_PETALS, SakuraPetals } from '../apps/client/src/game/world/SakuraPetals.ts'
import * as THREE from 'three'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol

// ---------- P1: 太陽角度（東京 35.68N） ----------
// 南中高度 = 90 - 緯度 + 赤緯。夏至 約77.8度 / 春分・秋分 約54.3度 / 冬至 約30.9度
const pos = createBodyPosition()
const noonElevation = (doy: number) => sunPosition(solarNoonHour(doy), doy, pos).elevationDeg
for (const [name, doy, expected] of [
  ['春分(80)', 80, 54.3],
  ['夏至(172)', 172, 77.8],
  ['秋分(266)', 266, 54.3],
  ['冬至(355)', 355, 30.9],
] as const) {
  const el = noonElevation(doy)
  console.log(`  ${name}: 南中高度 ${el.toFixed(2)}度 (期待 約${expected}度) 赤緯 ${solarDeclinationDeg(doy).toFixed(2)}度`)
  check(near(el, expected, 1.2), `${name} の南中高度が期待値±1.2度`)
}
// 昼の長さ: 夏至 約14.4h / 冬至 約9.6h / 春分 約12h（太陽中心の地平線通過）
for (const [name, doy, expected] of [
  ['春分(80)', 80, 12.0],
  ['夏至(172)', 172, 14.4],
  ['冬至(355)', 355, 9.6],
] as const) {
  const { sunrise, sunset } = sunriseSunsetHours(doy)
  const len = sunset - sunrise
  console.log(`  ${name}: 日の出 ${sunrise.toFixed(2)}時 日没 ${sunset.toFixed(2)}時 昼 ${len.toFixed(2)}h`)
  check(near(len, expected, 0.35), `${name} の昼の長さが期待値±0.35h`)
}
// 季節で太陽が実際に変わる（同じ12時でも夏は高く冬は低い）
const summerNoon = sunPosition(12, 172, pos).elevationDeg
const winterNoon = sunPosition(12, 355, pos).elevationDeg
check(summerNoon - winterNoon > 40, `12時の太陽高度 夏-冬 = ${(summerNoon - winterNoon).toFixed(1)}度 (>40)`)

// ---------- P1: 日付の決め方 ----------
check(resolveDayOfYear('spring', 1) === SPRING_FIXED_DAY, '春固定は満開の通日')
check(resolveDayOfYear('manual', 200) === 200, '手動指定はその通日')
check(resolveDayOfYear('manual', 999) === 365, '手動指定は365で頭打ち')
check(sanitizeDayOfYear(Number.NaN) === SPRING_FIXED_DAY, '壊れた通日は既定へ')
const real = resolveDayOfYear('real', 1, new Date(2026, 11, 26))
check(real === 360, `現実同期 2026-12-26 → 通日${real} (期待360)`)
check(dayOfYearLabel(92) === '4月2日', `通日92の表示は ${dayOfYearLabel(92)}`)

// computeSky 省略時は季節設定に従う（Game.ts を変えずに太陽が季節で変わる）
setSeasonSetting('manual', 172)
const skySummer = computeSky(12, createSkyState())
setSeasonSetting('manual', 355)
const skyWinter = computeSky(12, createSkyState())
console.log(`  computeSky 12時: 夏至 高度${skySummer.sunElevationDeg.toFixed(1)}度 / 冬至 高度${skyWinter.sunElevationDeg.toFixed(1)}度`)
check(skySummer.dayOfYear === 172 && skyWinter.dayOfYear === 355, 'computeSky が季節設定の通日を使う')
check(skySummer.sunElevationDeg - skyWinter.sunElevationDeg > 40, 'computeSky の太陽高度が季節で変わる')
setSeasonSetting('real', SPRING_FIXED_DAY)

// ---------- P3: 開花の山 ----------
check(bloomFactor(60) === 0 && bloomFactor(120) === 0, '開花期の外は0')
check(bloomFactor(SPRING_FIXED_DAY) === 1, '春固定日（満開）は1')
check(bloomFactor(83) > 0 && bloomFactor(83) < 1, `咲き始め(83)は途中 ${bloomFactor(83).toFixed(2)}`)
check(bloomFactor(99) > 0 && bloomFactor(99) < 1, `散り際(99)は途中 ${bloomFactor(99).toFixed(2)}`)
check(isBloomSeason(92) && !isBloomSeason(360), '開花期判定（4月上旬=真、12月=偽）')
// 山が単調（咲き始めは増え続け、散り際は減り続ける）
let monotone = true
for (let d = 79; d < 87; d++) if (bloomFactor(d + 1) < bloomFactor(d)) monotone = false
for (let d = 95; d < 102; d++) if (bloomFactor(d + 1) > bloomFactor(d)) monotone = false
check(monotone, '開花度は咲き始めで単調増加・散り際で単調減少')

// ---------- P3: 街路樹抽選 ----------
const w0 = streetSpeciesWeights(0)
const w1 = streetSpeciesWeights(1)
console.log(`  街路樹の重み 開花度0: [${w0.map((w) => w.toFixed(2)).join(', ')}]`)
console.log(`  街路樹の重み 満開:   [${w1.map((w) => w.toFixed(2)).join(', ')}]`)
check(w0[SAKURA_SPECIES] === 0, '開花期以外は街路樹にサクラ0%')
check(near(w1[SAKURA_SPECIES], 0.28, 0.001), '満開時は街路樹にサクラ28%')
check(near(w1.reduce((a, b) => a + b, 0), 1, 1e-9), '重みの合計は1')
// 抽選の実測率（決定的な等間隔サンプル）
let sakuraCount = 0
const N = 20000
for (let i = 0; i < N; i++) if (pickTreeSpecies((i + 0.5) / N, 1) === SAKURA_SPECIES) sakuraCount++
console.log(`  満開時の抽選実測: サクラ ${sakuraCount}/${N} = ${((sakuraCount / N) * 100).toFixed(1)}%`)
check(near(sakuraCount / N, 0.28, 0.01), '抽選実測率が28%±1%')
let sakuraOff = 0
for (let i = 0; i < N; i++) if (pickTreeSpecies((i + 0.5) / N, 0) === SAKURA_SPECIES) sakuraOff++
check(sakuraOff === 0, '開花期以外の抽選でサクラは出ない')

// ---------- P4: 花びらの数・描画命令 ----------
console.log(
  `  petalParticles: 低${QUALITY.low.petalParticles} 中${QUALITY.mid.petalParticles} ` +
    `高${QUALITY.high.petalParticles} 最高${QUALITY.ultra.petalParticles}`,
)
check(QUALITY.low.petalParticles === 0, '低画質は花びらなし')
check(QUALITY.mid.petalParticles > 0 && QUALITY.mid.petalParticles < QUALITY.high.petalParticles, '中は高より少ない')
check(QUALITY.high.petalParticles >= 3000 && QUALITY.ultra.petalParticles <= 20000, '高は数千・最高は2万以下')
check(sanitizeQuality({ petalParticles: 99999 }).petalParticles === 20000, 'カスタム上限は20000で頭打ち')
check(sanitizeQuality({ petalParticles: -5 }).petalParticles === 0, 'カスタム下限は0')

const petals = new SakuraPetals()
const center = new THREE.Vector3(0, 0, 0)
petals.setCap(QUALITY.ultra.petalParticles)
petals.update(0, center, 0, 1)
check(!petals.root.visible && petals.drawCalls === 0, '開花期以外は描画命令0')
petals.update(1, center, 1, 1)
console.log(`  満開・最高画質: 舞う花びら ${petals.activeCount}枚 描画命令 ${petals.drawCalls}`)
check(petals.activeCount === QUALITY.ultra.petalParticles, '満開時は上限まで出す')
check(petals.drawCalls === 2, '描画命令は2（舞う＋積もる）')
petals.update(2, center, 0.5, 1)
check(petals.activeCount === Math.floor(QUALITY.ultra.petalParticles / 2), '開花度0.5で半分')
petals.setCap(0)
petals.update(3, center, 1, 1)
check(petals.drawCalls === 0 && !petals.root.visible, '上限0（低画質）は満開でも描かない')
petals.setCap(999999)
check(petals.capCount === MAX_PETALS, '上限はMAX_PETALSで頭打ち')
petals.dispose()

console.log(failures === 0 ? '\n全てOK' : `\n${failures}件NG`)
process.exit(failures === 0 ? 0 : 1)
