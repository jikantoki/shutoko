/**
 * 道路ネットワークから車道の区間の列だけを抜き出して work/ に置く。
 * road-overlap.ts が自動で呼ぶ（手で実行する必要はない）。
 *
 *   node --max-old-space-size=5800 tools/plateau/road-segments.ts <network.bin> <出力 road-segments.bin>
 *
 * 全域の RoadNetwork は構築だけで約6GB使うので、建物との突き合わせと同じ
 * プロセスでは持たない。ゲームと同じ位置合わせ（alignRamps など）を通した後の
 * 折れ線を使うため、network.bin を直接読まず RoadNetwork を経由する。
 *
 * 出力（リトルエンディアン）:
 *   'RSG1' / u32 メタJSONのバイト数 / メタJSON（4バイト境界まで空白で詰める）
 *   区間ごと 36バイト: f32 ax, ay, az, bx, by, bz, 半幅 / i32 エッジID / u32 フラグ（roadOverlap.ts）
 *   エッジごと u8: 道路の種別（メタの kinds の番号）
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { RoadNetwork } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'
import { RoadSegments } from './roadOverlap.ts'

export interface RoadSegmentsMeta { source: string; segments: number; edges: number; kinds: string[] }

/** キャッシュがどの network.bin から作られたか（無ければ null）。本体は読まない */
export function roadSegmentsSource(path: string): string | null {
  if (!existsSync(path)) return null
  const fd = openSync(path, 'r')
  const b = Buffer.alloc(4096)
  const n = readSync(fd, b, 0, b.length, 0)
  closeSync(fd)
  if (n < 8 || b.toString('latin1', 0, 4) !== 'RSG1') return null
  return (JSON.parse(b.toString('utf8', 8, 8 + b.readUInt32LE(4))) as RoadSegmentsMeta).source
}

export function readRoadSegments(path: string): { meta: RoadSegmentsMeta; segs: RoadSegments; kindOf: Uint8Array } {
  const b = readFileSync(path)
  if (b.toString('latin1', 0, 4) !== 'RSG1') throw new Error(`${path} は道路区間のデータではありません`)
  const n = b.readUInt32LE(4)
  const meta = JSON.parse(b.toString('utf8', 8, 8 + n)) as RoadSegmentsMeta
  const segs = new RoadSegments(meta.segments)
  let o = 8 + n
  const f32 = new Float32Array(9)
  const raw = new Uint8Array(f32.buffer)
  const i32 = new Int32Array(f32.buffer)
  for (let s = 0; s < meta.segments; s++, o += 36) {
    b.copy(raw, 0, o, o + 36)
    segs.add(f32[0], f32[1], f32[2], f32[3], f32[4], f32[5], f32[6], i32[7], i32[8])
  }
  return { meta, segs, kindOf: new Uint8Array(b.subarray(o, o + meta.edges)) }
}

if (import.meta.main) {
  const [netPath, outPath, source = ''] = process.argv.slice(2)
  if (!netPath || !outPath) {
    console.error('使い方: node tools/plateau/road-segments.ts <network.bin> <road-segments.bin>')
    process.exit(1)
  }
  const net = new RoadNetwork(readNetworkFile(netPath))
  const { edges } = net
  let segments = 0, maxId = 0, maxNode = 0
  for (const e of edges) {
    segments += Math.max(0, e.pointCount - 1)
    maxId = Math.max(maxId, e.id)
    maxNode = Math.max(maxNode, e.from, e.to)
  }
  const degree = new Uint8Array(maxNode + 1)
  for (const e of edges) {
    degree[e.from] = Math.min(9, degree[e.from] + 1)
    degree[e.to] = Math.min(9, degree[e.to] + 1)
  }
  const kinds: string[] = []
  const kindOf = new Uint8Array(maxId + 1)
  for (const e of edges) {
    const k = `${e.kind}${e.link ? '_link' : ''}${e.bridge ? '+bridge' : ''}`
    let i = kinds.indexOf(k)
    if (i < 0) i = kinds.push(k) - 1
    kindOf[e.id] = i
  }
  const meta: RoadSegmentsMeta = { source, segments, edges: maxId + 1, kinds }
  let json = Buffer.from(JSON.stringify(meta))
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)])
  const head = Buffer.alloc(8)
  head.write('RSG1', 0, 'latin1')
  head.writeUInt32LE(json.length, 4)
  mkdirSync(dirname(outPath), { recursive: true })
  const tmp = `${outPath}.tmp`
  const fd = openSync(tmp, 'w')
  writeSync(fd, head)
  writeSync(fd, json)
  const CHUNK = 65536
  const buf = Buffer.alloc(CHUNK * 36)
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, CHUNK * 9)
  const i32 = new Int32Array(buf.buffer, buf.byteOffset, CHUNK * 9)
  let k = 0
  for (const e of edges) {
    for (let i = 0; i + 1 < e.pointCount; i++) {
      const o = k * 9
      f32[o] = e.xs[i]; f32[o + 1] = e.ys[i]; f32[o + 2] = e.zs[i]
      f32[o + 3] = e.xs[i + 1]; f32[o + 4] = e.ys[i + 1]; f32[o + 5] = e.zs[i + 1]
      f32[o + 6] = e.width / 2
      i32[o + 7] = e.id
      i32[o + 8] =
        (e.tunnel ? 1 : 0) |
        (i === 0 && degree[e.from] === 1 ? 2 : 0) |
        (i === e.pointCount - 2 && degree[e.to] === 1 ? 4 : 0)
      if (++k === CHUNK) { writeSync(fd, buf); k = 0 }
    }
  }
  if (k) writeSync(fd, buf, 0, k * 36)
  writeSync(fd, kindOf)
  closeSync(fd)
  renameSync(tmp, outPath)
  console.log(`車道の区間 ${segments} 本（道路 ${edges.length} 本）を書き出しました: ${outPath}`)
}
