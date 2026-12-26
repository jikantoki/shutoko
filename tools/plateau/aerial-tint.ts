/**
 * 建物タイルへ航空写真の平均色（壁・屋根の RGB565）を付ける後処理（P5、2026-12-26）。
 *
 * 国土地理院の地理院タイル「全国最新写真（シームレス）」
 * （seamlessphoto、z14〜18）から建物の足元範囲の平均色を求め、
 * 既存の建物タイル（BLU1 / BLU3）の末尾に append-only の trailer として
 * 足す（形式は packages/shared/src/aerialTint.ts）。既存セクションは
 * 1バイトも変えないので、旧クライアントは trailer を読まずに表示でき、
 * trailer の無い旧データは新クライアントが手続き色で表示する。
 *
 * 使い方（データ生成の最後に実行する。road-overlap 等の後処理は
 * タイルを書き直すときに trailer を落とすため、必ずその後）:
 *   node tools/plateau/aerial-tint.ts apps/client/public/data
 *   （一部だけ）node tools/plateau/aerial-tint.ts apps/client/public/data --only 0_0,-1_2
 *   （確認だけ）node tools/plateau/aerial-tint.ts apps/client/public/data --dry-run
 *   （付け直し）node tools/plateau/aerial-tint.ts apps/client/public/data --force
 *
 * - 写真タイルは work/aerial-cache に保存して再利用する（--cache で変更可）。
 *   既に trailer の付いた建物タイルは --force が無ければ飛ばすので、
 *   途中で止めても同じコマンドで続きから再開できる。
 * - JPEG の展開に python3 + Pillow を使う（aerial_tile_pixels.py。
 *   無い場合は `python3 -m pip install Pillow`）。
 * - LOD2（bldg2）は対応する _h 層（LOD1）の足元へ頂点を対応付けて
 *   頂点ごとに色を持つ。対応が付かない頂点は色なし（手続き色）。
 * - 出典表示は CreditsPage.vue（色付きデータを公開する前に必須）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AERIAL_KIND_PER_BUILDING,
  AERIAL_KIND_PER_VERTEX,
  appendAerialTrailer,
  deriveWallRoof565,
  distanceToPolygonEdge,
  parseAerialTrailer,
  pointInPolygon,
  sampleFootprintColor,
} from '../../packages/shared/src/aerialTint.ts'
import { localToLonLat } from '../../packages/shared/src/geo.ts'
import { decodeFootprints, type Footprint } from './bldgTile.ts'

const args = process.argv.slice(2)
const dataRoot = args.find((a) => !a.startsWith('--'))
const opt = (name: string): string | null => {
  const i = args.indexOf(name)
  return i >= 0 ? (args[i + 1] ?? null) : null
}
const zoom = Number(opt('--zoom') ?? 18)
const cacheDir = opt('--cache') ?? 'work/aerial-cache'
const only = opt('--only')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null
const maxTiles = Number(opt('--max-tiles') ?? Infinity)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')

if (!dataRoot || !existsSync(join(dataRoot, 'bldg'))) {
  console.error('使い方: node tools/plateau/aerial-tint.ts <public/data> [--only 0_0,-1_2] [--zoom 14-18] [--cache work/aerial-cache] [--max-tiles N] [--dry-run] [--force]')
  process.exit(1)
}
if (!Number.isInteger(zoom) || zoom < 14 || zoom > 18) {
  console.error(`--zoom は seamlessphoto の配信範囲 14〜18 で指定してください（指定値: ${zoom}）`)
  process.exit(1)
}

const TILE_URL = (z: number, x: number, y: number) =>
  `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg`
const here = dirname(fileURLToPath(import.meta.url))

/**
 * JPEG 展開に使う Python。Windows では python3 が Microsoft Store の
 * エイリアス（何もせず終了する）のことがあるため、run-data.mjs と同じく
 * SHUTOKO_PYTHON → py -3 → python → python3 の順で実際に動くものを選ぶ。
 */
let pythonCmd: [string, string[]] | null = null
function resolvePython(): [string, string[]] {
  if (pythonCmd) return pythonCmd
  const candidates: [string, string[]][] = process.env.SHUTOKO_PYTHON
    ? [[process.env.SHUTOKO_PYTHON, []]]
    : process.platform === 'win32'
      ? [['py', ['-3']], ['python', []], ['python3', []]]
      : [['python3', []], ['python', []]]
  for (const [cmd, pre] of candidates) {
    const r = spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8' })
    if (r.status === 0 && /Python 3/.test(`${r.stdout}${r.stderr}`)) {
      pythonCmd = [cmd, pre]
      return pythonCmd
    }
  }
  throw new Error('python3 が見つかりません（JPEG の展開に python3 + Pillow が必要です）')
}

