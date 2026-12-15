/**
 * 範囲拡大（首都圏12都市圏 metro12／一都三県 kanto1to3）を見越した
 * データ量・読み込み・メモリの計測と見積もり。
 *
 * 使い方:
 *   node tools/bench-expand.ts             データ量・network.bin版1/版2・地形・外挿見積もり
 *   node --expose-gc tools/bench-expand.ts --network
 *                                          RoadNetwork構築時間とヒープも実測する（数十秒かかる）
 *
 * 外挿は「現在の実データ（23区全域）」を基準にした概算で、郊外ほど
 * 道路・建物密度が低いことを倍率の幅で表す。実データ取得後の実測で
 * 置き換える前提の、設計判断用の数字。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { RoadNetwork, decodeNetwork, encodeNetwork } from '../packages/shared/src/index.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(root, 'apps/client/public/data')
const mb = (n: number) => `${(n / 1048576).toFixed(1)}MB`
const fmt = (n: number) => Math.round(n).toLocaleString('ja-JP')

function dirSize(dir: string): { bytes: number; files: number } {
  let bytes = 0
  let files = 0
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) {
      const sub = dirSize(p)
      bytes += sub.bytes
      files += sub.files
    } else {
      bytes += statSync(p).size
      files++
    }
  }
  return { bytes, files }
}

console.log('== 現在のデータ（apps/client/public/data）==')
let totalBytes = 0
let totalFiles = 0
for (const ent of readdirSync(dataDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!ent.isDirectory()) continue
  const { bytes, files } = dirSize(join(dataDir, ent.name))
  totalBytes += bytes
  totalFiles += files
  console.log(`  ${ent.name.padEnd(12)} ${mb(bytes).padStart(9)}  ${fmt(files)}ファイル`)
}
console.log(`  合計         ${mb(totalBytes).padStart(9)}  ${fmt(totalFiles)}ファイル`)

console.log('\n== network.bin ==')
const binPath = join(dataDir, 'road/network.bin')
const bin = readFileSync(binPath)
const version = bin.length > 4 ? bin[4] : -1
console.log(`  現在のファイル: ${mb(bin.length)}（${fmt(bin.length)}バイト）版${version} / gzip ${mb(gzipSync(bin).length)}`)
let t = performance.now()
const data = decodeNetwork(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength))
const decodeMs = performance.now() - t
const pointCount = data.edges.reduce((a, e) => a + e.pts.length / 3, 0)
console.log(
  `  復号 ${Math.round(decodeMs)}ms / エッジ ${fmt(data.edges.length)}本 / 折れ線の点 ${fmt(pointCount)}個 / ` +
    `信号等 ${fmt(data.points.length)}件 / 方向規制 ${fmt(data.turns?.length ?? 0)}件`,
)
// 車線キロ（MOB密度の見積もり用。両方向道路は往復2方向ぶん数える）
let laneKmMotorway = 0
let laneKmGround = 0
for (const e of data.edges) {
  let len = 0
  for (let i = 3; i < e.pts.length; i += 3) {
    len += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
  }
  const dirs = e.oneway ? 1 : 2
  const laneKm = (len / 1000) * Math.max(1, e.lanes) * dirs
  if (e.kind === 'motorway') laneKmMotorway += laneKm
  else laneKmGround += laneKm
}
console.log(`  車線キロ: 首都高 ${fmt(laneKmMotorway)} / 一般道 ${fmt(laneKmGround)} / 合計 ${fmt(laneKmMotorway + laneKmGround)}`)

t = performance.now()
const v2 = encodeNetwork(data)
const encodeMs = performance.now() - t
console.log(`  版2で書き出し: ${mb(v2.length)}（現在の${((v2.length / bin.length) * 100).toFixed(1)}%）/ gzip ${mb(gzipSync(v2).length)} / ${Math.round(encodeMs)}ms`)
t = performance.now()
const data2 = decodeNetwork(v2.buffer.slice(v2.byteOffset, v2.byteOffset + v2.byteLength))
console.log(`  版2の復号 ${Math.round(performance.now() - t)}ms / エッジ ${fmt(data2.edges.length)}本`)
let maxErr = 0
let attrMismatch = 0
for (let i = 0; i < data.edges.length; i++) {
  const a = data.edges[i]
  const b = data2.edges[i]
  if (a.kind !== b.kind || a.lanes !== b.lanes || a.limit !== b.limit || a.name !== b.name || a.pts.length !== b.pts.length) attrMismatch++
  for (let j = 0; j < a.pts.length; j++) maxErr = Math.max(maxErr, Math.abs(a.pts[j] - b.pts[j]))
}
console.log(`  往復検証: 属性不一致 ${attrMismatch}件 / 座標の最大誤差 ${maxErr.toFixed(4)}m`)

console.log('\n== 地形 ==')
const terrainBin = readFileSync(join(dataDir, 'terrain/heightmap.bin'))
const headerEnd = terrainBin.indexOf(0x0a)
const header = JSON.parse(terrainBin.subarray(0, headerEnd).toString('utf8')) as {
  cols: number
  rows: number
  spacing: number
}
const cells = header.cols * header.rows
console.log(
  `  ${header.cols}×${header.rows}＝${fmt(cells)}セル（${header.spacing}m間隔）/ bin ${mb(terrainBin.length)} / ` +
    `保持メモリ int16×2面 ${mb(cells * 4)}（Float32×2面なら ${mb(cells * 8)}）`,
)

// RoadNetwork構築の実測（任意）。既定では2026-12-16の実測値を使う
let heapPerEdge = (858 * 1048576) / 464247 // バイト/元エッジ（データ解放後ヒープ858MB）
let buildMsPerEdge = 27300 / 464247
if (process.argv.includes('--network')) {
  const gc = (globalThis as { gc?: () => void }).gc
  gc?.()
  const heapBefore = process.memoryUsage().heapUsed
  t = performance.now()
  const net = new RoadNetwork(data2)
  const buildMs = performance.now() - t
  gc?.()
  const heapAfter = process.memoryUsage().heapUsed
  heapPerEdge = Math.max(0, heapAfter - heapBefore) / data.edges.length
  buildMsPerEdge = buildMs / data.edges.length
  console.log(
    `\n== RoadNetwork構築（実測）==\n  ${Math.round(buildMs)}ms / 有向エッジ ${fmt(net.allEdges.length)}本 / ` +
      `ヒープ増分 ${mb(heapAfter - heapBefore)}（元エッジ1本あたり ${fmt(heapPerEdge)}バイト）`,
  )
  if (!gc) console.log('  ※ --expose-gc なしではヒープ増分に未回収分を含む')
}

console.log('\n== 範囲拡大の外挿見積もり（23区全域の実績基準）==')
interface Profile {
  road: [number, number, number, number]
  context: [number, number, number, number]
  label: string
}
const area = JSON.parse(readFileSync(join(root, 'tools/area.json'), 'utf8')) as {
  profiles: Record<string, Profile>
}
const bboxKm2 = (b: [number, number, number, number]) =>
  (b[2] - b[0]) * 111.32 * ((b[3] - b[1]) * 111.32 * Math.cos((((b[0] + b[2]) / 2) * Math.PI) / 180))
const baseRoadKm2 = bboxKm2(area.profiles.tokyo23.road)
const baseContextKm2 = bboxKm2(area.profiles.tokyo23.context)
// エッジ倍率の幅: bbox面積比そのままではなく、郊外・山間部の低密度を割り引く。
// metro12は面積比約4.6倍に対して2.5〜4.6倍、kanto1to3は既存見積もり
// （250〜400万本＝5.4〜8.6倍）に合わせる
const scenarios: { name: string; edgeMul: [number, number] }[] = [
  { name: 'metro12（川崎・横浜・大宮・浦和・和光・新座・草加・越谷・八潮・市川・船橋・千葉）', edgeMul: [2.5, 4.6] },
  { name: 'kanto1to3（一都三県）', edgeMul: [5.4, 8.6] },
]
for (const [i, s] of scenarios.entries()) {
  const profile = area.profiles[i === 0 ? 'metro12' : 'kanto1to3']
  const roadKm2 = bboxKm2(profile.road)
  const contextKm2 = bboxKm2(profile.context)
  const terrainCells = cells * (contextKm2 / baseContextKm2)
  console.log(`\n  ${s.name}`)
  console.log(`    road範囲 ${fmt(roadKm2)}km²（23区の${(roadKm2 / baseRoadKm2).toFixed(1)}倍）/ context ${fmt(contextKm2)}km²`)
  for (const mul of s.edgeMul) {
    const edges = data.edges.length * mul
    console.log(
      `    エッジ×${mul}: ${fmt(edges)}本 / network.bin 版1 ${mb(bin.length * mul)}・版2 ${mb(v2.length * mul)}` +
        `（gzip ${mb(gzipSync(v2).length * mul)}）/ 構築 約${Math.round((buildMsPerEdge * edges) / 1000)}秒・` +
        `ヒープ 約${mb(heapPerEdge * edges)} / 車線キロ 約${fmt((laneKmMotorway + laneKmGround) * mul)}`,
    )
  }
  console.log(
    `    地形: 約${fmt(terrainCells)}セル / bin 約${mb(terrainCells * 4)} / 保持 int16×2面 約${mb(terrainCells * 4)}` +
      `（タイル化しないと初回読み込み・メモリに収まらない）`,
  )
  console.log(
    `    データ合計（単純比例の上限）: 約${mb(totalBytes * s.edgeMul[1])}。建物・点データはタイル遅延読み込みが前提`,
  )
}
console.log(
  '\n注意: RoadNetworkのヒープと構築時間はエッジ数にほぼ比例する。metro12でも' +
    '現行の有向エッジオブジェクト方式のままでは数GB・分単位になるため、' +
    '範囲拡大の本実施前に、派生データ（逆向き・next/prev・信号・方向規制）の' +
    '事前計算とタイル／地域単位の遅延構築が前提になる（docs/development.md参照）。',
)
