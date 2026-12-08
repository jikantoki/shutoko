/**
 * PLATEAU の建物（CityGML）を、ゲーム用の「豆腐」データに変換する。
 *
 * 使い方:
 *   node tools/plateau/convert-bldg.ts work/plateau/bldg apps/client/public/data/bldg
 *   （時間制限つき）node tools/plateau/convert-bldg.ts <入力> <出力> --max-seconds 150
 *
 * - 各建物の LOD1（箱型）から「足元の形」と「高さ」だけを取り出す
 * - 500m 四方のタイルごとに1ファイルにまとめる（近くのタイルだけ読み込むため）
 * - 途中結果は work/plateau/cache に保存。時間切れで止まっても、もう一度実行すれば続きから
 *
 * タイルのバイナリ形式（リトルエンディアン）
 *   u32 'BLD1' / u32 建物数
 *   建物ごと: u16 点の数 n / u16 高さ（0.1m単位） / f32 x, f32 z を n 組
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { lonLatToLocal } from '../../packages/shared/src/geo.ts'

export const TILE_SIZE = 500

const args = process.argv.slice(2)
const [srcDir, outDir] = args
const maxIdx = args.indexOf('--max-seconds')
const maxSeconds = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity
if (!srcDir || !outDir) {
  console.error('使い方: node tools/plateau/convert-bldg.ts <CityGMLのフォルダ> <出力フォルダ> [--max-seconds 秒]')
  process.exit(1)
}
const cacheDir = join(dirname(srcDir), 'cache')
mkdirSync(cacheDir, { recursive: true })
mkdirSync(outDir, { recursive: true })

interface Building {
  height: number
  xz: number[]
}

/** 1つの CityGML ファイルから建物を取り出す */
function parseFile(file: string): Building[] {
  const text = readFileSync(file, 'utf8')
  const out: Building[] = []
  const solidRe = /<bldg:lod1Solid>([\s\S]*?)<\/bldg:lod1Solid>/g
  const posRe = /<gml:posList[^>]*>([^<]+)<\/gml:posList>/g
  let m: RegExpExecArray | null
  while ((m = solidRe.exec(text))) {
    const polys: number[][] = []
    let minZ = Infinity
    let maxZ = -Infinity
    let p: RegExpExecArray | null
    posRe.lastIndex = 0
    while ((p = posRe.exec(m[1]))) {
      const nums = p[1].trim().split(/\s+/).map(Number)
      polys.push(nums)
      for (let i = 2; i < nums.length; i += 3) {
        minZ = Math.min(minZ, nums[i])
        maxZ = Math.max(maxZ, nums[i])
      }
    }
    if (polys.length === 0) continue
    // 足元 = すべての点が一番低い高さにある面のうち、いちばん点が多いもの
    let foot: number[] | null = null
    for (const nums of polys) {
      let flat = true
      for (let i = 2; i < nums.length; i += 3) {
        if (Math.abs(nums[i] - minZ) > 0.05) {
          flat = false
          break
        }
      }
      if (flat && (!foot || nums.length > foot.length)) foot = nums
    }
    if (!foot) foot = polys[0]
    const xz: number[] = []
    for (let i = 0; i + 1 < foot.length; i += 3) {
      // CityGML は「緯度 経度 高さ」の順
      const [x, z] = lonLatToLocal(foot[i + 1], foot[i])
      const n = xz.length
      // 近すぎる点は省く（閉じるための最後の点も含めて）
      if (n >= 2 && Math.hypot(x - xz[n - 2], z - xz[n - 1]) < 0.3) continue
      xz.push(x, z)
    }
    if (xz.length >= 4 && Math.hypot(xz[0] - xz[xz.length - 2], xz[1] - xz[xz.length - 1]) < 0.3) {
      xz.length -= 2
    }
    if (xz.length < 6) continue
    out.push({ height: Math.max(2.5, maxZ - minZ), xz })
  }
  return out
}

/** 建物リストをバイナリにする */
function encode(list: Building[]): Buffer {
  let size = 8
  for (const b of list) size += 4 + b.xz.length * 4
  const buf = Buffer.alloc(size)
  buf.write('BLD1', 0, 'ascii')
  buf.writeUInt32LE(list.length, 4)
  let o = 8
  for (const b of list) {
    buf.writeUInt16LE(b.xz.length / 2, o)
    buf.writeUInt16LE(Math.min(65535, Math.round(b.height * 10)), o + 2)
    o += 4
    for (const v of b.xz) {
      buf.writeFloatLE(v, o)
      o += 4
    }
  }
  return buf
}

function decode(buf: Buffer): Building[] {
  const n = buf.readUInt32LE(4)
  const out: Building[] = []
  let o = 8
  for (let i = 0; i < n; i++) {
    const cnt = buf.readUInt16LE(o)
    const height = buf.readUInt16LE(o + 2) / 10
    o += 4
    const xz: number[] = []
    for (let k = 0; k < cnt * 2; k++) {
      xz.push(buf.readFloatLE(o))
      o += 4
    }
    out.push({ height, xz })
  }
  return out
}

// ---- 1. ファイルごとに変換してキャッシュ ----
const t0 = Date.now()
const files = readdirSync(srcDir).filter((f) => f.endsWith('.gml')).sort()
let done = 0
let skipped = 0
for (const f of files) {
  const src = join(srcDir, f)
  const cache = join(cacheDir, basename(f, '.gml') + '.bin')
  if (existsSync(cache) && statSync(cache).mtimeMs >= statSync(src).mtimeMs) {
    done++
    continue
  }
  if ((Date.now() - t0) / 1000 > maxSeconds) {
    skipped++
    continue
  }
  const list = parseFile(src)
  writeFileSync(cache, encode(list))
  done++
  console.log(`${f}: ${list.length} 棟`)
}
if (skipped > 0) {
  console.log(`時間切れ: 残り ${skipped} ファイル。もう一度実行すると続きから変換します。`)
  process.exit(2)
}

// ---- 2. タイルに振り分け ----
const tiles = new Map<string, Building[]>()
let total = 0
for (const f of files) {
  const list = decode(readFileSync(join(cacheDir, basename(f, '.gml') + '.bin')))
  for (const b of list) {
    let cx = 0
    let cz = 0
    const n = b.xz.length / 2
    for (let i = 0; i < n; i++) {
      cx += b.xz[i * 2]
      cz += b.xz[i * 2 + 1]
    }
    const key = `${Math.floor(cx / n / TILE_SIZE)}_${Math.floor(cz / n / TILE_SIZE)}`
    let t = tiles.get(key)
    if (!t) tiles.set(key, (t = []))
    t.push(b)
    total++
  }
}

const index: { tileSize: number; tiles: { x: number; z: number; count: number }[] } = { tileSize: TILE_SIZE, tiles: [] }
for (const [key, list] of tiles) {
  const [x, z] = key.split('_').map(Number)
  writeFileSync(join(outDir, `${key}.bin`), encode(list))
  index.tiles.push({ x, z, count: list.length })
}
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index))
console.log(`建物 ${total} 棟 / タイル ${tiles.size} 枚 → ${outDir}（${((Date.now() - t0) / 1000).toFixed(0)}秒）`)
