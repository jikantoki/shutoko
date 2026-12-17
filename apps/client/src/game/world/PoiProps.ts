/**
 * OSM の小物 POI（ポスト・ベンチ・自販機・バス停など）の実位置表示。
 * データは tools/osm/extract_poi.py が作る facilities/poi.json（[x, z, k] の配列）。
 *
 * 種類ごとに InstancedMesh を 500m タイル単位で作り、近くのタイルだけ表示して
 * 遠ざかったら捨てる（Props / Facilities と同じ方式）。形状は種類ごとに共有する
 * 簡単な箱・円柱で、色で種類が分かるようにする。向きはデータにないため、
 * 一番近い道路の方を向ける（NearestRoadIndex）。
 *
 * 件数は合計約2万件だが、表示は半径700m以内・タイル単位なので、描画命令は
 * 近傍タイル数×種類数程度に収まる。低画質では detailRadius（500m）で切れる。
 */
import * as THREE from 'three'
import { loadJsonCached } from './dataCache.ts'
import type { RoadNetwork } from '@shutoko/shared'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFrontRect, type FrontDir, sortByDistance, showTile } from './frontFilter.ts'

const TILE = 500
const VIEW_DIST = 700

/** 種類ごとの形状（幅, 高さ, 奥行き, 色, 円柱か）。k は extract_poi.py と同じ並び */
const STYLES: [number, number, number, number, boolean?][] = [
  [0.45, 1.1, 0.35, 0xc8102e], // 0 郵便ポスト: 赤
  [1.8, 0.45, 0.55, 0x8b5a2b], // 1 ベンチ: 茶
  [1.1, 1.85, 0.7, 0xc0272d], // 2 自販機: 赤（実物は色々あるが代表色）
  [0.5, 0.9, 0.5, 0x29abe2, true], // 3 水飲み場: 水色の円柱
  [2.2, 0.9, 0.6, 0x44506a], // 4 駐輪場: ラック風の箱
  [1.6, 1.1, 0.4, 0xe60012], // 5 シェアサイクル: 赤い看板
  [0.8, 1.5, 0.5, 0x123a6e], // 6 ATM: 紺
  [0.45, 0.7, 0.45, 0x2e7a3a, true], // 7 ゴミ箱: 緑の円柱
  [0.25, 2.6, 0.25, 0x37474f], // 8 時計: 柱
  [2.4, 0.7, 2.4, 0x7fc4e8, true], // 9 噴水: 水色の円盤
  [0.5, 1.6, 0.15, 0xf2c200], // 10 タクシー乗り場: 黄色い標識
  [0.6, 1.3, 0.4, 0x009944], // 11 充電スタンド: 緑
  [1.2, 1.0, 0.7, 0x0e7a8a], // 12 リサイクル: 青緑の箱
  [0.9, 2.2, 0.9, 0x1a7a4a], // 13 公衆電話: 緑のボックス
  [2.6, 2.3, 1.4, 0x6a6f76], // 14 シェルター: グレーの小屋
  [1.6, 1.8, 0.5, 0xe87722], // 15 宅配ロッカー: 橙
  [1.8, 1.8, 0.5, 0x44506a], // 16 コインロッカー
  [2.0, 0.15, 1.2, 0x333a44], // 17 バイク駐車場: 地面の枠風
  [0.7, 1.8, 0.15, 0x1d4e9e], // 18 駐車場入口: 青いP標識
  [0.45, 2.4, 0.12, 0x2e7a3a], // 19 バス停: 緑の標識柱
  [0.5, 1.2, 0.35, 0xe60012], // 20 AED: 赤
  [0.35, 0.7, 0.35, 0xc8102e, true], // 21 消火栓: 赤い円柱
  [1.6, 2.4, 1.6, 0x9ec4ea], // 22 エレベーター: ガラス風の箱
  [0.8, 2.2, 0.1, 0xe87722], // 23 カーブミラー: 橙の板
  [0.4, 3.2, 0.4, 0x37474f], // 24 速度取締カメラ: 柱
  [0.45, 2.4, 0.12, 0x0e7a8a], // 25 都電停留場: 青緑の標識柱
  [0.12, 6, 0.12, 0xb0b6bc], // 26 旗竿
  [0.3, 0.8, 0.3, 0x29abe2, true], // 27 水栓
  [0.4, 1.4, 0.3, 0xe60012], // 28 非常電話: 赤
]

