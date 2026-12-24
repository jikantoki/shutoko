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
import { solveHeights, syntheticGround, type Decks, type HeightInfo } from './road/heights.ts'
import { auditNetwork } from './road/audit-heights.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 実データの heightmap.json はタイル化でリポジトリに無いため、合成地形で検証する
// （地面の標高34mの平地。床版48m・目安 地面+13.7m の関係は従来の実地形版と同じ）
const ground = syntheticGround(() => 34)
// 池袋付近を想定した合成道路の置き場所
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

// ---- 5. 本線の勾配上限: 本線どうしの立体交差で持ち上げても急勾配にしない ----
// 上の本線 layer3・下の本線 layer2 が交差し、目安の差（13.7-9.3=4.4m）では間隔6.5mに足りない。
// 従来は持ち上げが狭い範囲に集中して本線に急勾配ができたが、上限6%で前後へ広がるはず
{
  const upper = edge(0, 1, 2, line(OX, OZ, OX + 800, OZ), 'motorway', { name: '上の本線' })
  const lower = edge(1, 3, 4, line(OX + 400, OZ - 300, OX + 400, OZ + 300), 'motorway', { name: '下の本線' })
  const edges = [upper, lower]
  const r = solveHeights(edges, [info(upper, 3, 13.7), info(lower, 2, 9.3)], ground, null)
  check('勾配上限: 上の本線が6%程度を超えない', maxGrade(upper) < 6.6, `最大 ${maxGrade(upper).toFixed(1)}%`)
  check('勾配上限: 下の本線が6%程度を超えない', maxGrade(lower) < 6.6, `最大 ${maxGrade(lower).toFixed(1)}%`)
  check('勾配上限: 統計の上限超えが0', r.gradeOver === 0, `gradeMax ${(r.gradeMax * 100).toFixed(1)}%`)
  const gap = yAt(upper, OX + 400, OZ) - yAt(lower, OX + 400, OZ)
  check('勾配上限: 上下の間隔はおおむね確保される', gap > 5, `間隔 ${gap.toFixed(1)}m`)
}

// ---- 6. 本線の勾配上限: 床版の孤立した高い面（建物1個）に本線が乗り上げない ----
// 床版は一面 48m だが、中央の2点だけ 56m の面（建物の屋根など）がある。
// 孤立スパイク除去と勾配上限で、本線は 48m 付近を平らに通るはず
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 600, OZ), 'motorway', { name: '本線' })
  const levels = new Map<number, Float32Array>()
  const n = main.pts.length / 3
  for (let i = 0; i < n; i++) {
    const x = main.pts[i * 3], z = main.pts[i * 3 + 2]
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    const spike = i === Math.floor(n / 2) || i === Math.floor(n / 2) + 1
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from(spike ? [48, 56] : [48]))
  }
  const decks: Decks = { cell: 2, levels }
  const edges = [main]
  solveHeights(edges, [info(main, 3, 13.7)], ground, decks)
  const [, hi] = yRange(main)
  check('床版スパイク: 本線が孤立した高い面に乗り上げない', hi < 51, `本線の最高 ${hi.toFixed(1)}m（周りの床版は48m）`)
  check('床版スパイク: 本線の勾配が緩い', maxGrade(main) < 6.6, `最大 ${maxGrade(main).toFixed(1)}%`)
}

// ---- 7. 本線の勾配上限: 床版の段の段差・layer の切り替わりを急勾配にしない ----
// 床版が途中で 48m → 56m に段差になっている本線（段の拾い違い等）。従来は最大12%級の坂になった
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 600, OZ), 'motorway', { name: '本線' })
  const levels = new Map<number, Float32Array>()
  const n = main.pts.length / 3
  for (let i = 0; i < n; i++) {
    const x = main.pts[i * 3], z = main.pts[i * 3 + 2]
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from([i < n / 2 ? 48 : 56]))
  }
  const decks: Decks = { cell: 2, levels }
  const edges = [main]
  const r = solveHeights(edges, [info(main, 3, 13.7)], ground, decks)
  check('床版の段差: 本線が6%程度を超えない', maxGrade(main) < 6.6, `最大 ${maxGrade(main).toFixed(1)}%`)
  check('床版の段差: 統計の上限超えが0', r.gradeOver === 0, `gradeMax ${(r.gradeMax * 100).toFixed(1)}%`)
}
// layer が切り替わる本線（目安が地面+6.5m → +22.5m）。従来は最大7%級になった
{
  const a = edge(0, 1, 2, line(OX, OZ, OX + 400, OZ), 'motorway', { name: '本線A' })
  const b = edge(1, 2, 3, line(OX + 400, OZ, OX + 800, OZ), 'motorway', { name: '本線B' })
  const edges = [a, b]
  solveHeights(edges, [info(a, 1, 6.5), info(b, 5, 22.5)], ground, null)
  check('layer切り替わり: 本線が6%程度を超えない', maxGrade(a) < 6.6 && maxGrade(b) < 6.6,
    `最大 ${Math.max(maxGrade(a), maxGrade(b)).toFixed(1)}%`)
}

