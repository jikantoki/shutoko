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
import { RoadLayout, WALL_GAP, edgeNormals, type EdgeLayout } from './RoadLayout.ts'
import { medianAt, medianProfile, sideAt, sideProfile } from './Roadside.ts'
import {
  GUARDRAIL_FENCE_LAT, GUARDRAIL_FENCE_SPAN, GUARDRAIL_FENCE_TOP,
  GUARDRAIL_MIN_ROOM, GUARDRAIL_POST_LAT, GUARDRAIL_POST_R, GUARDRAIL_POST_TOP, GUARDRAIL_PROFILE,
  GUARDRAIL_TOKYO_GREEN, guardrailEligible, guardrailPosts, guardrailProfileNormals, guardrailRuns,
  guardrailTokyoGreen,
} from './guardrail.ts'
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
import { ROAD_TEX_LENGTH, barrierTexture, concreteTexture, lightPoolTexture, laneDashTexture, pierTexture,
  roadTexture, roadRoughnessTexture, sidewalkTexture, sidewalkWidth,
  asphaltNormalTexture, bikeLaneTexture, guardrailTexture, chevronTexture, crosswalkTexture, fenceTexture, panelWallTexture, tokyoFenceTexture, plantingTexture, roadTextureKey, zebraTexture,
  tunnelWallTexture, tunnelCeilTexture, roadPatchTexture, roadsideSignTexture } from './textures.ts'
