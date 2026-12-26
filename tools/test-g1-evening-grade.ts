/**
 * G1 夕方の暖/冷グレード検証（合成プローブ）。
 *
 * 固定プローブ色（空の青・アスファルト・白壁・肌色・葉の緑・赤い標識）を
 * 代表太陽高度（朝焼け/昼/夕方/薄明/夜）のグレードへ通し、
 * - 夕方は明部が暖色（R-B 増）・暗部が青（B-R 増）へ分離すること
 * - 昼はほぼ中立、夜は黒を潰さず路面の段差が残ること
 * - どの位相でもチャンネルが振り切れず、高度に対して連続に移ること
 * - 全画質段階（fxLevel 0〜3）で色調そのものが同じに効くこと
 * を数値で確かめる。実画面・実機の確認ではない。
 * 使い方: node tools/test-g1-evening-grade.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyGradeRgb,
  displayRgb,
  exposureTarget,
  gradeParamsForPhase,
  gradeParamsForSunElevation,
  sampleOutputRgb,
  skyPhaseForSunElevation,
  type Rgb,
} from '../apps/client/src/game/rendering/colorGrade.ts'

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
const fmt = (c: Rgb): string => c.map((v) => v.toFixed(3)).join(',')
const lum = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const rb = (c: Rgb): number => c[0] - c[2]

/** 固定プローブ色（リニア HDR。位相によらず同じ入力で比べる） */
const PROBES: Record<string, { label: string; linear: Rgb }> = {
  skyBlue: { label: '空の青', linear: [0.08, 0.22, 0.65] },
  asphalt: { label: 'アスファルト', linear: [0.16, 0.16, 0.17] },
  asphaltShadow: { label: 'アスファルト・影', linear: [0.02, 0.02, 0.022] },
  whiteWall: { label: '白壁', linear: [0.85, 0.84, 0.8] },
  whiteBright: { label: '白壁・直射', linear: [1.2, 1.18, 1.12] },
  skin: { label: '肌色', linear: [0.45, 0.26, 0.16] },
  foliage: { label: '葉の緑', linear: [0.05, 0.28, 0.06] },
  redSign: { label: '赤い標識', linear: [0.55, 0.04, 0.03] },
}

interface Phase {
  id: string
  label: string
  elevationDeg: number
}
const PHASES: Phase[] = [
  { id: 'dawn', label: '朝焼け', elevationDeg: 2 },
  { id: 'day', label: '昼', elevationDeg: 35 },
  { id: 'evening', label: '夕方', elevationDeg: 2 },
  { id: 'dusk', label: '薄明', elevationDeg: -4 },
  { id: 'night', label: '夜', elevationDeg: -15 },
]

function phaseOpts(phase: Phase, cloud = 0): { night: number; sunset: number; cloud: number; fxLevel: number } {
  return { ...skyPhaseForSunElevation(phase.elevationDeg), cloud, fxLevel: 2 }
}
function phaseExposure(phase: Phase): number {
  const { night, sunset } = skyPhaseForSunElevation(phase.elevationDeg)
  return exposureTarget({ night, day: 1 - night, sunset, rain: 0, tunnel: 0 })
}
function probeAt(phase: Phase, name: string, cloud = 0): [number, number, number] {
  return displayRgb(PROBES[name].linear, phaseExposure(phase), phaseOpts(phase, cloud))
}
const byId = (id: string): Phase => PHASES.find((p) => p.id === id) as Phase
const day = byId('day')
const evening = byId('evening')
const dusk = byId('dusk')
const nightPhase = byId('night')

