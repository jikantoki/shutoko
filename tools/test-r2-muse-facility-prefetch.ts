/**
 * Muse25「施設データ先読み・並列化」の検証。
 *
 * - 候補座標から必要な店（30m）・営業時間（40m）タイルだけを列挙すること
 * - 施設タイル判明時に参照タイルを一括先読みし、同じ参照を共有すること
 * - manifest 群を並列に読むこと
 * - 取得失敗（manifest に在るタイルの404）では配置を確定せず、
 *   静止中でも再試行して店抑制・営業時間が正しく効くこと
 * - manifest に無いタイル（データなし）は取得せず配置が進むこと
 * - 取得順が逆転しても重複判定の結果が変わらないこと
 * - 遠距離ジャンプで遅れた配置が復活せず、戻れば重複なく配置されること
 * - pendingWork が処理中に0にならず、完了後に0へ収束すること
 * - 低fps相当の合成モデルで直列待機段数が減ること
 *
 * Canvas と fetch は代用品。実画面・実機の性能値ではない。
 * 使い方: node --experimental-transform-types tools/test-r2-muse-facility-prefetch.ts
 */

// ---- Canvas 代用品（import 前に用意する） ----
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
    if (tag !== 'canvas') throw new Error(`unexpected element: ${tag}`)
    const canvas: Record<string, unknown> = { width: 0, height: 0, style: {} }
    canvas.getContext = () => makeCtx(canvas)
    return canvas
  },
}

const { Facilities } = await import('../apps/client/src/game/world/Facilities.ts')
const { RefLoadQueue, refTileKeysNearPoints } = await import(
  '../apps/client/src/game/world/facilityPrefetch/dependencyTiles.ts'
)

type Any = Record<string, any>
let checks = 0
function assert(cond: boolean, msg: string): void {
  checks++
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(pred: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`NG: timeout ${label}`)
    await sleep(5)
  }
}

const net: Any = {
  edges: [
    { kind: 'residential', pointCount: 2, xs: [-30000, 30000], zs: [0, 0], cx: 0, cz: 0, radius: 30000 },
  ],
}
const placed = (f: Any): Any[] => [...f.tiles.values()].flatMap((t: Any) => t.items)
const placedNames = (f: Any): string[] => placed(f).map((i: Any) => i.name).sort()

interface WorldSpec {
  facilities?: Record<string, Any[]>
  buildings?: Record<string, Any[]>
  shops?: Record<string, Any[]>
  hours?: Record<string, Any[]>
  delayMs?: (url: string) => number
  failures?: Record<string, number>
}
let worldSeq = 0
function makeWorld(spec: WorldSpec) {
  const base = `/data/prefetch-test-${worldSeq++}`
  const manifest = (key: string, tiles: Record<string, Any[]> | undefined) => ({
    version: 2,
    tileSize: 1000,
    key,
    total: Object.values(tiles ?? {}).reduce((n, rows) => n + rows.length, 0),
    tiles: Object.fromEntries(Object.entries(tiles ?? {}).map(([k, rows]) => [k, rows.length])),
  })
  const routes = new Map<string, unknown>()
  routes.set(`${base}/facilities/tiles/manifest.json`, manifest('facilities', spec.facilities))
  routes.set(`${base}/buildings/tiles/manifest.json`, manifest('building-names', spec.buildings))
  routes.set(`${base}/shops/tiles/manifest.json`, manifest('shops', spec.shops))
  routes.set(`${base}/extras/opening-hours-tiles/manifest.json`, manifest('hours', spec.hours))
  for (const [k, rows] of Object.entries(spec.facilities ?? {}))
    routes.set(`${base}/facilities/tiles/${k}.json`, { facilities: rows })
  for (const [k, rows] of Object.entries(spec.buildings ?? {}))
    routes.set(`${base}/buildings/tiles/${k}.json`, { buildings: rows })
  for (const [k, rows] of Object.entries(spec.shops ?? {}))
    routes.set(`${base}/shops/tiles/${k}.json`, { shops: rows })
  for (const [k, rows] of Object.entries(spec.hours ?? {}))
    routes.set(`${base}/extras/opening-hours-tiles/${k}.json`, { hours: rows })

  const failures = new Map(Object.entries(spec.failures ?? {}))
  const log: { url: string; start: number; end: number; status: number }[] = []
  let inflight = 0
  let maxInflight = 0
  ;(globalThis as Any).fetch = async (url: string) => {
    const start = Date.now()
    inflight++
    maxInflight = Math.max(maxInflight, inflight)
    try {
      const delay = spec.delayMs?.(url) ?? 0
      if (delay > 0) await sleep(delay)
      const failKey = [...failures.keys()].find((k) => url.includes(k) && (failures.get(k) ?? 0) > 0)
      if (failKey) {
        failures.set(failKey, (failures.get(failKey) ?? 0) - 1)
        log.push({ url, start, end: Date.now(), status: 404 })
        return { ok: false, status: 404, json: async () => null }
      }
      const data = routes.get(url)
      log.push({ url, start, end: Date.now(), status: data === undefined ? 404 : 200 })
      return { ok: data !== undefined, status: data === undefined ? 404 : 200, json: async () => data ?? null }
    } finally {
      inflight--
    }
  }
  const count = (part: string) => log.filter((e) => e.url.includes(part)).length
  return { base, log, count, maxInflight: () => maxInflight }
}