import { barrierVariant, isExpansionJoint, pierForm, roadPatchAt, structureHash } from './structureVariant.ts'
import { inFrontRect, rectDistance, type FrontDir } from './frontFilter.ts'
import { evenlySpacedPositions } from './lampSpacing.ts'
import { farSurfaceNeeded, roadDisposeBudget, roadKeepMarginM } from './roadRetention.ts'
import { setLiteDataGating } from './dataGating.ts'
import { applyPbrToMaterial, cachedModelParts, cachedPbrSet, modelPartsHeight, type ModelPart } from '../assets/loader.ts'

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
  /** 伸縮継手（路面・桁側面・裏面の切れ目） */
  joints: GeoBuffer
  /** 高架裏面の縦桁リブと縦引き排水管 */
  girders: GeoBuffer
  /** 遮音壁の金属のみ／透明板区間（通常の透光パネルは barrier） */
  barrierMetal: GeoBuffer
  barrierClear: GeoBuffer
  /** トンネル内装壁・天井（屋外コンクリートと分ける） */
  tunnelWall: GeoBuffer
  tunnelCeil: GeoBuffer
  /** 路面補修デカール（37m周期） */
  roadPatches: InstanceList
  /** 路側設備の筐体・支柱（インスタンス色） */
  roadsideGear: InstanceList
  /** 電光掲示板・非常電話・キロポスト・急カーブ警告の表示面 */
  vmsFaces: InstanceList
  phoneFaces: InstanceList
  kiloFaces: InstanceList
  curveFacesL: InstanceList
  curveFacesR: InstanceList
  /** トンネル設備（非常口扉・支持材）と誘導灯、ジェットファン */
  tunnelGear: InstanceList
  tunnelSigns: InstanceList
  tunnelFans: InstanceList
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
  private sink: TileParts | null = null
  private primed = false
  private pendingWorkCount = 0
  /** 直近の update の道路表示半径（farSurface が要るかの判定用。未更新は0） */
  private lastRadius = 0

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
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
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
  private barrierMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(0),
    // 同じ絵をバンプにも使い、横桟・継ぎ目に斜光で陰影を付ける（lite時は外す）
    bumpMap: barrierTexture(0),
    bumpScale: 0.6,
    roughness: 0.55,
    metalness: 0.25,
    envMapIntensity: 0.7,
    side: THREE.DoubleSide,
  })
  private barrierMetalMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(1), bumpMap: barrierTexture(1), bumpScale: 0.6,
    roughness: 0.58, metalness: 0.35, envMapIntensity: 0.7, side: THREE.DoubleSide,
  })
  /** 透明防音壁（alphaTest網点。本物の透過は使わない） */
  private barrierClearMat = new THREE.MeshStandardMaterial({
    map: barrierTexture(2), alphaTest: 0.35,
    roughness: 0.32, metalness: 0.1, envMapIntensity: 0.9, side: THREE.DoubleSide,
  })
  /** 伸縮継手の鋼帯 */
  private jointMat = new THREE.MeshStandardMaterial({
    color: 0x2c2f33, roughness: 0.5, metalness: 0.55, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  })
  /** 高架裏面の縦桁・縦引き排水管（塗装鋼） */
  private girderMat = new THREE.MeshStandardMaterial({
    color: 0x707a7c, roughness: 0.62, metalness: 0.35, envMapIntensity: 0.55, side: THREE.DoubleSide,
  })
  private tunnelWallMat = new THREE.MeshStandardMaterial({
    map: tunnelWallTexture(), bumpMap: tunnelWallTexture(), bumpScale: 0.35,
    roughness: 0.82, envMapIntensity: 0.35, side: THREE.DoubleSide,
  })
  private tunnelCeilMat = new THREE.MeshStandardMaterial({
    map: tunnelCeilTexture(), roughness: 0.9, envMapIntensity: 0.25, side: THREE.DoubleSide,
  })
  private roadPatchMat = new THREE.MeshStandardMaterial({
    map: roadPatchTexture(), transparent: true, depthWrite: false, roughness: 0.95,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  })
  /** 路側・トンネル設備の筐体（色はインスタンス色） */
  private gearMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.35, envMapIntensity: 0.6 })
  private vmsMat = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('vms'), emissiveMap: roadsideSignTexture('vms'),
    emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6,
  })
  private phoneMat = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('phone'), emissiveMap: roadsideSignTexture('phone'),
    emissive: 0xffffff, emissiveIntensity: 0.18, roughness: 0.6, side: THREE.DoubleSide,
  })
  private kiloMat = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('kilo'), emissiveMap: roadsideSignTexture('kilo'),
    emissive: 0xffffff, emissiveIntensity: 0.15, roughness: 0.6, side: THREE.DoubleSide,
  })
  private curveMatL = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('curveL'), emissiveMap: roadsideSignTexture('curveL'),
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.6, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
  })
  private curveMatR = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('curveR'), emissiveMap: roadsideSignTexture('curveR'),
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.6, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
  })
  private tunnelSignMat = new THREE.MeshStandardMaterial({
    map: roadsideSignTexture('exit'), emissiveMap: roadsideSignTexture('exit'),
    emissive: 0xffffff, emissiveIntensity: 0.65, roughness: 0.6, side: THREE.DoubleSide,
  })
  private tunnelFanMat = new THREE.MeshStandardMaterial({ color: 0x596066, roughness: 0.5, metalness: 0.55 })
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
  /** 一般道オーバーパスのラバーポール（オレンジのゴム製視線誘導標） */
  private overpassPoleMat = new THREE.MeshStandardMaterial({ color: 0xe8641c, roughness: 0.65, envMapIntensity: 0.5 })
  /** 一般道オーバーパスの中央分離帯の両脇のオレンジ線 */
  private overpassLineMat = new THREE.MeshStandardMaterial({
    color: 0xe8862a, roughness: 0.85,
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
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  })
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
  /** 表示面（電光掲示板・非常電話など。XY平面、+Zが正面） */
  private faceGeo = new THREE.PlaneGeometry(1, 1)
  /** ジェットファン（軸をX方向にした円筒） */
  private fanGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 18).rotateZ(Math.PI / 2)
  private poolGeo: THREE.PlaneGeometry

  private terrain: Terrain | null
  /** 行政界（東京都道の緑ガードレール判定用。無ければ全部白いまま） */
  private boundaries: BoundaryIndex | null = null
  /** 外部街灯モデル（未登録なら null で手続き生成の柱・アーム・灯具） */
  private streetlightParts: ModelPart[] | null = null
  private streetlightHeight = 0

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
    this.layout = new RoadLayout(net, (x, z) => this.groundY(x, z))
    this.indexTiles()
  }

  private tileParts(x: number, z: number): TileParts {
    const key = `${Math.floor(x / ROAD_TILE)}_${Math.floor(z / ROAD_TILE)}`
    if (this.buildingKey !== null && key !== this.buildingKey) {
      this.sink ??= this.makeParts()
      return this.sink
    }
    let t = this.parts.get(key)
    if (!t) {
      t = this.makeParts()
      this.parts.set(key, t)
    }
    return t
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
        curb: new GeoBuffer(),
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
      joints: new GeoBuffer(),
      girders: new GeoBuffer(),
      barrierMetal: new GeoBuffer(),
      barrierClear: new GeoBuffer(),
      tunnelWall: new GeoBuffer(),
      tunnelCeil: new GeoBuffer(),
      roadPatches: new InstanceList(),
      roadsideGear: new InstanceList(),
      vmsFaces: new InstanceList(),
      phoneFaces: new InstanceList(),
      kiloFaces: new InstanceList(),
      curveFacesL: new InstanceList(),
      curveFacesR: new InstanceList(),
      tunnelGear: new InstanceList(),
      tunnelSigns: new InstanceList(),
      tunnelFans: new InstanceList(),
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
  }

  /** 遠ざかった詳細エッジ・交差点を描画タイル索引から外す（粗グラフは残す） */
  evictStreamed(ids: ReadonlySet<number>, x: number, z: number, keepRadius: number): void {
    if (ids.size) {
      for (const id of ids) this.indexedEdgeIds.delete(id)
      for (const [key, list] of this.tileEdges) {
        const kept = list.filter((e) => !ids.has(e.id))
        if (kept.length !== list.length) {
          this.tileEdges.set(key, kept)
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
      }
    }
  }

  /** タイル1つ分のジオメトリを作る */
  private buildTile(key: string): void {
    this.parts.clear()
    this.sink = null
    this.buildingKey = key
    try {
      for (const e of this.tileEdges.get(key) ?? []) this.buildEdge(e)
      this.buildJunctions(this.tileJunctions.get(key) ?? [])
    } finally {
      // 生成中に例外が出ても buildingKey を残さない。残ると以後のタイルの
      // パーツが全部 sink へ捨てられ、道路が二度と出なくなる
      this.buildingKey = null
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
      const crossGeo = p.crosswalk.toGeometry()
      if (crossGeo) {
        const m = new THREE.Mesh(crossGeo, this.crosswalkMat)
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
      const barrierMetalGeo = p.barrierMetal.toGeometry()
      if (barrierMetalGeo) {
        const m = new THREE.Mesh(barrierMetalGeo, this.barrierMetalMat)
        m.name = 'barrier'
        m.castShadow = true
        m.receiveShadow = true
        group.add(m)
      }
      const barrierClearGeo = p.barrierClear.toGeometry()
      if (barrierClearGeo) {
        const m = new THREE.Mesh(barrierClearGeo, this.barrierClearMat)
        m.name = 'barrier'
        // 網点の透明板は全面の影を落とさない
        m.receiveShadow = true
        group.add(m)
      }
      const jointGeo = p.joints.toGeometry()
      if (jointGeo) {
        const m = new THREE.Mesh(jointGeo, this.jointMat)
        m.name = 'detail'
        m.renderOrder = 1
        m.receiveShadow = true
        group.add(m)
      }
      const girderGeo = p.girders.toGeometry()
      if (girderGeo) {
        const m = new THREE.Mesh(girderGeo, this.girderMat)
        m.name = 'walls'
        m.castShadow = m.receiveShadow = true
        group.add(m)
      }
      const tunnelWallGeo = p.tunnelWall.toGeometry()
      if (tunnelWallGeo) {
        const m = new THREE.Mesh(tunnelWallGeo, this.tunnelWallMat)
        m.name = 'walls'
        m.receiveShadow = true
        group.add(m)
      }
      const tunnelCeilGeo = p.tunnelCeil.toGeometry()
      if (tunnelCeilGeo) {
        const m = new THREE.Mesh(tunnelCeilGeo, this.tunnelCeilMat)
        m.name = 'walls'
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
      const roadPatches = p.roadPatches.toMesh(this.grateGeo, this.roadPatchMat)
      if (roadPatches) {
        roadPatches.name = 'detail'
        roadPatches.renderOrder = 1
        roadPatches.receiveShadow = true
        group.add(roadPatches)
      }
      const roadsideGear = p.roadsideGear.toMesh(this.boxGeo, this.gearMat)
      if (roadsideGear) {
        roadsideGear.name = 'detail'
        roadsideGear.castShadow = true
        group.add(roadsideGear)
      }
      for (const [list, mat] of [
        [p.vmsFaces, this.vmsMat], [p.phoneFaces, this.phoneMat], [p.kiloFaces, this.kiloMat],
        [p.curveFacesL, this.curveMatL], [p.curveFacesR, this.curveMatR],
      ] as const) {
        const m = list.toMesh(this.faceGeo, mat)
        if (m) {
          m.name = 'detail'
          group.add(m)
        }
      }
      const tunnelGear = p.tunnelGear.toMesh(this.boxGeo, this.gearMat)
      if (tunnelGear) {
        tunnelGear.name = 'detail'
        group.add(tunnelGear)
      }
      const tunnelSigns = p.tunnelSigns.toMesh(this.faceGeo, this.tunnelSignMat)
      if (tunnelSigns) {
        tunnelSigns.name = 'detail'
        group.add(tunnelSigns)
      }
      const tunnelFans = p.tunnelFans.toMesh(this.fanGeo, this.tunnelFanMat)
      if (tunnelFans) {
        tunnelFans.name = 'detail'
        group.add(tunnelFans)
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
        m.name = 'detail'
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
      for (const [list, dir] of [[p.chevronL, -1], [p.chevronR, 1]] as const) {
        const m = list.toMesh(
          this.boxGeo,
          Object.assign(new THREE.MeshStandardMaterial({ map: chevronTexture(dir), roughness: 0.5, emissive: 0xffffff, emissiveMap: chevronTexture(dir), emissiveIntensity: 0.25 }), { userData: { owned: true } }),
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
      // タイルの路面・標示・縁石などの形状は作った後に変えないので、GPU に送ったら JS 側の配列を捨てる
      // （共有の形状と、インスタンス行列を持つ InstancedMesh はそのまま）
      const sharedGeos = new Set<THREE.BufferGeometry>([this.boxGeo, this.poleGeo, this.manholeGeo, this.grateGeo, this.poolGeo, this.faceGeo, this.fanGeo])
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
    const shared = new Set<THREE.BufferGeometry>([this.boxGeo, this.poleGeo, this.manholeGeo, this.grateGeo, this.poolGeo, this.faceGeo, this.fanGeo])
    tile.group.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.geometry && !shared.has(mesh.geometry) && !mesh.geometry.userData.sharedAsset) mesh.geometry.dispose()
      ;(o as THREE.InstancedMesh).dispose?.()
      const mat = mesh.material as THREE.Material | undefined
      if (mat?.userData.owned) mat.dispose()
    })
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
    setLiteDataGating(on)
    if (this.lite === on) return
    this.lite = on
    if (on && !farSurfaceNeeded(true, this.lastRadius, ROAD_TILE, FAR_R)) {
      // 中画質以上で作った farSurface の複製は、低画質では表示条件に
      // 到達しないので捨てて GPU メモリを返す（roadRetention.ts）
      for (const t of this.tiles) {
        for (const c of [...t.group.children]) {
          if (c.name !== 'farSurface') continue
          t.group.remove(c)
          ;(c as THREE.Mesh).geometry?.dispose()
        }
      }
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
    for (const m of [this.wallMat, this.barrierMat, this.barrierMetalMat, this.panelWallMat, this.pierMat, this.tunnelWallMat]) {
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

/** 最終処理ダイアログ用: 直近の update でまだ生成できていない件数 */
  get pendingWork(): number {
    return this.pendingWorkCount
  }

  /** 近くのタイルだけ表示し、距離に合わせて細かい物を省く。前方優先時は後方の遠いタイルを描かない */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    this.lastRadius = radius
    const r = radius + ROAD_TILE * 0.71
    if (this.lite && !farSurfaceNeeded(true, radius, ROAD_TILE, FAR_R)) {
      // 中画質以上（表示半径が大きい）から低画質へ切り替えた場合、
      // setLite 時点では新しい半径が分からず複製を残すことがあるため、
      // ここでも捨てる（保持タイルは約9個で走査は軽い）
      for (const t of this.tiles) {
        for (const c of [...t.group.children]) {
          if (c.name !== 'farSurface') continue
          t.group.remove(c)
          ;(c as THREE.Mesh).geometry?.dispose()
          t.lod = -1
        }
      }
    }
    const detailR = this.lite ? 350 : DETAIL_R
    // 近づいたタイルだけジオメトリを作る（初回とジャンプ直後は周りをまとめて作り、
    // 通常の移動では近い順に少しずつ作ってフレーム落ちを避ける）
    const want: { key: string; d: number }[] = []
    // 常駐タイルは粗グラフ分で一都三県全域に散らばるため、全キーを
    // 走査せず表示範囲のタイル座標だけを引く（2026-12-24 起動軽量化）
    const tx0 = Math.floor((x - r) / ROAD_TILE), tx1 = Math.floor((x + r) / ROAD_TILE)
    const tz0 = Math.floor((z - r) / ROAD_TILE), tz1 = Math.floor((z + r) / ROAD_TILE)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const key = `${tx}_${tz}`
        if (this.built.has(key) || !this.tileEdges.has(key)) continue
        const d = Math.hypot((tx + 0.5) * ROAD_TILE - x, (tz + 0.5) * ROAD_TILE - z)
        if (d < r) want.push({ key, d })
      }
    }
    want.sort((a, b) => a.d - b.d)
    // 初回・ジャンプ直後も表示半径内の全タイルを1フレームで作らない。
    // 足元まわり（中心1200m以内、最低4枚）だけ即時生成し、残りは
    // 次回以降の update で近い順に少しずつ作る（最終処理ダイアログが
    // 残作業を表示する前提。2026-12-24 起動軽量化）
    const nearCount = want.filter((w) => w.d < 1200).length
    const budget = !this.primed || (want.length > 0 && want[0].d < 600)
      ? Math.max(4, nearCount)
      : 2
    for (let i = 0; i < Math.min(budget, want.length); i++) this.buildTile(want[i].key)
    this.pendingWorkCount = want.length - Math.min(budget, want.length)
    this.primed = true
    // 遠ざかったタイルは破棄する（表示範囲+保持マージン。戻ってきたら作り直す）。
    // 低画質はマージン+300m・1回16個まで（保持約25→約9タイル。
    // roadRetention.ts）。中画質以上は従来どおり+1,500m・4個。
    // 上限に当たるときは遠い順に捨てて、近い保持タイルを優先して残す
    const keepR = r + roadKeepMarginM(this.lite)
    const stale = this.tiles
      .map((t) => ({ t, d: Math.hypot(t.cx - x, t.cz - z) }))
      .filter(({ d }) => d > keepR)
      .sort((a, b) => b.d - a.d)
    for (const { t } of stale.slice(0, roadDisposeBudget(this.lite))) this.disposeTile(t)
    for (const t of this.tiles) {
      const d = Math.hypot(t.cx - x, t.cz - z)
      // 影を落とす範囲（高・最高で最大400m）は前方判定から外す
      t.group.visible = d < r && inFrontRect(t.cx, t.cz, ROAD_TILE / 2, x, z, front, 450)
      if (!t.group.visible) continue
      // LODはタイル中心ではなく矩形までの距離で決める。中心基準だと、
      // 隣のタイルの路面が目の前にあっても中心が遠いだけで細部・標示が消える
      const rd = rectDistance(t.cx, t.cz, ROAD_TILE / 2, x, z)
      const lod = rd > FAR_R ? 2 : rd > detailR ? 1 : 0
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
    this.delineatorMat.color.setScalar(0.5 + 0.85 * on)
    this.poolMat.opacity = 0.075 * on
    this.poolMat.visible = this.lightPoolsEnabled && on > 0.02
    const lampOn = Math.max(on, Math.min(1, Math.max(0, tunnel)))
    // 路面標示の再帰反射（横断歩道・停止線・斜め白線が夜とトンネルで浮かぶ。
    // 0.05 はブルーム閾値・店看板上限より桁違いに下で、白飛びしない）
    const markingGlow = 0.05 * lampOn
    this.taperMat.emissiveIntensity = markingGlow
    this.crosswalkMat.emissiveIntensity = markingGlow
    this.junctionMarkMat.emissiveIntensity = markingGlow
    // 電光掲示板と誘導灯は夜に強く、反射材の標識はヘッドライトで浮く程度に
    this.vmsMat.emissiveIntensity = 0.45 + 0.55 * on
    this.tunnelSignMat.emissiveIntensity = 0.55 + 0.35 * lampOn
    this.phoneMat.emissiveIntensity = 0.14 + 0.3 * lampOn
    this.kiloMat.emissiveIntensity = 0.12 + 0.28 * lampOn
    this.curveMatL.emissiveIntensity = this.curveMatR.emissiveIntensity = 0.16 + 0.3 * lampOn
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
      const tp = this.tileParts(j.x, j.z)
      // ---- 交差点の床（凸多角形を中心から扇形に） ----
      if (!j.midblock && j.ring.length >= 9) {
        const g = tp.junction
        const n = j.ring.length / 3
        let cx = 0, cy = 0, cz = 0
        for (let i = 0; i < n; i++) {
          cx += j.ring[i * 3]; cy += j.ring[i * 3 + 1]; cz += j.ring[i * 3 + 2]
        }
        cx /= n; cy /= n; cz /= n
        const c = g.vertex(cx, cy + 0.02, cz, 0, 1, 0, 0, 0)
        const idx: number[] = []
        for (let i = 0; i < n; i++) idx.push(g.vertex(j.ring[i * 3], j.ring[i * 3 + 1] + 0.02, j.ring[i * 3 + 2], 0, 1, 0, 0, 0))
        // 向き: 最初の三角形の外積で決める
        const cr = (j.ring[0] - cx) * (j.ring[5] - cz) - (j.ring[2] - cz) * (j.ring[3] - cx)
        for (let i = 0; i < n; i++) {
          if (cr < 0) g.tri(c, idx[i], idx[(i + 1) % n])
          else g.tri(c, idx[(i + 1) % n], idx[i])
        }
        // 交差点の床も地面・土地利用に埋まらないよう、同じ形の型を作る。
        // 半地下の交差点では床の高さの型だけだと地面・水面が手前に出て車に被るため、
        // 地面が床より0.3m超高い所は地面の高さに型を張る（groundMask.ts）
        if (cy - this.groundY(cx, cz) < 1.5) {
          const maskY = (x: number, y: number, z: number) => {
            const gy = this.groundY(x, z)
            return needsGroundHeightMask(gy - y) ? gy + 0.01 : y + 0.02
          }
          const mc = tp.mask.vertex(cx, maskY(cx, cy, cz), cz, 0, 1, 0, 0, 0)
          const midx: number[] = []
          for (let i = 0; i < n; i++) midx.push(tp.mask.vertex(j.ring[i * 3], maskY(j.ring[i * 3], j.ring[i * 3 + 1], j.ring[i * 3 + 2]), j.ring[i * 3 + 2], 0, 1, 0, 0, 0))
          for (let i = 0; i < n; i++) {
            if (cr < 0) tp.mask.tri(mc, midx[i], midx[(i + 1) % n])
            else tp.mask.tri(mc, midx[(i + 1) % n], midx[i])
          }
        }
        // 歩道の角（コンクリート）
        for (let k = 0; k + 11 < j.corners.length; k += 12) {
          const p = (o: number) => ({ x: j.corners[k + o], y: j.corners[k + o + 1] + 0.025, z: j.corners[k + o + 2] })
          quad(tp.junctionWalk, [p(0), p(3), p(6), p(9)])
          quad(tp.mask, [p(0), p(3), p(6), p(9)])
        }
      }
      // ---- 横断歩道・停止線 ----
      for (const a of j.arms) this.buildCrossing(a)
    }
  }

  /** 腕の横断歩道と停止線（と、その間の路面の白線を隠す舗装、横断歩道の両端の点字ブロック） */
  private buildCrossing(a: JunctionArm): void {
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
      // 歩道と車道の間のガードレール（幹線の歩道側。判定は guardrail.ts）
      if (guardrailEligible({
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
      this.layout.underpass.beside(e, side, s, 2, near)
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
      const ox = -smp.dz * side, oz = smp.dx * side
      const buf = green ? tp.walkGuardGreen : tp.walkGuard
      if (green) {
        // 東京都道はフェンスの帯（下端〜上端）。絵は2mごとにアーチが繰り返される
        const v = [0.04, GUARDRAIL_FENCE_TOP].map((y) => buf.vertex(
          smp.x + ox * (hw + GUARDRAIL_FENCE_LAT), smp.y + y, smp.z + oz * (hw + GUARDRAIL_FENCE_LAT),
          -ox, 0, -oz, s / GUARDRAIL_FENCE_SPAN, y / GUARDRAIL_FENCE_TOP,
        ))
        return { s, v, tp, green }
      }
      const v = GUARDRAIL_PROFILE.map((p, i) => {
        const n = this.guardNormals[i]
        return buf.vertex(
          smp.x + ox * (hw + p.lat), smp.y + p.y, smp.z + oz * (hw + p.lat),
          ox * n.lat, n.y, oz * n.lat, s / 4, (p.y - 0.45) / 0.37,
        )
      })
      return { s, v, tp, green }
    }
    // 区間の端（袖部）は断面を扇形にふさぐ
    const cap = (sec: Section) => {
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
      for (const s of ss) {
        if (!roomOk(s)) {
          if (prev) cap(prev)
          prev = null
          continue
        }
        // 40m ごとにタイルを選び直す（前の断面を新しいタイルにも作ってつなぐ）
        if (!tp || s - chunkStart > 40) {
          this.net.sample(e, s, 0, smp)
          tp = this.tileParts(smp.x, smp.z)
          chunkStart = s
          prev = prev ? section(prev.s, tp, prev.green) : null
        }
        if (prev) {
          // 区間の形は中点で決める（県境で緑フェンスと白ビームが切り替わる）
          const green = greenAt((prev.s + s) / 2)
          const from = prev.green === green && prev.tp === tp ? prev : section(prev.s, tp, green)
          const cur = section(s, tp, green)
          const buf = green ? tp.walkGuardGreen : tp.walkGuard
          for (let i = 0; i + 1 < cur.v.length; i++) buf.quad(from.v[i], cur.v[i], from.v[i + 1], cur.v[i + 1])
          prev = cur
        } else {
          const cur = section(s, tp, greenAt(s))
          cap(cur)
          prev = cur
        }
      }
      if (prev) cap(prev)
      // 支柱（4m おき＋両端。歩道の縁石の上に立てる。
      // 東京都道のフェンスは絵のアーチが2mごとに支柱を描くので、
      // 立体の支柱は4mおきに細く置いて奥行きを付ける）
      for (const s of guardrailPosts(a, b)) {
        if (!roomOk(s)) continue
        const green = greenAt(s)
        const lat = green ? GUARDRAIL_FENCE_LAT : GUARDRAIL_POST_LAT
        this.net.sample(e, s, side * (hw + lat), smp)
        const postH = (green ? GUARDRAIL_FENCE_TOP - 0.08 : GUARDRAIL_POST_TOP) - 0.02
        const posts = green
          ? this.tileParts(smp.x, smp.z).walkGuardPostsGreen
          : this.tileParts(smp.x, smp.z).walkGuardPosts
        const d = green ? 0.09 : GUARDRAIL_POST_R * 2
        posts.add(smp.x, smp.y + 0.02 + postH / 2, smp.z, 0, d, postH, d)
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
        this.layout.underpass.beside(e, side, s, walk * 2, out)
        v = out.d <= (out.level ? walk * 2 : walk + 0.35)
      }
      this.solid.set(key, v)
    }
    return v
  }
  private solid = new Map<number, boolean>()

  private buildEdgeSurface(edge: Edge, trimmed: Edge): void {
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
      this.buildPiece(e, start, end, hw, rx, rz, scale, motorway, lay)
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
    const hw = e.width / 2
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const w = { plant: 0, walk: 0 }
    const near: Beside = { d: Infinity, level: false }
    // 隣の車道・掘割・ランプまでのすき間に収める（Underpass.ts）。同じ高さの車道との間は半分ずつ受け持つ
    const room = (s: number, max: number): number => {
      this.layout.underpass.beside(e, side, s, max, near)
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
      const top = yRoad + 0.15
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
            tp.bikeLane.vertex(bx0, yRoad + 0.035, bz0, 0, 1, 0, bikeU, 1),
            tp.bikeLane.vertex(bx1, yRoad + 0.035, bz1, 0, 1, 0, bikeU, 0),
          ]
        : null
      const curb = tp.curb
      const pl = tp.planting
      // 隣の車道との間の狭い島には点字ブロックを描かない（歩道の絵の、点字ブロックより外の部分を使う）
      const v0 = w.walk < 1.6 || near.level ? 0.45 : 0.07
      return {
        plant: w.plant,
        none: !median && w.walk <= 0,
        bike,
        v: [
          // 縁石の面（車道側）
          curb.vertex(fx0, yRoad + 0.02, fz0, -rx, 0, -rz, u, 0),
          curb.vertex(fx1, top, fz1, -rx, 0, -rz, u, 0.07),
          // 植樹帯（植え込みの上面）
          pl.vertex(fx1, top + 0.02, fz1, 0, 1, 0, u, 0),
          pl.vertex(px1, top + 0.02, pz1, 0, 1, 0, u, Math.max(w.plant, 0.15) / 1.5),
          // 歩道の上面
          curb.vertex(px1, top, pz1, 0, 1, 0, u, v0),
          curb.vertex(ox, top, oz, 0, 1, 0, u, 1),
          // 外側の側面（地面まで）
          curb.vertex(ox, top, oz, rx, 0, rz, u, 0),
          curb.vertex(ox, yRoad - 0.4, oz, rx, 0, rz, u, 0.3),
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
        prev = prev ? section(prevS, tp) : null
      }
      const cur = section(s, tp)
      // 分離帯の切れ目（交差点の近く）は植え込みを作らず、分離帯の幅を舗装で埋める
      if (median && (cur.plant <= 0 || (prev && prev.plant <= 0))) {
        if (prev) {
          const hA = medianWidth(prevS, true), hB = medianWidth(s, true)
          if (hA > 0.3 && hB > 0.3) {
            const pts = [[prevS, hw - 0.05], [prevS, hw + hA], [s, hw - 0.05], [s, hw + hB]].map(([ss, lat]) => {
              this.net.sample(e, ss, side * lat, smp)
              return tp!.junction.vertex(smp.x, smp.y + 0.021, smp.z, 0, 1, 0, 0, 0)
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
        tp.curb.quad(a[0], b[0], a[1], b[1])
        if (prev.plant > 0.15 || cur.plant > 0.15) face(tp.planting, a[2], b[2], a[3], b[3])
        // 自転車通行帯は植樹帯が両端とも出ている区間だけ（交差点内・植樹帯の切れ目には描かない）
        if (prev.bike && cur.bike && prev.plant > 0.15 && cur.plant > 0.15)
          face(tp.bikeLane, prev.bike[0], cur.bike[0], prev.bike[1], cur.bike[1])
        face(tp.curb, a[4], b[4], a[5], b[5])
        tp.curb.quad(a[6], b[6], a[7], b[7])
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
    let lastFanS = -Infinity, lastDoorS = -Infinity, doorSide = -1
    for (let k = 0; k + 1 < n; k++) {
      const A = sts[k], B = sts[k + 1]
      if (!tp || A.s - chunk > PIECE_LEN) {
        const m = sts[Math.min(n - 1, k + Math.round(PIECE_LEN / 8))]
        tp = this.tileParts(m.x, m.z)
        chunk = A.s
      }
      const wall = tp.walls
      // 区間は、両端のどちらかが開いていれば開口にする
      const open = prof.open[k] === 1 || prof.open[k + 1] === 1
      const prevOpen = k > 0 && (prof.open[k - 1] === 1 || prof.open[k] === 1)
      // ---- 天井（内装専用。中央の煤帯と横継ぎ目の絵） ----
      if (!open) {
        const ceilBuf = tp.tunnelCeil
        const pt = (st: St, lat: number, h: number) =>
          ceilBuf.vertex(st.x + st.rx * lat, st.y + h, st.z + st.rz * lat, 0, -1, 0,
            (lat - st.l) / Math.max(st.r - st.l, 0.1), st.s / 4)
        ceilBuf.quad(pt(A, A.l, prof.ceil[k]), pt(B, B.l, prof.ceil[k + 1]), pt(A, A.r, prof.ceil[k]), pt(B, B.r, prof.ceil[k + 1]))
        // ジェットファン（天井に吊る円筒。案内看板と重ならないよう横へずらす）
        if (prof.ceil[k] >= 5 && A.s - lastFanS >= 75 && A.s > 60) {
          lastFanS = A.s
          const fx = A.rz, fz = -A.rx
          const lat = (A.r - A.l) > 9 ? (Math.round(A.s / 75) % 2 === 0 ? 2.3 : -2.3) : 0
          const cx = A.x + A.rx * lat, cz = A.z + A.rz * lat
          tp.tunnelFans.add(cx, A.y + prof.ceil[k] - 0.78, cz, Math.atan2(-fz, fx), 3.2, 1.15, 1.15)
          for (const ds of [-1.1, 1.1]) {
            tp.tunnelGear.add(cx + fx * ds, A.y + prof.ceil[k] - 0.22, cz + fz * ds,
              Math.atan2(-fz, fx), 0.12, 0.45, 0.12, new THREE.Color(0.32, 0.35, 0.38))
          }
        }
        // 非常口扉と誘導灯（壁に埋め込む表現。避難経路そのものは主張しない）
        if (A.s - lastDoorS >= 100 && A.s > 80) {
          const side = doorSide
          const t = side < 0 ? A.wallL : A.wallR
          if (!Number.isNaN(t)) {
            lastDoorS = A.s
            doorSide = -doorSide
            const fx = A.rz, fz = -A.rx
            const yawF = Math.atan2(-fx, -fz)
            const lat = t - side * 0.07
            tp.tunnelGear.add(A.x + A.rx * lat, A.y + 1.05, A.z + A.rz * lat,
              Math.atan2(-fz, fx), 0.95, 2.1, 0.12, new THREE.Color(0.42, 0.5, 0.46))
            tp.tunnelSigns.add(A.x + A.rx * (lat - side * 0.08) - fx * 0.1, A.y + 2.45,
              A.z + A.rz * (lat - side * 0.08) - fz * 0.1, yawF, 0.85, 0.42, 1)
          }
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
          // 坑口の帯（入口の縁取り。暗い緑灰の横帯で境目をはっきりさせる）
          const fx = A.rz, fz = -A.rx
          const mid = (A.l + A.r) / 2
          tp.tunnelGear.add(
            A.x + A.rx * mid + fx * dir * 0.1, low + 0.32, A.z + A.rz * mid + fz * dir * 0.1,
            Math.atan2(-fz, fx), 0.18, 0.55, Math.max(A.r - A.l, 1),
            new THREE.Color(0.14, 0.24, 0.2))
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
        // 閉じた区間は内装壁（パネル・腰壁・手すり帯・煤の絵、vは路面基準）、
        // 開いた区間は屋外の擁壁として従来のコンクリート
        const buf = open ? wall : tp.tunnelWall
        const col = (st: St, t: number, h: number) => {
          const x = st.x + st.rx * t, z = st.z + st.rz * t
          const bottom = st.y - this.groundY(x, z) > 1.5 ? st.y - SLAB : st.y - 0.3
          const top = open ? Math.max(st.y + PARAPET, surface(st, t + side * 0.6) + CUT_PARAPET) : st.y + h
          return {
            x, z, top,
            b: buf.vertex(x, bottom, z, st.rx * -side, 0, st.rz * -side, st.s / 4, open ? bottom / 4 : (bottom - st.y) / 5.5),
            t: buf.vertex(x, top, z, st.rx * -side, 0, st.rz * -side, st.s / 4, open ? top / 4 : (top - st.y) / 5.5),
          }
        }
        const a = col(A, tA, prof.ceil[k]), b = col(B, tB, prof.ceil[k + 1])
        buf.quad(a.b, b.b, a.t, b.t)
        if (open) this.wallCap(tp, a.x, a.top, a.z, A, b.x, b.top, b.z, B)
        else {
          // 監査路の縁石（壁基部から内側へ0.55m張り出す低い帯）
          const ledge = (st: St, t: number) => {
            const inner = t - side * 0.55
            return [
              buf.vertex(st.x + st.rx * t, st.y + 0.18, st.z + st.rz * t, 0, 1, 0, st.s / 4, 0.033),
              buf.vertex(st.x + st.rx * inner, st.y + 0.18, st.z + st.rz * inner, 0, 1, 0, st.s / 4, 0.033),
              buf.vertex(st.x + st.rx * inner, st.y, st.z + st.rz * inner, st.rx * -side, 0, st.rz * -side, st.s / 4, 0),
              buf.vertex(st.x + st.rx * inner, st.y + 0.18, st.z + st.rz * inner, st.rx * -side, 0, st.rz * -side, st.s / 4, 0.033),
            ]
          }
          const la = ledge(A, tA), lb = ledge(B, tB)
          buf.quad(la[0], lb[0], la[1], lb[1])
          buf.quad(la[2], lb[2], la[3], lb[3])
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
    let tp: TileParts | null = null
    type Col = { x: number; z: number; top: number; b: number; t: number; st: { rx: number; rz: number; s: number } }
    for (const side of [-1, 1]) {
      let prev: Col | null = null
      for (let k = 0; k < n; k++) {
        const s = (e.length * k) / (n - 1)
        const c = crossAt(e, lay, s)
        const t = side < 0 ? c.wallL : c.wallR
        tp ??= this.tileParts(c.x, c.z)
        if (Number.isNaN(t)) {
          prev = null
          continue
        }
        const x = c.x + c.rx * t, z = c.z + c.rz * t
        const out = t + side * 0.6
        const rise = this.layout.underpass.surfaceY(c.x + c.rx * out, c.z + c.rz * out, c.y, e) - c.y
        const top = c.y + Math.max(0, rise) + CUT_PARAPET * Math.max(0.2, Math.min(1, rise / 0.6))
        const cur: Col = {
          x, z, top,
          b: tp.walls.vertex(x, c.y - 0.3, z, -c.rx * side, 0, -c.rz * side, s / 4, (c.y - 0.3) / 4),
          t: tp.walls.vertex(x, top, z, -c.rx * side, 0, -c.rz * side, s / 4, top / 4),
          st: { rx: c.rx, rz: c.rz, s },
        }
        if (prev) {
          tp.walls.quad(prev.b, cur.b, prev.t, cur.t)
          this.wallCap(tp, prev.x, prev.top, prev.z, prev.st, cur.x, cur.top, cur.z, cur.st)
        }
        prev = cur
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
    const surfKey = roadTextureKey(e)
    let surf = tp.surfaces.get(surfKey)
    if (!surf) tp.surfaces.set(surfKey, (surf = { geo: new GeoBuffer(), edge: e }))

    const yOff = motorway ? 0.03 : 0.02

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
      const yl = sink && !Number.isNaN(sink.l[i]) ? sink.l[i] : y
      const yr = sink && !Number.isNaN(sink.r[i]) ? sink.r[i] : y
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
          const fb = at(side * (w + 0.02), y + 0.02, -rx[i] * side, 0, -rz[i] * side, 0)
          const ft = at(side * (w + 0.2), y + 0.15, -rx[i] * side, 0, -rz[i] * side, 0.07)
          const ti = at(side * (w + 0.2), y + 0.15, 0, 1, 0, 0.07)
          const to = at(side * (w + walk), y + 0.15, 0, 1, 0, 1)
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
    // 一般道オーバーパス（陸橋）: 防音壁・オレンジの中央線・低い中央分離帯（overpass.ts）
    const overpass = overpassEligible(e)
    const overMedian = overpassMedian(e)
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
        let pBarB = -1, pBarT = -1, lastBarS = -Infinity, lastBarVariant = -1, lastBarPostS = -Infinity
        // 中央分離帯（壁で仕切られていない上下線の間）のガードレール・上面、外側のパネル壁・フェンス
        let pGa0 = -1, pGa1 = -1, pGb0 = -1, pGb1 = -1, pMa = -1, pMb = -1, lastPostS = -Infinity
        let pPw0 = -1, pPw1 = -1, pFe0 = -1, pFe1 = -1, lastFenceS = -Infinity, lastOverPostS = -Infinity
        for (let i = a; i <= b; i++) {
          const y = e.ys[i]
          // 壁の位置（相手の路面に入る部分は作らない）
          const t = lay ? (side < 0 ? lay.wallL[i] : lay.wallR[i]) : (hw * scale[i] + WALL_GAP) * side
          if (tunnel || Number.isNaN(t)) {
            pb = pt = pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            lastBarVariant = -1
            lastBarPostS = -Infinity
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
              continue
            }
            const u = e.cum[i] / 4
            const mx = e.xs[i] + rx[i] * bar, mz = e.zs[i] + rz[i] * bar
            const g = tp.guard
            const gb = y + 0.5, gt = y + 0.85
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
                tp.guardPosts.add(px, py + 0.33, pz, gyaw, 0.12, 0.66, 0.1)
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
          let top = y + PARAPET
          if (isMed) top = y + MEDIAN_CURB
          else if (y - gy < -2) top = Math.max(y + PARAPET, gy + 0.8)
          const bottom = y - gy > 1.5 ? y - SLAB : y - 0.3
          const u = e.cum[i] / 4
          const B = wall.vertex(x, bottom, z, rx[i] * side, 0, rz[i] * side, u, bottom / 4)
          const T = wall.vertex(x, top, z, rx[i] * side, 0, rz[i] * side, u, top / 4)
          if (pb >= 0) wall.quad(pb, B, pt, T)
          pb = B
          pt = T
          if (isMed) {
            // 分離帯: 壁は低い縁石だけ。笠木・レール・遮音壁は付けない
            pCapL = pCapR = pRailB = pRailT = pBarB = pBarT = -1
            lastBarVariant = -1
            lastBarPostS = -Infinity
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
              const mb = wall.vertex(e.xs[i] + rx[i] * far, top, e.zs[i] + rz[i] * far, 0, 1, 0, u, Math.abs(far - t) / 4)
              if (pMa >= 0) wall.quad(pMa, ma, pMb, mb)
              pMa = ma
              pMb = mb
              // 白いガードレールのビーム（両面。中心から ±0.09m、路面から 0.5〜0.85m）
              const g = tp.guard
              const gb = y + 0.5, gt = y + 0.85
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
                  tp.guardPosts.add(px, py + MEDIAN_CURB + 0.33, pz, gyaw, 0.12, 0.66, 0.1)
                  lastPostS = ps
                }
              }
            } else {
              pGa0 = pGa1 = pGb0 = pGb1 = pMa = pMb = -1
            }
          } else {
            pGa0 = pGa1 = pGb0 = pGb1 = pMa = pMb = -1
          }
          // 壁の笠木（上面）と金属レール（実写の首都高らしい明るい縁取り）
          if (!tunnel && !isMed) {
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
              lastBarVariant = -1
              lastBarPostS = -Infinity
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
              lastBarVariant = -1
              lastBarPostS = -Infinity
              pFe0 = pFe1 = -1
              lastBarS = -Infinity
              const barTop = y + OVERPASS_BARRIER_TOP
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
            // 60m 単位で決定的に区切り、景色が全部壁にならないようにする。
            // 種類も60mブロックで切り替え、透光／金属／透明板の区間を作る。
            // 種類が変わる所と区間の端には立体の支柱を立てて継ぎ目らしくする）
            if (motorway) {
              const block = Math.floor(e.cum[i] / 60)
              const rate = cut ? 0.8 : elevated ? 0.32 : 0.14
              if (hash01(e.id, side, block) < rate) {
                const variant = barrierVariant(e.id, side, block)
                if (variant !== lastBarVariant) {
                  pBarB = pBarT = -1
                  lastBarS = -Infinity
                  lastBarVariant = variant
                  lastBarPostS = -Infinity
                }
                const barH = cut ? 2.2 : variant === 1 ? 1.7 : variant === 2 ? 2.0 : 1.85
                if (e.cum[i] - lastBarPostS >= 12) {
                  tp.fencePosts.add(x, top + 0.4 + barH / 2, z, 0, 0.13, barH, 0.13)
                  lastBarPostS = e.cum[i]
                }
                if (e.cum[i] - lastBarS >= 4 || pBarB < 0) {
                  const bar = variant === 1 ? tp.barrierMetal : variant === 2 ? tp.barrierClear : tp.barrier
                  const bb = bar.vertex(x, top + 0.4, z, -rx[i] * side, 0, -rz[i] * side, u, 0)
                  const bt = bar.vertex(x, top + 0.4 + barH, z, -rx[i] * side, 0, -rz[i] * side, u, 1)
                  if (pBarB >= 0) bar.quad(pBarB, bb, pBarT, bt)
                  pBarB = bb
                  pBarT = bt
                  lastBarS = e.cum[i]
                }
              } else {
                pBarB = pBarT = -1
                lastBarS = -Infinity
                lastBarVariant = -1
                lastBarPostS = -Infinity
              }
            }
          }
        }
      }
      // 高架の床版の裏。平らな天井だけだと下から見たときに構造が見えないため、
      // 縦桁リブ（幅で2〜3本）と右端の縦引き排水管を足す。桁下の余裕が
      // 小さい所（地面から5m未満）ではリブを出さずクリアランスを守る
      if (elevated) {
        let pL = -1, pR = -1
        let prevRibs: number[][] = []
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
          const width = r - l
          const clear = e.ys[i] - this.groundY(e.xs[i], e.zs[i]) > 5
          if (!clear || width < 4) {
            prevRibs = []
            continue
          }
          const fracs = width >= 11 ? [0.22, 0.5, 0.78] : [0.32, 0.68]
          const ribs: number[][] = []
          const g = tp.girders
          const ribAt = (lat: number, halfW: number, depth: number) => {
            const x0 = e.xs[i] + rx[i] * (lat - halfW), z0 = e.zs[i] + rz[i] * (lat - halfW)
            const x1 = e.xs[i] + rx[i] * (lat + halfW), z1 = e.zs[i] + rz[i] * (lat + halfW)
            return [
              g.vertex(x0, y - depth, z0, 0, -1, 0, 0, e.cum[i] / 4),
              g.vertex(x1, y - depth, z1, 0, -1, 0, halfW * 2 / 4, e.cum[i] / 4),
              g.vertex(x0, y, z0, -rx[i], 0, -rz[i], 0, e.cum[i] / 4),
              g.vertex(x0, y - depth, z0, -rx[i], 0, -rz[i], depth / 4, e.cum[i] / 4),
              g.vertex(x1, y, z1, rx[i], 0, rz[i], 0, e.cum[i] / 4),
              g.vertex(x1, y - depth, z1, rx[i], 0, rz[i], depth / 4, e.cum[i] / 4),
            ]
          }
          for (const f of fracs) ribs.push(ribAt(l + width * f, 0.24, 0.34))
          // 縦引き排水管（右端の下。集水桝と縦管は橋脚位置でつなぐ）
          ribs.push(ribAt(r - 0.42, 0.13, 0.24))
          if (prevRibs.length === ribs.length) {
            for (let k = 0; k < ribs.length; k++) {
              const a0 = prevRibs[k], b0 = ribs[k]
              g.quad(a0[0], b0[0], a0[1], b0[1]) // 下面
              g.quad(a0[2], b0[2], a0[3], b0[3]) // 左側面
              g.quad(a0[4], b0[4], a0[5], b0[5]) // 右側面
            }
          }
          prevRibs = ribs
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
          const tl = at(-OVERPASS_MEDIAN_HALF, y + OVERPASS_MEDIAN_H, 0, 1, 0, 0)
          const tr = at(OVERPASS_MEDIAN_HALF, y + OVERPASS_MEDIAN_H, 0, 1, 0, OVERPASS_MEDIAN_HALF * 2 / 4)
          const bl = at(-OVERPASS_MEDIAN_HALF, y - 0.02, -rx[i], 0, -rz[i], 0)
          const br = at(OVERPASS_MEDIAN_HALF, y - 0.02, rx[i], 0, rz[i], 0)
          if (pTl >= 0) {
            wall.quad(pTl, tl, pTr, tr)
            wall.quad(pBl, bl, pTl, tl)
            wall.quad(pBr, br, pTr, tr)
          }
          pTl = tl; pTr = tr; pBl = bl; pBr = br
          const lat = (lat: number) => line.vertex(
            e.xs[i] + rx[i] * lat, y + 0.005, e.zs[i] + rz[i] * lat, 0, 1, 0, 0, u)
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

    // ---- 伸縮継手（橋脚周期に同期した桁の切れ目。路面・両側面・裏面） ----
    if ((motorway || e.bridge) && !tunnel && elevated) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / pillarStep) * pillarStep; s < endS; s += pillarStep) {
        if (!isExpansionJoint(e.id, s) || s < 12 || s > e.length - 12) continue
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const l = lay ? Math.max(-hw - WALL_GAP, lay.clipL[i] - WALL_GAP) : -hw
        const r = lay ? Math.min(hw + WALL_GAP, lay.clipR[i] + WALL_GAP) : hw
        if (r - l < 3) continue
        const g = tp.joints
        const quadAt = (ds: number, lat: number, dy: number, nx: number, ny: number, nz: number) => {
          this.net.sample(e, s + ds, lat, smp)
          return g.vertex(smp.x, smp.y + yOff + dy, smp.z, nx, ny, nz, lat / 4, ds / 4)
        }
        // 路面を横切る鋼帯（櫛歯の代わりに細い横線2本を帯の分割で表す）
        for (const [d0, d1] of [[-0.18, -0.05], [0.05, 0.18]] as const) {
          const a0 = quadAt(d0, l, 0.012, 0, 1, 0), b0 = quadAt(d1, l, 0.012, 0, 1, 0)
          const a1 = quadAt(d0, r, 0.012, 0, 1, 0), b1 = quadAt(d1, r, 0.012, 0, 1, 0)
          g.quad(a0, b0, a1, b1)
        }
        // 両側の桁側面を縦に下る切れ目と、裏面を横切る暗線
        for (const side of [-1, 1]) {
          const lat = side < 0 ? l : r
          const wallT = lay ? (side < 0 ? lay.wallL[i] : lay.wallR[i]) : lat
          if (Number.isNaN(wallT)) continue
          const nx = rx[i] * side, nz = rz[i] * side
          const a0 = quadAt(-0.09, wallT + side * 0.012, -SLAB, nx, 0, nz)
          const b0 = quadAt(0.09, wallT + side * 0.012, -SLAB, nx, 0, nz)
          const a1 = quadAt(-0.09, wallT + side * 0.012, PARAPET, nx, 0, nz)
          const b1 = quadAt(0.09, wallT + side * 0.012, PARAPET, nx, 0, nz)
          g.quad(a0, b0, a1, b1)
        }
        const u0 = quadAt(-0.09, l, -SLAB - 0.012, 0, -1, 0), u1 = quadAt(0.09, l, -SLAB - 0.012, 0, -1, 0)
        const u2 = quadAt(-0.09, r, -SLAB - 0.012, 0, -1, 0), u3 = quadAt(0.09, r, -SLAB - 0.012, 0, -1, 0)
        g.quad(u0, u1, u2, u3)
      }
    }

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
      // 下の道路にぶつかる橋脚は描かない。橋脚（排水管込み）の footprint 全体と、
      // 他の道路の路面の帯が重なるかで見る（上下2層の橋の下の道路、高架の下の一般道など。
      // 自分の道路は除く）。下の路面は地面より少し下にあることが多い（標高をならして決めるため）ので、
      // 地面から1.5m下までを対象にする（それより下の路面は地形に埋まって見えない）。
      // 上は自分の床版の少し下まで（隣の少し低い路面の床版を貫く場合も含む）
      const across = Math.min(e.width * 0.45, 3.5)
      const fx = (e.xs[i + 1] - e.xs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      const fz = (e.zs[i + 1] - e.zs[i]) / Math.max(e.cum[i + 1] - e.cum[i], 0.01)
      if (this.layout.occupancy.overlaps(x, z, fx, fz, 1.32, rx[i], rz[i], across / 2, gy - 1.5, y - 0.3, e.id)) continue
      const h = y - SLAB - gy
      // 橋脚ごとの経年差（明度0.85〜1.0と僅かな色相差）。全インスタンスに色を付ける
      const tintV = 0.85 + structureHash(e.id, 131, Math.round(s / pillarStep)) * 0.15
      const tint = new THREE.Color(tintV, tintV * (0.97 + structureHash(e.id, 132, Math.round(s / pillarStep)) * 0.05), tintV * 0.96)
      if (pierForm(e.id, s, e.width, across) === 1) {
        // 2柱式（footprint の内側に収めるので下の道路への干渉は増えない）
        for (const side of [-1, 1]) {
          tp.pillars.add(x + rx[i] * side * across * 0.28, gy + h / 2, z + rz[i] * side * across * 0.28,
            yaw(i), 2.0, h, across * 0.36, tint)
        }
      } else {
        tp.pillars.add(x, gy + h / 2, z, yaw(i), 2.2, h, across, tint)
        // 柱頭の張り出し（footprint 内）
        if (h > 3) tp.pillars.add(x, gy + h - 0.5, z, yaw(i), 2.6, 1.0, across, tint)
      }
      // 基礎の台座（footprint 内。下端は地面に埋める）
      if (h > 5) tp.pillars.add(x, gy + 0.1, z, yaw(i), 2.6, 0.7, across, tint)
      // 梁（横桁）: 床版を支える横長の梁。下の道路の上に出て車に当たりそうな高さ
      // （梁の下端から4.5m以内に路面がある）所では付けない。十分に高ければ付ける
      const beamHalf = across / 2 + 1.2
      const beamBlocked = this.layout.occupancy.overlaps(
        x, z, fx, fz, 1.3, rx[i], rz[i], beamHalf, y - SLAB - 1.1 - 4.5, y - SLAB, e.id)
      if (!beamBlocked && h > 2.2) {
        tp.beams.add(x, y - SLAB - 0.55, z, yaw(i), 2.6, 1.1, across + 2.4,
          tint.clone().multiplyScalar(0.94))
        // 支承（梁の下の小箱2個）と集水桝（縦引き排水管から縦管へ）
        for (const side of [-1, 1]) {
          tp.beams.add(x + rx[i] * side * across * 0.28, y - SLAB - 1.25, z + rz[i] * side * across * 0.28,
            yaw(i), 0.9, 0.3, 0.9, tint.clone().multiplyScalar(0.7))
        }
        tp.pipes.add(x + rx[i] * (hw - 0.42), y - SLAB - 0.18, z + rz[i] * (hw - 0.42),
          yaw(i), 0.55, 0.36, 0.55)
      }
      // 排水管（橋脚の脇を床版から地面まで下りる縦樋）
      const pipeOff = across / 2 - 0.32
      const pipeX = x + fx * 1.18 + rx[i] * pipeOff
      const pipeZ = z + fz * 1.18 + rz[i] * pipeOff
      tp.pipes.add(pipeX, gy + h / 2, pipeZ, yaw(i), 0.22, h, 0.22)
      // 支持金具（縦管を橋脚に留める帯）
      for (const fy of [0.3, 0.65]) {
        tp.pipes.add(pipeX, gy + h * fy, pipeZ, yaw(i), 0.32, 0.14, 0.32)
      }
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
    if (motorway && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      // 視線誘導標: 両側に24m間隔。左は白、右は橙（進行方向で色がそろうと
      // 夜のカーブの流れが読みやすくなる）。トンネル内は壁面の反射板として
      // 低い位置に12m間隔で置く
      const delStep = tunnel ? 12 : 24
      for (let s = Math.ceil(startS / delStep) * delStep; s < endS; s += delStep) {
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        for (const side of [-1, 1]) {
          const wall = side > 0 ? lay.wallR[i] : lay.wallL[i]
          if (Number.isNaN(wall)) continue
          if (!tunnel && !Number.isNaN(side > 0 ? lay.medianR[i] : lay.medianL[i])) continue
          this.net.sample(e, s, wall - side * 0.14, smp)
          tp.delineators.add(
            smp.x, smp.y + (tunnel ? 0.95 : PARAPET + 0.3), smp.z, Math.atan2(-smp.dz, smp.dx),
            0.09, tunnel ? 0.22 : 0.6, 0.17,
            side > 0 ? new THREE.Color(1.5, 0.62, 0.14) : new THREE.Color(1.35, 1.35, 1.3),
          )
        }
      }
    }
    // ---- 首都高の路側設備（電光掲示板・非常電話・キロポスト・急カーブ警告） ----
    // 表示内容は捏造しない: 電光掲示板は抽象表示、キロポストは数値なし。
    // 実在の方面・出口・渋滞情報を出すものではない
    if (motorway && !tunnel && lay) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      const gearDark = new THREE.Color(0.16, 0.18, 0.2)
      const gearGalv = new THREE.Color(0.55, 0.58, 0.6)
      const gearRed = new THREE.Color(0.62, 0.1, 0.08)
      // 電光掲示板（左壁から片持ち。720m周期で間引き、出口・分岐の案内看板と
      // 競合しない疎な密度）
      for (let s = Math.ceil((startS - 360) / 720) * 720 + 360; s < endS; s += 720) {
        if (s < 80 || s > e.length - 80) continue
        if (structureHash(e.id, 201, Math.round(s / 720)) > 0.72) continue
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = lay.wallL[i]
        if (Number.isNaN(wall) || !Number.isNaN(lay.medianL[i])) continue
        this.net.sample(e, s, wall + 2.3, smp)
        const yawF = Math.atan2(-smp.dx, -smp.dz)
        // 筐体（幅4.6m・高さ1.5m・下端は路面から4.9m）と片持ち梁・支柱
        tp.roadsideGear.add(smp.x, smp.y + 5.65, smp.z, Math.atan2(-smp.dz, smp.dx), 0.35, 1.5, 4.6, gearDark)
        this.net.sample(e, s, wall + 0.4, smp)
        tp.roadsideGear.add(smp.x, smp.y + 6.55, smp.z, Math.atan2(-smp.dz, smp.dx), 0.22, 0.22, 4.4, gearGalv)
        this.net.sample(e, s, wall - 0.1, smp)
        tp.roadsideGear.add(smp.x, smp.y + 3.4, smp.z, 0, 0.3, 6.8, 0.3, gearGalv)
        this.net.sample(e, s - 0.2, wall + 2.3, smp)
        tp.vmsFaces.add(smp.x, smp.y + 5.65, smp.z, yawF, 4.3, 1.3, 1)
      }
      // 非常電話（左壁の内側。500m周期で間引き）＋垂直標識
      for (let s = Math.ceil((startS - 250) / 500) * 500 + 250; s < endS; s += 500) {
        if (s < 60 || s > e.length - 60) continue
        if (structureHash(e.id, 202, Math.round(s / 500)) > 0.8) continue
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = lay.wallL[i]
        if (Number.isNaN(wall) || !Number.isNaN(lay.medianL[i])) continue
        this.net.sample(e, s, wall + 0.28, smp)
        tp.roadsideGear.add(smp.x, smp.y + 1.05, smp.z, Math.atan2(-smp.dz, smp.dx), 0.55, 1.1, 0.32, gearRed)
        this.net.sample(e, s - 0.3, wall + 0.28, smp)
        tp.phoneFaces.add(smp.x, smp.y + 1.05, smp.z, Math.atan2(-smp.dx, -smp.dz), 0.42, 0.95, 1)
        this.net.sample(e, s, wall + 0.12, smp)
        tp.roadsideGear.add(smp.x, smp.y + 2.9, smp.z, 0, 0.09, 3.4, 0.09, gearGalv)
        this.net.sample(e, s - 0.08, wall + 0.12, smp)
        tp.phoneFaces.add(smp.x, smp.y + 3.35, smp.z, Math.atan2(-smp.dx, -smp.dz), 0.5, 1.1, 1)
      }
      // キロポスト風小標識（右壁。数値は出さない）
      for (let s = Math.ceil(startS / 100) * 100; s < endS; s += 100) {
        if (s < 40 || s > e.length - 40) continue
        const i = Math.min(e.segmentAt(s), e.pointCount - 2)
        const wall = lay.wallR[i]
        if (Number.isNaN(wall) || !Number.isNaN(lay.medianR[i])) continue
        this.net.sample(e, s, wall - 0.16, smp)
        tp.roadsideGear.add(smp.x, smp.y + 0.85, smp.z, Math.atan2(-smp.dz, smp.dx), 0.08, 1.0, 0.3, gearGalv)
        this.net.sample(e, s - 0.06, wall - 0.16, smp)
        tp.kiloFaces.add(smp.x, smp.y + 1.05, smp.z, Math.atan2(-smp.dx, -smp.dz), 0.26, 0.62, 1)
      }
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
        tp.roadsideGear.add(smp.x, smp.y + 1.5, smp.z, 0, 0.09, 2.2, 0.09, gearGalv)
        this.net.sample(e, s - 0.08, wall - side * 0.18, smp)
        const list = dh > 0 ? tp.curveFacesL : tp.curveFacesR
        list.add(smp.x, smp.y + 2.15, smp.z, Math.atan2(-smp.dx, -smp.dz), 0.95, 0.95, 1)
      }
    }
    // ---- 路面補修デカール（37m周期。基底テクスチャ20m周期とずらす） ----
    if (!tunnel && walk > 0 && (motorway || e.kind === 'trunk' || e.kind === 'primary')) {
      const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
      for (let s = Math.ceil(startS / 37) * 37; s < endS; s += 37) {
        if (!roadPatchAt(e.id, s, motorway)) continue
        const k = Math.round(s / 37)
        const lat = (structureHash(e.id, 301, k) - 0.5) * Math.max(e.width - 3.2, 0.6)
        const len = 3 + structureHash(e.id, 302, k) * 5
        const wid = 1.4 + structureHash(e.id, 303, k) * 1.8
        this.net.sample(e, s, lat, smp)
        const v = 0.82 + structureHash(e.id, 304, k) * 0.3
        tp.roadPatches.add(
          smp.x, smp.y + yOff + 0.02, smp.z, Math.atan2(-smp.dz, smp.dx), len, 1, wid,
          new THREE.Color(v, v, v), Math.atan(smp.grade),
        )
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
        const baseY = motorway ? y + PARAPET : y + (walk > 0 ? 0.15 : 0)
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
            poolSmp.x, poolSmp.y + 0.06, poolSmp.z, Math.atan2(-poolSmp.dz, poolSmp.dx),
            Math.max(lampSpacing, lampStep * 0.6) * 0.95, 1, across, c, Math.atan(poolSmp.grade),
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
          const baseY = y + MEDIAN_CURB
          const poleH = 9.5
          const ry = yaw(i)
          tp.poles.add(px, baseY + poleH / 2, pz, ry, 1.15, poleH, 1.15)
          // 両側の車線へ腕を出し、それぞれに灯具
          for (const dir of [-1, 1]) {
            const arm = 1.5
            const armYaw = Math.atan2(-dir * rzi, dir * rxi)
            tp.arms.add(px + (rxi * arm * dir) / 2, baseY + poleH - 0.06, pz + (rzi * arm * dir) / 2, armYaw, arm + 0.2, 0.08, 0.08)
            tp.heads.add(px + rxi * arm * dir, baseY + poleH, pz + rzi * arm * dir, ry, 0.9, 0.15, 0.42, LAMP_WARM)
          }
        }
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
        if (!Number.isNaN(side > 0 ? lay.medianR[i] : lay.medianL[i])) continue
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
