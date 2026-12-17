/**
 * 銀座・霞が関デッドロック対策（実体交通側）の合成ネットワーク検証。
 *
 * - 詰まり救済: 信号周期でリセットされず、長時間ほぼ進めない車だけを少数間引く
 * - 出口収容チェック: 出口に収まる空きがない車は停止線で待ち、交差点内に残らない
 * - 感応制御: 下流出口が詰まった向きは、待ち行列が長くても青を延長しない
 *
 * 使い方: node tools/test-deadlock.ts
 */
import {
  RoadNetwork,
  SignalPriority,
  TrafficSim,
  signalPhase,
  STUCK_RESCUE_INTERVAL_SEC,
  STUCK_RESCUE_WINDOW_SEC,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

function edge(
  id: number, from: number, to: number,
  x0: number, z0: number, x1: number, z1: number,
  kind: EdgeData['kind'], lanes = 2, oneway = true,
): EdgeData {
  return {
    id, from, to,
    pts: [x0, 0, z0, x1, 0, z1],
    lanes, width: lanes * 3.5, limit: 40, kind,
    link: false, oneway, bridge: false, tunnel: false, next: [],
  }
}

function netOf(edges: EdgeData[], points: unknown[] = []): RoadNetwork {
  return new RoadNetwork({ edges, points } as unknown as NetworkData)
}

function run(sim: TrafficSim, sec: number): void {
  for (let i = 0; i < Math.round(sec / 0.1); i++) sim.step(0.1)
}

/** 幹線500m → 生活道路500m（行き止まり）。生活道路側はスポーン対象外なので車は幹線から入る */
function approachNet(): RoadNetwork {
  return netOf([
    edge(0, 0, 1, 0, 0, 500, 0, 'primary', 2),
    edge(1, 1, 2, 500, 0, 1000, 0, 'residential', 1),
  ])
}

// ---- 出口収容チェック（信号なし）: 出口入口に止まった車がいると停止線で待つ ----
{
  const sim = new TrafficSim(approachNet(), { count: 6, mode: 'ground', seed: 3 })
  // 出口の入口から8mにプレイヤーが停止（後端は入口から約3.3mで、自車全長＋車間が収まらない）
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 8, v: 0 }])
  run(sim, 60)
  assert(sim.vehicles.every((v) => v.edge === 0), '出口が詰まっていると交差点へ入らない（信号なし）')
  assert(
    sim.vehicles.every((v) => v.s <= 496.5),
    `停止線（496m）付近で止まる（最大 ${Math.max(...sim.vehicles.map((v) => v.s)).toFixed(1)}m）`,
  )
  assert(sim.vehicles.some((v) => v.heldExit), '出口待ち（heldExit）になっている車がいる')
  assert(sim.stuckRescued === 0, '60秒の出口待ちでは救済は発火しない')
}

// ---- 出口収容チェック（一時停止）: 一時停止を済ませても出口が空くまで待つ ----
{
  const net = approachNet()
  net.allEdges[0].stopSign = true
  const sim = new TrafficSim(net, { count: 4, mode: 'ground', seed: 3 })
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 8, v: 0 }])
  run(sim, 60)
  assert(sim.vehicles.every((v) => v.edge === 0), '一時停止でも出口が詰まっていれば入らない')
  assert(
    sim.vehicles.some((v) => v.stopped && v.heldExit),
    '一時停止済みの車が出口待ちに移っている',
  )
}

// ---- 短い出口: 次エッジが空でも、その先が詰まっていれば入らない ----
{
  const net = netOf([
    edge(0, 0, 1, 0, 0, 500, 0, 'primary', 2),
    edge(1, 1, 2, 500, 0, 505, 0, 'residential', 1), // 5mのつなぎ
    edge(2, 2, 3, 505, 0, 1005, 0, 'residential', 1),
  ])
  const sim = new TrafficSim(net, { count: 6, mode: 'ground', seed: 3 })
  sim.setGhosts([{ edge: 2, lanePos: 0, s: 4, v: 0 }])
  run(sim, 60)
  assert(sim.vehicles.every((v) => v.edge === 0), '短い出口の先が詰まっている場合も入らない')
}

// ---- 出口に空きがある／先頭車が動いている場合は従来どおり入る ----
{
  const sim = new TrafficSim(approachNet(), { count: 6, mode: 'ground', seed: 3 })
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 100, v: 0 }])
  run(sim, 60)
  assert(sim.vehicles.every((v) => v.edge === 1), '出口に収まる空きがあれば入って列に並ぶ')
}
{
  const sim = new TrafficSim(approachNet(), { count: 6, mode: 'ground', seed: 3 })
  let gs = 8
  for (let i = 0; i < 600; i++) {
    gs += 0.3 // 先頭車が時速約11kmで動き続ける
    sim.setGhosts([{ edge: 1, lanePos: 0, s: gs, v: 3 }])
    sim.step(0.1)
  }
  assert(sim.vehicles.every((v) => v.edge === 1), '出口の先頭車が動いていれば追従して入る（吐けを落とさない）')
}

