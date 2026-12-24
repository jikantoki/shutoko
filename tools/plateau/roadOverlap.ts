/**
 * 建物の足元と車道の交差判定（R4 Opus8）。
 *
 * 道路は中心線の区間ごとに幅（Edge.width = 路肩込み）の帯とみなし、50m格子の
 * 空間索引で候補を絞ってから、帯と足元ポリゴンの重なりを調べる。平面で重なる
 * 所は必ず高さも見て、実際に車道を塞ぐ「貫通」と、高架下・トンネル上などの
 * 正常な重なりを分ける。
 *
 * 高さの基準: 道路の ys は標高込み（build-network.ts の --terrain）、建物の高さは
 * 地面からの値。必ず地形の標高を引いて「地面からの路面の高さ rel」にそろえる。
 *
 * ここには副作用のない関数だけを置く（読み書きと集計は road-overlap.ts）。
 * 検証は node tools/test-r4-opus8-road-overlap.ts
 */

/** 路面から上に必要な空間（m）。建築限界 4.5m（道路構造令 第12条） */
export const CLEARANCE = 4.5
/** 高架の床版・桁の厚み（m）。この下までなら高架下の建物として正常 */
export const DECK = 1.2
/**
 * 描画される天端の上乗せ（m）。描画側は建物を地形より 0.3m 沈め（buildingMaterial.ts）、
 * LOD1 では棟ごとに最大 0.6m 高くする（buildingGeometry.ts の jitter）ので、差し引き最大 +0.3m
 */
export const TOP_EXTRA = 0.3
/** 索引の升目（m） */
export const CELL = 50

/** 1区間が建物とどう重なっているか */
export type Relation =
  /** 車道の空間に建物がある（直す対象） */
  | 'hit'
  /** 高架の路面より下に収まっている */
  | 'under-deck'
  /** 天端が床版の厚みの中（路面には出ない） */
  | 'deck-touch'
  /** 路面が地面より建築限界以上低い（掘割・アンダーパス） */
  | 'below-ground'
  /** トンネル（建物の中を抜ける通路を含む） */
  | 'tunnel'

export function relationOf(tunnel: boolean, rel: number, height: number): Relation {
  if (tunnel) return 'tunnel'
  if (rel + CLEARANCE <= 0) return 'below-ground'
  const top = height + TOP_EXTRA
  if (top <= rel - DECK) return 'under-deck'
  if (top <= rel) return 'deck-touch'
  return 'hit'
}

/** 車道の区間の列（全域で約1,000万区間あるため型付き配列で持つ） */
export class RoadSegments {
  count = 0
  /** ax, ay, az, bx, by, bz, 半幅 */
  data: Float32Array
  edge: Int32Array
  /** 1 = トンネル、2 = 始点が行き止まり、4 = 終点が行き止まり */
  flags: Uint8Array
  private gx0 = 0
  private gz0 = 0
  private cols = 0
  private rows = 0
  private start = new Int32Array(1)
  private items = new Int32Array(0)
  private stamp = new Int32Array(0)
  private stampNo = 0

  constructor(capacity: number) {
    this.data = new Float32Array(capacity * 7)
    this.edge = new Int32Array(capacity)
    this.flags = new Uint8Array(capacity)
  }

  add(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    halfWidth: number, edge: number, flags = 0,
  ): void {
    const o = this.count * 7
    const d = this.data
    d[o] = ax; d[o + 1] = ay; d[o + 2] = az
    d[o + 3] = bx; d[o + 4] = by; d[o + 5] = bz
    d[o + 6] = halfWidth
    this.edge[this.count] = edge
    this.flags[this.count++] = flags
  }

  /** 全区間を足し終えてから1回呼ぶ */
  buildIndex(): void {
    const d = this.data
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let s = 0, o = 0; s < this.count; s++, o += 7) {
      const h = d[o + 6]
      x0 = Math.min(x0, d[o] - h, d[o + 3] - h); x1 = Math.max(x1, d[o] + h, d[o + 3] + h)
      z0 = Math.min(z0, d[o + 2] - h, d[o + 5] - h); z1 = Math.max(z1, d[o + 2] + h, d[o + 5] + h)
    }
    if (this.count === 0) x0 = x1 = z0 = z1 = 0
    this.gx0 = Math.floor(x0 / CELL)
    this.gz0 = Math.floor(z0 / CELL)
    this.cols = Math.floor(x1 / CELL) - this.gx0 + 1
    this.rows = Math.floor(z1 / CELL) - this.gz0 + 1
    const n = this.cols * this.rows
    const start = new Int32Array(n + 1)
    const visit = (f: (cell: number, s: number) => void) => {
      for (let s = 0, o = 0; s < this.count; s++, o += 7) {
        const h = d[o + 6]
        const cx0 = Math.floor((Math.min(d[o], d[o + 3]) - h) / CELL) - this.gx0
        const cx1 = Math.floor((Math.max(d[o], d[o + 3]) + h) / CELL) - this.gx0
        const cz0 = Math.floor((Math.min(d[o + 2], d[o + 5]) - h) / CELL) - this.gz0
        const cz1 = Math.floor((Math.max(d[o + 2], d[o + 5]) + h) / CELL) - this.gz0
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) f(cz * this.cols + cx, s)
      }
    }
    visit((c) => { start[c + 1]++ })
    for (let i = 0; i < n; i++) start[i + 1] += start[i]
    const items = new Int32Array(start[n])
    const at = start.slice(0, n)
    visit((c, s) => { items[at[c]++] = s })
    this.start = start
    this.items = items
    this.stamp = new Int32Array(this.count)
    this.stampNo = 0
  }

  /** 矩形にかかりうる区間（重複なし）を out へ入れて個数を返す */
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: number[]): number {
    out.length = 0
    const no = ++this.stampNo
    const cx0 = Math.max(0, Math.floor(minX / CELL) - this.gx0), cx1 = Math.min(this.cols - 1, Math.floor(maxX / CELL) - this.gx0)
    const cz0 = Math.max(0, Math.floor(minZ / CELL) - this.gz0), cz1 = Math.min(this.rows - 1, Math.floor(maxZ / CELL) - this.gz0)
    const d = this.data
    for (let cz = cz0; cz <= cz1; cz++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const c = cz * this.cols + cx
        for (let k = this.start[c]; k < this.start[c + 1]; k++) {
          const s = this.items[k]
          if (this.stamp[s] === no) continue
          this.stamp[s] = no
          const o = s * 7, h = d[o + 6]
          if (Math.min(d[o], d[o + 3]) - h > maxX || Math.max(d[o], d[o + 3]) + h < minX) continue
          if (Math.min(d[o + 2], d[o + 5]) - h > maxZ || Math.max(d[o + 2], d[o + 5]) + h < minZ) continue
          out.push(s)
        }
      }
    }
    return out.length
  }
}

