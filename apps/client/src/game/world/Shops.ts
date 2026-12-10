/**
 * 店の場所に、店っぽい見た目（看板・日よけ・ガラスの店先）を置く。
 * 場所と種類は tools/osm/extract_shops.py が OpenStreetMap から作った shops.json。
 * 看板は一番近い道路の方を向き、道路に少し寄せて置く（建物の中に埋まらないように）。
 * 種類ごとに InstancedMesh にまとめるので、描画命令は少しで済む。
 * タイル単位の距離カリングに加え、部品ごとに表示距離を分け（段差は近く、
 * 看板は遠くまで）、各メッシュは boundingSphere で視錐台カリングする。
 *   0 コンビニ / 1 スーパー / 2 飲食 / 3 小売 / 4 薬局 / 5 銀行・郵便
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { awningTexture, shopSignTexture } from './textures.ts'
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

const TILE = 400

/**
 * 部品ごとの表示距離の上限（m）。update の radius より小さい方までしか出さない。
 * 入口の段差やガラスは遠くでは見分けがつかず、発光する看板だけ遠くまで残す。
 * radius の具体値には依存しない。
 */
const VIEW_DIST = { sign: 1100, blade: 700, awning: 500, glass: 500, step: 220 }

export class Shops {
  readonly group = new THREE.Group()
  private tiles: { cx: number; cz: number; group: THREE.Group }[] = []

  /** 近くのタイルだけ表示する（呼ばなければ全部表示。Game.ts から毎フレーム呼ぶ想定） */
  update(x: number, z: number, radius: number): void {
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      t.group.visible = d < radius + TILE * 0.71
      if (!t.group.visible) continue
      // 部品ごとはタイルの最近点で判定する（手前側の店が表示距離内なら消えない）
      const near = d - TILE * 0.71
      for (const child of t.group.children) {
        const dist = child.userData.viewDist as number | undefined
        child.visible = dist === undefined || near < Math.min(radius, dist)
      }
    }
  }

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

    type Place = { x: number; y: number; z: number; yaw: number }
    const byTileKind = new Map<string, { tx: number; tz: number; k: number; list: Place[] }>()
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
      const tx = Math.floor(x / TILE)
      const tz = Math.floor(z / TILE)
      const key = `${tx}_${tz}_${shop.k}`
      let entry = byTileKind.get(key)
      if (!entry) byTileKind.set(key, (entry = { tx, tz, k: shop.k, list: [] }))
      entry.list.push({ x, y, z, yaw })
    }

    const signGeo = new THREE.PlaneGeometry(1, 1)
    const awningGeo = new THREE.BoxGeometry(1, 0.12, 1)
    const glassGeo = new THREE.PlaneGeometry(1, 1)
    const bladeGeo = new THREE.BoxGeometry(1, 1, 1)
    const stepGeo = new THREE.BoxGeometry(1, 1, 1)
    const stepMat = new THREE.MeshStandardMaterial({ color: 0x6a675f, roughness: 0.95 })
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
    const tileGroups = new Map<string, THREE.Group>()
    // 看板・日よけのマテリアルは種類ごとに1つを共有する（タイルごとに作らない）
    const signMats = new Map<number, THREE.MeshStandardMaterial>()
    const awningMats = new Map<number, THREE.MeshStandardMaterial>()
    for (const { tx, tz, k, list } of byTileKind.values()) {
      const style = SHOP_STYLE[k] ?? SHOP_STYLE[3]
      const tileKey = `${tx}_${tz}`
      let tileGroup = tileGroups.get(tileKey)
      if (!tileGroup) {
        tileGroup = new THREE.Group()
        tileGroups.set(tileKey, tileGroup)
        this.group.add(tileGroup)
        this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group: tileGroup })
      }
      let signMat = signMats.get(k)
      if (!signMat) {
        const tex = shopSignTexture(k, '')
        signMat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.6,
          emissive: 0xffffff,
          emissiveMap: tex,
          emissiveIntensity: 0.35,
          side: THREE.DoubleSide,
        })
        signMats.set(k, signMat)
      }
      let awningMat = awningMats.get(k)
      if (!awningMat) {
        awningMat = new THREE.MeshStandardMaterial({ map: awningTexture(k), roughness: 0.85 })
        awningMats.set(k, awningMat)
      }
      const signs = new THREE.InstancedMesh(signGeo, signMat, list.length)
      const awnings = new THREE.InstancedMesh(awningGeo, awningMat, list.length)
      const glasses = new THREE.InstancedMesh(glassGeo, glassMat, list.length)
      // 袖看板（店先の端に立つ縦看板）と入口の段差
      const blades = new THREE.InstancedMesh(bladeGeo, signMat, list.length)
      const steps = new THREE.InstancedMesh(stepGeo, stepMat, list.length)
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
        // 袖看板（看板の幅方向の端。道路を走る車から見える）
        const alongX = Math.sin(s.yaw)
        const alongZ = -Math.cos(s.yaw)
        pos.set(s.x + alongX * (style.w / 2 + 0.25), s.y + 3.3, s.z + alongZ * (style.w / 2 + 0.25))
        scl.set(0.85, 1.7, 0.16)
        m.compose(pos, q, scl)
        blades.setMatrixAt(i, m)
        // 入口の段差・マット
        pos.set(s.x, s.y + 0.06, s.z)
        scl.set(style.w * 0.7, 0.12, 1.1)
        m.compose(pos, q, scl)
        steps.setMatrixAt(i, m)
      })
      const parts: [THREE.InstancedMesh, number][] = [
        [signs, VIEW_DIST.sign],
        [awnings, VIEW_DIST.awning],
        [glasses, VIEW_DIST.glass],
        [blades, VIEW_DIST.blade],
        [steps, VIEW_DIST.step],
      ]
      for (const [mesh, dist] of parts) {
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
        mesh.userData.viewDist = dist
        tileGroup.add(mesh)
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
