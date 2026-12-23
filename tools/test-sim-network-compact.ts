/**
 * オフラインWorker用シミュレーション専用ネットワーク
 * （RoadNetwork simOnly ＋ compactForSimulation の型付き配列CSR詰め替え）の検証。
 *
 * 通常構築と simOnly+CSR 詰め替えで、信号の付き方・つながり・折れ線・方向規制が
 * 一致し、TrafficSim（首都高・一般道・自転車）＋信号優先制御＋渋滞集計を
 * 同じ条件で回した結果（車の位置・速度・次のエッジ、配信バイナリ）が
 * 完全に一致することを確認する。実データなしの合成ネットワーク。
 *
 * 使い方: node tools/test-sim-network-compact.ts
 */
import {
  RoadNetwork,
  TrafficSim,
  CongestionTracker,
  SignalPriority,
  weightedPickIndex,
  encodeSimsNear,
  createSample,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// ---- 合成ネットワーク ----
// 一般道: 5×5 格子（200m間隔、対面通行。幹線・区道・生活道路を混ぜる）
// 首都高: 格子の外周を回る一方通行の環状路＋ランプ1本
// 信号は格子の内側4交差点、一時停止1か所、方向規制（右折禁止相当）1件
const edges: EdgeData[] = []
let id = 0
const nodeId = (gx: number, gz: number) => gz * 5 + gx
const pos = (gx: number, gz: number): [number, number] => [gx * 200, gz * 200]
function road(
  from: number, to: number, fx: number, fz: number, tx: number, tz: number,
  kind: EdgeData['kind'], opts: Partial<EdgeData> = {},
): void {
  // 中点を少しずらして折れ線3点にする（segmentAt / sample の検証用）
  const mx = (fx + tx) / 2 + (tz - fz) * 0.02
  const mz = (fz + tz) / 2 + (fx - tx) * 0.02
  edges.push({
    id: id++, from, to,
    pts: [fx, 0, fz, mx, 0.5, mz, tx, 0, tz],
    lanes: kind === 'primary' ? 4 : 2,
    width: kind === 'primary' ? 14 : 7,
    limit: kind === 'primary' ? 50 : 30,
    kind, link: false, oneway: false, bridge: false, tunnel: false, next: [],
    ...opts,
  })
}
for (let gz = 0; gz < 5; gz++) {
  for (let gx = 0; gx < 5; gx++) {
    const [x, z] = pos(gx, gz)
    if (gx < 4) {
      const [tx, tz] = pos(gx + 1, gz)
      road(nodeId(gx, gz), nodeId(gx + 1, gz), x, z, tx, tz,
        gz === 2 ? 'primary' : gz === 0 ? 'residential' : 'tertiary',
        gz === 2 ? { name: '幹線通り', ref: '国道1号', dest: '都心', np: 1, bus: 2 } : {})
    }
    if (gz < 4) {
      const [tx, tz] = pos(gx, gz + 1)
      road(nodeId(gx, gz), nodeId(gx, gz + 1), x, z, tx, tz,
        gx === 2 ? 'primary' : 'tertiary',
        gx === 2 ? { name: '南北通り' } : {})
    }
  }
}
// 首都高の環状路（一方通行。next を明示する）
const mwStart = id
const mwNodes: [number, number][] = [[-200, -200], [1000, -200], [1000, 1000], [-200, 1000]]
for (let i = 0; i < 4; i++) {
  const [fx, fz] = mwNodes[i]
  const [tx, tz] = mwNodes[(i + 1) % 4]
  road(100 + i, 100 + ((i + 1) % 4), fx, fz, tx, tz, 'motorway', {
    lanes: 2, width: 10, limit: 60, oneway: true, name: '環状線',
    next: [mwStart + ((i + 1) % 4)],
  })
}
// ランプ（首都高から一般道へ）
road(100, nodeId(0, 0), -200, -200, 0, 0, 'motorway', {
  lanes: 1, width: 6, limit: 40, oneway: true, link: true, next: [],
})

const data = {
  version: 1,
  origin: { lat: 35.68, lon: 139.76 },
  edges,
  points: [
    { kind: 'traffic_signals', x: 200, z: 200, name: '交差点A' },
    { kind: 'traffic_signals', x: 400, z: 200 },
    { kind: 'traffic_signals', x: 200, z: 400 },
    { kind: 'traffic_signals', x: 400, z: 400 },
    { kind: 'traffic_signals', x: 400, z: 600 },
    { kind: 'stop', x: 600, z: 200 },
  ],
  // 交差点(400,400)へ西から入る車は東（直進）と北だけ進める（南への右折禁止相当）
  turns: [{ x: 400, z: 400, ax: 300, az: 400, allow: [[600, 400], [400, 200]] }],
} as unknown as NetworkData

// ---- 通常構築 vs simOnly ----
// RoadNetwork は入力の next 配列へ書き込むため、構築ごとに複製を渡す
const cloneData = (): NetworkData => JSON.parse(JSON.stringify(data)) as NetworkData
const netA = new RoadNetwork(cloneData())
const netB = new RoadNetwork(cloneData(), { simOnly: true })
assert(netA.allEdges.length === netB.allEdges.length, `エッジ数が同じ（${netA.allEdges.length}本）`)
assert(netB.points.length === 0 && netA.points.length > 0, 'simOnly は構築後に points を捨てる')
const namedA = netA.edges.find((e) => e.dest === '都心')
assert(!!namedA && namedA.noParking === 1 && namedA.busLane === 2, '通常構築は表示用フィールドを持つ')
const sameB = netB.edges[namedA!.id]
// Edge 詰め込み（項目15）後はゲッターが既定値を返す形。実データは保持していない
assert(sameB.dest === '' && sameB.noParking === 0 && sameB.busLane === 0, 'simOnly は表示用フィールドを持たない（既定値）')
assert(sameB.name === '幹線通り' && sameB.ref === '国道1号', 'simOnly でも name/ref は信号判定のため持つ')

for (const a of netA.allEdges) {
  const b = netB.allEdges[a.id]
  if (
    a.signal !== b.signal || a.signalGroup !== b.signalGroup ||
    a.signalOffset !== b.signalOffset || a.signalGreen !== b.signalGreen ||
    a.signalStart !== b.signalStart || a.stopSign !== b.stopSign ||
    a.innerSignal !== b.innerSignal || a.length !== b.length ||
    a.next.length !== b.next.length || a.prev.length !== b.prev.length ||
    a.next.some((v, i) => v !== b.next[i]) || a.prev.some((v, i) => v !== b.prev[i]) ||
    a.xs.some((v, i) => v !== b.xs[i]) || a.zs.some((v, i) => v !== b.zs[i])
  ) {
    throw new Error(`NG: エッジ${a.id} の信号・つながり・折れ線が通常構築と違う`)
  }
}
console.log('OK: 全エッジの信号・つながり・折れ線が通常構築と一致')
assert(netA.turnRulesApplied === netB.turnRulesApplied && netA.turnRulesApplied >= 1,
  `方向規制の当てはめ数が同じ（${netA.turnRulesApplied}件）`)

// サーバーのイベント候補抽出（詰め替え前にIDと名前を写す手順）を両構築で比べる
const extractEventCandidates = (net: RoadNetwork) => {
  const ids: number[] = []
  const names: string[] = []
  for (const e of net.edges) {
    if (!e.sim || e.kind === 'motorway' || e.kind === 'service' || e.link || e.tunnel || e.length < 60 || e.next.length === 0) continue
    ids.push(e.id)
    names.push(e.name || e.ref || '一般道')
  }
  return { ids, names }
}
const candA = extractEventCandidates(netA)
const candB = extractEventCandidates(netB)
assert(
  JSON.stringify(candA) === JSON.stringify(candB) && candA.ids.length > 0,
  `イベント候補のID・名前が通常構築と simOnly で一致（${candA.ids.length}件）`,
)

// ---- シミュレーション一式を両方に作り、B だけ CSR へ詰め替える ----
function buildSims(net: RoadNetwork) {
  const sim = new TrafficSim(net, { count: 60 })
  const ground = new TrafficSim(net, { count: 300, mode: 'ground', idBase: 1_000_000 })
  const bicycle = new TrafficSim(net, { count: 200, mode: 'bicycle', idBase: 2_000_000 })
  const priority = new SignalPriority(net)
  priority.demandProvider = () => ground.signalQueueDemand()
  ground.signalControl = priority.control
  bicycle.signalControl = priority.control
  const congestion = new CongestionTracker(net)
  for (const s of [sim, ground, bicycle]) s.setFocus([{ x: 400, z: 400 }])
  return { sim, ground, bicycle, priority, congestion }
}
const A = buildSims(netA)
const B = buildSims(netB)
const stats = netB.compactForSimulation()
B.sim.refreshEdgeRefs()
B.ground.refreshEdgeRefs()
B.bicycle.refreshEdgeRefs()
B.priority.refreshEdgeRefs()
assert(netB.compactedForSimulation && stats.edges === netB.allEdges.length,
  `CSR詰め替え完了（${stats.edges}本・折れ線${stats.points}点・${stats.csrBytes}バイト）`)
assert(netB.compactForSimulation() === stats, '2回目の詰め替えは何もしない')
assert(netB.edges[0] === netB.allEdges[0], 'edges と allEdges で同一インスタンスを共有する')
assert(netB.allEdges.every((e) => e.name === '' && e.ref === ''), '詰め替え後は表示用文字列を持たない')
assert(netB.points.length === 0, '詰め替え後も points は空')

// 詰め替え後のエッジが通常構築と同じ値を返すか（全エッジ）
const sampleA = createSample()
const sampleB = createSample()
for (const a of netA.allEdges) {
  const b = netB.allEdges[a.id]
  if (
    a.from !== b.from || a.to !== b.to || a.lanes !== b.lanes || a.limit !== b.limit ||
    a.kind !== b.kind || a.link !== b.link || a.oneway !== b.oneway ||
    a.length !== b.length || a.signal !== b.signal || a.signalGroup !== b.signalGroup ||
    a.signalOffset !== b.signalOffset || a.signalGreen !== b.signalGreen ||
    a.simLanes !== b.simLanes || a.pointCount !== b.pointCount ||
    a.reverseOf !== b.reverseOf || a.reverseId !== b.reverseId ||
    a.next.length !== b.next.length || a.next.some((v, i) => v !== b.next[i]) ||
    a.prev.length !== b.prev.length || a.prev.some((v, i) => v !== b.prev[i]) ||
    a.xs.some((v, i) => v !== b.xs[i]) || a.ys.some((v, i) => v !== b.ys[i]) ||
    a.zs.some((v, i) => v !== b.zs[i]) || a.cum.some((v, i) => v !== b.cum[i]) ||
    a.turnBans.length !== b.turnBans.length
  ) {
    throw new Error(`NG: 詰め替え後エッジ${a.id} の値が通常構築と違う`)
  }
  for (const to of a.next) {
    for (const hour of [0, 8, 12, 20, 23.5]) {
      if (a.banned(to, hour) !== b.banned(to, hour)) {
        throw new Error(`NG: エッジ${a.id}→${to} の方向規制判定が違う（${hour}時）`)
      }
    }
  }
  for (const s of [0, a.length * 0.3, a.length * 0.7, a.length]) {
    if (a.segmentAt(s) !== b.segmentAt(s)) throw new Error(`NG: エッジ${a.id} の segmentAt が違う`)
    netA.sample(a, s, 1.5, sampleA)
    netB.sample(b, s, 1.5, sampleB)
    if (sampleA.x !== sampleB.x || sampleA.y !== sampleB.y || sampleA.z !== sampleB.z) {
      throw new Error(`NG: エッジ${a.id} の sample が違う`)
    }
  }
}
console.log('OK: 詰め替え後の全エッジの値・方向規制・sample が通常構築と一致')

// ---- 同じ条件で回して MOB の挙動が完全一致するか ----
const ghostEdge = netA.groundEdges.find((e) => e.signal >= 0)!.id
for (let tick = 0; tick < 600; tick++) {
  for (const [net, S] of [[netA, A], [netB, B]] as const) {
    void net
    const ghost = { edge: ghostEdge, lanePos: 0, s: 50 + (tick % 100), v: 5 }
    S.sim.setGhosts([ghost])
    S.ground.setGhosts([ghost])
    S.bicycle.setGhosts([ghost])
    S.sim.step(0.1)
    S.priority.tick(S.ground.time)
    S.ground.step(0.1)
    S.bicycle.step(0.1)
    if (tick % 20 === 0) S.congestion.sample([S.sim, S.ground], 2)
  }
  if (tick === 100) {
    // 信号優先要求も同じ条件で入れる
    const req = { edge: ghostEdge, dist: 80, eta: 8 }
    const ua = A.priority.request(0, req, A.ground.time)
    const ub = B.priority.request(0, req, B.ground.time)
    assert(JSON.stringify(ua) === JSON.stringify(ub), '信号優先要求の応答が一致')
  }
}
for (const [label, sa, sb] of [
  ['首都高', A.sim, B.sim],
  ['一般道', A.ground, B.ground],
  ['自転車', A.bicycle, B.bicycle],
] as const) {
  assert(sa.vehicles.length === sb.vehicles.length, `${label}: 車両数が同じ（${sa.vehicles.length}台）`)
  for (let i = 0; i < sa.vehicles.length; i++) {
    const va = sa.vehicles[i]
    const vb = sb.vehicles[i]
    if (
      va.active !== vb.active || va.edge !== vb.edge || va.next !== vb.next ||
      va.lane !== vb.lane || va.s !== vb.s || va.v !== vb.v || va.lanePos !== vb.lanePos
    ) {
      throw new Error(
        `NG: ${label} 車両${i} が違う A(edge=${va.edge},s=${va.s},v=${va.v},next=${va.next}) ` +
        `B(edge=${vb.edge},s=${vb.s},v=${vb.v},next=${vb.next})`,
      )
    }
  }
  console.log(`OK: ${label} MOB の位置・速度・次のエッジが600tick後も完全一致`)
}
const bufA = new Uint8Array(encodeSimsNear(netA, [A.sim, A.ground, A.bicycle], 400, 400, 1500))
const bufB = new Uint8Array(encodeSimsNear(netB, [B.sim, B.ground, B.bicycle], 400, 400, 1500))
assert(bufA.length === bufB.length && bufA.every((v, i) => v === bufB[i]),
  `配信スナップショットがバイト一致（${bufA.length}バイト）`)
const congA = new Uint8Array(A.congestion.encode())
const congB = new Uint8Array(B.congestion.encode())
assert(congA.length === congB.length && congA.every((v, i) => v === congB[i]),
  `渋滞集計の配信がバイト一致（${congA.length}バイト）`)

// ---- L1小修正: scatter二分探索・イベント候補ID化・grant代表引き ----
// 二分探索が従来の線形探索（weights[i] >= r の最初の i）と同じ添字を返すか
{
  let seed = 123456789
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000)
  for (let trial = 0; trial < 200; trial++) {
    const n = 1 + Math.floor(rnd() * 500)
    const weights = new Float64Array(n)
    let total = 0
    for (let i = 0; i < n; i++) weights[i] = total += rnd() < 0.2 ? 0 : rnd() * 100
    for (const r of [0, total, total * rnd(), total * rnd(), weights[Math.floor(rnd() * n)]]) {
      let linear = 0
      while (weights[linear] < r) linear++
      if (weightedPickIndex(weights, r) !== linear) {
        throw new Error(`NG: weightedPickIndex が線形探索と違う（n=${n}, r=${r}）`)
      }
    }
  }
  console.log('OK: scatter/spawn の重み引き二分探索が線形探索と完全一致')
}
// イベント候補: 詰め替え後はID引き＋写した名前で同じ地点・同じ名前になるか
{
  for (let i = 0; i < candB.ids.length; i++) {
    const ea = netA.allEdgeById(candA.ids[i])!
    const eb = netB.allEdgeById(candB.ids[i])!
    if (ea.length !== eb.length || candB.names[i] !== (ea.name || ea.ref || '一般道')) {
      throw new Error(`NG: イベント候補${candB.ids[i]} の長さ・名前が違う`)
    }
    netA.sample(ea, ea.length / 2, 0, sampleA)
    netB.sample(eb, eb.length / 2, 0, sampleB)
    if (sampleA.x !== sampleB.x || sampleA.y !== sampleB.y || sampleA.z !== sampleB.z) {
      throw new Error(`NG: イベント候補${candB.ids[i]} の地点が違う`)
    }
  }
  console.log('OK: イベント候補のID引き・地点・名前が通常構築と一致')
}
// grant の交差側代表引き（groupReps）: 全信号エッジ・複数時刻で
// 通常構築と詰め替え後の優先要求応答が一致するか
{
  const priA = new SignalPriority(netA)
  const priB = new SignalPriority(netB)
  let checked = 0
  for (const e of netA.allEdges) {
    if (e.signal < 0 || e.signalGroup < 0) continue
    for (const now of [0, 13.7, 41.2, 65.9]) {
      const req = { edge: e.id, dist: 90, eta: 9 }
      const ua = priA.request(1000 + checked, req, now)
      const ub = priB.request(1000 + checked, req, now)
      if (JSON.stringify(ua) !== JSON.stringify(ub)) {
        throw new Error(`NG: grant応答が違う（edge=${e.id}, now=${now}）`)
      }
      priA.release(1000 + checked, now + 1, 'cancel')
      priB.release(1000 + checked, now + 1, 'cancel')
      checked++
    }
  }
  assert(checked > 0, `grant代表引きの応答が全信号エッジで一致（${checked}件）`)
}

console.log('全て合格')
