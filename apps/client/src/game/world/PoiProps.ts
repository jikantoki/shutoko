/**
 * OSM の小物 POI（ポスト・ベンチ・自販機・バス停など）の実位置表示。
 * データは tools/osm/extract_poi.py が作る facilities/poi.json（[x, z, k] の配列）。
 *
 * 読み込みは全域一括ではなく、1kmデータタイル（facilities/poi-tiles/）を
 * プレイヤー近傍だけ取得して配置し、離れたら捨てる（pointTiles.ts）。
 * manifest が無い古いデータでは全域JSONを疑似タイル1枚として読む。
 * 低画質ゲート対象のため、低画質では load が null を返して何も読まない。
 * 配置計画（向き・地形高さ）はデータタイルが来たときにその分だけ行う。
 *
 * 種類ごとに InstancedMesh を 500m タイル単位で作り、近くのタイルだけ表示して
 * 遠ざかったら捨てる（Props / Facilities と同じ方式）。形状は種類ごとに共有する
 * 簡単な箱・円柱で、色で種類が分かるようにする。向きはデータにないため、
 * 一番近い道路の方を向ける（NearestRoadIndex）。
 * ベンチ（座面・背もたれの板）と駐輪場・シェアサイクル（ラック＋並んだ
 * 自転車）だけは部品を統合した立体形状にする（propShapes.ts。P7）。
 * 低画質では読まない・表示は近傍700m以内なので、中画質以上・近距離のみ。
 *
 * 件数は合計約2万件だが、配置・表示とも近傍だけなので、描画命令は
 * 近傍タイル数×種類数程度に収まる。低画質では detailRadius（500m）で切れる
 * （ただし上記のとおり低画質ではそもそも読まない）。
 */
import * as THREE from 'three'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import type { RoadNetwork } from '@shutoko/shared'
import type { Terrain } from './Terrain.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { inFrontRect, type FrontDir, sortByDistance, showTile } from './frontFilter.ts'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { propPartsForKind, type PropPart } from './propShapes.ts'