// ---- 遠方一括更新でも出口チェックが効く ----
{
  const sim = new TrafficSim(approachNet(), { count: 6, mode: 'ground', seed: 3 })
  sim.setFocus([]) // 全車遠方（1秒ごとの一括更新）
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 8, v: 0 }])
  run(sim, 60)
  assert(sim.lodCounts.far === 6, '全車が遠方一括更新になっている')
  assert(sim.vehicles.every((v) => v.edge === 0 && v.s <= 496.5), '遠方一括更新でも停止線を越えない')
}

// ---- 詰まり救済: 長時間ほぼ進めない列から少数だけ間引く ----
{
  const sim = new TrafficSim(approachNet(), { count: 12, mode: 'ground', seed: 42 })
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 100, v: 0 }])
  run(sim, STUCK_RESCUE_WINDOW_SEC)
  assert(sim.stuckRescued === 0, `判定窓（${STUCK_RESCUE_WINDOW_SEC}秒）未満では救済しない`)
  let firstAt = -1
  for (let i = 0; i < 600 && firstAt < 0; i++) {
    sim.step(0.1)
    if (sim.stuckRescued > 0) firstAt = sim.time
  }
  assert(firstAt > 0, `進めない列では救済が発火する（${firstAt.toFixed(0)}秒時点）`)
  run(sim, 30)
  assert(sim.stuckRescued <= 2, `救済は少数だけ間引く（発火後30秒で累計${sim.stuckRescued}台）`)
  assert(sim.entityActiveCount === 12, '間引いた車は出し直され、台数が保存される')
}

// ---- 詰まり救済の台数制限: 対象が多くても間隔内は1台まで ----
{
  const sim = new TrafficSim(approachNet(), { count: 12, mode: 'ground', seed: 42 })
  sim.setGhosts([{ edge: 1, lanePos: 0, s: 100, v: 0 }])
  run(sim, 60) // 全車が列で止まった状態にする
  // 全車を判定窓の直前まで進めた状態にして、同時に対象化させる
  for (const v of sim.vehicles) {
    v.stuck = STUCK_RESCUE_WINDOW_SEC - 0.5
    v.stuckOdo = v.odo ?? 0
  }
  run(sim, 2)
  assert(sim.stuckRescued === 1, `同時に対象化してもまず1台だけ間引く（${sim.stuckRescued}台）`)
  run(sim, STUCK_RESCUE_INTERVAL_SEC)
  assert(sim.stuckRescued === 2, `間隔（${STUCK_RESCUE_INTERVAL_SEC}秒）を置いて次の1台を間引く（累計${sim.stuckRescued}台）`)
}

// ---- 正当な信号待ちでは救済しない（赤で待って青で進む車は距離で除外） ----
{
  const net = netOf([
    edge(0, 0, 1, 0, 0, 500, 0, 'primary', 2),
    edge(1, 1, 2, 500, 0, 500, 500, 'primary', 2),
    edge(2, 2, 3, 500, 500, 0, 500, 'primary', 2),
    edge(3, 3, 0, 0, 500, 0, 0, 'primary', 2),
  ])
  net.allEdges[0].signal = 0
  net.allEdges[0].signalGroup = 0
  const sim = new TrafficSim(net, { count: 8, mode: 'ground', seed: 7 })
  run(sim, 64 * 3) // 3周期
  assert(sim.stuckRescued === 0, '信号待ちを繰り返す車は救済対象にならない')
  assert(sim.entityActiveCount === 8, '信号のある環状路でも台数が保存される')
}

// ---- 密度が動いている場合は、間引いた分が密度へ戻る ----
{
  const edges: EdgeData[] = []
  for (let i = 0; i < 100; i++) {
    edges.push(edge(i, i, (i + 1) % 100, i * 500, 0, (i + 1) * 500, 0, 'primary', 2))
  }
  const sim = new TrafficSim(netOf(edges), { count: 5000, mode: 'ground', entityCap: 300, seed: 5 })
  // 基準点を入れない（実体化・密度戻しの出し入れを止め、救済分の密度への戻りだけを見る）
  run(sim, 5)
  const densityBefore = sim.densityCount
  const entitiesBefore = sim.entityActiveCount
  const totalBefore = sim.activeCount
  for (const v of sim.vehicles) {
    if (!v.active) continue
    v.stuck = STUCK_RESCUE_WINDOW_SEC - 0.5
    v.stuckOdo = v.odo ?? 0
    v.v = 0
  }
  run(sim, 2)
  assert(sim.stuckRescued === 1, '密度稼働中でも救済が発火する')
  assert(
    sim.densityCount > densityBefore + 0.5,
    `間引いた分が密度へ戻る（${densityBefore.toFixed(1)} → ${sim.densityCount.toFixed(1)}台）`,
  )
  assert(sim.entityActiveCount === entitiesBefore - 1, '実体は1台減る（出し直されない）')
  assert(Math.abs(sim.activeCount - totalBefore) <= 1, '見た目台数が保存される')
}

