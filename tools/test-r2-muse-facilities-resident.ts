/**
 * Muse 06「施設・駐車場・バス停」の常駐・残件収束の検証。
 *
 * - 空データで残件が0に収束すること
 * - 境界往復・取得順序で施設の表示件数と集合が変わらないこと
 * - 破棄・店抑制・優先候補の押しのけ後に抑制中候補が昇格すること
 * - 同じデータタイルの再追加で駐車場・バス停・大型施設・施設が重複しないこと
 * - 破棄・再取得後に表示件数と利用可能な駐車場数が一致すること
 * - 構築失敗時に完了扱いにならず、残件に数えて再試行で収束すること
 * - 店同期（update から単独で走る分）が残件に含まれ、失敗時は再試行すること
 *
 * ブラウザの Canvas は最小限の代用品で置き換える（描画内容ではなく
 * 配置・件数・残件の遷移を見るため）。実画面・実機の性能値はここでは測らない。
 *
 * 使い方: node --experimental-transform-types tools/test-r2-muse-facilities-resident.ts
 */

// ---- Canvas 代用品（import 前に用意する） ----
let failCanvas = false
function makeCtx(canvas: unknown): unknown {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'canvas') return canvas
        if (prop === 'measureText') return (txt: string) => ({ width: String(txt).length * 10 })
        if (prop === 'getImageData')
          return (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
            width: w,
            height: h,
          })
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient' || prop === 'createPattern')
          return () => ({ addColorStop: () => {} })
        return () => {}
      },
      set: () => true,
    },
  )
}
;(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => {
    if (failCanvas) throw new Error('canvas 生成失敗（テスト用）')
    if (tag !== 'canvas') throw new Error(`unexpected element: ${tag}`)
    const canvas: Record<string, unknown> = { width: 0, height: 0, style: {} }
    canvas.getContext = () => makeCtx(canvas)
    return canvas
  },
}

const { Facilities } = await import('../apps/client/src/game/world/Facilities.ts')
const { Parking } = await import('../apps/client/src/game/world/Parking.ts')
const { BusStops } = await import('../apps/client/src/game/world/BusStops.ts')
const { LargeFacilities } = await import('../apps/client/src/game/world/LargeFacilities.ts')
const { PointTileSource } = await import('../apps/client/src/game/world/pointTiles.ts')

type Any = Record<string, any>

