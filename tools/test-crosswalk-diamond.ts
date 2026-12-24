/**
 * 横断歩道予告ダイヤマークの表示判定検証（Muse49）。
 *
 * 信号付き横断歩道（押しボタン式の単独横断歩道を含む）の手前に
 * ダイヤマークを引かないこと、無信号と確定した横断歩道では既存条件
 * （距離・車線・矢印）を満たす流入車線に残ること、未確定では引かないことを、
 * 純粋関数と合成ネットワーク（junctionsOf 経由の路面生成への接続材料）の
 * 両方で確かめる。
 *
 * 使い方: node tools/test-crosswalk-diamond.ts
 */
import { readFileSync } from 'node:fs'
import {
  RoadNetwork,
  junctionsOf,
  type EdgeData,
  type Junction,
  type JunctionArm,
  type NetworkData,
} from '../packages/shared/src/index.ts'
import {
  crosswalkDiamondCount,
  crosswalkSignalState,
  shouldDrawCrosswalkDiamond,
  type CrosswalkDiamondInput,
} from '../apps/client/src/game/world/roadMarkings/crosswalkDiamond.ts'

let passed = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  passed++
  console.log(`OK: ${msg}`)
}

// ---- 純粋関数: 信号有無の確定 ----
assert(crosswalkSignalState({ junctionSignal: true, approachSignal: false }) === 'signalized',
  '信号あり交差点は進入エッジに信号が無くても信号付き')
assert(crosswalkSignalState({ junctionSignal: false, midblock: true, approachSignal: false }) === 'signalized',
  '単独の押しボタン式（midblock）は信号付き')
assert(crosswalkSignalState({ junctionSignal: false, approachSignal: true }) === 'signalized',
  '進入エッジ終点に信号があれば信号付き')
assert(crosswalkSignalState({ junctionSignal: false, approachSignal: false, approachInnerSignal: true }) === 'signalized',
  '内側の信号（innerSignal）は信号のある交差点の一部として信号付き')
assert(crosswalkSignalState({ junctionSignal: false, approachSignal: false }) === 'unsignalized',
  '交差点・進入エッジとも信号なしと確定したら無信号')
assert(crosswalkSignalState({ junctionSignal: null, approachSignal: false }) === 'unknown',
  '交差点が未確定（タイル未到着）なら未確定')
assert(crosswalkSignalState({ junctionSignal: false, approachSignal: null }) === 'unknown',
  '進入エッジ未解決なら未確定')
assert(crosswalkSignalState({ junctionSignal: null, approachSignal: null }) === 'unknown',
  '両方未確定なら未確定')
// 未確定から確定への遷移（タイル到着・交差点再計算後の再評価）
assert(crosswalkSignalState({ junctionSignal: null, approachSignal: null }) === 'unknown' &&
  crosswalkSignalState({ junctionSignal: false, approachSignal: false }) === 'unsignalized',
  '未確定→無信号確定で初めて無信号になる')
assert(crosswalkSignalState({ junctionSignal: null, approachSignal: null }) === 'unknown' &&
  crosswalkSignalState({ junctionSignal: true, approachSignal: true }) === 'signalized',
  '未確定→信号あり確定で信号付きになる')

// ---- 純粋関数: ダイヤマーク表示 ----
const base: CrosswalkDiamondInput = {
  hasCrosswalk: true, signalState: 'unsignalized', stopM: 10, edgeLengthM: 150, arrowAllowed: true,
}
assert(shouldDrawCrosswalkDiamond(base), '無信号×横断歩道ありは表示')
assert(crosswalkDiamondCount(base, 2) === 2, '無信号×横断歩道ありは流入2車線ぶん表示')
assert(crosswalkDiamondCount(base, 1) === 1, '無信号×横断歩道ありは流入1車線ぶん表示')
assert(!shouldDrawCrosswalkDiamond({ ...base, signalState: 'signalized' }), '信号あり×横断歩道ありは0')
assert(crosswalkDiamondCount({ ...base, signalState: 'signalized' }, 3) === 0, '信号ありは車線数によらず0')
assert(!shouldDrawCrosswalkDiamond({ ...base, hasCrosswalk: false }), '横断歩道なしは0')
assert(!shouldDrawCrosswalkDiamond({ ...base, signalState: 'unknown' }), '信号有無が未確定なら0')
assert(!shouldDrawCrosswalkDiamond({ ...base, edgeLengthM: 48 }), '短い区間（stop+38 が収まらない）は0')
assert(shouldDrawCrosswalkDiamond({ ...base, edgeLengthM: 49 }), 'stop+38 が収まる区間は表示（従来の距離条件）')
assert(!shouldDrawCrosswalkDiamond({ ...base, arrowAllowed: false }), '矢印条件を満たさなければ0（既存条件維持）')
assert(!shouldDrawCrosswalkDiamond({ ...base, stopM: NaN }), '停止線がなければ0')

