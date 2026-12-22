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
  DensityField,
  DENSITY_CELL_CAP_RATIO,
  DENSITY_DEADLOCK_DELAY_SEC,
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

// --- 銀座・霞が関型デッドロック（環状ジャム）の検証 ---
// 短いエッジ（160m＝2セル、各セル80m・2車線・jam20台・上限17台）が環状に並ぶ
// 格子と、その外側の広い幹線（漏れ口から分散して戻す先）を作る
function ringPlusCity(): { field: DensityField; ringEdges: number } {
  const ringEdges = 6
  const cityEdges = 200
  const es: EdgeData[] = []
  for (let i = 0; i < ringEdges; i++) {
    es.push({
      id: i,
      from: i,
      to: (i + 1) % ringEdges,
      pts: [i * 160, 0, 0, (i + 1) * 160, 0, 0],
      lanes: 2,
      width: 7,
      limit: 40,
      kind: 'primary',
      link: false,
      oneway: true,
      bridge: false,
      tunnel: false,
      next: [(i + 1) % ringEdges],
    })
  }
  for (let i = 0; i < cityEdges; i++) {
    const id = ringEdges + i
    es.push({
      id,
      from: 1000 + i,
      to: 1000 + ((i + 1) % cityEdges),
      pts: [100000 + i * 500, 0, 10000, 100000 + (i + 1) * 500, 0, 10000],
      lanes: 2,
      width: 7,
      limit: 40,
      kind: 'primary',
      link: false,
      oneway: true,
      bridge: false,
      tunnel: false,
      next: [ringEdges + ((i + 1) % cityEdges)],
    })
  }
  const ringNet = new RoadNetwork({ edges: es, points: [] } as unknown as NetworkData)
  return { field: new DensityField(ringNet, ringNet.allEdges, 'ground'), ringEdges }
}
// TrafficSim と同じ呼び方（10分割で毎tick少しずつ、各セルは1秒に1回進む）
function stepSeconds(field: DensityField, seconds: number, startTick: number): number {
  for (let tick = 0; tick < seconds * 10; tick++) {
    const t = startTick + tick
    field.step(1, t / 10, t % 10, 10)
  }
  return startTick + seconds * 10
}
function ringStats(field: DensityField, ringEdges: number): { count: number; city: number; maxRatio: number } {
  let count = 0
  let maxRatio = 0
  field.forEachCell((c) => {
    if (c.edge < ringEdges) {
      count += c.count
      maxRatio = Math.max(maxRatio, c.jamRatio)
    }
  })
  // 幹線側は1セルあたり表示しきい値（0.05台）未満に薄く分散するので合計から逆算する
  return { count, city: field.total - count, maxRatio }
}
function fillRing(field: DensityField, ringEdges: number, perCell: number): void {
  for (let e = 0; e < ringEdges; e++) {
    for (const s of [40, 120]) {
      for (let i = 0; i < perCell; i++) {
        if (!field.addVehicle(e, s)) throw new Error(`NG: 環へ ${perCell}台/セル入らない（edge ${e} s ${s}）`)
      }
    }
  }
}

// addVehicle の容量チェック: 上限（jam20×85%＝17台）を超える戻しは false で、台数は増えない
{
  const { field, ringEdges } = ringPlusCity()
  fillRing(field, ringEdges, 17)
  const before = field.total
  assert(!field.addVehicle(0, 40), '上限に達したセルへの addVehicle は false（実体のまま残る）')
  assert(field.total === before, 'addVehicle が false のとき台数は増えない')
  const st = ringStats(field, ringEdges)
  assert(Math.abs(st.maxRatio - DENSITY_CELL_CAP_RATIO) < 1e-6, `セル上限は jam の85%（比 ${st.maxRatio.toFixed(3)}）`)
}

