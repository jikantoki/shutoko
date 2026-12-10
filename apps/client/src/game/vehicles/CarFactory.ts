/**
 * 車を「横から見たシルエット」を押し出して作る（モデリング不要）。
 *
 * 1台の車 = 下半分（ボディ色）＋ ガラスの箱（細め）＋ 屋根 ＋ タイヤ
 * ライト類は別のジオメトリにして、光らせる（ブルームで光がにじむ）。
 *
 * 形を変えたいときは、PROFILES の数字（x = 後ろから前への位置、y = 高さ、単位 m）をいじる。
 * バイクだけは形が違うので createBike で箱と円柱を組み合わせて作る（ライダー付き）。
 *
 * 座標: x = 前、y = 上、z = 右。原点は車の中心の真下（地面）。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  DEFAULT_CAR_OPTIONS,
  VEHICLE_TYPES,
  type CarModel,
  type CarOptions,
  type FogLamp,
  type Headlight,
  type VehicleType,
} from '@shutoko/shared'

type Pt = [number, number]

interface Part {
  pts: Pt[]
  /** 幅（車幅に対する割合） */
  width: number
  color: THREE.Color
}

interface Profile {
  parts: Part[]
  /** タイヤの位置（後ろからの距離） */
  wheels: number[]
  wheelR: number
  /** ライトの高さ */
  lightY: number
}

const BODY = new THREE.Color(1, 1, 1) // インスタンスの色（塗装）がそのまま出る
const GLASS = new THREE.Color(0.035, 0.04, 0.05)
const DARK = new THREE.Color(0.06, 0.06, 0.065)
const INTERIOR = new THREE.Color(0.04, 0.04, 0.045)
/** メッキ（グリルバー）。ボディのマテリアルはこの色の所を金属として描く */
const CHROME = new THREE.Color(0.82, 0.84, 0.86)
/** マフラー。ボディのマテリアルはこの色の所を金属として描く */
const HUB = new THREE.Color(0.55, 0.56, 0.58)

/** 形のデータがある車種（MOB の車種＋プレイヤー専用のクーペ） */
export type ModelName = VehicleType['name'] | CarModel

/** 大きさ（MOB の車種は VEHICLE_TYPES と同じ） */
const DIMS: Record<ModelName, { length: number; width: number }> = {
  sedan: { length: 4.7, width: 1.8 },
  'sedan-round': { length: 4.7, width: 1.8 },
  'sport-sedan': { length: 4.91, width: 1.8 },
  kei: { length: 3.4, width: 1.48 },
  'kei-round': { length: 3.4, width: 1.48 },
  'kei-wagon': { length: 3.4, width: 1.48 },
  'kei-truck': { length: 3.395, width: 1.475 },
  minivan: { length: 4.8, width: 1.8 },
  // タクシーは実車（4.40m）より 10% 短くしている（TAXI_X_SCALE）
  taxi: { length: 3.96, width: 1.695 },
  truck: { length: 7.6, width: 2.2 },
  bus: { length: 10.5, width: 2.5 },
  coupe: { length: 4.5, width: 1.82 },
  bike: { length: 2.1, width: 0.8 },
}

/** プレイヤーが選べる車種の表示名と性能 */
export const PLAYER_CARS: Record<CarModel, { label: string; note: string; maxSpeed: number; accel: number; grip: number }> = {
  sedan: { label: 'セダン', note: 'バランス型。最高速 約260km/h', maxSpeed: 72, accel: 7.5, grip: 10 },
  'sedan-round': { label: 'セダン（丸目）', note: '角丸ボディに丸いライト。性能はセダンと同じ', maxSpeed: 72, accel: 7.5, grip: 10 },
  'sport-sedan': { label: 'スポーツセダン', note: '低く長いFRセダン。大きな台形グリル、性能はセダンより少し上。最高速 約275km/h', maxSpeed: 76, accel: 8.6, grip: 10.8 },
  kei: { label: '軽自動車', note: '小回り重視。最高速 約140km/h', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-round': { label: '軽（丸目）', note: 'まるい軽。性能は軽自動車と同じ', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-wagon': { label: '軽スーパーハイトワゴン', note: '背の高い軽ワゴン。両側スライドドア、性能は軽自動車と同じ', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-truck': { label: '軽トラ', note: '平ボディのキャブオーバー軽トラック。性能は軽自動車より少し下。最高速 約130km/h', maxSpeed: 36, accel: 4.6, grip: 9 },
  minivan: { label: 'ミニバン', note: '背が高く重め。最高速 約190km/h', maxSpeed: 53, accel: 5.8, grip: 8.5 },
  taxi: { label: 'タクシー', note: '背の高いボックス型タクシー。側面にTAXIの文字、フォグランプなし・白いヘッドライト。性能はセダンより少し下。最高速 約170km/h', maxSpeed: 47, accel: 6, grip: 9 },
  coupe: { label: 'クーペ', note: '加速とグリップが強い。最高速 約290km/h', maxSpeed: 80, accel: 9.2, grip: 11.5 },
  bike: { label: 'バイク', note: '加速が鋭く小回りが利く。曲がるときに車体が傾く。最高速 約280km/h', maxSpeed: 78, accel: 10.5, grip: 10.5 },
}

/** ホイールベース（前後のタイヤの間隔、m）。短いほど小回りが利く */
export const WHEELBASE: Record<CarModel, number> = { sedan: 2.7, 'sedan-round': 2.7, 'sport-sedan': 2.92, kei: 2.3, 'kei-round': 2.3, 'kei-wagon': 2.4, 'kei-truck': 1.9, minivan: 2.85, taxi: 2.475, coupe: 2.6, bike: 1.45 }

const PROFILES: Record<Exclude<ModelName, 'bike'>, Profile> = {
  sedan: {
    parts: [
      { pts: [[0.05, 0.3], [4.62, 0.3], [4.7, 0.48], [4.68, 0.7], [4.45, 0.86], [3.7, 0.96], [0.4, 0.98], [0.05, 0.88], [0, 0.6]], width: 1, color: BODY },
      { pts: [[0.55, 0.96], [3.75, 0.95], [2.95, 1.4], [1.35, 1.41]], width: 0.84, color: GLASS },
      { pts: [[1.38, 1.38], [2.93, 1.38], [2.9, 1.45], [1.42, 1.45]], width: 0.8, color: BODY },
      { pts: [[0, 0.26], [4.7, 0.26], [4.7, 0.42], [0, 0.42]], width: 1.01, color: DARK },
    ],
    wheels: [0.95, 3.75],
    wheelR: 0.33,
    lightY: 0.72,
  },
  'sedan-round': {
    parts: [
      { pts: [[0.3, 0.3], [4.3, 0.3], [4.58, 0.38], [4.7, 0.55], [4.68, 0.72], [4.5, 0.86], [4.05, 0.95], [3.4, 0.99], [1.2, 1.0], [0.55, 0.97], [0.22, 0.88], [0.06, 0.72], [0.05, 0.52], [0.14, 0.38]], width: 1, color: BODY },
      { pts: [[0.8, 0.97], [3.5, 0.95], [3.25, 1.12], [2.85, 1.3], [2.3, 1.4], [1.65, 1.42], [1.2, 1.35], [0.92, 1.16]], width: 0.84, color: GLASS },
      { pts: [[1.25, 1.33], [1.7, 1.4], [2.28, 1.38], [2.75, 1.28], [2.68, 1.36], [2.25, 1.45], [1.68, 1.47], [1.3, 1.4]], width: 0.8, color: BODY },
      { pts: [[0.06, 0.26], [4.62, 0.26], [4.66, 0.4], [0.04, 0.4]], width: 1.01, color: DARK },
    ],
    wheels: [0.95, 3.75],
    wheelR: 0.33,
    lightY: 0.72,
  },
  'sport-sedan': {
    // クラウンRS（220系）風: 全長4.91・全幅1.80・全高1.455・ホイールベース2.92。
    // 長いボンネット、短いリアデッキ、ファストバック気味のルーフライン。
    // 押し出しの角の丸み（bevel 0.05）ぶん、形は実寸より少し内側に描く
    parts: [
      { pts: [[0.1, 0.28], [4.74, 0.28], [4.86, 0.42], [4.86, 0.62], [4.82, 0.78], [4.5, 0.88], [3.85, 0.94], [1.2, 0.99], [0.38, 1.0], [0.12, 0.95], [0.06, 0.72], [0.07, 0.45]], width: 1, color: BODY },
      { pts: [[0.58, 0.98], [3.52, 0.93], [2.74, 1.32], [1.56, 1.38], [0.98, 1.24]], width: 0.84, color: GLASS },
      { pts: [[1.52, 1.35], [2.7, 1.3], [2.66, 1.37], [1.6, 1.405]], width: 0.78, color: BODY },
      { pts: [[0.06, 0.24], [4.84, 0.24], [4.84, 0.38], [0.06, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.99, 3.91],
    wheelR: 0.34,
    lightY: 0.8,
  },
  kei: {
    parts: [
      { pts: [[0.02, 0.3], [3.38, 0.3], [3.4, 0.7], [3.15, 0.95], [0.05, 0.98], [0, 0.6]], width: 1, color: BODY },
      { pts: [[0.08, 0.97], [3.12, 0.95], [2.55, 1.69], [0.16, 1.7]], width: 0.9, color: GLASS },
      { pts: [[0.16, 1.67], [2.5, 1.67], [2.47, 1.75], [0.2, 1.75]], width: 0.86, color: BODY },
      { pts: [[0, 0.26], [3.4, 0.26], [3.4, 0.4], [0, 0.4]], width: 1.01, color: DARK },
    ],
    wheels: [0.6, 2.85],
    wheelR: 0.29,
    lightY: 0.8,
  },
  'kei-round': {
    parts: [
      { pts: [[0.28, 0.3], [3.1, 0.3], [3.32, 0.4], [3.4, 0.62], [3.34, 0.85], [3.12, 0.97], [2.7, 1.02], [0.7, 1.03], [0.35, 0.98], [0.12, 0.85], [0.04, 0.62], [0.1, 0.42]], width: 1, color: BODY },
      { pts: [[0.42, 1.0], [2.9, 0.98], [2.78, 1.2], [2.5, 1.46], [2.05, 1.62], [1.45, 1.68], [0.95, 1.64], [0.6, 1.42], [0.45, 1.18]], width: 0.9, color: GLASS },
      { pts: [[0.95, 1.62], [1.48, 1.67], [2.05, 1.6], [2.42, 1.45], [2.36, 1.53], [2.0, 1.67], [1.45, 1.73], [1.0, 1.68]], width: 0.86, color: BODY },
      { pts: [[0.06, 0.26], [3.34, 0.26], [3.36, 0.4], [0.04, 0.4]], width: 1.01, color: DARK },
    ],
    wheels: [0.6, 2.85],
    wheelR: 0.29,
    lightY: 0.78,
  },
  'kei-wagon': {
    parts: [
      // 下半分: 短いノーズ、ほぼ垂直のリア、ベルトラインは前下がり
      { pts: [[0.02, 0.3], [3.24, 0.3], [3.37, 0.38], [3.4, 0.55], [3.38, 0.74], [3.3, 0.9], [3.08, 0.99], [2.2, 1.04], [0.34, 1.06], [0.12, 1.02], [0.04, 0.88], [0.03, 0.55], [0.05, 0.38]], width: 1, color: BODY },
      // ガラス: 大きなフロントガラス、後ろまで続くサイドガラス
      { pts: [[0.14, 1.05], [2.98, 1.0], [2.72, 1.32], [2.48, 1.6], [2.34, 1.67], [0.3, 1.68], [0.16, 1.62]], width: 0.9, color: GLASS },
      { pts: [[0.22, 1.65], [2.36, 1.64], [2.42, 1.69], [2.34, 1.735], [0.3, 1.735], [0.2, 1.7]], width: 0.88, color: BODY },
      { pts: [[0.02, 0.24], [3.36, 0.24], [3.38, 0.38], [0.02, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.55, 2.95],
    wheelR: 0.29,
    lightY: 0.82,
  },
  'kei-truck': {
    // ハイゼットトラック／ピクシストラック風: 全長3.395・全幅1.475・全高1.78・ホイールベース1.90。
    // キャブ（後ろの端から約1.92mより前）だけを押し出し、荷台・鳥居・シャーシは箱の組み合わせで作る
    parts: [
      // キャブ下半分: ほぼ垂直のフロント、前輪はキャブ下
      { pts: [[1.92, 0.28], [3.3, 0.28], [3.38, 0.42], [3.395, 0.62], [3.38, 0.92], [3.3, 1.02], [2.0, 1.04], [1.94, 0.95], [1.92, 0.55]], width: 1, color: BODY },
      // ガラス: 大きなフロントガラスと、後ろ上がりのドア窓
      { pts: [[2.02, 1.03], [3.28, 1.02], [3.12, 1.62], [3.02, 1.7], [2.1, 1.7], [2.02, 1.6]], width: 0.92, color: GLASS },
      { pts: [[2.06, 1.68], [3.06, 1.68], [3.02, 1.78], [2.12, 1.78]], width: 0.88, color: BODY },
      // シャーシ（荷台下の黒い下回り。細めにしてホイールの外側を覆わない）
      { pts: [[0.04, 0.32], [3.28, 0.32], [3.28, 0.5], [0.04, 0.5]], width: 0.8, color: DARK },
    ],
    wheels: [0.85, 2.75],
    wheelR: 0.27,
    lightY: 0.88,
  },
  minivan: {
    parts: [
      { pts: [[0.02, 0.32], [4.75, 0.32], [4.8, 0.72], [4.3, 1.02], [0.05, 1.05], [0, 0.65]], width: 1, color: BODY },
      { pts: [[0.1, 1.04], [4.3, 1.0], [3.55, 1.78], [0.25, 1.8]], width: 0.88, color: GLASS },
      { pts: [[0.25, 1.77], [3.5, 1.76], [3.45, 1.85], [0.3, 1.85]], width: 0.84, color: BODY },
      { pts: [[0, 0.28], [4.8, 0.28], [4.8, 0.44], [0, 0.44]], width: 1.01, color: DARK },
    ],
    wheels: [0.95, 3.85],
    wheelR: 0.34,
    lightY: 0.85,
  },
  taxi: {
    // トヨタ JPN TAXI 風: 全長4.40・全幅1.695・全高1.75・ホイールベース2.75。
    // 背の高いボックス型、短いノーズ、大きなフロントガラス、ほぼ垂直のリア
    parts: [
      { pts: [[0.04, 0.3], [4.3, 0.3], [4.4, 0.45], [4.4, 0.78], [4.34, 0.95], [3.95, 1.02], [0.35, 1.04], [0.08, 1.0], [0.03, 0.7]], width: 1, color: BODY },
      // ガラス: 大きなフロントガラス、四角く大きい後席窓、ほぼ垂直のリアガラス
      { pts: [[0.18, 1.03], [3.9, 1.0], [3.35, 1.62], [3.15, 1.7], [0.35, 1.7], [0.2, 1.55]], width: 0.9, color: GLASS },
      { pts: [[0.3, 1.68], [3.18, 1.68], [3.12, 1.75], [0.38, 1.75]], width: 0.86, color: BODY },
      { pts: [[0.02, 0.24], [4.36, 0.24], [4.38, 0.38], [0.02, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.8, 3.55],
    wheelR: 0.32,
    lightY: 0.88,
  },
  truck: {
    parts: [
      { pts: [[0, 0.75], [5.55, 0.75], [5.55, 3.2], [0, 3.2]], width: 1, color: new THREE.Color(0.92, 0.92, 0.9) },
      { pts: [[5.65, 0.55], [7.6, 0.55], [7.6, 1.55], [5.65, 1.6]], width: 0.98, color: BODY },
      { pts: [[5.7, 1.6], [7.6, 1.55], [7.35, 2.5], [5.75, 2.55]], width: 0.94, color: GLASS },
      { pts: [[5.7, 2.5], [7.35, 2.48], [7.3, 2.65], [5.7, 2.65]], width: 0.94, color: BODY },
      { pts: [[0, 0.45], [7.6, 0.45], [7.6, 0.75], [0, 0.75]], width: 0.9, color: DARK },
    ],
    wheels: [0.9, 2.1, 6.6],
    wheelR: 0.48,
    lightY: 0.9,
  },
  coupe: {
    parts: [
      { pts: [[0.05, 0.28], [4.42, 0.28], [4.5, 0.45], [4.48, 0.62], [4.2, 0.76], [3.25, 0.88], [0.3, 0.93], [0.05, 0.84], [0, 0.55]], width: 1, color: BODY },
      { pts: [[0.5, 0.92], [3.3, 0.88], [2.45, 1.25], [1.15, 1.27]], width: 0.82, color: GLASS },
      { pts: [[1.2, 1.24], [2.42, 1.23], [2.38, 1.31], [1.25, 1.31]], width: 0.78, color: BODY },
      { pts: [[0.3, 0.9], [0.62, 0.9], [0.6, 0.98], [0.28, 0.98]], width: 1.0, color: BODY },
      { pts: [[0, 0.24], [4.5, 0.24], [4.5, 0.38], [0, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.85, 3.6],
    wheelR: 0.33,
    lightY: 0.66,
  },
  bus: {
    parts: [
      { pts: [[0, 0.35], [10.5, 0.35], [10.5, 1.3], [0, 1.3]], width: 1, color: BODY },
      { pts: [[0.05, 1.3], [10.48, 1.3], [10.42, 2.6], [0.1, 2.6]], width: 0.99, color: GLASS },
      { pts: [[0, 2.6], [10.45, 2.6], [10.4, 3.1], [0.05, 3.1]], width: 1, color: BODY },
    ],
    wheels: [2.2, 8.4],
    wheelR: 0.5,
    lightY: 0.8,
  },
}

function colorize(g: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g
  geo.clearGroups()
  const n = geo.attributes.position.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3)
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return geo
}

/** タイヤの中心の高さ（路面の描画ぶん少し浮かせて埋まらないように） */
const WHEEL_LIFT = 0.035

/**
 * 下辺にタイヤハウスのアーチを切り抜く。
 * 外周のうちタイヤの円の中に入る部分を、円の上側の弧に置き換える（円は下辺から入って、どこから出てもよい。
 * タイヤが前後の端に近くて、アーチが下辺の先の斜めの辺や前の面にかかる形でも切れる）。
 * 細い帯（サイドスカートなど）は、弧が帯の上の辺を突き抜けないように上の辺の少し下で止める
 * （突き抜けると形が自分自身と交差して、三角形に分けたときにタイヤの外側が帯の色で埋まってしまう）。
 */
function cutArches(pts: Pt[], wheels: number[], wheelR: number, archScale = 1.24): Pt[][] {
  const [a, b] = pts
  if (!a || !b || Math.abs(a[1] - b[1]) > 0.06 || b[0] - a[0] < 1.2) return [pts]
  const y0 = Math.min(a[1], b[1])
  const cy = wheelR + WHEEL_LIFT
  const archR = wheelR * archScale
  if (y0 > cy + archR * 0.55) return [pts]
  let area = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const q = pts[(i + 1) % pts.length]
    area += p[0] * q[1] - q[0] * p[1]
  }
  let poly = pts
  // 弧が帯の上の辺で止まった範囲（そこは帯を切り離す。細い切れ端を残すと、角の丸みでふくらんでタイヤの前を横切るため）
  const cuts: [number, number][] = []
  for (const wx of [...wheels].sort((x, y) => x - y)) poly = cutCircle(poly, wx, cy, archR, y0, area > 0, cuts)
  if (cuts.length === 0) return [poly]
  const pieces: Pt[][] = []
  let from = -Infinity
  for (const [x1, x2] of [...cuts, [Infinity, Infinity] as [number, number]]) {
    let piece = poly
    if (from > -Infinity) piece = clipX(piece, from, false)
    if (x1 < Infinity && piece.length >= 3) piece = clipX(piece, x1, true)
    if (piece.length >= 3) pieces.push(piece)
    from = x2
  }
  return pieces
}

function cutCircle(poly: Pt[], cx: number, cy: number, R: number, y0: number, ccw: boolean, cuts: [number, number][]): Pt[] {
  const inCircle = (p: Pt) => (p[0] - cx) ** 2 + (p[1] - cy) ** 2 < R * R
  const start = poly.findIndex((p) => !inCircle(p))
  if (start < 0) return poly
  const n = poly.length
  // 縦の線 x で、下辺のすぐ上の点を含む区間の上の端（細い帯なら帯の上の辺）
  const topAt = (x: number): number => {
    const ys: number[] = []
    for (let i = 0; i < n; i++) {
      const p = poly[i]
      const q = poly[(i + 1) % n]
      if ((p[0] - x) * (q[0] - x) > 0 || p[0] === q[0]) continue
      ys.push(p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]))
    }
    ys.sort((u, v) => u - v)
    for (let k = 0; k + 1 < ys.length; k += 2) if (ys[k] <= y0 + 0.005 && y0 + 0.005 <= ys[k + 1]) return ys[k + 1]
    return Infinity
  }
  const out: Pt[] = []
  let inside = false
  let cutting = false
  let entry: Pt = [0, 0]
  for (let k = 0; k < n; k++) {
    const p = poly[(start + k) % n]
    const q = poly[(start + k + 1) % n]
    if (!cutting) out.push(p)
    // p → q と円の交点（進む順）
    const dx = q[0] - p[0]
    const dy = q[1] - p[1]
    const fx = p[0] - cx
    const fy = p[1] - cy
    const A = dx * dx + dy * dy
    const B = 2 * (fx * dx + fy * dy)
    const C = fx * fx + fy * fy - R * R
    const disc = B * B - 4 * A * C
    if (disc <= 1e-12 || A < 1e-12) continue
    const sq = Math.sqrt(disc)
    for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
      if (t <= 1e-9 || t >= 1 - 1e-9) continue
      const pt: Pt = [p[0] + dx * t, p[1] + dy * t]
      if (!inside) {
        inside = true
        // 円の左側（タイヤの後ろ）から入ったときだけ切る。右側から入るのは帯の上の辺を戻ってくるところ
        if (pt[0] < cx) {
          cutting = true
          entry = pt
          out.push(pt)
        }
      } else {
        inside = false
        if (cutting) {
          // 入った点から出た点まで、円の上側を回る弧
          const te = Math.atan2(entry[1] - cy, entry[0] - cx)
          let tx = Math.atan2(pt[1] - cy, pt[0] - cx)
          if (ccw) {
            if (tx >= te) tx -= Math.PI * 2
          } else if (tx <= te) tx += Math.PI * 2
          const seg = Math.max(2, Math.ceil(Math.abs(tx - te) / (Math.PI / 14)))
          let c0 = Infinity
          let c1 = -Infinity
          for (let i = 1; i < seg; i++) {
            const th = te + ((tx - te) * i) / seg
            const x = cx + R * Math.cos(th)
            const y = cy + R * Math.sin(th)
            const top = topAt(x) - 0.01
            if (y > top) {
              c0 = Math.min(c0, x)
              c1 = Math.max(c1, x)
            }
            out.push([x, Math.min(y, top)])
          }
          if (c0 < c1) cuts.push([c0, c1])
          out.push(pt)
          cutting = false
        }
      }
    }
  }
  return out
}

/** タイヤハウスの内側（アーチの天井。切り抜いた穴の奥をふさぐ） */
function archTub(cx: number, cy: number, r: number, halfWidth: number): THREE.BufferGeometry {
  const SEG = 20
  const pos: number[] = []
  const nor: number[] = []
  const idx: number[] = []
  for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI
    const px = Math.cos(a)
    const py = Math.sin(a)
    pos.push(cx + px * r, cy + py * r, -halfWidth, cx + px * r, cy + py * r, halfWidth)
    nor.push(-px, -py, 0, -px, -py, 0)
  }
  for (let i = 0; i < SEG; i++) {
    const k = i * 2
    idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

/** 上に行くほど幅を絞る割合（extrude の taper と同じ式）。y0〜y1 は形の高さの範囲 */
function taperScale(y: number, y0: number, y1: number, taper: number): number {
  const t = Math.min(1, Math.max(0, (y - y0) / Math.max(y1 - y0, 0.01)))
  return 1 - taper * t * t * (3 - 2 * t)
}

function extrude(pts: Pt[], depth: number, L: number, taper = 0, bevel = 0.04, steps = 1, bevelSegments = bevel > 0.05 ? 3 : 1): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x - L / 2, y)))
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments,
    curveSegments: 2,
  })
  g.translate(0, 0, -depth / 2)
  if (taper > 0) {
    // 上に行くほど幅を絞る（台形化）。Aピラー・Cピラーに傾きがつき、乗用車のシルエットになる
    const ys = pts.map(([, y]) => y)
    const y0 = Math.min(...ys)
    const y1 = Math.max(...ys)
    const pos = g.attributes.position
    for (let i = 0; i < pos.count; i++) {
      pos.setZ(i, pos.getZ(i) * taperScale(pos.getY(i), y0, y1, taper))
    }
    pos.needsUpdate = true
    g.computeVertexNormals()
  }
  return g
}

/** 多角形の外周と横線 y の交点のうち、いちばん後ろ（x が小さい）の x */
function rearXAt(pts: Pt[], y: number): number {
  let best = Infinity
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue
    best = Math.min(best, a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]))
  }
  return best
}

/** 三角形（3D の点の並び）を、高さ y0〜y1 の範囲に切り取る */
function clipPolyY(poly: THREE.Vector3[], y: number, keepAbove: boolean): THREE.Vector3[] {
  const out: THREE.Vector3[] = []
  const inside = (p: THREE.Vector3) => (keepAbove ? p.y >= y : p.y <= y)
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    if (inside(a)) out.push(a)
    if (inside(a) !== inside(b)) out.push(a.clone().lerp(b, (y - a.y) / (b.y - a.y)))
  }
  return out
}

