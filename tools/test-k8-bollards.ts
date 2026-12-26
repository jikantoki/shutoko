/**
 * bollard＋車輪止め（K8、2026-12-26）の検証。
 * 使い方: node tools/test-k8-bollards.ts
 *
 * 合成データで、bollard の点配置（node/way頂点/relation構成点・重複除去・
 * 高さ/色）、画質ゲート（中以上・別上限・近距離）、タイル化パイプラインが
 * bollard を落とさないこと、車輪止めの枠への整列（奥側判定・左右位置・
 * 向き）・上限・表示ゲートを数値で確かめる。実データでの件数・見え方・
 * 実機 fps は未確認（bollard は tile_points.py 再実行後にだけ出る）。
 */
import { readFileSync } from 'node:fs'
import {
  barrierGate,
  barrierKindOf,
  filterBarriersByGate,
  planBarriers,
  type BarrierItem,
} from '../apps/client/src/game/world/barrierPlan.ts'
import { buildBarrierGeometries } from '../apps/client/src/game/world/Barriers.ts'
import {
  capWheelStops,
  planParkingBays,
  planWheelStops,
  wheelStopsVisible,
  BAY_DEPTH,
  BAY_WIDTH,
  WHEEL_STOP_CAP_PER_TILE,
  WHEEL_STOP_INSET,
  WHEEL_STOP_OFFSET,
} from '../apps/client/src/game/world/parkingBays.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps

// ---------- bollard 配置 ----------
const items: BarrierItem[] = [
  { id: 1, t: 'n', k: 'bollard', x: 10, z: 20 }, // node 1個
  { id: 2, t: 'n', k: 'bollard', x: 30, z: 20, tags: { colour: 'white', height: '0.9' } },
  { id: 3, t: 'n', k: 'bollard', x: 50, z: 20, tags: { colour: '#123456', height: '3' } }, // 高さは丸める
  // way の列: 頂点3個がそのまま車止め（補間しない）
  { id: 4, t: 'w', k: 'bollard', x: 105, z: 0, pts: [100, 0, 105, 0, 110, 0] },
  // relation の構成点
  { id: 5, t: 'r', k: 'bollard', x: 205, z: 0, stops: [200, 0, 210, 0] },
  // 近接重複（同じ位置の再掲）は1個に
  { id: 6, t: 'n', k: 'bollard', x: 10, z: 20 },
  // 対象外・壊れたレコード
  { id: 7, t: 'n', k: 'kerb', x: 300, z: 0 },
  { id: 8, t: 'n', k: 'bollard' },
  { id: 9, t: 'n', k: 'bollard', x: Number.NaN, z: 0 },
]
const segs = planBarriers({ items })
check(segs.length === 8 && segs.every((s) => s.kind === 'bollard'),
  `bollard 8個（node3+way頂点3+relation点2、重複・対象外・壊れた分は除外）実測=${segs.length}`)
check(barrierKindOf('bollard') === 'bollard' && barrierKindOf('kerb') === null, '種類対応 bollard')
const byId = (id: number) => segs.filter((s) => s.srcId === id)
check(byId(1)[0].height === 0.75 && byId(1)[0].x === 10 && byId(1)[0].z === 20, '既定高さ0.75・実位置')
check(byId(2)[0].height === 0.9 && byId(2)[0].tint === 0xe8e8e4, 'height/colour タグ反映')
check(byId(3)[0].height === 1.1 && byId(3)[0].tint === 0x123456, '高さ上限1.1へ丸め・hex色')
check(byId(4).map((s) => s.x).join(',') === '100,105,110', 'way は頂点だけ（補間なし）')
check(segs.every((s) => s.tint !== undefined), '全 bollard に本体色')

// 不在フォールバック（旧タイル＝bollard 無しでも他は従来どおり）
const oldTile = planBarriers({ items: [{ id: 1, t: 'w', k: 'hedge', x: 10, z: 0, pts: [0, 0, 20, 0] }] })
check(oldTile.length === 5 && oldTile.every((s) => s.kind === 'hedge'), '旧タイル（bollard無し）でも生垣は従来どおり')
check(planBarriers(null).length === 0 && planBarriers({ items: [] }).length === 0, '不在データは0件')

