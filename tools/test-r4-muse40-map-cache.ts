/**
 * Muse40: 永続キャッシュと巨大読込防止（L9）の検証。
 * 実行: node tools/test-r4-muse40-map-cache.ts
 *
 * 合成試験のみ（実ブラウザ OPFS/IDB・実機は未測定。docs/r4-muse40.md）。
 */
import assert from 'node:assert/strict'
import {
  DataLoadGuardError,
  assertLegacyFallbackAllowed,
  fetchBytesGuarded,
  probeManifest,
  readBodyGuarded,
} from '../apps/client/src/game/storage/fetchGuard.ts'
import { MemoryBackend } from '../apps/client/src/game/storage/backends.ts'
import { MapDataCache } from '../apps/client/src/game/storage/mapCache.ts'
import {
  loadTileNetwork,
  parseTilesManifest,
} from '../apps/client/src/game/networkTilesClient.ts'
import {
  lastJsonLoadFailure,
  loadJsonCached,
  releaseJsonCache,
} from '../apps/client/src/game/world/dataCache.ts'
import { parseTerrainTilesManifest } from '../apps/client/src/game/world/terrainData.ts'

let passed = 0
const check = (name: string, cond: boolean) => {
  assert.ok(cond, name)
  passed++
  console.log(`ok ${name}`)
}
const MiB = 1024 * 1024
const jsonRes = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    ...init,
  })

// ---- manifest 分類と再試行 ----
{
  let calls = 0
  const probe = await probeManifest('/m.json', (raw) => ({ ok: true, manifest: raw }), {
    fetchFn: async () => { calls++; return new Response('nf', { status: 404 }) },
    retryDelayMs: 1,
  })
  check('manifest 欠落は missing・再試行なし', probe.status === 'missing' && calls === 1)
}
{
  const probe = await probeManifest('/m.json', (raw) => ({ ok: true, manifest: raw }), {
    fetchFn: async () => new Response('<html>spa</html>', { status: 200 }),
    retryDelayMs: 1,
  })
  check('manifest 破損（HTML）は corrupt', probe.status === 'corrupt')
}
{
  const probe = await probeManifest('/m.json', parseTilesManifest, {
    fetchFn: async () => jsonRes({ version: 2, tiles: [] }),
    retryDelayMs: 1,
  })
  check('manifest 旧版・未対応版は unsupported', probe.status === 'unsupported')
}
{
  let calls = 0
  const probe = await probeManifest('/m.json', parseTilesManifest, {
    fetchFn: async () => {
      calls++
      if (calls < 3) return new Response('err', { status: 503 })
      return jsonRes({
        version: 1, tileSize: 2000, origin: { lat: 0, lon: 0 },
        totalEdges: 10, totalAllEdges: 20,
        coarse: { file: 'coarse.bin', edges: 1, bytes: 3 },
        tiles: [{ key: '0_0', file: 'tile_0_0.bin', edges: 9, bytes: 4 }],
      }, { headers: { etag: '"gen1"' } })
    },
    retryDelayMs: 1,
  })
  check('manifest 一時的失敗は再試行して ok・ETag取得',
    probe.status === 'ok' && calls === 3 && probe.etag === '"gen1"')
}
{
  let calls = 0
  const probe = await probeManifest('/m.json', parseTilesManifest, {
    fetchFn: async () => { calls++; throw new Error('offline') },
    retryDelayMs: 1,
  })
  check('manifest 通信断は unavailable・再試行上限まで',
    probe.status === 'unavailable' && calls === 3)
}

// ---- フォールバック判定 ----
const headFetch = (bytes: number | null, status = 200) => async (
  _url: string | URL | Request, init?: RequestInit,
) => {
  if (init?.method === 'HEAD') {
    return new Response(null, {
      status,
      headers: bytes === null ? {} : { 'content-length': String(bytes) },
    })
  }
  return new Response(null, { status: 404 })
}
{
  const bytes = await assertLegacyFallbackAllowed('/road/network.bin', {
    maxBytes: 32 * MiB, label: '道路データ', reason: 'manifest欠落',
    fetchFn: headFetch(19 * MiB) as typeof fetch,
  })
  check('小規模（23区級）フォールバックは許可', bytes === 19 * MiB)
}
await assert.rejects(
  assertLegacyFallbackAllowed('/road/network.bin', {
    maxBytes: 32 * MiB, label: '道路データ', reason: 'manifest破損',
    fetchFn: headFetch(110 * MiB) as typeof fetch,
  }),
  (e: unknown) => e instanceof DataLoadGuardError && e.code === 'fallback-too-large',
)
check('閾値超えフォールバックはエラー表示（巨大取得しない）', true)
await assert.rejects(
  assertLegacyFallbackAllowed('/road/network.bin', {
    maxBytes: 32 * MiB, label: '道路データ', reason: 'manifest欠落',
    fetchFn: (async () => new Response(new Uint8Array(1), { status: 200 })) as typeof fetch,
  }),
  (e: unknown) => e instanceof DataLoadGuardError && e.code === 'fallback-size-unknown',
)
check('容量不明フォールバックはエラー表示', true)
{
  const bytes = await assertLegacyFallbackAllowed(
    ['/terrain/heightmap.bin', '/terrain/heightmap.json'],
    {
      maxBytes: 32 * MiB, label: '地形データ', reason: 'manifest欠落',
      allowMissing: true,
      fetchFn: headFetch(null, 404) as typeof fetch,
    },
  )
  check('従来形式自体が無い地形は平坦継続（-1）', bytes === -1)
}

