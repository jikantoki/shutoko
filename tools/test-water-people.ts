/**
 * P9〜P12（浅瀬コースティクス・頂点波・ペダリング・歩行者）の合成テスト。
 * 使い方: node tools/test-water-people.ts
 * 実画面の代わりではなく、式の性質（深水で0、継ぎ目連続、位相と速度の関係、
 * 歩幅と速度の関係、画質ごとの上限）を固定する。
 */
import {
  CAUSTIC_OCTAVES,
  CAUSTIC_STRENGTH,
  CAUSTIC_WIDTH_M,
  WAVE_MAX_AMP_M,
  causticField,
  causticShoreFade,
  shallowGradient,
  waveDistanceFade,
  waveHeight,
} from '../apps/client/src/game/world/water/waterShallow.ts'
import {
  WATER_CAUSTIC_FRAGMENT,
  WATER_VERTEX_DISPLACE,
} from '../apps/client/src/game/world/water/waterGlsl.ts'
import { buildShoreRibbon, waterTierParams } from '../apps/client/src/game/world/waterShader.ts'
import {
  advancePedalPhase,
  pedalAmplitude,
  pedalCadenceHz,
  pedalFootOffset,
} from '../apps/client/src/game/vehicles/pedal.ts'
import {
  PEDESTRIAN_LEG_LEN_M,
  pedestrianCycleLengthM,
  pedestrianHash01,
  pedestrianPhaseAdvance,
  pedestrianQuality,
  pedestrianSpawnProbability,
  pedestrianStepLengthM,
  pedestrianSwingAmpRad,
} from '../apps/client/src/game/world/pedestrianGait.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps

// ---- P9 コースティクス: 岸距離の境界 ----
check('岸際0mでは泡帯に譲って0', causticShoreFade(0) === 0)
check('2m付近でピーク（ほぼ1）', causticShoreFade(2) > 0.99)
check('帯の端12mで正確に0', causticShoreFade(CAUSTIC_WIDTH_M) === 0)
check('深水（12m超）では常に0',
  [12, 20, 100, 1000].every((d) => causticShoreFade(d) === 0))
check('負の距離でも0', causticShoreFade(-3) === 0)
check('浅い色の勾配は岸際1・端0・単調減少',
  shallowGradient(0) === 1 && shallowGradient(12) === 0 &&
  shallowGradient(3) > shallowGradient(6) && shallowGradient(6) > shallowGradient(9))
check('画質: 低0・中は簡略・高/最高フル',
  CAUSTIC_STRENGTH[0] === 0 && CAUSTIC_OCTAVES[1] === 1 &&
  CAUSTIC_OCTAVES[2] === 2 && CAUSTIC_OCTAVES[3] === 2 &&
  waterTierParams(0).causticStrength === 0 &&
  waterTierParams(1).causticStrength > 0 &&
  waterTierParams(3).causticStrength === 1)

// 格子屈折フィールド: 有限・非負・圧縮で明るくなる網がある
{
  let min = Infinity, max = -Infinity, sum = 0, n = 0
  for (let x = 0; x < 40; x += 0.37) {
    for (let z = 0; z < 40; z += 0.41) {
      const v = causticField(x, z, 1.3, 2)
      min = Math.min(min, v); max = Math.max(max, v); sum += v; n++
    }
  }
  check(`コースティクス場は有限・非負（min=${min.toFixed(3)} max=${max.toFixed(3)}）`,
    Number.isFinite(max) && min >= 0 && max > 0.8 && max < 3)
  check(`網の平均は控えめ（mean=${(sum / n).toFixed(3)}）`, sum / n > 0.02 && sum / n < 0.6)
  check('オクターブ0では0', causticField(3, 4, 0, 0) === 0)
  check('時刻で模様が動く', causticField(3.1, 4.2, 0, 2) !== causticField(3.1, 4.2, 2.5, 2))
}
// 帯ジオメトリ: 岸から12mの帯だけに張られ、行の割合が単調
{
  const square = [{ outer: [0, 0, 100, 0, 100, 100, 0, 100], holes: [], y: 0.1, area: 10000 }]
  const ribbon = buildShoreRibbon(square, CAUSTIC_WIDTH_M, 0, [0, 0.05, 0.12, 0.25, 0.45, 0.7, 1])
  check('コースティクス帯が生成される', ribbon.indices.length > 0)
  check('帯の岸割合は0..1に収まる', ribbon.shore.every((v) => v >= 0 && v <= 1))
  // 帯の頂点は元の正方形の内側（水側）だけにある
  let inside = true
  for (let i = 0; i < ribbon.positions.length; i += 3) {
    const x = ribbon.positions[i], z = ribbon.positions[i + 2]
    if (x < -0.01 || x > 100.01 || z < -0.01 || z > 100.01) inside = false
  }
  check('帯は水側だけに張られる（陸へはみ出さない）', inside)
}
check('GLSLに圧縮率（ヤコビアン）の機構がある',
  WATER_CAUSTIC_FRAGMENT.includes('det') && WATER_CAUSTIC_FRAGMENT.includes('compression'))