/** 足元ポリゴン [x0, z0, x1, z1, ...]（m）。閉じる点は持たない */
export type Poly = number[]

export function inside(x: number, z: number, p: Poly): boolean {
  let c = false
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > z !== p[j + 1] > z && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c
  }
  return c
}

export function polyArea(p: Poly): number {
  let a = 0
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    a += (p[j] - p[0]) * (p[i + 1] - p[1]) - (p[i] - p[0]) * (p[j + 1] - p[1])
  }
  return Math.abs(a) / 2
}

function ptSeg2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2)) : 0
  const dx = px - ax - vx * t, dz = pz - az - vz * t
  return dx * dx + dz * dz
}

/** 線分と足元ポリゴンの最短距離（交わる・中にあるなら 0） */
export function segmentPolyDistance(ax: number, az: number, bx: number, bz: number, p: Poly): number {
  if (inside(ax, az, p)) return 0
  let best = Infinity
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const cx = p[j], cz = p[j + 1], dx = p[i], dz = p[i + 1]
    const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx)
    if (Math.abs(den) > 1e-9) {
      const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den
      const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0
    }
    best = Math.min(best, ptSeg2(dx, dz, ax, az, bx, bz), ptSeg2(ax, az, cx, cz, dx, dz), ptSeg2(bx, bz, cx, cz, dx, dz))
  }
  return Math.sqrt(best)
}

/** 点の並びの符号つき面積（切り取りで生じる縮退した辺があっても正しい） */
function signedArea(p: Poly): number {
  let a = 0
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    a += (p[j] - p[0]) * (p[i + 1] - p[1]) - (p[i] - p[0]) * (p[j + 1] - p[1])
  }
  return a / 2
}

/** (px, pz) を通り法線 (nx, nz) の線の、法線の側だけを残す（Sutherland–Hodgman） */
export function halfPlane(p: Poly, px: number, pz: number, nx: number, nz: number): Poly {
  const out: Poly = []
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const a = (p[j] - px) * nx + (p[j + 1] - pz) * nz
    const b = (p[i] - px) * nx + (p[i + 1] - pz) * nz
    if (a >= 0 !== b >= 0) {
      const t = a / (a - b)
      out.push(p[j] + (p[i] - p[j]) * t, p[j + 1] + (p[i + 1] - p[j + 1]) * t)
    }
    if (b >= 0) out.push(p[i], p[i + 1])
  }
  return out
}

/** 多角形と凸多角形（反時計回り）の共通部分。凹んだ多角形では縮退した辺でつながる */
export function intersectConvex(a: Poly, b: Poly): Poly {
  let p = a
  for (let i = 0, j = b.length - 2; i < b.length && p.length >= 6; j = i, i += 2) {
    p = halfPlane(p, b[j], b[j + 1], -(b[i + 1] - b[j + 1]), b[i] - b[j])
  }
  return p.length >= 6 ? p : []
}

/** 反時計回り（x→z の向きで正の面積）にそろえる */
export function ccw(p: Poly): Poly {
  if (signedArea(p) >= 0) return p
  const out: Poly = []
  for (let i = p.length - 2; i >= 0; i -= 2) out.push(p[i], p[i + 1])
  return out
}

/** 区間の帯（長方形）。grow だけ左右へ広げる。行き止まりでない端も延ばさない */
export function segmentQuad(segs: RoadSegments, s: number, grow = 0): Poly {
  const d = segs.data, o = s * 7
  const vx = d[o + 3] - d[o], vz = d[o + 5] - d[o + 2]
  const l = Math.hypot(vx, vz)
  if (l < 1e-3) return []
  const h = d[o + 6] + grow
  const nx = (-vz / l) * h, nz = (vx / l) * h
  return [d[o] - nx, d[o + 2] - nz, d[o + 3] - nx, d[o + 5] - nz, d[o + 3] + nx, d[o + 5] + nz, d[o] + nx, d[o + 2] + nz]
}

/** 折れ点・交差点の角を埋める外接16角形 */
function jointDisc(x: number, z: number, r: number): Poly {
  const out: Poly = []
  const q = r / Math.cos(Math.PI / 16)
  for (let k = 0; k < 16; k++) {
    const a = ((k + 0.5) * Math.PI) / 8
    out.push(x + Math.cos(a) * q, z + Math.sin(a) * q)
  }
  return out
}

export interface Hit {
  seg: number
  relation: Relation
  /** 車道の端からの食い込み（m）。中心線が足元に入れば半幅そのもの */
  depth: number
  /** 重なりの代表点での、地面からの路面の高さ（m） */
  rel: number
  x: number
  z: number
}