// ---- 感応制御: 下流出口が詰まった向きは延長しない ----
const pos: Record<number, [number, number]> = {
  0: [-150, 0], 1: [0, 0], 2: [150, 0], 3: [300, 0],
  4: [0, -150], 5: [0, 150], 6: [150, -150], 7: [150, 150],
}
function crossNet(): RoadNetwork {
  let id = 0
  const edges: EdgeData[] = []
  const road = (from: number, to: number, kind: EdgeData['kind'], lanes: number) => {
    edges.push(edge(id++, from, to, pos[from][0], pos[from][1], pos[to][0], pos[to][1], kind, lanes, false))
  }
  road(0, 1, 'trunk', 4)
  road(1, 2, 'trunk', 4)
  road(2, 3, 'trunk', 4)
  road(4, 1, 'tertiary', 2)
  road(1, 5, 'tertiary', 2)
  road(6, 2, 'tertiary', 2)
  road(2, 7, 'tertiary', 2)
  return netOf(edges, [
    { kind: 'traffic_signals', x: 0, z: 0 },
    { kind: 'traffic_signals', x: 150, z: 0 },
  ])
}

{
  const net = crossNet()
  const approach = net.allEdges.find(
    (e) => e.kind === 'trunk' && e.xs[e.pointCount - 1] === 0 && e.xs[0] < 0,
  )!
  const group = approach.signalGroup
  const phase = approach.signal as 0 | 1

  const decideAt = (sp: SignalPriority): void => {
    for (let t = 0; t < 128; t += 0.1) {
      const ph = signalPhase(approach, t)
      if (ph.state === 0 && ph.remain <= 8 && ph.remain > 7.9) {
        sp.tick(t)
        return
      }
    }
    throw new Error('判定時刻に到達しなかった')
  }

  // 出口詰まりあり: 待ち行列が長くても延長しない
  const spBlocked = new SignalPriority(net)
  spBlocked.demandProvider = () => {
    const q: [number, number, number, number] = [0, 0, 0, 0]
    q[phase] = 40
    q[2 + phase] = 1
    return new Map([[group, q]])
  }
  decideAt(spBlocked)
  assert(spBlocked.adaptiveStats.extensions === 0, '出口が詰まった向きは青を延長しない')
  assert(spBlocked.adaptiveStats.skippedExitBlocked === 1, '出口詰まりによる見送りが記録される')

  // 出口詰まりなし（従来の2要素形式）: 従来どおり延長する
  const spFree = new SignalPriority(net)
  spFree.demandProvider = () => {
    const q: [number, number] = [0, 0]
    q[phase] = 40
    return new Map([[group, q]])
  }
  decideAt(spFree)
  assert(spFree.adaptiveStats.extensions === 1, '出口が空いていれば従来どおり延長する（2要素形式も互換）')
}

// ---- signalQueueDemand: 出口の詰まりを検出して需要に載せる ----
{
  const net = crossNet()
  const approach = net.allEdges.find(
    (e) => e.kind === 'trunk' && e.xs[e.pointCount - 1] === 0 && e.xs[0] < 0,
  )!
  const exit = net.allEdges.find(
    (e) => e.kind === 'trunk' && e.xs[0] === 0 && e.xs[e.pointCount - 1] === 150,
  )!
  const sim = new TrafficSim(net, { count: 60, mode: 'ground', seed: 11 })
  // 直進出口の両車線の入口に止まった車（列が交差点まで伸びた状態）
  sim.setGhosts([
    { edge: exit.id, lanePos: 0, s: 8, v: 0 },
    { edge: exit.id, lanePos: 1, s: 8, v: 0 },
  ])
  run(sim, 30)
  const demand = sim.signalQueueDemand().get(approach.signalGroup)
  assert(demand !== undefined && demand[approach.signal as 0 | 1] > 0, '待ち行列が需要に載る')
  assert(
    demand !== undefined && demand[2 + (approach.signal as 0 | 1)] === 1,
    `直進出口の詰まりが需要に載る（${JSON.stringify(demand)}）`,
  )
  sim.setGhosts([])
  run(sim, 10)
  const cleared = sim.signalQueueDemand().get(approach.signalGroup)
  assert(
    cleared === undefined || cleared[2 + (approach.signal as 0 | 1)] === 0,
    `出口が空けば詰まり表示が消える（${JSON.stringify(cleared)}）`,
  )
}

console.log('全部OK')