// ---- 上限つきストリーム読みとイベントループ ----
{
  const res = new Response(new Uint8Array(10), {
    headers: { 'content-length': String(100 * MiB) },
  })
  await assert.rejects(
    readBodyGuarded(res, '/big.bin', { maxBytes: MiB, label: '道路データ' }),
    (e: unknown) => e instanceof DataLoadGuardError && e.code === 'response-too-large',
  )
  check('Content-Length 超過は本文を読まず打ち切り', true)
}
{
  // 合成: 64MiB を 64KiB チャンクで流し、読み手のイベントループ遅延を測る
  const total = 64 * MiB
  const chunk = new Uint8Array(64 * 1024).fill(7)
  let sent = 0
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) { controller.close(); return }
      controller.enqueue(chunk)
      sent += chunk.byteLength
    },
  })
  let maxLag = 0
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    maxLag = Math.max(maxLag, now - last - 5)
    last = now
  }, 5)
  const started = performance.now()
  const body = await readBodyGuarded(new Response(stream), '/big.bin', {
    maxBytes: 128 * MiB, label: '道路データ',
  })
  const elapsed = performance.now() - started
  clearInterval(timer)
  console.log(
    `合成64MiBストリーム: ${elapsed.toFixed(1)}ms, イベントループ最大遅延 ${maxLag.toFixed(1)}ms`,
  )
  check('大きなファイル初回要求でイベントループが止まらない（遅延<100ms）',
    body.byteLength === total && maxLag < 100)
}
{
  // 上限超過ストリームは途中で打ち切る（全量受信しない）
  let sent = 0
  const chunk = new Uint8Array(64 * 1024)
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += chunk.byteLength
      controller.enqueue(chunk)
    },
  })
  await assert.rejects(
    readBodyGuarded(new Response(stream), '/big.bin', { maxBytes: MiB, label: '道路データ' }),
    (e: unknown) => e instanceof DataLoadGuardError && e.code === 'response-too-large',
  )
  check(`受信上限で打ち切り（送信 ${sent} bytes で停止）`, sent <= 2 * MiB)
}

// ---- dataCache: 上限と失敗診断 ----
{
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => jsonRes({ ok: 1 })
    assert.deepEqual(await loadJsonCached('/small.json'), { ok: 1 })
    releaseJsonCache()
    globalThis.fetch = async () =>
      new Response('x'.repeat(2 * MiB), { headers: { 'content-length': String(2 * MiB) } })
    const data = await loadJsonCached('/huge.json', { maxBytes: MiB })
    check('巨大JSONは解析前に打ち切って null', data === null)
    check('失敗理由が引ける（軽量な失敗表示用）',
      lastJsonLoadFailure('/huge.json')?.code === 'response-too-large')
  } finally {
    releaseJsonCache()
    globalThis.fetch = original
  }
}

// ---- 永続キャッシュ: 世代・予算・追放・再訪 ----
{
  const backend = new MemoryBackend()
  let fetches = 0
  const fetchFn = (async (url: string) => {
    fetches++
    return new Response(new TextEncoder().encode(`data:${url}:v${fetches}`))
  }) as typeof fetch
  const cache = new MapDataCache({ backend, fetchFn, retries: 0, maxBudgetBytes: 1024 })
  const first = await cache.fetchBytes('/data/road/tiles/tile_0_0.bin', { generation: 'gen1' })
  await cache.flush()
  // 再起動相当: 同じ backend で新インスタンス。再訪はネットワークに出ない
  const cache2 = new MapDataCache({ backend, fetchFn, retries: 0, maxBudgetBytes: 1024 })
  const second = await cache2.fetchBytes('/data/road/tiles/tile_0_0.bin', { generation: 'gen1' })
  const stats2 = await cache2.stats()
  check('再訪時は永続キャッシュ命中で転送0',
    fetches === 1 && second.byteLength === first.byteLength && stats2.networkBytes === 0)
  // 世代が変わったら旧世代を返さない
  const third = await cache2.fetchBytes('/data/road/tiles/tile_0_0.bin', { generation: 'gen2' })
  check('世代混在なし（新世代は取り直す）',
    fetches === 2 && new TextDecoder().decode(third).endsWith('v2'))
  await cache2.flush()
  // 予算上限: maxBudgetBytes で頭打ち（estimate が無くても enforce は
  // budgetBytes() が null の環境では効かないため、明示予算で確認）
  const cache3 = new MapDataCache({
    backend: new MemoryBackend(), fetchFn, retries: 0, budgetBytes: 64,
  })
  for (let i = 0; i < 8; i++) {
    await cache3.fetchBytes(`/data/road/tiles/tile_${i}_0.bin`, { generation: 'gen1' })
    await cache3.flush()
  }
  const stats3 = await cache3.stats()
  check(`容量制限とLRU追放（保持 ${stats3.bytes}B / 予算64B・追放${stats3.evictions}件）`,
    stats3.bytes <= 64 && stats3.evictions > 0)
  // 受信上限
  await assert.rejects(
    cache.fetchBytes('/data/road/tiles/huge.bin', { generation: 'gen1', maxBytes: 4 }),
    (e: unknown) => e instanceof DataLoadGuardError && e.code === 'response-too-large',
  )
  check('永続キャッシュ経由でも受信上限で打ち切り', true)
}