// ---- 位相パラメータの形 ----
console.log('位相パラメータ（快晴）')
for (const phase of PHASES) {
  const p = gradeParamsForSunElevation(phase.elevationDeg)
  console.log(
    `${phase.label} 高度${phase.elevationDeg}度: warm=${p.warm.toFixed(3)} blueHour=${p.blueHour.toFixed(3)}` +
      ` 彩度=${p.saturation.toFixed(3)} コントラスト=${p.contrastMix.toFixed(3)} ショルダー=${p.shoulder.toFixed(3)}` +
      ` 暗部=${fmt(p.shadowTint)} 明部=${fmt(p.highlightTint)} リフト=${fmt(p.lift)}`,
  )
}
const pDay = gradeParamsForSunElevation(day.elevationDeg)
const pEvening = gradeParamsForSunElevation(evening.elevationDeg)
const pDusk = gradeParamsForSunElevation(dusk.elevationDeg)
const pNight = gradeParamsForSunElevation(nightPhase.elevationDeg)
assert(
  pEvening.saturation > pDay.saturation && pDay.saturation > pNight.saturation,
  `彩度は夕方>昼>夜（${pEvening.saturation.toFixed(3)} > ${pDay.saturation.toFixed(3)} > ${pNight.saturation.toFixed(3)}）`,
)
assert(
  pEvening.contrastMix > pDay.contrastMix && pDay.contrastMix > pNight.contrastMix,
  `コントラストは夕方>昼>夜（${pEvening.contrastMix.toFixed(3)} > ${pDay.contrastMix.toFixed(3)} > ${pNight.contrastMix.toFixed(3)}）`,
)
assert(
  pEvening.shoulder > pDusk.shoulder && pDusk.shoulder > pNight.shoulder && pNight.shoulder > pDay.shoulder,
  `明部ショルダーは夕方>薄明>夜>昼（${pEvening.shoulder.toFixed(3)} > ${pDusk.shoulder.toFixed(3)} > ${pNight.shoulder.toFixed(3)} > ${pDay.shoulder.toFixed(3)}）`,
)
assert(
  pDusk.blueHour > 0.7 && pEvening.blueHour < 0.05 && pNight.blueHour < 0.05,
  `ブルーアワーは薄明で立ち、夕方・夜では消える（薄明=${pDusk.blueHour.toFixed(3)}）`,
)
assert(
  Math.abs(pDay.saturation - 1.04) < 1e-9 && Math.abs(pDay.contrastMix - 0.11) < 1e-9 && pDay.warm === 0,
  '昼は基準値（彩度1.04・コントラスト0.11・warmなし）でほぼ中立',
)
// 朝焼けと夕焼けは同じ高度なら同じグレード（季節の太陽高度だけに依存）
assert(
  JSON.stringify(gradeParamsForSunElevation(2)) === JSON.stringify(pEvening),
  '朝焼けと夕焼けは同じ太陽高度で同じパラメータ',
)

// ---- プローブ色 × 位相 ----
console.log('\nプローブ色（表示参照値）')
const results = new Map<string, Map<string, [number, number, number]>>()
for (const phase of PHASES) {
  const row = new Map<string, [number, number, number]>()
  for (const name of Object.keys(PROBES)) row.set(name, probeAt(phase, name))
  results.set(phase.id, row)
  console.log(
    `${phase.label}: ` +
      Object.entries(PROBES)
        .map(([name, probe]) => `${probe.label}=${fmt(row.get(name) as Rgb)}`)
        .join(' '),
  )
}
const at = (phaseId: string, name: string): [number, number, number] =>
  results.get(phaseId)?.get(name) as [number, number, number]

