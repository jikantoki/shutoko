/**
 * 生垣・フェンス・門（G8、2026-12-26）の検証。
 * 使い方: node tools/test-barriers-g8.ts
 *
 * 合成の barrier レコード（extract_extras.py の extras 形式）で、種類対応、
 * 区間分割の件数、画質ゲート（中以上だけ・密度・表示距離）、タイル上限、
 * 決定的配置、データ不在フォールバック、線分上配置（車道へ広げない）を
 * 数値で確かめる。描画タイルの構築は Barriers の内部経路がデータ取得を
 * 前提とするため、ここではジオメトリの三角形数だけを確かめる。
 */
import {
  barrierGate,
  barrierGateForDensity,
  barrierKindOf,
  filterBarriersByGate,
  planBarriers,
  BARRIER_TILE,
  type BarrierItem,
} from '../apps/client/src/game/world/barrierPlan.ts'
import { buildBarrierGeometries } from '../apps/client/src/game/world/Barriers.ts'

let failures = 0
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`OK: ${msg}`)
  else {
    failures++
    console.log(`NG: ${msg}`)
  }
}

// ---------- 合成データ ----------
const items: BarrierItem[] = [
  // 生垣: 20m の直線 → 4m 区間 ×5
  { id: 1, t: 'w', k: 'hedge', x: 10, z: 0, pts: [0, 0, 20, 0] },
  // フェンス（金網）: L字 12m+9m → 3m 区間 ×(4+3)=7
  { id: 2, t: 'w', k: 'fence', x: 106, z: 4, pts: [100, 0, 112, 0, 112, 9] },
  // 板塀: 高さ指定つき 6m → 2区間
  { id: 3, t: 'w', k: 'fence', x: 203, z: 0, pts: [200, 0, 206, 0], tags: { fence_type: 'wood', height: '1.8' } },
  // 金属板フェンス
  { id: 4, t: 'w', k: 'fence', x: 303, z: 0, pts: [300, 0, 306, 0], tags: { material: 'steel' } },
  // 線の門: 4m → 1区間
  { id: 5, t: 'w', k: 'gate', x: 402, z: 0, pts: [400, 0, 404, 0] },
  // 点の門（direction あり）: 北向き → 扉は東西方向
  { id: 6, t: 'n', k: 'gate', x: 500, z: 0, tags: { direction: '0', width: '5' } },
  // 点の門（向き不明）: gateDirFor が無ければ置かない
  { id: 7, t: 'n', k: 'gate', x: 600, z: 0 },
  // 点だけの生垣・フェンス: 線が無いので置かない
  { id: 8, t: 'n', k: 'hedge', x: 700, z: 0 },
  { id: 9, t: 'n', k: 'fence', x: 800, z: 0 },
  // 対象外の barrier 種
  { id: 10, t: 'w', k: 'wall', x: 905, z: 0, pts: [900, 0, 910, 0] },
  { id: 11, t: 'w', k: 'guard_rail', x: 1005, z: 0, pts: [1000, 0, 1010, 0] },
  { id: 12, t: 'n', k: 'bollard', x: 1100, z: 0 },
  { id: 13, t: 'w', k: 'retaining_wall', x: 1205, z: 0, pts: [1200, 0, 1210, 0] },
  // relation 形式（lines）
  { id: 14, t: 'r', k: 'hedge', x: 1304, z: 0, lines: [[1300, 0, 1308, 0]] },
  // 壊れたレコード
  { id: 15, t: 'w', k: 'hedge', x: 1400, z: 0, pts: [1400, 0, Number.NaN, 0] },
  { k: 'hedge' },
]

const segs = planBarriers({ items })
const byKind = { hedge: 0, fence: 0, gate: 0, bollard: 0 }
for (const s of segs) byKind[s.kind]++
check(byKind.hedge === 7, `生垣区間 7（20m→5 + relation 8m→2）実測=${byKind.hedge}`)
check(byKind.fence === 11, `フェンス区間 11（7+2+2）実測=${byKind.fence}`)
check(byKind.gate === 2, `門 2（線1 + direction点1、向き不明は除外）実測=${byKind.gate}`)
check(byKind.bollard === 1, `bollard 1（K8で対象化）実測=${byKind.bollard}`)
check(segs.length === 21, `合計21件 実測=${segs.length}`)

// 種類対応
check(barrierKindOf('hedge') === 'hedge' && barrierKindOf('fence') === 'fence' && barrierKindOf('gate') === 'gate' && barrierKindOf('bollard') === 'bollard', '種類対応 hedge/fence/gate/bollard（K8）')
check(['wall', 'guard_rail', 'retaining_wall', 'kerb', undefined, 3].every((k) => barrierKindOf(k) === null), '対象外は null')

// variant と高さ
const wood = segs.filter((s) => s.srcId === 3)
check(wood.length === 2 && wood.every((s) => s.variant === 'wood' && s.height === 1.8), '板塀 variant=wood・高さ1.8')
check(segs.filter((s) => s.srcId === 4).every((s) => s.variant === 'metal'), '鋼材フェンス variant=metal')
check(segs.filter((s) => s.srcId === 2).every((s) => s.variant === 'mesh' && s.height === 1.4), '既定フェンス variant=mesh・高さ1.4')
check(segs.filter((s) => s.srcId === 1).every((s) => s.height === 1.1 && s.len === 4), '生垣 既定高さ1.1・区間4m')

