/**
 * 一般道の「車道の端から建物（か、隣の道路）までのすき間」を測る。
 *
 *   node tools/road/setback.ts <network.bin> <建物タイルのフォルダ data/bldg> <出力 setback.bin>
 *
 * 歩道のある一般道を約10mおきに区切り、それぞれの真ん中で、車道の端から左右へ真横に線を伸ばして、
 * 最初に当たる建物の足元（PLATEAU の LOD1 の多角形。LOD2 の建物も足元は LOD1 のタイルに入っている）か、ほかの一般道の歩道の外側までの距離を測る。
 * 25m 以内に何もなければ「開けている」（公園・川沿いなど）とする。
 * 建物のデータが少しずれて道路にはみ出している所に引きずられないよう、前後 5 か所（約50m）の中央値にならす。
 *
 * 出力（リトルエンディアン）:
 *   'SBK1', エッジの数 (u32)
 *   エッジごと: 区切りの数 n (u16)、左の n 個、右の n 個（u8。0〜250 = すき間 ×10 m、255 = 開けている）
 *   区切り k の真ん中は、エッジの始点から (k + 0.5) × 長さ / n。測らないエッジは n = 0
 * 左右はエッジの向きに対して（右 = 右方向 (-dz, dx)）。
 *
 * クライアント（apps/client/src/game/world/Roadside.ts）が、このすき間から歩道の幅と植樹帯を決める。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RoadNetwork, type Edge } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'
import { sidewalkWidth } from '../../packages/shared/src/junctions.ts'

const [netPath, bldgDir, outPath] = process.argv.slice(2)
if (!netPath || !bldgDir || !outPath) {
  console.error('使い方: node tools/road/setback.ts <network.bin> <data/bldg> <setback.bin>')
  process.exit(1)
}

/** 区切りの長さ（m） */
const STEP = 10
/** これより遠くは「開けている」 */
const MAX_GAP = 25
const OPEN = 255
const CELL = 25

const t0 = Date.now()
console.log(`道路と建物のすき間を測ります: ${netPath} + ${bldgDir} → ${outPath}`)
const net = new RoadNetwork(readNetworkFile(netPath))
console.log(`道路 ${net.edges.length} 本 (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`)

// ---- 建物の足元の辺（格子に入れる） ----
const bx0: number[] = [], bz0: number[] = [], bx1: number[] = [], bz1: number[] = []
const bgrid = new Map<number, number[]>()
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
let bcount = 0
for (const f of readdirSync(bldgDir)) {
  if (!f.endsWith('.bin')) continue
  const buf = readFileSync(join(bldgDir, f))
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  // LOD1 の足元（BLU1 = 用途つき、BLD1 = 旧形式）
  const magic = buf.toString('latin1', 0, 4)
  if (buf.byteLength < 8 || (magic !== 'BLD1' && magic !== 'BLU1')) continue
  const headLen = magic === 'BLU1' ? 6 : 4
  const count = dv.getUint32(4, true)
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = dv.getUint16(o, true)
    o += headLen
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i < n; i++) {
      xs.push(dv.getFloat32(o, true))
      zs.push(dv.getFloat32(o + 4, true))
      o += 8
    }
    bcount++
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const si = bx0.length
      bx0.push(xs[i]); bz0.push(zs[i]); bx1.push(xs[j]); bz1.push(zs[j])
      for (let gx = Math.floor(Math.min(xs[i], xs[j]) / CELL); gx <= Math.floor(Math.max(xs[i], xs[j]) / CELL); gx++) {
        for (let gz = Math.floor(Math.min(zs[i], zs[j]) / CELL); gz <= Math.floor(Math.max(zs[i], zs[j]) / CELL); gz++) {
          const k = key(gx, gz)
          ;(bgrid.get(k) ?? bgrid.set(k, []).get(k)!).push(si)
        }
      }
    }
  }
}
console.log(`建物 ${bcount} 棟・辺 ${bx0.length} 本 (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`)

// ---- 一般道の区間（格子に入れる。高架・トンネルの道路は除く） ----
const ground = (e: Edge) => e.kind !== 'motorway' && !e.tunnel && !e.bridge && e.pointCount >= 2
const rgrid = new Map<number, number[]>()
for (const e of net.edges) {
  if (!ground(e)) continue
  const pad = e.width / 2 + sidewalkWidth(e)
  for (let i = 0; i < e.pointCount - 1; i++) {
    for (let gx = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL); gx <= Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL); gx++) {
      for (let gz = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL); gz <= Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL); gz++) {
        const k = key(gx, gz)
        ;(rgrid.get(k) ?? rgrid.set(k, []).get(k)!).push(e.id, i)
      }
    }
  }
}