/**
 * ボディの表面に貼る薄い皮（テールランプなどを、ボディの面にぴったり沿わせて描く）。
 * extrude で作った形（pts・depth・taper・bevel が同じ）を lift だけ大きくして、
 * 後ろの面（と角の丸み、corner なら横の面の後ろ寄り reach m まで）の高さ y0〜y1 の部分だけを残す。
 * corner: 左右の角（後ろの面の外側 width m ＋角の丸み＋横の面）/ そうでなければ真ん中の幅 width m の後ろの面だけ
 */
function rearSkin(
  pts: Pt[], depth: number, L: number, taper: number, bevel: number, lift: number,
  r: { y0: number; y1: number; corner: boolean; width: number; reach: number; rearOnly?: boolean },
): THREE.BufferGeometry {
  const segs = bevel > 0.05 ? 3 : 1
  const g = extrude(pts, depth, L, taper, bevel + lift, Math.ceil(depth / 0.02), segs)
  const ys = pts.map(([, y]) => y)
  const ty0 = Math.min(...ys)
  const ty1 = Math.max(...ys)
  const halfCap = depth / 2 + bevel + lift
  const pos = g.attributes.position
  const out: number[] = []
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3()
  const n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3()
  for (let i = 0; i < pos.count; i += 3) {
    va.fromBufferAttribute(pos, i)
    vb.fromBufferAttribute(pos, i + 1)
    vc.fromBufferAttribute(pos, i + 2)
    n.crossVectors(e1.subVectors(vb, va), e2.subVectors(vc, va)).normalize()
    if (Math.abs(n.z) > 0.985) continue // 横の面（下で別に作る）
    if (r.rearOnly && n.x > -0.8) continue // 後ろから見える面だけ（角の丸みの横寄りは除く）
    const cy = (va.y + vb.y + vc.y) / 3
    const cx = (va.x + vb.x + vc.x) / 3 + L / 2
    if (cx > rearXAt(pts, Math.min(Math.max(cy, ty0 + 0.001), ty1 - 0.001)) + 0.005) continue // 後ろの面と角の丸み以外
    const zu = Math.abs((va.z + vb.z + vc.z) / 3) / taperScale(cy, ty0, ty1, taper)
    if (r.corner ? zu < halfCap - lift - r.width : zu > r.width / 2) continue
    let poly = clipPolyY([va.clone(), vb.clone(), vc.clone()], r.y0, true)
    poly = poly.length ? clipPolyY(poly, r.y1, false) : poly
    for (let k = 1; k + 1 < poly.length; k++) tri(poly[0], poly[k], poly[k + 1])
  }
  if (r.corner && r.reach > 0) {
    // 横の面（ボディの横の面と同じ三角形分割で z を求め、細かい格子で貼る）
    let cap = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))).extractPoints(2).shape
    if (!THREE.ShapeUtils.isClockWise(cap)) cap = cap.reverse()
    const faces = THREE.ShapeUtils.triangulateShape(cap, [])
    const capS = (x: number, y: number): number => {
      for (const [ia, ib, ic] of faces) {
        const A = cap[ia], B = cap[ib], C = cap[ic]
        const d = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y)
        if (Math.abs(d) < 1e-12) continue
        const wa = ((B.y - C.y) * (x - C.x) + (C.x - B.x) * (y - C.y)) / d
        const wb = ((C.y - A.y) * (x - C.x) + (A.x - C.x) * (y - C.y)) / d
        const wc = 1 - wa - wb
        if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue
        return wa * taperScale(A.y, ty0, ty1, taper) + wb * taperScale(B.y, ty0, ty1, taper) + wc * taperScale(C.y, ty0, ty1, taper)
      }
      return taperScale(y, ty0, ty1, taper)
    }
    const NX = 4, NY = 14
    const grid: THREE.Vector3[][] = []
    for (let j = 0; j <= NY; j++) {
      const y = r.y0 + ((r.y1 - r.y0) * j) / NY
      const x0 = rearXAt(pts, y) + 0.002
      const row: THREE.Vector3[] = []
      for (let k = 0; k <= NX; k++) {
        const x = x0 + (r.reach * k) / NX
        row.push(new THREE.Vector3(x - L / 2, y, halfCap * capS(x, y)))
      }
      grid.push(row)
    }
    for (const side of [1, -1]) {
      const P = (j: number, k: number) => { const v = grid[j][k].clone(); v.z *= side; return v }
      for (let j = 0; j < NY; j++) {
        for (let k = 0; k < NX; k++) {
          if (side > 0) {
            tri(P(j, k), P(j, k + 1), P(j + 1, k + 1))
            tri(P(j, k), P(j + 1, k + 1), P(j + 1, k))
          } else {
            tri(P(j, k), P(j + 1, k + 1), P(j, k + 1))
            tri(P(j, k), P(j + 1, k), P(j + 1, k + 1))
          }
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3))
  geo.computeVertexNormals()
  return geo
}

export interface CarGeometry {
  name: ModelName
  length: number
  /** 車幅（当たり判定用） */
  width: number
  /** バックランプ（バック中だけ表示） */
  reverse: THREE.BufferGeometry
  /** ボディ・車内（不透明） */
  body: THREE.BufferGeometry
  /** タイヤとホイール1輪分（中心が原点。回転させるため1輪ずつ置く） */
  wheel: THREE.BufferGeometry
  /** 各タイヤの中心位置（x = 前後、z = 左右） */
  wheelCenters: { x: number; z: number }[]
  /** タイヤの半径（回転速度の計算用） */
  wheelRadius: number
  /** タイヤの幅（ブレーキキャリパーをホイールの面の奥に置くため） */
  wheelWidth: number
  /** ガラス（高画質では透けて見える） */
  glass: THREE.BufferGeometry
  /** 後ろのガラス（リアガラススモークで暗くする部分。ない車種は空） */
  rearGlass: THREE.BufferGeometry
  /** テールランプ・ナンバー灯（ブレーキで明るくなる） */
  lights: THREE.BufferGeometry
  /** ヘッドライト（色は車ごとに変える。形は白） */
  heads: THREE.BufferGeometry
  /** フォグランプ（付いている車だけ描く。形は白） */
  fog: THREE.BufferGeometry
  /** ナンバープレートの位置（車の中心から。x = 前後、y = 高さ、z = 左右のずれ。省略は中央） */
  plateRear: { x: number; y: number; z?: number }
  /** 前のナンバー（バイクは無し） */
  plateFront: { x: number; y: number; z?: number } | null
  /** ナンバーの大きさの倍率（バイクは小さい） */
  plateScale: number
  /** 曲がるときに内側へ傾く（バイク） */
  leans: boolean
}

const WHITE = new THREE.Color(1, 1, 1)

