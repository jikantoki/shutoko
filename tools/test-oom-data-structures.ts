/**
 * Android OOM 対策（項目9・10・15: 常駐データ構造）の合成ネットワークでの検証。
 * RoadIndex の CSR 化、NearestRoadIndex / EdgeGrid の共有・型付き配列化、
 * 交差点データの SoA 化、Edge の既定値プロパティ削減、逆向きエッジ生成が
 * 従来と同じ結果になることを確認する（実データなし）。
 *
 * 使い方: node tools/test-oom-data-structures.ts
 */
import {
  RoadNetwork,
  junctionsOf,
  stopLinesOf,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'
import { RoadIndex } from '../apps/client/src/game/world/RoadIndex.ts'
import { NearestRoadIndex, releaseNearestRoadIndex } from '../apps/client/src/game/world/nearestRoad.ts'
import { EdgeGrid } from '../apps/client/src/game/ui/edgeGrid.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 十字路（信号あり）＋斜めの生活道路＋高架の首都高
function makeData(): NetworkData {
  const edge = (
    id: number, from: number, to: number, pts: number[],
    kind: EdgeData['kind'], extra: Partial<EdgeData> = {},
  ): EdgeData => ({
    id, from, to, pts, lanes: 2, width: 7, limit: 40, kind,
    link: false, oneway: false, bridge: false, tunnel: false, next: [], ...extra,
  })
  const edges: EdgeData[] = [
    edge(0, 1, 2, [-100, 0, 0, 0, 0, 0], 'primary', { name: '東西通り' }),
    edge(1, 2, 3, [0, 0, 0, 100, 0, 0], 'primary', { name: '東西通り' }),
    edge(2, 4, 2, [0, 0, -100, 0, 0, 0], 'secondary'),
    edge(3, 2, 5, [0, 0, 0, 0, 0, 100], 'secondary'),
    edge(4, 6, 7, [-80, 0, 80, -20, 0, 20], 'residential', { width: 4, lanes: 1, limit: 30 }),
    edge(5, 8, 9, [-100, 10, 50, 100, 10, 50], 'motorway', {
      oneway: true, bridge: true, lanes: 3, width: 11, limit: 60, ref: 'C1',
    }),
    edge(6, 10, 11, [200, 0, 200, 260, 0, 200], 'service', { width: 3, lanes: 1, limit: 20, np: 1 }),
  ]
  return {
    version: 1,
    origin: { lat: 35.68, lon: 139.76 },
    edges,
    points: [{ kind: 'traffic_signals', x: 0, z: 0 }],
  }
}

const net = new RoadNetwork(makeData())

// ---- Edge の既定値（prototype から読む。値は従来どおり） ----
{
  const e = net.edges[2] // 無名・規制なしの一般道
  check('Edge既定値: name/ref/dest は空', e.name === '' && e.ref === '' && e.dest === '')
  check('Edge既定値: link/bridge/tunnel/oneway は false', !e.link && !e.bridge && !e.tunnel && !e.oneway)
  check('Edge既定値: 規制なし', e.noParking === 0 && e.busLane === 0 && !e.noUturn && e.limitSrc === 0)
  check('Edge既定値: taper は null', e.taperStart === null && e.taperEnd === null)
  check('Edge既定値: turnBans は空', e.turnBans.length === 0 && !e.banned(0, 12))
  const mw = net.edges[5]
  check('Edge非既定値: 首都高の属性', mw.oneway && mw.bridge && mw.ref === 'C1' && mw.sim)
  check('Edge既定値: 既定値の項目は自前プロパティに無い',
    !Object.prototype.hasOwnProperty.call(e, 'name') && !Object.prototype.hasOwnProperty.call(e, 'taperStart'))
  // 後から代入すればその値が読める（信号割当などと同じ経路）
  const e0 = net.edges[0]
  check('Edge: 信号が付いている', e0.signal === 0 || e0.signal === 1, `signal=${e0.signal}`)
}

// ---- 逆向きエッジ（元の Edge から生成。形と属性が従来どおり） ----
{
  const orig = net.edges[0]
  const rev = net.allEdges[orig.reverseId]
  check('逆向き: reverseOf / reverseId が対', rev.reverseOf === orig.id && orig.reverseId === rev.id)
  check('逆向き: from/to が入れ替わる', rev.from === orig.to && rev.to === orig.from)
  check('逆向き: 折れ線が逆順', rev.xs[0] === orig.xs[orig.pointCount - 1] && rev.xs[rev.pointCount - 1] === orig.xs[0])
  check('逆向き: 属性が同じ', rev.name === orig.name && rev.width === orig.width && rev.kind === orig.kind)
  const svc = net.edges[6]
  const svcRev = net.allEdges[svc.reverseId]
  check('逆向き: 駐車禁止が引き継がれる', svcRev.noParking === 1)
  // つながり: 十字路の中心では直進・左右折の行き先があり、Uターンは含まれない
  const intoCenter = net.allEdges.filter((e) => e.to === 2 && e.kind !== 'motorway')
  check('つながり: 中心へ入るエッジに行き先がある', intoCenter.every((e) => e.next.length >= 2),
    intoCenter.map((e) => `${e.id}:${e.next.length}`).join(','))
  check('つながり: Uターン先を含まない',
    intoCenter.every((e) => e.next.every((id) => !(net.allEdges[id].from === e.to && net.allEdges[id].to === e.from))))
}

// ---- 交差点データの SoA 化 ----
{
  const J = junctionsOf(net)
  check('交差点: 中心の交差点がある', J.junctions.some((j) => Math.hypot(j.x, j.z) < 1 && j.signal))
  const center = J.junctions.find((j) => Math.hypot(j.x, j.z) < 1)!
  check('交差点: ring/corners は Float32Array', center.ring instanceof Float32Array && center.corners instanceof Float32Array)
  check('交差点: 床の多角形がある', center.ring.length >= 9, `${center.ring.length / 3}点`)
  check('交差点: 腕が4本以上', center.arms.length >= 4, `${center.arms.length}本`)
  check('交差点: 腕の値が読める', center.arms.every((a) => a.hw > 0 && a.mouth >= 0 && a.edge.pointCount >= 2))
  check('交差点: 信号ありでは横断歩道と停止線がある',
    center.arms.some((a) => a.cw1 > a.cw0) && center.arms.some((a) => !Number.isNaN(a.stop)))
  // ビューは読むたびに作り直されるが値は同じ
  const arms1 = center.arms
  const arms2 = center.arms
  check('交差点: 腕ビューは毎回新しいが値が同じ',
    arms1 !== arms2 && arms1.length === arms2.length && arms1[0].mouth === arms2[0].mouth && arms1[0].edge === arms2[0].edge)
  check('判定: 中心は床の中', J.contains(0, 0) && J.containsJunction(0, 0))
  check('判定: 高さが合えば床の中、離れれば外', J.containsJunctionAt(0, 0, 0) && !J.containsJunctionAt(0, 0, 20))
  check('判定: 遠くは床の外', !J.contains(500, 500) && !J.containsJunctionAt(500, 500, 0))
  check('判定: 横断歩道の上は contains に入る', center.arms.some((a) => {
    if (a.cw1 <= a.cw0) return false
    const s = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    net.sample(a.edge, a.atStart ? (a.cw0 + a.cw1) / 2 : a.edge.length - (a.cw0 + a.cw1) / 2, 0, s)
    return J.contains(s.x, s.z)
  }))
  check('停止線: 全エッジ分ある', J.stopEnd.length === net.allEdges.length && J.trimStart.length === net.edges.length)
  // 停止線だけの経路（サーバー用）が同じ値になる
  const net2 = new RoadNetwork(makeData())
  const stop2 = stopLinesOf(net2)
  check('停止線: stopLinesOf と junctionsOf で同じ',
    stop2.length === J.stopEnd.length && stop2.every((v, i) => v === J.stopEnd[i]))
}

// ---- RoadIndex の CSR 化 ----
{
  const index = new RoadIndex(net)
  const hit = index.query(10, 0, 0)
  check('RoadIndex: 路面が引ける', !!hit && Math.abs(hit.y) < 0.01 && hit.edge.name === '東西通り')
  const hitMw = index.query(50, 50, 10)
  check('RoadIndex: 高架の路面が引ける', !!hitMw && hitMw.edge.kind === 'motorway' && Math.abs(hitMw.y - 10) < 0.01)
  check('RoadIndex: 高さが離れた路面は拾わない', index.query(50, 50, 0) === null)
  check('RoadIndex: 道路のない所は null', index.query(500, 500, 0) === null)
  check('RoadIndex: 交差点の床判定', index.inJunctionFloor(0, 0, 0) && !index.inJunctionFloor(0, 0, 20))
  // segmentsAt の中身が、素朴な全走査（升目に入る区間）と一致する
  const CELL = 32
  const brute = (x: number, z: number) => {
    const out: string[] = []
    net.edges.forEach((e, ei) => {
      const pad = e.width / 2 + 1
      for (let i = 0; i < e.pointCount - 1; i++) {
        const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL)
        const x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL)
        const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL)
        const z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL)
        if (Math.floor(x / CELL) >= x0 && Math.floor(x / CELL) <= x1 &&
          Math.floor(z / CELL) >= z0 && Math.floor(z / CELL) <= z1) out.push(`${ei},${i}`)
      }
    })
    return out
  }
  for (const [x, z] of [[10, 0], [0, 0], [-50, 30], [50, 50], [230, 200]] as const) {
    const list = index.segmentsAt(x, z)
    const got: string[] = []
    if (list) for (let k = 0; k < list.length; k += 2) got.push(`${list[k]},${list[k + 1]}`)
    check(`RoadIndex: segmentsAt(${x},${z}) が全走査と一致（順序含む）`,
      JSON.stringify(got) === JSON.stringify(brute(x, z)), `${got.length}件`)
  }
  check('RoadIndex: 範囲外の升目は undefined', index.segmentsAt(10000, 10000) === undefined)
}