/** 線分 (ax,az)-(bx,bz) と、点 p から向き d の半直線の交わる距離（なければ Infinity） */
function raySeg(px: number, pz: number, dx: number, dz: number, ax: number, az: number, bx: number, bz: number): number {
  const ex = bx - ax, ez = bz - az
  const den = dx * ez - dz * ex
  if (Math.abs(den) < 1e-9) return Infinity
  const wx = ax - px, wz = az - pz
  const t = (wx * ez - wz * ex) / den
  const u = (wx * dz - wz * dx) / den
  if (t < 0 || u < 0 || u > 1) return Infinity
  return t
}

const segDist = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
  const vx = bx - ax, vz = bz - az
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0
  return Math.hypot(px - ax - vx * t, pz - az - vz * t)
}

/** 点 (px, pz) から向き (dx, dz) に、建物かほかの道路の歩道の外側に当たるまでの距離（MAX_GAP まで） */
function castRay(self: Edge, y: number, px: number, pz: number, dx: number, dz: number): number {
  let best = MAX_GAP + 1
  // 建物
  const cells = new Set<number>()
  for (let t = 0; t <= MAX_GAP + CELL; t += CELL / 2) {
    const x = px + dx * Math.min(t, MAX_GAP), z = pz + dz * Math.min(t, MAX_GAP)
    cells.add(key(Math.floor(x / CELL), Math.floor(z / CELL)))
  }
  for (const c of cells) {
    for (const si of bgrid.get(c) ?? []) {
      const t = raySeg(px, pz, dx, dz, bx0[si], bz0[si], bx1[si], bz1[si])
      if (t < best) best = t
    }
  }
  // ほかの一般道（歩道の外側まで）。0.5m おきに調べる
  const near: [Edge, number][] = []
  for (const c of cells) {
    const list = rgrid.get(c)
    if (!list) continue
    for (let k = 0; k < list.length; k += 2) {
      const o = net.edges[list[k]]
      if (o === self || o.from === self.from || o.from === self.to || o.to === self.from || o.to === self.to) continue
      const i = list[k + 1]
      if (Math.abs((o.ys[i] + o.ys[i + 1]) / 2 - y) > 3) continue
      near.push([o, i])
    }
  }
  if (near.length) {
    for (let t = 0.5; t < best; t += 0.5) {
      const x = px + dx * t, z = pz + dz * t
      let hit = false
      for (const [o, i] of near) {
        if (segDist(x, z, o.xs[i], o.zs[i], o.xs[i + 1], o.zs[i + 1]) < o.width / 2 + sidewalkWidth(o)) {
          hit = true
          break
        }
      }
      if (hit) {
        best = t
        break
      }
    }
  }
  return best
}

// ---- 測る ----
const out: Buffer[] = []
const head = Buffer.alloc(8)
head.write('SBK1', 0, 'latin1')
head.writeUInt32LE(net.edges.length, 4)
out.push(head)
let measured = 0, samples = 0, open = 0
const sumGap = [0, 0]
for (const e of net.edges) {
  const walk = sidewalkWidth(e)
  if (!ground(e) || walk <= 0 || e.length < 12) {
    out.push(Buffer.from([0, 0]))
    continue
  }
  measured++
  const n = Math.max(1, Math.min(65535, Math.round(e.length / STEP)))
  const hw = e.width / 2
  const raw = [new Float32Array(n), new Float32Array(n)]
  const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
  for (let k = 0; k < n; k++) {
    const s = ((k + 0.5) * e.length) / n
    net.sample(e, s, 0, smp)
    const rx = -smp.dz, rz = smp.dx
    for (const [si, side] of [[0, -1], [1, 1]] as const) {
      // 車道の端から外へ
      const px = smp.x + rx * hw * side, pz = smp.z + rz * hw * side
      raw[si][k] = castRay(e, smp.y, px, pz, rx * side, rz * side)
    }
  }
  const buf = Buffer.alloc(2 + n * 2)
  buf.writeUInt16LE(n, 0)
  for (let si = 0; si < 2; si++) {
    for (let k = 0; k < n; k++) {
      // 前後 2 か所ずつの中央値
      const win: number[] = []
      for (let j = Math.max(0, k - 2); j <= Math.min(n - 1, k + 2); j++) win.push(raw[si][j])
      win.sort((a, b) => a - b)
      const g = win[win.length >> 1]
      samples++
      if (g > MAX_GAP) {
        open++
        buf[2 + si * n + k] = OPEN
      } else {
        buf[2 + si * n + k] = Math.round(Math.max(0, g) * 10)
        sumGap[0] += g
        sumGap[1]++
      }
    }
  }
  out.push(buf)
}
const all = Buffer.concat(out)
writeFileSync(outPath, all)
console.log(
  `測った道路 ${measured} 本・${samples} か所（開けている ${((open / samples) * 100).toFixed(0)}%、すき間の平均 ${(sumGap[0] / sumGap[1]).toFixed(1)}m）` +
    ` → ${outPath}（${(all.byteLength / 1024).toFixed(0)} KB、${((Date.now() - t0) / 1000).toFixed(1)} 秒）`,
)
