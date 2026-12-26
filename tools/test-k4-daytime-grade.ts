/**
 * K4 夏の昼（正午・快晴）グレード検証（合成プローブ）。
 *
 * 固定プローブ色（青空・白壁・コンクリート・葉・赤みのある舗装・影）を
 * 夏の正午（太陽高度72度・快晴）と従来の昼（35度）へ通し、
 * - 影が青灰色に持ち上がり、黒く潰れないこと
 * - 彩度と露出トリムで鮮やかになるが、白壁・コンクリートが飛ばないこと
 * - 曇天では効きが弱まり、夕方・薄明・夜（G1）とハレーション（G2）は
 *   従来と完全に同じであること
 * - 高度に対して連続で、全画質段階（fxLevel 0〜3）で同じに効くこと
 * を数値で確かめる。実画面・実機の確認ではない。
 * 使い方: node tools/test-k4-daytime-grade.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyGradeRgb,
  daylightFactorForSunElevation,
  displayRgb,
  gradeParamsForPhase,
  gradeParamsForSunElevation,
  halationContribution,
  halationParamsForPhase,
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
const chroma = (c: Rgb): number => Math.max(...c) - Math.min(...c)

/** 固定プローブ色（リニア HDR。位相によらず同じ入力で比べる） */
const PROBES: Record<string, { label: string; linear: Rgb }> = {
  skyBlue: { label: '青空', linear: [0.08, 0.22, 0.65] },
  whiteWall: { label: '白壁', linear: [0.85, 0.84, 0.8] },
  whiteBright: { label: '白壁・直射', linear: [1.2, 1.18, 1.12] },
  concrete: { label: 'コンクリート', linear: [0.42, 0.42, 0.41] },
  concreteShadow: { label: 'コンクリート・影', linear: [0.07, 0.075, 0.085] },
  asphaltShadow: { label: 'アスファルト・影', linear: [0.02, 0.02, 0.022] },
  leaves: { label: '葉の緑', linear: [0.05, 0.28, 0.06] },
  reddishPaving: { label: '赤みのある舗装', linear: [0.38, 0.16, 0.11] },
  pureBlack: { label: '純黒', linear: [0, 0, 0] },
}

const NOON_DEG = 72 // 夏の正午（東京の南中高度は約78度）
const DAY_DEG = 35 // 従来の昼（G1 の代表値。daylight=0）

function optsAt(elevationDeg: number, cloud = 0, fxLevel = 2) {
  return {
    ...skyPhaseForSunElevation(elevationDeg),
    cloud,
    daylight: daylightFactorForSunElevation(elevationDeg),
    fxLevel,
  }
}
/** 露出は昼の基準1.00で固定し、グレードだけを比べる */
function probeAt(elevationDeg: number, name: string, cloud = 0): [number, number, number] {
  return displayRgb(PROBES[name].linear, 1, optsAt(elevationDeg, cloud))
}

// ---- daylight 曲線の形 ----
console.log('daylight 曲線（太陽高度→効き）')
console.log(
  [30, 35, 40, 45, 52, 55, 64, 72, 78]
    .map((el) => `${el}度=${daylightFactorForSunElevation(el).toFixed(3)}`)
    .join(' '),
)
assert(
  daylightFactorForSunElevation(35) === 0 &&
    daylightFactorForSunElevation(40) === 0 &&
    Math.abs(daylightFactorForSunElevation(52) - 0.5) < 1e-9 &&
    daylightFactorForSunElevation(64) === 1 &&
    daylightFactorForSunElevation(NOON_DEG) === 1,
  'daylight は高度40度以下で0、52度で0.5、64度以上で1（冬の正午・朝夕は従来の昼）',
)
let monotonic = true
let prevFactor = 0
for (let el = -15; el <= 80; el += 0.5) {
  const f = daylightFactorForSunElevation(el)
  if (f < prevFactor - 1e-12) monotonic = false
  prevFactor = f
}
assert(monotonic, 'daylight は太陽高度に対して単調（跳び・逆行なし）')