// ---- loadTileNetwork のガード配線 ----
{
  const original = globalThis.fetch
  try {
    let legacyGets = 0
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/road/tiles/manifest.json')) {
        return new Response('nf', { status: 404 })
      }
      if (String(url).endsWith('/road/network.bin')) {
        if (init?.method === 'HEAD') {
          return new Response(null, { headers: { 'content-length': String(90 * MiB) } })
        }
        legacyGets++
        return new Response(new Uint8Array(1))
      }
      return new Response('nf', { status: 404 })
    }) as typeof fetch
    await assert.rejects(
      loadTileNetwork('/data', { x: 0, z: 0 }),
      (e: unknown) => e instanceof DataLoadGuardError && e.code === 'fallback-too-large',
    )
    check('manifest欠落＋巨大従来形式は全域取得せずエラー', legacyGets === 0)

    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/road/tiles/manifest.json')) {
        return new Response('{broken', { status: 200 })
      }
      if (init?.method === 'HEAD') {
        return new Response(null, { headers: { 'content-length': String(19 * MiB) } })
      }
      return new Response('nf', { status: 404 })
    }) as typeof fetch
    const legacy = await loadTileNetwork('/data', { x: 0, z: 0 })
    check('manifest破損＋小規模従来形式は従来方式へ（互換）', legacy === null)
  } finally {
    globalThis.fetch = original
  }
}

// ---- 地形 manifest 検証 ----
{
  const ok = parseTerrainTilesManifest({
    version: 1, originX: 0, originZ: 0, spacing: 20, cols: 6511, rows: 4217,
    tileCells: 250, tileCols: 27, tileRows: 17,
    coarse: { file: 'coarse.bin', spacing: 80, cols: 1628, rows: 1055 },
    coarseFactor: 4, minCm: -200, maxCm: 32000,
  }, 50)
  check('一都三県地形manifestは通る', ok.ok)
  const old = parseTerrainTilesManifest({ version: 2 }, 50)
  check('地形manifest旧版は unsupported', !old.ok && old.kind === 'unsupported')
  const huge = parseTerrainTilesManifest({
    version: 1, originX: 0, originZ: 0, spacing: 20, cols: 6511, rows: 4217,
    tileCells: 5000, tileCols: 2, tileRows: 1,
    coarse: { file: 'coarse.bin', spacing: 80, cols: 1628, rows: 1055 },
    coarseFactor: 4, minCm: -200, maxCm: 32000,
  }, 50)
  check('巨大詳細タイル寸法は取得前に弾く', !huge.ok && huge.kind === 'corrupt')
}

// ---- fetchBytesGuarded 再試行 ----
{
  let calls = 0
  const data = await fetchBytesGuarded('/x.bin', {
    maxBytes: MiB, retryDelayMs: 1,
    fetchFn: (async () => {
      calls++
      if (calls === 1) return new Response('err', { status: 500 })
      return new Response(new Uint8Array([1, 2, 3]))
    }) as typeof fetch,
  })
  check('一時的失敗は再試行して成功', calls === 2 && data.byteLength === 3)
}

// ---- 再訪計測（合成）: 初期タイル相当16枚・合計約1.6MiB ----
{
  const backend = new MemoryBackend()
  const sizes = Array.from({ length: 16 }, (_, i) => 80 * 1024 + i * 1024)
  let networkBytes = 0
  const fetchFn = (async (url: string) => {
    const i = Number(/tile_(\d+)/.exec(url)?.[1] ?? 0)
    networkBytes += sizes[i]
    return new Response(new Uint8Array(sizes[i]))
  }) as typeof fetch
  const run = async () => {
    const cache = new MapDataCache({ backend, fetchFn, retries: 0 })
    const started = performance.now()
    for (let i = 0; i < sizes.length; i++) {
      await cache.fetchBytes(`/data/road/tiles/tile_${i}.bin`, { generation: 'gen1', bytes: sizes[i] })
    }
    await cache.flush()
    return performance.now() - started
  }
  const firstMs = await run()
  const firstBytes = networkBytes
  networkBytes = 0
  const secondMs = await run()
  console.log(
    `合成再訪: 初回 ${firstMs.toFixed(1)}ms/${firstBytes}B → 再訪 ${secondMs.toFixed(1)}ms/${networkBytes}B`,
  )
  check('再訪時はタイル転送0（manifest分のみ別途）', networkBytes === 0)
}

console.log(`\n${passed} checks passed`)