/**
 * 足元と車道の重なりを区間ごとに返す。depth が minDepth 以下のものは返さない。
 * 行き止まりの端は路面が平らに終わるので、先の丸い部分を重なりに数えない。
 */
export function findHits(
  p: Poly, height: number, segs: RoadSegments, ground: (x: number, z: number) => number,
  minDepth: number, scratch: number[] = [],
): Hit[] {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < p.length; i += 2) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i])
    z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1])
  }
  if (!segs.query(x0, z0, x1, z1, scratch)) return []
  const out: Hit[] = []
  const d = segs.data
  for (const s of scratch) {
    const o = s * 7
    const ax = d[o], az = d[o + 2], bx = d[o + 3], bz = d[o + 5]
    let depth = d[o + 6] - segmentPolyDistance(ax, az, bx, bz, p)
    if (depth <= minDepth) continue
    const quad = segmentQuad(segs, s)
    if (!quad.length) continue
    const ov = intersectConvex(p, quad)
    const area = ov.length ? signedArea(ov) : 0
    const flags = segs.flags[s]
    if (flags & 6) {
      if (Math.abs(area) < 0.02) continue
      let q = p
      const vx = bx - ax, vz = bz - az
      if (flags & 2) q = halfPlane(q, ax, az, vx, vz)
      if (flags & 4) q = halfPlane(q, bx, bz, -vx, -vz)
      depth = q.length >= 6 ? d[o + 6] - segmentPolyDistance(ax, az, bx, bz, q) : 0
      // 先端だけが数cmかかる重なりを「半幅ぶん」と数えないよう、奥行きとの小さい方を取る
      const l = Math.hypot(vx, vz)
      let fromA = 0, fromB = 0
      for (let i = 0; i < ov.length; i += 2) {
        const t = ((ov[i] - ax) * vx + (ov[i + 1] - az) * vz) / l
        fromA = Math.max(fromA, t)
        fromB = Math.max(fromB, l - t)
      }
      if (flags & 2) depth = Math.min(depth, fromA)
      if (flags & 4) depth = Math.min(depth, fromB)
      if (depth <= minDepth) continue
    }
    // 重なりの重心で高さを見る。角の丸みだけがかかる区間は近い方の端
    let x: number, z: number
    if (Math.abs(area) > 1e-3) {
      let cx = 0, cz = 0
      for (let i = 0, j = ov.length - 2; i < ov.length; j = i, i += 2) {
        const c = (ov[j] - ov[0]) * (ov[i + 1] - ov[1]) - (ov[i] - ov[0]) * (ov[j + 1] - ov[1])
        cx += (ov[j] + ov[i] - 2 * ov[0]) * c
        cz += (ov[j + 1] + ov[i + 1] - 2 * ov[1]) * c
      }
      x = ov[0] + cx / (6 * area)
      z = ov[1] + cz / (6 * area)
    } else {
      const da = segmentPolyDistance(ax, az, ax, az, p), db = segmentPolyDistance(bx, bz, bx, bz, p)
      x = da < db ? ax : bx
      z = da < db ? az : bz
    }
    const vx = bx - ax, vz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz)))
    const rel = d[o + 1] + (d[o + 4] - d[o + 1]) * t - ground(x, z)
    out.push({ seg: s, relation: relationOf((flags & 1) > 0, rel, height), depth, rel, x, z })
  }
  return out
}

// ---- 足元から車道を切り取る ----

/** ごく近い点・一直線上の点・幅のない「とげ」（元データや切り口にできる往復の辺）を除く（誤差 tol まで） */
export function tidy(p: Poly, tol = 0.02): Poly {
  let q = p
  for (let again = true; again && q.length > 6; ) {
    again = false
    const n = q.length / 2
    for (let i = 0; i < n; i++) {
      const a = ((i + n - 1) % n) * 2, b = i * 2, c = ((i + 1) % n) * 2
      const ux = q[c] - q[a], uz = q[c + 1] - q[a + 1]
      const l = Math.hypot(ux, uz)
      const off = l < 1e-6 ? 0 : Math.abs(ux * (q[b + 1] - q[a + 1]) - uz * (q[b] - q[a])) / l
      const px = q[b] - q[a], pz = q[b + 1] - q[a + 1], rx = q[c] - q[b], rz = q[c + 1] - q[b + 1]
      const spike = px * rx + pz * rz < 0 && Math.abs(px * rz - pz * rx) < tol * Math.max(Math.hypot(px, pz), Math.hypot(rx, rz))
      if (spike || off < tol || Math.hypot(q[b] - q[a], q[b + 1] - q[a + 1]) < tol) {
        q = q.filter((_, k) => k !== b && k !== b + 1)
        again = true
        break
      }
    }
  }
  return q
}

/**
 * 単純多角形 a（反時計回り）から凸多角形 b（反時計回り）を引く。
 * 交点で a を「b の外の鎖」に分け、鎖の終わりから b の縁を時計回りにたどって
 * 次の鎖へつなぐ。b が a の中に浮くと穴になるので、a を2つに割ってから引く
 * （建物タイルの形式は穴を持てない）。面積が合わなければ null。
 */