// ---- 写真タイルの取得と展開 ----

/** 展開済み写真タイル（256×256×3 バイト）。null は写真が無いタイル */
const photoCache = new Map<string, Uint8Array | null>()
const PHOTO_CACHE_MAX = 512
let fetchedTiles = 0
let cachedTiles = 0
let missingTiles = 0

function photoPath(x: number, y: number): string {
  return join(cacheDir, String(zoom), String(x), `${y}.jpg`)
}

async function ensurePhotoFile(x: number, y: number): Promise<boolean> {
  const path = photoPath(x, y)
  if (existsSync(path)) { cachedTiles++; return true }
  const res = await fetch(TILE_URL(zoom, x, y), {
    headers: { 'user-agent': 'KeiDrive-data-generator (https://kei.enoki.xyz)' },
  })
  if (res.status === 404) { missingTiles++; return false }
  if (!res.ok) throw new Error(`写真タイルの取得に失敗: ${TILE_URL(zoom, x, y)} HTTP ${res.status}`)
  const body = new Uint8Array(await res.arrayBuffer())
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  fetchedTiles++
  return true
}

/** 必要な写真タイルをまとめて取得・展開してキャッシュへ入れる */
async function loadPhotos(coords: [number, number][]): Promise<void> {
  const need: [number, number][] = []
  for (const [x, y] of coords) {
    if (!photoCache.has(`${x}/${y}`)) need.push([x, y])
  }
  const files: string[] = []
  const fileCoords: [number, number][] = []
  // 取得だけ8並列（結果は座標順に並べ直すので決定的。キャッシュ済みは即返る）
  const FETCH_CONCURRENCY = 8
  for (let i = 0; i < need.length; i += FETCH_CONCURRENCY) {
    const chunk = need.slice(i, i + FETCH_CONCURRENCY)
    const results = await Promise.all(chunk.map(([x, y]) => ensurePhotoFile(x, y)))
    chunk.forEach(([x, y], k) => {
      if (results[k]) {
        files.push(photoPath(x, y))
        fileCoords.push([x, y])
      } else {
        photoCache.set(`${x}/${y}`, null)
      }
    })
  }
  if (files.length > 0) {
    const helper = join(here, 'aerial_tile_pixels.py')
    const [pyCmd, pyPre] = resolvePython()
    const r = spawnSync(pyCmd, [...pyPre, helper, ...files], { maxBuffer: files.length * 256 * 256 * 3 + 1024 })
    if (r.status !== 0) {
      const detail = r.stderr?.toString().trim() || String(r.error ?? `exit ${r.status}`)
      throw new Error(`JPEG の展開に失敗しました（python3 + Pillow が必要です: python3 -m pip install Pillow）\n${detail}`)
    }
    const stride = 256 * 256 * 3
    if (r.stdout.length !== files.length * stride) {
      throw new Error(`JPEG の展開結果の大きさが合いません: ${r.stdout.length} != ${files.length * stride}`)
    }
    fileCoords.forEach(([x, y], i) => {
      photoCache.set(`${x}/${y}`, new Uint8Array(r.stdout.subarray(i * stride, (i + 1) * stride)))
    })
  }
  // 古い分から捨てる（Map は挿入順）
  while (photoCache.size > PHOTO_CACHE_MAX) {
    const oldest = photoCache.keys().next().value
    if (oldest === undefined) break
    photoCache.delete(oldest)
  }
}

/** ゲーム内座標を写真タイルの全体ピクセル座標へ */
function localToPhotoPixel(x: number, z: number): [number, number] {
  const [lon, lat] = localToLonLat(x, z)
  const scale = 2 ** zoom * 256
  const px = ((lon + 180) / 360) * scale
  const latRad = (lat * Math.PI) / 180
  const py = ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * scale
  return [px, py]
}

function photoPixelAt(x: number, z: number): [number, number, number] | null {
  const [px, py] = localToPhotoPixel(x, z)
  const tx = Math.floor(px / 256)
  const ty = Math.floor(py / 256)
  const tile = photoCache.get(`${tx}/${ty}`)
  if (!tile) return null
  const ix = Math.min(255, Math.max(0, Math.floor(px - tx * 256)))
  const iy = Math.min(255, Math.max(0, Math.floor(py - ty * 256)))
  const o = (iy * 256 + ix) * 3
  return [tile[o], tile[o + 1], tile[o + 2]]
}