// ---- 位相パラメータ ----
const pDay = gradeParamsForSunElevation(DAY_DEG)
const pNoon = gradeParamsForSunElevation(NOON_DEG)
const pNoonCloudy = gradeParamsForSunElevation(NOON_DEG, 1)
const pEvening = gradeParamsForSunElevation(2)
for (const [label, p] of [
  ['昼35度', pDay],
  ['夏の正午72度', pNoon],
  ['夏の正午・曇天', pNoonCloudy],
] as const) {
  console.log(
    `${label}: daylight=${p.daylight.toFixed(3)} 彩度=${p.saturation.toFixed(3)}` +
      ` コントラスト=${p.contrastMix.toFixed(3)} ショルダー=${p.shoulder.toFixed(3)}` +
      ` 露出トリム=${p.gain.toFixed(3)} 暗部=${fmt(p.shadowTint)} 明部=${fmt(p.highlightTint)}` +
      ` リフト=${fmt(p.lift)}`,
  )
}
assert(
  pDay.daylight === 0 && pDay.saturation === 1.04 && pDay.gain === 1,
  '昼35度は G1 の基準値のまま（彩度1.040・露出トリムなし）',
)
assert(
  Math.abs(pNoon.saturation - 1.068) < 1e-9 &&
    pNoon.saturation < pEvening.saturation &&
    Math.abs(pNoon.contrastMix - 0.092) < 1e-9 &&
    Math.abs(pNoon.shoulder - 0.21) < 1e-9 &&
    Math.abs(pNoon.gain - 1.025) < 1e-9,
  `夏の正午は彩度1.068（夕方${pEvening.saturation.toFixed(3)}未満）・コントラスト0.092・ショルダー0.210・露出トリム1.025`,
)
assert(
  pNoon.shadowTint[2] > pNoon.shadowTint[1] &&
    pNoon.shadowTint[1] > pNoon.shadowTint[0] &&
    pNoon.lift[2] >= pNoon.lift[0] &&
    pNoon.highlightTint[0] > pNoon.highlightTint[2],
  `暗部は青灰色（B>G>R）、明部はわずかに暖色（暗部=${fmt(pNoon.shadowTint)} 明部=${fmt(pNoon.highlightTint)}）`,
)
assert(
  Math.abs(pNoonCloudy.daylight - 0.25) < 1e-9 &&
    pNoonCloudy.saturation < pNoon.saturation - 0.04 &&
    pNoonCloudy.gain < pNoon.gain,
  `曇天の正午は daylight が1/4に弱まり彩度も落ちる（彩度=${pNoonCloudy.saturation.toFixed(3)}）`,
)

// ---- プローブ色: 夏の正午 vs 従来の昼 ----
console.log('\nプローブ色（表示参照値、露出1.00固定）')
const noon = new Map<string, [number, number, number]>()
const day = new Map<string, [number, number, number]>()
for (const [name, probe] of Object.entries(PROBES)) {
  day.set(name, probeAt(DAY_DEG, name))
  noon.set(name, probeAt(NOON_DEG, name))
  console.log(
    `${probe.label}: 昼=${fmt(day.get(name) as Rgb)} 夏の正午=${fmt(noon.get(name) as Rgb)}`,
  )
}
const atNoon = (name: string): [number, number, number] => noon.get(name) as [number, number, number]
const atDay = (name: string): [number, number, number] => day.get(name) as [number, number, number]

// 影の青灰色リフト（潰れない・白く濁らない）
assert(
  -rb(atNoon('asphaltShadow')) >= -rb(atDay('asphaltShadow')) + 0.007 &&
    lum(atNoon('asphaltShadow')) > lum(atDay('asphaltShadow')),
  `影アスファルトは青く持ち上がる（B-R 昼=${(-rb(atDay('asphaltShadow'))).toFixed(3)} → 正午=${(-rb(atNoon('asphaltShadow'))).toFixed(3)}、輝度=${lum(atNoon('asphaltShadow')).toFixed(3)}）`,
)
assert(
  -rb(atNoon('concreteShadow')) >= -rb(atDay('concreteShadow')) + 0.004 &&
    lum(atNoon('concreteShadow')) >= lum(atDay('concreteShadow')) + 0.005,
  `影コンクリートも青灰色に持ち上がる（B-R 昼=${(-rb(atDay('concreteShadow'))).toFixed(3)} → 正午=${(-rb(atNoon('concreteShadow'))).toFixed(3)}）`,
)
const black = atNoon('pureBlack')
assert(
  black[2] > black[1] && black[1] > black[0] && black[0] > 0 &&
    black.every((v) => v <= 0.025),
  `純黒は青灰色に留まり潰れも濁りもしない: ${fmt(black)}`,
)
// 黒の段差が読める（リフトで段差を消していない）
const blackRamp = [0, 0.004, 0.008, 0.016, 0.032, 0.064].map((v) =>
  lum(displayRgb([v, v, v * 1.2], 1, optsAt(NOON_DEG))),
)
assert(
  blackRamp.every((v, i) => i === 0 || v > blackRamp[i - 1]) &&
    blackRamp.slice(2).every((v, i) => v > blackRamp[i + 1] + 0.01),
  `夏の正午の黒段差が単調で、リニア0.008以上は各段0.01以上: ${blackRamp.map((v) => v.toFixed(3)).join(' < ')}`,
)