function subtractOnce(a: Poly, b: Poly, depth: number): Poly[] | null {
  const m = b.length / 2
  interface Chain { pts: Poly; from: number; to: number }
  const chains: Chain[] = []
  // 辺ごとに b の中に入る範囲 [t0, t1] を求める（Cyrus–Beck）
  let cur: Chain | null = null
  let head: Chain | null = null
  let crossed = false
  const n = a.length / 2
  const startInside = inside(a[0], a[1], b)
  if (!startInside) cur = head = { pts: [a[0], a[1]], from: -1, to: -1 }
  for (let i = 0; i < n; i++) {
    const px = a[i * 2], pz = a[i * 2 + 1]
    const qx = a[((i + 1) % n) * 2], qz = a[((i + 1) % n) * 2 + 1]
    let t0 = 0, t1 = 1, e0 = -1, e1 = -1
    let out = false
    for (let k = 0; k < m && !out; k++) {
      const x = b[k * 2], z = b[k * 2 + 1]
      const ex = b[((k + 1) % m) * 2] - x, ez = b[((k + 1) % m) * 2 + 1] - z
      const sp = ex * (pz - z) - ez * (px - x)
      const sq = ex * (qz - z) - ez * (qx - x)
      if (sp < 0 && sq < 0) out = true
      else if (sp < 0 || sq < 0) {
        const t = sp / (sp - sq)
        if (sp < 0) { if (t > t0) { t0 = t; e0 = k } }
        else if (t < t1) { t1 = t; e1 = k }
      }
    }
    if (out || t0 >= t1) {
      if (!cur) return null
      cur.pts.push(qx, qz)
      continue
    }
    const pos = (e: number, x: number, z: number) => {
      const ex = b[((e + 1) % m) * 2] - b[e * 2], ez = b[((e + 1) % m) * 2 + 1] - b[e * 2 + 1]
      return e + Math.max(0, Math.min(0.999999, ((x - b[e * 2]) * ex + (z - b[e * 2 + 1]) * ez) / (ex * ex + ez * ez)))
    }
    if (e0 >= 0) {
      if (!cur) return null
      const x = px + (qx - px) * t0, z = pz + (qz - pz) * t0
      cur.pts.push(x, z)
      cur.to = pos(e0, x, z)
      chains.push(cur)
      cur = null
      crossed = true
    } else if (cur) return null
    if (e1 >= 0) {
      const x = px + (qx - px) * t1, z = pz + (qz - pz) * t1
      cur = { pts: [x, z], from: pos(e1, x, z), to: -1 }
      cur.pts.push(qx, qz)
      crossed = true
    }
  }
  if (!crossed) {
    if (startInside) return []
    let cx = 0, cz = 0
    for (let k = 0; k < m; k++) { cx += b[k * 2] / m; cz += b[k * 2 + 1] / m }
    if (!inside(cx, cz, a)) return [a]
    if (depth > 0) return null
    // 穴になる: b の中心を通る線で a を割り、それぞれから引く
    const L = 5000
    const dx = 0.8, dz = 0.6
    const side = (s: number): Poly => ccw([
      cx - dx * L, cz - dz * L, cx + dx * L, cz + dz * L,
      cx + dx * L - dz * L * s, cz + dz * L + dx * L * s, cx - dx * L - dz * L * s, cz - dz * L + dx * L * s,
    ])
    const parts: Poly[] = []
    for (const s of [1, -1]) {
      const half = subtractOnce(a, side(s), 1)
      if (!half) return null
      for (const h of half) {
        const r = subtractOnce(h, b, 1)
        if (!r) return null
        parts.push(...r)
      }
    }
    return parts
  }
  if (cur) {
    // 始点から始まった鎖と、最後に始点へ戻ってきた鎖は1本につながる
    if (!head || head.from >= 0) return null
    cur.pts.length -= 2
    head.pts = cur.pts.concat(head.pts)
    head.from = cur.from
  }
  if (chains.some((c) => c.from < 0 || c.to < 0)) return null
  const used = new Set<Chain>()
  const parts: Poly[] = []
  for (const first of chains) {
    if (used.has(first)) continue
    const p: Poly = []
    let c = first
    for (;;) {
      if (used.has(c)) return null
      used.add(c)
      for (const v of c.pts) p.push(v)
      // b の縁を時計回りに進んで、最初に出会う鎖の始まり
      let next: Chain | null = null
      let best = Infinity
      for (const q of chains) {
        let g = c.to - q.from
        if (g <= 0) g += m
        if (g < best) { best = g; next = q }
      }
      if (!next) return null
      for (let k = Math.floor(c.to), left = best - (c.to - Math.floor(c.to)); left >= 0; k--, left--) {
        const v = ((k % m) + m) % m
        p.push(b[v * 2], b[v * 2 + 1])
      }
      if (next === first) break
      c = next
    }
    if (p.length >= 6) parts.push(p)
  }
  return parts
}

/** 足元から凸多角形を引く。頂点と縁がぴったり重なる場合は b をごくわずかにずらして解く */
export function subtractConvex(a: Poly, b: Poly): Poly[] | null {
  const A = ccw(a), B = ccw(b)
  const inter = intersectConvex(A, B)
  const cut = inter.length ? signedArea(inter) : 0
  if (Math.abs(cut) < 1e-4) return [a]
  const want = signedArea(A) - cut
  const tol = Math.max(0.05, want * 1e-3)
  for (let k = 0; k < 6; k++) {
    // ずらし量は最大でも 1cm（k ごとに向きを変える）
    const e = k === 0 ? 0 : 0.0017 * k
    const q = k === 0 ? B : B.map((v, i) => v + e * (i % 2 ? Math.sin(k * 2.1) : Math.cos(k * 2.1)))
    const r = subtractOnce(A, q, 0)
    if (!r) continue
    let sum = 0
    let bad = false
    for (const p of r) {
      const s = signedArea(p)
      if (s < -1e-3) bad = true
      sum += s
    }
    if (!bad && Math.abs(sum - want) <= tol) return r
  }
  return null
}