// 暖/冷分離: 夕方の明部は暖色、暗部は青
assert(
  rb(at('evening', 'whiteWall')) >= rb(at('day', 'whiteWall')) + 0.03,
  `夕方の白壁は昼より暖色（R-B 昼=${rb(at('day', 'whiteWall')).toFixed(3)} → 夕方=${rb(at('evening', 'whiteWall')).toFixed(3)}）`,
)
assert(
  rb(at('dusk', 'whiteWall')) > rb(at('day', 'whiteWall')) + 0.008 &&
    rb(at('dusk', 'whiteWall')) < rb(at('evening', 'whiteWall')),
  `薄明の白壁は残照で昼と夕方の間（R-B=${rb(at('dusk', 'whiteWall')).toFixed(3)}）`,
)
assert(
  rb(at('night', 'whiteWall')) <= rb(at('day', 'whiteWall')) + 0.01,
  `夜の白壁は暖色に寄せすぎない（R-B=${rb(at('night', 'whiteWall')).toFixed(3)}）`,
)
assert(
  -rb(at('evening', 'asphaltShadow')) >= -rb(at('day', 'asphaltShadow')) + 0.012,
  `夕方の影アスファルトは昼より青い（B-R 昼=${(-rb(at('day', 'asphaltShadow'))).toFixed(3)} → 夕方=${(-rb(at('evening', 'asphaltShadow'))).toFixed(3)}）`,
)
assert(
  -rb(at('dusk', 'asphaltShadow')) >= 0.028 && -rb(at('night', 'asphaltShadow')) >= 0.028,
  `薄明・夜の影も青い（B-R 薄明=${(-rb(at('dusk', 'asphaltShadow'))).toFixed(3)} 夜=${(-rb(at('night', 'asphaltShadow'))).toFixed(3)}）`,
)
// 明部と暗部の分離幅そのものが夕方に最大
const separation = (phaseId: string): number => rb(at(phaseId, 'whiteWall')) - rb(at(phaseId, 'asphaltShadow'))
assert(
  separation('evening') > separation('dusk') &&
    separation('dusk') > separation('day') &&
    separation('evening') >= separation('day') + 0.04,
  `暖/冷分離幅は夕方>薄明>昼（夕方=${separation('evening').toFixed(3)} 薄明=${separation('dusk').toFixed(3)} 昼=${separation('day').toFixed(3)}）`,
)
// 昼の近中立: グレード前後で白壁・アスファルトの色味がほぼ動かない
const dayWhiteRaw = sampleOutputRgb(PROBES.whiteWall.linear, phaseExposure(day))
assert(
  Math.abs(rb(at('day', 'whiteWall')) - rb(dayWhiteRaw)) <= 0.01 &&
    Math.abs(rb(at('day', 'asphalt'))) <= 0.02,
  `昼はほぼ中立（白壁 R-B グレード前=${rb(dayWhiteRaw).toFixed(3)} → 後=${rb(at('day', 'whiteWall')).toFixed(3)}）`,
)
// 色の順序が壊れない
for (const phase of PHASES) {
  const skin = at(phase.id, 'skin')
  const foliage = at(phase.id, 'foliage')
  const sky = at(phase.id, 'skyBlue')
  const red = at(phase.id, 'redSign')
  assert(
    skin[0] > skin[1] && skin[1] > skin[2] && foliage[1] > foliage[0] && foliage[1] > foliage[2] &&
      sky[2] > sky[1] && sky[1] > sky[0] && red[0] > red[1] && red[0] > red[2],
    `${phase.label}: 肌色・葉・空・赤標識の色順序が保たれる`,
  )
  for (const [name, probe] of Object.entries(PROBES)) {
    const c = at(phase.id, name)
    assert(
      c.every((v) => v >= 0 && v <= 0.98),
      `${phase.label} ${probe.label} が [0,0.98] 内（振り切れなし）: ${fmt(c)}`,
    )
  }
}
assert(
  at('evening', 'redSign')[0] <= 0.92 && at('evening', 'whiteBright')[0] <= 0.95,
  `夕方の赤標識・直射白壁が飛ばない（赤=${fmt(at('evening', 'redSign'))} 白=${fmt(at('evening', 'whiteBright'))}）`,
)

// 明部ロールオフ: 白を強くしても段差がなだらかに詰まり、振り切れない
const whiteRamp = [0.5, 0.85, 1.2, 2.0, 3.5].map((v) =>
  displayRgb([v, v * 0.99, v * 0.95], phaseExposure(evening), phaseOpts(evening)),
)
const whiteSteps = whiteRamp.slice(1).map((c, i) => lum(c) - lum(whiteRamp[i]))
assert(
  whiteSteps.every((v) => v > 0) &&
    whiteSteps[3] < whiteSteps[1] &&
    Math.max(...whiteRamp[4]) <= 0.98,
  `夕方の白段差は単調で高輝度ほど詰まる（段差=${whiteSteps.map((v) => v.toFixed(3)).join(',')} 最大=${fmt(whiteRamp[4])}）`,
)

// 夜の視認性: 路面が黒潰れせず、黒の段差が読める
const nightAsphaltRaw = sampleOutputRgb(PROBES.asphalt.linear, phaseExposure(nightPhase))
const nightShadowRaw = sampleOutputRgb(PROBES.asphaltShadow.linear, phaseExposure(nightPhase))
assert(
  lum(at('night', 'asphalt')) >= lum(nightAsphaltRaw) * 0.97,
  `夜のアスファルト輝度はグレード前比97%以上（${lum(nightAsphaltRaw).toFixed(3)} → ${lum(at('night', 'asphalt')).toFixed(3)}）`,
)
assert(
  lum(at('night', 'asphaltShadow')) >= 0.08 &&
    lum(at('night', 'asphaltShadow')) >= lum(nightShadowRaw) * 0.88,
  `夜の影アスファルトも潰れない（輝度=${lum(at('night', 'asphaltShadow')).toFixed(3)}）`,
)
const blackRamp = [0, 0.004, 0.008, 0.016, 0.032, 0.064].map((v) =>
  lum(displayRgb([v, v, v * 1.2], phaseExposure(nightPhase), phaseOpts(nightPhase))),
)
assert(
  blackRamp.every((v, i) => i === 0 || v > blackRamp[i - 1]) &&
    blackRamp.slice(2).every((v, i) => v > blackRamp[i + 1] + 0.01),
  `夜の黒段差が単調で各段0.01以上: ${blackRamp.map((v) => v.toFixed(3)).join(' < ')}`,
)
const pureBlackNight = displayRgb([0, 0, 0], phaseExposure(nightPhase), phaseOpts(nightPhase))
const pureBlackEvening = displayRgb([0, 0, 0], phaseExposure(evening), phaseOpts(evening))
assert(
  pureBlackNight.every((v) => v <= 0.025) && pureBlackEvening.every((v) => v <= 0.025),
  `純黒の持ち上げは夜・夕方とも0.025以下（夜=${fmt(pureBlackNight)} 夕方=${fmt(pureBlackEvening)}）`,
)

