/**
 * 海・川・運河・池の水面。
 * 形は tools/osm/extract_water.py が OpenStreetMap から作った water.json
 * （ゲーム内座標のポリゴン。島や中州は穴になっている）をそのまま三角分割して描く。
 * 水面の高さは標高データ作成時にポリゴンごとに決まる（海は海抜0.1m、
 * 皇居のお堀など高い場所の水はその場所の高さ）。橋や高架は水面の上に来る。
 */
import * as THREE from 'three'
import { waterNormalTexture } from './textures.ts'
import { loadWaterData, type WaterData } from './waterData.ts'
import type { SkyState } from './DayNight.ts'

/** 水面の色（昼・夜・夕焼け） */
const DAY_COLOR = new THREE.Color(0x0d3d5c)
const NIGHT_COLOR = new THREE.Color(0x0a1e30)
const SUNSET_COLOR = new THREE.Color(0x3d4a63)
/** 雨の日の水面（空の灰色を映す） */
const RAIN_COLOR = new THREE.Color(0x2c363e)
/** 法線マップ1枚が何m分か */
const NORMAL_TILE_M = 28

function buildGeometry(data: WaterData): THREE.BufferGeometry {
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const ring = (flat: number[]): THREE.Vector2[] => {
    const pts: THREE.Vector2[] = []
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const v = new THREE.Vector2(flat[i], flat[i + 1])
      if (pts.length === 0 || !pts[pts.length - 1].equals(v)) pts.push(v)
    }
    return pts
  }
  const ringArea = (pts: THREE.Vector2[]): number => {
    let a = 0
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const q = pts[(i + 1) % pts.length]
      a += p.x * q.y - q.x * p.y
    }
    return Math.abs(a / 2)
  }

  for (const poly of data.polygons) {
    const contour = ring(poly.outer)
    // 小さく細長い穴（桟橋など）があると三角分割が壊れるので除く
    const holes = poly.holes.map(ring).filter((h) => h.length >= 3 && ringArea(h) >= 500)
    if (contour.length < 3) continue
    // triangulateShape は外側が時計回り・穴が反時計回りの前提（逆だと穴が埋まる）
    if (!THREE.ShapeUtils.isClockWise(contour)) contour.reverse()
    for (const hole of holes) if (THREE.ShapeUtils.isClockWise(hole)) hole.reverse()
    const verts = [...contour, ...holes.flat()]
    const base = positions.length / 3
    for (const v of verts) {
      positions.push(v.x, poly.y ?? 0.1, v.y)
      normals.push(0, 1, 0)
      uvs.push(v.x / NORMAL_TILE_M, v.y / NORMAL_TILE_M)
    }
    for (const face of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const [a, b, c] = face.map((i) => verts[i])
      // 上向き（法線が +y）になるように頂点の順をそろえる
      const crossY = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y)
      if (Math.abs(crossY) < 1e-6) continue
      if (crossY > 0) indices.push(base + face[0], base + face[1], base + face[2])
      else indices.push(base + face[0], base + face[2], base + face[1])
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

export class Water {
  readonly mesh: THREE.Mesh
  private material: THREE.MeshStandardMaterial
  private normalMap: THREE.Texture

  private constructor(data: WaterData) {
    this.normalMap = waterNormalTexture()
    this.material = new THREE.MeshStandardMaterial({
      color: NIGHT_COLOR.clone(),
      // つるつるに近い面 + 法線の波で、空と夕焼けと街灯が伸びて映る
      roughness: 0.14,
      metalness: 0.05,
      normalMap: this.normalMap,
      normalScale: new THREE.Vector2(0.3, 0.3),
      envMapIntensity: 0.95,
      // 地形と近いので、遠くでちらつかないように手前に寄せる
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      // 掘割（地面に開いた穴）の部分では水面も描かない（地面と同じステンシル）
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.NotEqualStencilFunc,
    })
    this.mesh = new THREE.Mesh(buildGeometry(data), this.material)
    this.mesh.renderOrder = -4
    this.mesh.receiveShadow = true
    // boundingSphere は計算済み（水域全体で1メッシュなので球は大きく、
    // カリングが効く場面は限られるが、無効化する理由はない）
  }

  /** water.json を読み込む。なければ null（水面なしでゲームは動く） */
  static async load(url: string): Promise<Water | null> {
    const data = await loadWaterData(url)
    return data ? new Water(data) : null
  }

  update(time: number, sky: SkyState): void {
    // 波の模様をゆっくり流す（2方向にずらして単調な流れに見せない）
    this.normalMap.offset.set(
      time * 0.006 + Math.sin(time * 0.05) * 0.02,
      time * 0.004 + Math.cos(time * 0.037) * 0.02,
    )
    this.material.color
      .copy(NIGHT_COLOR)
      .lerp(DAY_COLOR, sky.day)
      .lerp(SUNSET_COLOR, sky.sunset * 0.55)
      .lerp(RAIN_COLOR, sky.rain * 0.7)
    // 夜でも真っ黒にならないよう、色の分だけほんのり光らせる。
    // 夕方は夕焼け色、夜は街明かりの暖色をわずかに混ぜる
    this.material.emissive.copy(this.material.color).multiplyScalar(0.12)
    this.material.emissive.r += 0.1 * sky.sunset + 0.025 * sky.night
    this.material.emissive.g += 0.035 * sky.sunset + 0.012 * sky.night
    // 雨粒で水面が細かく波立つ。曇り・雨では映り込みが散って粗く見える
    const ripple = 0.3 + 0.55 * sky.rain + 0.05 * Math.sin(time * 0.7)
    this.material.normalScale.set(ripple, ripple)
    this.material.roughness = 0.13 + 0.16 * sky.cloud + 0.1 * sky.rain - 0.04 * sky.sunset
    this.material.envMapIntensity = 0.95 - 0.35 * sky.cloud + 0.25 * sky.sunset
  }
}
