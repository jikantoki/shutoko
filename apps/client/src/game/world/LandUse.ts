/**
 * 土地利用（公園・農地・工業地帯など）の色分け面。
 * 地形の標高に沿わせて地面のすぐ上に重ねる。道路はその上に描かれる。
 */
import * as THREE from 'three'
import { LANDUSE_COLORS, loadLandUseData, type LandUseData } from './landuseData.ts'
import type { Terrain } from './Terrain.ts'

function buildGeometry(data: LandUseData, terrain: Terrain | null): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  const indices: number[] = []
  const color = new THREE.Color()

  for (const poly of data.polygons) {
    const contour: THREE.Vector2[] = []
    for (let i = 0; i + 1 < poly.pts.length; i += 2) {
      const v = new THREE.Vector2(poly.pts[i], poly.pts[i + 1])
      if (contour.length === 0 || !contour[contour.length - 1].equals(v)) contour.push(v)
    }
    if (contour.length < 3) continue
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    let faces: number[][]
    try {
      faces = THREE.ShapeUtils.triangulateShape(contour, [])
    } catch {
      continue
    }
    color.setHex(LANDUSE_COLORS[poly.k] ?? 0x666666)
    const base = positions.length / 3
    for (const v of contour) {
      const y = (terrain?.sample(v.x, v.y) ?? 0) + 0.04
      positions.push(v.x, y, v.y)
      normals.push(0, 1, 0)
      colors.push(color.r, color.g, color.b)
    }
    for (const face of faces) {
      const [a, b, c] = face.map((i) => contour[i])
      const crossY = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) indices.push(base + face[0], base + face[1], base + face[2])
      else indices.push(base + face[0], base + face[2], base + face[1])
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

export class LandUse {
  readonly mesh: THREE.Mesh

  private constructor(data: LandUseData, terrain: Terrain | null) {
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 1,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
    })
    this.mesh = new THREE.Mesh(buildGeometry(data, terrain), material)
    this.mesh.renderOrder = -4
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
  }

  static async load(url: string, terrain: Terrain | null): Promise<LandUse | null> {
    const data = await loadLandUseData(url)
    return data ? new LandUse(data, terrain) : null
  }
}