// 鮮やかだが自然（色順序と彩度の増し幅）
for (const name of ['skyBlue', 'leaves', 'reddishPaving']) {
  const before = chroma(atDay(name))
  const after = chroma(atNoon(name))
  assert(
    after >= before * 1.03 && after <= before * 1.08,
    `${PROBES[name].label}の色の幅は3〜8%増し（${before.toFixed(3)} → ${after.toFixed(3)}）`,
  )
}
const sky = atNoon('skyBlue')
const leaves = atNoon('leaves')
const paving = atNoon('reddishPaving')
assert(
  sky[2] > sky[1] && sky[1] > sky[0] && leaves[1] > leaves[2] && leaves[1] > leaves[0] &&
    paving[0] > paving[1] && paving[1] > paving[2],
  '青空・葉・赤みのある舗装の色順序が保たれる',
)
assert(
  sky[2] >= atDay('skyBlue')[2] + 0.015 && leaves[1] >= atDay('leaves')[1] + 0.01 &&
    paving[0] >= atDay('reddishPaving')[0] + 0.015,
  `青空の青・葉の緑・舗装の赤が昼より立つ（空B=${sky[2].toFixed(3)} 葉G=${leaves[1].toFixed(3)} 舗装R=${paving[0].toFixed(3)}）`,
)

// 明部が飛ばない（露出トリムをショルダーが受ける）
for (const [name, probe] of Object.entries(PROBES)) {
  const c = atNoon(name)
  assert(
    c.every((v) => v >= 0 && v <= 0.98),
    `夏の正午 ${probe.label} が [0,0.98] 内（振り切れなし）: ${fmt(c)}`,
  )
}
assert(
  Math.max(...atNoon('whiteBright')) <= 0.95 &&
    lum(atNoon('whiteWall')) >= lum(atDay('whiteWall')) + 0.008 &&
    lum(atNoon('whiteWall')) <= lum(atDay('whiteWall')) + 0.03 &&
    Math.abs(rb(atNoon('whiteWall'))) <= 0.03,
  `白壁は少し明るく暖色寄りだが飛ばない（輝度 昼=${lum(atDay('whiteWall')).toFixed(3)} → 正午=${lum(atNoon('whiteWall')).toFixed(3)}、R-B=${rb(atNoon('whiteWall')).toFixed(3)}）`,
)
assert(
  lum(atNoon('concrete')) >= lum(atDay('concrete')) + 0.008 &&
    Math.abs(rb(atNoon('concrete'))) <= 0.025,
  `コンクリートは明るくなるが色味は中立のまま（${fmt(atNoon('concrete'))}）`,
)
// 白の段差は単調で高輝度ほど詰まる（ショルダー）
const whiteRamp = [0.5, 0.85, 1.2, 2.0, 3.5].map((v) =>
  displayRgb([v, v * 0.99, v * 0.95], 1, optsAt(NOON_DEG)),
)
const whiteSteps = whiteRamp.slice(1).map((c, i) => lum(c) - lum(whiteRamp[i]))
assert(
  whiteSteps.every((v) => v > 0) && whiteSteps[3] < whiteSteps[1] &&
    Math.max(...whiteRamp[4]) <= 0.98,
  `夏の正午の白段差は単調で高輝度ほど詰まる（段差=${whiteSteps.map((v) => v.toFixed(3)).join(',')}）`,
)

