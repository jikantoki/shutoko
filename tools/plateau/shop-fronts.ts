/**
 * 店の店先（看板・日よけ・ガラス）を、建物の道路側の壁に沿わせる位置と向きを決める。
 *
 *   node tools/plateau/shop-fronts.ts <shops.json> <建物タイルのフォルダ data/bldg> <network.bin> <出力 fronts.json>
 *
 * 店の場所（OSM の点）は建物の中や前の空き地にあるだけなので、そのままだと店先が建物から浮いたり道路に出たりする。
 * 店ごとに次のように決める:
 *   1. 店の点を含む建物（なければ 15m 以内で一番近い建物）の足元の多角形（PLATEAU の LOD1）を選ぶ
 *   2. その多角形の辺のうち、外向きの面が一番近い道路の方を向いている、長さ 2.5m 以上の辺を探す
 *      （道路までの近さを優先し、店の点からの近さも少し考える）
 *   3. 店の点をその辺に下ろした所を、店先の幅が辺に収まるようにずらして、店先の真ん中にする
 * 店先の幅は辺の長さを超えないように縮める。合う壁がない店は null（クライアントは店の点に置く）。
 *
 * 出力: { "fronts": [[x, z, 外向きx, 外向きz, 店先の幅, 壁の長さ, 建物高さ,
 * 足元面積, 壁中心へのずれx, ずれz] または null, ...] }（shops.json と同じ順番）。
 * 拡張要素（壁の長さ以降）はクライアントの出店形態判定（shopForm.ts:
 * 都市部テナント型/郊外ロードサイド型）に使う。旧クライアントは先頭5要素だけ読む
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RoadNetwork } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'

const [shopsPath, bldgDir, netPath, outPath] = process.argv.slice(2)
if (!shopsPath || !bldgDir || !netPath || !outPath) {
  console.error('使い方: node tools/plateau/shop-fronts.ts <shops.json> <data/bldg> <network.bin> <fronts.json>')
  process.exit(1)
}

/** 種類ごとの店先の幅（apps/client/src/game/world/Shops.ts の SHOP_STYLE と同じ） */
const SHOP_W = [8, 14, 5.5, 5.5, 6.5, 7, 10, 12]
const CELL = 50
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)

const t0 = Date.now()
console.log(`店先の壁位置を決めます: ${shopsPath} → ${outPath}`)
const shops = (JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: { x: number; z: number; k: number }[] }).shops

// ---- 建物の足元 ----
interface Poly {
  xs: number[]
  zs: number[]
  /** 反時計回りなら 1、時計回りなら -1（外向きの法線の向きを決める） */
  sign: number
  /** 建物の高さ（m。BLU1/BLD1 の u16 0.1m単位） */
  height: number
  /** 足元面積（m²） */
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
    let area = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area += xs[i] * zs[j] - xs[j] * zs[i]
    }
    const pi = polys.length
    polys.push({ xs, zs, sign: area >= 0 ? 1 : -1, height, area: Math.abs(area) / 2 })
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
const rsegs: number[] = [] // ax, az, bx, bz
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

/** 一番近い道路の点（R m 以内） */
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

const fronts: (number[] | null)[] = []
let placed = 0
for (const shop of shops) {
  // 1. 建物
  let poly: Poly | null = null
  let pd = 15
  for (const pi of bgrid.get(key(Math.floor(shop.x / CELL), Math.floor(shop.z / CELL))) ?? []) {
    const p = polys[pi]
    if (inside(p, shop.x, shop.z)) {
      poly = p
      pd = 0
      break
    }
  }
  if (!poly) {
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const pi of bgrid.get(key(Math.floor(shop.x / CELL) + i, Math.floor(shop.z / CELL) + j)) ?? []) {
          const d = polyDist(polys[pi], shop.x, shop.z)
          if (d < pd) {
            pd = d
            poly = polys[pi]
          }
        }
      }
    }
  }
  if (!poly) {
    fronts.push(null)
    continue
  }
  // 2. 道路の方を向いた辺
  const want = SHOP_W[shop.k] ?? 6
  let best: { score: number; ax: number; az: number; ux: number; uz: number; len: number; ox: number; oz: number } | null = null
  const n = poly.xs.length
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const ax = poly.xs[i], az = poly.zs[i]
    const ex = poly.xs[j] - ax, ez = poly.zs[j] - az
    const len = Math.hypot(ex, ez)
    if (len < 2.5) continue
    const ux = ex / len, uz = ez / len
    // 外向きの法線（反時計回りの多角形なら辺の右側）
    const ox = uz * poly.sign, oz = -ux * poly.sign
    const mx = ax + ex / 2, mz = az + ez / 2
    const road = nearestRoad(mx + ox * 0.5, mz + oz * 0.5, 40)
    if (!road) continue
    const rx = road.x - mx, rz = road.z - mz
    const rd = Math.hypot(rx, rz) || 1
    if ((rx * ox + rz * oz) / rd < 0.55) continue // 道路の方を向いていない
    const near = closest(shop.x, shop.z, ax, az, poly.xs[j], poly.zs[j])
    const score = rd + 0.3 * Math.hypot(near.x - shop.x, near.z - shop.z) - Math.min(len, want) * 0.2
    if (!best || score < best.score) best = { score, ax, az, ux, uz, len, ox, oz }
  }
  if (!best) {
    fronts.push(null)
    continue
  }
  // 3. 店先の真ん中（店の点を辺に下ろし、幅が収まるようにずらす）
  const w = Math.min(want, best.len * 0.92)
  let t = (shop.x - best.ax) * best.ux + (shop.z - best.az) * best.uz
  t = Math.max(w / 2 + 0.2, Math.min(best.len - w / 2 - 0.2, t))
  if (best.len < w + 0.4) t = best.len / 2
  const x = best.ax + best.ux * t, z = best.az + best.uz * t
  const r2 = (v: number) => Math.round(v * 100) / 100
  // 壁中心へのずれ（ロードサイド型の看板を建物中央に寄せる用）
  const cx = best.ax + best.ux * (best.len / 2), cz = best.az + best.uz * (best.len / 2)
  fronts.push([
    r2(x), r2(z), r2(best.ox), r2(best.oz), r2(w),
    r2(best.len), r2(poly.height), Math.round(poly.area), r2(cx - x), r2(cz - z),
  ])
  placed++
}
writeFileSync(outPath, JSON.stringify({ fronts }))
console.log(`店 ${shops.length} 軒のうち ${placed} 軒を壁に沿わせた → ${outPath}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
