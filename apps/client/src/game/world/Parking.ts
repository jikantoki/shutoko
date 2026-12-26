/**
 * コインパーキング等の駐車場表示。データは tools/osm/extract_parking.py が
 * OpenStreetMap の amenity=parking から作る parking/parking.json
 * （面の外形 pts があるものはその形、点だけのものは簡易的な矩形）。
 *
 * 読み込みは全域一括ではなく、1kmデータタイル（parking/parking-tiles/）を
 * プレイヤー近傍だけ取得して配置し、離れたら捨てる（pointTiles.ts）。
 * manifest が無い古いデータでは全域JSONを疑似タイル1枚として読む。
 * 配置計画（道路への向き・看板位置・地形高さ）はデータタイルが来たときに
 * その分だけ行い、400m内部タイルのジオメトリは表示範囲に入ってから作る。
 * データタイルが破棄されたら、その由来の配置だけを内部タイルから外し、
 * 構築済みならジオメトリを捨てて再構築対象にする。同じデータタイルの
 * 再追加は置換として扱い、表示件数と利用可能な駐車場数を一致させる。
 * 構築に失敗したタイルは完了扱いにせず、残件に数えて次回再試行する。
 *
 * 地面にアスファルト面と白線（外周＋駐車枠）を描き、枠の奥側には
 * 車輪止め（K8、2026-12-26。枠ごとに2個、parkingBays.ts）を置く。
 * 車輪止めは中画質相当（detail半径700m以上）・220m以内だけ出し、
 * 400mタイルあたり800個が上限。道路側の縁に
 * 会社ごとの看板（タイムズ・三井のリパーク等、判別できないものは一般的なP看板）を立てる。
 * 駐車場の実名（「タイムズ神田駅前」等）は看板の下の名前プレートで出す。
 * 名前ごとに絵が違うため、タイルごとのアトラスで近くの分だけ作って捨てる
 * （Shops の実店舗名プレートと同じ方式）。名前がない・「駐車場」だけの
 * ものはプレートを出さず、会社看板・P看板だけになる。長い名前は文字を
 * 小さくし、それでも収まらなければ「…」で省略する。
 * 面は地形の高さに沿わせ、道路・建物と重なる部分はそのまま下に隠れる
 * （立体・地下・屋上駐車場はデータ生成側で除いてある）。
 */
import * as THREE from 'three'
import { showTile, sortByDistance } from './frontFilter.ts'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import type { RoadNetwork } from '@shutoko/shared'
import {
  drawSignNamePlate,
  parkingCompanyOf,
  parkingPlateColors,
  parkingSignTexture,
  type ParkingCompany,
} from './textures.ts'
import type { Terrain } from './Terrain.ts'
import { atlasLayout, retainedMargin } from './textureMemory.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import {
  capWheelStops,
  planParkingBays,
  planWheelStops,
  WHEEL_STOP_MIN_RADIUS,
  WHEEL_STOP_VIEW_DIST,
  type WheelStop,
} from './parkingBays.ts'

interface Lot {
  x: number
  z: number
  name: string
  op: string
  pts?: number[]
}

const TILE = 400
const VIEW_DIST = { ground: 700, sign: 900 }
/** データタイルの取得は表示半径＋この余裕、保持は取得半径＋600m */
const FETCH_MARGIN = 300
const RETAIN_MARGIN = 600

/** 実名プレートのアトラス（Shops と同じ1コマ320×40、6列・最大24行。行数は実件数、低画質は半解像度） */
const NAME_VIEW_DIST = 600
const NAME_CELL_W = 320
const NAME_CELL_H = 40
const NAME_COLS = 6
const NAME_ROWS = 24
const NAME_PER_ATLAS = NAME_COLS * NAME_ROWS

interface NamePlace {
  x: number
  y: number
  z: number
  ox: number
  oz: number
  name: string
  company: ParkingCompany
}

interface NameChunk {
  places: NamePlace[]
  mesh: THREE.Mesh | null
  texture: THREE.CanvasTexture | null
  material: THREE.MeshStandardMaterial | null
}

