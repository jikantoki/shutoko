/**
 * Muse45 色調と R2 描画検証（合成・静的）。
 *
 * 確かめること:
 * 1. 線形色・露出・トーンマッピング・出力変換が二重に適用されない
 *    （パイプラインの構造と、変換が1回だけの数値実証）
 * 2. 固定シーン（昼・夕・夜・雨）で黒い自車の陰影が潰れず、
 *    看板の白が飛ばず、空と霧の境界の色差がグレードで増えない
 * 3. 変更前（彩度1.09・コントラスト0.16・クランプなし）との前後差
 * 4. R2 グラフィック4系統（アスファルト・水面・昼夜・車両見た目）の
 *    検証材料が揃っていること
 *
 * 実画面・実機の確認ではない。合成プローブの数値検証である。
 * 使い方: node tools/test-r4-color-grade.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GRADE,
  displayRgb,
  exposureTarget,
  sampleOutputRgb,
  type Rgb,
} from '../apps/client/src/game/rendering/colorGrade.ts'
import { PROBE_COLORS, PROBE_SCENES, legacyDisplayRgb } from './r4-color-grade-probes.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')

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
const maxDelta = (a: Rgb, b: Rgb): number =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
const lum = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

// ---- 1. 二重適用の構造検査 ----
const gradePass = read('apps/client/src/game/rendering/outputGradePass.ts')
const game = read('apps/client/src/game/Game.ts')
const count = (s: string, needle: string): number => s.split(needle).length - 1

assert(count(gradePass, 'vec3 sampleOutput') === 1, 'sampleOutput の定義は1つだけ')
assert(
  count(gradePass, '#include <tonemapping_pars_fragment>') === 1 &&
    count(gradePass, '#include <colorspace_pars_fragment>') === 1,
  'トーンマッピング／色空間の pars は各1回だけ取り込む',
)
assert(
  !gradePass.includes('tonemapping_fragment>') && !gradePass.includes('colorspace_fragment>'),
  '融合パスは tonemapping_fragment / colorspace_fragment を重ねない（二重適用なし）',
)
assert(
  gradePass.includes('ACES_FILMIC_TONE_MAPPING') && gradePass.includes('SRGB_TRANSFER'),
  'ACES＋sRGB の定義を事前に当てている（事前コンパイルと一致）',
)
assert(gradePass.includes('clamp(col, 0.0, 1.0)'), 'グレード出力は [0,1] に丸めて後段へ渡す')
assert(
  gradePass.includes('GRADE.saturation') && gradePass.includes('GRADE.contrastMix') &&
    gradePass.includes('GRADE_TUNING') && gradePass.includes('uniform float cloud'),
  'グレード定数と位相係数（G1）は colorGrade.ts が正で GLSL へ埋め込む',
)
assert(
  count(game, 'renderer.toneMapping = THREE.ACESFilmicToneMapping') === 1 &&
    count(game, 'renderer.outputColorSpace = THREE.SRGBColorSpace') === 1,
  'レンダラーの ACES＋sRGB 設定は各1箇所',
)
// G1: 低・中画質も OutputGradePass（段階0=色調のみ）へ寄せる統合が入れば
// 生成は2箇所・素の OutputPass は消える。どちらでも変換は1回だけであること
assert(
  count(game, 'new OutputGradePass()') >= 1 && count(game, 'new OutputGradePass()') <= 2,
  'OutputGradePass の生成は高/最高用と低/中用の最大2箇所',
)
assert(
  game.includes('this.composer.addPass(new OutputPass())') ||
    count(game, 'new OutputGradePass()') === 2,
  '低・中画質は素の OutputPass か段階0の OutputGradePass（変換は同じく1回）',
)
// パイプライン順序: RenderPass → Bloom → OutputGradePass → SMAA → Sharpen
const setup = game.slice(game.indexOf('private setupPostprocessing'))
const order = [
  'new RenderPass',
  'new UnrealBloomPass',
  'new SMAAPass',
].map((n) => setup.indexOf(n))
// Grade と Sharpen は低・中画質の分岐にも現れるため、
// 高・最高画質側（最後）の生成位置で比べる
order.splice(2, 0, setup.lastIndexOf('new OutputGradePass'))
order.push(setup.lastIndexOf('new ShaderPass(SharpenShader)'))
assert(
  order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])),
  `パイプライン順序 Render→Bloom→Grade→SMAA→Sharpen（位置 ${order.join('<')}）`,
)
// 露出式の係数が Game.ts と一致する
assert(
  game.includes('(1 + 0.1 * sky.night + 0.07 * this.rainBlend * sky.day + 0.05 * sky.sunset)') &&
    game.includes('(1 + 0.38 * this.tunnelBlend * sky.day + 0.12 * this.tunnelBlend * sky.night)'),
  '露出目標式の係数が Game.ts と一致（colorGrade.exposureTarget）',
)
// 空・霧・環境マップの一本化の根拠
const dayNight = read('apps/client/src/game/world/DayNight.ts')
const environment = read('apps/client/src/game/world/Environment.ts')
assert(dayNight.includes('out.fog.copy(out.horizon)'), '霧色は地平線色から作る（DayNight）')
assert(environment.includes('u.horizon.value.copy(sky.horizon)'), '空の地平線は sky.horizon を共有')
assert(environment.includes('this.fog.color.copy(sky.fog)'), '霧は sky.fog を共有')
assert(
  environment.includes('tex.colorSpace = THREE.SRGBColorSpace'),
  '環境マップは sRGB として読み、リニアへ1回だけ変換される',
)
assert(
  read('apps/client/src/game/world/buildingMaterial.ts').includes('u.skyColor.value.copy(sky.horizon)'),
  '遠景建物の空色も sky.horizon を共有',
)

// ---- 2. 変換が1回だけの数値実証 ----
// 二重に ACES＋sRGB をかけると中間調が大きく浮いて白っぽくなる。1回適用の値が
// その中間にないことを確かめる（構造検査と合わせて二重適用を否定）
const mid: Rgb = [0.18, 0.18, 0.18]
const once = sampleOutputRgb(mid, 1)
const twice = sampleOutputRgb(once, 1)
assert(
  lum(once) > 0.45 && lum(once) < 0.6 && lum(twice) > lum(once) + 0.2,
  `中間調リニア0.18: 1回適用=${fmt(once)} / 二重適用なら=${fmt(twice)}`,
)
// 露出は単調で、目標式の代表値が想定どおり
assert(
  Math.abs(exposureTarget({ night: 0, day: 1, sunset: 0, rain: 0, tunnel: 0 }) - 1) < 1e-9 &&
    Math.abs(exposureTarget({ night: 1, day: 0, sunset: 0, rain: 0, tunnel: 0 }) - 1.1) < 1e-9 &&
    Math.abs(exposureTarget({ night: 0, day: 1, sunset: 0, rain: 1, tunnel: 0 }) - 1.07) < 1e-9 &&
    exposureTarget({ night: 0, day: 1, sunset: 1, rain: 0, tunnel: 1 }) <= 1.45,
  '露出目標: 昼1.00 / 夜1.10 / 雨の昼1.07 / 最大でも1.45以下',
)

// ---- 3. 固定シーン × 昼夕夜・雨のプローブ ----
console.log('\n固定シーン（合成プローブ、変更前 → 変更後）')
for (const scene of PROBE_SCENES) {
  const opts = { night: scene.night, sunset: scene.sunset, fxLevel: 2 }
  const sky = displayRgb(scene.skyHorizon, scene.exposure, opts)
  const fog = displayRgb(scene.fog, scene.exposure, opts)
  const skyBefore = legacyDisplayRgb(scene.skyHorizon, scene.exposure, scene.night, scene.sunset)
  const fogBefore = legacyDisplayRgb(scene.fog, scene.exposure, scene.night, scene.sunset)
  const white = displayRgb(PROBE_COLORS.whiteSign.linear, scene.exposure, opts)
  const green = displayRgb(PROBE_COLORS.greenSign.linear, scene.exposure, opts)
  const blackMid = displayRgb(PROBE_COLORS.blackCarMid.linear, scene.exposure, opts)
  const blackShade = displayRgb(PROBE_COLORS.blackCarShade.linear, scene.exposure, opts)
  const pureBlack = displayRgb(PROBE_COLORS.pureBlack.linear, scene.exposure, opts)
  const lamp = displayRgb(PROBE_COLORS.lampCore.linear, scene.exposure, opts)
  console.log(
    `${scene.label}: 空=${fmt(sky)} 霧=${fmt(fog)} 境界差=${maxDelta(sky, fog).toFixed(3)}` +
      `（前 ${maxDelta(skyBefore, fogBefore).toFixed(3)}） 白看板=${fmt(white)}` +
      ` 緑地=${fmt(green)} 黒車中間=${fmt(blackMid)}`,
  )
  assert(
    maxDelta(sky, fog) <= maxDelta(skyBefore, fogBefore) + 1e-9,
    `${scene.label}: 空と霧の境界差が変更前以下（${maxDelta(skyBefore, fogBefore).toFixed(3)} → ${maxDelta(sky, fog).toFixed(3)}）`,
  )
  assert(
    Math.max(...white) < 0.97 && lum(white) - lum(green) > 0.25,
    `${scene.label}: 看板の白が飛ばず緑地との明度差がある（白=${fmt(white)}）`,
  )
  assert(
    lum(blackMid) - lum(blackShade) > 0.03 && lum(blackShade) > lum(pureBlack),
    `${scene.label}: 黒い自車の陰〜中間調の段差が読める`,
  )
  assert(
    pureBlack.every((v) => v >= 0 && v <= 0.025) && lamp.every((v) => v <= 1),
    `${scene.label}: 純黒と灯具芯が表示範囲内（純黒=${fmt(pureBlack)} 灯具=${fmt(lamp)}）`,
  )
  // 全プローブが表示範囲内
  for (const [name, probe] of Object.entries(PROBE_COLORS)) {
    const c = displayRgb(probe.linear, scene.exposure, opts)
    assert(
      c.every((v) => v >= 0 && v <= 1),
      `${scene.label} ${probe.label}（${name}）が [0,1] 内: ${fmt(c)}`,
    )
  }
}

// 黒の段差と白の段差（単調・潰れ／飛びの境界）
const blackSteps = [0, 0.004, 0.008, 0.016, 0.032, 0.064].map((v) =>
  lum(displayRgb([v, v, v * 1.2], 1.1, { night: 1, sunset: 0, fxLevel: 2 })),
)
assert(
  blackSteps.every((v, i) => i === 0 || v > blackSteps[i - 1]) &&
    blackSteps.slice(2).every((v, i) => v > blackSteps[i + 1] + 0.01),
  `夜の黒段差が単調でリニア0.004以降は各段0.01以上: ${blackSteps.map((v) => v.toFixed(3)).join(' < ')}`,
)
const whiteSteps = [0.5, 0.8, 1.0, 1.2, 1.6, 2.5].map((v) =>
  lum(displayRgb([v, v, v], 1, { night: 0, sunset: 0, fxLevel: 2 })),
)
assert(
  whiteSteps.every((v, i) => i === 0 || v > whiteSteps[i - 1]) && whiteSteps[3] < 0.95,
  `昼の白段差が単調でリニア1.2でも飛ばない: ${whiteSteps.map((v) => v.toFixed(3)).join(' < ')}`,
)

// 変更前は範囲外に出ていたこと（クランプ追加の根拠）
let legacyOutOfRange = 0
for (const scene of PROBE_SCENES) {
  for (const probe of Object.values(PROBE_COLORS)) {
    const c = legacyDisplayRgb(probe.linear, scene.exposure, scene.night, scene.sunset)
    if (c.some((v) => v < 0 || v > 1)) legacyOutOfRange++
  }
}
assert(legacyOutOfRange > 0, `変更前は表示範囲外のプローブが ${legacyOutOfRange} 件あった`)
console.log(
  `グレード定数（昼基準）: saturation=${GRADE.saturation} contrastMix=${GRADE.contrastMix}（位相依存は tools/test-g1-evening-grade.ts）`,
)

// ---- 4. R2 グラフィック4系統の検証材料 ----
// graphics プリセットの unitTests が指す4系統
const systems: [string, string, string][] = [
  ['アスファルト', 'docs/r2-muse-asphalt.md', 'tools/test-r2-asphalt-core.ts'],
  ['水面', 'docs/r2-muse-water.md', 'tools/test-r2-water-optics.ts'],
  ['昼夜', 'docs/r2-muse-daynight.md', 'tools/test-r2-daynight-continuity.ts'],
  ['車両見た目', 'docs/r2-muse-car-visuals.md', 'tools/test-r2-car-visuals-paint.ts'],
]
for (const [label, doc, test] of systems) {
  assert(
    existsSync(join(root, doc)) && existsSync(join(root, test)),
    `R2 ${label}: 文書 ${doc} と検証 ${test} が揃っている`,
  )
}
const preset = read('tools/qa/r3/presets/graphics.json')
assert(
  preset.includes('"r2-asphalt"') && preset.includes('"r2-water"') &&
    preset.includes('"r2-daynight"') && preset.includes('"r2-car-visuals"'),
  'QA graphics プリセットが4系統の単体テストを含む',
)

if (failures > 0) {
  console.log(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て合格')
