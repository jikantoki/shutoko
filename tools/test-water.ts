/**
 * 水面の画質段階・フレネル・岸際の泡帯・水域近傍判定のテスト。
 * 使い方: node tools/test-water.ts
 */
import {
  buildShoreRibbon,
  buildWaterEdgeGrid,
  clampWaterTier,
  fresnelSchlick,
  waterCalmFactor,
  waterNearGrid,
  waterTierParams,
} from '../apps/client/src/game/world/waterShader.ts'
import { QUALITY, sanitizeQuality } from '../apps/client/src/game/quality.ts'
import {
  parseWaterManifest,
  waterTilesInRadius,
} from '../apps/client/src/game/world/waterData.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps

// 画質段階: 低は平面反射なし、高・最高だけ平面反射（解像度と頻度が上がる）
check('低は平面反射なし', waterTierParams(0).planarSize === 0)
check('中は平面反射なし', waterTierParams(1).planarSize === 0)
check('高は平面反射512', waterTierParams(2).planarSize === 512)
check('最高は平面反射1024', waterTierParams(3).planarSize === 1024)
check('最高の方が高より頻繁に撮る', waterTierParams(3).planarInterval < waterTierParams(2).planarInterval)
check('法線サンプルは低2枚・中以上3枚', waterTierParams(0).normalSamples === 2 && waterTierParams(1).normalSamples === 3)
check('微細波は高以上', !waterTierParams(1).microWaves && waterTierParams(2).microWaves)
check('段階の丸め', clampWaterTier(-1) === 0 && clampWaterTier(9) === 3 && clampWaterTier(2.4) === 2 && clampWaterTier('x') === 1)
check(
  'プリセットの水面段階は低0・中1・高2・最高3',
  QUALITY.low.waterQuality === 0 &&
    QUALITY.mid.waterQuality === 1 &&
    QUALITY.high.waterQuality === 2 &&
    QUALITY.ultra.waterQuality === 3,
)
check('カスタム設定の水面段階は範囲に丸める', sanitizeQuality({ waterQuality: 99 }).waterQuality === 3)
check('カスタム設定に無ければ中相当', sanitizeQuality({}).waterQuality === 1)

// フレネル: 真上からは2%、浅い角度ではほぼ鏡
check('真上（cos=1）はF0=0.02', near(fresnelSchlick(1), 0.02))
check('水平（cos=0）は1', near(fresnelSchlick(0), 1))
check('45度はまだ小さい', fresnelSchlick(Math.SQRT1_2) < 0.05)
check('浅い角度（cos=0.1）は強い', fresnelSchlick(0.1) > 0.55)
check('範囲外は丸める', near(fresnelSchlick(2), 0.02) && near(fresnelSchlick(-1), 1))

// 穏やかさ: 海・大きな川は波立ち、池・お堀は穏やか
check('海（512km²・海抜0.1m）は穏やかさ0', waterCalmFactor(512e6, 0.1) === 0)
check('大きな川（0.5km²）はほぼ波立つ', waterCalmFactor(0.5e6, 0.1) < 0.15)
check('池（2,000m²）は穏やか', waterCalmFactor(2000, 1) > 0.9)
check('高い場所のお堀は穏やか', waterCalmFactor(0.3e6, 7) > 0.7)

