/**
 * 学校・大学・幼稚園・図書館・郵便局・警察署/交番・役所・消防署・病院/診療所の
 * 施設名看板。データは tools/osm/extract_facilities.py が OpenStreetMap の
 * amenity から作る facilities/facilities.json（施設単位の名前と場所）。
 * 建物名データは校舎ごとの名前で用途も教育系で一括りのため、こちらを使う。
 *
 * ホテル（建物用途=宿泊）と神社・寺・教会（建物名から判定）は、既存の
 * buildings/building-names.json から取り込む（k=12〜15。同じ名前の近接重複は除く）。
 * ガソリンスタンド・自動車ディーラー・整備工場（k=16〜18）は
 * tools/osm/extract_auto.py の auto.json を同じ形式で読み込む。
 * 店データに同名の店が30m以内にある施設（郵便局など店看板と重なるもの）は
 * 出さない。二重表示になっていたため（2026-12-12）。
 *
 * 看板は道路側の縁に校名板・施設名板として立て、道路の方を向ける。
 * 絵は施設ごとに違うので、タイル（400m）ごとに近くの分だけ作り、
 * 遠ざかったら捨てる（BuildingSigns と同じ方式）。
 */
import * as THREE from 'three'
import type { RoadNetwork } from '@shutoko/shared'
import { facilitySignTexture } from './textures.ts'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFront, type FrontDir } from './frontFilter.ts'

interface Facility {
  x: number
  z: number
  /** 0 学校 1 大学 2 幼稚園・保育園 3 専門学校等 4 図書館 5 郵便局
   *  6 警察署 7 交番・派出所 8 役所 9 消防署 10 病院 11 診療所・クリニック */
  k: number
  name: string
}

const TILE = 400
const VIEW_DIST = 900

interface Placed {
  x: number
  y: number
  z: number
  ox: number
  oz: number
  k: number
  name: string
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
  items: Placed[]
  built: boolean
}