const TILE = 500
const VIEW_DIST = 700
/** データタイルの取得は表示半径＋この余裕、保持は取得半径＋600m */
const FETCH_MARGIN = 300
const RETAIN_MARGIN = 600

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
  /** 由来データタイルキー（破棄時にこの分だけ外す） */
  dataKey: string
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
  private tiles = new Map<string, Tile>()
  /** データタイルキー → そのデータが入っている内部タイルキー（破棄時の全走査回避） */
  private byDataTile = new Map<string, Set<string>>()
  /** 直近 update の中心・表示半径（pendingWork をその場で数えるため） */
  private lastX = 0
  private lastZ = 0
  private lastView = -1
  private geos = new Map<number, THREE.BufferGeometry>()
  private mats = new Map<number, THREE.MeshStandardMaterial>()
  private roads: NearestRoadIndex
  private terrain: Terrain | null
  private excludeKinds: Set<number>
  private resident: PointTileResident<{ poi: [number, number, number][] }>

  private constructor(
    source: PointTileSource,
    net: RoadNetwork,
    terrain: Terrain | null,
    excludeKinds: number[],
  ) {
    this.roads = new NearestRoadIndex(net)
    this.terrain = terrain
    this.excludeKinds = new Set(excludeKinds)
    this.resident = new PointTileResident<{ poi: [number, number, number][] }>(
      source,
      (key, data) => this.addDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
  }

  /** データタイル1枚分を配置計画して内部タイルへ足す */
  private addDataTile(key: string, data: { poi: [number, number, number][] }): void {
    if (this.byDataTile.has(key)) return // 二重計画で小物が重ならないように
    const affected = new Set<Tile>()
    const touched = new Set<string>()
    for (const [x, z, k] of data?.poi ?? []) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue
      if (k < 0 || k >= STYLES.length || this.excludeKinds.has(k)) continue
      const road = this.roads.query(x, z)
      // 道路の方を向ける。道路が遠いもの（公園の中など）は北向き
      const yaw = road && road.dist > 0.5 ? Math.atan2(road.x - x, road.z - z) : 0
      const item: Item = { dataKey: key, x, y: this.terrain?.sample(x, z) ?? 0, z, yaw, k }
      const tx = Math.floor(x / TILE)
      const tz = Math.floor(z / TILE)
      const tileKey = `${tx}_${tz}`
      let tile = this.tiles.get(tileKey)
      if (!tile) {
        const group = new THREE.Group()
        group.visible = false
        tile = { cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items: [], built: false }
        this.tiles.set(tileKey, tile)
      }
      tile.items.push(item)
      affected.add(tile)
      touched.add(tileKey)
    }
    this.byDataTile.set(key, touched)
    // 構築済みタイルは形が古くなるので捨てて再構築対象にする
    for (const tile of affected) if (tile.built) this.disposeTile(tile)
  }

  /** データタイル1枚分の配置を内部タイルから外す */
  private removeDataTile(key: string): void {
    const touched = this.byDataTile.get(key)
    this.byDataTile.delete(key)
    if (!touched) return
    for (const tileKey of touched) {
      const tile = this.tiles.get(tileKey)
      if (!tile) continue
      tile.items = tile.items.filter((it) => it.dataKey !== key)
      if (tile.items.length === 0) {
        this.disposeTile(tile)
        this.group.remove(tile.group)
        this.tiles.delete(tileKey)
      } else if (tile.built) {
        this.disposeTile(tile)
      }
    }
  }

  private geoFor(k: number): THREE.BufferGeometry {
    let geo = this.geos.get(k)
    if (!geo) {
      const parts = propPartsForKind(k)
      if (parts) {
        geo = mergedPropGeometry(parts)
      } else {
        const [w, h, d, , cyl] = STYLES[k] ?? STYLES[1]
        geo = cyl
          ? new THREE.CylinderGeometry(w / 2, w / 2, h, 10).translate(0, h / 2, 0)
          : new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0)
      }
      this.geos.set(k, geo)
    }
    return geo
  }

  private matFor(k: number): THREE.MeshStandardMaterial {
    let mat = this.mats.get(k)
    if (!mat) {
      // 立体形状（ベンチ・駐輪場・シェアサイクル）は部品ごとの頂点色で描く
      mat = propPartsForKind(k)
        ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 })
        : new THREE.MeshStandardMaterial({ color: STYLES[k]?.[3] ?? 0x888888, roughness: 0.7 })
      this.mats.set(k, mat)
    }
    return mat
  }

  /** 最終処理ダイアログ用: まだ生成できていないタイル数＋取得中 */
  get pendingWork(): number {
    // update の間に計画が終わった分も数に入れるため、その場で数える
    let work = this.resident.pendingWork
    if (this.lastView < 0) return work
    for (const t of this.tiles.values()) {
      if (t.built) continue
      const d = Math.hypot(t.cx - this.lastX, t.cz - this.lastZ) - TILE * 0.71
      if (d < this.lastView) work++
    }
    return work
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.built) n++
    return n
  }

  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    const view = Math.min(radius, VIEW_DIST)
    this.lastX = x
    this.lastZ = z
    this.lastView = view
    this.resident.update(x, z, view + FETCH_MARGIN, view + FETCH_MARGIN + RETAIN_MARGIN)
    let budget = 12
    const sorted = sortByDistance([...this.tiles.values()], x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z) - TILE * 0.71
      if (d < view) {
        showTile(this.group, t.group, inFrontRect(t.cx, t.cz, TILE / 2, x, z, front, 250))
        if (!t.built && budget > 0) {
          try {
            this.buildTile(t)
          } catch (e) {
            this.disposeTile(t) // 部分生成を捨てて未生成に戻す
            throw e
          }
          budget--
        }
      } else {
        showTile(this.group, t.group, false)
        if (t.built && d > view + 500) this.disposeTile(t)
      }
    }
  }

  private buildTile(tile: Tile): void {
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
    // 全部作れてから built にする（途中で失敗したら未生成として残し、
    // 次の update で作り直せるようにする）
    tile.built = true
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
      const source = PointTileSource.for(url)
      // 低画質ゲート対象（poi.json）は manifest も読まずに null
      if (source.gated) return null
      // manifest だけ先に読む（タイル本体は update で近傍分だけ取得する。
      // manifest が無い旧形式は疑似タイルとして update 時に読む）。
      // 近傍にデータが無くてもインスタンスは返し、移動先で配置される
      await source.init()
      return new PoiProps(source, net, terrain, excludeKinds)
    } catch {
      return null
    }
  }
}

/**
 * 部品仕様（propShapes.ts）を 1 つのジオメトリに統合する。
 * 部品ごとに頂点色を焼き、種類ごとに共有して InstancedMesh で出すため、
 * 部品数が増えても描画命令は種類×タイルのまま増えない。
 */
function mergedPropGeometry(parts: readonly PropPart[]): THREE.BufferGeometry {
  const geos: THREE.BufferGeometry[] = []
  const color = new THREE.Color()
  for (const part of parts) {
    const geo = part.kind === 'cyl'
      ? new THREE.CylinderGeometry(part.sx / 2, part.sx / 2, part.sy, 10)
      : new THREE.BoxGeometry(part.sx, part.sy, part.sz)
    geo.rotateX(part.rx ?? 0)
    geo.rotateY(part.ry ?? 0)
    geo.rotateZ(part.rz ?? 0)
    geo.translate(part.x, part.y, part.z)
    color.setHex(part.color)
    const n = geo.getAttribute('position').count
    const colors = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      colors[i * 3] = color.r
      colors[i * 3 + 1] = color.g
      colors[i * 3 + 2] = color.b
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geos.push(geo)
  }
  const merged = mergeGeometries(geos, false)
  for (const g of geos) g.dispose()
  if (!merged) throw new Error('小物POIの形状統合に失敗')
  return merged
}
