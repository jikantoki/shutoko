/**
 * 店舗・看板・路側小物（Muse 05 / feature/r2-muse-shop）の合成データ検証。
 *   node --experimental-transform-types tools/test-r2-muse-shop-pending.ts
 *
 * 実データ・実機の代わりではない。1kmタイル1枚分の合成データで、
 * 計画数・resident待ち・名前描画・街路樹/駐車車両の生成件数、
 * pendingWork の増減、破棄後の残数、再配置で件数が戻ることを分計する。
 * Canvas と fetch は最小のスタブで置き換える（描画結果は見ない）。
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'

// ---- Canvas / fetch スタブ（import 先が読み込み時に触る前に用意する） ----
function makeCtx(canvas: Record<string, unknown>): unknown {
  const gradient = { addColorStop: () => {} }
  return new Proxy(
    {
      measureText: (s: string) => ({ width: s.length * 20 }),
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(Math.max(4, w * h * 4)),
      }),
      canvas,
    },
    {
      get: (t, p) => (p in t ? (t as Record<string, unknown>)[p as string] : () => {}),
      set: () => true,
    },
  )
}
;(globalThis as Record<string, unknown>).document = {
  createElement: () => {
    const c: Record<string, unknown> = { width: 0, height: 0 }
    c.getContext = () => makeCtx(c)
    return c
  },
}

// ---- 合成データ（1kmタイル 0_0 の中だけ） ----
const shops: { x: number; z: number; k: number; name: string }[] = []
const fronts: number[][] = []
for (let i = 0; i < 800; i++) {
  const x = 30 + (i % 40) * 24
  const z = 30 + Math.floor(i / 40) * 48
  const k = i % 8
  // 10件に1件は同名重複、10件に1件は汎用名、残りは固有名
  const name = i % 10 === 0 ? 'セブン-イレブン テスト店' : i % 10 === 1 ? 'ラーメン' : `テスト商店${i}`
  // 10件に1件は直前の店と同一地点・同名の二重登録（重複抑制の確認用）
  if (i % 10 === 9 && shops.length) {
    const prev = shops[shops.length - 1]
    shops.push({ x: prev.x, z: prev.z, k: prev.k, name: prev.name })
    fronts.push([...fronts[fronts.length - 1]])
    continue
  }
  shops.push({ x, z, k, name })
  fronts.push([x, z, 0, 1, 6, 14, 12, 120, 0, 0])
}
const signs: unknown[] = []
for (let i = 0; i < 300; i++) {
  signs.push([40 + (i % 30) * 32, 40 + Math.floor(i / 30) * 96, 0, 1, 8, i % 3 === 0 ? 6 : 18, 4, `テストビル${i}`])
}
const billboards: unknown[] = []
for (let i = 0; i < 60; i++) {
  billboards.push([60 + (i % 12) * 80, 60 + Math.floor(i / 12) * 180, 0, 1, 10, 3.5, 18, 2, 2.5, i * 37 % 1000])
}
const poi: [number, number, number][] = []
for (let i = 0; i < 500; i++) poi.push([25 + (i % 25) * 40, 25 + Math.floor(i / 25) * 48, i % 29])

const manifest = (n: number) => ({ version: 1, tileSize: 1000, key: '0_0', total: n, tiles: { '0_0': n } })
const routes: [string, unknown][] = [
  ['shops/tiles/manifest.json', manifest(shops.length)],
  ['shops/tiles/0_0.json', { shops, fronts }],
  ['signs-tiles/manifest.json', manifest(signs.length)],
  ['signs-tiles/0_0.json', { signs }],
  ['billboards-tiles/manifest.json', manifest(billboards.length)],
  ['billboards-tiles/0_0.json', { billboards }],
  ['poi-tiles/manifest.json', manifest(poi.length)],
  ['poi-tiles/0_0.json', { poi }],
  ['opening-hours-tiles/manifest.json', { version: 1, tileSize: 1000, key: '', total: 0, tiles: {} }],
]
;(globalThis as Record<string, unknown>).fetch = async (url: string) => {
  const hit = routes.find(([suffix]) => String(url).endsWith(suffix))
  return hit
    ? { ok: true, json: async () => structuredClone(hit[1]) }
    : { ok: false, json: async () => null }
}

// ---- 合成道路網（100m格子。街路樹・駐車車両・小物の計画用） ----
function makeNet(): RoadNetwork {
  const edges: EdgeData[] = []
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  let id = 0
  const road = (pts: [number, number][], kind: EdgeData['kind'], width: number) => {
    edges.push({
      id: id++,
      from: nodeOf(pts[0][0], pts[0][1]),
      to: nodeOf(pts[pts.length - 1][0], pts[pts.length - 1][1]),
      pts: pts.flatMap(([x, z]) => [x, 0, z]),
      lanes: 2, width, limit: 40, kind, link: false, oneway: false,
      bridge: false, tunnel: false, next: [],
    })
  }
  for (let i = 0; i <= 10; i++) {
    road([[i * 100, 0], [i * 100, 1000]], i % 3 === 0 ? 'tertiary' : 'residential', 7)
    road([[0, i * 100], [1000, i * 100]], i % 3 === 0 ? 'secondary' : 'residential', 7)
  }
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}

const { Shops } = await import('../apps/client/src/game/world/Shops.ts')
const { Props } = await import('../apps/client/src/game/world/Props.ts')
const { BuildingSigns } = await import('../apps/client/src/game/world/BuildingSigns.ts')
const { RooftopBillboards } = await import('../apps/client/src/game/world/RooftopBillboards.ts')
const { PoiProps } = await import('../apps/client/src/game/world/PoiProps.ts')

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'ok' : 'NG'}: ${name}${detail ? ` (${detail})` : ''}`)
  if (!cond) failures++
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function settle(update: () => void, pending: () => number, max = 80): Promise<number> {
  for (let i = 0; i < max; i++) {
    update()
    await tick()
    if (pending() === 0) return i + 1
  }
  return -1
}
function instanceCount(group: { traverse: (fn: (o: unknown) => void) => void }): { meshes: number; instances: number } {
  let meshes = 0
  let instances = 0
  group.traverse((o) => {
    const m = o as { isInstancedMesh?: boolean; count?: number; isMesh?: boolean; geometry?: { getAttribute?: (n: string) => { count: number } | undefined } }
    if (m.isInstancedMesh) {
      meshes++
      instances += m.count ?? 0
    } else if (m.isMesh) {
      meshes++
      instances += (m.geometry?.getAttribute?.('position')?.count ?? 0) / 4
    }
  })
  return { meshes, instances }
}

const base = 'https://example.test/data'
const net = makeNet()
const t0 = performance.now()
const shopsSys = await Shops.load(`${base}/shops/shops.json`, net, null)
const signsSys = await BuildingSigns.load(`${base}/buildings/signs.json`, null)
const boardsSys = await RooftopBillboards.load(`${base}/buildings/billboards.json`, null)
const poiSys = await PoiProps.load(`${base}/facilities/poi.json`, net, null)
const propsSys = new Props({ net, terrain: null, shopsUrl: `${base}/shops/shops.json`, propDensity: 1, treeDensity: 1 })
check('全系統が生成できる', !!(shopsSys && signsSys && boardsSys && poiSys))
if (!shopsSys || !signsSys || !boardsSys || !poiSys) process.exit(1)

// 初回: 中心で更新し、残作業が0になるまでの回数と件数を分計する
const systems = [
  { name: 'shops', update: (x: number, z: number) => shopsSys.update(x, z, 900, null, 12), pending: () => shopsSys.pendingWork },
  { name: 'buildingSigns', update: (x: number, z: number) => signsSys.update(x, z, 900), pending: () => signsSys.pendingWork },
  { name: 'billboards', update: (x: number, z: number) => boardsSys.update(x, z, 900), pending: () => boardsSys.pendingWork },
  { name: 'poi', update: (x: number, z: number) => poiSys.update(x, z, 900), pending: () => poiSys.pendingWork },
  { name: 'props', update: (x: number, z: number) => propsSys.update(x, z, 1400), pending: () => propsSys.pendingWork },
]
const firstCounts: Record<string, unknown> = {}
for (const s of systems) {
  const rounds = await settle(() => s.update(500, 500), s.pending)
  check(`${s.name}: 初回残作業が0になる`, rounds > 0, `rounds=${rounds} pending=${s.pending()}`)
  firstCounts[s.name] = rounds
}
const shopCounts1 = instanceCount(shopsSys.group as never)
const signCounts1 = instanceCount(signsSys.group as never)
const boardCounts1 = instanceCount(boardsSys.group as never)
const poiCounts1 = instanceCount(poiSys.group as never)
const propCounts1 = instanceCount(propsSys.group as never)
console.log('metrics first', JSON.stringify({
  rounds: firstCounts,
  shops: { ...shopCounts1, named: shopsSys.namedShops, suppressedOverlap: shopsSys.suppressedOverlap, suppressedOnRoad: shopsSys.suppressedOnRoad },
  signs: signCounts1,
  billboards: { ...boardCounts1, count: boardsSys.count },
  poi: poiCounts1,
  props: propCounts1,
  ms: Math.round(performance.now() - t0),
}))
check('店舗: 名前プレート対象がある', shopsSys.namedShops > 0, `named=${shopsSys.namedShops}`)
check('店舗: 重複が抑制される', shopsSys.suppressedOverlap > 0, `suppressed=${shopsSys.suppressedOverlap}`)
check('看板: アトラスが作られる', signCounts1.instances > 0)
check('広告塔: 全基が配置される', boardsSys.count === billboards.length, `count=${boardsSys.count}`)
check('POI: 配置される', poiCounts1.instances > 0)
check('小物: 街路樹・駐車車両等が生成される', propCounts1.instances > 100, `instances=${propCounts1.instances}`)

// 営業時間の切替（昼→深夜）で件数が変わらない
shopsSys.update(500, 500, 900, null, 23)
await tick()
check('店舗: 深夜でも残作業0・件数不変', shopsSys.pendingWork === 0 && instanceCount(shopsSys.group as never).instances === shopCounts1.instances)

// 遠ざかって破棄 → 残数が残らない
for (const s of systems) {
  const rounds = await settle(() => s.update(20000, 20000), s.pending)
  check(`${s.name}: 破棄後も残作業0`, rounds > 0 && s.pending() === 0, `pending=${s.pending()}`)
}
check('店舗: 破棄で名前件数が戻る', shopsSys.namedShops === 0, `named=${shopsSys.namedShops}`)
check('広告塔: 破棄で基数が0', boardsSys.count === 0)

// 戻って再配置 → 件数が初回と一致する（配置シード・看板文字・発光の前提）
for (const s of systems) {
  const rounds = await settle(() => s.update(500, 500), s.pending)
  check(`${s.name}: 再配置で残作業0`, rounds > 0, `rounds=${rounds}`)
}
const shopCounts2 = instanceCount(shopsSys.group as never)
const propCounts2 = instanceCount(propsSys.group as never)
console.log('metrics replanned', JSON.stringify({
  shops: { ...shopCounts2, named: shopsSys.namedShops, suppressedOverlap: shopsSys.suppressedOverlap },
  props: propCounts2,
  billboards: boardsSys.count,
  ms: Math.round(performance.now() - t0),
}))
check('店舗: 再配置で件数が一致', shopCounts2.instances === shopCounts1.instances && shopCounts2.meshes === shopCounts1.meshes,
  `${shopCounts1.instances}->${shopCounts2.instances}`)
check('小物: 再配置で件数が一致', propCounts2.instances === propCounts1.instances, `${propCounts1.instances}->${propCounts2.instances}`)
check('広告塔: 再配置で基数が一致', boardsSys.count === billboards.length)

propsSys.dispose()
check('小物: dispose後の残作業0', propsSys.pendingWork === 0, `pending=${propsSys.pendingWork}`)

if (failures) {
  console.error(`NG ${failures}件`)
  process.exit(1)
}
console.log('all ok')