// 環状ジャム: 全セル上限張り付きでは流出ゼロだが、漏れ口で解けて全体へ分散する
{
  const { field, ringEdges } = ringPlusCity()
  fillRing(field, ringEdges, 17)
  const initial = field.total + field.pendingRecycle
  let tick = stepSeconds(field, 60, 0)
  let st = ringStats(field, ringEdges)
  console.log(
    `環状ジャム60秒後: 環 ${st.count.toFixed(1)}台 最大比 ${st.maxRatio.toFixed(3)} 張り付き ${field.maxJamStuckSec.toFixed(0)}秒 漏れセル ${field.deadlockLeakingCells}`,
  )
  assert(Math.abs(st.count - initial) < 0.01, '上限張り付きの環は流出ゼロで固定される（60秒では漏れない）')
  assert(field.deadlockLeakingCells === 0, '発火遅延（120秒）未満では漏れ口は開かない')
  assert(field.maxJamStuckSec > 50 && field.maxJamStuckSec <= 61, '張り付き継続時間が診断情報に出る')
  tick = stepSeconds(field, DENSITY_DEADLOCK_DELAY_SEC, tick)
  console.log(`環状ジャム180秒後: 漏れセル ${field.deadlockLeakingCells} 環 ${ringStats(field, ringEdges).count.toFixed(1)}台`)
  assert(field.deadlockLeakingCells > 0, '長時間張り付きで漏れ口が開く')
  tick = stepSeconds(field, 420, tick)
  st = ringStats(field, ringEdges)
  let maxOutflow = 0
  field.forEachCell((c) => {
    if (c.edge < ringEdges) maxOutflow = Math.max(maxOutflow, c.outflowPerSec)
  })
  console.log(
    `環状ジャム600秒後: 環 ${st.count.toFixed(1)}台 最大比 ${st.maxRatio.toFixed(3)} 幹線側 ${st.city.toFixed(1)}台 最大流出 ${maxOutflow.toFixed(3)}台/秒 合計 ${(field.total + field.pendingRecycle).toFixed(1)}`,
  )
  assert(st.maxRatio < 0.76, '環状ジャムが上限張り付きから解ける')
  assert(st.maxRatio > 0.65, '解けた後も渋滞表示が残る（薄くしすぎない）')
  assert(maxOutflow > 0.1, '解けた後は環の中の流れが戻る')
  assert(st.city > 20, '漏れた分は消えず幹線全体へ分散して戻る')
  assert(Math.abs(field.total + field.pendingRecycle - initial) < 0.5, '漏れ口でも台数の合計が保存される')
  // clear() で張り付き状態も初期化される
  field.clear()
  assert(field.total === 0 && field.pendingRecycle === 0, 'clear() で台数と戻し待ちが消える')
  assert(field.maxJamStuckSec === 0 && field.deadlockLeakingCells === 0, 'clear() で張り付き状態が初期化される')
  assert(field.addVehicle(0, 40), 'clear() 後は再び密度へ戻せる')
}

// 流れている渋滞ではデッドロック漏れ口は開かない。ただしトリップ終了
// （目的地到達。平均6km）ぶんは環から抜けて幹線全体へ分散して戻る
// （永久循環させると都心格子に流れが溜まり続けるため）
{
  const { field, ringEdges } = ringPlusCity()
  fillRing(field, ringEdges, 16)
  const initial = field.total + field.pendingRecycle
  stepSeconds(field, 300, 0)
  const st = ringStats(field, ringEdges)
  console.log(
    `流れる渋滞300秒後: 環 ${st.count.toFixed(1)}台 最大比 ${st.maxRatio.toFixed(3)} 張り付き ${field.maxJamStuckSec.toFixed(0)}秒 漏れセル ${field.deadlockLeakingCells}`,
  )
  assert(st.count < initial - 5, 'トリップ終了ぶんが環から抜ける（永久循環しない）')
  assert(st.city > 5, 'トリップ終了ぶんは消えず幹線全体へ分散して戻る')
  assert(Math.abs(field.total + field.pendingRecycle - initial) < 0.5, 'トリップ終了でも台数の合計が保存される')
  assert(field.deadlockLeakingCells === 0 && field.maxJamStuckSec < 1, '流れのある渋滞では張り付き判定にならない')
}

console.log('全部OK')
