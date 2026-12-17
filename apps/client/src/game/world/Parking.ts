/**
 * コインパーキング等の駐車場表示。データは tools/osm/extract_parking.py が
 * OpenStreetMap の amenity=parking から作る parking/parking.json
 * （面の外形 pts があるものはその形、点だけのものは簡易的な矩形）。
 *
 * 地面にアスファルト面と白線（外周＋駐車枠）を描き、道路側の縁に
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
import { loadJsonCached } from './dataCache.ts'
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

interface Lot {
  x: number
  z: number
  name: string
  op: string
  pts?: number[]
}

const TILE = 400
const VIEW_DIST = { ground: 700, sign: 900 }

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

interface ParkingTile {
  cx: number
  cz: number
  group: THREE.Group
  chunks: NameChunk[]
}

export class Parking {
  readonly group = new THREE.Group()
  private tiles: ParkingTile[] = []
  private pendingWorkCount = 0

/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  /** メモリ計測用: 形を作って保持しているタイル数 */
  get retainedTileCount(): number {
    return this.tiles.filter((t) => t.group.children.length > 0).length
  }

  /** メモリ計測用: 保持している実名プレートのアトラス枚数 */
  get nameAtlasCount(): number {
    return this.tiles.reduce((n, t) => n + t.chunks.filter((c) => c.texture !== null).length, 0)
  }

  update(x: number, z: number, radius: number): void {
    const nameView = Math.min(radius, NAME_VIEW_DIST)
    let budget = 4
    this.pendingWorkCount = 0
    const sorted = sortByDistance(this.tiles, x, z)
    for (const t of sorted) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      showTile(this.group, t.group, d < radius + TILE * 0.71)
      const near = d - TILE * 0.71
      if (t.group.visible) {
        for (const child of t.group.children) {
          const dist = child.userData.viewDist as number | undefined
          child.visible = dist === undefined || near < Math.min(radius, dist)
        }
        if (near < nameView) {
          for (const chunk of t.chunks) {
            if (!chunk.mesh && budget > 0) {
              this.buildNameChunk(t, chunk)
              budget--
            } else if (!chunk.mesh) {
              this.pendingWorkCount++
            }
          }
        }
      }
      if (near > nameView + retainedMargin(300)) {
        for (const chunk of t.chunks) this.disposeNameChunk(t, chunk)
      }
    }
  }

  /** 駐車場の実名プレートのアトラス1枚と、その板をまとめた形状を作る */
  private buildNameChunk(tile: ParkingTile, chunk: NameChunk): void {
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

  private constructor(lots: Lot[], net: RoadNetwork, terrain: Terrain | null) {
    const roads = new NearestRoadIndex(net)
    const groundY = (x: number, z: number) => (terrain?.sample(x, z) ?? 0) + 0.04

    // タイルごとに地面（アスファルト＋白線）を1つの形状へまとめる
    const byTile = new Map<string, { tx: number; tz: number; lots: Lot[] }>()
    for (const lot of lots) {
      const tx = Math.floor(lot.x / TILE)
      const tz = Math.floor(lot.z / TILE)
      const key = `${tx}_${tz}`
      let entry = byTile.get(key)
      if (!entry) byTile.set(key, (entry = { tx, tz, lots: [] }))
      entry.lots.push(lot)
    }

    const asphaltMat = new THREE.MeshStandardMaterial({
      color: 0x3a3d42,
      roughness: 0.95,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    })
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf2f2ee, transparent: true, opacity: 0.9 })
    const postMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.6, metalness: 0.5 })
    const signMats = new Map<ParkingCompany, THREE.MeshStandardMaterial>()
    const signMatOf = (company: ParkingCompany) => {
      let mat = signMats.get(company)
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
        signMats.set(company, mat)
      }
      return mat
    }

    for (const { tx, tz, lots: tileLots } of byTile.values()) {
      const tileGroup = new THREE.Group()
      this.group.add(tileGroup)
      const tile: ParkingTile = { cx: (tx + 0.5) * TILE, cz: (tz + 0.5) * TILE, group: tileGroup, chunks: [] }
      this.tiles.push(tile)
      const namePlaces: NamePlace[] = []

      const positions: number[] = []
      const linePositions: number[] = []
      const signsByCompany = new Map<ParkingCompany, { x: number; y: number; z: number; ox: number; oz: number }[]>()

      for (const lot of tileLots) {
        // 面の外形。点だけの場合は道路に沿った12×8mの矩形にする
        let ring: [number, number][]
        if (lot.pts && lot.pts.length >= 6) {
          ring = []
          for (let i = 0; i < lot.pts.length; i += 2) ring.push([lot.pts[i], lot.pts[i + 1]])
        } else {
          const road = roads.query(lot.x, lot.z)
          const dx = road?.dx ?? 1
          const dz = road?.dz ?? 0
          const hw = 6
          const hd = 4
          ring = [
            [lot.x - dx * hw + dz * hd, lot.z - dz * hw - dx * hd],
            [lot.x + dx * hw + dz * hd, lot.z + dz * hw - dx * hd],
            [lot.x + dx * hw - dz * hd, lot.z + dz * hw + dx * hd],
            [lot.x - dx * hw - dz * hd, lot.z - dz * hw + dx * hd],
          ]
        }
        // アスファルト面（三角形分割して地形に沿わせる）
        const contour = ring.map(([x, z]) => new THREE.Vector2(x, z))
        const faces = THREE.ShapeUtils.triangulateShape(contour, [])
        for (const face of faces) {
          for (const idx of face) {
            const [x, z] = ring[idx]
            positions.push(x, groundY(x, z), z)
          }
        }
        // 白線: 外周
        const lineY = (x: number, z: number) => groundY(x, z) + 0.02
        for (let i = 0; i < ring.length; i++) {
          const [ax, az] = ring[i]
          const [bx, bz] = ring[(i + 1) % ring.length]
          linePositions.push(ax, lineY(ax, az), az, bx, lineY(bx, bz), bz)
        }
        // 白線: 一番長い辺に沿って駐車枠（2.5m幅・奥行き5m。面の外に出る枠は描かない）
        let longest = 0
        let edge: [[number, number], [number, number]] | null = null
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]
          const b = ring[(i + 1) % ring.length]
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
          if ((lot.x - ax) * nx + (lot.z - az) * nz < 0) {
            nx = -nx
            nz = -nz
          }
          const inRing = (x: number, z: number) => {
            let inside = false
            for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
              const [xi, zi] = ring[i]
              const [xj, zj] = ring[j]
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

        // 看板: 一番近い道路側の縁に、道路の方を向けて立てる
        const road = roads.query(lot.x, lot.z)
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
        let list = signsByCompany.get(company)
        if (!list) signsByCompany.set(company, (list = []))
        list.push({ x: sx, y: groundY(sx, sz), z: sz, ox, oz })
        // 実名プレート（名前があり、「駐車場」等の一般名だけでないもの）
        const lotName = (lot.name ?? '').trim()
        if (lotName && !/^(駐車場|パーキング|コインパーキング|parking)$/i.test(lotName.replace(/[\s　]/g, ''))) {
          namePlaces.push({ x: sx, y: groundY(sx, sz), z: sz, ox, oz, name: lotName, company })
        }
      }

      if (positions.length) {
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
        geo.computeVertexNormals()
        const mesh = new THREE.Mesh(geo, asphaltMat)
        mesh.userData.viewDist = VIEW_DIST.ground
        tileGroup.add(mesh)
      }
      if (linePositions.length) {
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3))
        const lines = new THREE.LineSegments(geo, lineMat)
        lines.userData.viewDist = VIEW_DIST.ground
        tileGroup.add(lines)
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
        const boards = new THREE.InstancedMesh(boardGeo, signMatOf(company), list.length)
        const posts = new THREE.InstancedMesh(postGeo, postMat, list.length)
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
        tileGroup.add(boards, posts)
      }
      for (let i = 0; i < namePlaces.length; i += NAME_PER_ATLAS) {
        tile.chunks.push({ places: namePlaces.slice(i, i + NAME_PER_ATLAS), mesh: null, texture: null, material: null })
      }
    }
  }

  static async load(url: string, net: RoadNetwork, terrain: Terrain | null): Promise<Parking | null> {
    try {
      const data = await loadJsonCached<{ lots: Lot[] }>(url)
      if (!data) return null
      if (!data.lots?.length) return null
      return new Parking(data.lots, net, terrain)
    } catch {
      return null
    }
  }
}
