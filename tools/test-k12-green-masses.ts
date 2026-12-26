/**
 * 緑マス（K12、2026-12-26）の検証。
 * 使い方: node tools/test-k12-green-masses.ts
 *
 * 盛土法面・高架下・敷地境界・橋下の河川敷の文脈つき区間と立体草で、
 * 車道/桁の縁への食い込みなし（G10 と同じ余白保証）、区間の幅・端の
 * 内側に収まること、決定性、文脈ごとの形（高架下は疎らで花なし・
 * 境界は刈り込み主体・法面は斜面の高さに沿う）、草の明るさむら、
 * G10 分と別枠のタイル上限、画質ゲート、描画タイルを数値で確かめる。
 * 合成データの検証で、実画面の見え方・実機 fps は未確認。
 */
import {
  contextTint,
  filterShrubsByGate,
  grassBrightness,
  planShrubs,
  seasonalShrubTint,
  shrubGate,
  SHRUB_EDGE_MARGIN,
  type ShrubContext,
  type ShrubPlacement,
  type ShrubStripInput,
} from '../apps/client/src/game/world/shrubPlan.ts'
import { buildShrubGeometries, Shrubs } from '../apps/client/src/game/world/Shrubs.ts'
import { landUseVertexTint } from '../apps/client/src/game/world/natureMath.ts'
import { Props } from '../apps/client/src/game/world/Props.ts'
import { loadRoadside } from '../apps/client/src/game/world/Roadside.ts'
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}

// ---------- 合成データ（文脈ごとの区間。Props.planGreenMasses の形） ----------
const strips: ShrubStripInput[] = [
  // 盛土法面: 幅3.5m・落差2.5m・中心から車道縁まで2.1m、長さ120m
  { x: 0, y: 5, z: -30, dirX: 1, dirZ: 0, length: 120, width: 3.5, clear: 2.1, outX: 0, outZ: -1, context: 'embankment', dropY: 2.5 },
  // 狭い法面（幅1.6m・clear 1.15m）
  { x: 0, y: 3, z: 30, dirX: 1, dirZ: 0, length: 80, width: 1.6, clear: 1.15, outX: 0, outZ: 1, context: 'embankment', dropY: 1.2 },
  // 高架下: 桁の縁の内側、幅2m・clear 1.15m（桁縁までの距離）、両側
  { x: 200, y: 0, z: -6, dirX: 1, dirZ: 0, length: 160, width: 2.0, clear: 1.15, outX: 0, outZ: -1, context: 'viaduct' },
  { x: 200, y: 0, z: 6, dirX: 1, dirZ: 0, length: 160, width: 2.0, clear: 1.15, outX: 0, outZ: 1, context: 'viaduct' },
  // 敷地境界: 歩道の奥、幅1.1m・clear 3.2m（車道縁から遠い）
  { x: 400, y: 0.15, z: -12, dirX: 1, dirZ: 0, length: 100, width: 1.1, clear: 3.2, outX: 0, outZ: -1, context: 'boundary' },
  // 河川敷: 橋下の土手、幅3m・clear 1.65m
  { x: 600, y: 0, z: 0, dirX: 0, dirZ: 1, length: 90, width: 3.0, clear: 1.65, outX: 1, outZ: 0, context: 'riverside' },
  // 極端に狭い区間（幅0.7m・clear 0.5m）: 縮めて置くか置かないかで、食い込まない
  { x: 800, y: 0, z: 0, dirX: 1, dirZ: 0, length: 60, width: 0.7, clear: 0.5, outX: 0, outZ: 1, context: 'boundary' },
  // clear が半径+余白に届かない区間: 置かない
  { x: 900, y: 0, z: 0, dirX: 1, dirZ: 0, length: 60, width: 1.0, clear: 0.2, outX: 0, outZ: 1, context: 'viaduct' },
]

const placements = planShrubs([], strips)
const byContext = (list: ShrubPlacement[], c: ShrubContext) => list.filter((p) => p.context === c)
for (const c of ['embankment', 'viaduct', 'boundary', 'riverside'] as const) {
  const list = byContext(placements, c)
  const kinds = ['grass', 'round', 'trimmed', 'flower']
    .map((k) => `${k}=${list.filter((p) => p.kind === k).length}`).join(' ')
  console.log(`  ${c}: ${list.length}個 (${kinds})`)
  check(list.length > 10, `${c} に十分な配置が出る`)
}

// ---------- 車道/桁の縁への食い込みなし（硬い保証） ----------
let worstMargin = Infinity
for (const p of placements) {
  worstMargin = Math.min(worstMargin, p.clearDist - p.lateralRadius)
}
console.log(`縁までの最小余白: ${worstMargin.toFixed(3)}m`)
check(worstMargin >= SHRUB_EDGE_MARGIN - 1e-9, `全配置が縁から${SHRUB_EDGE_MARGIN}m以上離れる`)