/** ヘッドライトの色（明るさ込み） */
export const HEAD_COLORS: Record<Headlight, THREE.Color> = {
  white: new THREE.Color(1.85, 1.95, 2.3), // HID・LED の青白い光
  halogen: new THREE.Color(2.1, 1.8, 1.25), // ハロゲンの暖かい白
  yellow: new THREE.Color(2.2, 1.55, 0.32),
}
/** フォグランプの色（なしは描かない） */
export const FOG_COLORS: Record<Exclude<FogLamp, 'off'>, THREE.Color> = {
  yellow: new THREE.Color(2.2, 1.45, 0.22),
  white: new THREE.Color(2.0, 2.0, 2.15),
}
/** リアガラススモークの暗さ（ガラスの色にかける） */
export const SMOKE_TINT = new THREE.Color(0.22, 0.22, 0.24)

/** 多角形（x, y の並び）を、x = split の線で切って後ろ側（rear）か前側を残す */
function clipX(pts: Pt[], split: number, rear: boolean): Pt[] {
  const inside = (p: Pt) => (rear ? p[0] <= split : p[0] >= split)
  const out: Pt[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    const ia = inside(a), ib = inside(b)
    if (ia) out.push(a)
    if (ia !== ib) {
      const t = (split - a[0]) / (b[0] - a[0])
      out.push([split, a[1] + (b[1] - a[1]) * t])
    }
  }
  return out
}
const TAIL = new THREE.Color(0.95, 0.008, 0.006)
/** スモークテール（不点灯時はほぼ黒でガラスに溶け込み、ブレーキで赤く光る） */
const TAIL_SMOKE = new THREE.Color(0.55, 0.014, 0.012)
const PLATE = new THREE.Color(0.85, 0.85, 0.8)
const REVERSE = new THREE.Color(2.2, 2.2, 2.1)

/**
 * ライトの形に、スモークテールかどうかを付ける（0 = ふつう、1 = スモークのテール、2 = スモークのハイマウントストップランプ）。
 * ライトの材質が、消灯・車幅灯・ブレーキでの明るさを変える
 */
function smokeAttr(g: THREE.BufferGeometry, smoke: boolean | number): THREE.BufferGeometry {
  const v = typeof smoke === 'number' ? smoke : smoke ? 1 : 0
  g.setAttribute('smoke', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(v), 1))
  return g
}

/** タイヤハウスのアーチの半径（タイヤの半径の何倍か） */
const ARCH_SCALE = (name: ModelName) => (name === 'kei-wagon' ? 1.32 : 1.24)

/** ワゴンのヘッドライト（片側2灯）の高さ・車の端からの距離・半径 */
const WAGON_HEAD = { y: 0.83, z1: 0.2, z2: 0.38, r: 0.055 }

/**
 * 横から見た形の、高さ y での鼻先の面（後ろの端からの x、外向きの法線、傾き）。
 * extrude の bevel ぶん外へふくらんだ面を返す。
 */
function frontSurface(pts: Pt[], y: number, bevel: number): { x: number; nx: number; ny: number; angle: number } {
  let best = { x: -Infinity, nx: 1, ny: 0, angle: 0 }
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue
    const x = a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])
    if (x <= best.x) continue
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    let nx = dy / len
    let ny = -dx / len
    if (nx < 0) {
      nx = -nx
      ny = -ny
    }
    // ふくらませた線（元の辺を法線方向に bevel ずらした線）の、高さ y での x
    const sx = x + nx * bevel - (ny * bevel * dx) / dy
    best = { x: sx, nx, ny, angle: Math.atan2(ny, nx) }
  }
  return best
}

/** 横から見た形の、高さ y での後ろの面（後ろの端からの x。bevel ぶん外へふくらんだ面） */
function rearSurfaceX(pts: Pt[], y: number, bevel: number): number {
  let best = Infinity
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue
    const x = a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])
    if (x >= best) continue
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    let nx = dy / len
    let ny = -dx / len
    if (nx > 0) {
      nx = -nx
      ny = -ny
    }
    best = x + nx * bevel - (ny * bevel * dx) / dy
  }
  return best
}

/** 2点を結ぶ細い棒（ドアの合わせ目・ゴムパッキンなど）。w = 幅、h = 厚み（面から出る高さ） */
function seamBar(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, up: THREE.Vector3): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a)
  const len = dir.length()
  dir.normalize()
  // up（面の外向き）と dir に直交する向きを幅の向きにする
  const n = new THREE.Vector3().crossVectors(dir, new THREE.Vector3().crossVectors(up, dir)).normalize()
  // 右手系の向き（左手系にすると面の表裏が逆になって、外から見えなくなる）
  const across = new THREE.Vector3().crossVectors(dir, n)
  const g = new THREE.BoxGeometry(len, h, w)
  const m = new THREE.Matrix4().makeBasis(dir, n, across)
  g.applyMatrix4(m)
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
  return g
}

/** MOB の車種番号から作る */
export function buildCar(typeIndex: number): CarGeometry {
  return buildCarModel(VEHICLE_TYPES[typeIndex].name)
}

const geometryCache = new Map<ModelName, CarGeometry>()

/** 車種名から作る（同じ車種は作り置きを使い回す） */
export function buildCarModel(name: ModelName): CarGeometry {
  const cached = geometryCache.get(name)
  if (cached) return cached
  const g = createCar(name)
  g.body = mergeGeometries([g.body, caliperGeometry(g)])!
  geometryCache.set(name, g)
  return g
}

/**
 * ブレーキキャリパーの印の色。ボディの形のうちこの頂点の色の所を、ボディのマテリアルがキャリパーの色で塗る
 * （プレイヤー・ほかのプレイヤーはマテリアルごとの色 setCaliperColor、MOB はインスタンスごとの色 instanceCaliper）。
 * 色の赤がマイナスのときはキャリパーを描かない（鉄チンホイールの車）
 */
export const CALIPER_MARK = new THREE.Color(0.123, 0.456, 0.789)
/** ホイールの面からブレーキディスクの面までの奥行き（タイヤの幅に対する割合）。キャリパーはこの間に置く */
const WHEEL_RECESS = 0.27

/**
 * 各輪のブレーキキャリパー（ボディの一部。タイヤと一緒には回らない）。
 * ホイールの面とその奥のブレーキディスクの間に、ディスクの後ろ寄り・少し上を抱える弓形の箱を置く。
 * スポークのすき間（鉄チンは穴）から見える
 */
function caliperGeometry(g: CarGeometry): THREE.BufferGeometry {
  const r = g.wheelRadius
  const recess = g.wheelWidth * WHEEL_RECESS
  const cy = wheelCenterY(g)
  const depth = recess * 0.6
  const r1 = r * 0.24
  const r2 = r * 0.43
  // 角度は前（+x）から上回り。後ろ寄り・少し上（真後ろから 20° 上）を中心に ±27°
  const ac = Math.PI - 0.35
  const a0 = ac - 0.47
  const a1 = ac + 0.47
  const list: THREE.BufferGeometry[] = []
  for (const c of g.wheelCenters) {
    const side = c.z >= 0 ? 1 : -1 // バイク（z = 0）は右側だけ
    const shape = new THREE.Shape()
    shape.absarc(0, 0, r2, a0, a1, false)
    shape.absarc(0, 0, r1, a1, a0, true)
    shape.closePath()
    const cal = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.006,
      bevelSegments: 1,
      curveSegments: 8,
    })
    cal.deleteAttribute('uv')
    // ホイールの面（c.z ± 幅/2）から奥へ recess の真ん中あたり
    const zFace = c.z + (side * g.wheelWidth) / 2
    cal.translate(c.x, cy, zFace - side * recess * 0.5 - depth / 2)
    list.push(colorize(cal, CALIPER_MARK))
  }
  return mergeGeometries(list)!
}

/**
 * プレイヤー・ほかのプレイヤーの車のキャリパーの色（ボディのマテリアルごと。'#rrggbb'）。
 * 鉄チンホイール（wheelMaterial = 'steel'）のときは付けない（キャリパーを描かない）
 */
export function setCaliperColor(m: THREE.Material, hex: string, wheelMaterial: CarOptions['wheelMaterial']): void {
  const u = (m.userData as { caliper?: { value: THREE.Color } }).caliper
  if (!u) return
  if (wheelMaterial === 'steel') u.value.setRGB(-1, 0, 0, THREE.LinearSRGBColorSpace)
  else u.value.set(hex)
}

/**
 * タクシーの前後方向の縮め方。形は実車（JPN TAXI、全長4.40m）の寸法で作り、最後に前後だけ 0.9 倍して全長 3.96m にする
 * （タイヤは縮めない。タイヤハウスのアーチは縮めた後に丸くなるよう、切り抜くときだけ縮めた座標で切る）
 */
const TAXI_X_SCALE = 0.9

/** 軽トラの後ろのアオリ（後板）の後ろの面の位置（後ろの端から m）。テールランプの後ろの面をここにそろえる */
const KT_REAR = 0.02

/** 前後だけ縮める車種は、縮めた座標でタイヤハウスを丸く切り抜いてから、元の座標に戻す */
function cutArchesScaled(pts: Pt[], wheels: number[], wheelR: number, archScale: number, xs: number): Pt[][] {
  if (xs === 1) return cutArches(pts, wheels, wheelR, archScale)
  const scaled = pts.map(([x, y]): Pt => [x * xs, y])
  return cutArches(scaled, wheels.map((w) => w * xs), wheelR, archScale).map((pc) => pc.map(([x, y]): Pt => [x / xs, y]))
}

