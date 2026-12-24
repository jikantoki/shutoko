/**
 * 土地利用（公園・農地・工業地帯など）の色分け面。
 * カテゴリごとに3種類の地面テクスチャを用意し、面ごとにどれかを使う
 * （同じ公園ばかり同じ絵にならないように）。地形の標高に沿わせて地面のすぐ上に重ねる。
 */
import * as THREE from 'three'
import { loadLandUseData, type LandUseData } from './landuseData.ts'
import { landuseTexture } from './textures.ts'
import { releaseAfterUpload } from './gpuOnly.ts'
import { landUseVertexTint } from './natureMath.ts'
import type { Terrain } from './Terrain.ts'

/** テクスチャ1枚が何m分か */
const TILE_M = 24

interface Bucket {
  positions: number[]
  normals: number[]
  uvs: number[]
  colors: number[]
  indices: number[]
}

function buildBuckets(data: LandUseData, terrain: Terrain | null): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>()
  for (const poly of data.polygons) {
    const contour: THREE.Vector2[] = []
    let cx = 0, cz = 0
    for (let i = 0; i + 1 < poly.pts.length; i += 2) {
      const v = new THREE.Vector2(poly.pts[i], poly.pts[i + 1])
      cx += v.x
      cz += v.y
      if (contour.length === 0 || !contour[contour.length - 1].equals(v)) contour.push(v)
    }
    if (contour.length < 3) continue
    cx /= contour.length
    cz /= contour.length
    // 面の中心から決定的にテクスチャの種類と明るさを選ぶ
    const h = Math.imul(Math.round(cx) | 0, 73856093) ^ Math.imul(Math.round(cz) | 0, 19349663)
    const variant = ((h >>> 8) % 3 + 3) % 3
    const tint = 0.88 + (((h >>> 16) % 100) / 100) * 0.2
    // 明暗だけでなく色相も面ごとに少しずらす（公園・農地・工業地帯の単調さ解消。
    // テクスチャ自体が色を持つため係数は控えめに0.94〜1.05）
    const tintR = tint * (0.94 + (((h >>> 3) % 100) / 100) * 0.11)
    const tintG = tint * (0.94 + (((h >>> 11) % 100) / 100) * 0.11)
    const tintB = tint * (0.94 + (((h >>> 19) % 100) / 100) * 0.11)
    const key = `${poly.k}_${variant}`
    let b = buckets.get(key)
    if (!b) buckets.set(key, (b = { positions: [], normals: [], uvs: [], colors: [], indices: [] }))
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    let faces: number[][]
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, [])
    } catch {
      continue
    }
    const base = b.positions.length / 3
    for (const v of contour) {
      const y = (terrain?.sample(v.x, v.y) ?? 0) + 0.04
      b.positions.push(v.x, y, v.y)
      b.normals.push(0, 1, 0)
      b.uvs.push(v.x / TILE_M, v.y / TILE_M)
      // 面ごとの色味に、ワールド座標の低周波むらを重ねる。大きな公園・
      // 農地の内部が一色にならず、隣り合う面でも境界で色が跳ばない
      const tint = landUseVertexTint(poly.k, v.x, v.y, [tintR, tintG, tintB])
      b.colors.push(tint[0], tint[1], tint[2])
    }
    for (const face of faces) {
      const [a, bb, c] = face.map((i) => contour[i])
      const crossY = (bb.y - a.y) * (c.x - a.x) - (bb.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) b.indices.push(base + face[0], base + face[1], base + face[2])
      else b.indices.push(base + face[0], base + face[2], base + face[1])
    }
  }
  return buckets
}

interface YardPart { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; color: THREE.Color }

function hash01(x: number, z: number, k: number): number {
  let h = Math.imul(Math.round(x * 10) | 0, 374761393) ^ Math.imul(Math.round(z * 10) | 0, 668265263) ^ Math.imul(k, 974634211)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function pointInPoly(pts: number[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], zi = pts[i + 1], xj = pts[j], zj = pts[j + 1]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/**
 * ポリゴンの辺までの最短距離。limit 未満と分かった時点で打ち切る
 * （呼び出し側は「limit 以上離れているか」しか見ないため結果は同じ。
 * 辺の多い大きな面では全辺走査がヤード構築の主因になる）。
 */
function distToEdge(pts: number[], x: number, z: number, limit = Infinity): number {
  let best = Infinity
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3]
    const dx = bx - ax, dz = bz - az
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / Math.max(dx * dx + dz * dz, 1e-6)))
    best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)))
    if (best < limit) return best
  }
  return best
}

