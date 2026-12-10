/**
 * 道路ネットワークから、見た目（路面・壁・高架・トンネル・橋脚・街灯）を作る。
 *
 * 「1車線分のパーツを道の線に沿って押し出す」考え方:
 *   - 路面 = 道路の断面（幅）を中心線に沿って押し出した帯
 *   - 壁   = 路面の端から上に伸ばした帯
 *   - 高架 = 路面の下にスラブ（床版）と橋脚を足す
 *   - トンネル = 壁を高くして天井を付ける
 *
 * 描画命令を減らすため、1km 四方のタイルごとに1つのメッシュにまとめる。
 *
 * JCT・IC で道路が重なる部分は RoadLayout で整理する（本線に覆われたランプの路面は描かない・
 * 相手の路面に入る壁は作らない・本線とランプの線の間にゼブラ（導流帯）を描く）。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoadNetwork, type Edge } from '@shutoko/shared'
import { GeoBuffer } from './geoBuffer.ts'
import { RoadLayout, WALL_GAP, edgeNormals, type EdgeLayout } from './RoadLayout.ts'
import type { Terrain } from './Terrain.ts'
import { ROAD_TEX_LENGTH, barrierTexture, concreteTexture, lightPoolTexture, laneDashTexture, pierTexture,
  roadTexture, roadRoughnessTexture, sidewalkTexture, sidewalkWidth,
  asphaltNormalTexture, chevronTexture, roadTextureKey, zebraTexture } from './textures.ts'

export const ROAD_TILE = 1000
/**
 * 距離による描き分け（描画命令の数を減らすため。道路は1km四方のタイルごとにメッシュをまとめてある）。
 *   DETAIL_R より遠いタイル … ゼブラ・点線・ガードレール上の金属・矢印板・光だまりを描かない
 *   FAR_R より遠いタイル    … 路面を道路の種類ごとに分けず1つにまとめた模様なしの路面で描き、
 *                              生活道路・施設内の道と街灯の柱を描かない（白線は見えない距離）
 *   REFLECT_R               … 車のボディの映り込みに写す範囲（その先の道路と細かい物は写さない）
 */
const DETAIL_R = 900
const FAR_R = 1600
const REFLECT_R = 700
/** パーツを区切る長さ（m） */
const PIECE_LEN = 150
const SLAB = 1.3 // 高架の床版の厚さ
const PARAPET = 1.0 // 壁の高さ
const TUNNEL_H = 5.5
/** 点線の帯の幅と、点線のくり返しの長さ（m）。textures.ts の laneDashTexture と合わせる */
const DASH_STRIP = 0.7
/** 決定的な 0〜1 の乱数（遮音壁の区間・マンホールの有無など、毎回同じ配置にする） */
function hash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 2654435761) ^ Math.imul(b + 0x85ebca6b, 1597334677) ^ Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}
const DASH_PERIOD = 12

/** 街灯の色 */
const LAMP_WARM = new THREE.Color(2.6, 1.9, 1.1)
const LAMP_WHITE = new THREE.Color(2.2, 2.3, 2.5)
const LAMP_SODIUM = new THREE.Color(2.8, 1.3, 0.35)

class InstanceList {
  matrices: number[] = []
  colors: number[] = []
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private s = new THREE.Vector3()

  add(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, color?: THREE.Color, pitch = 0): void {
    this.e.set(0, yaw, pitch, 'YXZ')
    this.q.setFromEuler(this.e)
    this.p.set(x, y, z)
    this.s.set(sx, sy, sz)
    this.m.compose(this.p, this.q, this.s)
    this.matrices.push(...this.m.elements)
    if (color) this.colors.push(color.r, color.g, color.b)
  }

  get count(): number {
    return this.matrices.length / 16
  }

  toMesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.InstancedMesh | null {
    const n = this.count
    if (n === 0) return null
    const mesh = new THREE.InstancedMesh(geo, mat, n)
    mesh.instanceMatrix.array.set(this.matrices)
    mesh.instanceMatrix.needsUpdate = true
    if (this.colors.length === n * 3) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.colors), 3)
    }
    mesh.computeBoundingSphere()
    return mesh
  }
}

interface TileParts {
  surfaces: Map<string, { geo: GeoBuffer; edge: Edge }>
  walls: GeoBuffer
  rails: GeoBuffer
  zebra: GeoBuffer
  dash: GeoBuffer
  /** 車線が増減する所の、斜めの外側の線 */
  taper: GeoBuffer
  mask: GeoBuffer
  pillars: InstanceList
  poles: InstanceList
  heads: InstanceList
  pools: InstanceList
  tunnelHeads: InstanceList
  tunnelPools: InstanceList
  chevronL: InstanceList
  chevronR: InstanceList
  /** 急カーブの赤いカラー舗装 */
  redPave: GeoBuffer
  /** 下道の交差点の舗装（道路同士のぶつかりを隠す面） */
  junction: GeoBuffer
  /** 交差点の歩道の角（コンクリート） */
  junctionWalk: GeoBuffer
  /** 交差点の横断歩道・停止線 */
  junctionMark: GeoBuffer
  /** 交差点の点字ブロック（横断歩道の両端） */
  junctionTactile: GeoBuffer
  /** 幹線道路の縁石と立体歩道 */
  curb: GeoBuffer
  /** 首都高の遮音壁パネル */
  barrier: GeoBuffer
  /** 橋脚の上の梁（横桁） */
  beams: InstanceList
  /** 橋脚の排水管 */
  pipes: InstanceList
  /** 街灯のアーム（柱から灯具への腕） */
  arms: InstanceList
  /** マンホールの蓋（立体） */
  manholes: InstanceList
  /** 側溝の排水溝の蓋（グレーチング、立体） */
  grates: InstanceList
  /** 首都高の視線誘導標（壁の上の反射板つきポスト） */
  delineators: InstanceList
}

export interface RoadTile {
  key: string
  cx: number
  cz: number
  group: THREE.Group
  /** いま近い・中くらい・遠いのどれで描いているか（-1 = 未設定） */
  lod: number
}

export class RoadBuilder {
  readonly tiles: RoadTile[] = []
  readonly root = new THREE.Group()
  private parts = new Map<string, TileParts>()

