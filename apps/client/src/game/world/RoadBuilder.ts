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
import { releaseAfterUpload } from './gpuOnly.ts'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoadNetwork, isMedianSide, junctionsOf, roadsideBlock, type Edge, type Junction, type JunctionArm } from '@shutoko/shared'
import { GeoBuffer } from './geoBuffer.ts'
import { RoadLayout, WALL_GAP, edgeNormals, laneHalf, type EdgeLayout } from './RoadLayout.ts'
import { bankingFor } from './roadBanking.ts' // K2 バンク（路面・壁・標示を同じ cant で傾ける）
import { medianAt, medianProfile, sideAt, sideProfile } from './Roadside.ts'
import {
  GUARDRAIL_FENCE_LAT, GUARDRAIL_FENCE_SPAN, GUARDRAIL_FENCE_TOP,
  GUARDRAIL_MIN_ROOM, GUARDRAIL_POST_LAT, GUARDRAIL_POST_R, GUARDRAIL_POST_TOP, GUARDRAIL_PROFILE,
  BRIDGE_RAILING_SPECS, GUARDRAIL_TOKYO_GREEN, bridgeRailingPosts, bridgeRailingType,
  guardrailEligible, guardrailPosts, guardrailProfileNormals, guardrailRuns,
  guardrailTokyoGreen, type BridgeRailingType,
} from './guardrail.ts'
import {
  REAL_LAMP_SUPPRESS_M, RealLampIndex, parseStreetLampTile,
} from './streetLamps.ts'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import { NearestRoadIndex } from './nearestRoad.ts'
import { DATA } from '../dataSource.ts'
import {
  OVERPASS_BARRIER_POST_STEP, OVERPASS_BARRIER_TOP, OVERPASS_LINE_LAT, OVERPASS_LINE_W,
  OVERPASS_MEDIAN_H, OVERPASS_MEDIAN_HALF,
  OVERPASS_POLE_H, OVERPASS_POLE_R, OVERPASS_POLE_STEP,
  overpassEligible, overpassMedian, overpassPositions,
} from './overpass.ts'
import type { BoundaryIndex } from './boundaries.ts'
import type { Beside } from './Underpass.ts'
import { BACKUP_GROUND_Y, TUNNEL_BACKUP_MASK_STENCIL, needsGroundHeightMask, needsTunnelBackupMask } from './groundMask.ts'
import type { Terrain } from './Terrain.ts'
import { barrierVariant, roadPatchAt, structureHash } from './structureVariant.ts'
import { ROAD_TEX_LENGTH, barrierTexture, concreteTexture, lightPoolTexture, laneDashTexture, pierTexture,
  roadTexture, roadRoughnessTexture, sidewalkTexture, sidewalkWidth,
  asphaltNormalTexture, bikeLaneTexture, guardrailTexture, chevronTexture, crosswalkTexture, fenceTexture, panelWallTexture, tokyoFenceTexture, plantingTexture, roadTextureKey, zebraTexture,
  roadPatchTexture, roadsideSignTexture,
  asphaltOverlayTexture, steelGirderTexture, tunnelWallTexture, tunnelCeilingTexture,
  emergencyExitTexture, emergencyPhoneTexture, distanceMarkerTexture, messageSignTexture,
  cushionDrumTexture, laneArrowTexture, expansionJointTexture, rubberPoleTexture } from './textures.ts'
import {
  ASPHALT_OVERLAY_LENGTH, CROSS_GIRDER_STEP, EQUIPMENT_STEP, TUNNEL_STEP,
  asphaltAge, asphaltOverlayPhase, barrierKind, boxGirderSection, boxRibPositions,
  girderDepthAt, girderKindForEdge, girderOffsets, laneCenters, pierCapPlan,
  pierKind, pierShaftAcross, pierShaftThickness, pierStreakPlan, pierTintPlan,
  positionsInRange, roadHash01, twinPierOffsets,
} from './roadStructures.ts'
import { inFrontRect, rectDistance, type FrontDir } from './frontFilter.ts'
import { evenlySpacedPositions } from './lampSpacing.ts'
import { farSurfaceNeeded, roadBuildBudget, roadDisposeBudget, roadKeepMarginM, roadPendingCount } from './roadRetention.ts'
import {
  MARKING_LOD_NAME,
  ROAD_STUD_STEP_M,
  busLaneBands,
  chevronSide,
  chevronSpacingM,
  markingVisibleAtLod,
  reflectorColorForSide,
  roadLodForDistance,
  roadStudPositions,
  straightArrowAllowed,
  vmsMessageForHash,
  zebraStripeU,
} from './roadMarkings/markingRules.ts'
import { endCapOwnedByPiece, goreNoses, roadsideFixtureAllowed } from './roadMarkings/goreMedian.ts'
import {
  CROSSWALK_DIAMOND_CENTER_M,
  crosswalkSignalState,
  shouldDrawCrosswalkDiamond,
} from './roadMarkings/crosswalkDiamond.ts'
import { setLiteDataGating } from './dataGating.ts'
import { applyPbrToMaterial, cachedModelParts, cachedPbrSet, loadPbrSet, modelPartsHeight, type ModelPart, type PbrSet } from '../assets/loader.ts'
import { sidewalkPavingVariant, type SidewalkPaving } from './sidewalkPaving.ts'
import { HERO_SPECS, applyHeroPbr, heroApplied, setHeroEnabled, setHeroWet } from '../assets/heroPbr.ts'
// Muse 20: アスファルト質感・街灯配光（接続のみ。詳細は docs/r2-muse-asphalt.md）
import { enhancePoolMaterial, enhanceRoadMaterial, setAsphaltEnvironment, setAsphaltQuality } from './asphalt/index.ts'
import { enhanceFaceVariationMaterial } from './faceVariationMaterial.ts'
// K3 ヒーローJCT: 登録簿の中心・パラメータを K1 橋脚・桁計画と遮音壁へ
// パラメータとして渡す（形状は分岐させない。heroJct.ts）
import { HERO_JCT_SITES } from './landmarkRegistry.ts'
import {
  heroJctBarrierSection, heroJctGirderDepth, heroJctGirderKind,
  heroJctOverrideAt, heroJctPierKind,
  type HeroJctOverride, type HeroJctQuality,
} from './heroJct.ts'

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
/** 壁で仕切られていない中央分離帯の縁石の高さ（RoadLayout の medianL/medianR の側） */
const MEDIAN_CURB = 0.3
/** 交差点の口からこの距離までは一般道の中央分離帯を切ってある（Roadside.ts の medianProfile と同じ。m） */
const MEDIAN_OPENING = 9
/** その区間の外側の壁: パネル壁の上端（壁の上から）と、金網フェンスの上端 */
const OUTER_PANEL_TOP = 1.25
const OUTER_FENCE_TOP = 3.0
/** 上下線のトンネルの間に壁がない所で、床と天井を隣へ広げる幅（m） */
const TWIN_GAP = 0.8
/** 掘割・擁壁の、地表から上に出る手すりの高さ（m） */
const CUT_PARAPET = 0.8
/** 点線の帯の幅と、点線のくり返しの長さ（m）。textures.ts の laneDashTexture と合わせる */
const DASH_STRIP = 0.7
/** 出入口のランプの路面を、つながる一般道の路面からどれだけ下に沈めるか（m） */
const RAMP_SINK = 0.05
/** 決定的な 0〜1 の乱数（遮音壁の区間・マンホールの有無など、毎回同じ配置にする） */
function hash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 2654435761) ^ Math.imul(b + 0x85ebca6b, 1597334677) ^ Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}
const DASH_PERIOD = 12

/**
 * 交差点の床の輪郭（x, y, z の並び、n 点）を耳切り法で三角形分割する。
 * 凹多角形でも中心が外に出ない。返り値は頂点番号の三つ組で、上向きの面になる向きにそろえる。
 * 耳が見つからない退化した形では、頂点0からの扇形に落とす（描画を止めないため）
 */
function triangulateRing(ring: Float32Array, n: number): [number, number, number][] {
  const px = (i: number) => ring[i * 3]
  const pz = (i: number) => ring[i * 3 + 2]
  let area2 = 0
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n
    area2 += px(i) * pz(k) - px(k) * pz(i)
  }
  const sign = area2 >= 0 ? 1 : -1
  const cross = (a: number, b: number, c: number) =>
    (px(b) - px(a)) * (pz(c) - pz(a)) - (pz(b) - pz(a)) * (px(c) - px(a))
  const inTri = (p: number, a: number, b: number, c: number) => {
    // 辺の上に乗る頂点も内側として扱う。凹頂点が耳の対角線上にある形で
    // その耳を切ると、多角形の外まで三角形が張り出してしまう
    const d1 = cross(a, b, p), d2 = cross(b, c, p), d3 = cross(c, a, p)
    return sign > 0 ? d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9 : d1 <= 1e-9 && d2 <= 1e-9 && d3 <= 1e-9
  }
  const rest = Array.from({ length: n }, (_, i) => i)
  const tris: [number, number, number][] = []
  let guard = n * n + 10
  while (rest.length > 3 && guard-- > 0) {
    let clipped = false
    for (let i = 0; i < rest.length; i++) {
      const a = rest[(i + rest.length - 1) % rest.length]
      const b = rest[i]
      const c = rest[(i + 1) % rest.length]
      if (cross(a, b, c) * sign <= 1e-9) continue // 凹み・直線の頂点は耳にしない
      if (rest.some((p) => p !== a && p !== b && p !== c && inTri(p, a, b, c))) continue
      tris.push(sign > 0 ? [a, c, b] : [a, b, c])
      rest.splice(i, 1)
      clipped = true
      break
    }
    if (!clipped) break
  }
  if (rest.length === 3) {
    const [a, b, c] = rest
    tris.push(sign > 0 ? [a, c, b] : [a, b, c])
    return tris
  }
  // 退化した形: 頂点0からの扇形（従来の描き方に近い落とし方）
  const fan: [number, number, number][] = []
  for (let i = 1; i + 1 < n; i++) fan.push(sign > 0 ? [0, i + 1, i] : [0, i, i + 1])
  return fan
}

/** 街灯の色 */
const LAMP_WARM = new THREE.Color(2.6, 1.9, 1.1)
const LAMP_WHITE = new THREE.Color(2.2, 2.3, 2.5)
const LAMP_SODIUM = new THREE.Color(2.8, 1.3, 0.35)
/** 反射板の色（インスタンスごとに Color を作らない。add は成分を読むだけ） */
const REFLECTOR_ORANGE = new THREE.Color(1.5, 0.62, 0.14)
const REFLECTOR_WHITE = new THREE.Color(1.35, 1.35, 1.3)
const REFLECTOR_PORTAL = new THREE.Color(1.6, 0.7, 0.12)
const GEAR_GALV = new THREE.Color(0.55, 0.58, 0.6)

/**
 * K1: 橋脚頭部（梁）の張り出し形ジオメトリ（単位サイズ、インスタンスで拡大）。
 * 上端は横（z）±0.5・道路方向（x）±0.5、下端は横±0.36（上端の72%）・
 * 道路方向±0.42に絞れた台形で、柱より両端へ張り出した頭部の形になる。
 * pierCapPlan の bottomLength=length*0.72 と対応する。
 */
