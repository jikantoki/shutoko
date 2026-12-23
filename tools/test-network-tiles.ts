/**
 * 道路ネットワークのタイル分割・遅延読み込みの検証（合成データ）。
 * - 分割→全タイルマージで元のエッジ集合・points・turns が戻る
 * - 逆向きエッジID（rev）が全域構築と一致する
 * - 近傍タイル＋粗グラフの部分構築で、常駐外を指す next があっても落ちない
 * - ローダーの読み込み・破棄
 * 使い方: node tools/test-network-tiles.ts
 */
import {
  RoadNetwork, encodeNetwork, decodeNetwork, splitNetworkData, mergeNetworkData,
  NetworkTileLoader, networkTilesInRadius, junctionsOf, isMedianSide,
  type EdgeData, type NetworkData,
} from '../packages/shared/src/index.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 格子状の生活道路（対面通行）＋幹線＋首都高（一方通行、next付き）
function makeData(): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const add = (from: number, to: number, pts: number[], kind: EdgeData['kind'], extra: Partial<EdgeData> = {}) => {
    edges.push({
      id: id++, from, to, pts, lanes: 2, width: 7, limit: 40, kind,
      link: false, oneway: false, bridge: false, tunnel: false, next: [], ...extra,
    })
  }
  // 6km四方に1km間隔の格子（ノード番号は座標から）
  const node = (i: number, j: number) => j * 100 + i
  for (let j = 0; j <= 6; j++) {
    for (let i = 0; i < 6; i++) {
      add(node(i, j), node(i + 1, j), [i * 1000, 0, j * 1000, (i + 1) * 1000, 0, j * 1000],
        j === 3 ? 'primary' : 'residential', j === 3 ? { name: '幹線通り' } : {})
    }
  }
  for (let i = 0; i <= 6; i++) {
    for (let j = 0; j < 6; j++) {
      add(node(i, j), node(i, j + 1), [i * 1000, 0, j * 1000, i * 1000, 0, (j + 1) * 1000], 'residential')
    }
  }
  // 首都高（一方通行、next でつながる）
  const mw0 = id
  add(9001, 9002, [0, 10, 500, 3000, 10, 500], 'motorway', { oneway: true, name: '都心環状線', next: [mw0 + 1] })
  add(9002, 9003, [3000, 10, 500, 6000, 10, 500], 'motorway', { oneway: true, name: '都心環状線', next: [] })
  // 短すぎる対面通行（逆向きが作られない）
  add(9101, 9102, [100, 0, 100, 100.5, 0, 100], 'service')
  return {
    version: 1,
    origin: { lat: 35.68, lon: 139.76 },
    edges,
    points: [
      { kind: 'traffic_signals', x: 3000, z: 3000, name: '中央交差点' },
      { kind: 'stop', x: 1000, z: 1000 },
      { kind: 'motorway_junction', x: 3000, z: 500, name: 'JCT' },
    ],
    turns: [{ x: 3000, z: 3000, ax: 2900, az: 3000, ban: 'R' }],
  }
}

const data = makeData()
const full = new RoadNetwork(structuredClone(data))
const split = splitNetworkData(data, 2000)
check('manifest totalEdges', split.manifest.totalEdges === data.edges.length)
check('manifest totalAllEdges が全域構築と一致',
  split.manifest.totalAllEdges === full.allEdges.length,
  `${split.manifest.totalAllEdges} vs ${full.allEdges.length}`)
check('タイルが複数ある', split.tiles.size >= 9, `${split.tiles.size}タイル`)

// codec 往復（ノードID保持＋rev）
{
  const tile = [...split.tiles.values()].find((t) => t.edges.some((e) => e.rev !== undefined))!
  const back = decodeNetwork(encodeNetwork(tile, { preserveNodeIds: true }).buffer as ArrayBuffer)
  const orig = new Map(tile.edges.map((e) => [e.id, e]))
  const ok = back.edges.every((e) => {
    const o = orig.get(e.id)!
    return e.from === o.from && e.to === o.to && e.rev === o.rev
  })
  check('タイルbin往復で from/to/rev が保たれる', ok)
  // 従来形式（revなし）は今までどおり
  const plain = decodeNetwork(encodeNetwork(data).buffer as ArrayBuffer)
  check('従来encodeは rev を書かない', plain.edges.every((e) => e.rev === undefined))
}

