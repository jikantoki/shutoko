/**
 * R2 Muse02「共通の地点タイル・キャッシュ」再現・回帰テスト。
 * 使い方: node tools/test-r2-muse-points-resident.ts
 *
 * 合成 fetch で次を数える: 旧形式の同時 ensure、タイル取得失敗と
 * onAdd 失敗の静止時再試行、世代逆転時の再キュー、待機中 fetch の
 * 中断、共有キャッシュの早期解放、manifest 一時障害時の全域取得回避、
 * NearestRoadIndex の使用中解放と再構築。
 */
import assert from 'node:assert/strict'
import { PointTileResident, PointTileSource } from '../apps/client/src/game/world/pointTiles.ts'
import { NearestRoadIndex } from '../apps/client/src/game/world/nearestRoad.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(cond: () => boolean, label: string, timeoutMs = 4000): Promise<boolean> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) {
      console.log(`NG timeout: ${label}`)
      return false
    }
    await sleep(10)
  }
  return true
}

let fail = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}${detail ? ` (${detail})` : ''}`)
  if (!cond) fail++
}

const originalFetch = globalThis.fetch
const manifest = (tiles: string[]) => ({
  version: 2,
  tileSize: 1000,
  key: 'synthetic',
  total: tiles.length,
  tiles: Object.fromEntries(tiles.map((k) => [k, 1])),
})

try {
  // 1) 旧形式（manifest 無し）: 同じ共有源を2系統が同時に ensure しても両方受け取る
  {
    let legacyFetches = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return new Response('not found', { status: 404 })
      legacyFetches++
      await sleep(30)
      return Response.json({ items: [1, 2, 3] })
    }
    const src = PointTileSource.for('data/r2-legacy/items.json')
    const [a, b] = await Promise.all([src.ensure(0, 0, 0), src.ensure(0, 0, 0)])
    check('旧形式の同時ensureは両系統とも受け取る', a.length === 1 && b.length === 1, `a=${a.length} b=${b.length}`)
    check('旧形式の全域fetchは1回だけ', legacyFetches === 1, `fetches=${legacyFetches}`)
  }

  // 2) タイル取得の一時失敗: 静止したままでも再試行して配置される（早すぎる完了にしない）
  {
    let tileFetches = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0']))
      tileFetches++
      if (tileFetches === 1) return new Response('boom', { status: 500 })
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-retry/items.json')
    const added: string[] = []
    const resident = new PointTileResident(src, (key) => void added.push(key), () => {})
    resident.update(500, 500, 600, 1200)
    const done = await waitFor(() => added.length === 1 && resident.pendingWork === 0, '取得失敗の再試行')
    check('取得失敗は静止時も再試行して配置', done, `fetches=${tileFetches} added=${added.join()}`)
  }

  // 3) onAdd の一時失敗: 他タイルを止めず、失敗分だけ掃除して再試行する
  {
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0', '1_0']))
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-onadd/items.json')
    const added: string[] = []
    const removed: string[] = []
    let failOnce = true
    const resident = new PointTileResident(
      src,
      (key) => {
        if (key === '0_0' && failOnce) {
          failOnce = false
          throw new Error('transient plan failure')
        }
        added.push(key)
      },
      (key) => void removed.push(key),
    )
    resident.update(500, 500, 1200, 2400)
    const done = await waitFor(
      () => added.includes('0_0') && added.includes('1_0') && resident.pendingWork === 0,
      'onAdd失敗の再試行',
    )
    check('onAdd失敗は他タイルを止めず再試行', done, `added=${added.join()} removed=${removed.join()}`)
  }

  // 4) 世代逆転: 実行中に離れて戻ったら、実行中の範囲で覆える分は再キューしない
  {
    let tileFetches = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0']))
      tileFetches++
      await sleep(60)
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-covered/items.json')
    let ensureRuns = 0
    const origEnsure = src.ensureDetailed.bind(src)
    // @ts-expect-error 計測用の差し替え
    src.ensureDetailed = (...args: unknown[]) => {
      ensureRuns++
      // @ts-expect-error 計測用の差し替え
      return origEnsure(...args)
    }
    const added: string[] = []
    const resident = new PointTileResident(src, (key) => void added.push(key), () => {})
    resident.update(500, 500, 600, 1200)
    await sleep(10)
    resident.update(900, 500, 600, 1200) // 400m移動: キュー候補
    resident.update(500, 500, 600, 1200) // 戻る: 実行中範囲で覆える
    const done = await waitFor(() => resident.pendingWork === 0 && added.length === 1, '世代逆転の完了')
    check('戻った場合は同一範囲を再キューしない', done && ensureRuns === 1, `ensureRuns=${ensureRuns} fetches=${tileFetches}`)
  }

  // 5) 待機中fetchの中断: 同時上限を塞いだ状態で遠方タイルを要求し、
  //    開始前に遠ざかったら fetch 自体を始めない
  {
    const started: string[] = []
    let releaseSlow: () => void = () => {}
    const slow = new Promise<void>((r) => (releaseSlow = r))
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) {
        return Response.json(manifest(url.includes('r2-block') ? ['0_0', '1_0', '2_0', '3_0', '4_0', '5_0'] : ['9_9']))
      }
      started.push(url)
      if (url.includes('r2-block')) await slow
      return Response.json({ items: [1] })
    }
    const blockSrc = PointTileSource.for('data/r2-block/items.json')
    const farSrc = PointTileSource.for('data/r2-far/items.json')
    const blockPromise = blockSrc.ensure(2500, 500, 2600)
    await sleep(20) // 6件が実行中になる
    const farResident = new PointTileResident(farSrc, () => {}, () => {})
    farResident.update(9500, 9500, 600, 1200)
    await sleep(20) // far は待機列へ
    farResident.update(500, 500, 600, 1200) // 開始前に遠ざかった
    releaseSlow()
    await blockPromise
    await waitFor(() => farResident.pendingWork === 0, '中断後の完了')
    await sleep(20)
    const farStarted = started.filter((u) => u.includes('r2-far') && u.endsWith('9_9.json')).length
    check('開始前に不要になったタイルはfetchしない', farStarted === 0, `farFetches=${farStarted} total=${started.length}`)
  }

  // 6) 共有キャッシュの早期解放: 小さい保持半径の系統が、大きい系統の
  //    配置済みタイルを捨てて再fetchさせない
  {
    let tileFetches = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0', '4_0']))
      tileFetches++
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-shared/items.json')
    const large = new PointTileResident(src, () => {}, () => {})
    const small = new PointTileResident(src, () => {}, () => {})
    large.update(500, 500, 4600, 5200) // 0_0 と 4_0 を配置
    await waitFor(() => large.plannedCount === 2 && large.pendingWork === 0, '大きい系統の配置')
    const before = tileFetches
    small.update(500, 500, 600, 1200) // 小さい系統の update が releaseFar する
    await waitFor(() => small.pendingWork === 0, '小さい系統の完了')
    await src.ensure(4500, 500, 600)
    check('配置済み共有タイルは早期解放されない', tileFetches === before, `fetches ${before}->${tileFetches}`)
  }

  // 7) manifest の一時障害: 全域JSONへ落とさず、再試行でタイル形式に戻る
  {
    let manifestFetches = 0
    let legacyFetches = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) {
        manifestFetches++
        if (manifestFetches === 1) return new Response('boom', { status: 500 })
        return Response.json(manifest(['0_0']))
      }
      if (url.endsWith('/items.json')) legacyFetches++
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-manifest/items.json')
    const added: string[] = []
    const resident = new PointTileResident(src, (key) => void added.push(key), () => {})
    resident.update(500, 500, 600, 1200)
    const done = await waitFor(() => added.length === 1 && resident.pendingWork === 0, 'manifest再試行')
    check('manifest一時障害は全域取得せず再試行', done && legacyFetches === 0, `manifest=${manifestFetches} legacy=${legacyFetches}`)
  }

  // 8) NearestRoadIndex: 使用中（query継続）は共有を手放さず、
  //    無使用で手放しても保持中の実体があれば再構築しない
  {
    const edge = {
      kind: 'residential',
      xs: [0, 300],
      zs: [0, 0],
      pointCount: 2,
      cx: 150,
      cz: 0,
      radius: 150,
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const net = { edges: [edge] } as any
    const timers: (() => void)[] = []
    const realSetTimeout = globalThis.setTimeout
    const realClearTimeout = globalThis.clearTimeout
    const realNow = Date.now
    let now = realNow()
    // @ts-expect-error 合成タイマー
    globalThis.setTimeout = (fn: () => void) => {
      timers.push(fn)
      return { unref() {} }
    }
    // @ts-expect-error 合成タイマー
    globalThis.clearTimeout = () => {}
    Date.now = () => now
    try {
      const first = new NearestRoadIndex(net)
      const scheduled = timers.length
      now += 30_000
      first.query(10, 0) // 使用中なので手放しタイマーを張り直すはず
      check('query使用中は共有解放タイマーが延びる', timers.length > scheduled, `timers ${scheduled}->${timers.length}`)
      // 最後に張られたタイマーを発火（無使用60秒経過を模擬）
      timers[timers.length - 1]()
      const second = new NearestRoadIndex(net)
      check('保持中の索引は再構築しない', second === first)
    } finally {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      Date.now = realNow
    }
  }
  // 9) 同時取得上限: 多系統が一斉に要求しても fetch 同時数は6を超えない
  {
    let concurrent = 0
    let peak = 0
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      concurrent++
      peak = Math.max(peak, concurrent)
      await sleep(15)
      concurrent--
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0', '1_0', '2_0', '3_0']))
      return Response.json({ items: [1] })
    }
    const sources = [0, 1, 2, 3, 4].map((i) => PointTileSource.for(`data/r2-peak-${i}/items.json`))
    await Promise.all(sources.map((src) => src.ensure(1500, 500, 1600)))
    check('同時fetchは上限6以内', peak <= 6, `peak=${peak}`)
  }

  // 10) 保持半径だけ広がった場合: 取得済みで配置を保留していたタイルを配置する
  {
    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/manifest.json')) return Response.json(manifest(['0_0', '1_0']))
      return Response.json({ items: [1] })
    }
    const src = PointTileSource.for('data/r2-retain/items.json')
    const added: string[] = []
    const resident = new PointTileResident(src, (key) => void added.push(key), () => {})
    resident.update(500, 500, 1200, 700) // 1_0 は取得するが保持半径外
    await waitFor(() => resident.pendingWork === 0, '初回配置')
    resident.update(500, 500, 1200, 2400) // 保持半径だけ拡大
    const done = await waitFor(() => added.includes('1_0') && resident.pendingWork === 0, '保持半径拡大')
    check('保持半径拡大で保留タイルを配置', done, `added=${added.join()}`)
  }

} finally {
  globalThis.fetch = originalFetch
}

console.log(fail ? `NG fail=${fail}` : '全て合格')
process.exit(fail ? 1 : 0)