// 区間の幅・端の内側に収まる（供給側が確かめた範囲の外へ出ない）
let containmentOk = true
for (const s of strips) {
  for (const p of planShrubs([], [s])) {
    const out = { x: s.outX ?? 0, z: s.outZ ?? 0 }
    const lat = (p.x - s.x) * out.x + (p.z - s.z) * out.z
    const along = (p.x - s.x) * s.dirX + (p.z - s.z) * s.dirZ
    const longHalf = p.lateralRadius * (p.kind === 'trimmed' ? 1.9 : 1)
    if (Math.abs(lat) + p.lateralRadius > s.width / 2 + 1e-9) containmentOk = false
    if (Math.abs(along) + longHalf > s.length / 2 + 1e-9) containmentOk = false
  }
}
check(containmentOk, '全配置の張り出しが区間の幅・端の内側に収まる')

// clear 不足の区間には置かない
check(planShrubs([], [strips[7]]).length === 0, 'clear 0.2m の区間には置かない')

// ---------- 決定性 ----------
const again = planShrubs([], strips)
check(JSON.stringify(again) === JSON.stringify(placements), '同じ入力で同じ配置（決定的）')
const shuffled = planShrubs([], [...strips].reverse())
const keyOf = (p: ShrubPlacement) =>
  [p.context, p.kind, p.x.toFixed(3), p.y.toFixed(3), p.z.toFixed(3)].join('|')
check(
  JSON.stringify(shuffled.map(keyOf).sort()) === JSON.stringify(placements.map(keyOf).sort()),
  '入力順を変えても配置の集合が同じ',
)

// ---------- 文脈ごとの形 ----------
const viaduct = byContext(placements, 'viaduct')
check(viaduct.every((p) => p.kind !== 'flower'), '高架下に花つき低木を置かない（影）')
const embankment = byContext(placements, 'embankment')
const embGrassRate = embankment.filter((p) => p.kind === 'grass').length / embankment.length
check(embGrassRate > 0.35, `法面は草主体（草の割合 ${(embGrassRate * 100).toFixed(0)}%）`)
const boundary = byContext(placements, 'boundary')
const bndTrimRate = boundary.filter((p) => p.kind === 'trimmed').length / boundary.length
check(bndTrimRate > 0.4, `敷地境界は刈り込み主体（割合 ${(bndTrimRate * 100).toFixed(0)}%）`)
// 高架下は同じ長さの河川敷より疎ら
const riverside = byContext(placements, 'riverside')
check(
  viaduct.length / 320 < riverside.length / 90,
  `高架下は河川敷より疎ら（高架下 ${viaduct.length}/320m・河川敷 ${riverside.length}/90m）`,
)

// 法面の高さ: 横位置（out 方向）が外側ほど低い
const slope = planShrubs([], [strips[0]])
let slopeOk = slope.length > 0
for (const p of slope) {
  const lat = -(p.z - strips[0].z) // out = (0,-1)
  const expectedY = strips[0].y - (2.5 * lat) / strips[0].width - 0.04
  if (Math.abs(p.y - expectedY) > 1e-9) slopeOk = false
}
check(slopeOk, '法面の配置 y が横位置で線形に下がる（斜面に沿う）')
const ys = slope.map((p) => p.y)
check(Math.max(...ys) - Math.min(...ys) > 0.8, '法面の上下で高さに差が出る')

// ---------- 草の明るさむら ----------
const dark = grassBrightness(0)
const bright = grassBrightness(1)
console.log(`  草の明るさ倍率: 暗 ${dark.map((v) => v.toFixed(2)).join(',')} / 明 ${bright.map((v) => v.toFixed(2)).join(',')}`)
check(dark[1] < 0.75 && bright[1] > 1.25, '草の明るさは 0.7〜1.32 倍の幅で振れる')
check(bright[0] / bright[1] > dark[0] / dark[1], '明るい草ほど黄緑（R寄り）になる')
check(contextTint('viaduct')[1] < 0.85 && contextTint('riverside')[1] > 1, '高架下は暗く・河川敷は明るく寄せる')
const grassSummer = seasonalShrubTint('grass', false, 0, 200)
const grassAutumn = seasonalShrubTint('grass', false, 0, 320)
check(grassAutumn[0] > grassSummer[0] && grassAutumn[2] < grassSummer[2], '草は秋に藁色へ寄る')

