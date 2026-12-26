/**
 * 道路沿いの小物・街路樹・駐車車両を自動配置する。
 *
 * 自販機・看板・カラーコーン・クッションドラム・バス停・消火栓・ゴミ箱・
 * 電柱と電線・街路樹・植え込み・駐車車両を、道路の種類に応じた密度で
 * 歩道側（駐車車両とコーンは車道の端）に決定的乱数で置く。
 * 店先にも自販機・立て看板・コーンを足す。店データは全域 shops.json を
 * 一括読みせず、1kmタイル（shops/tiles/）を近傍だけ取得してそのタイル分の
 * 店先小物を計画し、離れたら捨てる（pointTiles.ts、docs/development.md L2。
 * manifest が無い旧形式だけ全域JSONを疑似タイルとして読む）。
 *
 * 道路沿いの配置そのものはコンストラクタで全件決めておく（座標の配列だけなので軽い）。
 * 店先小物はデータタイルの増減で影響する内部タイルだけ作り直す。
 * 描画は 300m 四方のタイルごとに InstancedMesh を作り、update() で
 * 近くのタイルだけ作って表示し、遠ざかったタイルは捨てる。
 * 各メッシュは boundingSphere で視錐台・影カメラの両方からカリングされ、
 * 小さい種類ほど短い表示距離（VIEW_DIST）でタイルごと消える。
 * 密度（propDensity / treeDensity）は各配置の「しきい値」と比べて間引くので、
 * setDensity() で作り直せば低画質でも軽く、高画質では全部出る。
 *
 * 電線（G7）: 幹線（trunk / primary / secondary）は5〜7本、生活道路側は3〜5本。
 * 6・7本目と店データ（建物）への引き込み線、碍子・柱上変圧器の金物は
 * 近距離（420m）・中画質以上だけの詳細分（utilityWires.ts）。高速道路を
 * 横切る区間は桁・車両クリアランスを確かめ、当たる区間には張らない。
 */
import * as THREE from 'three'
import { PointTileResident, PointTileSource } from './pointTiles.ts'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { isMedianSide, junctionsOf, roadsideBlock, type Edge, type JunctionData, type RoadNetwork } from '@shutoko/shared'
import type { Terrain } from './Terrain.ts'
import { CALIPER_MARK, buildTrafficModel, paintForType, type ModelName } from '../vehicles/CarFactory.ts'
import {
  PARKED_SHADOW_ALPHA,
  PARKED_SHADOW_LIFT_M,
  PARKED_SHADOW_VIEW_DIST_M,
  parkedContactShadowEnabled,
  parkedContactShadowScale,
} from '../vehicles/vehicleDetailPolicy.ts'
import { buildHedgeGeometries, buildTreeGeometries, pickTreeSpecies, TREE_SPECIES } from './Trees.ts'
import { sideAt, sideProfile } from './Roadside.ts'
import { evenlySpacedPositions } from './lampSpacing.ts'
import { inFrontRect, type FrontDir } from './frontFilter.ts'
import { cachedModelParts, instancedMeshesForParts, type ModelPart } from '../assets/loader.ts'
import { TreeBatch } from './TreeBatch.ts'
import type { ShrubStripInput, ShrubTreeInput } from './shrubPlan.ts'
import {
  BASE_WIRE_COUNT, INSULATOR_POINTS, MAX_BASE_WIRES_PER_TILE, MAX_DETAIL_WIRES_PER_TILE,
  MAX_DROPS_PER_SHOP_TILE, MAX_POLE_HW_PER_TILE, WIRE_DETAIL_VIEW_DIST, WIRE_VIEW_DIST,
  attachmentsFor, cappedCount, clampSagForClearance, detailThreshold, expresswayClearanceOk,
  hasUtilityPoles, pointSegmentDist, poleScaleFor, sagFor, segmentIntersectT,
  serviceDropWanted, transformerVariantFor, wireCountFor,
} from './utilityWires.ts'

export interface PropsOptions {
  net: RoadNetwork
  terrain: Terrain | null
  /** shops.json の URL（店先の小物用。近傍タイルだけ読む。読めなければ道路沿いだけ） */
  shopsUrl: string
  /** 小物の配置密度 0〜1（画質プリセットの propDensity） */
  propDensity: number
  /** 街路樹・植え込みの配置密度 0〜1（画質プリセットの treeDensity） */
  treeDensity: number
}

const TILE = 300
/** 小物が見える距離の上限（update の radius がこれより大きくてもここまで） */
const MAX_RADIUS = 1500

// 配置の種類
const K_VENDING = 0 // 自販機
const K_SIGN = 1 // 立て看板（A型）
const K_POLE_SIGN = 2 // 袖看板（柱つきの縦看板）
const K_CONE = 3 // カラーコーン
const K_DRUM = 4 // クッションドラム
const K_BUS = 5 // バス停（標識柱＋ベンチ）
const K_HYDRANT = 6 // 消火栓
const K_TRASH = 7 // ゴミ箱
const K_POLE = 8 // 電柱
const K_TREE = 9 // 街路樹
const K_HEDGE = 10 // 植え込み
const K_CAR = 11 // 駐車車両（variant = 車種）
const K_POLE_HW = 12 // 電柱の金物（碍子・柱上変圧器。variant = 変圧器の缶の数。近距離・中画質以上だけ）

/** 外部アセット登録キー（assets/registry.ts）。登録があれば手続き生成の代わりに使う */
const PROP_ASSET_KEYS: Record<number, string> = {
  [K_VENDING]: 'prop/vending',
  [K_SIGN]: 'prop/sign',
  [K_POLE_SIGN]: 'prop/pole-sign',
  [K_CONE]: 'prop/cone',
  [K_DRUM]: 'prop/drum',
  [K_BUS]: 'prop/bus-stop',
  [K_HYDRANT]: 'prop/hydrant',
  [K_TRASH]: 'prop/trash',
  [K_POLE]: 'prop/utility-pole',
}

const CAR_MODELS: ModelName[] = ['kei', 'kei-wagon', 'kei-truck', 'kei-van', 'kei-offroad', 'kei-special', 'kei-basic', 'sedan', 'sport-sedan', 'classic-sedan', 'matsuroku', 'compact-sport', 'eco-car', 'compact-car', 'minivan', 'luxury-minivan', 'one-box', 'taxi']

/**
 * 種類ごとの表示距離の上限（m）。update の radius より小さい方までしか出さない。
 * 小さい物は遠くでは数ピクセル以下になるので、タイル単位で早めに消す。
 * 街路樹はシルエットが残るので radius いっぱいまで出す。
 * radius の具体値には依存しない（プリセットを変えても小物の見え方は同じ）。
 */
const VIEW_DIST: Record<number, number> = {
  [K_VENDING]: 500,
  [K_SIGN]: 300,
  [K_POLE_SIGN]: 650,
  [K_CONE]: 250,
  [K_DRUM]: 350,
  [K_BUS]: 550,
  [K_HYDRANT]: 250,
  [K_TRASH]: 300,
  [K_POLE]: 1000,
  [K_TREE]: MAX_RADIUS,
  [K_HEDGE]: 400,
  [K_CAR]: 1000,
  [K_POLE_HW]: WIRE_DETAIL_VIEW_DIST,
}

/** 決定的な 0〜1 の乱数 */
function hash01(a: number, b: number, c: number): number {
  let h =
    Math.imul(a ^ 0x9e3779b9, 2654435761) ^
    Math.imul(b + 0x85ebca6b, 1597334677) ^
    Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/** 座標由来の安定した種（店先小物の乱数用。タイルの到着順・全体の並びに依らない） */
function coordSeed(x: number, z: number): number {
  return (Math.imul(Math.round(x * 100), 2654435761) ^ Math.imul(Math.round(z * 100), 1597334677)) | 0
}

// ---------------------------------------------------------------------------
// 小物のジオメトリ（頂点色つきの低ポリゴン。1種類 = 1ジオメトリ）
// ローカル座標: 原点 = 足元、+Z = 正面（道路を向く側）、+X = 右
// ---------------------------------------------------------------------------

type Col = [number, number, number]
const WHITE: Col = [1, 1, 1]

function paint(geoIn: THREE.BufferGeometry, col: Col): THREE.BufferGeometry {
  // 箱・円柱（インデックスあり）と多面体（なし）を混ぜて merge できるよう揃える
  const geo = geoIn.index ? geoIn.toNonIndexed() : geoIn
  const n = geo.attributes.position.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    arr[i * 3] = col[0]
    arr[i * 3 + 1] = col[1]
    arr[i * 3 + 2] = col[2]
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  geo.deleteAttribute('uv')
  return geo
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, col: Col, ry = 0, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d)
  if (rx) g.rotateX(rx)
  if (ry) g.rotateY(ry)
  g.translate(x, y, z)
  return paint(g, col)
}

function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, col: Col, rz = 0, rx = 0, capped = false): THREE.BufferGeometry {
  // 蓋は見えない所が多いので既定で省く（三角形数を減らす）
  const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1, !capped)
  if (rz) g.rotateZ(rz)
  if (rx) g.rotateX(rx)
  g.translate(x, y, z)
  return paint(g, col)
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)
  if (!g) throw new Error('Props: geometry merge failed')
  return g
}

/** 自販機（本体はインスタンス色で色替え。前面の明るいパネルは夜に光って見える） */
function vendingGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(1.05, 1.85, 0.72, 0, 0.93, 0, WHITE),
    // 前面の商品パネル（明るい。色は本体色に染まる）
    box(0.72, 1.05, 0.04, -0.1, 1.22, 0.37, [1.55, 1.5, 1.42]),
    // 商品の列（暗い点々）
    box(0.64, 0.1, 0.02, -0.1, 1.52, 0.4, [0.25, 0.22, 0.2]),
    box(0.64, 0.1, 0.02, -0.1, 1.24, 0.4, [0.3, 0.24, 0.2]),
    box(0.64, 0.1, 0.02, -0.1, 0.96, 0.4, [0.22, 0.24, 0.28]),
    // 取り出し口と小銭入れ
    box(0.62, 0.34, 0.03, -0.1, 0.42, 0.37, [0.08, 0.08, 0.09]),
    box(0.16, 0.5, 0.03, 0.4, 1.15, 0.37, [0.16, 0.16, 0.18]),
    box(0.16, 0.14, 0.03, 0.4, 1.62, 0.37, [1.3, 1.25, 1.1]),
    // 足元の影になる台
    box(1.12, 0.07, 0.8, 0, 0.035, 0, [0.32, 0.32, 0.33]),
  ]
  return merge(parts)
}

/** A型立て看板 */
function signGeo(): THREE.BufferGeometry {
  const tilt = 0.24
  return merge([
    box(0.62, 0.92, 0.045, 0, 0.47, 0.11, WHITE, 0, -tilt),
    box(0.62, 0.92, 0.045, 0, 0.47, -0.11, [0.92, 0.92, 0.92], 0, tilt),
    // 前面の文字らしい帯
    box(0.5, 0.16, 0.02, 0, 0.72, 0.185, [0.18, 0.18, 0.2], 0, -tilt),
    box(0.5, 0.09, 0.02, 0, 0.5, 0.21, [0.35, 0.35, 0.38], 0, -tilt),
    box(0.5, 0.09, 0.02, 0, 0.34, 0.235, [0.35, 0.35, 0.38], 0, -tilt),
  ])
}

/** 柱つき縦看板（袖看板） */
function poleSignGeo(): THREE.BufferGeometry {
  return merge([
    cyl(0.045, 0.055, 3.1, 6, 0, 1.55, 0, [0.42, 0.44, 0.47]),
    box(0.52, 1.7, 0.14, 0, 2.35, 0, WHITE),
    box(0.4, 0.28, 0.03, 0, 2.85, 0.085, [1.35, 1.32, 1.25]),
    box(0.4, 0.28, 0.03, 0, 2.4, 0.085, [1.2, 1.18, 1.12]),
    box(0.4, 0.28, 0.03, 0, 1.95, 0.085, [1.35, 1.32, 1.25]),
    box(0.4, 0.28, 0.03, 0, 2.85, -0.085, [1.2, 1.18, 1.12]),
    box(0.4, 0.28, 0.03, 0, 2.4, -0.085, [1.35, 1.32, 1.25]),
    box(0.4, 0.28, 0.03, 0, 1.95, -0.085, [1.2, 1.18, 1.12]),
  ])
}

/** カラーコーン */
function coneGeo(): THREE.BufferGeometry {
  return merge([
    box(0.38, 0.035, 0.38, 0, 0.018, 0, [0.85, 0.32, 0.08]),
    cyl(0.035, 0.17, 0.68, 9, 0, 0.37, 0, [0.95, 0.36, 0.09]),
    cyl(0.095, 0.125, 0.16, 9, 0, 0.42, 0, [0.92, 0.92, 0.9]),
  ])
}

/** クッションドラム（黄色に黒帯） */
function drumGeo(): THREE.BufferGeometry {
  return merge([
    cyl(0.3, 0.34, 0.92, 11, 0, 0.46, 0, [0.95, 0.72, 0.1], 0, 0, true),
    cyl(0.325, 0.335, 0.2, 11, 0, 0.62, 0, [0.1, 0.1, 0.11]),
    cyl(0.345, 0.35, 0.16, 11, 0, 0.2, 0, [0.1, 0.1, 0.11]),
    cyl(0.24, 0.3, 0.1, 11, 0, 0.97, 0, [0.9, 0.66, 0.09]),
  ])
}