/** 切る対象にする食い込み（m）。描画側の縮め（棟ごとに 3〜33cm）とデータの丸めより大きい所から */
export const THRESHOLD = 0.25
/** 切り口を車道の端から離す距離（m） */
export const MARGIN = 0.1
/** 高架とみなす路面の高さ（m）。床版の下に建築限界ぶんの空間が残る高さ */
export const ELEVATED = CLEARANCE + DECK
/** 高架下の建物として高さを直すのは、天端が路面よりこれ以上は高くない棟だけ（m） */
const MAX_LOWER = 15
/** これより小さい切れ端は建物として残さない */
const MIN_AREA = 2
const MIN_THICK = 0.4
/**
 * またぐ棟を切ると、中央分離帯や交差点の角に、元の建物には無い塔のような切れ端が
 * 立つ。いちばん大きい部分以外で、次のどちらかに当たるものは残さない
 *   - 輪郭の半分以上が切り口（＝車道に囲まれた島）で、300m² 未満
 *   - 60m² 未満で、高さが幅の3倍を超える
 */
const ISLAND_CUT = 0.5
const ISLAND_AREA = 300
const PENCIL_AREA = 60
const PENCIL_RATIO = 3

export type Action = 'clip' | 'lower' | 'remove' | 'fail'
export interface Fixed {
  action: Action
  /** 直した後の足元（splitで複数になることがある） */
  parts: { poly: Poly; height: number }[]
  /** LOD2 の三角形から同じ範囲を切るための凸多角形 */
  cuts: Poly[]
  /** 捨てた切れ端 */
  debris: Poly[]
}

function thickness(p: Poly): number {
  let per = 0
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) per += Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1])
  return per > 0 ? (2 * polyArea(p)) / per : 0
}

/** 輪郭のうち、元の輪郭に乗っていない（切り口の）長さの割合 */
function cutRatio(p: Poly, src: Poly): number {
  let all = 0, cut = 0
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const l = Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1])
    const x = (p[i] + p[j]) / 2, z = (p[i + 1] + p[j + 1]) / 2
    let m = Infinity
    for (let k = 0, q = src.length - 2; k < src.length; q = k, k += 2) m = Math.min(m, ptSeg2(x, z, src[q], src[q + 1], src[k], src[k + 1]))
    all += l
    if (m > 0.01) cut += l
  }
  return all > 0 ? cut / all : 0
}

/** 車道の帯（区間の並び）を足元から引く。直せなければ null */
export function cutRoads(
  src: Poly, list: number[], segs: RoadSegments, grow: number, cuts?: Poly[],
): Poly[] | null {
  let parts: Poly[] = [src]
  const apply = (b: Poly): boolean => {
    const next: Poly[] = []
    let hit = false
    for (const p of parts) {
      const r = subtractConvex(p, b)
      if (!r) return false
      if (r.length === 1 && r[0] === p) { next.push(p); continue }
      hit = true
      // 続いた帯の継ぎ目には幅のない往復の辺ができる。次の引き算が解けなくなる前に除く
      for (const q of r) if (polyArea(q) > 0.01) next.push(tidy(q, 1e-3))
    }
    parts = next
    if (hit) cuts?.push(b)
    return true
  }
  for (const s of list) {
    const q = segmentQuad(segs, s, grow)
    if (q.length && !apply(q)) return null
  }
  // 折れ点・交差点の外側に残る分。まっすぐな所では切り口を増やさない
  const d = segs.data
  for (const s of list) {
    const o = s * 7
    for (const [x, z, dead] of [[d[o], d[o + 2], 2], [d[o + 3], d[o + 5], 4]] as const) {
      if (segs.flags[s] & dead) continue
      if (!parts.some((p) => d[o + 6] + grow - segmentPolyDistance(x, z, x, z, p) > 0.05)) continue
      if (!apply(jointDisc(x, z, d[o + 6] + grow))) return null
    }
  }
  return parts
}

/**
 * 1棟を直す。
 * - 高架の下に大半が入り、天端が路面より少し高いだけの棟 … 高さを床版の下までに下げる
 * - それ以外 … 車道の帯を足元から切り取る（またぐ棟は分かれる）
 * - 残る切れ端が建物の大きさに満たない棟 … 描かない
 * free は、立体の形（LOD2）では道路の上が空いていると分かっている区間（freeSegments）
 */
export function fixBuilding(
  src: Poly, height: number, segs: RoadSegments, ground: (x: number, z: number) => number,
  free?: Set<number>,
): Fixed | null {
  let poly = tidy(src, 1e-3)
  let h = height
  const blocking = (v: Hit) => v.relation === 'hit' && !free?.has(v.seg)
  let hits = findHits(poly, h, segs, ground, 0.02).filter(blocking)
  if (!hits.some((v) => v.depth > THRESHOLD)) return null
  let lowered = false
  const high = hits.filter((v) => v.rel >= ELEVATED)
  if (high.length) {
    const rest = cutRoads(poly, high.map((v) => v.seg), segs, 0)
    const covered = rest ? 1 - rest.reduce((a, p) => a + polyArea(p), 0) / polyArea(poly) : 0
    const deck = Math.min(...high.map((v) => v.rel))
    if (covered >= 0.5 && h <= deck + MAX_LOWER) {
      h = Math.floor((deck - DECK - TOP_EXTRA) * 10) / 10
      lowered = true
      hits = findHits(poly, h, segs, ground, 0.02).filter(blocking)
      if (!hits.some((v) => v.depth > THRESHOLD)) {
        return { action: 'lower', parts: [{ poly: src, height: h }], cuts: [], debris: [] }
      }
    }
  }
  const cuts: Poly[] = []
  const list = hits.map((v) => v.seg)
  let raw = cutRoads(poly, list, segs, MARGIN, cuts)
  // 縁がぴったり重なるなどで解けないときは、順番と広げ幅を少し変えてもう一度
  for (let k = 1; !raw && k <= 4; k++) {
    cuts.length = 0
    raw = cutRoads(tidy(poly, 0.02), k % 2 ? [...list].reverse() : list, segs, MARGIN + 0.013 * k, cuts)
  }
  if (!raw) return { action: 'fail', parts: [{ poly: src, height }], cuts: [], debris: [] }
  const debris: Poly[] = []
  let parts: Fixed['parts'] = []
  for (const r of raw) {
    const q = tidy(r)
    if (q.length < 6 || polyArea(q) < MIN_AREA || thickness(q) < MIN_THICK) debris.push(r)
    else parts.push({ poly: q, height: h })
  }
  if (parts.length > 1) {
    const largest = Math.max(...parts.map((v) => polyArea(v.poly)))
    parts = parts.filter(({ poly: q }) => {
      const area = polyArea(q)
      if (area === largest) return true
      const island = area < ISLAND_AREA && cutRatio(q, src) >= ISLAND_CUT
      const pencil = area < PENCIL_AREA && h > PENCIL_RATIO * 2 * thickness(q)
      if (island || pencil) debris.push(q)
      return !island && !pencil
    })
  }
  return { action: parts.length ? (lowered ? 'lower' : 'clip') : 'remove', parts, cuts, debris }
}