async function loadFacilities(base: string): Promise<Any> {
  const f = await Facilities.load(`${base}/facilities/facilities.json`, net, null)
  assert(f !== null, 'Facilities.load がインスタンスを返す')
  return f as Any
}
async function waitConverged(f: Any, x = 0, z = 0, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  for (;;) {
    f.update(x, z, 900)
    if (f.pendingWork === 0) return
    if (Date.now() - start > timeoutMs) {
      throw new Error(`NG: pendingWork が収束しない (${f.pendingWork}, ${JSON.stringify(f.facilityPrefetchStats)})`)
    }
    await sleep(10)
  }
}
const fac = (x: number, name: string, k = 1) => ({ x, z: 20, k, name })

// ---- 参照タイル列挙の正確さ ----
{
  const keys = refTileKeysNearPoints([{ x: 990, z: 500 }], 1000, 30)
  assert(keys.has('0_0') && keys.has('1_0') && keys.size === 2, '列挙: 境界30m以内の隣接タイルを含む')
  const inner = refTileKeysNearPoints([{ x: 500, z: 500 }], 1000, 40)
  assert(inner.size === 1 && inner.has('0_0'), '列挙: 内側の候補は自タイルだけ')
  const neg = refTileKeysNearPoints([{ x: -10, z: -10 }], 1000, 30)
  assert(neg.size === 4, '列挙: 負座標の境界でも4タイルを漏らさない')
  const many = refTileKeysNearPoints(
    Array.from({ length: 100 }, (_, i) => ({ x: 100 + i, z: 500 })),
    1000,
    30,
  )
  assert(many.size === 1, '列挙: 同じ参照タイルは一意化される')
}

// ---- キュー: 共有・優先度・同時実行上限・再試行・取り消し ----
{
  const q = new RefLoadQueue(2)
  const started: string[] = []
  const task = (id: string, priority: number, ms = 30) =>
    q.enqueue(id, 0, 0, priority, async () => {
      started.push(id)
      await sleep(ms)
      return true
    })
  const a = task('a', 100)
  const b = task('b', 90)
  const c = task('c', 10)
  const c2 = task('c', 10)
  const d = task('d', 50)
  assert(c === c2, 'キュー: 同じ参照は同じ Promise を共有する')
  await Promise.all([a, b, c, d])
  assert(started[2] === 'c' && started[3] === 'd', `キュー: 待機分は優先度順に開始 (${started.join(',')})`)
  assert(q.stats.maxActive === 2 && q.stats.duplicateJoins === 1, 'キュー: 同時実行上限と重複合流を記録')
  assert(q.pendingCount === 0, 'キュー: 完了後に残らない')

  let attempts = 0
  const retried = q.enqueue('flaky', 0, 0, 0, async () => ++attempts >= 2)
  await sleep(50)
  assert(q.pendingCount === 1, 'キュー: 失敗直後は再試行待ちで残件になる')
  assert((await retried) === true && attempts === 2, 'キュー: 静止中でも再試行して成功する')

  const cancelled = q.enqueue('far', 10000, 0, 0, async () => {
    await sleep(200)
    return true
  })
  q.cancelWhere((e) => e.cx > 5000)
  assert((await cancelled) === false && q.pendingCount === 0, 'キュー: 取り消しで解決しタイマーを残さない')
  q.dispose()
}

