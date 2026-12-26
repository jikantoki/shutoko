/**
 * K7 面ごとの明度抽選＋路面標示の摩耗のヘッドレス検証。
 * - 面抽選: 決定性、パネル単位（面内では一定・境界で切り替わる）、
 *   分布（平均・標準偏差・範囲・外れ値割合・隣接パネル差）、
 *   区画・側による引き直し、遠方フェード
 * - 標示摩耗: 経年の決定性、新しい区間は剥げない、剥げ被覆の上限と
 *   平均、轍で進む、視認性の下限（輝度倍率）
 * - 画質ゲート: 低画質は強さ0で従来表示と完全一致、中以上で有効。
 *   G4 デカールと同じ状態（setRoadDecalQuality / setAsphaltQuality）
 * - 予算と注入: 新規マテリアル・描画命令なし、既存共有5個への注入、
 *   hero PBR と重なってもプログラムキャッシュキーが区別される
 * 使い方: node tools/test-k7-face-variation.ts
 */
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import {
  FACE_MATERIAL_BUDGET, FACE_OUTLIER_SHARE, FACE_PARAMS, FACE_QUALITY,
  MARKING_WEAR, faceFade, faceHash01, faceMulAtStrength, facePanelIndex,
  faceSection, faceSideCell, faceVariation, markingAge, markingWearLuminanceFactor,
  markingWearSample, markingWearStrength, type FaceKind,
} from '../apps/client/src/game/world/faceVariation.ts'
import {
  enhanceFaceVariationMaterial, faceVariationShaderStats, faceVariationState,
} from '../apps/client/src/game/world/faceVariationMaterial.ts'
import { injectRoadShader } from '../apps/client/src/game/world/asphalt/asphaltShader.ts'
import {
  setAsphaltQuality, setRoadDecalQuality,
} from '../apps/client/src/game/world/asphalt/asphaltMaterial.ts'
import { applyHeroPbr, type HeroSpec } from '../apps/client/src/game/assets/heroPbr.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}
const KINDS: FaceKind[] = ['wall', 'girder', 'noisePanel', 'panelWall']

// ---- 決定性とハッシュ範囲 ----
{
  let same = true
  for (const kind of KINDS) {
    const a = faceVariation(kind, 37, 12, -8, 3)
    for (let i = 0; i < 200; i++) {
      const b = faceVariation(kind, 37, 12, -8, 3)
      if (b.brightness !== a.brightness || b.warm !== a.warm) same = false
    }
  }
  check('同じパネルは常に同じ明度（決定的）', same)
  let range = true
  for (let i = -5000; i < 5000; i++) {
    const h = faceHash01(i, i * 3, -i, i % 17, 7101)
    if (!(h >= 0 && h < 1)) range = false
  }
  check('ハッシュは 0〜1 の範囲（負のパネル番号・区画でも）', range)
}

// ---- パネル単位（面内では一定、境界は継ぎ目・支柱間隔に一致） ----
{
  // 遮音壁: u=距離/4m、パネル4m。u 2.0〜2.999 は同じパネル、3.0 で次
  check('遮音壁パネルは4m単位で切り替わる',
    facePanelIndex('noisePanel', 2.0, 0.5, 0) === 2
    && facePanelIndex('noisePanel', 2.999, 0.1, 0) === 2
    && facePanelIndex('noisePanel', 3.0, 0.9, 0) === 3)
  // 壁・金属パネル2m、桁8m
  check('壁・金属パネルは2m、桁は8m単位',
    facePanelIndex('wall', 1.49, 0, 0) === 2
    && facePanelIndex('wall', 1.5, 0, 0) === 3
    && facePanelIndex('panelWall', 0.49, 0, 0) === 0
    && facePanelIndex('panelWall', 0.5, 0, 0) === 1
    && facePanelIndex('girder', 1.99, 0, 0) === 0
    && facePanelIndex('girder', 2.0, 0, 0) === 1)
  // 壁の水平面（床版裏）は v が距離方向。垂直面は u のまま
  check('壁の水平面だけ v をパネル座標に使う',
    facePanelIndex('wall', 0.2, 3.2, -1) === 6
    && facePanelIndex('wall', 0.2, 3.2, 0) === 0
    && facePanelIndex('girder', 0.2, 3.2, -1) === 0)
  // 高さ（v）が変わっても同じパネルは同じ明度 = 面単位で一定
  const p = facePanelIndex('noisePanel', 5.4, 0, 0)
  check('面内（高さ方向）では明度が一定',
    faceVariation('noisePanel', p, 3, 4, 1).brightness
    === faceVariation('noisePanel', facePanelIndex('noisePanel', 5.4, 1, 0), 3, 4, 1).brightness)
}

