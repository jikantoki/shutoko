/**
 * 建物の壁に沿わせて置いたもの（店先・建物名看板・屋上広告）を、足元を切った後の壁へ寄せる。
 *
 *   node tools/plateau/refit-walls.ts <apps/client/public/data> [--write]
 *   （npm run data:road-overlap:write が続けて実行する）
 *
 * 店先などの作り直し（data:shop-fronts ほか）は全域の道路網を読む重い処理で、
 * 切っていない建物の結果まで変わりうる。ここでは向き・並び・ほかの値を変えずに、
 * 壁から離れてしまったものだけを、その向きのまま建物側へ押し戻す。
 *   - 今の位置から建物側へまっすぐ探し、同じ向き（45°以内）の壁に当たればそこへ移す
 *   - 屋上広告は元から壁の内側にあるので、足元の外へ出たものだけを壁の少し内側へ戻す
 *   - 0.15m 以内は壁に付いているとみなして触らない（何度実行しても同じ結果）
 *   - 探すのは切り取りの最大に合わせて REACH まで。見つからなければ元のまま残して数える
 * 数値だけを書き換え、JSON のほかの部分は1文字も変えない。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeFootprints } from './bldgTile.ts'
import { ccw, inside, type Poly } from './roadOverlap.ts'

const TOUCH = 0.15
const REACH = 5
/** 屋上広告を壁の外へ出さないための、壁から内側への余裕（m） */
const ROOF_INSET = 1.2

/** 点から向き (nx, nz) の逆へ探し、外向きがそろう壁までの距離と長さを返す。壁が後ろにあれば負 */
export function wallBehind(x: number, z: number, nx: number, nz: number, polys: Poly[]): { d: number; len: number } | null {
  let best: { d: number; len: number } | null = null
  for (const p of polys) {
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const ex = p[i] - p[j], ez = p[i + 1] - p[j + 1]
      const len = Math.hypot(ex, ez)
      if (len < 0.3) continue
      // 反時計回りの辺の外向き
      if ((ez * nx - ex * nz) / len < 0.7) continue
      // x - n*d = p[j] + e*u
      const den = nx * ez - nz * ex
      const wx = x - p[j], wz = z - p[j + 1]
      const d = (wx * ez - wz * ex) / den
      const u = (nx * wz - nz * wx) / den
      if (u < -0.02 || u > 1.02 || d < -TOUCH || d > REACH) continue
      if (!best || d < best.d) best = { d, len }
    }
  }
  return best
}

const NUM = '(-?\\d+(?:\\.\\d+)?(?:e-?\\d+)?)'
/** [x, z, 外向きx, 外向きz, 幅, ... の先頭5つ */
const ENTRY = new RegExp(`\\[(\\s*)${NUM}(,\\s*)${NUM}(,\\s*)${NUM}(,\\s*)${NUM}(,\\s*)${NUM}`, 'g')