// ---- 一括先読み・正確な参照・店抑制・営業時間・pendingWork収束 ----
{
  const world = makeWorld({
    facilities: {
      '0_0': [fac(100, '甲施設')],
      '1_0': [fac(1100, '乙施設')],
      '2_0': [fac(2100, '丙施設')],
    },
    buildings: { '0_0': [[300, 20, 5, '丁ホテル']] },
    shops: {
      '0_0': [{ x: 100, z: 20, name: '甲施設' }],
      '1_0': [{ x: 1500, z: 20, name: '無関係な店' }],
      '5_5': [{ x: 5500, z: 5500, name: '遠方の店' }],
    },
    hours: {
      '0_0': [[100, 20, '甲施設', '24/7']],
      '1_0': [[1100, 20, '乙施設', '24/7']],
      '5_5': [[5500, 5500, '遠方の店', '24/7']],
    },
    delayMs: (url) => (url.includes('/shops/tiles/') || url.includes('opening-hours-tiles/') ? 40 : 10),
  })
  const f = await loadFacilities(world.base)
  f.update(0, 0, 900)
  assert(f.pendingWork > 0, '先読み: 処理中は pendingWork が0にならない')
  await waitConverged(f)
  assert(
    JSON.stringify(placedNames(f)) === JSON.stringify(['丙施設', '乙施設', '丁ホテル'].sort()),
    `先読み: 店と同名の甲だけ抑制され他は配置 (${placedNames(f).join(',')})`,
  )
  const otsu = placed(f).find((i: Any) => i.name === '乙施設')
  assert(otsu.schedule.days[0][0][0] === 0 && otsu.schedule.days[0][0][1] === 1440, '先読み: 営業時間24/7が反映される')
  assert(world.count('/shops/tiles/5_5.json') === 0, '先読み: 候補と無関係な店タイルは取得しない')
  assert(world.count('/extras/opening-hours-tiles/5_5.json') === 0, '先読み: 候補と無関係な営業時間タイルは取得しない')
  assert(world.count('/shops/tiles/2_0.json') === 0, '先読み: manifestに無い店タイルは取得しない')
  for (const part of ['/shops/tiles/0_0.json', '/shops/tiles/1_0.json', '/extras/opening-hours-tiles/1_0.json']) {
    assert(world.count(part) === 1, `先読み: ${part} の取得は1回だけ`)
  }
  const stats = f.facilityPrefetchStats
  assert(stats.duplicateJoins > 0, `先読み: 先読みと配置時要求が共有される (合流${stats.duplicateJoins}回)`)
  assert(stats.skippedAbsentKeys > 0, '先読み: データなしキーを数えて取得を省く')
  assert(stats.maxActive <= 6 && world.maxInflight() <= 6, '先読み: 同時取得は全体上限6以内')

  // 境界往復しても件数が変わらない
  const before = placedNames(f)
  f.update(300, 0, 900)
  await waitConverged(f, 300)
  f.update(0, 0, 900)
  await waitConverged(f)
  assert(JSON.stringify(placedNames(f)) === JSON.stringify(before), '境界往復: 配置集合が変わらない')

  // 再初期化（同じ取得源）でも重複配置・再取得しない
  const shopFetches = world.count('/shops/tiles/0_0.json')
  const f2 = await loadFacilities(world.base)
  await waitConverged(f2)
  assert(JSON.stringify(placedNames(f2)) === JSON.stringify(before), '再初期化: 配置集合が同じ')
  assert(world.count('/shops/tiles/0_0.json') === shopFetches, '再初期化: 取得済み店タイルを再取得しない')
}

