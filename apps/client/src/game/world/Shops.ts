/**
 * 店の場所に、店っぽい見た目（看板・日よけ・ガラスの店先）を置く。
 * 場所と種類は tools/osm/extract_shops.py が OpenStreetMap から作った shops.json。
 * 看板は一番近い道路の方を向き、道路に少し寄せて置く（建物の中に埋まらないように）。
 * 種類ごとに InstancedMesh にまとめるので、描画命令は少しで済む。
 *   0 コンビニ / 1 スーパー / 2 飲食 / 3 小売 / 4 薬局 / 5 銀行・郵便
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { shopSignTexture } from './textures.ts'
import type { Terrain } from './Terrain.ts'

interface Shop {
  x: number
  z: number
  k: number
  name: string
}

/** 種類ごとの店先の幅（m）と日よけの色 */
const SHOP_STYLE: { w: number; awning: number }[] = [
  { w: 8, awning: 0x1a7a4a },
  { w: 14, awning: 0x1d4e9e },
  { w: 5.5, awning: 0xa03c26 },
  { w: 5.5, awning: 0x44506a },
  { w: 6.5, awning: 0x0e7a8a },
  { w: 7, awning: 0x123a6e },
]

export class Shops {
  readonly group = new THREE.Group()

  private constructor(shops: Shop[], net: RoadNetwork, terrain: Terrain | null) {
    // 道路の点を格子に入れて、一番近い道路の向きを探せるようにする
    const cell = 60
    const grid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
    for (const e of net.edges) {
      if (e.kind === 'motorway') continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const dx = e.xs[i + 1] - e.xs[i]
        const dz = e.zs[i + 1] - e.zs[i]
        const len = Math.hypot(dx, dz) || 1
        const steps = Math.max(1, Math.floor(len / 25))
        for (let s = 0; s <= steps; s++) {
          const x = e.xs[i] + (dx * s) / steps
          const z = e.zs[i] + (dz * s) / steps
          const key = `${Math.floor(x / cell)}_${Math.floor(z / cell)}`
          let list = grid.get(key)
          if (!list) grid.set(key, (list = []))
          list.push({ x, z, dx: dx / len, dz: dz / len })
        }
      }
    }
    const nearestRoad = (x: number, z: number) => {
      let best: { x: number; z: number; dx: number; dz: number } | null = null
      let bestD = Infinity
      const gx = Math.floor(x / cell)
      const gz = Math.floor(z / cell)
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const p of grid.get(`${gx + i}_${gz + j}`) ?? []) {
            const d = (p.x - x) ** 2 + (p.z - z) ** 2
            if (d < bestD) {
              bestD = d
              best = p
            }
          }
        }
      }
      return best
    }

    const byKind = new Map<number, { x: number; y: number; z: number; yaw: number }[]>()
    for (const shop of shops) {
      const road = nearestRoad(shop.x, shop.z)
      if (!road) continue
      const dist = Math.hypot(road.x - shop.x, road.z - shop.z)
      if (dist > 70) continue
      // 道路の方へ少し寄せる（店先が道路から見えるように）
      const t = dist > 6 ? 0.45 : 0
      const x = shop.x + (road.x - shop.x) * t
      const z = shop.z + (road.z - shop.z) * t
      // 看板の向き: 道路の方向と平行（店先は道路に面する）
      const yaw = Math.atan2(-road.dz, road.dx)
      const y = terrain?.sample(x, z) ?? 0
      let list = byKind.get(shop.k)
      if (!list) byKind.set(shop.k, (list = []))
      list.push({ x, y, z, yaw })
    }

    const signGeo = new THREE.PlaneGeometry(1, 1)
    const awningGeo = new THREE.BoxGeometry(1, 0.12, 1)
    const glassGeo = new THREE.PlaneGeometry(1, 1)
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x2a3d4a,
      roughness: 0.15,
      metalness: 0.4,
      envMapIntensity: 1.2,
      side: THREE.DoubleSide,
    })
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    for (const [k, list] of byKind) {
      const style = SHOP_STYLE[k] ?? SHOP_STYLE[3]
      const signMat = new THREE.MeshStandardMaterial({
        map: shopSignTexture(k, ''),
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: shopSignTexture(k, ''),
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
      })
      const awningMat = new THREE.MeshStandardMaterial({ color: style.awning, roughness: 0.85 })
      const signs = new THREE.InstancedMesh(signGeo, signMat, list.length)
      const awnings = new THREE.InstancedMesh(awningGeo, awningMat, list.length)
      const glasses = new THREE.InstancedMesh(glassGeo, glassMat, list.length)
      list.forEach((s, i) => {
        // 看板（高さ3.1m、幅は種類ごと）
        eul.set(0, -s.yaw + Math.PI / 2, 0)
        q.setFromEuler(eul)
        pos.set(s.x, s.y + 3.1, s.z)
        scl.set(style.w, 1.15, 1)
        m.compose(pos, q, scl)
        signs.setMatrixAt(i, m)
        // 日よけ（看板の下、少し傾ける）
        eul.set(0.42, -s.yaw + Math.PI / 2, 0, 'YXZ')
        q.setFromEuler(eul)
        pos.set(s.x, s.y + 2.45, s.z)
        scl.set(style.w * 0.96, 1, 1.5)
        m.compose(pos, q, scl)
        awnings.setMatrixAt(i, m)
        // ガラスの店先
        eul.set(0, -s.yaw + Math.PI / 2, 0)
        q.setFromEuler(eul)
        pos.set(s.x, s.y + 1.15, s.z)
        scl.set(style.w * 0.94, 2.3, 1)
        m.compose(pos, q, scl)
        glasses.setMatrixAt(i, m)
      })
      for (const mesh of [signs, awnings, glasses]) {
        mesh.instanceMatrix.needsUpdate = true
        mesh.frustumCulled = false
        this.group.add(mesh)
      }
    }
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<Shops | null> {
    try {
      const r = await fetch(url)
      if (!r.ok) return null
      const data = (await r.json()) as { shops: Shop[] }
      return new Shops(data.shops, net, terrain)
    } catch {
      return null
    }
  }
}