// 全タイルマージで元に戻る
{
  const merged = mergeNetworkData(split.manifest, split.coarse, split.tiles.values())
  check('全タイルマージでエッジ集合が戻る',
    merged.edges.length === data.edges.length &&
    merged.edges.every((e, i) => e.id === data.edges[i].id))
  check('points が戻る', merged.points.length === data.points.length)
  check('turns が戻る', (merged.turns?.length ?? 0) === (data.turns?.length ?? 0))
  const net = new RoadNetwork(merged, {
    partial: true,
    totalEdges: split.manifest.totalEdges,
    totalAllEdges: split.manifest.totalAllEdges,
  })
  check('全タイル部分構築の allEdges 数が全域と一致', net.allEdges.length === full.allEdges.length)
  const revOk = full.allEdges.every((e) => {
    const o = net.allEdgeById(e.id)
    return o !== undefined && o.from === e.from && o.to === e.to && o.reverseOf === e.reverseOf
  })
  check('逆向き含め全有向エッジのID・向きが全域構築と一致', revOk)
}

// 近傍だけの部分構築
{
  const loader = new NetworkTileLoader(
    split.manifest,
    async (key) => split.tiles.get(key) ?? null,
    async () => split.coarse,
  )
  await loader.loadCoarse()
  const changed = await loader.ensureAround(3000, 3000, 1500)
  check('ensureAround で近傍タイルを読む', changed && loader.stats().residentTiles > 0,
    `${loader.stats().residentTiles}タイル/${loader.stats().residentEdges}エッジ`)
  const resident = loader.data()
  check('常駐エッジは全域より少ない', resident.edges.length < data.edges.length,
    `${resident.edges.length}/${data.edges.length}`)
  check('粗グラフ（幹線・首都高）は常駐外でも入っている',
    resident.edges.some((e) => e.kind === 'motorway' && e.pts[0] === 0) &&
    resident.edges.some((e) => e.name === '幹線通り'))
  const net = new RoadNetwork(resident, {
    partial: true,
    totalEdges: split.manifest.totalEdges,
    totalAllEdges: split.manifest.totalAllEdges,
  })
  check('部分構築が落ちない', net.edges.length === resident.edges.length)
  check('ID容量は全域分', net.edgeIdCapacity === split.manifest.totalEdges &&
    net.allEdgeIdCapacity === split.manifest.totalAllEdges)
  check('常駐外エッジは undefined', net.edgeById(0) === undefined || resident.edges.some((e) => e.id === 0))
  // 移動して破棄
  const before = loader.residentKeys()
  await loader.ensureAround(6000, 6000, 1000, 1200)
  const after = loader.residentKeys()
  check('遠ざかったタイルは破棄される',
    loader.stats().evictedTiles > 0 && after.length < before.length + 4,
    `evicted=${loader.stats().evictedTiles}`)
  check('半径判定', networkTilesInRadius(0, 0, 100, 2000).length === 4)
}

// 複数中心の常駐（地域再読み込み後の目的地まわり追加常駐）
{
  const loader = new NetworkTileLoader(
    split.manifest,
    async (key) => split.tiles.get(key) ?? null,
    async () => split.coarse,
  )
  await loader.loadCoarse()
  // 主中心（左下）＋離れた目的地（右上）の両方を常駐させる
  await loader.ensureAreas([
    { x: 500, z: 500, radius: 1200 },
    { x: 5500, z: 5500, radius: 700 },
  ])
  const keys = loader.residentKeys()
  check('ensureAreas で主中心と目的地の両タイルが残る',
    keys.includes('0_0') && keys.includes('2_2'), keys.join(','))
  const resident = loader.data()
  const net = new RoadNetwork(resident, {
    partial: true,
    totalEdges: split.manifest.totalEdges,
    totalAllEdges: split.manifest.totalAllEdges,
  })
  check('目的地付近の生活道路エッジが引ける',
    resident.edges.some((e) => e.kind === 'residential' && e.pts[0] >= 5000 && e.pts[2] >= 5000) &&
    net.edges.length === resident.edges.length)
  // 主中心だけに絞り直すと目的地タイルは破棄される
  await loader.ensureAround(500, 500, 1200, 1200)
  check('ensureAround に戻すと目的地タイルは破棄される',
    !loader.residentKeys().includes('2_2'))
}

// 一都三県規模の points / turns マージ（push(...配列) の引数上限回帰）
// 粗グラフは全域 points 226,558件を持ち、spread push だと
// Maximum call stack size exceeded で読み込みが落ちた（2026-12-23）
{
  const N = 300_000
  const big: NetworkData = {
    version: 1,
    origin: { lat: 35.6795, lon: 139.7625 },
    edges: [],
    points: Array.from({ length: N }, (_, i) => ({ kind: 'stop' as const, x: i, z: i })),
    turns: Array.from({ length: N }, (_, i) => ({ x: i, z: i, ax: i, az: i })),
  }
  const merged = mergeNetworkData(split.manifest, big, [])
  check('points/turns 30万件マージが落ちない',
    merged.points.length === N && merged.turns?.length === N,
    `${merged.points.length}/${merged.turns?.length}`)
}