// ---- 取得失敗: 配置を確定せず静止中に再試行 ----
{
  const world = makeWorld({
    facilities: {
      '0_0': [fac(100, '甲施設')],
      '1_0': [fac(1100, '乙施設')],
    },
    shops: {
      '0_0': [{ x: 100, z: 20, name: '甲施設' }],
      '1_0': [{ x: 1500, z: 20, name: '無関係な店' }],
    },
    hours: { '1_0': [[1100, 20, '乙施設', '24/7']] },
    failures: { '/shops/tiles/0_0.json': 1, '/extras/opening-hours-tiles/1_0.json': 1 },
    delayMs: () => 10,
  })
  const f = await loadFacilities(world.base)
  f.update(0, 0, 900)
  await sleep(150)
  assert(placed(f).length === 0, '失敗時: 参照が揃うまで配置を確定しない')
  assert(f.pendingWork > 0, '失敗時: 再試行待ちが残件になる')
  await waitConverged(f, 0, 0, 5000)
  assert(
    JSON.stringify(placedNames(f)) === JSON.stringify(['乙施設']),
    '失敗時: 再試行後に店抑制が効いて乙だけ配置',
  )
  const otsu = placed(f)[0]
  assert(otsu.schedule.days[0][0][1] === 1440, '失敗時: 再試行後に営業時間が反映される')
  assert(world.count('/shops/tiles/0_0.json') === 2, '失敗時: 店タイルは失敗分だけ取り直す')
  assert(world.count('/extras/opening-hours-tiles/1_0.json') === 2, '失敗時: 営業時間タイルは失敗分だけ取り直す')
}

// ---- データなし参照: 取得せず配置が進む ----
{
  const world = makeWorld({
    facilities: { '0_0': [fac(100, '甲施設')] },
    shops: {},
    hours: {},
    delayMs: () => 5,
  })
  const f = await loadFacilities(world.base)
  await waitConverged(f)
  assert(placedNames(f).length === 1, 'データなし: 店・営業時間が無くても配置される')
  assert(world.count('/shops/tiles/0_0.json') === 0, 'データなし: 店タイルを取得しない')
}

// ---- 取得順逆転でも重複判定が安定 ----
{
  const world = makeWorld({
    facilities: {
      '0_0': [fac(990, '同名施設')],
      '1_0': [fac(1010, '同名施設')],
    },
    shops: { '0_0': [], '1_0': [] },
    hours: { '0_0': [], '1_0': [] },
    delayMs: (url) => (url.includes('/0_0.json') ? 80 : 5),
  })
  const f = await loadFacilities(world.base)
  await waitConverged(f)
  assert(placed(f).length === 1, '逆転: 同名50m以内は1件だけ配置')
  assert(Math.round(placed(f)[0].x) > 1000, '逆転: 決定的な勝者（後方タイル側）が残る')
}

// ---- 遠距離ジャンプ: 遅れた配置が復活せず、戻れば重複なし ----
{
  const world = makeWorld({
    facilities: { '0_0': [fac(100, '甲施設')] },
    shops: { '0_0': [{ x: 500, z: 20, name: '無関係な店' }] },
    hours: { '0_0': [[100, 20, '甲施設', '24/7']] },
    delayMs: (url) => (url.includes('/shops/tiles/') || url.includes('opening-hours-tiles/') ? 200 : 5),
  })
  const f = await loadFacilities(world.base)
  f.update(0, 0, 900)
  await sleep(40)
  f.update(20000, 0, 900)
  await sleep(300)
  assert(placed(f).length === 0, 'ジャンプ: 旧位置の施設が遅れて配置されない')
  await waitConverged(f, 20000)
  await waitConverged(f, 0)
  assert(placed(f).length === 1, 'ジャンプ: 戻ると重複なく1件配置される')
}

