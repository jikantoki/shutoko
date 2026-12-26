/**
 * MOB 全削除＋再出現（管理画面）の合成ネットワークでの検証。
 * 実データなしで、実体＋密度の両方が消えて台数設定どおり再出現すること、
 * 番号が振り直されること、自転車も対象なこと、プレイヤーと重なって
 * 湧かないことを確認する。
 *
 * 使い方: node tools/test-mob-reset.ts
 */
import { RoadNetwork, TrafficSim, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 500m の直線エッジを100本つないだ環状路（全長50km、2車線、制限40km/h）
const N = 100
const edges: EdgeData[] = []
for (let i = 0; i < N; i++) {
  edges.push({
    id: i,
    from: i,
    to: (i + 1) % N,
    pts: [i * 500, 0, 0, (i + 1) * 500, 0, 0],
    lanes: 2,
    width: 7,
    limit: 40,
    kind: 'primary',
    link: false,
    oneway: true,
    bridge: false,
    tunnel: false,
    next: [(i + 1) % N],
  })
}
const data = { edges, points: [] } as unknown as NetworkData
const net = new RoadNetwork(data)

// 見た目5000台、実体上限300台（大半は密度）。基準点は x=250 付近の1人
const sim = new TrafficSim(net, { count: 5000, mode: 'ground', idBase: 1_000_000, entityCap: 300 })
sim.setFocus([{ x: 250, z: 0 }])
sim.setGhosts([{ edge: 0, lanePos: 0, s: 250, v: 0 }])
for (let i = 0; i < 100; i++) sim.step(0.1)
const idsBefore = new Set(sim.vehicles.filter((v) => v.active).map((v) => v.id))
console.log(
  `削除前: 実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 見た目 ${sim.activeCount} 目標 ${sim.targetCount}`,
)
assert(sim.densityCount > 4000, '削除前は遠方の大半が密度で持たれている')

const r = sim.resetAll()
console.log(
  `全削除: 削除 実体${r.removedEntities}・密度${r.removedDensity} / 再出現 実体${r.spawnedEntities}・密度${r.density}` +
    ` / 現在 実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 見た目 ${sim.activeCount} 目標 ${sim.targetCount}`,
)
assert(r.removedEntities > 0 && r.removedDensity > 4000, '実体と密度の両方が削除対象になった')
assert(sim.targetCount === 5000, '台数設定は変わらない')
assert(Math.abs(sim.activeCount - 5000) < 30, '再出現後も見た目台数が目標とほぼ一致する')
assert(sim.entityActiveCount > 0, '実体が新規に出現している')
const idsAfter = sim.vehicles.filter((v) => v.active).map((v) => v.id)
assert(idsAfter.every((id) => !idsBefore.has(id)), '番号が振り直され、観測中の車と重ならない')
assert(idsAfter.every((id) => id >= 1_000_000 && id < 2_000_000), '番号が区分の範囲内に収まる')
const overlapping = sim.vehicles.filter(
  (v) => v.active && v.edge === 0 && v.lane === 0 && Math.abs(v.s - 250) < 12,
)
assert(overlapping.length === 0, 'プレイヤーと重なる位置に湧いていない')

// 再出現後も通常どおり進み、台数が保たれる
sim.setGhosts([{ edge: 0, lanePos: 0, s: 250, v: 0 }])
for (let i = 0; i < 100; i++) sim.step(0.1)
console.log(
  `10秒後: 実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 見た目 ${sim.activeCount}`,
)
assert(Math.abs(sim.activeCount - 5000) < 30, '再出現後も台数が保存される')
assert(sim.entityActiveCount <= 300, '実体が上限を超えない')

// もう一度全削除しても番号が前回と重ならない
const idsSecond = new Set(sim.vehicles.filter((v) => v.active).map((v) => v.id))
sim.resetAll()
const idsThird = sim.vehicles.filter((v) => v.active).map((v) => v.id)
assert(idsThird.every((id) => !idsSecond.has(id)), '2回目の全削除でも番号が前回と重ならない')

// 自転車（2026-12-26から密度化する区分）も全削除＋再出現の対象
const bicycle = new TrafficSim(net, { count: 500, mode: 'bicycle', idBase: 2_000_000 })
bicycle.setFocus([{ x: 250, z: 0 }])
for (let i = 0; i < 50; i++) bicycle.step(0.1)
const bikeIdsBefore = new Set(bicycle.vehicles.filter((v) => v.active).map((v) => v.id))
const br = bicycle.resetAll()
console.log(`自転車: 削除 ${br.removedEntities} / 再出現 ${br.spawnedEntities} / 現在 ${bicycle.entityActiveCount}`)
assert(br.removedEntities > 0 && br.spawnedEntities > 0, '自転車も全削除して再出現する')
assert(bicycle.targetCount === 500, '自転車の台数設定は変わらない')
assert(
  bicycle.vehicles.filter((v) => v.active).every((v) => !bikeIdsBefore.has(v.id) && v.id >= 2_000_000),
  '自転車の番号も振り直され、区分の範囲内に収まる',
)
for (let i = 0; i < 50; i++) bicycle.step(0.1)
assert(bicycle.entityActiveCount > 0, '自転車が再出現後も走り続ける')

// 台数0でも壊れない
const empty = new TrafficSim(net, { count: 0, mode: 'ground', idBase: 1_000_000, entityCap: 300 })
const er = empty.resetAll()
assert(er.removedEntities === 0 && er.spawnedEntities === 0 && empty.activeCount === 0, '台数0でも全削除できる')

console.log('全て合格')