interface Item {
  x: number
  y: number
  z: number
  yaw: number
  k: number
}

interface Tile {
  cx: number
  cz: number
  group: THREE.Group
  items: Item[]
  built: boolean
}

export class PoiProps {
  readonly group = new THREE.Group()
  private tiles: Tile[] = []
  private pendingWorkCount = 0
  private geos = new Map<number, THREE.BufferGeometry>()
  private mats = new Map<number, THREE.MeshStandardMaterial>()

  private constructor(items: Item[]) {
    const byTile = new Map<string, { tx: number; tz: number; items: Item[] }>()
    for (const it of items) {
      const tx = Math.floor(it.x / TILE)
      const tz = Math.floor(it.z / TILE)
      const key = `${tx}_${tz}`
      let entry = byTile.get(key)
      if (!entry) byTile.set(key, (entry = { tx, tz, items: [] }))
      entry.items.push(it)
    }
    for (const { tx, tz, items: list } of byTile.values()) {
      const group = new THREE.Group()
      group.visible = false
      this.group.add(group)
      this.tiles.push({ cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items: list, built: false })
    }
  }

  private geoFor(k: number): THREE.BufferGeometry {
    let geo = this.geos.get(k)
    if (!geo) {
      const [w, h, d, , cyl] = STYLES[k] ?? STYLES[1]
      geo = cyl
        ? new THREE.CylinderGeometry(w / 2, w / 2, h, 10).translate(0, h / 2, 0)
        : new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0)
      this.geos.set(k, geo)
    }
    return geo
  }

  private matFor(k: number): THREE.MeshStandardMaterial {
    let mat = this.mats.get(k)
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ color: STYLES[k]?.[3] ?? 0x888888, roughness: 0.7 })
      this.mats.set(k, mat)
    }
    return mat
  }

/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    return this.tiles.filter((t) => t.built).length
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    let budget = 12
    this.pendingWorkCount = 0
    const sorted = sortByDistance(this.tiles, x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        if (!t.built && budget > 0) {
          this.buildTile(t)
          budget--
        } else if (!t.built) {
          this.pendingWorkCount++
        }
      } else {
        showTile(this.group, t.group, false)
        if (t.built && d > view + 500) this.disposeTile(t)
      }
    }
  }

  private buildTile(tile: Tile): void {
    tile.built = true
    const byKind = new Map<number, Item[]>()
    for (const it of tile.items) {
      let list = byKind.get(it.k)
      if (!list) byKind.set(it.k, (list = []))
      list.push(it)
    }
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)
    for (const [k, list] of byKind) {
      const mesh = new THREE.InstancedMesh(this.geoFor(k), this.matFor(k), list.length)
      list.forEach((it, i) => {
        e.set(0, it.yaw, 0)
        q.setFromEuler(e)
        pos.set(it.x, it.y, it.z)
        m.compose(pos, q, scl)
        mesh.setMatrixAt(i, m)
      })
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      tile.group.add(mesh)
    }
  }

  private disposeTile(tile: Tile): void {
    tile.built = false
    // 形状・マテリアルは種類ごとに共有しているので捨てないが、
    // InstancedMesh のインスタンス行列バッファは dispose しないと GPU に残る
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      if (child instanceof THREE.InstancedMesh) child.dispose()
    }
  }

  static async load(
    url: string,
    net: RoadNetwork,
    terrain: Terrain | null,
    /** 出さない種類（バス停 k=19 は BusStops のポール＋名前入り看板に置き換えるため） */
    excludeKinds: number[] = [],
  ): Promise<PoiProps | null> {
    try {
      const data = await loadJsonCached<{ poi: [number, number, number][] }>(url)
      if (!data?.poi?.length) return null
      const roads = new NearestRoadIndex(net)
      const items: Item[] = []
      for (const [x, z, k] of data.poi) {
        if (k < 0 || k >= STYLES.length || excludeKinds.includes(k)) continue
        const road = roads.query(x, z)
        // 道路の方を向ける。道路が遠いもの（公園の中など）は北向き
        const yaw = road && road.dist > 0.5 ? Math.atan2(road.x - x, road.z - z) : 0
        items.push({ x, y: terrain?.sample(x, z) ?? 0, z, yaw, k })
      }
      return items.length ? new PoiProps(items) : null
    } catch {
      return null
    }
  }
}