// ---------- bollard ゲート（中以上・別上限・近距離） ----------
check(!barrierGate('low').enabled && barrierGate('low').bollardCapPerTile === 0, '低画質では bollard も無効')
check(barrierGate('mid').bollardCapPerTile === 60 && barrierGate('mid').bollardViewDist === 150, '中: 上限60/250mタイル・150m')
check(barrierGate('high').bollardCapPerTile === 90 && barrierGate('high').bollardViewDist === 190, '高: 上限90・190m')
check(barrierGate('ultra').bollardCapPerTile === 120 && barrierGate('ultra').bollardViewDist === 230, '最高: 上限120・230m')
check(barrierGate('mid', true).bollardCapPerTile === 0, 'lite では無効')

// 密集タイル: フェンス600区間＋bollard 200個 → 上限は別々に効く
const dense: BarrierItem[] = []
for (let i = 0; i < 60; i++) {
  dense.push({ id: 1000 + i, t: 'w', k: 'fence', x: 15, z: i * 3, pts: [0, i * 3, 30, i * 3] })
}
for (let i = 0; i < 200; i++) {
  dense.push({ id: 2000 + i, t: 'n', k: 'bollard', x: 50 + (i % 20) * 2, z: Math.floor(i / 20) * 2 })
}
const denseSegs = planBarriers({ items: dense })
for (const level of ['mid', 'high', 'ultra'] as const) {
  const gate = barrierGate(level)
  const kept = filterBarriersByGate(denseSegs, gate)
  const fences = kept.filter((s) => s.kind === 'fence').length
  const bollards = kept.filter((s) => s.kind === 'bollard').length
  check(fences === gate.capPerTile && bollards === gate.bollardCapPerTile,
    `${level}: フェンス上限${gate.capPerTile}・bollard別上限${gate.bollardCapPerTile} 実測=${fences}/${bollards}`)
}
check(filterBarriersByGate(denseSegs, barrierGate('low')).length === 0, '低画質では全て0件')
// bollard は密度間引きされない（実在の点のため。中画質でも上限内は全件）
const fewBollards = planBarriers({
  items: Array.from({ length: 30 }, (_, i) => ({ id: 3000 + i, t: 'n', k: 'bollard', x: i * 3, z: 500 })),
})
check(filterBarriersByGate(fewBollards, barrierGate('mid')).length === 30, '中画質でも bollard は密度間引きなし')

// ジオメトリ（本体＋反射帯）
const geos = buildBarrierGeometries()
const tris = (g: typeof geos.bollard): number => (g.index ? g.index.count : g.attributes.position.count) / 3
check(tris(geos.bollard) <= 60 && tris(geos.bollardBand) <= 60,
  `bollard ジオメトリ 本体${tris(geos.bollard)}・帯${tris(geos.bollardBand)}三角形`)
for (const g of Object.values(geos)) g.dispose()

// ---------- タイル化パイプライン（bollard を落とさない） ----------
const tilePy = readFileSync(new URL('./osm/tile_points.py', import.meta.url), 'utf-8')
check(/BARRIER_KINDS = \{[^}]*'bollard'/.test(tilePy), 'tile_points.py が bollard をタイルに残す')
const extractPy = readFileSync(new URL('./osm/extract_extras.py', import.meta.url), 'utf-8')
check(extractPy.includes('"bollard"') && /barrier.*bollard/.test(extractPy),
  'extract_extras.py が bollard を抽出する')

// ---------- 車輪止め: 枠と整列 ----------
// 25×10m の矩形（最長辺は下辺25m、内向きは +z）
const ring: Array<[number, number]> = [[0, 0], [25, 0], [25, 10], [0, 10]]
const bays = planParkingBays(ring, 12.5, 5)
check(bays.length === 9, `25m辺に枠9個（2.5m幅×9=22.5m）実測=${bays.length}`)
check(bays.every((b) => b.width === BAY_WIDTH && b.depth === BAY_DEPTH), '枠は白線と同じ2.5×5m')
check(bays.every((b) => near(Math.abs(b.dx), 1) && near(b.dz, 0) && near(b.nz, 1)), '枠方向は最長辺と平行・内向き+z')

// 道路が下辺側（入口側の辺）→ 止めは反対端寄り（奥行き4.35m）
const stopsFar = planWheelStops(bays, { x: 0, z: -1 })
check(stopsFar.length === bays.length * 2, `車輪止めは枠ごとに2個 (${stopsFar.length}個)`)
check(stopsFar.every((s) => near(s.z, BAY_DEPTH - WHEEL_STOP_INSET)), '入口側の辺なら止めは奥（z=4.35）')
// 道路が上辺側（基準辺が奥の辺）→ 止めは辺寄り（奥行き0.65m）
const stopsNear = planWheelStops(bays, { x: 0, z: 1 })
check(stopsNear.every((s) => near(s.z, WHEEL_STOP_INSET)), '奥の辺なら止めは辺寄り（z=0.65）')
// 左右位置: 枠中心±0.72m、長辺は辺方向と平行
const firstBay = bays[0]
const firstPair = stopsFar.slice(0, 2)
check(near(firstPair[0].x, firstBay.cx - WHEEL_STOP_OFFSET) && near(firstPair[1].x, firstBay.cx + WHEEL_STOP_OFFSET),
  '止めは枠中心±0.72m（後輪位置）')