// ---- 8. 本線の勾配上限: 持続する実在の坂（5%）は平らにしない ----
// 床版が 5% で上り続ける本線は、上限6%の内側なのでそのまま残るはず
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 600, OZ), 'motorway', { name: '本線' })
  const levels = new Map<number, Float32Array>()
  const n = main.pts.length / 3
  for (let i = 0; i < n; i++) {
    const x = main.pts[i * 3], z = main.pts[i * 3 + 2]
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from([40 + (x - OX) * 0.05]))
  }
  const decks: Decks = { cell: 2, levels }
  const edges = [main]
  solveHeights(edges, [info(main, 3, 13.7)], ground, decks)
  const rise = main.pts[(n - 1) * 3 + 1] - main.pts[1]
  check('持続する坂: 5%の上りが残る', rise > 24, `600mで ${rise.toFixed(1)}m 上昇（床版は30m）`)
  check('持続する坂: 勾配が上限内', maxGrade(main) < 6.6, `最大 ${maxGrade(main).toFixed(1)}%`)
}

// ---- 9. 包絡線法: 長く続く急勾配（10%が2km）でも上限以内に収める ----
// 隣区間だけを均す反復は拡散型で、必要パス数が連続長の二乗で増えるため収束しない
// （一都三県拡大の山岳区間で上限超え1,480区間が残った）。包絡線法（距離変換）なら
// 1回で届き、全体が上限6%の坂になって高さの差も前後へ広がるはず
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 2000, OZ), 'motorway', { name: '本線' })
  const levels = new Map<number, Float32Array>()
  const n = main.pts.length / 3
  for (let i = 0; i < n; i++) {
    const x = main.pts[i * 3], z = main.pts[i * 3 + 2]
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from([40 + (x - OX) * 0.1]))
  }
  const decks: Decks = { cell: 2, levels }
  const edges = [main]
  const r = solveHeights(edges, [info(main, 3, 13.7)], ground, decks)
  check('包絡線法: 長い急勾配でも6%程度を超えない', maxGrade(main) < 6.6, `最大 ${maxGrade(main).toFixed(1)}%`)
  check('包絡線法: 統計の上限超えが0', r.gradeOver === 0, `gradeMax ${(r.gradeMax * 100).toFixed(1)}%`)
  const midRise = yAt(main, OX + 1500, OZ) - yAt(main, OX + 500, OZ)
  check('包絡線法: 平らに潰さず上限の坂として残る', midRise > 50, `中央1kmで ${midRise.toFixed(1)}m 上昇（上限6%なら60m）`)
}

// ---- 10. 山岳緩和: 地形の起伏が大きい所は上限を6%→最大7%へ緩める ----
// 23区西端の丘陵（半径500mの起伏約61m）では上限が約6.4%になる。
// 地形追従の10%をそのまま残すのではなく、実態に合う範囲（道路構造令の
// 設計速度80km/h・山地部の特例7%以内）へ寄せるはず
{
  const MX = -16763, MZ = 7656
  // 半径500mの起伏90m（x方向に9%で上がる地形）→ 上限は最大7%まで緩む
  const mountain = syntheticGround((x) => (x - MX) * 0.09)
  const main = edge(0, 1, 2, line(MX, MZ, MX + 1000, MZ), 'motorway', { name: '山岳の本線' })
  const levels = new Map<number, Float32Array>()
  const n = main.pts.length / 3
  for (let i = 0; i < n; i++) {
    const x = main.pts[i * 3], z = main.pts[i * 3 + 2]
    const ix = Math.floor(x / 2), iz = Math.floor(z / 2)
    levels.set((ix + 32768) * 65536 + (iz + 32768), Float32Array.from([40 + (x - MX) * 0.1]))
  }
  const decks: Decks = { cell: 2, levels }
  const edges = [main]
  const r = solveHeights(edges, [info(main, 3, 13.7)], mountain, decks)
  check('山岳緩和: 上限が6%より緩む', maxGrade(main) > 6.0, `最大 ${maxGrade(main).toFixed(1)}%`)
  check('山岳緩和: 特例の7%程度は超えない', maxGrade(main) < 7.6, `最大 ${maxGrade(main).toFixed(1)}%`)
  check('山岳緩和: 統計の上限超えが0', r.gradeOver === 0, `gradeMax ${(r.gradeMax * 100).toFixed(1)}%`)
}

