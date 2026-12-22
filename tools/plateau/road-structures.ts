/**
 * 高架道路・JCT の構造物そのものを PLATEAU が「建物」として拾った棟を探し、
 * 描画・当たり判定から外すための足元ポリゴンの表を作る。
 *
 *   node tools/plateau/road-structures.ts <network.bin> <建物タイルのフォルダ data/bldg>
 *     <出力 apps/client/src/game/world/roadStructuresData.ts>
 *
 * 背景（2026-12-23、銀座〜京橋〜宝町付近の指摘「建物が衝突している」）:
 * KK線・八重洲線まわりでは、高架の床版や分岐の構造物が建物として入っていて、
 * 路面の上に建物の箱が被って見えた。実測（銀座周辺）では、中心が首都高の
 * 車道の中にあり高さが路面付近の棟が、京橋JCT付近 (815,591) 高さ14.2m・
 * 銀座南 (33,1491) 高さ14.7m・八重洲 (236,487) 高さ13.2m などにあり、
 * 足元が車道へ最大4.8m（車道の半幅ぶん）食い込んでいた。
 * 料金所キャノピーの建物化は tollBoothsData.ts のゾーンで別に消しているが、
 * 料金所でない構造物にはその仕組みがなかった。
 *
 * 構造物とみなす条件（実データで隣の実在ビルを巻き込まないことを確かめた範囲）:
 *   - 建物の高さ 8〜24m（隣の高いビルは対象外。低い建物は高架下の実在の建物）
 *   - トンネルでない首都高の区間で、路面の高さ 6m 以上（高架・ランプ）
 *   - 建物の天端が路面の高さ −2m 以上（路面まで届いている）
 *   - 足元が車道（中心線から幅の半分）へ 2.5m 以上食い込んでいる
 * 条件を満たす棟の足元ポリゴンそのものを表に焼く。buildingGeometry は
 * LOD1 では中心がポリゴン内の棟を、LOD2 では重心がポリゴン内で天端が
 * 構造物の高さ＋2m 以下の三角形を描かず、BuildingCollider も同じ棟を除く。
 * ポリゴン単位なので、隣の実在ビルに穴を開ける範囲は足元の重なり分だけになる。
 *
 * 道路ネットワーク（特に高架の高さ）か建物タイルを作り直したら再実行すること。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RoadNetwork, type Edge } from '../../packages/shared/src/network.ts'
import { readNetworkFile } from '../network-file.ts'

const [netPath, bldgDir, outPath] = process.argv.slice(2)
if (!netPath || !bldgDir || !outPath) {
  console.error('使い方: node tools/plateau/road-structures.ts <network.bin> <data/bldg> <roadStructuresData.ts>')
  process.exit(1)
}

const CELL = 50
const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
const t0 = Date.now()
console.log(`道路構造物の建物化を探します: ${netPath} + ${bldgDir} → ${outPath}`)

// ---- 首都高（トンネル以外）の区間を格子に入れる ----
const net = new RoadNetwork(readNetworkFile(netPath))
interface Seg { e: Edge; i: number }
const grid = new Map<number, Seg[]>()
let segCount = 0
for (const e of net.edges) {
  if (e.kind !== 'motorway' || e.tunnel || e.pointCount < 2) continue
  for (let i = 0; i + 1 < e.pointCount; i++) {
    if (Math.max(e.ys[i], e.ys[i + 1]) < 6) continue
    segCount++
    const pad = 45
    const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL)
    const x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL)
    const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL)
    const z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL)
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const k = key(gx, gz)
        ;(grid.get(k) ?? grid.set(k, []).get(k)!).push({ e, i })
      }
    }
  }
}
console.log(`首都高の区間 ${segCount} 本 (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`)

// ---- 幾何 ----
function inPoly(px: number, pz: number, xs: number[], zs: number[]): boolean {
  let inside = false
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if ((zs[i] > pz) !== (zs[j] > pz) && px < ((xs[j] - xs[i]) * (pz - zs[i])) / (zs[j] - zs[i]) + xs[i]) {
      inside = !inside
    }
  }
  return inside
}
function ptSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0
  return Math.hypot(px - ax - vx * t, pz - az - vz * t)
}
/** 区間と足元ポリゴンの距離（交われば 0） */
function segPolyDist(ax: number, az: number, bx: number, bz: number, xs: number[], zs: number[]): number {
  if (inPoly(ax, az, xs, zs) || inPoly(bx, bz, xs, zs)) return 0
  let best = Infinity
  for (let i = 0; i < xs.length; i++) {
    const j = (i + 1) % xs.length
    best = Math.min(
      best,
      ptSeg(xs[i], zs[i], ax, az, bx, bz),
      ptSeg(ax, az, xs[i], zs[i], xs[j], zs[j]),
      ptSeg(bx, bz, xs[i], zs[i], xs[j], zs[j]),
    )
    const den = (bx - ax) * (zs[j] - zs[i]) - (bz - az) * (xs[j] - xs[i])
    if (Math.abs(den) > 1e-9) {
      const t = ((xs[i] - ax) * (zs[j] - zs[i]) - (zs[i] - az) * (xs[j] - xs[i])) / den
      const u = ((xs[i] - ax) * (bz - az) - (zs[i] - az) * (bx - ax)) / den
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0
    }
  }
  return best
}