// ---- NearestRoadIndex の共有・型付き配列化 ----
{
  const a = new NearestRoadIndex(net)
  const b = new NearestRoadIndex(net)
  check('NearestRoad: 同じ道路網では共有される', a === b)
  const hit = a.query(25, 5) // 点は25mごとなので x=25 の点が最寄り
  check('NearestRoad: 近い道路が引ける', !!hit && Math.abs(hit.z) < 0.01 && Math.abs(hit.dist - 5) < 0.01,
    hit ? `dist=${hit.dist.toFixed(2)}` : 'null')
  check('NearestRoad: 首都高は対象外', (() => {
    const h = a.query(25, 52)
    return !!h && h.dist > 10 // z=50 の首都高の点（距離2）ではなく一般道の点が返る
  })())
  check('NearestRoad: 遠くは null', a.query(5000, 5000) === null)
  releaseNearestRoadIndex(net)
  const c = new NearestRoadIndex(net)
  check('NearestRoad: 手放した後は作り直す', c !== a && !!c.query(25, 5))
  check('NearestRoad: 手放した後も保持中の参照は使える', !!a.query(25, 5))
  releaseNearestRoadIndex(net)
}

// ---- EdgeGrid の CSR 化・共有 ----
{
  const a = new EdgeGrid(net)
  const b = new EdgeGrid(net)
  check('EdgeGrid: 同じ道路網では共有される', a === b)
  const near = a.query(0, 0, 60)
  const ids = near.map((e) => e.id)
  check('EdgeGrid: 近くの道路が重複なく返る', new Set(ids).size === ids.length && ids.includes(0) && ids.includes(2),
    ids.join(','))
  check('EdgeGrid: 範囲外は空', a.query(10000, 10000, 100).length === 0)
  const again = a.query(0, 0, 60).map((e) => e.id)
  check('EdgeGrid: 繰り返し引いても同じ', JSON.stringify(again) === JSON.stringify(ids))
}

console.log(failures ? `\n${failures}件 NG` : '\n全て OK')
process.exit(failures ? 1 : 0)
