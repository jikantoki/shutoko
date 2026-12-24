/**
 * Muse 16: 地図永続キャッシュと networkCodec の性能比較。
 * 実行: node tools/bench-r2-storage-cache.ts
 *
 * 実データ（1.3GB）ではなく合成データで測る。見るのは比率:
 * - 2回目読み込み（キャッシュ命中 vs ネットワーク取得+解析）
 * - decodeNetwork の view 直接読み vs 従来の slice コピー経由
 * - peekNetworkHeader（ヘッダーのみ）vs 全復号
 */
import { MemoryBackend } from '../apps/client/src/game/storage/backends.ts'
import { MapDataCache } from '../apps/client/src/game/storage/mapCache.ts'
import {
  decodeNetwork,
  encodeNetwork,
  peekNetworkHeader,
} from '../packages/shared/src/networkCodec.ts'
import type { NetworkData } from '../packages/shared/src/network.ts'

function syntheticNetwork(edgeCount: number): NetworkData {
  const edges: NetworkData['edges'] = new Array(edgeCount)
  for (let i = 0; i < edgeCount; i++) {
    const x = (i % 1000) * 37.5
    const z = Math.floor(i / 1000) * 41.25
    edges[i] = {
      id: i + 1, from: i, to: i + 1,
      kind: i % 17 === 0 ? 'motorway' : 'residential',
      lanes: 1 + (i % 3), width: 4 + (i % 5), limit: 30 + (i % 4) * 10,
      link: false, oneway: i % 2 === 0, bridge: false, tunnel: false,
      ...(i % 23 === 0 ? { name: `通り${i % 500}` } : {}),
      next: i + 1 < edgeCount ? [i + 2] : [],
      pts: new Float32Array([x, 0, z, x + 12.34, 0.5, z + 8.76, x + 25, 1, z + 17.5]),
    }
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points: [], turns: [] }
}

async function timeit(label: string, runs: number, fn: () => unknown | Promise<unknown>): Promise<number> {
  // ウォームアップ 1 回
  await fn()
  const start = performance.now()
  for (let i = 0; i < runs; i++) await fn()
  const ms = (performance.now() - start) / runs
  console.log(`${label}: ${ms.toFixed(2)} ms/回`)
  return ms
}

async function main() {
  const edgeCount = 200_000
  const bin = encodeNetwork(syntheticNetwork(edgeCount))
  console.log(`合成 network.bin: edges=${edgeCount} bytes=${bin.byteLength} (${(bin.byteLength / 1e6).toFixed(1)} MB)`)

  // 従来経路: Uint8Array から ArrayBuffer を slice コピーしてから復号
  const copyMs = await timeit('decodeNetwork（従来: sliceコピー+復号）', 5, () => {
    const copy = bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer
    return decodeNetwork(copy).edges.length
  })
  const viewMs = await timeit('decodeNetwork（新: view直接）        ', 5, () => {
    return decodeNetwork(bin).edges.length
  })
  const peekMs = await timeit('peekNetworkHeader（ヘッダーのみ）    ', 50, () => peekNetworkHeader(bin).edges)
  console.log(`  view化の短縮: ${((1 - viewMs / copyMs) * 100).toFixed(1)}% / peek は全復号の ${(peekMs / viewMs * 100).toFixed(2)}%`)

  // キャッシュ: ネットワーク遅延 30ms + 転送を模した取得 vs 命中
  const tiles = 40
  const tileBytes = 256 * 1024
  const payload = new Uint8Array(tileBytes).fill(7)
  let networkCalls = 0
  const fetchFn = (async () => {
    networkCalls++
    await new Promise((r) => setTimeout(r, 30))
    return new Response(payload.slice() as BodyInit)
  }) as typeof fetch
  const cache = new MapDataCache({ backend: new MemoryBackend(), fetchFn })
  const urls = Array.from({ length: tiles }, (_, i) => `/data/road/tiles/t${i}.bin`)

  const coldStart = performance.now()
  await cache.prefetch(urls, { concurrency: 4 })
  const coldMs = performance.now() - coldStart
  const warmStart = performance.now()
  await cache.prefetch(urls, { concurrency: 4 })
  const warmMs = performance.now() - warmStart
  const stats = await cache.stats()
  console.log(`タイル${tiles}枚（各${tileBytes / 1024}KB, 遅延30ms模擬）:`)
  console.log(`  初回: ${coldMs.toFixed(0)} ms / 2回目: ${warmMs.toFixed(1)} ms（短縮 ${((1 - warmMs / coldMs) * 100).toFixed(1)}%）`)
  console.log(`  ネットワーク取得: ${networkCalls} 回（2回目は 0 回のはず）/ 省けた転送: ${(stats.savedBytes / 1e6).toFixed(1)} MB`)
  console.log('※ 実機の OPFS/IndexedDB 読み出しはメモリより遅いが、ネットワーク遅延+転送よりは桁違いに速い想定。実測は docs/r2-muse-storage.md の確認手順で取ること')
}

await main()