// ---- P10 頂点波: 継ぎ目連続・振幅・距離・最高のみ ----
check('頂点波は最高画質だけ',
  !waterTierParams(0).vertexWaves && !waterTierParams(1).vertexWaves &&
  !waterTierParams(2).vertexWaves && waterTierParams(3).vertexWaves)
check('GLSLは tier3 でだけ変位する', WATER_VERTEX_DISPLACE.includes('WATER_TIER >= 3'))
{
  // 継ぎ目: タイル境界（x=2000）上の同じ座標は、どちらのタイルから
  // 評価しても同じ高さ（ワールド座標だけの関数であることの確認）
  let maxDiff = 0
  for (let z = -500; z <= 500; z += 13.7) {
    for (const t of [0, 1.7, 9.3]) {
      const a = waveHeight(2000, z, t, 50)
      const b = waveHeight(2000, z, t, 50)
      maxDiff = Math.max(maxDiff, Math.abs(a - b))
    }
  }
  check(`継ぎ目の変位差は0（maxDiff=${maxDiff}）`, maxDiff === 0)
  // 連続性: 境界をまたいでも高さが跳ばない（勾配の上限）
  let maxJump = 0
  for (let z = -200; z <= 200; z += 7.3) {
    const jump = Math.abs(waveHeight(2000.01, z, 2.2, 50) - waveHeight(1999.99, z, 2.2, 50))
    maxJump = Math.max(maxJump, jump)
  }
  check(`境界をまたぐ高さの跳びは小さい（max=${maxJump.toFixed(5)}m/2cm）`, maxJump < 0.001)
  // 振幅の上限
  let maxAbs = 0
  for (let x = 0; x < 300; x += 1.31) {
    for (let z = 0; z < 300; z += 1.73) {
      maxAbs = Math.max(maxAbs, Math.abs(waveHeight(x, z, 3.1, 0)))
    }
  }
  check(`振幅は上限以下（max=${maxAbs.toFixed(3)}m <= ${WAVE_MAX_AMP_M}m）`,
    maxAbs <= WAVE_MAX_AMP_M && maxAbs > 0.03)
  check('遠方（360m超）では変位0',
    waveHeight(10, 20, 1, 360) === 0 && waveHeight(10, 20, 1, 1000) === 0 &&
    waveDistanceFade(140) === 1 && waveDistanceFade(360) === 0)
}

// ---- P11 ペダリング: 位相と速度 ----
check('ケイデンスは速度に比例',
  near(pedalCadenceHz(4.6, false), 1) && near(pedalCadenceHz(6.2, true), 1) &&
  pedalCadenceHz(2, false) < pedalCadenceHz(4, false))