// 疎な全域IDの部分構築で交差点データが落ちない（2026-12-24 起動失敗の回帰）
// findMedians / packJunctions が全域IDを edges の添字として使い、
// Cannot read properties of undefined (reading 'xs') で読み込みが失敗した。
// 常駐本数より大きいIDのエッジだけを常駐させ、腕のエッジが同一実体を
// 指すこと・中央分離帯判定が効くことを確かめる
{
  const mk = (id: number, from: number, to: number, pts: number[], extra: Partial<EdgeData> = {}): EdgeData => ({
    id, from, to, pts, lanes: 2, width: 7, limit: 40, kind: 'primary',
    link: false, oneway: true, bridge: false, tunnel: false, next: [], ...extra,
  })
  // 上下線が分かれた一方通行の対（中央分離帯）＋十字に交わる道。IDは全て疎
  const edges: EdgeData[] = [
    mk(1000, 1, 2, [0, 0, 0, 200, 0, 0]),
    mk(1001, 3, 4, [200, 0, 12, 0, 0, 12]),
    mk(1002, 5, 9, [100, 0, -100, 100, 0, 0], { oneway: false, kind: 'secondary' }),
    mk(1003, 9, 6, [100, 0, 0, 100, 0, 100], { oneway: false, kind: 'secondary' }),
    mk(1004, 7, 9, [0, 0, 0, 100, 0, 0], { oneway: false, kind: 'secondary' }),
    mk(1005, 9, 8, [100, 0, 0, 200, 0, 0], { oneway: false, kind: 'secondary' }),
  ]
  const sparse: NetworkData = {
    version: 1, origin: { lat: 35.6795, lon: 139.7625 }, edges, points: [], turns: [],
  }
  const net = new RoadNetwork(sparse, { partial: true, totalEdges: 2000, totalAllEdges: 3000 })
  const J = junctionsOf(net)
  check('疎な全域IDの部分構築で junctionsOf が落ちない', J.junctions.length > 0,
    `junctions=${J.junctions.length}`)
  const armsOk = J.junctions.every((j) => j.arms.every((a) => a.edge !== undefined && net.edgeById(a.edge.id) === a.edge))
  check('交差点の腕が常駐エッジの同一実体を指す', armsOk)
  const e1000 = net.edgeById(1000)!
  check('中央分離帯の側判定が効く', isMedianSide(J, e1000, 1) || isMedianSide(J, e1000, -1),
    `median[1000]=${J.median[1000]}`)
}


// focus（中心半径）指定時は交差点形状を近傍だけ計算し、近傍の結果は
// 全域計算と一致する（2026-12-24 起動軽量化。粗グラフ全域ぶんの
// 交差点計算を起動時に払わないための回帰）
{
  const mk = (id: number, from: number, to: number, pts: number[]): EdgeData => ({
    id, from, to, pts, lanes: 2, width: 7, limit: 40, kind: 'primary',
    link: false, oneway: false, bridge: false, tunnel: false, next: [],
  })
  const cross = (base: number, cx: number, cz: number): EdgeData[] => [
    mk(base, base * 10 + 1, base * 10 + 9, [cx - 100, 0, cz, cx, 0, cz]),
    mk(base + 1, base * 10 + 9, base * 10 + 2, [cx, 0, cz, cx + 100, 0, cz]),
    mk(base + 2, base * 10 + 3, base * 10 + 9, [cx, 0, cz - 100, cx, 0, cz]),
    mk(base + 3, base * 10 + 9, base * 10 + 4, [cx, 0, cz, cx, 0, cz + 100]),
  ]
  const data: NetworkData = {
    version: 1, origin: { lat: 35.6795, lon: 139.7625 },
    edges: [...cross(0, 0, 0), ...cross(10, 50000, 0)], points: [], turns: [],
  }
  const full = junctionsOf(new RoadNetwork(data))
  const foc = junctionsOf(new RoadNetwork(data, { focus: { x: 0, z: 0, radius: 7000 } }))
  check('focus指定で遠方の交差点は計算しない',
    foc.junctions.length > 0 && foc.junctions.length < full.junctions.length &&
      foc.junctions.every((j) => Math.hypot(j.x, j.z) <= 7000),
    `full=${full.junctions.length} focus=${foc.junctions.length}`)
  const nearFull = full.junctions.filter((j) => Math.hypot(j.x, j.z) <= 6000)
  const sameArms = nearFull.length === foc.junctions.length && nearFull.every((j, i) =>
    j.arms.length === foc.junctions[i].arms.length &&
    j.arms.every((a, k) => a.edge.id === foc.junctions[i].arms[k].edge.id &&
      Math.abs(a.mouth - foc.junctions[i].arms[k].mouth) < 0.01))
  check('focus近傍の交差点は全域計算と一致する', sameArms)
}

console.log(failures ? `\n${failures}件失敗` : '\n全て合格')
process.exit(failures ? 1 : 0)