/** 足元一覧が触る写真タイル座標（外接矩形の四隅から） */
function photoCoordsFor(footprints: Footprint[]): [number, number][] {
  const seen = new Set<string>()
  const out: [number, number][] = []
  for (const f of footprints) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < f.poly.length; i += 2) {
      minX = Math.min(minX, f.poly[i]); maxX = Math.max(maxX, f.poly[i])
      minZ = Math.min(minZ, f.poly[i + 1]); maxZ = Math.max(maxZ, f.poly[i + 1])
    }
    const [px0, py1] = localToPhotoPixel(minX, maxZ)
    const [px1, py0] = localToPhotoPixel(maxX, minZ)
    for (let tx = Math.floor(px0 / 256); tx <= Math.floor(px1 / 256); tx++) {
      for (let ty = Math.floor(py0 / 256); ty <= Math.floor(py1 / 256); ty++) {
        const k = `${tx}/${ty}`
        if (!seen.has(k)) { seen.add(k); out.push([tx, ty]) }
      }
    }
  }
  return out
}

// ---- 建物タイルの読み書き ----

/** BLU1 の旧形式部分のバイト数（trailer の開始位置） */
function lod1BaseBytes(footprints: Footprint[]): number {
  return 8 + footprints.reduce((a, f) => a + 6 + f.poly.length * 4, 0)
}

interface Lod2Header { count: number; originX: number; originZ: number; vc: number; ic: number; bc: number; baseBytes: number }

function lod2Header(b: Buffer): Lod2Header {
  if (b.toString('latin1', 0, 4) !== 'BLU3') throw new Error('BLU3 の建物タイルではありません')
  const vc = b.readUInt32LE(16)
  const ic = b.readUInt32LE(20)
  const bc = b.readUInt32LE(24)
  let o = 28 + vc * 6 + vc * 2
  if (o % 4) o += 4 - (o % 4)
  o += ic * 4 + bc * 12
  return {
    count: b.readUInt32LE(4),
    originX: b.readFloatLE(8),
    originZ: b.readFloatLE(12),
    vc, ic, bc,
    baseBytes: o,
  }
}

function writeTile(path: string, bytes: Uint8Array): void {
  if (dryRun) return
  const tmp = `${path}.aerial-tmp`
  writeFileSync(tmp, bytes)
  renameSync(tmp, path)
}

interface TileStats { buildings: number; tinted: number; skipped: boolean; bytesAdded: number }

/** LOD1 タイル1枚へ色を付ける。付けた色（建物ごと）を返す */
async function tintLod1(path: string): Promise<{ entries: Uint16Array; footprints: Footprint[]; stats: TileStats }> {
  const raw = readFileSync(path)
  const footprints = decodeFootprints(raw)
  const baseBytes = lod1BaseBytes(footprints)
  const existing = parseAerialTrailer(raw, baseBytes, AERIAL_KIND_PER_BUILDING, footprints.length)
  if (existing && !force) {
    const tinted = countTinted(existing)
    return { entries: existing, footprints, stats: { buildings: footprints.length, tinted, skipped: true, bytesAdded: 0 } }
  }
  await loadPhotos(photoCoordsFor(footprints))
  const entries = new Uint16Array(footprints.length * 2)
  let tinted = 0
  footprints.forEach((f, i) => {
    const sample = sampleFootprintColor(f.poly, photoPixelAt)
    if (!sample) return
    const { wall, roof } = deriveWallRoof565(sample.avg)
    entries[i * 2] = wall
    entries[i * 2 + 1] = roof
    tinted++
  })
  const out = appendAerialTrailer(raw.subarray(0, baseBytes), AERIAL_KIND_PER_BUILDING, entries)
  if (!raw.equals(Buffer.from(out))) writeTile(path, out)
  return {
    entries,
    footprints,
    stats: { buildings: footprints.length, tinted, skipped: false, bytesAdded: out.length - baseBytes },
  }
}

function countTinted(entries: Uint16Array): number {
  let n = 0
  for (let i = 0; i < entries.length; i += 2) if (entries[i] !== 0 || entries[i + 1] !== 0) n++
  return n
}

