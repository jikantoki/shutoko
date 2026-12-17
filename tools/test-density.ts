/**
 * 密度モデル（遠方は密度、近傍だけ実体）の合成ネットワークでの検証。
 * 実データなしで、台数保存・出し入れ・信号の容量制限・渋滞集計への反映を確認する。
 *
 * 使い方: node tools/test-density.ts
 */
import {
  RoadNetwork,
  TrafficSim,
  CongestionTracker,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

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

// 見た目5000台、実体上限300台。基準点は x=250 付近の1人
const sim = new TrafficSim(net, { count: 5000, mode: 'ground', entityCap: 300 })
sim.setFocus([{ x: 250, z: 0 }])
for (let i = 0; i < 100; i++) sim.step(0.1)
console.log(
  `実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 見た目 ${sim.activeCount} 目標 ${sim.targetCount}`,
)
assert(sim.entityActiveCount <= 300, '実体が上限を超えない')
assert(sim.densityCount > 4000, '遠方の大半が密度で持たれている')
assert(Math.abs(sim.activeCount - 5000) < 30, '見た目台数が目標とほぼ一致する（台数保存）')
const nearEntities = sim.vehicles.filter(
  (v) => v.active && Math.abs(net.allEdges[v.edge].cx - 250) < 1800,
).length
assert(nearEntities > 50, `近傍に実体がいる（${nearEntities}台）`)
const farEntities = sim.vehicles.filter(
  (v) => v.active && Math.abs(net.allEdges[v.edge].cx - 250) > 3000,
).length
assert(farEntities === 0, `遠方に実体が残っていない（${farEntities}台）`)

// 基準点を25km先へ跳ばすと、跳んだ先の密度が実体化し、元の近傍は密度へ戻る
sim.setFocus([{ x: 25250, z: 0 }])
for (let i = 0; i < 50; i++) sim.step(0.1)
const near2 = sim.vehicles.filter(
  (v) => v.active && Math.abs(net.allEdges[v.edge].cx - 25250) < 1800,
).length
console.log(`ジャンプ後: 実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 近傍実体 ${near2}`)
assert(near2 > 50, 'ジャンプ先でも近傍が実体化する')
assert(Math.abs(sim.activeCount - 5000) < 30, 'ジャンプ後も台数が保存される')

// 台数を減らすと密度から減る
sim.setCount(1000)
for (let i = 0; i < 30; i++) sim.step(0.1)
console.log(`減台後: 実体 ${sim.entityActiveCount} 密度 ${sim.densityCount.toFixed(1)} 見た目 ${sim.activeCount}`)
assert(Math.abs(sim.activeCount - 1000) < 30, '減台後も見た目台数が目標とほぼ一致する')

// 渋滞集計に密度分が入る（密度を上げて集計する。基本図の校正後は
// 5000台＝密度約47台/km/車線では速度比約0.62で黄色のしきい値に届かないため）
sim.setCount(8000)
for (let i = 0; i < 100; i++) sim.step(0.1)
const congestion = new CongestionTracker(net)
for (let i = 0; i < 20; i++) congestion.sample([sim], 2)
const segs = congestion.segments()
console.log(`渋滞区間 ${segs.length}（密度 ${sim.densityCount.toFixed(0)}台ぶんを含む）`)
assert(segs.length > 0, '密度分の渋滞が地図表示の集計に出る')

// 信号の容量制限: 終点信号が赤のエッジでは密度が溜まる
const sigEdges: EdgeData[] = edges.map((e) => ({ ...e, pts: [...e.pts], next: [...e.next] }))
const sigNet = new RoadNetwork({ edges: sigEdges, points: [] } as unknown as NetworkData)
// エッジ50の終点に信号（向き0が青の周期。時刻で色が変わるため、赤の間に溜まるかを見る）
sigNet.allEdges[50].signal = 0
const sigSim = new TrafficSim(sigNet, { count: 3000, mode: 'ground', entityCap: 100 })
sigSim.setFocus([{ x: 250, z: 0 }])
let maxUpstream = 0
for (let i = 0; i < 1200; i++) {
  sigSim.step(0.1)
  if (i % 10 === 0) {
    let upstream = 0
    sigSim.forEachDensityCell((c) => {
      if (c.edge >= 47 && c.edge <= 50) upstream += c.count
    })
    maxUpstream = Math.max(maxUpstream, upstream)
  }
}
console.log(`信号上流（エッジ47〜50）の密度 最大 ${maxUpstream.toFixed(1)}台`)
assert(maxUpstream > 60, '赤信号で密度が上流に溜まる（容量制限が効いている）')
assert(Math.abs(sigSim.activeCount - 3000) < 30, '信号ありでも台数が保存される')

console.log('全部OK')