// 平面の芝（土地利用）のむらも強くなっている（座標の連続性は保つ）
let luMin = Infinity, luMax = -Infinity
for (let x = 0; x <= 600; x += 20) {
  for (let z = 0; z <= 600; z += 20) {
    const t = landUseVertexTint(0, x, z, [1, 1, 1])
    luMin = Math.min(luMin, t[1]); luMax = Math.max(luMax, t[1])
  }
}
console.log(`  緑地の頂点色 G の幅: ${luMin.toFixed(3)}〜${luMax.toFixed(3)}`)
check(luMax - luMin > 0.2, '緑地の明るさむらが十分ある')
const lu1 = landUseVertexTint(0, 999.9, 500, [1, 1, 1])
const lu2 = landUseVertexTint(0, 1000.1, 500, [1, 1, 1])
check(Math.abs(lu1[0] - lu2[0]) < 0.01, '土地利用の色は境界で跳ばない')

// ---------- 画質ゲートと別枠上限 ----------
check(!shrubGate('low').enabled && shrubGate('low').massCapPerTile === 0, '低画質では緑マスも無効')
check(shrubGate('mid').massCapPerTile === 90 && shrubGate('ultra').massCapPerTile === 200,
  '緑マス上限は中90・最高200/タイル')
const counts = (['low', 'mid', 'high', 'ultra'] as const).map(
  (lv) => filterShrubsByGate(placements, shrubGate(lv)).length,
)
console.log(`ゲート後の配置数: 低${counts[0]} 中${counts[1]} 高${counts[2]} 最高${counts[3]}（間引き前${placements.length}）`)
check(counts[0] === 0 && counts[1] > 0 && counts[1] < counts[3], '密度は画質順に増える')

// 1タイルに緑マスを密集させても上限以内で、G10 分を押し出さない
const denseStrips: ShrubStripInput[] = []
for (let i = 0; i < 12; i++) {
  denseStrips.push({
    x: 100, y: 0, z: 10 + i * 14, dirX: 1, dirZ: 0, length: 180, width: 3,
    clear: 1.8, outX: 0, outZ: 1, context: 'riverside', seed: 1000 + i,
  })
}
const denseMass = planShrubs([], denseStrips)
const g10Strip: ShrubStripInput = {
  x: 100, y: 0, z: 190, dirX: 1, dirZ: 0, length: 180, width: 1.8, clear: 0.97, outX: 0, outZ: 1,
}
const denseAll = [...denseMass, ...planShrubs([], [g10Strip])]
for (const lv of ['mid', 'high', 'ultra'] as const) {
  const kept = filterShrubsByGate(denseAll, shrubGate(lv))
  const massKept = kept.filter((p) => p.context !== 'planting').length
  const baseKept = kept.filter((p) => p.context === 'planting').length
  console.log(`  密集タイル ${lv}: 緑マス ${massKept}/${shrubGate(lv).massCapPerTile} G10分 ${baseKept}`)
  check(massKept <= shrubGate(lv).massCapPerTile, `${lv} は緑マス上限以内`)
  check(baseKept > 0, `${lv} でも G10 分（土の帯等）が残る`)
}

// ---------- ジオメトリと描画 ----------
const geos = buildShrubGeometries()
const grassTris = geos.grass.attributes.position.count / 3
console.log(`  grass: ${grassTris}三角形`)
check(grassTris > 0 && grassTris <= 200, 'grass は200三角形以下')
check(!!geos.grass.attributes.color, 'grass に頂点色がある')
for (const geo of Object.values(geos)) geo.dispose()

const shrubs = new Shrubs({ quality: 'ultra', bloom: 0, dayOfYear: 200 })
shrubs.setInputs([], strips)
for (let i = 0; i < 8; i++) shrubs.update(200, 0, 1400)
let st = shrubs.stats()
console.log(`描画(最高・高架下付近): 配置${st.placements} タイル${st.tilesBuilt} インスタンス${st.instances} 描画命令${st.drawCalls}`)
check(st.instances > 20, '近傍タイルが構築されて緑マスが出る')
check(st.drawCalls <= st.tilesBuilt * 6, '描画命令はタイルあたり6以下')
shrubs.update(8000, 8000, 1400)
st = shrubs.stats()
check(st.tilesBuilt === 0 && st.instances === 0, '遠ざかったタイルは破棄される')
shrubs.dispose()

