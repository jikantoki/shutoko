/**
 * 低木・植栽帯・樹木足元の土（G10、2026-12-26）の検証。
 * 使い方: node tools/test-shrubs-g10.ts
 *
 * 合成の並木・植樹帯・公園で、配置の決定性、車道への食い込みなし、
 * 画質ゲート（中以上だけ・密度・表示距離）、タイル上限、季節の色、
 * 描画タイルの構築と破棄を数値で確かめる。
 */
import {
  filterShrubsByGate,
  planShrubs,
  seasonalShrubTint,
  shrubGate,
  shrubGateForDensity,
  SHRUB_EDGE_MARGIN,
  type ShrubPlacement,
  type ShrubStripInput,
  type ShrubTreeInput,
} from '../apps/client/src/game/world/shrubPlan.ts'
import { buildShrubGeometries, Shrubs } from '../apps/client/src/game/world/Shrubs.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}

// ---------- 合成データ ----------
// 大通り: X方向、両側に16mおきの街路樹。南側は広い歩道(clear 1.45)、
// 北側は狭い歩道(clear 0.65)、一部は極端に狭い(clear 0.4)
const trees: ShrubTreeInput[] = []
for (let i = 0; i < 40; i++) {
  const x = i * 16
  trees.push({
    x, y: 0, z: -8, species: i % 5 === 0 ? 2 : 1, habitat: 'street',
    clear: 1.45, outX: 0, outZ: -1, dirX: 1, dirZ: 0, scale: 1,
  })
  trees.push({
    x: x + 8, y: 0, z: 8, species: 6, habitat: 'street',
    clear: i % 7 === 0 ? 0.4 : 0.65, outX: 0, outZ: 1, dirX: 1, dirZ: 0, scale: 0.9,
  })
}
// 公園の木
for (let i = 0; i < 12; i++) {
  trees.push({ x: 100 + (i % 4) * 14, y: 0, z: 120 + Math.floor(i / 4) * 14, species: 2, habitat: 'park' })
}
// 向き不明の街路樹（土の輪だけになるはず）
trees.push({ x: 500, y: 0, z: 500, species: 1, habitat: 'street', clear: 1.2 })

const strips: ShrubStripInput[] = [
  // 植樹帯（幅1.8m・長さ90m。並木の幹を避ける）
  {
    x: 200, y: 0, z: -20, dirX: 1, dirZ: 0, length: 90, width: 1.8, clear: 0.97,
    outX: 0, outZ: -1,
    avoid: [164, 173, 182, 191, 200, 209, 218, 227, 236].map((x) => ({ x, z: -20 })),
  },
  // 狭い植樹帯（幅0.7m）
  { x: 200, y: 0, z: 20, dirX: 1, dirZ: 0, length: 60, width: 0.7, clear: 0.42, outX: 0, outZ: 1 },
]

const placements = planShrubs(trees, strips)
const byKind = (list: ShrubPlacement[], kind: string) => list.filter((p) => p.kind === kind)
console.log(
  `配置: 合計${placements.length} ` +
  ['round', 'trimmed', 'flower', 'soilRing', 'soilStrip']
    .map((k) => `${k}=${byKind(placements, k).length}`).join(' '),
)
check(placements.length > 150, '合成並木で十分な配置が出る')

// ---------- 決定性 ----------
const again = planShrubs(trees, strips)
check(JSON.stringify(again) === JSON.stringify(placements), '同じ入力で同じ配置（決定的）')
const shuffled = planShrubs([...trees].reverse(), [...strips].reverse())
const keyOf = (p: ShrubPlacement) =>
  [p.kind, p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3), p.yaw.toFixed(3)].join('|')
check(
  JSON.stringify(shuffled.map(keyOf).sort()) === JSON.stringify(placements.map(keyOf).sort()),
  '入力順を変えても配置の集合が同じ',
)

// ---------- 車道への食い込みなし ----------
let worstShrubMargin = Infinity
let worstSoilMargin = Infinity
for (const p of placements) {
  if (!Number.isFinite(p.clearDist)) continue
  const margin = p.clearDist - p.lateralRadius
  if (p.kind === 'soilRing' || p.kind === 'soilStrip') worstSoilMargin = Math.min(worstSoilMargin, margin)
  else worstShrubMargin = Math.min(worstShrubMargin, margin)
}
console.log(`車道の縁までの最小余白: 低木 ${worstShrubMargin.toFixed(3)}m / 土 ${worstSoilMargin.toFixed(3)}m`)
check(worstShrubMargin >= SHRUB_EDGE_MARGIN - 1e-9, `低木は車道の縁から${SHRUB_EDGE_MARGIN}m以上離れる`)
check(worstSoilMargin >= 0, '土の輪・帯は車道の縁を越えない')

