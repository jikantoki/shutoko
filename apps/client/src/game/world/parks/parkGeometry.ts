/**
 * 公園ジオメトリの合体ビルダー。
 *
 * タイル内の地面・園路・ライン・フェンス支柱・ベンチ・ゴール等を
 * 頂点色つきの少数メッシュへ合体し、描画命令をタイルあたり数回に抑える。
 * 地面系は aKind 属性（0芝 1土 2舗装 3コート 4砂・砂利 5白線 6人工芝）で
 * シェーダーが質感を切り替える（parkMaterials.ts）。
 */
import * as THREE from 'three'

export type GroundKind = 0 | 1 | 2 | 3 | 4 | 5 | 6
export const GK = {
  grass: 0, dirt: 1, paved: 2, court: 3, sand: 4, line: 5, turf: 6,
} as const

export type HeightFn = (x: number, z: number) => number

export class MeshBuilder {
  positions: number[] = []
  normals: number[] = []
  colors: number[] = []
  kinds: number[] = []
  uvs: number[] = []
  indices: number[] = []

  get empty(): boolean { return this.indices.length === 0 }
  get triangles(): number { return this.indices.length / 3 }

  private vertex(
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    r: number, g: number, b: number, kind: number,
  ): number {
    this.positions.push(x, y, z)
    this.normals.push(nx, ny, nz)
    this.colors.push(r, g, b)
    this.kinds.push(kind)
    this.uvs.push(x, z)
    return this.positions.length / 3 - 1
  }

