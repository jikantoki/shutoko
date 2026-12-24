/**
 * 繁華街のビルの屋上に置く広告塔（鉄骨フレームの大型看板）の配置を決める。
 *
 *   node tools/plateau/rooftop-billboards.ts <shops.json> <建物タイルのフォルダ data/bldg>
 *     <network.bin> <large.json> <出力 billboards.json>
 *
 * 秋葉原・新宿・渋谷・池袋のような繁華街では、中低層の雑居ビルの屋上に、通りや首都高の方を
 * 向いた鉄骨フレームの看板が載っている。にぎやかさ（world/bustleGrid.ts。店の密度と種類から
 * 決める 0〜1 の格子。建物シェーダーの外装・壁看板と同じもの）が高い所のビルを選び、
 * 屋上の道路側の縁に沿って看板の面を置く。
 *
 * 選び方（件数は実行時に出す）:
 *   - 建物の高さ 9〜48m（高層ビルの屋上には実物でもほとんど載らない）、足元 70m² 以上
 *   - 用途: 住宅・運輸倉庫・工場は除く。共同住宅は確率を半分にする。
 *     文化厚生(6)・教育(7)・官公庁(8) は公共施設として商業広告を置かない（2026-12-25）
 *   - 建物の中心のにぎやかさが 0.3 以上。確率は smoothstep(0.3, 0.9, にぎやかさ) × 0.6
 *     （乱数は建物の位置から決めるので、何度作っても同じになる）
 *   - 大型施設の建物全体外装（facilities/large.json）の棟は、自前の看板があるので除く
 *   - 看板を向ける辺: 長さ 7m 以上で、外向きが 45m 以内の道路（首都高を含む。トンネルは除く）を
 *     向いている辺。首都高を向く辺を少し優先する（首都高から見えるように）
 *   - 看板の幅は 5m＋にぎやかさ×8m＋乱数（最大 16m、辺の長さの 85% まで）。4.5m 未満は置かない
 *   - 看板の面は屋上の縁から 1m 内側。フレームの奥行き（既定 2.4m、入らなければ 1.3m）が
 *     屋上の内側に収まらない建物は除く
 *   - ほかの広告塔から 22m 以内には置かない
 *
 * 出力: { "billboards": [[x, z, 外向きx, 外向きz, 幅, 面の高さ, 屋上の高さ, 屋上から面の下端まで, 奥行き, 乱数, 用途クラス], ...] }
 * x, z は看板の面の中心（屋上の上）。高さは地面（建物の足元）から。クライアントが地形の標高を足す。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RoadNetwork } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'
import { computeBustle, sampleBustle, type ShopPoint } from '../../apps/client/src/game/world/bustleGrid.ts'

const [shopsPath, bldgDir, netPath, largePath, outPath] = process.argv.slice(2)
if (!shopsPath || !bldgDir || !netPath || !outPath) {
  console.error(
    '使い方: node tools/plateau/rooftop-billboards.ts <shops.json> <data/bldg> <network.bin> <large.json> <billboards.json>',
  )
  process.exit(1)
}

const CELL = 50
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
const t0 = Date.now()
console.log(`屋上の広告塔の配置を決めます: ${bldgDir} → ${outPath}`)

// ---- にぎやかさ ----
const shops = (JSON.parse(readFileSync(shopsPath, 'utf8')) as { shops: ShopPoint[] }).shops
const bustle = computeBustle(shops)
if (!bustle) {
  console.error('店のデータが少なすぎて、にぎやかさを決められません')
  process.exit(1)
}

// ---- 大型施設（建物全体外装）の足元 ----
const largePolys: { xs: number[]; zs: number[] }[] = []
try {
  const large = JSON.parse(readFileSync(largePath, 'utf8')) as { buildings: { poly: number[] }[] }
  for (const b of large.buildings) {
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i + 1 < b.poly.length; i += 2) {
      xs.push(b.poly[i])
      zs.push(b.poly[i + 1])
    }
    largePolys.push({ xs, zs })
  }
} catch {
  console.log('large.json が読めないので、大型施設の除外はしません')
}

function insideXZ(xs: number[], zs: number[], x: number, z: number): boolean {
  let c = false
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if (zs[i] > z !== zs[j] > z && x < ((xs[j] - xs[i]) * (z - zs[i])) / (zs[j] - zs[i]) + xs[i]) c = !c
  }
  return c
}

// ---- 一般道と首都高の区間 ----
const net = new RoadNetwork(readNetworkFile(netPath))
const rsegs: number[] = [] // ax, az, bx, bz, 首都高なら1
const rgrid = new Map<number, number[]>()
for (const e of net.edges) {
  if (e.tunnel || e.pointCount < 2) continue
  const mw = e.kind === 'motorway' ? 1 : 0
  for (let i = 0; i < e.pointCount - 1; i++) {
    const si = rsegs.length / 5
    rsegs.push(e.xs[i], e.zs[i], e.xs[i + 1], e.zs[i + 1], mw)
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
  return { x: ax + vx * t, z: az + vz * t }
}

/** 辺の中点から外向きに見て、45m 以内で一番よい道路（距離と首都高の優先で選ぶ） */
function roadAhead(mx: number, mz: number, ox: number, oz: number, R: number) {
  let best: { d: number; mw: boolean; score: number } | null = null
  const r = Math.ceil(R / CELL)
  const gx = Math.floor(mx / CELL), gz = Math.floor(mz / CELL)
  const seen = new Set<number>()
  for (let i = -r; i <= r; i++) {
    for (let j = -r; j <= r; j++) {
      for (const si of rgrid.get(key(gx + i, gz + j)) ?? []) {
        if (seen.has(si)) continue
        seen.add(si)
        const c = closest(mx, mz, rsegs[si * 5], rsegs[si * 5 + 1], rsegs[si * 5 + 2], rsegs[si * 5 + 3])
        const dx = c.x - mx, dz = c.z - mz
        const d = Math.hypot(dx, dz)
        if (d > R || d < 0.5) continue
        if ((dx * ox + dz * oz) / d < 0.5) continue
        const mw = rsegs[si * 5 + 4] === 1
        const score = d - (mw ? 12 : 0)
        if (!best || score < best.score) best = { d, mw, score }
      }
    }
  }
  return best
}