// ---- 建物タイル（LOD1 の足元。LOD2 のある棟も _h 層に足元が入っている） ----
interface Found { xs: number[]; zs: number[]; h: number; cx: number; cz: number; pen: number; roadY: number; label: string }
const found: Found[] = []
let bcount = 0
for (const f of readdirSync(bldgDir)) {
  if (!f.endsWith('.bin')) continue
  const buf = readFileSync(join(bldgDir, f))
  const magic = buf.toString('latin1', 0, 4)
  if (buf.byteLength < 8 || (magic !== 'BLD1' && magic !== 'BLU1')) continue
  const headLen = magic === 'BLU1' ? 6 : 4
  const count = buf.readUInt32LE(4)
  let o = 8
  for (let b = 0; b < count; b++) {
    const n = buf.readUInt16LE(o)
    const h = buf.readUInt16LE(o + 2) / 10
    o += headLen
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i < n; i++) {
      xs.push(buf.readFloatLE(o))
      zs.push(buf.readFloatLE(o + 4))
      o += 8
    }
    bcount++
    if (h < 8 || h > 24) continue
    const cx = xs.reduce((a, c) => a + c, 0) / n
    const cz = zs.reduce((a, c) => a + c, 0) / n
    const segs = grid.get(key(Math.floor(cx / CELL), Math.floor(cz / CELL)))
    if (!segs) continue
    let best: { pen: number; roadY: number; e: Edge } | null = null
    const seen = new Set<string>()
    for (const { e, i } of segs) {
      const sk = `${e.id}:${i}`
      if (seen.has(sk)) continue
      seen.add(sk)
      const roadY = (e.ys[i] + e.ys[i + 1]) / 2
      if (roadY < 6 || h < roadY - 2) continue
      const pen = e.width / 2 - segPolyDist(e.xs[i], e.zs[i], e.xs[i + 1], e.zs[i + 1], xs, zs)
      if (!best || pen > best.pen) best = { pen, roadY, e }
    }
    if (best && best.pen >= 2.5) {
      found.push({
        xs, zs, h, cx, cz, pen: best.pen, roadY: best.roadY,
        label: `${best.e.name || '(無名)'}${best.e.ref ? ` ref=${best.e.ref}` : ''}${best.e.link ? ' link' : ''}`,
      })
    }
  }
}
found.sort((a, b) => a.cz - b.cz || a.cx - b.cx)
console.log(`建物 ${bcount} 棟中、道路構造物とみなす棟 ${found.length} 件 (${((Date.now() - t0) / 1000).toFixed(1)} 秒)`)
for (const s of found) {
  console.log(`  (${s.cx.toFixed(0)}, ${s.cz.toFixed(0)}) 高さ${s.h}m 路面${s.roadY.toFixed(1)}m 食い込み${s.pen.toFixed(1)}m ${s.label}`)
}