function createCar(name: ModelName): CarGeometry {
  if (name === 'bike') return createBike()
  const p = PROFILES[name]
  /** 前後の縮め方（タクシーだけ 0.9） */
  const XS = name === 'taxi' ? TAXI_X_SCALE : 1
  // 形を作るときの全長（縮める前）
  const L = DIMS[name].length / XS
  const W = DIMS[name].width
  const parts: THREE.BufferGeometry[] = []
  const glassParts: THREE.BufferGeometry[] = []
  let beltY = Infinity
  let glassMinX = Infinity
  let glassMaxX = -Infinity
  const rearParts: THREE.BufferGeometry[] = []
  // 後ろのガラス（Bピラーより後ろ）を分ける。バス・トラックは分けない
  const round = name.endsWith('-round')
  const wagon = name === 'kei-wagon' // 軽スーパーハイトワゴン（パレットSW風）
  const sport = name === 'sport-sedan' // スポーツセダン（クラウンRS風）
  const keiTruck = name === 'kei-truck' // 軽トラ（ハイゼットトラック風）
  const taxi = name === 'taxi' // タクシー（JPN TAXI風）
  const bevel = round ? 0.09 : wagon ? 0.07 : sport ? 0.05 : keiTruck ? 0.03 : taxi ? 0.05 : 0.04
  const rearShare = keiTruck ? 0 : taxi ? 0.55 : name === 'minivan' || name.startsWith('kei') ? 0.58 : name === 'bus' || name === 'truck' ? 0 : 0.47
  /** 後ろのガラスの形と厚み（ワゴンのテールランプをこの面に沿わせる） */
  let rearGlassPts: Pt[] = []
  let rearGlassDepth = 0
  /** Bピラーの位置（後ろの端から） */
  let bPillarX = NaN
  /** 前のガラスの形と厚み（ワゴンの Aピラーをこの角に沿わせる） */
  let frontGlassPts: Pt[] = []
  let frontGlassDepth = 0
  for (const part of p.parts) {
    if (part.color === GLASS && rearShare > 0) {
      let x0 = Infinity, x1 = -Infinity
      for (const [x] of part.pts) {
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
      }
      const split = x0 + (x1 - x0) * rearShare
      bPillarX = split
      const depth = W * part.width - 0.08
      const rear = clipX(part.pts, split, true)
      const front = clipX(part.pts, split, false)
      if (rear.length >= 3) rearParts.push(colorize(extrude(rear, depth, L, 0.16, bevel), GLASS))
      if (rear.length >= 3) {
        rearGlassPts = rear
        rearGlassDepth = depth
      }
      if (front.length >= 3) {
        frontGlassPts = front
        frontGlassDepth = depth
      }
      if (front.length >= 3) glassParts.push(colorize(extrude(front, depth, L, 0.16, bevel), GLASS))
      // Bピラー（前と後ろのガラスの境目）
      const ys = part.pts.map(([, y]) => y)
      const pillar = new THREE.BoxGeometry(0.1, Math.max(...ys) - Math.min(...ys) - 0.04, depth + 0.02)
      pillar.translate(split - L / 2, (Math.max(...ys) + Math.min(...ys)) / 2, 0)
      parts.push(colorize(pillar, DARK))
      for (const [x, y] of part.pts) {
        beltY = Math.min(beltY, y)
        glassMinX = Math.min(glassMinX, x)
        glassMaxX = Math.max(glassMaxX, x)
      }
      continue
    }
    const minY = Math.min(...part.pts.map(([, y]) => y))
    const taper = part.color === GLASS ? 0.16 : part.width < 0.9 && minY > 0.8 ? 0.12 : 0
    // 下部のボディはタイヤハウスを切り抜いて、タイヤとホイールが全部見えるようにする
    const pieces =
      part.color !== GLASS && part.width >= 0.9 && minY < p.wheelR + 0.3
        ? cutArchesScaled(part.pts, p.wheels, p.wheelR, ARCH_SCALE(name), XS)
        : [part.pts]
    if (part.color !== GLASS) {
      for (const pc of pieces) parts.push(colorize(extrude(pc, W * part.width - 0.08, L, taper, bevel), part.color))
      continue
    }
    // ガラス（バス・トラックなど、前後に分けない車種）
    glassParts.push(colorize(extrude(part.pts, W * part.width - 0.08, L, taper, bevel), part.color))
    for (const [x, y] of part.pts) {
      beltY = Math.min(beltY, y)
      glassMinX = Math.min(glassMinX, x)
      glassMaxX = Math.max(glassMaxX, x)
    }
  }
  // 車内（ガラスが透けたときに見える座席とダッシュボード）
  if (glassParts.length > 0) {
    const seatW = W * 0.36
    const inX0 = glassMinX - L / 2 + 0.35
    const inX1 = glassMaxX - L / 2 - 0.35
    // タクシーは5人乗り（前2席＋後ろ3席の2列）
    const rows = taxi ? 2 : Math.max(1, Math.floor((inX1 - inX0) / 1.0))
    for (let r = 0; r < rows; r++) {
      const x = inX0 + ((r + 0.5) * (inX1 - inX0)) / rows
      for (const side of [-1, 1]) {
        const seat = new THREE.BoxGeometry(0.5, 0.55, seatW)
        seat.translate(x, beltY + 0.1, side * W * 0.2)
        parts.push(colorize(seat, INTERIOR))
      }
    }
  }
  const ARCH = new THREE.Color(0.012, 0.012, 0.014)
  for (const wx of p.wheels) {
    // タイヤハウスの天井と奥の壁（ホイールの後ろは暗く沈める）。半径は切り抜いたアーチと同じ
    const archR = p.wheelR * ARCH_SCALE(name)
    parts.push(colorize(archTub(wx - L / 2, p.wheelR + WHEEL_LIFT, archR, W / 2 - 0.16), ARCH))
    for (const side of [-1, 1]) {
      const wall = new THREE.CircleGeometry(archR, 28)
      if (side < 0) wall.rotateY(Math.PI)
      wall.translate(wx - L / 2, p.wheelR + WHEEL_LIFT, side * (W / 2 - 0.31))
      parts.push(colorize(wall, ARCH))
    }
  }
  if (name !== 'bus' && name !== 'truck') {
    // ドアミラー（開いた状態）。窓の前の下の角の、ボディの横の面から外へ張り出す。
    // 鏡の箱は横（車の外側）に長く、前後に薄い。後ろ向きの面に暗い鏡を貼る
    const sideZ = W / 2 - 0.04 + bevel // ボディの横の面
    const mx = glassMaxX - L / 2 - (keiTruck ? 0.14 : 0.3)
    const my = beltY + (keiTruck ? 0.3 : 0.11)
    for (const side of [-1, 1]) {
      if (taxi) {
        // フェンダーミラー: 前フェンダーの上から伸びるステー＋メッキの鏡
        const stalk = new THREE.BoxGeometry(0.035, 0.24, 0.035)
        stalk.rotateZ(-0.18)
        stalk.translate(4.02 - L / 2, 1.08, side * (W / 2 - 0.1))
        parts.push(colorize(stalk, DARK))
        const mirror = new THREE.BoxGeometry(0.08, 0.12, 0.2)
        mirror.translate(3.98 - L / 2, 1.22, side * (W / 2 - 0.02))
        parts.push(colorize(mirror, CHROME))
        const glass = new THREE.BoxGeometry(0.01, 0.1, 0.17)
        glass.translate(3.98 - L / 2 - 0.045, 1.22, side * (W / 2 - 0.02))
        parts.push(colorize(glass, GLASS))
        continue
      }
      const stalk = new THREE.BoxGeometry(0.1, 0.05, 0.14)
      stalk.translate(mx + 0.02, my - 0.035, side * (sideZ + 0.01))
      parts.push(colorize(stalk, DARK))
      const out = side * (sideZ + 0.05 + 0.11) // 鏡の箱の真ん中
      if (round) {
        const mirror = new THREE.SphereGeometry(0.11, 14, 10)
        mirror.scale(0.5, 0.68, 1.0)
        mirror.translate(mx, my, out)
        parts.push(colorize(mirror, BODY))
        const glass = new THREE.CircleGeometry(0.085, 16)
        glass.rotateY(-Math.PI / 2)
        glass.scale(1, 0.72, 1)
        glass.translate(mx - 0.052, my, out)
        parts.push(colorize(glass, GLASS))
      } else {
        const mirror = new THREE.BoxGeometry(0.1, 0.15, 0.22)
        mirror.translate(mx, my, out)
        parts.push(colorize(mirror, keiTruck ? DARK : BODY))
        const glass = new THREE.BoxGeometry(0.01, 0.12, 0.19)
        glass.translate(mx - 0.051, my, out)
        parts.push(colorize(glass, GLASS))
      }
    }
    // ボディ側面のキャラクターラインとドアハンドル
    for (const side of [-1, 1]) {
      if (wagon) {
        // スライドドアのレール（後ろ寄りの横線）とサイドスカート
        const rail = new THREE.BoxGeometry(0.85, 0.03, 0.016)
        rail.translate(0.55 - L / 2, 0.68, side * (sideZ + 0.004))
        parts.push(colorize(rail, DARK))
        const skirt = new THREE.BoxGeometry(1.55, 0.13, 0.03)
        skirt.translate(1.75 - L / 2, 0.2, side * (W / 2 - 0.04))
        parts.push(colorize(skirt, BODY))
        // Cピラー（後ろの小窓との境目）
        const cpillar = new THREE.BoxGeometry(0.09, 0.62, 0.03)
        cpillar.translate(0.62 - L / 2, 1.36, side * (W / 2 - 0.06))
        parts.push(colorize(cpillar, DARK))
        // ドアの合わせ目（横の面に細い線）。前のドア（前輪のアーチのすぐ後ろ〜Bピラー）と、
        // その後ろのスライドドア（Bピラー〜後ろのレールの始まり）。下の端は車体の下の黒い帯のすぐ上
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        const doorBottom = 0.48
        const top = beltY - 0.02
        const frontArchRear = p.wheels[p.wheels.length - 1] - p.wheelR * ARCH_SCALE(name) - 0.06
        // 前のドア: 前の端はアーチの後ろから、窓の前の下の角へ斜めに上がる
        seam([[frontArchRear, doorBottom], [frontArchRear + 0.04, 0.72], [glassMaxX - 0.2, top]])
        seam([[bPillarX + 0.03, doorBottom], [bPillarX + 0.03, top]])
        seam([[bPillarX + 0.03, doorBottom], [frontArchRear, doorBottom]])
        // スライドドア
        const slideRear = 0.55 + 0.43
        seam([[bPillarX - 0.03, doorBottom], [bPillarX - 0.03, top]])
        seam([[slideRear, doorBottom], [slideRear, top]])
        seam([[slideRear, doorBottom], [bPillarX - 0.03, doorBottom]])
      }
      if (sport) {
        // サイドスカート（前後輪の間だけ。タイヤハウスにはかからない長さ）
        const skirt = new THREE.BoxGeometry(1.9, 0.13, 0.03)
        skirt.translate(2.45 - L / 2, 0.21, side * (W / 2 - 0.03))
        parts.push(colorize(skirt, DARK))
        // 下側のキャラクターライン
        const lower = new THREE.BoxGeometry(1.9, 0.02, 0.014)
        lower.translate(-0.1, 0.52, side * (sideZ + 0.004))
        parts.push(colorize(lower, DARK))
        // Cピラーの小窓（6ライトウィンドウ）の境目
        const cpillar = new THREE.BoxGeometry(0.07, 0.36, 0.03)
        cpillar.rotateZ(0.55)
        cpillar.translate(1.04 - L / 2, 1.13, side * (W / 2 - 0.17))
        parts.push(colorize(cpillar, DARK))
        // ドアの合わせ目（前ドア・後ドア）
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        const top = beltY - 0.02
        seam([[3.32, 0.45], [3.32, top]])
        seam([[bPillarX + 0.03, 0.45], [bPillarX + 0.03, top]])
        seam([[bPillarX - 0.03, 0.45], [bPillarX - 0.03, top]])
        seam([[1.42, 0.45], [1.42, top]])
        seam([[1.42, 0.45], [3.32, 0.45]])
      }
      if (keiTruck) {
        // 大きなドアの合わせ目（下の端は前輪のアーチより上）とドアハンドル
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        seam([[2.08, 0.5], [2.08, 1.0]])
        seam([[3.14, 0.68], [3.16, 1.0]])
        seam([[2.08, 0.68], [3.14, 0.68]])
        const handle = new THREE.BoxGeometry(0.18, 0.04, 0.02)
        handle.translate(2.24 - L / 2, 0.94, side * (sideZ + 0.006))
        parts.push(colorize(handle, DARK))
        // ドア窓の後ろの枠（Bピラー）と、フロントガラス脇のAピラー
        const bpillar = new THREE.BoxGeometry(0.06, 0.64, 0.03)
        bpillar.translate(2.14 - L / 2, 1.36, side * (W / 2 - 0.1))
        parts.push(colorize(bpillar, DARK))
        const apillar = new THREE.BoxGeometry(0.06, 0.66, 0.03)
        apillar.rotateZ(0.24)
        apillar.translate(3.16 - L / 2, 1.34, side * (W / 2 - 0.1))
        parts.push(colorize(apillar, DARK))
      } else if (taxi) {
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        // ドアの合わせ目（前ドア＋左後ろのスライドドア。下の端は黒い帯のすぐ上）
        seam([[3.95, 0.62], [3.58, 1.0]]) // 前の端は前輪のアーチを避けて斜めに
        seam([[bPillarX + 0.03, 0.42], [bPillarX + 0.03, 1.0]])
        seam([[bPillarX - 0.03, 0.42], [bPillarX - 0.03, 1.0]])
        seam([[1.24, 0.42], [1.02, 0.78], [1.02, 1.0]]) // 後ろの端は後輪のアーチを避ける
        seam([[1.28, 0.42], [3.08, 0.42]]) // 下の横線はタイヤハウスを避ける
        // スライドドアのレール（後ろ寄りの横線）とサイドシルのメッキモール
        const rail = new THREE.BoxGeometry(1.05, 0.028, 0.016)
        rail.translate(0.62 - L / 2, 0.97, side * (sideZ + 0.004))
        parts.push(colorize(rail, DARK))
        const sill = new THREE.BoxGeometry(1.7, 0.035, 0.018)
        sill.translate(2.2 - L / 2, 0.36, side * (sideZ + 0.004))
        parts.push(colorize(sill, CHROME))
        // メッキのドアハンドル（前ドア・スライドドア）
        for (const hx of [bPillarX + 0.22, bPillarX - 0.22]) {
          const handle = new THREE.BoxGeometry(0.2, 0.04, 0.02)
          handle.translate(hx - L / 2, 0.92, side * (sideZ + 0.006))
          parts.push(colorize(handle, CHROME))
        }
        // Cピラー（後ろの小窓との境目）
        const cpillar = new THREE.BoxGeometry(0.09, 0.62, 0.03)
        cpillar.translate(0.58 - L / 2, 1.36, side * (W / 2 - 0.08))
        parts.push(colorize(cpillar, DARK))
        // 側面の「TAXI」文字（金色の線で描く。ボディの塗装色に染まらない部品色なので、
        // 黒い車体でも金色に見える。駐車車両のインスタンス色で沈まないよう明るめの値にする）
        const GOLD = new THREE.Color(2.0, 1.55, 0.55)
        const LETTERS: [number, number, number, number][][] = [
          [[0, 1, 1, 1], [0.5, 1, 0.5, 0]], // T
          [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.22, 0.42, 0.78, 0.42]], // A
          [[0, 0, 1, 1], [0, 1, 1, 0]], // X
          [[0.5, 0, 0.5, 1], [0.15, 1, 0.85, 1], [0.15, 0, 0.85, 0]], // I
        ]
        const lw = 0.11
        const lh = 0.16
        const pitch = 0.14
        const cy = 0.68
        LETTERS.forEach((strokes, i) => {
          // どちらの側から見ても左から右に読めるよう、文字の並びと向きを側で反転する
          const cx = 1.5 + (side > 0 ? (i - 1.5) * pitch : (1.5 - i) * pitch) // スライドドアの下部（タイヤハウスを避ける）
          const X = (u: number) => cx + (side > 0 ? (u - 0.5) * lw : (0.5 - u) * lw)
          for (const [u1, v1, u2, v2] of strokes) {
            const a = new THREE.Vector3(X(u1) - L / 2, cy + (v1 - 0.5) * lh, side * (sideZ + 0.006))
            const b = new THREE.Vector3(X(u2) - L / 2, cy + (v2 - 0.5) * lh, side * (sideZ + 0.006))
            parts.push(colorize(seamBar(a, b, 0.028, 0.012, out), GOLD))
          }
        })
      } else {
        const crease = new THREE.BoxGeometry(sport ? 2.0 : L * 0.72, 0.025, 0.014)
        crease.translate(0, beltY - 0.22, side * (sideZ + 0.004))
        parts.push(colorize(crease, DARK))
        for (const hx of [glassMinX + 0.55, glassMaxX - 0.75]) {
          const handle = new THREE.BoxGeometry(0.2, 0.035, 0.02)
          handle.translate(hx - L / 2, beltY - 0.1, side * (sideZ + 0.006))
          parts.push(colorize(handle, DARK))
        }
      }
    }
    if (wagon) {
      // テールゲートの合わせ目: 後ろの面の、左右のテールランプの内側の縦線と、バンパーの上の横線。
      // 後ろの面は上ほど少し前に傾いているので、面に沿って細かく折って描く
      const body = p.parts[0].pts
      const gateZ = W / 2 - 0.18
      const gateBottom = 0.48
      const gateTop = Math.min(...rearGlassPts.map(([, y]) => y)) + 0.01
      const back = new THREE.Vector3(-1, 0, 0)
      const R = (y: number, z: number) => new THREE.Vector3(rearSurfaceX(body, y, bevel) - L / 2 - 0.002, y, z)
      for (const side of [-1, 1]) {
        const N = 6
        for (let i = 0; i < N; i++) {
          const ya = gateBottom + ((gateTop - gateBottom) * i) / N
          const yb = gateBottom + ((gateTop - gateBottom) * (i + 1)) / N
          parts.push(colorize(seamBar(R(ya, side * gateZ), R(yb, side * gateZ), 0.012, 0.006, back), DARK))
        }
      }
      parts.push(colorize(seamBar(R(gateBottom, -gateZ), R(gateBottom, gateZ), 0.012, 0.006, back), DARK))
      // Aピラー: フロントガラスと横の窓の境目の角に沿った、透けない黒い柱。
      // 前のガラスの外周のうち前を向いた辺（フロントガラスの左右の端）を、角の丸みの真ん中あたりでなぞる
      if (frontGlassPts.length) {
        const g = frontGlassPts
        const ys = g.map(([, y]) => y)
        const gy0 = Math.min(...ys)
        const gy1 = Math.max(...ys)
        const half = frontGlassDepth / 2
        const k = 0.72 // 角の丸み（半径 bevel）の 45° の位置
        for (let i = 0; i < g.length; i++) {
          const a = g[i]
          const b = g[(i + 1) % g.length]
          if (Math.min(a[0], b[0]) < bPillarX + 0.2) continue
          const dx = b[0] - a[0]
          const dy = b[1] - a[1]
          const len = Math.hypot(dx, dy)
          let nx = dy / len
          let ny = -dx / len
          if (nx < 0) {
            nx = -nx
            ny = -ny
          }
          if (nx < 0.3) continue // 前を向いた辺だけ
          for (const side of [-1, 1]) {
            const C = (q: Pt) => {
              const sc = taperScale(q[1], gy0, gy1, 0.16)
              return new THREE.Vector3(q[0] - L / 2 + nx * bevel * k + nx * 0.006, q[1] + ny * bevel * k + ny * 0.006, side * (half + bevel * k + 0.006) * sc)
            }
            const out = new THREE.Vector3(nx, ny, side).normalize()
            parts.push(colorize(seamBar(C(a), C(b), 0.075, 0.02, out), ARCH))
          }
        }
      }
      // 屋根のゴムモール: 左右の端から屋根の幅の 10% の位置を、前から後ろまで（太さ 1cm の黒い線）
      const roof = p.parts[2]
      const rx0 = Math.min(...roof.pts.filter(([, y]) => y > 1.7).map(([x]) => x)) + 0.03
      const rx1 = Math.max(...roof.pts.filter(([, y]) => y > 1.7).map(([x]) => x)) - 0.03
      const roofY = Math.max(...roof.pts.map(([, y]) => y))
      const roofDepth = W * roof.width - 0.08
      const roofHalf = (roofDepth / 2 + bevel) * (1 - 0.12) // 屋根は上ほど 12% 絞っている
      const up = new THREE.Vector3(0, 1, 0)
      for (const side of [-1, 1]) {
        const z = side * roofHalf * 0.8
        const a = new THREE.Vector3(rx0 - L / 2, roofY + bevel + 0.003, z)
        const b = new THREE.Vector3(rx1 - L / 2, roofY + bevel + 0.003, z)
        parts.push(colorize(seamBar(a, b, 0.01, 0.006, up), ARCH))
      }
    }
    // フロントグリルと下部インテーク、マフラー
    if (sport) {
      // 巨大な台形ブラックメッシュグリル（顔の大半を占める。上辺が広く下へ少し絞る）
      const CHROME = new THREE.Color(0.82, 0.84, 0.86)
      const body = p.parts[0].pts
      const rows: [number, number][] = [[0.84, 1.0], [0.73, 1.04], [0.62, 1.02], [0.51, 0.98], [0.4, 0.9], [0.31, 0.8]]
      for (const [ry, rw] of rows) {
        const f = frontSurface(body, ry, bevel)
        const seg = new THREE.BoxGeometry(0.06, 0.12, rw)
        seg.rotateZ(f.angle)
        seg.translate(f.x - L / 2 + f.nx * 0.004, ry + f.ny * 0.004, 0)
        parts.push(colorize(seg, ARCH))
      }
      // メッシュの目（細かい格子。ナンバーとエンブレムの場所は避ける）
      const CELL = new THREE.Color(0.17, 0.18, 0.19)
      for (let r = 0; r < 9; r++) {
        const ry = 0.86 - r * 0.066
        const f = frontSurface(body, ry, bevel)
        const half = 0.5 - Math.max(0, 0.62 - ry) * 0.35
        for (let cz = -half; cz <= half; cz += 0.062) {
          if (Math.abs(cz) < 0.21 && ry < 0.62) continue // ナンバー
          if (Math.abs(cz) < 0.09 && ry > 0.74) continue // エンブレム
          const cell = new THREE.BoxGeometry(0.02, 0.032, 0.036)
          cell.rotateZ(f.angle)
          cell.translate(f.x - L / 2 + f.nx * 0.038, ry + f.ny * 0.038, cz + (r % 2) * 0.031)
          parts.push(colorize(cell, CELL))
        }
      }
      // グリルのメッキ枠（台形の輪郭）
      const frame: [number, number][] = [[0.9, -0.53], [0.9, 0.53], [0.3, 0.42], [0.3, -0.42]]
      for (let i = 0; i < 4; i++) {
        const [y1, z1] = frame[i]
        const [y2, z2] = frame[(i + 1) % 4]
        const f1 = frontSurface(body, y1, bevel)
        const f2 = frontSurface(body, y2, bevel)
        const a = new THREE.Vector3(f1.x - L / 2 + f1.nx * 0.03, y1 + f1.ny * 0.03, z1)
        const b = new THREE.Vector3(f2.x - L / 2 + f2.nx * 0.03, y2 + f2.ny * 0.03, z2)
        parts.push(colorize(seamBar(a, b, 0.035, 0.025, new THREE.Vector3(1, 0, 0)), CHROME))
      }
      // 王冠エンブレム（簡易形状: 台座＋3つの突起）
      {
        const f = frontSurface(body, 0.8, bevel)
        const ex = f.x - L / 2 + f.nx * 0.045
        const base = new THREE.BoxGeometry(0.03, 0.035, 0.13)
        base.rotateZ(f.angle)
        base.translate(ex, 0.775, 0)
        parts.push(colorize(base, CHROME))
        for (const dz of [-0.045, 0, 0.045]) {
          const spike = new THREE.ConeGeometry(0.02, dz === 0 ? 0.085 : 0.065, 8)
          spike.translate(ex, 0.82, dz)
          parts.push(colorize(spike, CHROME))
        }
      }
      // バンパー下部左右の大きな黒いエアインテークと、フォグ消灯時の黒丸
      for (const side of [-1, 1]) {
        const duct = new THREE.BoxGeometry(0.07, 0.27, 0.44)
        duct.rotateY(side * -0.18)
        duct.translate(L / 2 - 0.02, 0.4, side * (W / 2 - 0.27))
        parts.push(colorize(duct, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 20)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.005, 0.38, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
        const lipBar = new THREE.BoxGeometry(0.05, 0.03, 0.4)
        lipBar.rotateY(side * -0.18)
        lipBar.translate(L / 2 - 0.01, 0.25, side * (W / 2 - 0.27))
        parts.push(colorize(lipBar, CHROME))
      }
      // シャークフィンアンテナ
      const fin = new THREE.ConeGeometry(0.05, 0.11, 4)
      fin.scale(1.6, 1, 0.35)
      fin.translate(1.62 - L / 2, 1.46, 0)
      parts.push(colorize(fin, BODY))
      // トランクリップスポイラー
      const spoiler = new THREE.BoxGeometry(0.24, 0.035, W * 0.8)
      spoiler.rotateZ(-0.07)
      spoiler.translate(0.2 - L / 2, 1.02, 0)
      parts.push(colorize(spoiler, BODY))
      // リアディフューザーとリフレクター
      const diffuser = new THREE.BoxGeometry(0.08, 0.2, W * 0.78)
      diffuser.translate(-L / 2 + 0.05, 0.3, 0)
      parts.push(colorize(diffuser, ARCH))
      for (const side of [-1, 1]) {
        const refl = new THREE.BoxGeometry(0.04, 0.05, 0.16)
        refl.translate(-L / 2 + 0.03, 0.42, side * (W / 2 - 0.2))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
      // 後ろのエンブレム
      const emblem = new THREE.CylinderGeometry(0.045, 0.045, 0.03, 18)
      emblem.rotateZ(Math.PI / 2)
      emblem.translate(-L / 2 + 0.04, 0.97, 0)
      parts.push(colorize(emblem, CHROME))
    } else if (wagon) {
      // ヘッドライトをつなぐメッキグリルバー
      const bar = new THREE.BoxGeometry(0.05, 0.13, W * 0.34)
      bar.translate(L / 2 + 0.01, p.lightY, 0)
      parts.push(colorize(bar, CHROME))
      for (const dy of [-0.035, 0.035]) {
        const slit = new THREE.BoxGeometry(0.055, 0.022, W * 0.32)
        slit.translate(L / 2 + 0.012, p.lightY + dy, 0)
        parts.push(colorize(slit, ARCH))
      }
      // 大きな台形の下部グリル（上が広く下が狭い。ハニカムの目を小さな箱で描く）
      const rows: [number, number][] = [[0.62, 0.74], [0.52, 0.71], [0.42, 0.67], [0.33, 0.62]]
      for (const [ry, rw] of rows) {
        const seg = new THREE.BoxGeometry(0.05, 0.11, W * rw)
        seg.translate(L / 2 + 0.005, ry, 0)
        parts.push(colorize(seg, ARCH))
      }
      const CELL = new THREE.Color(0.16, 0.17, 0.18)
      for (let r = 0; r < 4; r++) {
        const ry = 0.62 - r * 0.095
        const half = (W * (0.74 - r * 0.04)) / 2 - 0.05
        for (let cz = -half; cz <= half; cz += 0.085) {
          if (Math.abs(cz) < 0.21 && ry > 0.34 && ry < 0.62) continue // ナンバーの場所
          const cell = new THREE.BoxGeometry(0.02, 0.045, 0.055)
          cell.translate(L / 2 + 0.035, ry, cz + (r % 2) * 0.04)
          parts.push(colorize(cell, CELL))
        }
      }
      // フォグランプの消灯表示: ランプと全く同じ場所・同じ大きさの黒い丸。
      // 点灯時はその前のレンズが光って覆う
      for (const side of [-1, 1]) {
        const fogOff = new THREE.CylinderGeometry(0.055, 0.055, 0.04, 22)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.42, side * (W / 2 - 0.14))
        parts.push(colorize(fogOff, ARCH))
      }
      const lip = new THREE.BoxGeometry(0.1, 0.09, W * 0.94)
      lip.translate(L / 2 - 0.03, 0.2, 0)
      parts.push(colorize(lip, BODY))
      // ルーフスポイラー
      const spoiler = new THREE.BoxGeometry(0.34, 0.045, W * 0.82)
      spoiler.rotateZ(0.1)
      spoiler.translate(0.14 - L / 2, 1.76, 0)
      parts.push(colorize(spoiler, BODY))
    } else if (keiTruck) {
      // 下部の横長格子グリル（黒い面に細い格子。ナンバーは左寄りに付くので右寄りは避けない）
      const panel = new THREE.BoxGeometry(0.05, 0.3, 1.02)
      panel.translate(L / 2 - 0.005, 0.5, 0)
      parts.push(colorize(panel, ARCH))
      const BAR = new THREE.Color(0.62, 0.63, 0.65)
      for (const gy of [0.41, 0.5, 0.59]) {
        const bar = new THREE.BoxGeometry(0.02, 0.025, 0.98)
        bar.translate(L / 2 + 0.025, gy, 0)
        parts.push(colorize(bar, BAR))
      }
      for (let gz = -0.42; gz <= 0.43; gz += 0.14) {
        const bar = new THREE.BoxGeometry(0.02, 0.27, 0.025)
        bar.translate(L / 2 + 0.025, 0.5, gz)
        parts.push(colorize(bar, BAR))
      }
      // 中央のエンブレム
      const emblem = new THREE.CylinderGeometry(0.05, 0.05, 0.03, 18)
      emblem.rotateZ(Math.PI / 2)
      emblem.translate(L / 2 + 0.02, 0.9, 0)
      parts.push(colorize(emblem, CHROME))
      // フォグランプ消灯時の黒丸（点灯時は前のレンズが覆う）
      for (const side of [-1, 1]) {
        const fogOff = new THREE.CylinderGeometry(0.04, 0.04, 0.04, 18)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.42, side * (W / 2 - 0.16))
        parts.push(colorize(fogOff, ARCH))
      }
      // ワイパー（フロントガラスの下部）
      for (const side of [-1, 1]) {
        const wiper = new THREE.BoxGeometry(0.02, 0.46, 0.025)
        wiper.rotateZ(-0.45)
        wiper.translate(3.27 - L / 2, 1.2, side * 0.3)
        parts.push(colorize(wiper, DARK))
      }
    } else if (taxi) {
      // 横バーのメッキグリル（中央に青いエンブレム）と下部グリル
      const panel = new THREE.BoxGeometry(0.05, 0.3, 0.72)
      panel.translate(L / 2 + 0.005, 0.86, 0)
      parts.push(colorize(panel, ARCH))
      for (const gy of [0.76, 0.83, 0.9, 0.97]) {
        const bar = new THREE.BoxGeometry(0.02, 0.028, 0.68)
        bar.translate(L / 2 + 0.035, gy, 0)
        parts.push(colorize(bar, CHROME))
      }
      const emblem = new THREE.CylinderGeometry(0.07, 0.07, 0.03, 20)
      emblem.rotateZ(Math.PI / 2)
      emblem.translate(L / 2 + 0.045, 0.865, 0)
      parts.push(colorize(emblem, new THREE.Color(0.08, 0.28, 1.1)))
      const lower = new THREE.BoxGeometry(0.05, 0.24, 1.05)
      lower.translate(L / 2 + 0.005, 0.47, 0)
      parts.push(colorize(lower, ARCH))
      for (const gy of [0.41, 0.48, 0.55]) {
        const bar = new THREE.BoxGeometry(0.02, 0.02, 1.0)
        bar.translate(L / 2 + 0.035, gy, 0)
        parts.push(colorize(bar, ARCH))
      }
      // 屋根のタクシー表示灯（行灯）
      const signBase = new THREE.BoxGeometry(0.3, 0.03, 0.14)
      signBase.translate(2.95 - L / 2, 1.765, 0)
      parts.push(colorize(signBase, DARK))
      const sign = new THREE.BoxGeometry(0.34, 0.1, 0.15)
      sign.translate(2.95 - L / 2, 1.83, 0)
      parts.push(colorize(sign, new THREE.Color(0.92, 0.9, 0.82)))
      // 後ろのメッキガーニッシュとエンブレム
      const garnish = new THREE.BoxGeometry(0.04, 0.045, 0.72)
      garnish.translate(-L / 2 - 0.01, 0.82, 0)
      parts.push(colorize(garnish, CHROME))
      const rearEmblem = new THREE.CylinderGeometry(0.045, 0.045, 0.03, 18)
      rearEmblem.rotateZ(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.015, 0.95, 0)
      parts.push(colorize(rearEmblem, new THREE.Color(0.08, 0.28, 1.1)))
    } else if (round) {
      const grille = new THREE.CylinderGeometry(0.11, 0.11, 0.05, 20)
      grille.rotateZ(Math.PI / 2)
      grille.scale(1, 1, 2.6)
      grille.translate(L / 2 + 0.07, p.lightY - 0.14, 0)
      parts.push(colorize(grille, ARCH))
    } else {
      const grille = new THREE.BoxGeometry(0.05, 0.17, W * 0.52)
      grille.translate(L / 2 + 0.005, p.lightY - 0.08, 0)
      parts.push(colorize(grille, ARCH))
    }
    if (!wagon && !sport && !keiTruck && !taxi) {
      const intake = new THREE.BoxGeometry(0.05, 0.13, W * 0.72)
      intake.translate(L / 2 + 0.005, 0.36, 0)
      parts.push(colorize(intake, ARCH))
    }
    if (sport) {
      // 左右4本出しマフラー（片側2本）
      for (const side of [-1, 1]) {
        for (const dz of [0.52, 0.64]) {
          const tip = new THREE.CylinderGeometry(0.042, 0.042, 0.18, 14)
          tip.rotateZ(Math.PI / 2)
          tip.translate(-L / 2 + 0.03, 0.26, side * dz)
          parts.push(colorize(tip, HUB))
          const hole = new THREE.CylinderGeometry(0.032, 0.032, 0.02, 14)
          hole.rotateZ(Math.PI / 2)
          hole.translate(-L / 2 - 0.055, 0.26, side * dz)
          parts.push(colorize(hole, ARCH))
        }
      }
    } else {
      const exhaust = new THREE.CylinderGeometry(0.045, 0.045, 0.16, 10)
      exhaust.rotateZ(Math.PI / 2)
      exhaust.translate(-L / 2 - 0.02, 0.24, W / 2 - 0.34)
      parts.push(colorize(exhaust, HUB))
    }
  }
  if (keiTruck) {
    // 荷台（平ボディ）・鳥居・シャーシ下回りを箱の組み合わせで作る。x は後ろの端から
    const X = (x: number) => x - L / 2
    const addBox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color) => {
      const b = new THREE.BoxGeometry(sx, sy, sz)
      b.translate(X(x), y, z)
      parts.push(colorize(b, c))
    }
    const BED = new THREE.Color(0.52, 0.5, 0.47) // 荷台床（鉄板風）
    // 荷台床と縦の溝
    addBox(1.94, 0.06, W - 0.02, 1.0, 0.65, 0, BED)
    for (let gz = -0.48; gz <= 0.49; gz += 0.24) addBox(1.9, 0.012, 0.02, 1.0, 0.685, gz, ARCH)
    // 左右のアオリ（側板・上枠・横リブ・蝶番と留め金）
    for (const side of [-1, 1]) {
      addBox(1.94, 0.34, 0.04, 1.0, 0.86, side * (W / 2 - 0.02), BODY)
      addBox(1.98, 0.05, 0.07, 1.0, 1.05, side * (W / 2 - 0.02), BODY)
      addBox(1.9, 0.035, 0.015, 1.0, 0.9, side * (W / 2 + 0.005), BODY)
      addBox(1.9, 0.03, 0.015, 1.0, 0.74, side * (W / 2 + 0.005), BODY)
      for (const hx of [0.15, 0.65, 1.15, 1.65]) {
        addBox(0.05, 0.09, 0.02, hx, 1.0, side * (W / 2 + 0.01), DARK) // 留め金
        addBox(0.05, 0.07, 0.02, hx, 0.7, side * (W / 2 + 0.01), DARK) // 蝶番
      }
      // 荷台下のサイドガード
      addBox(1.15, 0.05, 0.04, 1.2, 0.48, side * (W / 2 - 0.07), HUB)
      // 泥よけ（前後輪の後ろ）
      addBox(0.03, 0.32, 0.3, 0.48, 0.28, side * 0.6, DARK)
      addBox(0.03, 0.28, 0.3, 2.38, 0.26, side * 0.6, DARK)
    }
    // 後ろのアオリ（後板）と前板
    addBox(0.04, 0.34, W - 0.04, 0.04, 0.86, 0, BODY)
    addBox(0.07, 0.05, W, 0.04, 1.05, 0, BODY)
    addBox(0.015, 0.035, W - 0.1, 0.015, 0.9, 0, BODY)
    for (const side of [-1, 1]) addBox(0.02, 0.09, 0.05, 0.01, 1.0, side * 0.55, DARK)
    addBox(0.04, 0.34, W - 0.04, 1.96, 0.86, 0, BODY)
    addBox(0.07, 0.05, W, 1.96, 1.05, 0, BODY)
    // 鳥居（キャブ後ろの荷台フレーム。縦バー付き）
    for (const side of [-1, 1]) addBox(0.05, 0.78, 0.05, 1.93, 1.4, side * (W / 2 - 0.08), BODY)
    addBox(0.05, 0.06, W - 0.1, 1.93, 1.76, 0, BODY)
    addBox(0.04, 0.05, W - 0.14, 1.93, 1.44, 0, BODY)
    for (const gz of [-0.36, 0, 0.36]) addBox(0.04, 0.7, 0.04, 1.93, 1.4, gz, BODY)
    // キャブ背面のリアウィンドウ
    addBox(0.03, 0.44, 0.98, 1.99, 1.38, 0, GLASS)
    // シャーシ下回り: フレームレール・燃料タンク・バッテリー・スペアタイヤ
    for (const side of [-1, 1]) addBox(1.9, 0.14, 0.08, 1.0, 0.5, side * 0.32, DARK)
    const tank = new THREE.CylinderGeometry(0.16, 0.16, 0.55, 14)
    tank.rotateZ(Math.PI / 2)
    tank.translate(X(1.45), 0.42, 0.42)
    parts.push(colorize(tank, HUB))
    addBox(0.35, 0.25, 0.25, 1.5, 0.42, -0.45, DARK)
    const spare = new THREE.CylinderGeometry(0.26, 0.26, 0.13, 24)
    spare.translate(X(0.42), 0.4, 0)
    parts.push(colorize(spare, ARCH))
    const spareHub = new THREE.CylinderGeometry(0.1, 0.1, 0.14, 16)
    spareHub.translate(X(0.42), 0.4, 0)
    parts.push(colorize(spareHub, HUB))
    // 後ろのステップ（アオリ下）
    addBox(0.1, 0.06, 0.9, 0.02, 0.42, 0, DARK)
  }
  // ヘッドライトのハウジング（レンズの奥の暗がり）
  for (const side of [-1, 1]) {
    if (sport) {
      // 細く鋭い吊り目ヘッドライトのアッシー（不点灯時も黒い面として読み取れる）。
      // 外側ほど後ろへ回り込む形に傾ける
      const housing = new THREE.BoxGeometry(0.07, 0.11, 0.54)
      housing.rotateY(side * 0.42)
      housing.rotateZ(0.06)
      housing.translate(L / 2 - 0.09, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (wagon) {
      // ヘッドライトアッシー: 2灯のレンズをひとまわり大きく囲む角の丸い黒いパネル。
      // 鼻先の傾いた面に沿わせて置く（レンズはこの前に、同じ傾きで置く）
      const f = frontSurface(p.parts[0].pts, WAGON_HEAD.y, bevel)
      const hl = (WAGON_HEAD.z2 - WAGON_HEAD.z1) / 2 + WAGON_HEAD.r + 0.022
      const rr = WAGON_HEAD.r + 0.022
      const shape = new THREE.Shape()
      shape.moveTo(-hl + rr, -rr)
      shape.lineTo(hl - rr, -rr)
      shape.absarc(hl - rr, 0, rr, -Math.PI / 2, Math.PI / 2, false)
      shape.lineTo(-hl + rr, rr)
      shape.absarc(-hl + rr, 0, rr, Math.PI / 2, (Math.PI * 3) / 2, false)
      const housing = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false, curveSegments: 10 })
      housing.translate(0, 0, -0.015)
      housing.rotateY(Math.PI / 2)
      housing.rotateZ(f.angle)
      housing.translate(f.x - L / 2 + f.nx * 0.006, WAGON_HEAD.y + f.ny * 0.006, side * (W / 2 - (WAGON_HEAD.z1 + WAGON_HEAD.z2) / 2))
      parts.push(colorize(housing, ARCH))
    } else if (keiTruck) {
      // 角ばった四角いヘッドライトのアッシー（不点灯時も黒い面として読み取れる）
      const housing = new THREE.BoxGeometry(0.06, 0.24, 0.34)
      housing.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.26))
      parts.push(colorize(housing, ARCH))
    } else if (taxi) {
      // 四角い大きなヘッドライトのアッシー（不点灯時も黒い面として読み取れる）
      const housing = new THREE.BoxGeometry(0.06, 0.22, 0.44)
      housing.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (round) {
      const housing = new THREE.CylinderGeometry(0.155, 0.155, 0.06, 22)
      housing.rotateZ(Math.PI / 2)
      housing.translate(L / 2 + 0.065, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else {
      const housing = new THREE.BoxGeometry(0.05, 0.19, (name === 'truck' || name === 'bus' ? 0.42 : 0.4))
      housing.translate(L / 2 + 0.01, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    }
  }
  for (const g of parts) g.deleteAttribute('uv')
  for (const g of [...glassParts, ...rearParts]) g.deleteAttribute('uv')
  const body = mergeGeometries(parts)!
  const glass = mergeGeometries(glassParts) ?? emptyGeometry()
  const rearGlass = rearParts.length ? mergeGeometries(rearParts)! : emptyGeometry()

  const lights: THREE.BufferGeometry[] = []
  const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    b.translate(x, y, z)
    b.deleteAttribute('uv')
    lights.push(smokeAttr(colorize(b, c), c === TAIL_SMOKE))
  }
  /** 丸いライト（x方向を向いた円盤。tilt は上向きに傾ける角度） */
  const disc = (r: number, x: number, y: number, z: number, c: THREE.Color, tilt = 0) => {
    const d = new THREE.CylinderGeometry(r, r, 0.055, 22)
    d.rotateZ(Math.PI / 2 + tilt)
    d.translate(x, y, z)
    d.deleteAttribute('uv')
    lights.push(smokeAttr(colorize(d, c), false))
  }
  /** ボディの面に沿わせた皮のライト（ワゴンのテールランプなど） */
  const skin = (g: THREE.BufferGeometry, c: THREE.Color, smoke: boolean | number = c === TAIL_SMOKE) =>
    lights.push(smokeAttr(colorize(g, c), smoke))
  const big = name === 'truck' || name === 'bus'
  for (const side of [-1, 1]) {
    if (sport) {
      // 横に長いスモーク調テールランプ＋赤いライン。後端はボディライン（-L/2）より内側
      box(0.05, 0.12, 0.56, -L / 2 + 0.03, 0.9, side * (W / 2 - 0.33), TAIL_SMOKE)
      box(0.055, 0.032, 0.52, -L / 2 + 0.028, 0.93, side * (W / 2 - 0.33), TAIL)
    } else if (keiTruck) {
      // アオリ下の小さな四角いテールランプ（内側が赤、外側が橙のウインカー）。
      // 後ろの面を後ろのアオリの面（後ろの端から 0.02m）にそろえ、出っ張らないようにする
      box(0.05, 0.13, 0.2, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.3), TAIL)
      box(0.05, 0.13, 0.11, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.145), new THREE.Color(0.95, 0.42, 0.02))
    } else if (taxi) {
      // 縦長のテールランプ（リアガラス脇から下へ）。左右まとめて下で、ボディとガラスの面に沿わせて作る
    } else if (wagon) {
      // 縦型テールランプ（リアガラスの両脇。下で左右まとめて作る）
    } else if (round) {
      // 丸いテールランプ2灯
      disc(0.095, -L / 2 - 0.09, p.lightY + 0.08, side * (W / 2 - 0.24), TAIL)
      disc(0.065, -L / 2 - 0.09, p.lightY + 0.08, side * (W / 2 - 0.44), TAIL)
    } else {
      box(0.06, big ? 0.3 : 0.12, big ? 0.2 : 0.42, -L / 2 - 0.03, big ? 0.9 : p.lightY + 0.08, side * (W / 2 - 0.28), TAIL)
    }
  }
  if (!big && !round && !wagon && !sport && !keiTruck && !taxi) box(0.05, 0.045, W * 0.62, -L / 2 - 0.03, p.lightY + 0.08, 0, TAIL)
  if (taxi && rearGlassPts.length) {
    // 縦長のテールランプ: 後ろの角に、ボディの後ろの面（ベルトラインまで）とガラスの後ろの面（Dピラー脇）に沿わせて貼る。
    // 出っ張らず、真横からは見えない
    skin(rearSkin(p.parts[0].pts, W * p.parts[0].width - 0.08, L, 0, bevel, 0.005, { y0: 0.84, y1: 1.06, corner: true, width: 0.17, reach: 0, rearOnly: true }), TAIL)
    skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.005, { y0: 1.03, y1: 1.4, corner: true, width: 0.21, reach: 0, rearOnly: true }), TAIL)
  }
  if (wagon && rearGlassPts.length) {
    // 縦型テールランプ: 後ろのガラスの左右の角に、後ろの面と角の丸みの後ろ寄りに沿って貼る
    // （ボディから出っ張らず、真横からは見えない）
    skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.005, { y0: 1.08, y1: 1.6, corner: true, width: 0.12, reach: 0, rearOnly: true }), TAIL_SMOKE)
    // ハイマウントストップランプ（リアガラスの上の端、後ろの面に沿わせる）。ブレーキのときだけ光る（smoke = 2）
    skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.005, { y0: 1.55, y1: 1.6, corner: false, width: 0.34, reach: 0 }), TAIL_SMOKE, 2)
  }
  if (sport) {
    // ハイマウントストップランプ（リアガラス上部内側。ブレーキのときだけ光る）
    const hm = new THREE.BoxGeometry(0.04, 0.035, 0.34)
    hm.translate(0.92 - L / 2, 1.3, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (keiTruck) {
    // ハイマウントストップランプ: キャブの背面、リアウィンドウの上（鳥居の奥）。ブレーキのときだけ光る
    const hm = new THREE.BoxGeometry(0.02, 0.035, 0.3)
    hm.translate(1.965 - L / 2, 1.645, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (big) {
    // バス・トラック: 後ろの面のいちばん上の真ん中（後ろの端まである部品のうち、いちばん高いもの＝バスの屋根・トラックの荷箱の後ろの面に沿わせる）。ブレーキのときだけ光る
    const top = p.parts.filter((pt) => pt.color !== GLASS && Math.min(...pt.pts.map(([x]) => x)) < 0.1).reduce((a, b) => (Math.max(...b.pts.map(([, y]) => y)) > Math.max(...a.pts.map(([, y]) => y)) ? b : a))
    const ty = Math.max(...top.pts.map(([, y]) => y))
    skin(rearSkin(top.pts, W * top.width - 0.08, L, 0, bevel, 0.005, { y0: ty - 0.16, y1: ty - 0.1, corner: false, width: 0.42, reach: 0 }), TAIL_SMOKE, 2)
  } else if (!wagon && rearGlassPts.length) {
    // ハイマウントストップランプ: リアガラスのいちばん上の真ん中（ガラスの面に沿わせる）。ブレーキのときだけ光る
    const ty = Math.max(...rearGlassPts.map(([, y]) => y))
    skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.005, { y0: ty - 0.08, y1: ty - 0.035, corner: false, width: round ? 0.3 : 0.34, reach: 0 }), TAIL_SMOKE, 2)
  }
  const plateY = big ? 0.75 : wagon ? 0.92 : sport ? 0.76 : keiTruck ? 0.52 : taxi ? 0.66 : 0.55
  box(0.04, 0.17, 0.34, sport ? -L / 2 + 0.02 : -L / 2 - 0.04, plateY, 0, PLATE)
  const lightsGeo = mergeGeometries(lights)!
  // バックランプ（テールランプの内側・少し下）
  lights.length = 0
  for (const side of [-1, 1]) {
    if (taxi) {
      // テールランプの下の方（同じ面に少し浮かせて重ねる。バックのときだけ見える）
      if (side > 0) skin(rearSkin(p.parts[0].pts, W * p.parts[0].width - 0.08, L, 0, bevel, 0.009, { y0: 0.86, y1: 0.98, corner: true, width: 0.17, reach: 0, rearOnly: true }), REVERSE)
    } else if (keiTruck) box(0.05, 0.09, 0.12, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.46), REVERSE)
    else if (sport) box(0.05, 0.06, 0.18, -L / 2 + 0.028, 0.845, side * (W / 2 - 0.5), REVERSE)
    else if (wagon) {
      // テールランプの下の方（同じ面の少し外側。バックのときだけ見える）
      if (side > 0 && rearGlassPts.length) {
        skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.009, { y0: 1.08, y1: 1.2, corner: true, width: 0.12, reach: 0, rearOnly: true }), REVERSE)
      }
    } else if (round) disc(0.05, -L / 2 - 0.095, p.lightY - 0.1, side * (W / 2 - 0.3), REVERSE)
    else box(0.05, 0.1, 0.16, -L / 2 - 0.035, p.lightY - 0.04, side * (W / 2 - 0.58), REVERSE)
  }
  const reverseGeo = mergeGeometries(lights)!
  // ヘッドライト（白。色は描くときに付ける）
  lights.length = 0
  for (const side of [-1, 1]) {
    if (sport) {
      // LEDライン＋プロジェクター（アッシーと同じ傾きで少し前）
      const line = new THREE.BoxGeometry(0.05, 0.032, 0.48)
      line.rotateY(side * 0.42)
      line.rotateZ(0.06)
      line.translate(L / 2 - 0.055, p.lightY + 0.028, side * (W / 2 - 0.3))
      line.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(line, WHITE), false))
      const proj = new THREE.BoxGeometry(0.05, 0.055, 0.13)
      proj.rotateY(side * 0.42)
      proj.translate(L / 2 - 0.045, p.lightY - 0.025, side * (W / 2 - 0.42))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (taxi) {
      // プロジェクター＋横のライン（白く光る。色は装備側で白に固定）
      disc(0.075, L / 2 + 0.04, p.lightY, side * (W / 2 - 0.36), WHITE)
      box(0.05, 0.05, 0.16, L / 2 + 0.035, p.lightY + 0.02, side * (W / 2 - 0.18), WHITE)
    } else if (keiTruck) {
      // 四角いレンズ（アッシーの少し前）
      box(0.05, 0.2, 0.3, L / 2 + 0.03, p.lightY, side * (W / 2 - 0.26), WHITE)
    } else if (wagon) {
      // 4灯式（片側2灯のプロジェクター）。アッシーと同じ傾きで、その少し前に置く
      const f = frontSurface(p.parts[0].pts, WAGON_HEAD.y, bevel)
      for (const zz of [WAGON_HEAD.z1, WAGON_HEAD.z2]) {
        disc(WAGON_HEAD.r, f.x - L / 2 + f.nx * 0.026, WAGON_HEAD.y + f.ny * 0.026, side * (W / 2 - zz), WHITE, f.angle)
      }
    } else if (round) {
      // 大きな丸目＋小さな丸いウインカー
      disc(0.13, L / 2 + 0.09, p.lightY, side * (W / 2 - 0.3), WHITE)
      disc(0.045, L / 2 + 0.085, p.lightY - 0.02, side * (W / 2 - 0.1), WHITE)
    } else {
      // プロジェクター2灯＋デイライトのライン
      box(0.06, 0.1, 0.11, L / 2 + 0.03, p.lightY, side * (W / 2 - 0.38), WHITE)
      box(0.06, 0.1, 0.11, L / 2 + 0.03, p.lightY, side * (W / 2 - 0.22), WHITE)
      box(0.055, 0.035, big ? 0.36 : 0.34, L / 2 + 0.03, p.lightY + 0.085, side * (W / 2 - 0.3), WHITE)
    }
  }
  const headsGeo = mergeGeometries(lights)!
  // フォグランプ（バンパーの下の方）。タクシーはフォグランプなし（形そのものを作らない）
  lights.length = 0
  for (const side of taxi ? [] : [-1, 1]) {
    if (keiTruck) disc(0.04, L / 2 + 0.035, 0.42, side * (W / 2 - 0.16), WHITE)
    else if (sport) disc(0.045, L / 2 + 0.03, 0.38, side * (W / 2 - 0.24), WHITE)
    else if (wagon) disc(0.055, L / 2 + 0.04, 0.42, side * (W / 2 - 0.14), WHITE)
    else if (round) disc(0.065, L / 2 + 0.075, 0.38, side * (W / 2 - 0.36), WHITE)
    else box(0.05, 0.08, 0.17, L / 2 + 0.025, big ? 0.55 : 0.36, side * (W / 2 - 0.36), WHITE)
  }
  const fogGeo = lights.length ? mergeGeometries(lights)! : emptyGeometry()
  if (XS !== 1) {
    // 前後だけ縮める（タクシー）。タイヤの形は縮めない
    for (const g of [reverseGeo, body, glass, rearGlass, lightsGeo, headsGeo, fogGeo]) g.scale(XS, 1, 1)
  }
  return {
    name,
    length: L * XS,
    width: W,
    reverse: reverseGeo,
    body,
    wheel: buildWheel(p.wheelR, 0.26),
    wheelWidth: 0.26,
    wheelCenters: p.wheels.flatMap((wx) =>
      [-1, 1].map((side) => ({ x: (wx - L / 2) * XS, z: side * (W / 2 - 0.11) })),
    ),
    wheelRadius: p.wheelR,
    glass,
    rearGlass,
    lights: lightsGeo,
    heads: headsGeo,
    fog: fogGeo,
    plateRear: { x: (sport ? -L / 2 - 0.01 : -L / 2 - (round ? 0.13 : 0.07)) * XS, y: wagon ? 0.92 : plateY },
    plateFront: keiTruck
      ? { x: L / 2 + 0.05, y: 0.5, z: 0.3 } // 軽トラはグリルの左寄り（車の右側）
      : { x: (L / 2 + (round ? 0.12 : wagon ? 0.11 : sport ? 0.04 : 0.06)) * XS, y: big ? 0.6 : wagon ? 0.47 : sport ? 0.48 : taxi ? 0.66 : 0.45 },
    plateScale: 1,
    leans: false,
  }
}