/** 食い込んでいる区間と、その端の丸みを凸多角形の列にする（LOD2 の張り出しを切る用） */
export function roadShapes(hits: Hit[], segs: RoadSegments): Poly[] {
  const out: Poly[] = []
  const d = segs.data
  for (const h of hits) {
    const q = segmentQuad(segs, h.seg, MARGIN)
    if (q.length) out.push(q)
    const o = h.seg * 7
    if (!(segs.flags[h.seg] & 2)) out.push(jointDisc(d[o], d[o + 2], d[o + 6] + MARGIN))
    if (!(segs.flags[h.seg] & 4)) out.push(jointDisc(d[o + 3], d[o + 5], d[o + 6] + MARGIN))
  }
  return out
}

/** 足元と高さから箱（壁と平らな屋根）を作って mesh に足す。戻り値は三角形の列 */
export function boxMesh(mesh: Mesh, raw: Poly, height: number, seedValue: number, triangulate: (p: Poly) => number[]): number[] {
  const p = ccw(raw)
  const { pos, seed } = mesh
  const out: number[] = []
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const v = seed.length
    pos.push(p[j], 0, p[j + 1], p[i], 0, p[i + 1], p[i], height, p[i + 1], p[j], height, p[j + 1])
    seed.push(seedValue, seedValue, seedValue, seedValue)
    out.push(v, v + 2, v + 1, v, v + 3, v + 2)
  }
  const first = seed.length
  for (let i = 0; i < p.length; i += 2) { pos.push(p[i], height, p[i + 1]); seed.push(seedValue) }
  const f = triangulate(p)
  for (let k = 0; k + 2 < f.length; k += 3) {
    const [a, b, c] = [f[k] * 2, f[k + 1] * 2, f[k + 2] * 2]
    const cross = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])
    if (cross < 0) out.push(first + f[k], first + f[k + 1], first + f[k + 2])
    else out.push(first + f[k], first + f[k + 2], first + f[k + 1])
  }
  return out
}

// ---- LOD2（三角形）から同じ範囲を切り取る ----

/** LOD2 タイルの形状。位置は m（x, y, z の並び） */
export interface Mesh {
  pos: number[]
  seed: number[]
  idx: number[]
}

/** 切り口の壁を分ける間隔（m）。屋根の高さの変化に沿わせる */
const WALL_STEP = 2

/**
 * 足元では重なっていても、LOD2 では道路の上が空いている区間を返す。
 *
 * 道路の上の駅（ゆりかもめなど）・連絡通路・ピロティは、足元（LOD1）では地面から
 * 立つ箱だが、LOD2 には床の面がある。区間と足元の重なりの中の点から真上を見て、
 * 建築限界より高い面だけがあり、次のどちらかなら、そこは建物の外（下をくぐれる）。
 *   - 最初に当たる面が下向き（床の裏）
 *   - 重なる面の数が偶数（床と屋根の組。床が上向きに入っているデータがあるため）
 * 面が1枚だけなら屋根の裏＝建物の中で、塞いでいる。
 * 塞いでいる点が FREE_RATIO 以下で、しかも運転席の高さで車道を横切る壁が半幅より
 * 深く入っていない区間だけを「空いている」とする（面の欠けたデータで、地面から
 * 立つ棟を空中と間違えないための歯止め）。
 */