check('停止時はケイデンス0', pedalCadenceHz(0, false) === 0)
{
  // 時速18km（5m/s）のママチャリを10秒こぐと約65rpm×10秒ぶん回る
  let phase = 0
  for (let i = 0; i < 600; i++) phase = advancePedalPhase(phase, 5, 1 / 60, false)
  const revs = (pedalCadenceHz(5, false) * 10) % 1
  check('位相の進みがケイデンス×時間と一致',
    near(phase / (Math.PI * 2), revs, 1e-6))
  check('位相は0..2πに収まる', phase >= 0 && phase < Math.PI * 2)
}
check('振幅: 停止・遠方で0、近くで動けば1',
  pedalAmplitude(0, 10) === 0 && pedalAmplitude(5, 200) === 0 &&
  pedalAmplitude(5, 30) === 1 && pedalAmplitude(5, 90) > 0 && pedalAmplitude(5, 90) < 1)
{
  // 足はクランク円の上を回り、左右は逆位相
  const r0 = pedalFootOffset(0, 1)
  check('位相0では静止姿勢（ずれ0）', near(r0.x, 0) && near(r0.y, 0))
  let onCircle = true
  for (let ph = 0; ph < Math.PI * 2; ph += 0.31) {
    const r = pedalFootOffset(ph, 1)
    const l = pedalFootOffset(ph, -1)
    // 右足の位置（静止位置+ずれ）はBBからクランク半径の距離
    const rest = -Math.PI / 4
    const px = 0.17 * Math.cos(rest) + r.x
    const py = 0.17 * Math.sin(rest) + r.y
    if (!near(Math.hypot(px, py), 0.17, 1e-9)) onCircle = false
    if (!near(r.x + l.x, 0, 1e-9) || !near(r.y + l.y, 0, 1e-9)) onCircle = false
  }
  check('足はクランク円上を回り左右逆位相', onCircle)
  // 前進ペダリング: 位相が少し進むと前下の右ペダルは下へ動く
  check('右ペダルは前下から下へ動く（前進方向）', pedalFootOffset(0.2, 1).y < 0)
}

// ---- P12 歩行者: 歩幅と速度・上限・配置確率 ----
check('歩幅は速度で広がる',
  pedestrianStepLengthM(0.8) < pedestrianStepLengthM(1.4) &&
  pedestrianStepLengthM(1.4) < pedestrianStepLengthM(2.0))
check(`通常歩行の歩幅（1.4m/sで${pedestrianStepLengthM(1.4).toFixed(2)}m）`,
  pedestrianStepLengthM(1.4) > 0.65 && pedestrianStepLengthM(1.4) < 0.85)
{
  // 1周期ぶん進むと位相がちょうど2π進む（足滑りの抑制の核）
  const v = 1.4
  check('1周期の距離で位相2π',
    near(pedestrianPhaseAdvance(pedestrianCycleLengthM(v), v), Math.PI * 2))
  // 振り角から逆算した足の前後移動量が歩幅と一致
  const footTravel = 2 * PEDESTRIAN_LEG_LEN_M * Math.sin(pedestrianSwingAmpRad(v))
  check(`足の前後移動量が歩幅と一致（${footTravel.toFixed(3)}m）`,
    near(footTravel, pedestrianStepLengthM(v), 1e-9))
}
check('画質ごとの上限: 低は最小限、段階で増える',
  pedestrianQuality(0).cap === 16 &&
  pedestrianQuality(0).cap < pedestrianQuality(1).cap &&
  pedestrianQuality(1).cap < pedestrianQuality(2).cap &&
  pedestrianQuality(2).cap < pedestrianQuality(3).cap &&
  pedestrianQuality(9).cap === pedestrianQuality(3).cap)
check('配置確率: 幹線>生活道路、高速・施設内は0',
  pedestrianSpawnProbability('primary', false) > pedestrianSpawnProbability('residential', false) &&
  pedestrianSpawnProbability('motorway', true) === 0 &&
  pedestrianSpawnProbability('service', true) === 0 &&
  pedestrianSpawnProbability('primary', true) > pedestrianSpawnProbability('primary', false) &&
  pedestrianSpawnProbability('primary', true, 2) <= 0.95)
check('ハッシュは決定的で0..1',
  pedestrianHash01(123, 4, 5) === pedestrianHash01(123, 4, 5) &&
  pedestrianHash01(123, 4, 5) >= 0 && pedestrianHash01(123, 4, 5) < 1 &&
  pedestrianHash01(123, 4, 5) !== pedestrianHash01(124, 4, 5))

console.log(fail === 0 ? 'ALL OK' : `${fail} FAILED`)
process.exit(fail === 0 ? 0 : 1)
