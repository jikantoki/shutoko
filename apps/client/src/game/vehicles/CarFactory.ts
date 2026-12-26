import { coachwork } from './coachwork.ts'
import { PAINT_DISTRIBUTION, paintEntryForId } from './vehicleDetailPolicy.ts'
import {
  PAINT_FINISHES,
  applyPaintFinish,
  createCarVisualUniforms,
  injectCarVisualShader,
  setCarVisualEnvPresent,
  CAR_WET_ROUGHNESS_GLSL,
  type CarVisualMaterialUniforms,
  type PaintFinish,
} from './carVisuals/carVisuals.ts'

export {
  setCarVisualEnvironment,
  setCarVisualNearbyLights,
  getCarVisualEnvironment,
  type PaintFinish,
  type CarVisualEnvironment,
  type NearbyCarLight,
} from './carVisuals/carVisuals.ts'
/**
 * 車を「横から見たシルエット」を押し出して作る（モデリング不要）。
 *
 * 1台の車 = 下半分（ボディ色）＋ ガラスの箱（細め）＋ 屋根 ＋ タイヤ
 * ライト類は別のジオメトリにして、光らせる（ブルームで光がにじむ）。
 *
 * 形を変えたいときは、PROFILES の数字（x = 後ろから前への位置、y = 高さ、単位 m）をいじる。
 * バイクと自転車（ママチャリ・スポーツ自転車）だけは形が違うので、
 * createBike / createBicycle で円柱・カプセル・球・トーラスを組み合わせて作る（ライダー付き）。
 *
 * 座標: x = 前、y = 上、z = 右。原点は車の中心の真下（地面）。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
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
/**
 * パネルライン（K14）の印の色。ドア・ボンネットの合わせ目バーだけに付け、
 * ボディのマテリアルが近距離・高画質で色を沈めクリア層を落として溝らしく
 * 見せる（vehicleDetailPolicy.panelLineDarkening）。DARK・ARCH・GLASS とは
 * 距離が離れているので取り違えない。coachwork 側は sRGB 0x3e3f41 が相当。
 */
export const PANEL_SEAM_MARK = new THREE.Color(0.045, 0.047, 0.052)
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
  'classic-sedan': { length: 4.59, width: 1.695 },
  matsuroku: { length: 4.865, width: 1.84 },
  'compact-sport': { length: 3.89, width: 1.735 },
  'eco-car': { length: 4.48, width: 1.745 },
  'compact-car': { length: 3.79, width: 1.645 },
  kei: { length: 3.4, width: 1.48 },
  'kei-round': { length: 3.4, width: 1.48 },
  'kei-wagon': { length: 3.4, width: 1.48 },
  'kei-truck': { length: 3.395, width: 1.475 },
  'kei-van': { length: 3.395, width: 1.475 },
  'kei-offroad': { length: 3.395, width: 1.475 },
  'kei-special': { length: 3.395, width: 1.475 },
  'kei-basic': { length: 3.395, width: 1.475 },
  minivan: { length: 4.8, width: 1.8 },
  'luxury-minivan': { length: 4.995, width: 1.85 },
  'one-box': { length: 4.695, width: 1.695 },
  // タクシーは実車（4.40m）より 10% 短くしている（TAXI_X_SCALE）
  taxi: { length: 3.96, width: 1.695 },
  truck: { length: 7.6, width: 2.2 },
  bus: { length: 10.5, width: 2.5 },
  coupe: { length: 4.5, width: 1.82 },
  bike: { length: 2.1, width: 0.8 },
  'super-bike': { length: 2.1, width: 0.8 },
  moped: { length: 1.83, width: 0.66 },
  mamachari: { length: 1.85, width: 0.6 },
  'sport-bicycle': { length: 1.75, width: 0.45 },
}

