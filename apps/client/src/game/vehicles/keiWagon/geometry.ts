/**
 * kei-wagon（パレットSW）専用モデルのジオメトリ基盤。
 *
 * 座標は CarFactory 共通: +X 前、+Y 上、+Z 右。原点は車体中心直下の地面。
 * 部品は材質ごとに Parts（BufferGeometry の配列）へ溜めて最後に統合するので、
 * draw call は既存の body / glass / rearGlass / lights / heads / fog / reverse /
 * indicatorsL / indicatorsR に、透明レンズ用の lens を足した 10 本だけになる。
 *
 * 頂点色の約束はボディ材質（createBodyMaterial）の仕分けに合わせる:
 * - 白 (1,1,1) = 塗装（ボディカラー＋クリア層）
 * - CHROME / HUB / METAL の正確な値 = 金属（メッキ・アルミ）
 * - それ以外 = 樹脂（塗装色に染まらず、色 × 0.55 のつや消し）
 * そのため色は 16 進ではなく RGB の組で直接指定する。
 */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export type Rgb = readonly [number, number, number]
export type Pt = readonly [number, number, number]
export type Parts = THREE.BufferGeometry[]

export const PAINT: Rgb = [1, 1, 1]
/** メッキ。ボディ材質が金属として描く正確な値（CarFactory の CHROME と同じ） */
export const CHROME: Rgb = [0.82, 0.84, 0.86]
/** アルミ（HUB と同じ値） */
export const ALLOY: Rgb = [0.55, 0.56, 0.58]
/** 鈍い金属（METAL と同じ値）。リフレクターの奥・ドラム等 */
export const METAL: Rgb = [0.45, 0.46, 0.48]
export const BLACK: Rgb = [0.028, 0.028, 0.032]
export const RESIN: Rgb = [0.09, 0.09, 0.1]
export const DARK_GRAY: Rgb = [0.17, 0.17, 0.18]
export const GRAY: Rgb = [0.38, 0.39, 0.41]
export const LIGHT_GRAY: Rgb = [0.72, 0.74, 0.77]
/** プロジェクターレンズ等の淡いガラス（樹脂扱いで色 × 0.55 になる分、明るめに取る） */
export const LENS_PALE: Rgb = [0.42, 0.54, 0.68]
export const AMBER_DARK: Rgb = [0.16, 0.04, 0.002]
export const RED_DARK: Rgb = [0.52, 0.035, 0.035]
export const INTERIOR: Rgb = [0.14, 0.14, 0.15]
export const SEAT: Rgb = [0.16, 0.16, 0.18]
export const SEAT_DARK: Rgb = [0.17, 0.17, 0.19]

/** 灯火（発光ジオメトリ）の色。材質の色が掛かるものは白で作る */
export const LAMP_WHITE: Rgb = [1, 1, 1]
export const LAMP_RED: Rgb = [1.6, 0.045, 0.045]
export const LAMP_AMBER: Rgb = [2.3, 1.05, 0.08]
export const LAMP_REVERSE: Rgb = [2.2, 2.2, 2.1]

/** 透明レンズ（lens ジオメトリ）の頂点色。材質は半透明で、色で濃さを変える */
export const LENS_CLEAR: Rgb = [0.92, 0.96, 1]
export const LENS_SMOKE: Rgb = [0.42, 0.16, 0.16]

export const mix = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
export const smooth = (t: number) => {
  const u = clamp(t, 0, 1)
  return u * u * (3 - 2 * u)
}
/** 制御点列（[位置, 値] の並び）を滑らかに補間する */
export function curve(pts: readonly (readonly [number, number])[], x: number): number {
  if (x <= pts[0][0]) return pts[0][1]
  for (let i = 1; i < pts.length; i++) {
    if (x > pts[i][0]) continue
    const [x0, y0] = pts[i - 1]
    const [x1, y1] = pts[i]
    return mix(y0, y1, smooth((x - x0) / (x1 - x0)))
  }
  return pts[pts.length - 1][1]
}

/** 部品を色と smoke 属性付きで溜める。統合できるよう属性を position/normal/color/smoke にそろえる */
export function add(dst: Parts, geo: THREE.BufferGeometry, color: Rgb, smoke = 0): void {
  let g = geo
  if (g.index) g = g.toNonIndexed()
  g.clearGroups()
  g.deleteAttribute('uv')
  if (!g.attributes.normal) g.computeVertexNormals()
  const n = g.attributes.position.count
  const colors = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    colors[i * 3] = color[0]
    colors[i * 3 + 1] = color[1]
    colors[i * 3 + 2] = color[2]
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  g.setAttribute('smoke', new THREE.BufferAttribute(new Float32Array(n).fill(smoke), 1))
  dst.push(g)
}

/**
 * パラメトリック曲面パッチ。sample(u, v) が頂点位置を返し、法線は面から求める。
 * 滑らかな曲面は分割を細かく、プレスライン等の折れはパッチを分けて作る。
 */
export function panel(
  dst: Parts,
  color: Rgb,
  nx: number,
  ny: number,
  sample: (u: number, v: number) => Pt,
  flip = false,
  smoke = 0,
): void {
  const pos: number[] = []
  const indices: number[] = []
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      pos.push(...sample(i / nx, j / ny))
      if (!i || !j) continue
      const d = j * (nx + 1) + i
      const a = d - nx - 2
      const b = a + 1
      const c = d - 1
      if (flip) indices.push(a, c, b, b, c, d)
      else indices.push(a, b, c, b, d, c)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  add(dst, geo, color, smoke)
}