/** 配置計画済みの駐車場1件（ジオメトリ構築に必要な分だけ持つ） */
interface PlannedLot {
  /** 由来データタイルキー（破棄時にこの分だけ外す） */
  dataKey: string
  cx: number
  cz: number
  /** 外形 [x, y, z]（y は地形高さ込み） */
  ring: [number, number, number][]
  sign: { x: number; y: number; z: number; ox: number; oz: number; company: ParkingCompany }
  /** 実名プレートに出す名前（一般名だけ・無名は null） */
  name: string | null
}

interface ParkingTile {
  cx: number
  cz: number
  group: THREE.Group
  items: PlannedLot[]
  chunks: NameChunk[]
  built: boolean
}

export class Parking {
  readonly group = new THREE.Group()
  private tiles = new Map<string, ParkingTile>()
  private pendingWorkCount = 0
  private roads: NearestRoadIndex
  private terrain: Terrain | null
  private resident: PointTileResident<{ lots: Lot[] }>
  /** 配置済みの由来データタイルキー（再追加を置換にするため） */
  private dataKeys = new Set<string>()
  private asphaltMat = new THREE.MeshStandardMaterial({
    color: 0x3a3d42,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  })
  private lineMat = new THREE.LineBasicMaterial({ color: 0xf2f2ee, transparent: true, opacity: 0.9 })
  private postMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 })
  // 車輪止め（K8）。色はインスタンス色で付けるため白地（コンクリート灰・一部黄）
  private wheelStopMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 })
  private signMats = new Map<ParkingCompany, THREE.MeshStandardMaterial>()

  private constructor(source: PointTileSource, net: RoadNetwork, terrain: Terrain | null) {
    this.roads = new NearestRoadIndex(net)
    this.terrain = terrain
    this.resident = new PointTileResident<{ lots: Lot[] }>(
      source,
      (key, data) => this.addDataTile(key, data),
      (key) => this.removeDataTile(key),
    )
  }

  /** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount + this.resident.pendingWork
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    let n = 0
    for (const t of this.tiles.values()) if (t.built) n++
    return n
  }

  /** メモリ計測用: 保持している実名プレートのアトラス枚数 */
  get nameAtlasCount(): number {
    let n = 0
    for (const t of this.tiles.values()) n += t.chunks.filter((c) => c.texture !== null).length
    return n
  }

  update(x: number, z: number, radius: number): void {
    // 子の表示は看板900mが上限（radius が大きくてもそれ以上は出ない）ため、
    // 取得半径もその上限を基準にする
    const view = Math.min(radius, VIEW_DIST.sign)
    this.resident.update(x, z, view + FETCH_MARGIN, view + FETCH_MARGIN + RETAIN_MARGIN)
    const nameView = Math.min(radius, NAME_VIEW_DIST)
    let budget = 4
    this.pendingWorkCount = 0
    const sorted = sortByDistance([...this.tiles.values()], x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      showTile(this.group, t.group, d < radius + TILE * 0.71)
      const near = d - TILE * 0.71
      if (t.group.visible) {
        // radius が看板の上限900mより大きくても、見えない遠方の形は作らない
        if (!t.built && near < view) {
          if (budget > 0) {
            this.buildTile(t)
            budget--
            if (!t.built) this.pendingWorkCount++
          } else {
            this.pendingWorkCount++
          }
        }
        if (t.built) {
          for (const child of t.group.children) {
            const dist = child.userData.viewDist as number | undefined
            const minRadius = child.userData.minRadius as number | undefined
            child.visible = (dist === undefined || near < Math.min(radius, dist))
              && (minRadius === undefined || radius >= minRadius)
          }
          if (near < nameView) {
            for (const chunk of t.chunks) {
              if (!chunk.mesh && budget > 0) {
                this.buildNameChunk(t, chunk)
                budget--
                if (!chunk.mesh) this.pendingWorkCount++
              } else if (!chunk.mesh) {
                this.pendingWorkCount++
              }
            }
          }
        }
      }
      if (near > nameView + retainedMargin(300)) {
        for (const chunk of t.chunks) this.disposeNameChunk(t, chunk)
      }
      if (t.built && near > view + retainedMargin(500)) this.disposeTileGeometry(t)
    }
  }

  private groundY(x: number, z: number): number {
    return (this.terrain?.sample(x, z) ?? 0) + 0.04
  }

  /** データタイル1枚分を配置計画して内部タイルへ足す（再追加は置換） */
  private addDataTile(key: string, data: { lots: Lot[] }): void {
    if (this.dataKeys.has(key)) this.removeDataTile(key)
    this.dataKeys.add(key)
    const affected = new Set<ParkingTile>()
    for (const lot of data?.lots ?? []) {
      if (!Number.isFinite(lot.x) || !Number.isFinite(lot.z)) continue
      const tx = Math.floor(lot.x / TILE)
      const tz = Math.floor(lot.z / TILE)
      const tileKey = `${tx}_${tz}`
      let tile = this.tiles.get(tileKey)
      if (!tile) {
        const group = new THREE.Group()
        group.visible = false
        tile = { cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group, items: [], chunks: [], built: false }
        this.tiles.set(tileKey, tile)
      }
      tile.items.push(this.planLot(lot, key))
      affected.add(tile)
    }
    // 構築済みタイルは形が古くなるので捨てて再構築対象にする
    for (const tile of affected) if (tile.built) this.disposeTileGeometry(tile)
  }

  /** データタイル1枚分の配置を内部タイルから外す */
  private removeDataTile(key: string): void {
    this.dataKeys.delete(key)
    for (const [tileKey, tile] of [...this.tiles]) {
      if (!tile.items.some((it) => it.dataKey === key)) continue
      tile.items = tile.items.filter((it) => it.dataKey !== key)
      if (tile.items.length === 0) {
        this.disposeTileGeometry(tile)
        this.group.remove(tile.group)
        this.tiles.delete(tileKey)
      } else if (tile.built) {
        this.disposeTileGeometry(tile)
      }
    }
  }

  /** 駐車場1件の配置計画（外形・看板位置・向き・実名） */
  private planLot(lot: Lot, dataKey: string): PlannedLot {
    const road = this.roads.query(lot.x, lot.z)
    // 面の外形。点だけの場合は道路に沿った12×8mの矩形にする
    let ringXZ: [number, number][]
    if (lot.pts && lot.pts.length >= 6) {
      ringXZ = []
      for (let i = 0; i < lot.pts.length; i += 2) ringXZ.push([lot.pts[i], lot.pts[i + 1]])
    } else {
      const dx = road?.dx ?? 1
      const dz = road?.dz ?? 0
      const hw = 6
      const hd = 4
      ringXZ = [
        [lot.x - dx * hw + dz * hd, lot.z - dz * hw - dx * hd],
        [lot.x + dx * hw + dz * hd, lot.z + dz * hw - dx * hd],
        [lot.x + dx * hw - dz * hd, lot.z + dz * hw + dx * hd],
        [lot.x - dx * hw - dz * hd, lot.z - dz * hw + dx * hd],
      ]
    }
    // 看板: 一番近い道路側の縁に、道路の方を向けて立てる
    let sx = lot.x
    let sz = lot.z
    let ox = 0
    let oz = 1
    if (road && road.dist > 0.5) {
      ox = (road.x - lot.x) / road.dist
      oz = (road.z - lot.z) / road.dist
      // 重心から道路方向へ、面の縁あたりまで寄せる（道路には出さない）
      const reach = Math.min(road.dist - 3, 18)
      if (reach > 0) {
        sx = lot.x + ox * reach
        sz = lot.z + oz * reach
      }
    }
    const company = parkingCompanyOf(lot.name, lot.op)
    // 実名プレート（名前があり、「駐車場」等の一般名だけでないもの）
    const lotName = (lot.name ?? '').trim()
    const name =
      lotName && !/^(駐車場|パーキング|コインパーキング|parking)$/i.test(lotName.replace(/[\s　]/g, ''))
        ? lotName
        : null
    return {
      dataKey,
      cx: lot.x,
      cz: lot.z,
      ring: ringXZ.map(([x, z]) => [x, this.groundY(x, z), z]),
      sign: { x: sx, y: this.groundY(sx, sz), z: sz, ox, oz, company },
      name,
    }
  }

  private signMatOf(company: ParkingCompany): THREE.MeshStandardMaterial {
    let mat = this.signMats.get(company)
    if (!mat) {
      const tex = parkingSignTexture(company)
      mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.6,
        emissive: 0xffffff,
        emissiveMap: tex,
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
      })
      this.signMats.set(company, mat)
    }
    return mat
  }

  /** 内部タイル1枚分の地面・白線・看板をまとめた形状を作る */
  private buildTile(tile: ParkingTile): void {
    try {
      this.buildTileInner(tile)
      tile.built = true
    } catch (e) {
      // 部分構築を捨てて未構築に戻す（完了扱いにせず次回再試行する）
      console.warn('[駐車場] タイルの構築に失敗', e)
      this.disposeTileGeometry(tile)
    }
  }

  private buildTileInner(tile: ParkingTile): void {
    const namePlaces: NamePlace[] = []
    const positions: number[] = []
    const linePositions: number[] = []
    const signsByCompany = new Map<ParkingCompany, PlannedLot['sign'][]>()
    const wheelStops: Array<WheelStop & { y: number }> = []

    for (const item of tile.items) {
      const ring = item.ring
      // アスファルト面（三角形分割して地形に沿わせる）
      const contour = ring.map(([x, , z]) => new THREE.Vector2(x, z))
      const faces = THREE.ShapeUtils.triangulateShape(contour, [])
      for (const face of faces) {
        for (const idx of face) {
          const [x, y, z] = ring[idx]
          positions.push(x, y, z)
        }
      }
      // 白線: 外周
      const lineY = (x: number, z: number) => this.groundY(x, z) + 0.02
      for (let i = 0; i < ring.length; i++) {
        const [ax, , az] = ring[i]
        const [bx, , bz] = ring[(i + 1) % ring.length]
        linePositions.push(ax, lineY(ax, az), az, bx, lineY(bx, bz), bz)
      }
      // 白線: 一番長い辺に沿って駐車枠（2.5m幅・奥行き5m。面の外に出る枠は描かない）
      let longest = 0
      let edge: [[number, number], [number, number]] | null = null
      for (let i = 0; i < ring.length; i++) {
        const a: [number, number] = [ring[i][0], ring[i][2]]
        const b: [number, number] = [ring[(i + 1) % ring.length][0], ring[(i + 1) % ring.length][2]]
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (len > longest) {
          longest = len
          edge = [a, b]
        }
      }
      if (edge && longest >= 7.5) {
        const [[ax, az], [bx, bz]] = edge
        const dx = (bx - ax) / longest
        const dz = (bz - az) / longest
        // 内向き法線（重心のある方）
        let nx = -dz
        let nz = dx
        if ((item.cx - ax) * nx + (item.cz - az) * nz < 0) {
          nx = -nx
          nz = -nz
        }
        const inRing = (x: number, z: number) => {
          let inside = false
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const xi = ring[i][0]
            const zi = ring[i][2]
            const xj = ring[j][0]
            const zj = ring[j][2]
            if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
          }
          return inside
        }
        const depth = 5
        for (let s = 2.5; s < longest - 1; s += 2.5) {
          const px = ax + dx * s
          const pz = az + dz * s
          const qx = px + nx * depth
          const qz = pz + nz * depth
          if (!inRing(qx, qz)) continue
          linePositions.push(px, lineY(px, pz), pz, qx, lineY(qx, qz), qz)
        }
        // 枠の奥の線
        const ox1 = ax + nx * depth
        const oz1 = az + nz * depth
        const ox2 = bx + nx * depth
        const oz2 = bz + nz * depth
        if (inRing(ox1, oz1) && inRing(ox2, oz2)) {
          linePositions.push(ox1, lineY(ox1, oz1), oz1, ox2, lineY(ox2, oz2), oz2)
        }
      }

      // 車輪止め（K8）: 白線と同じ枠（parkingBays.ts）の奥側に2個ずつ。
      // 奥側は看板方向（最寄り道路への向き）で判定する
      const bays = planParkingBays(ring.map(([x, , z]) => [x, z] as [number, number]), item.cx, item.cz)
      for (const stop of planWheelStops(bays, { x: item.sign.ox, z: item.sign.oz })) {
        wheelStops.push({ ...stop, y: this.groundY(stop.x, stop.z) })
      }

      let list = signsByCompany.get(item.sign.company)
      if (!list) signsByCompany.set(item.sign.company, (list = []))
      list.push(item.sign)
      if (item.name) {
        namePlaces.push({
          x: item.sign.x,
          y: item.sign.y,
          z: item.sign.z,
          ox: item.sign.ox,
          oz: item.sign.oz,
          name: item.name,
          company: item.sign.company,
        })
      }
    }

    if (positions.length) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geo.computeVertexNormals()
      const mesh = new THREE.Mesh(geo, this.asphaltMat)
      mesh.userData.viewDist = VIEW_DIST.ground
      tile.group.add(mesh)
    }
    if (linePositions.length) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3))
      const lines = new THREE.LineSegments(geo, this.lineMat)
      lines.userData.viewDist = VIEW_DIST.ground
      tile.group.add(lines)
    }

    // 看板と支柱（会社ごとにインスタンス化）
    const boardGeo = new THREE.BoxGeometry(1.5, 1.12, 0.08)
    const postGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3(1, 1, 1)
    const identity = new THREE.Quaternion()
    for (const [company, list] of signsByCompany) {
      const boards = new THREE.InstancedMesh(boardGeo, this.signMatOf(company), list.length)
      const posts = new THREE.InstancedMesh(postGeo, this.postMat, list.length)
      list.forEach((s, i) => {
        // 板の正面（ローカル+z）を道路の方へ向ける
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(s.ox, s.oz))
        pos.set(s.x, s.y + 2.2, s.z)
        m.compose(pos, q, scl)
        boards.setMatrixAt(i, m)
        pos.set(s.x, s.y + 1.3, s.z)
        m.compose(pos, identity, scl)
        posts.setMatrixAt(i, m)
      })
      boards.instanceMatrix.needsUpdate = true
      posts.instanceMatrix.needsUpdate = true
      boards.computeBoundingSphere()
      posts.computeBoundingSphere()
      boards.userData.viewDist = VIEW_DIST.sign
      posts.userData.viewDist = VIEW_DIST.sign
      tile.group.add(boards, posts)
    }
    // 車輪止め（K8）: 55×13×15cm のコンクリート塊を枠方向へ平行に置く。
    // 中画質相当・近距離だけ（userData の viewDist/minRadius で update が切る）
    const cappedStops = capWheelStops(wheelStops)
    if (cappedStops.length) {
      const stopGeo = new THREE.BoxGeometry(0.55, 0.13, 0.15).translate(0, 0.065, 0)
      const stopsMesh = new THREE.InstancedMesh(stopGeo, this.wheelStopMat, cappedStops.length)
      const col = new THREE.Color()
      cappedStops.forEach((stop, i) => {
        // ローカル+X（長辺）を枠の辺方向 (dx,dz) へ向ける
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-stop.dz, stop.dx))
        pos.set(stop.x, stop.y, stop.z)
        m.compose(pos, q, scl)
        stopsMesh.setMatrixAt(i, m)
        // ほとんどコンクリート灰、一部は黄塗り（priority 由来で決定的）
        if (stop.priority < 0.15) col.setHex(0xc9a227)
        else col.setScalar(0.62 + stop.priority * 0.25)
        stopsMesh.setColorAt(i, col)
      })
      stopsMesh.instanceMatrix.needsUpdate = true
      if (stopsMesh.instanceColor) stopsMesh.instanceColor.needsUpdate = true
      stopsMesh.computeBoundingSphere()
      stopsMesh.userData.viewDist = WHEEL_STOP_VIEW_DIST
      stopsMesh.userData.minRadius = WHEEL_STOP_MIN_RADIUS
      tile.group.add(stopsMesh)
    }
    // boardGeo / postGeo は会社数ぶんの InstancedMesh で共有する。
    // 破棄時は disposeTileGeometry が子の geometry を捨てる（共有分は
    // 二重 dispose になるが three.js では無害）
    for (let i = 0; i < namePlaces.length; i += NAME_PER_ATLAS) {
      tile.chunks.push({ places: namePlaces.slice(i, i + NAME_PER_ATLAS), mesh: null, texture: null, material: null })
    }
  }

  /** 内部タイルのジオメトリと実名アトラスを捨てる（配置計画は残す） */
  private disposeTileGeometry(tile: ParkingTile): void {
    for (const chunk of tile.chunks) this.disposeNameChunk(tile, chunk)
    tile.chunks = []
    for (const child of [...tile.group.children]) {
      tile.group.remove(child)
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) child.geometry.dispose()
      if (child instanceof THREE.InstancedMesh) child.dispose()
    }
    tile.built = false
  }

  /** 駐車場の実名プレートのアトラス1枚と、その板をまとめた形状を作る */
  private buildNameChunk(tile: ParkingTile, chunk: NameChunk): void {
    try {
      this.buildNameChunkInner(tile, chunk)
    } catch (e) {
      // 失敗したら未構築のまま残し、次回再試行する（部分生成物は捨てる）
      console.warn('[駐車場] 実名プレートの構築に失敗', e)
      this.disposeNameChunk(tile, chunk)
      chunk.texture?.dispose()
      chunk.material?.dispose()
      chunk.mesh = null
      chunk.texture = null
      chunk.material = null
    }
  }

  private buildNameChunkInner(tile: ParkingTile, chunk: NameChunk): void {
    const layout = atlasLayout(chunk.places.length, NAME_COLS, NAME_ROWS, NAME_CELL_W, NAME_CELL_H)
    const canvas = document.createElement('canvas')
    canvas.width = layout.width
    canvas.height = layout.height
    const ctx = canvas.getContext('2d')!
    ctx.scale(layout.factor, layout.factor)
    chunk.places.forEach((p, i) => {
      const cx = (i % NAME_COLS) * NAME_CELL_W
      const cy = Math.floor(i / NAME_COLS) * NAME_CELL_H
      const { bg, fg } = parkingPlateColors(p.company)
      drawSignNamePlate(ctx, cx, cy, NAME_CELL_W, NAME_CELL_H, p.name, bg, fg)
    })
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = 4
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      roughness: 0.6,
      emissive: 0xffffff,
      emissiveMap: texture,
      emissiveIntensity: 0.35,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    const n = chunk.places.length
    const pos = new Float32Array(n * 4 * 3)
    const uv = new Float32Array(n * 4 * 2)
    const idx = new Uint32Array(n * 6)
    chunk.places.forEach((p, i) => {
      // 会社看板（中心2.2m・高さ1.12m）の下に付けるプレート
      const w = 1.5
      const h = 0.3
      const px = p.x + p.ox * 0.02
      const pz = p.z + p.oz * 0.02
      const cy = p.y + 1.46
      const ax = p.oz
      const az = -p.ox
      const corners: [number, number][] = [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ]
      corners.forEach(([along, up], j) => {
        const o = (i * 4 + j) * 3
        pos[o] = px + ax * along
        pos[o + 1] = cy + up
        pos[o + 2] = pz + az * along
      })
      const col = i % NAME_COLS
      const row = Math.floor(i / NAME_COLS)
      const u0 = col / NAME_COLS
      const u1 = (col + 1) / NAME_COLS
      const v1 = 1 - row / layout.rows
      const v0 = 1 - (row + 1) / layout.rows
      const uvs: [number, number][] = [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ]
      uvs.forEach(([u, v], j) => {
        uv[(i * 4 + j) * 2] = u
        uv[(i * 4 + j) * 2 + 1] = v
      })
      const b = i * 4
      idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
    })
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeBoundingSphere()
    const mesh = new THREE.Mesh(geo, material)
    mesh.userData.viewDist = NAME_VIEW_DIST
    tile.group.add(mesh)
    chunk.mesh = mesh
    chunk.texture = texture
    chunk.material = material
  }

  private disposeNameChunk(tile: ParkingTile, chunk: NameChunk): void {
    if (!chunk.mesh) return
    tile.group.remove(chunk.mesh)
    chunk.mesh.geometry.dispose()
    chunk.texture?.dispose()
    chunk.material?.dispose()
    chunk.mesh = null
    chunk.texture = null
    chunk.material = null
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<Parking | null> {
    try {
      const source = PointTileSource.for(url)
      if (source.gated) return null
      // manifest だけ先に読む（タイル本体は update で近傍分だけ取得する。
      // manifest が無い旧形式は疑似タイルとして update 時に読む）。
      // 近傍にデータが無くてもインスタンスは返し、移動先で配置される
      await source.init()
      return new Parking(source, net, terrain)
    } catch {
      return null
    }
  }
}