/** プレイヤーが選べる車種の表示名と性能。brake = ブレーキ減速度（省略時は全車共通の 11）、dragScale = 空気抵抗の倍率（省略時は 1） */
export const PLAYER_CARS: Record<CarModel, { label: string; note: string; maxSpeed: number; accel: number; grip: number; brake?: number; dragScale?: number }> = {
  sedan: { label: 'セダン', note: 'バランス型。最高速 約260km/h', maxSpeed: 72, accel: 7.5, grip: 10 },
  'sedan-round': { label: 'セダン（丸目）', note: '角丸ボディに丸いライト。性能はセダンと同じ', maxSpeed: 72, accel: 7.5, grip: 10 },
  'sport-sedan': { label: 'スポーツセダン', note: '低く長いFRセダン。大きな台形グリル、性能はセダンより少し上。最高速 約275km/h', maxSpeed: 76, accel: 8.6, grip: 10.8 },
  'classic-sedan': { label: 'クラシックセダン', note: '角ばったフォーマルセダン。横バーのメッキグリルとフェンダーミラー、性能はセダンより少し下。最高速 約200km/h', maxSpeed: 56, accel: 6.2, grip: 9.2 },
  matsuroku: { label: 'マツロク', note: '流麗なクーペ風セダン。五角形メッシュグリルと丸みのある曲面、性能はスポーツセダン並み。最高速 約270km/h', maxSpeed: 75, accel: 8.4, grip: 10.6 },
  'compact-sport': { label: 'コンパクトスポーツ', note: '丸みのある5ドアハッチバック。大きな台形ブラックメッシュグリルと黒いピラー、ルーフスポイラー。加速とグリップが高め。最高速 約210km/h', maxSpeed: 58, accel: 7.8, grip: 10.8 },
  'eco-car': { label: '低燃費カー', note: '三角シルエットのリフトバック。細い横長グリルと青いエンブレム、2段リアガラス。性能はセダン並み。最高速 約180km/h', maxSpeed: 50, accel: 6.8, grip: 9.6 },
  'compact-car': { label: 'コンパクトカー', note: '背の高いトールワゴン。横バーのメッキグリルとスライドドア、縦に長いテールランプ。性能はコンパクト並み。最高速 約170km/h', maxSpeed: 47, accel: 5.8, grip: 9.2 },
  kei: { label: '軽自動車', note: '小回り重視。最高速 約140km/h', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-round': { label: '軽（丸目）', note: 'まるい軽。性能は軽自動車と同じ', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-wagon': { label: '軽スーパーハイトワゴン', note: '背の高い軽ワゴン。両側スライドドア、性能は軽自動車と同じ', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  'kei-truck': { label: '軽トラ', note: '平ボディのキャブオーバー軽トラック。性能は軽自動車より少し下。最高速 約130km/h', maxSpeed: 36, accel: 4.6, grip: 9 },
  'kei-van': { label: '軽バン', note: '箱型の1BOX軽バン。フォグランプなし、ヘッドライトは白かハロゲン。性能は軽トラより少し上。最高速 約140km/h', maxSpeed: 39, accel: 4.9, grip: 9.2 },
  'kei-offroad': { label: '軽オフロード', note: '角ばった箱型の軽オフロード。丸目と縦スリットグリル、背面スペアタイヤ、太いタイヤ。性能は軽自動車並み。最高速 約140km/h', maxSpeed: 39, accel: 5.0, grip: 9.3 },
  'kei-special': { label: '軽スペシャルカー', note: '丸みのある5ドアハッチバック。大きな台形グリルと涙目ヘッドライト、ルーフスポイラー。ターボ車らしく性能は軽自動車より少し上。最高速 約150km/h', maxSpeed: 42, accel: 6.0, grip: 9.8 },
  'kei-basic': { label: '軽ベーシックカー', note: '丸みのある5ドアハッチバック。小さな横長グリルと涙目ヘッドライト、縦に長いテールランプ。性能は軽自動車並み。最高速 約140km/h', maxSpeed: 39, accel: 5.0, grip: 9.4 },
  minivan: { label: 'ミニバン', note: '背が高く重め。最高速 約190km/h', maxSpeed: 53, accel: 5.8, grip: 8.5 },
  'luxury-minivan': { label: '高級ミニバン', note: '顔の大半を占める大きなグリルと背の高い箱型ボディ。性能はミニバンより少し上。最高速 約200km/h', maxSpeed: 56, accel: 6.4, grip: 8.8 },
  'one-box': { label: 'ワンボックス', note: '背の高い箱型1BOXバン。横バーのメッキグリルとガッツミラー。性能はミニバン並み。最高速 約180km/h', maxSpeed: 50, accel: 5.6, grip: 8.4 },
  taxi: { label: 'タクシー', note: '背の高いボックス型タクシー。側面にTAXIの文字、フォグランプなし・白いヘッドライト。性能はセダンより少し下。最高速 約170km/h', maxSpeed: 47, accel: 6, grip: 9 },
  coupe: { label: 'クーペ', note: '加速とグリップが強い。最高速 約290km/h', maxSpeed: 80, accel: 9.2, grip: 11.5 },
  bike: { label: 'バイク', note: '加速が鋭く小回りが利く。曲がるときに車体が傾く。最高速 約280km/h', maxSpeed: 78, accel: 10.5, grip: 10.5 },
  // スーパーバイク（2026-12-24追加）: 見た目はバイクと同じで、最高速500km/h・加速とブレーキはバイクの3倍。
  // 空気抵抗をそのままにすると約446km/hで頭打ちになるため、500km/hまで上がるよう dragScale で抑えている
  'super-bike': { label: 'スーパーバイク', note: '見た目はバイクと同じ。加速とブレーキがバイクの3倍。曲がるときに車体が傾く。最高速 500km/h', maxSpeed: 500 / 3.6, accel: 31.5, grip: 10.5, brake: 33, dragScale: 0.05 },
  // 最高速度60km/h = 16.7m/s。加速は50ccらしく穏やか（発進だけ少し元気）
  moped: { label: '原付', note: '50ccスクーター。最初から解放。曲がるときに車体が傾く。最高速 60km/h', maxSpeed: 60 / 3.6, accel: 2.6, grip: 8.5 },
}

/** ホイールベース（前後のタイヤの間隔、m）。短いほど小回りが利く */
export const WHEELBASE: Record<CarModel, number> = { sedan: 2.7, 'sedan-round': 2.7, 'sport-sedan': 2.92, 'classic-sedan': 2.68, matsuroku: 2.83, 'compact-sport': 2.45, 'eco-car': 2.7, 'compact-car': 2.48, kei: 2.3, 'kei-round': 2.3, 'kei-wagon': 2.4, 'kei-truck': 1.9, 'kei-van': 2.43, 'kei-offroad': 2.25, 'kei-special': 2.36, 'kei-basic': 2.49, minivan: 2.85, 'luxury-minivan': 3.0, 'one-box': 2.57, taxi: 2.475, coupe: 2.6, bike: 1.45, 'super-bike': 1.45, moped: 1.19 }

const PROFILES: Record<Exclude<ModelName, 'bike' | 'super-bike' | 'moped' | 'mamachari' | 'sport-bicycle'>, Profile> = {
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
    // 丸みが命なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 長いボンネット、短いリアデッキ、ファストバック気味のルーフライン。
    // 押し出しの角の丸み（bevel 0.065）ぶん、形は実寸より少し内側に描く
    parts: [
      { pts: [[0.2, 0.28], [4.55, 0.28], [4.68, 0.3], [4.79, 0.35], [4.855, 0.45], [4.885, 0.56], [4.885, 0.67], [4.865, 0.77], [4.82, 0.845], [4.73, 0.9], [4.58, 0.935], [4.36, 0.96], [4.05, 0.978], [3.65, 0.992], [3.2, 1.0], [2.6, 1.008], [2.0, 1.01], [1.4, 1.008], [0.95, 1.0], [0.62, 0.99], [0.42, 0.97], [0.27, 0.935], [0.17, 0.88], [0.11, 0.8], [0.08, 0.69], [0.075, 0.57], [0.09, 0.45], [0.13, 0.35]], width: 1, color: BODY },
      { pts: [[0.62, 0.98], [3.62, 0.945], [3.52, 1.02], [3.34, 1.12], [3.1, 1.225], [2.84, 1.305], [2.56, 1.34], [2.26, 1.365], [1.94, 1.37], [1.62, 1.365], [1.34, 1.345], [1.1, 1.305], [0.9, 1.24], [0.74, 1.15], [0.65, 1.06]], width: 0.84, color: GLASS },
      { pts: [[1.16, 1.315], [1.38, 1.35], [1.66, 1.37], [1.96, 1.375], [2.26, 1.365], [2.52, 1.34], [2.66, 1.315], [2.48, 1.35], [2.22, 1.38], [1.94, 1.39], [1.64, 1.385], [1.36, 1.365], [1.2, 1.335]], width: 0.78, color: BODY },
      { pts: [[0.16, 0.24], [4.6, 0.24], [4.68, 0.29], [4.68, 0.35], [4.6, 0.39], [0.18, 0.39], [0.12, 0.34], [0.12, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.99, 3.91],
    wheelR: 0.34,
    lightY: 0.8,
  },
  'classic-sedan': {
    // クラウン コンフォート風: 全長4.59・全幅1.695・全高1.525・ホイールベース2.68。
    // 角ばったフォーマルセダン、長いトランク、直立したキャビン
    parts: [
      { pts: [[0.04, 0.28], [4.5, 0.28], [4.58, 0.42], [4.59, 0.66], [4.55, 0.84], [4.2, 0.92], [3.55, 0.96], [0.45, 0.98], [0.08, 0.94], [0.03, 0.7]], width: 1, color: BODY },
      { pts: [[0.62, 0.97], [3.5, 0.95], [3.02, 1.44], [2.88, 1.48], [1.25, 1.48], [0.78, 1.18]], width: 0.86, color: GLASS },
      { pts: [[1.22, 1.46], [2.9, 1.46], [2.86, 1.525], [1.28, 1.525]], width: 0.82, color: BODY },
      { pts: [[0.02, 0.24], [4.56, 0.24], [4.57, 0.38], [0.02, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.92, 3.6],
    wheelR: 0.32,
    lightY: 0.78,
  },
  matsuroku: {
    // マツダ MAZDA6／アテンザ風: 全長4.865・全幅1.84・全高1.45・ホイールベース2.83。
    // 丸みが命なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 長いボンネット、短いリアデッキ、クーペ風に流れるルーフライン
    parts: [
      { pts: [[0.2, 0.28], [4.5, 0.28], [4.62, 0.3], [4.73, 0.35], [4.81, 0.43], [4.855, 0.53], [4.865, 0.63], [4.85, 0.72], [4.81, 0.8], [4.72, 0.86], [4.58, 0.905], [4.38, 0.94], [4.1, 0.965], [3.75, 0.985], [3.3, 1.0], [2.7, 1.01], [2.0, 1.015], [1.35, 1.01], [0.9, 1.005], [0.58, 0.99], [0.36, 0.965], [0.2, 0.92], [0.11, 0.85], [0.06, 0.74], [0.05, 0.62], [0.07, 0.5], [0.12, 0.39]], width: 1, color: BODY },
      { pts: [[0.68, 0.97], [3.58, 0.94], [3.48, 1.02], [3.3, 1.12], [3.06, 1.23], [2.8, 1.315], [2.52, 1.375], [2.22, 1.405], [1.9, 1.415], [1.58, 1.41], [1.3, 1.39], [1.06, 1.345], [0.88, 1.27], [0.75, 1.16], [0.68, 1.05]], width: 0.84, color: GLASS },
      { pts: [[1.12, 1.345], [1.34, 1.385], [1.62, 1.405], [1.92, 1.41], [2.22, 1.4], [2.48, 1.37], [2.62, 1.345], [2.44, 1.39], [2.18, 1.425], [1.9, 1.435], [1.6, 1.43], [1.32, 1.41], [1.16, 1.375]], width: 0.8, color: BODY },
      { pts: [[0.14, 0.24], [4.56, 0.24], [4.64, 0.29], [4.64, 0.35], [4.56, 0.39], [0.16, 0.39], [0.1, 0.34], [0.1, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.93, 3.76],
    wheelR: 0.35,
    lightY: 0.78,
  },
  'compact-sport': {
    // スズキ スイフトスポーツ風: 全長3.89・全幅1.735・全高1.50・ホイールベース2.45。
    // ハイポリゴン＋丸みが既定なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 短いオーバーハングの丸みのある5ドアハッチバック。押し出しの角の丸み（bevel 0.06）ぶん少し内側に描く
    parts: [
      { pts: [[0.18, 0.27], [3.45, 0.27], [3.6, 0.29], [3.72, 0.35], [3.8, 0.45], [3.83, 0.58], [3.83, 0.7], [3.8, 0.81], [3.72, 0.9], [3.55, 0.965], [3.3, 1.0], [2.95, 1.02], [2.45, 1.03], [1.85, 1.035], [1.25, 1.03], [0.8, 1.02], [0.52, 0.995], [0.34, 0.95], [0.2, 0.88], [0.12, 0.78], [0.08, 0.65], [0.08, 0.52], [0.11, 0.39], [0.14, 0.3]], width: 1, color: BODY },
      { pts: [[0.42, 1.0], [3.05, 0.99], [2.92, 1.09], [2.72, 1.21], [2.46, 1.315], [2.16, 1.385], [1.84, 1.42], [1.52, 1.432], [1.2, 1.428], [0.92, 1.405], [0.68, 1.35], [0.52, 1.26], [0.44, 1.13]], width: 0.88, color: GLASS },
      { pts: [[0.84, 1.375], [1.08, 1.41], [1.42, 1.428], [1.78, 1.425], [2.08, 1.395], [2.24, 1.355], [2.06, 1.405], [1.76, 1.435], [1.42, 1.44], [1.1, 1.435], [0.88, 1.41]], width: 0.84, color: BODY },
      { pts: [[0.16, 0.22], [3.52, 0.22], [3.62, 0.27], [3.6, 0.35], [0.18, 0.35], [0.13, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.62, 3.07],
    wheelR: 0.315,
    lightY: 0.8,
  },
  'eco-car': {
    // トヨタ プリウス（30系）風: 全長4.48・全幅1.745・全高1.49・ホイールベース2.70。
    // ハイポリゴン＋丸みが既定なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 三角シルエットのリフトバック、短いボンネット、後ろが切り落とされたカムテール。
    // 押し出しの角の丸み（bevel 0.06）ぶん少し内側に描く
    parts: [
      { pts: [[0.16, 0.27], [4.05, 0.27], [4.2, 0.29], [4.32, 0.35], [4.4, 0.46], [4.43, 0.58], [4.42, 0.69], [4.36, 0.79], [4.24, 0.865], [4.05, 0.915], [3.78, 0.955], [3.42, 0.985], [2.95, 1.005], [2.4, 1.02], [1.8, 1.025], [1.2, 1.02], [0.75, 1.01], [0.45, 0.995], [0.26, 0.96], [0.15, 0.9], [0.09, 0.8], [0.07, 0.66], [0.08, 0.52], [0.11, 0.38]], width: 1, color: BODY },
      { pts: [[0.38, 0.99], [3.42, 0.96], [3.3, 1.05], [3.08, 1.17], [2.78, 1.3], [2.44, 1.385], [2.08, 1.425], [1.72, 1.435], [1.36, 1.42], [1.04, 1.385], [0.76, 1.32], [0.55, 1.22], [0.43, 1.1]], width: 0.86, color: GLASS },
      { pts: [[0.92, 1.355], [1.14, 1.4], [1.48, 1.425], [1.84, 1.43], [2.14, 1.41], [2.36, 1.365], [2.5, 1.315], [2.3, 1.375], [2.02, 1.425], [1.7, 1.445], [1.38, 1.44], [1.1, 1.42], [0.95, 1.385]], width: 0.82, color: BODY },
      { pts: [[0.14, 0.22], [4.12, 0.22], [4.22, 0.27], [4.2, 0.35], [0.16, 0.35], [0.11, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.89, 3.59],
    wheelR: 0.325,
    lightY: 0.78,
  },
  'compact-car': {
    // スズキ ソリオ風: 全長3.79・全幅1.645・全高1.745・ホイールベース2.48。
    // ハイポリゴン＋丸みが既定なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 背の高いトールワゴン、短いボンネット、ほぼ垂直のリア。押し出しの角の丸み（bevel 0.06）ぶん少し内側に描く
    parts: [
      { pts: [[0.16, 0.27], [3.32, 0.27], [3.5, 0.29], [3.63, 0.36], [3.7, 0.48], [3.72, 0.62], [3.71, 0.76], [3.66, 0.88], [3.55, 0.97], [3.36, 1.015], [3.05, 1.035], [2.55, 1.045], [1.9, 1.05], [1.2, 1.05], [0.65, 1.045], [0.36, 1.03], [0.2, 0.99], [0.12, 0.9], [0.09, 0.76], [0.09, 0.6], [0.11, 0.43], [0.13, 0.32]], width: 1, color: BODY },
      { pts: [[0.26, 1.04], [2.92, 1.02], [2.78, 1.18], [2.56, 1.38], [2.3, 1.54], [2.0, 1.64], [1.62, 1.685], [1.15, 1.695], [0.72, 1.69], [0.45, 1.66], [0.31, 1.56], [0.26, 1.38], [0.25, 1.2]], width: 0.9, color: GLASS },
      { pts: [[0.52, 1.63], [0.85, 1.685], [1.35, 1.7], [1.85, 1.685], [2.12, 1.625], [2.28, 1.55], [2.1, 1.64], [1.8, 1.71], [1.3, 1.725], [0.85, 1.715], [0.58, 1.68]], width: 0.86, color: BODY },
      { pts: [[0.14, 0.22], [3.4, 0.22], [3.5, 0.27], [3.48, 0.35], [0.16, 0.35], [0.11, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.65, 3.13],
    wheelR: 0.3,
    lightY: 0.92,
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
    // スズキ パレットSW風: 全長3.4・全幅1.48・全高1.735・ホイールベース2.4。
    // ハイポリゴン＋丸みで作り直し。ただし現行のデザイン（短いノーズ、ほぼ垂直のリア、
    // 前下がりのベルトライン、大きなガラス、面に貼るテールランプ等の位置関係）は変えず、
    // 輪郭の点を細かく打って滑らかな曲線にするだけにする（外形の要所の座標は従来どおり）
    parts: [
      // 下半分: 短いノーズ、ほぼ垂直のリア、ベルトラインは前下がり
      { pts: [[0.05, 0.3], [1.7, 0.3], [2.6, 0.3], [3.24, 0.31], [3.33, 0.35], [3.38, 0.42], [3.4, 0.52], [3.4, 0.62], [3.39, 0.72], [3.36, 0.82], [3.31, 0.9], [3.22, 0.955], [3.08, 0.99], [2.85, 1.015], [2.5, 1.03], [2.2, 1.04], [1.7, 1.05], [1.1, 1.055], [0.6, 1.06], [0.34, 1.06], [0.22, 1.045], [0.12, 1.02], [0.07, 0.96], [0.04, 0.88], [0.03, 0.72], [0.03, 0.55], [0.04, 0.44], [0.05, 0.38]], width: 1, color: BODY },
      // ガラス: 大きなフロントガラス、後ろまで続くサイドガラス
      { pts: [[0.14, 1.05], [0.9, 1.035], [1.7, 1.02], [2.4, 1.01], [2.98, 1.0], [2.88, 1.14], [2.78, 1.26], [2.66, 1.4], [2.56, 1.52], [2.47, 1.61], [2.4, 1.66], [2.34, 1.67], [1.8, 1.675], [1.1, 1.68], [0.55, 1.68], [0.3, 1.68], [0.22, 1.66], [0.16, 1.62], [0.14, 1.42], [0.14, 1.2]], width: 0.9, color: GLASS },
      { pts: [[0.22, 1.65], [0.9, 1.645], [1.7, 1.64], [2.36, 1.64], [2.41, 1.665], [2.42, 1.69], [2.39, 1.72], [2.34, 1.735], [1.7, 1.735], [0.9, 1.735], [0.3, 1.735], [0.24, 1.72], [0.2, 1.7]], width: 0.88, color: BODY },
      { pts: [[0.05, 0.24], [1.2, 0.24], [2.4, 0.24], [3.3, 0.24], [3.37, 0.3], [3.38, 0.38], [2.4, 0.38], [1.2, 0.38], [0.04, 0.38], [0.02, 0.31]], width: 1.01, color: DARK },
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
  'kei-van': {
    // スズキ エブリイ風: 全長3.395・全幅1.475・全高1.915・ホイールベース2.43。
    // 箱型の1BOX、ほぼ垂直のフロントとリア、大きなフロントガラスと四角い窓
    parts: [
      { pts: [[0.02, 0.28], [3.3, 0.28], [3.38, 0.42], [3.395, 0.78], [3.38, 1.04], [3.3, 1.13], [0.28, 1.14], [0.05, 1.08], [0.02, 0.7]], width: 1, color: BODY },
      { pts: [[0.13, 1.12], [3.27, 1.11], [3.13, 1.76], [2.99, 1.84], [0.25, 1.84], [0.14, 1.68]], width: 0.9, color: GLASS },
      { pts: [[0.19, 1.82], [3.02, 1.82], [2.96, 1.915], [0.27, 1.915]], width: 0.88, color: BODY },
      { pts: [[0.02, 0.24], [3.36, 0.24], [3.38, 0.38], [0.02, 0.38]], width: 1.01, color: DARK },
    ],
    wheels: [0.48, 2.91],
    wheelR: 0.27,
    lightY: 0.92,
  },
  'kei-offroad': {
    // スズキ ジムニー風: 全長3.395・全幅1.475・全高1.725・ホイールベース2.25。
    // 角ばった箱型、短いオーバーハング、平らなボンネット、高い最低地上高、太いタイヤ
    parts: [
      { pts: [[0.04, 0.38], [3.28, 0.38], [3.37, 0.5], [3.38, 0.82], [3.34, 1.02], [3.22, 1.08], [2.35, 1.1], [0.25, 1.1], [0.06, 1.04], [0.03, 0.72]], width: 1, color: BODY },
      { pts: [[0.14, 1.09], [2.32, 1.08], [2.02, 1.62], [1.94, 1.66], [0.24, 1.66], [0.15, 1.5]], width: 0.88, color: GLASS },
      { pts: [[0.18, 1.64], [1.98, 1.64], [1.94, 1.725], [0.26, 1.725]], width: 0.86, color: BODY },
      // 下回り（細めにしてホイールの外側を覆わない）
      { pts: [[0.06, 0.3], [3.3, 0.3], [3.32, 0.44], [0.06, 0.44]], width: 0.82, color: DARK },
    ],
    wheels: [0.57, 2.82],
    wheelR: 0.33,
    lightY: 0.92,
  },
  'kei-special': {
    // スズキ セルボ風: 全長3.395・全幅1.475・全高1.535・ホイールベース2.36。
    // 丸みが命なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 流れるルーフライン、短いボンネット、丸みのある5ドアハッチバック。
    // 押し出しの角の丸み（bevel 0.06）ぶん、形は実寸より少し内側に描く
    parts: [
      { pts: [[0.16, 0.26], [3.02, 0.26], [3.14, 0.28], [3.24, 0.34], [3.315, 0.43], [3.35, 0.54], [3.355, 0.65], [3.33, 0.76], [3.27, 0.85], [3.15, 0.91], [2.97, 0.95], [2.72, 0.975], [2.38, 0.99], [1.9, 1.0], [1.3, 1.005], [0.85, 1.0], [0.55, 0.985], [0.34, 0.95], [0.2, 0.9], [0.11, 0.8], [0.06, 0.66], [0.055, 0.52], [0.08, 0.39], [0.12, 0.3]], width: 1, color: BODY },
      { pts: [[0.38, 0.98], [2.72, 0.96], [2.62, 1.07], [2.44, 1.21], [2.2, 1.33], [1.95, 1.41], [1.68, 1.455], [1.4, 1.465], [1.12, 1.46], [0.86, 1.435], [0.64, 1.37], [0.48, 1.25], [0.4, 1.12]], width: 0.88, color: GLASS },
      { pts: [[0.78, 1.41], [1.0, 1.455], [1.3, 1.47], [1.62, 1.465], [1.9, 1.43], [2.05, 1.39], [1.88, 1.45], [1.6, 1.495], [1.3, 1.505], [1.02, 1.495], [0.82, 1.46]], width: 0.84, color: BODY },
      { pts: [[0.14, 0.22], [3.06, 0.22], [3.14, 0.27], [3.12, 0.34], [0.16, 0.34], [0.11, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.535, 2.895],
    wheelR: 0.29,
    lightY: 0.78,
  },
  'kei-basic': {
    // ダイハツ ミラ風: 全長3.395・全幅1.475・全高1.53・ホイールベース2.49。
    // 丸みが命なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 短いボンネット、丸みのある5ドアハッチバック、ほぼ垂直のリア。
    // 押し出しの角の丸み（bevel 0.06）ぶん、形は実寸より少し内側に描く
    parts: [
      { pts: [[0.14, 0.26], [3.0, 0.26], [3.13, 0.28], [3.23, 0.34], [3.305, 0.43], [3.345, 0.54], [3.35, 0.65], [3.325, 0.75], [3.26, 0.84], [3.14, 0.9], [2.96, 0.94], [2.7, 0.965], [2.36, 0.98], [1.9, 0.99], [1.3, 0.995], [0.85, 0.99], [0.52, 0.975], [0.32, 0.94], [0.19, 0.88], [0.11, 0.78], [0.065, 0.64], [0.06, 0.5], [0.085, 0.38], [0.11, 0.3]], width: 1, color: BODY },
      { pts: [[0.3, 0.98], [2.78, 0.96], [2.66, 1.06], [2.48, 1.19], [2.26, 1.31], [2.02, 1.39], [1.76, 1.435], [1.48, 1.455], [1.18, 1.455], [0.9, 1.44], [0.66, 1.4], [0.48, 1.31], [0.37, 1.18], [0.31, 1.07]], width: 0.88, color: GLASS },
      { pts: [[0.68, 1.385], [0.92, 1.425], [1.24, 1.44], [1.56, 1.435], [1.84, 1.41], [1.98, 1.37], [1.82, 1.42], [1.54, 1.465], [1.24, 1.47], [0.96, 1.46], [0.74, 1.43]], width: 0.84, color: BODY },
      { pts: [[0.13, 0.22], [3.05, 0.22], [3.13, 0.27], [3.11, 0.34], [0.15, 0.34], [0.1, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.44, 2.93],
    wheelR: 0.285,
    lightY: 0.74,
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
  'luxury-minivan': {
    // トヨタ アルファード（40系）風: 全長4.995・全幅1.85・全高1.935・ホイールベース3.00。
    // ハイポリゴン＋丸みが既定なので、輪郭の点を細かく打って滑らかな曲線にする（ベベル分割も多め）。
    // 背の高い箱型、短いボンネット、ほぼ垂直のリア。押し出しの角の丸み（bevel 0.065）ぶん少し内側に描く
    parts: [
      { pts: [[0.18, 0.3], [4.5, 0.3], [4.68, 0.32], [4.82, 0.38], [4.91, 0.48], [4.96, 0.62], [4.975, 0.76], [4.96, 0.9], [4.92, 1.0], [4.83, 1.08], [4.66, 1.135], [4.42, 1.17], [4.12, 1.195], [3.75, 1.21], [3.3, 1.222], [2.7, 1.232], [2.0, 1.238], [1.3, 1.24], [0.75, 1.235], [0.45, 1.225], [0.27, 1.2], [0.16, 1.15], [0.1, 1.05], [0.07, 0.9], [0.065, 0.72], [0.075, 0.54], [0.1, 0.4], [0.14, 0.33]], width: 1, color: BODY },
      { pts: [[0.24, 1.22], [3.92, 1.2], [3.82, 1.32], [3.66, 1.48], [3.48, 1.63], [3.3, 1.75], [3.16, 1.82], [3.02, 1.855], [2.7, 1.868], [2.2, 1.875], [1.6, 1.878], [1.0, 1.872], [0.62, 1.862], [0.42, 1.835], [0.3, 1.78], [0.24, 1.64], [0.215, 1.46], [0.22, 1.32]], width: 0.9, color: GLASS },
      { pts: [[0.5, 1.83], [1.0, 1.855], [1.7, 1.86], [2.4, 1.855], [2.95, 1.84], [3.08, 1.82], [2.92, 1.85], [2.4, 1.868], [1.7, 1.87], [1.0, 1.868], [0.58, 1.85]], width: 0.86, color: BODY },
      { pts: [[0.16, 0.25], [4.58, 0.25], [4.66, 0.3], [4.66, 0.36], [4.58, 0.4], [0.18, 0.4], [0.12, 0.34], [0.12, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [0.85, 3.85],
    wheelR: 0.36,
    lightY: 1.06,
  },
  'one-box': {
    // トヨタ ハイエース（ハイルーフ）風: 全長4.695・全幅1.695・全高2.24・ホイールベース2.57。
    // ハイポリゴン＋丸みが既定なので輪郭の点を細かく打つ。背の高い箱型1BOX、短いノーズ、ほぼ垂直のリア。
    // 押し出しの角の丸み（bevel 0.055）ぶん少し内側に描く
    parts: [
      { pts: [[0.16, 0.3], [4.32, 0.3], [4.5, 0.33], [4.6, 0.42], [4.655, 0.56], [4.67, 0.72], [4.665, 0.88], [4.64, 1.0], [4.58, 1.09], [4.48, 1.16], [4.32, 1.215], [4.1, 1.25], [3.8, 1.27], [3.3, 1.282], [2.6, 1.288], [1.8, 1.29], [1.0, 1.288], [0.55, 1.282], [0.34, 1.268], [0.2, 1.235], [0.12, 1.17], [0.085, 1.05], [0.075, 0.85], [0.08, 0.62], [0.1, 0.44], [0.13, 0.34]], width: 1, color: BODY },
      { pts: [[0.22, 1.27], [4.02, 1.255], [3.94, 1.38], [3.84, 1.56], [3.73, 1.74], [3.63, 1.9], [3.55, 2.06], [3.47, 2.115], [3.3, 2.135], [2.8, 2.142], [2.0, 2.145], [1.2, 2.142], [0.68, 2.135], [0.45, 2.11], [0.32, 2.05], [0.25, 1.86], [0.215, 1.64], [0.21, 1.44]], width: 0.92, color: GLASS },
      { pts: [[0.42, 2.1], [1.0, 2.13], [1.9, 2.135], [2.8, 2.13], [3.32, 2.115], [3.44, 2.09], [3.3, 2.135], [2.8, 2.16], [1.9, 2.165], [1.0, 2.16], [0.52, 2.14]], width: 0.88, color: BODY },
      { pts: [[0.14, 0.25], [4.42, 0.25], [4.5, 0.3], [4.5, 0.36], [4.42, 0.4], [0.16, 0.4], [0.11, 0.34], [0.11, 0.28]], width: 1.01, color: DARK },
    ],
    wheels: [1.175, 3.745],
    wheelR: 0.34,
    lightY: 0.92,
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
function archTub(cx: number, cy: number, r: number, halfWidth: number, seg = 20): THREE.BufferGeometry {
  const SEG = seg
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
  const segs = bevel > 0.05 ? 4 : 1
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
  /** タイヤとホイール1輪分（中心が原点。回転させるため1輪ずつ置く。前輪用。奥の面はブレーキディスク） */
  wheel: THREE.BufferGeometry
  /** 後輪用（リアドラムの車種は奥の面がドラム、それ以外は前輪と同じディスク） */
  rearWheel: THREE.BufferGeometry
  /** リアブレーキがドラム式（リアにキャリパーがなく、奥の面はドラム） */
  rearDrum: boolean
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
  /** DRL（K14。昼も点く細い発光帯。形は白、明るさは描く側。無い車種は空） */
  drl: THREE.BufferGeometry
  /** フォグランプ（付いている車だけ描く。形は白） */
  fog: THREE.BufferGeometry
  /** ウィンカー・ハザード（左側の前後。橙色。点滅は描く側で表示・非表示を切り替える） */
  indicatorsL: THREE.BufferGeometry
  /** ウィンカー・ハザード（右側の前後） */
  indicatorsR: THREE.BufferGeometry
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
/** ウィンカーの橙色（明るさ込み。点滅の明暗は描く側の材質・インスタンス色で付ける） */
export const INDICATOR_COLOR = new THREE.Color(2.3, 1.05, 0.08)

/** ウィンカー・ハザードの点滅（周期0.8秒、点灯0.45秒。offset で車ごとにずらす） */
export function indicatorLit(time: number, offset = 0): boolean {
  return ((time + offset) % 0.8 + 0.8) % 0.8 < 0.45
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
  let fallback = { x: -Infinity, nx: 1, ny: 0, angle: 0 }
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
    if (x + nx * bevel > fallback.x) fallback = { x: x + nx * bevel, nx, ny, angle: Math.atan2(ny, nx) }
    if (nx < 0.3) continue // 前を向いた面だけ（ほぼ水平な辺は面の位置を大きくずらす）
    best = { x: sx, nx, ny, angle: Math.atan2(ny, nx) }
  }
  return best.x > -Infinity ? best : fallback
}

/** 横から見た形の、高さ y での後ろの面（後ろの端からの x。bevel ぶん外へふくらんだ面） */
function rearSurfaceX(pts: Pt[], y: number, bevel: number): number {
  let best = Infinity
  let fallback = Infinity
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
    const sx = x + nx * bevel - (ny * bevel * dx) / dy
    if (x + nx * bevel < fallback) fallback = x + nx * bevel
    if (nx > -0.3) continue // 後ろを向いた面だけ（ほぼ水平な辺は面の位置を大きくずらす）
    best = sx
  }
  return best < Infinity ? best : fallback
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

/**
 * DRL（K14）の形をヘッドライト形状の外接矩形から作る。左右それぞれの
 * ランプ下縁に細い発光帯（高さ3.5cm）を置く。車種ごとのランプ位置に
 * 自動で追従するので、全車種へ手作業で置かなくてよい。左右に分かれて
 * いない（バイク等）・幅の狭い車種は空を返す。追加は2箱=24三角形。
 */
export function drlGeometryFromHeads(
  heads: THREE.BufferGeometry, width: number,
): THREE.BufferGeometry {
  const pos = heads.attributes.position
  if (!pos || pos.count === 0 || width < 1.2) return emptyGeometry()
  const parts: THREE.BufferGeometry[] = []
  for (const side of [-1, 1]) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    let minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i)
      if (side < 0 ? z >= -0.08 : z <= 0.08) continue
      minX = Math.min(minX, pos.getX(i)); maxX = Math.max(maxX, pos.getX(i))
      minY = Math.min(minY, pos.getY(i)); maxY = Math.max(maxY, pos.getY(i))
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    if (!Number.isFinite(minX) || maxZ - minZ < 0.16 || maxY - minY < 0.05) {
      return emptyGeometry()
    }
    const bar = new THREE.BoxGeometry(0.03, 0.035, (maxZ - minZ) * 0.8)
    bar.translate(maxX + 0.004, minY + 0.028, (minZ + maxZ) / 2)
    bar.deleteAttribute('uv')
    parts.push(smokeAttr(colorize(bar, WHITE), false))
  }
  return mergeGeometries(parts)!
}

/** MOB の車種番号から作る */
export function buildCar(typeIndex: number): CarGeometry {
  return buildTrafficModel(VEHICLE_TYPES[typeIndex].name)
}

const trafficCache = new Map<ModelName, CarGeometry>()
const detailedModels = new Set<ModelName>(['kei', 'coupe', 'minivan', 'sedan'])

/** 大量表示する一般車・駐車車両には従来の軽量な形状を使う。 */
export function buildTrafficModel(name: ModelName): CarGeometry {
  if (!detailedModels.has(name)) return buildCarModel(name)
  return cachedCar(name, trafficCache, false)
}

const geometryCache = new Map<ModelName, CarGeometry>()

/** 車種名から作る（同じ車種は作り置きを使い回す） */
export function buildCarModel(name: ModelName): CarGeometry {
  return cachedCar(name, geometryCache, true)
}

function cachedCar(name: ModelName, cache: Map<ModelName, CarGeometry>, detailed: boolean): CarGeometry {
  const cached = cache.get(name)
  if (cached) return cached
  const g = createCar(name, detailed)
  // 自転車にはブレーキキャリパーを付けない
  if (name !== 'mamachari' && name !== 'sport-bicycle') g.body = mergeGeometries([g.body, caliperGeometry(g)])!
  cache.set(name, g)
  return g
}

/**
 * ブレーキキャリパーの印の色。ボディの形のうちこの頂点の色の所を、ボディのマテリアルがキャリパーの色で塗る
 * （プレイヤー・ほかのプレイヤーはマテリアルごとの色 setCaliperColor、MOB はインスタンスごとの色 instanceCaliper）。
 * 色の赤がマイナスのときはキャリパーを描かない（鉄チンホイールの車）
 */
export const CALIPER_MARK = new THREE.Color(0.123, 0.456, 0.789)
/**
 * リアブレーキがドラム式の車種（軽系全車種・コンパクトカー・タクシー）。
 * リアにキャリパーを付けず、後輪の奥の面はディスクではなくドラムを描く。フロントは通常どおり
 */
export const REAR_DRUM_MODELS: ReadonlySet<ModelName> = new Set<ModelName>([
  'kei', 'kei-round', 'kei-wagon', 'kei-truck', 'kei-van', 'kei-offroad', 'kei-special', 'kei-basic',
  'compact-car', 'taxi', 'moped',
])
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
  const frontX = Math.max(...g.wheelCenters.map((c) => c.x))
  for (const c of g.wheelCenters) {
    // リアドラムの車種は後輪にキャリパーを付けない（前輪だけ）
    if (g.rearDrum && c.x < frontX - 0.1) continue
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

function createCar(name: ModelName, detailed: boolean): CarGeometry {
  if (name === 'bike' || name === 'super-bike') return createBike()
  if (name === 'moped') return createMoped()
  if (name === 'mamachari') return createBicycle(false)
  if (name === 'sport-bicycle') return createBicycle(true)
  const p = PROFILES[name]
  /** 前後の縮め方（タクシーだけ 0.9） */
  const XS = name === 'taxi' ? TAXI_X_SCALE : 1
  // 形を作るときの全長（縮める前）
  const L = DIMS[name].length / XS
  const W = DIMS[name].width
  if (detailed && detailedModels.has(name)) {
    const wheels = p.wheels.map(x => x - L / 2)
    const rearDrum = REAR_DRUM_MODELS.has(name)
    const cw = coachwork(name, L, W, wheels, p.wheelR + WHEEL_LIFT, p.wheelR)
    return {
      name, length: L, width: W, rearDrum, leans: false,
      wheel: buildWheel(p.wheelR, 0.26), rearWheel: buildWheel(p.wheelR, 0.26, rearDrum),
      wheelWidth: 0.26, wheelRadius: p.wheelR,
      wheelCenters: wheels.flatMap(x => [-1, 1].map(side => ({ x, z: side * (W / 2 - 0.11) }))),
      ...cw,
      drl: drlGeometryFromHeads(cw.heads, W),
    }
  }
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
  const classic = name === 'classic-sedan' // クラシックセダン（クラウン コンフォート風）
  const keiVan = name === 'kei-van' // 軽バン（エブリイ風）
  const offroad = name === 'kei-offroad' // 軽オフロード（ジムニー風）
  const matsu = name === 'matsuroku' // マツロク（MAZDA6／アテンザ風。丸み重視でハイポリゴン）
  const special = name === 'kei-special' // 軽スペシャルカー（セルボ風。丸み重視でハイポリゴン）
  const basic = name === 'kei-basic' // 軽ベーシックカー（ミラ風。丸み重視でハイポリゴン）
  const luxury = name === 'luxury-minivan' // 高級ミニバン（アルファード風。ハイポリゴン＋丸み）
  const oneBox = name === 'one-box' // ワンボックス（ハイエース風。ハイポリゴン＋丸み）
  const compact = name === 'compact-sport' // コンパクトスポーツ（スイフトスポーツ風。ハイポリゴン＋丸み）
  const eco = name === 'eco-car' // 低燃費カー（プリウス30系風。ハイポリゴン＋丸み）
  const compactCar = name === 'compact-car' // コンパクトカー（ソリオ風。ハイポリゴン＋丸み）
  const hiPoly = wagon || matsu || sport || special || basic || luxury || oneBox || compact || eco || compactCar // ハイポリゴン＋丸みで作る車種
  const bevel = round ? 0.09 : wagon ? 0.07 : matsu || sport || luxury ? 0.065 : oneBox ? 0.055 : special || basic || compact || eco || compactCar ? 0.06 : keiTruck || keiVan || offroad ? 0.03 : taxi ? 0.05 : classic ? 0.03 : 0.04
  // 押し出しの角の丸みの分割数（マツロク・軽スペシャルカーは丸みが命なので多め）
  const bevelSeg = hiPoly ? 4 : undefined
  const rearShare = keiTruck ? 0 : taxi ? 0.55 : classic || offroad ? 0.5 : luxury || oneBox ? 0.62 : compactCar ? 0.6 : compact || eco ? 0.52 : name === 'minivan' || name.startsWith('kei') ? 0.58 : name === 'bus' || name === 'truck' ? 0 : 0.47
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
      if (rear.length >= 3) rearParts.push(colorize(extrude(rear, depth, L, luxury || oneBox || compactCar ? 0.1 : wagon ? 0.16 : hiPoly ? 0.2 : 0.16, bevel, wagon ? 3 : 1, bevelSeg), GLASS))
      if (rear.length >= 3) {
        rearGlassPts = rear
        rearGlassDepth = depth
      }
      if (front.length >= 3) {
        frontGlassPts = front
        frontGlassDepth = depth
      }
      if (front.length >= 3) glassParts.push(colorize(extrude(front, depth, L, luxury || oneBox || compactCar ? 0.1 : wagon ? 0.16 : hiPoly ? 0.2 : 0.16, bevel, wagon ? 3 : 1, bevelSeg), GLASS))
      // Bピラー（前と後ろのガラスの境目）
      const ys = part.pts.map(([, y]) => y)
      const pillar = wagon
        ? new THREE.CapsuleGeometry(0.05, Math.max(...ys) - Math.min(...ys) - 0.14, 4, 10)
        : new THREE.BoxGeometry(0.1, Math.max(...ys) - Math.min(...ys) - 0.04, depth + 0.02)
      if (wagon) pillar.scale(1, 1, (depth + 0.02) / 0.1)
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
      for (const pc of pieces) parts.push(colorize(extrude(pc, W * part.width - 0.08, L, taper, bevel, wagon ? 3 : 1, bevelSeg), part.color))
      continue
    }
    // ガラス（バス・トラックなど、前後に分けない車種）
    glassParts.push(colorize(extrude(part.pts, W * part.width - 0.08, L, taper, bevel, 1, bevelSeg), part.color))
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
        const seat = wagon ? new THREE.SphereGeometry(0.5, 14, 10) : new THREE.BoxGeometry(0.5, 0.55, seatW)
        if (wagon) seat.scale(0.5, 0.55, seatW)
        seat.translate(x, beltY + 0.1, side * W * 0.2)
        parts.push(colorize(seat, INTERIOR))
      }
    }
  }
  const ARCH = new THREE.Color(0.012, 0.012, 0.014)
  for (const wx of p.wheels) {
    // タイヤハウスの天井と奥の壁（ホイールの後ろは暗く沈める）。半径は切り抜いたアーチと同じ
    const archR = p.wheelR * ARCH_SCALE(name)
    parts.push(colorize(archTub(wx - L / 2, p.wheelR + WHEEL_LIFT, archR, W / 2 - 0.16, wagon ? 28 : hiPoly ? 18 : 20), ARCH))
    for (const side of [-1, 1]) {
      const wall = new THREE.CircleGeometry(archR, wagon ? 36 : hiPoly ? 24 : 28)
      if (side < 0) wall.rotateY(Math.PI)
      wall.translate(wx - L / 2, p.wheelR + WHEEL_LIFT, side * (W / 2 - 0.31))
      parts.push(colorize(wall, ARCH))
    }
  }
  // ドアミラーの位置（ウィンカーの小さいランプを付けるため。フェンダーミラー車種とバス・トラックは付けない）
  let doorMirror: { x: number; y: number; z: number } | null = null
  if (name !== 'bus' && name !== 'truck') {
    // ドアミラー（開いた状態）。窓の前の下の角の、ボディの横の面から外へ張り出す。
    // 鏡の箱は横（車の外側）に長く、前後に薄い。後ろ向きの面に暗い鏡を貼る
    const sideZ = W / 2 - 0.04 + bevel // ボディの横の面
    const mx = glassMaxX - L / 2 - (keiTruck || keiVan ? 0.14 : 0.3)
    const my = beltY + (keiTruck || keiVan ? 0.3 : 0.11)
    for (const side of [-1, 1]) {
      if (classic) {
        // フェンダーミラー: 前フェンダーの上から伸びるステー＋メッキの鏡
        const stalk = new THREE.BoxGeometry(0.035, 0.2, 0.035)
        stalk.rotateZ(-0.15)
        stalk.translate(4.08 - L / 2, 0.98, side * (W / 2 - 0.1))
        parts.push(colorize(stalk, DARK))
        const mirror = new THREE.BoxGeometry(0.08, 0.11, 0.19)
        mirror.translate(4.05 - L / 2, 1.1, side * (W / 2 - 0.02))
        parts.push(colorize(mirror, CHROME))
        const glass = new THREE.BoxGeometry(0.01, 0.09, 0.16)
        glass.translate(4.05 - L / 2 - 0.045, 1.1, side * (W / 2 - 0.02))
        parts.push(colorize(glass, GLASS))
        continue
      }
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
      doorMirror = { x: mx, y: my, z: sideZ + 0.16 }
      const stalk = new THREE.BoxGeometry(0.1, 0.05, 0.14)
      stalk.translate(mx + 0.02, my - 0.035, side * (sideZ + 0.01))
      parts.push(colorize(stalk, DARK))
      const out = side * (sideZ + 0.05 + 0.11) // 鏡の箱の真ん中
      if (hiPoly) {
        // 丸みのあるドアミラー（球を潰した形、分割多め）
        const mirror = new THREE.SphereGeometry(luxury || oneBox ? 0.14 : 0.12, 18, 12)
        mirror.scale(0.62, luxury || oneBox ? 0.78 : 0.66, 1.05)
        mirror.translate(mx, my, out)
        parts.push(colorize(mirror, basic ? DARK : BODY))
        const glass = new THREE.SphereGeometry(0.1, 16, 12)
        glass.scale(0.3, 0.58, 0.92)
        glass.translate(mx - 0.055, my, out)
        parts.push(colorize(glass, GLASS))
      } else if (round) {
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
        parts.push(colorize(mirror, keiTruck || keiVan || offroad ? DARK : BODY))
        const glass = new THREE.BoxGeometry(0.01, 0.12, 0.19)
        glass.translate(mx - 0.051, my, out)
        parts.push(colorize(glass, GLASS))
      }
    }
    // ボディ側面のキャラクターラインとドアハンドル
    for (const side of [-1, 1]) {
      if (wagon) {
        // スライドドアのレール（後ろ寄りの横線）とサイドスカート（丸い形に。位置・大きさは従来どおり）
        const rail = new THREE.CapsuleGeometry(0.015, 0.82, 4, 10)
        rail.rotateZ(Math.PI / 2)
        rail.scale(1, 1, 0.55)
        rail.translate(0.55 - L / 2, 0.68, side * (sideZ + 0.004))
        parts.push(colorize(rail, DARK))
        const skirt = new THREE.SphereGeometry(0.5, 20, 12)
        skirt.scale(1.55, 0.13, 0.03)
        skirt.translate(1.75 - L / 2, 0.2, side * (W / 2 - 0.04))
        parts.push(colorize(skirt, BODY))
        // Cピラー（後ろの小窓との境目、丸みのある柱に）
        const cpillar = new THREE.CapsuleGeometry(0.045, 0.53, 4, 10)
        cpillar.scale(1, 1, 0.34)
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
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のモール・ラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 窓枠のメッキモール（下辺はベルトライン沿い、後ろはCピラー小窓を回って跳ね上がる）
        const gz = side * (W / 2 - 0.08)
        tube([P(3.55, 0.985), P(2.9, 1.0), P(2.2, 1.01), P(1.5, 1.015), P(1.12, 1.04, gz), P(0.98, 1.12, gz)], 0.015, CHROME)
        tube([P(3.46, 1.03, gz), P(3.12, 1.2, gz), P(2.74, 1.32, gz), P(2.3, 1.375, gz), P(1.9, 1.385, gz), P(1.5, 1.375, gz), P(1.16, 1.33, gz), P(1.0, 1.24, gz), P(0.98, 1.14, gz)], 0.013, CHROME)
        // 滑らかなキャラクターライン（前フェンダーから後ろへ流れる曲線）
        tube([P(4.2, 0.82), P(3.6, 0.86), P(2.85, 0.885), P(2.05, 0.9), P(1.3, 0.92), P(0.66, 0.95)], 0.012, DARK)
        // 下側の流れるライン
        tube([P(3.35, 0.45), P(2.65, 0.41), P(1.95, 0.41), P(1.42, 0.47)], 0.011, DARK)
        // ドアの合わせ目（曲線で。前ドア・後ドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[3.4, 0.46], [3.42, 0.72], [3.46, 0.96]])
        seamCurve([[bPillarX + 0.03, 0.46], [bPillarX + 0.03, 0.72], [bPillarX + 0.03, 0.98]])
        seamCurve([[bPillarX - 0.03, 0.46], [bPillarX - 0.03, 0.72], [bPillarX - 0.03, 0.98]])
        seamCurve([[1.46, 0.52], [1.44, 0.75], [1.42, 0.98]])
        seamCurve([[1.46, 0.46], [2.45, 0.43], [3.4, 0.46]])
        // 丸いドアハンドル（カプセル）
        for (const hx of [bPillarX + 0.24, bPillarX - 0.24]) {
          const handle = new THREE.CapsuleGeometry(0.021, 0.15, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.9, side * (sideZ + 0.012))
          parts.push(colorize(handle, CHROME))
        }
        // サイドスカート（丸みのある細長い球を潰した形。前後輪の間だけ）
        const skirt = new THREE.SphereGeometry(0.5, 16, 10)
        skirt.scale(2.05, 0.16, 0.07)
        skirt.translate(2.45 - L / 2, 0.24, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, DARK))
        // Cピラー小窓（6ライトウィンドウ）の境目（傾けて丸みのある柱に）
        const cpillar = new THREE.CapsuleGeometry(0.04, 0.3, 3, 8)
        cpillar.rotateZ(0.55)
        cpillar.scale(1, 1, 0.45)
        cpillar.translate(1.04 - L / 2, 1.15, side * (W / 2 - 0.1))
        parts.push(colorize(cpillar, DARK))
      }
      if (sport) {
        // 側面は上で作った（汎用のキャラクターライン・ハンドルは付けない）
      } else if (keiTruck) {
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
      } else if (matsu) {
        const z = side * (sideZ + 0.004)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のモール・ラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 窓枠のメッキモール（下辺はベルトライン沿い、後ろで跳ね上がってルーフへ）
        const gz = side * (W / 2 - 0.08)
        tube([P(3.5, 0.99), P(2.9, 1.005), P(2.2, 1.02), P(1.5, 1.025), P(1.05, 1.07, gz), P(0.82, 1.19, gz), P(0.78, 1.31, gz)], 0.016, CHROME)
        tube([P(3.42, 1.04, gz), P(3.05, 1.22, gz), P(2.66, 1.345, gz), P(2.25, 1.41, gz), P(1.85, 1.425, gz), P(1.45, 1.415, gz), P(1.12, 1.37, gz), P(0.9, 1.29, gz), P(0.79, 1.3, gz)], 0.014, CHROME)
        // 滑らかなキャラクターライン（前フェンダーから後ろへ流れる曲線）
        tube([P(4.15, 0.8), P(3.55, 0.85), P(2.8, 0.88), P(2.0, 0.9), P(1.25, 0.92), P(0.62, 0.95)], 0.012, DARK)
        // 下側の流れるライン
        tube([P(3.3, 0.44), P(2.6, 0.4), P(1.9, 0.4), P(1.35, 0.46)], 0.011, DARK)
        // ドアの合わせ目（曲線で）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[3.38, 0.46], [3.4, 0.72], [3.44, 0.96]])
        seamCurve([[bPillarX + 0.03, 0.46], [bPillarX + 0.03, 0.72], [bPillarX + 0.03, 0.98]])
        seamCurve([[bPillarX - 0.03, 0.46], [bPillarX - 0.03, 0.72], [bPillarX - 0.03, 0.98]])
        seamCurve([[1.38, 0.52], [1.36, 0.75], [1.34, 0.98]])
        seamCurve([[1.38, 0.46], [2.4, 0.43], [3.38, 0.46]])
        // 丸いドアハンドル（カプセル）
        for (const hx of [bPillarX + 0.24, bPillarX - 0.24]) {
          const handle = new THREE.CapsuleGeometry(0.021, 0.15, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.9, side * (sideZ + 0.012))
          parts.push(colorize(handle, CHROME))
        }
        // サイドスカート（丸みのある細長い球を潰した形）
        const skirt = new THREE.SphereGeometry(0.5, 16, 10)
        skirt.scale(2.1, 0.16, 0.07)
        skirt.translate(2.35 - L / 2, 0.24, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, DARK))
      } else if (special) {
        const z = side * (sideZ + 0.004)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 後ろ上がりのキャラクターライン（前フェンダーからテールへ流れる曲線）
        tube([P(3.02, 0.7), P(2.6, 0.74), P(2.1, 0.79), P(1.6, 0.84), P(1.1, 0.89), P(0.62, 0.93)], 0.012, DARK)
        // 下側の流れるライン
        tube([P(2.45, 0.44), P(1.95, 0.41), P(1.45, 0.41), P(1.02, 0.46)], 0.011, DARK)
        // 窓枠の下辺（ベルトライン沿いの曲線）
        const gz = side * (W / 2 - 0.08)
        tube([P(2.66, 0.985), P(2.1, 1.005), P(1.5, 1.01), P(0.95, 1.0, gz), P(0.62, 0.99, gz)], 0.013, DARK)
        // ドアの合わせ目（曲線で。前ドア・後ドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[2.48, 0.44], [2.52, 0.7], [2.58, 0.96]])
        seamCurve([[bPillarX + 0.03, 0.44], [bPillarX + 0.03, 0.7], [bPillarX + 0.03, 0.98]])
        seamCurve([[bPillarX - 0.03, 0.44], [bPillarX - 0.03, 0.7], [bPillarX - 0.03, 0.98]])
        seamCurve([[0.98, 0.5], [0.96, 0.74], [0.94, 0.97]])
        seamCurve([[0.98, 0.44], [1.7, 0.42], [2.48, 0.44]])
        // 丸いドアハンドル（カプセル）
        for (const hx of [bPillarX + 0.2, bPillarX - 0.2]) {
          const handle = new THREE.CapsuleGeometry(0.02, 0.13, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.9, side * (sideZ + 0.012))
          parts.push(colorize(handle, CHROME))
        }
        // サイドスカート（丸みのある細長い球を潰した形、ボディ色）
        const skirt = new THREE.SphereGeometry(0.5, 16, 10)
        skirt.scale(1.55, 0.15, 0.07)
        skirt.translate(1.7 - L / 2, 0.24, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, BODY))
        // Cピラー（後ろの小窓との境目、傾けて丸みのある柱に）
        const cpillar = new THREE.CapsuleGeometry(0.045, 0.42, 3, 8)
        cpillar.rotateZ(-0.38)
        cpillar.scale(1, 1, 0.45)
        cpillar.translate(0.72 - L / 2, 1.22, side * (W / 2 - 0.09))
        parts.push(colorize(cpillar, DARK))
        // サイドの丸い橙ウインカー
        const ind = new THREE.SphereGeometry(0.03, 12, 8)
        ind.scale(1.4, 0.8, 0.5)
        ind.translate(2.56 - L / 2, 0.84, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      } else if (basic) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 緩やかなキャラクターライン（前フェンダーからテールへ流れる曲線）
        tube([P(2.98, 0.68), P(2.55, 0.71), P(2.05, 0.75), P(1.55, 0.79), P(1.05, 0.84), P(0.58, 0.88)], 0.011, DARK)
        // 下側の流れるライン
        tube([P(2.4, 0.43), P(1.9, 0.4), P(1.4, 0.4), P(0.98, 0.45)], 0.01, DARK)
        // 窓枠の下辺（ベルトライン沿いの曲線）
        const gz = side * (W / 2 - 0.08)
        tube([P(2.7, 0.975), P(2.1, 0.995), P(1.5, 1.0), P(0.95, 0.99, gz), P(0.55, 0.975, gz)], 0.012, DARK)
        // ドアの合わせ目（曲線で。前ドア・後ドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[2.5, 0.44], [2.54, 0.68], [2.6, 0.94]])
        seamCurve([[bPillarX + 0.03, 0.44], [bPillarX + 0.03, 0.68], [bPillarX + 0.03, 0.96]])
        seamCurve([[bPillarX - 0.03, 0.44], [bPillarX - 0.03, 0.68], [bPillarX - 0.03, 0.96]])
        seamCurve([[0.9, 0.5], [0.88, 0.72], [0.86, 0.95]])
        seamCurve([[0.9, 0.44], [1.7, 0.42], [2.5, 0.44]])
        // 丸いドアハンドル（カプセル、黒）
        for (const hx of [bPillarX + 0.2, bPillarX - 0.2]) {
          const handle = new THREE.CapsuleGeometry(0.02, 0.12, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.88, side * (sideZ + 0.012))
          parts.push(colorize(handle, DARK))
        }
        // Cピラー（後ろの窓との境目、傾けて丸みのある柱に）
        const cpillar = new THREE.CapsuleGeometry(0.045, 0.4, 3, 8)
        cpillar.rotateZ(-0.22)
        cpillar.scale(1, 1, 0.45)
        cpillar.translate(0.6 - L / 2, 1.2, side * (W / 2 - 0.09))
        parts.push(colorize(cpillar, DARK))
        // サイドの丸い橙ウインカー
        const ind = new THREE.SphereGeometry(0.028, 12, 8)
        ind.scale(1.4, 0.8, 0.5)
        ind.translate(2.58 - L / 2, 0.8, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      } else if (compact) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 黒いピラーで浮いたように見えるルーフ（フローティングルーフ風）:
        // 窓枠の上下辺を黒い曲線でなぞり、B/Cピラーも太い黒い柱にする
        const gz = side * (W / 2 - 0.08)
        tube([P(2.98, 1.0), P(2.4, 1.025), P(1.8, 1.035), P(1.2, 1.03), P(0.72, 1.015, gz), P(0.48, 1.0, gz)], 0.016, DARK)
        tube([P(2.88, 1.06, gz), P(2.6, 1.24, gz), P(2.28, 1.36, gz), P(1.9, 1.42, gz), P(1.45, 1.435, gz), P(1.05, 1.42, gz), P(0.74, 1.36, gz), P(0.54, 1.24, gz)], 0.015, DARK)
        const bpillar = new THREE.CapsuleGeometry(0.05, 0.34, 3, 8)
        bpillar.scale(1, 1, 0.45)
        bpillar.translate(bPillarX - L / 2, 1.21, side * (W / 2 - 0.09))
        parts.push(colorize(bpillar, DARK))
        const cpillar = new THREE.CapsuleGeometry(0.075, 0.34, 3, 8)
        cpillar.rotateZ(-0.42)
        cpillar.scale(1, 1, 0.45)
        cpillar.translate(0.66 - L / 2, 1.2, side * (W / 2 - 0.09))
        parts.push(colorize(cpillar, DARK))
        // 後ろ上がりのキャラクターラインと下側の流れるライン
        tube([P(3.42, 0.76), P(2.95, 0.8), P(2.4, 0.84), P(1.85, 0.88), P(1.3, 0.92), P(0.78, 0.96)], 0.012, DARK)
        tube([P(2.72, 0.46), P(2.2, 0.42), P(1.65, 0.42), P(1.18, 0.48)], 0.011, DARK)
        // ドアの合わせ目（曲線で。前ドア・後ドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[2.78, 0.46], [2.82, 0.72], [2.88, 0.98]])
        seamCurve([[bPillarX + 0.03, 0.46], [bPillarX + 0.03, 0.72], [bPillarX + 0.03, 1.0]])
        seamCurve([[bPillarX - 0.03, 0.46], [bPillarX - 0.03, 0.72], [bPillarX - 0.03, 1.0]])
        seamCurve([[1.08, 0.52], [1.06, 0.76], [1.04, 0.99]])
        seamCurve([[1.08, 0.46], [1.95, 0.43], [2.78, 0.46]])
        // 丸いドアハンドル（カプセル、ボディ色。後ろはCピラーに隠れた位置にも小さく）
        for (const hx of [bPillarX + 0.22, bPillarX - 0.22]) {
          const handle = new THREE.CapsuleGeometry(0.02, 0.13, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.92, side * (sideZ + 0.012))
          parts.push(colorize(handle, BODY))
        }
        // 黒いサイドスカート（丸みのある細長い形。前後輪の間だけ）
        const skirt = new THREE.SphereGeometry(0.5, 16, 10)
        skirt.scale(1.95, 0.15, 0.07)
        skirt.translate(1.845 - L / 2, 0.23, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, DARK))
      } else if (eco) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        // 曲線のラインはチューブで滑らかに描く
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 16, rad = 5) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          const g = new THREE.TubeGeometry(curve, seg, r, rad, false)
          parts.push(colorize(g, c))
        }
        // 三角形の窓ライン（下辺はベルトライン沿い、上辺は三角シルエット沿い）
        const gz = side * (W / 2 - 0.08)
        tube([P(3.38, 0.97), P(2.8, 1.0), P(2.1, 1.02), P(1.4, 1.015), P(0.85, 1.0, gz), P(0.5, 0.99, gz)], 0.013, DARK)
        tube([P(3.3, 1.04, gz), P(3.02, 1.19, gz), P(2.68, 1.33, gz), P(2.3, 1.41, gz), P(1.85, 1.44, gz), P(1.4, 1.43, gz), P(1.0, 1.39, gz), P(0.68, 1.3, gz), P(0.5, 1.16, gz)], 0.013, DARK)
        // Bピラーと太いCピラー（丸みのある柱に）
        const bpillar = new THREE.CapsuleGeometry(0.045, 0.36, 3, 8)
        bpillar.scale(1, 1, 0.45)
        bpillar.translate(bPillarX - L / 2, 1.2, side * (W / 2 - 0.09))
        parts.push(colorize(bpillar, DARK))
        const cpillar = new THREE.CapsuleGeometry(0.07, 0.3, 3, 8)
        cpillar.rotateZ(-0.5)
        cpillar.scale(1, 1, 0.45)
        cpillar.translate(0.72 - L / 2, 1.18, side * (W / 2 - 0.09))
        parts.push(colorize(cpillar, BODY))
        // 前の三角窓（Aピラー下の小さな黒い三角）
        const tri = new THREE.CapsuleGeometry(0.05, 0.16, 3, 8)
        tri.rotateZ(0.7)
        tri.scale(1, 1, 0.4)
        tri.translate(3.22 - L / 2, 1.06, side * (W / 2 - 0.1))
        parts.push(colorize(tri, DARK))
        // キャラクターライン（前から後ろへ緩やかに上がる）と下側の流れるライン
        tube([P(3.85, 0.8), P(3.2, 0.85), P(2.5, 0.89), P(1.8, 0.92), P(1.15, 0.94), P(0.6, 0.95)], 0.011, DARK)
        tube([P(3.05, 0.46), P(2.5, 0.42), P(1.9, 0.42), P(1.45, 0.47)], 0.01, DARK)
        // ドアの合わせ目（曲線で。前ドア・後ドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[3.12, 0.46], [3.16, 0.72], [3.2, 0.96]])
        seamCurve([[bPillarX + 0.03, 0.46], [bPillarX + 0.03, 0.72], [bPillarX + 0.03, 0.99]])
        seamCurve([[bPillarX - 0.03, 0.46], [bPillarX - 0.03, 0.72], [bPillarX - 0.03, 0.99]])
        seamCurve([[1.36, 0.52], [1.34, 0.76], [1.32, 0.98]])
        seamCurve([[1.36, 0.46], [2.25, 0.43], [3.12, 0.46]])
        // 丸いドアハンドル（カプセル、ボディ色）
        for (const hx of [bPillarX + 0.22, bPillarX - 0.22]) {
          const handle = new THREE.CapsuleGeometry(0.02, 0.13, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.92, side * (sideZ + 0.012))
          parts.push(colorize(handle, BODY))
        }
        // サイドの丸い橙ウインカー
        const ind = new THREE.SphereGeometry(0.026, 12, 8)
        ind.scale(1.4, 0.8, 0.5)
        ind.translate(3.3 - L / 2, 0.82, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      } else if (compactCar) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 14, rad = 4) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          parts.push(colorize(new THREE.TubeGeometry(curve, seg, r, rad, false), c))
        }
        // 窓枠の下辺（ベルトライン沿い）と上辺（ルーフ沿い）
        const gz = side * (W / 2 - 0.07)
        tube([P(2.86, 1.035), P(2.3, 1.05), P(1.7, 1.055), P(1.1, 1.055), P(0.6, 1.05, gz), P(0.34, 1.04, gz)], 0.013, DARK)
        tube([P(2.72, 1.16, gz), P(2.45, 1.42, gz), P(2.1, 1.6, gz), P(1.6, 1.685, gz), P(1.05, 1.695, gz), P(0.6, 1.67, gz), P(0.38, 1.58, gz)], 0.012, DARK)
        // スライドドアのレール（後ろ寄りの横線）とキャラクターライン
        tube([P(1.08, 0.94), P(0.75, 0.945), P(0.42, 0.95)], 0.01, DARK)
        tube([P(3.3, 0.78), P(2.8, 0.82), P(2.2, 0.85), P(1.55, 0.87), P(0.95, 0.89), P(0.45, 0.91)], 0.011, DARK)
        tube([P(2.72, 0.46), P(2.15, 0.42), P(1.55, 0.42), P(1.08, 0.47)], 0.01, DARK)
        // ドアの合わせ目（前ドア＋スライドドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[2.68, 0.5], [2.72, 0.78], [2.78, 1.02]])
        seamCurve([[bPillarX + 0.04, 0.46], [bPillarX + 0.04, 0.78], [bPillarX + 0.04, 1.03]])
        seamCurve([[bPillarX - 0.04, 0.46], [bPillarX - 0.04, 0.78], [bPillarX - 0.04, 1.03]])
        seamCurve([[0.98, 0.56], [0.96, 0.82], [0.95, 1.03]])
        seamCurve([[0.98, 0.46], [1.85, 0.43], [2.68, 0.5]])
        // 丸いドアハンドル（前ドア・スライドドア、ボディ色）
        for (const hx of [bPillarX + 0.22, bPillarX - 0.22]) {
          const handle = new THREE.CapsuleGeometry(0.02, 0.13, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 0.94, side * (sideZ + 0.012))
          parts.push(colorize(handle, BODY))
        }
        // サイドスカート（丸みのある細長い形。前後輪の間だけ）
        const skirt = new THREE.SphereGeometry(0.5, 16, 10)
        skirt.scale(1.95, 0.15, 0.07)
        skirt.translate(1.89 - L / 2, 0.24, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, BODY))
        // C/Dピラー（大きな窓の境目、丸みのある柱に）
        for (const [px, tilt] of [[0.95, 0.02], [0.36, -0.12]] as [number, number][]) {
          const pillar = new THREE.CapsuleGeometry(0.042, 0.5, 3, 8)
          pillar.rotateZ(tilt)
          pillar.scale(1, 1, 0.45)
          pillar.translate(px - L / 2, 1.36, side * (W / 2 - 0.08))
          parts.push(colorize(pillar, DARK))
        }
        // サイドの丸い橙ウインカー
        const ind = new THREE.SphereGeometry(0.026, 12, 8)
        ind.scale(1.4, 0.8, 0.5)
        ind.translate(2.86 - L / 2, 0.88, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      } else if (oneBox) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 14, rad = 4) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          parts.push(colorize(new THREE.TubeGeometry(curve, seg, r, rad, false), c))
        }
        // 窓枠の下辺モールと、後部スモーク窓の境目
        const gz = side * (W / 2 - 0.06)
        tube([P(3.98, 1.265), P(3.3, 1.28), P(2.5, 1.29), P(1.6, 1.29), P(0.8, 1.285, gz), P(0.42, 1.27, gz)], 0.013, DARK)
        // スライドドアのレール（後ろ寄りの横線）とサイドモール
        tube([P(1.72, 1.13), P(1.2, 1.135), P(0.66, 1.14), P(0.36, 1.145)], 0.011, DARK)
        tube([P(4.3, 0.86), P(3.6, 0.885), P(2.8, 0.895), P(1.9, 0.9), P(1.0, 0.905), P(0.42, 0.91)], 0.012, DARK)
        tube([P(3.3, 0.46), P(2.6, 0.435), P(1.9, 0.435), P(1.5, 0.48)], 0.011, DARK)
        // ドアの合わせ目（前ドア＋スライドドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[3.34, 0.56], [3.38, 0.9], [3.44, 1.24]])
        seamCurve([[bPillarX + 0.04, 0.5], [bPillarX + 0.04, 0.9], [bPillarX + 0.04, 1.26]])
        seamCurve([[bPillarX - 0.04, 0.5], [bPillarX - 0.04, 0.9], [bPillarX - 0.04, 1.26]])
        seamCurve([[1.62, 0.58], [1.6, 0.92], [1.58, 1.26]])
        seamCurve([[1.62, 0.5], [2.5, 0.47], [3.34, 0.56]])
        // 丸いドアハンドル（前ドア・スライドドア）
        for (const hx of [bPillarX + 0.25, bPillarX - 0.25]) {
          const handle = new THREE.CapsuleGeometry(0.022, 0.16, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 1.14, side * (sideZ + 0.012))
          parts.push(colorize(handle, CHROME))
        }
        // 窓の柱（B/C/Dピラー、丸みのある柱に）
        for (const [px, tilt] of [[1.58, 0.03], [0.44, -0.14]] as [number, number][]) {
          const pillar = new THREE.CapsuleGeometry(0.045, 0.66, 3, 8)
          pillar.rotateZ(tilt)
          pillar.scale(1, 1, 0.45)
          pillar.translate(px - L / 2, 1.67, side * (W / 2 - 0.08))
          parts.push(colorize(pillar, DARK))
        }
        // サイドの丸い橙ウインカー
        const ind = new THREE.SphereGeometry(0.028, 12, 8)
        ind.scale(1.4, 0.8, 0.5)
        ind.translate(3.62 - L / 2, 0.98, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      } else if (luxury) {
        const z = side * (sideZ + 0.004)
        const P = (x: number, y: number, zz = z) => new THREE.Vector3(x - L / 2, y, zz)
        const tube = (pts: THREE.Vector3[], r: number, c: THREE.Color, seg = 14, rad = 4) => {
          const curve = new THREE.CatmullRomCurve3(pts)
          parts.push(colorize(new THREE.TubeGeometry(curve, seg, r, rad, false), c))
        }
        // 窓枠のメッキモール（下辺はベルトライン沿い、上辺はルーフ沿い。後ろはDピラーへ回る）
        const gz = side * (W / 2 - 0.07)
        tube([P(3.86, 1.225), P(3.2, 1.24), P(2.4, 1.25), P(1.6, 1.25), P(0.9, 1.245, gz), P(0.45, 1.23, gz)], 0.016, CHROME)
        tube([P(3.3, 1.74, gz), P(3.05, 1.86, gz), P(2.6, 1.9, gz), P(1.8, 1.91, gz), P(1.0, 1.9, gz), P(0.55, 1.87, gz), P(0.38, 1.78, gz)], 0.014, CHROME)
        // スライドドアのレール（後ろ寄りの横線）と、滑らかなキャラクターライン
        tube([P(1.55, 1.08), P(1.1, 1.085), P(0.62, 1.09), P(0.34, 1.1)], 0.011, DARK)
        tube([P(4.35, 0.98), P(3.7, 1.02), P(2.9, 1.05), P(2.0, 1.06), P(1.1, 1.07), P(0.45, 1.08)], 0.012, DARK)
        tube([P(3.35, 0.5), P(2.6, 0.46), P(1.85, 0.46), P(1.35, 0.52)], 0.011, DARK)
        // ドアの合わせ目（曲線で。前ドア＋スライドドア。下の端はタイヤハウスを避ける）
        const seamCurve = (pts: [number, number][]) => tube(pts.map(([x, y]) => P(x, y)), 0.007, DARK, 10, 4)
        seamCurve([[3.42, 0.52], [3.46, 0.85], [3.52, 1.2]])
        seamCurve([[bPillarX + 0.04, 0.5], [bPillarX + 0.04, 0.85], [bPillarX + 0.04, 1.22]])
        seamCurve([[bPillarX - 0.04, 0.5], [bPillarX - 0.04, 0.85], [bPillarX - 0.04, 1.22]])
        seamCurve([[1.38, 0.58], [1.36, 0.88], [1.34, 1.22]])
        seamCurve([[1.38, 0.5], [2.4, 0.47], [3.42, 0.52]])
        // メッキの丸いドアハンドル（前ドア・スライドドア）
        for (const hx of [bPillarX + 0.26, bPillarX - 0.26]) {
          const handle = new THREE.CapsuleGeometry(0.023, 0.17, 3, 8)
          handle.rotateZ(Math.PI / 2)
          handle.translate(hx - L / 2, 1.12, side * (sideZ + 0.012))
          parts.push(colorize(handle, CHROME))
        }
        // サイドスカート（丸みのある細長い形＋メッキモール。前後輪の間だけ）
        const skirt = new THREE.SphereGeometry(0.5, 12, 8)
        skirt.scale(2.15, 0.17, 0.07)
        skirt.translate(2.35 - L / 2, 0.26, side * (W / 2 - 0.05))
        parts.push(colorize(skirt, BODY))
        tube([P(3.3, 0.33), P(2.35, 0.315), P(1.42, 0.33)], 0.012, CHROME)
        // C/Dピラー（大きな窓の境目、丸みのある柱に）
        for (const [px, tilt] of [[1.32, 0.06], [0.42, -0.18]] as [number, number][]) {
          const pillar = new THREE.CapsuleGeometry(0.045, 0.52, 3, 8)
          pillar.rotateZ(tilt)
          pillar.scale(1, 1, 0.45)
          pillar.translate(px - L / 2, 1.56, side * (W / 2 - 0.09))
          parts.push(colorize(pillar, DARK))
        }
      } else if (classic) {
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        // まっすぐなキャラクターラインと下部のモール
        const crease = new THREE.BoxGeometry(2.6, 0.02, 0.014)
        crease.translate(2.25 - L / 2, 0.74, side * (sideZ + 0.004))
        parts.push(colorize(crease, DARK))
        const molding = new THREE.BoxGeometry(2.6, 0.045, 0.016)
        molding.translate(2.25 - L / 2, 0.48, side * (sideZ + 0.004))
        parts.push(colorize(molding, CHROME))
        // ドアの合わせ目（前ドア・後ドア。下の端はタイヤハウスを避ける）
        seam([[3.28, 0.42], [3.3, 0.94]])
        seam([[bPillarX + 0.04, 0.42], [bPillarX + 0.04, 0.94]])
        seam([[bPillarX - 0.04, 0.42], [bPillarX - 0.04, 0.94]])
        seam([[1.3, 0.55], [1.3, 0.94]])
        seam([[1.3, 0.42], [3.28, 0.42]])
        // メッキドアハンドル
        for (const hx of [bPillarX + 0.24, bPillarX - 0.24]) {
          const handle = new THREE.BoxGeometry(0.2, 0.04, 0.02)
          handle.translate(hx - L / 2, 0.86, side * (sideZ + 0.006))
          parts.push(colorize(handle, CHROME))
        }
        // 太めのBピラー（横の面）
        const bpillar = new THREE.BoxGeometry(0.13, 0.5, 0.03)
        bpillar.translate(bPillarX - L / 2, 1.22, side * (W / 2 - 0.1))
        parts.push(colorize(bpillar, DARK))
      } else if (offroad) {
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        // まっすぐなキャラクターライン
        const crease = new THREE.BoxGeometry(2.5, 0.022, 0.014)
        crease.translate(1.72 - L / 2, 0.86, side * (sideZ + 0.004))
        parts.push(colorize(crease, DARK))
        // ドアの合わせ目（2ドア。下の端はタイヤハウスを避ける）
        seam([[2.28, 0.62], [2.3, 1.07]])
        seam([[1.18, 0.5], [1.18, 1.07]])
        seam([[1.18, 0.5], [2.28, 0.5]])
        // ドアハンドルとサイドの橙ウインカー
        const handle = new THREE.BoxGeometry(0.17, 0.04, 0.02)
        handle.translate(1.36 - L / 2, 0.98, side * (sideZ + 0.006))
        parts.push(colorize(handle, DARK))
        const ind = new THREE.CylinderGeometry(0.028, 0.028, 0.02, 14)
        ind.rotateX(Math.PI / 2)
        ind.translate(2.42 - L / 2, 0.86, side * (sideZ + 0.004))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
        // 太いB/Cピラー（四角い窓の境目）
        const bpillar = new THREE.BoxGeometry(0.11, 0.56, 0.03)
        bpillar.translate(bPillarX - L / 2, 1.37, side * (W / 2 - 0.08))
        parts.push(colorize(bpillar, DARK))
        const cpillar = new THREE.BoxGeometry(0.14, 0.56, 0.03)
        cpillar.translate(0.24 - L / 2, 1.37, side * (W / 2 - 0.08))
        parts.push(colorize(cpillar, DARK))
        // 張り出したフェンダーアーチ（黒い樹脂の縁取り。ホイールの外側は覆わない）
        for (const wx of p.wheels) {
          const flare = new THREE.TorusGeometry(p.wheelR * 1.24 + 0.015, 0.04, 8, 22, Math.PI)
          flare.translate(wx - L / 2, p.wheelR + WHEEL_LIFT, side * (W / 2 - 0.05))
          parts.push(colorize(flare, DARK))
          // 泥よけ（前後輪の後ろ）
          const flap = new THREE.BoxGeometry(0.03, 0.3, 0.26)
          flap.translate(wx - p.wheelR - 0.1 - L / 2, 0.26, side * (W / 2 - 0.17))
          parts.push(colorize(flap, DARK))
        }
      } else if (keiVan) {
        const z = side * (sideZ + 0.002)
        const out = new THREE.Vector3(0, 0, side)
        const P = (x: number, y: number) => new THREE.Vector3(x - L / 2, y, z)
        const seam = (pts: [number, number][]) => {
          for (let i = 0; i + 1 < pts.length; i++) parts.push(colorize(seamBar(P(...pts[i]), P(...pts[i + 1]), 0.012, 0.006, out), DARK))
        }
        // スライドドアのレール（後ろ寄りの横線）とサイドモール
        const rail = new THREE.BoxGeometry(1.15, 0.03, 0.016)
        rail.translate(0.78 - L / 2, 1.02, side * (sideZ + 0.004))
        parts.push(colorize(rail, DARK))
        const molding = new THREE.BoxGeometry(2.15, 0.055, 0.016)
        molding.translate(1.72 - L / 2, 0.62, side * (sideZ + 0.004))
        parts.push(colorize(molding, DARK))
        // ドアの合わせ目（前ドア＋スライドドア。下の端はタイヤハウスを避ける）
        seam([[3.08, 0.68], [3.12, 1.1]])
        seam([[bPillarX + 0.04, 0.42], [bPillarX + 0.04, 1.1]])
        seam([[bPillarX - 0.04, 0.42], [bPillarX - 0.04, 1.1]])
        seam([[0.92, 0.68], [0.92, 1.1]])
        seam([[0.92, 0.42], [2.5, 0.42]])
        // 黒いドアハンドル（前ドア・スライドドア）
        for (const hx of [bPillarX + 0.2, bPillarX - 0.2]) {
          const handle = new THREE.BoxGeometry(0.17, 0.045, 0.02)
          handle.translate(hx - L / 2, 1.0, side * (sideZ + 0.006))
          parts.push(colorize(handle, DARK))
        }
        // 窓の柱（Bピラーと後ろの小窓との境目）
        const bpillar = new THREE.BoxGeometry(0.09, 0.68, 0.03)
        bpillar.translate(bPillarX - L / 2, 1.47, side * (W / 2 - 0.07))
        parts.push(colorize(bpillar, DARK))
        const cpillar = new THREE.BoxGeometry(0.08, 0.68, 0.03)
        cpillar.translate(0.92 - L / 2, 1.47, side * (W / 2 - 0.07))
        parts.push(colorize(cpillar, DARK))
      } else if (wagon) {
        // キャラクターラインとドアハンドル（丸い形に。位置・大きさは従来の汎用部品どおり）
        const crease = new THREE.CapsuleGeometry(0.013, L * 0.72 - 0.026, 4, 10)
        crease.rotateZ(Math.PI / 2)
        crease.scale(1, 1, 0.55)
        crease.translate(0, beltY - 0.22, side * (sideZ + 0.004))
        parts.push(colorize(crease, DARK))
        for (const hx of [glassMinX + 0.55, glassMaxX - 0.75]) {
          const handle = new THREE.CapsuleGeometry(0.018, 0.16, 4, 10)
          handle.rotateZ(Math.PI / 2)
          handle.scale(1, 1, 0.55)
          handle.translate(hx - L / 2, beltY - 0.1, side * (sideZ + 0.006))
          parts.push(colorize(handle, DARK))
        }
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
    if (compactCar) {
      // 横バーのメッキグリル（角を丸めた台形を押し出し、横バー＋中央エンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.46, 0.14)
      grilleShape.quadraticCurveTo(0, 0.165, 0.46, 0.14)
      grilleShape.quadraticCurveTo(0.54, 0.12, 0.53, 0.02)
      grilleShape.quadraticCurveTo(0.52, -0.1, 0.42, -0.16)
      grilleShape.quadraticCurveTo(0, -0.19, -0.42, -0.16)
      grilleShape.quadraticCurveTo(-0.52, -0.1, -0.53, 0.02)
      grilleShape.quadraticCurveTo(-0.54, 0.12, -0.46, 0.14)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.045, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.02, 0.8, 0)
      parts.push(colorize(grille, ARCH))
      for (const gy of [0.7, 0.8, 0.9]) {
        const bar = new THREE.CapsuleGeometry(0.022, 0.88, 4, 10)
        bar.rotateX(Math.PI / 2)
        bar.translate(L / 2 + 0.045, gy, 0)
        parts.push(colorize(bar, CHROME))
      }
      // 中央エンブレム（丸い輪＋内側の球）
      const emblem = new THREE.TorusGeometry(0.055, 0.015, 10, 26)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.065, 0.86, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.SphereGeometry(0.036, 14, 10)
      emblemIn.scale(0.45, 1, 1)
      emblemIn.translate(L / 2 + 0.062, 0.86, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部インテーク（丸みのある横長形状）とフォグ消灯時の黒丸
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.13, 0.16, 1.18)
      intake.translate(L / 2 - 0.04, 0.42, 0)
      parts.push(colorize(intake, ARCH))
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.095, 14, 10)
        fogHouse.scale(0.45, 0.85, 1.1)
        fogHouse.translate(L / 2 - 0.02, 0.42, side * (W / 2 - 0.22))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 26)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.015, 0.42, side * (W / 2 - 0.22))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト外側の丸い橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.04, 14, 10)
        ind.scale(0.5, 0.8, 1.05)
        ind.rotateY(side * 0.35)
        ind.translate(L / 2 - 0.02, 0.9, side * (W / 2 - 0.1))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // ワイパー（フロントガラスの下部）とリアワイパー、アンテナ
      for (const side of [-1, 1]) {
        const wiper = new THREE.CapsuleGeometry(0.011, 0.46, 3, 8)
        wiper.rotateZ(-0.4)
        wiper.translate(2.98 - L / 2, 1.1, side * 0.3)
        parts.push(colorize(wiper, DARK))
      }
      const rearWiper = new THREE.CapsuleGeometry(0.011, 0.42, 3, 6)
      rearWiper.rotateZ(0.5)
      rearWiper.translate(0.3 - L / 2, 1.28, -0.16)
      parts.push(colorize(rearWiper, DARK))
      const antenna = new THREE.CylinderGeometry(0.005, 0.009, 0.2, 8)
      antenna.rotateZ(0.32)
      antenna.translate(0.62 - L / 2, 1.8, 0.26)
      parts.push(colorize(antenna, DARK))
      // ルーフスポイラー（丸みのある翼。ハイマウントはライト側で付ける）
      const spoiler = new THREE.SphereGeometry(0.5, 18, 10)
      spoiler.scale(0.45, 0.07, 1.32)
      spoiler.rotateZ(0.05)
      spoiler.translate(0.32 - L / 2, 1.72, 0)
      parts.push(colorize(spoiler, BODY))
      // リアのメッキガーニッシュ（縦長テールランプをつなぐ横バー）と中央エンブレム
      const garnish = new THREE.CapsuleGeometry(0.028, 1.05, 4, 10)
      garnish.rotateX(Math.PI / 2)
      garnish.translate(-L / 2 + 0.005, 1.1, 0)
      parts.push(colorize(garnish, CHROME))
      const rearEmblem = new THREE.TorusGeometry(0.045, 0.013, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.015, 1.1, 0)
      parts.push(colorize(rearEmblem, CHROME))
      // リアのリフレクター（丸い形）
      for (const side of [-1, 1]) {
        const refl = new THREE.CapsuleGeometry(0.02, 0.1, 3, 8)
        refl.rotateX(Math.PI / 2)
        refl.translate(-L / 2 + 0.01, 0.4, side * (W / 2 - 0.2))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
    } else if (oneBox) {
      // 横バーのメッキグリル（角を丸めた台形を押し出し、横バー＋中央エンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.5, 0.13)
      grilleShape.quadraticCurveTo(0, 0.16, 0.5, 0.13)
      grilleShape.quadraticCurveTo(0.56, 0.11, 0.55, 0.0)
      grilleShape.quadraticCurveTo(0.53, -0.12, 0.44, -0.15)
      grilleShape.quadraticCurveTo(0, -0.17, -0.44, -0.15)
      grilleShape.quadraticCurveTo(-0.53, -0.12, -0.55, 0.0)
      grilleShape.quadraticCurveTo(-0.56, 0.11, -0.5, 0.13)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.05, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.02, 0.92, 0)
      parts.push(colorize(grille, ARCH))
      for (const gy of [0.82, 0.92, 1.02]) {
        const bar = new THREE.CapsuleGeometry(0.024, 0.92, 4, 10)
        bar.rotateX(Math.PI / 2)
        bar.translate(L / 2 + 0.045, gy, 0)
        parts.push(colorize(bar, CHROME))
      }
      // 中央エンブレム（丸い輪＋内側の楕円）
      const emblem = new THREE.TorusGeometry(0.07, 0.017, 10, 28)
      emblem.rotateY(Math.PI / 2)
      emblem.scale(1, 0.78, 1.15)
      emblem.translate(L / 2 + 0.07, 1.1, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.TorusGeometry(0.036, 0.011, 8, 20)
      emblemIn.rotateY(Math.PI / 2)
      emblemIn.scale(1, 1.25, 0.7)
      emblemIn.translate(L / 2 + 0.073, 1.1, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部インテーク（丸みのある横長形状）とフォグ消灯時の黒丸
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.14, 0.2, 1.35)
      intake.translate(L / 2 - 0.05, 0.52, 0)
      parts.push(colorize(intake, ARCH))
      for (const gy of [0.46, 0.54, 0.62]) {
        const bar = new THREE.CapsuleGeometry(0.013, 1.05, 3, 8)
        bar.rotateX(Math.PI / 2)
        bar.translate(L / 2 + 0.02, gy, 0)
        parts.push(colorize(bar, ARCH))
      }
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.09, 14, 10)
        fogHouse.scale(0.45, 0.8, 1.1)
        fogHouse.translate(L / 2 - 0.03, 0.42, side * (W / 2 - 0.2))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 28)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.42, side * (W / 2 - 0.2))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト下部の橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.05, 14, 10)
        ind.scale(0.4, 0.7, 1.6)
        ind.translate(L / 2 + 0.01, 0.8, side * (W / 2 - 0.24))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // ワイパー（フロントガラスの下部）とリアワイパー
      for (const side of [-1, 1]) {
        const wiper = new THREE.CapsuleGeometry(0.012, 0.52, 3, 8)
        wiper.rotateZ(-0.42)
        wiper.translate(4.02 - L / 2, 1.42, side * 0.34)
        parts.push(colorize(wiper, DARK))
      }
      const rearWiper = new THREE.CapsuleGeometry(0.012, 0.48, 3, 8)
      rearWiper.rotateZ(0.5)
      rearWiper.translate(0.16 - L / 2, 1.5, -0.2)
      parts.push(colorize(rearWiper, DARK))
      // ガッツミラー（助手席側フェンダーのアーム＋丸い鏡。日本仕様は左側）
      const armPts = [
        new THREE.Vector3(4.28 - L / 2, 1.08, -(W / 2 - 0.06)),
        new THREE.Vector3(4.36 - L / 2, 1.28, -(W / 2 + 0.02)),
        new THREE.Vector3(4.38 - L / 2, 1.46, -(W / 2 + 0.04)),
      ]
      const arm = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(armPts), 14, 0.018, 7, false)
      parts.push(colorize(arm, DARK))
      const guts = new THREE.SphereGeometry(0.11, 16, 12)
      guts.scale(0.55, 1.05, 0.85)
      guts.translate(4.38 - L / 2, 1.52, -(W / 2 + 0.05))
      parts.push(colorize(guts, DARK))
      const gutsGlass = new THREE.SphereGeometry(0.085, 14, 10)
      gutsGlass.scale(0.3, 0.95, 0.75)
      gutsGlass.translate(4.38 - L / 2 - 0.045, 1.52, -(W / 2 + 0.05))
      parts.push(colorize(gutsGlass, GLASS))
      // リアのメッキガーニッシュとエンブレム、リアゲートの合わせ目
      const garnish = new THREE.CapsuleGeometry(0.026, 0.62, 4, 10)
      garnish.rotateX(Math.PI / 2)
      garnish.translate(-L / 2 + 0.01, 1.06, 0)
      parts.push(colorize(garnish, CHROME))
      const rearEmblem = new THREE.TorusGeometry(0.058, 0.014, 10, 26)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.scale(1, 0.78, 1.15)
      rearEmblem.translate(-L / 2 - 0.01, 1.24, 0)
      parts.push(colorize(rearEmblem, CHROME))
      for (const side of [-1, 1]) {
        const seamV = new THREE.CapsuleGeometry(0.007, 1.5, 3, 6)
        seamV.translate(-L / 2 + 0.005, 1.28, side * (W / 2 - 0.15))
        parts.push(colorize(seamV, DARK))
      }
    } else if (luxury) {
      // 顔の大半を占める大きなグリル（角を丸めた台形を押し出し、横バーの積層＋メッキで描く）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.58, 0.3)
      grilleShape.quadraticCurveTo(0, 0.34, 0.58, 0.3)
      grilleShape.quadraticCurveTo(0.63, 0.28, 0.61, 0.12)
      grilleShape.quadraticCurveTo(0.57, -0.12, 0.48, -0.28)
      grilleShape.quadraticCurveTo(0.44, -0.34, 0.32, -0.34)
      grilleShape.quadraticCurveTo(0, -0.36, -0.32, -0.34)
      grilleShape.quadraticCurveTo(-0.44, -0.34, -0.48, -0.28)
      grilleShape.quadraticCurveTo(-0.57, -0.12, -0.61, 0.12)
      grilleShape.quadraticCurveTo(-0.63, 0.28, -0.58, 0.3)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.05, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.03, 0.74, 0)
      parts.push(colorize(grille, ARCH))
      // 横バーの積層（丸いブロックを段々に敷く。中央エンブレムとナンバーの場所は避ける）
      for (let r = 0; r < 7; r++) {
        const ry = 1.0 - r * 0.093
        const half = 0.56 - Math.max(0, 0.72 - ry) * 0.28
        for (let cz = -half + 0.07; cz <= half - 0.06; cz += 0.145) {
          if (Math.abs(cz) < 0.13 && ry > 0.88) continue // エンブレム
          if (Math.abs(cz) < 0.23 && ry < 0.62) continue // ナンバー
          const block = new THREE.SphereGeometry(0.055, 8, 6)
          block.scale(0.35, 0.72, 1.5)
          block.translate(L / 2 + 0.055, ry, cz + (r % 2) * 0.07)
          parts.push(colorize(block, r % 2 === 0 ? CHROME : new THREE.Color(0.3, 0.31, 0.33)))
        }
      }
      // 中央エンブレム（丸い輪＋内側の楕円）
      const emblem = new THREE.TorusGeometry(0.075, 0.018, 10, 28)
      emblem.rotateY(Math.PI / 2)
      emblem.scale(1, 0.78, 1.15)
      emblem.translate(L / 2 + 0.075, 0.97, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.TorusGeometry(0.038, 0.012, 8, 20)
      emblemIn.rotateY(Math.PI / 2)
      emblemIn.scale(1, 1.25, 0.7)
      emblemIn.translate(L / 2 + 0.078, 0.97, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部左右の縦型エアインテーク（丸みのある黒い形＋メッキの縁）とフォグ消灯時の黒丸
      for (const side of [-1, 1]) {
        const intake = new THREE.SphereGeometry(0.16, 12, 9)
        intake.scale(0.4, 1.35, 0.72)
        intake.rotateZ(side * 0.1)
        intake.translate(L / 2 - 0.04, 0.52, side * (W / 2 - 0.2))
        parts.push(colorize(intake, ARCH))
        const trimPts = [
          new THREE.Vector3(L / 2 + 0.03, 0.72, side * (W / 2 - 0.32)),
          new THREE.Vector3(L / 2 + 0.045, 0.52, side * (W / 2 - 0.3)),
          new THREE.Vector3(L / 2 + 0.02, 0.34, side * (W / 2 - 0.24)),
        ]
        const trim = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(trimPts), 12, 0.014, 6, false)
        parts.push(colorize(trim, CHROME))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 28)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.015, 0.48, side * (W / 2 - 0.2))
        parts.push(colorize(fogOff, ARCH))
      }
      // ルーフスポイラー（丸みのある翼。ハイマウントはライト側で付ける）とリアの黒いガーニッシュ＋エンブレム
      const spoiler = new THREE.SphereGeometry(0.5, 14, 10)
      spoiler.scale(0.42, 0.07, 1.55)
      spoiler.rotateZ(-0.1)
      spoiler.translate(0.3 - L / 2, 1.89, 0)
      parts.push(colorize(spoiler, BODY))
      const garnish = new THREE.SphereGeometry(0.5, 14, 10)
      garnish.scale(0.08, 0.3, 1.5)
      garnish.translate(-L / 2 + 0.05, 1.22, 0)
      parts.push(colorize(garnish, ARCH))
      const rearEmblem = new THREE.TorusGeometry(0.06, 0.015, 10, 26)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.scale(1, 0.78, 1.15)
      rearEmblem.translate(-L / 2 - 0.015, 1.28, 0)
      parts.push(colorize(rearEmblem, CHROME))
      // リアのリフレクター（丸い縦型）
      for (const side of [-1, 1]) {
        const ref = new THREE.CapsuleGeometry(0.022, 0.14, 3, 8)
        ref.translate(-L / 2 + 0.01, 0.52, side * (W / 2 - 0.14))
        parts.push(colorize(ref, new THREE.Color(0.5, 0.02, 0.02)))
      }
    } else if (sport) {
      // 巨大な台形ブラックメッシュグリル（顔の大半を占める。角を丸めた形を押し出し、ベベル分割多め）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.52, 0.26)
      grilleShape.quadraticCurveTo(0, 0.3, 0.52, 0.26)
      grilleShape.quadraticCurveTo(0.57, 0.24, 0.55, 0.1)
      grilleShape.quadraticCurveTo(0.5, -0.08, 0.42, -0.24)
      grilleShape.quadraticCurveTo(0.38, -0.29, 0.28, -0.29)
      grilleShape.quadraticCurveTo(0, -0.305, -0.28, -0.29)
      grilleShape.quadraticCurveTo(-0.38, -0.29, -0.42, -0.24)
      grilleShape.quadraticCurveTo(-0.5, -0.08, -0.55, 0.1)
      grilleShape.quadraticCurveTo(-0.57, 0.24, -0.52, 0.26)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.05, bevelEnabled: true, bevelThickness: 0.028, bevelSize: 0.028, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 + 0.0, 0.64, 0)
      parts.push(colorize(grille, ARCH))
      // メッシュの目（丸い粒を敷き詰める。ナンバーとエンブレムの場所は避ける）
      const CELL = new THREE.Color(0.19, 0.2, 0.21)
      for (let r = 0; r < 9; r++) {
        const ry = 0.87 - r * 0.058
        const half = 0.5 - Math.max(0, 0.62 - ry) * 0.32
        for (let cz = -half; cz <= half; cz += 0.078) {
          if (Math.abs(cz) < 0.22 && ry < 0.6) continue // ナンバー
          if (Math.abs(cz) < 0.1 && ry > 0.72) continue // エンブレム
          const cell = new THREE.CylinderGeometry(0.019, 0.019, 0.015, 8)
          cell.rotateZ(Math.PI / 2)
          cell.translate(L / 2 + 0.083, ry, cz + (r % 2) * 0.039)
          parts.push(colorize(cell, CELL))
        }
      }
      // グリルのメッキ枠（台形の輪郭を閉じた曲線チューブで）
      const framePts = [
        new THREE.Vector3(L / 2 + 0.08, 0.915, -0.5),
        new THREE.Vector3(L / 2 + 0.085, 0.93, 0),
        new THREE.Vector3(L / 2 + 0.08, 0.915, 0.5),
        new THREE.Vector3(L / 2 + 0.075, 0.7, 0.565),
        new THREE.Vector3(L / 2 + 0.07, 0.45, 0.47),
        new THREE.Vector3(L / 2 + 0.065, 0.345, 0.32),
        new THREE.Vector3(L / 2 + 0.02, 0.335, 0),
        new THREE.Vector3(L / 2 + 0.065, 0.345, -0.32),
        new THREE.Vector3(L / 2 + 0.07, 0.45, -0.47),
        new THREE.Vector3(L / 2 + 0.075, 0.7, -0.565),
      ]
      const frame = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(framePts, true), 48, 0.018, 7, true)
      parts.push(colorize(frame, CHROME))
      // 王冠エンブレム（丸い台座＋3つの丸い突起）
      {
        const base = new THREE.CapsuleGeometry(0.02, 0.1, 4, 10)
        base.rotateX(Math.PI / 2)
        base.translate(L / 2 + 0.09, 0.76, 0)
        parts.push(colorize(base, CHROME))
        for (const dz of [-0.05, 0, 0.05]) {
          const spike = new THREE.ConeGeometry(0.024, dz === 0 ? 0.1 : 0.078, 16)
          spike.translate(L / 2 + 0.09, 0.825, dz)
          parts.push(colorize(spike, CHROME))
          const ball = new THREE.SphereGeometry(0.014, 12, 8)
          ball.translate(L / 2 + 0.09, dz === 0 ? 0.88 : 0.868, dz)
          parts.push(colorize(ball, CHROME))
        }
      }
      // バンパー下部左右の大きな黒いエアインテーク（丸みのある形）と、フォグ消灯時の黒丸
      for (const side of [-1, 1]) {
        const duct = new THREE.SphereGeometry(0.24, 18, 12)
        duct.scale(0.32, 0.62, 1.05)
        duct.rotateY(side * -0.18)
        duct.translate(L / 2 - 0.05, 0.4, side * (W / 2 - 0.27))
        parts.push(colorize(duct, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 28)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.005, 0.38, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
        const lipBar = new THREE.CapsuleGeometry(0.016, 0.34, 4, 10)
        lipBar.rotateX(Math.PI / 2)
        lipBar.rotateY(side * -0.18)
        lipBar.translate(L / 2 - 0.01, 0.25, side * (W / 2 - 0.27))
        parts.push(colorize(lipBar, CHROME))
      }
      // シャークフィンアンテナ（滑らかな円錐）
      const fin = new THREE.ConeGeometry(0.05, 0.11, 20)
      fin.scale(1.7, 1, 0.32)
      fin.translate(1.58 - L / 2, 1.45, 0)
      parts.push(colorize(fin, BODY))
      // トランクリップスポイラー（丸みのある細長い形）
      const spoiler = new THREE.SphereGeometry(0.5, 18, 10)
      spoiler.scale(0.36, 0.07, 1.45)
      spoiler.rotateZ(-0.06)
      spoiler.translate(0.22 - L / 2, 1.0, 0)
      parts.push(colorize(spoiler, BODY))
      // リアディフューザーとリフレクター（丸い形）
      const diffuser = new THREE.SphereGeometry(0.5, 18, 10)
      diffuser.scale(0.16, 0.36, 1.45)
      diffuser.translate(-L / 2 + 0.07, 0.3, 0)
      parts.push(colorize(diffuser, ARCH))
      for (const side of [-1, 1]) {
        const refl = new THREE.CapsuleGeometry(0.025, 0.12, 3, 8)
        refl.rotateX(Math.PI / 2)
        refl.translate(-L / 2 + 0.03, 0.44, side * (W / 2 - 0.22))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
      // 後ろのエンブレム（丸い輪）
      const emblem = new THREE.TorusGeometry(0.05, 0.014, 10, 24)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(-L / 2 + 0.015, 0.97, 0)
      parts.push(colorize(emblem, CHROME))
    } else if (wagon) {
      // ヘッドライトをつなぐメッキグリルバー（丸い形に。幅は従来どおり W*0.34 でライトと被らない）
      const bar = new THREE.SphereGeometry(0.5, 20, 12)
      bar.scale(0.05, 0.13, W * 0.34)
      bar.translate(L / 2 + 0.01, p.lightY, 0)
      parts.push(colorize(bar, CHROME))
      for (const dy of [-0.035, 0.035]) {
        const slit = new THREE.CapsuleGeometry(0.011, W * 0.32 - 0.022, 4, 10)
        slit.rotateX(Math.PI / 2)
        slit.scale(2.2, 1, 1)
        slit.translate(L / 2 + 0.012, p.lightY + dy, 0)
        parts.push(colorize(slit, ARCH))
      }
      // 大きな台形の下部グリル（上が広く下が狭い。角を丸めた台形を押し出し、ハニカムの目は丸い粒で描く）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.5, 0.17)
      grilleShape.quadraticCurveTo(0, 0.19, 0.5, 0.17)
      grilleShape.quadraticCurveTo(0.55, 0.15, 0.53, 0.02)
      grilleShape.quadraticCurveTo(0.5, -0.13, 0.42, -0.18)
      grilleShape.quadraticCurveTo(0, -0.205, -0.42, -0.18)
      grilleShape.quadraticCurveTo(-0.5, -0.13, -0.53, 0.02)
      grilleShape.quadraticCurveTo(-0.55, 0.15, -0.5, 0.17)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.04, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 3, curveSegments: 12,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.015, 0.475, 0)
      parts.push(colorize(grille, ARCH))
      const CELL = new THREE.Color(0.16, 0.17, 0.18)
      for (let r = 0; r < 4; r++) {
        const ry = 0.62 - r * 0.095
        const half = (W * (0.74 - r * 0.04)) / 2 - 0.05
        for (let cz = -half; cz <= half; cz += 0.085) {
          if (Math.abs(cz) < 0.21 && ry > 0.34 && ry < 0.62) continue // ナンバーの場所
          const cell = new THREE.CylinderGeometry(0.024, 0.024, 0.02, 12)
          cell.rotateZ(Math.PI / 2)
          cell.scale(1, 0.95, 1.2)
          cell.translate(L / 2 + 0.035, ry, cz + (r % 2) * 0.04)
          parts.push(colorize(cell, CELL))
        }
      }
      // フォグランプの消灯表示: ランプと全く同じ場所・同じ大きさの黒い丸。
      // 点灯時はその前のレンズが光って覆う
      for (const side of [-1, 1]) {
        const fogOff = new THREE.CylinderGeometry(0.055, 0.055, 0.04, 36)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.42, side * (W / 2 - 0.14))
        parts.push(colorize(fogOff, ARCH))
      }
      const lip = new THREE.SphereGeometry(0.5, 20, 12)
      lip.scale(0.1, 0.09, W * 0.94)
      lip.translate(L / 2 - 0.03, 0.2, 0)
      parts.push(colorize(lip, BODY))
      // ルーフスポイラー（丸みのある細長い形に。位置・傾きは従来どおり）
      const spoiler = new THREE.SphereGeometry(0.5, 20, 12)
      spoiler.scale(0.34, 0.045, W * 0.82)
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
    } else if (matsu) {
      // 大きな五角形メッシュグリル（角を丸めた形を押し出し、ベベル分割多め）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.42, 0.24)
      grilleShape.quadraticCurveTo(0, 0.285, 0.42, 0.24)
      grilleShape.quadraticCurveTo(0.55, 0.2, 0.53, 0.05)
      grilleShape.quadraticCurveTo(0.5, -0.12, 0.34, -0.23)
      grilleShape.quadraticCurveTo(0, -0.29, -0.34, -0.23)
      grilleShape.quadraticCurveTo(-0.5, -0.12, -0.53, 0.05)
      grilleShape.quadraticCurveTo(-0.55, 0.2, -0.42, 0.24)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.05, bevelEnabled: true, bevelThickness: 0.028, bevelSize: 0.028, bevelSegments: 2, curveSegments: 8,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 + 0.005, 0.67, 0)
      parts.push(colorize(grille, ARCH))
      // メッシュの目（丸い粒を敷き詰める。エンブレムの場所は避ける）
      const CELL = new THREE.Color(0.2, 0.21, 0.22)
      for (let r = 0; r < 8; r++) {
        const ry = 0.86 - r * 0.055
        const half = 0.47 - Math.max(0, 0.66 - ry) * 0.55
        for (let cz = -half; cz <= half; cz += 0.085) {
          if (Math.abs(cz) < 0.1 && ry > 0.72) continue // エンブレム
          const cell = new THREE.CylinderGeometry(0.02, 0.02, 0.015, 8)
          cell.rotateZ(Math.PI / 2)
          cell.translate(L / 2 + 0.082, ry, cz + (r % 2) * 0.042)
          parts.push(colorize(cell, CELL))
        }
      }
      // シグネチャーウイング（グリル上辺からヘッドライト下へ伸びるメッキの曲線）
      for (const side of [-1, 1]) {
        const pts = [
          new THREE.Vector3(L / 2 + 0.075, 0.9, side * 0.3),
          new THREE.Vector3(L / 2 + 0.07, 0.875, side * 0.55),
          new THREE.Vector3(L / 2 + 0.01, 0.82, side * 0.76),
          new THREE.Vector3(L / 2 - 0.14, 0.76, side * 0.9),
          new THREE.Vector3(L / 2 - 0.38, 0.74, side * 0.94),
        ]
        const wing = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.02, 7, false)
        parts.push(colorize(wing, CHROME))
        // フォグランプ消灯時の黒丸（丸いハウジング付き。点灯時は前のレンズが覆う）
        const fogHouse = new THREE.SphereGeometry(0.09, 14, 10)
        fogHouse.scale(0.45, 0.75, 1.25)
        fogHouse.translate(L / 2 - 0.03, 0.37, side * (W / 2 - 0.3))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.042, 0.042, 0.04, 28)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.005, 0.37, side * (W / 2 - 0.3))
        parts.push(colorize(fogOff, ARCH))
      }
      // 中央エンブレム（丸い輪＋内側の翼）
      const emblem = new THREE.TorusGeometry(0.075, 0.017, 10, 28)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.095, 0.8, 0)
      parts.push(colorize(emblem, CHROME))
      const wingIn = new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(L / 2 + 0.097, 0.845, -0.055),
          new THREE.Vector3(L / 2 + 0.103, 0.79, 0),
          new THREE.Vector3(L / 2 + 0.097, 0.845, 0.055),
        ]),
        16, 0.013, 8, false,
      )
      parts.push(colorize(wingIn, CHROME))
      // 下部インテーク（丸みのある横長形状）
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.13, 0.14, 1.25)
      intake.translate(L / 2 - 0.04, 0.3, 0)
      parts.push(colorize(intake, ARCH))
      // シャークフィンアンテナ（滑らかな円錐）
      const fin = new THREE.ConeGeometry(0.05, 0.1, 20)
      fin.scale(1.7, 1, 0.32)
      fin.translate(1.28 - L / 2, 1.46, 0)
      parts.push(colorize(fin, BODY))
      // トランクリップ（丸みのある細長い形）とリアのメッキモール・エンブレム
      const lip = new THREE.SphereGeometry(0.5, 16, 10)
      lip.scale(0.34, 0.07, 1.45)
      lip.translate(0.22 - L / 2, 1.0, 0)
      parts.push(colorize(lip, BODY))
      const rearMold = new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(-L / 2 + 0.01, 0.88, -0.62),
          new THREE.Vector3(-L / 2 - 0.015, 0.9, -0.3),
          new THREE.Vector3(-L / 2 - 0.02, 0.905, 0),
          new THREE.Vector3(-L / 2 - 0.015, 0.9, 0.3),
          new THREE.Vector3(-L / 2 + 0.01, 0.88, 0.62),
        ]),
        24, 0.016, 7, false,
      )
      parts.push(colorize(rearMold, CHROME))
      const rearEmblem = new THREE.TorusGeometry(0.05, 0.013, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.01, 0.97, 0)
      parts.push(colorize(rearEmblem, CHROME))
      // リアディフューザーとリフレクター（丸い形）
      const diffuser = new THREE.SphereGeometry(0.5, 16, 10)
      diffuser.scale(0.16, 0.34, 1.5)
      diffuser.translate(-L / 2 + 0.06, 0.3, 0)
      parts.push(colorize(diffuser, ARCH))
      for (const side of [-1, 1]) {
        const refl = new THREE.CapsuleGeometry(0.024, 0.12, 3, 8)
        refl.rotateX(Math.PI / 2)
        refl.translate(-L / 2 + 0.02, 0.44, side * (W / 2 - 0.24))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
      } else if (special) {
      // 大きな台形グリル（角を丸めた形を押し出し、ベベル分割多め。上にメッキバー、中央エンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.34, 0.15)
      grilleShape.quadraticCurveTo(0, 0.175, 0.34, 0.15)
      grilleShape.quadraticCurveTo(0.42, 0.13, 0.4, 0.02)
      grilleShape.quadraticCurveTo(0.38, -0.1, 0.28, -0.155)
      grilleShape.quadraticCurveTo(0, -0.18, -0.28, -0.155)
      grilleShape.quadraticCurveTo(-0.38, -0.1, -0.4, 0.02)
      grilleShape.quadraticCurveTo(-0.42, 0.13, -0.34, 0.15)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.04, bevelEnabled: true, bevelThickness: 0.022, bevelSize: 0.022, bevelSegments: 2, curveSegments: 8,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.02, 0.68, 0)
      parts.push(colorize(grille, ARCH))
      // グリルの目（丸い粒を敷き詰める。エンブレムの場所は避ける）
      const CELL = new THREE.Color(0.2, 0.21, 0.22)
      for (let r = 0; r < 4; r++) {
        const ry = 0.79 - r * 0.075
        const half = 0.34 - Math.max(0, 0.68 - ry) * 0.45
        for (let cz = -half; cz <= half; cz += 0.075) {
          if (Math.abs(cz) < 0.09 && ry > 0.7) continue // エンブレム
          const cell = new THREE.CylinderGeometry(0.017, 0.017, 0.015, 8)
          cell.rotateZ(Math.PI / 2)
          cell.translate(L / 2 + 0.045, ry, cz + (r % 2) * 0.037)
          parts.push(colorize(cell, CELL))
        }
      }
      // グリル上のメッキバー（丸いカプセル）と中央エンブレム（丸い輪）
      const chromeBar = new THREE.CapsuleGeometry(0.028, 0.72, 4, 10)
      chromeBar.rotateX(Math.PI / 2)
      chromeBar.translate(L / 2 + 0.01, 0.865, 0)
      parts.push(colorize(chromeBar, CHROME))
      const emblem = new THREE.TorusGeometry(0.045, 0.013, 10, 24)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.055, 0.76, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.SphereGeometry(0.03, 14, 10)
      emblemIn.scale(0.45, 1, 1)
      emblemIn.translate(L / 2 + 0.052, 0.76, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部インテーク（丸みのある横長形状）とフォグ消灯時の黒丸
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.12, 0.13, 1.05)
      intake.translate(L / 2 - 0.03, 0.36, 0)
      parts.push(colorize(intake, ARCH))
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.085, 14, 10)
        fogHouse.scale(0.45, 0.8, 1.15)
        fogHouse.translate(L / 2 - 0.02, 0.34, side * (W / 2 - 0.22))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 24)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.34, side * (W / 2 - 0.22))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト外側の丸い橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.045, 14, 10)
        ind.scale(0.5, 0.85, 1.1)
        ind.rotateY(side * 0.35)
        ind.translate(L / 2 - 0.03, 0.74, side * (W / 2 - 0.09))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // ルーフスポイラー（丸みのある翼＋支え。ハイマウントはライト側で付ける）
      const spoiler = new THREE.SphereGeometry(0.5, 18, 10)
      spoiler.scale(0.42, 0.07, 1.25)
      spoiler.rotateZ(0.12)
      spoiler.translate(0.3 - L / 2, 1.52, 0)
      parts.push(colorize(spoiler, BODY))
      for (const side of [-1, 1]) {
        const stay = new THREE.SphereGeometry(0.07, 12, 8)
        stay.scale(1.4, 0.75, 0.6)
        stay.translate(0.42 - L / 2, 1.475, side * 0.45)
        parts.push(colorize(stay, BODY))
      }
      // 後ろの中央エンブレムとハッチハンドル、リアワイパー、アンテナ
      const rearEmblem = new THREE.TorusGeometry(0.04, 0.012, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.01, 0.94, 0)
      parts.push(colorize(rearEmblem, CHROME))
      const hatchHandle = new THREE.CapsuleGeometry(0.024, 0.14, 3, 8)
      hatchHandle.rotateX(Math.PI / 2)
      hatchHandle.translate(-L / 2 - 0.015, 0.83, 0)
      parts.push(colorize(hatchHandle, DARK))
      const rearWiper = new THREE.CapsuleGeometry(0.011, 0.4, 3, 6)
      rearWiper.rotateZ(0.55)
      rearWiper.translate(0.34 - L / 2, 1.14, -0.16)
      parts.push(colorize(rearWiper, DARK))
      const antenna = new THREE.CylinderGeometry(0.005, 0.009, 0.2, 8)
      antenna.rotateZ(0.3)
      antenna.translate(0.58 - L / 2, 1.58, 0.28)
      parts.push(colorize(antenna, DARK))
      // リアのリフレクター（丸い形）
      for (const side of [-1, 1]) {
        const refl = new THREE.CapsuleGeometry(0.022, 0.1, 3, 8)
        refl.rotateX(Math.PI / 2)
        refl.translate(-L / 2 + 0.01, 0.42, side * (W / 2 - 0.2))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
      } else if (compact) {
      // 大きな台形ブラックメッシュグリル（角を丸めた形を押し出し、ベベル分割多め。中央エンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.44, 0.19)
      grilleShape.quadraticCurveTo(0, 0.215, 0.44, 0.19)
      grilleShape.quadraticCurveTo(0.53, 0.17, 0.52, 0.05)
      grilleShape.quadraticCurveTo(0.5, -0.1, 0.42, -0.19)
      grilleShape.quadraticCurveTo(0.38, -0.23, 0.26, -0.23)
      grilleShape.quadraticCurveTo(0, -0.24, -0.26, -0.23)
      grilleShape.quadraticCurveTo(-0.38, -0.23, -0.42, -0.19)
      grilleShape.quadraticCurveTo(-0.5, -0.1, -0.52, 0.05)
      grilleShape.quadraticCurveTo(-0.53, 0.17, -0.44, 0.19)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.045, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.02, 0.62, 0)
      parts.push(colorize(grille, ARCH))
      // メッシュの目（丸い粒を敷き詰める。エンブレムとナンバーの場所は避ける）
      const CELL = new THREE.Color(0.2, 0.21, 0.22)
      for (let r = 0; r < 7; r++) {
        const ry = 0.79 - r * 0.058
        const half = 0.46 - Math.max(0, 0.6 - ry) * 0.3
        for (let cz = -half; cz <= half; cz += 0.078) {
          if (Math.abs(cz) < 0.1 && ry > 0.68) continue // エンブレム
          if (Math.abs(cz) < 0.22 && ry < 0.58) continue // ナンバー
          const cell = new THREE.CylinderGeometry(0.019, 0.019, 0.015, 8)
          cell.rotateZ(Math.PI / 2)
          cell.translate(L / 2 + 0.05, ry, cz + (r % 2) * 0.039)
          parts.push(colorize(cell, CELL))
        }
      }
      // 中央エンブレム（丸い輪＋内側の球）
      const emblem = new THREE.TorusGeometry(0.052, 0.015, 10, 26)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.06, 0.74, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.SphereGeometry(0.034, 14, 10)
      emblemIn.scale(0.45, 1, 1)
      emblemIn.translate(L / 2 + 0.057, 0.74, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部左右の丸フォグ＋黒いハウジング（消灯時は黒丸。点灯時は前のレンズが覆う）
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.105, 14, 10)
        fogHouse.scale(0.45, 0.85, 1.1)
        fogHouse.translate(L / 2 - 0.02, 0.38, side * (W / 2 - 0.24))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.05, 0.05, 0.04, 26)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.015, 0.38, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト外側の丸い橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.04, 14, 10)
        ind.scale(0.5, 0.8, 1.05)
        ind.rotateY(side * 0.35)
        ind.translate(L / 2 - 0.02, 0.78, side * (W / 2 - 0.1))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // ルーフスポイラー（丸みのある翼＋支え。ハイマウントはライト側で付ける）
      const spoiler = new THREE.SphereGeometry(0.5, 18, 10)
      spoiler.scale(0.55, 0.07, 1.38)
      spoiler.rotateZ(0.06)
      spoiler.translate(0.62 - L / 2, 1.47, 0)
      parts.push(colorize(spoiler, BODY))
      for (const side of [-1, 1]) {
        const stay = new THREE.SphereGeometry(0.07, 12, 8)
        stay.scale(1.4, 0.7, 0.6)
        stay.translate(0.78 - L / 2, 1.44, side * 0.48)
        parts.push(colorize(stay, BODY))
      }
      // シャークフィンアンテナ（滑らかな円錐）
      const fin = new THREE.ConeGeometry(0.045, 0.09, 18)
      fin.scale(1.7, 1, 0.32)
      fin.translate(0.78 - L / 2, 1.5, 0)
      parts.push(colorize(fin, BODY))
      // 後ろの中央エンブレムとハッチハンドル、リアワイパー
      const rearEmblem = new THREE.TorusGeometry(0.045, 0.013, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.01, 0.98, 0)
      parts.push(colorize(rearEmblem, CHROME))
      const hatchHandle = new THREE.CapsuleGeometry(0.024, 0.14, 3, 8)
      hatchHandle.rotateX(Math.PI / 2)
      hatchHandle.translate(-L / 2 - 0.015, 0.86, 0)
      parts.push(colorize(hatchHandle, DARK))
      const rearWiper = new THREE.CapsuleGeometry(0.011, 0.4, 3, 6)
      rearWiper.rotateZ(0.5)
      rearWiper.translate(0.36 - L / 2, 1.16, -0.16)
      parts.push(colorize(rearWiper, DARK))
      // 黒いリアディフューザーと中央のリフレクター（丸い形）
      const diffuser = new THREE.SphereGeometry(0.5, 16, 10)
      diffuser.scale(0.16, 0.3, 1.45)
      diffuser.translate(-L / 2 + 0.05, 0.3, 0)
      parts.push(colorize(diffuser, ARCH))
      const refl = new THREE.CapsuleGeometry(0.022, 0.14, 3, 8)
      refl.rotateX(Math.PI / 2)
      refl.translate(-L / 2 - 0.02, 0.24, 0)
      parts.push(colorize(refl, new THREE.Color(0.5, 0.02, 0.02)))
      } else if (eco) {
      // 細い横長グリル（角を丸めた形を押し出し、ベベル分割多め。中央に青いエンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.42, 0.045)
      grilleShape.quadraticCurveTo(0, 0.065, 0.42, 0.045)
      grilleShape.quadraticCurveTo(0.52, 0.03, 0.5, -0.015)
      grilleShape.quadraticCurveTo(0.42, -0.055, 0.28, -0.065)
      grilleShape.quadraticCurveTo(0, -0.075, -0.28, -0.065)
      grilleShape.quadraticCurveTo(-0.42, -0.055, -0.5, -0.015)
      grilleShape.quadraticCurveTo(-0.52, 0.03, -0.42, 0.045)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.04, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 3, curveSegments: 10,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.03, 0.72, 0)
      parts.push(colorize(grille, ARCH))
      // グリルのメッキバー（丸いカプセル）
      const chromeBar = new THREE.CapsuleGeometry(0.014, 0.8, 3, 8)
      chromeBar.rotateX(Math.PI / 2)
      chromeBar.translate(L / 2 + 0.035, 0.735, 0)
      parts.push(colorize(chromeBar, CHROME))
      // 中央の青いエンブレム（丸い輪＋青い内側）
      const emblem = new THREE.TorusGeometry(0.055, 0.014, 10, 26)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.045, 0.75, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.SphereGeometry(0.04, 16, 12)
      emblemIn.scale(0.45, 1, 1)
      emblemIn.translate(L / 2 + 0.042, 0.75, 0)
      parts.push(colorize(emblemIn, new THREE.Color(0.04, 0.22, 0.6)))
      // 下部インテーク（丸みのある横長形状）とフォグ消灯時の黒丸
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.12, 0.14, 1.15)
      intake.translate(L / 2 - 0.04, 0.37, 0)
      parts.push(colorize(intake, ARCH))
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.09, 14, 10)
        fogHouse.scale(0.45, 0.85, 1.05)
        fogHouse.translate(L / 2 - 0.02, 0.37, side * (W / 2 - 0.24))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 24)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.37, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト外側の丸い橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.04, 14, 10)
        ind.scale(0.5, 0.8, 1.05)
        ind.rotateY(side * 0.35)
        ind.translate(L / 2 - 0.03, 0.76, side * (W / 2 - 0.09))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // 2段リアガラス: スポイラー（黒い翼）で上下に分割し、下段ガラスは後ろの面に貼る
      const spoiler = new THREE.SphereGeometry(0.5, 18, 10)
      spoiler.scale(0.5, 0.075, 1.42)
      spoiler.rotateZ(-0.1)
      spoiler.translate(0.3 - L / 2, 1.14, 0)
      parts.push(colorize(spoiler, ARCH))
      const lowerGlass = new THREE.SphereGeometry(0.5, 16, 10)
      lowerGlass.scale(0.1, 0.16, 1.28)
      lowerGlass.translate(0.06 - L / 2, 0.99, 0)
      parts.push(colorize(lowerGlass, GLASS))
      // シャークフィンアンテナ（滑らかな円錐）
      const fin = new THREE.ConeGeometry(0.045, 0.09, 18)
      fin.scale(1.7, 1, 0.32)
      fin.translate(0.85 - L / 2, 1.47, 0)
      parts.push(colorize(fin, BODY))
      // 後ろの中央エンブレム（青）とハッチハンドル、リアワイパー
      const rearEmblem = new THREE.TorusGeometry(0.045, 0.013, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.01, 0.88, 0)
      parts.push(colorize(rearEmblem, CHROME))
      const rearEmblemIn = new THREE.SphereGeometry(0.032, 14, 10)
      rearEmblemIn.scale(0.45, 1, 1)
      rearEmblemIn.translate(-L / 2 - 0.012, 0.88, 0)
      parts.push(colorize(rearEmblemIn, new THREE.Color(0.04, 0.22, 0.6)))
      const hatchHandle = new THREE.CapsuleGeometry(0.022, 0.13, 3, 8)
      hatchHandle.rotateX(Math.PI / 2)
      hatchHandle.translate(-L / 2 - 0.015, 0.8, 0)
      parts.push(colorize(hatchHandle, DARK))
      const rearWiper = new THREE.CapsuleGeometry(0.011, 0.38, 3, 6)
      rearWiper.rotateZ(0.55)
      rearWiper.translate(0.42 - L / 2, 1.26, -0.16)
      parts.push(colorize(rearWiper, DARK))
      // 下部の黒いバンパー（丸みのある形）とリフレクター
      const rearBumper = new THREE.SphereGeometry(0.5, 16, 10)
      rearBumper.scale(0.18, 0.32, 1.5)
      rearBumper.translate(-L / 2 + 0.04, 0.32, 0)
      parts.push(colorize(rearBumper, ARCH))
      for (const side of [-1, 1]) {
        const refl = new THREE.CapsuleGeometry(0.02, 0.09, 3, 8)
        refl.rotateX(Math.PI / 2)
        refl.translate(-L / 2 - 0.02, 0.42, side * (W / 2 - 0.18))
        parts.push(colorize(refl, TAIL_SMOKE))
      }
      } else if (basic) {
      // 小さな横長グリル（角を丸めた形を押し出し、ベベル分割多め。中央エンブレム）
      const grilleShape = new THREE.Shape()
      grilleShape.moveTo(-0.3, 0.055)
      grilleShape.quadraticCurveTo(0, 0.075, 0.3, 0.055)
      grilleShape.quadraticCurveTo(0.38, 0.04, 0.36, -0.01)
      grilleShape.quadraticCurveTo(0.3, -0.06, 0.2, -0.075)
      grilleShape.quadraticCurveTo(0, -0.09, -0.2, -0.075)
      grilleShape.quadraticCurveTo(-0.3, -0.06, -0.36, -0.01)
      grilleShape.quadraticCurveTo(-0.38, 0.04, -0.3, 0.055)
      const grille = new THREE.ExtrudeGeometry(grilleShape, {
        depth: 0.035, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2, curveSegments: 8,
      })
      grille.rotateY(Math.PI / 2)
      grille.translate(L / 2 - 0.02, 0.72, 0)
      parts.push(colorize(grille, ARCH))
      // グリルの横スリット（丸いカプセル）
      for (const gy of [0.695, 0.735]) {
        const slit = new THREE.CapsuleGeometry(0.011, 0.56, 3, 8)
        slit.rotateX(Math.PI / 2)
        slit.translate(L / 2 + 0.035, gy, 0)
        parts.push(colorize(slit, new THREE.Color(0.22, 0.23, 0.24)))
      }
      // 中央エンブレム（丸い輪）
      const emblem = new THREE.TorusGeometry(0.042, 0.012, 10, 24)
      emblem.rotateY(Math.PI / 2)
      emblem.translate(L / 2 + 0.045, 0.72, 0)
      parts.push(colorize(emblem, CHROME))
      const emblemIn = new THREE.SphereGeometry(0.027, 14, 10)
      emblemIn.scale(0.45, 1, 1)
      emblemIn.translate(L / 2 + 0.042, 0.72, 0)
      parts.push(colorize(emblemIn, CHROME))
      // 下部インテーク（丸みのある横長形状）と小さいフォグ消灯時の黒丸
      const intake = new THREE.SphereGeometry(0.5, 16, 10)
      intake.scale(0.12, 0.12, 1.0)
      intake.translate(L / 2 - 0.03, 0.36, 0)
      parts.push(colorize(intake, ARCH))
      for (const side of [-1, 1]) {
        const fogHouse = new THREE.SphereGeometry(0.075, 14, 10)
        fogHouse.scale(0.45, 0.8, 1.1)
        fogHouse.translate(L / 2 - 0.02, 0.35, side * (W / 2 - 0.24))
        parts.push(colorize(fogHouse, ARCH))
        const fogOff = new THREE.CylinderGeometry(0.036, 0.036, 0.04, 24)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.35, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
        // ヘッドライト外側の丸い橙ウインカー（消灯時も橙のレンズが見える）
        const ind = new THREE.SphereGeometry(0.04, 14, 10)
        ind.scale(0.5, 0.85, 1.05)
        ind.rotateY(side * 0.35)
        ind.translate(L / 2 - 0.03, 0.72, side * (W / 2 - 0.1))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // 後ろの中央エンブレムとハッチハンドル、リアワイパー
      const rearEmblem = new THREE.TorusGeometry(0.038, 0.011, 10, 24)
      rearEmblem.rotateY(Math.PI / 2)
      rearEmblem.translate(-L / 2 - 0.01, 0.96, 0)
      parts.push(colorize(rearEmblem, CHROME))
      const hatchHandle = new THREE.CapsuleGeometry(0.023, 0.13, 3, 8)
      hatchHandle.rotateX(Math.PI / 2)
      hatchHandle.translate(-L / 2 - 0.015, 0.84, 0)
      parts.push(colorize(hatchHandle, DARK))
      const rearWiper = new THREE.CapsuleGeometry(0.011, 0.38, 3, 6)
      rearWiper.rotateZ(0.5)
      rearWiper.translate(0.3 - L / 2, 1.12, -0.15)
      parts.push(colorize(rearWiper, DARK))
      } else if (offroad) {
      // 黒い縦スリット5本のグリル（中央にエンブレム）と、黒い樹脂バンパー
      const panel = new THREE.BoxGeometry(0.06, 0.3, 0.78)
      panel.translate(L / 2 + 0.01, p.lightY, 0)
      parts.push(colorize(panel, ARCH))
      for (const gz of [-0.28, -0.14, 0, 0.14, 0.28]) {
        const slit = new THREE.BoxGeometry(0.02, 0.2, 0.07)
        slit.translate(L / 2 + 0.045, p.lightY, gz)
        parts.push(colorize(slit, new THREE.Color(0.16, 0.16, 0.17)))
      }
      const emblem = new THREE.CylinderGeometry(0.055, 0.055, 0.03, 18)
      emblem.rotateZ(Math.PI / 2)
      emblem.translate(L / 2 + 0.055, p.lightY, 0)
      parts.push(colorize(emblem, CHROME))
      // 丸い橙ウインカー（消灯時も橙のレンズが見える）
      for (const side of [-1, 1]) {
        const ind = new THREE.CylinderGeometry(0.045, 0.045, 0.04, 18)
        ind.rotateZ(Math.PI / 2)
        ind.translate(L / 2 + 0.03, p.lightY + 0.03, side * (W / 2 - 0.09))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
        // フォグランプ消灯時の黒丸（点灯時は前のレンズが覆う）
        const fogOff = new THREE.CylinderGeometry(0.055, 0.055, 0.04, 20)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.04, 0.5, side * (W / 2 - 0.24))
        parts.push(colorize(fogOff, ARCH))
      }
      // 黒い樹脂の前後バンパー
      const frontBumper = new THREE.BoxGeometry(0.12, 0.34, W * 0.98)
      frontBumper.translate(L / 2 - 0.01, 0.48, 0)
      parts.push(colorize(frontBumper, DARK))
      const rearBumper = new THREE.BoxGeometry(0.12, 0.34, W * 0.98)
      rearBumper.translate(-L / 2 + 0.02, 0.48, 0)
      parts.push(colorize(rearBumper, DARK))
      // 背面スペアタイヤ（黒カバー付き）
      const spare = new THREE.CylinderGeometry(0.34, 0.34, 0.18, 28)
      spare.rotateZ(Math.PI / 2)
      spare.translate(-L / 2 - 0.08, 1.05, 0)
      parts.push(colorize(spare, ARCH))
      const cover = new THREE.CylinderGeometry(0.29, 0.29, 0.04, 28)
      cover.rotateZ(Math.PI / 2)
      cover.translate(-L / 2 - 0.18, 1.05, 0)
      parts.push(colorize(cover, new THREE.Color(0.1, 0.1, 0.105)))
      const spareHub = new THREE.CylinderGeometry(0.07, 0.07, 0.05, 16)
      spareHub.rotateZ(Math.PI / 2)
      spareHub.translate(-L / 2 - 0.19, 1.05, 0)
      parts.push(colorize(spareHub, DARK))
      // ワイパーと屋根後ろのアンテナ
      for (const side of [-1, 1]) {
        const wiper = new THREE.BoxGeometry(0.02, 0.42, 0.025)
        wiper.rotateZ(-0.35)
        wiper.translate(2.3 - L / 2, 1.24, side * 0.28)
        parts.push(colorize(wiper, DARK))
      }
      const antenna = new THREE.CylinderGeometry(0.006, 0.01, 0.22, 6)
      antenna.rotateZ(0.25)
      antenna.translate(0.42 - L / 2, 1.82, 0.3)
      parts.push(colorize(antenna, DARK))
    } else if (keiVan) {
      // 横スリットグリル（中央にエンブレム）と、下部の大きな格子グリル。フォグランプは付けない
      const slitPanel = new THREE.BoxGeometry(0.05, 0.16, 0.72)
      slitPanel.translate(L / 2 + 0.005, 1.0, 0)
      parts.push(colorize(slitPanel, ARCH))
      for (const gy of [0.96, 1.02]) {
        const bar = new THREE.BoxGeometry(0.02, 0.024, 0.68)
        bar.translate(L / 2 + 0.035, gy, 0)
        parts.push(colorize(bar, CHROME))
      }
      const emblem = new THREE.CylinderGeometry(0.045, 0.045, 0.03, 18)
      emblem.rotateZ(Math.PI / 2)
      emblem.translate(L / 2 + 0.04, 1.1, 0)
      parts.push(colorize(emblem, CHROME))
      const panel = new THREE.BoxGeometry(0.05, 0.36, 0.86)
      panel.translate(L / 2 - 0.005, 0.58, 0)
      parts.push(colorize(panel, ARCH))
      const BAR = new THREE.Color(0.62, 0.63, 0.65)
      for (const gy of [0.47, 0.58, 0.69]) {
        const bar = new THREE.BoxGeometry(0.02, 0.025, 0.82)
        bar.translate(L / 2 + 0.025, gy, 0)
        parts.push(colorize(bar, BAR))
      }
      for (let gz = -0.36; gz <= 0.37; gz += 0.12) {
        const bar = new THREE.BoxGeometry(0.02, 0.33, 0.025)
        bar.translate(L / 2 + 0.025, 0.58, gz)
        parts.push(colorize(bar, BAR))
      }
      // ヘッドライト下部の橙ウインカー（消灯時も橙のレンズが見える）
      for (const side of [-1, 1]) {
        const ind = new THREE.BoxGeometry(0.04, 0.07, 0.26)
        ind.translate(L / 2 + 0.03, 0.72, side * (W / 2 - 0.23))
        parts.push(colorize(ind, new THREE.Color(0.85, 0.36, 0.02)))
      }
      // ワイパー（フロントガラスの下部）とリアワイパー
      for (const side of [-1, 1]) {
        const wiper = new THREE.BoxGeometry(0.02, 0.48, 0.025)
        wiper.rotateZ(-0.4)
        wiper.translate(3.24 - L / 2, 1.32, side * 0.3)
        parts.push(colorize(wiper, DARK))
      }
      const rearWiper = new THREE.BoxGeometry(0.02, 0.44, 0.025)
      rearWiper.rotateZ(0.5)
      rearWiper.translate(0.1 - L / 2, 1.32, -0.18)
      parts.push(colorize(rearWiper, DARK))
      // リアゲートの合わせ目（左右の縦線と下の横線）
      for (const side of [-1, 1]) {
        const seamV = new THREE.BoxGeometry(0.015, 1.15, 0.012)
        seamV.translate(-L / 2 - 0.002, 1.18, side * (W / 2 - 0.16))
        parts.push(colorize(seamV, DARK))
      }
      const seamH = new THREE.BoxGeometry(0.015, 0.012, W - 0.32)
      seamH.translate(-L / 2 - 0.002, 0.62, 0)
      parts.push(colorize(seamH, DARK))
    } else if (classic) {
      // 横バーのメッキグリル（中央に王冠エンブレム）とグレーの前後バンパー
      const panel = new THREE.BoxGeometry(0.05, 0.26, 0.8)
      panel.translate(L / 2 + 0.005, 0.78, 0)
      parts.push(colorize(panel, ARCH))
      for (const gy of [0.69, 0.75, 0.81, 0.87]) {
        const bar = new THREE.BoxGeometry(0.02, 0.026, 0.76)
        bar.translate(L / 2 + 0.035, gy, 0)
        parts.push(colorize(bar, CHROME))
      }
      const base = new THREE.BoxGeometry(0.03, 0.03, 0.11)
      base.translate(L / 2 + 0.045, 0.755, 0)
      parts.push(colorize(base, CHROME))
      for (const dz of [-0.04, 0, 0.04]) {
        const spike = new THREE.ConeGeometry(0.018, dz === 0 ? 0.075 : 0.055, 8)
        spike.translate(L / 2 + 0.045, 0.8, dz)
        parts.push(colorize(spike, CHROME))
      }
      const GRAY = new THREE.Color(0.32, 0.33, 0.34)
      const frontBumper = new THREE.BoxGeometry(0.09, 0.24, W * 0.97)
      frontBumper.translate(L / 2 - 0.02, 0.42, 0)
      parts.push(colorize(frontBumper, GRAY))
      const rearBumper = new THREE.BoxGeometry(0.1, 0.26, W * 0.97)
      rearBumper.translate(-L / 2 + 0.03, 0.42, 0)
      parts.push(colorize(rearBumper, GRAY))
      // メッキのナンバー枠（ガーニッシュ）と暗い内側
      const frame = new THREE.BoxGeometry(0.03, 0.32, 0.56)
      frame.translate(-L / 2 - 0.005, 0.78, 0)
      parts.push(colorize(frame, CHROME))
      const inset = new THREE.BoxGeometry(0.035, 0.26, 0.48)
      inset.translate(-L / 2 - 0.01, 0.78, 0)
      parts.push(colorize(inset, ARCH))
      // 黄色いフォグランプの消灯表示（点灯時は前のレンズが覆う）
      for (const side of [-1, 1]) {
        const fogOff = new THREE.CylinderGeometry(0.05, 0.05, 0.04, 18)
        fogOff.rotateZ(Math.PI / 2)
        fogOff.translate(L / 2 + 0.01, 0.4, side * (W / 2 - 0.28))
        parts.push(colorize(fogOff, new THREE.Color(0.55, 0.38, 0.02)))
      }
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
    if (!wagon && !sport && !keiTruck && !keiVan && !offroad && !taxi && !classic && !matsu && !special && !basic && !luxury && !oneBox && !compact && !eco && !compactCar) {
      const intake = new THREE.BoxGeometry(0.05, 0.13, W * 0.72)
      intake.translate(L / 2 + 0.005, 0.36, 0)
      parts.push(colorize(intake, ARCH))
    }
    if (luxury) {
      // 片側マフラー（丸い出口、分割多め）
      const tip = new THREE.CylinderGeometry(0.05, 0.053, 0.18, 20)
      tip.rotateZ(Math.PI / 2)
      tip.translate(-L / 2 + 0.03, 0.26, 0.55)
      parts.push(colorize(tip, HUB))
      const hole = new THREE.CylinderGeometry(0.038, 0.038, 0.02, 20)
      hole.rotateZ(Math.PI / 2)
      hole.translate(-L / 2 - 0.055, 0.26, 0.55)
      parts.push(colorize(hole, ARCH))
    } else if (matsu) {
      // 左右マフラー（丸い出口、分割多め）
      for (const side of [-1, 1]) {
        const tip = new THREE.CylinderGeometry(0.045, 0.048, 0.18, 20)
        tip.rotateZ(Math.PI / 2)
        tip.translate(-L / 2 + 0.04, 0.27, side * 0.58)
        parts.push(colorize(tip, HUB))
        const hole = new THREE.CylinderGeometry(0.034, 0.034, 0.02, 20)
        hole.rotateZ(Math.PI / 2)
        hole.translate(-L / 2 - 0.045, 0.27, side * 0.58)
        parts.push(colorize(hole, ARCH))
      }
    } else if (compact) {
      // 左右マフラー（丸い出口、分割多め）
      for (const side of [-1, 1]) {
        const tip = new THREE.CylinderGeometry(0.048, 0.051, 0.18, 20)
        tip.rotateZ(Math.PI / 2)
        tip.translate(-L / 2 + 0.03, 0.25, side * 0.52)
        parts.push(colorize(tip, HUB))
        const hole = new THREE.CylinderGeometry(0.036, 0.036, 0.02, 20)
        hole.rotateZ(Math.PI / 2)
        hole.translate(-L / 2 - 0.055, 0.25, side * 0.52)
        parts.push(colorize(hole, ARCH))
      }
    } else if (eco || compactCar) {
      // 片側マフラー（丸い出口、分割多め）
      const tip = new THREE.CylinderGeometry(0.045, 0.048, 0.18, 20)
      tip.rotateZ(Math.PI / 2)
      tip.translate(-L / 2 + 0.03, 0.25, 0.5)
      parts.push(colorize(tip, HUB))
      const hole = new THREE.CylinderGeometry(0.034, 0.034, 0.02, 20)
      hole.rotateZ(Math.PI / 2)
      hole.translate(-L / 2 - 0.055, 0.25, 0.5)
      parts.push(colorize(hole, ARCH))
    } else if (special) {
      // 太いマフラー（丸い出口、分割多め）
      const tip = new THREE.CylinderGeometry(0.055, 0.058, 0.2, 20)
      tip.rotateZ(Math.PI / 2)
      tip.translate(-L / 2 + 0.02, 0.24, 0.42)
      parts.push(colorize(tip, HUB))
      const hole = new THREE.CylinderGeometry(0.042, 0.042, 0.02, 20)
      hole.rotateZ(Math.PI / 2)
      hole.translate(-L / 2 - 0.075, 0.24, 0.42)
      parts.push(colorize(hole, ARCH))
    } else if (sport) {
      // 左右4本出しマフラー（片側2本）
      for (const side of [-1, 1]) {
        for (const dz of [0.52, 0.64]) {
          const tip = new THREE.CylinderGeometry(0.042, 0.045, 0.18, 20)
          tip.rotateZ(Math.PI / 2)
          tip.translate(-L / 2 + 0.03, 0.26, side * dz)
          parts.push(colorize(tip, HUB))
          const hole = new THREE.CylinderGeometry(0.032, 0.032, 0.02, 20)
          hole.rotateZ(Math.PI / 2)
          hole.translate(-L / 2 - 0.055, 0.26, side * dz)
          parts.push(colorize(hole, ARCH))
        }
      }
    } else if (wagon) {
      // マフラー（丸い出口、分割多め。位置は従来の汎用部品どおり）
      const tip = new THREE.CylinderGeometry(0.045, 0.048, 0.16, 24)
      tip.rotateZ(Math.PI / 2)
      tip.translate(-L / 2 - 0.02, 0.24, W / 2 - 0.34)
      parts.push(colorize(tip, HUB))
      const hole = new THREE.CylinderGeometry(0.034, 0.034, 0.02, 24)
      hole.rotateZ(Math.PI / 2)
      hole.translate(-L / 2 - 0.095, 0.24, W / 2 - 0.34)
      parts.push(colorize(hole, ARCH))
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
    if (oneBox) {
      // 四角い大きなヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.24, 16, 12)
      housing.scale(0.3, 0.62, 1.05)
      housing.rotateY(side * 0.22)
      housing.translate(L / 2 - 0.02, p.lightY, side * (W / 2 - 0.26))
      parts.push(colorize(housing, ARCH))
    } else if (luxury) {
      // 細い横長ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.3, 14, 10)
      housing.scale(0.22, 0.24, 0.95)
      housing.rotateY(side * 0.38)
      housing.translate(L / 2 - 0.03, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (sport) {
      // 細く鋭い吊り目ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）。
      // 外側ほど後ろへ回り込む形に傾ける
      const housing = new THREE.SphereGeometry(0.3, 18, 12)
      housing.scale(0.22, 0.28, 0.88)
      housing.rotateY(side * 0.42)
      housing.rotateZ(0.06)
      housing.translate(L / 2 - 0.04, p.lightY, side * (W / 2 - 0.26))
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
      const housing = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 3, curveSegments: 24 })
      housing.translate(0, 0, -0.015)
      housing.rotateY(Math.PI / 2)
      housing.rotateZ(f.angle)
      housing.translate(f.x - L / 2 + f.nx * 0.006, WAGON_HEAD.y + f.ny * 0.006, side * (W / 2 - (WAGON_HEAD.z1 + WAGON_HEAD.z2) / 2))
      parts.push(colorize(housing, ARCH))
    } else if (offroad) {
      // 大きな丸目のアッシー（不点灯時も黒い丸として読み取れる）
      const housing = new THREE.CylinderGeometry(0.145, 0.145, 0.06, 24)
      housing.rotateZ(Math.PI / 2)
      housing.translate(L / 2 + 0.02, p.lightY, side * (W / 2 - 0.24))
      parts.push(colorize(housing, ARCH))
    } else if (keiVan) {
      // 縦に長い四角いヘッドライトのアッシー（不点灯時も黒い面として読み取れる）
      const housing = new THREE.BoxGeometry(0.06, 0.36, 0.3)
      housing.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.23))
      parts.push(colorize(housing, ARCH))
    } else if (keiTruck) {
      // 角ばった四角いヘッドライトのアッシー（不点灯時も黒い面として読み取れる）
      const housing = new THREE.BoxGeometry(0.06, 0.24, 0.34)
      housing.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.26))
      parts.push(colorize(housing, ARCH))
    } else if (matsu) {
      // 細い吊り目ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.3, 18, 12)
      housing.scale(0.22, 0.3, 1.0)
      housing.rotateY(side * 0.4)
      housing.rotateZ(0.05)
      housing.translate(L / 2 - 0.02, p.lightY, side * (W / 2 - 0.32))
      parts.push(colorize(housing, ARCH))
    } else if (special) {
      // 涙目型ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.24, 18, 12)
      housing.scale(0.35, 0.75, 1.05)
      housing.rotateY(side * 0.35)
      housing.rotateZ(-0.12)
      housing.translate(L / 2 - 0.04, p.lightY, side * (W / 2 - 0.26))
      parts.push(colorize(housing, ARCH))
    } else if (compact) {
      // 吊り目ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.24, 18, 12)
      housing.scale(0.32, 0.52, 0.9)
      housing.rotateY(side * 0.38)
      housing.rotateZ(0.1)
      housing.translate(L / 2 - 0.04, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (compactCar) {
      // 細い吊り目ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.25, 18, 12)
      housing.scale(0.3, 0.42, 0.95)
      housing.rotateY(side * 0.38)
      housing.rotateZ(0.08)
      housing.translate(L / 2 - 0.04, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (eco) {
      // 大きな吊り目ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.27, 18, 12)
      housing.scale(0.3, 0.55, 1.0)
      housing.rotateY(side * 0.38)
      housing.rotateZ(0.14)
      housing.translate(L / 2 - 0.05, p.lightY, side * (W / 2 - 0.3))
      parts.push(colorize(housing, ARCH))
    } else if (basic) {
      // 涙目型ヘッドライトのアッシー（球を潰した丸い形。不点灯時も黒い面として読み取れる）
      const housing = new THREE.SphereGeometry(0.22, 18, 12)
      housing.scale(0.35, 0.72, 1.0)
      housing.rotateY(side * 0.35)
      housing.rotateZ(-0.1)
      housing.translate(L / 2 - 0.04, p.lightY, side * (W / 2 - 0.26))
      parts.push(colorize(housing, ARCH))
    } else if (classic) {
      // 四角い大きなヘッドライトのアッシー（不点灯時も黒い面として読み取れる）
      const housing = new THREE.BoxGeometry(0.06, 0.2, 0.42)
      housing.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.29))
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
  // パネルライン（K14）: ドア前後縁とボンネット左右・前端の合わせ目。
  // 既存の手置き合わせ目（車種別）とは別に、ガラス位置から決まる
  // 共通位置へ細いバーを足す（両側で最大8箱=96三角形）。バス・トラックは
  // ドア位置の前提が合わないため付けない。色は PANEL_SEAM_MARK で、
  // 近距離・高画質の強調はボディマテリアル側（45〜90mフェード）。
  if (name !== 'bus' && name !== 'truck' && Number.isFinite(beltY) &&
      beltY > 0.75 && beltY < 1.3 && Number.isFinite(bPillarX)) {
    const sideZ = W / 2 - 0.04 + bevel
    const doorFrontX = glassMaxX - 0.62
    const doorRearX = glassMinX + 0.3
    for (const side of [-1, 1]) {
      const out = new THREE.Vector3(0, 0, side)
      const P = (x: number, y: number) =>
        new THREE.Vector3(x - L / 2, y, side * sideZ)
      if (doorFrontX > bPillarX + 0.2) {
        parts.push(colorize(seamBar(
          P(doorFrontX, 0.45), P(doorFrontX + 0.06, beltY - 0.04),
          0.014, 0.008, out), PANEL_SEAM_MARK))
      }
      if (doorRearX < bPillarX - 0.2) {
        parts.push(colorize(seamBar(
          P(doorRearX, 0.45), P(doorRearX - 0.04, beltY - 0.04),
          0.014, 0.008, out), PANEL_SEAM_MARK))
      }
      // ボンネット左右の合わせ目（鼻先へ向けて少し下げる）
      const bonnetX0 = glassMaxX + 0.08
      const bonnetX1 = L - 0.22
      if (bonnetX1 - bonnetX0 > 0.55 && !wagon && !oneBox && !luxury &&
          !keiVan && !keiTruck) {
        const up = new THREE.Vector3(0, 1, 0)
        parts.push(colorize(seamBar(
          new THREE.Vector3(bonnetX0 - L / 2, beltY - 0.03, side * (W / 2 - 0.2)),
          new THREE.Vector3(bonnetX1 - L / 2, beltY - 0.14, side * (W / 2 - 0.2)),
          0.014, 0.008, up), PANEL_SEAM_MARK))
        if (side > 0) {
          parts.push(colorize(seamBar(
            new THREE.Vector3(bonnetX1 - L / 2, beltY - 0.14, -(W / 2 - 0.2)),
            new THREE.Vector3(bonnetX1 - L / 2, beltY - 0.14, W / 2 - 0.2),
            0.014, 0.008, up), PANEL_SEAM_MARK))
        }
      }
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
  const disc = (r: number, x: number, y: number, z: number, c: THREE.Color, tilt = 0, seg = 22) => {
    const d = new THREE.CylinderGeometry(r, r, 0.055, seg)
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
    if (oneBox) {
      // 縦長のテールランプ（球を潰した丸い形。白い部分はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.24, 16, 12)
      tail.scale(0.3, 1.55, 0.52)
      tail.rotateY(side * -0.15)
      tail.translate(-L / 2 + 0.05, 1.06, side * (W / 2 - 0.15))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const line = new THREE.CapsuleGeometry(0.014, 0.4, 3, 8)
      line.translate(-L / 2 - 0.015, 1.14, side * (W / 2 - 0.15))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (luxury) {
      // 横に長いテールランプ（球を潰した丸い形＋層状の赤いライン3本。後端はボディライン内）
      const tail = new THREE.SphereGeometry(0.32, 14, 10)
      tail.scale(0.18, 0.34, 1.05)
      tail.rotateY(side * -0.2)
      tail.translate(-L / 2 + 0.06, 1.2, side * (W / 2 - 0.36))
      tail.deleteAttribute('uv')
      skin(tail, TAIL_SMOKE)
      for (const dy of [-0.055, 0, 0.055]) {
        const line = new THREE.CapsuleGeometry(0.013, 0.44, 3, 8)
        line.rotateX(Math.PI / 2)
        line.rotateY(side * -0.2)
        line.translate(-L / 2 - 0.005, 1.2 + dy, side * (W / 2 - 0.36))
        line.deleteAttribute('uv')
        skin(line, TAIL)
      }
    } else if (sport) {
      // 横に長いスモーク調テールランプ（球を潰した丸い形）＋赤いライン。後端はボディライン（-L/2）より内側
      const tail = new THREE.SphereGeometry(0.3, 18, 12)
      tail.scale(0.18, 0.27, 1.05)
      tail.rotateY(side * -0.18)
      tail.translate(-L / 2 + 0.12, 0.9, side * (W / 2 - 0.34))
      tail.deleteAttribute('uv')
      skin(tail, TAIL_SMOKE)
      const line = new THREE.CapsuleGeometry(0.014, 0.42, 3, 8)
      line.rotateX(Math.PI / 2)
      line.rotateY(side * -0.18)
      line.translate(-L / 2 + 0.085, 0.93, side * (W / 2 - 0.34))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (offroad) {
      // 黒バンパーの横長テールランプ（後端はバンパーの面にそろえる）
      box(0.05, 0.11, 0.28, -L / 2 - 0.015, 0.52, side * (W / 2 - 0.24), TAIL)
    } else if (keiVan) {
      // 縦長のテールランプ（下部左右。後端はボディライン内）
      box(0.05, 0.34, 0.16, -L / 2 + 0.03, 0.66, side * (W / 2 - 0.14), TAIL)
    } else if (keiTruck) {
      // アオリ下の小さな四角いテールランプ（内側が赤、外側が橙のウインカー）。
      // 後ろの面を後ろのアオリの面（後ろの端から 0.02m）にそろえ、出っ張らないようにする
      box(0.05, 0.13, 0.2, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.3), TAIL)
      box(0.05, 0.13, 0.11, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.145), new THREE.Color(0.95, 0.42, 0.02))
    } else if (matsu) {
      // 横長のテールランプ（球を潰した丸い形＋丸いモチーフの輪）
      const tail = new THREE.SphereGeometry(0.3, 18, 12)
      tail.scale(0.2, 0.28, 1.05)
      tail.rotateY(side * -0.32)
      tail.translate(-L / 2 + 0.06, 0.86, side * (W / 2 - 0.34))
      tail.deleteAttribute('uv')
      skin(tail, TAIL_SMOKE)
      const motif = new THREE.TorusGeometry(0.052, 0.014, 10, 24)
      motif.rotateY(Math.PI / 2 + side * -0.32)
      motif.translate(-L / 2 - 0.005, 0.86, side * (W / 2 - 0.42))
      motif.deleteAttribute('uv')
      skin(motif, TAIL)
      const line = new THREE.CapsuleGeometry(0.013, 0.34, 3, 8)
      line.rotateX(Math.PI / 2)
      line.rotateY(side * -0.32)
      line.translate(-L / 2 - 0.002, 0.9, side * (W / 2 - 0.32))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (special) {
      // 三角形に近いテールランプ（球を潰した丸い形。白い部分はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.22, 18, 12)
      tail.scale(0.35, 0.85, 0.75)
      tail.rotateY(side * -0.25)
      tail.rotateZ(0.18)
      tail.translate(-L / 2 + 0.05, 0.88, side * (W / 2 - 0.22))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const line = new THREE.CapsuleGeometry(0.014, 0.16, 3, 8)
      line.rotateX(Math.PI / 2)
      line.rotateY(side * -0.25)
      line.translate(-L / 2 - 0.015, 0.94, side * (W / 2 - 0.22))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (compact) {
      // 大きなテールランプ（球を潰した丸い形＋赤いライン。白い部分はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.24, 18, 12)
      tail.scale(0.32, 0.55, 0.85)
      tail.rotateY(side * -0.28)
      tail.rotateZ(0.12)
      tail.translate(-L / 2 + 0.05, 0.94, side * (W / 2 - 0.26))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const line = new THREE.CapsuleGeometry(0.015, 0.2, 3, 8)
      line.rotateX(Math.PI / 2)
      line.rotateY(side * -0.28)
      line.translate(-L / 2 - 0.02, 0.99, side * (W / 2 - 0.24))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (compactCar) {
      // 縦に長いテールランプ（球を潰した丸い形＋赤いライン。白い部分はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.23, 18, 12)
      tail.scale(0.3, 1.35, 0.55)
      tail.rotateY(side * -0.18)
      tail.translate(-L / 2 + 0.05, 1.08, side * (W / 2 - 0.17))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const line = new THREE.CapsuleGeometry(0.013, 0.42, 3, 8)
      line.translate(-L / 2 - 0.015, 1.14, side * (W / 2 - 0.17))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (eco) {
      // 縦に長いテールランプ（球を潰した丸い形。白い部分はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.22, 18, 12)
      tail.scale(0.32, 1.15, 0.62)
      tail.rotateY(side * -0.22)
      tail.rotateZ(-0.1)
      tail.translate(-L / 2 + 0.05, 0.94, side * (W / 2 - 0.2))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const line = new THREE.CapsuleGeometry(0.013, 0.3, 3, 8)
      line.rotateZ(-0.1)
      line.translate(-L / 2 - 0.015, 0.96, side * (W / 2 - 0.2))
      line.deleteAttribute('uv')
      skin(line, TAIL)
    } else if (basic) {
      // 縦に長いテールランプ（球を潰した丸い形。橙の丸いモチーフ付き。白はバックランプとして別に作る）
      const tail = new THREE.SphereGeometry(0.2, 18, 12)
      tail.scale(0.35, 1.35, 0.62)
      tail.rotateY(side * -0.2)
      tail.translate(-L / 2 + 0.05, 1.02, side * (W / 2 - 0.18))
      tail.deleteAttribute('uv')
      skin(tail, TAIL)
      const amber = new THREE.SphereGeometry(0.052, 16, 12)
      amber.scale(0.5, 1, 1)
      amber.translate(-L / 2 - 0.01, 0.94, side * (W / 2 - 0.18))
      amber.deleteAttribute('uv')
      skin(amber, new THREE.Color(0.95, 0.42, 0.02))
    } else if (classic) {
      // 縦に長いテールランプ（上から橙・白・赤の3段。白はバックランプとして別に作る）
      box(0.05, 0.12, 0.24, -L / 2 + 0.03, 1.0, side * (W / 2 - 0.17), new THREE.Color(0.95, 0.42, 0.02))
      box(0.05, 0.18, 0.24, -L / 2 + 0.03, 0.74, side * (W / 2 - 0.17), TAIL)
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
  if (!big && !round && !wagon && !sport && !keiTruck && !keiVan && !offroad && !taxi && !classic && !matsu && !special && !basic && !luxury && !oneBox && !compact && !eco && !compactCar) box(0.05, 0.045, W * 0.62, -L / 2 - 0.03, p.lightY + 0.08, 0, TAIL)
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
  if (oneBox) {
    // ハイマウントストップランプ（リアガラス上部、丸い形）。ブレーキのときだけ光る
    const hm = new THREE.CapsuleGeometry(0.02, 0.34, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.3 - L / 2, 2.08, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (luxury) {
    // ハイマウントストップランプ（ルーフスポイラーの後ろの面。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.02, 0.34, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.12 - L / 2, 1.9, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (sport) {
    // ハイマウントストップランプ（リアガラス上部内側、丸い形。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.018, 0.3, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.94 - L / 2, 1.31, 0)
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
  } else if (matsu) {
    // ハイマウントストップランプ（リアガラス上部内側、丸い形）。ブレーキのときだけ光る
    const hm = new THREE.CapsuleGeometry(0.018, 0.3, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(1.02 - L / 2, 1.36, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (special) {
    // ハイマウントストップランプ（ルーフスポイラーの後ろの面。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.02, 0.3, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.13 - L / 2, 1.5, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (compact) {
    // ハイマウントストップランプ（ルーフスポイラーの後ろの面。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.02, 0.32, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.36 - L / 2, 1.48, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (compactCar) {
    // ハイマウントストップランプ（ルーフスポイラーの後ろの面。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.02, 0.3, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.14 - L / 2, 1.71, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (eco) {
    // ハイマウントストップランプ（スポイラーの後ろの面。ブレーキのときだけ光る）
    const hm = new THREE.CapsuleGeometry(0.018, 0.3, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.1 - L / 2, 1.15, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (basic) {
    // ハイマウントストップランプ（リアガラス上部、丸い形）。ブレーキのときだけ光る
    const hm = new THREE.CapsuleGeometry(0.018, 0.28, 4, 10)
    hm.rotateX(Math.PI / 2)
    hm.translate(0.3 - L / 2, 1.43, 0)
    hm.deleteAttribute('uv')
    skin(hm, TAIL_SMOKE, 2)
  } else if (!wagon && rearGlassPts.length) {
    // ハイマウントストップランプ: リアガラスのいちばん上の真ん中（ガラスの面に沿わせる）。ブレーキのときだけ光る
    const ty = Math.max(...rearGlassPts.map(([, y]) => y))
    skin(rearSkin(rearGlassPts, rearGlassDepth, L, 0.16, bevel, 0.005, { y0: ty - 0.08, y1: ty - 0.035, corner: false, width: round ? 0.3 : 0.34, reach: 0 }), TAIL_SMOKE, 2)
  }
  const plateY = big ? 0.75 : wagon ? 0.92 : luxury ? 0.94 : oneBox ? 0.84 : sport ? 0.76 : keiTruck ? 0.52 : keiVan ? 0.66 : offroad ? 0.5 : taxi ? 0.66 : classic ? 0.78 : matsu ? 0.72 : special ? 0.42 : basic ? 0.45 : compact ? 0.5 : eco ? 0.68 : compactCar ? 0.8 : 0.55
  box(0.04, 0.17, 0.34, sport || matsu ? -L / 2 + 0.02 : luxury || oneBox ? -L / 2 - 0.01 : -L / 2 - 0.04, plateY, compactCar ? 0.22 : 0, PLATE)
  const lightsGeo = mergeGeometries(lights)!
  // バックランプ（テールランプの内側・少し下）
  lights.length = 0
  for (const side of [-1, 1]) {
    if (oneBox) {
      // テールランプ下部の白い部分（バックのときだけ見える）
      const rev = new THREE.SphereGeometry(0.06, 14, 10)
      rev.scale(0.45, 1.5, 0.85)
      rev.translate(-L / 2 - 0.01, 0.8, side * (W / 2 - 0.15))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (luxury) {
      const rev = new THREE.CapsuleGeometry(0.024, 0.14, 3, 8)
      rev.rotateX(Math.PI / 2)
      rev.rotateY(side * -0.2)
      rev.translate(-L / 2 - 0.005, 1.1, side * (W / 2 - 0.42))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (matsu) {
      const rev = new THREE.CapsuleGeometry(0.022, 0.1, 3, 8)
      rev.rotateX(Math.PI / 2)
      rev.rotateY(side * -0.32)
      rev.translate(-L / 2 - 0.002, 0.8, side * (W / 2 - 0.3))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (special) {
      // テールランプの中の白い部分（バックのときだけ見える）
      const rev = new THREE.CapsuleGeometry(0.028, 0.1, 3, 8)
      rev.rotateX(Math.PI / 2)
      rev.rotateY(side * -0.25)
      rev.translate(-L / 2 - 0.01, 0.8, side * (W / 2 - 0.24))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (compact) {
      // テールランプの中の白い部分（バックのときだけ見える）
      const rev = new THREE.CapsuleGeometry(0.028, 0.11, 3, 8)
      rev.rotateX(Math.PI / 2)
      rev.rotateY(side * -0.28)
      rev.translate(-L / 2 - 0.02, 0.84, side * (W / 2 - 0.26))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (compactCar) {
      // テールランプ下部の白い部分（バックのときだけ見える）
      const rev = new THREE.CapsuleGeometry(0.028, 0.14, 3, 8)
      rev.translate(-L / 2 - 0.015, 0.92, side * (W / 2 - 0.17))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (eco) {
      // テールランプの中の白い部分（バックのときだけ見える）
      const rev = new THREE.CapsuleGeometry(0.028, 0.16, 3, 8)
      rev.rotateZ(-0.1)
      rev.translate(-L / 2 - 0.015, 0.86, side * (W / 2 - 0.2))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (basic) {
      // テールランプ下部の白い丸いモチーフ（バックのときだけ見える）
      const rev = new THREE.SphereGeometry(0.048, 16, 12)
      rev.scale(0.5, 1, 1)
      rev.translate(-L / 2 - 0.01, 0.8, side * (W / 2 - 0.18))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    } else if (classic) box(0.05, 0.08, 0.24, -L / 2 + 0.03, 0.9, side * (W / 2 - 0.17), REVERSE)
    else if (taxi) {
      // テールランプの下の方（同じ面に少し浮かせて重ねる。バックのときだけ見える）
      if (side > 0) skin(rearSkin(p.parts[0].pts, W * p.parts[0].width - 0.08, L, 0, bevel, 0.009, { y0: 0.86, y1: 0.98, corner: true, width: 0.17, reach: 0, rearOnly: true }), REVERSE)
    } else if (offroad) box(0.05, 0.07, 0.12, -L / 2 - 0.015, 0.52, side * (W / 2 - 0.44), REVERSE)
    else if (keiVan) box(0.05, 0.1, 0.13, -L / 2 + 0.03, 0.66, side * (W / 2 - 0.3), REVERSE)
    else if (keiTruck) box(0.05, 0.09, 0.12, KT_REAR - L / 2 + 0.025, 0.55, side * (W / 2 - 0.46), REVERSE)
    else if (sport) {
      const rev = new THREE.CapsuleGeometry(0.024, 0.12, 3, 8)
      rev.rotateX(Math.PI / 2)
      rev.rotateY(side * -0.18)
      rev.translate(-L / 2 + 0.07, 0.845, side * (W / 2 - 0.48))
      rev.deleteAttribute('uv')
      skin(rev, REVERSE)
    }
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
    if (oneBox) {
      // 四角いレンズ（球を潰した丸い形）＋丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.21, 16, 12)
      lens.scale(0.28, 0.55, 0.95)
      lens.rotateY(side * 0.22)
      lens.translate(L / 2 + 0.025, p.lightY, side * (W / 2 - 0.26))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const proj = new THREE.SphereGeometry(0.062, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.06, p.lightY + 0.01, side * (W / 2 - 0.3))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (luxury) {
      // 細いLEDライン（曲線チューブ）＋丸いプロジェクター3灯
      const pts = [
        new THREE.Vector3(L / 2 + 0.035, p.lightY + 0.035, side * (W / 2 - 0.56)),
        new THREE.Vector3(L / 2 + 0.025, p.lightY + 0.04, side * (W / 2 - 0.36)),
        new THREE.Vector3(L / 2 - 0.05, p.lightY + 0.035, side * (W / 2 - 0.15)),
        new THREE.Vector3(L / 2 - 0.18, p.lightY + 0.025, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.015, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      for (const dz of [0.28, 0.4, 0.52]) {
        const proj = new THREE.SphereGeometry(0.042, 16, 12)
        proj.scale(0.55, 1, 1)
        proj.translate(L / 2 + 0.03, p.lightY - 0.025, side * (W / 2 - dz))
        proj.deleteAttribute('uv')
        lights.push(smokeAttr(colorize(proj, WHITE), false))
      }
    } else if (sport) {
      // LEDライン（曲線チューブ）＋丸いプロジェクター
      const pts = [
        new THREE.Vector3(L / 2 + 0.03, p.lightY + 0.03, side * (W / 2 - 0.56)),
        new THREE.Vector3(L / 2 + 0.015, p.lightY + 0.035, side * (W / 2 - 0.36)),
        new THREE.Vector3(L / 2 - 0.06, p.lightY + 0.03, side * (W / 2 - 0.15)),
        new THREE.Vector3(L / 2 - 0.2, p.lightY + 0.02, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.015, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      const proj = new THREE.SphereGeometry(0.05, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.02, p.lightY - 0.022, side * (W / 2 - 0.44))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (matsu) {
      // 細いLEDライン（曲線チューブ）＋丸いプロジェクター
      const pts = [
        new THREE.Vector3(L / 2 + 0.045, p.lightY + 0.03, side * (W / 2 - 0.58)),
        new THREE.Vector3(L / 2 + 0.03, p.lightY + 0.035, side * (W / 2 - 0.38)),
        new THREE.Vector3(L / 2 - 0.05, p.lightY + 0.03, side * (W / 2 - 0.16)),
        new THREE.Vector3(L / 2 - 0.18, p.lightY + 0.02, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.016, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      const proj = new THREE.SphereGeometry(0.052, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.035, p.lightY - 0.02, side * (W / 2 - 0.46))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (special) {
      // 涙目型のレンズ（球を潰した丸い形）＋丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.2, 18, 12)
      lens.scale(0.3, 0.62, 0.9)
      lens.rotateY(side * 0.35)
      lens.rotateZ(-0.12)
      lens.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.26))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const proj = new THREE.SphereGeometry(0.055, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.05, p.lightY - 0.01, side * (W / 2 - 0.3))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (compact) {
      // 吊り目型のレンズ（球を潰した丸い形）＋LEDラインと丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.2, 18, 12)
      lens.scale(0.28, 0.45, 0.82)
      lens.rotateY(side * 0.38)
      lens.rotateZ(0.1)
      lens.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.3))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const pts = [
        new THREE.Vector3(L / 2 + 0.045, p.lightY + 0.045, side * (W / 2 - 0.5)),
        new THREE.Vector3(L / 2 + 0.03, p.lightY + 0.05, side * (W / 2 - 0.34)),
        new THREE.Vector3(L / 2 - 0.04, p.lightY + 0.045, side * (W / 2 - 0.15)),
        new THREE.Vector3(L / 2 - 0.16, p.lightY + 0.035, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.014, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      const proj = new THREE.SphereGeometry(0.052, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.05, p.lightY - 0.015, side * (W / 2 - 0.34))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (compactCar) {
      // 細い吊り目型のレンズ（球を潰した丸い形）＋LEDラインと丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.21, 18, 12)
      lens.scale(0.28, 0.38, 0.88)
      lens.rotateY(side * 0.38)
      lens.rotateZ(0.08)
      lens.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.3))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const pts = [
        new THREE.Vector3(L / 2 + 0.04, p.lightY + 0.04, side * (W / 2 - 0.5)),
        new THREE.Vector3(L / 2 + 0.025, p.lightY + 0.045, side * (W / 2 - 0.34)),
        new THREE.Vector3(L / 2 - 0.04, p.lightY + 0.04, side * (W / 2 - 0.15)),
        new THREE.Vector3(L / 2 - 0.15, p.lightY + 0.03, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.013, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      const proj = new THREE.SphereGeometry(0.05, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.045, p.lightY - 0.015, side * (W / 2 - 0.34))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (eco) {
      // 大きな吊り目型のレンズ（球を潰した丸い形）＋LEDラインと丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.24, 18, 12)
      lens.scale(0.26, 0.48, 0.92)
      lens.rotateY(side * 0.38)
      lens.rotateZ(0.14)
      lens.translate(L / 2 - 0.005, p.lightY, side * (W / 2 - 0.3))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const pts = [
        new THREE.Vector3(L / 2 + 0.04, p.lightY + 0.055, side * (W / 2 - 0.52)),
        new THREE.Vector3(L / 2 + 0.025, p.lightY + 0.06, side * (W / 2 - 0.35)),
        new THREE.Vector3(L / 2 - 0.05, p.lightY + 0.055, side * (W / 2 - 0.15)),
        new THREE.Vector3(L / 2 - 0.18, p.lightY + 0.045, side * (W / 2 - 0.05)),
      ]
      const led = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.014, 7, false)
      led.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(led, WHITE), false))
      const proj = new THREE.SphereGeometry(0.055, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.045, p.lightY - 0.015, side * (W / 2 - 0.34))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (basic) {
      // 涙目型のレンズ（球を潰した丸い形）＋丸いプロジェクター
      const lens = new THREE.SphereGeometry(0.185, 18, 12)
      lens.scale(0.3, 0.6, 0.88)
      lens.rotateY(side * 0.35)
      lens.rotateZ(-0.1)
      lens.translate(L / 2 + 0.005, p.lightY, side * (W / 2 - 0.26))
      lens.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(lens, WHITE), false))
      const proj = new THREE.SphereGeometry(0.05, 16, 12)
      proj.scale(0.55, 1, 1)
      proj.translate(L / 2 + 0.05, p.lightY - 0.01, side * (W / 2 - 0.3))
      proj.deleteAttribute('uv')
      lights.push(smokeAttr(colorize(proj, WHITE), false))
    } else if (classic) {
      // 四角いレンズ（アッシーの少し前）
      box(0.05, 0.17, 0.38, L / 2 + 0.03, p.lightY, side * (W / 2 - 0.29), WHITE)
    } else if (taxi) {
      // プロジェクター＋横のライン（白く光る。色は装備側で白に固定）
      disc(0.075, L / 2 + 0.04, p.lightY, side * (W / 2 - 0.36), WHITE)
      box(0.05, 0.05, 0.16, L / 2 + 0.035, p.lightY + 0.02, side * (W / 2 - 0.18), WHITE)
    } else if (offroad) {
      // 大きな丸目レンズ（アッシーの少し前）
      disc(0.125, L / 2 + 0.045, p.lightY, side * (W / 2 - 0.24), WHITE)
    } else if (keiVan) {
      // 縦に長い四角いレンズ（アッシーの少し前。下部の橙ウインカーはボディ側）
      box(0.05, 0.3, 0.26, L / 2 + 0.03, p.lightY + 0.02, side * (W / 2 - 0.23), WHITE)
    } else if (keiTruck) {
      // 四角いレンズ（アッシーの少し前）
      box(0.05, 0.2, 0.3, L / 2 + 0.03, p.lightY, side * (W / 2 - 0.26), WHITE)
    } else if (wagon) {
      // 4灯式（片側2灯のプロジェクター）。アッシーと同じ傾きで、その少し前に置く
      const f = frontSurface(p.parts[0].pts, WAGON_HEAD.y, bevel)
      for (const zz of [WAGON_HEAD.z1, WAGON_HEAD.z2]) {
        disc(WAGON_HEAD.r, f.x - L / 2 + f.nx * 0.026, WAGON_HEAD.y + f.ny * 0.026, side * (W / 2 - zz), WHITE, f.angle, 36)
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
  const drlGeo = drlGeometryFromHeads(headsGeo, W)
  // フォグランプ（バンパーの下の方）。タクシーと軽バンはフォグランプなし（形そのものを作らない）
  lights.length = 0
  for (const side of taxi || keiVan ? [] : [-1, 1]) {
    if (oneBox) disc(0.045, L / 2 + 0.04, 0.42, side * (W / 2 - 0.2), WHITE)
    else if (luxury) disc(0.045, L / 2 + 0.045, 0.48, side * (W / 2 - 0.2), WHITE)
    else if (special) disc(0.045, L / 2 + 0.04, 0.34, side * (W / 2 - 0.22), WHITE)
    else if (compactCar) disc(0.045, L / 2 + 0.045, 0.42, side * (W / 2 - 0.22), WHITE)
    else if (eco) disc(0.045, L / 2 + 0.04, 0.37, side * (W / 2 - 0.24), WHITE)
    else if (compact) disc(0.05, L / 2 + 0.045, 0.38, side * (W / 2 - 0.24), WHITE)
    else if (basic) disc(0.036, L / 2 + 0.04, 0.35, side * (W / 2 - 0.24), WHITE)
    else if (matsu) disc(0.042, L / 2 + 0.03, 0.37, side * (W / 2 - 0.3), WHITE)
    else if (classic) disc(0.05, L / 2 + 0.035, 0.4, side * (W / 2 - 0.28), WHITE)
    else if (offroad) disc(0.055, L / 2 + 0.06, 0.5, side * (W / 2 - 0.24), WHITE)
    else if (keiTruck) disc(0.04, L / 2 + 0.035, 0.42, side * (W / 2 - 0.16), WHITE)
    else if (sport) disc(0.045, L / 2 + 0.03, 0.38, side * (W / 2 - 0.24), WHITE)
    else if (wagon) disc(0.055, L / 2 + 0.04, 0.42, side * (W / 2 - 0.14), WHITE, 0, 36)
    else if (round) disc(0.065, L / 2 + 0.075, 0.38, side * (W / 2 - 0.36), WHITE)
    else box(0.05, 0.08, 0.17, L / 2 + 0.025, big ? 0.55 : 0.36, side * (W / 2 - 0.36), WHITE)
  }
  const fogGeo = lights.length ? mergeGeometries(lights)! : emptyGeometry()
  // ウィンカー（前後の四隅。左 = -z、右 = +z。形は全車種共通の小さい橙の箱）
  const indicatorGeo = (side: number) => {
    const parts: THREE.BufferGeometry[] = []
    for (const [x, y] of [
      [L / 2 + 0.035, p.lightY],
      [-L / 2 - 0.02, p.lightY + 0.06],
    ] as const) {
      const b = new THREE.BoxGeometry(0.06, 0.09, 0.17)
      b.translate(x, y, side * (W / 2 - 0.13))
      b.deleteAttribute('uv')
      parts.push(smokeAttr(colorize(b, INDICATOR_COLOR), false))
    }
    // ドアミラーの小さいウィンカー（外側の面と前面。フェンダーミラーのクラシックセダン・タクシーと
    // ドアミラーのないバス・トラックには付けない。ハザードでも一緒に点滅する）
    if (doorMirror) {
      const outer = new THREE.BoxGeometry(0.12, 0.035, 0.015)
      outer.translate(doorMirror.x, doorMirror.y, side * (doorMirror.z + 0.115))
      outer.deleteAttribute('uv')
      parts.push(smokeAttr(colorize(outer, INDICATOR_COLOR), false))
      const front = new THREE.BoxGeometry(0.015, 0.035, 0.16)
      front.translate(doorMirror.x + 0.06, doorMirror.y, side * doorMirror.z)
      front.deleteAttribute('uv')
      parts.push(smokeAttr(colorize(front, INDICATOR_COLOR), false))
    }
    return mergeGeometries(parts)!
  }
  const indicatorsL = indicatorGeo(-1)
  const indicatorsR = indicatorGeo(1)
  if (XS !== 1) {
    // 前後だけ縮める（タクシー）。タイヤの形は縮めない
    for (const g of [reverseGeo, body, glass, rearGlass, lightsGeo, headsGeo, drlGeo, fogGeo, indicatorsL, indicatorsR]) g.scale(XS, 1, 1)
  }
  return {
    name,
    length: L * XS,
    width: W,
    reverse: reverseGeo,
    body,
    wheel: buildWheel(p.wheelR, offroad ? 0.3 : 0.26),
    rearWheel: buildWheel(p.wheelR, offroad ? 0.3 : 0.26, REAR_DRUM_MODELS.has(name)),
    rearDrum: REAR_DRUM_MODELS.has(name),
    wheelWidth: offroad ? 0.3 : 0.26,
    wheelCenters: p.wheels.flatMap((wx) =>
      [-1, 1].map((side) => ({ x: (wx - L / 2) * XS, z: side * (W / 2 - (offroad ? 0.15 : 0.11)) })),
    ),
    wheelRadius: p.wheelR,
    glass,
    rearGlass,
    lights: lightsGeo,
    heads: headsGeo,
    drl: drlGeo,
    fog: fogGeo,
    indicatorsL,
    indicatorsR,
    // マツロクは前後のふくらみが全長の端より外へ出るため、プレートもその分外へ置く
    // （従来位置では前プレートが鼻先に埋まり、後ろも一部が車体に隠れていた）
    plateRear: { x: (matsu ? -L / 2 - 0.03 : sport ? -L / 2 - 0.01 : luxury || oneBox ? -L / 2 - 0.04 : compact ? -L / 2 - 0.08 : -L / 2 - (round ? 0.13 : 0.07)) * XS, y: wagon ? 0.92 : plateY, z: compactCar ? 0.22 : undefined },
    plateFront: keiTruck || keiVan
      ? { x: L / 2 + 0.05, y: keiVan ? 0.48 : 0.5, z: 0.32 } // 軽トラ・軽バンはグリルの左寄り（車の右側）
      : { x: (L / 2 + (round ? 0.12 : wagon ? 0.11 : sport || luxury || oneBox ? 0.1 : compact ? 0.08 : matsu ? 0.09 : 0.06)) * XS, y: big ? 0.6 : wagon ? 0.47 : luxury ? 0.52 : oneBox ? 0.5 : sport ? 0.48 : taxi ? 0.66 : matsu ? 0.36 : offroad ? 0.48 : special ? 0.4 : basic ? 0.42 : compact ? 0.5 : compactCar ? 0.5 : 0.45 },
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
 * 自転車の車輪1輪（中心が原点、車軸は z 方向。回転させるため1輪ずつ置く）。
 * タイヤとリムはトーラス、スポークは細い棒16本。車のホイールと同じマテリアルで描くため
 * UV はタイヤの暗い部分の1点に固定し、色は頂点色で付ける（スポークの銀色も頂点色）
 */
function buildBicycleWheel(R: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const add = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.attributes.position.count
    const uv = new Float32Array(n * 2)
    for (let i = 0; i < n; i++) uv.set([0.32, 0.5], i * 2)
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    parts.push(colorize(g, c))
  }
  add(new THREE.TorusGeometry(R - 0.028, 0.028, 10, 40), new THREE.Color(0.045, 0.045, 0.05))
  add(new THREE.TorusGeometry(R - 0.058, 0.011, 8, 36), new THREE.Color(0.62, 0.64, 0.66))
  const spokeLen = R - 0.07
  for (let i = 0; i < 16; i++) {
    const spoke = new THREE.BoxGeometry(spokeLen, 0.004, 0.004)
    spoke.translate(spokeLen / 2 + 0.015, 0, i % 2 === 0 ? 0.012 : -0.012)
    spoke.rotateZ((i / 16) * Math.PI * 2)
    add(spoke, new THREE.Color(0.55, 0.57, 0.59))
  }
  const hub = new THREE.CylinderGeometry(0.026, 0.026, 0.075, 12)
  hub.rotateX(Math.PI / 2)
  add(hub, new THREE.Color(0.5, 0.52, 0.54))
  return mergeGeometries(parts)!
}

/**
 * 自転車（ライダー付き）。sport = false はママチャリ（前かご・後ろの荷台・泥よけ・
 * ステップスルーの曲がったダウンチューブ、ライダーは上体を起こして乗る）、
 * true はスポーツ自転車（ダイヤモンドフレーム・ドロップハンドル、ライダーは前傾で
 * ヘルメット着用）。フレームとヘルメット・帽子は塗装色（BODY = インスタンスの色で
 * ランダムに変わる）、服は暗い色にして塗装色に染まる影響を小さくしている
 * （バイクのライダーと同じ考え方）。
 *
 * 三角形数は1台あたり数千程度に抑える。車両の恒久ルールは「ハイポリゴン＋丸みで
 * 2万程度」だが、自転車 MOB は台数が多く細いチューブ主体のため、分割を増やしても
 * 見た目の改善が小さく頂点処理だけが増える。丸みはカプセル・球・トーラス・
 * 円柱の丸いパーツで確保する。
 * 横から見た形を、後ろの端 = 0、前の端 = 全長 の位置で書いている。
 */
function createBicycle(sport: boolean): CarGeometry {
  const name = sport ? 'sport-bicycle' : 'mamachari'
  const L = DIMS[name].length
  const X = (x: number) => x - L / 2
  const parts: THREE.BufferGeometry[] = []
  // ペダリング（P11）用の印。aPedal = [左右(±1), 重み0..1, 種別, BBのx]。
  // 種別1=脚（重みは股関節0→足1）、2=クランク・ペダル（BB中心に剛体回転）、
  // 0=動かない。変形はボディ材質の頂点シェーダーが行う
  type PedalTag = { side: number; kind: number; w0: number; w1: number }
  const add = (g: THREE.BufferGeometry, c: THREE.Color, list = parts, tag?: PedalTag & { ax: number; ay: number; bx: number; by: number }) => {
    g.deleteAttribute('uv')
    const pos = g.attributes.position
    const pedal = new Float32Array(pos.count * 4)
    if (tag) {
      const ax = X(tag.ax), bx = X(tag.bx)
      const dx = bx - ax, dy = tag.by - tag.ay
      const len2 = dx * dx + dy * dy || 1
      for (let i = 0; i < pos.count; i++) {
        const t = Math.min(1, Math.max(0,
          ((pos.getX(i) - ax) * dx + (pos.getY(i) - tag.ay) * dy) / len2))
        pedal.set([tag.side, tag.w0 + (tag.w1 - tag.w0) * t, tag.kind, X(bb[0])], i * 4)
      }
    }
    g.setAttribute('aPedal', new THREE.BufferAttribute(pedal, 4))
    list.push(colorize(g, c))
  }
  const SKIN = new THREE.Color(0.52, 0.36, 0.27)
  const COAT = new THREE.Color(0.09, 0.1, 0.15)
  const JERSEY = new THREE.Color(0.05, 0.11, 0.12)
  const SLACKS = new THREE.Color(0.15, 0.15, 0.17)
  const BLACK = new THREE.Color(0.05, 0.05, 0.055)
  const BASKET = new THREE.Color(0.16, 0.16, 0.17)
  /** 2点を結ぶ丸い棒（フレームのチューブ・スポーク以外の細部） */
  const tube = (
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    r: number, c: THREE.Color, seg = 10, tag?: PedalTag,
  ) => {
    const a = new THREE.Vector3(X(ax), ay, az)
    const b = new THREE.Vector3(X(bx), by, bz)
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = dir.length()
    const g = new THREE.CylinderGeometry(r, r, len, seg)
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()))
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
    add(g, c, parts, tag && { ...tag, ax, ay, bx, by })
  }
  /** 2点を結ぶカプセル（ライダーの腕・脚・胴） */
  const limb = (
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    r: number, c: THREE.Color, tag?: PedalTag,
  ) => {
    const a = new THREE.Vector3(X(ax), ay, az)
    const b = new THREE.Vector3(X(bx), by, bz)
    const dir = new THREE.Vector3().subVectors(b, a)
    const len = Math.max(dir.length() - r, 0.02)
    const g = new THREE.CapsuleGeometry(r, len, 6, 12)
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()))
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2)
    add(g, c, parts, tag && { ...tag, ax, ay, bx, by })
  }
  const ball = (x: number, y: number, z: number, rx: number, ry: number, rz: number, c: THREE.Color) => {
    const g = new THREE.SphereGeometry(1, 18, 12)
    g.scale(rx, ry, rz)
    g.translate(X(x), y, z)
    add(g, c)
  }
  const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color, rotZ = 0, tag?: PedalTag) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    if (rotZ) b.rotateZ(rotZ)
    b.translate(X(x), y, z)
    add(b, c, parts, tag && { ...tag, ax: x, ay: y, bx: x, by: y })
  }

  const R = sport ? 0.35 : 0.34
  const rear = sport ? 0.34 : 0.35
  const front = sport ? 1.42 : 1.5
  const bb: [number, number] = sport ? [0.76, 0.3] : [0.8, 0.32]
  const seatTop: [number, number] = sport ? [0.6, 0.94] : [0.63, 0.9]
  const headTop: [number, number] = sport ? [1.32, 0.96] : [1.4, 0.98]
  const headBot: [number, number] = sport ? [1.36, 0.84] : [1.44, 0.86]

  // ---- フレーム ----
  tube(bb[0], bb[1], 0, seatTop[0], seatTop[1], 0, 0.025, BODY) // シートチューブ
  tube(headBot[0], headBot[1], 0, headTop[0], headTop[1], 0, 0.028, BODY) // ヘッドチューブ
  for (const side of [-1, 1]) {
    tube(rear, R, side * 0.045, bb[0], bb[1], side * 0.03, 0.014, BODY, 8) // チェーンステー
    tube(rear, R, side * 0.04, seatTop[0], seatTop[1] - 0.04, side * 0.02, 0.013, BODY, 8) // シートステー
    tube(front, R, side * 0.04, headBot[0], headBot[1], side * 0.025, 0.016, BODY, 8) // フロントフォーク
  }
  if (sport) {
    tube(seatTop[0], seatTop[1], 0, headTop[0], headTop[1], 0, 0.026, BODY) // トップチューブ
    tube(bb[0], bb[1], 0, headBot[0], headBot[1], 0, 0.032, BODY) // ダウンチューブ
    // ボトル（ダウンチューブの上）
    limb(0.98, 0.52, 0, 1.1, 0.64, 0, 0.037, BODY)
    tube(1.1, 0.64, 0, 1.13, 0.68, 0, 0.02, BLACK, 8)
  } else {
    // ステップスルー: 低く曲がったダウンチューブ2本
    const curve: [number, number][] = [[1.43, 0.9], [1.24, 0.64], [1.02, 0.44], [bb[0], bb[1]]]
    const curve2: [number, number][] = [[1.41, 0.97], [1.2, 0.74], [0.98, 0.54], [bb[0] + 0.02, bb[1] + 0.04]]
    for (const pts of [curve, curve2])
      for (let i = 0; i < pts.length - 1; i++)
        tube(pts[i][0], pts[i][1], 0, pts[i + 1][0], pts[i + 1][1], 0, 0.024, BODY)
    // 泥よけ（前後輪の上。塗装色）
    for (const wx of [rear, front]) {
      const guard = new THREE.TorusGeometry(R + 0.035, 0.016, 8, 24, 2.3)
      guard.rotateZ(Math.PI / 2 - 1.15)
      guard.scale(1, 1, 2.2)
      guard.translate(X(wx), R, 0)
      add(guard, BODY)
    }
    // チェーンカバー（右側）
    ball(0.57, 0.34, 0.055, 0.29, 0.1, 0.016, METAL)
    // 後ろの荷台
    box(0.44, 0.018, 0.27, 0.34, 0.74, 0, BASKET)
    for (const side of [-1, 1]) {
      tube(0.16, 0.74, side * 0.11, rear, R, side * 0.05, 0.01, METAL, 6)
      tube(0.52, 0.74, side * 0.11, seatTop[0], seatTop[1] - 0.1, side * 0.03, 0.01, METAL, 6)
    }
    // 前かご（底・前後左右の板と、前面の縦の格子）
    box(0.3, 0.02, 0.34, 1.62, 0.66, 0, BASKET)
    box(0.02, 0.27, 0.34, 1.78, 0.79, 0, BASKET)
    box(0.02, 0.27, 0.34, 1.47, 0.79, 0, BASKET)
    for (const side of [-1, 1]) box(0.3, 0.27, 0.02, 1.62, 0.79, side * 0.17, BASKET)
    for (let i = -2; i <= 2; i++) box(0.012, 0.27, 0.018, 1.795, 0.79, i * 0.07, METAL)
    box(0.34, 0.02, 0.38, 1.62, 0.93, 0, METAL) // かごの縁
    tube(1.5, 0.7, 0, headBot[0], headBot[1], 0, 0.012, METAL, 6)
  }
  // シートポストとサドル
  tube(seatTop[0], seatTop[1], 0, seatTop[0] - 0.03, seatTop[1] + 0.08, 0, 0.016, METAL, 8)
  if (sport) ball(0.56, 1.03, 0, 0.14, 0.032, 0.055, BLACK)
  else ball(0.57, 1.0, 0, 0.13, 0.04, 0.095, new THREE.Color(0.12, 0.08, 0.06))
  // ハンドル
  if (sport) {
    tube(headTop[0], headTop[1], 0, 1.38, 1.0, 0, 0.018, BLACK, 8) // ステム
    tube(1.38, 1.0, -0.2, 1.38, 1.0, 0.2, 0.016, BLACK, 8)
    for (const side of [-1, 1]) {
      // ドロップ（前へ出て下へ巻く）
      tube(1.38, 1.0, side * 0.2, 1.47, 0.96, side * 0.2, 0.016, BLACK, 8)
      tube(1.47, 0.96, side * 0.2, 1.47, 0.85, side * 0.2, 0.016, BLACK, 8)
      tube(1.47, 0.85, side * 0.2, 1.39, 0.82, side * 0.2, 0.016, BLACK, 8)
    }
  } else {
    tube(headTop[0], headTop[1], 0, 1.36, 1.08, 0, 0.018, METAL, 8) // ステム
    for (const side of [-1, 1]) {
      tube(1.36, 1.08, 0, 1.34, 1.09, side * 0.16, 0.014, METAL, 8)
      tube(1.34, 1.09, side * 0.16, 1.27, 1.08, side * 0.27, 0.02, BLACK, 8) // グリップ
    }
    ball(1.38, 1.11, 0.08, 0.025, 0.018, 0.025, METAL) // ベル
  }
  // クランクとペダル（左右で前後逆）
  const ring = new THREE.CylinderGeometry(0.085, 0.085, 0.018, 20)
  ring.rotateX(Math.PI / 2)
  ring.translate(X(bb[0]), bb[1], 0.045)
  add(ring, ENGINE)
  const pedalR: [number, number, number] = sport ? [0.88, 0.2, 0.14] : [0.92, 0.24, 0.15]
  const pedalL: [number, number, number] = sport ? [0.64, 0.42, -0.14] : [0.68, 0.44, -0.15]
  tube(bb[0], bb[1], 0.06, pedalR[0], pedalR[1], pedalR[2], 0.014, METAL, 6, { side: 1, kind: 2, w0: 1, w1: 1 })
  tube(bb[0], bb[1], -0.06, pedalL[0], pedalL[1], pedalL[2], 0.014, METAL, 6, { side: -1, kind: 2, w0: 1, w1: 1 })
  box(0.16, 0.025, 0.09, pedalR[0], pedalR[1] - 0.02, pedalR[2], BLACK, 0, { side: 1, kind: 2, w0: 1, w1: 1 })
  box(0.16, 0.025, 0.09, pedalL[0], pedalL[1] - 0.02, pedalL[2], BLACK, 0, { side: -1, kind: 2, w0: 1, w1: 1 })

  // ---- ライダー ----
  if (sport) {
    limb(0.6, 1.06, 0, 1.02, 1.3, 0, 0.14, JERSEY) // 胴（前傾）
    ball(0.6, 1.06, 0, 0.15, 0.13, 0.15, BLACK) // 腰（レーパン）
    ball(1.02, 1.3, 0, 0.12, 0.1, 0.19, JERSEY) // 肩
    ball(1.2, 1.42, 0, 0.1, 0.105, 0.095, SKIN) // 頭
    ball(1.17, 1.48, 0, 0.15, 0.085, 0.11, BODY) // ヘルメット（フレームと同じ色）
    box(0.05, 0.045, 0.16, 1.29, 1.43, 0, BLACK) // サングラス
    for (const side of [-1, 1]) {
      limb(1.0, 1.28, side * 0.18, 1.22, 1.06, side * 0.21, 0.05, JERSEY) // 上腕
      limb(1.22, 1.06, side * 0.21, 1.45, 0.95, side * 0.2, 0.042, SKIN) // 前腕
      ball(1.46, 0.95, side * 0.2, 0.045, 0.04, 0.045, SKIN) // 手
    }
    limb(0.6, 1.02, 0.1, 0.9, 0.72, 0.14, 0.075, BLACK, { side: 1, kind: 1, w0: 0, w1: 0.55 })
    limb(0.9, 0.72, 0.14, pedalR[0], pedalR[1] + 0.05, pedalR[2], 0.05, SKIN, { side: 1, kind: 1, w0: 0.55, w1: 1 })
    limb(0.6, 1.02, -0.1, 0.84, 0.78, -0.14, 0.075, BLACK, { side: -1, kind: 1, w0: 0, w1: 0.55 })
    limb(0.84, 0.78, -0.14, pedalL[0], pedalL[1] + 0.05, pedalL[2], 0.05, SKIN, { side: -1, kind: 1, w0: 0.55, w1: 1 })
    box(0.2, 0.05, 0.08, pedalR[0] + 0.02, pedalR[1] + 0.03, pedalR[2], BLACK, 0, { side: 1, kind: 1, w0: 1, w1: 1 })
    box(0.2, 0.05, 0.08, pedalL[0] + 0.02, pedalL[1] + 0.03, pedalL[2], BLACK, 0, { side: -1, kind: 1, w0: 1, w1: 1 })
  } else {
    limb(0.62, 1.04, 0, 0.8, 1.42, 0, 0.145, COAT) // 胴（上体を起こす）
    ball(0.62, 1.03, 0, 0.16, 0.13, 0.15, COAT) // 腰
    const skirt = new THREE.CylinderGeometry(0.15, 0.22, 0.3, 16)
    skirt.scale(1, 1, 0.85)
    skirt.translate(X(0.63), 0.92, 0)
    add(skirt, COAT) // コートの裾
    ball(0.8, 1.42, 0, 0.12, 0.1, 0.19, COAT) // 肩
    ball(0.86, 1.6, 0, 0.105, 0.11, 0.1, SKIN) // 頭
    ball(0.84, 1.67, 0, 0.115, 0.07, 0.115, BODY) // 帽子（フレームと同じ色）
    box(0.1, 0.015, 0.13, 0.96, 1.65, 0, BODY) // 帽子のつば
    for (const side of [-1, 1]) {
      limb(0.8, 1.4, side * 0.19, 1.05, 1.19, side * 0.26, 0.052, COAT)
      limb(1.05, 1.19, side * 0.26, 1.28, 1.09, side * 0.27, 0.045, COAT)
      ball(1.29, 1.08, side * 0.27, 0.042, 0.038, 0.042, SKIN)
    }
    limb(0.62, 1.0, 0.1, 0.88, 0.68, 0.14, 0.07, SLACKS, { side: 1, kind: 1, w0: 0, w1: 0.55 })
    limb(0.88, 0.68, 0.14, pedalR[0], pedalR[1] + 0.05, pedalR[2], 0.052, SLACKS, { side: 1, kind: 1, w0: 0.55, w1: 1 })
    limb(0.62, 1.0, -0.1, 0.83, 0.75, -0.14, 0.07, SLACKS, { side: -1, kind: 1, w0: 0, w1: 0.55 })
    limb(0.83, 0.75, -0.14, pedalL[0], pedalL[1] + 0.05, pedalL[2], 0.052, SLACKS, { side: -1, kind: 1, w0: 0.55, w1: 1 })
    box(0.2, 0.05, 0.085, pedalR[0] + 0.02, pedalR[1] + 0.03, pedalR[2], BLACK, 0, { side: 1, kind: 1, w0: 1, w1: 1 })
    box(0.2, 0.05, 0.085, pedalL[0] + 0.02, pedalL[1] + 0.03, pedalL[2], BLACK, 0, { side: -1, kind: 1, w0: 1, w1: 1 })
  }
  const body = mergeGeometries(parts)!

  // ---- ライト（前は夜だけ heads で光り、後ろは赤い反射板） ----
  const lights: THREE.BufferGeometry[] = []
  const lamp = (sx: number, sy: number, sz: number, x: number, y: number, c: THREE.Color, list: THREE.BufferGeometry[]) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    b.translate(X(x), y, 0)
    b.deleteAttribute('uv')
    list.push(colorize(b, c))
  }
  lamp(0.03, 0.06, 0.09, sport ? 0.42 : 0.11, sport ? 0.92 : 0.74, TAIL, lights)
  const lightsGeo = mergeGeometries(lights)!
  const heads: THREE.BufferGeometry[] = []
  lamp(0.05, 0.07, 0.09, sport ? 1.42 : 1.52, sport ? 0.9 : 0.82, WHITE, heads)
  const headsGeo = mergeGeometries(heads)!

  const wheel = buildBicycleWheel(R)
  return {
    name,
    length: L,
    width: DIMS[name].width,
    reverse: emptyGeometry(),
    body,
    wheel,
    rearWheel: wheel,
    rearDrum: false,
    wheelWidth: 0.06,
    wheelCenters: [
      { x: X(rear), z: 0 },
      { x: X(front), z: 0 },
    ],
    wheelRadius: R,
    glass: emptyGeometry(),
    rearGlass: emptyGeometry(),
    lights: lightsGeo,
    heads: headsGeo,
    drl: emptyGeometry(),
    fog: emptyGeometry(),
    indicatorsL: emptyGeometry(),
    indicatorsR: emptyGeometry(),
    plateRear: { x: X(0.05), y: 0.6 },
    plateFront: null,
    plateScale: 0.6,
    leans: true,
  }
}

/**
 * バイク（ライダー付き）。400cc〜750cc のスーパースポーツ（フルカウル・セパレートハンドル・
 * 倒立フォーク・片持ち風のスイングアーム・サイドマフラー）を手本にしたハイポリゴンのモデル。
 * 全長 2.1m・軸距 1.42m・シート高 0.83m・ハンドル高さ 1.0m 前後（実車の CBR600RR・YZF-R6・
 * ZX-6R・Ninja 400 あたりの寸法）。ライダーはタンクに伏せた前傾姿勢。
 * 横から見た位置は、後ろの端 = 0、前の端 = 2.1 で書いている（X で中心からの位置に直す）。
 * カウルは断面（スーパー楕円）を前後に並べて滑らかにつないだ「ロフト」で作る。
 */
function createBike(): CarGeometry {
  const L = DIMS.bike.length
  const X = (x: number) => x - L / 2 // 後ろの端からの位置 → 中心からの位置
  const parts: THREE.BufferGeometry[] = []
  const glassParts: THREE.BufferGeometry[] = []
  const add = (g: THREE.BufferGeometry, c: THREE.Color, list = parts) => {
    if (g.attributes.uv) g.deleteAttribute('uv')
    if (!g.attributes.normal) g.computeVertexNormals()
    list.push(colorize(g, c))
  }
  const CARBON = new THREE.Color(0.035, 0.035, 0.04)
  // 倒立フォークのアウターチューブ（金属判定の色以外は樹脂として 0.55 倍に沈むので明るめに置く）
  const GOLD = new THREE.Color(1, 0.78, 0.3)
  // 銀の部品はボディのシェーダーが金属として映り込みを付ける色（METAL）にする
  const SILVER = METAL
  const RED_SUIT = new THREE.Color(0.5, 0.04, 0.04)

  /** 断面（スーパー楕円）の並び。x の順に並べる */
  type Station = {
    x: number
    /** 上端・下端の高さ */
    top: number
    bot: number
    /** 半幅 */
    hw: number
    /** 角の丸さ（2 = 楕円、大きいほど四角に近い） */
    p?: number
  }
  /**
   * 断面を前後に並べて滑らかにつないだ形（ロフト）。間は Catmull-Rom で補間し、
   * 両端はふたをする。sub = 区間ごとの分割数、seg = 断面の周の分割数
   */
  const loft = (st: Station[], seg = 40, sub = 6, z0 = 0): THREE.BufferGeometry => {
    const keys = ['x', 'top', 'bot', 'hw', 'p'] as const
    const val = (s: Station, k: (typeof keys)[number]) => (k === 'p' ? (s.p ?? 2.4) : s[k])
    const rows: Station[] = []
    for (let i = 0; i < st.length - 1; i++) {
      const p0 = st[Math.max(0, i - 1)], p1 = st[i], p2 = st[i + 1], p3 = st[Math.min(st.length - 1, i + 2)]
      for (let j = 0; j < sub; j++) {
        const t = j / sub, t2 = t * t, t3 = t2 * t
        const r = {} as Record<(typeof keys)[number], number>
        for (const k of keys) {
          const a = val(p0, k), b = val(p1, k), c = val(p2, k), d = val(p3, k)
          r[k] = 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
        }
        rows.push({ x: r.x, top: r.top, bot: Math.min(r.bot, r.top - 0.005), hw: Math.max(0.004, r.hw), p: Math.max(2, r.p) })
      }
    }
    rows.push(st[st.length - 1])
    const pos: number[] = []
    const idx: number[] = []
    for (const r of rows) {
      const yc = (r.top + r.bot) / 2, hh = (r.top - r.bot) / 2, e = 2 / (r.p ?? 2.4)
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2
        const c = Math.cos(a), s = Math.sin(a)
        pos.push(X(r.x), yc + hh * Math.sign(s) * Math.abs(s) ** e, z0 + r.hw * Math.sign(c) * Math.abs(c) ** e)
      }
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let k = 0; k < seg; k++) {
        const a = i * seg + k, b = i * seg + ((k + 1) % seg), c = a + seg, d = b + seg
        idx.push(a, c, b, b, c, d)
      }
    }
    // 両端のふた
    for (const [ri, flip] of [[0, true], [rows.length - 1, false]] as const) {
      const r = rows[ri]
      const ci = pos.length / 3
      pos.push(X(r.x), (r.top + r.bot) / 2, z0)
      for (let k = 0; k < seg; k++) {
        const a = ri * seg + k, b = ri * seg + ((k + 1) % seg)
        if (flip) idx.push(ci, a, b)
        else idx.push(ci, b, a)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g
  }
  /** 2点を結ぶ丸棒（カプセル）。a・b は [後ろからの x, 高さ, 横] */
  const rod = (a: [number, number, number], b: [number, number, number], r: number, c: THREE.Color, capsule = true, radial = 16) => {
    const va = new THREE.Vector3(X(a[0]), a[1], a[2])
    const vb = new THREE.Vector3(X(b[0]), b[1], b[2])
    const len = va.distanceTo(vb)
    const g = capsule ? new THREE.CapsuleGeometry(r, Math.max(0.001, len), 4, radial) : new THREE.CylinderGeometry(r, r, len, radial, 1)
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()))
    g.translate((va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2)
    add(g, c)
  }
  /** 楕円体（半径 rx・ry・rz、x・y・z は後ろからの位置） */
  const blob = (x: number, y: number, z: number, rx: number, ry: number, rz: number, c: THREE.Color, list = parts, w = 14, h = 10) => {
    const g = new THREE.SphereGeometry(1, w, h)
    g.scale(rx, ry, rz)
    g.translate(X(x), y, z)
    add(g, c, list)
  }
  /** 角の丸い箱 */
  const rbox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color, r = 0.03) => {
    const g = new RoundedBoxGeometry(sx, sy, sz, 2, r)
    g.translate(X(x), y, z)
    add(g, c)
  }

  // ---- タイヤ（buildWheel で別に作る。前 120/70・後 180/55 の幅の違い） ----
  const R = 0.31
  const REAR = 0.36
  const FRONT = 1.78
  const AY = R + WHEEL_LIFT // 車軸の高さ

  // ---- フルカウル（車体色）: 鼻先からサイドカウルまで。下の縁は前から後ろへほぼまっすぐ下がる ----
  add(
    loft([
      { x: 1.0, top: 0.88, bot: 0.56, hw: 0.16, p: 3 },
      { x: 1.15, top: 0.92, bot: 0.43, hw: 0.19, p: 3.2 },
      { x: 1.32, top: 0.95, bot: 0.41, hw: 0.205, p: 3.2 },
      { x: 1.46, top: 0.98, bot: 0.47, hw: 0.2, p: 3 },
      { x: 1.56, top: 1.0, bot: 0.68, hw: 0.18, p: 2.7 },
      { x: 1.7, top: 1.0, bot: 0.76, hw: 0.15, p: 2.5 },
      { x: 1.84, top: 0.97, bot: 0.79, hw: 0.115, p: 2.3 },
      { x: 1.95, top: 0.93, bot: 0.81, hw: 0.075, p: 2.1 },
      { x: 2.03, top: 0.885, bot: 0.84, hw: 0.025, p: 2 },
    ], 40, 6),
    BODY,
  )
  // アンダーカウル（エンジンの下を包む舟形。黒）
  add(
    loft([
      { x: 0.98, top: 0.52, bot: 0.4, hw: 0.08, p: 2.6 },
      { x: 1.1, top: 0.5, bot: 0.3, hw: 0.12, p: 2.8 },
      { x: 1.3, top: 0.5, bot: 0.31, hw: 0.13, p: 2.8 },
      { x: 1.44, top: 0.52, bot: 0.4, hw: 0.11, p: 2.6 },
    ], 28, 5),
    CARBON,
  )
  // カウルの下側のラジエーター・エンジン（サイドカウルの開口から見える黒い部分）
  rbox(0.42, 0.26, 0.3, 1.18, 0.52, 0, ENGINE, 0.05)
  rbox(0.08, 0.3, 0.34, 1.42, 0.7, 0, CARBON, 0.03) // ラジエーター
  // ---- 燃料タンク（車体色。ライダーの胸の下でふくらむ） ----
  add(
    loft([
      { x: 0.92, top: 0.9, bot: 0.8, hw: 0.13, p: 2.2 },
      { x: 1.04, top: 1.02, bot: 0.8, hw: 0.17, p: 2.3 },
      { x: 1.2, top: 1.09, bot: 0.82, hw: 0.19, p: 2.4 },
      { x: 1.36, top: 1.08, bot: 0.84, hw: 0.18, p: 2.4 },
      { x: 1.5, top: 1.02, bot: 0.86, hw: 0.14, p: 2.2 },
      { x: 1.56, top: 0.97, bot: 0.88, hw: 0.1, p: 2 },
    ], 32, 5),
    BODY,
  )
  // ---- シート（黒）とシングルシートカウル風のテール（車体色。後ろへ跳ね上がる） ----
  add(
    loft([
      { x: 0.55, top: 0.87, bot: 0.8, hw: 0.08, p: 2.4 },
      { x: 0.66, top: 0.86, bot: 0.78, hw: 0.12, p: 2.6 },
      { x: 0.82, top: 0.84, bot: 0.76, hw: 0.14, p: 2.8 },
      { x: 0.96, top: 0.85, bot: 0.78, hw: 0.13, p: 2.6 },
    ], 32, 6),
    DARK,
  )
  add(
    loft([
      { x: 0.03, top: 0.99, bot: 0.93, hw: 0.03, p: 2 },
      { x: 0.15, top: 0.98, bot: 0.88, hw: 0.065, p: 2.2 },
      { x: 0.35, top: 0.95, bot: 0.82, hw: 0.09, p: 2.4 },
      { x: 0.55, top: 0.9, bot: 0.78, hw: 0.11, p: 2.5 },
      { x: 0.75, top: 0.86, bot: 0.76, hw: 0.115, p: 2.4 },
    ], 32, 6),
    BODY,
  )
  // ---- スクリーン（スモークのガラス）。カウルの上端から立ち上がる曲面 ----
  add(
    loft([
      { x: 1.58, top: 1.11, bot: 1.0, hw: 0.1, p: 2.2 },
      { x: 1.66, top: 1.1, bot: 1.0, hw: 0.12, p: 2.4 },
      { x: 1.76, top: 1.06, bot: 0.99, hw: 0.125, p: 2.4 },
      { x: 1.86, top: 0.99, bot: 0.96, hw: 0.1, p: 2.2 },
    ], 32, 6),
    GLASS,
    glassParts,
  )
  // ---- ミラー（カウルから生える） ----
  for (const s of [-1, 1]) {
    rod([1.72, 1.0, s * 0.15], [1.7, 1.06, s * 0.22], 0.008, CARBON, false, 8)
    blob(1.69, 1.07, s * 0.245, 0.03, 0.028, 0.055, CARBON, parts, 16, 10)
  }
  // ---- フロントまわり: 倒立フォーク（金色のアウター＋銀のインナー）・フロントフェンダー・クリップオン ----
  const rake = 0.42 // キャスター角（約24度。上ほど後ろ）
  const forkTop = (h: number): [number, number] => [FRONT - Math.sin(rake) * h, AY + Math.cos(rake) * h]
  for (const s of [-1, 1]) {
    const z = s * 0.1
    const [mx, my] = forkTop(0.26)
    const [tx, ty] = forkTop(0.72)
    rod([FRONT, AY, z], [mx, my, z], 0.022, SILVER, false, 16)
    rod([mx, my, z], [tx, ty, z], 0.03, GOLD, false, 20)
    // セパレートハンドル（トップブリッジの下から横へ・やや下向き）
    rod([tx - 0.02, ty - 0.03, s * 0.12], [tx - 0.1, ty - 0.07, s * 0.33], 0.014, CARBON)
    blob(tx - 0.11, ty - 0.075, s * 0.35, 0.02, 0.02, 0.05, DARK, parts, 12, 8) // グリップの端
    // ブレーキキャリパー（ラジアルマウント。ディスクの後ろ上）
    rbox(0.07, 0.11, 0.035, FRONT - 0.13, AY + 0.1, s * 0.085, GOLD, 0.012)
  }
  const [bx, by] = forkTop(0.72)
  rbox(0.1, 0.03, 0.26, bx, by + 0.01, 0, SILVER, 0.012) // トップブリッジ
  // フロントフェンダー（タイヤの上の細い弧）
  {
    // 円柱の向きを横（z）にしたとき、角度 π が真上になる。真上を中心に約110度の弧
    const g = new THREE.CylinderGeometry(R + 0.035, R + 0.035, 0.12, 32, 1, true, 0.69 * Math.PI, 0.62 * Math.PI)
    g.rotateX(Math.PI / 2)
    g.rotateZ(-0.12)
    g.translate(X(FRONT), AY, 0)
    add(g, BODY)
  }
  // ---- リア: スイングアーム（銀）・チェーン側・リアサス・リアフェンダー（ナンバー台） ----
  const pivot: [number, number] = [1.0, 0.5]
  for (const s of [-1, 1]) {
    add(
      loft([
        { x: REAR - 0.03, top: AY + 0.04, bot: AY - 0.04, hw: 0.018, p: 3 },
        { x: (REAR + pivot[0]) / 2, top: (AY + pivot[1]) / 2 + 0.07, bot: (AY + pivot[1]) / 2 - 0.05, hw: 0.025, p: 3 },
        { x: pivot[0], top: pivot[1] + 0.06, bot: pivot[1] - 0.05, hw: 0.025, p: 3 },
      ], 16, 6, s * 0.115),
      SILVER,
    )
  }
  rod([0.82, 0.48, 0], [0.98, 0.82, 0], 0.035, new THREE.Color(0.75, 0.12, 0.05)) // リアサス（赤いスプリング）
  rod([0.08, 0.86, 0], [0.04, 0.6, 0], 0.025, CARBON) // ナンバー台のステー
  // ---- マフラー（右側に跳ね上げたショートマフラー。エキパイはカウルの下から） ----
  rod([1.5, 0.42, 0.08], [1.05, 0.3, 0.14], 0.03, SILVER, true, 16)
  rod([1.05, 0.3, 0.14], [0.78, 0.42, 0.17], 0.034, SILVER, true, 16)
  {
    const g = new THREE.CylinderGeometry(0.06, 0.07, 0.36, 28, 1)
    g.rotateZ(Math.PI / 2 - 0.42)
    g.translate(X(0.58), 0.52, 0.17)
    add(g, new THREE.Color(0.2, 0.2, 0.22))
    blob(0.42, 0.59, 0.17, 0.02, 0.05, 0.05, CARBON, parts, 16, 10) // 出口
  }
  // ---- ステップ（足を乗せる棒） ----
  for (const s of [-1, 1]) rod([0.74, 0.48, s * 0.15], [0.74, 0.48, s * 0.23], 0.012, SILVER, true, 10)

  // ---- ライダー（タンクに伏せたレース姿勢。革つなぎとフルフェイスのヘルメット） ----
  const SUIT = JACKET
  // 胴（腰からタンクの上の肩まで）
  add(
    loft([
      { x: 0.66, top: 1.02, bot: 0.84, hw: 0.15, p: 2.2 },
      { x: 0.8, top: 1.16, bot: 0.9, hw: 0.17, p: 2.2 },
      { x: 0.98, top: 1.26, bot: 1.0, hw: 0.19, p: 2.3 },
      { x: 1.14, top: 1.3, bot: 1.09, hw: 0.2, p: 2.3 },
      { x: 1.24, top: 1.28, bot: 1.13, hw: 0.17, p: 2.2 },
    ], 32, 6),
    SUIT,
  )
  // 背中のこぶ（つなぎのエアロハンプ）
  blob(0.84, 1.18, 0, 0.12, 0.05, 0.08, RED_SUIT, parts, 20, 12)
  // ヘルメット（車体色）とシールド（ガラス）
  blob(1.33, 1.3, 0, 0.15, 0.135, 0.13, BODY, parts, 24, 16)
  blob(1.41, 1.29, 0, 0.08, 0.06, 0.105, GLASS, glassParts, 24, 14)
  blob(1.27, 1.21, 0, 0.07, 0.04, 0.09, SUIT, parts, 16, 10) // 首
  for (const s of [-1, 1]) {
    // 腕（肩→肘→グリップ）
    const [tx, ty] = forkTop(0.72)
    const grip: [number, number, number] = [tx - 0.1, ty - 0.07, s * 0.31]
    const shoulder: [number, number, number] = [1.18, 1.24, s * 0.19]
    const elbow: [number, number, number] = [1.3, 1.08, s * 0.25]
    rod(shoulder, elbow, 0.05, SUIT)
    rod(elbow, grip, 0.042, SUIT)
    blob(grip[0], grip[1] + 0.01, grip[2], 0.045, 0.035, 0.04, CARBON, parts, 14, 10) // グローブ
    // 脚（腰→膝はタンクの横→足首はステップの上）
    const hip: [number, number, number] = [0.76, 0.93, s * 0.13]
    const knee: [number, number, number] = [1.1, 0.8, s * 0.24]
    const ankle: [number, number, number] = [0.78, 0.53, s * 0.2]
    rod(hip, knee, 0.075, SUIT)
    rod(knee, ankle, 0.055, SUIT)
    blob(knee[0] + 0.02, knee[1], knee[2] + s * 0.03, 0.06, 0.05, 0.03, CARBON, parts, 14, 10) // ニースライダー
    // ブーツ（つま先が前）
    add(
      loft([
        { x: ankle[0] - 0.05, top: ankle[1] + 0.06, bot: ankle[1] - 0.06, hw: 0.045, p: 2.4 },
        { x: ankle[0] + 0.06, top: ankle[1] + 0.02, bot: ankle[1] - 0.07, hw: 0.045, p: 2.6 },
        { x: ankle[0] + 0.15, top: ankle[1] - 0.02, bot: ankle[1] - 0.07, hw: 0.035, p: 2.2 },
      ], 16, 4, ankle[2]),
      DARK,
    )
  }
  const body = mergeGeometries(parts)!
  const glass = mergeGeometries(glassParts)!

  // ---- ライト ----
  const lights: THREE.BufferGeometry[] = []
  const lampBlob = (x: number, y: number, z: number, rx: number, ry: number, rz: number, c: THREE.Color, list: THREE.BufferGeometry[]) => {
    const g = new THREE.SphereGeometry(1, 20, 12)
    g.scale(rx, ry, rz)
    g.translate(X(x), y, z)
    g.deleteAttribute('uv')
    list.push(colorize(g, c))
  }
  // テール（シートカウルの後端に細い LED の帯）とナンバー灯
  lampBlob(0.05, 0.93, 0, 0.02, 0.025, 0.06, TAIL, lights)
  {
    const b = new THREE.BoxGeometry(0.03, 0.15, 0.23)
    b.translate(X(0.03), 0.6, 0)
    b.deleteAttribute('uv')
    lights.push(colorize(b, PLATE)) // ナンバーの台
  }
  const lightsGeo = mergeGeometries(lights)!
  // ヘッドライト（鼻先の左右に細い2灯）
  const heads: THREE.BufferGeometry[] = []
  for (const s of [-1, 1]) lampBlob(1.95, 0.87, s * 0.06, 0.05, 0.022, 0.035, WHITE, heads)
  const headsGeo = mergeGeometries(heads)!
  // ウィンカー（前はミラーの下、後ろはテールの左右。左 = -z、右 = +z）
  const bikeIndicator = (side: number) => {
    const list: THREE.BufferGeometry[] = []
    for (const [x, y, z] of [
      [1.86, 0.92, side * 0.13],
      [0.1, 0.82, side * 0.12],
    ] as const) {
      const g = new THREE.SphereGeometry(1, 14, 8)
      g.scale(0.035, 0.02, 0.025)
      g.translate(X(x), y, z)
      g.deleteAttribute('uv')
      list.push(smokeAttr(colorize(g, INDICATOR_COLOR), false))
    }
    return mergeGeometries(list)!
  }
  return {
    name: 'bike',
    length: L,
    width: 0.7,
    reverse: emptyGeometry(),
    body,
    wheel: buildWheel(R, 0.12),
    rearWheel: buildWheel(R, 0.18),
    rearDrum: false,
    wheelWidth: 0.12,
    wheelCenters: [{ x: X(REAR), z: 0 }, { x: X(FRONT), z: 0 }],
    wheelRadius: R,
    glass,
    rearGlass: emptyGeometry(),
    lights: lightsGeo,
    heads: headsGeo,
    drl: emptyGeometry(),
    fog: emptyGeometry(),
    indicatorsL: bikeIndicator(-1),
    indicatorsR: bikeIndicator(1),
    plateRear: { x: X(0.01), y: 0.6 },
    plateFront: null,
    plateScale: 0.6,
    leans: true,
  }
}

/**
 * 原付（ライダー付き）。50ccスクーター（ホンダ ディオ／ヤマハ ジョグあたり）を手本にした
 * ハイポリゴン＋丸みのモデル。全長1.83m・全幅0.66m・軸距1.19m・シート高0.75m前後・
 * 10インチタイヤ。ステップスルーのフロアボード、大きなレッグシールド、ハンドルカバーの
 * ヘッドライト、リアキャリア付き。ライダーは直立姿勢で足はフロアボードに置く。
 * 横から見た位置は、後ろの端 = 0、前の端 = 1.83 で書いている（X で中心からの位置に直す）。
 * カウル類はバイクと同じく断面（スーパー楕円）のロフトで滑らかにつなぐ。
 */
function createMoped(): CarGeometry {
  const L = DIMS.moped.length
  const X = (x: number) => x - L / 2 // 後ろの端からの位置 → 中心からの位置
  const parts: THREE.BufferGeometry[] = []
  const glassParts: THREE.BufferGeometry[] = []
  const add = (g: THREE.BufferGeometry, c: THREE.Color, list = parts) => {
    if (g.attributes.uv) g.deleteAttribute('uv')
    if (!g.attributes.normal) g.computeVertexNormals()
    list.push(colorize(g, c))
  }
  const CARBON = new THREE.Color(0.035, 0.035, 0.04)
  const SILVER = METAL

  type Station = { x: number; top: number; bot: number; hw: number; p?: number }
  /** 断面を前後に並べて滑らかにつないだ形（createBike と同じロフト） */
  const loft = (st: Station[], seg = 36, sub = 5, z0 = 0): THREE.BufferGeometry => {
    const keys = ['x', 'top', 'bot', 'hw', 'p'] as const
    const val = (s: Station, k: (typeof keys)[number]) => (k === 'p' ? (s.p ?? 2.4) : s[k])
    const rows: Station[] = []
    for (let i = 0; i < st.length - 1; i++) {
      const p0 = st[Math.max(0, i - 1)], p1 = st[i], p2 = st[i + 1], p3 = st[Math.min(st.length - 1, i + 2)]
      for (let j = 0; j < sub; j++) {
        const t = j / sub, t2 = t * t, t3 = t2 * t
        const r = {} as Record<(typeof keys)[number], number>
        for (const k of keys) {
          const a = val(p0, k), b = val(p1, k), c = val(p2, k), d = val(p3, k)
          r[k] = 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
        }
        rows.push({ x: r.x, top: r.top, bot: Math.min(r.bot, r.top - 0.005), hw: Math.max(0.004, r.hw), p: Math.max(2, r.p) })
      }
    }
    rows.push(st[st.length - 1])
    const pos: number[] = []
    const idx: number[] = []
    for (const r of rows) {
      const yc = (r.top + r.bot) / 2, hh = (r.top - r.bot) / 2, e = 2 / (r.p ?? 2.4)
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2
        const c = Math.cos(a), s = Math.sin(a)
        pos.push(X(r.x), yc + hh * Math.sign(s) * Math.abs(s) ** e, z0 + r.hw * Math.sign(c) * Math.abs(c) ** e)
      }
    }
    for (let i = 0; i < rows.length - 1; i++) {
      for (let k = 0; k < seg; k++) {
        const a = i * seg + k, b = i * seg + ((k + 1) % seg), c = a + seg, d = b + seg
        idx.push(a, c, b, b, c, d)
      }
    }
    for (const [ri, flip] of [[0, true], [rows.length - 1, false]] as const) {
      const r = rows[ri]
      const ci = pos.length / 3
      pos.push(X(r.x), (r.top + r.bot) / 2, z0)
      for (let k = 0; k < seg; k++) {
        const a = ri * seg + k, b = ri * seg + ((k + 1) % seg)
        if (flip) idx.push(ci, a, b)
        else idx.push(ci, b, a)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g
  }
  /** 2点を結ぶ丸棒（カプセル）。a・b は [後ろからの x, 高さ, 横] */
  const rod = (a: [number, number, number], b: [number, number, number], r: number, c: THREE.Color, capsule = true, radial = 12) => {
    const va = new THREE.Vector3(X(a[0]), a[1], a[2])
    const vb = new THREE.Vector3(X(b[0]), b[1], b[2])
    const len = va.distanceTo(vb)
    const g = capsule ? new THREE.CapsuleGeometry(r, Math.max(0.001, len), 4, radial) : new THREE.CylinderGeometry(r, r, len, radial, 1)
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()))
    g.translate((va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2)
    add(g, c)
  }
  /** 楕円体（半径 rx・ry・rz、x・y・z は後ろからの位置） */
  const blob = (x: number, y: number, z: number, rx: number, ry: number, rz: number, c: THREE.Color, list = parts, w = 18, h = 12) => {
    const g = new THREE.SphereGeometry(1, w, h)
    g.scale(rx, ry, rz)
    g.translate(X(x), y, z)
    add(g, c, list)
  }
  /** 角の丸い箱 */
  const rbox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color, r = 0.03) => {
    const g = new RoundedBoxGeometry(sx, sy, sz, 2, r)
    g.translate(X(x), y, z)
    add(g, c)
  }

  // ---- タイヤ（10インチ。前後とも同じ径、後ろは少し太い） ----
  const R = 0.24
  const REAR = 0.3
  const FRONT = 1.49
  const AY = R + WHEEL_LIFT

  // ---- リアボディカウル（車体色。シート下からテールまでふくらむ） ----
  add(
    loft([
      { x: 0.03, top: 0.66, bot: 0.5, hw: 0.05, p: 2.2 },
      { x: 0.12, top: 0.7, bot: 0.42, hw: 0.13, p: 2.5 },
      { x: 0.3, top: 0.72, bot: 0.36, hw: 0.18, p: 2.7 },
      { x: 0.52, top: 0.72, bot: 0.34, hw: 0.19, p: 2.7 },
      { x: 0.72, top: 0.7, bot: 0.36, hw: 0.175, p: 2.6 },
      { x: 0.88, top: 0.64, bot: 0.4, hw: 0.14, p: 2.4 },
      { x: 0.98, top: 0.55, bot: 0.42, hw: 0.1, p: 2.2 },
    ], 36, 5),
    BODY,
  )
  // シート（黒。前が細く、後ろは少し上がる段付き）
  add(
    loft([
      { x: 0.24, top: 0.79, bot: 0.7, hw: 0.1, p: 2.4 },
      { x: 0.42, top: 0.78, bot: 0.68, hw: 0.155, p: 2.6 },
      { x: 0.62, top: 0.76, bot: 0.67, hw: 0.165, p: 2.7 },
      { x: 0.8, top: 0.75, bot: 0.67, hw: 0.14, p: 2.6 },
      { x: 0.94, top: 0.72, bot: 0.65, hw: 0.09, p: 2.3 },
    ], 32, 5),
    DARK,
  )
  // ---- フロアボード（足を置く平らな所）とサイドスカート（車体色） ----
  add(
    loft([
      { x: 0.86, top: 0.42, bot: 0.2, hw: 0.13, p: 2.6 },
      { x: 1.02, top: 0.36, bot: 0.18, hw: 0.17, p: 2.8 },
      { x: 1.2, top: 0.35, bot: 0.18, hw: 0.175, p: 2.8 },
      { x: 1.34, top: 0.4, bot: 0.2, hw: 0.16, p: 2.6 },
    ], 36, 5),
    BODY,
  )
  rbox(0.5, 0.045, 0.3, 1.1, 0.35, 0, CARBON, 0.02) // フロアマット（黒）
  // ---- レッグシールド（車体色。脚を守る大きな前カバー） ----
  add(
    loft([
      { x: 1.26, top: 0.92, bot: 0.34, hw: 0.17, p: 2.6 },
      { x: 1.38, top: 1.0, bot: 0.3, hw: 0.205, p: 2.8 },
      { x: 1.5, top: 0.99, bot: 0.34, hw: 0.2, p: 2.8 },
      { x: 1.6, top: 0.9, bot: 0.46, hw: 0.165, p: 2.5 },
      { x: 1.68, top: 0.76, bot: 0.56, hw: 0.1, p: 2.2 },
      { x: 1.72, top: 0.68, bot: 0.6, hw: 0.04, p: 2 },
    ], 36, 5),
    BODY,
  )
  // レッグシールド裏（インナーカウル、黒）と小物入れのふた
  blob(1.3, 0.72, 0, 0.07, 0.26, 0.15, CARBON, parts, 20, 14)
  rbox(0.05, 0.22, 0.2, 1.26, 0.78, 0, DARK, 0.02)
  // ---- ハンドルまわり: ステム・ハンドルカバー（車体色）・メーター・バー・ミラー ----
  rod([1.42, 0.82, 0], [1.3, 1.06, 0], 0.035, CARBON)
  add(
    loft([
      { x: 1.2, top: 1.13, bot: 1.02, hw: 0.09, p: 2.3 },
      { x: 1.3, top: 1.16, bot: 1.0, hw: 0.125, p: 2.5 },
      { x: 1.4, top: 1.15, bot: 1.01, hw: 0.12, p: 2.5 },
      { x: 1.47, top: 1.1, bot: 1.03, hw: 0.07, p: 2.2 },
    ], 36, 5),
    BODY,
  )
  blob(1.24, 1.15, 0, 0.06, 0.035, 0.09, CARBON, parts, 18, 10) // メーター（黒い楕円）
  rod([1.28, 1.1, -0.3], [1.28, 1.1, 0.3], 0.013, SILVER, false)
  for (const s of [-1, 1]) {
    blob(1.28, 1.1, s * 0.28, 0.025, 0.025, 0.055, DARK, parts, 14, 10) // グリップ
    rod([1.3, 1.12, s * 0.16], [1.24, 1.3, s * 0.27], 0.007, CARBON, false, 8) // ミラーステー
    blob(1.23, 1.33, s * 0.29, 0.02, 0.045, 0.065, CARBON, parts, 16, 10) // ミラー
    // ブレーキレバー
    rod([1.31, 1.09, s * 0.2], [1.38, 1.07, s * 0.27], 0.006, SILVER, false, 8)
  }
  // ---- フロントフォークとフェンダー ----
  for (const s of [-1, 1]) {
    rod([FRONT, AY, s * 0.065], [1.4, 0.78, s * 0.065], 0.02, SILVER, false, 14)
    rod([1.44, 0.52, s * 0.065], [1.4, 0.8, s * 0.065], 0.027, CARBON, false, 14) // フォークカバー
  }
  {
    // フロントフェンダー（タイヤの上の弧。車体色）
    const g = new THREE.CylinderGeometry(R + 0.04, R + 0.04, 0.13, 36, 1, true, 0.69 * Math.PI, 0.62 * Math.PI)
    g.rotateX(Math.PI / 2)
    g.rotateZ(-0.12)
    g.translate(X(FRONT), AY, 0)
    add(g, BODY)
  }
  // ---- エンジン・CVTケース・マフラー（右側） ----
  blob(0.44, 0.3, 0.09, 0.17, 0.13, 0.09, ENGINE, parts, 20, 14)
  blob(0.42, 0.3, -0.1, 0.19, 0.11, 0.06, CARBON, parts, 20, 12) // CVTカバー（左）
  rod([0.62, 0.26, 0.13], [0.42, 0.24, 0.16], 0.024, SILVER)
  {
    const g = new THREE.CylinderGeometry(0.045, 0.055, 0.34, 24, 1)
    g.rotateZ(Math.PI / 2 - 0.12)
    g.translate(X(0.26), 0.27, 0.17)
    add(g, new THREE.Color(0.2, 0.2, 0.22))
    blob(0.1, 0.29, 0.17, 0.018, 0.035, 0.035, CARBON, parts, 14, 10) // 出口
    // マフラーのヒートガード（銀の板）
    blob(0.28, 0.3, 0.2, 0.15, 0.05, 0.02, SILVER, parts, 18, 10)
  }
  // リアサスとセンタースタンド風の脚
  for (const s of [-1, 1]) rod([0.34, 0.32, s * 0.11], [0.26, 0.62, s * 0.12], 0.018, CARBON)
  // ---- リアキャリアとグラブバー ----
  rbox(0.26, 0.02, 0.22, 0.16, 0.79, 0, CARBON, 0.01)
  for (const s of [-1, 1]) {
    rod([0.04, 0.79, s * 0.11], [0.28, 0.79, s * 0.11], 0.011, CARBON)
    rod([0.24, 0.79, s * 0.11], [0.3, 0.68, s * 0.12], 0.011, CARBON)
  }
  // リアフェンダー（ナンバー台を兼ねる黒い泥よけ）
  add(
    loft([
      { x: 0.0, top: 0.52, bot: 0.34, hw: 0.07, p: 2.4 },
      { x: 0.1, top: 0.56, bot: 0.38, hw: 0.09, p: 2.5 },
      { x: 0.22, top: 0.58, bot: 0.44, hw: 0.085, p: 2.4 },
    ], 24, 4),
    CARBON,
  )

  // ---- ライダー（直立姿勢。ジャケットとジェットヘルメット） ----
  const SUIT = JACKET
  add(
    loft([
      { x: 0.58, top: 1.06, bot: 0.78, hw: 0.16, p: 2.3 },
      { x: 0.7, top: 1.22, bot: 0.8, hw: 0.185, p: 2.3 },
      { x: 0.82, top: 1.32, bot: 0.86, hw: 0.19, p: 2.3 },
      { x: 0.92, top: 1.34, bot: 0.94, hw: 0.165, p: 2.2 },
    ], 32, 5),
    SUIT,
  )
  blob(0.88, 1.5, 0, 0.14, 0.145, 0.13, BODY, parts, 26, 18) // ヘルメット（車体色）
  blob(0.97, 1.47, 0, 0.07, 0.075, 0.105, GLASS, glassParts, 22, 14) // シールド
  blob(0.82, 1.36, 0, 0.06, 0.05, 0.08, SUIT, parts, 14, 10) // 首
  for (const s of [-1, 1]) {
    const shoulder: [number, number, number] = [0.88, 1.27, s * 0.19]
    const elbow: [number, number, number] = [1.04, 1.04, s * 0.27]
    const grip: [number, number, number] = [1.27, 1.1, s * 0.27]
    rod(shoulder, elbow, 0.048, SUIT)
    rod(elbow, grip, 0.04, SUIT)
    blob(grip[0], grip[1], grip[2], 0.04, 0.032, 0.038, CARBON, parts, 14, 10) // グローブ
    const hip: [number, number, number] = [0.66, 0.82, s * 0.14]
    const knee: [number, number, number] = [1.0, 0.64, s * 0.2]
    const ankle: [number, number, number] = [1.06, 0.4, s * 0.17]
    rod(hip, knee, 0.07, SUIT)
    rod(knee, ankle, 0.05, SUIT)
    // 靴（つま先が前。フロアボードの上）
    add(
      loft([
        { x: ankle[0] - 0.04, top: ankle[1] + 0.04, bot: ankle[1] - 0.05, hw: 0.042, p: 2.4 },
        { x: ankle[0] + 0.07, top: ankle[1] + 0.01, bot: ankle[1] - 0.055, hw: 0.042, p: 2.6 },
        { x: ankle[0] + 0.16, top: ankle[1] - 0.02, bot: ankle[1] - 0.055, hw: 0.034, p: 2.2 },
      ], 18, 4, ankle[2]),
      DARK,
    )
  }
  // ヘッドライトの黒いハウジング（不点灯でもスモークした黒い面として読み取れる）
  blob(1.475, 1.08, 0, 0.04, 0.08, 0.09, CARBON, parts, 20, 14)
  const body = mergeGeometries(parts)!
  const glass = mergeGeometries(glassParts)!

  // ---- ライト ----
  const lights: THREE.BufferGeometry[] = []
  const lampBlob = (x: number, y: number, z: number, rx: number, ry: number, rz: number, c: THREE.Color, list: THREE.BufferGeometry[]) => {
    const g = new THREE.SphereGeometry(1, 20, 12)
    g.scale(rx, ry, rz)
    g.translate(X(x), y, z)
    g.deleteAttribute('uv')
    list.push(colorize(g, c))
  }
  // テールランプ（リアカウルの後端）とナンバー台
  lampBlob(0.04, 0.64, 0, 0.025, 0.045, 0.075, TAIL, lights)
  {
    const b = new THREE.BoxGeometry(0.03, 0.15, 0.23)
    b.translate(X(0.015), 0.44, 0)
    b.deleteAttribute('uv')
    lights.push(colorize(b, PLATE))
  }
  const lightsGeo = mergeGeometries(lights)!
  // ヘッドライト（ハンドルカバーの前の丸い1灯。黒いハウジングの少し前に白いレンズを重ねる）
  const heads: THREE.BufferGeometry[] = []
  lampBlob(1.505, 1.08, 0, 0.035, 0.07, 0.08, WHITE, heads)
  const headsGeo = mergeGeometries(heads)!
  // ウィンカー（前はレッグシールドの左右、後ろはテールの左右。左 = -z、右 = +z）
  const mopedIndicator = (side: number) => {
    const list: THREE.BufferGeometry[] = []
    for (const [x, y, z] of [
      [1.56, 0.86, side * 0.19],
      [0.07, 0.6, side * 0.15],
    ] as const) {
      const g = new THREE.SphereGeometry(1, 14, 8)
      g.scale(0.035, 0.028, 0.03)
      g.translate(X(x), y, z)
      g.deleteAttribute('uv')
      list.push(smokeAttr(colorize(g, INDICATOR_COLOR), false))
    }
    return mergeGeometries(list)!
  }
  return {
    name: 'moped',
    length: L,
    width: 0.62,
    reverse: emptyGeometry(),
    body,
    wheel: buildWheel(R, 0.09),
    rearWheel: buildWheel(R, 0.11, true), // リアはドラムブレーキ
    rearDrum: true,
    wheelWidth: 0.09,
    wheelCenters: [{ x: X(REAR), z: 0 }, { x: X(FRONT), z: 0 }],
    wheelRadius: R,
    glass,
    rearGlass: emptyGeometry(),
    lights: lightsGeo,
    heads: headsGeo,
    drl: emptyGeometry(),
    fog: emptyGeometry(),
    indicatorsL: mopedIndicator(-1),
    indicatorsR: mopedIndicator(1),
    plateRear: { x: X(-0.01), y: 0.44 },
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

/**
 * 塗装の色（G9）。分布は vehicleDetailPolicy.ts の PAINT_DISTRIBUTION が正:
 * 白34・黒20・銀13・灰10（無彩色77%）で、日本の道路の実比率に寄せた。
 * 車の番号から決定的に選ぶので、同じ車はいつも同じ色。
 */
const PAINT_COLORS = new Map<string, THREE.Color>(
  PAINT_DISTRIBUTION.map((e) => [e.id, new THREE.Color(e.hex)]),
)

export function paintFor(id: number): THREE.Color {
  return PAINT_COLORS.get(paintEntryForId(id).id) ?? PAINT_COLORS.get('pearl-white')!
}

/** タクシーの黒（MOB・駐車車両は確実にこの色。プレイヤーは設定のボディカラーどおり） */
export const TAXI_BLACK = new THREE.Color('#111214')

const KEI_VAN_WHITE = new THREE.Color('#f0f0ec')
const KEI_VAN_SILVER = new THREE.Color('#a9adb2')

/** 車種を考えた MOB・駐車車両の塗装色（タクシーは確実に黒、軽バンは白かシルバーだけ） */
/** 自転車のフレーム色（車より鮮やかな色が多い。番号から決めるので同じ自転車はいつも同じ色） */
const BICYCLE_PAINT: Record<string, THREE.Color[]> = {
  mamachari: ['#c0c4c8', '#23262a', '#e8e6df', '#a52a32', '#2c4f8f', '#3d6b4f', '#d98ca6', '#e3d3ae', '#6b4a35', '#5d4a7a', '#7fb3c8', '#8a8f96'].map((h) => new THREE.Color(h)),
  'sport-bicycle': ['#c8102e', '#1f5fbf', '#16181c', '#f0f0ec', '#1e7a46', '#e8590c', '#f2b705', '#0e7c86', '#b03060', '#3a3f8f'].map((h) => new THREE.Color(h)),
}

export function paintForType(id: number, type: string): THREE.Color {
  const bicyclePaint = BICYCLE_PAINT[type]
  if (bicyclePaint) {
    const h = Math.imul(id ^ 0x27d4eb2f, 2654435761) >>> 0
    return bicyclePaint[h % bicyclePaint.length]
  }
  if (type === 'taxi') return TAXI_BLACK
  if (type === 'kei-van') {
    const h = Math.imul(id ^ 0x51ed27bb, 2654435761) >>> 0
    return h % 2 === 0 ? KEI_VAN_WHITE : KEI_VAN_SILVER
  }
  return paintFor(id)
}

/**
 * G11: タイヤ溝・サイドウォール／ホイールアーチの近距離詳細の効き。
 * 高画質以上（carDetail）でのみ 1。ボディ・ホイール両マテリアルが
 * 同じ uniform オブジェクトを共有するので、切り替えは画質変更時の
 * 1回だけで毎フレームの CPU 計算は無い。距離フェード（45〜90m）は
 * シェーダー側が視距離で評価する（vehicleDetailPolicy.ts が CPU 参照）。
 * 自車はカメラから数mなので常に対象、MOB は詳細モデルの近距離だけ。
 */
const tyreArchDetailUniform = { value: 0 }
export function setTyreArchDetailEnabled(on: boolean): void {
  tyreArchDetailUniform.value = on ? 1 : 0
}
export function tyreArchDetailEnabled(): boolean {
  return tyreArchDetailUniform.value > 0.5
}

/** 景色の映り込みを使うマテリアル（ボディ・ガラス。映り込みの画像をまとめて差し替えるため） */
const reflectiveMaterials = new Set<THREE.MeshStandardMaterial>()
/** 低画質の軽量表示中か（後から作るマテリアルにも効かせる） */
let reflectiveLite = false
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
export interface BodyMaterialOptions {
  /** 自車専用シェーダー（街灯ストリーク・周囲車両ライト・水滴）。一般車には付けない */
  player?: boolean
  /** 塗装フィニッシュ（既定 metallic。UI・セーブは未接続の内部API） */
  finish?: PaintFinish
  /** 細部量 0..1（既定: 自車/プレビュー=1、一般車=0.2） */
  detail?: number
}

export function createBodyMaterial(
  standalone = false,
  opts: BodyMaterialOptions = {},
): THREE.MeshPhysicalMaterial {
  const finish = opts.finish ?? 'metallic'
  const paint = PAINT_FINISHES[finish]
  const m = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    // 塗装は金属ではない（金属度があると塗装色が暗く沈み、夜は黒潰れする）。
    // 形はクリア層と解析環境反射の映り込みで見せる
    roughness: paint.roughness,
    metalness: paint.metalness,
    clearcoat: paint.clearcoat,
    // 0.02 は 64〜256px の反射画像では鏡面ノイズになるため少しぼかす
    clearcoatRoughness: paint.clearcoatRoughness,
    specularIntensity: 1.0,
    // メタリック塗装のフレーク感（角度でわずかに色が揺れる）
    iridescence: paint.iridescence,
    iridescenceIOR: 1.3,
    envMapIntensity: 1.1,
  })
  const visualOpts = {
    kind: 'body' as const,
    player: opts.player === true,
    detail: opts.detail ?? (standalone || opts.player ? 1 : 0.2),
    // プレビューはスタジオ環境光（scene.environment）で映すので解析反射は切る
    analytic: standalone ? 0 : 1,
  }
  const visualUniforms = createCarVisualUniforms(visualOpts)
  m.userData.carVisualUniforms = visualUniforms
  m.userData.carVisualKind = 'body'
  m.userData.paintFinish = finish
  applyPaintFinish(m, visualUniforms, finish, false)
  // ブレーキキャリパーの色（setCaliperColor で変える。MOB はインスタンスごとの色を使う）
  const caliper = { value: new THREE.Color(DEFAULT_CAR_OPTIONS.caliper) }
  m.userData.caliper = caliper
  // ペダリング（P11）。MOB はインスタンスごとの [位相, 振幅]、
  // 非インスタンス（プレビュー等）は振幅0で静止姿勢のまま
  const pedalPhaseAmp = { value: new THREE.Vector2(0, 0) }
  m.userData.pedalPhaseAmp = pedalPhaseAmp
  // 車体の下部（タイヤの跳ね上げ・排気のすす）の汚れ。
  // 頂点のローカル高さと位置のまだらで、色を落として粗くする
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uCaliper = caliper
    shader.uniforms.uPedalPhaseAmp = pedalPhaseAmp
    shader.uniforms.uTyreArchDetail = tyreArchDetailUniform
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vDirt;\nvarying vec3 vRaw;\nvarying float vPaint;\nvarying float vChrome;\n' +
          'varying vec3 vLocal;\nvarying vec3 vObjN;\nvarying vec3 vUpV;\nvarying vec3 vFwdV;\nvarying vec3 vSideV;\n' +
          'varying float vCaliper;\nvarying vec3 vCaliperCol;\nvarying float vArch;\nvarying float vPanel;\n' +
          '#ifdef USE_INSTANCING\nattribute vec3 instanceCaliper;\nattribute vec2 instancePedal;\n#else\nuniform vec3 uCaliper;\nuniform vec2 uPedalPhaseAmp;\n#endif\nattribute vec4 aPedal;',
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // ペダリング（P11）: 脚は股関節を支点に足の円運動へ重みで追従し、
          // クランク・ペダルはBB中心に剛体回転する。式は pedal.ts の写し。
          // aPedal の無い車種は属性が0で、ここを通らない
          vec2 pedalPA =
            #ifdef USE_INSTANCING
              instancePedal;
            #else
              uPedalPhaseAmp;
            #endif
          if (aPedal.z > 0.5 && pedalPA.y > 0.001) {
            float rest = -0.785398 + (aPedal.x < 0.0 ? 3.141593 : 0.0);
            float ang = rest - pedalPA.x;
            if (aPedal.z < 1.5) {
              float w = clamp(aPedal.y, 0.0, 1.0);
              vec2 delta = 0.17 * (vec2(cos(ang), sin(ang)) - vec2(cos(rest), sin(rest)));
              transformed.xy += delta * (w * w * (3.0 - 2.0 * w)) * pedalPA.y;
            } else {
              vec2 bb = vec2(aPedal.w, 0.31);
              float ca = cos(-pedalPA.x);
              float sa = sin(-pedalPA.x);
              vec2 rel = transformed.xy - bb;
              vec2 rot = bb + vec2(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca);
              transformed.xy = mix(transformed.xy, rot, pedalPA.y);
            }
          }
        }
        {
          float lowBand = 1.0 - smoothstep(0.12, 0.62, position.y);
          float mottle = fract(sin(dot(floor(position.xz * 14.0) + floor(position.yy * 14.0), vec2(12.9898, 78.233))) * 43758.5453);
          float streak = fract(sin(dot(floor(vec2(position.x * 26.0, position.z * 3.0)), vec2(26.651, 41.317))) * 24634.6345);
          vDirt = lowBand * (0.45 + 0.4 * mottle + 0.25 * streak);
        }
        // 部品の仕上げ（頂点の色で見分ける）
        vRaw = color.rgb;
        // G11: タイヤハウス内側（ARCH 色 0.012 / coachwork の rubber）。
        // 他の暗色部品（DARK 0.06・BLACK 0.05・ガラス 0.05）とは離れている
        vArch = step(max(color.r, max(color.g, color.b)), 0.02);
        // K14: パネルラインの印（PANEL_SEAM_MARK）
        vPanel = step(distance(color.rgb, vec3(${PANEL_SEAM_MARK.r}, ${PANEL_SEAM_MARK.g}, ${PANEL_SEAM_MARK.b})), 0.012);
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
        varying float vCaliper;\nvarying vec3 vCaliperCol;\nvarying float vArch;\nvarying float vPanel;
        uniform float uTyreArchDetail;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // 塗装以外の部品は塗装色に染めない
        diffuseColor.rgb = mix(vRaw * mix(0.72, 1.0, vChrome), diffuseColor.rgb, vPaint);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.62, 0.57, 0.5) + vec3(0.014, 0.012, 0.009), clamp(vDirt, 0.0, 0.55));
        // G11: ホイールアーチ内側の暗さ（高画質・近距離のみ。上ほど・奥ほど暗く、
        // 下端は路面の照り返しを残す。式は vehicleDetailPolicy.archDarknessFactor）
        if (vArch > 0.5 && uTyreArchDetail > 0.001) {
          float archDetail = uTyreArchDetail * (1.0 - smoothstep(45.0, 90.0, length(vViewPosition)));
          float archH = clamp(vLocal.y / 0.85, 0.0, 1.0);
          float archDepth = 1.0 - clamp(abs(vLocal.z) / 0.85, 0.0, 1.0);
          diffuseColor.rgb *= 1.0 - archDetail * (0.55 * archH + 0.3 * archDepth);
        }
        // K14: ヒーロー詳細の効き（高画質・45〜90mフェード。G11 と共通）。
        // パネルラインは近距離で色を沈める（panelLineDarkening と同じ式）
        float heroDetail = uTyreArchDetail * (1.0 - smoothstep(45.0, 90.0, length(vViewPosition)));
        if (vPanel > 0.5) diffuseColor.rgb *= 1.0 - 0.55 * heroDetail;
        // キャリパーは汚れの上から選んだ色で塗る（色がはっきり見えるように）。色の赤がマイナス = 付けない（鉄チンホイール）
        if (vCaliper > 0.5 && vCaliperCol.r < -0.5) discard;
        diffuseColor.rgb = mix(diffuseColor.rgb, vCaliperCol, vCaliper);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(0.58, 0.1, vChrome), roughnessFactor, vPaint);
        roughnessFactor = mix(roughnessFactor, 0.82, clamp(vDirt, 0.0, 0.85));
        roughnessFactor = mix(roughnessFactor, 0.3, vCaliper);
        // K14: 合わせ目は艶を落として溝らしく（塗装との艶差で読める）
        roughnessFactor = mix(roughnessFactor, 0.85, vPanel * heroDetail);
        ${CAR_WET_ROUGHNESS_GLSL}`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        // K14: 合わせ目の法線をわずかに傾け、溝の縁の光の当たり方を付ける
        if (vPanel > 0.5 && heroDetail > 0.01) {
          normal = normalize(normal + normalize(vUpV) * 0.14 * heroDetail);
          nonPerturbedNormal = normalize(nonPerturbedNormal + normalize(vUpV) * 0.14 * heroDetail);
        }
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
          // オレンジピール（塗装の微細な凹凸）。近距離・高detailのみ
          float peelFade = smoothstep(20.0, 6.0, length(vViewPosition)) * uCarDetail;
          if (peelFade > 0.01) {
            vec3 peelCell = floor(vLocal * 150.0);
            vec3 peel = vec3(carHash(peelCell), carHash(peelCell + 19.0), carHash(peelCell + 37.0)) - 0.5;
            normal = normalize(normal + peel * 0.045 * peelFade);
          }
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
          material.clearcoat *= vPaint * (1.0 - 0.7 * clamp(vDirt, 0.0, 1.0)) * (1.0 - vPanel * heroDetail);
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
  const baseCompile = m.onBeforeCompile
  m.onBeforeCompile = (shader, renderer) => {
    baseCompile(shader, renderer)
    injectCarVisualShader(shader, visualOpts, visualUniforms)
  }
  m.customProgramCacheKey = () => (visualOpts.player ? 'car-body-finish-player' : 'car-body-finish')
  if (!standalone) {
    m.envMap = bodyEnvMap
    reflectiveMaterials.add(m)
    if (reflectiveLite) {
      // 低画質でも映り込みを完全には消さない（解析環境反射が主、環境マップは補助）。
      // 以前は envMapIntensity=0 + clearcoat=0 で夜の黒塗装が真っ黒に潰れていた
      m.clearcoat = 0
      m.iridescence = 0
      m.envMapIntensity = 0.55
    }
  }
  return m
}

/** 塗装フィニッシュを変更する（内部API。lite 中はクリア層だけ落とす） */
export function setPaintFinish(m: THREE.MeshPhysicalMaterial, finish: PaintFinish): void {
  const uniforms = m.userData.carVisualUniforms as CarVisualMaterialUniforms | undefined
  if (!uniforms) return
  applyPaintFinish(m, uniforms, finish, reflectiveLite)
  m.needsUpdate = true
}

/** いらなくなったボディ・ガラスのマテリアルを片付ける */
export function disposeBodyMaterial(m: THREE.Material): void {
  reflectiveMaterials.delete(m as THREE.MeshStandardMaterial)
  m.dispose()
}

/**
 * 低画質の軽量表示。クリア層・虹彩・環境マップ反射の計算を外す
 * （clearcoat/iridescence を0にするとシェーダーからその計算自体が消える）。
 */
export function setReflectiveLite(on: boolean): void {
  reflectiveLite = on
  for (const m of reflectiveMaterials) {
    const phys = m as THREE.MeshPhysicalMaterial
    const isGlass = m.userData.carVisualKind === 'glass'
    if (phys.isMeshPhysicalMaterial) {
      const finish = phys.userData.paintFinish as PaintFinish | undefined
      phys.clearcoat = on ? 0 : finish ? PAINT_FINISHES[finish].clearcoat : 1
      phys.iridescence = on ? 0 : finish ? PAINT_FINISHES[finish].iridescence : 0
    }
    // 低画質でも環境反射をゼロにしない。解析環境反射（carVisuals）が
    // 主役になり、環境マップが残っているカスタム設定では補助として効く
    m.envMapIntensity = on ? (isGlass ? 0.8 : 0.55) : isGlass ? 1.85 : 1.1
    m.needsUpdate = true
  }
}

/** 全部の車のボディとガラスに映す景色を差し替える（null = 空の明るさだけ） */
export function setBodyEnvMap(tex: THREE.Texture | null): void {
  setCarVisualEnvPresent(tex !== null)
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
export interface GlassMaterialOptions {
  /** 自車専用（街灯・周囲車両ライトの映り込み） */
  player?: boolean
  detail?: number
}

export function createGlassMaterial(
  transparent: boolean,
  standalone = false,
  opts: GlassMaterialOptions = {},
): THREE.MeshPhysicalMaterial {
  // ガラスは誘電体（金属度0）。クリア層＋フレネル反射で景色が映り、
  // ボディ塗装より粗さが低く反射が締まることで窓とボディが分かれる。
  // わずかな青緑は実車ガラスの吸収色
  const m = new THREE.MeshPhysicalMaterial({
    color: 0x0d151d,
    roughness: 0.06,
    metalness: 0,
    clearcoat: 1,
    // K14: 反射を締める（クリア層の粗さを下げ、環境反射と鏡面を少し上げる。
    // 遠距離の粗さ0.06は維持し、近距離だけシェーダーでさらに締める）
    clearcoatRoughness: 0.025,
    ior: 1.52,
    specularIntensity: 1.12,
    envMapIntensity: 1.85,
  })
  const visualOpts = {
    kind: 'glass' as const,
    player: opts.player === true,
    detail: opts.detail ?? (standalone || opts.player ? 1 : 0.2),
    analytic: standalone ? 0 : 1,
  }
  const visualUniforms = createCarVisualUniforms(visualOpts)
  m.userData.carVisualUniforms = visualUniforms
  m.userData.carVisualKind = 'glass'
  m.onBeforeCompile = (shader) => {
    injectCarVisualShader(shader, visualOpts, visualUniforms)
    // K14: 近距離・高画質ではガラスの粗さを下げて景色の映り込みを締める
    // （vehicleDetailPolicy.glassRoughness と同じ式。45〜90mフェード）
    shader.uniforms.uTyreArchDetail = tyreArchDetailUniform
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uTyreArchDetail;',
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor *= 1.0 - 0.45 * uTyreArchDetail *
          (1.0 - smoothstep(45.0, 90.0, length(vViewPosition)));${CAR_WET_ROUGHNESS_GLSL}`,
      )
  }
  m.customProgramCacheKey = () => (visualOpts.player ? 'car-glass-player' : 'car-glass')
  setGlassTransparent(m, transparent)
  if (!standalone) {
    m.envMap = bodyEnvMap
    reflectiveMaterials.add(m)
    if (reflectiveLite) {
      m.clearcoat = 0
      m.envMapIntensity = 0.8
    }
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
  m.color.set(transparent ? 0x1c2a36 : 0x0b1119)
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
 * 横に3枚並べる:
 * - 左 = ホイールの面（タイヤ・リム・スポーク）。スポークのすき間（鉄チンは穴）は透明で、奥が見える
 * - 中 = 奥の面（ブレーキディスクと、リムの中の暗がり）。ホイールの面より少し奥に置く
 * - 右 = 奥の面のドラム版（リアドラムの車種の後輪用。キャリパーは付かない）
 * すき間から、奥のディスク（ドラム）と、その手前に置いたブレーキキャリパー（ボディの一部。回らない）が見える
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
  c.width = S * 3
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

  // 中: 奥の面（リムの中の暗がりと、ブレーキディスク）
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

  // 右: 奥の面のドラム版（リアドラムの車種の後輪。ディスクより小さい暗い円盤のカバー）
  ctx.save()
  ctx.translate(1024, 0)
  const drumShadow = ctx.createRadialGradient(cx, cy, rimR * 0.5, cx, cy, R)
  drumShadow.addColorStop(0, '#141518')
  drumShadow.addColorStop(1, '#060607')
  ctx.fillStyle = drumShadow
  ctx.fillRect(0, 0, 512, 512)
  const drum = ctx.createRadialGradient(cx - rimR * 0.18, cy - rimR * 0.22, rimR * 0.08, cx, cy, rimR * 0.64)
  drum.addColorStop(0, '#4b4e54')
  drum.addColorStop(0.8, '#33363b')
  drum.addColorStop(1, '#26282c')
  ctx.fillStyle = drum
  ctx.beginPath()
  ctx.arc(cx, cy, rimR * 0.64, 0, Math.PI * 2)
  ctx.fill()
  ring(rimR * 0.64, 3, '#1c1e21')
  ring(rimR * 0.56, 2, 'rgba(12,13,15,0.55)')
  ring(rimR * 0.44, 1.5, 'rgba(190,194,200,0.16)')
  // ドラムの真ん中（ハブ）
  circle(rimR * 0.2, '#26272a')
  ring(rimR * 0.2, 2, '#17181a')
  ctx.restore()

  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 16
  wheelTexCache.set(key, t)
  return t
}

/**
 * G11: タイヤ溝・サイドウォールの近距離詳細（高画質・45〜90mフェード）。
 * テクスチャは増やさず、ホイール形状のローカル座標から手続き生成する:
 * - 接地面（法線が横向き）: 縦溝2本＋斜め横溝36ブロック。回転に追従する
 * - サイドウォール（法線が軸向き・外周部）: 同心リング＋文字状ブロック
 * 溝は拡散色の暗さと法線の傾きの両方で出す（疑似法線詳細）。
 * 式の CPU 参照は vehicleDetailPolicy.ts の treadGroove。
 * 対象は自車と近くの MOB（遠方 MOB は簡略モデルの黒タイヤ、駐車車両は
 * 簡易円柱なので自然に対象外）。毎フレームの CPU 計算は無い。
 */
function injectTyreDetailShader(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.uniforms.uTyreArchDetail = tyreArchDetailUniform
  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      '#include <common>\nvarying vec3 vTyreLocal;\nvarying vec3 vTyreObjN;\nvarying vec3 vTyreTanV;\nvarying vec3 vTyreRadV;',
    )
    .replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vTyreLocal = position;
      vTyreObjN = normal;
      {
        mat3 tyreIm = mat3(1.0);
        #ifdef USE_INSTANCING
          tyreIm = mat3(instanceMatrix);
        #endif
        float tyreA = atan(position.y, position.x);
        vTyreTanV = normalMatrix * (tyreIm * vec3(-sin(tyreA), cos(tyreA), 0.0));
        vTyreRadV = normalMatrix * (tyreIm * vec3(cos(tyreA), sin(tyreA), 0.0));
      }`,
    )
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      varying vec3 vTyreLocal;
      varying vec3 vTyreObjN;
      varying vec3 vTyreTanV;
      varying vec3 vTyreRadV;
      uniform float uTyreArchDetail;
      // G11 の効き（高画質のみ・45mまで最大・90mで消える）
      float tyreDetail() {
        return uTyreArchDetail * (1.0 - smoothstep(45.0, 90.0, length(vViewPosition)));
      }
      // トレッド溝 0〜1（vehicleDetailPolicy.treadGroove と同じ式）
      float treadGroove(float angle, float across) {
        float az = abs(across);
        float lon = max(
          exp(-pow(az - 0.18, 2.0) / 0.004),
          exp(-pow(az - 0.62, 2.0) / 0.004) * 0.8);
        float phase = angle / 6.2831853 * 36.0 + az * 0.9;
        float lat = exp(-pow(fract(phase) - 0.5, 2.0) / 0.01) * (1.0 - az * 0.35);
        return clamp(max(lon, lat), 0.0, 1.0);
      }`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      {
        float td = tyreDetail();
        if (td > 0.001) {
          float angle = atan(vTyreLocal.y, vTyreLocal.x);
          if (abs(vTyreObjN.z) < 0.5) {
            // 接地面: 溝を暗くする
            float groove = treadGroove(angle, clamp(vTyreLocal.z * 7.5, -1.0, 1.0));
            diffuseColor.rgb *= 1.0 - 0.5 * groove * td;
          } else {
            // サイドウォール: uv の左パネルから半径比を作り、外周部だけに
            // 同心リングと文字状ブロックを刻む（スポーク・リムには触れない）
            vec2 disc = vec2((vMapUv.x - 0.1666667) * 6.0, (vMapUv.y - 0.5) * 2.0);
            float r01 = length(disc);
            float side = smoothstep(0.8, 0.88, r01) * (1.0 - smoothstep(0.995, 1.0, r01));
            if (side > 0.001) {
              float rings = max(
                exp(-pow(r01 - 0.93, 2.0) / 0.0004),
                exp(-pow(r01 - 0.86, 2.0) / 0.0004) * 0.7);
              float blocks = step(0.55, fract(angle / 6.2831853 * 72.0))
                * exp(-pow(r01 - 0.895, 2.0) / 0.0006);
              diffuseColor.rgb *= 1.0 - (0.3 * rings + 0.22 * blocks) * side * td;
            }
          }
        }
      }`,
    )
    .replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>
      {
        float td = tyreDetail();
        if (td > 0.001) {
          float angle = atan(vTyreLocal.y, vTyreLocal.x);
          if (abs(vTyreObjN.z) < 0.5) {
            // 溝の縁で法線を傾け、光の当たり方にも溝を出す
            float groove = treadGroove(angle, clamp(vTyreLocal.z * 7.5, -1.0, 1.0));
            normal = normalize(normal + normalize(vTyreTanV) * (groove - 0.5) * 0.4 * td);
          } else {
            vec2 disc = vec2((vMapUv.x - 0.1666667) * 6.0, (vMapUv.y - 0.5) * 2.0);
            float r01 = length(disc);
            float side = smoothstep(0.8, 0.88, r01);
            float rings = exp(-pow(r01 - 0.93, 2.0) / 0.0004);
            normal = normalize(normal + normalize(vTyreRadV) * (rings - 0.3) * 0.25 * side * td);
          }
          nonPerturbedNormal = normal;
        }
      }`,
    )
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
      // タイヤ（ゴム・粗い）とリム（アルミ・金属）の差はテクスチャと
      // 解析環境反射のマスクで付ける。全体は中間の粗さ・金属度
      roughness: 0.42,
      metalness: 0.45,
      envMapIntensity: 1.1,
      // ホイールの面のスポークのすき間（テクスチャの透明な所）は描かない（奥のディスクとキャリパーが見える）
      alphaTest: 0.5,
      // 夜の影側でもスポークが見えるよう、テクスチャをほんの少しだけ自発光させる
      // （強すぎるとタイヤが灰色に浮くため控えめに）
      emissive: new THREE.Color(0x141414),
      emissiveMap: wheelTexture(opts.wheelAspect, opts.wheelMaterial, opts.wheelColor),
    })
    const wheelVisualOpts = { kind: 'wheel' as const, player: false, detail: 0.3, analytic: 0.8 }
    const wheelUniforms = createCarVisualUniforms(wheelVisualOpts)
    m.userData.carVisualUniforms = wheelUniforms
    m.userData.carVisualKind = 'wheel'
    m.onBeforeCompile = (shader) => {
      injectCarVisualShader(shader, wheelVisualOpts, wheelUniforms)
      injectTyreDetailShader(shader)
    }
    m.customProgramCacheKey = () => 'car-wheel-visuals'
    wheelMatCache.set(key, m)
  }
  return m
}

/**
 * タイヤ1輪の形状（中心が原点、車軸は z 方向）。
 * 横の面は64分割の円盤で、テクスチャの絵がそのまま出る。接地面は帯でつなぐ。
 * 置く側で z 軸まわりに回すとタイヤが転がる。
 */
function buildWheel(radius: number, width: number, rearDrum = false): THREE.BufferGeometry {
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
  // 両側の円盤: ホイールの面（テクスチャの左。スポークのすき間は透明）と、
  // その少し奥の面（中=ブレーキディスク、右=ドラム。暗がり込み）。奥の面とホイールの面の間にキャリパーが入る
  const recess = width * WHEEL_RECESS
  for (const [half, u0, c] of [[width / 2, 1 / 6, 1], [width / 2 - recess, rearDrum ? 5 / 6 : 1 / 2, 1]] as const) {
    for (const side of [1, -1]) {
      const z = side * half
      const center = push(0, 0, z, 0, 0, side, u0, 0.5, c)
      const ringIdx: number[] = []
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2
        const px = Math.cos(a)
        const py = Math.sin(a)
        ringIdx.push(push(px * radius, py * radius, z, 0, 0, side, u0 + px / 6, 0.5 + py * 0.5, c))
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
      // 接地面はテクスチャのタイヤの部分の色（左の絵の、タイヤの側面のあたり）
      push(px * radius, py * radius, -width / 2, px, py, 0, 0.32, 0.5, 0.5),
      push(px * radius, py * radius, width / 2, px, py, 0, 0.32, 0.5, 0.5),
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
  const frontX = Math.max(...geo.wheelCenters.map((c) => c.x))
  return geo.wheelCenters.map((c) => {
    // 後輪は rearWheel（リアドラムの車種は奥の面がドラム）
    const mesh = new THREE.Mesh(c.x < frontX - 0.1 ? geo.rearWheel : geo.wheel, material)
    mesh.position.set(c.x, wheelCenterY(geo), c.z)
    return mesh
  })
}

let simpleWheelMat: THREE.MeshStandardMaterial | null = null
/** 低画質用: ホイールの絵を省いた真っ黒なタイヤ */
export function createSimpleWheelMaterial(): THREE.MeshStandardMaterial {
  if (!simpleWheelMat) {
    simpleWheelMat = new THREE.MeshStandardMaterial({
      // 真っ黒に潰れないよう、ゴムの暗部階調を残す色と解析反射のリム光
      color: 0x1a1c1f,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0,
      envMapIntensity: 0.7,
    })
    const simpleOpts = { kind: 'wheel' as const, player: false, detail: 0.15, analytic: 0.9 }
    const simpleUniforms = createCarVisualUniforms(simpleOpts)
    simpleWheelMat.userData.carVisualUniforms = simpleUniforms
    simpleWheelMat.userData.carVisualKind = 'wheel'
    simpleWheelMat.onBeforeCompile = (shader) =>
      injectCarVisualShader(shader, simpleOpts, simpleUniforms)
    simpleWheelMat.customProgramCacheKey = () => 'car-wheel-simple-visuals'
  }
  return simpleWheelMat
}
