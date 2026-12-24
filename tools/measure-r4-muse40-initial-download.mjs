/**
 * Muse40: 一都三県の初期ダウンロード量の算定（実データ manifest 由来）。
 * 実行: node tools/measure-r4-muse40-initial-download.mjs
 *
 * 測り方（推測ではなく、リポジトリ内の実 manifest の bytes 合計）:
 * - 道路: road/tiles/manifest.json の coarse.bytes＋半径内タイル bytes。
 *   常駐半径は画質によらず RESIDENT_RADIUS=3,500m（networkTilesClient）。
 * - 地形: terrain/tiles/manifest.json から粗グリッド（cols×rows×2B）と
 *   半径4,500mの詳細タイル（セル数×4B）を計算。ヘッダ分は含まない。
 * - 画質差が出るのは建物・点データ等の半径依存分だが、それらの
 *   manifest には bytes が無いため、ここでは担当範囲（道路＋地形）だけを
 *   数え、他系統は docs/r4-muse40.md に未測定として理由を書く。
 * - 10分走行は合成ルート（原点から東へ60km/h×10分=10km直進）で、
 *   通過中に必要になるタイルの和集合を数える。
 * 転送量は圧縮前。配信の Brotli/gzip で実転送はこれ以下になる。
 * sparse checkout では git show で manifest を読む。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
function loadManifest(rel) {
  const path = join(root, rel)
  if (existsSync(path)) {
    const raw = readFileSync(path)
    return { manifest: JSON.parse(raw.toString('utf8')), bytes: raw.byteLength }
  }
  const raw = execFileSync('git', ['show', `HEAD:${rel}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
  return { manifest: JSON.parse(raw.toString('utf8')), bytes: raw.byteLength }
}

const road = loadManifest('apps/client/public/data/road/tiles/manifest.json')
const terrain = loadManifest('apps/client/public/data/terrain/tiles/manifest.json')
const rm = road.manifest
const tm = terrain.manifest

const tileRectDist = (tx, tz, size, cx, cz) => {
  const x0 = tx * size
  const z0 = tz * size
  const dx = Math.max(x0 - cx, 0, cx - (x0 + size))
  const dz = Math.max(z0 - cz, 0, cz - (z0 + size))
  return Math.hypot(dx, dz)
}

function roadAround(centers, radius) {
  const keys = new Set()
  for (const c of centers) {
    for (const t of rm.tiles) {
      const [tx, tz] = t.key.split('_').map(Number)
      if (tileRectDist(tx, tz, rm.tileSize, c.x, c.z) <= radius) keys.add(t.key)
    }
  }
  const tiles = rm.tiles.filter((t) => keys.has(t.key))
  return {
    requests: tiles.length,
    bytes: tiles.reduce((s, t) => s + (t.bytes ?? 0), 0),
    edges: tiles.reduce((s, t) => s + t.edges, 0),
  }
}

function terrainDetailAround(centers, radius) {
  const size = tm.tileCells * tm.spacing
  const keys = new Set()
  for (const c of centers) {
    for (let tz = 0; tz < tm.tileRows; tz++) {
      for (let tx = 0; tx < tm.tileCols; tx++) {
        const x0 = tm.originX + tx * size
        const z0 = tm.originZ + tz * size
        const dx = Math.max(x0 - c.x, 0, c.x - (x0 + size))
        const dz = Math.max(z0 - c.z, 0, c.z - (z0 + size))
        if (Math.hypot(dx, dz) <= radius) keys.add(`${tx}_${tz}`)
      }
    }
  }
  let bytes = 0
  for (const key of keys) {
    const [tx, tz] = key.split('_').map(Number)
    const cols = Math.min(tm.tileCells + 1, tm.cols - tx * tm.tileCells)
    const rows = Math.min(tm.tileCells + 1, tm.rows - tz * tm.tileCells)
    bytes += cols * rows * 4
  }
  return { requests: keys.size, bytes }
}

const MiB = 1024 * 1024
const fmt = (b) => `${(b / MiB).toFixed(2)} MiB`
const origin = [{ x: 0, z: 0 }]
// 10分走行の合成ルート: 東へ10km、500m刻みで中心を置く
const route = []
for (let x = 0; x <= 10_000; x += 500) route.push({ x, z: 0 })

const roadInitial = roadAround(origin, 3500)
const terrainInitial = terrainDetailAround(origin, 4500)
const coarseRoadBytes = rm.coarse.bytes ?? 0
const coarseTerrainBytes = tm.coarse.cols * tm.coarse.rows * 2

const initial = {
  requests: 2 + 1 + roadInitial.requests + 1 + terrainInitial.requests,
  bytes: road.bytes + terrain.bytes + coarseRoadBytes + roadInitial.bytes
    + coarseTerrainBytes + terrainInitial.bytes,
}
const roadRoute = roadAround(route, 3500)
const terrainRoute = terrainDetailAround(route, 4500)
const tenMin = {
  requests: 2 + 1 + roadRoute.requests + 1 + terrainRoute.requests,
  bytes: road.bytes + terrain.bytes + coarseRoadBytes + roadRoute.bytes
    + coarseTerrainBytes + terrainRoute.bytes,
}
const roadTotalBytes = rm.tiles.reduce((s, t) => s + (t.bytes ?? 0), 0) + coarseRoadBytes

console.log(`area=${rm.area ?? '?'} totalEdges=${rm.totalEdges} tiles=${rm.tiles.length}`)
console.log(`road manifest ${fmt(road.bytes)} / terrain manifest ${fmt(terrain.bytes)}`)
console.log(`coarse road ${fmt(coarseRoadBytes)} (${rm.coarse.edges} edges) / coarse terrain ${fmt(coarseTerrainBytes)}`)
console.log(`initial road tiles r=3500: ${roadInitial.requests} req, ${fmt(roadInitial.bytes)}, ${roadInitial.edges} edges`)
console.log(`initial terrain detail r=4500: ${terrainInitial.requests} req, ${fmt(terrainInitial.bytes)}`)
console.log(`INITIAL (road+terrain, all qualities): ${initial.requests} req, ${fmt(initial.bytes)}`)
console.log(`10min route road tiles: ${roadRoute.requests} req, ${fmt(roadRoute.bytes)}`)
console.log(`10min route terrain detail: ${terrainRoute.requests} req, ${fmt(terrainRoute.bytes)}`)
console.log(`10MIN (road+terrain): ${tenMin.requests} req, ${fmt(tenMin.bytes)}`)
console.log(`road all tiles+coarse: ${fmt(roadTotalBytes)}`)
console.log(JSON.stringify({
  initial, tenMin,
  roadInitial, terrainInitial, roadRoute, terrainRoute,
  coarseRoadBytes, coarseTerrainBytes,
  roadManifestBytes: road.bytes, terrainManifestBytes: terrain.bytes,
  roadTotalBytes,
}))