// ---------- Props の供給（合成ネットワーク） ----------
// 高架（y12）の下に並行する地上道路と交差する地上道路、盛土の幹線（y3）、
// 一般道の橋（y6）を置き、文脈区間が地上道路を避けて出ることを確かめる
{
  let id = 0
  const edge = (
    pts: [number, number, number][], kind: EdgeData['kind'], width: number,
    opts: Partial<EdgeData> = {},
  ): EdgeData => ({
    id: id++, from: id * 2, to: id * 2 + 1,
    pts: pts.flatMap(([x, y, z]) => [x, y, z]),
    lanes: 2, width, limit: 40, kind, link: false, oneway: false,
    bridge: false, tunnel: false, next: [], ...opts,
  })
  const edges = [
    edge([[-150, 12, 0], [150, 12, 0]], 'motorway', 11, { oneway: true, bridge: true }),
    edge([[-150, 0, 4.5], [150, 0, 4.5]], 'secondary', 7), // 高架下に並行する地上道路
    edge([[0, 0, -80], [0, 0, 80]], 'secondary', 7), // 高架下を横切る地上道路
    edge([[-100, 3, 200], [100, 3, 200]], 'primary', 14), // 盛土の幹線
    edge([[-100, 6, -200], [100, 6, -200]], 'secondary', 9, { bridge: true }), // 橋
    edge([[-100, 0, 400], [100, 0, 400]], 'residential', 6), // 生活道路（対象外）
  ]
  const net = new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
  const terrain = { sample: () => 0 }
  const props = new Props({
    net, terrain: terrain as never, shopsUrl: '', propDensity: 0.5, treeDensity: 0.7,
  })
  const mass = props.shrubStrips.filter((s) => s.context && s.context !== 'planting')
  const count = (c: string) => mass.filter((s) => s.context === c).length
  console.log(
    `Props供給: viaduct=${count('viaduct')} embankment=${count('embankment')} ` +
    `riverside=${count('riverside')} boundary=${count('boundary')} (全${mass.length}区間)`,
  )
  check(count('viaduct') > 0, '高架下の区間が出る')
  check(count('embankment') >= 2, '盛土法面の区間が両側に出る')
  check(count('riverside') >= 2, '橋下の河川敷区間が両側に出る')
  // 並行する地上道路（z=4.5±3.5）の側には高架下区間を出さない
  const viaductStrips = mass.filter((s) => s.context === 'viaduct')
  check(viaductStrips.every((s) => s.z < 0), '地上道路が並行する側の高架下には出さない')
  // 配置まで展開しても、地上道路（並行 z 1〜8 / 交差 x -3.5〜3.5、高架下付近）に食い込まない
  const placed = planShrubs([], mass)
  const intrudes = placed.filter((p) => {
    if (Math.abs(p.z) > 20) return false // 高架下付近だけ
    const r = p.lateralRadius
    const onParallel = p.z + r > 1 && p.z - r < 8
    const onCrossing = Math.abs(p.x) - r < 3.5 && Math.abs(p.z) < 12
    return onParallel || onCrossing
  })
  check(intrudes.length === 0, `高架下の配置が地上道路へ食い込まない（${placed.length}個中${intrudes.length}個）`)
  // 生活道路の脇には出ない
  check(mass.every((s) => Math.abs(s.z - 400) > 30), '生活道路は対象外')
}

// 敷地境界: setback 実測（合成 SBK1）で歩道が広い区道の奥に出る
{
  let id = 0
  const edges: EdgeData[] = []
  for (let i = 0; i < 6; i++) {
    edges.push({
      id: id++, from: id * 2, to: id * 2 + 1,
      pts: [-100, 0, i * 100, 100, 0, i * 100],
      lanes: 2, width: 9, limit: 40, kind: 'tertiary', link: false,
      oneway: false, bridge: false, tunnel: false, next: [],
    })
  }
  const net = new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
  // 全エッジ・両側とも「すき間3.9m」（avail=3.6m → 歩道3.5m・植樹帯なし）
  const total = net.edgeIdCapacity
  const n = 20
  const buf = new Uint8Array(8 + total * (2 + n * 2))
  buf.set([0x53, 0x42, 0x4b, 0x31]) // SBK1
  new DataView(buf.buffer).setUint32(4, total, true)
  let o = 8
  for (let i = 0; i < total; i++) {
    new DataView(buf.buffer).setUint16(o, n, true)
    o += 2
    buf.fill(39, o, o + n * 2)
    o += n * 2
  }
  const origFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(buf)) as typeof fetch
  try {
    await loadRoadside(net, 'synthetic-setback.bin')
  } finally {
    globalThis.fetch = origFetch
  }
  const props = new Props({
    net, terrain: { sample: () => 0 } as never, shopsUrl: '', propDensity: 0.5, treeDensity: 0.7,
  })
  const boundary = props.shrubStrips.filter((s) => s.context === 'boundary')
  console.log(`Props供給(boundary): ${boundary.length}区間`)
  check(boundary.length > 0, '歩道の広い区道の奥に敷地境界区間が出る')
  const placed = planShrubs([], boundary)
  check(
    placed.length > 0 && placed.every((p) => p.clearDist - p.lateralRadius >= SHRUB_EDGE_MARGIN - 1e-9),
    '敷地境界の配置も車道へ食い込まない',
  )
}

console.log(failures === 0 ? '\n全て合格' : `\n${failures}件不合格`)
process.exit(failures === 0 ? 0 : 1)