// 極端に狭い歩道（clear 0.4）の木: 土の輪は出ず、低木は歩道側へ寄せた分だけ
const narrowTrees = trees.filter((t) => t.clear === 0.4)
const narrowPlan = planShrubs(narrowTrees, [])
check(byKind(narrowPlan, 'soilRing').length === 0, 'clear 0.4m では土の輪を置かない（植え枡と大差ないため）')
check(
  narrowPlan.every((p) => p.clearDist - p.lateralRadius >= SHRUB_EDGE_MARGIN - 1e-9),
  'clear 0.4m でも低木は食い込まない',
)
console.log(`  clear 0.4m の木${narrowTrees.length}本 → 低木${narrowPlan.length}個`)

// 向き不明の街路樹は土の輪だけ
const noDir = planShrubs([{ x: 500, y: 0, z: 500, species: 1, habitat: 'street', clear: 1.2 }], [])
check(noDir.length === 1 && noDir[0].kind === 'soilRing', '向き不明の街路樹は土の輪だけ（車道側配置の事故防止）')

// 植樹帯: 幹の近くに低木を置かない
const stripOnly = planShrubs([], [strips[0]])
const avoidPts = strips[0].avoid!
const tooClose = stripOnly.filter(
  (p) => p.kind !== 'soilStrip' && avoidPts.some((a) => Math.hypot(a.x - p.x, a.z - p.z) < 1.1),
)
check(tooClose.length === 0, '植樹帯の低木は幹（avoid）の1.1m以内に置かない')
check(byKind(stripOnly, 'soilStrip').length >= 28, '植樹帯90mに土の帯が連続して敷かれる')
console.log(`  植樹帯90m → 低木${stripOnly.length - byKind(stripOnly, 'soilStrip').length}個 / 土区画${byKind(stripOnly, 'soilStrip').length}`)

// 公園の木の周りに寄せ植えが出る
const parkOnly = planShrubs(trees.filter((t) => t.habitat === 'park'), [])
check(parkOnly.length >= 24, `公園の木12本に寄せ植えと土の輪が出る（${parkOnly.length}件）`)

// ---------- 画質ゲート ----------
check(!shrubGate('low').enabled && !shrubGate('mid', true).enabled, '低画質・LITE では無効')
check(shrubGate('mid').enabled && shrubGate('high').enabled && shrubGate('ultra').enabled, '中・高・最高で有効')
check(!shrubGateForDensity(0.1).enabled, 'treeDensity 0.1（低）は無効')
check(shrubGateForDensity(0.4).viewDist === shrubGate('mid').viewDist, 'treeDensity 0.4（中）は中ゲート')
check(shrubGateForDensity(0.7).viewDist === shrubGate('high').viewDist, 'treeDensity 0.7（高）は高ゲート')
check(shrubGateForDensity(1).viewDist === shrubGate('ultra').viewDist, 'treeDensity 1（最高）は最高ゲート')

const counts = (['low', 'mid', 'high', 'ultra'] as const).map(
  (lv) => filterShrubsByGate(placements, shrubGate(lv)).length,
)
console.log(`ゲート後の配置数: 低${counts[0]} 中${counts[1]} 高${counts[2]} 最高${counts[3]}（間引き前${placements.length}）`)
check(counts[0] === 0 && counts[1] > 0 && counts[1] < counts[2] && counts[2] <= counts[3], '密度は画質順に増える')
check(counts[3] === placements.length, '最高画質では間引かれない（上限内）')

// タイル上限: 1タイルに木を密集させる
const dense: ShrubTreeInput[] = []
for (let i = 0; i < 300; i++) {
  dense.push({
    x: 10 + (i % 20) * 8, y: 0, z: 10 + Math.floor(i / 20) * 8,
    species: 1, habitat: 'street', clear: 1.45, outX: 0, outZ: -1, dirX: 1, dirZ: 0,
  })
}
const densePlan = planShrubs(dense, [])
for (const lv of ['mid', 'high', 'ultra'] as const) {
  const kept = filterShrubsByGate(densePlan, shrubGate(lv))
  console.log(`  密集タイル（間引き前${densePlan.length}） ${lv}: ${kept.length} / 上限${shrubGate(lv).capPerTile}`)
  check(kept.length <= shrubGate(lv).capPerTile, `${lv} はタイル上限以内`)
  // 上限で残るのは土が優先される
  const soilKept = kept.filter((p) => p.kind === 'soilRing').length
  check(soilKept >= Math.min(300, shrubGate(lv).capPerTile) * 0.9, `${lv} では土の輪が優先して残る`)
}

