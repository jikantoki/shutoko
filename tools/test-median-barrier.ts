/**
 * 対向車線への中央バリア（RoadLayout の barrierL/barrierR）の合成ネットワーク検証。
 *
 * 上下線が平面上で重なる区間（2層構造・重層トンネルで中心線が数mしか離れていない所）では
 * 中央の壁が両方向の車線の中に立つため消してあり、そのままだと対向車線へ突っ込めてしまう
 * （2026-12-23 ユーザー報告。実データでは両側の壁が無い区間が約13kmあった）。
 * バリアは上下線の境目に置く境界で、PlayerCar が車の中心の越えを止める。
 *
 * 使い方: node --experimental-transform-types tools/test-median-barrier.ts
 * （RoadLayout がコンストラクタのパラメータプロパティを使うため型変換が要る）
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'
import { RoadLayout } from '../apps/client/src/game/world/RoadLayout.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

interface Opts { link?: boolean; tunnel?: boolean; bridge?: boolean; y?: number; width?: number }
function makeNet(build: (road: (pts: [number, number][], lanes: number, opts?: Opts) => number) => void): RoadNetwork {
  const edges: EdgeData[] = []
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  let id = 0
  const road = (pts: [number, number][], lanes: number, opts: Opts = {}): number => {
    const e: EdgeData = {
      id: id++,
      from: nodeOf(pts[0][0], pts[0][1]),
      to: nodeOf(pts[pts.length - 1][0], pts[pts.length - 1][1]),
      pts: pts.flatMap(([x, z]) => [x, opts.y ?? 20, z]),
      lanes, width: opts.width ?? 9.5, limit: 60, kind: 'motorway',
      link: opts.link ?? false, oneway: true,
      bridge: opts.bridge ?? true, tunnel: opts.tunnel ?? false, next: [],
    }
    edges.push(e)
    return e.id
  }
  build(road)
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}

/** 北向き（z が減る向き）の本線と、その右（東）に対向の南向き本線を置く */
function pairNet(centerDist: number, opts: Opts = {}): { net: RoadNetwork; layout: RoadLayout } {
  const pts: [number, number][] = []
  for (let z = 300; z >= -300; z -= 10) pts.push([0, z])
  const net = makeNet((road) => {
    road(pts, 2, opts)
    road(pts.map(([x, z]) => [x + centerDist, -z] as [number, number]), 2, opts)
  })
  return { net, layout: new RoadLayout(net) }
}

const midBarrier = (layout: RoadLayout, net: RoadNetwork, id: number) => {
  const e = net.edges[id]
  const lay = layout.get(e)!
  const i = Math.floor(e.pointCount / 2)
  return { barR: lay.barrierR[i], wallR: lay.wallR[i], peer: lay.barrierPeerR[i] }
}

// 中心線が5mしか離れていない（路面が重なる）区間: 壁は消えるがバリアは境目（2.5m）に立つ
{
  const { net, layout } = pairNet(5)
  const a = midBarrier(layout, net, 0)
  const b = midBarrier(layout, net, 1)
  check('重なる上下線では中央の壁が消えている（前提）', Number.isNaN(a.wallR))
  check('重なる上下線の境目にバリアが立つ', Math.abs(a.barR - 2.5) < 0.01)
  check('相手側にも同じ境目にバリアが立つ', Math.abs(b.barR - 2.5) < 0.01)
  check('バリアの相手が対向車線を指す', a.peer === 1 && b.peer === 0)
  const lay = layout.get(net.edges[0])!
  const set = [...lay.barrierR].filter((v) => !Number.isNaN(v)).length
  check('バリアが区間を通して連続する（端の1頂点だけ欠けても埋まる）', set >= net.edges[0].pointCount - 2)
}

// 中心線が2.7m（重層でほぼ真上に重なる）でもバリアは境目に立つ
{
  const { net, layout } = pairNet(2.7)
  const a = midBarrier(layout, net, 0)
  check('ほぼ真上に重なる上下線でもバリアが立つ', Math.abs(a.barR - 1.35) < 0.01)
}

// トンネル（重層トンネル）でもバリアが立つ
{
  const { net, layout } = pairNet(5, { tunnel: true, bridge: false, y: -10 })
  const a = midBarrier(layout, net, 0)
  check('トンネルでもバリアが立つ', Math.abs(a.barR - 2.5) < 0.01)
}

// 通常の分離（中心線11m、すき間1.5m）でもバリアは分離帯の真ん中に立つ
{
  const { net, layout } = pairNet(11)
  const a = midBarrier(layout, net, 0)
  check('通常分離ではバリアが分離帯の真ん中に立つ', Math.abs(a.barR - 5.5) < 0.01)
  check('通常分離では中央の壁も残る', !Number.isNaN(a.wallR))
}

// 上下に分かれている（高さが6m違う）所にはバリアを置かない
{
  const pts: [number, number][] = []
  for (let z = 300; z >= -300; z -= 10) pts.push([0, z])
  const net = makeNet((road) => {
    road(pts, 2, { y: 20 })
    road(pts.map(([x, z]) => [x + 5, -z] as [number, number]), 2, { y: 26 })
  })
  const layout = new RoadLayout(net)
  const a = midBarrier(layout, net, 0)
  check('高さが分かれている所にはバリアを置かない', Number.isNaN(a.barR))
}

// すき間が広い（中心線20m）所にはバリアを置かない
{
  const { net, layout } = pairNet(20)
  const a = midBarrier(layout, net, 0)
  check('すき間が広い所にはバリアを置かない', Number.isNaN(a.barR))
}

// 同じ向きの並行道路（分岐・合流）にはバリアを置かない
{
  const pts: [number, number][] = []
  for (let z = 300; z >= -300; z -= 10) pts.push([0, z])
  const net = makeNet((road) => {
    road(pts, 2)
    road(pts.map(([x, z]) => [x + 5, z] as [number, number]), 1, { link: true })
  })
  const layout = new RoadLayout(net)
  const a = midBarrier(layout, net, 0)
  check('同じ向きの並行道路にはバリアを置かない', Number.isNaN(a.barR))
}

if (fail) {
  console.log(`${fail}件失敗`)
  process.exit(1)
}
console.log('全て合格')
