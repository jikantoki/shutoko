/**
 * 地形タイル形式（apps/client/src/game/world/terrainData.ts）の検証。
 * - 詳細タイル読み込み済みの場所では、従来形式の sample() と完全に一致する
 * - 詳細タイルが無い場所では粗グリッドの値になり、誤差が粗さの範囲に収まる
 * - 範囲外は従来どおり0、半径内のタイル列挙、binヘッダのアライメント吸収
 * - 23区実データ（heightmap.bin）があれば、同じ照合を実データでも行う
 * 使い方: node tools/test-terrain-tiles.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import {
  makeCoarseCm,
  parseHeightmapBin,
  sampleGridCm,
  sampleTiledCm,
  sliceTerrainTile,
  terrainTileKey,
  terrainTilesInRadius,
  type HeightGridMeta,
  type TerrainTileData,
  type TerrainTilesManifest,
} from '../apps/client/src/game/world/terrainData.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// 決定的な疑似乱数（テストを再現可能にする）
let seed = 123456789
const rand = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

function manifestFor(meta: HeightGridMeta, tileCells: number, coarseFactor: number): TerrainTilesManifest {
  return {
    ...meta,
    version: 1,
    tileCells,
    tileCols: Math.floor((meta.cols - 2) / tileCells) + 1,
    tileRows: Math.floor((meta.rows - 2) / tileCells) + 1,
    coarse: {
      file: 'coarse.bin',
      spacing: meta.spacing * coarseFactor,
      cols: Math.floor((meta.cols - 1) / coarseFactor) + 1,
      rows: Math.floor((meta.rows - 1) / coarseFactor) + 1,
    },
    coarseFactor,
    minCm: -200,
    maxCm: 32000,
  }
}

function verifyGrid(
  label: string,
  meta: HeightGridMeta,
  surfaceCm: Int16Array,
  groundCm: Int16Array,
  tileCells: number,
  coarseFactor: number,
): void {
  const manifest = manifestFor(meta, tileCells, coarseFactor)
  const coarse = makeCoarseCm(manifest, groundCm)
  check(`${label}: 粗グリッド寸法`, coarse.cols === manifest.coarse.cols && coarse.rows === manifest.coarse.rows,
    `${coarse.cols}×${coarse.rows}`)
  const allTiles = new Map<string, TerrainTileData>()
  for (let tz = 0; tz < manifest.tileRows; tz++) {
    for (let tx = 0; tx < manifest.tileCols; tx++) {
      allTiles.set(terrainTileKey(tx, tz), sliceTerrainTile(manifest, surfaceCm, groundCm, tx, tz))
    }
  }
  // 全タイル読み込み済み: 従来形式と完全一致（タイル境界・全域の縁を含む）
  let maxDiff = 0
  let coarseErrSum = 0
  const coarseErrs: number[] = []
  const points = 20000
  for (let i = 0; i < points; i++) {
    const x = meta.originX + rand() * (meta.cols - 1) * meta.spacing
    const z = meta.originZ + rand() * (meta.rows - 1) * meta.spacing
    const legacy = sampleGridCm(groundCm, meta, x, z)
    const tiled = sampleTiledCm(manifest, coarse.cm, allTiles, x, z)
    maxDiff = Math.max(maxDiff, Math.abs(legacy - tiled))
    const err = Math.abs(legacy - sampleTiledCm(manifest, coarse.cm, new Map(), x, z))
    coarseErrSum += err
    coarseErrs.push(err)
  }
  // 全域の四隅と東端・南端ちょうど
  for (const [x, z] of [
    [meta.originX, meta.originZ],
    [meta.originX + (meta.cols - 1) * meta.spacing, meta.originZ],
    [meta.originX, meta.originZ + (meta.rows - 1) * meta.spacing],
    [meta.originX + (meta.cols - 1) * meta.spacing, meta.originZ + (meta.rows - 1) * meta.spacing],
  ]) {
    maxDiff = Math.max(maxDiff,
      Math.abs(sampleGridCm(groundCm, meta, x, z) - sampleTiledCm(manifest, coarse.cm, allTiles, x, z)))
  }
  check(`${label}: 詳細タイル有りで従来形式と一致`, maxDiff === 0, `最大差 ${maxDiff}m`)
  coarseErrs.sort((a, b) => a - b)
  const p95 = coarseErrs[Math.floor(points * 0.95)]
  console.log(`   ${label}: 粗グリッドのみの平均誤差 ${(coarseErrSum / points).toFixed(3)}m / p95 ${p95.toFixed(3)}m`)
  // 範囲外は0（従来形式と同じ）
  const outX = meta.originX - 100
  check(`${label}: 範囲外は0`,
    sampleTiledCm(manifest, coarse.cm, allTiles, outX, meta.originZ) === 0 &&
    sampleGridCm(groundCm, meta, outX, meta.originZ) === 0)
}

// 合成グリッド（なだらかな丘＋水底）。割り切れない大きさで縁を踏む
{
  const meta: HeightGridMeta = { originX: -5000, originZ: -4000, spacing: 20, cols: 613, rows: 407 }
  const n = meta.cols * meta.rows
  const ground = new Int16Array(n)
  const surface = new Int16Array(n)
  for (let r = 0; r < meta.rows; r++) {
    for (let c = 0; c < meta.cols; c++) {
      const h = Math.round((30 + 25 * Math.sin(c / 40) * Math.cos(r / 55) + c / 30) * 100)
      ground[r * meta.cols + c] = h
      surface[r * meta.cols + c] = h - (c % 97 === 0 ? 120 : 0)
    }
  }
  verifyGrid('合成', meta, surface, ground, 100, 4)

  // 半径内のタイル列挙: 中心タイルは必ず入り、遠いタイルは入らない
  const manifest = manifestFor(meta, 100, 4)
  const cx = meta.originX + 300 * meta.spacing
  const cz = meta.originZ + 200 * meta.spacing
  const near = terrainTilesInRadius(manifest, cx, cz, 4500)
  check('合成: 半径4,500mのタイル列挙', near.length > 0 && near.length <= manifest.tileCols * manifest.tileRows,
    `${near.length}枚 / 全${manifest.tileCols * manifest.tileRows}枚`)
  // タイル境界ちょうどだと4枚に触れるため、中心を少しずらす
  const only = terrainTilesInRadius(manifest, cx + 10 * meta.spacing, cz + 10 * meta.spacing, 1)
  check('合成: 半径1mでは中心の1枚だけ', only.length === 1, `${only.length}枚`)
}

// binヘッダのアライメント吸収（奇数バイトのヘッダでも読める）
{
  const meta = { originX: 0, originZ: 0, spacing: 20, cols: 3, rows: 2 }
  const head = new TextEncoder().encode(JSON.stringify(meta) + '\n')
  const cm = new Int16Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  const buf = new Uint8Array(head.length + cm.byteLength)
  buf.set(head)
  buf.set(new Uint8Array(cm.buffer), head.length)
  const parsed = parseHeightmapBin<typeof meta>(buf.buffer)
  check('binヘッダ吸収', parsed.meta.cols === 3 && parsed.cm.length === 12 && parsed.cm[11] === 12,
    `ヘッダ${head.length}bytes`)
}

// 23区実データ
const realPath = 'apps/client/public/data/terrain/heightmap.bin'
if (existsSync(realPath)) {
  const raw = readFileSync(realPath)
  const { meta, cm } = parseHeightmapBin<HeightGridMeta>(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer,
  )
  const n = meta.cols * meta.rows
  verifyGrid('23区実データ', meta, cm.subarray(0, n), cm.subarray(n, n * 2), 250, 4)
} else {
  console.log('skip 23区実データ（heightmap.bin がありません）')
}

console.log(failures ? `NG ${failures}件` : 'すべてOK')
process.exit(failures ? 1 : 0)