const FREE_RATIO = 0.1
/** 同じ高さとみなす面の差（m） */
const SAME_LEVEL = 0.5
export function freeSegments(mesh: Mesh, tris: number[], p: Poly, hits: Hit[], segs: RoadSegments): Set<number> {
  const { pos, idx } = mesh
  const flat: number[] = []
  const walls: number[] = []
  for (const t of tris) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3
    walls.push(a, b, c)
    const ny = (pos[b + 2] - pos[a + 2]) * (pos[c] - pos[a]) - (pos[b] - pos[a]) * (pos[c + 2] - pos[a + 2])
    if (Math.abs(ny) > 1e-3) flat.push(a, b, c, ny)
  }
  const out = new Set<number>()
  /** 帯の中に調べる点が取れない（角がかかるだけの）区間 */
  const unknown: number[] = []
  let solid = false
  for (const h of hits) {
    if (h.relation !== 'hit') continue
    const q = segmentQuad(segs, h.seg)
    if (!q.length) { unknown.push(h.seg); continue }
    // 帯の中を約1m間隔で調べる（最低でも横5点×縦3点）
    const ux = q[2] - q[0], uz = q[3] - q[1], vx = q[6] - q[0], vz = q[7] - q[1]
    const nu = Math.max(3, Math.min(200, Math.ceil(Math.hypot(ux, uz)))), nv = Math.max(5, Math.ceil(Math.hypot(vx, vz)))
    let all = 0, blocked = 0
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const s = (i + 0.5) / nu, t = (j + 0.5) / nv
      const x = q[0] + ux * s + vx * t, z = q[1] + uz * s + vz * t
      if (!inside(x, z, p)) continue
      all++
      const level: number[] = []
      let y = Infinity, up = false
      for (let k = 0; k < flat.length; k += 4) {
        const a = flat[k], b = flat[k + 1], c = flat[k + 2]
        const d = (pos[b + 2] - pos[c + 2]) * (pos[a] - pos[c]) + (pos[c] - pos[b]) * (pos[a + 2] - pos[c + 2])
        const u = ((pos[b + 2] - pos[c + 2]) * (x - pos[c]) + (pos[c] - pos[b]) * (z - pos[c + 2])) / d
        const v = ((pos[c + 2] - pos[a + 2]) * (x - pos[c]) + (pos[a] - pos[c]) * (z - pos[c + 2])) / d
        if (u < 0 || v < 0 || u + v > 1) continue
        const g = u * pos[a + 1] + v * pos[b + 1] + (1 - u - v) * pos[c + 1]
        if (g <= h.rel + 1) continue
        if (level.every((v) => Math.abs(v - g) > SAME_LEVEL)) level.push(g)
        if (g < y) { y = g; up = flat[k + 3] > 0 }
      }
      if (y < Infinity && (y < h.rel + CLEARANCE || (up && level.length % 2 === 1))) blocked++
    }
    const o = h.seg * 7, d = segs.data
    // 運転席の高さ（路面 +1〜2m）を横切る壁が、中心線の近くまで入っているか
    let crossed = false
    for (let k = 0; k < walls.length && !crossed; k += 3) {
      const [a, b, c] = [walls[k], walls[k + 1], walls[k + 2]]
      if (Math.min(pos[a + 1], pos[b + 1], pos[c + 1]) > h.rel + 1 || Math.max(pos[a + 1], pos[b + 1], pos[c + 1]) < h.rel + 2) continue
      const r = d[o + 6] / 2
      if (Math.max(pos[a], pos[b], pos[c]) < Math.min(d[o], d[o + 3]) - r || Math.min(pos[a], pos[b], pos[c]) > Math.max(d[o], d[o + 3]) + r) continue
      crossed = segmentPolyDistance(d[o], d[o + 2], d[o + 3], d[o + 5], [pos[a], pos[a + 2], pos[b], pos[b + 2], pos[c], pos[c + 2]]) < r
    }
    if (!all) unknown.push(h.seg)
    else if (blocked <= all * FREE_RATIO && !crossed) out.add(h.seg)
    else solid = true
  }
  // 調べられる区間が全部空いているなら、角だけの区間も空いているとみなす
  if (out.size && !solid) for (const s of unknown) out.add(s)
  return out
}

/**
 * LOD2 の三角形から cuts（凸多角形の柱）を切り取り、切り口に壁を立てる。
 *
 * mesh.idx のうち三角形番号 tris だけを対象にする（呼び出し側で棟ごとに絞る）。
 * 元の頂点・触らない三角形はそのまま残し、切れた三角形だけを切り口の頂点を
 * 足して作り直す。切った三角形どうしは切り口の頂点を共有する（外壁の色を
 * 決める seed2 が「頂点でつながった塊」から作られるため、1枚の壁の中で
 * 色が変わらないように）。戻り値は残す三角形番号でなく、新しい三角形の列。
 */
