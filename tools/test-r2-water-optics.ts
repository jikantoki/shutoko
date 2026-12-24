/**
 * 水面刷新（Muse 18）の数値テスト。
 * 使い方: node tools/test-r2-water-optics.ts
 * 実画面の代わりではなく、光学式・フィルタ・法線データの性質を固定する。
 */
import {
  WATER_F0,
  beerLambert,
  estimatedDepthM,
  fresnelWater,
  glitterGgx,
  layerFade,
  layerFootprintFade,
  roughnessFromVariance,
  whitecapAmount,
  windWaveAmp,
} from '../apps/client/src/game/world/water/waterOptics.ts'
import { generateWaterNormalData } from '../apps/client/src/game/world/water/waterNormalData.ts'
import {
  waterKind5,
  waterPolygonShape,
} from '../apps/client/src/game/world/waterShader.ts'
import {
  WATER_FRAGMENT_PARS,
  WATER_NORMAL_MAIN,
  WATER_REFLECTION_MAIN,
} from '../apps/client/src/game/world/water/waterGlsl.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// フレネル: 屈折率1.333 → F0≒0.0204、浅い角度で1へ
check('F0は屈折率1.333から約0.0204', near(WATER_F0, 0.0204, 0.0005))
check('真上ではF0', near(fresnelWater(1), WATER_F0))
check('水平では1', near(fresnelWater(0), 1))
check('45度ではまだ小さい', fresnelWater(Math.SQRT1_2) < 0.05)
check('範囲外を丸める', near(fresnelWater(2), WATER_F0) && near(fresnelWater(-1), 1))

// フットプリントフィルタ: 近くでは残り、1pxが波より大きくなると寝る
check('近距離の細かい層は残る', layerFootprintFade(8.31, 0.05) > 0.95)
check('遠距離・低解像度では細かい層が寝る', layerFootprintFade(8.31, 6) < 0.02)
check('大きい層は遠くでも少し残る', layerFootprintFade(47.3, 6) > layerFootprintFade(8.31, 6))
check('フットプリント単調減少', layerFootprintFade(19.7, 1) > layerFootprintFade(19.7, 3))
check('距離でも寝る', layerFade(8.31, 0.1, 3000) < layerFade(8.31, 0.1, 50))
check('NaNフットプリントは0', layerFootprintFade(19.7, Number.NaN) === 0)

// specular AA: 分散が増えると粗さが増える（上限つき）
check('分散なしでは粗さ不変', near(roughnessFromVariance(0.12, 0), 0.12))
check('分散で粗くなる', roughnessFromVariance(0.12, 0.02) > 0.15)
check('粗さに上限', roughnessFromVariance(0.8, 10) <= 0.85)

// GGXグリッター: 有限・非負・粗いほどピークが下がる
const gSharp = glitterGgx(1, 0.5, 0.5, 0.9, 0.08)
const gRough = glitterGgx(1, 0.5, 0.5, 0.9, 0.45)
check('グリッター有限', Number.isFinite(gSharp) && Number.isFinite(gRough))
check('粗いほどピークが下がる', gRough < gSharp)
check('グリッター上限', gSharp <= 2.2)

// 風・白波・水深推定・吸収
check('無風でも完全静止でない', windWaveAmp(0) > 0.4)
check('強風で波が立つ', windWaveAmp(12) > windWaveAmp(2.4))
check('白波は強風の湾だけ', whitecapAmount(14, 0, 0) > 0.5 && whitecapAmount(14, 1, 0) === 0)
check('弱風では白波なし', whitecapAmount(2.4, 0, 0) === 0)
check('水深推定は湾が深く池が浅い', estimatedDepthM(0, 0) > estimatedDepthM(4, 0))
const t = beerLambert(10)
check('吸収は赤が最も強い', t[0] < t[1] && t[1] < t[2])

// 水域細分類
check('大きな低い水面は湾', waterKind5(1000000, 0.1, 1.2) === 'bay')
check('小さい水面は池', waterKind5(1000, 0.1, 1) === 'pond')
check('高い水面は池・お堀', waterKind5(100000, 5, 4) === 'pond')
check('細長い大きな水面は大河川', waterKind5(200000, 0.1, 6) === 'bigRiver')
check('細長い中規模は都市河川', waterKind5(30000, 0.1, 5) === 'urbanRiver')
check('丸い中規模は港湾・運河', waterKind5(120000, 0.1, 1.4) === 'harbor')
const riverShape = waterPolygonShape([0, 0, 1000, 0, 1000, 60, 0, 60])
check('細長い矩形の細長さが大きい', riverShape.elongation > 8)
check('主軸が長辺方向', Math.abs(riverShape.axisX) > 0.95)

// 法線データ: タイル連続性・勾配の大きさ・周期性の弱さ
const nd = generateWaterNormalData(256)
check('法線データ寸法', nd.data.length === 256 * 256 * 4)
check('RMS勾配が実物寄り（0.25〜0.6）', nd.rmsSlope > 0.25 && nd.rmsSlope < 0.6)
check('最大勾配に上限', nd.maxSlope < 1.2)
{
  // 左右端・上下端の法線差（タイル境界の段差）が小さいこと
  let edgeDiff = 0
  let innerDiff = 0
  const S = nd.size
  for (let y = 0; y < S; y += 7) {
    const a = (y * S + 0) * 4
    const b = (y * S + S - 1) * 4
    edgeDiff += Math.abs(nd.data[a] - nd.data[b]) + Math.abs(nd.data[a + 1] - nd.data[b + 1])
    const c = (y * S + 100) * 4
    const d = (y * S + 101) * 4
    innerDiff += Math.abs(nd.data[c] - nd.data[d]) + Math.abs(nd.data[c + 1] - nd.data[d + 1])
  }
  check('タイル境界の段差が内部の隣接差と同程度', edgeDiff < innerDiff * 6 + 200)
}
{
  // 自己相関: 半タイルずらした複製との一致度が低く、繰り返しが弱いこと
  const S = nd.size
  let same = 0
  let total = 0
  for (let y = 0; y < S; y += 3) {
    for (let x = 0; x < S; x += 3) {
      const a = nd.data[(y * S + x) * 4]
      const b = nd.data[(y * S + ((x + S / 2) % S)) * 4]
      if (Math.abs(a - b) < 12) same++
      total++
    }
  }
  check('半周期ずらしの一致率が低い（繰り返しが弱い）', same / total < 0.32)
}

// GLSL: 必須機構が入っていること（予約語の誤用チェック含む）
check('GLSLにフットプリント取得', WATER_NORMAL_MAIN.includes('waterFootprint'))
check('GLSLにレイヤーフェード', WATER_FRAGMENT_PARS.includes('waterLayerFade'))
check('GLSLにGGXグリッター', WATER_FRAGMENT_PARS.includes('waterGlitter'))
check('GLSLに平面反射タップ', WATER_REFLECTION_MAIN.includes('tapStep'))
check('GLSLに予約語patch単独なし', !/\bpatch\b/.test(WATER_FRAGMENT_PARS + WATER_NORMAL_MAIN))

console.log(fail === 0 ? 'ALL OK' : `${fail} FAIL`)
process.exit(fail === 0 ? 0 : 1)
