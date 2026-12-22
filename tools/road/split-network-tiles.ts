/**
 * network.bin をタイル群＋粗い全体グラフに分割する（一都三県拡大の遅延読み込み用）。
 *
 * 使い方:
 *   node tools/road/split-network-tiles.ts [network.bin] [出力フォルダ] [タイル大きさm]
 * 省略時は apps/client/public/data/road/network.bin →
 * apps/client/public/data/road/tiles/（manifest.json + coarse.bin + tile_*.bin）。
 *
 * クライアントは tiles/manifest.json があれば近傍タイル＋粗グラフだけを
 * 常駐させる（なければ従来どおり network.bin 全域読み込み）。
 * サーバー・オフラインWorkerは従来どおり network.bin 全域を使うため、
 * network.bin 自体は残すこと。生成物の git 投入はWindows側の作業コピーで行う。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeNetwork, encodeNetwork } from '../../packages/shared/src/networkCodec.ts'
import { NETWORK_TILE_SIZE, splitNetworkData } from '../../packages/shared/src/networkTiles.ts'

const src = process.argv[2] ?? 'apps/client/public/data/road/network.bin'
const outDir = process.argv[3] ?? 'apps/client/public/data/road/tiles'
const tileSize = Number(process.argv[4] ?? NETWORK_TILE_SIZE)
console.log(`道路ネットワークをタイル分割します: ${src} → ${outDir}（タイル ${tileSize}m）`)
const buf = readFileSync(src)
const data = decodeNetwork(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
console.log(
  `エッジ ${data.edges.length} 本 / 点 ${data.points.length} 個 / 方向規制 ${data.turns?.length ?? 0} 件` +
    (data.area ? ` / 範囲 ${data.area}` : ''),
)
const split = splitNetworkData(data, tileSize)
mkdirSync(outDir, { recursive: true })

let totalBytes = 0
const coarseBin = encodeNetwork(split.coarse, { preserveNodeIds: true })
writeFileSync(join(outDir, split.manifest.coarse.file), coarseBin)
split.manifest.coarse.bytes = coarseBin.length
totalBytes += coarseBin.length
console.log(
  `粗グラフ ${split.manifest.coarse.file}: エッジ ${split.coarse.edges.length} 本 / ${(coarseBin.length / 1e6).toFixed(2)}MB`,
)

let tileEdgeTotal = 0
for (const info of split.manifest.tiles) {
  const tile = split.tiles.get(info.key)!
  const bin = encodeNetwork(tile, { preserveNodeIds: true })
  // 書き出し前に往復確認（件数とrevが保たれること）
  const back = decodeNetwork(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength))
  if (back.edges.length !== tile.edges.length) {
    throw new Error(`タイル ${info.key} の往復で件数が一致しません`)
  }
  writeFileSync(join(outDir, info.file), bin)
  info.bytes = bin.length
  totalBytes += bin.length
  tileEdgeTotal += info.edges
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(split.manifest, null, 1))
console.log(
  `タイル ${split.manifest.tiles.length} 枚（境界重複込みエッジ ${tileEdgeTotal} 本）/ ` +
    `合計 ${(totalBytes / 1e6).toFixed(1)}MB（元 ${(buf.length / 1e6).toFixed(1)}MB）`,
)
console.log(
  `全域エッジ ${split.manifest.totalEdges} 本 / 有向 ${split.manifest.totalAllEdges} 本。` +
    'クライアントは manifest.json があると近傍タイル＋粗グラフだけを常駐させます',
)
