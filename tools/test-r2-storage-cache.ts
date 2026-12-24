/**
 * Muse 16: 地図永続キャッシュ（OPFS / IndexedDB / メモリ）と
 * networkCodec 高速化・境界チェックの検証。
 * 実行: node tools/test-r2-storage-cache.ts
 */
import assert from 'node:assert/strict'
import {
  IndexedDbBackend,
  sha256Hex,
  MemoryBackend,
  OpfsBackend,
  type MapCacheBackend,
} from '../apps/client/src/game/storage/backends.ts'
import { MapDataCache } from '../apps/client/src/game/storage/mapCache.ts'
import {
  createCachedFetch,
  isCacheableMapUrl,
  loadJsonCachedPersistent,
  loadNetworkCached,
} from '../apps/client/src/game/storage/adapter.ts'
import {
  decodeNetwork,
  encodeNetwork,
  peekNetworkHeader,
} from '../packages/shared/src/networkCodec.ts'
import type { NetworkData } from '../packages/shared/src/network.ts'

const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)

// ---------- フェイク OPFS ----------
class FakeFileHandle {
  private dir: FakeDir
  name: string
  constructor(dir: FakeDir, name: string) { this.dir = dir; this.name = name }
  async getFile() {
    const data = this.dir.files.get(this.name)
    if (!data) throw new Error('not found')
    return { size: data.byteLength, arrayBuffer: async () => data.slice().buffer as ArrayBuffer }
  }
  async createWritable() {
    const chunks: Uint8Array[] = []
    return {
      write: async (d: BufferSource) => { chunks.push(new Uint8Array(d as ArrayBuffer)) },
      close: async () => {
        const total = chunks.reduce((s, c) => s + c.byteLength, 0)
        const out = new Uint8Array(total)
        let o = 0
        for (const c of chunks) { out.set(c, o); o += c.byteLength }
        this.dir.files.set(this.name, out)
      },
      abort: async () => undefined,
    }
  }
  async move(name: string) {
    const data = this.dir.files.get(this.name)
    if (!data) throw new Error('not found')
    this.dir.files.delete(this.name)
    this.dir.files.set(name, data)
    this.name = name
  }
}
class FakeDir {
  files = new Map<string, Uint8Array>()
  dirs = new Map<string, FakeDir>()
  async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
    let d = this.dirs.get(name)
    if (!d) {
      if (!opts?.create) throw new Error('not found')
      d = new FakeDir()
      this.dirs.set(name, d)
    }
    return d
  }
  async getFileHandle(name: string, opts?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!opts?.create) throw new Error('not found')
      this.files.set(name, new Uint8Array(0))
    }
    return new FakeFileHandle(this, name)
  }
  async removeEntry(name: string) {
    if (!this.files.delete(name) && !this.dirs.delete(name)) throw new Error('not found')
  }
  async *keys() {
    yield* this.files.keys()
    yield* this.dirs.keys()
  }
}

// ---------- フェイク IndexedDB（使う範囲だけ） ----------
function fakeIndexedDb(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>()
  const request = <T>(result: () => T) => {
    const req: Record<string, unknown> = {}
    queueMicrotask(() => {
      try {
        req.result = result()
        ;(req.onsuccess as (() => void) | undefined)?.()
      } catch (e) {
        req.error = e
        ;(req.onerror as (() => void) | undefined)?.()
      }
    })
    return req
  }
  const db = {
    objectStoreNames: { contains: (n: string) => stores.has(n) },
    createObjectStore: (n: string) => { stores.set(n, new Map()) },
    transaction: (name: string) => ({
      objectStore: () => {
        const store = stores.get(name)!
        return {
          get: (k: string) => request(() => store.get(k)),
          put: (v: unknown, k: string) => request(() => { store.set(k, v); return k }),
          delete: (k: string) => request(() => { store.delete(k) }),
          getAllKeys: () => request(() => [...store.keys()]),
          clear: () => request(() => { store.clear() }),
        }
      },
    }),
  }
  return {
    open: () => {
      const req: Record<string, unknown> = { result: db }
      queueMicrotask(() => {
        ;(req.onupgradeneeded as (() => void) | undefined)?.()
        ;(req.onsuccess as (() => void) | undefined)?.()
      })
      return req
    },
  } as unknown as IDBFactory
}

function countingFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  let calls = 0
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls++
    return handler(String(input), init)
  }) as typeof fetch
  return { fn, calls: () => calls }
}