// ---- 合成ネットワーク: junctionsOf の腕から RoadBuilder と同じ材料で数える ----
interface Opts { oneway?: boolean }
function makeNet(
  roads: { pts: [number, number][]; kind: EdgeData['kind']; lanes: number; opts?: Opts }[],
  points: { kind: 'traffic_signals'; x: number; z: number }[] = [],
): RoadNetwork {
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  const edges: EdgeData[] = roads.map((r, i) => ({
    id: i,
    from: nodeOf(r.pts[0][0], r.pts[0][1]),
    to: nodeOf(r.pts[r.pts.length - 1][0], r.pts[r.pts.length - 1][1]),
    pts: r.pts.flatMap(([x, z]) => [x, 0, z]),
    lanes: r.lanes, width: r.lanes * 3.5, limit: 40, kind: r.kind,
    link: false, oneway: r.opts?.oneway ?? false, bridge: false, tunnel: false, next: [],
  }))
  return new RoadNetwork({ edges, points } as unknown as NetworkData)
}

/** RoadBuilder.buildCrossing と同じ進入エッジ解決（始点側の腕では逆向きエッジ） */
function approachOf(net: RoadNetwork, a: JunctionArm) {
  const e = a.edge
  const revId = e.reverseId >= 0 ? e.reverseId : e.reverseOf
  return a.atStart ? (revId >= 0 ? net.allEdgeById(revId) ?? null : null) : e
}

function diamondInput(net: RoadNetwork, j: Junction, a: JunctionArm, hasCrosswalk = a.cw1 > a.cw0): CrosswalkDiamondInput {
  const approach = approachOf(net, a)
  return {
    hasCrosswalk,
    signalState: crosswalkSignalState({
      junctionSignal: j.signal,
      midblock: j.midblock,
      approachSignal: approach ? approach.signal >= 0 : null,
      approachInnerSignal: approach?.innerSignal ?? false,
    }),
    stopM: a.stop,
    edgeLengthM: a.edge.length,
    arrowAllowed: true, // 合成条件では直進流出あり（矢印条件自体は純粋関数側で検証）
  }
}

/** 旧条件（横断歩道あり＋距離だけ）と新条件の腕数を数える */
function countArms(net: RoadNetwork): { cross: number; oldDiamond: number; newDiamond: number; arms: string[] } {
  let cross = 0, oldDiamond = 0, newDiamond = 0
  const arms: string[] = []
  for (const j of junctionsOf(net).junctions) {
    for (const a of j.arms) {
      const hasCrosswalk = a.cw1 > a.cw0
      if (hasCrosswalk) cross++
      const old = hasCrosswalk && !Number.isNaN(a.stop) && a.stop + 38 < a.edge.length
      const next = shouldDrawCrosswalkDiamond(diamondInput(net, j, a))
      if (old) oldDiamond++
      if (next) newDiamond++
      if (hasCrosswalk) {
        arms.push(`edge=${a.edge.id} atStart=${a.atStart} signal=${j.signal} midblock=${j.midblock} old=${old ? 1 : 0} new=${next ? 1 : 0}`)
      }
    }
  }
  return { cross, oldDiamond, newDiamond, arms }
}

const crossRoads = [
  { pts: [[-150, 0], [0, 0]] as [number, number][], kind: 'trunk' as const, lanes: 4 },
  { pts: [[0, 0], [150, 0]] as [number, number][], kind: 'trunk' as const, lanes: 4 },
  { pts: [[0, -150], [0, 0]] as [number, number][], kind: 'tertiary' as const, lanes: 2 },
  { pts: [[0, 0], [0, 150]] as [number, number][], kind: 'tertiary' as const, lanes: 2 },
]

// 信号付き十字路（逆向き進入の腕 atStart=true を含む）: 旧4腕 → 新0腕
{
  const net = makeNet(crossRoads, [{ kind: 'traffic_signals', x: 0, z: 0 }])
  const r = countArms(net)
  console.log(`  signalized cross arms: ${r.arms.join(' / ')}`)
  assert(r.cross === 4 && r.oldDiamond === 4, `信号付き十字路は旧条件で4腕に誤表示（cross=${r.cross} old=${r.oldDiamond}）`)
  assert(r.newDiamond === 0, '信号付き十字路は新条件で0腕（逆向き進入の腕も含む）')
}

// 単独の押しボタン式（道路途中の信号付き横断歩道）: 旧2腕 → 新0腕
{
  const net = makeNet([
    { pts: [[-150, 0], [0, 0]], kind: 'primary', lanes: 2 },
    { pts: [[0, 0], [150, 0]], kind: 'primary', lanes: 2 },
  ], [{ kind: 'traffic_signals', x: 0, z: 0 }])
  const r = countArms(net)
  console.log(`  midblock arms: ${r.arms.join(' / ')}`)
  assert(r.cross === 2 && r.oldDiamond === 2, `押しボタン式は旧条件で2腕に誤表示（cross=${r.cross} old=${r.oldDiamond}）`)
  assert(r.newDiamond === 0, '押しボタン式は新条件で0腕')
}