// ---- 分布（平均1・範囲・外れ値・隣接差） ----
for (const kind of KINDS) {
  const p = FACE_PARAMS[kind]
  const N = 40000
  let sum = 0
  let sum2 = 0
  let warmSum = 0
  let min = Infinity
  let max = -Infinity
  let outliers = 0
  let adjDiff = 0
  let prev = 0
  for (let i = 0; i < N; i++) {
    // パネル番号×区画の格子（実配置に近い混ぜ方）
    const panel = i % 997
    const sx = Math.floor(i / 997) % 64 - 32
    const sz = Math.floor(i / (997 * 64)) - 1
    const v = faceVariation(kind, panel, sx, sz, (i % 5) - 2)
    sum += v.brightness
    sum2 += v.brightness * v.brightness
    warmSum += v.warm
    min = Math.min(min, v.brightness)
    max = Math.max(max, v.brightness)
    if (v.outlier) outliers++
    if (i > 0) adjDiff += Math.abs(v.brightness - prev)
    prev = v.brightness
    // RGB 倍率も明度±色味の範囲内
    for (const m of v.mul) {
      if (m < 1 - p.amp - p.outlierAmp - p.tintAmp - 1e-9
        || m > 1 + p.amp + p.outlierAmp + p.tintAmp + 1e-9) min = -Infinity
    }
  }
  const mean = sum / N
  const std = Math.sqrt(sum2 / N - mean * mean)
  console.log(`  ${kind}: mean=${mean.toFixed(4)} std=${std.toFixed(4)}`
    + ` range=${min.toFixed(3)}..${max.toFixed(3)}`
    + ` outlier=${(outliers / N * 100).toFixed(1)}%`
    + ` adjDiff=${(adjDiff / (N - 1)).toFixed(4)} warmMean=${(warmSum / N).toFixed(4)}`)
  check(`${kind} 明度の平均は1（全体の明るさは変わらない）`, Math.abs(mean - 1) < 0.004)
  check(`${kind} 明度の標準偏差は数%（見えるが暴れない）`, std > 0.02 && std < 0.05)
  check(`${kind} 明度は振幅+外れ値の範囲内`,
    min >= 1 - p.amp - p.outlierAmp - 1e-9 && max <= 1 + p.amp + p.outlierAmp + 1e-9)
  check(`${kind} 外れ値パネルは約${FACE_OUTLIER_SHARE * 100}%`,
    Math.abs(outliers / N - FACE_OUTLIER_SHARE) < 0.01)
  check(`${kind} 色味の平均は中立`, Math.abs(warmSum / N) < 0.002)
}

// ---- 区画・側による引き直し（同じ抽選列の繰り返しにならない） ----
{
  let sectionDiff = 0
  let sideDiff = 0
  const N = 2000
  for (let i = 0; i < N; i++) {
    const a = faceVariation('noisePanel', i, 10, 20, 0).brightness
    if (faceVariation('noisePanel', i, 11, 20, 0).brightness !== a) sectionDiff++
    if (faceVariation('noisePanel', i, 10, 20, 1).brightness !== a) sideDiff++
  }
  check('区画が違えば同じパネル番号でも引き直す', sectionDiff > N * 0.95, `${sectionDiff}/${N}`)
  check('側が違えば引き直す（両側の壁が同列にならない）', sideDiff > N * 0.95, `${sideDiff}/${N}`)
  // 道路両側の壁: 法線が逆向きでも sideCell が分かれる
  const left = faceSideCell(100, -6, 0, 1)
  const right = faceSideCell(100, 6, 0, -1)
  check('道路両側の壁は別の sideCell', left !== right, `${left} vs ${right}`)
  check('水平面の sideCell は0', faceSideCell(100, 6, 0, 0) === 0)
  check('区画は64m格子', faceSection(63.9, -0.1)[0] === 0 && faceSection(64, -0.1)[0] === 1
    && faceSection(0, -0.1)[1] === -1)
}

// ---- 遠方フェードと強さ0（従来表示と完全一致） ----
{
  check('近距離ではフェードなし、遠方では平均へ戻る',
    faceFade(0.01, 4) === 1 && faceFade(0.4, 4) === 1
    && faceFade(1.6, 4) === 0 && faceFade(10, 4) === 0
    && faceFade(1.0, 4) > 0 && faceFade(1.0, 4) < 1)
  const v = faceVariation('wall', 3, 1, 2, 0)
  check('強さ0では倍率が完全に1（低画質は従来表示）',
    faceMulAtStrength(v, 0).every((m) => m === 1))
  check('強さ1では抽選どおり',
    faceMulAtStrength(v, 1).every((m, i) => m === v.mul[i]))
}

