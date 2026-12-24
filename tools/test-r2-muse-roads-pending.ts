/**
 * Muse 04担当「道路・高架・トンネル」第二弾の検証。
 *
 * - roadPendingCount / roadBuildBudget（roadRetention.ts）の判定
 * - 合成ネットワークで RoadBuilder を実行し、pendingWork が実際の
 *   未生成タイル数と一致すること（addStreamed / evictStreamed 直後も含む）
 * - 生成ジオメトリに NaN がないこと
 * - アンダーパス出入口の擁壁がタイル境界の先のタイルにも入ること
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-roads-pending.ts
 * （RoadLayout がコンストラクタのパラメータプロパティを使うため型変換が要る）
 */
import { roadBuildBudget, roadPendingCount } from '../apps/client/src/game/world/roadRetention.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}

// ---- 純粋関数: 残数 ----
{
  // 半径600・タイル1000では中心距離1310未満の格子が対象。
  // 原点では中心±500の4タイルだけが入る（±1500は遠い）
  const all = new Set(['-1_-1', '-1_0', '0_-1', '0_0', '1_0', '0_1'])
  const built = new Set(['-1_-1', '0_0'])
  const n = roadPendingCount(0, 0, 600, 1000, (k) => all.has(k), (k) => built.has(k))
  check('残数は対象範囲内の未生成だけを数える', n === 2)
  const n2 = roadPendingCount(0, 0, 600, 1000, (k) => all.has(k), () => true)
  check('全部生成済みなら残数0', n2 === 0)
  const n3 = roadPendingCount(0, 0, 600, 1000, () => false, () => false)
  check('索引に無いタイルは数えない', n3 === 0)
  // 半径2000では中心距離2710未満: 中心±500・±1500・±2500の格子のうち
  // (2500,500)=2550m まで入り、(2500,1500)=2915m は入らない
  const n4 = roadPendingCount(0, 0, 2000, 1000, () => true, () => false)
  check('半径2000では24タイルが対象', n4 === 24)
}

// ---- 純粋関数: 生成予算 ----
check('初回は足元まわりを即時生成（最低4枚）', roadBuildBudget(false, null, 0) === 4)
check('初回は中心1200m以内の分まで即時生成', roadBuildBudget(false, 0, 9) === 9)
check('足元（矩形600m以内）が未生成なら即時生成', roadBuildBudget(true, 0, 4) === 4)
check('矩形599mでも即時生成', roadBuildBudget(true, 599, 6) === 6)
check('遠いタイルだけなら2枚ずつ', roadBuildBudget(true, 600, 9) === 2)
check('未生成が無ければ2（上限として無害）', roadBuildBudget(true, null, 0) === 2)

// ---- 合成ネットワークで RoadBuilder を実行 ----
// Canvas スタブ（textures.ts が document.createElement('canvas') を使う）
const grad = { addColorStop() {} }
const ctxStub: any = new Proxy({}, {
  get(_t, p) {
    if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => grad
    if (p === 'getImageData' || p === 'createImageData') {
      return (a: any, b: any, w = 256, h = 256) => {
        const width = p === 'createImageData' && typeof a === 'number' ? a : w
        const height = p === 'createImageData' && typeof b === 'number' ? b : h
        return { data: new Uint8ClampedArray(width * height * 4), width, height }
      }
    }
    if (p === 'measureText') return () => ({ width: 10 })
    if (p === 'canvas') return { width: 0, height: 0 }
    return () => {}
  },
  set() { return true },
})
;(globalThis as any).document = {
  createElement: () => ({ width: 0, height: 0, getContext: () => ctxStub, style: {} }),
}
;(globalThis as any).window = globalThis

const { RoadNetwork } = await import('../packages/shared/src/index.ts')
const { RoadBuilder } = await import('../apps/client/src/game/world/RoadBuilder.ts')

type Kind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'
function makeNet(build: (road: (pts: [number, number, number][], kind: Kind, lanes: number, width: number, opts?: any) => number) => void) {
  const edges: any[] = []
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  let eid = 0
  const road = (pts: [number, number, number][], kind: Kind, lanes: number, width: number, opts: any = {}): number => {
    const id = eid++
    edges.push({
      id, from: nodeOf(pts[0][0], pts[0][2]), to: nodeOf(pts[pts.length - 1][0], pts[pts.length - 1][2]),
      pts: pts.flat(), lanes, width, limit: 60, kind,
      link: opts.link ?? false, oneway: opts.oneway ?? false,
      bridge: opts.bridge ?? false, tunnel: opts.tunnel ?? false, next: [],
      name: opts.name, ref: opts.ref,
    })
    return id
  }
  build(road)
  return new RoadNetwork({ edges, points: [] } as any)
}
const line = (x0: number, z0: number, x1: number, z1: number, y: number, step: number): [number, number, number][] => {
  const len = Math.hypot(x1 - x0, z1 - z0)
  const n = Math.max(1, Math.round(len / step))
  const pts: [number, number, number][] = []
  for (let i = 0; i <= n; i++) pts.push([x0 + ((x1 - x0) * i) / n, y, z0 + ((z1 - z0) * i) / n])
  return pts
}