export class Facilities {
  readonly group = new THREE.Group()
  private tiles: Tile[] = []
  private boardGeo = new THREE.BoxGeometry(3.6, 0.9, 0.1)
  private postGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.7, 8)
  private postMat = new THREE.MeshStandardMaterial({ color: 0x6a6f76, roughness: 0.6, metalness: 0.5 })

  private constructor(facilities: Facility[], net: RoadNetwork, terrain: Terrain | null) {
    const roads = new NearestRoadIndex(net)
    const byTile = new Map<string, { tx: number; tz: number; items: Placed[] }>()
    for (const f of facilities) {
      const road = roads.query(f.x, f.z)
      if (!road || road.dist < 0.5) continue
      // 道路から施設の方へ少し入った所に立てる（敷地の中心だと建物に埋まるため）
      const ox = (road.x - f.x) / road.dist
      const oz = (road.z - f.z) / road.dist
      const inset = Math.min(6, road.dist * 0.5)
      const x = road.x - ox * inset
      const z = road.z - oz * inset
      const y = terrain?.sample(x, z) ?? 0
      const tx = Math.floor(x / TILE)
      const tz = Math.floor(z / TILE)
      const key = `${tx}_${tz}`
      let entry = byTile.get(key)
      if (!entry) byTile.set(key, (entry = { tx, tz, items: [] }))
      entry.items.push({ x, y, z, ox, oz, k: f.k, name: f.name })
    }
    for (const { tx, tz, items } of byTile.values()) {
      const group = new THREE.Group()
      group.visible = false
      this.group.add(group)
      this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items, built: false })
    }
  }

  /** 近くのタイルだけ表示し、その看板を作る。遠ざかったタイルは捨てる */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    let budget = 24
    const sorted = [...this.tiles].sort(
      (a, b) => Math.hypot(a.cx - x, a.cz - z) - Math.hypot(b.cx - x, b.cz - z),
    )
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        t.group.visible = inFront(t.cx, t.cz, x, z, front, 250)
        if (!t.built && budget > 0) {
          this.buildTile(t)
          budget--
        }
      } else {
        t.group.visible = false
        if (t.built && d > view + 600) this.disposeTile(t)
      }
    }
  }

  private buildTile(tile: Tile): void {
    tile.built = true
    const posts = new THREE.InstancedMesh(this.postGeo, this.postMat, tile.items.length * 2)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const identity = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)
    tile.items.forEach((item, i) => {
      const tex = facilitySignTexture(item.k, item.name)
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: tex,
        emissiveIntensity: 0.3,
      })
      const board = new THREE.Mesh(this.boardGeo, mat)
      board.position.set(item.x, item.y + 1.55, item.z)
      board.rotation.y = Math.atan2(item.ox, item.oz)
      tile.group.add(board)
      // 支柱2本（板の左右）
      const ax = item.oz
      const az = -item.ox
      for (let j = 0; j < 2; j++) {
        const along = j === 0 ? -1.4 : 1.4
        pos.set(item.x + ax * along, item.y + 0.85, item.z + az * along)
        m.compose(pos, identity, scl)
        posts.setMatrixAt(i * 2 + j, m)
      }
      void q
    })
    posts.instanceMatrix.needsUpdate = true
    posts.computeBoundingSphere()
    tile.group.add(posts)
  }

  private disposeTile(tile: Tile): void {
    tile.built = false
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      const mesh = child as THREE.Mesh
      const mat = mesh.material as THREE.MeshStandardMaterial
      if (mat && mat !== this.postMat) {
        mat.map?.dispose()
        mat.dispose()
      }
    }
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null, includeBuildings = true): Promise<Facilities | null> {
    const facilities: Facility[] = []
    try {
      const r = await fetch(url)
      if (r.ok) {
        const data = (await r.json()) as { facilities: Facility[] }
        facilities.push(...(data.facilities ?? []))
      }
    } catch {
      // 施設データがなくても建物名由来の分は出す
    }
    // ホテル・神社・寺・教会は建物名データから（用途5=宿泊、名前で神社/寺/教会）
    if (includeBuildings) try {
      const r = await fetch(url.replace(/facilities\/facilities\.json$/, 'buildings/building-names.json'))
      if (r.ok) {
        const data = (await r.json()) as { buildings: [number, number, number, string][] }
        const seen = new Set<string>()
        for (const [x, z, type, name] of data.buildings) {
          let k: number | null = null
          if (type === 5) k = 12
          else if (/神社|稲荷神社/.test(name)) k = 13
          else if (/教会|チャーチ/.test(name)) k = 15
          else if (/(寺|寺院|大師|観音堂|不動尊)$/.test(name.replace(/[\s　]/g, ''))) k = 14
          if (k === null) continue
          // 同じ名前の別棟（本堂・拝殿など）は100m格子で1つにまとめる
          const key = `${k}_${name}_${Math.round(x / 100)}_${Math.round(z / 100)}`
          if (seen.has(key)) continue
          seen.add(key)
          facilities.push({ x, z, k, name })
        }
      }
    } catch {
      // なくても施設データの分は出す
    }
    // 店看板と同名で重なる施設看板は出さない（郵便局・クリニック等）
    try {
      const r = await fetch(url.replace(/facilities\/(facilities|auto)\.json$/, 'shops/shops.json'))
      if (r.ok) {
        const data = (await r.json()) as { shops: { x: number; z: number; name: string }[] }
        const grid = new Map<string, { x: number; z: number; name: string }[]>()
        for (const shop of data.shops) {
          if (!shop.name) continue
          const key = `${Math.floor(shop.x / 30)}_${Math.floor(shop.z / 30)}`
          let list = grid.get(key)
          if (!list) grid.set(key, (list = []))
          list.push(shop)
        }
        const norm = (n: string) => n.replace(/[\s　]/g, '')
        for (let i = facilities.length - 1; i >= 0; i--) {
          const f = facilities[i]
          const gx = Math.floor(f.x / 30)
          const gz = Math.floor(f.z / 30)
          let dup = false
          for (let a = -1; a <= 1 && !dup; a++) {
            for (let b = -1; b <= 1 && !dup; b++) {
              for (const shop of grid.get(`${gx + a}_${gz + b}`) ?? []) {
                if (Math.hypot(shop.x - f.x, shop.z - f.z) < 30 && norm(shop.name) === norm(f.name)) dup = true
              }
            }
          }
          if (dup) facilities.splice(i, 1)
        }
      }
    } catch {
      // 店データが読めなければ施設看板はそのまま出す
    }
    if (!facilities.length) return null
    return new Facilities(facilities, net, terrain)
  }
}
