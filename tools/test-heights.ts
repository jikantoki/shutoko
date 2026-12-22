/**
 * 道路の高さ決定（tools/road/heights.ts）と路面判定（RoadIndex.query）の合成検証。
 *
 * 東池袋〜北池袋で起きていた不具合の回帰テスト:
 *   - 首都高本線の下をランプ・一般道の高架がくぐる所で、本線が持ち上げられて
 *     20%級の急勾配の「こぶ」になっていた（標高41.9m→55.6m→41.9m）
 *   - 並走する一般道の高架が、床版の段選択で本線と同じ段に張り付いていた
 *   - 同高で並走する一般道を路面判定が拾い、高速から降りた判定になっていた
 *
 * 使い方: node tools/test-heights.ts
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'
import { RoadIndex } from '../apps/client/src/game/world/RoadIndex.ts'
import { loadGround, solveHeights, type Decks, type HeightInfo } from './road/heights.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const ground = loadGround('apps/client/public/data/terrain/heightmap.json')
// 池袋付近（地面の標高 約30m）。合成道路はこの周辺に置く
const OX = -4500
const OZ = -5600

const edge = (
  id: number, from: number, to: number, pts: number[],
  kind: EdgeData['kind'], extra: Partial<EdgeData> = {},
): EdgeData => ({
  id, from, to, pts, lanes: 2, width: 9.5, limit: 60, kind,
  link: false, oneway: true, bridge: true, tunnel: false, next: [], ...extra,
})
const line = (x0: number, z0: number, x1: number, z1: number, step = 10): number[] => {
  const pts: number[] = []
  const len = Math.hypot(x1 - x0, z1 - z0)
  const n = Math.max(1, Math.round(len / step))
  for (let i = 0; i <= n; i++) pts.push(x0 + ((x1 - x0) * i) / n, 0, z0 + ((z1 - z0) * i) / n)
  return pts
}
const info = (e: EdgeData, layer: number, rel: number): HeightInfo => ({
  layer,
  rel: new Array(e.pts.length / 3).fill(rel),
})
const maxGrade = (e: EdgeData): number => {
  let g = 0
  for (let i = 1; i < e.pts.length / 3; i++) {
    const d = Math.hypot(e.pts[i * 3] - e.pts[i * 3 - 3], e.pts[i * 3 + 2] - e.pts[i * 3 - 1])
    if (d > 0.5) g = Math.max(g, Math.abs(e.pts[i * 3 + 1] - e.pts[i * 3 - 2]) / d)
  }
  return g * 100
}
const yRange = (e: EdgeData): [number, number] => {
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < e.pts.length / 3; i++) {
    lo = Math.min(lo, e.pts[i * 3 + 1])
    hi = Math.max(hi, e.pts[i * 3 + 1])
  }
  return [lo, hi]
}
const yAt = (e: EdgeData, x: number, z: number): number => {
  let best = Infinity, y = 0
  for (let i = 0; i < e.pts.length / 3; i++) {
    const d = Math.hypot(e.pts[i * 3] - x, e.pts[i * 3 + 2] - z)
    if (d < best) { best = d; y = e.pts[i * 3 + 1] }
  }
  return y
}

// ---- 1. 本線の下をランプがくぐる（東池袋IC入口ランプ型） ----
// 本線 layer3（目安 地面+13.7m）、ランプ layer2（目安 地面+9.3m）で交差。
// 間隔6.5mには足りないが、本線を持ち上げずランプを下げるのが正しい
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 600, OZ), 'motorway', { name: '本線' })
  const ramp = edge(1, 3, 4, line(OX + 100, OZ - 200, OX + 500, OZ + 200), 'motorway', { link: true, lanes: 1, width: 5 })
  const edges = [main, ramp]
  solveHeights(edges, [info(main, 3, 13.7), info(ramp, 2, 9.3)], ground, null)
  const [lo, hi] = yRange(main)
  check('ランプ交差: 本線にこぶができない', hi - lo < 2, `本線の高さ ${lo.toFixed(1)}〜${hi.toFixed(1)}m`)
  check('ランプ交差: 本線の勾配が緩い', maxGrade(main) < 3, `最大 ${maxGrade(main).toFixed(1)}%`)
  const gap = yAt(main, OX + 300, OZ) - yAt(ramp, OX + 300, OZ)
  check('ランプ交差: 上下の間隔が確保される', gap > 5, `間隔 ${gap.toFixed(1)}m`)
}

// ---- 2. 本線の下を一般道の高架がくぐる（川越街道型） ----
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 600, OZ), 'motorway', { name: '本線' })
  const trunk = edge(1, 3, 4, line(OX + 100, OZ - 200, OX + 500, OZ + 200), 'trunk', { width: 7.5 })
  const edges = [main, trunk]
  // 一般道の橋の目安は地面+0.5m（viaductHeights で最大+6.8mまで上がる）
  solveHeights(edges, [info(main, 3, 13.7), info(trunk, 1, 0.5)], ground, null)
  const [lo, hi] = yRange(main)
  check('一般道高架交差: 本線にこぶができない', hi - lo < 2, `本線の高さ ${lo.toFixed(1)}〜${hi.toFixed(1)}m`)
  check('一般道高架交差: 本線の勾配が緩い', maxGrade(main) < 3, `最大 ${maxGrade(main).toFixed(1)}%`)
}

// ---- 3. 床版の段選択: 並走する下の道路が上の段を選ばない ----
// 本線（layer3）と一般道高架（layer1）が8m間隔で並走し、床版は2段（48m/54m）。
// 本線側の床版カバーは一部だけ（big でない）。下の道路は下の段（48m）を選ぶべき
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 400, OZ), 'motorway', { name: '本線' })
  const trunk = edge(1, 3, 4, line(OX, OZ + 8, OX + 400, OZ + 8), 'trunk', { width: 7.5 })
  const levels = new Map<number, Float32Array>()
  const put = (x: number, z: number) => {
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from([48, 54]))
  }
  for (let i = 0; i < trunk.pts.length / 3; i++) put(trunk.pts[i * 3], trunk.pts[i * 3 + 2])
  // 本線は最初の3割だけ床版がある
  const mainPts = main.pts.length / 3
  for (let i = 0; i < mainPts * 0.3; i++) put(main.pts[i * 3], main.pts[i * 3 + 2])
  const decks: Decks = { cell: 2, levels }
  const edges = [main, trunk]
  solveHeights(edges, [info(main, 3, 13.7), info(trunk, 1, 0.5)], ground, decks)
  const [, trunkHi] = yRange(trunk)
  check('床版の段: 下の道路が上の段に張り付かない', trunkHi < 52, `下の道路の最高 ${trunkHi.toFixed(1)}m（上の段は54m）`)
}

// ---- 4. 路面判定: 同高で並走する一般道より、中心線に近い本線を選ぶ ----
{
  const data: NetworkData = {
    version: 1,
    origin: { lat: 35.6795, lon: 139.7625 },
    edges: [
      edge(0, 1, 2, [-100, 10, 0, 100, 10, 0], 'motorway', { name: '本線' }),
      // 5m横に並走する一般道。わずかに車の高さに近い（9.9m）が中心線は遠い
      edge(1, 3, 4, [-100, 9.9, 5, 100, 9.9, 5], 'trunk', { width: 7.5, bridge: true, name: '並走一般道' }),
    ],
    points: [],
  }
  const net = new RoadNetwork(data)
  const index = new RoadIndex(net)
  const hit = index.query(0, 1.75, 9.9, 2.5)
  check('路面判定: 並走一般道でなく本線を拾う', hit?.edge.kind === 'motorway', `hit=${hit?.edge.name ?? 'なし'}`)
}

console.log(failures ? `\n${failures} 件 NG` : '\n全て OK')
process.exit(failures ? 1 : 0)