export function cutMesh(
  mesh: Mesh, tris: number[], cuts: Poly[], src: Poly, parts: Poly[], height: number, debris: Poly[] = [],
): number[] {
  const { pos, seed } = mesh
  const cache = new Map<string, number>()
  // 切り口の点を、辺の両端の頂点と位置から共有する
  const lerp = (a: number, b: number, t: number): number => {
    if (a > b) { const c = a; a = b; b = c; t = 1 - t }
    const x = pos[a * 3] + (pos[b * 3] - pos[a * 3]) * t
    const y = pos[a * 3 + 1] + (pos[b * 3 + 1] - pos[a * 3 + 1]) * t
    const z = pos[a * 3 + 2] + (pos[b * 3 + 2] - pos[a * 3 + 2]) * t
    const k = `${a}_${b}_${Math.round(x * 50)}_${Math.round(y * 50)}_${Math.round(z * 50)}`
    let v = cache.get(k)
    if (v === undefined) {
      v = seed.length
      pos.push(x, y, z)
      seed.push(seed[a])
      cache.set(k, v)
    }
    return v
  }
  const shapes = cuts.map((c) => {
    const b = ccw(c)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let i = 0; i < b.length; i += 2) {
      x0 = Math.min(x0, b[i]); x1 = Math.max(x1, b[i]); z0 = Math.min(z0, b[i + 1]); z1 = Math.max(z1, b[i + 1])
    }
    return { b, x0, x1, z0, z1 }
  })
  const out: number[] = []
  /** 屋根の高さを調べる用（切る前の、立っていない三角形） */
  const roofs: number[] = []
  let wallSeed = -1
  for (const t of tris) {
    const a = mesh.idx[t * 3], b = mesh.idx[t * 3 + 1], c = mesh.idx[t * 3 + 2]
    if (wallSeed < 0) wallSeed = seed[a]
    const flat = (pos[b * 3] - pos[a * 3]) * (pos[c * 3 + 2] - pos[a * 3 + 2]) - (pos[b * 3 + 2] - pos[a * 3 + 2]) * (pos[c * 3] - pos[a * 3])
    if (Math.abs(flat) > 0.02) roofs.push(a, b, c)
    let faces: number[][] = [[a, b, c]]
    for (const s of shapes) {
      const next: number[][] = []
      for (const f of faces) {
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
        for (const v of f) {
          x0 = Math.min(x0, pos[v * 3]); x1 = Math.max(x1, pos[v * 3])
          z0 = Math.min(z0, pos[v * 3 + 2]); z1 = Math.max(z1, pos[v * 3 + 2])
        }
        if (x1 <= s.x0 || x0 >= s.x1 || z1 <= s.z0 || z0 >= s.z1) { next.push(f); continue }
        // 凸の柱の側面を順に当て、外へ出た分を残す。最後まで内側の分が切り落とし
        let rest = f
        const kept: number[][] = []
        for (let i = 0, j = s.b.length - 2; i < s.b.length && rest.length >= 3; j = i, i += 2) {
          const px = s.b[j], pz = s.b[j + 1]
          const ex = s.b[i] - px, ez = s.b[i + 1] - pz
          const l = Math.hypot(ex, ez) || 1
          const dist = rest.map((v) => (ex * (pos[v * 3 + 2] - pz) - ez * (pos[v * 3] - px)) / l)
          const inn: number[] = [], ex2: number[] = []
          for (let k = 0; k < rest.length; k++) {
            const m = (k + 1) % rest.length
            const dk = Math.abs(dist[k]) < 0.005 ? 0 : dist[k]
            const dm = Math.abs(dist[m]) < 0.005 ? 0 : dist[m]
            if (dk >= 0) inn.push(rest[k])
            if (dk <= 0) ex2.push(rest[k])
            if ((dk > 0 && dm < 0) || (dk < 0 && dm > 0)) {
              const v = lerp(rest[k], rest[m], dk / (dk - dm))
              inn.push(v)
              ex2.push(v)
            }
          }
          const onLine = dist.every((v) => Math.abs(v) < 0.005)
          if (ex2.length >= 3 && !onLine && dist.some((v) => v < -0.005)) kept.push(ex2)
          rest = onLine || dist.some((v) => v > 0.005) ? inn : []
        }
        // 切り落としが無かった（帯の外だった）面は、分けずに元のまま残す
        if (rest.length < 3) next.push(f)
        else next.push(...kept)
      }
      faces = next
    }
    for (const f of faces) {
      if (debris.length) {
        // 捨てた切れ端に属する面。面の重心がどの部分に一番近いかで決める
        let x = 0, z = 0
        for (const v of f) { x += pos[v * 3] / f.length; z += pos[v * 3 + 2] / f.length }
        const dist = (list: Poly[]) => list.reduce((m, p) => Math.min(m, segmentPolyDistance(x, z, x, z, p)), Infinity)
        if (dist(debris) < dist(parts)) continue
      }
      for (let k = 1; k + 1 < f.length; k++) if (f[0] !== f[k] && f[k] !== f[k + 1] && f[0] !== f[k + 1]) out.push(f[0], f[k], f[k + 1])
    }
  }

  // ---- 切り口の壁 ----
  const roofAt = (x: number, z: number): number => {
    let top = -1
    for (let i = 0; i < roofs.length; i += 3) {
      const a = roofs[i] * 3, b = roofs[i + 1] * 3, c = roofs[i + 2] * 3
      const d = (pos[b + 2] - pos[c + 2]) * (pos[a] - pos[c]) + (pos[c] - pos[b]) * (pos[a + 2] - pos[c + 2])
      const u = ((pos[b + 2] - pos[c + 2]) * (x - pos[c]) + (pos[c] - pos[b]) * (z - pos[c + 2])) / d
      const v = ((pos[c + 2] - pos[a + 2]) * (x - pos[c]) + (pos[a] - pos[c]) * (z - pos[c + 2])) / d
      if (u < -0.01 || v < -0.01 || u + v > 1.01) continue
      top = Math.max(top, u * pos[a + 1] + v * pos[b + 1] + (1 - u - v) * pos[c + 1])
    }
    return top
  }
  const onSource = (x: number, z: number) => {
    let m = Infinity
    for (let i = 0, j = src.length - 2; i < src.length; j = i, i += 2) m = Math.min(m, ptSeg2(x, z, src[j], src[j + 1], src[i], src[i + 1]))
    return m < 0.06 * 0.06
  }
  if (wallSeed >= 0) {
    for (const raw of parts) {
      const p = ccw(raw)
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const ax = p[j], az = p[j + 1], bx = p[i], bz = p[i + 1]
        const l = Math.hypot(bx - ax, bz - az)
        if (l < 0.05 || onSource((ax + bx) / 2, (az + bz) / 2)) continue
        const n = Math.max(1, Math.ceil(l / WALL_STEP))
        const base = seed.length
        let last = height
        for (let k = 0; k <= n; k++) {
          // 端は隣の壁の上に乗るので、少し内側で屋根の高さを見る
          const u = Math.max(0.02, Math.min(0.98, k / n))
          const top = roofAt(ax + (bx - ax) * u, az + (bz - az) * u)
          if (top > 0) last = top
          const x = ax + ((bx - ax) * k) / n, z = az + ((bz - az) * k) / n
          pos.push(x, 0, z, x, last, z)
          seed.push(wallSeed, wallSeed)
        }
        // 向きは LOD1 の壁（buildingGeometry.ts の ccw 側）と同じ
        for (let k = 0; k < n; k++) {
          const v = base + k * 2
          out.push(v, v + 3, v + 2, v, v + 1, v + 3)
        }
      }
    }
  }
  return out
}