// ---- TS 出力 ----
const lines: string[] = [
  '/**',
  ' * 高架道路・JCT の構造物そのものを PLATEAU が「建物」として拾った棟の足元',
  ' * （tools/plateau/road-structures.ts が生成。手で編集しない）。',
  ' *',
  ' * 条件: 高さ8〜24m、天端がトンネルでない首都高の路面（高さ6m以上）の',
  ' * −2m 以上まで届き、足元が車道へ2.5m以上食い込む棟。buildingGeometry は',
  ' * LOD1 では中心と高さが一致する棟を、LOD2 では重心がポリゴン内で天端が',
  ' * h+2m 以下の三角形を描かず、BuildingCollider も同じ棟を当たり判定から除く。',
  ' * 料金所キャノピーは tollBoothsData.ts のゾーンでも消えるが、ここにも入る',
  ' * ことがある（どちらで消えても同じ）。',
  ' */',
  'export interface RoadStructure {',
  '  /** 足元の頂点の平均（LOD1・当たり判定で同じ棟を見分けるため） */',
  '  cx: number',
  '  cz: number',
  '  /** 足元ポリゴン [x0, z0, x1, z1, ...]（m） */',
  '  poly: number[]',
  '  /** 建物としての高さ（m）。LOD2 の三角形を消す天端の上限に使う */',
  '  h: number',
  '}',
  '',
  'export const ROAD_STRUCTURES: RoadStructure[] = [',
]
for (const s of found) {
  const poly = s.xs.map((x, i) => `${x.toFixed(1)}, ${s.zs[i].toFixed(1)}`).join(', ')
  lines.push(`  { cx: ${s.cx.toFixed(1)}, cz: ${s.cz.toFixed(1)}, h: ${s.h}, poly: [${poly}] }, // ${s.label}`)
}
lines.push(
  ']',
  '',
  '/** 100m 格子 → その升目にかかる構造物（三角形ごとの判定を軽くするため） */',
  'const GRID = new Map<number, RoadStructure[]>()',
  'for (const s of ROAD_STRUCTURES) {',
  '  const p = s.poly',
  '  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity',
  '  for (let i = 0; i < p.length; i += 2) {',
  '    if (p[i] < minX) minX = p[i]',
  '    if (p[i] > maxX) maxX = p[i]',
  '    if (p[i + 1] < minZ) minZ = p[i + 1]',
  '    if (p[i + 1] > maxZ) maxZ = p[i + 1]',
  '  }',
  '  for (let gx = Math.floor(minX / 100); gx <= Math.floor(maxX / 100); gx++) {',
  '    for (let gz = Math.floor(minZ / 100); gz <= Math.floor(maxZ / 100); gz++) {',
  '      const k = (gx + 32768) * 65536 + (gz + 32768)',
  '      const list = GRID.get(k)',
  '      if (list) list.push(s)',
  '      else GRID.set(k, [s])',
  '    }',
  '  }',
  '}',
  '',
  '/**',
  ' * 足元の頂点の平均 (cx, cz) と高さが構造物の棟と一致するか',
  ' * （LOD1 の建物ごと・当たり判定の足元ごとの除外用。凹んだ足元では',
  ' * 中心が自分のポリゴンの外に出ることがあるため、中心の一致で見分ける）',
  ' */',
  'export function isRoadStructureBuilding(cx: number, cz: number, h: number): boolean {',
  '  const list = GRID.get((Math.floor(cx / 100) + 32768) * 65536 + (Math.floor(cz / 100) + 32768))',
  '  if (!list) return false',
  '  for (const s of list) {',
  '    if (Math.abs(s.cx - cx) < 2 && Math.abs(s.cz - cz) < 2 && Math.abs(s.h - h) < 1) return true',
  '  }',
  '  return false',
  '}',
  '',
  '/** 点が道路構造物の足元ポリゴンの中か */',
  'export function insideRoadStructure(x: number, z: number): RoadStructure | null {',
  '  const list = GRID.get((Math.floor(x / 100) + 32768) * 65536 + (Math.floor(z / 100) + 32768))',
  '  if (!list) return null',
  '  for (const s of list) {',
  '    const p = s.poly',
  '    let inside = false',
  '    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {',
  '      if ((p[i + 1] > z) !== (p[j + 1] > z) && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) {',
  '        inside = !inside',
  '      }',
  '    }',
  '    if (inside) return s',
  '  }',
  '  return null',
  '}',
  '',
)
writeFileSync(outPath, lines.join('\n'))
console.log(`書き出しました: ${outPath} (${found.length} 件)`)