let checks = 0
function assert(cond: boolean, msg: string): void {
  checks++
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** z=0 を東西に走る一般道1本だけの道路網（施設は z=20 に置く） */
function fakeNet(): Any {
  return {
    edges: [
      {
        kind: 'residential',
        pointCount: 2,
        xs: [-2000, 2000],
        zs: [0, 0],
        cx: 0,
        cz: 0,
        radius: 2000,
      },
    ],
  }
}
const net = fakeNet()
let urlSeq = 0
const src = (name: string) => PointTileSource.for(`/data/test-r2-${name}-${urlSeq++}.json`)
const fakeResident = () => ({ pendingWork: 0, update: () => {} })

function makeFacilities(): Any {
  const f = new (Facilities as Any)({
    mainSource: src('facilities'),
    buildingSource: null,
    shopsSource: null,
    net,
    terrain: null,
    hours: null,
  }) as Any
  f.mainResident = fakeResident()
  f.buildingResident = null
  return f
}
const facPlaced = (f: Any): Any[] => [...f.tiles.values()].flatMap((t: Any) => t.items)
// 看板位置は道路側へ寄るため、候補の x（40m刻み）に丸めて比べる
const facPlacedX = (f: Any): number[] =>
  facPlaced(f)
    .map((i: Any) => Math.round(i.x / 40) * 40)
    .sort((a: number, b: number) => a - b)
const fac = (x: number, name = 'テスト施設', k = 1) => ({ x, z: 20, k, name })

function makeParking(): Any {
  const p = new (Parking as Any)(src('parking'), net, null) as Any
  p.resident = fakeResident()
  return p
}
const parkingItems = (p: Any): Any[] => [...p.tiles.values()].flatMap((t: Any) => t.items)
const lot = (x: number, name: string) => ({ x, z: 30, name, op: '' })

function makeBusStops(): Any {
  const b = new (BusStops as Any)(src('bus'), true, net, null) as Any
  b.resident = fakeResident()
  return b
}
const busItems = (b: Any): Any[] => [...b.tiles.values()].flatMap((t: Any) => t.items)
const stop = (x: number, name: string) => ({
  k: 'bus_stop',
  x,
  z: 15,
  tags: { name, operator: '東京都交通局' },
})

function makeLarge(terrain: Any = null): Any {
  const l = new (LargeFacilities as Any)(src('large'), terrain) as Any
  l.resident = fakeResident()
  return l
}
const building = (x: number) => ({
  chain: 'aeon',
  name: 'テストモール',
  h: 12,
  poly: [x, 100, x + 40, 100, x + 40, 140, x, 140],
})

// ---- 空データで残件0に収束 ----
{
  const f = makeFacilities()
  f.addCandidates('main:0_0', [], 1, false)
  assert(facPlaced(f).length === 0 && f.pendingWork === 0, '施設: 空データで配置0・残件0')

  const p = makeParking()
  p.addDataTile('0_0', { lots: [] })
  p.update(0, 0, 900)
  assert(parkingItems(p).length === 0 && p.pendingWork === 0, '駐車場: 空データで配置0・残件0')

  const b = makeBusStops()
  assert(b.planDataTile('0_0', { items: [] }) === 0, 'バス停: 空データで配置0')
  b.update(0, 0, 700)
  assert(busItems(b).length === 0 && b.pendingWork === 0, 'バス停: 空データで残件0')

  const l = makeLarge()
  l.addDataTile('0_0', { buildings: [] })
  l.update(0, 0, 900)
  assert(l.placed.length === 0 && l.pendingWork === 0, '大型施設: 空データで配置0・残件0')
}

// ---- 施設: 取得順序・境界往復で表示集合が変わらない ----
// 同名3件が40m間隔（A=0, B=40, C=80）。決定的な勝敗では A と C が残る
{
  const tiles: Record<string, Any> = {
    'main:a': [fac(0)],
    'main:b': [fac(40)],
    'main:c': [fac(80)],
  }
  const orders = [
    ['main:a', 'main:b', 'main:c'],
    ['main:c', 'main:b', 'main:a'],
    ['main:b', 'main:a', 'main:c'],
    ['main:b', 'main:c', 'main:a'],
  ]
  for (const order of orders) {
    const f = makeFacilities()
    for (const key of order) f.addCandidates(key, tiles[key], 1, false)
    assert(
      JSON.stringify(facPlacedX(f)) === JSON.stringify([0, 80]),
      `施設: 取得順 ${order.join('→')} でも表示は A・C の2件（実際 ${facPlacedX(f)}）`,
    )
    assert(f.pendingWork === 0, `施設: 取得順 ${order.join('→')} で残件0`)
  }
  // 境界往復: 全部捨てて逆順で取り直しても同じ集合
  const f = makeFacilities()
  for (const key of orders[0]) f.addCandidates(key, tiles[key], 1, false)
  for (const key of orders[0]) f.removeSourceTile(key)
  assert(facPlaced(f).length === 0, '施設: 全タイル破棄で配置0')
  for (const key of [...orders[0]].reverse()) f.addCandidates(key, tiles[key], 1, false)
  assert(
    JSON.stringify(facPlacedX(f)) === JSON.stringify([0, 80]),
    '施設: 破棄・再取得（逆順）でも表示は A・C の2件',
  )
}

// ---- 施設: 破棄後に抑制中候補が昇格 ----
{
  const f = makeFacilities()
  f.addCandidates('main:a', [fac(0)], 1, false)
  f.addCandidates('main:b', [fac(40)], 1, false) // ランクが高く A を抑制
  assert(JSON.stringify(facPlacedX(f)) === JSON.stringify([40]), '施設: 勝者だけ表示')
  f.removeSourceTile('main:b')
  assert(JSON.stringify(facPlacedX(f)) === JSON.stringify([0]), '施設: 勝者のタイル破棄で抑制中候補が昇格')
}

// ---- 施設: 店による抑制後にも表示可能な候補が昇格 ----
{
  const f = makeFacilities()
  // 同じタイル内では後ろ（B=40）が勝ち、A=0 は抑制中
  f.addCandidates('main:x', [fac(0), fac(40)], 1, false)
  assert(JSON.stringify(facPlacedX(f)) === JSON.stringify([40]), '施設: 店同期前は B だけ表示')
  // B の位置に同名の店が来たら B は抑制され、店から40m離れた A が昇格する
  f.addShopTile('0_0', [{ x: 40, z: 20, name: 'テスト施設' }])
  f.flushDirty()
  assert(
    JSON.stringify(facPlacedX(f)) === JSON.stringify([0]),
    `施設: 店抑制後に A が昇格（実際 ${facPlacedX(f)}）`,
  )
}

// ---- 施設: 優先候補に押しのけられた後、近傍の抑制中候補が昇格 ----
{
  const f = makeFacilities()
  f.addCandidates('main:z', [fac(0)], 1, false)
  f.addCandidates('main:y', [fac(40)], 1, false) // A に抑制される
  assert(JSON.stringify(facPlacedX(f)) === JSON.stringify([0]), '施設: 押しのけ前は A だけ表示')
  // 建物名由来（優先度2）が -40 に来て A を押しのける。B は C から80mなので昇格
  f.addCandidates('bld:a', [fac(-40, 'テスト施設', 12)], 2, true)
  assert(
    JSON.stringify(facPlacedX(f)) === JSON.stringify([-40, 40]),
    `施設: 優先候補の押しのけ後に B が昇格（実際 ${facPlacedX(f)}）`,
  )
}

// ---- 施設: 同じ由来タイルの再追加は置換 ----
{
  const f = makeFacilities()
  const data = [fac(0, '施設いち'), fac(200, '施設に')]
  f.addCandidates('main:a', data, 1, false)
  f.addCandidates('main:a', data, 1, false)
  assert(facPlaced(f).length === 2, '施設: 同じタイル再追加で重複しない')
  f.addCandidates('main:a', [], 1, false)
  assert(facPlaced(f).length === 0 && f.pendingWork === 0, '施設: 空データで置換すると配置0・残件0')
}

// ---- 駐車場: 再追加・破棄再取得で表示件数＝利用可能件数 ----
{
  const p = makeParking()
  const data = { lots: [lot(0, 'タイムズ甲'), lot(200, 'タイムズ乙')] }
  p.addDataTile('0_0', data)
  p.addDataTile('0_0', data)
  assert(parkingItems(p).length === 2, '駐車場: 同じタイル再追加で重複しない')
  p.update(0, 0, 900)
  const builtTiles = [...p.tiles.values()].filter((t: Any) => t.built)
  const namePlaces = builtTiles.flatMap((t: Any) => t.chunks.flatMap((c: Any) => c.places))
  assert(
    builtTiles.length > 0 && namePlaces.length === parkingItems(p).length,
    '駐車場: 実名プレート件数＝利用可能な駐車場数',
  )
  assert(p.pendingWork === 0, '駐車場: 構築後に残件0')
  p.removeDataTile('0_0')
  assert(parkingItems(p).length === 0, '駐車場: 破棄で配置0')
  p.addDataTile('0_0', data)
  assert(parkingItems(p).length === 2, '駐車場: 再取得で2件に戻る（重複なし）')
  p.addDataTile('0_0', { lots: [] })
  assert(parkingItems(p).length === 0, '駐車場: 空データで置換すると配置0')
}

// ---- バス停: 再追加は置換、旧形式の積み上げは維持 ----
{
  const b = makeBusStops()
  const data = { items: [stop(0, '甲停留所'), stop(200, '乙停留所')] }
  assert(b.planDataTile('0_0', data) === 2, 'バス停: 2件配置')
  assert(b.planDataTile('0_0', data) === 2 && busItems(b).length === 2, 'バス停: 同じタイル再追加で重複しない')
  b.update(0, 0, 700)
  assert(b.pendingWork === 0 && b.nameAtlasCount > 0, 'バス停: 構築後に残件0・アトラスあり')
  b.removeDataTile('0_0')
  assert(busItems(b).length === 0, 'バス停: 破棄で配置0')
  b.planDataTile('0_0', data)
  assert(busItems(b).length === 2, 'バス停: 再取得で2件に戻る')
  b.planDataTile('0_0', { items: [] })
  assert(busItems(b).length === 0, 'バス停: 空データで置換すると配置0')

  const legacy = makeBusStops()
  legacy.planDataTile('__all__', { items: [stop(0, '甲停留所')] })
  legacy.planDataTile('__all__', { items: [stop(200, '乙停留所')] })
  assert(busItems(legacy).length === 2, 'バス停: 旧形式疑似タイルは複数ファイル分を積み上げる')
}

// ---- 大型施設: 再追加は置換、構築不能は終端、例外は再試行 ----
{
  const l = makeLarge()
  const data = { buildings: [building(0), building(200)] }
  l.addDataTile('0_0', data)
  l.addDataTile('0_0', data)
  assert(l.placed.length === 2, '大型施設: 同じタイル再追加で重複しない')
  l.update(0, 0, 900)
  assert(l.retainedCount === 2 && l.pendingWork === 0, '大型施設: 構築後に保持2棟・残件0')
  l.removeDataTile('0_0')
  assert(l.placed.length === 0 && l.retainedCount === 0, '大型施設: 破棄で配置・保持0')
  l.addDataTile('0_0', data)
  l.update(0, 0, 900)
  assert(l.retainedCount === 2, '大型施設: 再取得・再構築で2棟')
  l.addDataTile('0_0', { buildings: [] })
  assert(l.placed.length === 0, '大型施設: 空データで置換すると配置0')

  // 形状不正（構築不能）は終端状態として確定し、残件にも再試行にもならない
  const bad = makeLarge()
  bad.placed.push({
    dataKey: '0_0',
    building: { chain: 'aeon', name: '不正', h: 12, poly: [0, 100, 40, 100] },
    group: null,
    cx: 20,
    cz: 100,
    unbuildable: false,
  })
  bad.update(0, 0, 900)
  assert(bad.placed[0].unbuildable === true && bad.pendingWork === 0, '大型施設: 構築不能は終端状態で残件0')
  bad.update(0, 0, 900)
  assert(bad.pendingWork === 0, '大型施設: 構築不能を再試行しない')

  // 構築中の例外は未構築のまま残件に数え、次回再試行で収束する
  const flaky = makeLarge({
    sample: () => {
      throw new Error('地形サンプル失敗（テスト用）')
    },
  })
  flaky.addDataTile('0_0', { buildings: [building(0)] })
  flaky.update(0, 0, 900)
  assert(flaky.retainedCount === 0 && flaky.pendingWork === 1, '大型施設: 構築例外は残件1で完了扱いにしない')
  flaky.terrain = null
  flaky.update(0, 0, 900)
  assert(flaky.retainedCount === 1 && flaky.pendingWork === 0, '大型施設: 再試行で構築でき残件0に収束')
}

// ---- 構築失敗（Canvas）: 完了扱いにせず残件→再試行で収束 ----
{
  const p = makeParking()
  p.addDataTile('0_0', { lots: [lot(0, 'タイムズ甲')] })
  failCanvas = true
  p.update(0, 0, 900)
  assert(p.pendingWork > 0, '駐車場: 構築失敗時は残件が残る')
  failCanvas = false
  p.update(0, 0, 900)
  assert(p.pendingWork === 0, '駐車場: 再試行で構築でき残件0に収束')

  const b = makeBusStops()
  b.planDataTile('0_0', { items: [stop(0, '甲停留所')] })
  failCanvas = true
  b.update(0, 0, 700)
  assert(b.pendingWork > 0, 'バス停: 構築失敗時は残件が残る')
  failCanvas = false
  b.update(0, 0, 700)
  assert(b.pendingWork === 0, 'バス停: 再試行で構築でき残件0に収束')

  const f = makeFacilities()
  f.addCandidates('main:a', [fac(0)], 1, false)
  failCanvas = true
  f.update(0, 0, 900)
  assert(f.pendingWork > 0, '施設: 構築失敗時は残件が残る')
  failCanvas = false
  f.update(0, 0, 900)
  assert(f.pendingWork === 0, '施設: 再試行で構築でき残件0に収束')
}

// ---- 店同期: 残件計上と失敗時の再試行 ----
{
  const f = makeFacilities()
  let resolveEnsure: ((v: Any) => void) | null = null
  f.shopsSource = {
    tileSize: 1000,
    releaseFar: () => {},
    ensure: () =>
      new Promise((r) => {
        resolveEnsure = r
      }),
  }
  const syncing = f.syncShops(0, 0, 1000, true)
  assert(f.pendingWork === 1, '施設: 店同期中は残件1（完了扱いにしない）')
  resolveEnsure!([{ key: '0_0', data: { shops: [] } }])
  await syncing
  assert(f.pendingWork === 0, '施設: 店同期完了で残件0')

  // update 経由の店同期が失敗したら、次の update で再試行する
  const g = makeFacilities()
  let calls = 0
  g.shopsSource = {
    tileSize: 1000,
    releaseFar: () => {},
    ensure: async () => {
      calls++
      if (calls === 1) throw new Error('店取得失敗（テスト用）')
      return [{ key: '0_0', data: { shops: [{ x: 500, z: 500, name: '無関係な店' }] } }]
    },
  }
  g.update(0, 0, 900)
  await sleep(10)
  assert(calls === 1 && g.shopTiles.size === 0, '施設: 店同期の初回は失敗して未取り込み')
  g.update(0, 0, 900)
  await sleep(10)
  assert(calls === 2 && g.shopTiles.size === 1, '施設: 店同期失敗後は次の update で再試行して取り込む')
  assert(g.pendingWork === 0, '施設: 店同期の再試行完了で残件0')
}

console.log(`全て合格（${checks}件）`)