/**
 * 工業・倉庫用地（カテゴリ2）の大きな面に、コンテナ積みとガントリークレーン風の
 * フレームを置く。建物・道路との衝突は土地利用ポリゴンだけでは完全には避けられない
 * ため、辺から十分離れた内側だけに疎に置く推定配置（docs/visual-improvements.md）。
 * 2kmグリッドでバケット化し視錐台カリングを効かせる。上限で全体量を抑える。
 */
function buildYards(data: LandUseData, terrain: Terrain | null): Map<string, YardPart[]> {
  const buckets = new Map<string, YardPart[]>()
  const palette = [0x2456a6, 0xb03a2e, 0x2e7d5b, 0xc96a1e, 0x6b7280, 0x7a3b69, 0x1f7a8c, 0x8c6d1f]
    .map((c) => new THREE.Color(c))
  let containers = 0
  let cranes = 0
  const push = (part: YardPart) => {
    const key = `${Math.floor(part.x / 2000)}_${Math.floor(part.z / 2000)}`
    let arr = buckets.get(key)
    if (!arr) buckets.set(key, (arr = []))
    arr.push(part)
  }
  for (const poly of data.polygons) {
    if (poly.k !== 2 || poly.pts.length < 8) continue
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    let area2 = 0, longLen = 0, longYaw = 0
    for (let i = 0; i + 1 < poly.pts.length; i += 2) {
      const x = poly.pts[i], z = poly.pts[i + 1]
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
      const j = (i + 2) % poly.pts.length
      area2 += x * poly.pts[j + 1] - poly.pts[j] * z
      const dx = poly.pts[j] - x, dz = poly.pts[j + 1] - z
      const len = Math.hypot(dx, dz)
      if (len > longLen) { longLen = len; longYaw = Math.atan2(-dz, dx) }
    }
    const area = Math.abs(area2) / 2
    if (area < 12000 || maxX - minX < 70 || maxZ - minZ < 70) continue
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2
    const cos = Math.cos(-longYaw), sin = Math.sin(-longYaw)
    // コンテナ列（長辺方向にそろえた格子。辺から18m以上離れた点だけ）
    for (let gx = -Math.floor((maxX - minX) / 64) * 32; gx <= (maxX - minX) / 2 && containers < 3500; gx += 32) {
      for (let gz = -Math.floor((maxZ - minZ) / 64) * 32; gz <= (maxZ - minZ) / 2 && containers < 3500; gz += 32) {
        const x = cx + gx * cos - gz * sin
        const z = cz + gx * sin + gz * cos
        // 安いハッシュ判定を先に（条件の組み合わせは同じで結果は変わらない。
        // 約58%の格子点で辺の全走査を省ける）
        if (hash01(x, z, 1) > 0.42) continue
        if (!pointInPoly(poly.pts, x, z) || distToEdge(poly.pts, x, z, 18) < 18) continue
        const gy = terrain?.sample(x, z) ?? 0
        const levels = 1 + Math.floor(hash01(x, z, 2) * 3)
        const col = palette[Math.floor(hash01(x, z, 3) * palette.length)]
        for (let lv = 0; lv < levels; lv++) {
          push({
            x, y: gy + 1.3 + lv * 2.62, z, yaw: longYaw, sx: 12.2, sy: 2.6, sz: 2.44,
            color: col.clone().multiplyScalar(0.85 + hash01(x, z, 10 + lv) * 0.3),
          })
          containers++
        }
      }
    }
    // ガントリークレーン風フレーム（十分大きな面に最大1基、辺から45m以上）
    if (area > 60000 && cranes < 40 && hash01(cx, cz, 7) < 0.75) {
      outer: for (let gx = -90; gx <= 90; gx += 45) {
        for (let gz = -90; gz <= 90; gz += 45) {
          const x = cx + gx * cos - gz * sin
          const z = cz + gx * sin + gz * cos
          if (!pointInPoly(poly.pts, x, z) || distToEdge(poly.pts, x, z, 45) < 45) continue
          const gy = terrain?.sample(x, z) ?? 0
          const col = new THREE.Color(hash01(x, z, 8) < 0.5 ? 0x8a9299 : 0xc7a23a)
          const fx = Math.cos(longYaw), fz = -Math.sin(longYaw)
          const rx = -fz, rz = fx
          for (const a of [-16, 16]) for (const b of [-11, 11]) {
            push({ x: x + fx * a + rx * b, y: gy + 14, z: z + fz * a + rz * b, yaw: longYaw, sx: 1.4, sy: 28, sz: 1.4, color: col })
          }
          for (const b of [-11, 11]) {
            push({ x: x + rx * b, y: gy + 28.6, z: z + rz * b, yaw: longYaw, sx: 36, sy: 1.6, sz: 1.6, color: col })
          }
          push({ x, y: gy + 30.2, z, yaw: longYaw, sx: 1.8, sy: 1.8, sz: 52, color: col })
          push({ x: x + rx * 14, y: gy + 28.8, z: z + rz * 14, yaw: longYaw, sx: 3.2, sy: 2.2, sz: 3.2, color: col.clone().multiplyScalar(0.7) })
          push({ x: x + rx * 14, y: gy + 19, z: z + rz * 14, yaw: longYaw, sx: 0.14, sy: 17, sz: 0.14, color: new THREE.Color(0x222528) })
          push({ x: x + rx * 14, y: gy + 10.2, z: z + rz * 14, yaw: longYaw, sx: 12.2, sy: 0.5, sz: 2.44, color: col.clone().multiplyScalar(0.8) })
          cranes++
          break outer
        }
      }
    }
  }
  return buckets
}