const METAL = new THREE.Color(0.45, 0.46, 0.48)
const ENGINE = new THREE.Color(0.16, 0.16, 0.17)
const JACKET = new THREE.Color(0.07, 0.07, 0.08)
const PANTS = new THREE.Color(0.1, 0.11, 0.14)

/** 何も描かない形（バイクのバックランプなど） */
function emptyGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute([], 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute([], 3))
  return g
}

/**
 * バイク（ライダー付き）。全長 2.1m。
 * 横から見た形を、後ろの端 = 0、前の端 = 2.1 の位置で書いている。
 */
function createBike(): CarGeometry {
  const L = DIMS.bike.length
  const X = (x: number) => x - L / 2 // 後ろの端からの位置 → 中心からの位置
  const parts: THREE.BufferGeometry[] = []
  const glassParts: THREE.BufferGeometry[] = []
  const add = (g: THREE.BufferGeometry, c: THREE.Color, list = parts) => {
    g.deleteAttribute('uv')
    list.push(colorize(g, c))
  }
  const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color, rotZ = 0) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    if (rotZ) b.rotateZ(rotZ)
    b.translate(X(x), y, z)
    add(b, c)
  }
  /** 2点（後ろからの位置, 高さ）を結ぶ角棒（腕・脚・フォーク） */
  const limb = (ax: number, ay: number, bx: number, by: number, thick: number, z: number, c: THREE.Color) => {
    const len = Math.hypot(bx - ax, by - ay)
    const b = new THREE.BoxGeometry(len + thick * 0.6, thick, thick)
    b.rotateZ(Math.atan2(by - ay, bx - ax))
    b.translate(X((ax + bx) / 2), (ay + by) / 2, z)
    add(b, c)
  }

  // ---- タイヤ ----
  const R = 0.31
  // タイヤは buildWheel で別に作る（テクスチャ描画・回転する）
  // ---- 車体 ----
  for (const side of [-1, 1]) limb(1.78, R, 1.58, 1.02, 0.06, side * 0.09, METAL) // フロントフォーク
  limb(0.36, R, 0.95, 0.42, 0.08, 0, ENGINE) // スイングアーム
  box(0.55, 0.36, 0.34, 1.1, 0.5, 0, ENGINE) // エンジン
  const muffler = new THREE.CylinderGeometry(0.055, 0.065, 0.62, 8)
  muffler.rotateZ(Math.PI / 2 - 0.15)
  muffler.translate(X(0.42), 0.42, 0.17)
  add(muffler, METAL)
  // タンク＋フロントカウル（塗装色）
  add(
    extrude(
      [[0.78, 0.66], [1.5, 0.66], [1.74, 0.72], [1.94, 0.9], [1.86, 1.1], [1.66, 1.12], [1.45, 0.99], [1.1, 0.99], [0.82, 0.92]],
      0.32,
      L,
    ),
    BODY,
  )
  // テールカウル
  add(extrude([[0.12, 0.8], [0.78, 0.74], [0.82, 0.9], [0.5, 0.97], [0.18, 0.93]], 0.22, L), BODY)
  box(0.56, 0.08, 0.28, 0.56, 0.96, 0, DARK) // シート
  box(0.05, 0.05, 0.64, 1.56, 1.1, 0, DARK) // ハンドル
  // スクリーン（ガラス）
  add(extrude([[1.64, 1.1], [1.86, 1.1], [1.72, 1.34], [1.62, 1.3]], 0.28, L), GLASS, glassParts)

  // ---- ライダー（前かがみ） ----
  const torso = new THREE.BoxGeometry(0.34, 0.56, 0.38)
  torso.rotateZ(-0.75)
  torso.translate(X(0.9), 1.27, 0)
  add(torso, JACKET)
  const helmet = new THREE.SphereGeometry(0.155, 12, 8)
  helmet.translate(X(1.18), 1.56, 0)
  add(helmet, BODY) // ヘルメットは車体と同じ色
  box(0.08, 0.09, 0.22, 1.31, 1.55, 0, GLASS) // シールド
  for (const side of [-1, 1]) {
    limb(1.02, 1.44, 1.56, 1.1, 0.1, side * 0.22, JACKET) // 腕
    limb(0.66, 1.0, 1.08, 0.86, 0.15, side * 0.17, PANTS) // ふともも
    limb(1.08, 0.86, 0.86, 0.46, 0.12, side * 0.2, PANTS) // すね
    box(0.22, 0.08, 0.1, 0.9, 0.44, side * 0.2, DARK) // ブーツ
  }
  const body = mergeGeometries(parts)!
  const glass = mergeGeometries(glassParts)!

  // ---- ライト ----
  const lights: THREE.BufferGeometry[] = []
  const lamp = (sx: number, sy: number, sz: number, x: number, y: number, c: THREE.Color) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    b.translate(X(x), y, 0)
    b.deleteAttribute('uv')
    lights.push(colorize(b, c))
  }
  lamp(0.05, 0.07, 0.18, 0.1, 0.84, TAIL)
  lamp(0.03, 0.15, 0.23, 0.07, 0.6, PLATE) // ナンバーの台
  const lightsGeo = mergeGeometries(lights)!
  lights.length = 0
  lamp(0.06, 0.12, 0.2, 1.95, 0.92, WHITE)
  return {
    name: 'bike',
    length: L,
    width: 0.7,
    reverse: emptyGeometry(),
    body,
    wheel: buildWheel(R, 0.13),
    wheelWidth: 0.13,
    wheelCenters: [{ x: X(0.36), z: 0 }, { x: X(1.78), z: 0 }],
    wheelRadius: R,
    glass,
    rearGlass: emptyGeometry(),
    lights: lightsGeo,
    heads: mergeGeometries(lights)!,
    fog: emptyGeometry(),
    plateRear: { x: X(0.05), y: 0.6 },
    plateFront: null,
    plateScale: 0.6,
    leans: true,
  }
}