let motorwayId = -1
const net = makeNet((road) => {
  const kinds: Kind[] = ['primary', 'secondary', 'tertiary', 'residential']
  for (let g = -800; g <= 800; g += 200) {
    const kind = kinds[Math.abs(g / 200) % 4]
    road(line(g, -1000, g, 1000, 0, 100), kind, 2, kind === 'residential' ? 6 : 9)
    road(line(-1000, g, 1000, g, 0, 100), kinds[(Math.abs(g / 200) + 1) % 4], 2, 9)
  }
  motorwayId = road(line(-1000, -100, 1000, -100, 15, 25), 'motorway', 2, 9.5,
    { oneway: true, bridge: true, name: '都心環状線' })
  road(line(1000, -88, -1000, -88, 15, 25), 'motorway', 2, 9.5,
    { oneway: true, bridge: true, name: '都心環状線' })
  road(line(-1000, 300, 1000, 300, -10, 25), 'motorway', 2, 9.5,
    { oneway: true, tunnel: true, name: '中央環状線' })
  road(line(1000, 312, -1000, 312, -10, 25), 'motorway', 2, 9.5,
    { oneway: true, tunnel: true, name: '中央環状線' })
})

const rb = new RoadBuilder(net, { lightPools: true })
rb.setLite(true)
for (let i = 0; i < 10 && (i === 0 || rb.pendingWork > 0); i++) rb.update(0, 0, 600, null)
check('静止で更新を繰り返すと残数が0になる', rb.pendingWork === 0)
check('タイルが生成されている', rb.tiles.length >= 4)

let verts = 0, inst = 0, nan = 0
for (const t of rb.tiles) {
  t.group.traverse((o: any) => {
    if (!o.isMesh) return
    const pos = o.geometry.attributes.position
    if (pos) {
      verts += pos.count
      for (let i = 0; i < pos.array.length; i++) if (!Number.isFinite(pos.array[i])) nan++
    }
    if (o.isInstancedMesh) {
      inst += o.count
      const arr = o.instanceMatrix.array
      for (let i = 0; i < o.count * 16; i++) if (!Number.isFinite(arr[i])) nan++
    }
  })
}
check(`ジオメトリが生成されている（頂点${verts}・インスタンス${inst}）`, verts > 10000 && inst > 1000)
check('頂点・インスタンス行列に NaN がない', nan === 0)

// 静止時の再更新でタイルが増減しない
{
  const before = rb.tiles.length
  for (let i = 0; i < 5; i++) rb.update(0, 0, 600, null)
  check('静止時の再更新でタイル数と残数が変わらない', rb.tiles.length === before && rb.pendingWork === 0)
}

// addStreamed で近距離タイルが捨てられた直後、残数が実数と一致する
{
  const before = rb.tiles.length
  rb.addStreamed([], [], [], new Set([motorwayId]), 0, 0)
  const dropped = before - rb.tiles.length
  check(`addStreamed 直後の残数が捨てたタイル数と一致する（捨てた${dropped}・残数${rb.pendingWork}）`,
    dropped > 0 && rb.pendingWork === dropped)
  rb.update(0, 0, 600, null)
  check('足元のタイルは1回の更新で作り直して残数0', rb.pendingWork === 0 && rb.tiles.length === before)
}

// evictStreamed でも同様
{
  const before = rb.tiles.length
  rb.evictStreamed(new Set([motorwayId]), 0, 0, 2000)
  check(`evictStreamed 直後の残数が0でない（残数${rb.pendingWork}）`, rb.pendingWork > 0)
  rb.update(0, 0, 600, null)
  check('破棄後の作り直しで残数0に戻る', rb.pendingWork === 0 && rb.tiles.length === before)
}

// ---- 擁壁がタイル境界の先のタイルにも入る ----
{
  const net2 = makeNet((road) => {
    // 出入口の坂（x=-500..1500、y=0..-8。タイル境界 x=0・1000 を越える）
    const approach: [number, number, number][] = []
    for (let x = -500; x <= 1500; x += 50) approach.push([x, -8 * ((x + 500) / 2000), 0])
    road(approach, 'primary', 2, 9)
    // トンネル（坂の先。ノード共有で出入口判定が付く）
    road(line(1500, 0, 2500, 0, -8, 50), 'primary', 2, 9, { tunnel: true })
    // 脇の側道（地表の高さ）
    road(line(-500, -14, 1500, -14, 0, 100), 'secondary', 2, 7)
    road(line(-500, 14, 1500, 14, 0, 100), 'secondary', 2, 7)
  })
  const rb2 = new RoadBuilder(net2, { lightPools: false })
  for (let i = 0; i < 10 && (i === 0 || rb2.pendingWork > 0); i++) rb2.update(500, 0, 1200, null)
  // 境界の先（x=1000..1500）の擁壁頂点が、その範囲のタイル（1_0）に入っているか
  let wallVertsBeyond = 0
  for (const t of rb2.tiles) {
    if (t.key !== '1_0') continue
    t.group.traverse((o: any) => {
      if (!o.isMesh || o.name !== 'walls') return
      const pos = o.geometry.attributes.position
      if (!pos) return
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
        if (x > 1000 && x < 1500 && Math.abs(z) > 4.2 && Math.abs(z) < 5.2 && y < 1) wallVertsBeyond++
      }
    })
  }
  check(`擁壁がタイル境界の先のタイルにも生成される（頂点${wallVertsBeyond}）`, wallVertsBeyond > 10)
}

console.log(fail === 0 ? '全て合格' : `${fail}件不合格`)
if (fail) process.exit(1)
