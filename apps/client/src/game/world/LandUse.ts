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
  }

  static async load(url: string, terrain: Terrain | null): Promise<LandUse | null> {
    const data = await loadLandUseData(url)
    return data ? new LandUse(data, terrain) : null
  }
}