/**
 * バイクが曲がるときの傾き（ラジアン、プラス = 右に傾く）。
 * 速度 v（m/s）と、右に曲がる速さ（ラジアン/秒、プラス = 右）から。遠心力と重力がつり合う角度。
 */
export function leanAngle(v: number, yawRateRight: number): number {
  const a = Math.atan((v * yawRateRight) / 9.8)
  return Math.max(-0.75, Math.min(0.75, a))
}

/** 塗装の色（白・黒・シルバーが多い、日本の道路っぽい割合） */
const PAINT: [string, number][] = [
  ['#e9e9e4', 27], ['#121315', 18], ['#a9adb2', 15], ['#56595f', 10], ['#1d2b4a', 7],
  ['#d8d4c8', 6], ['#8e1a20', 5], ['#2f5ca8', 3], ['#2f4d3a', 3], ['#d6ae2c', 2], ['#5a4334', 2],
  ['#f0f0ec', 2],
]
const PAINT_TABLE: THREE.Color[] = []
for (const [hex, w] of PAINT) {
  const c = new THREE.Color(hex)
  for (let i = 0; i < w; i++) PAINT_TABLE.push(c)
}

export function paintFor(id: number): THREE.Color {
  const h = Math.imul(id ^ 0x9e3779b9, 2654435761) >>> 0
  return PAINT_TABLE[h % PAINT_TABLE.length]
}

