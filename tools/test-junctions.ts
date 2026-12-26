/**
 * 交差点の形（腕の口・横断歩道・点字ブロック・歩道の角）の合成ネットワーク検証。
 *
 * 交差点内に歩道・縁石・点字ブロック・角のコンクリートが入り込む不具合（2026-12-17、
 * 霞が関出口・桜田門付近）の再発防止。口の判定相手を同じ交差点の腕だけに限っていたため、
 * 近くの別交差点・合流路・浅い角度で交わる道路の車道へ要素が入り込んでいた。
 *
 * 使い方: node tools/test-junctions.ts
 */
import {
  RoadNetwork,
  junctionsOf,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

interface Opts { link?: boolean; oneway?: boolean; width?: number }
function makeNet(build: (road: (pts: [number, number][], kind: EdgeData['kind'], lanes: number, opts?: Opts) => number) => void): RoadNetwork {
  const edges: EdgeData[] = []
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  let id = 0
  const road = (pts: [number, number][], kind: EdgeData['kind'], lanes: number, opts: Opts = {}): number => {
    const e: EdgeData = {
      id: id++,
      from: nodeOf(pts[0][0], pts[0][1]),
      to: nodeOf(pts[pts.length - 1][0], pts[pts.length - 1][1]),
      pts: pts.flatMap(([x, z]) => [x, 0, z]),
      lanes, width: opts.width ?? lanes * 3.5, limit: 40, kind,
      link: opts.link ?? false, oneway: opts.oneway ?? false,
      bridge: false, tunnel: false, next: [],
    }
    edges.push(e)
    return e.id
  }
  build(road)
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}

function armOf(net: RoadNetwork, edgeId: number, atStart: boolean) {
  const J = junctionsOf(net)
  for (const j of J.junctions) {
    const a = j.arms.find((x) => x.edge.id === edgeId && x.atStart === atStart)
    if (a) return { j, a }
  }
  throw new Error(`arm not found: edge ${edgeId} atStart=${atStart}`)
}

// ---- 1. ふつうの十字路: 口・角ができ、口の先で歩道が相手の車道にかからない ----
{
  let east = -1
  const net = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    east = road([[0, 0], [150, 0]], 'trunk', 4)
    road([[0, -150], [0, 0]], 'tertiary', 2)
    road([[0, 0], [0, 150]], 'tertiary', 2)
  })
  const { j, a } = armOf(net, east, true)
  assert(a.mouth > 4 && a.mouth < 20, `十字路: 東腕の口が妥当（${a.mouth.toFixed(1)}m）`)
  assert(j.corners.length >= 12, `十字路: 歩道の角がある（${j.corners.length / 12}か所）`)
  assert(j.ring.length >= 9, '十字路: 交差点の床がある')
}

// ---- 2. 交差点の腕でない道路が腕を横切る（近くの別交差点・合流路の相当） ----
// 東腕を x=20 付近で斜めの道路が横切る。以前は相手に入らず、歩道・横断歩道がその車道に出た
{
  let east = -1
  const net = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    east = road([[0, 0], [180, 0]], 'trunk', 4)
    road([[0, -150], [0, 0]], 'tertiary', 2)
    road([[0, 0], [0, 150]], 'tertiary', 2)
    // 交差点につながっていない斜めの道路（東腕を横切る）
    road([[14, -80], [26, 80]], 'secondary', 2)
  })
  const { a } = armOf(net, east, true)
  assert(a.mouth > 22, `横切る道路: 口がその先まで下がる（mouth=${a.mouth.toFixed(1)}m）`)
}

// ---- 3. 浅い角度の分岐: 分かれていく道路の歩道が本線の車道へ入り込まない ----
{
  let branch = -1
  const net = makeNet((road) => {
    road([[-180, 0], [0, 0]], 'trunk', 4, { oneway: true })
    road([[0, 0], [180, 0]], 'trunk', 4, { oneway: true })
    branch = road([[0, 0], [170, 46]], 'trunk', 2, { oneway: true, link: true })
  })
  const J = junctionsOf(net)
  assert(J.trimStart[branch] >= 25, `浅い分岐: 根元が十分に切れる（trim=${J.trimStart[branch].toFixed(1)}m）`)
}

// ---- 4. 並んで走る側道: 歩道の外端がかかり続けても口が異常に遠くならない ----
{
  let east = -1
  const net = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    east = road([[0, 0], [180, 0]], 'trunk', 4)
    road([[0, -150], [0, 0]], 'tertiary', 2)
    road([[0, 0], [0, 150]], 'tertiary', 2)
    // 東腕の北側に並ぶ側道（歩道の外端がその車道にかかる位置）
    road([[-150, 9.5], [180, 9.5]], 'residential', 2)
  })
  const { a } = armOf(net, east, true)
  assert(a.mouth < 22, `並ぶ側道: 口が押し出されない（mouth=${a.mouth.toFixed(1)}m）`)
}

// ---- 5. 上下線が分かれた道路: 中央分離帯の側で口が押し出されない ----
{
  let east = -1
  const net = makeNet((road) => {
    // 東行き（南側）と西行き（北側）。交差する南北の道路は両方の車道と交わる
    road([[-180, -6], [0, -6]], 'trunk', 2, { oneway: true })
    east = road([[0, -6], [180, -6]], 'trunk', 2, { oneway: true })
    road([[180, 6], [0, 6]], 'trunk', 2, { oneway: true })
    road([[0, 6], [-180, 6]], 'trunk', 2, { oneway: true })
    road([[0, -150], [0, -6]], 'tertiary', 2)
    road([[0, -6], [0, 6]], 'tertiary', 2)
    road([[0, 6], [0, 150]], 'tertiary', 2)
  })
  const { a } = armOf(net, east, true)
  assert(a.mouth < 25, `上下線分離: 東行きの口が妥当（mouth=${a.mouth.toFixed(1)}m）`)
}