// ---------- 季節の色 ----------
const flowerBloom = seasonalShrubTint('flower', true, 1, 92)
const flowerOff = seasonalShrubTint('flower', true, 0, 92)
check(flowerBloom[0] > flowerBloom[1] && flowerBloom[0] > flowerOff[0], '開花期はサクラ足元の花つき低木が桃色に寄る')
const soilBloom = seasonalShrubTint('soilRing', true, 1, 92)
check(soilBloom[0] > 1 && soilBloom[1] < 1, '開花期はサクラの足元の土が薄桃になる')
const roundSummer = seasonalShrubTint('round', false, 0, 200)
const roundAutumn = seasonalShrubTint('round', false, 0, 320)
check(roundAutumn[0] > roundSummer[0] && roundAutumn[2] < roundSummer[2], '秋は低木が暖色に寄る')
const roundWinter = seasonalShrubTint('round', false, 0, 15)
check(roundWinter[0] < 1 && roundWinter[1] < 1, '冬は僅かに沈む')

// ---------- ジオメトリ ----------
const geos = buildShrubGeometries()
for (const [kind, geo] of Object.entries(geos)) {
  const tris = geo.attributes.position.count / 3
  console.log(`  ${kind}: ${tris}三角形`)
  check(tris > 0 && tris <= 200, `${kind} は200三角形以下`)
  check(!!geo.attributes.color, `${kind} に頂点色がある`)
  geo.dispose()
}

// ---------- 描画（タイル構築・距離・破棄） ----------
const shrubs = new Shrubs({ quality: 'ultra', bloom: 1, dayOfYear: 92 })
shrubs.setInputs(trees, strips)
for (let i = 0; i < 6; i++) shrubs.update(160, 0, 1400)
let st = shrubs.stats()
console.log(`描画(最高・大通り中央): 配置${st.placements} タイル${st.tilesBuilt} インスタンス${st.instances} 描画命令${st.drawCalls}`)
check(st.instances > 50, '近傍タイルが構築されてインスタンスが出る')
check(st.drawCalls <= st.tilesBuilt * 5, '描画命令はタイルあたり5以下')
check(!st.pendingBuild, '数回の update で構築が追いつく')

// 遠くへ移動したらタイルを捨てる
shrubs.update(8000, 8000, 1400)
st = shrubs.stats()
check(st.tilesBuilt === 0 && st.instances === 0, '遠ざかったタイルは破棄される')

// 表示距離: 500m先のタイルは中画質では作らず、最高では作る
const farTrees: ShrubTreeInput[] = [{
  x: 500, y: 0, z: 0, species: 1, habitat: 'street',
  clear: 1.45, outX: 0, outZ: -1, dirX: 1, dirZ: 0,
}]
const mid = new Shrubs({ quality: 'mid', bloom: 0, dayOfYear: 200 })
mid.setInputs(farTrees)
for (let i = 0; i < 4; i++) mid.update(0, 0, 1400)
check(mid.stats().tilesBuilt === 0, '中画質（表示240m）では500m先のタイルを作らない')
mid.setQuality('ultra')
for (let i = 0; i < 4; i++) mid.update(0, 0, 1400)
check(mid.stats().instances > 0, '最高画質（表示400m）では500m先のタイル手前側が出る')
mid.setQuality('low')
check(mid.stats().instances === 0 && !mid.enabled, '低画質へ切り替えると消える')
mid.dispose()

// addInputs（公園タイルの後付け）
const adder = new Shrubs({ quality: 'high', bloom: 0, dayOfYear: 200 })
adder.setInputs(farTrees)
adder.update(500, 0, 900)
const before = adder.stats().placements
adder.addInputs([{ x: 510, y: 0, z: 10, species: 2, habitat: 'park' }])
check(adder.stats().placements > before, 'addInputs で配置が追加される')
adder.dispose()
shrubs.dispose()
check(shrubs.stats().placements === 0, 'dispose で配置が解放される')

console.log(failures === 0 ? '\n全て合格' : `\n${failures}件不合格`)
process.exit(failures === 0 ? 0 : 1)