// 点の門の向き・幅
const pointGate = segs.find((s) => s.srcId === 6)!
check(Math.abs(Math.abs(pointGate.dx) - 1) < 1e-9 && Math.abs(pointGate.dz) < 1e-9 && pointGate.len === 5,
  `direction=0 の門は東西方向・幅5 実測 dx=${pointGate.dx.toFixed(2)} len=${pointGate.len}`)

// gateDirFor で向き不明の門も置ける
const withDir = planBarriers({ items }, { gateDirFor: () => ({ dx: 0, dz: 1 }) })
check(withDir.filter((s) => s.kind === 'gate').length === 3, 'gateDirFor ありで点の門が3つ')
const noDir = planBarriers({ items }, { gateDirFor: () => null })
check(noDir.filter((s) => s.kind === 'gate').length === 2, 'gateDirFor=null では向き不明の門を置かない')

// 線分上配置: 区間中心は元線分上にあり、区間端も線分上（横へ広げない）
const hedgeSegs = segs.filter((s) => s.srcId === 1)
check(hedgeSegs.every((s) => s.z === 0 && s.x - s.len / 2 >= 0 && s.x + s.len / 2 <= 20),
  '生垣区間は元線分上に収まる')

// ---------- 不在フォールバック ----------
for (const raw of [undefined, null, {}, { items: [] }, { items: 'x' }, 42, 'x', [null, 1, {}]]) {
  check(planBarriers(raw).length === 0, `不在/壊れた入力 → 0件 (${JSON.stringify(raw)?.slice(0, 24)})`)
}
check(planBarriers(items).length === segs.length, 'items 配列を直接渡しても同じ')

// ---------- 画質ゲート ----------
check(!barrierGate('low').enabled && !barrierGate('mid', true).enabled, '低画質/lite は無効')
check(barrierGate('mid').enabled && barrierGate('mid').viewDist === 260, '中画質 有効・表示260m')
check(barrierGate('high').viewDist === 340 && barrierGate('ultra').viewDist === 420, '高340m/最高420m')
check(barrierGateForDensity(0.1).enabled === false && barrierGateForDensity(0.4).viewDist === 260
  && barrierGateForDensity(0.7).viewDist === 340 && barrierGateForDensity(1).viewDist === 420,
  'treeDensity からのゲート境界')
check(filterBarriersByGate(segs, barrierGate('low')).length === 0, '低画質では0件')
const ultra = filterBarriersByGate(segs, barrierGate('ultra'))
check(ultra.length === segs.length, `最高画質では全件 (${ultra.length}/${segs.length})`)
const mid = filterBarriersByGate(segs, barrierGate('mid'))
check(mid.length <= segs.length && mid.every((s) => s.kind === 'gate' || s.kind === 'bollard' || s.threshold <= 0.7), `中画質は密度0.7で間引き（門・bollard除く） (${mid.length}件)`)

// ---------- タイル上限 ----------
const dense: BarrierItem[] = []
for (let i = 0; i < 60; i++) {
  // 1タイル（250m）内に 60本 × 30m フェンス = 600区間
  dense.push({ id: 1000 + i, t: 'w', k: 'fence', x: 15, z: i * 3, pts: [0, i * 3, 30, i * 3] })
}
const denseSegs = planBarriers({ items: dense })
check(denseSegs.length === 600, `密集合成 600区間 実測=${denseSegs.length}`)
for (const level of ['mid', 'high', 'ultra'] as const) {
  const gate = barrierGate(level)
  const kept = filterBarriersByGate(denseSegs, gate)
  check(kept.length === gate.capPerTile, `${level} 上限 ${gate.capPerTile}件/タイル 実測=${kept.length}`)
}
// 上限選別は決定的（入力順を変えても同じ集合）
const shuffled = [...denseSegs].reverse()
const a = filterBarriersByGate(denseSegs, barrierGate('mid')).map((s) => `${s.x},${s.z}`).sort()
const b = filterBarriersByGate(shuffled, barrierGate('mid')).map((s) => `${s.x},${s.z}`).sort()
check(JSON.stringify(a) === JSON.stringify(b), '上限選別は入力順に依らず決定的')
check(BARRIER_TILE === 250, '内部タイル250m')

// 門は上限選別で優先される
const mixed: BarrierItem[] = [...dense]
for (let i = 0; i < 10; i++) {
  mixed.push({ id: 2000 + i, t: 'n', k: 'gate', x: 40 + i * 5, z: 200, tags: { direction: '90' } })
}
const mixedKept = filterBarriersByGate(planBarriers({ items: mixed }), barrierGate('mid'))
check(mixedKept.filter((s) => s.kind === 'gate').length === 10, '門は上限内でも優先して残る')

// ---------- ジオメトリ ----------
const geos = buildBarrierGeometries()
const tris = (g: typeof geos.hedge): number => (g.index ? g.index.count : g.attributes.position.count) / 3
const totalTris = Object.values(geos).reduce((n, g) => n + tris(g), 0)
check(tris(geos.hedge) <= 72, `生垣ジオメトリ ${tris(geos.hedge)}三角形（上限72）`)
check(tris(geos.meshPanel) === 2, '金網パネル 2三角形')
console.log(`INFO: 単位ジオメトリ合計 ${totalTris}三角形 / 中画質上限 ${barrierGate('mid').capPerTile}区間・タイル`)
for (const g of Object.values(geos)) g.dispose()

if (failures > 0) {
  console.log(`NG ${failures}件`)
  process.exit(1)
}
console.log('ALL OK')