if (import.meta.main) {
  const [dataDir] = process.argv.slice(2)
  const write = process.argv.includes('--write')
  if (!dataDir) {
    console.error('使い方: node tools/plateau/refit-walls.ts <public/data> [--write]')
    process.exit(1)
  }
  const t0 = Date.now()
  const files: string[] = []
  for (const f of ['shops/fronts.json', 'buildings/signs.json', 'buildings/billboards.json']) if (existsSync(join(dataDir, f))) files.push(f)
  for (const d of ['shops/tiles', 'buildings/signs-tiles', 'buildings/billboards-tiles']) {
    if (existsSync(join(dataDir, d))) for (const f of readdirSync(join(dataDir, d))) if (f.endsWith('.json') && f !== 'manifest.json') files.push(`${d}/${f}`)
  }
  interface Item { file: number; at: number; x: number; z: number; nx: number; nz: number; w: number; to?: [number, number, number] }
  const items: Item[] = []
  files.forEach((f, file) => {
    for (const m of readFileSync(join(dataDir, f), 'utf8').matchAll(ENTRY)) {
      const [x, z, nx, nz, w] = [m[2], m[4], m[6], m[8], m[10]].map(Number)
      // 外向きの単位ベクトルを持つ並びだけ（座標の列などを拾わない）
      if (Math.abs(Math.hypot(nx, nz) - 1) > 0.02) continue
      items.push({ file, at: m.index, x, z, nx, nz, w })
    }
  })
  const cache = new Map<string, { p: Poly; x0: number; x1: number; z0: number; z1: number }[]>()
  const tile = (tx: number, tz: number) => {
    const k = `${tx}_${tz}`
    let v = cache.get(k)
    if (v) return v
    v = []
    for (const s of ['', '_h']) {
      const path = join(dataDir, 'bldg', `${k}${s}.bin`)
      if (!existsSync(path)) continue
      for (const b of decodeFootprints(readFileSync(path))) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
        for (let i = 0; i < b.poly.length; i += 2) {
          x0 = Math.min(x0, b.poly[i]); x1 = Math.max(x1, b.poly[i]); z0 = Math.min(z0, b.poly[i + 1]); z1 = Math.max(z1, b.poly[i + 1])
        }
        v.push({ p: ccw(b.poly), x0, x1, z0, z1 })
      }
    }
    cache.set(k, v)
    if (cache.size > 40) cache.delete(cache.keys().next().value!)
    return v
  }
  const T = 500
  items.sort((a, b) => Math.floor(a.x / T) - Math.floor(b.x / T) || a.z - b.z)
  const stat: Record<string, { 総数: number; 壁の上: number; 寄せた: number; 壁なし: number; 最大: number }> = {}
  for (const it of items) {
    const near: Poly[] = []
    const tx = Math.floor(it.x / T), tz = Math.floor(it.z / T)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const b of tile(tx + i, tz + j)) {
      if (it.x > b.x0 - REACH && it.x < b.x1 + REACH && it.z > b.z0 - REACH && it.z < b.z1 + REACH) near.push(b.p)
    }
    const s = (stat[files[it.file].replace(/tiles\/.*/, 'tiles')] ??= { 総数: 0, 壁の上: 0, 寄せた: 0, 壁なし: 0, 最大: 0 })
    s.総数++
    const roof = files[it.file].includes('billboards')
    if (roof && near.some((p) => inside(it.x, it.z, p))) { s.壁の上++; continue }
    const hit = wallBehind(it.x, it.z, it.nx, it.nz, near)
    if (!hit) { s.壁なし++; continue }
    if (roof) hit.d += ROOF_INSET
    if (hit.d <= TOUCH) { s.壁の上++; continue }
    s.寄せた++
    s.最大 = Math.max(s.最大, +hit.d.toFixed(2))
    const r = (v: number) => Math.round(v * 100) / 100
    it.to = [r(it.x - it.nx * hit.d), r(it.z - it.nz * hit.d), r(Math.min(it.w, Math.max(1, hit.len * 0.92)))]
  }
  console.table(stat)
  if (write) {
    const by = new Map<number, Map<number, Item>>()
    for (const it of items) if (it.to) (by.get(it.file) ?? by.set(it.file, new Map()).get(it.file)!).set(it.at, it)
    for (const [file, list] of by) {
      const path = join(dataDir, files[file])
      const text = readFileSync(path, 'utf8').replace(ENTRY, (all, s0, _x, s1, _z, s2, nx, s3, nz, s4, _w, at) => {
        const to = list.get(at)?.to
        return to ? `[${s0}${to[0]}${s1}${to[1]}${s2}${nx}${s3}${nz}${s4}${to[2]}` : all
      })
      writeFileSync(path, text)
    }
    console.log(`${by.size} ファイルを書き換えました`)
  }
  console.log(`(${((Date.now() - t0) / 1000).toFixed(1)} 秒)${write ? '' : ' 数えただけ。--write で書き換え'}`)
}