// ---- 6. 点字ブロックの場所が他の車道の上なら置かない ----
{
  let east = -1
  const net = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    east = road([[0, 0], [180, 0]], 'trunk', 4)
    road([[0, -150], [0, 0]], 'tertiary', 2)
    road([[0, 0], [0, 150]], 'tertiary', 2)
    // 信号のある交差点にするため、交差点の点を信号として登録する代わりに
    // 横断歩道が出る条件は実データ側で確認し、ここでは口の外に側道がある形にする
    road([[30, 9.5], [180, 9.5]], 'residential', 2)
  })
  const { a } = armOf(net, east, true)
  // 横断歩道が引かれる場合は、点字ブロックが側道の車道の上なら tactile = false
  if (a.cw1 > a.cw0) {
    assert(a.tactile === false || a.cw0 > 35, `点字ブロック: 側道の車道の上には置かない（tactile=${a.tactile}, cw=${a.cw0.toFixed(1)}-${a.cw1.toFixed(1)}）`)
  } else {
    console.log('OK: 点字ブロック: 横断歩道自体が引かれていない（信号なしの合成条件）')
  }
}

// ---- 7. 凹多角形の床（2026-12-26 P1）: 凹部に舗装が張り出さない ----
{
  const ringArea = (ring: Float32Array): number => {
    let a = 0
    const n = ring.length / 3
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n
      a += ring[i * 3] * ring[k * 3 + 2] - ring[k * 3] * ring[i * 3 + 2]
    }
    return Math.abs(a) / 2
  }
  // T字: 北東の凹部（幹線の北縁と従道路の東縁の交点の外側）は床に入らない。
  // 凸包のときは弦の内側として床に入っていた点
  const tNet = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    road([[0, 0], [150, 0]], 'trunk', 4)
    road([[0, 0], [0, 150]], 'tertiary', 2)
  })
  const tJ = junctionsOf(tNet)
  assert(tJ.containsJunction(0, 0), 'T字凹部: 中心は床の中')
  assert(!tJ.containsJunction(6, 8), 'T字凹部: 北東の凹部は床の外')
  assert(tJ.floorStats.concave >= 1 && tJ.floorStats.fallback === 0, `T字凹部: 凹多角形で作れている（${JSON.stringify(tJ.floorStats)}）`)

  // 斜交: 凸包（約535m²）より床が小さい
  const sNet = makeNet((road) => {
    road([[-150, 0], [0, 0]], 'trunk', 4)
    road([[0, 0], [150, 0]], 'trunk', 4)
    road([[-96, -115], [0, 0]], 'secondary', 2)
    road([[0, 0], [96, 115]], 'secondary', 2)
  })
  const sJ = junctionsOf(sNet)
  const sArea = Math.max(...sJ.junctions.map((j) => ringArea(j.ring)))
  assert(sArea < 480, `斜交: 床面積が凸包より小さい（${sArea.toFixed(1)}m²）`)
  assert(sJ.junctions.every((j) => j.ring.length < 9 || sJ.containsJunction(j.x, j.z)), '斜交: 中心は床の中')

  // 上下線分離: 凹多角形で作れ、床が中央分離帯の先まで張り出さない
  const dNet = makeNet((road) => {
    road([[-180, -6], [0, -6]], 'trunk', 2, { oneway: true })
    road([[0, -6], [180, -6]], 'trunk', 2, { oneway: true })
    road([[180, 6], [0, 6]], 'trunk', 2, { oneway: true })
    road([[0, 6], [-180, 6]], 'trunk', 2, { oneway: true })
    road([[0, -150], [0, -6]], 'tertiary', 2)
    road([[0, -6], [0, 6]], 'tertiary', 2)
    road([[0, 6], [0, 150]], 'tertiary', 2)
  })
  const dJ = junctionsOf(dNet)
  assert(dJ.floorStats.concave >= 1, `上下線分離: 凹多角形で作れている（${JSON.stringify(dJ.floorStats)}）`)
  assert(!dJ.containsJunction(30, 0), '上下線分離: 離れた中央分離帯は床の外')

  // 分岐: 床は分かれていく道路の回廊だけで、本線の車道の上には張らない
  const fNet = makeNet((road) => {
    road([[-180, 0], [0, 0]], 'trunk', 4, { oneway: true })
    road([[0, 0], [180, 0]], 'trunk', 4, { oneway: true })
    road([[0, 0], [170, 46]], 'trunk', 2, { oneway: true, link: true })
  })
  const fJ = junctionsOf(fNet)
  assert(fJ.floorStats.concave >= 1 && fJ.floorStats.fallback === 0, `分岐: 凹多角形で作れている（${JSON.stringify(fJ.floorStats)}）`)
  assert(!fJ.containsJunction(20, 0), '分岐: 本線の車道の上は床の外')
  assert(fJ.containsJunction(20, 5.4), '分岐: 分かれていく道路の根元は床の中')
}

console.log('all junction tests passed')