// 岸際の泡帯: 四角い池（反時計回り）では帯が内側へ入り込む
const pond = [{ outer: [0, 0, 100, 0, 100, 100, 0, 100], holes: [], y: 0.1 }]
const ribbon = buildShoreRibbon(pond, 2.4)
check('泡帯の頂点は輪4点×3行', ribbon.positions.length / 3 === 12)
check('泡帯の岸割合は0〜1', ribbon.shore.every((s) => s >= 0 && s <= 1) && ribbon.shore.includes(0) && ribbon.shore.includes(1))
{
  // 内側の端（shore=1）は池の内側（0..100 の範囲内）にある
  let inside = true
  for (let i = 0; i < ribbon.shore.length; i++) {
    if (ribbon.shore[i] !== 1) continue
    const x = ribbon.positions[i * 3]
    const z = ribbon.positions[i * 3 + 2]
    if (x < 0 || x > 100 || z < 0 || z > 100) inside = false
  }
  check('泡帯は水側（内側）へ入り込む', inside)
  // 岸際（shore=0）は輪の上にある
  const edge = ribbon.positions.slice(0, 3)
  check('泡帯の岸際は輪の上', edge[0] === 0 && edge[2] === 0 && Math.abs(edge[1] - 0.12) < 1e-9)
}
// 輪の巻き方向が逆でも水側へ入り込む
const pondReversed = [{ outer: [0, 0, 0, 100, 100, 100, 100, 0], holes: [], y: 0.1 }]
const ribbonR = buildShoreRibbon(pondReversed, 2.4)
{
  let inside = true
  for (let i = 0; i < ribbonR.shore.length; i++) {
    if (ribbonR.shore[i] !== 1) continue
    const x = ribbonR.positions[i * 3]
    const z = ribbonR.positions[i * 3 + 2]
    if (x < 0 || x > 100 || z < 0 || z > 100) inside = false
  }
  check('巻き方向が逆でも水側へ入り込む', inside)
}
// 穴（島）では帯は島の外側（水側）へ入り込む
const withIsland = [
  {
    outer: [0, 0, 200, 0, 200, 200, 0, 200],
    holes: [[80, 80, 120, 80, 120, 120, 80, 120]],
    y: 0.1,
  },
]
const ribbonI = buildShoreRibbon(withIsland, 2.4)
check('島の輪にも帯が付く', ribbonI.positions.length / 3 === (4 + 4) * 3)
{
  // 島の帯の内側の端は島（80..120）の外にある
  let outside = true
  for (let i = 4 * 3; i < ribbonI.shore.length; i++) {
    if (ribbonI.shore[i] !== 1) continue
    const x = ribbonI.positions[i * 3]
    const z = ribbonI.positions[i * 3 + 2]
    if (x > 80 && x < 120 && z > 80 && z < 120) outside = false
  }
  check('島の泡帯は水側（島の外）へ入り込む', outside)
}
// 小さすぎる水面には付けない
check('小さな水面には泡帯なし', buildShoreRibbon([{ outer: [0, 0, 10, 0, 10, 10, 0, 10], holes: [] }]).positions.length === 0)
// 鋭角でもマイターが暴れない（帯の到達距離は幅の2.2倍まで）
const sharp = [{ outer: [0, 0, 200, 4, 0, 8, -50, 4], holes: [], y: 0.1 }]
const ribbonS = buildShoreRibbon(sharp, 2.4)
{
  let maxReach = 0
  const outer = sharp[0].outer
  for (let v = 0; v < 4; v++) {
    const i = v * 3 + 2
    maxReach = Math.max(
      maxReach,
      Math.hypot(ribbonS.positions[i * 3] - outer[v * 2], ribbonS.positions[i * 3 + 2] - outer[v * 2 + 1]),
    )
  }
  check('鋭角でもマイターは幅の2.2倍まで', maxReach <= 2.4 * 2.2 + 1e-6)
}

// 水域近傍判定: 岸の近くでは真、遠くでは偽
const grid = buildWaterEdgeGrid(pond)
check('岸の上では水域の近く', waterNearGrid(grid, 50, 0, 380))
check('岸から300mでも近く', waterNearGrid(grid, 50, -300, 380))
check('岸から2kmでは近くない', !waterNearGrid(grid, 50, -2000, 380))
check('半径を小さくすれば遠くは偽', !waterNearGrid(grid, 50, -300, 100))

// タイル分割・遅延読み込み: manifest 検証と近傍タイル選択
check('manifest正常系', parseWaterManifest({ version: 1, cell: 2000, tiles: ['0_0'] }) !== null)
check('manifest版違いは弾く', parseWaterManifest({ version: 2, cell: 2000, tiles: [] }) === null)
check('manifestセル不正は弾く', parseWaterManifest({ version: 1, cell: 0, tiles: [] }) === null)
check('manifestタイル不正は弾く', parseWaterManifest({ version: 1, cell: 2000, tiles: [1] }) === null)
{
  const manifest = { version: 1 as const, cell: 2000, tiles: ['0_0', '1_0', '5_5', '-1_-1'] }
  const set = new Set(manifest.tiles)
  const near = waterTilesInRadius(manifest, set, 1000, 1000, 2500)
  check('近傍タイルだけ選ぶ', near.includes('0_0') && near.includes('1_0') && !near.includes('5_5'))
  check('存在しないタイルは選ばない', waterTilesInRadius(manifest, set, 1000, 1000, 100).join() === '0_0')
  check('負の座標のタイルも選ぶ', waterTilesInRadius(manifest, set, -1000, -1000, 100).join() === '-1_-1')
}
// タイル境界の人工の切断面には泡帯を張らない（実在の岸には張る）
{
  // x=0..2000 の海の断片（右辺 x=2000 がタイル境界、左辺 x=0 も境界）
  const frag = [{ outer: [0, 0, 2000, 0, 2000, 1000, 0, 1000], holes: [], y: 0.1, area: 900e6 }]
  const withCell = buildShoreRibbon(frag, 2.4, 2000)
  const noCell = buildShoreRibbon(frag, 2.4, 0)
  check('タイル境界の辺は泡帯なし', withCell.indices.length < noCell.indices.length)
  check('実在の岸（上下辺）には泡帯あり', withCell.indices.length > 0)
  // 断片の面積が小さくても元の面積が大きければ泡帯を付ける
  const sliver = [{ outer: [0, 0, 2000, 0, 2000, 0.1, 0, 0.1], holes: [], y: 0.1, area: 900e6 }]
  check('海の細い断片でも泡帯あり', buildShoreRibbon(sliver, 2.4, 2000).indices.length > 0)
}

if (fail > 0) {
  console.error(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