function makePierCapGeometry(): THREE.BufferGeometry {
  const t = 0.5, bx = 0.42, bz = 0.36
  // 上面4隅（y=+0.5）と下面4隅（y=-0.5）
  const T = [[-t, t, -t], [t, t, -t], [t, t, t], [-t, t, t]]
  const B = [[-bx, -t, -bz], [bx, -t, -bz], [bx, -t, bz], [-bx, -t, bz]]
  const faces: number[][][] = [
    [T[0], T[1], T[2], T[3]], // 上面
    [B[3], B[2], B[1], B[0]], // 下面
    [B[0], B[1], T[1], T[0]], // 背面（-z）
    [B[2], B[3], T[3], T[2]], // 前面（+z）
    [B[1], B[2], T[2], T[1]], // 右端（+x）
    [B[3], B[0], T[0], T[3]], // 左端（-x）
  ]
  const pos: number[] = []
  const uv: number[] = []
  for (const f of faces) {
    for (const idx of [0, 1, 2, 0, 2, 3]) {
      pos.push(f[idx][0], f[idx][1], f[idx][2])
      uv.push(f[idx][0] + 0.5, f[idx][2] + 0.5)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.computeVertexNormals()
  return g
}

class InstanceList {
  matrices: number[] = []
  colors: number[] = []
  private m = new THREE.Matrix4()
  private q = new THREE.Quaternion()
  private e = new THREE.Euler()
  private p = new THREE.Vector3()
  private s = new THREE.Vector3()

  add(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, color?: THREE.Color, pitch = 0, roll = 0): void {
    this.pushMatrix(x, y, z, yaw, sx, sy, sz, pitch, roll)
    if (color) this.colors.push(color.r, color.g, color.b)
  }

  /** 色成分を直接渡す版（橋脚の濃淡・補修跡など、色が毎回変わる所で Color を作らない） */
  addRgb(
    x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number,
    r: number, g: number, b: number, pitch = 0, roll = 0,
  ): void {
    this.pushMatrix(x, y, z, yaw, sx, sy, sz, pitch, roll)
    this.colors.push(r, g, b)
  }

  private pushMatrix(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, pitch: number, roll = 0): void {
    this.e.set(roll, yaw, pitch, 'YXZ') // K2: roll はバンク（既定0で従来どおり）
    this.q.setFromEuler(this.e)
    this.p.set(x, y, z)
    this.s.set(sx, sy, sz)
    this.m.compose(this.p, this.q, this.s)
    const el = this.m.elements
    for (let i = 0; i < 16; i++) this.matrices.push(el[i])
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
  /** 予備平面だけを消すトンネル専用の型（ステンシル値2。groundMask.ts） */
  tunnelMask: GeoBuffer
  pillars: InstanceList
  poles: InstanceList
  heads: InstanceList
  /** 外部街灯モデル（streetlight 登録時だけ使う。柱・アーム・灯具の代わり） */
  lampModels: InstanceList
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
  /** 横断歩道（縞模様のテクスチャ） */
  crosswalk: GeoBuffer
  /** 植樹帯の土と植え込み */
  planting: GeoBuffer
  /** 自転車通行帯（植樹帯のある道路の車道左端1mの青い路面標示） */
  bikeLane: GeoBuffer
  /** バス専用・優先レーンのカラー舗装（左端車線） */
  busLaneDedicated: GeoBuffer
  busLanePriority: GeoBuffer
  /** 幹線道路の縁石と立体歩道（K6: 舗装種別ごとに分ける。最大3描画命令/タイル） */
  curb: [GeoBuffer, GeoBuffer, GeoBuffer]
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
  /** 中央分離帯の白いガードレール（ビーム）と支柱 */
  guard: GeoBuffer
  guardPosts: InstanceList
  /** 歩道と車道の間のガードレール（波型ビーム）と丸支柱 */
  walkGuard: GeoBuffer
  walkGuardPosts: InstanceList
  /** 東京都道の区間だけ濃い緑の金属フェンス（アーチ状の横桟と支柱） */
  walkGuardGreen: GeoBuffer
  walkGuardPostsGreen: InstanceList
  /** 中央分離帯の区間の外側の壁: 縦リブの金属パネルと、その上の金網フェンス・支柱 */
  panelWall: GeoBuffer
  fence: GeoBuffer
  fencePosts: InstanceList
  /** 一般道オーバーパスの中央分離帯に立つオレンジのラバーポール */
  overpassPoles: InstanceList
  /** 一般道オーバーパスの中央分離帯の両脇のオレンジ線 */
  overpassLine: GeoBuffer
  /** 路面の大判オーバーレイ（20m周期を崩す汚れ・補修。muse-road） */
  overlay: GeoBuffer
  /** 高架下面の主桁（鋼桁のウェブ＋下フランジ） */
  girders: GeoBuffer
  /** 高架下面の排水溝・配管トレイと点検歩廊 */
  drain: GeoBuffer
  walkwayUnder: GeoBuffer
  /** 透明防音壁の区間 */
  barrierMetal: GeoBuffer
  roadPatches: InstanceList
  roadsideGear: InstanceList
  curveFacesL: InstanceList
  curveFacesR: InstanceList
  barrierClear: GeoBuffer
  /** トンネル内装壁と天井（コンクリート壁とは絵を分ける） */
  tunnelWalls: GeoBuffer
  tunnelCeil: GeoBuffer
  /** トンネル壁下部の誘導反射帯 */
  guideStrip: GeoBuffer
  /** 橋梁の伸縮継手（路面の指板） */
  joints: GeoBuffer
  crossGirders: InstanceList
  /** K1: コンクリート箱桁（傾斜ウェブ＋下フランジ＋縦リブ） */
  boxGirders: GeoBuffer
  /** K1: 箱桁の横リブ（detail。近距離のみ） */
  boxRibs: InstanceList
  /** K1: 橋脚前後面の雨垂れ面（detail。近距離のみ） */
  pierFaces: InstanceList
  bearings: InstanceList
  footings: InstanceList
  roundPiers: InstanceList
  barrierPosts: InstanceList
  scuppers: InstanceList
  phones: InstanceList
  phoneSigns: InstanceList
  distanceMarkers: InstanceList
  wallReflectors: InstanceList
  /** 路面反射鋲（キャッツアイ。車線境界と外側線） */
  roadStuds: InstanceList
  drums: InstanceList
  arrows: InstanceList
  vmsBoards: InstanceList
  vmsSigns: InstanceList
  vmsSignsB: InstanceList
  vmsSignsC: InstanceList
  vmsPosts: InstanceList
  exitSigns: InstanceList
  fireBoxes: InstanceList
  fans: InstanceList
  cameras: InstanceList
  portalFrames: InstanceList
  lampBases: InstanceList
  lampHousings: InstanceList
  guardReflectors: InstanceList
  /** 橋の高欄の横桟（型ごと。P8。detail 扱いで近距離のみ） */
  bridgeRails: Record<BridgeRailingType, GeoBuffer>
  /** 橋の高欄の支柱（型ごと） */
  bridgeRailPosts: Record<BridgeRailingType, InstanceList>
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
  /** タイルごとのエッジ・交差点（遅延生成用。ジオメトリは近づいたタイルだけ作る） */
  private tileEdges = new Map<string, Edge[]>()
  private tileJunctions = new Map<string, ReturnType<typeof junctionsOf>['junctions']>()
  private built = new Map<string, RoadTile>()
  private indexedEdgeIds = new Set<number>()
  private indexedJunctions = new Set<Junction>()
  /** いま作っているタイル。ほかのタイル向けのパーツは捨てる（そのタイルを作るときに作り直す） */
  private buildingKey: string | null = null
  private buildingTx = NaN
  private buildingTz = NaN
  private sink: TileParts | null = null
  private primed = false
  private pendingWorkCount = 0
  /** 直近の update の道路表示半径（farSurface が要るかの判定用。未更新は0） */
  private lastRadius = 0
  /** 直近の update の中心（addStreamed 等でタイルが捨てられた直後に残数を数え直すため） */
  private lastCx = 0
  private lastCz = 0
  private hasUpdated = false
  /** farSurface を持つ保持タイル数（低画質の毎回走査を避けるため） */
  private farSurfaceTiles = 0
  /**
   * 脇の道路までの距離（Underpass.beside）の覚え書き。同じエッジ・側・
   * 距離・探す上限では結果が決定的で、タイル作り直しや隣タイル生成で
   * 同じ判定を繰り返すため。詳細エッジの追加・破棄で捨てる
   */
  private besideCache = new Map<string, Beside>()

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
  /** 低画質の軽量表示（路面の法線・粗さマップなし、細部は近くだけ） */
  private lite = false
  /** 街灯の点灯度合い 0〜1（光だまりと、低画質の路面の明るさ補正に使う） */
  private lampOn = 0
  private maskMat: THREE.MeshBasicMaterial
  private tunnelMaskMat: THREE.MeshBasicMaterial
  private zebraMat: THREE.MeshStandardMaterial
  /** 本線の実線を隠して、点線を描く帯 */
  private dashMat: THREE.MeshStandardMaterial
  /** 車線の増減で斜めに引く白線 */
  private taperMat = new THREE.MeshStandardMaterial({
    color: 0xe4e4dc,
    roughness: 0.8,
    // 夜・トンネル内の再帰反射（setNight で lampOn に比例。眩しさ上限より桁違いに下）
    emissive: 0xfff6e0,
    emissiveIntensity: 0,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  })
  // 交差点の床は、合流・分岐では本線の帯の上に重ねるので、どの路面より手前に描く
  private junctionMat = new THREE.MeshStandardMaterial({
    color: 0x3d4046,
    roughness: 0.95,
    emissive: new THREE.Color(1, 0.9, 0.78),
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -7,
  })
  private junctionWalkMat = new THREE.MeshStandardMaterial({
    color: 0x9a968c,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })
  // 植樹帯（低い植え込みの緑と土）。幅の推定が外れて向かいの車道にはみ出した分は、
  // 路面のステンシル型（下記）で切り取る
  private plantingMat = new THREE.MeshStandardMaterial({
    map: plantingTexture(),
    roughness: 0.95,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 1,
    stencilFunc: THREE.NotEqualStencilFunc,
  })
  // 自転車通行帯（青い路面標示。路面より手前に描く）
  private bikeLaneMat = new THREE.MeshStandardMaterial({
    map: bikeLaneTexture(),
    roughness: 0.9,
    emissive: 0x1d5fa8,
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  })
  /** バス専用（赤茶）・優先（青灰）のカラー舗装。路面文字の下に敷く */
  private busLaneDedicatedMat = new THREE.MeshStandardMaterial({
    color: 0x7a4638, roughness: 0.92, emissive: 0x7a4638, emissiveIntensity: 0,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  })
  private busLanePriorityMat = new THREE.MeshStandardMaterial({
    color: 0x3d5a6b, roughness: 0.92, emissive: 0x3d5a6b, emissiveIntensity: 0,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  })
  private crosswalkMat = new THREE.MeshStandardMaterial({
    map: crosswalkTexture(),
    color: 0xe8e8e0,
    roughness: 0.85,
    emissive: 0xfff6e0,
    emissiveIntensity: 0,
    alphaTest: 0.5,
    polygonOffset: true,
    polygonOffsetFactor: -9,
    polygonOffsetUnits: -9,
  })
  private junctionMarkMat = new THREE.MeshStandardMaterial({
    color: 0xe8e8e0,
    roughness: 0.85,
    emissive: 0xfff6e0,
    emissiveIntensity: 0,
    polygonOffset: true,
    polygonOffsetFactor: -9,
    polygonOffsetUnits: -9,
  })
  private curbMat = new THREE.MeshStandardMaterial({
    map: sidewalkTexture(),
    roughness: 0.95,
    side: THREE.DoubleSide,
  })
  /**
   * K6 舗装種別の共有マテリアル（1 インターロッキング / 2 石張り）。
   * 中画質以上でその種別の歩道が初めて必要になったときだけ作る
   * （低画質ではテクスチャもマテリアルも増えない。最大3個で固定）。
   */
  private curbMats: (THREE.MeshStandardMaterial | null)[] = [null, null, null]
  /** hero PBR 読み込み済みセット（後から作る舗装マテリアルへも適用するため） */
  private heroSidewalkSet: PbrSet | null = null
  private heroCurbSet: PbrSet | null = null

  /** 舗装種別の共有マテリアル（0 は従来の curbMat） */
  private curbMaterial(variant: SidewalkPaving): THREE.MeshStandardMaterial {
    if (variant === 0) return this.curbMat
    let mat = this.curbMats[variant]
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({
        map: sidewalkTexture(variant),
        roughness: 0.95,
        side: THREE.DoubleSide,
      })
      const pbr = cachedPbrSet('texture/sidewalk')
      if (pbr) applyPbrToMaterial(mat, pbr)
      if (this.heroSidewalkSet) {
        applyHeroPbr(mat, this.heroSidewalkSet, HERO_SPECS.sidewalk,
          this.heroCurbSet ? { set: this.heroCurbSet, spec: HERO_SPECS.curb } : undefined)
        setHeroEnabled(mat, this.heroOn && !this.lite)
        setHeroWet(mat, this.heroWet)
      }
      this.curbMats[variant] = mat
    }
    return mat
  }

  /** hero PBR を適用するマテリアル一式（舗装種別＋壁＋ガードレール） */
  private heroMats(): THREE.MeshStandardMaterial[] {
    return [this.curbMat,
      ...this.curbMats.filter((m): m is THREE.MeshStandardMaterial => m !== null),
      this.wallMat, this.guardBeamMat]
  }

  /**
   * K6: エッジの歩道舗装（地区・道路の格・エッジIDで決定的に決める。
   * sidewalkPaving.ts）。低画質は常に平板＝従来表示。両側・逆向き
   * エッジでそろうよう側は入力に入れず、IDは元エッジへ正規化する。
   */
  private pavingVariant(e: Edge): SidewalkPaving {
    return sidewalkPavingVariant({
      kind: e.kind,
      x: e.cx,
      z: e.cz,
      edgeId: e.reverseOf >= 0 ? e.reverseOf : e.id,
      lite: this.lite,
    })
  }
  private barrierMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(),
    // 同じ絵をバンプにも使い、横桟・継ぎ目に斜光で陰影を付ける（lite時は外す）
    bumpMap: barrierTexture(),
    bumpScale: 0.6,
    roughness: 0.55,
    metalness: 0.25,
    envMapIntensity: 0.7,
    side: THREE.DoubleSide,
  })
  /** ガードレールの支柱（白い塗装鋼管） */
  private guardMat = new THREE.MeshStandardMaterial({ color: 0xf1f1ec, roughness: 0.42, metalness: 0.2, envMapIntensity: 0.8, side: THREE.DoubleSide })
  /**
   * ガードレールの白ビーム（塗装鋼板。下端の汚れ・雨筋・擦り傷・ボルトの絵。
   * 単色だと新品のプラスチックに見えるため textures.ts guardrailTexture を貼る。
   * UV は u=距離/4m、v=ビーム下端0〜上端1）
   */
  private guardBeamMat = new THREE.MeshStandardMaterial({
    map: guardrailTexture(), roughness: 0.45, metalness: 0.15, envMapIntensity: 0.8, side: THREE.DoubleSide,
  })
  /**
   * 東京都道の歩道ガードレール（濃い緑の細い金属フェンス。アーチ状の
   * 横桟が繰り返される絵を透過で描く。国道・他県の県道は白い波型ビーム）
   */
  private guardGreenMat = new THREE.MeshStandardMaterial({
    map: tokyoFenceTexture(), alphaTest: 0.35, roughness: 0.45, metalness: 0.35,
    envMapIntensity: 0.7, side: THREE.DoubleSide,
  })
  /** 東京都道フェンスの支柱（濃い緑の塗装鋼管） */
  private guardGreenPostMat = new THREE.MeshStandardMaterial({ color: GUARDRAIL_TOKYO_GREEN, roughness: 0.45, metalness: 0.35, envMapIntensity: 0.7, side: THREE.DoubleSide })
  private panelWallMat = new THREE.MeshStandardMaterial({
    map: panelWallTexture(),
    bumpMap: panelWallTexture(),
    bumpScale: 0.8,
    roughness: 0.5,
    metalness: 0.4,
    envMapIntensity: 0.7,
    side: THREE.DoubleSide,
  })
  private fenceMat = new THREE.MeshStandardMaterial({
    map: fenceTexture(),
    alphaTest: 0.4,
    roughness: 0.45,
    metalness: 0.6,
    side: THREE.DoubleSide,
  })
  private pierMat = new THREE.MeshStandardMaterial({
    map: pierTexture(),
    bumpMap: pierTexture(),
    bumpScale: 0.5,
    color: 0xe6e0d2,
    roughness: 0.94,
    envMapIntensity: 0.45,
  })
  private pipeMat = new THREE.MeshStandardMaterial({ color: 0x4a4d52, roughness: 0.6, metalness: 0.4 })
  private manholeMat = new THREE.MeshStandardMaterial({ color: 0x33353a, roughness: 0.55, metalness: 0.55 })
  private grateMat = new THREE.MeshStandardMaterial({ color: 0x2a2b2e, roughness: 0.6, metalness: 0.5 })
  private delineatorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
  /** 一般道オーバーパスのラバーポール（オレンジのゴム＋白い反射帯。夜は反射帯が光る） */
  private overpassPoleMat = new THREE.MeshStandardMaterial({
    map: rubberPoleTexture(), roughness: 0.65, envMapIntensity: 0.5,
    emissive: 0xffffff, emissiveMap: rubberPoleTexture(true), emissiveIntensity: 0.04,
  })
  /** 一般道オーバーパスの中央分離帯の両脇のオレンジ線 */
  private overpassLineMat = new THREE.MeshStandardMaterial({
    color: 0xe8862a, roughness: 0.85,
    emissive: 0xe8862a, emissiveIntensity: 0,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
  })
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
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  // ---- muse-road: 構造物・設備の共有マテリアル（タイルごとに作らない） ----
  private overlayMat = new THREE.MeshStandardMaterial({
    map: asphaltOverlayTexture(), transparent: true, depthWrite: false,
    roughness: 0.96, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  })
  private steelMat = new THREE.MeshStandardMaterial({
    map: steelGirderTexture(), bumpMap: steelGirderTexture(), bumpScale: 0.35,
    roughness: 0.52, metalness: 0.48, envMapIntensity: 0.75, side: THREE.DoubleSide,
  })
  private darkSteelMat = new THREE.MeshStandardMaterial({
    color: 0x3d4348, roughness: 0.58, metalness: 0.55, envMapIntensity: 0.6, side: THREE.DoubleSide,
  })
  private tunnelWallMat = new THREE.MeshStandardMaterial({
    map: tunnelWallTexture(), bumpMap: tunnelWallTexture(), bumpScale: 0.3,
    roughness: 0.72, envMapIntensity: 0.35, side: THREE.DoubleSide,
  })
  private tunnelCeilMat = new THREE.MeshStandardMaterial({
    map: tunnelCeilingTexture(), roughness: 0.9, envMapIntensity: 0.25, side: THREE.DoubleSide,
  })
  private barrierMetalMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(1), bumpMap: barrierTexture(1), bumpScale: 0.6,
    roughness: 0.58, metalness: 0.35, envMapIntensity: 0.7, side: THREE.DoubleSide,
  })
  private roadPatchMat = new THREE.MeshStandardMaterial({
    map: roadPatchTexture(), transparent: true, depthWrite: false, roughness: 0.95,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  })
  /** 路側・トンネル設備の筐体（色はインスタンス色） */
  private gearMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.35, envMapIntensity: 0.6 })
  /** シェブロン板の共有マテリアル（タイルごとに作らない。夜・トンネルで再帰反射） */
  private chevronMatL = new THREE.MeshStandardMaterial({
    map: chevronTexture(-1), roughness: 0.5,
    emissive: 0xffffff, emissiveMap: chevronTexture(-1), emissiveIntensity: 0.18,
  })
  private chevronMatR = new THREE.MeshStandardMaterial({
    map: chevronTexture(1), roughness: 0.5,
    emissive: 0xffffff, emissiveMap: chevronTexture(1), emissiveIntensity: 0.18,
  })
  private curveMatL = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('curveL'), emissiveMap: roadsideSignTexture('curveL'),
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.6, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
  })
  private curveMatR = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('curveR'), emissiveMap: roadsideSignTexture('curveR'),
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.6, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
  })
  private barrierClearMat = new THREE.MeshStandardMaterial({
    color: 0xaecfc6, transparent: true, opacity: 0.36, roughness: 0.16, metalness: 0.08,
    envMapIntensity: 1.1, side: THREE.DoubleSide, depthWrite: false,
  })
  private guideStripMat = new THREE.MeshBasicMaterial({ color: 0x1fae5c, toneMapped: false, side: THREE.DoubleSide })
  private jointMat = new THREE.MeshStandardMaterial({
    map: expansionJointTexture(), roughness: 0.5, metalness: 0.6,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  })
  private arrowMat = new THREE.MeshStandardMaterial({
    map: laneArrowTexture(), transparent: true, alphaTest: 0.3, roughness: 0.82,
    emissive: 0xfff6e0, emissiveMap: laneArrowTexture(), emissiveIntensity: 0,
    polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8,
  })
  private exitSignMat = new THREE.MeshStandardMaterial({
    map: emergencyExitTexture(0), emissive: 0xffffff, emissiveMap: emergencyExitTexture(0),
    emissiveIntensity: 0.75, roughness: 0.6, side: THREE.DoubleSide,
  })
  private phoneSignMat = new THREE.MeshStandardMaterial({
    map: emergencyPhoneTexture(), emissive: 0xffffff, emissiveMap: emergencyPhoneTexture(),
    emissiveIntensity: 0.28, roughness: 0.6, side: THREE.DoubleSide,
  })
  private distanceMat = new THREE.MeshStandardMaterial({
    map: distanceMarkerTexture(), emissive: 0xffffff, emissiveMap: distanceMarkerTexture(),
    emissiveIntensity: 0.18, roughness: 0.6, side: THREE.DoubleSide,
  })
  private vmsMat = new THREE.MeshStandardMaterial({
    map: messageSignTexture(), emissive: 0xffffff, emissiveMap: messageSignTexture(),
    emissiveIntensity: 0.95, roughness: 0.7, side: THREE.DoubleSide,
  })
  private vmsMatB = new THREE.MeshStandardMaterial({
    map: messageSignTexture('車間距離'), emissive: 0xffffff, emissiveMap: messageSignTexture('車間距離'),
    emissiveIntensity: 0.95, roughness: 0.7, side: THREE.DoubleSide,
  })
  private vmsMatC = new THREE.MeshStandardMaterial({
    map: messageSignTexture('前方注意'), emissive: 0xffffff, emissiveMap: messageSignTexture('前方注意'),
    emissiveIntensity: 0.95, roughness: 0.7, side: THREE.DoubleSide,
  })
  private drumMat = new THREE.MeshStandardMaterial({ map: cushionDrumTexture(), roughness: 0.72, envMapIntensity: 0.5 })
  private cabinetMat = new THREE.MeshStandardMaterial({ color: 0x8f979c, roughness: 0.55, metalness: 0.4 })
  private phoneBoxMat = new THREE.MeshStandardMaterial({ color: 0xb81c1c, roughness: 0.5, metalness: 0.25 })
  private reflectorMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
  /** 路面反射鋲。昼は小さな鋲、夜・トンネルでは再帰反射で浮く */
  private roadStudMat = new THREE.MeshBasicMaterial({ color: 0x555555, toneMapped: false })
  private cameraMat = new THREE.MeshStandardMaterial({ color: 0xd8dadd, roughness: 0.45, metalness: 0.3 })
  /** 重なりの整理結果（プレイヤーの壁の当たり判定にも使う） */
  readonly layout: RoadLayout
  private surfaceMats = new Map<string, THREE.MeshStandardMaterial>()
  /** 遠くの路面（模様なし。色は路面の画像の平均） */
  private farSurfaceMat = new THREE.MeshStandardMaterial({
    color: 0x46494e,
    roughness: 0.95,
    emissive: new THREE.Color(1, 0.9, 0.78),
    emissiveIntensity: 0,
  })
  private farColorSet = false
  /** 映り込みを撮る間だけ隠したもの */
  private hiddenForReflection: THREE.Object3D[] = []
  private boxGeo = new THREE.BoxGeometry(1, 1, 1)
  private poleGeo = new THREE.CylinderGeometry(0.065, 0.11, 1, 7, 1, true)
  /** ガードレールの丸支柱（半径0.5・高さ1を拡大して使う） */
  private guardPostGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 8)
  /** ラバーポール（実寸の円柱。少し先細り） */
  private overpassPoleGeo = new THREE.CylinderGeometry(OVERPASS_POLE_R * 0.8, OVERPASS_POLE_R, OVERPASS_POLE_H, 8)
  private manholeGeo = new THREE.CircleGeometry(0.34, 12).rotateX(-Math.PI / 2)
  private grateGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  private poolGeo: THREE.PlaneGeometry
  /** 標識板（表だけ絵。裏は箱の筐体で隠す） */
  private signGeo = new THREE.PlaneGeometry(1, 1)
  private drumGeo = new THREE.CylinderGeometry(0.42, 0.46, 0.95, 14)
  private fanGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 14, 1, true).rotateZ(Math.PI / 2)
  private roundPierGeo = new THREE.CylinderGeometry(0.5, 0.56, 1, 14)
  /** K1: 橋脚頭部の張り出し形（単位台形。上端が長く下端は72%に絞れる） */
  private pierCapGeo = makePierCapGeometry()
  private lampBaseGeo = new THREE.CylinderGeometry(0.22, 0.28, 0.5, 10)

  private terrain: Terrain | null
  /** 行政界（東京都道の緑ガードレール判定用。無ければ全部白いまま） */
  private boundaries: BoundaryIndex | null = null
  /** 外部街灯モデル（未登録なら null で手続き生成の柱・アーム・灯具） */
  private streetlightParts: ModelPart[] | null = null
  private streetlightHeight = 0
  /** 実在の街灯（P6）。データが無い・低画質では空のままで等間隔配置になる */
  private realLamps = new RealLampIndex()
  private lampSource: PointTileSource
  private lampResident: PointTileResident<{ lamps: [number, number][] }>
  /** manifest の状態。absent = データ未配置（このセッションでは再試行しない） */
  private lampManifest: 'unknown' | 'ready' | 'absent' = 'unknown'
  private lampRetryAt = 0
  private lampRoads: NearestRoadIndex | null = null
  /** 橋の高欄（P8）の有効判定。null = 自動（表示半径から高画質以上とみなす） */
  private bridgeRailingOverride: boolean | null = null
  /** G14 hero-surface PBR（高画質以上で遅延読み込み。assets/heroPbr.ts） */
  private heroOn = false
  /** K3 ヒーローJCT上書きの画質段階（Game.applyQualityEffects が渡す） */
  private heroJctQuality: HeroJctQuality = 'off'
  private heroLoading = false
  private heroWet = 0
  private bridgeRailMats: Record<BridgeRailingType, THREE.MeshStandardMaterial>

  constructor(
    private net: RoadNetwork,
    opts: { lightPools: boolean; terrain?: Terrain | null; boundaries?: BoundaryIndex | null },
  ) {
    this.terrain = opts.terrain ?? null
    this.boundaries = opts.boundaries ?? null
    this.streetlightParts = cachedModelParts('streetlight')
    if (this.streetlightParts) this.streetlightHeight = modelPartsHeight(this.streetlightParts)
    const concrete = concreteTexture()
    this.wallMat = new THREE.MeshStandardMaterial({ map: concrete, color: 0xe3ddd0, roughness: 0.92, envMapIntensity: 0.5, side: THREE.DoubleSide })
    const concretePbr = cachedPbrSet('texture/concrete')
    if (concretePbr) applyPbrToMaterial(this.wallMat, concretePbr)
    // 型枠継ぎ目・セパ穴に斜光で陰影を付ける。外部PBRの法線がある場合は二重にしない
    if (!this.wallMat.normalMap) {
      this.wallMat.bumpMap = concrete
      this.wallMat.bumpScale = 0.5
    }
    const sidewalkPbr = cachedPbrSet('texture/sidewalk')
    if (sidewalkPbr) applyPbrToMaterial(this.curbMat, sidewalkPbr)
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
      opacity: 0.075,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      // 交差点の床・横断歩道（-7〜-9）より手前に（交差点の中も照らす）
      polygonOffsetFactor: -10,
      polygonOffsetUnits: -10,
    })
    // 路面の形に地面・土地利用・水面を消すための型（色は描かず、ステンシルに印を付ける）。
    // 路面の高さは地形の標高をならして決めるため、場所によっては地形や土地利用の面の方が
    // 路面より高くなり、道路が緑地に埋まって見える。地面に近い道路はすべて型を作り、
    // その範囲の地面側を描かないことで、路面が常に見えるようにする（掘割も同じ仕組み）
    this.maskMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
      stencilFunc: THREE.AlwaysStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    })
    // 予備平面（-2.6m）が箱の中を横切るトンネルだけ、平面の高さに型を張って
    // 平面だけを消す（値2）。地面・土地利用・水面は「値1でない所」を描くため、
    // トンネルの上の地面に穴はあかない。値1の型と重なる所では値1が勝つよう、
    // こちらは先に描く（renderOrder -11）。カメラが平面より下にいても
    // 型が効くよう両面にする（平面と同平面なので、消しすぎにはならない）
    this.tunnelMaskMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      stencilWrite: true,
      stencilRef: TUNNEL_BACKUP_MASK_STENCIL,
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
      emissive: 0xfff6e0, emissiveMap: zebraTexture(), emissiveIntensity: 0,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    })
    this.dashMat = new THREE.MeshStandardMaterial({
      map: laneDashTexture(),
      roughness: 0.82,
      emissive: 0xfff6e0, emissiveMap: laneDashTexture(), emissiveIntensity: 0,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    })
    // Muse 20 接続: 街灯プールの解析配光と、標示・交差点床の質感。
    // ライト・描画パスは増やさず、既存マテリアルへシェーダーを差し込むだけ
    enhancePoolMaterial(this.poolMat)
    enhancePoolMaterial(this.tunnelPoolMat, { tunnel: true })
    enhanceRoadMaterial(this.junctionMat, { kind: 'primary' })
    for (const m of [this.zebraMat, this.dashMat, this.taperMat, this.crosswalkMat,
      this.junctionMarkMat, this.arrowMat, this.bikeLaneMat, this.redPaveMat, this.jointMat]) {
      enhanceRoadMaterial(m, { markingOnly: true, autoWet: false })
    }
    // K7（2026-12-26）: 擁壁・壁高欄／鋼桁／遮音壁パネル／金属パネルの
    // 面（パネル）ごとの明度抽選。既存共有マテリアル5個へシェーダーを
    // 注入するだけ（新規マテリアル・描画命令なし。faceVariation.ts）。
    // 画質ゲートは G4 デカールと同じ状態で中画質以上だけ、低画質は従来表示
    enhanceFaceVariationMaterial(this.wallMat, 'wall')
    enhanceFaceVariationMaterial(this.steelMat, 'girder')
    enhanceFaceVariationMaterial(this.barrierMat, 'noisePanel')
    enhanceFaceVariationMaterial(this.barrierMetalMat, 'noisePanel')
    enhanceFaceVariationMaterial(this.panelWallMat, 'panelWall')
    this.layout = new RoadLayout(net, (x, z) => this.groundY(x, z))
    this.indexTiles()
    // 実在の街灯（P6）: 1kmタイルを近傍だけ読む。manifest が無いデータでは
    // 全域JSONを読まずに諦める（update 側で判定。未配置でも従来表示のまま）
    this.lampSource = PointTileSource.for(`${DATA}/facilities/street-lamps.json`)
    this.lampResident = new PointTileResident(
      this.lampSource,
      (key, data) => {
        const points = parseStreetLampTile(data)
        if (this.realLamps.addTile(key, points) > 0) this.invalidateLampTiles(key, points)
      },
      (key) => {
        if (this.realLamps.removeTile(key) > 0) this.invalidateLampTiles(key)
      },
    )
    this.bridgeRailMats = {
      steel: new THREE.MeshStandardMaterial({ color: BRIDGE_RAILING_SPECS.steel.color, roughness: 0.42, metalness: 0.6, envMapIntensity: 0.8, side: THREE.DoubleSide }),
      standard: new THREE.MeshStandardMaterial({ color: BRIDGE_RAILING_SPECS.standard.color, roughness: 0.48, metalness: 0.55, envMapIntensity: 0.7, side: THREE.DoubleSide }),
      slim: new THREE.MeshStandardMaterial({ color: BRIDGE_RAILING_SPECS.slim.color, roughness: 0.52, metalness: 0.5, envMapIntensity: 0.6, side: THREE.DoubleSide }),
    }
  }

  /**
   * 橋の高欄（P8）を出すか。既定は自動で、表示半径 2000m 以上
   * （高・最高画質の roadRadius）を高画質以上とみなす。画質側から
   * 明示したい場合は統合側が applyQualityEffects で
   * setBridgeRailingEnabled(quality.detailRadius >= 1400) のように渡す。
   * 切り替わったら生成済みタイルを作り直す（壁⇄高欄が生成時に決まるため）。
   */
  setBridgeRailingEnabled(on: boolean | null): void {
    if (this.bridgeRailingOverride === on) return
    const before = this.bridgeRailingOn()
    this.bridgeRailingOverride = on
    if (this.bridgeRailingOn() === before) return
    for (const t of [...this.tiles]) this.disposeTile(t)
    this.refreshPending()
  }

  /**
   * K3 ヒーローJCT上書き（heroJct.ts）を出すか。統合側が
   * applyQualityEffects で
   * setHeroJctQuality(heroJctQualityFor(quality.detailRadius, quality.lite))
   * のように渡す想定（高画質以上=全部、中画質=橋脚・桁だけ半分）。
   * 切り替わったら生成済みタイルを作り直す（橋脚間隔・桁形式・遮音壁
   * 区間が生成時に決まるため。橋の高欄と同じ扱い）。
   */
  setHeroJctQuality(q: HeroJctQuality): void {
    if (this.heroJctQuality === q) return
    this.heroJctQuality = q
    for (const t of [...this.tiles]) this.disposeTile(t)
    this.refreshPending()
  }

  private bridgeRailingOn(): boolean {
    if (this.lite) return false
    return this.bridgeRailingOverride ?? this.lastRadius >= 2000
  }

  /**
   * G14 hero-surface PBR（歩道・縁石・コンクリート壁・ガードレール）を
   * 有効にするか。統合側が applyQualityEffects で
   * setHeroPbrEnabled(heroGate(quality.detailRadius, quality.lite)) のように
   * 渡す想定（高画質以上だけ true）。初回有効化でテクスチャを遅延読み込みし、
   * 読めた面だけ手続き生成の色へ detail / 法線 / 粗さの変調を重ねる。
   * 読み込み失敗・無効化時は手続き生成のまま／手続き生成へ戻る。
   * タイルの作り直しは不要（共有マテリアルへの適用のため）。
   */
  setHeroPbrEnabled(on: boolean): void {
    this.heroOn = on
    if (on && !this.heroLoading && !heroApplied(this.curbMat)
      && !heroApplied(this.wallMat) && !heroApplied(this.guardBeamMat)) {
      this.heroLoading = true
      void Promise.all([
        loadPbrSet(HERO_SPECS.sidewalk.key),
        loadPbrSet(HERO_SPECS.curb.key),
        loadPbrSet(HERO_SPECS.wall.key),
        loadPbrSet(HERO_SPECS.guardrail.key),
      ]).then(([sidewalk, curb, wall, guardrail]) => {
        this.heroLoading = false
        if (sidewalk) {
          this.heroSidewalkSet = sidewalk
          this.heroCurbSet = curb ?? null
          // 舗装種別マテリアル（K6）にも同じ変調を重ねる（ベースカラーの
          // 舗装模様と点字ブロックは残る）。後から作る分は curbMaterial が適用する
          for (const mat of [this.curbMat,
            ...this.curbMats.filter((m): m is THREE.MeshStandardMaterial => m !== null)]) {
            applyHeroPbr(mat, sidewalk, HERO_SPECS.sidewalk,
              curb ? { set: curb, spec: HERO_SPECS.curb } : undefined)
          }
        }
        if (wall) applyHeroPbr(this.wallMat, wall, HERO_SPECS.wall)
        if (guardrail) applyHeroPbr(this.guardBeamMat, guardrail, HERO_SPECS.guardrail)
        this.refreshHero()
      })
      return
    }
    this.refreshHero()
  }

  /** 濡れ具合 0〜1（雨・雨上がり）。統合側が wetBlend を渡す想定 */
  setHeroWet(wet: number): void {
    this.heroWet = wet
    for (const m of this.heroMats()) setHeroWet(m, wet)
  }

  private refreshHero(): void {
    const on = this.heroOn && !this.lite
    for (const m of this.heroMats()) {
      setHeroEnabled(m, on)
      setHeroWet(m, this.heroWet)
    }
  }

  /**
   * 実街灯データタイルの出入りで、影響する生成済み道路タイルを作り直させる。
   * 同じタイルは常に対象。隣タイルは、抑制半径が境界をまたぐ点がある
   * 場合だけ（初期読み込みで周囲を何度も作り直さないため）。
   * 削除時は点が分からないので周囲 3x3 枚を対象にする（遠ざかった時だけ）。
   */
  private invalidateLampTiles(dataKey: string, points?: readonly { x: number; z: number }[]): void {
    const [tx, tz] = dataKey.split('_').map(Number)
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return
    const margin = REAL_LAMP_SUPPRESS_M + 5
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        if (points && (i !== 0 || j !== 0)) {
          const nearBorder = points.some((pt) =>
            (i < 0 ? pt.x - tx * ROAD_TILE < margin : i > 0 ? (tx + 1) * ROAD_TILE - pt.x < margin : true) &&
            (j < 0 ? pt.z - tz * ROAD_TILE < margin : j > 0 ? (tz + 1) * ROAD_TILE - pt.z < margin : true))
          if (!nearBorder) continue
        }
        const tile = this.built.get(`${tx + i}_${tz + j}`)
        if (tile) this.disposeTile(tile)
      }
    }
    this.refreshPending()
  }

  /** 実街灯タイルの近傍読み込みを進める（update から呼ぶ） */
  private updateRealLamps(x: number, z: number, radius: number): void {
    if (this.lite || this.lampManifest === 'absent') return
    if (this.lampManifest === 'unknown') {
      if (Date.now() < this.lampRetryAt) return
      this.lampRetryAt = Date.now() + 5000
      void this.lampSource.init().then((manifest) => {
        if (manifest) this.lampManifest = 'ready'
        // manifest が無く旧形式と確定した = データ未配置。全域JSONは読まない
        else if (this.lampSource.isLegacy) this.lampManifest = 'absent'
        // 一時障害は unknown のまま 5 秒後に再試行
      }).catch(() => { /* 次回再試行 */ })
      return
    }
    this.lampResident.update(x, z, radius + ROAD_TILE, radius + ROAD_TILE + 1500)
  }

  /**
   * 生成中タイルの中の実位置の街灯を立てる（P6）。
   * アームは一番近い一般道の方へ張り出し、光だまりは道路側に置く。
   * 他の道路の路面に刺さる位置・道路から遠すぎる位置（公園の奥など）は
   * 柱を立てない（等間隔側の抑制もその分だけ効くが、暗くはならない範囲）。
   */
  private buildRealLamps(key: string): void {
    if (this.realLamps.size === 0) return
    const [tx, tz] = key.split('_').map(Number)
    const points = this.realLamps.pointsInRect(
      tx * ROAD_TILE, tz * ROAD_TILE, (tx + 1) * ROAD_TILE, (tz + 1) * ROAD_TILE,
    )
    if (points.length === 0) return
    this.lampRoads ??= new NearestRoadIndex(this.net)
    const tp = this.tileParts((tx + 0.5) * ROAD_TILE, (tz + 0.5) * ROAD_TILE)
    const CAP = 800
    let placed = 0
    for (const p of points) {
      if (placed >= CAP) break
      const road = this.lampRoads.query(p.x, p.z)
      if (!road || road.dist > 45) continue
      const baseY = this.groundY(p.x, p.z)
      if (this.layout.occupancy.inside(p.x, p.z, baseY - 1, baseY + 8)) continue
      const poleH = 7
      // 道路への向き（単位ベクトル）。道路の真上なら進行方向の左へ倒す
      let ax = road.x - p.x
      let az = road.z - p.z
      const al = Math.hypot(ax, az)
      if (al < 0.5) {
        ax = -road.dz
        az = road.dx
      } else {
        ax /= al
        az /= al
      }
      const arm = 1.6
      const hx = p.x + ax * arm
      const hz = p.z + az * arm
      const roadYaw = Math.atan2(-road.dz, road.dx)
      if (this.streetlightParts && this.streetlightHeight > 0) {
        const sc = poleH / this.streetlightHeight
        tp.lampModels.add(p.x, baseY, p.z, Math.atan2(-az, ax), sc, sc, sc)
      } else {
        tp.poles.add(p.x, baseY + poleH / 2, p.z, roadYaw, 1, poleH, 1)
        tp.lampBases.add(p.x, baseY + 0.25, p.z, 0, 1, 1, 1)
        tp.arms.add(
          p.x + (ax * arm) / 2, baseY + poleH - 0.06, p.z + (az * arm) / 2,
          Math.atan2(-az, ax), arm + 0.25, 0.09, 0.09,
        )
        tp.heads.add(hx, baseY + poleH, hz, roadYaw, 1.0, 0.16, 0.48, LAMP_WHITE)
        tp.lampHousings.add(hx, baseY + poleH + 0.13, hz, roadYaw, 1.14, 0.12, 0.6)
      }
      // 光だまりは灯具の下寄りの路面へ（実位置の間隔が空く所は等間隔側が補う）
      tp.pools.add(
        hx + ax * 1.5, baseY + 0.06, hz + az * 1.5, roadYaw,
        30, 1, 15, LAMP_WHITE,
      )
      placed++
    }
  }

  private tileParts(x: number, z: number): TileParts {
    if (this.buildingKey !== null) {
      if (!this.inBuildingTile(x, z)) {
        this.sink ??= this.makeParts()
        return this.sink
      }
      let t = this.parts.get(this.buildingKey)
      if (!t) {
        t = this.makeParts()
        this.parts.set(this.buildingKey, t)
      }
      return t
    }
    const key = `${Math.floor(x / ROAD_TILE)}_${Math.floor(z / ROAD_TILE)}`
    let t = this.parts.get(key)
    if (!t) {
      t = this.makeParts()
      this.parts.set(key, t)
    }
    return t
  }

  /** 点が生成中タイルの中か（生成中でなければ true。捨てる分は生成自体を省略できる） */
  private inBuildingTile(x: number, z: number): boolean {
    if (this.buildingKey === null) return true
    return Math.floor(x / ROAD_TILE) === this.buildingTx && Math.floor(z / ROAD_TILE) === this.buildingTz
  }

  /** パーツの行き先が捨て先（生成中タイル以外）か */
  private isSink(tp: TileParts): boolean {
    return this.buildingKey !== null && tp === this.sink
  }

  /** 点から生成中タイル矩形までの距離（中なら0。生成中でなければ0） */
  private distToBuildingTile(x: number, z: number): number {
    if (this.buildingKey === null) return 0
    const dx = Math.max(this.buildingTx * ROAD_TILE - x, x - (this.buildingTx + 1) * ROAD_TILE, 0)
    const dz = Math.max(this.buildingTz * ROAD_TILE - z, z - (this.buildingTz + 1) * ROAD_TILE, 0)
    return Math.hypot(dx, dz)
  }

  /** 脇の道路までの距離（覚え書き付き。結果は Underpass.beside と同じ） */
  private beside(e: Edge, side: number, s: number, max: number, out: Beside): Beside {
    const key = `${e.id}|${side}|${s}|${max}`
    const hit = this.besideCache.get(key)
    if (hit) {
      out.d = hit.d
      out.level = hit.level
      return out
    }
    this.layout.underpass.beside(e, side, s, max, out)
    if (this.besideCache.size > 262144) this.besideCache.clear()
    this.besideCache.set(key, { d: out.d, level: out.level })
    return out
  }

  /** 直近 update の中心・半径で、未生成タイルの実残数を数え直す */
  private refreshPending(): void {
    if (!this.hasUpdated) return
    this.pendingWorkCount = roadPendingCount(
      this.lastCx, this.lastCz, this.lastRadius, ROAD_TILE,
      (key) => this.tileEdges.has(key),
      (key) => this.built.has(key),
    )
  }

  private makeParts(): TileParts {
    return {
        surfaces: new Map(),
        walls: new GeoBuffer(),
        rails: new GeoBuffer(),
        zebra: new GeoBuffer(),
        dash: new GeoBuffer(),
        taper: new GeoBuffer(),
        mask: new GeoBuffer(),
        tunnelMask: new GeoBuffer(),
        pillars: new InstanceList(),
        poles: new InstanceList(),
        heads: new InstanceList(),
        lampModels: new InstanceList(),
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
        crosswalk: new GeoBuffer(),
        planting: new GeoBuffer(),
        bikeLane: new GeoBuffer(),
        busLaneDedicated: new GeoBuffer(),
        busLanePriority: new GeoBuffer(),
        curb: [new GeoBuffer(), new GeoBuffer(), new GeoBuffer()],
        barrier: new GeoBuffer(),
        beams: new InstanceList(),
        pipes: new InstanceList(),
        arms: new InstanceList(),
        manholes: new InstanceList(),
        grates: new InstanceList(),
      delineators: new InstanceList(),
      guard: new GeoBuffer(),
      guardPosts: new InstanceList(),
      walkGuard: new GeoBuffer(),
      walkGuardPosts: new InstanceList(),
      walkGuardGreen: new GeoBuffer(),
      walkGuardPostsGreen: new InstanceList(),
      panelWall: new GeoBuffer(),
      fence: new GeoBuffer(),
      fencePosts: new InstanceList(),
      overpassPoles: new InstanceList(),
      overpassLine: new GeoBuffer(),
      overlay: new GeoBuffer(),
      girders: new GeoBuffer(),
      drain: new GeoBuffer(),
      walkwayUnder: new GeoBuffer(),
      barrierMetal: new GeoBuffer(),
      roadPatches: new InstanceList(),
      roadsideGear: new InstanceList(),
      curveFacesL: new InstanceList(),
      curveFacesR: new InstanceList(),
      barrierClear: new GeoBuffer(),
      tunnelWalls: new GeoBuffer(),
      tunnelCeil: new GeoBuffer(),
      guideStrip: new GeoBuffer(),
      joints: new GeoBuffer(),
      crossGirders: new InstanceList(),
      boxGirders: new GeoBuffer(),
      boxRibs: new InstanceList(),
      pierFaces: new InstanceList(),
      bearings: new InstanceList(),
      footings: new InstanceList(),
      roundPiers: new InstanceList(),
      barrierPosts: new InstanceList(),
      scuppers: new InstanceList(),
      phones: new InstanceList(),
      phoneSigns: new InstanceList(),
      distanceMarkers: new InstanceList(),
      wallReflectors: new InstanceList(),
      roadStuds: new InstanceList(),
      drums: new InstanceList(),
      arrows: new InstanceList(),
      vmsBoards: new InstanceList(),
      vmsSigns: new InstanceList(),
      vmsSignsB: new InstanceList(),
      vmsSignsC: new InstanceList(),
      vmsPosts: new InstanceList(),
      exitSigns: new InstanceList(),
      fireBoxes: new InstanceList(),
      fans: new InstanceList(),
      cameras: new InstanceList(),
      portalFrames: new InstanceList(),
      lampBases: new InstanceList(),
      lampHousings: new InstanceList(),
      guardReflectors: new InstanceList(),
      bridgeRails: { steel: new GeoBuffer(), standard: new GeoBuffer(), slim: new GeoBuffer() },
      bridgeRailPosts: { steel: new InstanceList(), standard: new InstanceList(), slim: new InstanceList() },
    }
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
        // 凹凸は弱めに（強いと昼の日光で路面全体がギラギラ光る。2026-12-15 に 0.16 → 0.08）
        normalScale: new THREE.Vector2(0.08, 0.08),
        envMapIntensity: 0.85,
        // 低画質の夜の明るさ補正用（applyLiteRoadGlow で強さを決める。通常は0）
        emissive: new THREE.Color(1, 0.9, 0.78),
        emissiveIntensity: 0,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: order,
        polygonOffsetUnits: order,
      })
      if (this.lite) {
        m.userData.roughnessMap = m.roughnessMap
        m.userData.normalMap = m.normalMap
        m.roughnessMap = null
        m.normalMap = null
        m.envMapIntensity = 0
      }
      // Muse 20 接続: 道路種別・トンネル・橋梁・幅を渡して質感を分ける
      enhanceRoadMaterial(m, {
        kind: e.kind, tunnel: e.tunnel, bridge: e.bridge,
        widthM: e.width, lanes: e.oneway ? e.lanes : Math.max(2, e.lanes),
      })
      this.surfaceMats.set(key, m)
      this.applyLiteRoadGlow(m)
    }
    return m
  }

  /** 路面マテリアル一覧（濡れた路面の表現用。タイル生成で増える） */
  surfaceMaterials(): THREE.MeshStandardMaterial[] {
    return [...this.surfaceMats.values()]
  }

  /** エッジと交差点をタイルに割り振るだけ（ジオメトリは作らない） */
  private indexTiles(): void {
    for (const e of this.net.edges) this.indexEdge(e)
    for (const j of junctionsOf(this.net).junctions) this.indexJunction(j)
  }

  private indexEdge(e: Edge): string[] {
    if (this.indexedEdgeIds.has(e.id)) return []
    this.indexedEdgeIds.add(e.id)
    const M = 80
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < e.xs.length; i++) {
      if (e.xs[i] < minX) minX = e.xs[i]
      if (e.xs[i] > maxX) maxX = e.xs[i]
      if (e.zs[i] < minZ) minZ = e.zs[i]
      if (e.zs[i] > maxZ) maxZ = e.zs[i]
    }
    const keys: string[] = []
    for (let tx = Math.floor((minX - M) / ROAD_TILE); tx <= Math.floor((maxX + M) / ROAD_TILE); tx++) {
      for (let tz = Math.floor((minZ - M) / ROAD_TILE); tz <= Math.floor((maxZ + M) / ROAD_TILE); tz++) {
        const key = `${tx}_${tz}`
        const list = this.tileEdges.get(key)
        if (list) list.push(e)
        else this.tileEdges.set(key, [e])
        keys.push(key)
      }
    }
    return keys
  }

  private indexJunction(j: Junction): string[] {
    if (this.indexedJunctions.has(j)) return []
    this.indexedJunctions.add(j)
    const M = 80
    const keys: string[] = []
    for (let tx = Math.floor((j.x - M) / ROAD_TILE); tx <= Math.floor((j.x + M) / ROAD_TILE); tx++) {
      for (let tz = Math.floor((j.z - M) / ROAD_TILE); tz <= Math.floor((j.z + M) / ROAD_TILE); tz++) {
        const key = `${tx}_${tz}`
        const list = this.tileJunctions.get(key)
        if (list) list.push(j)
        else this.tileJunctions.set(key, [j])
        if (!this.tileEdges.has(key)) this.tileEdges.set(key, [])
        keys.push(key)
      }
    }
    return keys
  }

  /**
   * 走行中に常駐した詳細エッジ・再計算した交差点を描画タイルへ足す。
   * 既に作ったタイルは捨てて次の update で作り直す（先読み半径内なので
   * 通常は表示前に済む。間に合わない場合も読み込み画面には戻らない）。
   */
  addStreamed(
    edges: Edge[],
    addedJunctions: Junction[],
    removedJunctions: Junction[],
    touchedEdgeIds: ReadonlySet<number>,
    cx = 0,
    cz = 0,
  ): void {
    const dirty = new Set<string>()
    for (const e of edges) for (const k of this.indexEdge(e)) dirty.add(k)
    // 交差点再計算の影響は統合タイル近傍だけ。全域の描画タイル索引を
    // 毎回走査すると、ジャンプ直後のタイル完了ごとに重くなるため、
    // タイル中心が近傍（交差点計算半径2,600m＋余裕）の分だけ調べる
    const nearKey = (key: string) => {
      const [tx, tz] = key.split('_').map(Number)
      return Math.hypot((tx + 0.5) * ROAD_TILE - cx, (tz + 0.5) * ROAD_TILE - cz) <= 3600
    }
    const removed = new Set(removedJunctions)
    if (removed.size) {
      for (const j of removed) this.indexedJunctions.delete(j)
      for (const [key, list] of this.tileJunctions) {
        if (!nearKey(key)) continue
        const kept = list.filter((j) => !removed.has(j))
        if (kept.length !== list.length) {
          this.tileJunctions.set(key, kept)
          dirty.add(key)
        }
      }
    }
    for (const j of addedJunctions) for (const k of this.indexJunction(j)) dirty.add(k)
    if (touchedEdgeIds.size) {
      for (const [key, list] of this.tileEdges) {
        if (!nearKey(key)) continue
        if (list.some((e) => touchedEdgeIds.has(e.id))) dirty.add(key)
      }
      if (this.guardGaps) for (const id of touchedEdgeIds) this.guardGaps.delete(id)
      // 横断歩道ギャップは交差点再計算で変わる。対象エッジ分だけ落として
      // 次回参照時に全交差点から作り直す（guardGaps が未生成なら何もしない）
      if (addedJunctions.length || removedJunctions.length) this.guardGaps = null
    }
    for (const key of dirty) {
      const tile = this.built.get(key)
      if (tile) this.disposeTile(tile)
    }
    // 隣の道路が増えると立体歩道の要否（solidSide）が変わりうるので覚え直す
    if (edges.length || addedJunctions.length || removedJunctions.length) { this.solid.clear(); this.besideCache.clear() }
    // 捨てたタイル・新しく索引に入ったタイルの分を残作業に数え直す
    // （次の update まで pendingWork が0のままになるのを防ぐ）
    this.refreshPending()
  }

  /** 遠ざかった詳細エッジ・交差点を描画タイル索引から外す（粗グラフは残す） */
  evictStreamed(ids: ReadonlySet<number>, x: number, z: number, keepRadius: number): void {
    if (ids.size) {
      for (const id of ids) this.indexedEdgeIds.delete(id)
      for (const [key, list] of this.tileEdges) {
        const kept = list.filter((e) => !ids.has(e.id))
        if (kept.length !== list.length) {
          // エッジも交差点も無くなったタイルは索引から外す（空タイルを
          // 作り直す無駄と、残作業への計上をなくす。再び近づけば索引に戻る）
          if (kept.length === 0 && !(this.tileJunctions.get(key)?.length)) this.tileEdges.delete(key)
          else this.tileEdges.set(key, kept)
          const tile = this.built.get(key)
          if (tile) this.disposeTile(tile)
        }
      }
      if (this.guardGaps) for (const id of ids) this.guardGaps.delete(id)
    }
    for (const [key, list] of this.tileJunctions) {
      const kept = list.filter((j) => Math.hypot(j.x - x, j.z - z) <= keepRadius + ROAD_TILE)
      if (kept.length !== list.length) {
        for (const j of list) if (!kept.includes(j)) this.indexedJunctions.delete(j)
        this.tileJunctions.set(key, kept)
        if (kept.length === 0 && !(this.tileEdges.get(key)?.length)) this.tileEdges.delete(key)
      }
    }
    if (ids.size) { this.solid.clear(); this.besideCache.clear() }
    this.refreshPending()
  }

  /** タイル1つ分のジオメトリを作る */
  private buildTile(key: string): void {
    this.parts.clear()
    this.sink = null
    this.buildingKey = key
    const [btx, btz] = key.split('_').map(Number)
    this.buildingTx = btx
    this.buildingTz = btz
    try {
      for (const e of this.tileEdges.get(key) ?? []) this.buildEdge(e)
      this.buildJunctions(this.tileJunctions.get(key) ?? [])
      this.buildRealLamps(key)
    } finally {
      // 生成中に例外が出ても buildingKey を残さない。残ると以後のタイルの
      // パーツが全部 sink へ捨てられ、道路が二度と出なくなる
      this.buildingKey = null
      this.buildingTx = NaN
      this.buildingTz = NaN
      this.sink = null
    }
    const p = this.parts.get(key)
    this.parts.clear()
    if (!p) {
      const [tx, tz] = key.split('_').map(Number)
      const group = new THREE.Group()
      group.name = `road_${key}`
      this.root.add(group)
      const tile = { key, cx: (tx + 0.5) * ROAD_TILE, cz: (tz + 0.5) * ROAD_TILE, group, lod: -1 }
      this.tiles.push(tile)
      this.built.set(key, tile)
      return
    }
    {
      const [tx, tz] = key.split('_').map(Number)
      const group = new THREE.Group()
      group.name = `road_${key}`
      const tunnelMaskGeo = p.tunnelMask.toGeometry()
      if (tunnelMaskGeo) {
        const m = new THREE.Mesh(tunnelMaskGeo, this.tunnelMaskMat)
        m.name = 'mask'
        // 値1の型（-10）より先に描き、重なる所では値1で上書きさせる
        m.renderOrder = -11
        group.add(m)
      }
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
      // 遠くから見る用に、路面を1つにまとめたもの（色は首都高の路面の画像の平均）。
      // 低画質では表示範囲が FAR_R に届かず LOD2 にならないため複製を作らない
      // （roadRetention.ts。カスタムで表示半径を大きくした場合だけ作る）
      const makeFar = farParts.length > 0 && farSurfaceNeeded(this.lite, this.lastRadius, ROAD_TILE, FAR_R)
      if (makeFar && !this.farColorSet) {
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
      if (makeFar) {
        const merged = mergeGeometries(farParts, false)
        if (merged) {
          const m = new THREE.Mesh(merged, this.farSurfaceMat)
          m.name = 'farSurface'
          m.visible = false
          group.add(m)
          this.farSurfaceTiles++
        }
      }
      const zebraGeo = p.zebra.toGeometry()
      if (zebraGeo) {
        const m = new THREE.Mesh(zebraGeo, this.zebraMat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const dashGeo = p.dash.toGeometry()
      if (dashGeo) {
        const m = new THREE.Mesh(dashGeo, this.dashMat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const taperGeo = p.taper.toGeometry()
      if (taperGeo) {
        const m = new THREE.Mesh(taperGeo, this.taperMat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const redGeo = p.redPave.toGeometry()
      if (redGeo) {
        const m = new THREE.Mesh(redGeo, this.redPaveMat)
        m.name = MARKING_LOD_NAME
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
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const plantGeo = p.planting.toGeometry()
      if (plantGeo) {
        const m = new THREE.Mesh(plantGeo, this.plantingMat)
        m.name = 'surface'
        m.receiveShadow = true
        group.add(m)
      }
      const bikeGeo = p.bikeLane.toGeometry()
      if (bikeGeo) {
        const m = new THREE.Mesh(bikeGeo, this.bikeLaneMat)
        m.name = 'surface'
        m.receiveShadow = true
        group.add(m)
      }
      for (const [geo, mat] of [
        [p.busLaneDedicated, this.busLaneDedicatedMat],
        [p.busLanePriority, this.busLanePriorityMat],
      ] as const) {
        const g = geo.toGeometry()
        if (!g) continue
        const m = new THREE.Mesh(g, mat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const crossGeo = p.crosswalk.toGeometry()
      if (crossGeo) {
        const m = new THREE.Mesh(crossGeo, this.crosswalkMat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      // 歩道は舗装種別ごとに最大3メッシュ（K6。そのタイルに現れる種別だけ）
      for (let variant = 0; variant < p.curb.length; variant++) {
        const curbGeo = p.curb[variant].toGeometry()
        if (!curbGeo) continue
        const m = new THREE.Mesh(curbGeo, this.curbMaterial(variant as SidewalkPaving))
        m.name = 'surface'
        m.userData.pavingVariant = variant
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
      const beams = p.beams.toMesh(this.pierCapGeo, this.pierMat)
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
        delineators.name = MARKING_LOD_NAME
        group.add(delineators)
      }
      const guardGeo = p.guard.toGeometry()
      if (guardGeo) {
        const m = new THREE.Mesh(guardGeo, this.guardBeamMat)
        m.name = 'walls'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const guardPosts = p.guardPosts.toMesh(this.boxGeo, this.guardMat)
      if (guardPosts) {
        guardPosts.name = 'detail'
        guardPosts.castShadow = true
        group.add(guardPosts)
      }
      // 歩道のガードレールは細部扱い（遠いタイルでは描かない。支柱も同じ）
      const walkGuardGeo = p.walkGuard.toGeometry()
      if (walkGuardGeo) {
        const m = new THREE.Mesh(walkGuardGeo, this.guardBeamMat)
        m.name = 'detail'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const walkGuardPosts = p.walkGuardPosts.toMesh(this.guardPostGeo, this.guardMat)
      if (walkGuardPosts) {
        walkGuardPosts.name = 'detail'
        walkGuardPosts.castShadow = true
        group.add(walkGuardPosts)
      }
      const walkGuardGreenGeo = p.walkGuardGreen.toGeometry()
      if (walkGuardGreenGeo) {
        const m = new THREE.Mesh(walkGuardGreenGeo, this.guardGreenMat)
        m.name = 'detail'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const walkGuardPostsGreen = p.walkGuardPostsGreen.toMesh(this.guardPostGeo, this.guardGreenPostMat)
      if (walkGuardPostsGreen) {
        walkGuardPostsGreen.name = 'detail'
        walkGuardPostsGreen.castShadow = true
        group.add(walkGuardPostsGreen)
      }
      const panelGeo = p.panelWall.toGeometry()
      if (panelGeo) {
        const m = new THREE.Mesh(panelGeo, this.panelWallMat)
        m.name = 'barrier'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const fenceGeo = p.fence.toGeometry()
      if (fenceGeo) {
        const m = new THREE.Mesh(fenceGeo, this.fenceMat)
        m.name = 'barrier'
        m.castShadow = true
        group.add(m)
      }
      const fencePosts = p.fencePosts.toMesh(this.boxGeo, this.poleMat)
      if (fencePosts) {
        fencePosts.name = 'detail'
        group.add(fencePosts)
      }
      // ラバーポールは細部扱い（遠いタイルでは描かない。分離帯のコンクリートは壁として残る）
      const overpassPoles = p.overpassPoles.toMesh(this.overpassPoleGeo, this.overpassPoleMat)
      if (overpassPoles) {
        overpassPoles.name = 'detail'
        overpassPoles.castShadow = true
        group.add(overpassPoles)
      }
      const overpassLineGeo = p.overpassLine.toGeometry()
      if (overpassLineGeo) {
        const m = new THREE.Mesh(overpassLineGeo, this.overpassLineMat)
        m.name = MARKING_LOD_NAME
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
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
      // 外部街灯モデル（部品ごとに InstancedMesh。光だまりは従来どおり別に描く）
      if (this.streetlightParts && p.lampModels.count > 0) {
        for (const part of this.streetlightParts) {
          const m = p.lampModels.toMesh(part.geometry, part.material)
          if (m) {
            m.castShadow = true
            m.name = 'lamp'
            group.add(m)
          }
        }
      }
      for (const [list, mat] of [[p.chevronL, this.chevronMatL], [p.chevronR, this.chevronMatR]] as const) {
        const m = list.toMesh(this.boxGeo, mat)
        if (m) {
          m.name = MARKING_LOD_NAME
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
      // ---- muse-road: 構造物・設備（共有マテリアル＋InstancedMesh/統合ジオメトリ） ----
      const addGeo = (geo: GeoBuffer, mat: THREE.Material, name: string, order = 0, shadow = false) => {
        const g = geo.toGeometry()
        if (!g) return
        const m = new THREE.Mesh(g, mat)
        m.name = name
        m.renderOrder = order
        m.castShadow = shadow
        m.receiveShadow = true
        group.add(m)
      }
      addGeo(p.overlay, this.overlayMat, 'surface', 0)
      addGeo(p.girders, this.steelMat, 'walls', 0, true)
      addGeo(p.boxGirders, this.wallMat, 'walls', 0, true)
      addGeo(p.drain, this.darkSteelMat, 'walls')
      addGeo(p.walkwayUnder, this.darkSteelMat, 'walls')
      addGeo(p.barrierMetal, this.barrierMetalMat, 'barrier')
      addGeo(p.barrierClear, this.barrierClearMat, 'barrier', 2)
      addGeo(p.tunnelWalls, this.tunnelWallMat, 'walls')
      addGeo(p.tunnelCeil, this.tunnelCeilMat, 'walls')
      addGeo(p.guideStrip, this.guideStripMat, MARKING_LOD_NAME, 1)
      addGeo(p.joints, this.jointMat, 'detail', 1)
      const addInst = (list: InstanceList, geo: THREE.BufferGeometry, mat: THREE.Material, name: string, shadow = false) => {
        const m = list.toMesh(geo, mat)
        if (!m) return
        m.name = name
        m.castShadow = shadow
        m.receiveShadow = true
        group.add(m)
      }
      addInst(p.crossGirders, this.boxGeo, this.steelMat, 'pillars', true)
      addInst(p.boxRibs, this.boxGeo, this.pierMat, 'detail', true)
      addInst(p.pierFaces, this.boxGeo, this.pierMat, 'detail')
      addInst(p.bearings, this.boxGeo, this.darkSteelMat, 'pillars')
      addInst(p.footings, this.boxGeo, this.pierMat, 'pillars', true)
      addInst(p.roundPiers, this.roundPierGeo, this.pierMat, 'pillars', true)
      addInst(p.barrierPosts, this.boxGeo, this.poleMat, 'detail')
      addInst(p.scuppers, this.boxGeo, this.darkSteelMat, 'detail')
      addInst(p.phones, this.boxGeo, this.phoneBoxMat, 'detail', true)
      addInst(p.phoneSigns, this.signGeo, this.phoneSignMat, 'detail')
      addInst(p.distanceMarkers, this.signGeo, this.distanceMat, 'detail')
      addInst(p.wallReflectors, this.boxGeo, this.reflectorMat, MARKING_LOD_NAME)
      addInst(p.roadStuds, this.boxGeo, this.roadStudMat, MARKING_LOD_NAME)
      addInst(p.drums, this.drumGeo, this.drumMat, MARKING_LOD_NAME, true)
      addInst(p.arrows, this.poolGeo, this.arrowMat, MARKING_LOD_NAME)
      addInst(p.vmsPosts, this.boxGeo, this.poleMat, 'lamp', true)
      addInst(p.vmsBoards, this.boxGeo, this.darkSteelMat, 'lamp', true)
      addInst(p.vmsSigns, this.signGeo, this.vmsMat, 'lamp')
      addInst(p.vmsSignsB, this.signGeo, this.vmsMatB, 'lamp')
      addInst(p.vmsSignsC, this.signGeo, this.vmsMatC, 'lamp')
      addInst(p.exitSigns, this.signGeo, this.exitSignMat, 'detail')
      addInst(p.fireBoxes, this.boxGeo, this.phoneBoxMat, 'detail')
      addInst(p.fans, this.fanGeo, this.darkSteelMat, 'detail')
      addInst(p.cameras, this.boxGeo, this.cameraMat, 'detail')
      addInst(p.portalFrames, this.boxGeo, this.cabinetMat, 'walls', true)
      addInst(p.lampBases, this.lampBaseGeo, this.poleMat, 'lamp')
      addInst(p.lampHousings, this.boxGeo, this.darkSteelMat, 'lamp')
      const roadPatches = p.roadPatches.toMesh(this.grateGeo, this.roadPatchMat)
      if (roadPatches) {
        roadPatches.name = 'detail'
        roadPatches.renderOrder = 1
        roadPatches.receiveShadow = true
        group.add(roadPatches)
      }
      addInst(p.roadsideGear, this.boxGeo, this.gearMat, 'detail', true)
      addInst(p.curveFacesL, this.signGeo, this.curveMatL, MARKING_LOD_NAME)
      addInst(p.curveFacesR, this.signGeo, this.curveMatR, MARKING_LOD_NAME)
      addInst(p.guardReflectors, this.boxGeo, this.reflectorMat, MARKING_LOD_NAME)
      // 橋の高欄（P8）は detail 扱い（近距離のみ。地覆は壁として遠くでも残る）
      for (const type of ['steel', 'standard', 'slim'] as const) {
        addGeo(p.bridgeRails[type], this.bridgeRailMats[type], 'detail', 0, true)
        addInst(p.bridgeRailPosts[type], this.boxGeo, this.bridgeRailMats[type], 'detail', true)
      }
      // タイルの路面・標示・縁石などの形状は作った後に変えないので、GPU に送ったら JS 側の配列を捨てる
      // （共有の形状と、インスタンス行列を持つ InstancedMesh はそのまま）
      const sharedGeos = new Set<THREE.BufferGeometry>([this.boxGeo, this.poleGeo, this.manholeGeo, this.grateGeo, this.poolGeo, this.signGeo, this.drumGeo, this.fanGeo, this.roundPierGeo, this.pierCapGeo, this.lampBaseGeo, this.guardPostGeo, this.overpassPoleGeo])
      group.traverse((o) => {
        const mesh = o as THREE.Mesh
        if (!mesh.isMesh || (o as THREE.InstancedMesh).isInstancedMesh || !mesh.geometry || sharedGeos.has(mesh.geometry)) return
        releaseAfterUpload(mesh.geometry)
      })
      this.root.add(group)
      const tile = { key, cx: (tx + 0.5) * ROAD_TILE, cz: (tz + 0.5) * ROAD_TILE, group, lod: -1 }
      this.tiles.push(tile)
      this.built.set(key, tile)
    }
  }

  /** 遠ざかったタイルのジオメトリを破棄する（共有ジオメトリ・マテリアルは残す） */
  private disposeTile(tile: RoadTile): void {
    const shared = new Set<THREE.BufferGeometry>([this.boxGeo, this.poleGeo, this.manholeGeo, this.grateGeo, this.poolGeo, this.signGeo, this.drumGeo, this.fanGeo, this.roundPierGeo, this.pierCapGeo, this.lampBaseGeo, this.guardPostGeo, this.overpassPoleGeo])
    tile.group.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.geometry && !shared.has(mesh.geometry) && !mesh.geometry.userData.sharedAsset) mesh.geometry.dispose()
      ;(o as THREE.InstancedMesh).dispose?.()
      const mat = mesh.material as THREE.Material | undefined
      if (mat?.userData.owned) mat.dispose()
    })
    if (tile.group.children.some((c) => c.name === 'farSurface')) {
      this.farSurfaceTiles = Math.max(0, this.farSurfaceTiles - 1)
    }
    this.root.remove(tile.group)
    this.built.delete(tile.key)
    const i = this.tiles.indexOf(tile)
    if (i >= 0) this.tiles.splice(i, 1)
  }

  /**
   * 低画質の軽量表示。路面の法線マップ・粗さマップ（反射の計算）を外し、
   * 細部（ゼブラ・点線・光だまり等）はタイル中心350m以内だけにする。
   * あわせて低画質のデータゲーティング（dataGating.ts）の状態を入れる。
   * Game.applyQualityEffects は遅延読み込みより前に必ずここを呼ぶため、
   * ゲート対象データは fetch 自体が走らない。既に読み込み済みの分は
   * 消えない（画質を下げても表示は残る。次回起動から効く）。
   */
  setLite(on: boolean): void {
    setAsphaltQuality(on) // Muse 20: 低画質は粗いスケールのみ（粒はアルベドに残る）
    setLiteDataGating(on)
    if (this.lite === on) return
    this.lite = on
    // K6: 生成済みタイルの歩道舗装は、低画質では平板マテリアルへ差し替えて
    // 従来表示に戻す（ジオメトリは種別バッファのまま。描画命令は増えた分だけ
    // 残る）。中画質へ戻すと種別マテリアルに戻るが、低画質中に生成した
    // タイルは平板バッファに統合済みのため、再生成されるまで平板のまま
    for (const t of this.tiles) {
      for (const c of t.group.children) {
        const v = (c as THREE.Mesh).userData?.pavingVariant as SidewalkPaving | undefined
        if (v) (c as THREE.Mesh).material = on ? this.curbMat : this.curbMaterial(v)
      }
    }
    this.refreshHero() // 軽量シェーダーでは hero 変調も外す
    if (on && this.farSurfaceTiles > 0 && !farSurfaceNeeded(true, this.lastRadius, ROAD_TILE, FAR_R)) {
      // 中画質以上で作った farSurface の複製は、低画質では表示条件に
      // 到達しないので捨てて GPU メモリを返す（roadRetention.ts）
      for (const t of this.tiles) {
        for (const c of [...t.group.children]) {
          if (c.name !== 'farSurface') continue
          t.group.remove(c)
          ;(c as THREE.Mesh).geometry?.dispose()
        }
      }
      this.farSurfaceTiles = 0
    }
    for (const m of this.surfaceMats.values()) {
      if (on) {
        m.userData.roughnessMap = m.roughnessMap
        m.userData.normalMap = m.normalMap
        m.roughnessMap = null
        m.normalMap = null
        m.envMapIntensity = 0
      } else {
        m.roughnessMap = m.userData.roughnessMap ?? null
        m.normalMap = m.userData.normalMap ?? null
        m.envMapIntensity = 0.85
      }
      m.needsUpdate = true
    }
    // 壁・遮音壁・パネル・橋脚のバンプは低画質では外し、スマホの負荷を増やさない
    for (const m of [this.wallMat, this.barrierMat, this.barrierMetalMat, this.panelWallMat, this.pierMat, this.steelMat, this.tunnelWallMat]) {
      if (on) {
        m.userData.bumpMap = m.bumpMap
        m.bumpMap = null
      } else if (m.userData.bumpMap) {
        m.bumpMap = m.userData.bumpMap
      }
      m.needsUpdate = true
    }
    this.applyLiteRoadGlow()
    for (const t of this.tiles) t.lod = -1
  }

  /**
   * 低画質の夜に路面だけが暗くなる分の補正。
   *
   * 中画質以上では、街灯の光だまり（加算の楕円を重ねたもの）と環境マップ
   * （IBL・路面の映り込み）、補助ヘッドライトが夜の路面を明るくしている。
   * 低画質は軽量化のため3つとも切るので、そのままでは路面だけが
   * 明らかに暗くなる（建物・空はほぼ同じ明るさのまま）。
   * 重い効果を戻す代わりに、路面マテリアルへ街灯の点灯度合いに比例した
   * 一定の発光を足して明るさの基準だけを揃える。ユニフォーム1つ分なので
   * 描画命令もテクスチャ読みも増えない。
   * 強さ0.028は、実画面の路面輝度（低 約17 / 中以上 約51、sRGB）と
   * ACESトーンマッピングから逆算した値。光だまりの重なりモデル
   * （加算量の平均 約0.09〜0.13）より小さく抑えてあるのは、光だまりが
   * 街灯の周りだけを照らすのに対し、こちらは路面全体に均一に足すため。
   * カスタム設定で光だまりを有効にした場合は二重に明るくならないよう切る。
   */
  private applyLiteRoadGlow(only?: THREE.MeshStandardMaterial): void {
    const glow = this.lite && !this.lightPoolsEnabled ? 0.028 * this.lampOn : 0
    if (only) {
      only.emissiveIntensity = glow
      return
    }
    for (const m of this.surfaceMats.values()) m.emissiveIntensity = glow
    this.junctionMat.emissiveIntensity = glow
    this.farSurfaceMat.emissiveIntensity = glow
  }

/** 最終処理ダイアログ用: 直近の update の範囲でまだ生成できていないタイル数（実残数） */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  /** 近くのタイルだけ表示し、距離に合わせて細かい物を省く。前方優先時は後方の遠いタイルを描かない */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    this.lastRadius = radius
    this.lastCx = x
    this.lastCz = z
    this.hasUpdated = true
    const r = radius + ROAD_TILE * 0.71
    if (this.lite && this.farSurfaceTiles > 0 && !farSurfaceNeeded(true, radius, ROAD_TILE, FAR_R)) {
      // 中画質以上（表示半径が大きい）から低画質へ切り替えた場合、
      // setLite 時点では新しい半径が分からず複製を残すことがあるため、
      // ここでも捨てる。複製が無い通常時は全タイル×全子要素の走査をしない
      for (const t of this.tiles) {
        for (const c of [...t.group.children]) {
          if (c.name !== 'farSurface') continue
          t.group.remove(c)
          ;(c as THREE.Mesh).geometry?.dispose()
          t.lod = -1
        }
      }
      this.farSurfaceTiles = 0
    }
    const detailR = this.lite ? 350 : DETAIL_R
    this.updateRealLamps(x, z, radius)
    // 近づいたタイルだけジオメトリを作る（初回とジャンプ直後は周りをまとめて作り、
    // 通常の移動では近い順に少しずつ作ってフレーム落ちを避ける）
    const want: { key: string; d: number }[] = []
    let nearestRect = Infinity
    // 常駐タイルは粗グラフ分で一都三県全域に散らばるため、全キーを
    // 走査せず表示範囲のタイル座標だけを引く（2026-12-24 起動軽量化）
    const tx0 = Math.floor((x - r) / ROAD_TILE), tx1 = Math.floor((x + r) / ROAD_TILE)
    const tz0 = Math.floor((z - r) / ROAD_TILE), tz1 = Math.floor((z + r) / ROAD_TILE)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const key = `${tx}_${tz}`
        if (this.built.has(key) || !this.tileEdges.has(key)) continue
        const cx = (tx + 0.5) * ROAD_TILE, cz = (tz + 0.5) * ROAD_TILE
        const d = Math.hypot(cx - x, cz - z)
        if (d < r) {
          want.push({ key, d })
          const rd = rectDistance(cx, cz, ROAD_TILE / 2, x, z)
          if (rd < nearestRect) nearestRect = rd
        }
      }
    }
    want.sort((a, b) => a.d - b.d)
    // 初回・ジャンプ直後も表示半径内の全タイルを1フレームで作らない。
    // 足元まわり（中心1200m以内、最低4枚）だけ即時生成し、残りは
    // 次回以降の update で近い順に少しずつ作る（最終処理ダイアログが
    // 残作業を表示する前提。2026-12-24 起動軽量化）。
    // 即時生成の判定は中心ではなく矩形距離（タイルの角に立つと中心700m超でも
    // 足元が未生成で、中心基準では作り直しが2枚/回に落ちる。roadRetention.ts）
    const nearCount = want.filter((w) => w.d < 1200).length
    const budget = roadBuildBudget(this.primed, want.length ? nearestRect : null, nearCount)
    for (let i = 0; i < Math.min(budget, want.length); i++) this.buildTile(want[i].key)
    this.primed = true
    // 遠ざかったタイルは破棄する（表示範囲+保持マージン。戻ってきたら作り直す）。
    // 低画質はマージン+300m・1回16個まで（保持約25→約9タイル。
    // roadRetention.ts）。中画質以上は従来どおり+1,500m・4個。
    // 上限に当たるときは遠い順に捨てて、近い保持タイルを優先して残す
    const keepR = r + roadKeepMarginM(this.lite)
    const stale: { t: RoadTile; d: number }[] = []
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      if (d > keepR) stale.push({ t, d })
    }
    stale.sort((a, b) => b.d - a.d)
    for (const { t } of stale.slice(0, roadDisposeBudget(this.lite))) this.disposeTile(t)
    // 残作業は want と予算の差ではなく実状態から数える（生成が終わらなかった
    // 分や、破棄で戻った分を取りこぼさない。roadRetention.ts）
    this.refreshPending()
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      // 影を落とす範囲（高・最高で最大400m）は前方判定から外す
      t.group.visible = d < r && inFrontRect(t.cx, t.cz, ROAD_TILE / 2, x, z, front, 450)
      if (!t.group.visible) continue
      // LODはタイル中心ではなく矩形までの距離で決める。中心基準だと、
      // 隣のタイルの路面が目の前にあっても中心が遠いだけで細部・標示が消える
      const rd = rectDistance(t.cx, t.cz, ROAD_TILE / 2, x, z)
      // 境界のヒステリシスで標示の一括点滅を防ぐ（markingRules.ts）
      const lod = roadLodForDistance(rd, detailR, FAR_R, t.lod)
      if (lod === t.lod) continue
      t.lod = lod
      // 低画質で farSurface を作らなかったタイルが LOD2 に入った場合
      // （カスタムで表示半径を後から大きくした等）は、路面が消えないよう
      // 通常の路面をそのまま出す
      const hasFar = t.group.children.some((c) => c.name === 'farSurface')
      for (const c of t.group.children) {
        switch (c.name) {
          case 'surface':
          case 'minorSurface':
            c.visible = lod < 2 || !hasFar
            break
          case 'farSurface':
            c.visible = lod === 2
            break
          case 'lamp':
            // 夜の街灯の灯りは遠くでも見えるので、柱ごと中くらいの距離まで
            c.visible = lod < 2 || !hasFar
            break
          case 'detail':
          case 'pools':
          case MARKING_LOD_NAME:
            // marking（ゼブラ・停止線・横断歩道・矢印・シェブロン・反射板）は
            // 中距離まで維持し、detail（小物）は近距離のみ
            c.visible = markingVisibleAtLod(c.name, lod)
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
        // 型（mask）も残す。隠すと映り込みの中で地面・土地利用が路面に被る
        if (c.name !== 'surface' && c.name !== 'walls' && c.name !== 'farSurface' && c.name !== 'mask') hide(c)
      }
    }
  }

  setLightPools(on: boolean): void {
    this.lightPoolsEnabled = on
    this.tunnelPoolMat.visible = on
    this.applyLiteRoadGlow()
  }

  /**
   * 夜の度合い（0 = 昼、1 = 夜）に合わせて街灯を点けたり消したりする。
   * tunnel はトンネル内にいる度合い 0〜1（トンネルの照明は昼も点いたままなので、
   * 低画質の路面の明るさ補正は昼のトンネルでも効かせる）。
   */
  setNight(night: number, tunnel = 0): void {
    const on = Math.min(1, Math.max(0, (night - 0.15) / 0.5))
    this.headMat.color.setScalar(0.12 + 0.88 * on)
    // 視線誘導標の反射板は夜にヘッドライトで光って見える
    this.delineatorMat.color.setScalar(0.5 + 0.85 * Math.max(on, Math.min(1, Math.max(0, tunnel))))
    // Muse 20: 解析配光は灯具直下に寄り街灯間が暗くなるため、平均の明るさが
    // 従来と大きく変わらないよう濃さを上げる。トンネルは昼も点灯したまま
    this.poolMat.opacity = 0.09 * on
    this.poolMat.visible = this.lightPoolsEnabled && on > 0.02
    this.tunnelPoolMat.opacity = 0.11
    const lampOn = Math.max(on, Math.min(1, Math.max(0, tunnel)))
    setAsphaltEnvironment({ night: on, shelter: Math.min(1, Math.max(0, tunnel)) }) // Muse 20 接続
    // 路面標示の再帰反射（横断歩道・停止線・斜め白線が夜とトンネルで浮かぶ。
    // 0.05 はブルーム閾値・店看板上限より桁違いに下で、白飛びしない）
    const markingGlow = 0.05 * lampOn
    this.taperMat.emissiveIntensity = markingGlow
    this.crosswalkMat.emissiveIntensity = markingGlow
    this.junctionMarkMat.emissiveIntensity = markingGlow
    this.zebraMat.emissiveIntensity = markingGlow
    this.dashMat.emissiveIntensity = markingGlow
    this.curveMatL.emissiveIntensity = this.curveMatR.emissiveIntensity = 0.16 + 0.3 * lampOn
    // シェブロンの再帰反射（常時全面発光のネオンにしない程度）
    this.chevronMatL.emissiveIntensity = this.chevronMatR.emissiveIntensity = 0.18 + 0.35 * lampOn
    this.arrowMat.emissiveIntensity = 0.14 * lampOn
    this.overpassLineMat.emissiveIntensity = 0.1 * lampOn
    this.overpassPoleMat.emissiveIntensity = 0.04 + 0.34 * lampOn // 反射帯の再帰反射
    this.bikeLaneMat.emissiveIntensity = 0.06 * lampOn
    this.busLaneDedicatedMat.emissiveIntensity = 0.05 * lampOn
    this.busLanePriorityMat.emissiveIntensity = 0.05 * lampOn
    this.reflectorMat.color.setScalar(0.55 + 0.9 * lampOn) // 昼のトンネルでも反射板を暗くしない
    this.roadStudMat.color.setScalar(0.32 + 1.15 * lampOn) // 路面反射鋲の再帰反射
    if (lampOn !== this.lampOn) {
      this.lampOn = lampOn
      this.applyLiteRoadGlow()
    }
  }

  /** 地面の標高（地形データがなければ 0） */
  private groundY(x: number, z: number): number {
    return this.terrain?.sample(x, z) ?? 0
  }


  /**
   * 下道の交差点（形は @shutoko/shared の junctions.ts で決める）。
   * 道路の帯は腕の口で切ってあるので、その内側を白線のない舗装の床で埋め、
   * 隣り合う腕の歩道の端を歩道のコンクリートでつなぐ。各入口には横断歩道と、その手前に停止線
   * （入ってくる側の車線だけ）を描く。横断歩道から停止線までは路面の白線を舗装で隠す。
   */
  private buildJunctions(junctions: ReturnType<typeof junctionsOf>['junctions']): void {
    const quad = (g: GeoBuffer, ps: { x: number; y: number; z: number }[], uv?: number[][]) => {
      const idx = ps.map((p, i) => g.vertex(p.x, p.y, p.z, 0, 1, 0, uv ? uv[i][0] : 0, uv ? uv[i][1] : 0))
      // 上から見て表になる向きにそろえる
      const cr = (ps[1].x - ps[0].x) * (ps[2].z - ps[0].z) - (ps[1].z - ps[0].z) * (ps[2].x - ps[0].x)
      if (cr < 0) {
        g.tri(idx[0], idx[1], idx[2])
        g.tri(idx[0], idx[2], idx[3])
      } else {
        g.tri(idx[0], idx[2], idx[1])
        g.tri(idx[0], idx[3], idx[2])
      }
    }
    for (const j of junctions) {
      // 床は交差点中心のタイルに全部入る。中心が生成中タイルの外なら
      // 捨て先へ作るだけなので生成自体を省く（横断歩道は腕ごとに判定）
      const tp = this.inBuildingTile(j.x, j.z) ? this.tileParts(j.x, j.z) : null
      // ---- 交差点の床（凹多角形を耳切り法で三角形分割。中心が多角形の外に
      // 出る形でも壊れないよう、従来の中心からの扇形は使わない。2026-12-26 P1） ----
      if (tp && !j.midblock && j.ring.length >= 9) {
        const g = tp.junction
        const n = j.ring.length / 3
        let cx = 0, cy = 0, cz = 0
        for (let i = 0; i < n; i++) {
          cx += j.ring[i * 3]; cy += j.ring[i * 3 + 1]; cz += j.ring[i * 3 + 2]
        }
        cx /= n; cy /= n; cz /= n
        const idx: number[] = []
        for (let i = 0; i < n; i++) idx.push(g.vertex(j.ring[i * 3], j.ring[i * 3 + 1] + 0.02, j.ring[i * 3 + 2], 0, 1, 0, 0, 0))
        const tris = triangulateRing(j.ring, n)
        for (const [a, b, c2] of tris) g.tri(idx[a], idx[b], idx[c2])
        // 交差点の床も地面・土地利用に埋まらないよう、同じ形の型を作る。
        // 半地下の交差点では床の高さの型だけだと地面・水面が手前に出て車に被るため、
        // 地面が床より0.3m超高い所は地面の高さに型を張る（groundMask.ts）
        if (cy - this.groundY(cx, cz) < 1.5) {
          const maskY = (x: number, y: number, z: number) => {
            const gy = this.groundY(x, z)
            return needsGroundHeightMask(gy - y) ? gy + 0.01 : y + 0.02
          }
          const midx: number[] = []
          for (let i = 0; i < n; i++) midx.push(tp.mask.vertex(j.ring[i * 3], maskY(j.ring[i * 3], j.ring[i * 3 + 1], j.ring[i * 3 + 2]), j.ring[i * 3 + 2], 0, 1, 0, 0, 0))
          for (const [a, b, c2] of tris) tp.mask.tri(midx[a], midx[b], midx[c2])
        }
        // 歩道の角（コンクリート）
        for (let k = 0; k + 11 < j.corners.length; k += 12) {
          const p = (o: number) => ({ x: j.corners[k + o], y: j.corners[k + o + 1] + 0.025, z: j.corners[k + o + 2] })
          quad(tp.junctionWalk, [p(0), p(3), p(6), p(9)])
          quad(tp.mask, [p(0), p(3), p(6), p(9)])
        }
      }
      // ---- 横断歩道・停止線 ----
      for (const a of j.arms) this.buildCrossing(a, j)
    }
  }

  /** 腕の横断歩道と停止線（と、その間の路面の白線を隠す舗装、横断歩道の両端の点字ブロック） */
  private buildCrossing(a: JunctionArm, j: Junction): void {
    const cross = a.cw1 > a.cw0
    if (!cross && Number.isNaN(a.stop)) return
    const e = a.edge
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    // エッジの端から t、横 lat の点（net.sample は s とエッジの向きの右がプラス）
    const at = (t: number, lat: number, dy: number) => {
      this.net.sample(e, a.atStart ? t : e.length - t, lat, smp)
      return { x: smp.x, y: smp.y + dy, z: smp.z }
    }
    const mid = at(cross ? (a.cw0 + a.cw1) / 2 : a.stop, 0, 0)
    // 腕の部品は全部このタイルに入る。生成中タイルの外なら捨てるだけなので省く
    if (!this.inBuildingTile(mid.x, mid.z)) return
    const tp = this.tileParts(mid.x, mid.z)
    const strip = (g: GeoBuffer, t0: number, t1: number, l0: number, l1: number, dy: number, uv?: number[][]) => {
      const ps = [at(t0, l0, dy), at(t1, l0, dy), at(t1, l1, dy), at(t0, l1, dy)]
      const idx = ps.map((p, i) => g.vertex(p.x, p.y, p.z, 0, 1, 0, uv ? uv[i][0] : 0, uv ? uv[i][1] : 0))
      const cr = (ps[1].x - ps[0].x) * (ps[2].z - ps[0].z) - (ps[1].z - ps[0].z) * (ps[2].x - ps[0].x)
      if (cr < 0) {
        g.tri(idx[0], idx[1], idx[2])
        g.tri(idx[0], idx[2], idx[3])
      } else {
        g.tri(idx[0], idx[2], idx[1])
        g.tri(idx[0], idx[3], idx[2])
      }
    }
    const hw = a.hw
    // 横断歩道から停止線の少し先まで、路面の白線（中央線・車線境界線）を舗装で隠す
    const coverEnd = Number.isNaN(a.stop) ? a.cw1 + 0.3 : a.stop + 0.4
    strip(tp.junction, Math.max(0, a.mouth - 0.05), coverEnd, -hw, hw, 0.022)
    // 横断歩道: 道路の向きに長い縞を横に並べる（縞は道路の中心から左右対称。0.45m の白・0.45m のすき間）
    const u = hw / 0.9
    if (cross) strip(tp.crosswalk, a.cw0, a.cw1, -hw + 0.3, hw - 0.3, 0.03, [
      [-u + 0.3 / 0.9, 0], [-u + 0.3 / 0.9, 1], [u - 0.3 / 0.9, 1], [u - 0.3 / 0.9, 0],
    ])
    // 停止線（幅 0.45m。入ってくる側の車線だけ）
    if (!Number.isNaN(a.stop)) {
      strip(tp.junctionMark, a.stop - 0.225, a.stop + 0.225, a.stopLat0, a.stopLat1, 0.03)
    }
    // 停止線の手前の進行方向矢印（入ってくる側の各車線の中央。向きは交差点へ）。
    // 従来は流入側半分の中央に1本だけで、片側2車線以上では車線境界線の真上に乗り、
    // T字路突き当たりや直進禁止でも直進矢印が出ていた。
    // 直進できる流出がある場合だけ出す（markingRules.ts straightArrowAllowed）。
    // 車線別進行方向（turn:lanes）データが無いため、右折専用レーンの判別はできない
    if (!Number.isNaN(a.stop) && a.stop + 7 < e.length) {
      const dir = a.atStart ? -1 : 1
      const centers = laneCenters(e.width, e.lanes, e.oneway, 3.0, dir as 1 | -1).filter(
        (c) => c >= Math.min(a.stopLat0, a.stopLat1) - 0.5 && c <= Math.max(a.stopLat0, a.stopLat1) + 0.5,
      )
      const lats = centers.length ? centers : [(a.stopLat0 + a.stopLat1) / 2]
      // 進入エッジ（始点側の腕では逆向きエッジ）と、その流出方向
      const revId = e.reverseId >= 0 ? e.reverseId : e.reverseOf
      const approach = a.atStart ? (revId >= 0 ? this.net.allEdgeById(revId) : null) : e
      let allowed = true // 進入エッジが分からない場合は従来どおり（データ不足で全消ししない）
      if (approach) {
        const n = approach.pointCount - 1
        const hIn = Math.atan2(-(approach.zs[n] - approach.zs[n - 1]), approach.xs[n] - approach.xs[n - 1])
        const exits = approach.next
          .map((id) => this.net.allEdgeById(id))
          .filter((x): x is Edge => !!x)
          .map((x) => {
            const hOut = Math.atan2(-(x.zs[1] - x.zs[0]), x.xs[1] - x.xs[0])
            let angle = hOut - hIn
            angle = Math.atan2(Math.sin(angle), Math.cos(angle))
            const bannedAlways = approach.turnBans.some((b) => b.to === x.id && !b.t)
            return { angle, bannedAlways }
          })
        if (exits.length) allowed = straightArrowAllowed(exits)
      }
      if (allowed) {
        for (const latC of lats) {
          const pt = at(a.stop + 5.2, latC, 0.035)
          this.net.sample(e, a.atStart ? a.stop + 5.2 : e.length - a.stop - 5.2, latC, smp)
          const roadYaw = Math.atan2(-smp.dz, smp.dx)
          // 交差点が始点側なら進行方向はエッジと逆
          tp.arrows.add(pt.x, pt.y, pt.z, roadYaw - Math.PI / 2 + (a.atStart ? Math.PI : 0), 1.25, 1, 3.8)
        }
        // 横断歩道予告のダイヤマーク（停止線の約35m手前、各流入車線の中央）。
        // 無信号と確定した横断歩道がある腕だけ（信号付き・未確定は描かない。
        // 判定は roadMarkings/crosswalkDiamond.ts。腕が属する交差点と進入エッジ
        // だけを見て、隣接交差点の信号や交差点の先の横断歩道では誤判定しない）。
        // 手前に別の交差点が近い場合はエッジ長で自然に落ちる（従来条件）
        const diamond = shouldDrawCrosswalkDiamond({
          hasCrosswalk: cross,
          signalState: crosswalkSignalState({
            junctionSignal: j.signal,
            midblock: j.midblock,
            // 進入エッジが解決できない（逆向きエッジ未常駐など）場合は未確定として描かない。
            // タイル到着で交差点が再計算されると addStreamed がタイルを作り直し、再評価される
            approachSignal: approach ? approach.signal >= 0 : null,
            approachInnerSignal: approach?.innerSignal ?? false,
          }),
          stopM: a.stop,
          edgeLengthM: e.length,
          arrowAllowed: allowed,
        })
        if (diamond) {
          const tC = a.stop + CROSSWALK_DIAMOND_CENTER_M
          for (const latC of lats) {
            // 菱形の輪郭（縦5m・横1.5m・線幅0.15m）を4辺の帯で描く
            const pts: [number, number][] = [
              [tC - 2.5, latC], [tC, latC + 0.75], [tC + 2.5, latC], [tC, latC - 0.75],
            ]
            for (let k = 0; k < 4; k++) {
              const [t0, l0] = pts[k]
              const [t1, l1] = pts[(k + 1) % 4]
              const dt = t1 - t0, dl = l1 - l0
              const len = Math.hypot(dt, dl) || 1
              const nt = (-dl / len) * 0.075, nl = (dt / len) * 0.075
              const ps = [
                at(t0 - nt, l0 - nl, 0.03), at(t0 + nt, l0 + nl, 0.03),
                at(t1 + nt, l1 + nl, 0.03), at(t1 - nt, l1 - nl, 0.03),
              ]
              const idx = ps.map((q) => tp.junctionMark.vertex(q.x, q.y, q.z, 0, 1, 0, 0, 0))
              const cr = (ps[1].x - ps[0].x) * (ps[2].z - ps[0].z) - (ps[1].z - ps[0].z) * (ps[2].x - ps[0].x)
              if (cr < 0) {
                tp.junctionMark.tri(idx[0], idx[1], idx[2])
                tp.junctionMark.tri(idx[0], idx[2], idx[3])
              } else {
                tp.junctionMark.tri(idx[0], idx[2], idx[1])
                tp.junctionMark.tri(idx[0], idx[3], idx[2])
              }
            }
          }
        }
      }
    }
    // 点字ブロック（横断歩道の両端の歩道。歩道のある道路だけ。
    // 置く場所が他の車道の上になる所では junctions.ts が tactile = false にする）
    if (cross && a.walk > 0 && a.tactile) {
      for (const side of [-1, 1]) {
        if (isMedianSide(junctionsOf(this.net), e, side)) continue
        const l0 = side * (hw + 0.25), l1 = side * (hw + Math.min(a.walk - 0.2, 0.85))
        strip(tp.junctionTactile, a.cw0 + 0.4, a.cw1 - 0.4, l0, l1, 0.03)
      }
    }
  }

  private buildEdge(edge: Edge): void {
    if (edge.pointCount < 2) return
    // 一般道は交差点の床の中（腕の口より内側）を描かない。歩道・白線・縁石・街灯が交差点に出ないように
    const J = junctionsOf(this.net)
    const e = trimEdge(edge, J.trimStart[edge.id], J.trimEnd[edge.id])
    if (!e) return
    this.buildEdgeSurface(edge, e)
    const under = this.layout.get(edge)
    if (edge.tunnel && under) this.buildTunnelStructure(edge, under)
    else if (under && this.layout.isApproach(edge)) this.buildRetainingWalls(edge, under)
    // 広い歩道・植樹帯（道路と建物のすき間が広い所）と、隣の車道との間の島
    for (const side of [-1, 1]) {
      if (this.solidSide(edge, side)) {
        // 合流部などで歩道を止める範囲（junctions.ts の walkBlock）では立体歩道も作らない
        const wb = J.walkBlock
        const s0 = e.cum[0] + wb[edge.id * 4 + (side < 0 ? 0 : 1)]
        const s1 = e.cum[e.pointCount - 1] - wb[edge.id * 4 + 2 + (side < 0 ? 0 : 1)]
        if (s1 > s0) this.buildRoadside(edge, side, s0, s1)
      }
      // 中央分離帯（縁石と植え込み。真ん中まで）
      else if (medianProfile(this.net, edge, side)) this.buildRoadside(edge, side, e.cum[0], e.cum[e.pointCount - 1], true)
      // 歩道と車道の間のガードレール（幹線の歩道側。判定は guardrail.ts）。
      // 高欄にする橋（P8）ではガードレールと二重にしない
      if (!(edge.bridge && this.bridgeRailingOn() && bridgeRailingType(edge)) && guardrailEligible({
        kind: edge.kind,
        walk: sidewalkWidth(edge),
        median: isMedianSide(J, edge, side),
        approach: this.layout.isApproach(edge),
      })) this.buildGuardrail(edge, side, e.cum[0], e.cum[e.pointCount - 1])
    }
  }

  /** 横断歩道の範囲（エッジごと。ガードレールを途切れさせる所） */
  private guardGaps: Map<number, [number, number][]> | null = null
  private crosswalkGaps(e: Edge): [number, number][] {
    if (!this.guardGaps) {
      const map = new Map<number, [number, number][]>()
      for (const j of junctionsOf(this.net).junctions) {
        for (const a of j.arms) {
          if (a.cw1 <= a.cw0) continue
          // 横断歩道の両端の少し外まで空ける（点字ブロックの所も塞がない）
          const gap: [number, number] = a.atStart
            ? [0, a.cw1 + 0.8]
            : [a.edge.length - a.cw1 - 0.8, a.edge.length]
          const list = map.get(a.edge.id)
          if (list) list.push(gap)
          else map.set(a.edge.id, [gap])
        }
      }
      this.guardGaps = map
    }
    return this.guardGaps.get(e.id) ?? []
  }

  private guardNormals = guardrailProfileNormals()

  /**
   * 歩道と車道の間のガードレール。縁石の上の歩道側に、国道・他県の県道は
   * 波型ビームと4mおきの丸支柱、東京都道の区間だけ濃い緑の細い金属
   * フェンス（アーチ状の横桟の絵＋細い支柱）を立てる。
   * 横断歩道の所は途切れさせ、区間の端は
   * 袖部として断面をふさぐ。隣の車道が近くて歩道が細い所（立体歩道の
   * 幅を縮めている側）は、支柱の後ろに歩く幅が残る所だけ立てる
   */
  private buildGuardrail(e: Edge, side: number, s0: number, s1: number): void {
    const STEP = 2.5
    const hw = e.width / 2
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const near: Beside = { d: Infinity, level: false }
    const solid = this.solidSide(e, side)
    const roomOk = (s: number): boolean => {
      if (!solid) return true
      this.beside(e, side, s, 2, near)
      const room = near.level ? near.d / 2 : near.d - 0.35
      return room >= GUARDRAIL_MIN_ROOM
    }
    // 東京都道の区間だけ緑フェンス（県境をまたぐエッジは区間ごとに形が切り替わる。
    // 判定は行政界の25m格子なので、切り替わりは境界から最大で格子半分ぶんずれる）
    const greenAt = (s: number): boolean => {
      if (!this.boundaries || (e.kind !== 'primary' && e.kind !== 'secondary')) return false
      this.net.sample(e, s, 0, smp)
      return guardrailTokyoGreen(e.kind, this.boundaries.areaAt(smp.x, smp.z)?.prefecture)
    }
    interface Section { s: number; v: number[]; tp: TileParts; green: boolean }
    const section = (s: number, tp: TileParts, green: boolean): Section => {
      this.net.sample(e, s, 0, smp)
      const cant = bankingFor(this.net).cantAt(e, s) // K2
      const ox = -smp.dz * side, oz = smp.dx * side
      const buf = green ? tp.walkGuardGreen : tp.walkGuard
      if (green) {
        // 東京都道はフェンスの帯（下端〜上端）。絵は2mごとにアーチが繰り返される
        const v = [0.04, GUARDRAIL_FENCE_TOP].map((y) => buf.vertex(
          smp.x + ox * (hw + GUARDRAIL_FENCE_LAT), smp.y + cant * side * (hw + GUARDRAIL_FENCE_LAT) + y, smp.z + oz * (hw + GUARDRAIL_FENCE_LAT),
          -ox, 0, -oz, s / GUARDRAIL_FENCE_SPAN, y / GUARDRAIL_FENCE_TOP,
        ))
        return { s, v, tp, green }
      }
      const v = GUARDRAIL_PROFILE.map((p, i) => {
        const n = this.guardNormals[i]
        return buf.vertex(
          smp.x + ox * (hw + p.lat), smp.y + cant * side * (hw + p.lat) + p.y, smp.z + oz * (hw + p.lat),
          ox * n.lat, n.y, oz * n.lat, s / 4, (p.y - 0.45) / 0.37,
        )
      })
      return { s, v, tp, green }
    }
    // 区間の端（袖部）は断面を扇形にふさぐ（捨て先の分は作らない）
    const cap = (sec: Section) => {
      if (this.isSink(sec.tp)) return
      const buf = sec.green ? sec.tp.walkGuardGreen : sec.tp.walkGuard
      for (let i = 1; i + 1 < sec.v.length; i++) buf.tri(sec.v[0], sec.v[i], sec.v[i + 1])
    }
    for (const [a, b] of guardrailRuns(s0, s1, this.crosswalkGaps(e))) {
      const ss: number[] = []
      for (let s = a; s < b - 0.5; s += STEP) ss.push(s)
      ss.push(b)
      let tp: TileParts | null = null
      let chunkStart = -Infinity
      let prev: Section | null = null
      // 生成中タイルの外（捨て先）の区間は、断面生成だけでなく roomOk
      // （脇の道路判定）も省く。状態として要るのは「最後の捨て先断面で
      // roomOk だったかとその位置」だけなので、区間の切替時に1回だけ
      // 評価して prev を復元する。40m区切りの判定位置では評価するので
      // 区切りの位置自体は変わらない
      let sinkLastS: number | null = null
      let sinkTp: TileParts | null = null
      for (const s of ss) {
        const chunkDue = !tp || s - chunkStart > 40
        if (tp && this.isSink(tp) && !chunkDue) {
          sinkLastS = s
          continue
        }
        if (sinkLastS !== null) {
          prev = roomOk(sinkLastS)
            ? { s: sinkLastS, v: [], tp: sinkTp!, green: greenAt(sinkLastS) }
            : null
          sinkLastS = null
        }
        if (!roomOk(s)) {
          if (prev) cap(prev)
          prev = null
          continue
        }
        // 40m ごとにタイルを選び直す（前の断面を新しいタイルにも作ってつなぐ）
        if (chunkDue) {
          this.net.sample(e, s, 0, smp)
          tp = this.tileParts(smp.x, smp.z)
          chunkStart = s
          prev = prev
            ? this.isSink(tp)
              ? { s: prev.s, v: [], tp, green: prev.green }
              : section(prev.s, tp, prev.green)
            : null
        }
        const curTp = tp as TileParts
        if (this.isSink(curTp)) {
          sinkLastS = s
          sinkTp = curTp
          continue
        }
        if (prev) {
          // 区間の形は中点で決める（県境で緑フェンスと白ビームが切り替わる）
          const green = greenAt((prev.s + s) / 2)
          const from = prev.green === green && prev.tp === curTp ? prev : section(prev.s, curTp, green)
          const cur = section(s, curTp, green)
          const buf = green ? curTp.walkGuardGreen : curTp.walkGuard
          for (let i = 0; i + 1 < cur.v.length; i++) buf.quad(from.v[i], cur.v[i], from.v[i + 1], cur.v[i + 1])
          prev = cur
        } else {
          const cur = section(s, curTp, greenAt(s))
          cap(cur)
          prev = cur
        }
      }
      // 捨て先区間で終わった場合は袖部も捨て先行きなので作らない
      if (prev && sinkLastS === null) cap(prev)
      // 支柱（4m おき＋両端。歩道の縁石の上に立てる。
      // 東京都道のフェンスは絵のアーチが2mごとに支柱を描くので、
      // 立体の支柱は4mおきに細く置いて奥行きを付ける）
      for (const s of guardrailPosts(a, b)) {
        // 支柱・反射板とも生成中タイルの外（中心線から hw+0.56m 以内）なら省く
        this.net.sample(e, s, 0, smp)
        if (this.distToBuildingTile(smp.x, smp.z) > hw + 1) continue
        if (!roomOk(s)) continue
        const green = greenAt(s)
        const lat = green ? GUARDRAIL_FENCE_LAT : GUARDRAIL_POST_LAT
        this.net.sample(e, s, side * (hw + lat), smp)
        const postH = (green ? GUARDRAIL_FENCE_TOP - 0.08 : GUARDRAIL_POST_TOP) - 0.02
        const posts = green
          ? this.tileParts(smp.x, smp.z).walkGuardPostsGreen
          : this.tileParts(smp.x, smp.z).walkGuardPosts
        const d = green ? 0.09 : GUARDRAIL_POST_R * 2
        posts.add(smp.x, smp.y + bankingFor(this.net).cantAt(e, s) * side * (hw + lat) + 0.02 + postH / 2, smp.z, 0, d, postH, d) // K2
        // 支柱の反射板（車道側。左白・右橙の規則）
        this.net.sample(e, s, side * (hw + lat - 0.09), smp)
        const orange = reflectorColorForSide(side) === 'orange'
        this.tileParts(smp.x, smp.z).guardReflectors.add(
          smp.x, smp.y + bankingFor(this.net).cantAt(e, s) * side * (hw + lat - 0.09) + 0.68, smp.z, Math.atan2(-smp.dz, smp.dx), 0.04, 0.14, 0.18,
          orange ? REFLECTOR_ORANGE : REFLECTOR_WHITE,
        )
      }
    }
  }

  /**
   * 歩道を立体で作る側か（路面の絵の歩道は描かない）。広い歩道・植樹帯がある側のほか、
   * 標準の歩道の幅の中に隣の車道・掘割・ランプが入ってくる側（幅を場所ごとに変えるため）
   */
  private solidSide(e: Edge, side: number): boolean {
    if (sideProfile(this.net, e, side)) return true
    if (e.kind !== 'trunk' && e.kind !== 'primary' && e.kind !== 'secondary' && e.kind !== 'tertiary') return false
    const walk = sidewalkWidth(e)
    if (walk <= 0 || isMedianSide(junctionsOf(this.net), e, side)) return false
    const key = e.id * 2 + (side < 0 ? 0 : 1)
    let v = this.solid.get(key)
    if (v === undefined) {
      const J = junctionsOf(this.net)
      const s1 = e.length - J.trimEnd[e.id]
      v = this.layout.isApproach(e)
      const out: Beside = { d: 0, level: false }
      for (let s = J.trimStart[e.id]; !v && s <= s1; s += 3) {
        this.beside(e, side, s, walk * 2, out)
        v = out.d <= (out.level ? walk * 2 : walk + 0.35)
      }
      this.solid.set(key, v)
    }
    return v
  }
  private solid = new Map<number, boolean>()

  private buildEdgeSurface(edge: Edge, trimmed: Edge): void {
    // エッジは外接矩形+80m のタイル全部に索引されるため、生成中タイルと
    // 重ならないエッジ（余白分だけかかる等）は refine ごと省ける。
    // piece の部品は中点のタイルに全部入るので、中点が外の piece も
    // 捨てるだけであり生成自体を省く（長いエッジをタイルごとに全長
    // 作り直す重複が主因。出力は変わらない）
    if (this.buildingKey !== null) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
      for (let i = 0; i < trimmed.pointCount; i++) {
        if (trimmed.xs[i] < minX) minX = trimmed.xs[i]
        if (trimmed.xs[i] > maxX) maxX = trimmed.xs[i]
        if (trimmed.zs[i] < minZ) minZ = trimmed.zs[i]
        if (trimmed.zs[i] > maxZ) maxZ = trimmed.zs[i]
      }
      if (
        maxX < this.buildingTx * ROAD_TILE || minX >= (this.buildingTx + 1) * ROAD_TILE ||
        maxZ < this.buildingTz * ROAD_TILE || minZ >= (this.buildingTz + 1) * ROAD_TILE
      ) return
    }
    const built = this.refine(edge, trimmed)
    const { e, lay } = built
    const n = e.pointCount
    const hw = e.width / 2
    const { rx, rz, scale } = lay ?? edgeNormals(e)
    const motorway = e.kind === 'motorway'
    let start = 0
    while (start < n - 1) {
      let end = start + 1
      while (end < n - 1 && e.cum[end] - e.cum[start] < PIECE_LEN) end++
      const mid = (start + end) >> 1
      if (this.inBuildingTile(e.xs[mid], e.zs[mid])) {
        this.buildPiece(e, start, end, hw, rx, rz, scale, motorway, lay)
      }
      start = end
    }
  }

  /**
   * 形を細かく決める必要のある道路を、短い区切りに分け直す。
   * - 首都高のランプで、一般道の車道に入っている所（出入口のつなぎ目）: 路面を一般道の路面の少し下に沈める。
   *   一般道の路面と白線が上に描かれ、ランプは車道の端から先だけが見える。壁も車道の中には作らない
   * - アンダーパスの出入口の坂: 地面を消す型を地形に沿わせるため
   */
  private refine(edge: Edge, trimmed: Edge): { e: Edge; lay: EdgeLayout | undefined } {
    const lay = this.layout.get(edge)
    const same = { e: trimmed, lay }
    const ramp = edge.kind === 'motorway' && edge.link && !edge.tunnel
    if (!lay || (!ramp && !this.layout.isApproach(edge))) return same
    const s0 = trimmed.cum[0], s1 = trimmed.cum[trimmed.pointCount - 1]
    /** 同じ高さの一般道の路面（なければ null） */
    const road = (x: number, z: number, y: number, pad: number, dy: number): number | null => {
      let best: number | null = null
      this.layout.occupancy.each(x, z, pad, (f, _s, fy) => {
        if (f.kind === 'motorway' || f.kind === 'service' || f.tunnel || Math.abs(fy - y) > dy) return
        if (best === null || fy < best) best = fy
      })
      return best
    }
    if (ramp) {
      let touches = false
      for (let s = s0; s <= s1 && !touches; s += 4) {
        const c = crossAt(edge, lay, s)
        for (const lat of [c.clipL, 0, c.clipR]) if (road(c.x + c.rx * lat, c.z + c.rz * lat, c.y, 0.3, 0.6) !== null) touches = true
      }
      if (!touches) return same
    }
    // 元の頂点は残し、間を 2m（ランプ）・5m（坂）以下に分ける
    const ss: number[] = []
    for (let i = 0; i + 1 < trimmed.pointCount; i++) {
      const a = trimmed.cum[i], b = trimmed.cum[i + 1]
      const k = Math.max(1, Math.ceil((b - a) / (ramp ? 2 : 5)))
      for (let j = 0; j < k; j++) ss.push(a + ((b - a) * j) / k)
    }
    ss.push(s1)
    const cs = ss.map((s) => crossAt(edge, lay, s))
    const e = Object.create(edge) as Edge
    const col = (f: (c: Cross) => number) => Float32Array.from(cs, f)
    Object.defineProperties(e, {
      xs: { value: col((c) => c.x) }, ys: { value: col((c) => c.y) }, zs: { value: col((c) => c.z) },
      cum: { value: Float32Array.from(ss) },
    })
    const out = {} as EdgeLayout
    for (const k of Object.keys(lay) as (keyof EdgeLayout)[]) out[k] = Float32Array.from(ss, (s) => lerpAt(edge, lay[k], s))
    if (ramp) {
      const sinkL = new Float32Array(cs.length).fill(NaN), sinkR = sinkL.slice()
      cs.forEach((c, i) => {
        const yl = road(c.x + c.rx * c.clipL, c.z + c.rz * c.clipL, c.y, 0, 0.45)
        const yr = road(c.x + c.rx * c.clipR, c.z + c.rz * c.clipR, c.y, 0, 0.45)
        if (yl !== null) sinkL[i] = yl - RAMP_SINK
        if (yr !== null) sinkR[i] = yr - RAMP_SINK
        for (const [arr] of [[out.wallL], [out.wallR]]) {
          const t = arr[i]
          if (!Number.isNaN(t) && road(c.x + c.rx * t, c.z + c.rz * t, c.y, 0.3, 0.6) !== null) arr[i] = NaN
        }
      })
      this.sinks.set(e, { l: sinkL, r: sinkR })
    }
    return { e, lay: out }
  }
  /** 一般道の路面の下に沈めるランプの、左右の端の高さ（NaN = 沈めない） */
  private sinks = new WeakMap<Edge, { l: Float32Array; r: Float32Array }>()

  /**
   * 片側の広い歩道と植樹帯（Roadside.ts で幅を決める）。路面の絵の歩道の代わりに、立体で作る:
   *   車道の端の縁石 → 植樹帯（土と植え込み。木は Props が植える）→ 歩道（タイル）→ 外側の側面（地面まで）
   * 植樹帯が出ている区間では、植樹帯と車道の間（車道の左端1m）に青い自転車通行帯も描く。
   * 自転車 MOB はその真ん中（左端から0.5m）を走る。植樹帯は交差点の口から10m手前で
   * 消えるので、自転車通行帯も交差点内には表示されない。一方通行の右側には描かない
   * （自転車は左端を走るため。対面通行は両側ともその向きの左端になる）
   */
  private buildRoadside(e: Edge, side: number, s0: number, s1: number, median = false): void {
    const STEP = 2.5
    // K6 舗装種別（中央分離帯は歩道上面が無く縁石面だけなので平板のまま）
    const variant: SidewalkPaving = median ? 0 : this.pavingVariant(e)
    const hw = e.width / 2
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const w = { plant: 0, walk: 0 }
    const near: Beside = { d: Infinity, level: false }
    // 隣の車道・掘割・ランプまでのすき間に収める（Underpass.ts）。同じ高さの車道との間は半分ずつ受け持つ
    const room = (s: number, max: number): number => {
      this.beside(e, side, s, max, near)
      return near.level ? near.d / 2 : near.d - 0.35
    }
    const medianWidth = (s: number, full: boolean): number => {
      const half = medianAt(this.net, e, side, s, full)
      if (half <= 0) return 0
      const r = room(s, 16)
      return r === Infinity ? half : Math.min(8, r)
    }
    // 上から見て表になる向きで張る（左右で向きが逆になる。裏返しだと真っ黒に見える）
    const face = (g: GeoBuffer, a0: number, b0: number, a1: number, b1: number) => {
      if (side > 0) g.quad(a0, a1, b0, b1)
      else g.quad(a0, b0, a1, b1)
    }
    // 距離 s の断面の頂点をタイル tp に作る
    const section = (s: number, tp: TileParts) => {
      if (median) {
        // 分離帯: 縁石の内側を真ん中まで植え込みにする（歩道なし）。幅 0 の所（交差点の近く）は作らない
        const half = medianWidth(s, false)
        w.plant = half >= 0.3 ? half : 0
        w.walk = 0
      } else {
        sideAt(this.net, e, side, s, w)
        const want = w.plant + w.walk
        const r = room(s, want * 2)
        if (r < want) {
          w.plant = 0
          w.walk = r
        }
        if (w.walk < 0.4) w.walk = w.plant = 0
      }
      this.net.sample(e, s, 0, smp)
      const yRoad = smp.y
      const rx = -smp.dz * side, rz = smp.dx * side
      // K2: 歩道・植樹帯も路面と同じ cant で傾ける（lat は中心からの絶対値）
      const cant = bankingFor(this.net).cantAt(e, s)
      const yAt = (lat: number) => yRoad + cant * side * lat
      const inner = hw + 0.15
      const plantOuter = hw + Math.max(w.plant, 0.15)
      const outer = plantOuter + w.walk
      const u = s / 2
      const pt = (lat: number) => {
        this.net.sample(e, s, side * lat, smp)
        return [smp.x, smp.z]
      }
      const [fx0, fz0] = pt(hw + 0.02)
      const [fx1, fz1] = pt(inner)
      const [px1, pz1] = pt(plantOuter)
      const [ox, oz] = pt(outer)
      // 自転車通行帯の内側（車道寄り）と外側（縁石寄り）の頂点
      const bikeEligible = !median && (side < 0 || !e.oneway)
      const [bx0, bz0] = pt(hw - 1)
      const [bx1, bz1] = pt(hw)
      const bikeU = (side < 0 ? s : -s) / 12 // 進行方向にピクトグラムが向くように
      const bike = bikeEligible
        ? [
            tp.bikeLane.vertex(bx0, yAt(hw - 1) + 0.035, bz0, 0, 1, 0, bikeU, 1),
            tp.bikeLane.vertex(bx1, yAt(hw) + 0.035, bz1, 0, 1, 0, bikeU, 0),
          ]
        : null
      const curb = tp.curb[variant]
      const pl = tp.planting
      // 隣の車道との間の狭い島には点字ブロックを描かない（歩道の絵の、点字ブロックより外の部分を使う）
      const v0 = w.walk < 1.6 || near.level ? 0.45 : 0.07
      return {
        plant: w.plant,
        none: !median && w.walk <= 0,
        bike,
        v: [
          // 縁石の面（車道側）
          curb.vertex(fx0, yAt(hw + 0.02) + 0.02, fz0, -rx, 0, -rz, u, 0),
          curb.vertex(fx1, yAt(inner) + 0.15, fz1, -rx, 0, -rz, u, 0.07),
          // 植樹帯（植え込みの上面）
          pl.vertex(fx1, yAt(inner) + 0.17, fz1, 0, 1, 0, u, 0),
          pl.vertex(px1, yAt(plantOuter) + 0.17, pz1, 0, 1, 0, u, Math.max(w.plant, 0.15) / 1.5),
          // 歩道の上面
          curb.vertex(px1, yAt(plantOuter) + 0.15, pz1, 0, 1, 0, u, v0),
          curb.vertex(ox, yAt(outer) + 0.15, oz, 0, 1, 0, u, 1),
          // 外側の側面（地面まで）
          curb.vertex(ox, yAt(outer) + 0.15, oz, rx, 0, rz, u, 0),
          curb.vertex(ox, yAt(outer) - 0.4, oz, rx, 0, rz, u, 0.3),
        ],
      }
    }
    const ss: number[] = []
    for (let s = s0; s < s1 - 0.5; s += STEP) ss.push(s)
    ss.push(s1)
    let tp: TileParts | null = null
    let chunkStart = -Infinity
    let prev: ReturnType<typeof section> | null = null
    let prevS = s0
    for (const s of ss) {
      // 40m ごとにタイルを選び直す（前の断面を新しいタイルにも作ってつなぐ）
      if (!tp || s - chunkStart > 40) {
        this.net.sample(e, s, 0, smp)
        tp = this.tileParts(smp.x, smp.z)
        chunkStart = s
        prev = prev && !this.isSink(tp) ? section(prevS, tp) : prev
      }
      if (this.isSink(tp)) {
        // 生成中タイルの外の区間は捨てるだけ。断面生成（脇の道路判定・
        // 頂点生成）を省き、位置だけ保つ。次に生成中タイルへ入る区間では
        // prevS から断面を作り直すので継ぎ目は変わらない
        prev ??= { plant: 0, none: true, bike: null, v: [] }
        prevS = s
        continue
      }
      const cur = section(s, tp)
      // 中央分離帯の先端（右折・横断のための切れ目の境目）の断面キャップ。
      // 植え込み・縁石の断面が開いたまま交差点側から見えるのを閉じる
      if (median && prev && (prev.plant > 0) !== (cur.plant > 0)) {
        const capS = cur.plant > 0 ? s : prevS
        const half = medianWidth(capS, true)
        if (half >= 0.3) {
          this.net.sample(e, capS, 0, smp)
          const dir = cur.plant > 0 ? -1 : 1 // 切れ目側を向く
          const nx = smp.dx * dir, nz = smp.dz * dir
          const pt = (lat: number, yy: number) => {
            this.net.sample(e, capS, side * lat, smp)
            return tp!.curb[variant].vertex(smp.x, yy, smp.z, nx, 0, nz, capS / 2, 0)
          }
          const yRoad = smp.y
          const cantC = bankingFor(this.net).cantAt(e, capS) // K2
          const v0 = pt(hw + 0.02, yRoad + cantC * side * (hw + 0.02) - 0.05)
          const v1 = pt(hw + half, yRoad + cantC * side * (hw + half) - 0.05)
          const v2 = pt(hw + 0.02, yRoad + cantC * side * (hw + 0.02) + 0.17)
          const v3 = pt(hw + half, yRoad + cantC * side * (hw + half) + 0.17)
          tp.curb[variant].quad(v0, v1, v2, v3)
        }
      }
      // 分離帯の切れ目（交差点の近く）は植え込みを作らず、分離帯の幅を舗装で埋める
      if (median && (cur.plant <= 0 || (prev && prev.plant <= 0))) {
        if (prev) {
          const hA = medianWidth(prevS, true), hB = medianWidth(s, true)
          if (hA > 0.3 && hB > 0.3) {
            const pts = [[prevS, hw - 0.05], [prevS, hw + hA], [s, hw - 0.05], [s, hw + hB]].map(([ss, lat]) => {
              this.net.sample(e, ss, side * lat, smp)
              return tp!.junction.vertex(smp.x, smp.y + bankingFor(this.net).cantAt(e, ss) * side * lat + 0.021, smp.z, 0, 1, 0, 0, 0) // K2
            })
            face(tp.junction, pts[0], pts[2], pts[1], pts[3])
          }
        }
        prev = cur
        prevS = s
        continue
      }
      if (prev && !prev.none && !cur.none) {
        const a = prev.v, b = cur.v
        tp.curb[variant].quad(a[0], b[0], a[1], b[1])
        if (prev.plant > 0.15 || cur.plant > 0.15) face(tp.planting, a[2], b[2], a[3], b[3])
        // 自転車通行帯は植樹帯が両端とも出ている区間だけ（交差点内・植樹帯の切れ目には描かない）
        if (prev.bike && cur.bike && prev.plant > 0.15 && cur.plant > 0.15)
          face(tp.bikeLane, prev.bike[0], cur.bike[0], prev.bike[1], cur.bike[1])
        face(tp.curb[variant], a[4], b[4], a[5], b[5])
        tp.curb[variant].quad(a[6], b[6], a[7], b[7])
      }
      prev = cur
      prevS = s
    }
  }

  /**
   * トンネルの箱（壁・天井・坑口）。
   *
   * 東京の地下道は、地上の車道のすぐ脇や真下の浅い所を通る。天井の高さと、天井を作らない
   * 区間は Underpass.tunnel が1本の道路を通して決める（横方向には分けない。分けると、
   * 脇の道路が少しかぶっただけで天井が欠けてギザギザになる）。
   * - 出入口から続く浅い区間 … 空の見える掘割。壁を地表の少し上まで立てて、道路の手すりにする
   * - それより深い所 … 地面（と上を横切る道路）の下に収まる高さの天井
   * - 境目 … 天井から地表までをふさぐ壁（坑口）
   * 外側の法面は作らない。隣の道路までの間がほとんどなく、必ず車道に重なるため。
   * 地面・土地利用を消す型も、開いた区間の壁の内側だけにする（外まで消すと黒い穴になる）。
   * 壁の位置と当たり判定は RoadLayout のまま（高さだけを決める）
   */
  private buildTunnelStructure(e: Edge, lay: EdgeLayout): void {
    const prof = this.layout.underpass.tunnel(e)
    const n = prof.s.length
    interface St {
      s: number; x: number; y: number; z: number; rx: number; rz: number
      /** 路面の端（天井の範囲）と壁の横位置 */
      l: number; r: number; wallL: number; wallR: number
    }
    const sts: St[] = []
    for (let k = 0; k < n; k++) {
      const c = crossAt(e, lay, prof.s[k])
      sts.push({
        s: prof.s[k], x: c.x, y: c.y, z: c.z, rx: c.rx, rz: c.rz,
        // 隣のトンネルとつながっていて壁のない側は、天井と床を少し広げて2本の間のすき間をふさぐ
        l: c.clipL - (Number.isNaN(c.wallL) ? TWIN_GAP : WALL_GAP), r: c.clipR + (Number.isNaN(c.wallR) ? TWIN_GAP : WALL_GAP), wallL: c.wallL, wallR: c.wallR,
      })
    }
    const surface = (st: St, lat: number) =>
      this.layout.underpass.surfaceY(st.x + st.rx * lat, st.z + st.rz * lat, st.y, e)
    let tp: TileParts | null = null
    let chunk = -Infinity
    for (let k = 0; k + 1 < n; k++) {
      const A = sts[k], B = sts[k + 1]
      if (!tp || A.s - chunk > PIECE_LEN) {
        const m = sts[Math.min(n - 1, k + Math.round(PIECE_LEN / 8))]
        tp = this.tileParts(m.x, m.z)
        chunk = A.s
      }
      // 生成中タイルの外の区間は捨てるだけなので、天井・壁・型の生成を省く
      if (this.isSink(tp)) continue
      const wall = tp.walls
      // 区間は、両端のどちらかが開いていれば開口にする
      const open = prof.open[k] === 1 || prof.open[k + 1] === 1
      const prevOpen = k > 0 && (prof.open[k - 1] === 1 || prof.open[k] === 1)
      // ---- 天井（専用テクスチャ。煤・継ぎ目・ケーブルラックの帯） ----
      if (!open) {
        const ceilBuf = tp.tunnelCeil
        const pt = (st: St, lat: number, h: number) =>
          ceilBuf.vertex(st.x + st.rx * lat, st.y + h, st.z + st.rz * lat, 0, -1, 0,
            (lat - st.l) / Math.max(st.r - st.l, 0.1), st.s / 4)
        ceilBuf.quad(pt(A, A.l, prof.ceil[k]), pt(B, B.l, prof.ceil[k + 1]), pt(A, A.r, prof.ceil[k]), pt(B, B.r, prof.ceil[k + 1]))
        // ケーブルラック・配管トレイ（天井の両端寄りに沿わせる）
        for (const side of [-1, 1]) {
          const latA = side < 0 ? A.l + 0.55 : A.r - 0.55
          const latB = side < 0 ? B.l + 0.55 : B.r - 0.55
          const tray = (st: St, lat: number, dy: number) => tp!.drain.vertex(
            st.x + st.rx * lat, st.y + (st === A ? prof.ceil[k] : prof.ceil[k + 1]) + dy, st.z + st.rz * lat,
            0, -1, 0, st.s / 2, 0)
          const a0 = tray(A, latA - 0.22, -0.16), a1 = tray(A, latA + 0.22, -0.16)
          const b0 = tray(B, latB - 0.22, -0.16), b1 = tray(B, latB + 0.22, -0.16)
          tp.drain.quad(a0, b0, a1, b1)
        }
      }
      // ---- 坑口（天井から地表の手すりの高さまで） ----
      if (k > 0 && open !== prevOpen) {
        const top = Math.max(surface(A, A.l), surface(A, A.r), surface(A, 0)) + CUT_PARAPET
        const low = A.y + prof.ceil[k]
        if (top > low + 0.1) {
          // 坑口の面は開いている側を向く
          const dir = open ? 1 : -1
          const nx = A.rz * dir, nz = -A.rx * dir
          const v = [[A.l, low], [A.r, low], [A.l, top], [A.r, top]].map(([lat, y]) =>
            wall.vertex(A.x + A.rx * lat, y, A.z + A.rz * lat, nx, 0, nz, lat / 4, y / 4))
          wall.quad(v[0], v[1], v[2], v[3])
        }
        // 坑口フレーム（左右の柱＋上の梁＋隅の反射板＋入口の排水グレーチング）
        {
          const yawP = Math.atan2(A.rx, A.rz)
          for (const lat of [A.l + 0.25, A.r - 0.25]) {
            tp.portalFrames.add(
              A.x + A.rx * lat, (A.y + low) / 2, A.z + A.rz * lat,
              yawP, 0.42, Math.max(low - A.y, 0.5), 0.42,
            )
            tp.wallReflectors.add(
              A.x + A.rx * lat, A.y + 1.1, A.z + A.rz * lat,
              yawP, 0.08, 0.3, 0.3, REFLECTOR_PORTAL,
            )
          }
          const midLat = (A.l + A.r) / 2
          tp.portalFrames.add(
            A.x + A.rx * midLat, low + 0.22, A.z + A.rz * midLat,
            yawP, 0.42, 0.44, Math.max(A.r - A.l, 1),
          )
          tp.grates.add(A.x + A.rx * midLat, A.y + 0.045, A.z + A.rz * midLat, yawP, 0.7, 1, Math.max(A.r - A.l - 0.6, 1))
        }
      }
      // ---- 壁 ----
      for (const side of [-1, 1]) {
        const tA = side < 0 ? A.wallL : A.wallR, tB = side < 0 ? B.wallL : B.wallR
        if (Number.isNaN(tA) || Number.isNaN(tB)) {
          const f = (st: St, o: number) => {
            const lat = (side < 0 ? st.l : st.r) - side * o
            return wall.vertex(st.x + st.rx * lat, st.y - 0.04, st.z + st.rz * lat, 0, 1, 0, o / 4, st.s / 4)
          }
          const [a0, a1, b0, b1] = [f(A, 0), f(A, TWIN_GAP + 0.2), f(B, 0), f(B, TWIN_GAP + 0.2)]
          if (side < 0) wall.quad(a0, a1, b0, b1)
          else wall.quad(a1, a0, b1, b0)
          continue
        }
        // 閉じた区間はタイル内装、開いた掘割はコンクリート壁
        const wallBuf = open ? tp.walls : tp.tunnelWalls
        const col = (st: St, t: number, h: number) => {
          const x = st.x + st.rx * t, z = st.z + st.rz * t
          const bottom = st.y - this.groundY(x, z) > 1.5 ? st.y - SLAB : st.y - 0.3
          const top = open ? Math.max(st.y + PARAPET, surface(st, t + side * 0.6) + CUT_PARAPET) : st.y + h
          return {
            x, z, top,
            b: wallBuf.vertex(x, bottom, z, st.rx * -side, 0, st.rz * -side, st.s / 4, open ? bottom / 4 : 0),
            t: wallBuf.vertex(x, top, z, st.rx * -side, 0, st.rz * -side, st.s / 4, open ? top / 4 : 1),
          }
        }
        const a = col(A, tA, prof.ceil[k]), b = col(B, tB, prof.ceil[k + 1])
        wallBuf.quad(a.b, b.b, a.t, b.t)
        if (open) this.wallCap(tp, a.x, a.top, a.z, A, b.x, b.top, b.z, B)
        else {
          // 壁下部の誘導反射帯（緑の帯。非常時の避難誘導を兼ねる）
          const strip = (st: St, t: number, h: number) => tp!.guideStrip.vertex(
            st.x + st.rx * (t - side * 0.04), st.y + h, st.z + st.rz * (t - side * 0.04),
            st.rx * -side, 0, st.rz * -side, st.s / 4, h)
          tp.guideStrip.quad(strip(A, tA, 0.28), strip(B, tB, 0.28), strip(A, tA, 0.48), strip(B, tB, 0.48))
        }
      }
      // ---- 地面を消す型（開いた区間の壁の内側と、地面が箱に食い込む所） ----
      const bites = [A, B].some((st, j) => {
        const d = this.groundY(st.x, st.z) - st.y
        return d > -0.5 && d < prof.ceil[k + j]
      })
      if (open || bites) {
        const m = tp.mask
        const row = (st: St) => [st.l, 0, st.r].map((lat) => {
          const x = st.x + st.rx * lat, z = st.z + st.rz * lat
          // 浅い所は路面の高さで消す（地面の高さに張ると、斜めから見たとき路面の外まで消えてすき間になる）。
          // 半地下程度（地面が路面より0.3m超高い所）でも地面の高さで消す。
          // 路面の高さの型だけでは、地面・水面の面が画面上で型の投影より手前に出て車に被る
          const gy = this.groundY(x, z)
          return m.vertex(x, needsGroundHeightMask(gy - st.y) ? gy + 0.01 : st.y + 0.02, z, 0, 1, 0, 0, 0)
        })
        const p = row(A), q = row(B)
        for (let j = 0; j < 2; j++) m.quad(p[j], p[j + 1], q[j], q[j + 1])
      }
      // ---- 予備平面だけを消す型（平面が箱の中を横切る区間） ----
      // 閉じたトンネルには地面を消す型（値1）がないため、路面標高が
      // -8.1〜-2.6mの区間では予備平面（-2.6m）が路面と天井の間に張られ、
      // 車が埋まっていた（実データで約27.1km）。平面と同じ高さに
      // トンネル専用の型（値2）を張り、平面だけを消す（groundMask.ts）
      if (needsTunnelBackupMask(A.y, prof.ceil[k]) || needsTunnelBackupMask(B.y, prof.ceil[k + 1])) {
        const m = tp.tunnelMask
        const row = (st: St) => [st.l, st.r].map((lat) =>
          m.vertex(st.x + st.rx * lat, BACKUP_GROUND_Y, st.z + st.rz * lat, 0, 1, 0, 0, 0))
        const p = row(A), q = row(B)
        m.quad(p[0], p[1], q[0], q[1])
      }
    }
    // ---- トンネル内設備（非常口・消火器箱・ジェットファン・監視カメラ） ----
    // 閉じた区間だけに置く。位置は s の倍数で決め、タイル境目で重ならない
    {
      const at = (sPos: number) => {
        // prof.s は昇順。長いトンネルで設備ごとに先頭から探さない
        let lo = 0, hi = n - 1
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1
          if (prof.s[mid] < sPos) lo = mid
          else hi = mid - 1
        }
        const k = lo
        const A = sts[k], B = sts[Math.min(k + 1, n - 1)]
        const u = B.s > A.s ? Math.max(0, Math.min(1, (sPos - A.s) / (B.s - A.s))) : 0
        const mix = (x: number, y: number) => x + (y - x) * u
        return {
          x: mix(A.x, B.x), y: mix(A.y, B.y), z: mix(A.z, B.z),
          rx: mix(A.rx, B.rx), rz: mix(A.rz, B.rz),
          l: mix(A.l, B.l), r: mix(A.r, B.r),
          wallL: mix(A.wallL, B.wallL), wallR: mix(A.wallR, B.wallR),
          ceil: mix(prof.ceil[k], prof.ceil[Math.min(k + 1, n - 1)]),
          open: prof.open[k] === 1 || prof.open[Math.min(k + 1, n - 1)] === 1,
        }
      }
      const s0 = prof.s[0], s1 = prof.s[n - 1]
      for (const sPos of positionsInRange(s0, s1, TUNNEL_STEP.emergencyExit, 50, 20)) {
        const st = at(sPos)
        if (st.open || st.ceil < 3.4 || !this.inBuildingTile(st.x, st.z)) continue
        const tpF = this.tileParts(st.x, st.z)
        const dx = st.rz, dz = -st.rx
        // 両壁に非常口表示（それぞれの進行方向を向く）
        if (!Number.isNaN(st.wallL)) {
          const lat = st.wallL + 0.07
          tpF.exitSigns.add(st.x + st.rx * lat, st.y + 2.55, st.z + st.rz * lat, Math.atan2(-dx, -dz), 1.35, 0.52, 1)
        }
        if (!Number.isNaN(st.wallR)) {
          const lat = st.wallR - 0.07
          tpF.exitSigns.add(st.x + st.rx * lat, st.y + 2.55, st.z + st.rz * lat, Math.atan2(dx, dz), 1.35, 0.52, 1)
        }
      }
      for (const sPos of positionsInRange(s0, s1, TUNNEL_STEP.fireBox, 0, 15)) {
        const st = at(sPos)
        if (st.open) continue
        const side = Math.round(sPos / TUNNEL_STEP.fireBox) % 2 === 0 ? -1 : 1
        const wall = side < 0 ? st.wallL : st.wallR
        if (Number.isNaN(wall) || !this.inBuildingTile(st.x, st.z)) continue
        const tpF = this.tileParts(st.x, st.z)
        const lat = wall - side * 0.18
        tpF.fireBoxes.add(
          st.x + st.rx * lat, st.y + 1.05, st.z + st.rz * lat,
          Math.atan2(st.rx, st.rz), 0.62, 0.95, 0.3,
        )
      }
      for (const sPos of positionsInRange(s0, s1, TUNNEL_STEP.jetFan, 60, 30)) {
        const st = at(sPos)
        if (st.open || st.ceil < 4.6 || !this.inBuildingTile(st.x, st.z)) continue
        const tpF = this.tileParts(st.x, st.z)
        const yawF = Math.atan2(st.rx, st.rz)
        const cy = st.y + st.ceil - 0.78
        tpF.fans.add(st.x, cy, st.z, yawF, 3.4, 1.32, 1.32)
        const dx = st.rz, dz = -st.rx
        for (const o of [-1.72, 1.72]) {
          tpF.fans.add(st.x + dx * o, cy, st.z + dz * o, yawF, 0.22, 1.44, 1.44)
        }
        // 吊り材
        tpF.portalFrames.add(st.x, st.y + st.ceil - 0.2, st.z, yawF, 0.12, 0.45, 0.12)
      }
      for (const sPos of positionsInRange(s0, s1, TUNNEL_STEP.camera, 100, 25)) {
        const st = at(sPos)
        if (st.open || st.ceil < 3.8 || !this.inBuildingTile(st.x, st.z)) continue
        const tpF = this.tileParts(st.x, st.z)
        const lat = Number.isNaN(st.wallR) ? st.r - 0.6 : st.wallR - 0.55
        tpF.cameras.add(
          st.x + st.rx * lat, st.y + st.ceil - 0.5, st.z + st.rz * lat,
          Math.atan2(st.rx, st.rz), 0.58, 0.24, 0.24,
        )
      }
    }
  }

  /** 擁壁・掘割の壁の笠木（上面。幅 0.3m） */
  private wallCap(
    tp: TileParts, ax: number, ay: number, az: number, A: { rx: number; rz: number; s: number },
    bx: number, by: number, bz: number, B: { rx: number; rz: number; s: number },
  ): void {
    const rail = tp.rails
    const p = (x: number, y: number, z: number, st: { rx: number; rz: number; s: number }, o: number) =>
      rail.vertex(x + st.rx * o, y + 0.02, z + st.rz * o, 0, 1, 0, st.s / 4, o < 0 ? 0 : 0.3)
    rail.quad(p(ax, ay, az, A, -0.15), p(ax, ay, az, A, 0.15), p(bx, by, bz, B, -0.15), p(bx, by, bz, B, 0.15))
  }

  /** アンダーパスの出入口の坂の擁壁（脇の地表の少し上まで。地表の高さに追いつくと縁石くらいまで下がる） */
  private buildRetainingWalls(e: Edge, lay: EdgeLayout): void {
    const n = Math.max(2, Math.ceil(e.length / 4) + 1)
    // 断面の素データ（頂点はタイルごとに作り直す）
    type ColData = { c: Cross; t: number; s: number }
    type Col = { x: number; z: number; top: number; b: number; t: number; st: { rx: number; rz: number; s: number } }
    for (const side of [-1, 1]) {
      // タイルは40mごとに選び直す。以前はエッジ先頭のタイルに全部入れて
      // いたため、タイル境界を越えた先の擁壁は先頭タイル側でしか生成されず、
      // 境界の先のタイルだけ表示される場面で擁壁が欠けていた
      let tp: TileParts | null = null
      let chunkStart = -Infinity
      let prev: ColData | null = null
      let prevCol: Col | null = null
      let prevTp: TileParts | null = null
      const makeCol = (d: ColData, parts: TileParts): Col => {
        const { c, t, s } = d
        const x = c.x + c.rx * t, z = c.z + c.rz * t
        const out = t + side * 0.6
        const rise = this.layout.underpass.surfaceY(c.x + c.rx * out, c.z + c.rz * out, c.y, e) - c.y
        const top = c.y + Math.max(0, rise) + CUT_PARAPET * Math.max(0.2, Math.min(1, rise / 0.6))
        return {
          x, z, top,
          b: parts.walls.vertex(x, c.y + bankingFor(this.net).cantAt(e, s) * t - 0.3, z, -c.rx * side, 0, -c.rz * side, s / 4, (c.y - 0.3) / 4), // K2: 根元はバンクした路面に合わせる（天端は地表基準のまま）
          t: parts.walls.vertex(x, top, z, -c.rx * side, 0, -c.rz * side, s / 4, top / 4),
          st: { rx: c.rx, rz: c.rz, s },
        }
      }
      for (let k = 0; k < n; k++) {
        const s = (e.length * k) / (n - 1)
        const c = crossAt(e, lay, s)
        const t = side < 0 ? c.wallL : c.wallR
        if (!tp || s - chunkStart > 40) {
          tp = this.tileParts(c.x, c.z)
          chunkStart = s
          if (tp !== prevTp) prevCol = prev && !this.isSink(tp) ? makeCol(prev, tp) : null
          prevTp = tp
        }
        if (Number.isNaN(t)) {
          prev = null
          prevCol = null
          continue
        }
        const cur: ColData = { c, t, s }
        if (this.isSink(tp)) {
          // 生成中タイルの外は捨てるだけ。地表高さの判定も含め生成を省く
          prev = cur
          prevCol = null
          continue
        }
        const curCol = makeCol(cur, tp)
        if (prevCol) {
          tp.walls.quad(prevCol.b, curCol.b, prevCol.t, curCol.t)
          this.wallCap(tp, prevCol.x, prevCol.top, prevCol.z, prevCol.st, curCol.x, curCol.top, curCol.z, curCol.st)
        }
        prev = cur
        prevCol = curCol
      }
    }
  }

  private buildPiece(
    e: Edge, a: number, b: number, hw: number,
    rx: Float32Array, rz: Float32Array, scale: Float32Array, motorway: boolean,
    lay: EdgeLayout | undefined,
  ): void {
    const mid = (a + b) >> 1
    const tp = this.tileParts(e.xs[mid], e.zs[mid])
    // K3 ヒーローJCT: piece が登録半径にかかる時だけ地点ごとの上書きを引く
    // （遠い piece では判定自体を省く。半径外は従来表示と完全一致）
    const heroNear = this.heroJctQuality !== 'off' && HERO_JCT_SITES.some((site) =>
      Math.hypot(e.xs[mid] - site.x, e.zs[mid] - site.z)
        < site.params.radius + (e.cum[b] - e.cum[a]) / 2 + 40)
    const heroAt = (x: number, z: number): HeroJctOverride | null =>
      heroNear ? heroJctOverrideAt(HERO_JCT_SITES, x, z, this.heroJctQuality) : null
    const surfKey = roadTextureKey(e)
    let surf = tp.surfaces.get(surfKey)
    if (!surf) tp.surfaces.set(surfKey, (surf = { geo: new GeoBuffer(), edge: e }))

    const yOff = motorway ? 0.03 : 0.02
    // K2 バンク: 頂点ごとの横断勾配。路面・壁・標示はすべて
    // 「中心高さ + cant * 横位置」で傾ける（プレイヤー/MOB の高さ・ロールも同じ関数）
    const bank = bankingFor(this.net)
    const cantArr: number[] = []
    for (let i = a; i <= b; i++) cantArr.push(bank.cantAt(e, e.cum[i]))
    const cantI = (i: number) => cantArr[i - a]
    const cy = (i: number, lat: number, y: number) => y + cantI(i) * lat

    // ---- 路面（本線に覆われている部分は描かない） ----
    const g = surf.geo
    let prevL = -1, prevR = -1
    let prevHidden = true
    // 地面・土地利用を消す型（路面と同じ形）。高架・橋・トンネルでは作らない
    // （橋の下の地面や、トンネルの上の地面まで消してしまわないため）
    const mask = tp.mask
    let prevMaskL = -1, prevMaskR = -1
    let prevMaskOn = false
    const sink = this.sinks.get(e)
    // 特に急なカーブは赤いカラー舗装（前後30mで約22度以上）
    const sharpAt = (i: number): boolean => {
      // 一般道とのつなぎ目のランプは、車道の外へ寄せたぶんで曲がって見えるだけなので赤くしない
      if (!motorway || e.tunnel || sink) return false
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
    // 一般道は両側に歩道ぶん広げて描く（歩道タイル・点字ブロックは路面テクスチャに描いてある）。
    // 上下線が分かれた道路の中央分離帯の側には歩道を付けない（路面の絵の歩道の部分を描かない）
    const walk = sidewalkWidth(e)
    const J = junctionsOf(this.net)
    // 広い歩道・植樹帯を立体で作る側（buildRoadside）も、路面の絵の歩道は描かない
    const walkL = isMedianSide(J, e, -1) || this.solidSide(e, -1) ? 0 : walk
    const walkR = isMedianSide(J, e, 1) || this.solidSide(e, 1) ? 0 : walk
    // 合流部などで相手の車道へ入り込む側の歩道を止める範囲（junctions.ts の walkBlock）
    const wb = J.walkBlock
    const walkBlocked = (side: number, s: number) =>
      s < wb[e.id * 4 + (side < 0 ? 0 : 1)] || s > e.length - wb[e.id * 4 + 2 + (side < 0 ? 0 : 1)]
    const approach = this.layout.isApproach(e)
    for (let i = a; i <= b; i++) {
      const w = (lay ? lay.halfWidth[i] : hw) * scale[i]
      const cl = (lay ? lay.clipL[i] : -w) - (lay || walkBlocked(-1, e.cum[i]) ? 0 : walkL * scale[i])
      const cr = (lay ? lay.clipR[i] : w) + (lay || walkBlocked(1, e.cum[i]) ? 0 : walkR * scale[i])
      const hidden = cr - cl < 0.02
      const v = e.cum[i] / ROAD_TEX_LENGTH
      const y = e.ys[i] + yOff
      // 路面の絵には歩道も入っているので、歩道を描かない坂でも絵の幅は歩道込みで合わせる
      const tw = w + (lay && !approach ? 0 : walk * scale[i])
      const yl = sink && !Number.isNaN(sink.l[i]) ? sink.l[i] : cy(i, cl, y)
      const yr = sink && !Number.isNaN(sink.r[i]) ? sink.r[i] : cy(i, cr, y)
      const L = g.vertex(e.xs[i] + rx[i] * cl, yl, e.zs[i] + rz[i] * cl, 0, 1, 0, (cl + tw) / (2 * tw), v)
      const R = g.vertex(e.xs[i] + rx[i] * cr, yr, e.zs[i] + rz[i] * cr, 0, 1, 0, (cr + tw) / (2 * tw), v)
      if (prevL >= 0 && !(hidden && prevHidden)) {
        g.tri(prevL, prevR, L)
        g.tri(prevR, R, L)
      }
      prevL = L
      prevR = R
      prevHidden = hidden
      // 型は、路面が地面から 1.5m より高くない所だけ作る（それより高い所は
      // 地面が路面に被ることはほぼなく、型を作ると高架の下の地面に穴があく。
      // 土地利用の面は輪郭の頂点の高さで補間されるため、地面より高く出ることがあり、
      // 実データでは 1.5m で土地利用に埋まる道路点の 99% 以上を拾える）。
      // 地面の高さは中心と両端で見て、一番高い所と比べる
      const lx = e.xs[i] + rx[i] * cl, lz = e.zs[i] + rz[i] * cl
      const rxp = e.xs[i] + rx[i] * cr, rzp = e.zs[i] + rz[i] * cr
      const groundMax = Math.max(
        this.groundY(e.xs[i], e.zs[i]),
        this.groundY(lx, lz),
        this.groundY(rxp, rzp),
      )
      const maskOn = !e.tunnel && !e.bridge && e.ys[i] - groundMax < 1.5
      if (maskOn || prevMaskOn) {
        const mL = mask.vertex(lx, yl, lz, 0, 1, 0, 0, 0)
        const mR = mask.vertex(rxp, yr, rzp, 0, 1, 0, 0, 0)
        if (prevMaskL >= 0) {
          mask.tri(prevMaskL, prevMaskR, mL)
          mask.tri(prevMaskR, mR, mL)
        }
        prevMaskL = mL
        prevMaskR = mR
      } else {
        prevMaskL = prevMaskR = -1
      }
      prevMaskOn = maskOn
      const sharp = !hidden && !(sink && !(Number.isNaN(sink.l[i]) && Number.isNaN(sink.r[i]))) && sharpAt(i)
      if (sharp || prevSharp) {
        const rg = tp.redPave
        // 赤舗装は車線ブロック内だけ（路肩・ゴアを覆わない）。高さはゼブラ(+0.01)・
        // 点線(+0.012)より下にして、急カーブのゴアで斜線が赤に沈まないようにする
        const lh = laneHalf(e) * scale[i]
        const rl = Math.max(cl, -lh), rr = Math.min(cr, lh)
        const RL = rg.vertex(e.xs[i] + rx[i] * rl, cy(i, rl, y + 0.008), e.zs[i] + rz[i] * rl, 0, 1, 0, 0, v)
        const RR = rg.vertex(e.xs[i] + rx[i] * rr, cy(i, rr, y + 0.008), e.zs[i] + rz[i] * rr, 0, 1, 0, 1, v)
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

    // ---- 路面オーバーレイ（73m周期の汚れ・補修・擦り跡を20m周期の上に重ねる） ----
    // 位相と舗装の新旧はエッジごとに決定的にずらす。標示は下のテクスチャのまま
    // 連続するので、区間境界で白線が途切れることはない。トンネル内も同じ
    {
      const ov = tp.overlay
      const phase = asphaltOverlayPhase(e.id) + asphaltAge(e.id, e.kind) * 37
      let pL = -1, pR = -1, pHidden = true
      for (let i = a; i <= b; i++) {
        const w = (lay ? lay.halfWidth[i] : hw) * scale[i]
        const cl = lay ? lay.clipL[i] : -w
        const cr = lay ? lay.clipR[i] : w
        const hidden = cr - cl < 0.02
        const y = e.ys[i] + yOff + 0.006
        const v = (e.cum[i] + phase) / ASPHALT_OVERLAY_LENGTH
        const L = ov.vertex(e.xs[i] + rx[i] * cl, cy(i, cl, y), e.zs[i] + rz[i] * cl, 0, 1, 0, 0, v)
        const R = ov.vertex(e.xs[i] + rx[i] * cr, cy(i, cr, y), e.zs[i] + rz[i] * cr, 0, 1, 0, 1, v)
        if (pL >= 0 && !(hidden && pHidden)) {
          ov.tri(pL, pR, L)
          ov.tri(pR, R, L)
        }
        pL = L; pR = R; pHidden = hidden
      }
    }

    // ---- バス専用・優先レーンのカラー舗装（左端車線。路面文字の下） ----
    if (!motorway && !e.tunnel && (e.busLane === 1 || e.busLane === 2)) {
      for (const band of busLaneBands(e.width, e.lanes, e.oneway, e.busLane)) {
        const geo = band.kind === 'dedicated' ? tp.busLaneDedicated : tp.busLanePriority
        let p0 = -1, p1 = -1
        for (let i = a; i <= b; i++) {
          const y = e.ys[i] + yOff + 0.008
          const lat0 = band.lat0 * scale[i]
          const lat1 = band.lat1 * scale[i]
          const v = e.cum[i] / ROAD_TEX_LENGTH
          const A = geo.vertex(e.xs[i] + rx[i] * lat0, cy(i, lat0, y), e.zs[i] + rz[i] * lat0, 0, 1, 0, 0, v)
          const B = geo.vertex(e.xs[i] + rx[i] * lat1, cy(i, lat1, y), e.zs[i] + rz[i] * lat1, 0, 1, 0, 1, v)
          if (p0 >= 0) {
            geo.tri(p0, p1, A)
            geo.tri(p1, B, A)
          }
          p0 = A
          p1 = B
        }
      }
    }

    // ---- 縁石と立体歩道（幹線道路。路面テクスチャの歩道の上に少し持ち上げて重ねる） ----
    if (walk > 0 && (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary')) {
      const curb = tp.curb[this.pavingVariant(e)]
      for (const side of [-1, 1]) {
        if (isMedianSide(J, e, side) || this.solidSide(e, side)) continue
        let pFb = -1, pFt = -1, pTi = -1, pTo = -1
        for (let i = a; i <= b; i++) {
          if (walkBlocked(side, e.cum[i])) {
            pFb = pFt = pTi = pTo = -1
            continue
          }
          const w = hw * scale[i]
          const y = e.ys[i]
          const u = e.cum[i] / 2
          const at = (lat: number, yy: number, nx: number, ny: number, nz: number, vv: number) =>
            curb.vertex(e.xs[i] + rx[i] * lat, yy, e.zs[i] + rz[i] * lat, nx, ny, nz, u, vv)
          // 縁石の面（車道側）と歩道の上面。点字ブロックはテクスチャの v 小さい側
          const fb = at(side * (w + 0.02), cy(i, side * (w + 0.02), y + 0.02), -rx[i] * side, 0, -rz[i] * side, 0)
          const ft = at(side * (w + 0.2), cy(i, side * (w + 0.2), y + 0.15), -rx[i] * side, 0, -rz[i] * side, 0.07)
          const ti = at(side * (w + 0.2), cy(i, side * (w + 0.2), y + 0.15), 0, 1, 0, 0.07)
          const to = at(side * (w + walk), cy(i, side * (w + walk), y + 0.15), 0, 1, 0, 1)
          if (pFb >= 0) {
            curb.quad(pFb, fb, pFt, ft)
            // 上から見て表になる向き（左右で逆。裏返しだと暗く見える）
            if (side > 0) curb.quad(pTi, pTo, ti, to)
            else curb.quad(pTi, ti, pTo, to)
          }
          pFb = fb; pFt = ft; pTi = ti; pTo = to
        }
      }
    }

    // ---- ゼブラ（導流帯） ----
    if (lay) {
      const z = tp.zebra
      const tg = tp.taper // 外周白線は白線バッファへ同時生成（新規マテリアル不要）
      let pA = -1, pB = -1
      let pE: number[] = [-1, -1, -1, -1]
      for (let i = a; i <= b; i++) {
        let z0 = lay.zebra0[i], z1 = lay.zebra1[i]
        if (Number.isNaN(z0)) {
          // 隣の頂点にゼブラがあれば、ここで幅0にして三角形にする
          const j = i > a && !Number.isNaN(lay.zebra0[i - 1]) ? i - 1 : i < b && !Number.isNaN(lay.zebra0[i + 1]) ? i + 1 : -1
          if (j < 0) {
            pA = pB = -1
            pE = [-1, -1, -1, -1]
            continue
          }
          // 端は鼻先としてゼブラ中心へ尖らせる（車線の線まで斜線が食い込まない）
          const nose = (lay.zebra0[j] + lay.zebra1[j]) / 2
          z0 = z1 = (nose / scale[j]) * scale[i]
        }
        const y = e.ys[i] + yOff + 0.01
        const v = e.cum[i] / 3
        // 斜線は道路座標基準で太さ・密度一定、左右ゴアで鏡像（markingRules.ts）
        const zc = (z0 + z1) / 2
        const A = z.vertex(e.xs[i] + rx[i] * z0, cy(i, z0, y), e.zs[i] + rz[i] * z0, 0, 1, 0, zebraStripeU(z0, zc), v)
        const B = z.vertex(e.xs[i] + rx[i] * z1, cy(i, z1, y), e.zs[i] + rz[i] * z1, 0, 1, 0, zebraStripeU(z1, zc), v)
        if (pA >= 0) {
          z.tri(pA, pB, A)
          z.tri(pB, B, A)
        }
        pA = A
        pB = B
        // 外周白線（縁取り）: 両縁に沿う0.15m白帯。遠景でもゴアの輪郭が読める。
        // 幅が細い所では白帯同士が重ならないよう幅に合わせて縮める
        const ew = Math.min(0.15, Math.abs(z1 - z0) / 2)
        const ey = y + 0.002
        const eVerts = [z0, z0 + Math.sign(z1 - z0 || 1) * ew, z1 - Math.sign(z1 - z0 || 1) * ew, z1].map(
          (lat) => tg.vertex(e.xs[i] + rx[i] * lat, cy(i, lat, ey), e.zs[i] + rz[i] * lat, 0, 1, 0, 0, 0),
        )
        if (pE[0] >= 0) {
          tg.tri(pE[0], pE[1], eVerts[0]); tg.tri(pE[1], eVerts[1], eVerts[0])
          tg.tri(pE[2], pE[3], eVerts[2]); tg.tri(pE[3], eVerts[3], eVerts[2])
        }
        pE = eVerts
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
        const A = d.vertex(e.xs[i] + rx[i] * (t - h), cy(i, t - h, y), e.zs[i] + rz[i] * (t - h), 0, 1, 0, 0, v)
        const B = d.vertex(e.xs[i] + rx[i] * (t + h), cy(i, t + h, y), e.zs[i] + rz[i] * (t + h), 0, 1, 0, 1, v)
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
        const A = tg.vertex(e.xs[i] + rx[i] * (t - 0.08), cy(i, t - 0.08, y), e.zs[i] + rz[i] * (t - 0.08), 0, 1, 0, 0, 0)
        const B = tg.vertex(e.xs[i] + rx[i] * (t + 0.08), cy(i, t + 0.08, y), e.zs[i] + rz[i] * (t + 0.08), 0, 1, 0, 1, 0)
        if (p0 >= 0) {
          tg.tri(p0, p1, A)
          tg.tri(p1, B, A)
        }
        p0 = A
        p1 = B
      }
    }

    const tunnel = e.tunnel
    // 一般道オーバーパス（陸橋）: 防音壁・オレンジの中央線・低い中央分離帯（overpass.ts）
    const overpass = overpassEligible(e)
    const overMedian = overpassMedian(e)
    // 橋の高欄（P8）: 一般道の橋だけ。オーバーパスの防音壁区間は従来どおり
    const railing = !motorway && !overpass && this.bridgeRailingOn() ? bridgeRailingType(e) : null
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

    // ---- 掘割・半地下：地面に穴をあける型 ----
    // 路面より上にある地面・土地利用・水面を、壁の内側だけ消す。壁の外まで消すと、
    // すぐ脇に別の道路がある所で黒い穴になる（トンネルの開いた区間は buildTunnelStructure で作る）。
    // 以前は深い掘割（地面より2m以上低い区間）とアンダーパスの出入口だけだったため、
    // 半地下程度の区間では路面の高さの型しかなく、地面・水面の面が画面上で
    // 型の投影より手前に出て、道路とは別に青い地面が表示されて車が埋まっていた。
    // 地面が路面より0.3m超高い所は、深さによらず地面の高さの型を作る（groundMask.ts）
    if (!tunnel) {
      const m = tp.mask
      let pL = -1, pR = -1
      let prevOn = false
      for (let i = a; i <= b; i++) {
        const on = needsGroundHeightMask(this.groundY(e.xs[i], e.zs[i]) - e.ys[i])
        if (!on && !prevOn) {
          pL = pR = -1
          continue
        }
        const w = hw * scale[i] + WALL_GAP
        const my = Math.max(e.ys[i] + yOff, this.groundY(e.xs[i], e.zs[i]) + 0.01)
        const L = m.vertex(e.xs[i] - rx[i] * w, my, e.zs[i] - rz[i] * w, 0, 1, 0, 0, 0)
        const R = m.vertex(e.xs[i] + rx[i] * w, my, e.zs[i] + rz[i] * w, 0, 1, 0, 0, 0)
        if (pL >= 0) {
          m.tri(pL, pR, L)
          m.tri(pR, R, L)
        }
        pL = L
        pR = R
        prevOn = on
      }
    }

    // ---- 壁・高架の側面・トンネル（高速道路と、一般道のトンネル・橋） ----
    // トンネルは中央バリアのガードレールだけここで描く（壁・天井は別の所）
    if (motorway || (!tunnel && e.bridge)) {
      const wall = tp.walls
      for (const side of [-1, 1]) {
        let pb = -1, pt = -1
        let pCapL = -1, pCapR = -1, pRailB = -1, pRailT = -1
        let pBarB = -1, pBarT = -1, lastBarS = -Infinity, lastBarPostS = -Infinity
        let pBarKind: 'metal' | 'clear' | 'mixed' | null = null
        // 中央分離帯（壁で仕切られていない上下線の間）のガードレール・上面、外側のパネル壁・フェンス
        let pGa0 = -1, pGa1 = -1, pGb0 = -1, pGb1 = -1, pMa = -1, pMb = -1, lastPostS = -Infinity
        // 中央バリアのガードレール下の低い縁石（支柱が路面の境目に浮かないように）
        let pBc0 = -1, pBc1 = -1, pBc2 = -1, pBc3 = -1
        let pPw0 = -1, pPw1 = -1, pFe0 = -1, pFe1 = -1, lastFenceS = -Infinity, lastOverPostS = -Infinity
        // 橋の高欄の横桟の前断面（桟ごとに下端・上端の頂点番号。-1 = 切れている）
        let pBridge: number[] = []
        for (let i = a; i <= b; i++) {
          const y = e.ys[i]
          const cI = cantI(i) // K2
          // 壁の位置（相手の路面に入る部分は作らない）
          const t = lay ? (side < 0 ? lay.wallL[i] : lay.wallR[i]) : (hw * scale[i] + WALL_GAP) * side
          if (tunnel || Number.isNaN(t)) {
            pb = pt = pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            pBridge = []
            pBarKind = null
            pMa = pMb = pPw0 = pPw1 = pFe0 = pFe1 = -1
            lastBarS = -Infinity
            // 中央の壁が消えている所（上下線が重なる区間）では、中央バリアの位置に
            // 中央分離帯のガードレールを描く（当たり判定の境界と見た目を合わせる。
            // 上下線のうち ID の小さい方だけが作る）
            const bar = lay ? (side < 0 ? lay.barrierL[i] : lay.barrierR[i]) : NaN
            const barPeer = lay ? (side < 0 ? lay.barrierPeerL[i] : lay.barrierPeerR[i]) : NaN
            const medHere = lay ? (side < 0 ? lay.medianL[i] : lay.medianR[i]) : NaN
            if (Number.isNaN(bar) || !(e.id < barPeer) || !Number.isNaN(medHere)) {
              pGa0 = pGa1 = pGb0 = pGb1 = -1
              pBc0 = pBc1 = pBc2 = pBc3 = -1
              continue
            }
            // バリア位置の低い縁石（上面と両側面。当たり判定の境界の真下）
            {
              const cw = 0.25
              const c0 = wall.vertex(e.xs[i] + rx[i] * (bar - cw), y + cI * (bar - cw) - 0.05, e.zs[i] + rz[i] * (bar - cw), -rx[i], 0, -rz[i], e.cum[i] / 4, 0)
              const c1 = wall.vertex(e.xs[i] + rx[i] * (bar - cw), y + cI * (bar - cw) + 0.18, e.zs[i] + rz[i] * (bar - cw), 0, 1, 0, e.cum[i] / 4, 0)
              const c2 = wall.vertex(e.xs[i] + rx[i] * (bar + cw), y + cI * (bar + cw) + 0.18, e.zs[i] + rz[i] * (bar + cw), 0, 1, 0, e.cum[i] / 4, 0.125)
              const c3 = wall.vertex(e.xs[i] + rx[i] * (bar + cw), y + cI * (bar + cw) - 0.05, e.zs[i] + rz[i] * (bar + cw), rx[i], 0, rz[i], e.cum[i] / 4, 0)
              if (pBc0 >= 0) {
                wall.quad(pBc0, c0, pBc1, c1)
                wall.quad(pBc1, c1, pBc2, c2)
                wall.quad(pBc3, pBc2, c3, c2)
              }
              pBc0 = c0; pBc1 = c1; pBc2 = c2; pBc3 = c3
            }
            const u = e.cum[i] / 4
            const mx = e.xs[i] + rx[i] * bar, mz = e.zs[i] + rz[i] * bar
            const g = tp.guard
            const gb = y + cI * bar + 0.5, gt = y + cI * bar + 0.85
            const ax = mx - rx[i] * 0.09, az = mz - rz[i] * 0.09
            const bx = mx + rx[i] * 0.09, bz = mz + rz[i] * 0.09
            const a0 = g.vertex(ax, gb, az, -rx[i], 0, -rz[i], u, 0)
            const a1 = g.vertex(ax, gt, az, -rx[i], 0, -rz[i], u, 1)
            const b0 = g.vertex(bx, gb, bz, rx[i], 0, rz[i], u, 0)
            const b1 = g.vertex(bx, gt, bz, rx[i], 0, rz[i], u, 1)
            if (pGa0 >= 0) {
              g.quad(pGa0, a0, pGa1, a1)
              g.quad(pGb0, b0, pGb1, b1)
            }
            pGa0 = a0; pGa1 = a1; pGb0 = b0; pGb1 = b1
            // 支柱（2m おき。中央分離帯のガードレールと同じ）
            if (i < e.pointCount - 1) {
              const segLen = e.cum[i + 1] - e.cum[i]
              const dx = (e.xs[i + 1] - e.xs[i]) / (segLen || 1), dz = (e.zs[i + 1] - e.zs[i]) / (segLen || 1)
              const gyaw = Math.atan2(-dz, dx)
              let ps = Math.max(Math.ceil(e.cum[i] / 2) * 2, lastPostS + 2)
              for (; ps < e.cum[i + 1] && i + 1 <= b; ps += 2) {
                const k = (ps - e.cum[i]) / (segLen || 1)
                const barK = bar + ((side < 0 ? lay!.barrierL[i + 1] : lay!.barrierR[i + 1]) - bar) * k
                if (Number.isNaN(barK)) break
                const rxk = rx[i] + (rx[i + 1] - rx[i]) * k, rzk = rz[i] + (rz[i + 1] - rz[i]) * k
                const px = e.xs[i] + dx * (ps - e.cum[i]) + rxk * barK
                const pz = e.zs[i] + dz * (ps - e.cum[i]) + rzk * barK
                const py = y + (e.ys[i + 1] - y) * k
                tp.guardPosts.add(px, py + (cI + (cantI(i + 1) - cI) * k) * barK + 0.33, pz, gyaw, 0.12, 0.66, 0.1) // K2
                lastPostS = ps
              }
            }
            continue
          }
          const x = e.xs[i] + rx[i] * t
          const z = e.zs[i] + rz[i] * t
          const gy = this.groundY(x, z)
          // この側が壁で仕切られていない中央分離帯か / 反対側が分離帯（＝この側はその区間の外壁）か
          const med = lay && !tunnel ? (side < 0 ? lay.medianL[i] : lay.medianR[i]) : NaN
          const isMed = !Number.isNaN(med)
          const outerOfMed = !isMed && !!lay && !tunnel && !Number.isNaN(side < 0 ? lay.medianR[i] : lay.medianL[i])
          const railSpec = railing && !isMed && !outerOfMed ? BRIDGE_RAILING_SPECS[railing] : null
          // K2: 壁の天端はバンクした路面から測る。高架の壁下端は床版裏（水平）に
          // 残し、床版の厚みが横方向に変わる形にする（桁・床版裏は構造側の担当）
          const yW = y + cI * t
          let top = yW + PARAPET
          if (isMed) top = yW + MEDIAN_CURB
          else if (railSpec) top = yW + railSpec.curbTop // 高欄の地覆（低い縁石）まで
          else if (y - gy < -2) top = Math.max(yW + PARAPET, gy + 0.8)
          const bottom = y - gy > 1.5 ? y - SLAB : yW - 0.3
          const u = e.cum[i] / 4
          const B = wall.vertex(x, bottom, z, rx[i] * side, 0, rz[i] * side, u, bottom / 4)
          const T = wall.vertex(x, top, z, rx[i] * side, 0, rz[i] * side, u, top / 4)
          if (pb >= 0) wall.quad(pb, B, pt, T)
          pb = B
          pt = T
          if (isMed) {
            // 分離帯: 壁は低い縁石だけ。笠木・レール・遮音壁は付けない
            pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            pPw0 = pPw1 = pFe0 = pFe1 = -1
            lastBarS = -Infinity
            // ガードレール・分離帯の上面は、上下線のうち ID の小さい方だけが作る（2重にしない）
            const peer = side < 0 ? lay!.medianPeerL[i] : lay!.medianPeerR[i]
            if (e.id < peer) {
              const u = e.cum[i] / 4
              const mx = e.xs[i] + rx[i] * med, mz = e.zs[i] + rz[i] * med
              // 分離帯の上面（自分の縁石から相手の縁石まで）
              const far = 2 * med - t
              const ma = wall.vertex(x, top, z, 0, 1, 0, u, 0)
              const mb = wall.vertex(e.xs[i] + rx[i] * far, y + cI * far + MEDIAN_CURB, e.zs[i] + rz[i] * far, 0, 1, 0, u, Math.abs(far - t) / 4) // K2
              if (pMa >= 0) wall.quad(pMa, ma, pMb, mb)
              pMa = ma
              pMb = mb
              // 白いガードレールのビーム（両面。中心から ±0.09m、路面から 0.5〜0.85m）
              const g = tp.guard
              const gb = y + cI * med + 0.5, gt = y + cI * med + 0.85
              const ax = mx - rx[i] * 0.09, az = mz - rz[i] * 0.09
              const bx = mx + rx[i] * 0.09, bz = mz + rz[i] * 0.09
              const a0 = g.vertex(ax, gb, az, -rx[i], 0, -rz[i], u, 0)
              const a1 = g.vertex(ax, gt, az, -rx[i], 0, -rz[i], u, 1)
              const b0 = g.vertex(bx, gb, bz, rx[i], 0, rz[i], u, 0)
              const b1 = g.vertex(bx, gt, bz, rx[i], 0, rz[i], u, 1)
              if (pGa0 >= 0) {
                g.quad(pGa0, a0, pGa1, a1)
                g.quad(pGb0, b0, pGb1, b1)
              }
              pGa0 = a0; pGa1 = a1; pGb0 = b0; pGb1 = b1
              // 支柱（2m おき。白い角柱を縁石の上に）
              if (i < e.pointCount - 1) {
                const segLen = e.cum[i + 1] - e.cum[i]
                const dx = (e.xs[i + 1] - e.xs[i]) / (segLen || 1), dz = (e.zs[i + 1] - e.zs[i]) / (segLen || 1)
                const gyaw = Math.atan2(-dz, dx)
                let ps = Math.max(Math.ceil(e.cum[i] / 2) * 2, lastPostS + 2)
                for (; ps < e.cum[i + 1] && i + 1 <= b; ps += 2) {
                  const k = (ps - e.cum[i]) / (segLen || 1)
                  const medK = med + ((side < 0 ? lay!.medianL[i + 1] : lay!.medianR[i + 1]) - med) * k
                  if (Number.isNaN(medK)) break
                  const rxk = rx[i] + (rx[i + 1] - rx[i]) * k, rzk = rz[i] + (rz[i + 1] - rz[i]) * k
                  const px = e.xs[i] + dx * (ps - e.cum[i]) + rxk * medK
                  const pz = e.zs[i] + dz * (ps - e.cum[i]) + rzk * medK
                  const py = y + (e.ys[i + 1] - y) * k
                  tp.guardPosts.add(px, py + (cI + (cantI(i + 1) - cI) * k) * medK + MEDIAN_CURB + 0.33, pz, gyaw, 0.12, 0.66, 0.1) // K2
                  lastPostS = ps
                }
              }
            } else {
              pGa0 = pGa1 = pGb0 = pGb1 = pMa = pMb = -1
              pBc0 = pBc1 = pBc2 = pBc3 = -1
            }
          } else {
            pGa0 = pGa1 = pGb0 = pGb1 = pMa = pMb = -1
            pBc0 = pBc1 = pBc2 = pBc3 = -1
          }
          if (railSpec && railing) {
            // 橋の高欄（P8）: 地覆の上に支柱と横桟。横桟は帯（両面）で、
            // 支柱は間隔の倍数位置に立てる（piece 境界で二重・欠落しない）
            pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            pPw0 = pPw1 = pFe0 = pFe1 = -1
            lastBarS = -Infinity
            const buf = tp.bridgeRails[railing]
            const cur: number[] = []
            for (const h of railSpec.railHeights) {
              const lo = buf.vertex(x, yW + h - railSpec.railThick / 2, z, -rx[i] * side, 0, -rz[i] * side, u, 0)
              const hi = buf.vertex(x, yW + h + railSpec.railThick / 2, z, -rx[i] * side, 0, -rz[i] * side, u, railSpec.railThick)
              cur.push(lo, hi)
            }
            if (pBridge.length === cur.length) {
              for (let k = 0; k + 1 < cur.length; k += 2) {
                buf.quad(pBridge[k], cur[k], pBridge[k + 1], cur[k + 1])
              }
            }
            pBridge = cur
            if (i < e.pointCount - 1 && i + 1 <= b) {
              const segLen = e.cum[i + 1] - e.cum[i]
              const dx = (e.xs[i + 1] - e.xs[i]) / (segLen || 1)
              const dz = (e.zs[i + 1] - e.zs[i]) / (segLen || 1)
              const topRail = railSpec.railHeights[0]
              for (const ps of bridgeRailingPosts(e.cum[i], e.cum[i + 1], railSpec.postStep)) {
                const k = (ps - e.cum[i]) / (segLen || 1)
                const tK = t + ((lay ? (side < 0 ? lay.wallL[i + 1] : lay.wallR[i + 1]) : t) - t) * k
                if (Number.isNaN(tK)) continue
                const rxk = rx[i] + (rx[i + 1] - rx[i]) * k
                const rzk = rz[i] + (rz[i + 1] - rz[i]) * k
                const px = e.xs[i] + dx * (ps - e.cum[i]) + rxk * tK
                const pz = e.zs[i] + dz * (ps - e.cum[i]) + rzk * tK
                const py = y + (e.ys[i + 1] - y) * k
                const postH = topRail - railSpec.curbTop + 0.04
                tp.bridgeRailPosts[railing].add(
                  px, py + (cI + (cantI(i + 1) - cI) * k) * tK + railSpec.curbTop + postH / 2, pz, // K2
                  Math.atan2(-dz, dx), railSpec.postSize, postH, railSpec.postSize,
                )
              }
            }
          } else if (!tunnel && !isMed) {
            pBridge = []
            // 壁の笠木（上面）と金属レール（実写の首都高らしい明るい縁取り）
            const rail = tp.rails
            const capY = top + 0.02
            const cl = rail.vertex(x - rx[i] * side * 0.2, capY, z - rz[i] * side * 0.2, 0, 1, 0, u, 0)
            const cr = rail.vertex(x + rx[i] * side * 0.2, capY, z + rz[i] * side * 0.2, 0, 1, 0, u, 0.4)
            if (pCapL >= 0) rail.quad(pCapL, cl, pCapR, cr)
            pCapL = cl
            pCapR = cr
            const rx2 = x + rx[i] * side * 0.06
            const rz2 = z + rz[i] * side * 0.06
            if (outerOfMed) {
              // 分離帯のある区間の外壁: 壁の上に縦リブの金属パネル、その上に金網フェンス（実写の首都高）
              pRailB = pRailT = pBarB = pBarT = -1
              lastBarS = -Infinity
              const pw0 = tp.panelWall.vertex(rx2, top + 0.02, rz2, -rx[i] * side, 0, -rz[i] * side, u, 1)
              const pw1 = tp.panelWall.vertex(rx2, top + OUTER_PANEL_TOP, rz2, -rx[i] * side, 0, -rz[i] * side, u, 0)
              if (pPw0 >= 0) tp.panelWall.quad(pPw0, pw0, pPw1, pw1)
              const uf = e.cum[i] / 3
              const fe0 = tp.fence.vertex(rx2, top + OUTER_PANEL_TOP, rz2, -rx[i] * side, 0, -rz[i] * side, uf, 1)
              const fe1 = tp.fence.vertex(rx2, top + OUTER_FENCE_TOP, rz2, -rx[i] * side, 0, -rz[i] * side, uf, 0)
              if (pFe0 >= 0) tp.fence.quad(pFe0, fe0, pFe1, fe1)
              pFe0 = fe0
              pPw0 = pw0
              pPw1 = pw1
              pFe1 = fe1
              // フェンスの支柱（3m おき）
              if (e.cum[i] - lastFenceS >= 3) {
                tp.fencePosts.add(rx2, top + OUTER_FENCE_TOP / 2, rz2, 0, 0.07, OUTER_FENCE_TOP, 0.07)
                lastFenceS = e.cum[i]
              }
              continue
            }
            if (overpass && !isMedianSide(J, e, side)) {
              // 一般道オーバーパス: コンクリート壁の上に灰色の金属パネルの防音壁が
              // 連続する（実写リファレンス。金属レールは付けない）。上下線が分かれた
              // 橋の中央分離帯の側は従来のコンクリート壁のままにする
              pRailB = pRailT = pBarB = pBarT = -1
              pFe0 = pFe1 = -1
              lastBarS = -Infinity
              const barTop = yW + OVERPASS_BARRIER_TOP // K2
              if (barTop > top + 0.1) {
                const pw0 = tp.panelWall.vertex(rx2, top + 0.02, rz2, -rx[i] * side, 0, -rz[i] * side, u, 1)
                const pw1 = tp.panelWall.vertex(rx2, barTop, rz2, -rx[i] * side, 0, -rz[i] * side, u, 0)
                if (pPw0 >= 0) tp.panelWall.quad(pPw0, pw0, pPw1, pw1)
                pPw0 = pw0
                pPw1 = pw1
                // 防音壁の支柱（4m おき。パネルの継ぎ目）
                if (e.cum[i] - lastOverPostS >= OVERPASS_BARRIER_POST_STEP) {
                  tp.fencePosts.add(rx2, (top + barTop) / 2, rz2, 0, 0.09, barTop - top, 0.09)
                  lastOverPostS = e.cum[i]
                }
              } else {
                pPw0 = pPw1 = -1
              }
              continue
            }
            pPw0 = pPw1 = pFe0 = pFe1 = -1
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
              // K3 ヒーローJCT内（高画質以上）は登録した区間長・被覆率・素材で
              // 決定的に区切る。半径外・中画質以下は従来抽選のまま
              const heroBar = heroJctBarrierSection(heroAt(x, z), e.id, side, e.cum[i])
              if (heroBar ? heroBar.present : hash01(e.id, side, block) < rate) {
                // 高架の一部は透明板（景色を残す）、掘割・地上は金属パネル
                const kind = heroBar ? heroBar.kind
                  : barrierKind(roadHash01(e.id, side + 9, block), elevated, cut) === 'clear'
                    ? 'clear' : barrierVariant(e.id, side, block) === 1 ? 'metal' : 'mixed'
                if (kind !== pBarKind) {
                  // 透明/金属の切替で前区間の末端（最大7m手前）から切替点まで
                  // すき間が空かないよう、旧素材の帯を切替点まで伸ばして閉じる
                  if (pBarB >= 0 && pBarKind !== null) {
                    const old = pBarKind === 'clear' ? tp.barrierClear : pBarKind === 'metal' ? tp.barrierMetal : tp.barrier
                    const ob = old.vertex(x, top + 0.4, z, -rx[i] * side, 0, -rz[i] * side, u, 0)
                    const ot = old.vertex(x, top + 2.25, z, -rx[i] * side, 0, -rz[i] * side, u, 1)
                    old.quad(pBarB, ob, pBarT, ot)
                  }
                  pBarB = pBarT = -1; lastBarS = -Infinity; pBarKind = kind
                }
                if (e.cum[i] - lastBarS >= 7 || pBarB < 0) {
                  const bar = kind === 'clear' ? tp.barrierClear : kind === 'metal' ? tp.barrierMetal : tp.barrier
                  const bb = bar.vertex(x, top + 0.4, z, -rx[i] * side, 0, -rz[i] * side, u, 0)
                  const bt = bar.vertex(x, top + 2.25, z, -rx[i] * side, 0, -rz[i] * side, u, 1)
                  if (pBarB >= 0) bar.quad(pBarB, bb, pBarT, bt)
                  pBarB = bb
                  pBarT = bt
                  lastBarS = e.cum[i]
                }
                // 支柱（4mおき。パネルの継ぎ目に立体の柱を置く）
                if (e.cum[i] - lastBarPostS >= EQUIPMENT_STEP.barrierPost) {
                  tp.barrierPosts.add(x, top + 1.32, z, Math.atan2(-rz[i], rx[i]), 0.14, 1.95, 0.14)
                  lastBarPostS = e.cum[i]
                }
              } else {
                pBarB = pBarT = -1
                pBarKind = null
                lastBarS = -Infinity
              }
            }
          }
        }
      }
      // ---- 壁・中央分離帯ガードレールの終端キャップ ----
      // 分岐・合流で壁が途切れる所、中央分離帯の区間が始まる/終わる所では、
      // 壁は厚みのない面・ビームは2枚の面で終わるため、端が開いて中空に
      // 見えた。終端に厚みぶんの面を張って閉じる。キャップは終端の距離が
      // 入る piece だけが作る（piece境界で二重にしない。goreMedian.ts）
      if (lay && !tunnel) {
        const nPts = e.pointCount
        for (const side of [-1, 1]) {
          const wallArr = side < 0 ? lay.wallL : lay.wallR
          const medArr = side < 0 ? lay.medianL : lay.medianR
          const medPeer = side < 0 ? lay.medianPeerL : lay.medianPeerR
          const barArr = side < 0 ? lay.barrierL : lay.barrierR
          const barPeer = side < 0 ? lay.barrierPeerL : lay.barrierPeerR
          const beamLat = (i: number): number => {
            if (!Number.isNaN(medArr[i]) && e.id < medPeer[i]) return medArr[i]
            if (Number.isNaN(wallArr[i]) && !Number.isNaN(barArr[i]) && e.id < barPeer[i] && Number.isNaN(medArr[i])) return barArr[i]
            return NaN
          }
          for (let i = a; i <= b; i++) {
            if (!endCapOwnedByPiece(e.cum[i], e.cum[a], e.cum[b], i === nPts - 1)) continue
            const j0 = Math.max(0, i - 1), j1 = Math.min(nPts - 1, i + 1)
            let tx = e.xs[j1] - e.xs[j0], tz = e.zs[j1] - e.zs[j0]
            const tl = Math.hypot(tx, tz) || 1
            tx /= tl; tz /= tl
            const cap = (
              g: GeoBuffer, lat: number, halfThick: number, yBot: number, yTop: number, dir: number,
            ) => {
              const nx = tx * dir, nz = tz * dir
              const p = (l: number, yy: number) => g.vertex(
                e.xs[i] + rx[i] * l, yy, e.zs[i] + rz[i] * l, nx, 0, nz, e.cum[i] / 4, yy / 4,
              )
              const v0 = p(lat - halfThick, yBot), v1 = p(lat + halfThick, yBot)
              const v2 = p(lat - halfThick, yTop), v3 = p(lat + halfThick, yTop)
              g.quad(v0, v1, v2, v3)
            }
            // 壁の終端（中央分離帯の低い縁石も含む）
            if (!Number.isNaN(wallArr[i])) {
              const top = e.ys[i] + cantI(i) * wallArr[i] + (!Number.isNaN(medArr[i])
                ? MEDIAN_CURB
                : railing ? BRIDGE_RAILING_SPECS[railing].curbTop : PARAPET)
              const bot = e.ys[i] + cantI(i) * wallArr[i] - 0.3
              if (i === 0 || Number.isNaN(wallArr[i - 1])) cap(wall, wallArr[i], 0.2, bot, top, -1)
              if (i === nPts - 1 || Number.isNaN(wallArr[i + 1])) cap(wall, wallArr[i], 0.2, bot, top, 1)
            }
            // ガードレール・ビームの終端（開いた分離帯／中央バリア）
            const bl = beamLat(i)
            if (!Number.isNaN(bl)) {
              if (i === 0 || Number.isNaN(beamLat(i - 1))) cap(tp.guard, bl, 0.09, e.ys[i] + cantI(i) * bl + 0.5, e.ys[i] + cantI(i) * bl + 0.85, -1)
              if (i === nPts - 1 || Number.isNaN(beamLat(i + 1))) cap(tp.guard, bl, 0.09, e.ys[i] + cantI(i) * bl + 0.5, e.ys[i] + cantI(i) * bl + 0.85, 1)
            }
          }
        }
      }
      // 高架の床版の裏
      if (elevated) {
        let pL = -1, pR = -1
        for (let i = a; i <= b; i++) {
          const w = (lay ? lay.halfWidth[i] : hw) * scale[i] + WALL_GAP
          const l = lay ? Math.max(-w, lay.clipL[i] - WALL_GAP) : -w
          const r = lay ? Math.min(w, lay.clipR[i] + WALL_GAP) : w
          const y = e.ys[i] - SLAB
          const L = wall.vertex(e.xs[i] + rx[i] * l, y, e.zs[i] + rz[i] * l, 0, -1, 0, 0, e.cum[i] / 4)
          const R = wall.vertex(e.xs[i] + rx[i] * r, y, e.zs[i] + rz[i] * r, 0, -1, 0, (r - l) / 4, e.cum[i] / 4)
          if (pL >= 0) wall.quad(pL, L, pR, R)
          pL = L
          pR = R
        }
      }
      // ---- 高架下面の桁・排水・点検歩廊（下から見たリアリティ） ----
      // K1（2026-12-26）: 桁高は支間連動（長い支間ほど深く上下限つき、
      // エッジ端では従来値へ寄せて段差を作らない）。形式は鋼I桁
      // （ウェブ＋下フランジ＋横桁）とコンクリート箱桁（傾斜ウェブ＋
      // 下フランジ＋横リブ＋支点上ハンチ）をエッジごとに決定的に選ぶ。
      // ハンチ・横リブ・縦リブは中画質以上（!lite）だけの詳細分で、
      // 横リブは detail LOD（近距離のみ）。低画質・遠方は桁の輪郭だけ残る。
      // 排水トレイは両端の外側、点検歩廊は片側だけ。すべて統合/インスタンス化
      if (elevated && (motorway || e.bridge)) {
        const detail = !this.lite
        // 逆向きエッジと形式・支間をそろえる（上下線で桁の種類が食い違わない）
        const canonId = e.reverseId >= 0 ? Math.min(e.id, e.reverseId)
          : e.reverseOf >= 0 ? Math.min(e.id, e.reverseOf) : e.id
        // K3 ヒーローJCT: 桁形式は piece 中心の上書きで決め（半径の縁では
        // piece 境界で形式が切り替わる。実物の橋の形式変更点と同じ扱い）、
        // 桁高は地点ごとの効きで連続的に深くする（K1 の上限で頭打ち）
        const kind = heroJctGirderKind(
          heroAt(e.xs[mid], e.zs[mid]), e.width, girderKindForEdge(canonId, motorway, e.width))
        const s0 = e.cum[0], s1 = e.cum[e.pointCount - 1]
        const depthAt = (s: number, x: number, z: number) => heroJctGirderDepth(
          heroAt(x, z), girderDepthAt(canonId, s, s0, s1, motorway, kind, detail), motorway, kind)
        // 桁の帯を張る標本点。詳細時は9m以下に分けてハンチの膨らみを拾う
        // （頂点は桁帯だけ増え、路面・壁の頂点数は変えない）
        interface GirderSample { x: number; y: number; z: number; rx: number; rz: number; scale: number; s: number; depth: number }
        const samples: GirderSample[] = []
        for (let i = a; i <= b; i++) {
          if (i > a && detail) {
            const segLen = e.cum[i] - e.cum[i - 1]
            const div = Math.floor(segLen / 9)
            for (let k = 1; k <= div; k++) {
              const t = k / (div + 1)
              const lerp = (u: number, v: number) => u + (v - u) * t
              samples.push({
                x: lerp(e.xs[i - 1], e.xs[i]), y: lerp(e.ys[i - 1], e.ys[i]),
                z: lerp(e.zs[i - 1], e.zs[i]), rx: lerp(rx[i - 1], rx[i]),
                rz: lerp(rz[i - 1], rz[i]), scale: lerp(scale[i - 1], scale[i]),
                s: lerp(e.cum[i - 1], e.cum[i]), depth: 0,
              })
            }
          }
          samples.push({ x: e.xs[i], y: e.ys[i], z: e.zs[i], rx: rx[i], rz: rz[i], scale: scale[i], s: e.cum[i], depth: 0 })
        }
        for (const sm of samples) sm.depth = depthAt(sm.s, sm.x, sm.z)
        if (kind === 'steel') {
          for (const off of girderOffsets(e.width)) {
            let pWebT = -1, pWebB = -1, pFlL = -1, pFlR = -1
            for (const sm of samples) {
              const lat = off * sm.scale
              const cx = sm.x + sm.rx * lat, cz = sm.z + sm.rz * lat
              const yTop = sm.y - SLAB + 0.02
              const yBot = yTop - sm.depth
              const u = sm.s / 4
              const webT = tp.girders.vertex(cx, yTop, cz, sm.rx, 0, sm.rz, u, 1)
              const webB = tp.girders.vertex(cx, yBot, cz, sm.rx, 0, sm.rz, u, 0)
              const flL = tp.girders.vertex(cx - sm.rx * 0.22, yBot, cz - sm.rz * 0.22, 0, -1, 0, u, 0)
              const flR = tp.girders.vertex(cx + sm.rx * 0.22, yBot, cz + sm.rz * 0.22, 0, -1, 0, u, 0.11)
              if (pWebT >= 0) {
                tp.girders.quad(pWebT, webT, pWebB, webB)
                tp.girders.quad(pFlL, flL, pFlR, flR)
              }
              pWebT = webT; pWebB = webB; pFlL = flL; pFlR = flR
            }
          }
          // 横桁（対傾構）: 下の道路に当たる高さでは付けない
          const smpG = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
          for (const sPos of positionsInRange(e.cum[a], e.cum[b], CROSS_GIRDER_STEP)) {
            this.net.sample(e, sPos, 0, smpG)
            const gy = this.groundY(smpG.x, smpG.z)
            if (smpG.y - gy < 4.2) continue
            const yawG = Math.atan2(-smpG.dz, smpG.dx)
            const depth = depthAt(sPos, smpG.x, smpG.z)
            tp.crossGirders.add(
              smpG.x, smpG.y - SLAB - depth / 2, smpG.z, yawG,
              0.28, depth, Math.max(2, e.width - 1.2),
            )
          }
        } else {
          // コンクリート箱桁: 傾斜ウェブ2枚＋下フランジ（床版裏の平板は
          // 張り出し翼として残る）。詳細時は下フランジ下に縦リブ2本と
          // 横リブ（6m間隔、detail LOD）を足す
          const sec = boxGirderSection(e.width)
          const buf = tp.boxGirders
          // 帯の頂点列: [左ウェブ上, 左ウェブ下, 右ウェブ下, 右ウェブ上, 縦リブ…]
          let prev: number[] = []
          for (const sm of samples) {
            const depth = sm.depth
            const yTop = sm.y - SLAB + 0.02
            const yBot = yTop - depth
            const u = sm.s / 4
            const topLat = sec.topHalf * sm.scale
            const botLat = sec.bottomHalf * sm.scale
            // 傾斜ウェブの法線（横成分と下成分）
            const slope = Math.hypot(topLat - botLat, depth) || 1
            const nLat = depth / slope, nY = -(topLat - botLat) / slope
            const at = (lat: number, y: number, nx: number, ny: number, nz: number, v: number) =>
              buf.vertex(sm.x + sm.rx * lat, y, sm.z + sm.rz * lat, nx, ny, nz, u, v)
            const cur = [
              at(-topLat, yTop, -sm.rx * nLat, nY, -sm.rz * nLat, 0),
              at(-botLat, yBot, -sm.rx * nLat, nY, -sm.rz * nLat, 0.3),
              at(botLat, yBot, sm.rx * nLat, nY, sm.rz * nLat, 0.3),
              at(topLat, yTop, sm.rx * nLat, nY, sm.rz * nLat, 0),
              // 下フランジ下面（法線は真下。ウェブ下端と頂点を分ける）
              at(-botLat, yBot, 0, -1, 0, -botLat / 4),
              at(botLat, yBot, 0, -1, 0, botLat / 4),
            ]
            if (detail) {
              for (const side of [-1, 1]) {
                const lat = side * botLat * 0.55
                cur.push(
                  at(lat, yBot + 0.02, sm.rx * side, 0, sm.rz * side, 0.1),
                  at(lat, yBot - 0.16, sm.rx * side, 0, sm.rz * side, 0),
                )
              }
            }
            if (prev.length === cur.length) {
              buf.quad(prev[0], cur[0], prev[1], cur[1]) // 左ウェブ
              buf.quad(prev[3], cur[3], prev[2], cur[2]) // 右ウェブ
              buf.quad(prev[4], cur[4], prev[5], cur[5]) // 下フランジ
              for (let k = 6; k + 1 < cur.length; k += 2) {
                buf.quad(prev[k], cur[k], prev[k + 1], cur[k + 1]) // 縦リブ
              }
            }
            prev = cur
          }
          if (detail) {
            const smpR = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
            for (const sPos of boxRibPositions(e.cum[a], e.cum[b])) {
              this.net.sample(e, sPos, 0, smpR)
              const gy = this.groundY(smpR.x, smpR.z)
              if (smpR.y - gy < 4.2) continue // 下の道路に当たる高さでは付けない
              const yawR = Math.atan2(-smpR.dz, smpR.dx)
              tp.boxRibs.add(
                smpR.x, smpR.y - SLAB - depthAt(sPos, smpR.x, smpR.z) - 0.08, smpR.z, yawR,
                0.24, 0.34, sec.bottomHalf * 2,
              )
            }
          }
        }
        // 排水トレイ（両端）と点検歩廊（左側のみ）
        for (const side of [-1, 1]) {
          let pA = -1, pB = -1, pC = -1
          for (let i = a; i <= b; i++) {
            const lat = side * (hw * scale[i] - 0.35)
            const cx = e.xs[i] + rx[i] * lat, cz = e.zs[i] + rz[i] * lat
            const y = e.ys[i] - SLAB - 0.18
            const u = e.cum[i] / 4
            const vA = tp.drain.vertex(cx - rx[i] * side * 0.16, y, cz - rz[i] * side * 0.16, 0, -1, 0, u, 0)
            const vB = tp.drain.vertex(cx + rx[i] * side * 0.16, y, cz + rz[i] * side * 0.16, 0, -1, 0, u, 0.08)
            const vC = tp.drain.vertex(cx + rx[i] * side * 0.16, y + 0.22, cz + rz[i] * side * 0.16, rx[i] * side, 0, rz[i] * side, u, 0.14)
            if (pA >= 0) {
              tp.drain.quad(pA, vA, pB, vB)
              tp.drain.quad(pB, vB, pC, vC)
            }
            pA = vA; pB = vB; pC = vC
          }
        }
        {
          let pIn = -1, pOut = -1, pRailB = -1, pRailT = -1
          for (let i = a; i <= b; i++) {
            const latIn = -(hw * scale[i] - 1.15), latOut = -(hw * scale[i] - 0.35)
            const y = e.ys[i] - SLAB - depthAt(e.cum[i], e.xs[i], e.zs[i]) - 0.05
            const u = e.cum[i] / 2
            const vIn = tp.walkwayUnder.vertex(e.xs[i] + rx[i] * latIn, y, e.zs[i] + rz[i] * latIn, 0, 1, 0, u, 0)
            const vOut = tp.walkwayUnder.vertex(e.xs[i] + rx[i] * latOut, y, e.zs[i] + rz[i] * latOut, 0, 1, 0, u, 0.4)
            const ox = e.xs[i] + rx[i] * latOut, oz = e.zs[i] + rz[i] * latOut
            const rB = tp.walkwayUnder.vertex(ox, y + 0.45, oz, -rx[i], 0, -rz[i], u, 0)
            const rT = tp.walkwayUnder.vertex(ox, y + 0.52, oz, -rx[i], 0, -rz[i], u, 0.04)
            if (pIn >= 0) {
              tp.walkwayUnder.quad(pIn, vIn, pOut, vOut)
              tp.walkwayUnder.quad(pRailB, rB, pRailT, rT)
            }
            pIn = vIn; pOut = vOut; pRailB = rB; pRailT = rT
          }
        }
      }
      // 一般道オーバーパスの中央分離帯: 高さ10cm程度の低いコンクリート
      // （実写リファレンス。オレンジの中央線の上に置く。当たり判定は付けない）
      if (overMedian) {
        let pTl = -1, pTr = -1, pBl = -1, pBr = -1
        // 分離帯の両脇のオレンジ線（路面の絵の中央線は分離帯の下に隠れる）
        const line = tp.overpassLine
        let pLl0 = -1, pLl1 = -1, pLr0 = -1, pLr1 = -1
        for (let i = a; i <= b; i++) {
          const y = e.ys[i] + yOff
          const u = e.cum[i] / 4
          const at = (lat: number, yy: number, nx: number, ny: number, nz: number, vv: number) =>
            wall.vertex(e.xs[i] + rx[i] * lat, yy, e.zs[i] + rz[i] * lat, nx, ny, nz, u, vv)
          const tl = at(-OVERPASS_MEDIAN_HALF, cy(i, -OVERPASS_MEDIAN_HALF, y + OVERPASS_MEDIAN_H), 0, 1, 0, 0)
          const tr = at(OVERPASS_MEDIAN_HALF, cy(i, OVERPASS_MEDIAN_HALF, y + OVERPASS_MEDIAN_H), 0, 1, 0, OVERPASS_MEDIAN_HALF * 2 / 4)
          const bl = at(-OVERPASS_MEDIAN_HALF, cy(i, -OVERPASS_MEDIAN_HALF, y - 0.02), -rx[i], 0, -rz[i], 0)
          const br = at(OVERPASS_MEDIAN_HALF, cy(i, OVERPASS_MEDIAN_HALF, y - 0.02), rx[i], 0, rz[i], 0)
          if (pTl >= 0) {
            wall.quad(pTl, tl, pTr, tr)
            wall.quad(pBl, bl, pTl, tl)
            wall.quad(pBr, br, pTr, tr)
          }
          pTl = tl; pTr = tr; pBl = bl; pBr = br
          const lat = (lat: number) => line.vertex(
            e.xs[i] + rx[i] * lat, cy(i, lat, y + 0.005), e.zs[i] + rz[i] * lat, 0, 1, 0, 0, u)
          const ll0 = lat(-OVERPASS_LINE_LAT - OVERPASS_LINE_W / 2)
          const ll1 = lat(-OVERPASS_LINE_LAT + OVERPASS_LINE_W / 2)
          const lr0 = lat(OVERPASS_LINE_LAT - OVERPASS_LINE_W / 2)
          const lr1 = lat(OVERPASS_LINE_LAT + OVERPASS_LINE_W / 2)
          if (pLl0 >= 0) {
            line.quad(pLl0, ll0, pLl1, ll1)
            line.quad(pLr0, lr0, pLr1, lr1)
          }
          pLl0 = ll0; pLl1 = ll1; pLr0 = lr0; pLr1 = lr1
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

    // 橋脚1本分。extra は K3 ヒーローJCTで間隔を詰めるための追加分で、
    // 位置は登録間隔の倍数（s 基準）なので piece 境界で欠け・二重にならない
    const addPier = (s: number, extra: boolean): void => {
      const i = Math.min(e.segmentAt(s), e.pointCount - 2)
      const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      const x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
      const z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
      // K3 ヒーローJCT: 追加橋脚（extra）は登録間隔の倍数位置で、効きが
      // 十分な所だけ置く（間隔の詰めは中心寄りだけ＝増分に上限がある）
      const hero = heroAt(x, z)
      if (extra && (!hero || hero.pierStep >= pillarStep
        || Math.round(s) % hero.pierStep !== 0)) return
      const pierScale = hero?.pierScale ?? 1
      const gy = this.groundY(x, z)
      if (y - gy < 4) return
      // 吊り橋の中央部のような高さ 40m を超える所（レインボーブリッジの海の上）には橋脚を立てない
      if (y - gy > 40) return
      // 下の道路にぶつかる橋脚は描かない。橋脚（排水管込み）の footprint 全体と、
      // 他の道路の路面の帯が重なるかで見る（上下2層の橋の下の道路、高架の下の一般道など。
      // 自分の道路は除く）。下の路面は地面より少し下にあることが多い（標高をならして決めるため）ので、
      // 地面から1.5m下までを対象にする（それより下の路面は地形に埋まって見えない）。
      // 上は自分の床版の少し下まで（隣の少し低い路面の床版を貫く場合も含む）
      const across = Math.min(e.width * 0.45, 3.5)
      const fx = (e.xs[i + 1] - e.xs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const fz = (e.zs[i + 1] - e.zs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      // footprint は実際の太さ（K3 の pierScale 込み）で判定する
      if (this.layout.occupancy.overlaps(x, z, fx, fz, 1.32 * pierScale, rx[i], rz[i], (across / 2) * pierScale, gy - 1.5, y - 0.3, e.id)) return
      const h = y - SLAB - gy
      // 橋脚の形式（壁式・2柱式・円柱・T形）。footprint は従来の判定範囲内に収める
      // K1: 汚れ・明暗は橋脚ごと・面単位（柱上部/下部・頭部・フーチング・
      // 前後面）に決定的にばらつかせる。中画質以上では柱を上下2段に分けて
      // 下部の跳ね返り汚れを出し、低画質では1段のまま（far simplified）
      const pierIndex = Math.round(s / (hero?.pierStep ?? pillarStep))
      const tint = pierTintPlan(e.id, pierIndex)
      // K3: 形式は登録候補からエッジごとに決定的に選ぶ（半径外は従来どおり）
      const kind = heroJctPierKind(
        hero, e.id, e.width, pierKind(h, e.width, roadHash01(e.id, 501, pierIndex)))
      const detail = !this.lite
      const addShaft = (
        list: InstanceList, cx: number, cz: number, sx: number, sz: number,
      ) => {
        if (!detail || h < 3) {
          list.addRgb(cx, gy + h / 2, cz, yaw(i), sx, h, sz, ...tint.shaft)
          return
        }
        const lowerH = Math.min(2.2, h * 0.35)
        list.addRgb(cx, gy + lowerH / 2, cz, yaw(i), sx, lowerH, sz, ...tint.lower)
        list.addRgb(cx, gy + lowerH + (h - lowerH) / 2, cz, yaw(i), sx, h - lowerH, sz, ...tint.shaft)
      }
      if (kind === 'twin') {
        for (const off of twinPierOffsets(across)) {
          addShaft(tp.roundPiers, x + rx[i] * off, z + rz[i] * off, 1.5 * pierScale, 1.5 * pierScale)
        }
      } else if (kind === 'round') {
        addShaft(tp.roundPiers, x, z, 2.0 * pierScale, 2.0 * pierScale)
      } else if (kind === 't') {
        addShaft(tp.pillars, x, z, 1.9 * pierScale, Math.min(across, 2.4 * pierScale))
      } else {
        addShaft(tp.pillars, x, z, 2.2 * pierScale, across)
      }
      // 雨垂れ面（K1・detail）: 箱断面の橋脚の前後面に、頭部下から垂れる
      // 汚れ板を貼る。前後で明暗を別に引く。円柱・2柱式には付けない
      if (detail && h > 3) {
        const streak = pierStreakPlan(kind, across, h)
        if (streak.count > 0) {
          const off = (pierShaftThickness(kind) * pierScale) / 2 + 0.03
          const cy = y - SLAB - 1.1 - streak.height / 2 + 0.1
          tp.pierFaces.addRgb(x + fx * off, cy, z + fz * off, yaw(i), 0.06, streak.height, streak.width, ...tint.faceFront)
          tp.pierFaces.addRgb(x - fx * off, cy, z - fz * off, yaw(i), 0.06, streak.height, streak.width, ...tint.faceBack)
        }
      }
      // フーチング（基礎の張り出し）と支承（桁と橋脚の間の沓）
      tp.footings.addRgb(x, gy + 0.3, z, yaw(i), 3.0 * pierScale, 0.6, across + 0.7, ...tint.footing)
      {
        // 支承の位置は桁形式に合わせる（箱桁は下フランジの2点、鋼桁は主桁位置）
        const canonId = e.reverseId >= 0 ? Math.min(e.id, e.reverseId)
          : e.reverseOf >= 0 ? Math.min(e.id, e.reverseOf) : e.id
        const gKind = heroJctGirderKind(hero, e.width, girderKindForEdge(canonId, motorway, e.width))
        const offs = gKind === 'box'
          ? [-boxGirderSection(e.width).bottomHalf * 0.6, boxGirderSection(e.width).bottomHalf * 0.6]
          : girderOffsets(e.width).filter((_, k) => k % 2 === 0)
        for (const off of offs) {
          tp.bearings.add(
            x + rx[i] * off * scale[i], y - SLAB - 0.12, z + rz[i] * off * scale[i],
            yaw(i), 0.62, 0.24, 0.62,
          )
        }
      }
      // 伸縮継手（支点位置の路面に指板の帯。壁にも縦の目地を入れる）
      {
        const jw = Math.min(e.width, hw * 2)
        const jx0 = x - rx[i] * (jw / 2), jz0 = z - rz[i] * (jw / 2)
        const jx1 = x + rx[i] * (jw / 2), jz1 = z + rz[i] * (jw / 2)
        const jy = y + yOff + 0.012
        const jyL = jy - bank.cantAt(e, s) * (jw / 2), jyR = jy + bank.cantAt(e, s) * (jw / 2) // K2
        const a0 = tp.joints.vertex(jx0 - fx * 0.22, jyL, jz0 - fz * 0.22, 0, 1, 0, 0, 0)
        const a1 = tp.joints.vertex(jx0 + fx * 0.22, jyL, jz0 + fz * 0.22, 0, 1, 0, 0, 1)
        const b0 = tp.joints.vertex(jx1 - fx * 0.22, jyR, jz1 - fz * 0.22, 0, 1, 0, jw / 0.9, 0)
        const b1 = tp.joints.vertex(jx1 + fx * 0.22, jyR, jz1 + fz * 0.22, 0, 1, 0, jw / 0.9, 1)
        tp.joints.quad(a0, b0, a1, b1)
      }
      // 頭部（梁）: K1 で張り出し形（上端が長く下端が絞れた台形＋天端
      // リップ）にした。長さは従来どおり across+2.4（リップ分だけ判定を
      // 0.15m広げる）。下の道路の上に出て車に当たりそうな高さ（梁の
      // 下端から4.5m以内に路面がある）所では付けない。十分に高ければ付ける
      // K3: 頭部も太さに合わせて少し長くする（下の道路との判定は lipLength で行う）
      const cap = pierCapPlan(across * pierScale, pierShaftAcross(kind, across))
      const beamHalf = cap.lipLength / 2
      const beamBlocked = this.layout.occupancy.overlaps(
        x, z, fx, fz, 1.3, rx[i], rz[i], beamHalf, y - SLAB - cap.height - 4.5, y - SLAB, e.id)
      if (!beamBlocked && h > 2.2) {
        tp.beams.addRgb(
          x, y - SLAB - cap.height / 2, z, yaw(i),
          cap.thickness * pierScale, cap.height, cap.length, ...tint.cap,
        )
        if (detail) {
          // 天端リップ（張り出し板）。同じインスタンス列・同じ描画命令
          tp.beams.addRgb(
            x, y - SLAB - cap.lipHeight / 2 + 0.02, z, yaw(i),
            cap.lipThickness * pierScale, cap.lipHeight, cap.lipLength, ...tint.cap,
          )
        }
      }
      // 排水管（橋脚の脇を床版から地面まで下りる縦樋）
      const pipeOff = across / 2 - 0.32
      tp.pipes.add(
        x + fx * 1.18 * pierScale + rx[i] * pipeOff, gy + h / 2, z + fz * 1.18 * pierScale + rz[i] * pipeOff,
        yaw(i), 0.22, h, 0.22,
      )
    }
    for (let s = Math.ceil(startS / pillarStep) * pillarStep; (motorway || e.bridge) && !tunnel && s < endS; s += pillarStep) {
      addPier(s, false)
    }
    // K3: 高画質以上・登録半径にかかる piece だけ追加候補を試す。候補は
    // 位置そのものが入る piece が担当する（36m格子の橋脚にぶら下げると
    // piece 境界を跨いだ追加分が欠けるため）。実際に置くかは addPier 内の
    // 効き・間隔判定（登録間隔の倍数位置だけが残る）
    if ((motorway || e.bridge) && !tunnel && heroNear && this.heroJctQuality === 'high') {
      for (let s = Math.ceil(startS / 6) * 6; s < endS; s += 6) {
        if (s % pillarStep !== 0) addPier(s, true)
      }
    }

    // ---- マンホール・排水溝の蓋・視線誘導標（細部。近いタイルだけ描く） ----
    if (!tunnel && walk > 0) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 55) * 55; s < endS; s += 55) {
        if (hash01(e.id, 71, Math.round(s / 55)) > 0.72) continue
        const lat = (hash01(e.id, 72, Math.round(s / 55)) - 0.5) * Math.max(e.width - 2.4, 0.5)
        this.net.sample(e, s, lat, smp)
        tp.manholes.add(smp.x, smp.y + bank.cantAt(e, s) * lat + 0.045, smp.z, 0, 1, 1, 1) // K2
      }
      // 排水溝の蓋は路面テクスチャのグレーチング（5m おき、2.2m 位置）に重ねる
      if (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary') {
        for (let s = Math.ceil((startS - 2.45) / 20) * 20 + 2.45; s < endS; s += 20) {
          for (const side of [-1, 1]) {
            this.net.sample(e, s, side * (hw - 0.25), smp)
            tp.grates.add(smp.x, smp.y + bank.cantAt(e, s) * side * (hw - 0.25) + 0.04, smp.z, Math.atan2(-smp.dz, smp.dx), 0.52, 1, 0.42) // K2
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
        const wallNext = side > 0 ? lay.wallR[i + 1] : lay.wallL[i + 1]
        // 区間の両端に壁がある所だけ（分岐・合流の壁終端の先に浮かせない）
        if (Number.isNaN(wall) || Number.isNaN(wallNext) || Math.abs(wallNext - wall) > 1) continue
        // 中央分離帯の側は低い縁石なので、壁の上の視線誘導標は付けない
        if (!Number.isNaN(side > 0 ? lay.medianR[i] : lay.medianL[i])) continue
        this.net.sample(e, s, wall - side * 0.14, smp)
        const orange = reflectorColorForSide(side) === 'orange' // 左白・右橙
        tp.delineators.add(
          smp.x, smp.y + bank.cantAt(e, s) * (wall - side * 0.14) + PARAPET + 0.3, smp.z, Math.atan2(-smp.dz, smp.dx), 0.09, 0.6, 0.17,
          orange ? REFLECTOR_ORANGE : REFLECTOR_WHITE,
        )
      }
    }

    if (motorway && !tunnel && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      // 急カーブ警告（既存の赤矢印板に加える黄色菱形。曲率が大きい所だけ疎に）
      for (let s = Math.ceil((startS - 45) / 90) * 90 + 45; s < endS; s += 90) {
        if (s < 60 || s > e.length - 60) continue
        this.net.sample(e, s - 15, 0, smp)
        const h0 = Math.atan2(-smp.dz, smp.dx)
        this.net.sample(e, s + 15, 0, smp)
        const h1 = Math.atan2(-smp.dz, smp.dx)
        let dh = h1 - h0
        dh = Math.atan2(Math.sin(dh), Math.cos(dh))
        if (Math.abs(dh) < 0.3) continue
        if (structureHash(e.id, 203, Math.round(s / 90)) > 0.65) continue
        const side = dh > 0 ? 1 : -1 // 左カーブなら外側は右（矢印板と同じ判定）
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
        if (Number.isNaN(wall)) continue
        this.net.sample(e, s, wall - side * 0.18, smp)
        tp.roadsideGear.add(smp.x, smp.y + bank.cantAt(e, s) * (wall - side * 0.18) + 1.5, smp.z, 0, 0.09, 2.2, 0.09, GEAR_GALV) // K2
        this.net.sample(e, s - 0.08, wall - side * 0.18, smp)
        const list = dh > 0 ? tp.curveFacesL : tp.curveFacesR
        list.add(smp.x, smp.y + bank.cantAt(e, s) * (wall - side * 0.18) + 2.15, smp.z, Math.atan2(-smp.dx, -smp.dz), 0.95, 0.95, 1) // K2
      }
    }
    // ---- 路面補修デカール（37m周期。基底テクスチャ20m周期とずらす） ----
    if (!tunnel && (motorway || e.kind === 'trunk' || e.kind === 'primary') && (motorway || walk > 0)) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 37) * 37; s < endS; s += 37) {
        if (!roadPatchAt(e.id, s, motorway)) continue
        const k = Math.round(s / 37)
        const lat = (structureHash(e.id, 301, k) - 0.5) * Math.max(e.width - 3.2, 0.6)
        const len = 3 + structureHash(e.id, 302, k) * 5
        const wid = 1.4 + structureHash(e.id, 303, k) * 1.8
        this.net.sample(e, s, lat, smp)
        const v = 0.82 + structureHash(e.id, 304, k) * 0.3
        tp.roadPatches.addRgb(
          smp.x, smp.y + bank.cantAt(e, s) * lat + yOff + 0.02, smp.z, Math.atan2(-smp.dz, smp.dx), len, 1, wid,
          v, v, v, Math.atan(smp.grade), -Math.atan(bank.cantAt(e, s)), // K2: バンクに沿わせる
        )
      }
    }

    // ---- 首都高の路側設備（非常電話・距離標・壁面反射板・排水口） ----
    // 壁のある側だけに置き、中央分離帯側・壁のない合流部には置かない。
    // 距離標に数値は出さない（実測できないため）。非常電話は赤い筐体＋表示板
    if (motorway && !tunnel && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      const wallAt = (sPos: number, side: number): number => {
        const i = Math.min(e.segmentAt(sPos), e.pointCount - 2)
        const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
        const med = side > 0 ? lay.medianR[i] : lay.medianL[i]
        return Number.isNaN(wall) || !Number.isNaN(med) ? NaN : wall
      }
      const signYaw = () => Math.atan2(-smp.dx, -smp.dz)
      // 非常電話（左側、約500m間隔。位相はエッジごとにずらす）
      const phoneOffset = Math.floor(roadHash01(e.id, 601, 1) * 10) * 50
      for (const sPos of positionsInRange(startS, endS, EQUIPMENT_STEP.emergencyPhone, phoneOffset, 0)) {
        if (sPos < 25 || sPos > e.length - 25) continue
        const wall = wallAt(sPos, -1)
        if (Number.isNaN(wall)) continue
        this.net.sample(e, sPos, wall + 0.05, smp)
        const yawP = Math.atan2(-smp.dz, smp.dx)
        tp.phones.add(smp.x, smp.y + bank.cantAt(e, sPos) * (wall + 0.05) + PARAPET + 0.55, smp.z, yawP, 0.34, 1.1, 0.62) // K2
        this.net.sample(e, sPos - 0.2, wall + 0.05, smp)
        tp.phoneSigns.add(smp.x, smp.y + bank.cantAt(e, sPos) * (wall + 0.05) + PARAPET + 0.62, smp.z, signYaw(), 0.56, 0.72, 1) // K2
      }
      // 距離標（右側の壁面、100m間隔）と壁面反射板（48m間隔、低い位置）
      for (const sPos of positionsInRange(startS, endS, EQUIPMENT_STEP.distanceMarker, 30, 0)) {
        const wall = wallAt(sPos, 1)
        if (Number.isNaN(wall)) continue
        this.net.sample(e, sPos, wall - 0.08, smp)
        tp.distanceMarkers.add(smp.x, smp.y + bank.cantAt(e, sPos) * (wall - 0.08) + 0.78, smp.z, signYaw(), 0.34, 0.46, 1) // K2
      }
      for (const sPos of positionsInRange(startS, endS, EQUIPMENT_STEP.wallReflector, 12, 0)) {
        const side = Math.round(sPos / EQUIPMENT_STEP.wallReflector) % 2 === 0 ? -1 : 1
        const wall = wallAt(sPos, side)
        if (Number.isNaN(wall)) continue
        this.net.sample(e, sPos, wall - side * 0.06, smp)
        const orange = reflectorColorForSide(side) === 'orange' // 左白・右橙
        tp.wallReflectors.add(
          smp.x, smp.y + bank.cantAt(e, sPos) * (wall - side * 0.06) + 0.62, smp.z, Math.atan2(-smp.dz, smp.dx), 0.05, 0.16, 0.22,
          orange ? REFLECTOR_ORANGE : REFLECTOR_WHITE,
        )
      }
      // 排水口（スカッパー。壁の根元に暗い開口、20m間隔）
      for (const sPos of positionsInRange(startS, endS, EQUIPMENT_STEP.scupper, 5, 0)) {
        for (const side of [-1, 1]) {
          const wall = wallAt(sPos, side)
          if (Number.isNaN(wall)) continue
          this.net.sample(e, sPos, wall - side * 0.05, smp)
          tp.scuppers.add(smp.x, smp.y + bank.cantAt(e, sPos) * (wall - side * 0.05) + 0.14, smp.z, Math.atan2(-smp.dz, smp.dx), 0.06, 0.22, 0.5) // K2
        }
      }
      // 路面の進行方向矢印（本線は約300m間隔で各車線。分岐手前の既存矢印とは別に
      // 車線の向きを常時示す。ランプは合流方向が自明なので置かない）
      if (!e.link) {
        for (const sPos of positionsInRange(startS, endS, 300, 140, 0)) {
          if (sPos < 30 || sPos > e.length - 30) continue
          for (const lat of laneCenters(e.width, e.lanes, e.oneway, 3.5, 1)) {
            this.net.sample(e, sPos, lat, smp)
            const roadYaw = Math.atan2(-smp.dz, smp.dx)
            tp.arrows.add(smp.x, smp.y + bank.cantAt(e, sPos) * lat + yOff + 0.018, smp.z, roadYaw - Math.PI / 2, 1.5, 1, 4.6) // K2
          }
        }
      }
      // クッションドラム（ゼブラの鼻先＝壁が始まる広い側の端に置く。goreMedian.ts）。
      // 鼻先の距離がこの piece の範囲に入る分だけ置き、piece境界で二重にしない
      for (const nose of goreNoses(lay.zebra0, lay.zebra1, e.cum)) {
        if (nose.s < startS || (nose.s >= endS && b < e.pointCount - 1)) continue
        this.net.sample(e, nose.s, nose.centerLat, smp)
        tp.drums.add(smp.x, smp.y + bank.cantAt(e, nose.s) * nose.centerLat + yOff + 0.48, smp.z, 0, 1, 1, 1) // K2
      }
      // 電光掲示板（門型。両側に壁があり直線に近い所だけ、約1.2km間隔。
      // 表示は一般的な注意喚起のみで、渋滞・規制などの交通情報は偽らない）
      if (!e.link) {
        const vmsOffset = Math.floor(roadHash01(e.id, 603, 2) * 12) * 100
        for (const sPos of positionsInRange(startS, endS, EQUIPMENT_STEP.messageSign, vmsOffset, 0)) {
          if (sPos < 60 || sPos > e.length - 60) continue
          const wallL = wallAt(sPos, -1), wallR = wallAt(sPos, 1)
          if (Number.isNaN(wallL) || Number.isNaN(wallR)) continue
          const span = wallR - wallL
          if (span < 7 || span > 22) continue
          this.net.sample(e, sPos - 15, 0, smp)
          const h0 = Math.atan2(-smp.dz, smp.dx)
          this.net.sample(e, sPos + 15, 0, smp)
          const h1 = Math.atan2(-smp.dz, smp.dx)
          if (Math.abs(Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0))) > 0.16) continue
          this.net.sample(e, sPos, 0, smp)
          const yawV = Math.atan2(-smp.dz, smp.dx)
          const rxv = -smp.dz, rzv = smp.dx
          for (const wall of [wallL, wallR]) {
            tp.vmsPosts.add(
              smp.x + rxv * wall, smp.y + bank.cantAt(e, sPos) * wall + PARAPET + 3.1, smp.z + rzv * wall, // K2
              yawV, 0.34, 6.2, 0.34,
            )
          }
          const mid = (wallL + wallR) / 2
          tp.vmsBoards.add(smp.x + rxv * mid, smp.y + bank.cantAt(e, sPos) * mid + 6.1, smp.z + rzv * mid, yawV, 0.32, 1.7, span) // K2
          this.net.sample(e, sPos, mid, smp)
          // 板の前面（進行方向の手前側）に表示面を貼る
          const fx = smp.dx, fz = smp.dz
          const vmsMessage = vmsMessageForHash(roadHash01(e.id, 604, Math.round(sPos / EQUIPMENT_STEP.messageSign)))
          const vmsList = vmsMessage === '車間距離' ? tp.vmsSignsB : vmsMessage === '前方注意' ? tp.vmsSignsC : tp.vmsSigns
          vmsList.add(
            smp.x - fx * 0.18, smp.y + bank.cantAt(e, sPos) * mid + 6.1, smp.z - fz * 0.18, // K2
            Math.atan2(-fx, -fz), Math.min(span - 0.6, 11), 1.5, 1,
          )
        }
      }
    }
    // 路面反射鋲（キャッツアイ）。首都高本線の車線境界と外側線に置き、
    // 夜・トンネルで車線の輪郭が読めるようにする。ランプと分岐・合流の
    // ゼブラ内には置かない（車線が分かれる所で誤った輪郭を作らない）。
    if (motorway && !e.link) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      const studs = roadStudPositions(laneCenters(e.width, e.lanes, true, 3.5, 1), 3.5, e.width)
      for (const sPos of positionsInRange(startS, endS, ROAD_STUD_STEP_M, ROAD_STUD_STEP_M / 2, 20)) {
        const i = Math.min(e.segmentAt(sPos), e.pointCount - 2)
        const z0 = lay?.zebra0[i] ?? NaN, z1 = lay?.zebra1[i] ?? NaN
        // 車線減少テーパーで動く路面の端の外・ゼブラの縁にも置かない
        const extL = lay ? lay.extL[i] * scale[i] : -hw
        const extR = lay ? lay.extR[i] * scale[i] : hw
        for (const stud of studs) {
          if (!roadsideFixtureAllowed(stud.lat, extL, extR, z0, z1)) continue
          this.net.sample(e, sPos, stud.lat, smp)
          tp.roadStuds.add(
            smp.x, smp.y + bank.cantAt(e, sPos) * stud.lat + yOff + 0.026, smp.z, Math.atan2(-smp.dz, smp.dx),
            0.18, 0.035, 0.18,
            stud.color === 'orange' ? REFLECTOR_ORANGE : REFLECTOR_WHITE,
          )
        }
      }
    }

    // 一般道の進行方向矢印（対面通行は両方向、片側ずつ位相をずらす）
    if (!motorway && !tunnel && (e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary')) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (const dir of [1, -1] as const) {
        if (e.oneway && dir < 0) continue
        for (const sPos of positionsInRange(startS, endS, 240, dir > 0 ? 90 : 210, 0)) {
          if (sPos < 35 || sPos > e.length - 35) continue
          for (const lat of laneCenters(e.width, e.lanes, e.oneway, 3.25, dir)) {
            this.net.sample(e, sPos, lat, smp)
            const roadYaw = Math.atan2(-smp.dz, smp.dx)
            tp.arrows.add(
              smp.x, smp.y + bank.cantAt(e, sPos) * lat + yOff + 0.018, smp.z, // K2
              roadYaw - Math.PI / 2 + (dir < 0 ? Math.PI : 0), 1.3, 1, 4.0,
            )
          }
        }
      }
    }

    // 一般道オーバーパスのラバーポール（中央分離帯の上に等間隔）
    if (overMedian) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      // 位置はエッジ全体で決め、この区間（piece）に入る分だけ置く
      // （区間の境目でポールが欠けたり2重になったりしないように）
      for (const s of overpassPositions(e.cum[0], e.cum[e.pointCount - 1], OVERPASS_POLE_STEP)) {
        if (s < startS || s >= endS) continue
        this.net.sample(e, s, 0, smp)
        tp.overpassPoles.add(smp.x, smp.y + yOff + OVERPASS_MEDIAN_H + OVERPASS_POLE_H / 2, smp.z, 0, 1, 1, 1)
      }
    }

    const poolSmp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const poolDim = new THREE.Color()
    // 街灯の位置はエッジ全体（交差点で切り落とした表示範囲）を等分して決め、
    // この区間（piece）に入る分だけ置く。始点から step の倍数で置くと、短い
    // エッジが続く区間ではエッジごとに位相がリセットされ、切り落としで消えた
    // 分だけ不規則に空いて道路が暗くなった（2026-12-24 環七・板橋付近）
    const lampEdgeStart = e.cum[0]
    const lampEdgeEnd = e.cum[e.pointCount - 1]
    const lampPositions = evenlySpacedPositions(lampEdgeStart, lampEdgeEnd, lampStep)
    const lampSpacing = lampPositions.length > 1
      ? lampPositions[1] - lampPositions[0]
      : lampEdgeEnd - lampEdgeStart
    for (let li = 0; li < lampPositions.length; li++) {
      const s = lampPositions[li]
      if (s < startS || s >= endS) continue
      const i = Math.min(e.segmentAt(s), e.pointCount - 2)
      const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      const cx = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
      const cz = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
      const ry = yaw(i)
      const k = li
      if (tunnel) {
        // トンネル：両側の天井近くにオレンジの照明が並ぶ。天井を他の道路に合わせて
        // 下げた所では照明も下げ、開口にした所（上限が低い所）では付けない
        const prof = this.layout.underpass.tunnel(e)
        const q = Math.round((s / e.length) * (prof.s.length - 1))
        const ceilH = prof.ceil[q]
        if (prof.open[q] || prof.open[Math.max(0, q - 1)] || prof.open[Math.min(prof.s.length - 1, q + 1)]) continue
        for (const side of [-1, 1]) {
          const w = hw - 0.4
          const px = cx + rx[i] * w * side, pz = cz + rz[i] * w * side
          tp.tunnelHeads.add(px, y + ceilH - 0.25, pz, ry, 1.4, 0.15, 0.25, LAMP_SODIUM)
        }
        if (k % 2 === 0) tp.tunnelPools.add(cx, y + 0.06, cz, ry, e.width * 1.1, 1, 9, LAMP_SODIUM)
        continue
      }
      // 施設内の道には街灯を置かない
      if (e.kind === 'service') continue
      // 地上・高架：首都高は左側、広い一般道と一般道オーバーパスは両側、細い道は左右交互に街灯
      const sides = motorway ? [-1] : overMedian || e.width >= 17 ? [-1, 1] : [k % 2 === 0 ? -1 : 1]
      // 壁で仕切られていない中央分離帯のある区間は、街灯を分離帯の中央に立てる（下の別ループ）。
      // 外側の街灯は柱を立てず、路面の光だまりだけ残す
      const medianLamps = motorway && !!lay && (!Number.isNaN(lay.medianL[i]) || !Number.isNaN(lay.medianR[i]))
      for (const side of sides) {
        // 中央分離帯の側は分離帯の中（歩道はない）
        const medianSide = isMedianSide(junctionsOf(this.net), e, side)
        let w = medianSide ? hw + 0.6 : hw + (walk > 0 ? walk - 0.35 : 0.2)
        let wallMissing = false
        if (lay && motorway) {
          // 壁の上に立てる。壁がない（重なっている）ところには立てない
          const t = lay.wallL[i]
          if (Number.isNaN(t) || Number.isNaN(lay.wallL[Math.min(i + 1, e.pointCount - 1)])) wallMissing = true
          else w = -t + 0.05
        }
        const px = cx + rx[i] * w * side
        const pz = cz + rz[i] * w * side
        // 実位置の街灯が近くにある所は等間隔側を立てない（柱も光だまりも。
        // 実位置側が buildRealLamps で立つ。高速道路・トンネルは対象外）
        if (!motorway && this.realLamps.hasNear(px, pz, REAL_LAMP_SUPPRESS_M)) continue
        // 柱を立てられない所でも路面の光だまりは残す（以前は光だまりごと消えて
        // その区間だけ暗くなった）。他の道路の路面に刺さる柱、トンネルの開いた
        // 区間（掘割）の中の柱は立てない
        const blockedPole =
          wallMissing ||
          this.layout.occupancy.inside(px, pz, y - 1, y + 8, e.id) ||
          (!motorway && this.layout.underpass.blocked(px, pz, y, e))
        // 交差点の中と、交差点の近くの中央分離帯（植え込みを切って右折車が通る所）には柱を立てない。
        // 分離帯を渡る道路の脇も分離帯の中なので立てない。路面の光だまりは残す
        const noPole = blockedPole || (
          !motorway && !e.bridge &&
          (junctionsOf(this.net).contains(px, pz, 0.3) ||
            (medianSide ? Math.min(s - e.cum[0], e.cum[e.pointCount - 1] - s) < MEDIAN_OPENING : roadsideBlock(this.net, px, pz) === 'median')))
        const baseY = (motorway ? y + PARAPET : y + (walk > 0 ? 0.15 : 0)) + bank.cantAt(e, s) * side * w // K2: 柱の足元はバンクした壁天端/歩道に合わせる
        const poleH = motorway ? 7.5 : minor ? 5.5 : 8.5
        const color = motorway ? LAMP_WARM : hash01(e.id, 81, k) < 0.18 ? LAMP_SODIUM : LAMP_WHITE
        if (!medianLamps && !noPole) {
          if (this.streetlightParts && this.streetlightHeight > 0) {
            // 外部街灯モデル: 原点=柱の足元、アームは +X へ張り出す約束（registry.ts）。
            // アームが道路の内側を向くよう回し、高さは場所ごとの poleH に合わせる。
            // 中央分離帯の街灯（下の別ループ）は両側に腕を出す形のため手続き生成のまま
            const lampYaw = Math.atan2(side * rz[i], -side * rx[i])
            const sc = poleH / this.streetlightHeight
            tp.lampModels.add(px, baseY, pz, lampYaw, sc, sc, sc)
          } else {
            tp.poles.add(px, baseY + poleH / 2, pz, ry, 1, poleH, 1)
            tp.lampBases.add(px, baseY + 0.25, pz, 0, 1, 1, 1)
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
            // 灯具の筐体（発光面の上に被せる暗いカバーと庇）
            tp.lampHousings.add(hx, baseY + poleH + 0.13, hz, ry, (minor ? 0.55 : 1.0) + 0.14, 0.12, (minor ? 0.32 : 0.48) + 0.12)
          }
        }
        // 路面の光だまり: 街灯の真下と、次の街灯までの中間に置き、前後の光だまりが重なるようにして
        // 街灯の間に暗いところが出ないようにする（真下が少し明るい程度）。道路の傾きに合わせて傾ける
        const both = sides.length === 2
        const poolLat = both ? hw * 0.45 : motorway ? hw * 0.3 : hw * 0.2
        const across = both ? hw * 1.3 + 8 : hw * 2 + 7
        for (const [ds, mul] of [[0, 1], [lampSpacing / 2, 0.75]] as const) {
          const ss = s + ds
          if (ss > e.length - 0.5) continue
          this.net.sample(e, ss, side * poolLat, poolSmp)
          // 両側に街灯がある道は左右の光だまりが道の真ん中で重なるので、1つずつは弱める
          const c = poolDim.copy(color).multiplyScalar(mul * (both ? 0.62 : 1))
          tp.pools.add(
            poolSmp.x, poolSmp.y + bank.cantAt(e, ss) * side * poolLat + 0.06, poolSmp.z, Math.atan2(-poolSmp.dz, poolSmp.dx),
            Math.max(lampSpacing, lampStep * 0.6) * 0.95, 1, across, c, Math.atan(poolSmp.grade),
            -Math.atan(bank.cantAt(e, ss)), // K2: 光だまりもバンクに沿わせる
          )
        }
      }
    }

    // ---- 壁で仕切られていない中央分離帯の街灯（実写の首都高: 分離帯の中央に細い柱、両側へ短い腕と灯具） ----
    // 上下線のうち ID の小さい方だけが立てる（2重にしない）
    if (motorway && !tunnel && lay) {
      const step = 40
      for (const s of evenlySpacedPositions(e.cum[0], e.cum[e.pointCount - 1], step)) {
        if (s < startS || s >= endS) continue
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        for (const side of [-1, 1]) {
          const med = side < 0 ? lay.medianL : lay.medianR
          const peer = side < 0 ? lay.medianPeerL : lay.medianPeerR
          if (Number.isNaN(med[i]) || Number.isNaN(med[i + 1]) || !(e.id < peer[i])) continue
          const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
          const m = med[i] + (med[i + 1] - med[i]) * t
          const rxi = rx[i], rzi = rz[i]
          const px = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t + rxi * m
          const pz = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t + rzi * m
          const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
          const baseY = y + bank.cantAt(e, s) * m + MEDIAN_CURB // K2
          const poleH = 9.5
          const ry = yaw(i)
          tp.poles.add(px, baseY + poleH / 2, pz, ry, 1.15, poleH, 1.15)
          tp.lampBases.add(px, baseY + 0.25, pz, 0, 1.3, 1, 1.3)
          // 両側の車線へ腕を出し、それぞれに灯具
          for (const dir of [-1, 1]) {
            const arm = 1.5
            const armYaw = Math.atan2(-dir * rzi, dir * rxi)
            tp.arms.add(px + (rxi * arm * dir) / 2, baseY + poleH - 0.06, pz + (rzi * arm * dir) / 2, armYaw, arm + 0.2, 0.08, 0.08)
            tp.heads.add(px + rxi * arm * dir, baseY + poleH, pz + rzi * arm * dir, ry, 0.9, 0.15, 0.42, LAMP_WARM)
            tp.lampHousings.add(px + rxi * arm * dir, baseY + poleH + 0.12, pz + rzi * arm * dir, ry, 1.04, 0.11, 0.54)
          }
        }
      }
    }

    // ---- 急カーブの赤い矢印標示（外側の壁。トンネル内も） ----
    // 曲率で密度を変える: 特に急7m / 急14m / 中28m間隔（markingRules.ts）。
    // 7m格子で判定し、間隔の倍数の位置だけ置くので piece 境界で二重にならない
    if (motorway && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 7) * 7; s < endS; s += 7) {
        if (s < 18 || s > e.length - 18) continue
        this.net.sample(e, s - 15, 0, smp)
        const h0 = Math.atan2(-smp.dz, smp.dx)
        this.net.sample(e, s + 15, 0, smp)
        const h1 = Math.atan2(-smp.dz, smp.dx)
        let dh = h1 - h0
        dh = Math.atan2(Math.sin(dh), Math.cos(dh))
        const spacing = chevronSpacingM(Math.abs(dh))
        if (!spacing || Math.round(s) % spacing !== 0) continue
        const { side, dir } = chevronSide(dh) // 左カーブなら外側は右に左向き板
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
        const wallNext = side > 0 ? lay.wallR[i + 1] : lay.wallL[i + 1]
        // 区間の両端に壁がある所だけ（ゴアの壁終端に板だけ残さない）
        if (Number.isNaN(wall) || Number.isNaN(wallNext) || Math.abs(wallNext - wall) > 1) continue
        if (!Number.isNaN(side > 0 ? lay.medianR[i] : lay.medianL[i])) continue
        const t = (s - e.cum[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
        const cx = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
        const cz = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
        const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
        // 外側の壁の内側の面に、壁と平行に貼り付ける（板の下端は壁の上端より少し下）。
        // 判定境界（壁位置）より内側への突出は板厚ぶんの最小限にする
        const off = wall - side * 0.02
        const list = dir === 'L' ? tp.chevronL : tp.chevronR
        list.add(cx + rx[i] * off, y + bank.cantAt(e, s) * off + PARAPET + 0.3, cz + rz[i] * off, yaw(i) + side * (Math.PI / 2), 0.08, 0.75, 2.0) // K2
      }
    }
  }
}

/** 道路の距離 s での断面（中心・右方向・路面の範囲・壁の位置） */
interface Cross {
  x: number; y: number; z: number; rx: number; rz: number
  clipL: number; clipR: number; wallL: number; wallR: number
}

/** 頂点ごとの値を距離 s で補間する（どちらかの端が NaN なら NaN） */
function lerpAt(e: Edge, arr: Float32Array, s: number): number {
  const i = Math.min(e.segmentAt(s), e.pointCount - 2)
  const u = Math.max(0, Math.min(1, (s - e.cum[i]) / (e.cum[i + 1] - e.cum[i] || 1)))
  if (u < 1e-4) return arr[i]
  if (u > 1 - 1e-4) return arr[i + 1]
  return arr[i] + (arr[i + 1] - arr[i]) * u
}

function crossAt(e: Edge, lay: EdgeLayout, s: number): Cross {
  const at = (arr: Float32Array) => lerpAt(e, arr, s)
  return {
    x: at(e.xs), y: at(e.ys), z: at(e.zs), rx: at(lay.rx), rz: at(lay.rz),
    clipL: at(lay.clipL), clipR: at(lay.clipR), wallL: at(lay.wallL), wallR: at(lay.wallR),
  }
}

/**
 * エッジの始点側を t0、終点側を t1 だけ切り落とした形（交差点の中を描かないため）。
 * 距離（cum）は元のエッジのまま（路面の模様が前後とつながるように）。全部切れてしまうなら null
 */
function trimEdge(e: Edge, t0: number, t1: number): Edge | null {
  if (t0 <= 0 && t1 <= 0) return e
  const s0 = Math.max(0, t0)
  const s1 = e.length - Math.max(0, t1)
  if (s1 - s0 < 0.3) return null
  const xs: number[] = [], ys: number[] = [], zs: number[] = [], cum: number[] = []
  const push = (s: number) => {
    const i = Math.min(e.segmentAt(s), e.pointCount - 2)
    const seg = e.cum[i + 1] - e.cum[i] || 1
    const u = Math.max(0, Math.min(1, (s - e.cum[i]) / seg))
    xs.push(e.xs[i] + (e.xs[i + 1] - e.xs[i]) * u)
    ys.push(e.ys[i] + (e.ys[i + 1] - e.ys[i]) * u)
    zs.push(e.zs[i] + (e.zs[i + 1] - e.zs[i]) * u)
    cum.push(s)
  }
  push(s0)
  for (let i = 0; i < e.pointCount; i++) {
    if (e.cum[i] > s0 + 0.05 && e.cum[i] < s1 - 0.05) {
      xs.push(e.xs[i]); ys.push(e.ys[i]); zs.push(e.zs[i]); cum.push(e.cum[i])
    }
  }
  push(s1)
  const t = Object.create(e) as Edge
  Object.defineProperties(t, {
    xs: { value: Float32Array.from(xs) },
    ys: { value: Float32Array.from(ys) },
    zs: { value: Float32Array.from(zs) },
    cum: { value: Float32Array.from(cum) },
  })
  return t
}