/** タクシーの黒（MOB・駐車車両は確実にこの色。プレイヤーは設定のボディカラーどおり） */
export const TAXI_BLACK = new THREE.Color('#111214')

/** 車種を考えた MOB・駐車車両の塗装色（タクシーは確実に黒） */
export function paintForType(id: number, type: string): THREE.Color {
  return type === 'taxi' ? TAXI_BLACK : paintFor(id)
}

/** 景色の映り込みを使うマテリアル（ボディ・ガラス。映り込みの画像をまとめて差し替えるため） */
const reflectiveMaterials = new Set<THREE.MeshStandardMaterial>()
let bodyEnvMap: THREE.Texture | null = null

/**
 * 映り込みの強さ。クリア層（塗装の上の透明な層）に映る景色だけを強くする
 * （envMapIntensity を上げると、景色から来る拡散光まで増えて車全体が白っぽく浮くため）
 */
const CLEARCOAT_ENV_BOOST = 2.6

/**
 * 車のボディ用マテリアル。塗装の上に透明なクリア層があり、周りの景色（空・ビル・道路）が映る。
 * （映り込みの画像は setBodyEnvMap で全部の車に配る。なければ空の明るさだけが映る）
 *
 * ボディの形には部品ごとの色が頂点の色で入っているので、その色で仕上げを分ける:
 * - 白（1, 1, 1）= 塗装: 塗装色（プレイヤーはマテリアルの色、MOB はインスタンスの色）＋クリア層。景色がはっきり映る
 * - メッキ・金属の色（グリルのメッキ・マフラー・バイクの金属部品）= 金属: 塗装色に染めず、鏡のように映す
 * - それ以外（黒い樹脂のバンパー・モール・タイヤハウスなど）= 樹脂: 塗装色に染めず、少し暗くしてクリア層なしのつや消し
 * - キャリパーの印の色（CALIPER_MARK）= ブレーキキャリパー: キャリパーの色（マテリアルごと / MOB はインスタンスごと）のつやのある塗装
 *
 * 車の形は平らな板の組み合わせなので、そのままだと映り込みが板ごとに一色になって作り物っぽい。
 * 塗装の所は、本物の車のパネルのふくらみに合わせて向き（法線）を少し曲げる:
 * - 側面: 上ほど上向き・下ほど下向き（タンブルホーム）、前後の端ほど前・後ろ向き。ドアに地平線（空と路面の境目）が映り、上が明るく下が暗くなる
 * - 上面（ボンネット・屋根）: 左右の端ほど外向き、前後の端ほど前・後ろ向き
 *
 * standalone = true は設定画面のプレビュー用（ゲームの映り込みの画像を使わず、プレビューの場面の環境光で映す）
 */
export function createBodyMaterial(standalone = false): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    // 塗装は金属ではない。金属度を下げてクリア層の映り込みで見せる
    // （金属度が高いと塗装色が暗く沈んでしまう）
    roughness: 0.3,
    metalness: 0.12,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    specularIntensity: 1.15,
    // メタリック塗装のフレーク感（角度でわずかに色が揺れる）
    iridescence: 0.18,
    iridescenceIOR: 1.3,
    envMapIntensity: 1.25,
  })
  // ブレーキキャリパーの色（setCaliperColor で変える。MOB はインスタンスごとの色を使う）
  const caliper = { value: new THREE.Color(DEFAULT_CAR_OPTIONS.caliper) }
  m.userData.caliper = caliper
  // 車体の下部（タイヤの跳ね上げ・排気のすす）の汚れ。
  // 頂点のローカル高さと位置のまだらで、色を落として粗くする
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uCaliper = caliper
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vDirt;\nvarying vec3 vRaw;\nvarying float vPaint;\nvarying float vChrome;\n' +
          'varying vec3 vLocal;\nvarying vec3 vObjN;\nvarying vec3 vUpV;\nvarying vec3 vFwdV;\nvarying vec3 vSideV;\n' +
          'varying float vCaliper;\nvarying vec3 vCaliperCol;\n' +
          '#ifdef USE_INSTANCING\nattribute vec3 instanceCaliper;\n#else\nuniform vec3 uCaliper;\n#endif',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float lowBand = 1.0 - smoothstep(0.12, 0.62, position.y);
          float mottle = fract(sin(dot(floor(position.xz * 14.0) + floor(position.yy * 14.0), vec2(12.9898, 78.233))) * 43758.5453);
          float streak = fract(sin(dot(floor(vec2(position.x * 26.0, position.z * 3.0)), vec2(26.651, 41.317))) * 24634.6345);
          vDirt = lowBand * (0.45 + 0.4 * mottle + 0.25 * streak);
        }
        // 部品の仕上げ（頂点の色で見分ける）
        vRaw = color.rgb;
        vPaint = step(0.985, min(color.r, min(color.g, color.b)));
        vChrome = (1.0 - vPaint) * max(
          step(distance(color.rgb, vec3(${CHROME.r}, ${CHROME.g}, ${CHROME.b})), 0.015),
          max(step(distance(color.rgb, vec3(${HUB.r}, ${HUB.g}, ${HUB.b})), 0.015),
              step(distance(color.rgb, vec3(${METAL.r}, ${METAL.g}, ${METAL.b})), 0.015)));
        // ブレーキキャリパー（印の色の所）とその色
        vCaliper = step(distance(color.rgb, vec3(${CALIPER_MARK.r}, ${CALIPER_MARK.g}, ${CALIPER_MARK.b})), 0.01);
        #ifdef USE_INSTANCING
          vCaliperCol = instanceCaliper;
        #else
          vCaliperCol = uCaliper;
        #endif
        // パネルのふくらみ用: 車の中での位置・向きと、車の上・前・横の向き（画面の向きで）
        vLocal = position;
        vObjN = objectNormal;
        {
          mat3 im = mat3(1.0);
          #ifdef USE_INSTANCING
            im = mat3(instanceMatrix);
          #endif
          vUpV = normalMatrix * (im * vec3(0.0, 1.0, 0.0));
          vFwdV = normalMatrix * (im * vec3(1.0, 0.0, 0.0));
          vSideV = normalMatrix * (im * vec3(0.0, 0.0, 1.0));
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nvarying float vDirt;\nvarying vec3 vRaw;\nvarying float vPaint;\nvarying float vChrome;
        varying vec3 vLocal;\nvarying vec3 vObjN;\nvarying vec3 vUpV;\nvarying vec3 vFwdV;\nvarying vec3 vSideV;
        varying float vCaliper;\nvarying vec3 vCaliperCol;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // 塗装以外の部品は塗装色に染めない
        diffuseColor.rgb = mix(vRaw * mix(0.55, 1.0, vChrome), diffuseColor.rgb, vPaint);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.55, 0.5, 0.45) + vec3(0.012, 0.01, 0.008), clamp(vDirt, 0.0, 0.8));
        // キャリパーは汚れの上から選んだ色で塗る（色がはっきり見えるように）。色の赤がマイナス = 付けない（鉄チンホイール）
        if (vCaliper > 0.5 && vCaliperCol.r < -0.5) discard;
        diffuseColor.rgb = mix(diffuseColor.rgb, vCaliperCol, vCaliper);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(0.62, 0.1, vChrome), roughnessFactor, vPaint);
        roughnessFactor = mix(roughnessFactor, 0.82, clamp(vDirt, 0.0, 0.85));
        roughnessFactor = mix(roughnessFactor, 0.3, vCaliper);`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        if (vPaint > 0.5) {
          vec3 on = normalize(vObjN);
          float side = smoothstep(0.55, 0.9, abs(on.z));
          float top = smoothstep(0.55, 0.9, on.y);
          float ex = clamp(vLocal.x / 2.4, -1.0, 1.0);
          vec3 bend = normalize(vUpV) * (side * clamp((vLocal.y - 0.68) / 0.4, -1.0, 1.0) * 0.3)
            + normalize(vFwdV) * (ex * (0.12 * side + 0.1 * top))
            + normalize(vSideV) * (top * clamp(vLocal.z / 0.85, -1.0, 1.0) * 0.22);
          normal = normalize(normal + bend);
          nonPerturbedNormal = normalize(nonPerturbedNormal + bend);
        }`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(mix(0.0, 1.0, vChrome), metalnessFactor, vPaint);`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        // クリア層とフレークは塗装の所だけ（汚れた所はクリア層も曇る）
        #ifdef USE_CLEARCOAT
          material.clearcoat *= vPaint * (1.0 - 0.7 * clamp(vDirt, 0.0, 1.0));
        #endif
        #ifdef USE_IRIDESCENCE
          material.iridescence *= vPaint;
        #endif`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        #ifdef USE_CLEARCOAT
          clearcoatRadiance *= ${CLEARCOAT_ENV_BOOST.toFixed(2)};
        #endif`,
      )
  }
  m.customProgramCacheKey = () => 'car-body-finish'
  if (!standalone) {
    m.envMap = bodyEnvMap
    reflectiveMaterials.add(m)
  }
  return m
}

/** いらなくなったボディ・ガラスのマテリアルを片付ける */
export function disposeBodyMaterial(m: THREE.Material): void {
  reflectiveMaterials.delete(m as THREE.MeshStandardMaterial)
  m.dispose()
}

