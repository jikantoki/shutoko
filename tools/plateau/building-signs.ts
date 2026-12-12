/**
 * 名前付き建物（building-names.json）の看板を付ける壁と高さを決める。
 *
 *   node tools/plateau/building-signs.ts <building-names.json> <建物タイルのフォルダ data/bldg>
 *     <network.bin> <shops.json> <出力 signs.json>
 *
 * 店先（shop-fronts.ts）と同じ考え方で、名前の点を含む建物（なければ 20m 以内で
 * 一番近い建物）の足元の辺のうち、外向きが一番近い一般道の方を向いている辺を選ぶ。
 * 看板の高さは建物の高さで決める: 高い建物は屋上付近の帯、低い建物は入口の上。
 *
 * 全部に付けるとうるさく重いので、次の基準で絞る（件数は実行時に出す）:
 *   - 名前は 2〜24 文字。「駐車場」「倉庫」等の用途そのものの名前は除く
 *   - 住宅（k=1）は個人宅なので除く。店舗（k=3）は店看板と重なるため、
 *     高さ 15m 以上（屋上付近の帯になる）ものだけ
 *   - 用途不明（k=0）は高さ 8m 以上、共同住宅（k=2）は高さ 9m 以上
 *     （マンション名の看板は実物にもあるが、低いものまで付けると過密になる）
 *   - 足元の面積 60m² 以上、看板を付ける辺は長さ 6m 以上、看板の幅 4m 以上
 *   - 高さ 15m 未満で 12m 以内に店がある建物は、店看板を優先して付けない
 *   - 同じ建物・同じ名前の重複と、30m 以内の同名は1つにまとめる
 *
 * 出力: { "signs": [[x, z, 外向きx, 外向きz, 看板の幅, 看板中心の高さ, k, "名前"], ...] }
 * 高さは地面（建物の足元）からの高さ。クライアントが地形の標高を足す。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RoadNetwork } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'

const [namesPath, bldgDir, netPath, shopsPath, outPath] = process.argv.slice(2)
if (!namesPath || !bldgDir || !netPath || !shopsPath || !outPath) {
  console.error(
    '使い方: node tools/plateau/building-signs.ts <building-names.json> <data/bldg> <network.bin> <shops.json> <signs.json>',
  )
  process.exit(1)
}

const CELL = 50
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
const t0 = Date.now()
console.log(`建物名看板の配置を決めます: ${namesPath} → ${outPath}`)

type Named = [number, number, number, string]
const named = (JSON.parse(readFileSync(namesPath, 'utf8')) as { buildings: Named[] }).buildings
const shops = (JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: { x: number; z: number }[] }).shops

// ---- 建物の足元（高さ・用途つき） ----
interface Poly {
  xs: number[]
  zs: number[]
  sign: number
  height: number
  area: number
}
const polys: Poly[] = []
const bgrid = new Map<number, number[]>()
for (const f of readdirSync(bldgDir)) {
  if (!f.endsWith('.bin')) continue
  const buf = readFileSync(join(bldgDir, f))
  const magic = buf.toString('latin1', 0, 4)
  if (buf.byteLength < 8 || (magic !== 'BLD1' && magic !== 'BLU1')) continue
  const head = magic === 'BLU1' ? 6 : 4
  const count = buf.readUInt32LE(4)
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = buf.readUInt16LE(o)
    const height = buf.readUInt16LE(o + 2) / 10
    o += head
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i < n; i++) {
      xs.push(buf.readFloatLE(o))
      zs.push(buf.readFloatLE(o + 4))
      o += 8
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area2 += xs[i] * zs[j] - xs[j] * zs[i]
    }
    const pi = polys.length
    polys.push({ xs, zs, sign: area2 >= 0 ? 1 : -1, height, area: Math.abs(area2) / 2 })
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs)
    for (let gx = Math.floor(x0 / CELL); gx <= Math.floor(x1 / CELL); gx++) {
      for (let gz = Math.floor(z0 / CELL); gz <= Math.floor(z1 / CELL); gz++) {
        const k = key(gx, gz)
        ;(bgrid.get(k) ?? bgrid.set(k, []).get(k)!).push(pi)
      }
    }
  }
}
console.log(`建物 ${polys.length} 棟 (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`)

// ---- 一般道の区間 ----
const net = new RoadNetwork(readNetworkFile(netPath))
const rsegs: number[] = []
const rgrid = new Map<number, number[]>()
for (const e of net.edges) {
  if (e.kind === 'motorway' || e.tunnel || e.pointCount < 2) continue
  for (let i = 0; i < e.pointCount - 1; i++) {
    const si = rsegs.length / 4
    rsegs.push(e.xs[i], e.zs[i], e.xs[i + 1], e.zs[i + 1])
    for (let gx = Math.floor(Math.min(e.xs[i], e.xs[i + 1]) / CELL); gx <= Math.floor(Math.max(e.xs[i], e.xs[i + 1]) / CELL); gx++) {
      for (let gz = Math.floor(Math.min(e.zs[i], e.zs[i + 1]) / CELL); gz <= Math.floor(Math.max(e.zs[i], e.zs[i + 1]) / CELL); gz++) {
        const k = key(gx, gz)
        ;(rgrid.get(k) ?? rgrid.set(k, []).get(k)!).push(si)
      }
    }
  }
}

const closest = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const vx = bx - ax, vz = bz - az
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0
  return { x: ax + vx * t, z: az + vz * t, t }
}

function nearestRoad(x: number, z: number, R: number) {
  let best: { x: number; z: number } | null = null
  let bd = R
  const r = Math.ceil(R / CELL)
  const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL)
  for (let i = -r; i <= r; i++) {
    for (let j = -r; j <= r; j++) {
      for (const si of rgrid.get(key(gx + i, gz + j)) ?? []) {
        const c = closest(x, z, rsegs[si * 4], rsegs[si * 4 + 1], rsegs[si * 4 + 2], rsegs[si * 4 + 3])
        const d = Math.hypot(c.x - x, c.z - z)
        if (d < bd) {
          bd = d
          best = c
        }
      }
    }
  }
  return best
}

function inside(p: Poly, x: number, z: number): boolean {
  let c = false
  for (let i = 0, j = p.xs.length - 1; i < p.xs.length; j = i++) {
    if (p.zs[i] > z !== p.zs[j] > z && x < ((p.xs[j] - p.xs[i]) * (z - p.zs[i])) / (p.zs[j] - p.zs[i]) + p.xs[i]) c = !c
  }
  return c
}

function polyDist(p: Poly, x: number, z: number): number {
  let d = Infinity
  for (let i = 0; i < p.xs.length; i++) {
    const j = (i + 1) % p.xs.length
    const c = closest(x, z, p.xs[i], p.zs[i], p.xs[j], p.zs[j])
    d = Math.min(d, Math.hypot(c.x - x, c.z - z))
  }
  return d
}

// 店の近さ（低い建物で店看板と重なるものを避けるため）
const sgrid = new Map<number, { x: number; z: number }[]>()
for (const s of shops) {
  const k = key(Math.floor(s.x / CELL), Math.floor(s.z / CELL))
  ;(sgrid.get(k) ?? sgrid.set(k, []).get(k)!).push(s)
}
function shopNear(x: number, z: number, R: number): boolean {
  const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL)
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      for (const s of sgrid.get(key(gx + i, gz + j)) ?? []) {
        if (Math.hypot(s.x - x, s.z - z) < R) return true
      }
    }
  }
  return false
}

/** 用途そのものの名前（看板にしても意味がない） */
const GENERIC = /^(駐車場|駐輪場|自転車置場|倉庫|物置|事務所|管理棟|管理事務所|トイレ|公衆トイレ|休憩所|集会所|公民館|体育館|プール|ポンプ室|変電所|機械室|ボイラー室|ゴミ置場|ごみ置場|守衛室|受付|案内所|倉庫棟|工場棟|本館|別館|新館|旧館|南館|北館|東館|西館|中央館|研究棟|実験棟|教室棟|校舎|体育館棟|講堂|食堂|売店|コンビニ|スーパー|ドラッグストア|薬局|銀行|郵便局|病院|クリニック|学校|幼稚園|保育園|神社|寺|教会|ホテル|旅館|マンション|アパート|ビル|タワー|センター|プラザ|ホール|会館|記念館|資料館|博物館|図書館|美術館)$/