// 曇天では夕焼けの暖色寄せが弱まる
const cloudyWhite = probeAt(evening, 'whiteWall', 1)
assert(
  rb(cloudyWhite) <= rb(at('evening', 'whiteWall')) - 0.015 &&
    gradeParamsForPhase({ ...skyPhaseForSunElevation(2), cloud: 1 }).saturation < pEvening.saturation,
  `曇天の夕方は暖色寄せが弱まる（白壁 R-B 快晴=${rb(at('evening', 'whiteWall')).toFixed(3)} → 曇天=${rb(cloudyWhite).toFixed(3)}）`,
)

// 高度に対して連続（段階切替なし）で、warm は夕方に山型
let maxStep = 0
let prev: [number, number, number] | null = null
for (let el = -15; el <= 35; el += 0.5) {
  const phase: Phase = { id: 'sweep', label: 'sweep', elevationDeg: el }
  const c = probeAt(phase, 'whiteWall')
  if (prev) {
    const before: [number, number, number] = prev
    maxStep = Math.max(maxStep, ...c.map((v, i) => Math.abs(v - before[i])))
  }
  prev = c
}
assert(maxStep <= 0.015, `太陽高度0.5度刻みで白壁の変化は最大${maxStep.toFixed(4)}（跳びなし）`)
const warmAt = (el: number): number => gradeParamsForSunElevation(el).warm
assert(
  warmAt(-9) < warmAt(-4) && warmAt(-4) < warmAt(0) && warmAt(0) <= warmAt(2) &&
    warmAt(2) > warmAt(6) && warmAt(6) > warmAt(14) && warmAt(14) === 0,
  `warm は高度-9→2度で増え、2→14度で消える山型（-4度=${warmAt(-4).toFixed(3)} 2度=${warmAt(2).toFixed(3)} 6度=${warmAt(6).toFixed(3)}）`,
)

// 全画質段階で色調が同じ（低・中も同じ1パスで受ける前提）
const baseOpts = { ...skyPhaseForSunElevation(2), cloud: 0 }
const tierResults = [0, 1, 2, 3].map((fxLevel) =>
  applyGradeRgb(sampleOutputRgb(PROBES.whiteWall.linear, 1.05), { ...baseOpts, fxLevel }),
)
assert(
  tierResults.every((c) => fmt(c) === fmt(tierResults[0])),
  `fxLevel 0〜3 で色調が同一（白壁=${fmt(tierResults[0])}）`,
)
const liteWithFx = applyGradeRgb(sampleOutputRgb(PROBES.whiteWall.linear, 1.05), {
  ...baseOpts,
  fxLevel: 0,
  vignetteFactor: 0.5,
  grainValue: 0.5,
})
const highWithFx = applyGradeRgb(sampleOutputRgb(PROBES.whiteWall.linear, 1.05), {
  ...baseOpts,
  fxLevel: 2,
  vignetteFactor: 0.5,
  grainValue: 0.5,
})
assert(
  fmt(liteWithFx) === fmt(tierResults[0]) && fmt(highWithFx) !== fmt(tierResults[0]),
  '段階0では周辺減光・粒子感が付かず、段階2では付く（低・中へそのまま通せる）',
)

// GLSL との共有（係数表と cloud uniform、色調の無条件適用）
const gradePass = readFileSync(join(root, 'apps/client/src/game/rendering/outputGradePass.ts'), 'utf8')
assert(
  gradePass.includes('GRADE_TUNING') && gradePass.includes('uniform float cloud') &&
    gradePass.includes('vec3 applyTimeGrade') && gradePass.includes('col = applyTimeGrade(col);'),
  'GLSL は GRADE_TUNING を共有し、cloud uniform と無条件の色調適用を持つ',
)
assert(
  !gradePass.includes('0.4 + sunset'),
  '旧来の明部寄せ倍率（0.4+sunset）は残っていない',
)

if (failures > 0) {
  console.log(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
