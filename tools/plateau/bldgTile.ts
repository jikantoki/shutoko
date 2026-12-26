/**
 * 建物タイル（BLU1 = 足元と高さ、BLU3 = LOD2 の三角形）の読み書き。
 * 形式の定義は convert-bldg.ts の先頭。後処理（road-overlap.ts）が、触らない棟を
 * 1バイトも変えずに書き戻すために使う。
 *
 * 注意（P5、2026-12-26）: 航空写真の平均色 trailer（aerialTint.ts）は
 * decode では無視され、encodeFootprints / encodeMesh では落ちる。
 * 色付け（tools/plateau/aerial-tint.ts）はデータ生成の最後に実行すること。
 */
import { inside, type Mesh, type Poly } from './roadOverlap.ts'

export interface Footprint {
  poly: Poly
  height: number
  /** 用途・分類のまとめ値（buildingClass.ts）。そのまま書き戻す */
  field: number
}

export function decodeFootprints(b: Buffer): Footprint[] {
  if (b.toString('latin1', 0, 4) !== 'BLU1') throw new Error('BLU1 の建物タイルではありません')
  const out: Footprint[] = []
  let o = 8
  for (let k = b.readUInt32LE(4); k > 0; k--) {
    const n = b.readUInt16LE(o)
    const height = b.readUInt16LE(o + 2) / 10
    const field = b.readUInt16LE(o + 4)
    o += 6
    const poly: Poly = new Array(n * 2)
    for (let i = 0; i < n * 2; i++, o += 4) poly[i] = b.readFloatLE(o)
    out.push({ poly, height, field })
  }
  return out
}

export function encodeFootprints(list: Footprint[]): Buffer {
  const b = Buffer.alloc(8 + list.reduce((a, f) => a + 6 + f.poly.length * 4, 0))
  b.write('BLU1', 0, 'latin1')
  b.writeUInt32LE(list.length, 4)
  let o = 8
  for (const f of list) {
    b.writeUInt16LE(f.poly.length / 2, o)
    b.writeUInt16LE(Math.round(f.height * 10), o + 2)
    b.writeUInt16LE(f.field, o + 4)
    o += 6
    for (const v of f.poly) { b.writeFloatLE(v, o); o += 4 }
  }
  return b
}

export interface MeshTile {
  mesh: Mesh
  count: number
  originX: number
  originZ: number
  beacons: Buffer
  beaconCount: number
  /** 三角形 t が足元 p の棟のものか（全頂点が足元の中か縁から reach m 以内） */
  belongs(t: number, p: Poly, reach: number): boolean
}

const UNIT = 0.02

export function decodeMesh(b: Buffer): MeshTile {
  if (b.toString('latin1', 0, 4) !== 'BLU3') throw new Error('BLU3 の建物タイルではありません')
  const count = b.readUInt32LE(4)
  const originX = b.readFloatLE(8), originZ = b.readFloatLE(12)
  const vc = b.readUInt32LE(16), ic = b.readUInt32LE(20), beaconCount = b.readUInt32LE(24)
  const pos: number[] = new Array(vc * 3), seed: number[] = new Array(vc), idx: number[] = new Array(ic)
  let o = 28
  for (let i = 0; i < vc; i++, o += 6) {
    pos[i * 3] = b.readUInt16LE(o) * UNIT + originX
    pos[i * 3 + 1] = b.readUInt16LE(o + 2) * UNIT
    pos[i * 3 + 2] = b.readUInt16LE(o + 4) * UNIT + originZ
  }
  for (let i = 0; i < vc; i++, o += 2) seed[i] = b.readUInt16LE(o)
  if (o % 4) o += 4 - (o % 4)
  for (let i = 0; i < ic; i++, o += 4) idx[i] = b.readUInt32LE(o)
  const mesh: Mesh = { pos, seed, idx }
  const near = (x: number, z: number, p: Poly, reach: number): boolean => {
    if (inside(x, z, p)) return true
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const vx = p[i] - p[j], vz = p[i + 1] - p[j + 1]
      const t = Math.max(0, Math.min(1, ((x - p[j]) * vx + (z - p[j + 1]) * vz) / (vx * vx + vz * vz || 1)))
      if ((x - p[j] - vx * t) ** 2 + (z - p[j + 1] - vz * t) ** 2 < reach * reach) return true
    }
    return false
  }
  return {
    mesh, count, originX, originZ, beaconCount,
    beacons: Buffer.from(b.subarray(o, o + beaconCount * 12)),
    belongs: (t, p, reach) => [0, 1, 2].every((k) => near(pos[idx[t * 3 + k] * 3], pos[idx[t * 3 + k] * 3 + 2], p, reach)),
  }
}

/** 使われなくなった頂点は詰める。残る頂点の並び順は変えない */
export function encodeMesh(t: MeshTile): Buffer {
  const { pos, seed, idx } = t.mesh
  const vcAll = seed.length
  const map = new Int32Array(vcAll).fill(-1)
  for (const v of idx) map[v] = 0
  let vc = 0
  for (let i = 0; i < vcAll; i++) if (map[i] === 0) map[i] = vc++
  const pad = (4 - ((vc * 8) % 4)) % 4
  const b = Buffer.alloc(28 + vc * 8 + pad + idx.length * 4 + t.beacons.length)
  b.write('BLU3', 0, 'latin1')
  b.writeUInt32LE(t.count, 4)
  b.writeFloatLE(t.originX, 8)
  b.writeFloatLE(t.originZ, 12)
  b.writeUInt32LE(vc, 16)
  b.writeUInt32LE(idx.length, 20)
  b.writeUInt32LE(t.beaconCount, 24)
  const q = (v: number) => Math.max(0, Math.min(65535, Math.round(v / UNIT)))
  for (let i = 0; i < vcAll; i++) {
    const n = map[i]
    if (n < 0) continue
    const o = 28 + n * 6
    b.writeUInt16LE(q(pos[i * 3] - t.originX), o)
    b.writeUInt16LE(q(pos[i * 3 + 1]), o + 2)
    b.writeUInt16LE(q(pos[i * 3 + 2] - t.originZ), o + 4)
    b.writeUInt16LE(seed[i], 28 + vc * 6 + n * 2)
  }
  let o = 28 + vc * 8 + pad
  for (const v of idx) { b.writeUInt32LE(map[v], o); o += 4 }
  t.beacons.copy(b, o)
  return b
}