/** バス停（標識柱＋ベンチ＋小さな屋根） */
function busGeo(): THREE.BufferGeometry {
  return merge([
    cyl(0.04, 0.05, 2.9, 6, -1.15, 1.45, 0, [0.45, 0.47, 0.5]),
    box(0.56, 0.72, 0.05, -1.15, 2.45, 0, [0.16, 0.42, 0.72]),
    box(0.46, 0.16, 0.02, -1.15, 2.62, 0.04, [1.15, 1.15, 1.12]),
    box(0.46, 0.3, 0.02, -1.15, 2.32, 0.04, [0.9, 0.92, 0.95]),
    // ベンチ
    box(1.9, 0.07, 0.42, 0.25, 0.46, 0, [0.45, 0.34, 0.24]),
    box(1.9, 0.3, 0.05, 0.25, 0.72, -0.2, [0.45, 0.34, 0.24]),
    box(0.07, 0.46, 0.36, -0.55, 0.23, 0, [0.3, 0.31, 0.33]),
    box(0.07, 0.46, 0.36, 1.05, 0.23, 0, [0.3, 0.31, 0.33]),
    // 屋根
    cyl(0.035, 0.04, 2.4, 6, -0.7, 1.2, -0.32, [0.45, 0.47, 0.5]),
    cyl(0.035, 0.04, 2.4, 6, 1.2, 1.2, -0.32, [0.45, 0.47, 0.5]),
    box(2.5, 0.06, 1.05, 0.25, 2.42, 0.05, [0.55, 0.6, 0.63], 0, 0.06),
  ])
}

/** 消火栓（赤い地上式） */
function hydrantGeo(): THREE.BufferGeometry {
  return merge([
    cyl(0.13, 0.16, 0.62, 8, 0, 0.31, 0, [0.72, 0.12, 0.1], 0, 0, true),
    cyl(0.1, 0.14, 0.14, 8, 0, 0.69, 0, [0.78, 0.14, 0.11]),
    cyl(0.055, 0.055, 0.12, 6, 0.15, 0.5, 0, [0.55, 0.1, 0.09], Math.PI / 2),
    cyl(0.055, 0.055, 0.12, 6, -0.15, 0.5, 0, [0.55, 0.1, 0.09], Math.PI / 2),
    cyl(0.19, 0.21, 0.08, 8, 0, 0.04, 0, [0.4, 0.4, 0.42]),
  ])
}

/** ゴミ箱 */
function trashGeo(): THREE.BufferGeometry {
  return merge([
    cyl(0.27, 0.23, 0.72, 9, 0, 0.36, 0, WHITE, 0, 0, true),
    cyl(0.3, 0.28, 0.09, 9, 0, 0.76, 0, [0.2, 0.21, 0.22]),
    box(0.3, 0.1, 0.03, 0, 0.58, 0.26, [0.1, 0.1, 0.11]),
  ])
}

/** 電柱（腕木つき。碍子・柱上変圧器は近距離だけの金物 poleHwGeo に分ける） */
function poleGeo(): THREE.BufferGeometry {
  const concrete: Col = [0.52, 0.51, 0.49]
  return merge([
    cyl(0.11, 0.17, 10.5, 7, 0, 5.25, 0, concrete),
    box(1.9, 0.11, 0.11, 0, 9.9, 0, [0.4, 0.4, 0.42]),
    box(1.5, 0.1, 0.1, 0, 9.25, 0, [0.4, 0.4, 0.42]),
    box(1.1, 0.09, 0.09, 0, 8.55, 0, [0.42, 0.42, 0.44]),
    // 足元の黄色い注意帯
    cyl(0.175, 0.185, 0.5, 7, 0, 1.1, 0, [0.85, 0.68, 0.12]),
  ])
}

/**
 * 電柱の金物（G7）。腕木の各取り付け位置の碍子（小さい笠つきの栓）と、
 * 柱上変圧器の缶（variant = 0 / 1 / 2 缶）。電柱と同じ位置・向き・倍率で
 * 別インスタンスとして置き、近距離・中画質以上だけ出す（K_POLE_HW）。
 * 遠方では缶も碍子も数ピクセル以下なので、電柱本体からは外してある。
 */
function poleHwGeo(cans: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  for (const [ox, oy] of INSULATOR_POINTS) {
    // 碍子: 腕木の上に立つ栓と笠（電線はこの少し上に来る）
    parts.push(cyl(0.035, 0.045, 0.17, 5, ox, oy + 0.1, 0, [0.62, 0.6, 0.58]))
    parts.push(cyl(0.08, 0.055, 0.06, 6, ox, oy + 0.16, 0, [0.5, 0.48, 0.46]))
  }
  // 柱上変圧器（円筒の缶。2缶は腕木方向の両側に並ぶ）
  const canAt = (x: number) => {
    parts.push(cyl(0.34, 0.34, 0.95, 8, x, 8.0, 0, [0.46, 0.48, 0.5], 0, 0, true))
    parts.push(cyl(0.36, 0.36, 0.08, 9, x, 8.5, 0, [0.38, 0.4, 0.42]))
    // 缶の上のブッシング（小さい碍子3つ）
    for (const bx of [-0.16, 0, 0.16]) parts.push(cyl(0.03, 0.04, 0.16, 5, x + bx, 8.62, 0, [0.55, 0.53, 0.5]))
    // 支持金物
    parts.push(box(0.72, 0.07, 0.07, x, 7.48, 0, [0.4, 0.4, 0.42]))
  }
  if (cans >= 1) canAt(0.48)
  if (cans >= 2) canAt(-0.48)
  return merge(parts)
}

/**
 * 駐車車両のジオメトリ。既存 CarFactory のボディ・ガラス・ライトを流用し、
 * タイヤだけ簡易な円柱を足して1つにまとめる（インスタンス色 = 塗装色）。
 * CarFactory は world から import しても循環しない（vehicles → shared のみ）。
 */
function parkedCarGeo(model: ModelName): THREE.BufferGeometry {
  const car = buildTrafficModel(model)
  const parts: THREE.BufferGeometry[] = []
  // ヘッドライトは駐車中は消えているので付けない（塗装色に染まるのも防ぐ）
  for (const src of [car.body, car.glass, car.rearGlass, car.lights]) {
    if (src.attributes.position.count === 0) continue
    const g0 = src.clone()
    const g = g0.index ? g0.toNonIndexed() : g0
    g.deleteAttribute('uv')
    g.deleteAttribute('smoke') // ライトだけにある「スモークテールか」の印（駐車車両は使わない）
    if (!g.attributes.color) paint(g, [0.1, 0.1, 0.11])
    else if (src === car.body) {
      // ブレーキキャリパー（印の色の所）は簡易なタイヤの中に隠れるので、タイヤと同じ暗い色にしておく
      const col = g.attributes.color
      for (let i = 0; i < col.count; i++) {
        if (Math.abs(col.getX(i) - CALIPER_MARK.r) + Math.abs(col.getY(i) - CALIPER_MARK.g) + Math.abs(col.getZ(i) - CALIPER_MARK.b) < 0.01) col.setXYZ(i, 0.05, 0.05, 0.055)
      }
    }
    parts.push(g)
  }
  for (const c of car.wheelCenters) {
    // G9: 近くで見たときのタイヤ／ホイール。トレッド帯・サイドウォール・
    // リム・スポークを焼き込んだ同心円柱で分ける（形状は車種ごとに
    // 作り置きを共有するので、台数が増えても描画命令は増えない）
    const tyre = new THREE.CylinderGeometry(car.wheelRadius, car.wheelRadius, 0.22, 20)
    tyre.rotateX(Math.PI / 2)
    tyre.translate(c.x, car.wheelRadius, c.z)
    parts.push(paint(tyre, [0.035, 0.035, 0.04]))
    // サイドウォール（トレッドより一段明るい帯）
    const sidewall = new THREE.CylinderGeometry(car.wheelRadius * 0.82, car.wheelRadius * 0.82, 0.232, 20)
    sidewall.rotateX(Math.PI / 2)
    sidewall.translate(c.x, car.wheelRadius, c.z)
    parts.push(paint(sidewall, [0.09, 0.09, 0.095]))
    // リムとハブ
    const rim = new THREE.CylinderGeometry(car.wheelRadius * 0.58, car.wheelRadius * 0.58, 0.238, 16)
    rim.rotateX(Math.PI / 2)
    rim.translate(c.x, car.wheelRadius, c.z)
    parts.push(paint(rim, [0.32, 0.33, 0.35]))
    const hub = new THREE.CylinderGeometry(car.wheelRadius * 0.2, car.wheelRadius * 0.2, 0.245, 10)
    hub.rotateX(Math.PI / 2)
    hub.translate(c.x, car.wheelRadius, c.z)
    parts.push(paint(hub, [0.45, 0.46, 0.48]))
    // スポーク5本（リムの上へ少しだけ出す）
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.BoxGeometry(car.wheelRadius * 0.95, car.wheelRadius * 0.17, 0.242)
      spoke.rotateZ((i / 5) * Math.PI * 2)
      spoke.translate(c.x, car.wheelRadius, c.z)
      parts.push(paint(spoke, [0.42, 0.43, 0.45]))
    }
  }
  return merge(parts)
}

// 種類ごとのインスタンス色の候補
const TINTS: Record<number, THREE.Color[]> = {
  [K_VENDING]: [0xc0272d, 0x1d5fae, 0xe8e8e6, 0x1a7a4a, 0xe86a10, 0x24304a, 0x7a2e6e].map((c) => new THREE.Color(c)),
  [K_SIGN]: [0xf2ead8, 0x2e2e33, 0xa03c26, 0x1d4e9e, 0xf5c542, 0xe8e8e6].map((c) => new THREE.Color(c)),
  [K_POLE_SIGN]: [0xc8102e, 0x1d4e9e, 0x1a7a4a, 0xe86a10, 0xf2f2ee, 0x7a2e22].map((c) => new THREE.Color(c)),
  [K_TRASH]: [0x2e4a3a, 0x3a3f45, 0x5a4a32, 0x24304a].map((c) => new THREE.Color(c)),
  [K_TREE]: [0xffffff, 0xeef5e2, 0xe2efd2, 0xf5ecd2, 0xe4f0e6].map((c) => new THREE.Color(c)),
  [K_HEDGE]: [0xffffff, 0xeaf2de, 0xdfeccf].map((c) => new THREE.Color(c)),
}

// ---------------------------------------------------------------------------
// 配置データ（構造体配列。タイルごとに並べ替えて持つ）
// ---------------------------------------------------------------------------

interface Placements {
  x: number[]
  y: number[]
  z: number[]
  yaw: number[]
  scale: number[]
  /** 0〜1。密度がこれより大きければ表示 */
  threshold: number[]
  kind: number[]
  variant: number[]
  /**
   * 街路樹の樹冠が広がってよい半径（m。幹から車道の縁まで）。これを超えないよう横幅を絞る。
   * 街路樹以外は Infinity
   */
  clear: number[]
}

function emptyPlacements(): Placements {
  return { x: [], y: [], z: [], yaw: [], scale: [], threshold: [], kind: [], variant: [], clear: [] }
}

/**
 * 樹冠を絞ってよい下限（元の幅に対する割合）。これより細くしないと車道に出てしまう所には植えない
 * （棒のような木になるため。歩道の狭い道・歩道のない道には街路樹は無いのが普通）
 */
const MIN_CROWN_FACTOR = 0.45

/** 形状（複数可）の、原点を通る縦軸から一番遠い頂点までの水平距離（樹冠の半径） */
function crownRadiusOf(geos: THREE.BufferGeometry[]): number {
  let r = 0
  for (const g of geos) {
    const pos = g.attributes.position
    if (!pos) continue
    const start = g.drawRange.start
    const end = Math.min(pos.count, g.index ? pos.count : start + (Number.isFinite(g.drawRange.count) ? g.drawRange.count : pos.count))
    for (let i = g.index ? 0 : start; i < end; i++) r = Math.max(r, Math.hypot(pos.getX(i), pos.getZ(i)))
  }
  return r
}

/** 店先小物1件（由来データタイル付き。タイル破棄でまとめて取り除く） */
interface ShopProp {
  kind: number
  x: number
  y: number
  z: number
  yaw: number
  scale: number
  threshold: number
  variant: number
  clear: number
  /** 座標由来の安定した種（色味等の個体差用。全体の並び順に依らない） */
  seed: number
  /** 由来データタイルのキー（pointTiles.ts） */
  src: string
}

/** buildTile が扱う配置1件（道路沿い＝構造体配列、店先＝ShopProp を揃えた形） */
interface BuildItem {
  kind: number
  variant: number
  x: number
  y: number
  z: number
  yaw: number
  scale: number
  clear: number
  seed: number
}

/** 電線1区間のレコード長（Props.wires / ShopDrop.rec 共通） */
const WIRE_STRIDE = 9

/** 引き込み線1本（由来データタイルと内部300mタイル付き） */
interface ShopDrop {
  tile: number
  /** [x1,y1,z1,x2,y2,z2,threshold,sag,detail]（detail は常に1） */
  rec: number[]
}

/** 引き込み線の相手になる電柱1本 */
interface PoleRef {
  x: number
  y: number
  z: number
  scale: number
  threshold: number
  idx: number
}