check(stopsFar.every((s) => near(s.dx, 1) && near(s.dz, 0)), '止めの長辺は枠の辺方向と平行')
// 道路方向なしは既定（奥側）
check(planWheelStops(bays).every((s) => near(s.z, BAY_DEPTH - WHEEL_STOP_INSET)), '道路方向なしは奥側が既定')

// 点だけの駐車場の代替矩形 12×8m でも枠が収まる
const pointRing: Array<[number, number]> = [[-6, -4], [6, -4], [6, 4], [-6, 4]]
const pointBays = planParkingBays(pointRing, 0, 0)
check(pointBays.length === 4 && planWheelStops(pointBays, { x: 0, z: -1 }).length === 8,
  `12×8m代替矩形: 枠4・止め8 実測=${pointBays.length}/${planWheelStops(pointBays).length}`)

// 奥行きが足りない・小さい面には枠を作らない（面の外に出る枠は描かない）
const shallow: Array<[number, number]> = [[0, 0], [25, 0], [25, 4], [0, 4]]
check(planParkingBays(shallow, 12.5, 2).length === 0, '奥行き4mの面には枠なし')
const tiny: Array<[number, number]> = [[0, 0], [6, 0], [6, 6], [0, 6]]
check(planParkingBays(tiny, 3, 3).length === 0, '最長辺7.5m未満は枠なし')
check(planParkingBays([], 0, 0).length === 0, '空の外形は枠なし')

// 回転した駐車場でも止めは枠方向に整列する（45度）
const c = Math.SQRT1_2
const rot: Array<[number, number]> = [[0, 0], [25 * c, 25 * c], [25 * c - 10 * c, 25 * c + 10 * c], [-10 * c, 10 * c]]
const rotBays = planParkingBays(rot, (25 * c - 10 * c) / 2, (25 * c + 10 * c) / 2)
const rotStops = planWheelStops(rotBays, { x: c, z: -c })
check(rotBays.length === 9 && rotStops.length === 18, `45度回転でも枠9・止め18 実測=${rotBays.length}/${rotStops.length}`)
check(rotStops.every((s) => near(Math.abs(s.dx), c, 1e-9) && near(Math.abs(s.dz), c, 1e-9)),
  '回転した枠でも止めの向きが枠と平行')

// ---------- 車輪止め: 上限と表示ゲート ----------
const manyStops = planWheelStops(
  Array.from({ length: 600 }, (_, i) => ({
    cx: i * 3, cz: 0, dx: 1, dz: 0, nx: 0, nz: 1, width: BAY_WIDTH, depth: BAY_DEPTH,
  })),
  { x: 0, z: -1 },
)
check(manyStops.length === 1200, `合成1200個 実測=${manyStops.length}`)
const capped = capWheelStops(manyStops)
check(capped.length === WHEEL_STOP_CAP_PER_TILE, `タイル上限${WHEEL_STOP_CAP_PER_TILE}個 実測=${capped.length}`)
const cappedRev = capWheelStops([...manyStops].reverse())
const keyOf = (list: typeof capped) => list.map((s) => `${s.x},${s.z}`).sort().join('|')
check(keyOf(capped) === keyOf(cappedRev), '上限選別は入力順に依らず決定的')
check(capWheelStops(stopsFar).length === stopsFar.length, '上限内はそのまま')

check(!wheelStopsVisible(500, 50), '低画質相当（detail500m）では出ない')
check(wheelStopsVisible(900, 50) && wheelStopsVisible(1400, 200) && wheelStopsVisible(2000, 219),
  '中以上・220m以内で出る')
check(!wheelStopsVisible(900, 220) && !wheelStopsVisible(2000, 500), '220m以遠では出ない')

console.log(`INFO: bollard 中上限${barrierGate('mid').bollardCapPerTile}個・${barrierGate('mid').bollardViewDist}m / 車輪止め上限${WHEEL_STOP_CAP_PER_TILE}個・タイル`)
if (failures > 0) {
  console.log(`NG ${failures}件`)
  process.exit(1)
}
console.log('ALL OK')