export interface BoxOpts {
  radius?: number
  /** XYZ オイラー角（ラジアン） */
  rot?: Pt
  smoke?: number
}
export function box(dst: Parts, color: Rgb, size: Pt, center: Pt, opts: BoxOpts = {}): void {
  const r = opts.radius ?? 0
  const geo: THREE.BufferGeometry =
    r > 0.015
      ? new RoundedBoxGeometry(size[0], size[1], size[2], 1, Math.min(r, Math.min(...size) / 2 - 0.0005))
      : new THREE.BoxGeometry(size[0], size[1], size[2])
  if (opts.rot) geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...opts.rot)))
  geo.translate(center[0], center[1], center[2])
  add(dst, geo, color, opts.smoke ?? 0)
}

/** 楕円体（ミラーカバー・レンズの膨らみ等） */
export function ellipsoid(dst: Parts, color: Rgb, radii: Pt, center: Pt, rot?: Pt, seg = 20): void {
  const sg = Math.min(seg, 14)
  const geo = new THREE.SphereGeometry(1, sg, Math.max(8, Math.round(sg * 0.7)))
  geo.scale(radii[0], radii[1], radii[2])
  if (rot) geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...rot)))
  geo.translate(center[0], center[1], center[2])
  add(dst, geo, color)
}

/** 2 点を結ぶ円柱（ステー・ワイパーアーム等）。r2 を変えると円錐台 */
export function rod(dst: Parts, color: Rgb, a: Pt, b: Pt, r: number, r2 = r, seg = 10): void {
  const va = new THREE.Vector3(...a)
  const vb = new THREE.Vector3(...b)
  const dir = new THREE.Vector3().subVectors(vb, va)
  const len = dir.length()
  const geo = new THREE.CylinderGeometry(r2, r, len, Math.min(seg, 16))
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()))
  const mid = va.add(vb).multiplyScalar(0.5)
  geo.translate(mid.x, mid.y, mid.z)
  add(dst, geo, color)
}

/** 曲線に沿ったチューブ（モール・レール・グリルバー等） */
export function tube(dst: Parts, color: Rgb, points: Pt[], r: number, seg = 24, radial = 6): void {
  const curve3 = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)))
  add(dst, new THREE.TubeGeometry(curve3, Math.min(seg, 32), r, Math.min(radial, 6), false), color)
}

/** 円盤（発光面・リフレクター底等）。normal の向きを向く */
export function disc(dst: Parts, color: Rgb, center: Pt, normal: Pt, r: number, seg = 28, smoke = 0): void {
  const geo = new THREE.CircleGeometry(r, Math.min(seg, 20))
  geo.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...normal).normalize()),
  )
  geo.translate(center[0], center[1], center[2])
  add(dst, geo, color, smoke)
}

/** 円環（プロジェクターの縁取り等） */
export function ring(dst: Parts, color: Rgb, center: Pt, normal: Pt, rIn: number, rOut: number, seg = 32): void {
  const geo = new THREE.RingGeometry(rIn, rOut, Math.min(seg, 28))
  geo.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...normal).normalize()),
  )
  geo.translate(center[0], center[1], center[2])
  add(dst, geo, color)
}

/** トーラス（ステアリング・リムの段差等）。normal が軸方向 */
export function torus(
  dst: Parts,
  color: Rgb,
  center: Pt,
  normal: Pt,
  r: number,
  tubeR: number,
  arc = Math.PI * 2,
  rotZ = 0,
): void {
  const geo = new THREE.TorusGeometry(r, tubeR, 6, 24, arc)
  if (rotZ) geo.rotateZ(rotZ)
  geo.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...normal).normalize()),
  )
  geo.translate(center[0], center[1], center[2])
  add(dst, geo, color)
}

/** 溜めた部品を 1 つのジオメトリに統合する（空なら空ジオメトリ） */
export function mergeParts(parts: Parts): THREE.BufferGeometry {
  if (parts.length === 0) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute([], 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute([], 3))
    g.setAttribute('smoke', new THREE.Float32BufferAttribute([], 1))
    return g
  }
  const merged = mergeGeometries(parts)
  if (!merged) throw new Error('keiWagon: geometry merge failed')
  return merged
}

/** 材質ごとの部品の受け皿。既存 CarGeometry の各ジオメトリに対応する */
export interface Ctx {
  body: Parts
  glass: Parts
  rearGlass: Parts
  /** 透明レンズ（ヘッドライト・テール・フォグの外側カバー）。任意拡張 */
  lens: Parts
  lights: Parts
  heads: Parts
  fog: Parts
  reverse: Parts
  indL: Parts
  indR: Parts
}
export function newCtx(): Ctx {
  return { body: [], glass: [], rearGlass: [], lens: [], lights: [], heads: [], fog: [], reverse: [], indL: [], indR: [] }
}

/** 三角形数（計測・テスト用） */
export function triangles(g: THREE.BufferGeometry): number {
  return (g.index ? g.index.count : g.attributes.position.count) / 3
}