// 無信号十字路: 現行生成では横断歩道自体が引かれないため0腕。
// 将来無信号横断歩道が生成された場合に備え、同じ腕に横断歩道があると仮定すると表示されることも確かめる
{
  const net = makeNet(crossRoads)
  const r = countArms(net)
  assert(r.cross === 0 && r.newDiamond === 0,
    `無信号十字路は現行生成で横断歩道なし・ダイヤ0（cross=${r.cross}）`)
  let hypothetical = 0
  for (const j of junctionsOf(net).junctions) {
    for (const a of j.arms) {
      // 停止線のある腕だけ（格下道路の入口）。横断歩道があると仮定した将来形
      if (Number.isNaN(a.stop)) continue
      if (shouldDrawCrosswalkDiamond(diamondInput(net, j, a, true))) hypothetical++
    }
  }
  assert(hypothetical > 0, `無信号横断歩道が生成される将来形では予告が残る（${hypothetical}腕）`)
}

// 隣接交差点: 信号付き十字路の先300mに無信号十字路。隣の信号で無信号側を誤判定しない
{
  const net = makeNet([
    { pts: [[-150, 0], [0, 0]], kind: 'trunk', lanes: 4 },
    { pts: [[0, 0], [300, 0]], kind: 'trunk', lanes: 4 },
    { pts: [[300, 0], [450, 0]], kind: 'trunk', lanes: 4 },
    { pts: [[0, -150], [0, 0]], kind: 'tertiary', lanes: 2 },
    { pts: [[0, 0], [0, 150]], kind: 'tertiary', lanes: 2 },
    { pts: [[300, -150], [300, 0]], kind: 'tertiary', lanes: 2 },
    { pts: [[300, 0], [300, 150]], kind: 'tertiary', lanes: 2 },
  ], [{ kind: 'traffic_signals', x: 0, z: 0 }])
  const js = junctionsOf(net).junctions
  const signalized = js.filter((j) => j.signal)
  const unsignalized = js.filter((j) => !j.signal)
  assert(signalized.length === 1 && unsignalized.length === 1,
    `隣接交差点は信号付き1・無信号1に分かれる（${js.length}交差点）`)
  const r = countArms(net)
  assert(r.newDiamond === 0, '隣接交差点でも信号付き側のダイヤは0')
  // 無信号側の腕は、隣に信号付き交差点があっても無信号と確定する
  let unsigStates = 0
  for (const j of unsignalized) {
    for (const a of j.arms) {
      if (diamondInput(net, j, a, true).signalState === 'unsignalized') unsigStates++
    }
  }
  assert(unsigStates > 0, `隣接信号があっても無信号側の腕は無信号と判定（${unsigStates}腕）`)
}

// 分割交差点（上下線が分かれた道路×南北道路、信号2点）: 信号付きとして0腕
{
  const net = makeNet([
    { pts: [[-180, -6], [0, -6]], kind: 'trunk', lanes: 2, opts: { oneway: true } },
    { pts: [[0, -6], [180, -6]], kind: 'trunk', lanes: 2, opts: { oneway: true } },
    { pts: [[180, 6], [0, 6]], kind: 'trunk', lanes: 2, opts: { oneway: true } },
    { pts: [[0, 6], [-180, 6]], kind: 'trunk', lanes: 2, opts: { oneway: true } },
    { pts: [[0, -150], [0, -6]], kind: 'tertiary', lanes: 2 },
    { pts: [[0, -6], [0, 6]], kind: 'tertiary', lanes: 2 },
    { pts: [[0, 6], [0, 150]], kind: 'tertiary', lanes: 2 },
  ], [
    { kind: 'traffic_signals', x: 0, z: -6 },
    { kind: 'traffic_signals', x: 0, z: 6 },
  ])
  const r = countArms(net)
  console.log(`  split junction arms: ${r.arms.join(' / ')}`)
  assert(r.cross > 0 && r.newDiamond === 0,
    `分割交差点は横断歩道${r.cross}腕・ダイヤ0腕（内側の信号含む）`)
}

// ---- 路面生成への接続（RoadBuilder が判定関数を通す配線の静的確認） ----
{
  const src = readFileSync(
    new URL('../apps/client/src/game/world/RoadBuilder.ts', import.meta.url), 'utf8',
  )
  assert(src.includes("from './roadMarkings/crosswalkDiamond.ts'"), 'RoadBuilder が crosswalkDiamond を import')
  assert(src.includes('this.buildCrossing(a, j)'), 'RoadBuilder が腕の属する交差点を buildCrossing へ渡す')
  assert(src.includes('shouldDrawCrosswalkDiamond({'), 'RoadBuilder のダイヤ描画が判定関数を通る')
  assert(src.includes('approachSignal: approach ? approach.signal >= 0 : null'),
    '進入エッジ未解決は未確定（null）として描かない')
  assert(!src.includes('if (cross && a.stop + 38 < e.length)'), '旧条件（信号条件なし）が残っていない')
}

console.log(`all OK (${passed} assertions)`)