/** 高速道路の区間1つ（クリアランス判定用。seen は問い合わせごとの重複除け） */
interface MotorwaySeg {
  ax: number
  ay: number
  az: number
  bx: number
  by: number
  bz: number
  halfWidth: number
  seen: number
}

interface Tile {
  key: string
  cx: number
  cz: number
  group: THREE.Group | null
  /** TreeBatch に置いた木のハンドル（外部モデルの街路樹のとき） */
  trees: number[]
  /** 木を表示中か（変わったときだけ TreeBatch に伝える） */
  treesVisible: boolean
}

export class Props {
  readonly group = new THREE.Group()

  /**
   * 低木・植栽帯（G10、Shrubs.ts）への入力。配置計画で実際に植えた
   * 街路樹（樹冠が収まらず植えなかった木・交差点等で落とした木は含まない）と、
   * 植樹帯（plant>=0.9）が続く区間を記録する。K12 の緑マス区間
   * （盛土法面・高架下・敷地境界・河川敷。context つき）も同じ配列に入る。
   * addEdges で増え、evictFar で遠方分が減る。Game が Shrubs へ
   * setInputs / addInputs で渡す
   */
  readonly shrubTrees: ShrubTreeInput[] = []
  readonly shrubStrips: ShrubStripInput[] = []

  private net: RoadNetwork
  /** 交差点の形（道路沿いの物を交差点の中に置かないため） */
  private junctions: JunctionData | null = null
  private terrain: Terrain | null
  private propDensity: number
  private treeDensity: number
  private disposed = false

  private place: Placements = emptyPlacements()
  /**
   * 電線の区間 [x1,y1,z1,x2,y2,z2,threshold,sag,detail] の並び（WIRE_STRIDE 刻み）。
   * detail=1 は6・7本目（近距離・中画質以上だけ。threshold にも下限が敷いてある）
   */
  private wires: number[] = []
  /** 店データ（建物）への引き込み線。データタイル由来で、タイル破棄でまとめて消える */
  private shopDropsBySrc = new Map<string, ShopDrop[]>()
  private shopDropsByTile = new Map<number, ShopDrop[]>()
  /** 引き込み線の相手探し用の電柱格子（配置が変わったら作り直す） */
  private poleGrid: Map<string, PoleRef[]> | null = null
  /** 高速道路の区間格子（電線が桁・車両クリアランスに当たる区間を避けるため） */
  private motorwayGrid: Map<string, MotorwaySeg[]> | null = null
  private motorwayIndexed = new Set<number>()
  private motorwayQuery = 0
  /**
   * タイルキー → そのタイルの配置添字 / 電線オフセット（添字の昇順）。
   * 全配置を1本に並べて範囲で引く形だと、走行中の詳細エッジ追加の
   * たびに全件の並べ替えと範囲表の作り直しが要る。タイル別リストなら
   * 追加分を末尾に足すだけで済み、タイル内の並びも従来と同じになる
   */
  private tilePlaces = new Map<number, number[]>()
  private tileWires = new Map<number, number[]>()

  private tiles = new Map<string, Tile>()
  private lastX = 0
  private lastZ = 0
  private lastRadius = 0
  private front: FrontDir | null = null
  private hasUpdated = false
  /** 時間切れで作り残したタイルがある（次の update で続きを作る） */
  private pendingBuild = false
  /** buildTile の配置アイテムの再利用プール（生成は同期で、保持しない） */
  private itemPool: BuildItem[] = []
  /** update の再入深さ（タイル破棄→作り直し要求で update を重ねないため） */
  private updateDepth = 0
  /** 店データの近傍タイル常駐（shopsUrl が無ければ null） */
  private shopResident: PointTileResident<{ shops: { x: number; z: number; k: number; name: string }[] }> | null = null
  /** データタイルキー → そのタイル由来の店先小物 */
  private shopPropsBySrc = new Map<string, ShopProp[]>()
  /** 内部300mタイルキー → そのタイルの店先小物 */
  private shopPropsByTile = new Map<number, ShopProp[]>()
  /** 一番近い道路を探す格子（net から1回だけ作って使い回す） */
  private roadGrid: Map<string, { x: number; z: number; dx: number; dz: number }[]> | null = null
  private plannedEdges = new Set<number>()