// ---- 画質ゲート（G4 デカールと同じ状態に連動） ----
{
  check('画質段階の強さ（低0・中0.85・高/最高1）',
    FACE_QUALITY[0] === 0 && FACE_QUALITY[1] === 0.85
    && FACE_QUALITY[2] === 1 && FACE_QUALITY[3] === 1)
  setRoadDecalQuality(0)
  check('低画質（段階0）では面抽選が止まる', faceVariationState().strength === 0)
  setRoadDecalQuality(1)
  check('中画質では面抽選が効く', faceVariationState().strength === 0.85)
  setAsphaltQuality(true)
  check('lite 中は一時停止する', faceVariationState().strength === 0)
  setAsphaltQuality(false)
  check('lite 解除で元の段階へ戻る', faceVariationState().strength === 0.85)
  setRoadDecalQuality(3)
  check('最高画質では強さ1', faceVariationState().strength === 1)
  setRoadDecalQuality(1) // 既定へ戻す
}

// ---- 標示摩耗: 経年・被覆・視認性の下限 ----
{
  check('経年は決定的で 0〜1',
    markingAge(12, -34) === markingAge(12, -34)
    && markingAge(12, -34) >= 0 && markingAge(12, -34) < 1)
  // 新しい区間（経年0.1以下）は剥げない
  let freshPeel = 0
  for (let chip = 0; chip <= 1.0001; chip += 0.01) {
    freshPeel = Math.max(freshPeel,
      markingWearSample({ age: 0.1, chipNoise: chip }).peel)
  }
  check('新しい標示（経年0.1以下）は剥げない', freshPeel === 0)
  // 被覆: 経年×チップ模様の格子で peel>0.5 の割合
  const coverage = (age: number, rut = 0): number => {
    let hit = 0
    const M = 2000
    for (let i = 0; i < M; i++) {
      if (markingWearSample({ age, chipNoise: i / M, rut }).peel > 0.5) hit++
    }
    return hit / M
  }
  let meanCoverage = 0
  const ages = 40
  for (let i = 0; i < ages; i++) meanCoverage += coverage(i / ages)
  meanCoverage /= ages
  const worst = coverage(1, 1)
  console.log(`  marking wear: meanCoverage=${(meanCoverage * 100).toFixed(1)}%`
    + ` worstCell=${(worst * 100).toFixed(1)}% age1=${(coverage(1) * 100).toFixed(1)}%`)
  check('剥げ被覆の平均は控えめ（5〜30%）', meanCoverage > 0.05 && meanCoverage < 0.3)
  check('最古+轍でも被覆は6割以下（標示が消えない）', worst <= 0.6)
  check('轍では剥げが進む', coverage(0.6, 1) > coverage(0.6, 0))
  check('経年が進むほど被覆が増える', coverage(0.9) > coverage(0.5)
    && coverage(0.5) > coverage(0.2))
  // 視認性の下限: 最悪条件（最古・チップ最大・轍・強さ1）でも輝度倍率が下限以上
  const worstSample = markingWearSample(
    { age: 1, chipNoise: 1, rut: 1, marking: 1, strength: 1 })
  let floorOk = true
  let worstFactor = Infinity
  for (const lum of [0.85, 0.6, 0.5, 0.35, 0.2, 0.12]) {
    const f = markingWearLuminanceFactor(lum, worstSample)
    worstFactor = Math.min(worstFactor, f)
    if (f < MARKING_WEAR.legibilityFloor) floorOk = false
  }
  console.log(`  legibility: worstFactor=${worstFactor.toFixed(3)}`
    + ` floor=${MARKING_WEAR.legibilityFloor}`
    + ` peelMix=${worstSample.peelMix.toFixed(3)} grime=${worstSample.grime.toFixed(3)}`)
  check('最悪条件でも標示輝度は下限を下回らない', floorOk)
  check('剥げ混ぜ率と汚れに上限がある',
    worstSample.peelMix <= MARKING_WEAR.peelMaxMix
    && worstSample.grime <= MARKING_WEAR.grimeMax)
  // 画質ゲート: 低画質は強さ0で摩耗なし
  check('標示摩耗の強さ（低0・中は控えめ・高1）',
    markingWearStrength(false, 0) === 0
    && markingWearStrength(true, 0.75) > 0.8 && markingWearStrength(true, 0.75) < 1
    && markingWearStrength(true, 1) === 1)
  const off = markingWearSample({ age: 1, chipNoise: 1, rut: 1, strength: 0 })
  check('強さ0では剥げも汚れも無い（低画質は従来表示）',
    off.peel === 0 && off.grime === 0 && markingWearLuminanceFactor(0.85, off) === 1)
  check('標示でない部分（marking=0）には掛からない',
    markingWearSample({ age: 1, chipNoise: 1, marking: 0 }).peel === 0)
}