// 曇天の正午は快晴より大人しい
const cloudySky = probeAt(NOON_DEG, 'skyBlue', 1)
assert(
  chroma(cloudySky) < chroma(sky) && lum(probeAt(NOON_DEG, 'whiteWall', 1)) < lum(atNoon('whiteWall')),
  `曇天の正午は青空の鮮やかさ・白壁の明るさとも快晴未満（空=${fmt(cloudySky)}）`,
)

// ---- G1（夕方・薄明・夜）と G2（ハレーション）を壊さない ----
for (const el of [2, -4, -15]) {
  const withDaylight = gradeParamsForSunElevation(el)
  const legacy = gradeParamsForPhase(skyPhaseForSunElevation(el))
  assert(
    withDaylight.daylight === 0 &&
      withDaylight.saturation === legacy.saturation &&
      withDaylight.contrastMix === legacy.contrastMix &&
      withDaylight.gain === 1 &&
      fmt(withDaylight.shadowTint) === fmt(legacy.shadowTint) &&
      fmt(withDaylight.highlightTint) === fmt(legacy.highlightTint) &&
      fmt(withDaylight.lift) === fmt(legacy.lift),
    `高度${el}度は従来パラメータと完全一致（daylight=0）`,
  )
}
// 誤って daylight=1 を渡しても夕方・夜では消え、薄明でもほぼ消える
for (const el of [2, -4, -15]) {
  const forced = gradeParamsForPhase({ ...skyPhaseForSunElevation(el), daylight: 1 })
  assert(
    forced.daylight <= 0.02 && forced.gain <= 1.001,
    `高度${el}度へ daylight=1 を渡しても実効値はほぼ0（${forced.daylight.toFixed(4)}）`,
  )
}
const halationNoon = halationParamsForPhase({ ...optsAt(NOON_DEG), fxLevel: 2 })
assert(
  Math.abs(halationNoon.threshold - 2.6) < 1e-9 &&
    Math.abs(halationNoon.strength - 0.03) < 1e-9 &&
    fmt(halationContribution(PROBES.whiteWall.linear, halationNoon)) === '0.000,0.000,0.000' &&
    fmt(halationContribution(PROBES.skyBlue.linear, halationNoon)) === '0.000,0.000,0.000',
  `昼のハレーションは従来どおり（閾値2.6・強さ0.03、白壁・青空はにじまない）`,
)

// 高度に対して連続（昼→夏の正午で跳ばない）
let maxStep = 0
let prev: [number, number, number] | null = null
for (let el = 30; el <= 78; el += 0.5) {
  const c = probeAt(el, 'whiteWall')
  if (prev) {
    const before: [number, number, number] = prev
    maxStep = Math.max(maxStep, ...c.map((v, i) => Math.abs(v - before[i])))
  }
  prev = c
}
assert(maxStep <= 0.01, `太陽高度0.5度刻みで白壁の変化は最大${maxStep.toFixed(4)}（跳びなし）`)

// 全画質段階で色調が同じ（低・中も同じ1パスで受ける前提）
const tierResults = [0, 1, 2, 3].map((fxLevel) =>
  applyGradeRgb(sampleOutputRgb(PROBES.leaves.linear, 1), optsAt(NOON_DEG, 0, fxLevel)),
)
assert(
  tierResults.every((c) => fmt(c) === fmt(tierResults[0])),
  `fxLevel 0〜3 で夏の昼の色調が同一（葉=${fmt(tierResults[0])}）`,
)

// GLSL との共有（daylight uniform と係数表、色調の無条件適用）
const gradePass = readFileSync(join(root, 'apps/client/src/game/rendering/outputGradePass.ts'), 'utf8')
assert(
  gradePass.includes('uniform float daylight') &&
    gradePass.includes('daylight: { value: 0 }') &&
    gradePass.includes('GRADE_TUNING.saturationDaylight') &&
    gradePass.includes('GRADE_TUNING.gainDaylight') &&
    gradePass.includes('col = applyTimeGrade(col);'),
  'GLSL は daylight uniform と GRADE_TUNING の昼係数を共有し、色調を無条件に適用する',
)

if (failures > 0) {
  console.log(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