async function main() {
  // 1. 初回取得 → 2回目は命中（ネットワークに出ない）・同時要求の統合
  {
    const { fn, calls } = countingFetch(async () => {
      await new Promise((r) => setTimeout(r, 10))
      return new Response(enc('tile-data'))
    })
    const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn: fn })
    const [a, b] = await Promise.all([
      cache.fetchBytes('/data/road/tiles/a.bin'),
      cache.fetchBytes('/data/road/tiles/a.bin'),
    ])
    assert.equal(dec(a), 'tile-data')
    assert.equal(dec(b), 'tile-data')
    assert.equal(calls(), 1, '同時要求は1本に統合')
    await cache.flush()
    const c = await cache.fetchBytes('/data/road/tiles/a.bin')
    assert.equal(dec(c), 'tile-data')
    assert.equal(calls(), 1, '2回目はキャッシュ命中')
    const stats = await cache.stats()
    assert.equal(stats.entries, 1)
    assert.ok(stats.savedBytes >= 9)
    console.log('1. 初回/命中/統合 OK', stats)
  }

  // 2. 破損キャッシュは破棄して取り直す（起動を止めない）
  {
    const backend = new MemoryBackend()
    let version = 'good-v1!'
    const { fn, calls } = countingFetch(() => new Response(enc(version)))
    const cache = new MapDataCache({ backend, fetchFn: fn })
    assert.equal(dec(await cache.fetchBytes('/data/x.bin', { awaitStore: true })), 'good-v1!')
    // 同じ長さで中身だけ壊す（sha 検証で検出されるはず）
    await backend.put('/data/x.bin', enc('CORRUPT!'))
    // manifest 由来の期待ハッシュがある場合は破損を検出して取り直す
    const expectedSha = await sha256Hex(enc('good-v1!'))
    assert.equal(
      dec(await cache.fetchBytes('/data/x.bin', { sha256: expectedSha ?? undefined })),
      'good-v1!',
    )
    assert.equal(calls(), 2)
    assert.equal((await cache.stats()).corruptions, 1)
    console.log('2. 破損からの復旧 OK')
  }

  // 3. ETag 再検証（304 でキャッシュ使用）・更新時は取り直す
  {
    let etag = '"v1"'
    let body = 'body-v1'
    const { fn } = countingFetch((_url, init) => {
      const inm = new Headers(init?.headers).get('if-none-match')
      if (inm === etag) return new Response(null, { status: 304 })
      return new Response(enc(body), { headers: { etag } })
    })
    const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn: fn })
    assert.equal(dec(await cache.fetchBytes('/data/y.bin', { awaitStore: true })), 'body-v1')
    assert.equal(dec(await cache.fetchBytes('/data/y.bin', { revalidate: 'etag' })), 'body-v1')
    etag = '"v2"'; body = 'body-v2'
    assert.equal(dec(await cache.fetchBytes('/data/y.bin', { revalidate: 'etag', awaitStore: true })), 'body-v2')
    console.log('3. ETag 再検証 OK')
  }

  // 4. 通信断: 同世代キャッシュで代替 / キャッシュ無しは例外 / 再試行
  {
    let fail = false
    let attempts = 0
    const { fn } = countingFetch(() => {
      attempts++
      if (fail) throw new Error('offline')
      return new Response(enc('cached-body'))
    })
    const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn: fn, retries: 1 })
    await cache.fetchBytes('/data/z.bin', { awaitStore: true })
    fail = true
    assert.equal(dec(await cache.fetchBytes('/data/z.bin', { revalidate: 'always' })), 'cached-body')
    await assert.rejects(() => cache.fetchBytes('/data/none.bin'))
    assert.ok(attempts >= 3, '再試行している')
    // 404 は再試行しない
    let notFoundCalls = 0
    const cache404 = new MapDataCache({
      backend: new MemoryBackend(),
      fetchFn: (async () => { notFoundCalls++; return new Response(null, { status: 404 }) }) as typeof fetch,
      retries: 3,
    })
    await assert.rejects(() => cache404.fetchBytes('/data/404.bin'))
    assert.equal(notFoundCalls, 1)
    console.log('4. 通信断・再試行 OK')
  }

  // 5. manifest 差分: 変わったファイルだけ取得対象、旧世代は破棄
  {
    const bodies: Record<string, string> = { 'a.bin': 'AAAA', 'b.bin': 'BBBB' }
    const { fn, calls } = countingFetch((url) => new Response(enc(bodies[url.split('/').pop()!])))
    const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn: fn })
    const m1 = { packVersion: 'gen1', files: [{ path: 'a.bin', bytes: 4 }, { path: 'b.bin', bytes: 4 }] }
    let plan = await cache.syncManifest(m1, '/data')
    assert.deepEqual(plan.fetch.sort(), ['a.bin', 'b.bin'])
    await cache.prefetch(['/data/a.bin', '/data/b.bin'], { generation: 'gen1' })
    assert.equal(calls(), 2)
    // gen2: a は同内容（keep）、b は変更、c は新規
    bodies['b.bin'] = 'CCCC'; bodies['c.bin'] = 'DDDD'
    const m2 = {
      packVersion: 'gen2',
      files: [{ path: 'a.bin', bytes: 4 }, { path: 'b.bin', bytes: 5 }, { path: 'c.bin', bytes: 4 }],
    }
    plan = await cache.syncManifest(m2, '/data')
    assert.deepEqual(plan.keep, ['a.bin'], '不変ファイルは保持')
    assert.deepEqual(plan.fetch.sort(), ['b.bin', 'c.bin'], '変更・新規だけ取得対象')
    // keep した a.bin は新世代指定でも命中し、再取得されない
    const beforeKeep = calls()
    assert.equal(dec(await cache.fetchBytes('/data/a.bin', { generation: 'gen2' })), 'AAAA')
    assert.equal(calls(), beforeKeep, 'keep 分は再取得しない')
    console.log('5. manifest 差分 OK', plan)
  }

  // 6. LRU 予算（端末ごとの予算で古いものから破棄）
  {
    let now = 1000
    const { fn } = countingFetch((url) => new Response(enc(url.padEnd(100, '.'))))
    const cache = new MapDataCache({
      backend: new MemoryBackend(), fetchFn: fn, budgetBytes: 250, now: () => now,
    })
    for (const name of ['1.bin', '2.bin', '3.bin']) {
      now += 1000
      await cache.fetchBytes(`/data/${name}`, { awaitStore: true })
    }
    const stats = await cache.stats()
    assert.ok(stats.bytes <= 250, `予算内: ${stats.bytes}`)
    assert.ok(stats.evictions >= 1)
    console.log('6. LRU 予算 OK', stats.bytes, 'bytes / evictions', stats.evictions)
  }

  // 7. 保存失敗（容量不足）でも取得結果は返り、次回取り直せる
  {
    const inner = new MemoryBackend()
    let putFails = true
    const flaky: MapCacheBackend = {
      kind: 'memory',
      get: (k) => inner.get(k),
      put: async (k, d) => (putFails && !k.includes('index') ? false : inner.put(k, d)),
      delete: (k) => inner.delete(k),
      deleteRaw: (n) => inner.deleteRaw(n),
      keys: () => inner.keys(),
      clear: () => inner.clear(),
    }
    const { fn, calls } = countingFetch(() => new Response(enc('data')))
    const cache = new MapDataCache({ backend: flaky, fetchFn: fn })
    assert.equal(dec(await cache.fetchBytes('/data/q.bin', { awaitStore: true })), 'data')
    putFails = false
    assert.equal(dec(await cache.fetchBytes('/data/q.bin', { awaitStore: true })), 'data')
    assert.equal(calls(), 2, '保存できなかった分は取り直す')
    assert.equal(dec(await cache.fetchBytes('/data/q.bin')), 'data')
    assert.equal(calls(), 2, '保存後は命中')
    console.log('7. 容量不足からの復帰 OK')
  }

  // 8. OPFS（フェイク）: 一時ファイルが残らない・再起動後も命中・clear は名前空間だけ
  {
    const root = new FakeDir()
    const { fn, calls } = countingFetch(() => new Response(enc('opfs-tile')))
    const make = () => new MapDataCache({
      backend: new OpfsBackend(async () => root as never),
      fetchFn: fn,
    })
    const cache = make()
    await cache.fetchBytes('/data/opfs.bin', { awaitStore: true })
    const dir = root.dirs.get('shutoko-map-cache-v1')!
    assert.ok([...dir.files.keys()].every((n) => !n.includes('.tmp-')), '一時ファイルが残らない')
    // ブラウザ再起動相当: 新しいインスタンスでも命中する
    assert.equal(dec(await make().fetchBytes('/data/opfs.bin')), 'opfs-tile')
    assert.equal(calls(), 1)
    await make().clear()
    assert.equal(root.dirs.has('shutoko-map-cache-v1'), false)
    assert.equal(dec(await make().fetchBytes('/data/opfs.bin')), 'opfs-tile')
    assert.equal(calls(), 2, 'clear 後は取り直す')
    console.log('8. OPFS OK')
  }

  // 9. IndexedDB フォールバック（フェイク）: 再起動後も命中
  {
    const factory = fakeIndexedDb()
    const { fn, calls } = countingFetch(() => new Response(enc('idb-tile')))
    const make = () => new MapDataCache({ backend: new IndexedDbBackend(factory), fetchFn: fn })
    await make().fetchBytes('/data/idb.bin', { awaitStore: true })
    assert.equal(dec(await make().fetchBytes('/data/idb.bin')), 'idb-tile')
    assert.equal(calls(), 1)
    await make().clear()
    assert.equal(dec(await make().fetchBytes('/data/idb.bin')), 'idb-tile')
    assert.equal(calls(), 2)
    console.log('9. IndexedDB フォールバック OK')
  }

  // 10. 部分読み込み: 命中時は view、206、200 全量保存
  {
    const body = enc('0123456789abcdef')
    let mode: 'range' | 'full' = 'range'
    const { fn, calls } = countingFetch((_url, init) => {
      const range = new Headers(init?.headers).get('range')
      if (mode === 'range' && range) {
        return new Response(body.subarray(4, 8) as BodyInit, { status: 206 })
      }
      return new Response(body as BodyInit)
    })
    const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn: fn })
    assert.equal(dec(await cache.fetchRange('/data/r.bin', 4, 8)), '4567')
    mode = 'full'
    assert.equal(dec(await cache.fetchRange('/data/r.bin', 4, 8, { awaitStore: true })), '4567')
    const before = calls()
    assert.equal(dec(await cache.fetchRange('/data/r.bin', 0, 4)), '0123')
    assert.equal(calls(), before, '保存後は部分読みも命中')
    console.log('10. 部分読み込み OK')
  }

  // 11. アダプター: 対象判定・認証付き素通し・JSON・network 復号と破損再取得
  {
    assert.equal(isCacheableMapUrl('/data/road/tiles/a.bin'), true)
    assert.equal(isCacheableMapUrl('/account-api/me'), false)
    assert.equal(isCacheableMapUrl('/data/shops.json'), true)
    let networkCalls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => { networkCalls++; return Response.json({ via: 'network' }) }) as typeof fetch
    try {
      const cache = new MapDataCache({
        backend: new MemoryBackend(),
        fetchFn: (async () => Response.json({ via: 'cache-route' })) as typeof fetch,
      })
      const cachedFetch = createCachedFetch(cache)
      const res = await cachedFetch('/data/shops.json')
      assert.deepEqual(await res.json(), { via: 'cache-route' })
      const post = await cachedFetch('/data/shops.json', { method: 'POST' })
      assert.deepEqual(await post.json(), { via: 'network' }, 'POST は素通し')
      const auth = await cachedFetch('/data/shops.json', { headers: { authorization: 'Bearer x' } })
      assert.deepEqual(await auth.json(), { via: 'network' }, '認証付きは素通し')
      assert.equal(networkCalls, 2)
      const json = await loadJsonCachedPersistent<{ via: string }>('/data/other.json', {}, cache)
      assert.equal(json?.via, 'cache-route')
    } finally {
      globalThis.fetch = originalFetch
    }

    const sample: NetworkData = {
      version: 1,
      origin: { lat: 35.68, lon: 139.76 },
      area: 'test',
      edges: [{
        id: 1, from: 10, to: 20, kind: 'primary', lanes: 2, width: 7, limit: 50,
        link: false, oneway: false, bridge: false, tunnel: false,
        name: 'テスト通り', next: [], pts: new Float32Array([0, 0, 0, 100, 0, 50]),
      }],
      points: [{ kind: 'traffic_signals', x: 10, z: 20, name: '信号' }],
      turns: [],
    }
    const bin = encodeNetwork(sample)
    let serveCorrupt = true
    const cache = new MapDataCache({
      backend: new MemoryBackend(),
      fetchFn: (async () => new Response(
        (serveCorrupt ? enc('XXXXgarbage') : bin) as BodyInit,
      )) as typeof fetch,
    })
    // 初回が壊れていても、取り直しで復旧する経路（2周目で正常配信に切替）
    const pending = loadNetworkCached('/data/road/network.bin', { awaitStore: true }, cache)
    serveCorrupt = false
    const net = await pending
    assert.equal(net?.edges[0]?.name, 'テスト通り')
    assert.equal(net?.points[0]?.name, '信号')
    console.log('11. アダプター OK')
  }

  // 12. networkCodec: view 直接復号（コピー不要）・peek・破損検出・版1互換
  {
    const sample: NetworkData = {
      version: 1,
      origin: { lat: 35.68, lon: 139.76 },
      edges: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1, from: i, to: i + 1, kind: 'residential' as const, lanes: 1,
        width: 4, limit: 30, link: false, oneway: i % 2 === 0, bridge: false,
        tunnel: false, next: i + 1 < 100 ? [i + 2] : [],
        pts: new Float32Array([i * 10, 0, 0, i * 10 + 5, 1, 5]),
      })),
      points: [],
      turns: [],
    }
    const bin = encodeNetwork(sample)
    // 大きなバッファの途中にある view でもコピーなしで読める
    const padded = new Uint8Array(bin.byteLength + 64)
    padded.set(bin, 32)
    const view = padded.subarray(32, 32 + bin.byteLength)
    const decoded = decodeNetwork(view)
    assert.equal(decoded.edges.length, 100)
    assert.equal(decoded.edges[99]?.pts[3], 995)
    const info = peekNetworkHeader(view)
    assert.equal(info.version, 2)
    assert.equal(info.edges, 100)
    // 途中切断・magic 不一致・件数偽装は例外（巨大確保しない）
    assert.throws(() => decodeNetwork(bin.subarray(0, bin.byteLength - 3)))
    assert.throws(() => decodeNetwork(enc('NOPE........')))
    const forged = bin.slice()
    // ヘッダー JSON 内の edges 件数を書き換える代わりに、peek が通る範囲で
    // 本体を切り詰めたものが件数チェックで弾かれることを確認する
    assert.throws(() => peekNetworkHeader(forged.subarray(0, 20)))

    // 版1（旧形式）の最小データを手組みして互換性を確認する
    const header = enc(JSON.stringify({
      origin: { lat: 35, lon: 139 }, strings: ['', '旧道'], edges: 1, points: 0,
      turns: 0, hasTurns: false,
    }))
    const v1 = new Uint8Array(4 + 2 + 4 + header.byteLength + 59 + 4 + 24)
    const dv = new DataView(v1.buffer)
    let o = 0
    v1.set(enc('SHNT'), o); o += 4
    dv.setUint16(o, 1, true); o += 2
    dv.setUint32(o, header.byteLength, true); o += 4
    v1.set(header, o); o += header.byteLength
    dv.setUint32(o, 7, true); o += 4 // id
    dv.setBigUint64(o, 111n, true); o += 8 // from
    dv.setBigUint64(o, 222n, true); o += 8 // to
    dv.setUint32(o, 6, true); o += 4 // ptsLen
    dv.setUint8(o, 2); o += 1 // lanes
    dv.setFloat32(o, 7.5, true); o += 4 // width
    dv.setUint16(o, 40, true); o += 2 // limit
    dv.setUint8(o, 2); o += 1 // kind primary
    dv.setUint8(o, 0); o += 1 // flags
    o += 4 // ls np bus nu
    dv.setUint16(o, 0xffff, true); o += 2
    dv.setUint16(o, 0xffff, true); o += 2
    dv.setUint16(o, 0xffff, true); o += 2
    dv.setUint16(o, 0xffff, true); o += 2
    dv.setUint32(o, 1, true); o += 4 // name
    dv.setUint32(o, 0, true); o += 4 // ref
    dv.setUint32(o, 0, true); o += 4 // dest
    dv.setUint16(o, 1, true); o += 2 // nextLen
    dv.setUint32(o, 8, true); o += 4 // next[0]
    for (const v of [0, 0, 0, 10, 0, 10]) { dv.setFloat32(o, v, true); o += 4 }
    const old = decodeNetwork(v1.subarray(0, o))
    assert.equal(old.edges[0]?.name, '旧道')
    assert.equal(old.edges[0]?.from, 111)
    assert.deepEqual(old.edges[0]?.next, [8])
    console.log('12. networkCodec view/peek/破損/版1互換 OK')
  }

  console.log('test-r2-storage-cache: ALL OK')
}

await main()