// ---- 11. 大きな不足: 可変半径こぶで本線の急勾配にせず埋める ----
// 床版に固定された本線どうし（意図した上48m・下50m、必要6.5mで8.5m不足）。
// 従来（半径100m固定・量4m上限のこぶ、包絡線後の再修正なし）では未解決4か所・
// 最大0.8m不足が残った。半径を広げて包絡線後も直し直せば、急勾配にせず埋まるはず
{
  const upper = edge(0, 1, 2, line(OX, OZ, OX + 1200, OZ), 'motorway', { name: '上の本線' })
  const lower = edge(1, 3, 4, line(OX + 600, OZ - 400, OX + 600, OZ + 400), 'motorway', { name: '下の本線' })
  const levels = new Map<number, Float32Array>()
  const put = (e: EdgeData, lv: number) => {
    for (let i = 0; i < e.pts.length / 3; i++) {
      const ix = Math.floor(e.pts[i * 3] / 2), iz = Math.floor(e.pts[i * 3 + 2] / 2)
      const k = (ix + 32768) * 65536 + (iz + 32768)
      const cur = levels.get(k)
      levels.set(k, Float32Array.from(cur ? [...cur, lv].sort((a, b) => a - b) : [lv]))
    }
  }
  put(upper, 48)
  put(lower, 50)
  const decks: Decks = { cell: 2, levels }
  const edges = [upper, lower]
  const r = solveHeights(edges, [info(upper, 3, 13.7), info(lower, 2, 9.3)], ground, decks)
  const gap = yAt(upper, OX + 600, OZ) - yAt(lower, OX + 600, OZ)
  check('大きな不足: 上下の間隔が確保される', gap > 5.5, `間隔 ${gap.toFixed(1)}m（必要6.5m）`)
  check('大きな不足: 本線が急勾配にならない', maxGrade(upper) < 6.6 && maxGrade(lower) < 6.6,
    `最大 ${Math.max(maxGrade(upper), maxGrade(lower)).toFixed(1)}%`)
  check('大きな不足: 未解決一覧が空', r.unresolved === 0 && r.unresolvedList.length === 0,
    `未解決 ${r.unresolved} か所`)
}

// ---- 12. ループ交差: 同じ2本でも交差ごとに上下が入れ替わる ----
// 本線A（layer3・平ら）と、最初はAの下・後半はAの上を通る本線B（layer2、目安が上がる）。
// 組で上下を固定すると後半が未解決になる。交差ごとに決めれば両方とも離隔が取れる
{
  const a = edge(0, 1, 2, line(OX, OZ, OX + 800, OZ), 'motorway', { name: '本線A' })
  const bPts = [
    ...line(OX, OZ - 200, OX + 200, OZ + 200),
    ...line(OX + 200, OZ + 200, OX + 600, OZ + 200).slice(3),
    ...line(OX + 600, OZ + 200, OX + 400, OZ - 200).slice(3),
  ]
  const b = edge(1, 3, 4, bPts, 'motorway', { name: '本線B' })
  const relB: number[] = []
  for (let i = 0; i < b.pts.length / 3; i++) {
    const x = b.pts[i * 3]
    relB.push(x < OX + 200 ? 5 : x > OX + 400 ? 21 : 5 + ((x - OX - 200) / 200) * 16)
  }
  const edges = [a, b]
  const r = solveHeights(edges, [info(a, 3, 14), { layer: 2, rel: relB }], ground, null)
  const gap1 = yAt(a, OX + 100, OZ) - yAt(b, OX + 100, OZ)
  const gap2 = yAt(b, OX + 500, OZ) - yAt(a, OX + 500, OZ)
  check('ループ交差: 前半はAが上', gap1 > 5, `間隔 ${gap1.toFixed(1)}m`)
  check('ループ交差: 後半はBが上（上下取り違えにしない）', gap2 > 5, `間隔 ${gap2.toFixed(1)}m`)
  check('ループ交差: 未解決が残らない', r.unresolved === 0, `未解決 ${r.unresolved} か所・最大不足 ${r.worst.toFixed(1)}m`)
}