export class LandUse {
  readonly group = new THREE.Group()

  private constructor(data: LandUseData, terrain: Terrain | null) {
    for (const [key, b] of buildBuckets(data, terrain)) {
      if (b.indices.length === 0) continue
      const [k, variant] = key.split('_').map(Number)
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3))
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3))
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uvs, 2))
      geo.setAttribute('color', new THREE.Float32BufferAttribute(b.colors, 3))
      geo.setIndex(b.indices)
      geo.computeBoundingSphere()
      // 頂点は作った後に書き換えないので、GPUへ送ったらCPU側を手放す
      releaseAfterUpload(geo)
      const material = new THREE.MeshStandardMaterial({
        map: landuseTexture(k, variant),
        vertexColors: true,
        roughness: 1,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        stencilWrite: true,
        stencilRef: 1,
        stencilFunc: THREE.NotEqualStencilFunc,
      })
      const mesh = new THREE.Mesh(geo, material)
      mesh.renderOrder = -4
      mesh.receiveShadow = true
      // boundingSphere は計算済み。カテゴリ全体を1メッシュにしているので球は市全域に
      // 及び、視錐台カリングが効く場面は限られるが、無効化する理由はない。
      // タイル分割すると頂点は減る代わりに描画命令が数倍になる（全頂点でも約7.6万）ためしない
      this.group.add(mesh)
    }
    // コンテナ・クレーン（2kmバケットごとのInstancedMesh）
    const yardGeo = new THREE.BoxGeometry(1, 1, 1)
    const yardMat = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.35, envMapIntensity: 0.55 })
    const m4 = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    for (const parts of buildYards(data, terrain).values()) {
      if (parts.length === 0) continue
      const mesh = new THREE.InstancedMesh(yardGeo, yardMat, parts.length)
      parts.forEach((part, i) => {
        eul.set(0, part.yaw, 0)
        q.setFromEuler(eul)
        m4.compose(
          new THREE.Vector3(part.x, part.y, part.z), q,
          new THREE.Vector3(part.sx, part.sy, part.sz))
        mesh.setMatrixAt(i, m4)
        mesh.setColorAt(i, part.color)
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      mesh.castShadow = true
      mesh.receiveShadow = true
      this.group.add(mesh)
    }
  }

  static async load(url: string, terrain: Terrain | null): Promise<LandUse | null> {
    const data = await loadLandUseData(url)
    return data ? new LandUse(data, terrain) : null
  }

  /** GPUリソースを解放する（シーンから外すのは呼び出し側） */
  dispose(): void {
    const geos = new Set<THREE.BufferGeometry>()
    const mats = new Set<THREE.Material>()
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        geos.add(obj.geometry)
        const m = obj.material
        if (Array.isArray(m)) for (const x of m) mats.add(x)
        else mats.add(m)
      }
    })
    this.group.clear()
    // テクスチャは textures.ts の共有キャッシュなので捨てない
    for (const g of geos) g.dispose()
    for (const m of mats) m.dispose()
  }
}