type Sign = [number, number, number, number, number, number, number, string]
const signs: Sign[] = []
const stats = { total: named.length, name: 0, usage: 0, noPoly: 0, small: 0, shop: 0, noEdge: 0, dup: 0, placed: 0 }
const usedPolyName = new Set<string>()
const placedByName = new Map<string, { x: number; z: number }[]>()

for (const [nx, nz, k, rawName] of named) {
  const name = rawName.replace(/\s+/g, ' ').trim()
  const chars = [...name].length
  if (chars < 2 || chars > 24 || GENERIC.test(name)) {
    stats.name++
    continue
  }
  if (k === 1) {
    stats.usage++
    continue
  }
  // 建物: 点を含むもの（複数あれば一番小さいもの）、なければ 20m 以内で一番近いもの
  let poly: Poly | null = null
  let polyIndex = -1
  for (const pi of bgrid.get(key(Math.floor(nx / CELL), Math.floor(nz / CELL))) ?? []) {
    const p = polys[pi]
    if (inside(p, nx, nz) && (!poly || p.area < poly.area)) {
      poly = p
      polyIndex = pi
    }
  }
  if (!poly) {
    let pd = 20
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const pi of bgrid.get(key(Math.floor(nx / CELL) + i, Math.floor(nz / CELL) + j)) ?? []) {
          const d = polyDist(polys[pi], nx, nz)
          if (d < pd) {
            pd = d
            poly = polys[pi]
            polyIndex = pi
          }
        }
      }
    }
  }
  if (!poly) {
    stats.noPoly++
    continue
  }
  const h = poly.height
  const minH = k === 3 ? 15 : k === 2 ? 9 : k === 0 ? 8 : 4
  if (h < minH || poly.area < 60) {
    stats.small++
    continue
  }
  if (h < 15 && shopNear(nx, nz, 12)) {
    stats.shop++
    continue
  }
  const dupKey = `${polyIndex}:${name}`
  if (usedPolyName.has(dupKey)) {
    stats.dup++
    continue
  }
  // 道路の方を向いた辺
  const want = Math.max(5, Math.min(24, 2.2 + chars * 1.15))
  let best: { score: number; ax: number; az: number; ux: number; uz: number; len: number; ox: number; oz: number } | null = null
  const n = poly.xs.length
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const ax = poly.xs[i], az = poly.zs[i]
    const ex = poly.xs[j] - ax, ez = poly.zs[j] - az
    const len = Math.hypot(ex, ez)
    if (len < 6) continue
    const ux = ex / len, uz = ez / len
    const ox = uz * poly.sign, oz = -ux * poly.sign
    const mx = ax + ex / 2, mz = az + ez / 2
    const road = nearestRoad(mx + ox * 0.5, mz + oz * 0.5, 60)
    if (!road) continue
    const rx = road.x - mx, rz = road.z - mz
    const rd = Math.hypot(rx, rz) || 1
    if ((rx * ox + rz * oz) / rd < 0.5) continue
    const near = closest(nx, nz, ax, az, poly.xs[j], poly.zs[j])
    const score = rd + 0.25 * Math.hypot(near.x - nx, near.z - nz) - Math.min(len, want) * 0.2
    if (!best || score < best.score) best = { score, ax, az, ux, uz, len, ox, oz }
  }
  if (!best) {
    stats.noEdge++
    continue
  }
  const w = Math.min(want, best.len * 0.86)
  if (w < 4) {
    stats.small++
    continue
  }
  let t = (nx - best.ax) * best.ux + (nz - best.az) * best.uz
  t = Math.max(w / 2 + 0.3, Math.min(best.len - w / 2 - 0.3, t))
  if (best.len < w + 0.6) t = best.len / 2
  const x = best.ax + best.ux * t
  const z = best.az + best.uz * t
  // 30m 以内の同名は1つだけ（同じ施設の棟が複数ある場合）
  const sameName = placedByName.get(name) ?? []
  if (sameName.some((p) => Math.hypot(p.x - x, p.z - z) < 30)) {
    stats.dup++
    continue
  }
  // 看板中心の高さ: 高い建物は屋上付近、低い建物は入口の上
  const y = h >= 25 ? h - 2.2 : h >= 12 ? h - 1.7 : Math.min(h - 0.9, 4.8)
  if (y < 3.2) {
    stats.small++
    continue
  }
  const r2 = (v: number) => Math.round(v * 100) / 100
  signs.push([r2(x), r2(z), r2(best.ox), r2(best.oz), r2(w), r2(y), k, name])
  usedPolyName.add(dupKey)
  sameName.push({ x, z })
  placedByName.set(name, sameName)
  stats.placed++
}

writeFileSync(outPath, JSON.stringify({ signs }))
console.log(`名前付き建物 ${stats.total} 件のうち看板 ${stats.placed} 件 → ${outPath}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
console.log(
  `除外: 名前 ${stats.name} / 住宅 ${stats.usage} / 建物なし ${stats.noPoly} / 小さい・低い ${stats.small} / 店優先 ${stats.shop} / 道路向きの壁なし ${stats.noEdge} / 重複 ${stats.dup}`,
)
const byK = new Map<number, number>()
for (const s of signs) byK.set(s[6], (byK.get(s[6]) ?? 0) + 1)
console.log('用途別:', Object.fromEntries([...byK.entries()].sort((a, b) => a[0] - b[0])))
