/**
 * 観覧画面（/view）の拡大時生活道路タイルと軽量化の検証。
 *
 * - viewDetailTileKeys: 縮尺・表示範囲から読み込むタイル集合を決める判定
 *   （引いた地図では読まない、広すぎる範囲では読まない、上限内では範囲分）
 * - ViewDetailTiles: 取得・常駐・LRU解放・版数（fetch と Path2D をモック）
 *
 * 使い方: node tools/test-view-detail-tiles.ts
 */
import {
  ViewDetailTiles,
  viewDetailTileKeys,
  VIEW_DETAIL_MIN_SCALE,
  VIEW_DETAIL_MAX_TILES,
  VIEW_DETAIL_CACHE_MAX,
} from '../apps/client/src/game/ui/viewDetailTiles.ts'
import { encodeNetwork, type NetworkTilesManifest } from '../packages/shared/src/index.ts'

let passed = 0
let failed = 0
function check(name: string, cond: boolean, extra = ''): void {
  if (cond) {
    passed++
    console.log(`ok - ${name}`)
  } else {
    failed++
    console.error(`NG - ${name} ${extra}`)
  }
}

// --- viewDetailTileKeys ---
check(
  '引いた地図（縮尺不足）では読まない',
  viewDetailTileKeys(2000, 0, 0, 4000, 3000, VIEW_DETAIL_MIN_SCALE - 0.01) === null,
)
check(
  '拡大時・狭い範囲では範囲分のタイルを返す',
  JSON.stringify(viewDetailTileKeys(2000, 0, 0, 1500, 1500, 0.2)) ===
    JSON.stringify(['-1_-1', '-1_0', '0_-1', '0_0']),
)
const wide = viewDetailTileKeys(2000, 0, 0, 60000, 40000, 0.2)
check('広すぎる範囲では読まない（全域構築に戻らない）', wide === null)
const atCap = viewDetailTileKeys(2000, 0, 0, 5999, 5999, 0.1)
check(
  `上限（${VIEW_DETAIL_MAX_TILES}枚）以内の範囲は読む`,
  atCap !== null && atCap.length <= VIEW_DETAIL_MAX_TILES,
  `got ${atCap?.length}`,
)
check('不正な座標では読まない', viewDetailTileKeys(2000, NaN, 0, 1000, 1000, 0.2) === null)

// --- ViewDetailTiles（fetch / Path2D モック） ---
class FakePath2D {
  moves = 0
  lines = 0
  moveTo(): void { this.moves++ }
  lineTo(): void { this.lines++ }
}
;(globalThis as Record<string, unknown>).Path2D = FakePath2D

function tileBin(): ArrayBuffer {
  const data = {
    version: 1 as const,
    origin: { lat: 35.6795, lon: 139.7625 },
    edges: [
      {
        id: 1, from: 1, to: 2, pts: [0, 0, 0, 100, 0, 0], lanes: 1, width: 4,
        limit: 30, kind: 'residential' as const, link: false, oneway: false,
        bridge: false, tunnel: false, next: [],
      },
      {
        id: 2, from: 2, to: 3, pts: [100, 0, 0, 100, 0, 100], lanes: 2, width: 8,
        limit: 40, kind: 'primary' as const, link: false, oneway: false,
        bridge: false, tunnel: false, next: [],
      },
    ],
    points: [],
  }
  const buf = encodeNetwork(data)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const tiles = []
for (let tx = -10; tx < 10; tx++) {
  for (let tz = -10; tz < 10; tz++) {
    tiles.push({ key: `${tx}_${tz}`, file: `tile_${tx}_${tz}.bin`, edges: 2 })
  }
}
const manifest: NetworkTilesManifest = {
  version: 1,
  tileSize: 2000,
  origin: { lat: 35.6795, lon: 139.7625 },
  totalEdges: 1799929,
  totalAllEdges: 3419739,
  coarse: { file: 'coarse.bin', edges: 134227 },
  tiles,
}

let fetchCount = 0
;(globalThis as Record<string, unknown>).fetch = async () => {
  fetchCount++
  return { ok: true, arrayBuffer: async () => tileBin() }
}

const layer = new ViewDetailTiles('data', manifest)
// 引いた地図では取得しない
layer.ensure(0, 0, 60000, 40000, 0.01)
await new Promise((r) => setTimeout(r, 20))
check('引いた地図ではタイルを取得しない', fetchCount === 0 && layer.residentTiles === 0)

// 拡大すると範囲分だけ取得する
layer.ensure(0, 0, 1500, 1500, 0.2)
await new Promise((r) => setTimeout(r, 50))
check('拡大時に範囲分のタイルを取得する', layer.residentTiles === 4, `got ${layer.residentTiles}`)
check('取得で版数が増える（静的キャッシュ無効化）', layer.version >= 4, `got ${layer.version}`)

// 同じ範囲を繰り返し要求しても再取得しない
const before = fetchCount
layer.ensure(0, 0, 1500, 1500, 0.2)
await new Promise((r) => setTimeout(r, 20))
check('同じ範囲の再要求では再取得しない', fetchCount === before)

// 移動を繰り返しても常駐は上限を超えない
for (let i = 0; i < 30; i++) {
  layer.ensure(i * 4000, (i % 5) * 4000, 1500, 1500, 0.2)
  await new Promise((r) => setTimeout(r, 10))
}
check(
  `常駐タイルは上限（${VIEW_DETAIL_CACHE_MAX}）を超えない`,
  layer.residentTiles <= VIEW_DETAIL_CACHE_MAX,
  `got ${layer.residentTiles}`,
)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
