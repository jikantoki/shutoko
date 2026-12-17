/**
 * 信号制御（幹線優先の青配分・200m連動・渋滞方向優先）の合成ネットワーク検証。
 *
 * 使い方: node tools/test-signal-control.ts
 */
import {
  RoadNetwork,
  SignalPriority,
  signalPhase,
  SIGNAL_ADAPTIVE_MAX_EXTEND,
  SIGNAL_ADAPTIVE_MIN_CROSS_GREEN,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// 東西の幹線（trunk・片側2車線）が150m間隔で2つの信号交差点を抜け、
// 南北は区道幹線（tertiary・片側1車線）が交わる合成ネットワーク
// ノード: 0(-150,0) 1(0,0)=信号A 2(150,0)=信号B 3(300,0)
//         4(0,-150) 5(0,150) 6(150,-150) 7(150,150)
const pos: Record<number, [number, number]> = {
  0: [-150, 0], 1: [0, 0], 2: [150, 0], 3: [300, 0],
  4: [0, -150], 5: [0, 150], 6: [150, -150], 7: [150, 150],
}
let id = 0
const edges: EdgeData[] = []
function road(from: number, to: number, kind: EdgeData['kind'], lanes: number): void {
  edges.push({
    id: id++, from, to,
    pts: [pos[from][0], 0, pos[from][1], pos[to][0], 0, pos[to][1]],
    lanes, width: lanes * 3.5, limit: 40, kind,
    link: false, oneway: false, bridge: false, tunnel: false, next: [],
  })
}
road(0, 1, 'trunk', 4)
road(1, 2, 'trunk', 4)
road(2, 3, 'trunk', 4)
road(4, 1, 'tertiary', 2)
road(1, 5, 'tertiary', 2)
road(6, 2, 'tertiary', 2)
road(2, 7, 'tertiary', 2)
const data = {
  edges,
  points: [
    { kind: 'traffic_signals', x: 0, z: 0 },
    { kind: 'traffic_signals', x: 150, z: 0 },
  ],
} as unknown as NetworkData
const net = new RoadNetwork(data)

const sig = net.allEdges.filter((e) => e.signal >= 0)
assert(sig.length >= 8, `信号付き進入エッジがある（${sig.length}本）`)
const groups = new Map<number, typeof sig>()
for (const e of sig) {
  const l = groups.get(e.signalGroup) ?? []
  l.push(e)
  groups.set(e.signalGroup, l)
}
assert(groups.size === 2, `信号交差点が2つ（${groups.size}）`)

// 幹線優先: trunk の向きの青が tertiary の向きより長い。合計は52秒
for (const [g, list] of groups) {
  const trunk = list.find((e) => e.kind === 'trunk')!
  const tert = list.find((e) => e.kind === 'tertiary')!
  assert(trunk.signal !== tert.signal, `交差点${g}: 幹線と区道が別の現示`)
  assert(trunk.signalGreen > tert.signalGreen, `交差点${g}: 幹線の青${trunk.signalGreen.toFixed(1)}秒 > 区道の青${tert.signalGreen.toFixed(1)}秒`)
  assert(Math.abs(trunk.signalGreen + tert.signalGreen - 52) < 0.01, `交差点${g}: 青の合計52秒`)
  assert(tert.signalGreen >= 14, `交差点${g}: 従道路側にも最低14秒の青（${tert.signalGreen.toFixed(1)}秒）`)
}

// 連動制御: 信号Aを青の開始で出た車が、制限速度で150m走って信号Bも青で抜けられる
const groupList = [...groups.values()]
const trunkAt = (list: typeof sig, toX: number) =>
  list.find((e) => e.kind === 'trunk' && e.xs[e.pointCount - 1] === toX && e.xs[0] < toX)!
const approachA = trunkAt(groupList.find((l) => l.some((e) => e.xs[e.pointCount - 1] === 0))!, 0)
const approachB = trunkAt(groupList.find((l) => l.some((e) => e.xs[e.pointCount - 1] === 150))!, 150)
// Aの青開始時刻を探す
let greenStartA = -1
for (let t = 0; t < 64; t += 0.05) {
  if (signalPhase(approachA, t).state === 0 && signalPhase(approachA, t - 0.05).state !== 0) {
    greenStartA = t
    break
  }
}
assert(greenStartA >= 0, '信号Aの青開始が見つかる')
const travel = 150 / (40 / 3.6)
const atB = signalPhase(approachB, greenStartA + travel)
assert(atB.state === 0, `連動: Aを青開始で出て${travel.toFixed(1)}秒後にBも青（state=${atB.state}）`)

// 渋滞方向優先: 幹線側に長い待ち行列があると青が上限内で延び、交差側は最低青を守る
const sp = new SignalPriority(net)
const groupA = approachA.signalGroup
sp.demandProvider = () => {
  const m = new Map<number, [number, number]>()
  const q: [number, number] = [0, 0]
  q[approachA.signal as 0 | 1] = 40 // 幹線側に40台の待ち行列
  m.set(groupA, q)
  return m
}
// 青の残り8秒の時刻で判定させる
let decided = false
for (let t = 0; t < 128 && !decided; t += 0.1) {
  const ph = signalPhase(approachA, t)
  if (ph.state === 0 && ph.remain <= 8 && ph.remain > 7.9) {
    const updates = sp.tick(t)
    assert(updates.some((u) => u.g === groupA), '渋滞方向優先: 延長スケジュールが配られる')
    const ext = sp.adaptiveStats.extendedSec
    assert(ext >= 2 && ext <= SIGNAL_ADAPTIVE_MAX_EXTEND, `渋滞方向優先: 延長${ext.toFixed(1)}秒（上限${SIGNAL_ADAPTIVE_MAX_EXTEND}秒）`)
    // 延長分だけ幹線の青が長く続く
    const greenEnd = t + ph.remain
    assert(sp.control.phase(approachA, greenEnd + ext - 0.5).state === 0, '渋滞方向優先: 延長中も幹線が青')
    // 交差側の青は最低時間を守り、周期の終わりには通常周期へ戻る
    const tert = groups.get(groupA)!.find((e) => e.kind === 'tertiary')!
    const crossGreenStart = greenEnd + ext + 6
    assert(sp.control.phase(tert, crossGreenStart + SIGNAL_ADAPTIVE_MIN_CROSS_GREEN - 0.5).state === 0, '渋滞方向優先: 交差側の最低青を守る')
    const cycleEnd = greenEnd - approachA.signalGreen + 64
    assert(
      sp.control.phase(approachA, cycleEnd + 1).state === signalPhase(approachA, cycleEnd + 1).state,
      '渋滞方向優先: 次の周期は通常周期に戻る（連動オフセットが崩れない）',
    )
    decided = true
  }
}
assert(decided, '渋滞方向優先の判定時刻に到達した')

// 需要がなければ延長しない
const sp2 = new SignalPriority(net)
sp2.demandProvider = () => new Map()
for (let t = 0; t < 128; t += 0.1) sp2.tick(t)
assert(sp2.adaptiveStats.extensions === 0, '需要がなければ延長しない')

console.log('全部OK')