/** 位置から決まる 0〜1 の乱数（何度作っても同じ配置にするため） */
function hash01(x: number, z: number, salt: number): number {
  let h = Math.imul(Math.round(x * 10) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(Math.round(z * 10) + salt * 7919, 0xc2b2ae35)
  h ^= h >>> 15
  h = Math.imul(h, 0x27d4eb2d)
  h ^= h >>> 13
  return (h >>> 0) / 4294967296
}

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

// ---- 建物を読みながら候補を選ぶ ----
interface Cand {
  x: number
  z: number
  ox: number
  oz: number
  w: number
  ph: number
  h: number
  lift: number
  depth: number
  seed: number
  usage: number
  order: number
  mw: boolean
}
const cands: Cand[] = []
const stats = { total: 0, height: 0, usage: 0, small: 0, quiet: 0, chance: 0, large: 0, noEdge: 0, noRoom: 0, near: 0, placed: 0, motorway: 0 }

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
    const h = buf.readUInt16LE(o + 2) / 10
    // 用途フィールドの下位4bitが用途クラス（上位は建物分類・規模・確度）
    const usage = magic === 'BLU1' ? buf.readUInt16LE(o + 4) & 15 : 0
    o += head
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i < n; i++) {
      xs.push(buf.readFloatLE(o))
      zs.push(buf.readFloatLE(o + 4))
      o += 8
    }
    stats.total++
    if (h < 9 || h > 48) {
      stats.height++
      continue
    }
    if (usage === 1 || usage === 6 || usage === 7 || usage === 8 || usage === 9 || usage === 10) {
      stats.usage++
      continue
    }
    let area2 = 0, cx = 0, cz = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area2 += xs[i] * zs[j] - xs[j] * zs[i]
      cx += xs[i]
      cz += zs[i]
    }
    cx /= n
    cz /= n
    if (Math.abs(area2) / 2 < 70 || n < 3) {
      stats.small++
      continue
    }
    const busy = sampleBustle(bustle, cx, cz)
    if (busy < 0.3) {
      stats.quiet++
      continue
    }
    const p = smooth(0.3, 0.9, busy) * 0.6 * (usage === 2 ? 0.5 : 1)
    if (hash01(cx, cz, 1) >= p) {
      stats.chance++
      continue
    }
    if (largePolys.some((lp) => insideXZ(lp.xs, lp.zs, cx, cz))) {
      stats.large++
      continue
    }
    const sign = area2 >= 0 ? 1 : -1
    // 道路を向いた辺
    let best: { score: number; ax: number; az: number; ux: number; uz: number; len: number; ox: number; oz: number; mw: boolean } | null = null
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const ax = xs[i], az = zs[i]
      const ex = xs[j] - ax, ez = zs[j] - az
      const len = Math.hypot(ex, ez)
      if (len < 7) continue
      const ux = ex / len, uz = ez / len
      const ox = uz * sign, oz = -ux * sign
      const road = roadAhead(ax + ex / 2, az + ez / 2, ox, oz, 45)
      if (!road) continue
      const score = road.score - Math.min(len, 16) * 0.3
      if (!best || score < best.score) best = { score, ax, az, ux, uz, len, ox, oz, mw: road.mw }
    }
    if (!best) {
      stats.noEdge++
      continue
    }
    const r1 = hash01(cx, cz, 2), r2 = hash01(cx, cz, 3), r3 = hash01(cx, cz, 4)
    const w = Math.min(best.len * 0.85, 5 + busy * 8 + r1 * 5, 16)
    if (w < 4.5) {
      stats.small++
      continue
    }
    const ph = Math.min(7, Math.max(2.8, w * (0.38 + r2 * 0.2)))
    // 面は辺の中ほど（建物の中心寄り）。屋上の縁から 1m 内側
    const t = best.len / 2
    const ex = best.ax + best.ux * t - best.ox * 1.0
    const ez = best.az + best.uz * t - best.oz * 1.0
    // フレームの奥行きが屋上の内側に収まるか（面の両端と奥の両端を確かめる）
    const fits = (depth: number) => {
      for (const s of [-0.5, 0.5]) {
        for (const d of [0, depth]) {
          const px = ex + best.ux * w * s * 0.98 - best.ox * d
          const pz = ez + best.uz * w * s * 0.98 - best.oz * d
          if (!insideXZ(xs, zs, px, pz)) return false
        }
      }
      return true
    }
    const depth = fits(2.4) ? 2.4 : fits(1.3) ? 1.3 : 0
    if (depth === 0) {
      stats.noRoom++
      continue
    }
    cands.push({
      x: ex, z: ez, ox: best.ox, oz: best.oz, w, ph, h,
      lift: 1.2 + r3 * 1.6, depth, seed: Math.floor(hash01(cx, cz, 5) * 1000), usage,
      order: hash01(cx, cz, 6) - busy, mw: best.mw,
    })
  }
}