// ---- dispose: 進行中ジョブ・参照取得を取り消す ----
{
  const world = makeWorld({
    facilities: { '0_0': [fac(100, '甲施設')] },
    shops: { '0_0': [{ x: 500, z: 20, name: '無関係な店' }] },
    hours: { '0_0': [[100, 20, '甲施設', '24/7']] },
    delayMs: (url) => (url.includes('/shops/tiles/') || url.includes('opening-hours-tiles/') ? 200 : 5),
  })
  const f = await loadFacilities(world.base)
  f.update(0, 0, 900)
  await sleep(40)
  f.dispose()
  await sleep(300)
  assert(placed(f).length === 0, 'dispose: 遅れた配置が復活しない')
  assert(f.facilityPrefetchStats.pending === 0 && f.facilityPrefetchStats.placementJobs === 0,
    'dispose: 参照キューと配置ジョブが残らない')
}

// ---- manifest 群の並列取得 ----
{
  const world = makeWorld({
    facilities: { '0_0': [fac(100, '甲施設')] },
    buildings: { '0_0': [] },
    shops: { '0_0': [] },
    hours: { '0_0': [] },
    delayMs: (url) => (url.endsWith('manifest.json') ? 80 : 0),
  })
  const start = Date.now()
  await loadFacilities(world.base)
  const elapsed = Date.now() - start
  const manifests = world.log.filter((e) => e.url.endsWith('manifest.json'))
  assert(manifests.length >= 4, `manifest: 4系統分を読む (${manifests.length}件)`)
  assert(elapsed < 220, `manifest: 並列取得で直列4段より速い (${elapsed}ms)`)
  const firstEnd = Math.min(...manifests.map((e) => e.end))
  assert(
    manifests.every((e) => e.start <= firstEnd),
    'manifest: 全系統の取得が最初の完了前に始まる',
  )
}

// ---- 合成ベンチ: 低fpsでの直列待機段数（モデル値。実測ではない） ----
{
  // 旧: manifest2段（施設→営業時間）+ 施設タイル取得の往復 + タイルごとの参照待ち
  // 新: manifest1段（並列）+ 施設タイル取得の往復 + 参照タイル一括取得の往復
  // 参照タイル数は店=タイル数、営業時間=タイル数の7割と仮定する合成条件
  const rounds = (n: number) => Math.ceil(n / 6)
  const oldStages = (tiles: number) => 2 + rounds(tiles) + tiles
  const newStages = (tiles: number) => 1 + rounds(tiles) + rounds(Math.ceil(tiles * 1.7))
  console.log('合成モデル（段数。1段=描画フレームをまたぐ待機）:')
  for (const tiles of [10, 50, 100]) {
    console.log(
      `  施設タイル${tiles}枚: 旧${oldStages(tiles)}段 → 新${newStages(tiles)}段 ` +
        `(${Math.round((1 - newStages(tiles) / oldStages(tiles)) * 100)}%削減)`,
    )
    assert(newStages(tiles) < oldStages(tiles), `合成: ${tiles}タイルで段数が減る`)
  }
  for (const fps of [1, 5, 30, 60]) {
    for (const latencyMs of [10, 50, 200]) {
      const frameMs = 1000 / fps
      const stageMs = Math.max(frameMs, Math.ceil(latencyMs / frameMs) * frameMs)
      const oldMs = oldStages(50) * stageMs
      const newMs = newStages(50) * stageMs
      console.log(
        `  50タイル ${fps}fps 通信${latencyMs}ms: 旧${Math.round(oldMs)}ms → 新${Math.round(newMs)}ms（モデル）`,
      )
      assert(newMs < oldMs, `合成: ${fps}fps/${latencyMs}ms で短くなる`)
    }
  }
  assert(
    newStages(50) / oldStages(50) <= 0.45,
    '合成: 50タイルで直列待機段数を55%以上削減',
  )

  // 実キューの並列実行（Node実測。描画なし）
  const q = new RefLoadQueue(6)
  const start = Date.now()
  await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      q.enqueue(`bench:${i}`, i, 0, i, async () => {
        await sleep(20)
        return true
      }),
    ),
  )
  const elapsed = Date.now() - start
  console.log(`  キュー実測: 24件×20msを上限6並列で ${elapsed}ms（直列なら480ms）`)
  assert(elapsed < 240 && q.stats.maxActive === 6, 'キュー実測: 上限6並列で進む')
}

console.log(`全て合格（${checks}件）`)
