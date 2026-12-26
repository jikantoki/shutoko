/**
 * 自転車MOBの密度化（2026-12-26）の検証。実行: node tools/test-bicycle-density.ts
 *
 * 車と同じ「遠方は密度、近傍だけ実体」が自転車でも効くことを合成ネットワークで確かめる。
 * - 見た目台数30,000台でも実体は上限8,000台を超えず、台数は保存される
 * - 基準点近傍に実体化し、ジャンプ先でも実体化して旧近傍は密度へ戻る
 * - 実体は lane 0・走れる道（首都高・橋・トンネル・ランプ・施設内の道以外）だけにいて、
 *   巡航速度は時速15〜30kmの範囲。密度セルも走れない道には作られない
 * - 生活道路（密度セルのない道）へ曲がった実体が消えたり台数が減ったりしない
 * - 台数変更・MOB全削除＋再出現（resetAll）で台数が保存される
 * - 基準点なし（観覧者のみ）では生活道路の分を除き密度へ戻る
 * - 全実体（entityCapなし）との tick コスト比較（合成条件の参考値。本番の数値ではない）
 *
 * ネットワークは幹線3km間隔・生活道路600m間隔の12km四方の格子＋
 * 首都高・橋・トンネル・ランプ・施設内の道を1本ずつ。乱数は seed 固定で決定的。
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/network.ts'
import { TrafficSim, bicycleAllowed, isBicycleType } from '../packages/shared/src/traffic.ts'
import { MOB_ENTITY_CAP } from '../packages/shared/src/protocol.ts'

function buildNetwork(): RoadNetwork {
  const edges: EdgeData[] = []
  const lines: number[] = []
  for (let c = -6000; c <= 6000; c += 600) lines.push(c)
  const nodeId = (i: number, j: number) => j * lines.length + i
  const outgoing = new Map<number, number[]>()
  const add = (e: Omit<EdgeData, 'id' | 'next'>) => {
    const id = edges.length
    edges.push({ ...e, id, next: [] })
    const list = outgoing.get(e.from) ?? []
    list.push(id)
    outgoing.set(e.from, list)
    return id
  }
  const major = (c: number) => c % 3000 === 0
  for (let j = 0; j < lines.length; j++) {
    for (let i = 0; i < lines.length; i++) {
      const x = lines[i]
      const z = lines[j]
      if (i + 1 < lines.length) {
        const kind = major(z) ? 'primary' : 'residential'
        const lanes = major(z) ? 2 : 1
        const base = { kind, lanes, width: lanes * 3.5, limit: major(z) ? 50 : 30, link: false, oneway: false, bridge: false, tunnel: false }
        add({ ...base, from: nodeId(i, j), to: nodeId(i + 1, j), pts: [x, 0, z, lines[i + 1], 0, z] })
        add({ ...base, from: nodeId(i + 1, j), to: nodeId(i, j), pts: [lines[i + 1], 0, z, x, 0, z] })
      }
      if (j + 1 < lines.length) {
        const kind = major(x) ? 'primary' : 'residential'
        const lanes = major(x) ? 2 : 1
        const base = { kind, lanes, width: lanes * 3.5, limit: major(x) ? 50 : 30, link: false, oneway: false, bridge: false, tunnel: false }
        add({ ...base, from: nodeId(i, j), to: nodeId(i, j + 1), pts: [x, 0, z, x, 0, lines[j + 1]] })
        add({ ...base, from: nodeId(i, j + 1), to: nodeId(i, j), pts: [x, 0, lines[j + 1], x, 0, z] })
      }
    }
  }
  for (const e of edges) e.next = outgoing.get(e.to) ?? []
  // 自転車が入ってはいけない道（密度セルも作られないこと）。格子とは接続しない
  const lone = (e: Partial<EdgeData> & Pick<EdgeData, 'kind' | 'pts'>) => {
    const id = edges.length
    edges.push({
      id, from: 100000 + id, to: 200000 + id, lanes: 2, width: 7, limit: 50,
      link: false, oneway: true, bridge: false, tunnel: false, next: [id], ...e,
    } as EdgeData)
  }
  lone({ kind: 'motorway', limit: 80, pts: [-6000, 0, 300, 6000, 0, 300] })
  lone({ kind: 'primary', bridge: true, pts: [-6000, 0, -300, 6000, 0, -300] })
  lone({ kind: 'primary', tunnel: true, pts: [300, 0, -6000, 300, 0, 6000] })
  lone({ kind: 'primary_link', link: true, lanes: 1, width: 3.5, pts: [-300, 0, -6000, -300, 0, 6000] })
  lone({ kind: 'service', lanes: 1, width: 3.5, limit: 20, pts: [900, 0, -6000, 900, 0, 6000] })
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const net = buildNetwork()
const COUNT = 30000
const CAP = MOB_ENTITY_CAP.bicycle
assert(CAP === 8000, `自転車の実体上限は8,000台（実際 ${CAP}）`)

const sim = new TrafficSim(net, { count: COUNT, mode: 'bicycle', idBase: 2_000_000, entityCap: CAP, seed: 42 })
sim.hour = 10
sim.setFocus([{ x: 0, z: 0 }])
for (let t = 0; t < 50; t++) sim.step(0.1)
console.log(
  `初期: 実体 ${sim.entityActiveCount} 台 / 密度 ${sim.densityCount.toFixed(1)} 台 / 見た目 ${sim.activeCount} 台 / セル ${sim.densityCells}`,
)
assert(sim.entityActiveCount <= CAP, `実体が上限以下（${sim.entityActiveCount} <= ${CAP}）`)
assert(sim.entityActiveCount > 200, `基準点近傍に実体化している（${sim.entityActiveCount} 台）`)
assert(sim.densityCount > COUNT - CAP - 1000, `遠方はほぼ密度で持っている（密度 ${sim.densityCount.toFixed(0)} 台）`)
assert(Math.abs(sim.activeCount - COUNT) < 30, `台数が保存されている（見た目 ${sim.activeCount} 台）`)

let badCells = 0
sim.forEachDensityCell((cell) => {
  if (!bicycleAllowed(net.allEdges[cell.edge])) badCells++
})
assert(badCells === 0, `密度セルは走れる道だけ（違反 ${badCells} セル）`)

function checkEntities(label: string, focus: { x: number; z: number }): { minor: number; near: number } {
  let minor = 0
  let near = 0
  for (const v of sim.vehicles) {
    if (!v.active) continue
    const e = net.allEdges[v.edge]
    assert(bicycleAllowed(e), `${label}: 実体は走れる道だけ（${e.kind} bridge=${e.bridge} tunnel=${e.tunnel} link=${e.link}）`)
    assert(v.lane === 0, `${label}: 実体は lane 0（実際 ${v.lane}）`)
    assert(isBicycleType(v.type), `${label}: 車種は自転車（type ${v.type}）`)
    const cruiseKmh = (v.cruise ?? 0) * 3.6
    assert(cruiseKmh >= 14.9 && cruiseKmh <= 30.1, `${label}: 巡航速度が時速15〜30km（${cruiseKmh.toFixed(1)}km/h）`)
    assert(v.v <= 30 / 3.6 + 0.01, `${label}: 速度が時速30km以下（${(v.v * 3.6).toFixed(1)}km/h）`)
    if (e.kind === 'residential') minor++
    const x = e.px(0) + (e.px(e.pointCount - 1) - e.px(0)) * (v.s / e.length)
    const z = e.pz(0) + (e.pz(e.pointCount - 1) - e.pz(0)) * (v.s / e.length)
    if (Math.hypot(x - focus.x, z - focus.z) < 800) near++
  }
  return { minor, near }
}
const first = checkEntities('初期', { x: 0, z: 0 })
assert(first.near > 100, `配信半径800m以内に実体がいる（${first.near} 台）`)

let minorSeen = first.minor
for (let t = 0; t < 600; t++) {
  sim.step(0.1)
  if (t % 100 === 99) {
    const c = checkEntities(`tick${t + 1}`, { x: 0, z: 0 })
    minorSeen = Math.max(minorSeen, c.minor)
    assert(sim.entityActiveCount <= CAP, `tick${t + 1}: 実体が上限以下（${sim.entityActiveCount} 台）`)
    assert(Math.abs(sim.activeCount - COUNT) < 30, `tick${t + 1}: 台数が保存されている（見た目 ${sim.activeCount} 台）`)
  }
}
console.log(`60秒後: 実体 ${sim.entityActiveCount} 台 / 密度 ${sim.densityCount.toFixed(1)} 台 / 生活道路の実体 最大 ${minorSeen} 台`)
assert(minorSeen > 0, `生活道路へ曲がった実体が存在する（最大 ${minorSeen} 台）`)

// ジャンプ: 基準点を反対側へ移すと、そちらで実体化し旧近傍は密度へ戻る
sim.setFocus([{ x: 3000, z: -3000 }])
for (let t = 0; t < 30; t++) sim.step(0.1)
const jumped = checkEntities('ジャンプ後', { x: 3000, z: -3000 })
console.log(`ジャンプ後: 実体 ${sim.entityActiveCount} 台 / 新近傍800m以内 ${jumped.near} 台 / 見た目 ${sim.activeCount} 台`)
assert(jumped.near > 100, `ジャンプ先でも実体化する（800m以内 ${jumped.near} 台）`)
assert(sim.entityActiveCount <= CAP, `ジャンプ後も実体が上限以下（${sim.entityActiveCount} 台）`)
assert(Math.abs(sim.activeCount - COUNT) < 30, `ジャンプ後も台数が保存されている（見た目 ${sim.activeCount} 台）`)

// 台数変更（管理画面）と MOB 全削除＋再出現
sim.setCount(5000)
for (let t = 0; t < 20; t++) sim.step(0.1)
console.log(`減台後: 実体 ${sim.entityActiveCount} 台 / 密度 ${sim.densityCount.toFixed(1)} 台 / 見た目 ${sim.activeCount} 台`)
assert(Math.abs(sim.activeCount - 5000) < 30, `減台後も台数が合う（見た目 ${sim.activeCount} 台）`)
sim.setCount(COUNT)
for (let t = 0; t < 20; t++) sim.step(0.1)
assert(sim.entityActiveCount <= CAP, `増台後も実体が上限以下（${sim.entityActiveCount} 台）`)
assert(Math.abs(sim.activeCount - COUNT) < 30, `増台後も台数が合う（見た目 ${sim.activeCount} 台）`)
sim.resetAll()
for (let t = 0; t < 20; t++) sim.step(0.1)
console.log(`再出現後: 実体 ${sim.entityActiveCount} 台 / 密度 ${sim.densityCount.toFixed(1)} 台 / 見た目 ${sim.activeCount} 台`)
assert(sim.entityActiveCount <= CAP, `再出現後も実体が上限以下（${sim.entityActiveCount} 台）`)
assert(Math.abs(sim.activeCount - COUNT) < 30, `再出現後も台数が合う（見た目 ${sim.activeCount} 台）`)
checkEntities('再出現後', { x: 3000, z: -3000 })

// 基準点なし（観覧者のみ）では生活道路の分を除き密度へ戻る
sim.setFocus([])
for (let t = 0; t < 20; t++) sim.step(0.1)
console.log(`基準点なし: 実体 ${sim.entityActiveCount} 台 / 密度 ${sim.densityCount.toFixed(1)} 台 / 見た目 ${sim.activeCount} 台`)
// 生活道路（密度セルのない道）の実体は、幹線へ戻るかトリップを終えるまで実体のまま残る（車と同じ）
assert(sim.entityActiveCount < 100, `基準点なしでは実体がほぼ密度へ戻る（残り ${sim.entityActiveCount} 台）`)
assert(Math.abs(sim.activeCount - COUNT) < 30, `基準点なしでも台数が保存されている（見た目 ${sim.activeCount} 台）`)

// 全実体との tick コスト比較（合成条件。基準点1人・同じ台数・同じ seed）
function bench(entityCap: number | undefined): { msPerTick: number; entities: number } {
  const s = new TrafficSim(net, { count: COUNT, mode: 'bicycle', idBase: 2_000_000, entityCap, seed: 7 })
  s.hour = 10
  s.setFocus([{ x: 0, z: 0 }])
  for (let t = 0; t < 30; t++) s.step(0.1)
  const t0 = performance.now()
  const TICKS = 200
  for (let t = 0; t < TICKS; t++) s.step(0.1)
  return { msPerTick: (performance.now() - t0) / TICKS, entities: s.entityActiveCount }
}
const before = bench(undefined)
const after = bench(CAP)
console.log(
  `合成比較（12km格子・30,000台・基準点1人・200tick平均）: 全実体 ${before.entities} 台 ${before.msPerTick.toFixed(2)}ms/tick → 密度化 実体 ${after.entities} 台 ${after.msPerTick.toFixed(2)}ms/tick`,
)
// 全実体側は重なり回避でしまった分がスポーン待ちになるため稼働は30,000台未満になる
assert(before.entities > 20000, `比較条件の全実体側は2万台超が実体（${before.entities} 台）`)
assert(after.entities <= CAP, `比較条件の密度化側は実体上限以下（${after.entities} 台）`)

console.log('自転車密度: 全て合格')