  private geos: THREE.BufferGeometry[] = []
  private treeGeos: THREE.BufferGeometry[] = []
  /** 樹種ごとの樹冠の半径（m。拡大前） */
  private crownRadius: number[] = []
  /** 外部モデルの街路樹（登録・読み込み済みなら全タイルまとめて描く。無ければ null で手続き生成） */
  private treeBatch: TreeBatch | null = null
  /** buildTile が置いた木のハンドルの受け渡し用 */
  private builtTrees: number[] = []
  private hedgeGeos: THREE.BufferGeometry[] = []
  private carGeos: THREE.BufferGeometry[] = []
  /** 駐車車両の車種ごとの全長・全幅（G9 接地影の大きさ用） */
  private carDims: { length: number; width: number }[] = []
  /**
   * G9: 駐車車両の接地影（blob クアッド）。タイルごとに車種をまたいで
   * 1つの InstancedMesh にまとめるので、増える描画命令はタイルあたり
   * 最大1回。形状・マテリアルは全タイルで共有する
   */
  private parkedShadowGeo = (() => {
    const g = new THREE.PlaneGeometry(1, 1)
    g.rotateX(-Math.PI / 2)
    return g
  })()
  private parkedShadowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    uniforms: { uAlpha: { value: PARKED_SHADOW_ALPHA } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uAlpha;
      varying vec2 vUv;
      void main() {
        float d = length((vUv - 0.5) * 2.0);
        float a = smoothstep(1.0, 0.3, d);
        gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * uAlpha);
      }`,
  })
  /** 電柱の金物（変圧器の缶の数 0 / 1 / 2 ごと） */
  private poleHwGeos: THREE.BufferGeometry[] = []
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.08, envMapIntensity: 0.7 })
  private leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, envMapIntensity: 0.35 })
  private carMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.25, envMapIntensity: 1.1 })
  // 電線は不透明にする（透明パスでの描画順・オーバードローを避ける。色は元の半透明を焼き込んだ濃さ）
  private wireMat = new THREE.LineBasicMaterial({ color: 0x24262b })

  constructor(opts: PropsOptions) {
    // 自販機前面・袖看板パネル等は「夜に光って見える」意図で頂点色が1を超えている。
    // 拡散色だけだと夜に沈むため、1を超えた分だけ小さな発光に変換する
    // （最大でも約0.12でブルーム閾値には届かず、白飛びしない。夜判定の配線は不要）
    this.mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        // vColor は vec4（three.js の color_pars_fragment）。vec3 の発光へ足すため .rgb で受ける
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += max(vColor.rgb - 1.0, 0.0) * 0.22;',
      )
    }
    this.mat.customProgramCacheKey = () => 'props-glow'
    this.net = opts.net
    this.terrain = opts.terrain
    this.propDensity = clamp01(opts.propDensity)
    this.treeDensity = clamp01(opts.treeDensity)
    this.geos = [
      vendingGeo(), signGeo(), poleSignGeo(), coneGeo(), drumGeo(), busGeo(),
      hydrantGeo(), trashGeo(), poleGeo(),
    ]
    this.treeGeos = buildTreeGeometries()
    this.treeBatch = TreeBatch.tryCreate(
      TREE_SPECIES.map((_, v) => cachedModelParts(`tree/${v}`, 'tree/default')),
      true,
    )
    if (this.treeBatch) {
      // 濡れ路面の反射（G3）で街路樹だけを映すための印
      this.treeBatch.object.userData.wetReflect = 'tree'
      this.group.add(this.treeBatch.object)
    }
    // 樹種ごとの樹冠の半径（外部モデルは LOD0・LOD1 の大きい方、手続き生成はその形状から）
    this.crownRadius = TREE_SPECIES.map((_, v) => {
      const parts = cachedModelParts(`tree/${v}`, 'tree/default')
      if (parts) return crownRadiusOf(parts.filter((pt) => pt.lod <= 1).map((pt) => pt.geometry))
      return crownRadiusOf([this.treeGeos[v]])
    })
    this.poleHwGeos = [poleHwGeo(0), poleHwGeo(1), poleHwGeo(2)]
    this.hedgeGeos = buildHedgeGeometries()
    this.carGeos = CAR_MODELS.map(parkedCarGeo)
    this.carDims = CAR_MODELS.map((name) => {
      const car = buildTrafficModel(name)
      return { length: car.length, width: car.width }
    })
    this.planRoadside()
    this.reindex()
    if (opts.shopsUrl) {
      // 店先小物は近傍のデータタイルだけ常駐させる（update で駆動する）
      this.shopResident = new PointTileResident(
        PointTileSource.for(opts.shopsUrl),
        (key, data) => this.addShopTile(key, data),
        (key) => this.removeShopTile(key),
      )
    }
  }

  // ------------------------------------------------------------- 配置計画

  /** 置けたら true（交差点・中央分離帯・車道の上では置かず false。G10 の入力記録で使う） */
  private add(kind: number, x: number, y: number, z: number, yaw: number, scale: number, threshold: number, variant = 0, clear = Infinity, sink?: ShopProp[], src = ''): boolean {
    // 交差点の床と横断歩道の上には何も置かない（道路がぶつかる所には歩道も電柱もない）
    if (this.junctions?.contains(x, z, 0.6)) return false
    // 中央分離帯（交差点の中のその延長も）と、ほかの道路の車道の上にも置かない。
    // コーン・ドラム・駐車車両は自分の道路の車道の端に置く物なので、車道の上かは見ない
    const block = roadsideBlock(this.net, x, z)
    if (block === 'median' || (block === 'road' && kind !== K_CONE && kind !== K_DRUM && kind !== K_CAR)) return false
    if (sink) {
      // 店先小物（データタイル単位で増減する分）
      sink.push({ kind, x, y, z, yaw, scale, threshold, variant, clear, seed: coordSeed(x, z), src })
      return true
    }
    const p = this.place
    p.x.push(x); p.y.push(y); p.z.push(z); p.yaw.push(yaw)
    p.scale.push(scale); p.threshold.push(threshold); p.kind.push(kind); p.variant.push(variant)
    p.clear.push(clear)
    return true
  }

  /**
   * 街路樹を置く。幹から車道の縁までの距離 clear に樹冠が収まるよう、置くときに横幅を絞る。
   * 絞りすぎて棒のようになる所（MIN_CROWN_FACTOR 未満）には植えない
   */
  private addTree(x: number, y: number, z: number, yaw: number, scale: number, threshold: number, variant: number, clear: number): boolean {
    const r = this.crownRadius[variant] ?? 3
    if (r > 0 && clear / r < MIN_CROWN_FACTOR) return false
    return this.add(K_TREE, x, y, z, yaw, scale, threshold, variant, clear)
  }

  /** 歩道の幅の目安（textures.ts の sidewalkWidth と合わせる） */
  private walkWidth(e: Edge): number {
    switch (e.kind) {
      case 'trunk': return 2.4
      case 'primary': return 2.2
      case 'secondary': return 1.9
      case 'tertiary': return 1.4
      case 'residential': return e.width >= 7 ? 0.8 : 0
      default: return 0
    }
  }

  /**
   * K12 緑マスの文脈つき区間を shrubStrips へ記録する（配置は shrubPlan）。
   * - 盛土法面: 路面が地形より1.1〜7.5m高く、その側へ斜面が落ちる区間
   * - 高架下: 高速道路（橋梁含む）が地形より4.2m以上高い区間の桁下の縁
   * - 河川敷: 一般道の橋（3m以上）の橋下の土手（地上に道路が無い所だけ）
   * - 敷地境界: setback 実測で歩道が3.2m以上広く植樹帯の無い側の、
   *   歩道の奥（敷地の境目）。全ての敷地に生垣があるわけではないので
   *   エッジ・側ごとに決定的に半分だけ採用する
   * 地上の道路・交差点の床に重なる区間は、区間中心と両端の探針
   * （roadsideBlock / junctions.contains）で落として区間を分ける。
   * 中央分離帯の側は上下線で二重になるため対象外。生活道路・施設内道路は
   * 対象外（法面・境界の推定が当てはまらず、計画コストも抑える）。
   * 高さは地形グリッドとの差からの推定で、実測の法面・桁下ではない。
   */
  private planGreenMasses(e: Edge, J: JunctionData): void {
    if (e.tunnel || e.length < 28) return
    const major = e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary'
    if (e.kind !== 'motorway' && !e.bridge && !major && e.kind !== 'tertiary') return
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const hw = e.width / 2
    const rs = { plant: 0, walk: 0 }
    type Cand = {
      context: 'embankment' | 'viaduct' | 'boundary' | 'riverside'
      centerLat: number; width: number; clear: number; y: number; dropY: number
    }
    for (const side of [-1, 1]) {
      if (isMedianSide(J, e, side)) continue
      const boundaryGate = hash01(e.id, 91, side < 0 ? 0 : 1) < 0.5
      const custom = !e.bridge && e.kind !== 'motorway' && boundaryGate
        ? sideProfile(this.net, e, side)
        : null
      let run: (Cand & {
        s0: number; s1: number; n: number; dirX: number; dirZ: number
        widthSum: number; clearSum: number; ySum: number; dropSum: number; latSum: number
      }) | null = null
      const flush = () => {
        if (!run) return
        const length = run.s1 - run.s0 + 9
        if (length >= (run.context === 'boundary' ? 14 : 18)) {
          this.net.sample(e, (run.s0 + run.s1) / 2, run.latSum / run.n, smp)
          this.shrubStrips.push({
            x: smp.x, y: run.ySum / run.n, z: smp.z,
            dirX: smp.dx, dirZ: smp.dz,
            length, width: run.widthSum / run.n, clear: run.clearSum / run.n,
            outX: side * -smp.dz, outZ: side * smp.dx,
            context: run.context, dropY: run.dropSum / run.n,
          })
        }
        run = null
      }
      for (let s = 7; s <= e.length - 7; s += 9) {
        this.net.sample(e, s, 0, smp)
        const roadY = smp.y
        const dirX = smp.dx, dirZ = smp.dz
        const groundC = this.terrain ? this.terrain.sample(smp.x, smp.z) : null
        const elev = groundC !== null ? roadY - groundC : 0
        let cand: Cand | null = null
        if (this.terrain && groundC !== null && (e.kind === 'motorway' || e.bridge) &&
            elev >= (e.kind === 'motorway' ? 4.2 : 3.0) && hw >= 2.2) {
          // 桁下の縁（デッキの内側1m）。地上の道路が無いことは下の探針で確かめる
          const centerLat = side * (hw - 1.0)
          this.net.sample(e, s, centerLat, smp)
          cand = {
            context: e.kind === 'motorway' ? 'viaduct' : 'riverside',
            centerLat, width: 2.0, clear: 1.15,
            y: this.terrain.sample(smp.x, smp.z), dropY: 0,
          }
        } else if (this.terrain && groundC !== null && !e.bridge && elev >= 1.1 && elev <= 7.5) {
          const runW = Math.min(5.5, Math.max(1.6, elev * 1.4))
          this.net.sample(e, s, side * (hw + 0.35 + runW), smp)
          const groundToe = this.terrain.sample(smp.x, smp.z)
          this.net.sample(e, s, side * (hw + 0.3), smp)
          const groundShoulder = this.terrain.sample(smp.x, smp.z)
          // その側へ実際に斜面が落ちている所だけ（切土・擁壁側には置かない）
          if (roadY - groundToe >= 1.0 && groundShoulder <= roadY - 0.45) {
            cand = {
              context: 'embankment',
              centerLat: side * (hw + 0.35 + runW / 2), width: runW,
              clear: 0.35 + runW / 2, y: (roadY + groundToe) / 2,
              dropY: (roadY - groundToe) * 0.92,
            }
          }
        }
        if (!cand && custom && elev < 1.1) {
          sideAt(this.net, e, side, s, rs)
          if (rs.plant < 0.9 && rs.walk >= 3.2) {
            cand = {
              context: 'boundary',
              centerLat: side * (hw + rs.walk - 0.55), width: 1.1,
              clear: rs.walk - 0.55, y: roadY + 0.15, dropY: 0,
            }
          }
        }
        if (cand) {
          // 地上の道路・交差点の床に重なるなら落とす（中心と両端の探針）
          for (const lat of [cand.centerLat, cand.centerLat - side * (cand.width / 2 - 0.1), cand.centerLat + side * (cand.width / 2 - 0.1)]) {
            this.net.sample(e, s, lat, smp)
            if (J.contains(smp.x, smp.z, 0.5) || roadsideBlock(this.net, smp.x, smp.z)) {
              cand = null
              break
            }
          }
        }
        if (!cand) { flush(); continue }
        if (run && (run.context !== cand.context || s - run.s0 > 54 ||
            dirX * run.dirX + dirZ * run.dirZ < 0.94)) flush()
        if (!run) {
          run = {
            ...cand, s0: s, s1: s, n: 0, dirX, dirZ,
            widthSum: 0, clearSum: 0, ySum: 0, dropSum: 0, latSum: 0,
          }
        }
        run.s1 = s
        run.n++
        run.widthSum += cand.width
        run.clearSum += cand.clear
        run.ySum += cand.y
        run.dropSum += cand.dropY
        run.latSum += cand.centerLat
      }
      flush()
    }
  }

  private planRoadside(only?: Edge[]): void {
    const smp = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    const J = junctionsOf(this.net)
    this.junctions = J
    for (const e of only ?? this.net.edges) {
      if (this.plannedEdges.has(e.id)) continue
      this.plannedEdges.add(e.id)
      // K12: 高速・橋梁も対象になる緑マスは、通常の沿道計画の除外より前に記録する
      this.planGreenMasses(e, J)
      if (e.kind === 'motorway' || e.tunnel || e.bridge || e.length < 18) continue
      // 交差点の中に丸ごと入っている道路（床として描く）には置かない
      if (J.trimStart[e.id] + J.trimEnd[e.id] >= e.length - 1) continue
      // 上下線が分かれた道路の中央分離帯の側には置かない（反対側に置く。両側とも分離帯なら置かない = 0）
      const pickSide = (side: number) => (isMedianSide(J, e, side) ? (isMedianSide(J, e, -side) ? 0 : -side) : side)
      const hw = e.width / 2
      const walk = this.walkWidth(e)
      const major = e.kind === 'trunk' || e.kind === 'primary' || e.kind === 'secondary'
      const margin = Math.min(9, e.length * 0.22)
      // 歩道の形（広い歩道・植樹帯がある側は Roadside.ts の幅。植樹帯の外側の歩道に置く）
      const rs = { plant: 0, walk: 0 }
      const custom = [sideProfile(this.net, e, -1), sideProfile(this.net, e, 1)]
      // 歩道側に置くときの横位置（s の所の歩道の、車道寄り）
      const sideLat = (side: number, extra: number, s: number) => {
        if (!custom[side < 0 ? 0 : 1]) return side * (hw + (walk > 0 ? Math.min(walk - 0.45, 0.7 + extra) : 0.75 + extra))
        sideAt(this.net, e, side, s, rs)
        return side * (hw + Math.max(rs.plant, 0.15) + Math.min(rs.walk - 0.45, 0.7 + extra))
      }
      // 高さ（幹線の歩道と、広い歩道は立体なので 0.15m 上）
      let raised = major && walk > 0
      const baseY = (x: number, z: number, roadY: number) => {
        const up = raised ? 0.15 : 0
        let y = roadY + up
        if (this.terrain) {
          const gy = this.terrain.sample(x, z)
          // 擁壁や盛土で大きくずれる所では路面の高さに寄せる（浮き・埋まり防止）
          y = Math.min(Math.max(gy + up, roadY - 0.6), roadY + 1.0)
        }
        return y
      }
      const setSide = (side: number) => {
        raised = (major && walk > 0) || !!custom[side < 0 ? 0 : 1]
      }
      // 自転車通行帯（植樹帯のある区間の車道左端1m）が出ている所か。
      // その上に駐車車両・コーン・ドラムを置くと自転車 MOB が突っ込んで見えるため置かない
      const bikeLaneAt = (side: number, s: number) => {
        if (!custom[side < 0 ? 0 : 1] || (side > 0 && e.oneway)) return false
        sideAt(this.net, e, side, s, rs)
        return rs.plant > 0.15
      }
      const faceRoadYaw = (side: number, dx: number, dz: number) => {
        // 右方向 = (-dz, dx)。正面(+Z)を道路中心へ向ける
        const fx = side * dz
        const fz = -side * dx
        return Math.atan2(fx, fz)
      }

      // ---- 小物（自販機・看板・バス停など） ----
      const propStep = major ? 21 : e.kind === 'tertiary' ? 19 : e.kind === 'residential' ? 17 : 26
      const propRate = major ? 0.52 : e.kind === 'tertiary' ? 0.46 : e.kind === 'residential' ? 0.4 : 0.16
      for (let s = margin + hash01(e.id, 1, 0) * propStep; s < e.length - margin; s += propStep) {
        const slot = Math.round(s / propStep)
        if (hash01(e.id, 2, slot) > propRate) continue
        const side = pickSide(hash01(e.id, 3, slot) < 0.5 ? -1 : 1)
        if (!side) continue
        const pick = hash01(e.id, 4, slot)
        const threshold = hash01(e.id, 5, slot)
        setSide(side)
        this.net.sample(e, s, 0, smp)
        const yawFace = faceRoadYaw(side, smp.dx, smp.dz)
        const yawAlong = Math.atan2(-smp.dz, smp.dx)
        const placeAt = (kind: number, lat: number, yaw: number, scale = 1, ds = 0, variant = 0) => {
          this.net.sample(e, s + ds, lat, smp)
          this.add(kind, smp.x, baseY(smp.x, smp.z, smp.y), smp.z, yaw, scale, threshold, variant)
        }
        if (pick < 0.2) {
          placeAt(K_VENDING, sideLat(side, hash01(e.id, 6, slot) * 0.5, s), yawFace, 0.95 + hash01(e.id, 7, slot) * 0.12)
        } else if (pick < 0.38) {
          placeAt(K_SIGN, sideLat(side, 0.1, s), yawFace + (hash01(e.id, 6, slot) - 0.5) * 0.5)
        } else if (pick < 0.48) {
          placeAt(K_POLE_SIGN, sideLat(side, 0.55, s), yawAlong + Math.PI / 2)
        } else if (pick < 0.6) {
          if (bikeLaneAt(side, s)) continue
          // コーンは車道の端に2〜4個並ぶ（工事・駐車場の入口風）
          const n = 2 + Math.floor(hash01(e.id, 6, slot) * 3)
          for (let i = 0; i < n; i++) {
            placeAt(K_CONE, side * Math.max(hw - 0.45, 0.8), yawAlong, 1, (i - (n - 1) / 2) * 2.6)
          }
        } else if (pick < 0.66) {
          if (bikeLaneAt(side, s)) continue
          placeAt(K_DRUM, side * Math.max(hw - 0.5, 0.8), yawAlong)
        } else if (pick < 0.76 && e.kind !== 'residential' && e.kind !== 'service') {
          placeAt(K_BUS, sideLat(side, 0.35, s), yawFace)
        } else if (pick < 0.87) {
          placeAt(K_HYDRANT, sideLat(side, -0.25, s), yawFace)
        } else {
          placeAt(K_TRASH, sideLat(side, 0.15, s), yawFace)
        }
      }

      // ---- 街路樹・植え込み ----
      const treeStep = major ? 16 : e.kind === 'tertiary' ? 20 : e.kind === 'residential' ? 29 : 0
      if (treeStep > 0) {
        const treeRate = major ? 0.58 : e.kind === 'tertiary' ? 0.36 : 0.2
        for (let s = margin + hash01(e.id, 11, 0) * treeStep; s < e.length - margin; s += treeStep) {
          const slot = Math.round(s / treeStep)
          if (hash01(e.id, 12, slot) > treeRate) continue
          const side = pickSide(hash01(e.id, 13, slot) < 0.5 ? -1 : 1)
          if (!side) continue
          const threshold = hash01(e.id, 14, slot)
          setSide(side)
          let lat = side * (hw + (walk > 0 ? Math.max(walk - 0.75, 0.65) : 0.95))
          if (custom[side < 0 ? 0 : 1]) {
            sideAt(this.net, e, side, s, rs)
            // 植樹帯のある所は下の「植樹帯の並木」が植えるので、ここでは植えない
            if (rs.plant > 0) continue
            lat = side * (hw + 0.15 + Math.max(rs.walk - 0.75, 0.65))
          }
          this.net.sample(e, s, lat, smp)
          const y = baseY(smp.x, smp.z, smp.y)
          if (hash01(e.id, 15, slot) < 0.22) {
            const variant = Math.floor(hash01(e.id, 18, slot) * this.hedgeGeos.length)
            this.add(K_HEDGE, smp.x, y, smp.z, Math.atan2(-smp.dz, smp.dx), 0.9 + hash01(e.id, 16, slot) * 0.5, threshold, variant)
          } else {
            // 樹種は道路の区間（約140m）ごとに揃える（街路樹は同種が並ぶのが実物らしい）。
            // 両側も同じ樹種にして、区間が変わると樹種も変わる
            const segment = Math.floor(s / 140)
            const variant = pickTreeSpecies(hash01(e.id, 19, segment))
            const scale = 0.82 + hash01(e.id, 17, slot) * 0.45
            // 樹冠は幹から車道の縁（|lat| - 車道の半幅）までに収める
            const clear = Math.abs(lat) - hw
            if (this.addTree(smp.x, y, smp.z, hash01(e.id, 16, slot) * Math.PI * 2, scale, threshold, variant, clear)) {
              // G10: 実際に植えた木だけを低木の寄せ植え入力に記録する。
              // out は車道から歩道へ向かう向き（右方向 (-dz, dx) に side を掛けたもの）
              this.shrubTrees.push({
                x: smp.x, y, z: smp.z, species: variant, habitat: 'street', clear,
                outX: side * -smp.dz, outZ: side * smp.dx, dirX: smp.dx, dirZ: smp.dz, scale,
              })
            }
          }
        }
      }

      // ---- 植樹帯の並木（植樹帯の真ん中に 9m おき。間に植え込み） ----
      for (const side of [-1, 1]) {
        if (!custom[side < 0 ? 0 : 1]) continue
        setSide(side)
        // G10: plant>=0.9 が続く区間を植栽帯の入力として蓄積する。
        // 曲がり（向きの変化）と長さ（約45m）で区切って道路の曲線に沿わせる
        let run: {
          s0: number; s1: number; plantSum: number; n: number
          dirX: number; dirZ: number; avoid: { x: number; z: number }[]
        } | null = null
        const flushRun = () => {
          if (!run) return
          const plant = run.plantSum / run.n
          this.net.sample(e, (run.s0 + run.s1) / 2, side * (hw + plant / 2 + 0.07), smp)
          this.shrubStrips.push({
            x: smp.x, y: baseY(smp.x, smp.z, smp.y) + 0.02, z: smp.z,
            dirX: smp.dx, dirZ: smp.dz,
            length: run.s1 - run.s0 + 9, width: plant, clear: plant / 2 + 0.07,
            outX: side * -smp.dz, outZ: side * smp.dx,
            avoid: run.avoid,
          })
          run = null
        }
        for (let s = margin + 4; s < e.length - margin - 4; s += 9) {
          sideAt(this.net, e, side, s, rs)
          if (rs.plant < 0.9) { flushRun(); continue }
          const slot = Math.round(s / 9)
          const threshold = hash01(e.id, 41, slot) * 0.8
          this.net.sample(e, s, side * (hw + rs.plant / 2 + 0.07), smp)
          const y = baseY(smp.x, smp.z, smp.y) + 0.02
          const variant = pickTreeSpecies(hash01(e.id, 42, Math.floor(s / 140)))
          const scale = 0.85 + hash01(e.id, 44, slot) * 0.35
          // 植樹帯の真ん中から車道の縁まで（植樹帯の幅の半分）に樹冠を収める
          const clear = rs.plant / 2 + 0.07
          const accepted = this.addTree(smp.x, y, smp.z, hash01(e.id, 43, slot) * Math.PI * 2, scale, threshold, variant, clear)
          const tx = smp.x, tz = smp.z, tdx = smp.dx, tdz = smp.dz
          if (accepted) {
            this.shrubTrees.push({
              x: tx, y, z: tz, species: variant, habitat: 'street', clear,
              outX: side * -tdz, outZ: side * tdx, dirX: tdx, dirZ: tdz, scale,
            })
          }
          if (run && (s - run.s0 > 45 || tdx * run.dirX + tdz * run.dirZ < 0.94)) flushRun()
          if (!run) run = { s0: s, s1: s, plantSum: 0, n: 0, dirX: tdx, dirZ: tdz, avoid: [] }
          run.s1 = s
          run.plantSum += rs.plant
          run.n++
          // 並木の幹の上には低木を置かない（土の帯だけ敷く）
          if (accepted) run.avoid.push({ x: tx, z: tz })
        }
        flushRun()
      }

      // ---- 電柱と電線（G7。幹線5〜7本・生活道路側3〜5本。片側に並ぶ） ----
      if (hasUtilityPoles(e.kind)) {
        // 幹線は間隔を少し広げ、背の高い電柱に多めの電線を張る
        const poleStep = e.kind === 'trunk' || e.kind === 'primary' ? 44 : 38
        const side = pickSide(hash01(e.id, 21, 0) < 0.5 ? -1 : 1)
        setSide(side)
        // 位置はエッジの表示範囲を等分して決める。以前は始点から38mおきに
        // 置いて乱数で32%落としていたため、短いエッジが続く区間では位相の
        // リセットと乱数の欠落が重なって、数十m〜100m以上電柱が出ない所が
        // 不規則にできていた（2026-12-24 環七・板橋付近の実画面）
        const polePositions = evenlySpacedPositions(margin, e.length - margin, poleStep)
        // 本数はエッジ単位で決める（同じ道の途中でころころ変わらない）
        const attachments = attachmentsFor(wireCountFor(e.kind, hash01(e.id, 25, 0)))
        const poleAt = (slot: number) => {
          if (!side) return null // 両側とも中央分離帯
          // 立てられない所（交差点の床・車道・分離帯）は前後にずらして探し、
          // それでも無ければ諦める（探さずに落とすとその区間だけ欠ける）
          for (const ds of [0, 5, -5, 10, -10]) {
            const s = polePositions[slot] + ds
            if (s < margin * 0.5 || s > e.length - margin * 0.5) continue
            // 歩道の外側寄り（広い歩道・植樹帯のある所はその幅で）
            let lat = side * (hw + (walk > 0 ? walk - 0.3 : 0.85))
            if (custom[side < 0 ? 0 : 1]) {
              sideAt(this.net, e, side, s, rs)
              lat = side * (hw + Math.max(rs.plant, 0.15) + rs.walk - 0.3)
            }
            this.net.sample(e, s, lat, smp)
            if (J.contains(smp.x, smp.z, 0.6) || roadsideBlock(this.net, smp.x, smp.z)) continue
            // 高架の上（路面が地形より大きく高い所）には電柱を立てない
            if (this.terrain && smp.y - this.terrain.sample(smp.x, smp.z) > 4.5) continue
            return {
              x: smp.x, z: smp.z,
              y: baseY(smp.x, smp.z, smp.y),
              s, lat,
              slot,
              // 腕木（ローカルX）が道路と直角になる向き
              yaw: Math.atan2(-smp.dx, -smp.dz),
              // 高さのばらつき（幹線は背が高い。電線の取り付け高さにも同じ倍率を掛ける）
              scale: poleScaleFor(e.kind, hash01(e.id, 24, slot)),
              // 電柱は密度を下げても残りやすい（しきい値を小さく）
              threshold: hash01(e.id, 23, slot) * 0.55,
            }
          }
          return null
        }
        let prev: ReturnType<typeof poleAt> = null
        for (let slot = 0; slot < polePositions.length; slot++) {
          const cur = poleAt(slot)
          if (cur) {
            this.add(K_POLE, cur.x, cur.y, cur.z, cur.yaw, cur.scale, cur.threshold)
            // 碍子・柱上変圧器の金物（近距離・中画質以上だけ。電柱と同じ姿勢）
            this.add(
              K_POLE_HW, cur.x, cur.y, cur.z, cur.yaw, cur.scale,
              detailThreshold(cur.threshold),
              transformerVariantFor(e.kind, hash01(e.id, 26, slot)),
            )
            this.poleGrid = null // 引き込み線の相手探し格子を作り直させる
            if (prev) {
              // 両端の電柱が表示されるときだけ出す。6・7本目は詳細分
              // （しきい値の下限で低画質では出ず、表示距離も短い）
              const t = Math.max(prev.threshold, cur.threshold)
              const span = Math.hypot(cur.x - prev.x, cur.z - prev.z)
              // 区間中央の路面高さ（たるみで電線が路面に近づきすぎないよう抑える）
              this.net.sample(e, (prev.s + cur.s) / 2, (prev.lat + cur.lat) / 2, smp)
              const groundMidY = smp.y
              // 高速道路を横切って桁・車両に当たる区間には張らない
              // （一番低い電線で判定する。地下化されて途切れるのが実物らしい）
              const lowOy = Math.min(...attachments.map((a) => a[1]))
              const clear = !this.wireHitsExpressway(
                prev.x, prev.y + lowOy * prev.scale, prev.z,
                cur.x, cur.y + lowOy * cur.scale, cur.z,
                sagFor(span, hash01(e.id, 27, slot)),
              )
              if (clear) {
                attachments.forEach(([ox, oy], wi) => {
                  // 腕木は道路と直角（ローカルX）。向きは yaw から。
                  // 取り付け高さは電柱の倍率と、電柱ごとの小さなばらつき
                  // （±0.1m。同じ電柱では前後の区間で同じ値になり連続する）
                  const px = Math.cos(prev!.yaw), pz = -Math.sin(prev!.yaw)
                  const qx = Math.cos(cur.yaw), qz = -Math.sin(cur.yaw)
                  const y1 = prev!.y + oy * prev!.scale + (hash01(e.id, 70 + wi, prev!.slot) - 0.5) * 0.2
                  const y2 = cur.y + oy * cur.scale + (hash01(e.id, 70 + wi, cur.slot) - 0.5) * 0.2
                  const sag = clampSagForClearance(
                    sagFor(span, hash01(e.id, 80 + wi, slot)), y1, y2, groundMidY,
                  )
                  const detail = wi >= BASE_WIRE_COUNT ? 1 : 0
                  this.wires.push(
                    prev!.x + px * ox * prev!.scale, y1, prev!.z + pz * ox * prev!.scale,
                    cur.x + qx * ox * cur.scale, y2, cur.z + qz * ox * cur.scale,
                    detail ? detailThreshold(t) : t, sag, detail,
                  )
                })
              }
            }
            prev = cur
          }
          // 立てられなかった所は電線を次の電柱までつなぐ（prev を残す）
        }
      }

      // ---- 駐車車両（路肩。駐車禁止の道は少なめに。データ上は大半の道が
      //      駐車禁止で、厳密に守ると駐車車両がほぼ出なくなるため） ----
      const carOk =
        (e.kind === 'residential' && e.width >= 4.6) ||
        ((e.kind === 'tertiary' || e.kind === 'secondary') && e.width >= 6)
      if (carOk) {
        const carStep = 23
        const carRate = (e.kind === 'residential' ? 0.17 : 0.12) * (e.noParking === 1 ? 0.35 : 1)
        for (let s = margin + 4 + hash01(e.id, 31, 0) * carStep; s < e.length - margin - 4; s += carStep) {
          const slot = Math.round(s / carStep)
          if (hash01(e.id, 32, slot) > carRate) continue
          const side = pickSide(hash01(e.id, 33, slot) < 0.5 ? -1 : 1)
          if (!side || bikeLaneAt(side, s)) continue
          const lat = side * Math.max(hw - 0.98, 0.9)
          this.net.sample(e, s, lat, smp)
          // 左側通行: 左側（side=-1）はエッジの向き、右側は逆向きに停まる
          const dirx = side < 0 ? smp.dx : -smp.dx
          const dirz = side < 0 ? smp.dz : -smp.dz
          const yaw = Math.atan2(-dirz, dirx) + (hash01(e.id, 34, slot) - 0.5) * 0.04
          const variant = Math.floor(hash01(e.id, 35, slot) * CAR_MODELS.length)
          this.add(K_CAR, smp.x, smp.y + 0.02, smp.z, yaw, 1, hash01(e.id, 36, slot), variant)
        }
      }
    }
  }


  // ------------------------------------------------- 電線のクリアランス・引き込み線

  /** 高速道路の区間を格子に入れる（電線が桁・車両に当たる区間を避けるため） */
  private indexMotorwayEdges(edges: Iterable<Edge>): void {
    if (!this.motorwayGrid) this.motorwayGrid = new Map()
    const cell = 90
    for (const e of edges) {
      if (e.kind !== 'motorway' || e.tunnel || this.motorwayIndexed.has(e.id)) continue
      this.motorwayIndexed.add(e.id)
      for (let i = 0; i < e.pointCount - 1; i++) {
        const seg: MotorwaySeg = {
          ax: e.xs[i], ay: e.ys[i], az: e.zs[i],
          bx: e.xs[i + 1], by: e.ys[i + 1], bz: e.zs[i + 1],
          halfWidth: e.width / 2, seen: 0,
        }
        // 区間が通るセルへ登録する（長い区間は約45mごとに標本化）
        const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az)
        const steps = Math.max(1, Math.ceil(len / 45))
        let lastKey = ''
        for (let t = 0; t <= steps; t++) {
          const px = seg.ax + ((seg.bx - seg.ax) * t) / steps
          const pz = seg.az + ((seg.bz - seg.az) * t) / steps
          const key = `${Math.floor(px / cell)}_${Math.floor(pz / cell)}`
          if (key === lastKey) continue
          lastKey = key
          let list = this.motorwayGrid.get(key)
          if (!list) this.motorwayGrid.set(key, (list = []))
          list.push(seg)
        }
      }
    }
  }

  /**
   * 電線（両端とたるみ）が高速道路の桁・車両クリアランスに当たるか。
   * 交点と標本点で、路面の上なら5.5m以上・桁下なら路面-2.2m以下を確かめる。
   * 高速道路が常駐していない範囲では判定できないので張る（where checkable）。
   */
  private wireHitsExpressway(
    x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, sag: number,
  ): boolean {
    if (!this.motorwayGrid) this.indexMotorwayEdges(this.net.edges)
    const grid = this.motorwayGrid!
    if (!grid.size) return false
    const cell = 90
    const query = ++this.motorwayQuery
    const gx0 = Math.floor((Math.min(x1, x2) - 2) / cell)
    const gx1 = Math.floor((Math.max(x1, x2) + 2) / cell)
    const gz0 = Math.floor((Math.min(z1, z2) - 2) / cell)
    const gz1 = Math.floor((Math.max(z1, z2) + 2) / cell)
    const wireYAt = (t: number) => y1 + (y2 - y1) * t - sag * 4 * t * (1 - t)
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gz = gz0; gz <= gz1; gz++) {
        for (const seg of grid.get(`${gx}_${gz}`) ?? []) {
          if (seg.seen === query) continue
          seg.seen = query
          // 外接矩形が離れている区間は即棄却（インターチェンジ付近の走査を抑える）
          if (Math.max(seg.ax, seg.bx) < Math.min(x1, x2) - seg.halfWidth
            || Math.min(seg.ax, seg.bx) > Math.max(x1, x2) + seg.halfWidth
            || Math.max(seg.az, seg.bz) < Math.min(z1, z2) - seg.halfWidth
            || Math.min(seg.az, seg.bz) > Math.max(z1, z2) + seg.halfWidth) continue
          // 交点で判定（路面高さは高速道路側も補間する）
          const t = segmentIntersectT(x1, z1, x2, z2, seg.ax, seg.az, seg.bx, seg.bz)
          if (t !== null) {
            const u = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az) > 0
              ? Math.min(1, Math.max(0, ((x1 + (x2 - x1) * t - seg.ax) * (seg.bx - seg.ax)
                  + (z1 + (z2 - z1) * t - seg.az) * (seg.bz - seg.az))
                  / ((seg.bx - seg.ax) ** 2 + (seg.bz - seg.az) ** 2)))
              : 0
            if (!expresswayClearanceOk(wireYAt(t), seg.ay + (seg.by - seg.ay) * u)) return true
            continue
          }
          // 交わらなくても車道の上をかすめる所（平行に重なる等）は標本点で見る
          for (const st of [0, 0.25, 0.5, 0.75, 1]) {
            const px = x1 + (x2 - x1) * st
            const pz = z1 + (z2 - z1) * st
            if (pointSegmentDist(px, pz, seg.ax, seg.az, seg.bx, seg.bz) >= seg.halfWidth) continue
            const deckY = (seg.ay + seg.by) / 2
            if (!expresswayClearanceOk(wireYAt(st), deckY)) return true
          }
        }
      }
    }
    return false
  }

  /** 引き込み線の相手探し用の電柱格子（配置が変わるたびに作り直す） */
  private nearestPole(x: number, z: number): PoleRef | null {
    if (!this.poleGrid) {
      const cell = 32
      const grid = new Map<string, PoleRef[]>()
      const p = this.place
      for (let i = 0; i < p.x.length; i++) {
        if (p.kind[i] !== K_POLE) continue
        const key = `${Math.floor(p.x[i] / cell)}_${Math.floor(p.z[i] / cell)}`
        let list = grid.get(key)
        if (!list) grid.set(key, (list = []))
        list.push({ x: p.x[i], y: p.y[i], z: p.z[i], scale: p.scale[i], threshold: p.threshold[i], idx: i })
      }
      this.poleGrid = grid
    }
    const cell = 32
    const gx = Math.floor(x / cell)
    const gz = Math.floor(z / cell)
    let best: PoleRef | null = null
    let bestD = Infinity
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const pole of this.poleGrid.get(`${gx + i}_${gz + j}`) ?? []) {
          const d = (pole.x - x) ** 2 + (pole.z - z) ** 2
          // 同距離は配置添字の小さい方（到着順・走査順に依らない）
          if (d < bestD || (d === bestD && best && pole.idx < best.idx)) {
            bestD = d
            best = pole
          }
        }
      }
    }
    return best
  }

  /**
   * 店データタイル1枚分の引き込み線を計画する（G7）。
   * 店の点は建物の中にあるので「建物が電柱の近くにある」証拠として使い、
   * 近い電柱から建物の壁際（点の少し手前）へ1本張る。車道をまたぐ線と
   * 高速道路に当たる線は張らない。近距離・中画質以上だけの詳細分。
   */
  private planShopDrops(
    key: string,
    data: { shops: { x: number; z: number; k: number; name: string }[] },
  ): Set<number> {
    const drops: ShopDrop[] = []
    for (const shop of data?.shops ?? []) {
      if (drops.length >= MAX_DROPS_PER_SHOP_TILE) break
      const seed = coordSeed(shop.x, shop.z)
      const pole = this.nearestPole(shop.x, shop.z)
      if (!pole) continue
      const dist = Math.hypot(shop.x - pole.x, shop.z - pole.z)
      if (!serviceDropWanted(dist, hash01(seed, 91, shop.k))) continue
      // 終点は建物の点そのものではなく、電柱側へ22%戻した壁際あたり
      const ex = shop.x + (pole.x - shop.x) * 0.22
      const ez = shop.z + (pole.z - shop.z) * 0.22
      // 車道をまたぐ引き込み線は張らない（中点が車道・分離帯の上なら見送る）
      if (roadsideBlock(this.net, (pole.x + ex) / 2, (pole.z + ez) / 2)) continue
      const startY = pole.y + 8.55 * pole.scale
      const groundY = this.terrain?.sample(shop.x, shop.z) ?? pole.y
      const endY = groundY + 5.6 + hash01(seed, 92, shop.k) * 1.6
      const sag = sagFor(dist, hash01(seed, 93, shop.k), true)
      if (this.wireHitsExpressway(pole.x, startY, pole.z, ex, endY, ez, sag)) continue
      drops.push({
        tile: tileKey(Math.floor(((pole.x + ex) / 2) / TILE), Math.floor(((pole.z + ez) / 2) / TILE)),
        rec: [
          pole.x, startY, pole.z, ex, endY, ez,
          detailThreshold(pole.threshold), sag, 1,
        ],
      })
    }
    this.shopDropsBySrc.set(key, drops)
    const dirty = new Set<number>()
    for (const drop of drops) {
      let list = this.shopDropsByTile.get(drop.tile)
      if (!list) this.shopDropsByTile.set(drop.tile, (list = []))
      list.push(drop)
      dirty.add(drop.tile)
    }
    return dirty
  }

  /** 店データタイル1枚分の引き込み線を捨てる */
  private removeShopDrops(key: string): Set<number> {
    const drops = this.shopDropsBySrc.get(key)
    if (!drops) return new Set()
    this.shopDropsBySrc.delete(key)
    if (this.disposed) return new Set()
    const removed = new Set(drops)
    const dirty = new Set<number>()
    for (const drop of drops) dirty.add(drop.tile)
    for (const tk of dirty) {
      const list = this.shopDropsByTile.get(tk)
      if (!list) continue
      const kept = list.filter((drop) => !removed.has(drop))
      if (kept.length) this.shopDropsByTile.set(tk, kept)
      else this.shopDropsByTile.delete(tk)
    }
    return dirty
  }

  /** 走行中に常駐した詳細エッジ分の小物を足す */
  addEdges(edges: Edge[]): void {
    if (!edges.length) return
    const placeFrom = this.place.x.length
    const wireFrom = this.wires.length
    // 高速道路の格子を先に更新する（同じ便で来た一般道の電線判定に使う）
    if (this.motorwayGrid) this.indexMotorwayEdges(edges)
    this.planRoadside(edges)
    this.appendRoadGrid(edges)
    if (this.place.x.length === placeFrom && this.wires.length === wireFrom) return
    this.appendIndex(placeFrom, wireFrom)
    const dirty = new Set<number>()
    for (let i = placeFrom; i < this.place.x.length; i++) dirty.add(tileKey(Math.floor(this.place.x[i] / TILE), Math.floor(this.place.z[i] / TILE)))
    for (let i = wireFrom; i + WIRE_STRIDE - 1 < this.wires.length; i += WIRE_STRIDE) {
      dirty.add(tileKey(Math.floor(((this.wires[i] + this.wires[i + 3]) / 2) / TILE), Math.floor(((this.wires[i + 2] + this.wires[i + 5]) / 2) / TILE)))
    }
    this.invalidateTiles(dirty)
  }

  /** 遠ざかった小物・電線を捨てる（戻れば addEdges で同じ配置を作り直す） */
  evictFar(x: number, z: number, keepRadius: number, evictedIds: ReadonlySet<number>): void {
    for (const id of evictedIds) this.plannedEdges.delete(id)
    // 距離で捨てた粗グラフ分も、戻ったときに再計画できるよう計画済み印を外す
    for (const e of this.net.edges) {
      if (Math.hypot(e.cx - x, e.cz - z) - e.radius > keepRadius + 1000) this.plannedEdges.delete(e.id)
    }
    const keep = keepRadius + 1000
    // G10 の入力も同じ範囲で捨てる（戻れば addEdges で再計画され、
    // Game 側が Shrubs へ全件渡し直すので二重にならない）
    const nearShrub = (t: { x: number; z: number }) => Math.hypot(t.x - x, t.z - z) <= keep
    const keptTrees = this.shrubTrees.filter(nearShrub)
    if (keptTrees.length !== this.shrubTrees.length) {
      this.shrubTrees.length = 0
      this.shrubTrees.push(...keptTrees)
    }
    const keptStrips = this.shrubStrips.filter(nearShrub)
    if (keptStrips.length !== this.shrubStrips.length) {
      this.shrubStrips.length = 0
      this.shrubStrips.push(...keptStrips)
    }
    const p = this.place
    const keepIdx: number[] = []
    for (let i = 0; i < p.x.length; i++) if (Math.hypot(p.x[i] - x, p.z[i] - z) <= keep) keepIdx.push(i)
    const wires: number[] = []
    for (let i = 0; i + WIRE_STRIDE - 1 < this.wires.length; i += WIRE_STRIDE) {
      const mx = (this.wires[i] + this.wires[i + 3]) / 2
      const mz = (this.wires[i + 2] + this.wires[i + 5]) / 2
      if (Math.hypot(mx - x, mz - z) <= keep) wires.push(...this.wires.slice(i, i + WIRE_STRIDE))
    }
    if (keepIdx.length === p.x.length && wires.length === this.wires.length) return
    const pick = <T,>(arr: T[]) => keepIdx.map((i) => arr[i])
    this.place = {
      x: pick(p.x), y: pick(p.y), z: pick(p.z), yaw: pick(p.yaw), scale: pick(p.scale),
      threshold: pick(p.threshold), kind: pick(p.kind), variant: pick(p.variant), clear: pick(p.clear),
    }
    this.wires = wires
    this.poleGrid = null
    if (this.motorwayGrid) {
      for (const id of evictedIds) this.motorwayIndexed.delete(id)
      for (const [key, list] of this.motorwayGrid) {
        const kept = list.filter((seg) => Math.hypot((seg.ax + seg.bx) / 2 - x, (seg.az + seg.bz) / 2 - z) <= keep)
        if (kept.length) this.motorwayGrid.set(key, kept)
        else this.motorwayGrid.delete(key)
      }
    }
    if (this.roadGrid) {
      for (const [key, list] of this.roadGrid) {
        const kept = list.filter((v) => Math.hypot(v.x - x, v.z - z) <= keep)
        if (kept.length) this.roadGrid.set(key, kept)
        else this.roadGrid.delete(key)
      }
    }
    this.reindex()
    const dirty = new Set<number>()
    for (const key of this.tiles.keys()) {
      const [tx, tz] = key.split('_').map(Number)
      if (Math.hypot((tx + 0.5) * TILE - x, (tz + 0.5) * TILE - z) > keep) dirty.add(tileKey(tx, tz))
    }
    this.invalidateTiles(dirty)
  }

  private appendRoadGrid(edges: Edge[]): void {
    if (!this.roadGrid) return
    const cell = 60
    for (const e of edges) {
      if (e.kind === 'motorway' || e.bridge || e.tunnel) continue
      for (let i = 0; i < e.pointCount - 1; i++) {
        const dx = e.xs[i + 1] - e.xs[i]
        const dz = e.zs[i + 1] - e.zs[i]
        const len = Math.hypot(dx, dz) || 1
        const steps = Math.max(1, Math.floor(len / 25))
        for (let t = 0; t <= steps; t++) {
          const px = e.xs[i] + (dx * t) / steps
          const pz = e.zs[i] + (dz * t) / steps
          const key = `${Math.floor(px / cell)}_${Math.floor(pz / cell)}`
          let list = this.roadGrid.get(key)
          if (!list) this.roadGrid.set(key, (list = []))
          list.push({ x: px, z: pz, dx: dx / len, dz: dz / len })
        }
      }
    }
  }

  /** 一番近い道路を探すための格子（Shops.ts と同じやり方。1回だけ作って使い回す） */
  private nearestRoad(x: number, z: number): { x: number; z: number; dx: number; dz: number } | null {
    if (!this.roadGrid) {
      const cell = 60
      const grid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
      for (const e of this.net.edges) {
        if (e.kind === 'motorway' || e.bridge || e.tunnel) continue
        for (let i = 0; i < e.pointCount - 1; i++) {
          const dx = e.xs[i + 1] - e.xs[i]
          const dz = e.zs[i + 1] - e.zs[i]
          const len = Math.hypot(dx, dz) || 1
          const steps = Math.max(1, Math.floor(len / 25))
          for (let s = 0; s <= steps; s++) {
            const px = e.xs[i] + (dx * s) / steps
            const pz = e.zs[i] + (dz * s) / steps
            const key = `${Math.floor(px / cell)}_${Math.floor(pz / cell)}`
            let list = grid.get(key)
            if (!list) grid.set(key, (list = []))
            list.push({ x: px, z: pz, dx: dx / len, dz: dz / len })
          }
        }
      }
      this.roadGrid = grid
    }
    const cell = 60
    let best: { x: number; z: number; dx: number; dz: number } | null = null
    let bestD = Infinity
    const gx = Math.floor(x / cell)
    const gz = Math.floor(z / cell)
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const p of this.roadGrid.get(`${gx + i}_${gz + j}`) ?? []) {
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

  /**
   * データタイル1枚分の店先小物を計画する。
   * 乱数は店の座標由来の安定ハッシュ（全体の並び順・到着順に依らない）。
   * 影響する内部300mタイルだけ作り直し対象にする。
   */
  private addShopTile(
    key: string,
    data: { shops: { x: number; z: number; k: number; name: string }[] },
  ): void {
    if (this.disposed || this.shopPropsBySrc.has(key)) return
    const props: ShopProp[] = []
    for (const shop of data?.shops ?? []) {
      const seed = coordSeed(shop.x, shop.z)
      // 種類ごとの置く確率（コンビニの前には自販機と看板、飲食には立て看板など）
      const rate = [0.85, 0.4, 0.55, 0.45, 0.4, 0.25][shop.k] ?? 0.4
      if (hash01(seed, 41, shop.k) > rate) continue
      const road = this.nearestRoad(shop.x, shop.z)
      if (!road) continue
      const dist = Math.hypot(road.x - shop.x, road.z - shop.z)
      if (dist > 60) continue
      // 店と道路の間、道路寄りに置く（建物の中に埋まらないように）
      const t = dist > 7 ? 0.55 : 0.25
      const bx = shop.x + (road.x - shop.x) * t
      const bz = shop.z + (road.z - shop.z) * t
      const y = this.terrain?.sample(bx, bz) ?? 0
      const yawAlong = Math.atan2(-road.dz, road.dx)
      const yawFace = Math.atan2(road.x - shop.x, road.z - shop.z)
      const threshold = hash01(seed, 42, shop.k) * 0.8
      const pick = hash01(seed, 43, shop.k)
      const off = (hash01(seed, 44, shop.k) - 0.5) * 5
      const x = bx + road.dx * off
      const z = bz + road.dz * off
      if (shop.k === 0 || pick < 0.34) {
        this.add(K_VENDING, x, y, z, yawFace, 1, threshold, 0, Infinity, props, key)
        if (hash01(seed, 45, shop.k) < 0.5) {
          this.add(K_TRASH, x + road.dx * 1.1, y, z + road.dz * 1.1, yawFace, 1, threshold, 0, Infinity, props, key)
        }
      } else if (pick < 0.72) {
        this.add(K_SIGN, x, y, z, yawFace + (hash01(seed, 46, shop.k) - 0.5) * 0.6, 1, threshold, 0, Infinity, props, key)
      } else if (pick < 0.86) {
        this.add(K_POLE_SIGN, x, y, z, yawAlong + Math.PI / 2, 1, threshold, 0, Infinity, props, key)
      } else {
        this.add(K_CONE, x, y, z, yawAlong, 1, threshold, 0, Infinity, props, key)
        this.add(K_CONE, x + road.dx * 2.4, y, z + road.dz * 2.4, yawAlong, 1, threshold, 0, Infinity, props, key)
      }
    }
    this.shopPropsBySrc.set(key, props)
    const dirty = new Set<number>()
    for (const prop of props) {
      const tk = tileKey(Math.floor(prop.x / TILE), Math.floor(prop.z / TILE))
      let list = this.shopPropsByTile.get(tk)
      if (!list) this.shopPropsByTile.set(tk, (list = []))
      list.push(prop)
      dirty.add(tk)
    }
    // 建物（店の点）への引き込み線も同じタイルの増減に合わせる（G7）
    for (const tk of this.planShopDrops(key, data)) dirty.add(tk)
    this.invalidateTiles(dirty)
  }

  /** データタイル1枚分の店先小物を捨てる（影響する内部タイルだけ作り直す） */
  private removeShopTile(key: string): void {
    const props = this.shopPropsBySrc.get(key)
    if (!props) return
    this.shopPropsBySrc.delete(key)
    if (this.disposed) return
    const removed = new Set(props)
    const dirty = new Set<number>()
    for (const prop of props) dirty.add(tileKey(Math.floor(prop.x / TILE), Math.floor(prop.z / TILE)))
    for (const tk of dirty) {
      const list = this.shopPropsByTile.get(tk)
      if (!list) continue
      const kept = list.filter((prop) => !removed.has(prop))
      if (kept.length) this.shopPropsByTile.set(tk, kept)
      else this.shopPropsByTile.delete(tk)
    }
    for (const tk of this.removeShopDrops(key)) dirty.add(tk)
    this.invalidateTiles(dirty)
  }

  /** 内部タイルのメッシュを捨てて再構築対象にし、表示中ならすぐ作り直させる */
  private invalidateTiles(tileKeys: Set<number>): void {
    if (!tileKeys.size) return
    for (const [key, tile] of this.tiles) {
      const [tx, tz] = key.split('_').map(Number)
      if (!tileKeys.has(tileKey(tx, tz))) continue
      this.disposeTileObjects(tile)
      this.tiles.delete(key)
    }
    this.pendingBuild = true
    // update の中（タイル破棄の連鎖）では重ねず、外側の update に任せる
    if (this.hasUpdated && this.updateDepth === 0) {
      this.update(this.lastX, this.lastZ, this.lastRadius, this.front)
    }
  }

  /** 配置をタイルごとのリストに分ける（全件。構築時と evictFar 後） */
  private reindex(): void {
    this.tilePlaces.clear()
    this.tileWires.clear()
    this.appendIndex(0, 0)
  }

  /** placeFrom / wireFrom 以降の追加分だけをタイル別リストへ足す */
  private appendIndex(placeFrom: number, wireFrom: number): void {
    const p = this.place
    for (let i = placeFrom; i < p.x.length; i++) {
      const key = tileKey(Math.floor(p.x[i] / TILE), Math.floor(p.z[i] / TILE))
      let list = this.tilePlaces.get(key)
      if (!list) this.tilePlaces.set(key, (list = []))
      list.push(i)
    }
    for (let o = wireFrom; o + WIRE_STRIDE - 1 < this.wires.length; o += WIRE_STRIDE) {
      const key = tileKey(
        Math.floor(((this.wires[o] + this.wires[o + 3]) / 2) / TILE),
        Math.floor(((this.wires[o + 2] + this.wires[o + 5]) / 2) / TILE),
      )
      let list = this.tileWires.get(key)
      if (!list) this.tileWires.set(key, (list = []))
      list.push(o)
    }
  }

  // ------------------------------------------------------------- 描画

  /** 最終処理ダイアログ用: 未生成タイル数＋店先小物の取得中 */
  get pendingWork(): number {
    if (this.disposed) return 0
    let work = this.shopResident?.pendingWork ?? 0
    if (!this.hasUpdated) return work
    // 直近 update の集計を保持すると、update の間に無効化された
    // タイル分が数に入らない。表示範囲の格子だけその場で数える
    const r = this.lastRadius
    const tx0 = Math.floor((this.lastX - r) / TILE)
    const tx1 = Math.floor((this.lastX + r) / TILE)
    const tz0 = Math.floor((this.lastZ - r) / TILE)
    const tz1 = Math.floor((this.lastZ + r) / TILE)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const cx = (tx + 0.5) * TILE
        const cz = (tz + 0.5) * TILE
        if (Math.hypot(cx - this.lastX, cz - this.lastZ) >= r + TILE * 0.71) continue
        if (!this.tiles.has(`${tx}_${tz}`)) work++
      }
    }
    return work
  }

  /** メモリ計測用: 保持しているタイル数 */
  get retainedTileCount(): number {
    return this.tiles.size
  }

  /** 近くのタイルだけ作って表示する。毎フレーム呼んでよい（移動が小さいときは何もしない） */
  update(x: number, z: number, radius: number, front?: FrontDir | null): void {
    this.front = front ?? null
    if (this.disposed) return
    this.updateDepth++
    try {
      this.updateInner(x, z, radius)
    } finally {
      // 生成で例外が出ても深さを戻す。戻らないと以後の無効化で
      // 作り直しが走らなくなる
      this.updateDepth--
    }
  }

  private updateInner(x: number, z: number, radius: number): void {
    const r = Math.min(Math.max(radius, 0), MAX_RADIUS)
    // 店先小物のデータタイルは近傍だけ常駐させる。取得半径は店先小物の
    // 実効表示半径（袖看板 VIEW_DIST まで）＋余裕300m、保持はその＋600m
    const shopFetch = Math.min(r, VIEW_DIST[K_POLE_SIGN]) + 300
    this.shopResident?.update(x, z, shopFetch, shopFetch + 600)
    // 外部モデルの木の詳細度を距離で振り分け直す（移動が小さいときは中で何もしない）
    this.treeBatch?.relod(x, z)
    const moved = Math.hypot(x - this.lastX, z - this.lastZ)
    if (this.hasUpdated && !this.pendingBuild && moved < 60 && Math.abs(r - this.lastRadius) < 1) {
      // 表示の切り替えだけ（タイルの中心との距離と種類ごとの表示距離）
      for (const t of this.tiles.values()) this.applyVisibility(t, x, z, r)
      this.lastX = x
      this.lastZ = z
      return
    }
    this.lastX = x
    this.lastZ = z
    this.lastRadius = r
    this.hasUpdated = true

    const tx0 = Math.floor((x - r) / TILE)
    const tx1 = Math.floor((x + r) / TILE)
    const tz0 = Math.floor((z - r) / TILE)
    const tz1 = Math.floor((z + r) / TILE)
    // 近いタイルから作る。1回の update で使う時間を区切ってカクつきを防ぐ
    const wanted: { key: string; tx: number; tz: number; cx: number; cz: number; d: number }[] = []
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const cx = (tx + 0.5) * TILE
        const cz = (tz + 0.5) * TILE
        const d = Math.hypot(cx - x, cz - z)
        if (d < r + TILE * 0.71) wanted.push({ key: `${tx}_${tz}`, tx, tz, cx, cz, d })
      }
    }
    wanted.sort((a, b) => a.d - b.d)
    const deadline = performance.now() + 6
    this.pendingBuild = false
    for (const w of wanted) {
      let tile = this.tiles.get(w.key)
      if (!tile) {
        if (performance.now() > deadline && this.tiles.size > 0) {
          this.pendingBuild = true
          break
        }
        this.builtTrees = []
        let group: THREE.Group | null
        try {
          group = this.buildTile(tileKey(w.tx, w.tz))
        } catch (e) {
          // 途中まで TreeBatch に置いた木を戻す（残すと消せない木が残る）
          if (this.treeBatch) for (const h of this.builtTrees) this.treeBatch.remove(h)
          this.builtTrees = []
          this.pendingBuild = true
          throw e
        }
        tile = { key: w.key, cx: w.cx, cz: w.cz, group, trees: this.builtTrees, treesVisible: true }
        this.tiles.set(w.key, tile)
        if (tile.group) this.group.add(tile.group)
      }
    }
    // 遠ざかったタイルは捨てる（少し余分に残して、往復で作り直さない）
    for (const [key, tile] of this.tiles) {
      const d = Math.hypot(tile.cx - x, tile.cz - z)
      if (d > r * 1.3 + TILE) {
        this.disposeTileObjects(tile)
        this.tiles.delete(key)
      } else {
        this.applyVisibility(tile, x, z, r)
      }
    }
  }

  /**
   * タイルと、その中の種類ごとのメッシュの表示を距離で切り替える。
   * 種類ごとの判定はタイルの最近点（中心距離 − 半対角）で行うので、
   * タイルの手前側にある物が表示距離の内側なら消えない。
   * visible=false のメッシュは影の描画からも外れる。
   */
  private applyVisibility(tile: Tile, x: number, z: number, r: number): void {
    if (!tile.group) return
    const d = Math.hypot(tile.cx - x, tile.cz - z)
    tile.group.visible = d < r + TILE * 0.71 && inFrontRect(tile.cx, tile.cz, TILE / 2, x, z, this.front, 250)
    const near = d - TILE * 0.71
    if (tile.trees.length && this.treeBatch) {
      const vis = tile.group.visible && near < Math.min(r, VIEW_DIST[K_TREE] ?? MAX_RADIUS)
      if (vis !== tile.treesVisible) {
        tile.treesVisible = vis
        for (const h of tile.trees) this.treeBatch.setVisible(h, vis)
      }
    }
    if (!tile.group.visible) return
    for (const child of tile.group.children) {
      const dist = child.userData.viewDist as number | undefined
      child.visible = dist === undefined || near < Math.min(r, dist)
    }
  }

  /** タイルのメッシュと、TreeBatch に置いた木を片付ける */
  private disposeTileObjects(tile: Tile): void {
    if (tile.group) {
      this.group.remove(tile.group)
      disposeTile(tile.group)
    }
    if (this.treeBatch) for (const h of tile.trees) this.treeBatch.remove(h)
    tile.trees = []
  }

  /** 密度を変える（画質変更時）。作ってあるタイルは作り直す */
  setDensity(propDensity: number, treeDensity: number): void {
    const p = clamp01(propDensity)
    const t = clamp01(treeDensity)
    if (Math.abs(p - this.propDensity) < 0.005 && Math.abs(t - this.treeDensity) < 0.005) return
    this.propDensity = p
    this.treeDensity = t
    this.clearTiles()
    if (this.hasUpdated) this.update(this.lastX, this.lastZ, this.lastRadius)
  }

  dispose(): void {
    this.disposed = true
    this.pendingBuild = false
    this.clearTiles()
    this.treeBatch?.dispose()
    for (const g of [...this.geos, ...this.treeGeos, ...this.hedgeGeos, ...this.carGeos, ...this.poleHwGeos]) g.dispose()
    this.mat.dispose()
    this.leafMat.dispose()
    this.carMat.dispose()
    this.parkedShadowGeo.dispose()
    this.parkedShadowMat.dispose()
    this.wireMat.dispose()
    this.group.clear()
  }

  private clearTiles(): void {
    for (const tile of this.tiles.values()) this.disposeTileObjects(tile)
    this.tiles.clear()
    // 次の update で必ず作り直す
    this.lastRadius = -1
  }

  private densityOf(kind: number): number {
    return kind === K_TREE || kind === K_HEDGE ? this.treeDensity : this.propDensity
  }

  /**
   * 街路樹の横の拡大率（x・z）。個体差を付けたうえで、樹冠の半径が clear を超えないよう絞る
   * （向きはばらばらなので x・z とも同じ上限）。結果は out の x・z に入る
   */
  private treeWidth(item: BuildItem, out: THREE.Vector3): void {
    let wx = item.scale * (0.86 + hash01(item.seed, 61, item.kind) * 0.3)
    let wz = wx * (0.9 + hash01(item.seed, 63, item.kind) * 0.2)
    const r = this.crownRadius[item.variant] ?? 0
    const clear = item.clear
    if (r > 0 && Number.isFinite(clear)) {
      const cap = Math.max(0, clear) / r
      wx = Math.min(wx, cap)
      wz = Math.min(wz, cap)
    }
    out.x = wx
    out.z = wz
  }

  private buildTile(key: number): THREE.Group | null {
    const placeIdx = this.tilePlaces.get(key)
    const wireIdx = this.tileWires.get(key)
    const shopProps = this.shopPropsByTile.get(key)
    const shopDrops = this.shopDropsByTile.get(key)
    if (!placeIdx?.length && !wireIdx?.length && !shopProps?.length && !shopDrops?.length) return null
    // 外部モデルの電柱がある場合は金物（碍子・変圧器）を重ねない
    // （外部モデルの腕木位置・付属物が分からないため）
    const externalPole = cachedModelParts(PROP_ASSET_KEYS[K_POLE])
    const p = this.place
    // 種類ごとに集める（車は車種ごと）。道路沿いと店先小物を同じ形に揃える。
    // バケットのキーは数値にし、アイテムはプールから借りて生成後に返す
    // （タイル生成のたびに配置件数分のオブジェクトと文字列を作らない）
    const buckets = new Map<number, BuildItem[]>()
    const acquire = (): BuildItem =>
      this.itemPool.pop() ?? { kind: 0, variant: 0, x: 0, y: 0, z: 0, yaw: 0, scale: 1, clear: Infinity, seed: 0 }
    const pushItem = (item: BuildItem) => {
      const bk = item.kind === K_CAR
        ? 10000 + item.variant
        : item.kind === K_TREE || item.kind === K_HEDGE || item.kind === K_POLE_HW
          ? item.kind * 100 + item.variant
          : item.kind
      let list = buckets.get(bk)
      if (!list) buckets.set(bk, (list = []))
      list.push(item)
    }
    if (placeIdx) {
      for (const i of placeIdx) {
        if (p.threshold[i] >= this.densityOf(p.kind[i])) continue
        const item = acquire()
        item.kind = p.kind[i]; item.variant = p.variant[i]
        item.x = p.x[i]; item.y = p.y[i]; item.z = p.z[i]; item.yaw = p.yaw[i]
        item.scale = p.scale[i]; item.clear = p.clear[i]; item.seed = i
        pushItem(item)
      }
    }
    for (const prop of shopProps ?? []) {
      if (prop.threshold >= this.densityOf(prop.kind)) continue
      const item = acquire()
      item.kind = prop.kind; item.variant = prop.variant
      item.x = prop.x; item.y = prop.y; item.z = prop.z; item.yaw = prop.yaw
      item.scale = prop.scale; item.clear = prop.clear; item.seed = prop.seed
      pushItem(item)
    }
    const group = new THREE.Group()
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    // G9: 駐車車両の接地影の行列（車種をまたいで集め、タイルで1描画命令）
    const parkedShadows: THREE.Matrix4[] = []
    const parkedShadowOn = parkedContactShadowEnabled(this.propDensity)
    for (const [bk, rawList] of buckets) {
      const isCar = bk >= 10000
      const kind = isCar ? K_CAR : bk >= K_TREE * 100 ? Math.floor(bk / 100) : bk
      const variant = bk >= K_TREE * 100 ? bk % 100 : 0
      if (kind === K_POLE_HW && externalPole) continue
      // 電柱金物のインスタンス上限（密集地でも決定的順序で切り取る）
      const list = kind === K_POLE_HW
        ? rawList.slice(0, cappedCount(rawList.length, MAX_POLE_HW_PER_TILE))
        : rawList
      const geo = isCar
        ? this.carGeos[variant]
        : kind === K_TREE
          ? this.treeGeos[variant]
          : kind === K_HEDGE
            ? this.hedgeGeos[variant]
            : kind === K_POLE_HW
              ? this.poleHwGeos[variant]
              : this.geos[kind]
      if (kind === K_TREE && this.treeBatch) {
        // 外部モデルの街路樹は全タイル共通の TreeBatch に置く（タイルのメッシュは作らない）
        const tints = TINTS[kind]
        for (const item of list) {
          eul.set(0, item.yaw, 0)
          q.setFromEuler(eul)
          pos.set(item.x, item.y, item.z)
          const h = item.scale * (0.88 + hash01(item.seed, 62, kind) * 0.34)
          this.treeWidth(item, scl)
          scl.y = h
          m.compose(pos, q, scl)
          const tint = tints ? tints[Math.floor(hash01(item.seed, 51, kind) * tints.length)] : null
          this.builtTrees.push(this.treeBatch.add(variant, m, tint, item.x, item.z))
        }
        continue
      }
      const mat = isCar ? this.carMat : kind === K_TREE || kind === K_HEDGE ? this.leafMat : this.mat
      // 外部アセットが登録・読み込み済みなら、手続き生成の代わりにそちらを置く
      // （未登録・失敗時は null で従来どおり。assets/registry.ts 参照）
      const external: ModelPart[] | null = isCar
        ? null
        : kind === K_TREE
          ? cachedModelParts(`tree/${variant}`, 'tree/default')
          : kind === K_HEDGE
            ? cachedModelParts(`hedge/${variant}`, 'hedge/default')
            : PROP_ASSET_KEYS[kind]
              ? cachedModelParts(PROP_ASSET_KEYS[kind])
              : null
      const mesh = new THREE.InstancedMesh(geo, mat, list.length)
      const tints = TINTS[kind]
      const matrices: THREE.Matrix4[] = []
      list.forEach((item, n) => {
        // 車のジオメトリは +X が前、それ以外は +Z が正面。yaw の意味をそろえる
        eul.set(0, item.yaw, 0)
        q.setFromEuler(eul)
        pos.set(item.x, item.y, item.z)
        if (kind === K_TREE || kind === K_HEDGE) {
          // 個体ごとに高さと幅のばらつきを付ける（同じ樹種でも並びが単調にならない）
          const h = item.scale * (0.88 + hash01(item.seed, 62, kind) * 0.34)
          if (kind === K_TREE) {
            this.treeWidth(item, scl)
            scl.y = h
          } else {
            const w = item.scale * (0.86 + hash01(item.seed, 61, kind) * 0.3)
            scl.set(w, h, w * (0.9 + hash01(item.seed, 63, kind) * 0.2))
          }
        } else {
          scl.setScalar(item.scale)
        }
        m.compose(pos, q, scl)
        if (external) matrices.push(m.clone())
        mesh.setMatrixAt(n, m)
        if (isCar && parkedShadowOn) {
          const dims = this.carDims[item.variant] ?? { length: 4.4, width: 1.8 }
          const sc = parkedContactShadowScale(dims.length, dims.width)
          const shadowPos = new THREE.Vector3(item.x, item.y + PARKED_SHADOW_LIFT_M, item.z)
          const shadowScl = new THREE.Vector3(sc.x * item.scale, 1, sc.z * item.scale)
          parkedShadows.push(new THREE.Matrix4().compose(shadowPos, q, shadowScl))
        }
        // 駐車車両のタクシーも黒で統一する
        if (isCar) mesh.setColorAt(n, paintForType(item.seed * 31 + 7, CAR_MODELS[item.variant]))
        else if (tints) mesh.setColorAt(n, tints[Math.floor(hash01(item.seed, 51, kind) * tints.length)])
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      // 影は背の高い物だけ（低い・薄い物の影は影マップの1テクセル以下で見えない）。
      // boundingSphere があるので、影カメラの外のタイルは影の描画からも外れる
      mesh.castShadow =
        kind === K_VENDING || kind === K_POLE_SIGN || kind === K_BUS ||
        kind === K_POLE || kind === K_TREE || kind === K_CAR
      mesh.receiveShadow = true
      mesh.computeBoundingSphere()
      mesh.userData.viewDist = VIEW_DIST[kind] ?? MAX_RADIUS
      // 濡れ路面の反射（G3）では街路樹・植え込みだけを映し、小物は映さない
      if (kind === K_TREE) mesh.userData.wetReflect = 'tree'
      else if (kind === K_HEDGE) mesh.userData.wetReflect = 'hedge'
      if (external) {
        // 外部モデルは部品ごとに InstancedMesh（色味の個体差は付けない）
        mesh.dispose()
        for (const partMesh of instancedMeshesForParts(external, matrices, { castShadow: mesh.castShadow })) {
          partMesh.userData.viewDist = mesh.userData.viewDist
          if (mesh.userData.wetReflect) partMesh.userData.wetReflect = mesh.userData.wetReflect
          group.add(partMesh)
        }
      } else {
        group.add(mesh)
      }
    }
    // G9: 駐車車両の接地影（中画質以上。タイルあたり最大1描画命令・1台2三角形。
    // 影マップが無い中画質でも浮いて見えず、高・最高では真下の暗がりとして
    // 影マップと重なっても二重影に見えない薄さ。反射面より下なので
    // 濡れ路面の反射（G3）には映さない）
    if (parkedShadows.length) {
      const shadowMesh = new THREE.InstancedMesh(
        this.parkedShadowGeo,
        this.parkedShadowMat,
        parkedShadows.length,
      )
      parkedShadows.forEach((mat, i) => shadowMesh.setMatrixAt(i, mat))
      shadowMesh.instanceMatrix.needsUpdate = true
      shadowMesh.renderOrder = 1
      shadowMesh.computeBoundingSphere()
      shadowMesh.userData.viewDist = PARKED_SHADOW_VIEW_DIST_M
      shadowMesh.userData.wetReflect = 'exclude'
      group.add(shadowMesh)
    }
    for (const list of buckets.values()) for (const item of list) this.itemPool.push(item)
    // 電線（たるみをつけて3区間で描く。1ピクセルの線）。
    // 基本分（5本まで）は750m、詳細分（6・7本目と引き込み線）は420mまで。
    // タイルごとの区間数に上限を敷き、密集地でも頂点数が膨らまないようにする
    {
      const caps = [MAX_BASE_WIRES_PER_TILE, MAX_DETAIL_WIRES_PER_TILE]
      for (let detail = 0; detail <= 1; detail++) {
        const cap = caps[detail]
        // 上限サイズの型付き配列に直接書き、実件数で切り取る
        const pts = new Float32Array(Math.min(cap, (wireIdx?.length ?? 0) + (shopDrops?.length ?? 0)) * 18)
        let at = 0
        let drawn = 0
        const emit = (rec: ArrayLike<number>, o: number) => {
          if (drawn >= cap || rec[o + 6] >= this.propDensity) return
          const x1 = rec[o], y1 = rec[o + 1], z1 = rec[o + 2]
          const x2 = rec[o + 3], y2 = rec[o + 4], z2 = rec[o + 5]
          const sag = rec[o + 7]
          let px = x1, py = y1, pz = z1
          for (let k = 1; k <= 3; k++) {
            const t = k / 3
            const cx = x1 + (x2 - x1) * t
            const cz = z1 + (z2 - z1) * t
            const cy = y1 + (y2 - y1) * t - sag * 4 * t * (1 - t)
            pts[at++] = px; pts[at++] = py; pts[at++] = pz
            pts[at++] = cx; pts[at++] = cy; pts[at++] = cz
            px = cx; py = cy; pz = cz
          }
          drawn++
        }
        for (const o of wireIdx ?? []) {
          if ((this.wires[o + 8] ? 1 : 0) === detail) emit(this.wires, o)
        }
        if (detail === 1) {
          for (const drop of shopDrops ?? []) emit(drop.rec, 0)
        }
        if (at) {
          const geo = new THREE.BufferGeometry()
          geo.setAttribute('position', new THREE.BufferAttribute(pts.slice(0, at), 3))
          geo.computeBoundingSphere()
          const lines = new THREE.LineSegments(geo, this.wireMat)
          lines.userData.viewDist = detail ? WIRE_DETAIL_VIEW_DIST : WIRE_VIEW_DIST
          group.add(lines)
        }
      }
    }
    // 木だけのタイルでも、表示の切り替えのためにグループは残す
    return group.children.length || this.builtTrees.length ? group : null
  }
}

/** タイル座標を1つの数に（座標は ±150km 以内を想定） */
function tileKey(tx: number, tz: number): number {
  return (tx + 512) * 2048 + (tz + 512)
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v || 0))
}

function disposeTile(group: THREE.Group): void {
  for (const child of group.children) {
    if (child instanceof THREE.InstancedMesh) child.dispose()
    else if (child instanceof THREE.LineSegments) child.geometry.dispose()
  }
  group.clear()
}