  /** 三角形（法線は面から計算） */
  tri(
    a: [number, number, number], b: [number, number, number], c: [number, number, number],
    col: [number, number, number], kind = 0,
  ): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    const i0 = this.vertex(a[0], a[1], a[2], nx, ny, nz, col[0], col[1], col[2], kind)
    const i1 = this.vertex(b[0], b[1], b[2], nx, ny, nz, col[0], col[1], col[2], kind)
    const i2 = this.vertex(c[0], c[1], c[2], nx, ny, nz, col[0], col[1], col[2], kind)
    this.indices.push(i0, i1, i2)
  }

  /** 四角形 a-b-c-d（反時計回り想定。両面マテリアルでは向き不問） */
  quad(
    a: [number, number, number], b: [number, number, number],
    c: [number, number, number], d: [number, number, number],
    col: [number, number, number], kind = 0,
  ): void {
    this.tri(a, b, c, col, kind)
    this.tri(a, c, d, col, kind)
  }

  /**
   * 地面ポリゴン（三角分割して地形に沿わせる）。
   * 大きな面は内部に格子点を足して地形の起伏と頂点色のむらを拾う。
   */
  groundPolygon(
    pts: Float64Array, holes: Float64Array[], height: HeightFn, yOff: number,
    col: [number, number, number], kind: number,
    tintAt?: (x: number, z: number) => number,
  ): void {
    const contour: THREE.Vector2[] = []
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const v = new THREE.Vector2(pts[i], pts[i + 1])
      if (contour.length === 0 || !contour[contour.length - 1].equals(v)) contour.push(v)
    }
    if (contour.length < 3) return
    const holeVecs = holes.map((h) => {
      const arr: THREE.Vector2[] = []
      for (let i = 0; i + 1 < h.length; i += 2) arr.push(new THREE.Vector2(h[i], h[i + 1]))
      return arr
    }).filter((h) => h.length >= 3)
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    let faces: number[][]
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, holeVecs)
    } catch {
      return
    }
    const all = [...contour, ...holeVecs.flat()]
    const base = this.positions.length / 3
    for (const v of all) {
      const t = tintAt ? tintAt(v.x, v.y) : 1
      this.vertex(v.x, height(v.x, v.y) + yOff, v.y, 0, 1, 0,
        col[0] * t, col[1] * t, col[2] * t, kind)
    }
    for (const face of faces) {
      const [a, b, c] = face.map((i) => all[i])
      if (!a || !b || !c) continue
      const crossY = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) this.indices.push(base + face[0], base + face[1], base + face[2])
      else this.indices.push(base + face[0], base + face[2], base + face[1])
    }
  }

  /** 地面の帯（園路・ライン・縁石）。中心線に沿って左右へ広げる */
  ribbon(
    pts: [number, number][], width: number, height: HeightFn, yOff: number,
    col: [number, number, number], kind: number, closed = false,
  ): void {
    const n = pts.length
    if (n < 2) return
    const half = width / 2
    const left: [number, number, number][] = []
    const right: [number, number, number][] = []
    for (let i = 0; i < n; i++) {
      const prev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]
      const next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
      let dx = next[0] - prev[0], dz = next[1] - prev[1]
      const len = Math.hypot(dx, dz) || 1
      dx /= len; dz /= len
      const [x, z] = pts[i]
      const lx = x - dz * half, lz = z + dx * half
      const rx = x + dz * half, rz = z - dx * half
      left.push([lx, height(lx, lz) + yOff, lz])
      right.push([rx, height(rx, rz) + yOff, rz])
    }
    const segs = closed ? n : n - 1
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n
      this.quad(left[i], right[i], right[j], left[j], col, kind)
    }
  }

  /** 円盤（マウンド・ホーム周り・光だまり等） */
  disc(
    cx: number, cz: number, r: number, height: HeightFn, yOff: number,
    col: [number, number, number], kind: number, seg = 24, squash = 1, yaw = 0,
  ): void {
    const cy = height(cx, cz) + yOff
    const center = this.vertex(cx, cy, cz, 0, 1, 0, col[0], col[1], col[2], kind)
    const ring: number[] = []
    for (let i = 0; i <= seg; i++) {
      const th = (i / seg) * Math.PI * 2
      const lx = Math.cos(th) * r, lz = Math.sin(th) * r * squash
      const x = cx + lx * Math.cos(yaw) - lz * Math.sin(yaw)
      const z = cz + lx * Math.sin(yaw) + lz * Math.cos(yaw)
      ring.push(this.vertex(x, height(x, z) + yOff, z, 0, 1, 0, col[0], col[1], col[2], kind))
    }
    for (let i = 0; i < seg; i++) this.indices.push(center, ring[i + 1], ring[i])
  }

  /** 扇形（内野の土・外野の弧境界など）。中心角はラジアン */
  sector(
    cx: number, cz: number, r: number, a0: number, a1: number,
    height: HeightFn, yOff: number,
    col: [number, number, number], kind: number, seg = 28,
  ): void {
    const cy = height(cx, cz) + yOff
    const center = this.vertex(cx, cy, cz, 0, 1, 0, col[0], col[1], col[2], kind)
    const ring: number[] = []
    for (let i = 0; i <= seg; i++) {
      const th = a0 + ((a1 - a0) * i) / seg
      const x = cx + Math.cos(th) * r
      const z = cz + Math.sin(th) * r
      ring.push(this.vertex(x, height(x, z) + yOff, z, 0, 1, 0, col[0], col[1], col[2], kind))
    }
    for (let i = 0; i < seg; i++) this.indices.push(center, ring[i + 1], ring[i])
  }

  /** 箱（中心・寸法・ヨー）。上面は少し明るくして立体感を出す */
  box(
    cx: number, cy: number, cz: number,
    sx: number, sy: number, sz: number, yaw: number,
    col: [number, number, number], kind = 0,
  ): void {
    const cos = Math.cos(yaw), sin = Math.sin(yaw)
    const corner = (lx: number, ly: number, lz: number): [number, number, number] => [
      cx + lx * cos - lz * sin, cy + ly, cz + lx * sin + lz * cos,
    ]
    const hx = sx / 2, hy = sy / 2, hz = sz / 2
    const top: [number, number, number] = [col[0] * 1.12, col[1] * 1.12, col[2] * 1.12]
    const side: [number, number, number] = [col[0] * 0.82, col[1] * 0.82, col[2] * 0.82]
    // 上面
    this.quad(corner(-hx, hy, -hz), corner(hx, hy, -hz), corner(hx, hy, hz), corner(-hx, hy, hz), top, kind)
    // 下面は省略（地面に接する前提）
    this.quad(corner(-hx, -hy, hz), corner(hx, -hy, hz), corner(hx, hy, hz), corner(-hx, hy, hz), col, kind)
    this.quad(corner(hx, -hy, -hz), corner(-hx, -hy, -hz), corner(-hx, hy, -hz), corner(hx, hy, -hz), side, kind)
    this.quad(corner(hx, -hy, hz), corner(hx, -hy, -hz), corner(hx, hy, -hz), corner(hx, hy, hz), side, kind)
    this.quad(corner(-hx, -hy, -hz), corner(-hx, -hy, hz), corner(-hx, hy, hz), corner(-hx, hy, -hz), col, kind)
  }

  /** 円柱（支柱・幹・ポール）。seg は6〜10で十分 */
  cylinder(
    cx: number, y0: number, cz: number, r: number, h: number,
    col: [number, number, number], seg = 7, rTop?: number,
  ): void {
    const rt = rTop ?? r
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2
      const a1 = ((i + 1) / seg) * Math.PI * 2
      const shade = 0.78 + 0.22 * Math.cos(a0 - 0.8)
      const c: [number, number, number] = [col[0] * shade, col[1] * shade, col[2] * shade]
      this.quad(
        [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r],
        [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r],
        [cx + Math.cos(a1) * rt, y0 + h, cz + Math.sin(a1) * rt],
        [cx + Math.cos(a0) * rt, y0 + h, cz + Math.sin(a0) * rt],
        c,
      )
    }
    // 上面の蓋
    const top: [number, number, number] = [col[0] * 1.1, col[1] * 1.1, col[2] * 1.1]
    const center = this.vertex(cx, y0 + h, cz, 0, 1, 0, top[0], top[1], top[2], 0)
    const ring: number[] = []
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2
      ring.push(this.vertex(cx + Math.cos(a) * rt, y0 + h, cz + Math.sin(a) * rt,
        0, 1, 0, top[0], top[1], top[2], 0))
    }
    for (let i = 0; i < seg; i++) this.indices.push(center, ring[i], ring[i + 1])
  }

  /** 2点間の梁・ワイヤー（細い箱） */
  beam(
    a: [number, number, number], b: [number, number, number], thickness: number,
    col: [number, number, number],
  ): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]
    const len = Math.hypot(dx, dy, dz) || 1
    // 梁に直交する2軸
    let ux = -dz, uz = dx
    const ul = Math.hypot(ux, uz)
    if (ul < 1e-4) { ux = 1; uz = 0 } else { ux /= ul; uz /= ul }
    const vx = (dy * uz) / len, vy = (dz * ux - dx * uz) / len, vz = (-dy * ux) / len
    const t = thickness / 2
    const corner = (p: [number, number, number], su: number, sv: number): [number, number, number] => [
      p[0] + ux * t * su + vx * t * sv,
      p[1] + vy * t * sv,
      p[2] + uz * t * su + vz * t * sv,
    ]
    const a00 = corner(a, -1, -1), a10 = corner(a, 1, -1), a11 = corner(a, 1, 1), a01 = corner(a, -1, 1)
    const b00 = corner(b, -1, -1), b10 = corner(b, 1, -1), b11 = corner(b, 1, 1), b01 = corner(b, -1, 1)
    this.quad(a00, b00, b10, a10, col)
    this.quad(a10, b10, b11, a11, col)
    this.quad(a11, b11, b01, a01, col)
    this.quad(a01, b01, b00, a00, col)
  }

  /** 垂直面（ネット・フェンス・看板）。UV はワールド長さ基準で kind に入れる */
  wall(
    a: [number, number], b: [number, number], yBase: number, heightM: number,
    col: [number, number, number], kind = 0, heightFn?: HeightFn,
  ): void {
    const ya = (heightFn ? heightFn(a[0], a[1]) : yBase)
    const yb = (heightFn ? heightFn(b[0], b[1]) : yBase)
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    // 法線は水平方向（両面表示前提。照明は控えめに効く）
    let nx = -(b[1] - a[1]) / (len || 1), nz = (b[0] - a[0]) / (len || 1)
    if (!isFinite(nx)) { nx = 0; nz = 1 }
    const v = (x: number, y: number, z: number, u: number, vv: number) => {
      const i = this.vertex(x, y, z, nx, 0, nz, col[0], col[1], col[2], kind)
      this.uvs[i * 2] = u
      this.uvs[i * 2 + 1] = vv
      return i
    }
    const i0 = v(a[0], ya, a[1], 0, 0)
    const i1 = v(b[0], yb, b[1], len, 0)
    const i2 = v(b[0], yb + heightM, b[1], len, heightM)
    const i3 = v(a[0], ya + heightM, a[1], 0, heightM)
    this.indices.push(i0, i1, i2, i0, i2, i3)
  }

  build(material: THREE.Material): THREE.Mesh | null {
    if (this.empty) return null
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2))
    geo.setAttribute('aKind', new THREE.Float32BufferAttribute(this.kinds, 1))
    geo.setIndex(this.indices)
    geo.computeBoundingSphere()
    return new THREE.Mesh(geo, material)
  }
}

/** 色ヘルパー（16進 → 線形寄りのRGB配列） */
export function rgb(hex: number, scale = 1): [number, number, number] {
  const c = new THREE.Color(hex)
  return [c.r * scale, c.g * scale, c.b * scale]
}

export function mixRgb(
  a: [number, number, number], b: [number, number, number], t: number,
): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}
