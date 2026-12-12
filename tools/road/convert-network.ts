/**
 * 既存の network.json を network.bin に変換する（再生成なしの移行用）。
 * 使い方: node tools/road/convert-network.ts [network.json] [network.bin]
 * 省略時は apps/client/public/data/road/ の同名ファイル。
 * 変換後も network.json は消さない（確認できたら git から外す）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import type { NetworkData } from '../../packages/shared/src/network.ts'
import { decodeNetwork, encodeNetwork } from '../../packages/shared/src/networkCodec.ts'

const src = process.argv[2] ?? 'apps/client/public/data/road/network.json'
const dst = process.argv[3] ?? src.replace(/\.json$/, '.bin')
console.log(`道路ネットワークをバイナリに変換します: ${src} → ${dst}`)
const data = JSON.parse(readFileSync(src, 'utf8')) as NetworkData
const bin = encodeNetwork(data)
const back = decodeNetwork(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength))
if (back.edges.length !== data.edges.length || back.points.length !== data.points.length) {
  throw new Error('変換後の件数が一致しません')
}
writeFileSync(dst, bin)
console.log(
  `エッジ ${data.edges.length} 本 / 点 ${data.points.length} 個: ${src} → ${dst}（${(bin.length / 1e6).toFixed(1)}MB）`,
)