// ---- 注入と予算（新規マテリアルなし・キャッシュキー区別） ----
{
  check('予算: 新規マテリアル・描画命令は増えない',
    FACE_MATERIAL_BUDGET.added === 0 && FACE_MATERIAL_BUDGET.addedDrawCalls === 0
    && FACE_MATERIAL_BUDGET.existingShared === 5)
  const fakeShader = () => ({
    vertexShader: 'void main() {\n#include <begin_vertex>\n}',
    fragmentShader: 'void main() {\n#include <map_fragment>\n}',
    uniforms: {} as Record<string, unknown>,
  })
  const wall = new THREE.MeshStandardMaterial()
  const guard = new THREE.MeshStandardMaterial()
  enhanceFaceVariationMaterial(wall, 'wall')
  const sh = fakeShader()
  wall.onBeforeCompile(sh as never, undefined as never)
  check('壁マテリアルへ面抽選が注入される',
    sh.fragmentShader.includes('k7Hash') && sh.vertexShader.includes('vFaceWorld')
    && 'uFaceVariationStrength' in sh.uniforms)
  // 二重適用しない
  enhanceFaceVariationMaterial(wall, 'wall')
  const sh2 = fakeShader()
  wall.onBeforeCompile(sh2 as never, undefined as never)
  check('二重適用しない',
    (sh2.fragmentShader.match(/float k7Bright/g) ?? []).length === 1)
  check('キャッシュキーは種別で区別される',
    wall.customProgramCacheKey().includes('k7-face-wall'))
  // hero PBR が後から重なっても、K7付き壁とK7無しでキーが分かれる
  const tex = new THREE.Texture()
  const spec = {
    key: 'test', tileM: 2, uvMetres: [4, 4], detailStrength: 0.1,
    roughStrength: 0.1, roughMean: 0.5, wetDarken: 0.1, normalScale: 0.5,
  } as unknown as HeroSpec
  const set = { detailMap: tex, roughnessMap: tex, normalMap: null } as never
  applyHeroPbr(wall, set, spec)
  applyHeroPbr(guard, set, spec)
  check('hero 重ね後も K7 付き/無しでプログラムキーが分かれる',
    wall.customProgramCacheKey() !== guard.customProgramCacheKey()
    && wall.customProgramCacheKey().includes('k7-face-wall'),
  `${wall.customProgramCacheKey()} vs ${guard.customProgramCacheKey()}`)
  const stats = faceVariationShaderStats()
  check('面抽選シェーダーは小さい（ハッシュ6回）',
    stats.hashCalls === 6 && stats.fragmentChars < 4000,
    `${stats.fragmentChars} chars`)
}

// ---- アスファルトシェーダー側の標示摩耗注入 ----
{
  const vs = 'void main() {\n#include <begin_vertex>\n}'
  const fs = [
    '#include <map_fragment>', '#include <roughnessmap_fragment>',
    '#include <metalnessmap_fragment>', '#include <normal_fragment_maps>',
    '#include <emissivemap_fragment>',
  ].join('\n')
  const r = injectRoadShader(vs, fs)
  check('路面シェーダーへ標示摩耗が注入される',
    r.ok && r.fragmentShader.includes('k7Peel')
    && r.fragmentShader.includes(`decHash(k7Cell, ${MARKING_WEAR.seed})`))
  check('標示摩耗は G4 と同じ画質ゲート（中以上だけ）',
    r.fragmentShader.includes('uDecalQuality.x > 0.5 && aspMarking > 0.003'))
  check('剥げ混ぜ率の上限が埋め込まれる',
    r.fragmentShader.includes(`k7Peel * ${MARKING_WEAR.peelMaxMix.toFixed(4)}`))
  check('剥げた所の粗さも戻る',
    r.fragmentShader.includes('mix(aspRough, 0.95, clamp(k7Peel * 0.7'))
}

// ---- RoadBuilder への接続（既存共有5個だけ・最小編集の固定） ----
{
  const src = readFileSync(
    new URL('../apps/client/src/game/world/RoadBuilder.ts', import.meta.url), 'utf8')
  const calls = src.match(/enhanceFaceVariationMaterial\(this\.\w+, '\w+'\)/g) ?? []
  check('RoadBuilder の接続は既存共有マテリアル5個だけ',
    calls.length === 5, calls.join(' '))
}

console.log(failures === 0 ? '\nALL OK' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