  // 共有するマテリアル
  private wallMat: THREE.MeshStandardMaterial
  private railMat: THREE.MeshStandardMaterial
  private poleMat: THREE.MeshStandardMaterial
  private headMat: THREE.MeshBasicMaterial
  private poolMat: THREE.MeshBasicMaterial
  /** トンネルの照明は昼も点いたまま */
  private tunnelHeadMat: THREE.MeshBasicMaterial
  private tunnelPoolMat: THREE.MeshBasicMaterial
  private lightPoolsEnabled: boolean
  private maskMat: THREE.MeshBasicMaterial
  private zebraMat: THREE.MeshStandardMaterial
  /** 本線の実線を隠して、点線を描く帯 */
  private dashMat: THREE.MeshStandardMaterial
  /** 車線の増減で斜めに引く白線 */
  private taperMat = new THREE.MeshStandardMaterial({
    color: 0xe4e4dc,
    roughness: 0.8,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  })
  private junctionMat = new THREE.MeshStandardMaterial({
    color: 0x3d4046,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  private junctionWalkMat = new THREE.MeshStandardMaterial({
    color: 0x9a968c,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  private junctionMarkMat = new THREE.MeshStandardMaterial({
    color: 0xe8e8e0,
    roughness: 0.85,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  })
  private curbMat = new THREE.MeshStandardMaterial({
    map: sidewalkTexture(),
    roughness: 0.95,
    side: THREE.DoubleSide,
  })
  private barrierMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(),
    roughness: 0.55,
    metalness: 0.25,
    envMapIntensity: 0.7,
    side: THREE.DoubleSide,
  })
  private pierMat = new THREE.MeshStandardMaterial({
    map: pierTexture(),
    color: 0xe6e0d2,
    roughness: 0.94,
    envMapIntensity: 0.45,
  })
  private pipeMat = new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 0.6, metalness: 0.4 })
  private manholeMat = new THREE.MeshStandardMaterial({ color: 0x33353a, roughness: 0.55, metalness: 0.55 })
  private grateMat = new THREE.MeshStandardMaterial({ color: 0x2a2b2e, roughness: 0.6, metalness: 0.5 })
  private delineatorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
  private tactileMat = new THREE.MeshStandardMaterial({
    color: 0xc39a1f,
    roughness: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  })
  // 急カーブの赤い舗装は不透明にする（透明パスを避ける。色は従来の
  // 「赤 0x9e3a30 を不透明度0.82でアスファルトに重ねた色」を焼き込んだもの）
  private redPaveMat = new THREE.MeshStandardMaterial({
    color: 0x8e3d35,
    roughness: 0.92,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  })
  /** 重なりの整理結果（プレイヤーの壁の当たり判定にも使う） */
  readonly layout: RoadLayout
  private surfaceMats = new Map<string, THREE.MeshStandardMaterial>()
  /** 遠くの路面（模様なし。色は路面の画像の平均） */
  private farSurfaceMat = new THREE.MeshStandardMaterial({ color: 0x46494e, roughness: 0.95 })
  private farColorSet = false
  /** 映り込みを撮る間だけ隠したもの */
  private hiddenForReflection: THREE.Object3D[] = []
  private boxGeo = new THREE.BoxGeometry(1, 1, 1)
  private poleGeo = new THREE.CylinderGeometry(0.065, 0.11, 1, 7, 1, true)
  private manholeGeo = new THREE.CircleGeometry(0.34, 12).rotateX(-Math.PI / 2)
  private grateGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  private poolGeo: THREE.PlaneGeometry

  private terrain: Terrain | null