/** 全部の車のボディとガラスに映す景色を差し替える（null = 空の明るさだけ） */
export function setBodyEnvMap(tex: THREE.Texture | null): void {
  if (tex === bodyEnvMap) return
  bodyEnvMap = tex
  for (const m of reflectiveMaterials) {
    m.envMap = tex
    m.needsUpdate = true
  }
}

/**
 * ガラスのマテリアル。transparent = true で透明度20%（高画質のみ）。
 * ボディと同じ映り込みの画像を使うので、窓に周りのビルや空が映る（standalone はボディと同じ）
 */
export function createGlassMaterial(transparent: boolean, standalone = false): THREE.MeshStandardMaterial {
  // ガラスは誘電体（金属度0）。斜めから見たときのフレネル反射で景色が映る
  const m = new THREE.MeshStandardMaterial({ color: 0x0a1018, roughness: 0.02, metalness: 0, envMapIntensity: 2.3 })
  setGlassTransparent(m, transparent)
  if (!standalone) {
    m.envMap = bodyEnvMap
    reflectiveMaterials.add(m)
  }
  return m
}

export function setGlassTransparent(m: THREE.MeshStandardMaterial, transparent: boolean): void {
  m.transparent = transparent
  m.userData.transparent = transparent
  const smoke = m.userData.smoke === true
  // 透明度20% = 不透明度0.8（スモークは中がほとんど見えない 0.95）
  m.opacity = transparent ? (smoke ? 0.95 : 0.8) : 1
  m.depthWrite = !transparent
  m.color.set(transparent ? 0x22303e : 0x0b0e14)
  if (smoke) m.color.multiply(SMOKE_TINT)
  m.needsUpdate = true
}

/** 1台分の後ろのガラスに、リアガラススモークを付ける・外す */
export function setGlassSmoke(m: THREE.MeshStandardMaterial, smoke: boolean): void {
  m.userData.smoke = smoke
  setGlassTransparent(m, m.userData.transparent === true)
}

export function createLightsMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })
  // スモークテール（形に smoke = 1 が付いた部分）は、明るさの倍率が小さい（消灯）ほど余計に暗くして、
  // 不点灯時はほぼ黒く見せる。車幅灯だけのときはブレーキの半分ほどの暗い赤、ブレーキではふつうのテールと同じように光る。
  // ハイマウントストップランプ（smoke = 2）はブレーキのときだけ光り、車幅灯では点かない。
  // ブレーキかどうか: MOB はインスタンスの色（ブレーキ 1.7・点灯 1・消灯 0.1）、自分・ほかのプレイヤーは材質の色（ブレーキ 1.7）
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float smoke;\nvarying float vSmoke;\nvarying float vLampLevel;')
      .replace(
        '#include <color_vertex>',
        '#include <color_vertex>\nvSmoke = smoke;\n#ifdef USE_INSTANCING_COLOR\nvLampLevel = instanceColor.r;\n#else\nvLampLevel = 1.0;\n#endif',
      )
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vSmoke;\nvarying float vLampLevel;')
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\n' +
          'if (vSmoke > 0.5) {\n' +
          '  float brake = (vLampLevel > 1.3 || diffuse.r > 1.3) ? 1.0 : 0.0;\n' +
          '  if (vSmoke > 1.5) diffuseColor.rgb *= brake;\n' +
          '  else diffuseColor.rgb *= (0.06 + 0.94 * smoothstep(0.06, 0.7, diffuse.r * vLampLevel)) * mix(0.5, 1.0, brake);\n' +
          '}',
      )
  }
  m.customProgramCacheKey = () => 'car-lights-smoke'
  return m
}

/**
 * タイヤとホイールのテクスチャ（横から見た絵）。扁平率でホイールの大きさが変わり、素材（鉄チン/アルミ）とアルミの色で描き分ける。
 * 横に2枚並べる:
 * - 左半分 = ホイールの面（タイヤ・リム・スポーク）。スポークのすき間（鉄チンは穴）は透明で、奥が見える
 * - 右半分 = 奥の面（ブレーキディスクと、リムの中の暗がり）。ホイールの面より少し奥に置く
 * すき間から、奥のディスクと、その手前に置いたブレーキキャリパー（ボディの一部。回らない）が見える
 */
const wheelTexCache = new Map<string, THREE.CanvasTexture>()
/** 生成テクスチャの解像度倍率（画質プリセットの textureScale。Game が設定する） */
let carTextureScale = 1
export function setCarTextureScale(scale: number): void {
  carTextureScale = Math.min(2, Math.max(0.5, scale))
}

export function wheelTexture(
  aspect: number,
  material: CarOptions['wheelMaterial'],
  color: CarOptions['wheelColor'],
): THREE.CanvasTexture {
  // 512 を基準に、最高画質では 1024 で描く（絵は 512 の座標系のまま拡大する）
  const S = Math.round(512 * carTextureScale)
  const key = `${aspect}_${material}_${color}_${S}`
  const cached = wheelTexCache.get(key)
  if (cached) return cached
  const c = document.createElement('canvas')
  c.width = S * 2
  c.height = S
  const ctx = c.getContext('2d')!
  ctx.scale(S / 512, S / 512)
  const cx = 256
  const cy = 256
  const R = 512 * 0.49
  const circle = (r: number, fill: string) => {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fill()
  }
  const ring = (r: number, w: number, stroke: string) => {
    ctx.strokeStyle = stroke
    ctx.lineWidth = w
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.stroke()
  }
  // タイヤ（円の外の角も同じ色で塗っておく。透明だとタイヤの縁にすき間が見える）
  ctx.fillStyle = '#151619'
  ctx.fillRect(0, 0, 512, 512)
  circle(R, '#151619')
  ring(R * 0.985, 3, '#26282c')
  ring(R * 0.93, 2, '#232529')
  ring(R * 0.86, 1.5, '#202226')
  // サイドウォールの文字っぽい刻み
  ctx.fillStyle = 'rgba(190,192,196,0.5)'
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2
    if (i % 9 > 5) continue
    ctx.save()
    ctx.translate(cx + Math.cos(a) * R * 0.895, cy + Math.sin(a) * R * 0.895)
    ctx.rotate(a + Math.PI / 2)
    ctx.fillRect(-4, -1.6, 8, 3.2)
    ctx.restore()
  }
  // サイドウォールの溝と、リム際のブレーキダスト・汚れ
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'
    ctx.lineWidth = 2.2
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(a) * R * 0.955, cy + Math.sin(a) * R * 0.955)
    ctx.lineTo(cx + Math.cos(a + 0.05) * R * 0.995, cy + Math.sin(a + 0.05) * R * 0.995)
    ctx.stroke()
  }
  for (let i = 0; i < 260; i++) {
    const a = Math.random() * Math.PI * 2
    const r = R * (0.55 + Math.random() * 0.42)
    ctx.fillStyle = `rgba(70,58,44,${0.05 + Math.random() * 0.13})`
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 1 + Math.random() * 3.2, 0, Math.PI * 2)
    ctx.fill()
  }
  // 扁平率 → ホイールの半径（35 = 薄いタイヤで大きなホイール、65 = 厚いタイヤ）
  const rimR = R * Math.min(0.72, Math.max(0.4, 1.05 - aspect / 100))
  // ホイールの内側をくり抜く（スポーク・リムだけを上から描き、すき間は透明のまま）
  const cut = (x: number, y: number, r: number) => {
    ctx.save()
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillStyle = '#000' // 不透明な色で消す（半透明の色のままだと少ししか消えない）
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  cut(cx, cy, rimR)

  if (material === 'steel') {
    // 鉄チン: 暗い円盤に丸い穴が並ぶ（穴は透明）
    circle(rimR, '#585c61')
    ring(rimR * 0.99, 6, '#83878d')
    ring(rimR * 0.86, 3, '#26282b')
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      const hx = cx + Math.cos(a) * rimR * 0.68
      const hy = cy + Math.sin(a) * rimR * 0.68
      cut(hx, hy, rimR * 0.105)
      ctx.strokeStyle = 'rgba(200,202,206,0.35)'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(hx, hy, rimR * 0.105, 0, Math.PI * 2)
      ctx.stroke()
    }
    circle(rimR * 0.34, '#6a6e74')
    ring(rimR * 0.34, 3, '#55585d')
  } else {
    // アルミ: 5本スポーク（ツイン）
    const main = color === 'silver' ? '#e6e9ed' : '#2e3034'
    const edge = color === 'silver' ? '#ffffff' : '#6d7078'
    const shade = color === 'silver' ? '#a8adb5' : '#141518'
    ring(rimR * 0.985, rimR * 0.07, main)
    ring(rimR * 0.95, 2, edge)
    for (let i = 0; i < 5; i++) {
      for (const off of [-0.13, 0.13]) {
        const a = (i / 5) * Math.PI * 2 + off
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(a)
        const grad = ctx.createLinearGradient(0, -rimR * 0.09, 0, rimR * 0.09)
        grad.addColorStop(0, edge)
        grad.addColorStop(0.45, main)
        grad.addColorStop(1, shade)
        ctx.fillStyle = grad
        const w0 = rimR * 0.115
        const w1 = rimR * 0.08
        ctx.beginPath()
        ctx.moveTo(rimR * 0.16, -w0)
        ctx.lineTo(rimR * 0.97, -w1)
        ctx.lineTo(rimR * 0.97, w1)
        ctx.lineTo(rimR * 0.16, w0)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }
    }
    circle(rimR * 0.24, main)
    ring(rimR * 0.24, 2, edge)
    circle(rimR * 0.1, shade)
  }
  // ハブとナット
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3
    ctx.fillStyle = material === 'steel' ? '#191a1c' : color === 'silver' ? '#6d7076' : '#55575e'
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * rimR * 0.17, cy + Math.sin(a) * rimR * 0.17, Math.max(3, rimR * 0.035), 0, Math.PI * 2)
    ctx.fill()
  }
  circle(Math.max(4, rimR * 0.055), '#17181a')

  // 右半分: 奥の面（リムの中の暗がりと、ブレーキディスク）
  ctx.save()
  ctx.translate(512, 0)
  const shadow = ctx.createRadialGradient(cx, cy, rimR * 0.5, cx, cy, R)
  shadow.addColorStop(0, '#141518')
  shadow.addColorStop(1, '#060607')
  ctx.fillStyle = shadow
  ctx.fillRect(0, 0, 512, 512)
  // ディスク（ローター）: 金属の円盤＋摺動面の同心円＋ベンチレーションの穴
  const disc = ctx.createRadialGradient(cx - rimR * 0.2, cy - rimR * 0.25, rimR * 0.1, cx, cy, rimR * 0.8)
  disc.addColorStop(0, '#9a9da2')
  disc.addColorStop(1, '#6a6d72')
  ctx.fillStyle = disc
  ctx.beginPath()
  ctx.arc(cx, cy, rimR * 0.8, 0, Math.PI * 2)
  ctx.fill()
  for (const rr of [0.74, 0.66, 0.58, 0.5]) ring(rimR * rr, 1, 'rgba(60,62,66,0.45)')
  ring(rimR * 0.8, 2, '#4a4c50')
  ctx.fillStyle = '#3e4044'
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * rimR * 0.62, cy + Math.sin(a) * rimR * 0.62, 2.6, 0, Math.PI * 2)
    ctx.fill()
  }
  // ディスクの真ん中（ハット部）とハブ
  circle(rimR * 0.4, '#45474c')
  ring(rimR * 0.4, 2, '#2a2b2e')
  circle(rimR * 0.2, '#26272a')
  ctx.restore()

  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 16
  wheelTexCache.set(key, t)
  return t
}

const wheelMatCache = new Map<string, THREE.MeshStandardMaterial>()
/** タイヤとホイールのマテリアル（設定の組み合わせごとに作り置き） */
export function createWheelMaterial(
  opts: Pick<CarOptions, 'wheelAspect' | 'wheelMaterial' | 'wheelColor'>,
): THREE.MeshStandardMaterial {
  const key = `${opts.wheelAspect}_${opts.wheelMaterial}_${opts.wheelColor}_${carTextureScale}`
  let m = wheelMatCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      map: wheelTexture(opts.wheelAspect, opts.wheelMaterial, opts.wheelColor),
      vertexColors: true,
      roughness: 0.36,
      metalness: 0.32,
      envMapIntensity: 1.35,
      // ホイールの面のスポークのすき間（テクスチャの透明な所）は描かない（奥のディスクとキャリパーが見える）
      alphaTest: 0.5,
      // 夜の影側でもスポークが見えるよう、テクスチャをほんの少しだけ自発光させる
      emissive: new THREE.Color(0x2a2a2a),
      emissiveMap: wheelTexture(opts.wheelAspect, opts.wheelMaterial, opts.wheelColor),
    })
    wheelMatCache.set(key, m)
  }
  return m
}

/**
 * タイヤ1輪の形状（中心が原点、車軸は z 方向）。
 * 横の面は64分割の円盤で、テクスチャの絵がそのまま出る。接地面は帯でつなぐ。
 * 置く側で z 軸まわりに回すとタイヤが転がる。
 */
function buildWheel(radius: number, width: number): THREE.BufferGeometry {
  const SEG = 64
  const pos: number[] = []
  const nor: number[] = []
  const uv: number[] = []
  const col: number[] = []
  const idx: number[] = []
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c: number) => {
    pos.push(x, y, z)
    nor.push(nx, ny, nz)
    uv.push(u, v)
    col.push(c, c, c)
    return pos.length / 3 - 1
  }
  // 両側の円盤: ホイールの面（テクスチャの左半分。スポークのすき間は透明）と、
  // その少し奥の面（右半分。ブレーキディスクと暗がり）。奥の面とホイールの面の間にキャリパーが入る
  const recess = width * WHEEL_RECESS
  for (const [half, u0, c] of [[width / 2, 0.25, 1], [width / 2 - recess, 0.75, 1]] as const) {
    for (const side of [1, -1]) {
      const z = side * half
      const center = push(0, 0, z, 0, 0, side, u0, 0.5, c)
      const ringIdx: number[] = []
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2
        const px = Math.cos(a)
        const py = Math.sin(a)
        ringIdx.push(push(px * radius, py * radius, z, 0, 0, side, u0 + px * 0.25, 0.5 + py * 0.5, c))
      }
      for (let i = 0; i < SEG; i++) {
        if (side > 0) idx.push(center, ringIdx[i], ringIdx[i + 1])
        else idx.push(center, ringIdx[i + 1], ringIdx[i])
      }
    }
  }
  // 接地面（トレッドの帯）
  const band: number[][] = []
  for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI * 2
    const px = Math.cos(a)
    const py = Math.sin(a)
    band.push([
      // 接地面はテクスチャのタイヤの部分の色（左半分の、タイヤの側面のあたり）
      push(px * radius, py * radius, -width / 2, px, py, 0, 0.48, 0.5, 0.5),
      push(px * radius, py * radius, width / 2, px, py, 0, 0.48, 0.5, 0.5),
    ])
  }
  for (let i = 0; i < SEG; i++) {
    idx.push(band[i][0], band[i + 1][0], band[i][1], band[i][1], band[i + 1][0], band[i + 1][1])
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  return g
}

/** タイヤの中心の高さ（半径 + 路面の描画ぶんの浮かせ） */
export function wheelCenterY(geo: CarGeometry): number {
  return geo.wheelRadius + WHEEL_LIFT
}

/** タイヤ全輪分のメッシュを作る（各輪の中心に置く。rotation.z で転がる） */
export function createWheelMeshes(geo: CarGeometry, material: THREE.Material): THREE.Mesh[] {
  return geo.wheelCenters.map((c) => {
    const mesh = new THREE.Mesh(geo.wheel, material)
    mesh.position.set(c.x, wheelCenterY(geo), c.z)
    return mesh
  })
}

let simpleWheelMat: THREE.MeshStandardMaterial | null = null
/** 低画質用: ホイールの絵を省いた真っ黒なタイヤ */
export function createSimpleWheelMaterial(): THREE.MeshStandardMaterial {
  simpleWheelMat ??= new THREE.MeshStandardMaterial({
    color: 0x141518,
    vertexColors: true,
    roughness: 0.92,
    metalness: 0,
  })
  return simpleWheelMat
}
