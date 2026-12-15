/**
 * 既存の network.json、または旧版の network.bin を現行版（版2）の
 * network.bin に変換する（再生成なしの移行用）。
 * 使い方: node tools/road/convert-network.ts [network.json|network.bin] [出力先network.bin]
 * 省略時は apps/client/public/data/road/ の network.json があればそれを、
 * なければ同所の network.bin（版1）をその場で版2に書き換える。
 * network.json から変換した場合は network.json を消さない（確認できたら git から外す）。
 * バイナリの git 投入はWindows側の作業コピーで行うこと。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { NetworkData } from '../../packages/shared/src/network.ts'
import { decodeNetwork, encodeNetwork } from '../../packages/shared/src/networkCodec.ts'

const defaultJson = 'apps/client/public/data/road/network.json'
const defaultBin = 'apps/client/public/data/road/network.bin'
const src = process.argv[2] ?? (existsSync(defaultJson) ? defaultJson : defaultBin)
const dst = process.argv[3] ?? src.replace(/\.json$/, '.bin')
console.log(`道路ネットワークを現行版のバイナリに変換します: ${src} → ${dst}`)
const data: NetworkData = src.endsWith('.bin')
  ? (() => {
      const b = readFileSync(src)
      return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
    })()
  : (JSON.parse(readFileSync(src, 'utf8')) as NetworkData)
const bin = encodeNetwork(data)
const back = decodeNetwork(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength))
if (back.edges.length !== data.edges.length || back.points.length !== data.points.length) {
  throw new Error('変換後の件数が一致しません')
}
writeFileSync(dst, bin)
console.log(
  `エッジ ${data.edges.length} 本 / 点 ${data.points.length} 個: ${src} → ${dst}（${(bin.length / 1e6).toFixed(1)}MB）`,
)