// ---- 近すぎるものを間引く（にぎやかな所から順に置く） ----
cands.sort((a, b) => a.order - b.order)
const placed: Cand[] = []
const pgrid = new Map<number, Cand[]>()
const SPACING = 22
for (const c of cands) {
  const gx = Math.floor(c.x / CELL), gz = Math.floor(c.z / CELL)
  let tooNear = false
  for (let i = -1; i <= 1 && !tooNear; i++) {
    for (let j = -1; j <= 1 && !tooNear; j++) {
      for (const q of pgrid.get(key(gx + i, gz + j)) ?? []) {
        if (Math.hypot(q.x - c.x, q.z - c.z) < SPACING) {
          tooNear = true
          break
        }
      }
    }
  }
  if (tooNear) {
    stats.near++
    continue
  }
  placed.push(c)
  const k = key(gx, gz)
  ;(pgrid.get(k) ?? pgrid.set(k, []).get(k)!).push(c)
  stats.placed++
  if (c.mw) stats.motorway++
}

const r2 = (v: number) => Math.round(v * 100) / 100
const billboards = placed.map((c) => [r2(c.x), r2(c.z), r2(c.ox), r2(c.oz), r2(c.w), r2(c.ph), r2(c.h), r2(c.lift), r2(c.depth), c.seed, c.usage])
writeFileSync(outPath, JSON.stringify({ billboards }))
console.log(`建物 ${stats.total} 棟のうち広告塔 ${stats.placed} 基（首都高向き ${stats.motorway}）→ ${outPath}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
console.log(
  `除外: 高さ ${stats.height} / 用途 ${stats.usage} / 小さい ${stats.small} / にぎやかさ不足 ${stats.quiet} / 確率 ${stats.chance} / 大型施設 ${stats.large} / 道路向きの辺なし ${stats.noEdge} / 屋上に入らない ${stats.noRoom} / 近すぎ ${stats.near}`,
)