  constructor(
    private net: RoadNetwork,
    opts: { lightPools: boolean; terrain?: Terrain | null },
  ) {
    this.terrain = opts.terrain ?? null
    const concrete = concreteTexture()
    this.wallMat = new THREE.MeshStandardMaterial({ map: concrete, color: 0xe3ddd0, roughness: 0.92, envMapIntensity: 0.5, side: THREE.DoubleSide })
    this.poleMat = new THREE.MeshStandardMaterial({ color: 0x8a8f96, roughness: 0.55, metalness: 0.5 })
    this.railMat = new THREE.MeshStandardMaterial({
      color: 0xb9bec6,
      roughness: 0.38,
      metalness: 0.65,
      envMapIntensity: 0.9,
      side: THREE.DoubleSide,
    })
    this.headMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
    this.poolMat = new THREE.MeshBasicMaterial({
      map: lightPoolTexture(),
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    })
    // 掘割の部分だけ地面を消すための型（色は描かず、ステンシルに印を付ける）
    this.maskMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    })
    this.tunnelHeadMat = this.headMat.clone()
    this.tunnelPoolMat = this.poolMat.clone()
    this.lightPoolsEnabled = opts.lightPools
    this.poolGeo = new THREE.PlaneGeometry(1, 1)
    this.poolGeo.rotateX(-Math.PI / 2)
    this.zebraMat = new THREE.MeshStandardMaterial({
      map: zebraTexture(),
      transparent: true,
      roughness: 0.8,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    })
    this.dashMat = new THREE.MeshStandardMaterial({
      map: laneDashTexture(),
      roughness: 0.82,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    })
    this.layout = new RoadLayout(net)
    this.build()
  }

  private tileParts(x: number, z: number): TileParts {
    const key = `${Math.floor(x / ROAD_TILE)}_${Math.floor(z / ROAD_TILE)}`
    let t = this.parts.get(key)
    if (!t) {
      t = {
        surfaces: new Map(),
        walls: new GeoBuffer(),
        rails: new GeoBuffer(),
        zebra: new GeoBuffer(),
        dash: new GeoBuffer(),
        taper: new GeoBuffer(),
        mask: new GeoBuffer(),
        pillars: new InstanceList(),
        poles: new InstanceList(),
        heads: new InstanceList(),
        pools: new InstanceList(),
        tunnelHeads: new InstanceList(),
        tunnelPools: new InstanceList(),
        chevronL: new InstanceList(),
        chevronR: new InstanceList(),
        redPave: new GeoBuffer(),
        junction: new GeoBuffer(),
        junctionWalk: new GeoBuffer(),
        junctionMark: new GeoBuffer(),
        junctionTactile: new GeoBuffer(),
        curb: new GeoBuffer(),
        barrier: new GeoBuffer(),
        beams: new InstanceList(),
        pipes: new InstanceList(),
        arms: new InstanceList(),
        manholes: new InstanceList(),
        grates: new InstanceList(),
        delineators: new InstanceList(),
      }
      this.parts.set(key, t)
    }
    return t
  }

  private surfaceMaterial(e: Edge): THREE.MeshStandardMaterial {
    const key = roadTextureKey(e)
    let m = this.surfaceMats.get(key)
    if (!m) {
      // 交差点で道路が重なったときのチラつき防止に、種類ごとに少し手前に描く
      const ORDER: Record<Edge['kind'], number> = {
        motorway: 0, trunk: -1, primary: -2, secondary: -3, tertiary: -4, residential: -5, service: -6,
      }
      const order = ORDER[e.kind]
      m = new THREE.MeshStandardMaterial({
        map: roadTexture(e),
        // 半濡れアスファルト: 場所で粗さが変わり、街灯やテールランプが路面に伸びて映る
        roughnessMap: roadRoughnessTexture(e),
        roughness: 1.0,
        normalMap: asphaltNormalTexture(),
        normalScale: new THREE.Vector2(0.16, 0.16),
        envMapIntensity: 0.85,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: order,
        polygonOffsetUnits: order,
      })
      this.surfaceMats.set(key, m)
    }
    return m
  }

  private build(): void {
    for (const e of this.net.edges) this.buildEdge(e)
    this.buildJunctions()
    for (const [key, p] of this.parts) {
      const [tx, tz] = key.split('_').map(Number)
      const group = new THREE.Group()
      group.name = `road_${key}`
      const maskGeo = p.mask.toGeometry()
      if (maskGeo) {
        const m = new THREE.Mesh(maskGeo, this.maskMat)
        m.name = 'mask'
        m.renderOrder = -10
        group.add(m)
      }
      const farParts: THREE.BufferGeometry[] = []
      for (const { geo, edge } of p.surfaces.values()) {
        const g = geo.toGeometry()
        if (!g) continue
        const m = new THREE.Mesh(g, this.surfaceMaterial(edge))
        const minor = edge.kind === 'residential' || edge.kind === 'service'
        m.name = minor ? 'minorSurface' : 'surface'
        m.receiveShadow = true
        group.add(m)
        if (!minor) farParts.push(g)
      }
      // 遠くから見る用に、路面を1つにまとめたもの（色は首都高の路面の画像の平均）
      if (farParts.length && !this.farColorSet) {
        const mw = [...p.surfaces.values()].find((v) => v.edge.kind === 'motorway')
        if (mw) {
          this.farColorSet = true
          const img = roadTexture(mw.edge).image as HTMLCanvasElement
          const c = document.createElement('canvas')
          c.width = c.height = 1
          const ctx = c.getContext('2d')
          if (ctx) {
            ctx.drawImage(img, 0, 0, 1, 1)
            const d = ctx.getImageData(0, 0, 1, 1).data
            this.farSurfaceMat.color.setRGB(d[0] / 255, d[1] / 255, d[2] / 255, THREE.SRGBColorSpace)
          }
        }
      }
      if (farParts.length) {
        const merged = mergeGeometries(farParts, false)
        if (merged) {
          const m = new THREE.Mesh(merged, this.farSurfaceMat)
          m.name = 'farSurface'
          m.visible = false
          group.add(m)
        }
      }
      const zebraGeo = p.zebra.toGeometry()
      if (zebraGeo) {
        const m = new THREE.Mesh(zebraGeo, this.zebraMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const dashGeo = p.dash.toGeometry()
      if (dashGeo) {
        const m = new THREE.Mesh(dashGeo, this.dashMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const taperGeo = p.taper.toGeometry()
      if (taperGeo) {
        const m = new THREE.Mesh(taperGeo, this.taperMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const redGeo = p.redPave.toGeometry()
      if (redGeo) {
        const m = new THREE.Mesh(redGeo, this.redPaveMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const walkGeo = p.junctionWalk.toGeometry()
      if (walkGeo) {
        const m = new THREE.Mesh(walkGeo, this.junctionWalkMat)
        m.name = 'surface'
        m.receiveShadow = true
        group.add(m)
      }
      const junctionGeo = p.junction.toGeometry()
      if (junctionGeo) {
        const m = new THREE.Mesh(junctionGeo, this.junctionMat)
        m.name = 'surface'
        m.receiveShadow = true
        group.add(m)
      }
      const markGeo = p.junctionMark.toGeometry()
      if (markGeo) {
        const m = new THREE.Mesh(markGeo, this.junctionMarkMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const curbGeo = p.curb.toGeometry()
      if (curbGeo) {
        const m = new THREE.Mesh(curbGeo, this.curbMat)
        m.name = 'surface'
        m.receiveShadow = true
        m.castShadow = true
        group.add(m)
      }
      const tactileGeo = p.junctionTactile.toGeometry()
      if (tactileGeo) {
        const m = new THREE.Mesh(tactileGeo, this.tactileMat)
        m.name = 'detail'
        m.renderOrder = 1
        group.add(m)
      }
      const barrierGeo = p.barrier.toGeometry()
      if (barrierGeo) {
        const m = new THREE.Mesh(barrierGeo, this.barrierMat)
        m.name = 'barrier'
        m.castShadow = true
        m.receiveShadow = true
        group.add(m)
      }
      const wallGeo = p.walls.toGeometry()
      if (wallGeo) {
        const m = new THREE.Mesh(wallGeo, this.wallMat)
        m.name = 'walls'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const railGeo = p.rails.toGeometry()
      if (railGeo) {
        const m = new THREE.Mesh(railGeo, this.railMat)
        m.name = 'detail'
        group.add(m)
      }
      const pillars = p.pillars.toMesh(this.boxGeo, this.pierMat)
      if (pillars) {
        pillars.castShadow = pillars.receiveShadow = true
        pillars.name = 'pillars'
        group.add(pillars)
      }
      const beams = p.beams.toMesh(this.boxGeo, this.pierMat)
      if (beams) {
        beams.castShadow = beams.receiveShadow = true
        beams.name = 'pillars'
        group.add(beams)
      }
      const pipes = p.pipes.toMesh(this.boxGeo, this.pipeMat)
      if (pipes) {
        pipes.name = 'pillars'
        group.add(pipes)
      }
      const manholes = p.manholes.toMesh(this.manholeGeo, this.manholeMat)
      if (manholes) {
        manholes.name = 'detail'
        manholes.receiveShadow = true
        group.add(manholes)
      }
      const grates = p.grates.toMesh(this.grateGeo, this.grateMat)
      if (grates) {
        grates.name = 'detail'
        group.add(grates)
      }
      const delineators = p.delineators.toMesh(this.boxGeo, this.delineatorMat)
      if (delineators) {
        delineators.name = 'detail'
        group.add(delineators)
      }
      const poles = p.poles.toMesh(this.poleGeo, this.poleMat)
      if (poles) {
        poles.castShadow = true
        poles.name = 'lamp'
        group.add(poles)
      }
      const arms = p.arms.toMesh(this.boxGeo, this.poleMat)
      if (arms) {
        arms.name = 'lamp'
        group.add(arms)
      }
      const heads = p.heads.toMesh(this.boxGeo, this.headMat)
      if (heads) {
        heads.name = 'lamp'
        group.add(heads)
      }
      for (const [list, dir] of [[p.chevronL, -1], [p.chevronR, 1]] as const) {
        const m = list.toMesh(
          this.boxGeo,
          new THREE.MeshStandardMaterial({ map: chevronTexture(dir), roughness: 0.5, emissive: 0xffffff, emissiveMap: chevronTexture(dir), emissiveIntensity: 0.25 }),
        )
        if (m) {
          m.name = 'detail'
          group.add(m)
        }
      }
      const tHeads = p.tunnelHeads.toMesh(this.boxGeo, this.tunnelHeadMat)
      if (tHeads) {
        tHeads.name = 'lamp'
        group.add(tHeads)
      }
      for (const [list, mat] of [[p.pools, this.poolMat], [p.tunnelPools, this.tunnelPoolMat]] as const) {
        const pools = list.toMesh(this.poolGeo, mat)
        if (pools) {
          pools.renderOrder = 5
          pools.name = 'pools'
          group.add(pools)
        }
      }
      this.root.add(group)
      this.tiles.push({ key, cx: (tx + 0.5) * ROAD_TILE, cz: (tz + 0.5) * ROAD_TILE, group, lod: -1 })
    }
    this.parts.clear()
  }

  /** 近くのタイルだけ表示し、距離に合わせて細かい物を省く */
  update(x: number, z: number, radius: number): void {
    const r = radius + ROAD_TILE * 0.71
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      t.group.visible = d < r
      if (!t.group.visible) continue
      const lod = d > FAR_R ? 2 : d > DETAIL_R ? 1 : 0
      if (lod === t.lod) continue
      t.lod = lod
      for (const c of t.group.children) {
        switch (c.name) {
          case 'surface':
          case 'minorSurface':
            c.visible = lod < 2
            break
          case 'farSurface':
            c.visible = lod === 2
            break
          case 'lamp':
            // 夜の街灯の灯りは遠くでも見えるので、柱ごと中くらいの距離まで
            c.visible = lod < 2
            break
          case 'detail':
          case 'pools':
            c.visible = lod === 0
            break
        }
      }
    }
  }

  /**
   * 車のボディの映り込みを撮る間だけ、遠くのタイルと細かい物を隠す（on = true で隠す、false で戻す）。
   * 映り込みは小さい画像なので、近くのビル・道路・空が写れば十分
   */
  setReflectionView(on: boolean, x = 0, z = 0): void {
    if (!on) {
      for (const o of this.hiddenForReflection) o.visible = true
      this.hiddenForReflection.length = 0
      return
    }
    const hide = (o: THREE.Object3D) => {
      if (!o.visible) return
      o.visible = false
      this.hiddenForReflection.push(o)
    }
    for (const t of this.tiles) {
      if (!t.group.visible) continue
      if (Math.hypot(t.cx - x, t.cz - z) > REFLECT_R + ROAD_TILE * 0.71) {
        hide(t.group)
        continue
      }
      for (const c of t.group.children) {
        if (c.name !== 'surface' && c.name !== 'walls' && c.name !== 'farSurface') hide(c)
      }
    }
  }

  setLightPools(on: boolean): void {
    this.lightPoolsEnabled = on
    this.tunnelPoolMat.visible = on
  }

  /** 夜の度合い（0 = 昼、1 = 夜）に合わせて街灯を点けたり消したりする */
  setNight(night: number): void {
    const on = Math.min(1, Math.max(0, (night - 0.15) / 0.5))
    this.headMat.color.setScalar(0.12 + 0.88 * on)
    // 視線誘導標の反射板は夜にヘッドライトで光って見える
    this.delineatorMat.color.setScalar(0.5 + 0.85 * on)
    this.poolMat.opacity = 0.32 * on
    this.poolMat.visible = this.lightPoolsEnabled && on > 0.02
  }

  /** 地面の標高（地形データがなければ 0） */
  private groundY(x: number, z: number): number {
    return this.terrain?.sample(x, z) ?? 0
  }


  /**
   * 下道の交差点を綺麗に描く。
   * 道路の帯同士がぶつかっているだけだと、白線が交差点の中を突っ切ったり
   * 角が尖ったりするので、交差点の範囲を1枚の舗装面で覆い、角は丸く切り、
   * 外側に歩道のコンクリート、信号のある交差点（と幹線）には横断歩道と停止線を描く。
   */
  private buildJunctions(): void {
    interface Arm {
      dx: number
      dz: number
      hw: number
      kind: Edge['kind']
      signal: boolean
    }
    const RANK: Record<Edge['kind'], number> = {
      motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, residential: 1, service: 0,
    }
    const byNode = new Map<number, { x: number; y: number; z: number; arms: Arm[] }>()
    const addArm = (node: number, x: number, y: number, z: number, arm: Arm) => {
      let n = byNode.get(node)
      if (!n) byNode.set(node, (n = { x, y, z, arms: [] }))
      // 同じ向きの腕（一対の一方通行など）は太い方だけ残す
      const dup = n.arms.find((a) => a.dx * arm.dx + a.dz * arm.dz > 0.985)
      if (dup) {
        if (arm.hw > dup.hw) dup.hw = arm.hw
        if (RANK[arm.kind] > RANK[dup.kind]) dup.kind = arm.kind
        dup.signal = dup.signal || arm.signal
      } else {
        n.arms.push(arm)
      }
    }
    for (const e of this.net.edges) {
      if (e.kind === 'motorway' || e.tunnel || e.bridge || e.pointCount < 2) continue
      const n = e.pointCount
      const dirAt = (i: number, j: number) => {
        const dx = e.xs[j] - e.xs[i]
        const dz = e.zs[j] - e.zs[i]
        const l = Math.hypot(dx, dz) || 1
        return { dx: dx / l, dz: dz / l }
      }
      // 始点側の腕（交差点へ入ってくる向きの信号は、このエッジの終点側に付く）
      addArm(e.from, e.xs[0], e.ys[0], e.zs[0], {
        ...dirAt(0, 1), hw: e.width / 2, kind: e.kind, signal: false,
      })
      addArm(e.to, e.xs[n - 1], e.ys[n - 1], e.zs[n - 1], {
        ...dirAt(n - 1, n - 2), hw: e.width / 2, kind: e.kind, signal: e.signal >= 0,
      })
    }

    for (const node of byNode.values()) {
      const arms = node.arms
      if (arms.length < 3) continue
      const maxRank = Math.max(...arms.map((a) => RANK[a.kind]))
      if (maxRank === 0) continue // 施設内の道だけの交わりはそのまま
      arms.sort((a, b) => Math.atan2(a.dz, a.dx) - Math.atan2(b.dz, b.dx))
      const { x: cx, z: cz } = node
      const y = node.y
      // 腕と腕の間の角（隣り合う道路の縁の線の交点）
      const corners: { x: number; z: number; cut: number }[] = []
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i]
        const b = arms[(i + 1) % arms.length]
        // a の左縁と b の右縁（法線 n = (-dz, dx) が左）
        const ax = cx - a.dz * a.hw, az = cz + a.dx * a.hw
        const bx = cx + b.dz * b.hw, bz = cz - b.dx * b.hw
        const den = a.dx * b.dz - a.dz * b.dx
        let px: number, pz: number
        if (Math.abs(den) > 0.08) {
          const t = ((bx - ax) * b.dz - (bz - az) * b.dx) / den
          px = ax + a.dx * t
          pz = az + a.dz * t
          if (Math.hypot(px - cx, pz - cz) > 34) {
            const mx = -a.dz - b.dz, mz = a.dx + b.dx
            const ml = Math.hypot(mx, mz) || 1
            px = cx + (mx / ml) * Math.max(a.hw, b.hw) * 1.5
            pz = cz + (mz / ml) * Math.max(a.hw, b.hw) * 1.5
          }
        } else {
          const mx = -a.dz - b.dz, mz = a.dx + b.dx
          const ml = Math.hypot(mx, mz) || 1
          px = cx + (mx / ml) * Math.max(a.hw, b.hw) * 1.5
          pz = cz + (mz / ml) * Math.max(a.hw, b.hw) * 1.5
        }
        corners.push({ x: px, z: pz, cut: Math.min(3, Math.max(a.hw, b.hw) * 0.55) })
      }
      // 境界: 角を丸く切った多角形
      const ring: { x: number; z: number }[] = []
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i]
        const b = arms[(i + 1) % arms.length]
        const c = corners[i]
        const ax = c.x - a.dx * c.cut, az = c.z - a.dz * c.cut
        const bx = c.x - b.dx * c.cut, bz = c.z - b.dz * c.cut
        for (let k = 0; k <= 4; k++) {
          const t = k / 4
          const u = 1 - t
          ring.push({
            x: u * u * ax + 2 * u * t * c.x + t * t * bx,
            z: u * u * az + 2 * u * t * c.z + t * t * bz,
          })
        }
      }
      const tp = this.tileParts(cx, cz)
      const fan = (g: GeoBuffer, yy: number, expand: number) => {
        const center = g.vertex(cx, yy, cz, 0, 1, 0, 0, 0)
        const idx = ring.map((p) => {
          const dx = p.x - cx, dz = p.z - cz
          const l = Math.hypot(dx, dz) || 1
          return g.vertex(p.x + (dx / l) * expand, yy, p.z + (dz / l) * expand, 0, 1, 0, 0, 0)
        })
        for (let i = 0; i < idx.length; i++) {
          g.tri(center, idx[(i + 1) % idx.length], idx[i])
        }
      }
      // 歩道（少し広げて下に敷く。道路と重なる部分は路面の下に隠れる）
      fan(tp.junctionWalk, y + 0.012, 1.1)
      // 舗装面（路面より少し上なので、交差点の中の白線が隠れる）
      fan(tp.junction, y + 0.035, 0)

      // 横断歩道と停止線（信号のある交差点と幹線道路の交差点）
      const hasSignal = arms.some((a) => a.signal)
      if (!hasSignal && maxRank < 4) continue
      const mark = tp.junctionMark
      const quad = (x0: number, z0: number, x1: number, z1: number, x2: number, z2: number, x3: number, z3: number) => {
        const yy = y + 0.045
        const A = mark.vertex(x0, yy, z0, 0, 1, 0, 0, 0)
        const B = mark.vertex(x1, yy, z1, 0, 1, 0, 0, 0)
        const C = mark.vertex(x2, yy, z2, 0, 1, 0, 0, 0)
        const D = mark.vertex(x3, yy, z3, 0, 1, 0, 0, 0)
        mark.tri(A, B, C)
        mark.tri(A, C, D)
      }
      for (let i = 0; i < arms.length; i++) {
        const a = arms[i]
        if (RANK[a.kind] === 0) continue
        // この腕の口の位置（両側の角のうち遠い方）
        const cPrev = corners[(i - 1 + arms.length) % arms.length]
        const cNext = corners[i]
        const mouth = Math.max(
          (cPrev.x - cx) * a.dx + (cPrev.z - cz) * a.dz,
          (cNext.x - cx) * a.dx + (cNext.z - cz) * a.dz,
        )
        const nx = -a.dz, nz = a.dx
        const at = (along: number, lat: number) => ({
          x: cx + a.dx * along + nx * lat,
          z: cz + a.dz * along + nz * lat,
        })
        // 横断歩道（道路の向きに長い縞を横に並べる）
        const cw0 = mouth + 0.8
        const cw1 = cw0 + 2.4
        for (let lat = -a.hw + 0.5; lat + 0.45 <= a.hw - 0.4; lat += 0.95) {
          const p0 = at(cw0, lat), p1 = at(cw1, lat), p2 = at(cw1, lat + 0.45), p3 = at(cw0, lat + 0.45)
          quad(p0.x, p0.z, p1.x, p1.z, p2.x, p2.z, p3.x, p3.z)
        }
        // 点字ブロック（横断歩道の両端、歩道側）
        const tactile = tp.junctionTactile
        for (const latC of [-a.hw - 0.55, a.hw + 0.55]) {
          const q0 = at(cw0 + 0.4, latC - 0.4), q1 = at(cw0 + 2.0, latC - 0.4)
          const q2 = at(cw0 + 2.0, latC + 0.4), q3 = at(cw0 + 0.4, latC + 0.4)
          const yy = y + 0.048
          const A = tactile.vertex(q0.x, yy, q0.z, 0, 1, 0, 0, 0)
          const B = tactile.vertex(q1.x, yy, q1.z, 0, 1, 0, 0, 0)
          const C = tactile.vertex(q2.x, yy, q2.z, 0, 1, 0, 0, 0)
          const D = tactile.vertex(q3.x, yy, q3.z, 0, 1, 0, 0, 0)
          tactile.tri(A, B, C)
          tactile.tri(A, C, D)
        }
        // 停止線（入ってくる側＝左半分）
        const sl = mouth + 0.35
        const s0 = at(sl, -a.hw + 0.3), s1 = at(sl + 0.4, -a.hw + 0.3)
        const s2 = at(sl + 0.4, -0.25), s3 = at(sl, -0.25)
        quad(s0.x, s0.z, s1.x, s1.z, s2.x, s2.z, s3.x, s3.z)
      }
    }
  }

  private buildEdge(e: Edge): void {
    const n = e.pointCount
    if (n < 2) return
    const hw = e.width / 2
    const lay = this.layout.get(e)
    const { rx, rz, scale } = lay ?? edgeNormals(e)
    const motorway = e.kind === 'motorway'
    let start = 0
    while (start < n - 1) {
      let end = start + 1
      while (end < n - 1 && e.cum[end] - e.cum[start] < PIECE_LEN) end++
      this.buildPiece(e, start, end, hw, rx, rz, scale, motorway, lay)
      start = end
    }
  }

  private buildPiece(
    e: Edge, a: number, b: number, hw: number,
    rx: Float32Array, rz: Float32Array, scale: Float32Array, motorway: boolean,
    lay: EdgeLayout | undefined,
  ): void {
    const mid = (a + b) >> 1
    const tp = this.tileParts(e.xs[mid], e.zs[mid])
    const surfKey = roadTextureKey(e)
    let surf = tp.surfaces.get(surfKey)
    if (!surf) tp.surfaces.set(surfKey, (surf = { geo: new GeoBuffer(), edge: e }))

    const yOff = motorway ? 0.03 : 0.02

    // ---- 路面（本線に覆われている部分は描かない） ----
    const g = surf.geo
    let prevL = -1, prevR = -1
    let prevHidden = true
    // 特に急なカーブは赤いカラー舗装（前後30mで約22度以上）
    const sharpAt = (i: number): boolean => {
      if (!motorway || e.tunnel) return false
      const s = e.cum[i]
      if (s < 18 || s > e.length - 18) return false
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      this.net.sample(e, s - 15, 0, smp)
      const h0 = Math.atan2(-smp.dz, smp.dx)
      this.net.sample(e, s + 15, 0, smp)
      const h1 = Math.atan2(-smp.dz, smp.dx)
      let dh = h1 - h0
      dh = Math.atan2(Math.sin(dh), Math.cos(dh))
      return Math.abs(dh) >= 0.38
    }
    let prevRedL = -1, prevRedR = -1
    let prevSharp = false
    // 一般道は両側に歩道ぶん広げて描く（歩道タイル・点字ブロックは路面テクスチャに描いてある）
    const walk = sidewalkWidth(e)
    for (let i = a; i <= b; i++) {
      const w = (lay ? lay.halfWidth[i] : hw) * scale[i]
      const cl = (lay ? lay.clipL[i] : -w) - (lay ? 0 : walk * scale[i])
      const cr = (lay ? lay.clipR[i] : w) + (lay ? 0 : walk * scale[i])
      const hidden = cr - cl < 0.02
      const v = e.cum[i] / ROAD_TEX_LENGTH
      const y = e.ys[i] + yOff
      const tw = w + (lay ? 0 : walk * scale[i])
      const L = g.vertex(e.xs[i] + rx[i] * cl, y, e.zs[i] + rz[i] * cl, 0, 1, 0, (cl + tw) / (2 * tw), v)
      const R = g.vertex(e.xs[i] + rx[i] * cr, y, e.zs[i] + rz[i] * cr, 0, 1, 0, (cr + tw) / (2 * tw), v)
      if (prevL >= 0 && !(hidden && prevHidden)) {
        g.tri(prevL, prevR, L)
        g.tri(prevR, R, L)
      }
      prevL = L
      prevR = R
      prevHidden = hidden
      const sharp = !hidden && sharpAt(i)
      if (sharp || prevSharp) {
        const rg = tp.redPave
        const RL = rg.vertex(e.xs[i] + rx[i] * cl, y + 0.015, e.zs[i] + rz[i] * cl, 0, 1, 0, 0, v)
        const RR = rg.vertex(e.xs[i] + rx[i] * cr, y + 0.015, e.zs[i] + rz[i] * cr, 0, 1, 0, 1, v)
        if (prevRedL >= 0) {
          rg.tri(prevRedL, prevRedR, RL)
          rg.tri(prevRedR, RR, RL)
        }
        prevRedL = RL
        prevRedR = RR
      } else {
        prevRedL = prevRedR = -1
      }
      prevSharp = sharp
    }

    // ---- 縁石と立体歩道（幹線道路。路面テクスチャの歩道の上に少し持ち上げて重ねる） ----
    if (walk > 0 && (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary')) {
      const curb = tp.curb
      for (const side of [-1, 1]) {
        let pFb = -1, pFt = -1, pTi = -1, pTo = -1
        for (let i = a; i <= b; i++) {
          const w = hw * scale[i]
          const y = e.ys[i]
          const u = e.cum[i] / 2
          const at = (lat: number, yy: number, nx: number, ny: number, nz: number, vv: number) =>
            curb.vertex(e.xs[i] + rx[i] * lat, yy, e.zs[i] + rz[i] * lat, nx, ny, nz, u, vv)
          // 縁石の面（車道側）と歩道の上面。点字ブロックはテクスチャの v 小さい側
          const fb = at(side * (w + 0.02), y + 0.02, -rx[i] * side, 0, -rz[i] * side, 0)
          const ft = at(side * (w + 0.2), y + 0.15, -rx[i] * side, 0, -rz[i] * side, 0.07)
          const ti = at(side * (w + 0.2), y + 0.15, 0, 1, 0, 0.07)
          const to = at(side * (w + walk), y + 0.15, 0, 1, 0, 1)
          if (pFb >= 0) {
            curb.quad(pFb, fb, pFt, ft)
            curb.quad(pTi, ti, pTo, to)
          }
          pFb = fb; pFt = ft; pTi = ti; pTo = to
        }
      }
    }

    // ---- ゼブラ（導流帯） ----
    if (lay) {
      const z = tp.zebra
      let pA = -1, pB = -1
      for (let i = a; i <= b; i++) {
        let z0 = lay.zebra0[i], z1 = lay.zebra1[i]
        if (Number.isNaN(z0)) {
          // 隣の頂点にゼブラがあれば、ここで幅0にして三角形にする
          const j = i > a && !Number.isNaN(lay.zebra0[i - 1]) ? i - 1 : i < b && !Number.isNaN(lay.zebra0[i + 1]) ? i + 1 : -1
          if (j < 0) {
            pA = pB = -1
            continue
          }
          const own = Math.abs(lay.zebra0[j]) < Math.abs(lay.zebra1[j]) ? lay.zebra0[j] : lay.zebra1[j]
          z0 = z1 = (own / scale[j]) * scale[i]
        }
        const y = e.ys[i] + yOff + 0.01
        const v = e.cum[i] / 3
        const A = z.vertex(e.xs[i] + rx[i] * z0, y, e.zs[i] + rz[i] * z0, 0, 1, 0, z0 / 3, v)
        const B = z.vertex(e.xs[i] + rx[i] * z1, y, e.zs[i] + rz[i] * z1, 0, 1, 0, z1 / 3, v)
        if (pA >= 0) {
          z.tri(pA, pB, A)
          z.tri(pB, B, A)
        }
        pA = A
        pB = B
      }
      // 点線（本線の実線の上に、アスファルト＋太い点線の帯を重ねる）
      const d = tp.dash
      let pD0 = -1, pD1 = -1
      for (let i = a; i <= b; i++) {
        const t = lay.dash[i]
        if (Number.isNaN(t)) {
          pD0 = pD1 = -1
          continue
        }
        const y = e.ys[i] + yOff + 0.012
        const v = e.cum[i] / DASH_PERIOD
        const h = DASH_STRIP / 2
        const A = d.vertex(e.xs[i] + rx[i] * (t - h), y, e.zs[i] + rz[i] * (t - h), 0, 1, 0, 0, v)
        const B = d.vertex(e.xs[i] + rx[i] * (t + h), y, e.zs[i] + rz[i] * (t + h), 0, 1, 0, 1, v)
        if (pD0 >= 0) {
          d.tri(pD0, pD1, A)
          d.tri(pD1, B, A)
        }
        pD0 = A
        pD1 = B
      }
    }

    // ---- 車線が増減する所: 動いていく端に沿って、外側の白線を斜めに引く ----
    if (lay) {
      const tg = tp.taper
      let p0 = -1, p1 = -1
      for (let i = a; i <= b; i++) {
        const t = lay.taperLine[i]
        if (Number.isNaN(t)) {
          p0 = p1 = -1
          continue
        }
        const y = e.ys[i] + yOff + 0.012
        const A = tg.vertex(e.xs[i] + rx[i] * (t - 0.08), y, e.zs[i] + rz[i] * (t - 0.08), 0, 1, 0, 0, 0)
        const B = tg.vertex(e.xs[i] + rx[i] * (t + 0.08), y, e.zs[i] + rz[i] * (t + 0.08), 0, 1, 0, 1, 0)
        if (p0 >= 0) {
          tg.tri(p0, p1, A)
          tg.tri(p1, B, A)
        }
        p0 = A
        p1 = B
      }
    }

    const tunnel = e.tunnel
    // 高架か掘割かは、地形の標高からの高さで決める
    let minAbove = Infinity
    let maxAbove = -Infinity
    for (let i = a; i <= b; i++) {
      const above = e.ys[i] - this.groundY(e.xs[i], e.zs[i])
      minAbove = Math.min(minAbove, above)
      maxAbove = Math.max(maxAbove, above)
    }
    const cut = !tunnel && minAbove < -2
    const elevated = maxAbove > 2.5

    // ---- 掘割：地面に穴をあける型 ----
    if (cut) {
      const m = tp.mask
      let pL = -1, pR = -1
      for (let i = a; i <= b; i++) {
        const w = hw * scale[i] + 0.6
        const my = this.groundY(e.xs[i], e.zs[i]) + 0.01
        const L = m.vertex(e.xs[i] - rx[i] * w, my, e.zs[i] - rz[i] * w, 0, 1, 0, 0, 0)
        const R = m.vertex(e.xs[i] + rx[i] * w, my, e.zs[i] + rz[i] * w, 0, 1, 0, 0, 0)
        if (pL >= 0) {
          m.tri(pL, pR, L)
          m.tri(pR, R, L)
        }
        pL = L
        pR = R
      }
    }

    // ---- 壁・高架の側面・トンネル（高速道路と、一般道のトンネル・橋） ----
    if (motorway || tunnel || e.bridge) {
      const wall = tp.walls
      for (const side of [-1, 1]) {
        let pb = -1, pt = -1
        let pCapL = -1, pCapR = -1, pRailB = -1, pRailT = -1
        let pBarB = -1, pBarT = -1, lastBarS = -Infinity
        for (let i = a; i <= b; i++) {
          const y = e.ys[i]
          // 壁の位置（相手の路面に入る部分は作らない）
          const t = lay ? (side < 0 ? lay.wallL[i] : lay.wallR[i]) : (hw * scale[i] + WALL_GAP) * side
          if (Number.isNaN(t)) {
            pb = pt = pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            lastBarS = -Infinity
            continue
          }
          const x = e.xs[i] + rx[i] * t
          const z = e.zs[i] + rz[i] * t
          const gy = this.groundY(x, z)
          let top = y + PARAPET
          if (tunnel) top = y + TUNNEL_H
          else if (y - gy < -2) top = Math.max(y + PARAPET, gy + 0.8)
          const bottom = y - gy > 1.5 ? y - SLAB : y - 0.3
          const u = e.cum[i] / 4
          const B = wall.vertex(x, bottom, z, rx[i] * side, 0, rz[i] * side, u, bottom / 4)
          const T = wall.vertex(x, top, z, rx[i] * side, 0, rz[i] * side, u, top / 4)
          if (pb >= 0) wall.quad(pb, B, pt, T)
          pb = B
          pt = T
          // 壁の笠木（上面）と金属レール（実写の首都高らしい明るい縁取り）
          if (!tunnel) {
            const rail = tp.rails
            const capY = top + 0.02
            const cl = rail.vertex(x - rx[i] * side * 0.2, capY, z - rz[i] * side * 0.2, 0, 1, 0, u, 0)
            const cr = rail.vertex(x + rx[i] * side * 0.2, capY, z + rz[i] * side * 0.2, 0, 1, 0, u, 0.4)
            if (pCapL >= 0) rail.quad(pCapL, cl, pCapR, cr)
            pCapL = cl
            pCapR = cr
            const rx2 = x + rx[i] * side * 0.06
            const rz2 = z + rz[i] * side * 0.06
            const rb = rail.vertex(rx2, top + 0.3, rz2, -rx[i] * side, 0, -rz[i] * side, u, 0)
            const rt = rail.vertex(rx2, top + 0.44, rz2, -rx[i] * side, 0, -rz[i] * side, u, 0.14)
            if (pRailB >= 0) rail.quad(pRailB, rb, pRailT, rt)
            pRailB = rb
            pRailT = rt
            // 遮音壁（掘割ではほぼ全区間、高架では住宅に近い想定の区間だけ。
            // 60m 単位で決定的に区切り、景色が全部壁にならないようにする）
            if (motorway) {
              const block = Math.floor(e.cum[i] / 60)
              const rate = cut ? 0.8 : elevated ? 0.32 : 0.14
              if (hash01(e.id, side, block) < rate) {
                if (e.cum[i] - lastBarS >= 7 || pBarB < 0) {
                  const bar = tp.barrier
                  const bb = bar.vertex(x, top + 0.4, z, -rx[i] * side, 0, -rz[i] * side, u, 0)
                  const bt = bar.vertex(x, top + 2.25, z, -rx[i] * side, 0, -rz[i] * side, u, 1)
                  if (pBarB >= 0) bar.quad(pBarB, bb, pBarT, bt)
                  pBarB = bb
                  pBarT = bt
                  lastBarS = e.cum[i]
                }
              } else {
                pBarB = pBarT = -1
                lastBarS = -Infinity
              }
            }
          }
        }
      }
      // 高架の床版の裏・トンネルの天井
      if (elevated || tunnel) {
        let pL = -1, pR = -1
        for (let i = a; i <= b; i++) {
          const w = (lay ? lay.halfWidth[i] : hw) * scale[i] + WALL_GAP
          const l = lay ? Math.max(-w, lay.clipL[i] - WALL_GAP) : -w
          const r = lay ? Math.min(w, lay.clipR[i] + WALL_GAP) : w
          const y = tunnel ? e.ys[i] + TUNNEL_H : e.ys[i] - SLAB
          const L = wall.vertex(e.xs[i] + rx[i] * l, y, e.zs[i] + rz[i] * l, 0, -1, 0, 0, e.cum[i] / 4)
          const R = wall.vertex(e.xs[i] + rx[i] * r, y, e.zs[i] + rz[i] * r, 0, -1, 0, (r - l) / 4, e.cum[i] / 4)
          if (pL >= 0) wall.quad(pL, L, pR, R)
          pL = L
          pR = R
        }
      }
    }

    // ---- 橋脚・街灯（区間に沿って一定間隔で置く） ----
    const startS = e.cum[a]
    const endS = e.cum[b]
    const pillarStep = 36
    const minor = e.kind === 'residential' || e.kind === 'service'
    const lampStep = tunnel ? 6 : motorway ? 45 : minor ? 38 : 34
    const yaw = (i: number) => Math.atan2(-(e.zs[i + 1] - e.zs[i]), e.xs[i + 1] - e.xs[i])

    for (let s = Math.ceil(startS / pillarStep) * pillarStep; (motorway || e.bridge) && !tunnel && s < endS; s += pillarStep) {
      const i = Math.min(e.segmentAt(s), e.pointCount - 2)
      const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      const x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
      const z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
      const gy = this.groundY(x, z)
      if (y - gy < 4) continue
      // 吊り橋の中央部のような高さ 40m を超える所（レインボーブリッジの海の上）には橋脚を立てない
      if (y - gy > 40) continue
      // 他の道路の路面を貫く橋脚は描かない（橋脚の足元の四隅と中心で調べる。上下2層の橋の下の道路など）
      const across = Math.min(e.width * 0.45, 3.5)
      let blocked = false
      for (const [a, b] of [[0, 0], [-1.1, -across / 2], [-1.1, across / 2], [1.1, -across / 2], [1.1, across / 2]]) {
        const fx = (e.xs[i + 1] - e.xs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
        const fz = (e.zs[i + 1] - e.zs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
        if (this.layout.occupancy.inside(x + fx * a + rx[i] * b, z + fz * a + rz[i] * b, gy + 0.3, y - 1.2, e.id)) {
          blocked = true
          break
        }
      }
      if (blocked) continue
      const h = y - SLAB - gy
      tp.pillars.add(x, gy + h / 2, z, yaw(i), 2.2, h, across)
      // 梁（横桁）: 床版を支える横長の梁。端が下の道路に当たる所では付けない
      const fx = (e.xs[i + 1] - e.xs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const fz = (e.zs[i + 1] - e.zs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const beamHalf = across / 2 + 1.2
      const beamBlocked = [-beamHalf, beamHalf].some((b) =>
        this.layout.occupancy.inside(x + rx[i] * b, z + rz[i] * b, gy + 0.3, y - 0.4, e.id))
      if (!beamBlocked && h > 2.2) {
        tp.beams.add(x, y - SLAB - 0.55, z, yaw(i), 2.6, 1.1, across + 2.4)
      }
      // 排水管（橋脚の脇を床版から地面まで下りる縦樋）
      const pipeOff = across / 2 - 0.32
      tp.pipes.add(
        x + fx * 1.18 + rx[i] * pipeOff, gy + h / 2, z + fz * 1.18 + rz[i] * pipeOff,
        yaw(i), 0.22, h, 0.22,
      )
    }

    // ---- マンホール・排水溝の蓋・視線誘導標（細部。近いタイルだけ描く） ----
    if (!tunnel && walk > 0) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 55) * 55; s < endS; s += 55) {
        if (hash01(e.id, 71, Math.round(s / 55)) > 0.72) continue
        const lat = (hash01(e.id, 72, Math.round(s / 55)) - 0.5) * Math.max(e.width - 2.4, 0.5)
        this.net.sample(e, s, lat, smp)
        tp.manholes.add(smp.x, smp.y + 0.045, smp.z, 0, 1, 1, 1)
      }
      // 排水溝の蓋は路面テクスチャのグレーチング（5m おき、2.2m 位置）に重ねる
      if (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary') {
        for (let s = Math.ceil((startS - 2.45) / 20) * 20 + 2.45; s < endS; s += 20) {
          for (const side of [-1, 1]) {
            this.net.sample(e, s, side * (hw - 0.25), smp)
            tp.grates.add(smp.x, smp.y + 0.04, smp.z, Math.atan2(-smp.dz, smp.dx), 0.52, 1, 0.42)
          }
        }
      }
    }
    if (motorway && !tunnel && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 24) * 24; s < endS; s += 24) {
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const side = Math.round(s / 24) % 2 === 0 ? -1 : 1
        const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
        if (Number.isNaN(wall)) continue
        this.net.sample(e, s, wall - side * 0.14, smp)
        const orange = hash01(e.id, 73, Math.round(s / 24)) < 0.5
        tp.delineators.add(
          smp.x, smp.y + PARAPET + 0.3, smp.z, Math.atan2(-smp.dz, smp.dx), 0.09, 0.6, 0.17,
          orange ? new THREE.Color(1.5, 0.62, 0.14) : new THREE.Color(1.35, 1.35, 1.3),
        )
      }
    }

    for (let s = Math.ceil(startS / lampStep) * lampStep; s < endS; s += lampStep) {
      const i = Math.min(e.segmentAt(s), e.pointCount - 2)
      const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      const cx = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
      const cz = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
      const ry = yaw(i)
      const k = Math.round(s / lampStep)
      if (tunnel) {
        // トンネル：両側の天井近くにオレンジの照明が並ぶ
        for (const side of [-1, 1]) {
          const w = hw - 0.4
          tp.tunnelHeads.add(cx + rx[i] * w * side, y + TUNNEL_H - 0.3, cz + rz[i] * w * side, ry, 1.4, 0.15, 0.25, LAMP_SODIUM)
        }
        if (k % 2 === 0) tp.tunnelPools.add(cx, y + 0.06, cz, ry, e.width * 1.1, 1, 9, LAMP_SODIUM)
        continue
      }
      // 施設内の道には街灯を置かない
      if (e.kind === 'service') continue
      // 地上・高架：首都高は左側、広い一般道は両側、細い道は左右交互に街灯
      const sides = motorway ? [-1] : e.width >= 17 ? [-1, 1] : [k % 2 === 0 ? -1 : 1]
      for (const side of sides) {
        let w = hw + (walk > 0 ? walk - 0.35 : 0.2)
        if (lay && motorway) {
          // 壁の上に立てる。壁がない（重なっている）ところには立てない
          const t = lay.wallL[i]
          if (Number.isNaN(t) || Number.isNaN(lay.wallL[Math.min(i + 1, e.pointCount - 1)])) continue
          w = -t + 0.05
        }
        const px = cx + rx[i] * w * side
        const pz = cz + rz[i] * w * side
        // 他の道路の路面に刺さる街灯は描かない
        if (this.layout.occupancy.inside(px, pz, y - 1, y + 8, e.id)) continue
        const baseY = motorway ? y + PARAPET : y + (walk > 0 ? 0.15 : 0)
        const poleH = motorway ? 7.5 : minor ? 5.5 : 8.5
        const color = motorway ? LAMP_WARM : hash01(e.id, 81, k) < 0.18 ? LAMP_SODIUM : LAMP_WHITE
        tp.poles.add(px, baseY + poleH / 2, pz, ry, 1, poleH, 1)
        // アームと灯具は道路の内側に張り出す
        const arm = minor ? 0.7 : 1.9
        const hx = px - rx[i] * arm * side
        const hz = pz - rz[i] * arm * side
        const armYaw = Math.atan2(-side * rz[i], side * rx[i])
        tp.arms.add(
          px - (rx[i] * arm * side) / 2, baseY + poleH - 0.06, pz - (rz[i] * arm * side) / 2,
          armYaw, arm + 0.25, 0.09, 0.09,
        )
        tp.heads.add(hx, baseY + poleH, hz, ry, minor ? 0.55 : 1.0, 0.16, minor ? 0.32 : 0.48, color)
        const poolOff = Math.min(hw * 0.6, 4)
        const poolSize = minor ? 11 : 18
        tp.pools.add(px - rx[i] * (arm + poolOff) * side, y + 0.06, pz - rz[i] * (arm + poolOff) * side, ry, poolSize, 1, poolSize, color)
      }
    }

    // ---- 急カーブの赤い矢印標示（外側の壁） ----
    if (motorway && !tunnel && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 14) * 14; s < endS; s += 14) {
        if (s < 18 || s > e.length - 18) continue
        this.net.sample(e, s - 15, 0, smp)
        const h0 = Math.atan2(-smp.dz, smp.dx)
        this.net.sample(e, s + 15, 0, smp)
        const h1 = Math.atan2(-smp.dz, smp.dx)
        let dh = h1 - h0
        dh = Math.atan2(Math.sin(dh), Math.cos(dh))
        if (Math.abs(dh) < 0.22) continue
        const side = dh > 0 ? 1 : -1 // 左カーブなら外側は右
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
        if (Number.isNaN(wall)) continue
        const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
        const cx = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
        const cz = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
        const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
        // 外側の壁の内側の面に、壁と平行に貼り付ける（板の下端は壁の上端より少し下）
        const off = wall - side * 0.1
        const list = dh > 0 ? tp.chevronL : tp.chevronR
        list.add(cx + rx[i] * off, y + PARAPET + 0.3, cz + rz[i] * off, yaw(i) + side * (Math.PI / 2), 0.08, 0.75, 2.0)
      }
    }
  }
}