// ---- 13. 横重なり: 一般道の高架が本線と横に重なる所も離す ----
// 本線（layer2）の真下3m横に一般道の高架（layer1）が並走し、間隔は約2.5mしかない。
// 以前は横重なりが首都高どうし限定で対象外だった。本線は動かさず下を下げるはず
{
  const main = edge(0, 1, 2, line(OX, OZ, OX + 800, OZ), 'motorway', { name: '本線' })
  const trunk = edge(1, 3, 4, line(OX, OZ + 3, OX + 800, OZ + 3), 'trunk', { width: 7.5, name: '一般道高架' })
  const edges = [main, trunk]
  const r = solveHeights(edges, [info(main, 2, 9.3), info(trunk, 1, 0.5)], ground, null)
  const gap = yAt(main, OX + 400, OZ) - yAt(trunk, OX + 400, OZ + 3)
  check('横重なり一般道: 上下の間隔が確保される', gap > 5, `間隔 ${gap.toFixed(1)}m（必要6m）`)
  check('横重なり一般道: 本線にこぶができない', maxGrade(main) < 3, `最大 ${maxGrade(main).toFixed(1)}%`)
  check('横重なり一般道: 重なりとして検出される', r.overlaps > 0, `重なり ${r.overlaps} か所`)
}

// ---- 14. オフライン検査器: network.bin 相当の合成データで未解決を数える ----
// 立体交差の不足1・横重なりの不足1を数え、平面交差（一般道どうし）は数えない
{
  const mk = (id: number, from: number, to: number, pts: number[], kind: EdgeData['kind'], extra: Partial<EdgeData> = {}) =>
    edge(id, from, to, pts, kind, extra)
  const data: NetworkData = {
    version: 1,
    origin: { lat: 35.6795, lon: 139.7625 },
    edges: [
      // 交差: 本線橋 y=48 の下を一般道橋 y=46 がくぐる（必要6m・実際2m）
      mk(0, 1, 2, [-400, 48, 0, 400, 48, 0], 'motorway', { name: '本線' }),
      mk(1, 3, 4, [0, 46, -400, 0, 46, 400], 'trunk', { width: 7.5, name: '一般道橋' }),
      // 平面交差: 一般道どうし（構造物でない）は対象外
      mk(2, 5, 6, [1000, 34, 0, 1800, 34, 0], 'residential', { bridge: false }),
      mk(3, 7, 8, [1400, 34, -400, 1400, 34, 400], 'residential', { bridge: false }),
      // 横重なり: 本線橋どうしが3m横・間隔3mで並走（必要6.5m）
      mk(4, 9, 10, [-400, 60, 1000, 400, 60, 1000], 'motorway', { name: '並走上' }),
      mk(5, 11, 12, [-400, 57, 1003, 400, 57, 1003], 'motorway', { name: '並走下' }),
    ],
    points: [],
  }
  const r = auditNetwork(data)
  check('検査器: 立体交差の不足を数える', r.crossingUnresolved === 1, `交差不足 ${r.crossingUnresolved} か所`)
  check('検査器: 横重なりの不足を数える', r.overlapUnresolved >= 1, `重なり不足 ${r.overlapUnresolved} か所`)
  check('検査器: 平面交差を数えない', r.crossings === 1, `立体交差 ${r.crossings} か所`)
  check('検査器: 一覧に場所と不足量が入る',
    r.entries.length >= 2 && r.entries[0].short > 3 && Number.isFinite(r.entries[0].lat),
    `最大不足 ${r.worstShort.toFixed(1)}m`)
}

console.log(failures ? `\n${failures} 件 NG` : '\n全て OK')
process.exit(failures ? 1 : 0)