/** LOD2 タイル1枚へ、_h 層の足元と色から頂点ごとの色を付ける */
function tintLod2(path: string, footprints: Footprint[], buildingEntries: Uint16Array): TileStats & { vertices: number; matched: number } {
  const raw = readFileSync(path)
  const head = lod2Header(raw)
  const existing = parseAerialTrailer(raw, head.baseBytes, AERIAL_KIND_PER_VERTEX, head.vc)
  if (existing && !force) {
    return { buildings: head.count, tinted: countTinted(buildingEntries), skipped: true, bytesAdded: 0, vertices: head.vc, matched: -1 }
  }
  // 足元を 25m 格子へ（辺から2.5m外の頂点も拾えるよう広げて入れる）
  const CELL = 25
  const REACH = 2.5
  const grid = new Map<string, number[]>()
  footprints.forEach((f, idx) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < f.poly.length; i += 2) {
      minX = Math.min(minX, f.poly[i]); maxX = Math.max(maxX, f.poly[i])
      minZ = Math.min(minZ, f.poly[i + 1]); maxZ = Math.max(maxZ, f.poly[i + 1])
    }
    for (let gx = Math.floor((minX - REACH) / CELL); gx <= Math.floor((maxX + REACH) / CELL); gx++) {
      for (let gz = Math.floor((minZ - REACH) / CELL); gz <= Math.floor((maxZ + REACH) / CELL); gz++) {
        const k = `${gx}/${gz}`
        const list = grid.get(k)
        if (list) list.push(idx)
        else grid.set(k, [idx])
      }
    }
  })
  const entries = new Uint16Array(head.vc * 2)
  let matched = 0
  for (let v = 0; v < head.vc; v++) {
    const o = 28 + v * 6
    const x = raw.readUInt16LE(o) * 0.02 + head.originX
    const z = raw.readUInt16LE(o + 4) * 0.02 + head.originZ
    const candidates = grid.get(`${Math.floor(x / CELL)}/${Math.floor(z / CELL)}`) ?? []
    let best = -1
    let bestDist = Infinity
    for (const idx of candidates) {
      const poly = footprints[idx].poly
      if (pointInPolygon(x, z, poly)) { best = idx; bestDist = 0; break }
      const d = distanceToPolygonEdge(x, z, poly)
      if (d < bestDist) { bestDist = d; best = idx }
    }
    if (best >= 0 && bestDist <= REACH) {
      entries[v * 2] = buildingEntries[best * 2]
      entries[v * 2 + 1] = buildingEntries[best * 2 + 1]
      if (entries[v * 2] !== 0 || entries[v * 2 + 1] !== 0) matched++
    }
  }
  const out = appendAerialTrailer(raw.subarray(0, head.baseBytes), AERIAL_KIND_PER_VERTEX, entries)
  if (!raw.equals(Buffer.from(out))) writeTile(path, out)
  return {
    buildings: head.count,
    tinted: countTinted(buildingEntries),
    skipped: false,
    bytesAdded: out.length - head.baseBytes,
    vertices: head.vc,
    matched,
  }
}

// ---- 本体 ----

const bldgDir = join(dataRoot, 'bldg')
const bldg2Dir = join(dataRoot, 'bldg2')
const keys = new Set<string>()
for (const name of readdirSync(bldgDir)) {
  if (name.endsWith('.bin')) keys.add(name.slice(0, -4).replace(/_h$/, ''))
}
if (existsSync(bldg2Dir)) {
  for (const name of readdirSync(bldg2Dir)) {
    if (name.endsWith('.bin')) keys.add(name.slice(0, -4))
  }
}
let keyList = [...keys].sort()
if (only) keyList = keyList.filter((k) => only.includes(k))
if (Number.isFinite(maxTiles)) keyList = keyList.slice(0, maxTiles)

let totalBuildings = 0
let totalTinted = 0
let totalBytes = 0
let doneTiles = 0
const started = Date.now()
for (const key of keyList) {
  const parts: string[] = []
  let hResult: Awaited<ReturnType<typeof tintLod1>> | null = null
  for (const suffix of ['', '_h']) {
    const path = join(bldgDir, `${key}${suffix}.bin`)
    if (!existsSync(path)) continue
    const r = await tintLod1(path)
    if (suffix === '_h') hResult = r
    totalBuildings += r.stats.buildings
    totalTinted += r.stats.tinted
    totalBytes += r.stats.bytesAdded
    parts.push(`LOD1${suffix} ${r.stats.tinted}/${r.stats.buildings}棟${r.stats.skipped ? '（済み）' : ''}`)
  }
  const lod2Path = join(bldg2Dir, `${key}.bin`)
  if (existsSync(lod2Path)) {
    if (hResult) {
      const s = tintLod2(lod2Path, hResult.footprints, hResult.entries)
      totalBytes += s.bytesAdded
      parts.push(s.skipped ? 'LOD2（済み）' : `LOD2 頂点 ${s.matched}/${s.vertices}`)
    } else {
      parts.push('LOD2 は _h 層が無いため色なしのまま')
    }
  }
  doneTiles++
  console.log(`[${doneTiles}/${keyList.length}] ${key}: ${parts.join(' / ')}`)
}
const secs = ((Date.now() - started) / 1000).toFixed(1)
console.log(
  `完了${dryRun ? '（dry-run: 書き込みなし）' : ''}: タイル${doneTiles}枚 / 建物 ${totalTinted}/${totalBuildings}棟に色付け / ` +
  `trailer 合計 ${(totalBytes / 1024).toFixed(1)} KiB / 写真タイル 取得${fetchedTiles}・キャッシュ${cachedTiles}・無し${missingTiles} / ${secs}秒`,
)
