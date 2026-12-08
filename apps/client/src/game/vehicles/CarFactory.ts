/**
 * 車を「横から見たシルエット」を押し出して作る（モデリング不要）。
 *
 * 1台の車 = 下半分（ボディ色）＋ ガラスの箱（細め）＋ 屋根 ＋ タイヤ
 * ライト類は別のジオメトリにして、光らせる（ブルームで光がにじむ）。
 *
 * 形を変えたいときは、PROFILES の数字（x = 後ろから前への位置、y = 高さ、単位 m）をいじる。
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { VEHICLE_TYPES, type CarModel, type VehicleType } from '@shutoko/shared'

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

/** 形のデータがある車種（MOB の車種＋プレイヤー専用のクーペ） */
export type ModelName = VehicleType['name'] | 'coupe'

/** 大きさ（MOB の車種は VEHICLE_TYPES と同じ） */
const DIMS: Record<ModelName, { length: number; width: number }> = {
  sedan: { length: 4.7, width: 1.8 },
  kei: { length: 3.4, width: 1.48 },
  minivan: { length: 4.8, width: 1.8 },
  truck: { length: 7.6, width: 2.2 },
  bus: { length: 10.5, width: 2.5 },
  coupe: { length: 4.5, width: 1.82 },
}

/** プレイヤーが選べる車種の表示名と性能 */
export const PLAYER_CARS: Record<CarModel, { label: string; note: string; maxSpeed: number; accel: number; grip: number }> = {
  sedan: { label: 'セダン', note: 'バランス型。最高速 約260km/h', maxSpeed: 72, accel: 7.5, grip: 10 },
  kei: { label: '軽自動車', note: '小回り重視。最高速 約140km/h', maxSpeed: 39, accel: 5.2, grip: 9.5 },
  minivan: { label: 'ミニバン', note: '背が高く重め。最高速 約190km/h', maxSpeed: 53, accel: 5.8, grip: 8.5 },
  coupe: { label: 'クーペ', note: '加速とグリップが強い。最高速 約290km/h', maxSpeed: 80, accel: 9.2, grip: 11.5 },
}

const PROFILES: Record<ModelName, Profile> = {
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

function extrude(pts: Pt[], depth: number, L: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x - L / 2, y)))
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 1,
    curveSegments: 2,
  })
  g.translate(0, 0, -depth / 2)
  return g
}

export interface CarGeometry {
  name: ModelName
  length: number
  /** バックランプ（バック中だけ表示） */
  reverse: THREE.BufferGeometry
  /** ボディ・タイヤ・車内（不透明） */
  body: THREE.BufferGeometry
  /** ガラス（高画質では透けて見える） */
  glass: THREE.BufferGeometry
  lights: THREE.BufferGeometry
  /** ナンバープレートの位置（車の中心から。x = 前後、y = 高さ） */
  plateRear: { x: number; y: number }
  plateFront: { x: number; y: number }
}

const HEAD = new THREE.Color(2.0, 1.9, 1.7)
const TAIL = new THREE.Color(0.95, 0.008, 0.006)
const PLATE = new THREE.Color(0.85, 0.85, 0.8)
const REVERSE = new THREE.Color(2.2, 2.2, 2.1)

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
  geometryCache.set(name, g)
  return g
}

function createCar(name: ModelName): CarGeometry {
  const p = PROFILES[name]
  const L = DIMS[name].length
  const W = DIMS[name].width
  const parts: THREE.BufferGeometry[] = []
  const glassParts: THREE.BufferGeometry[] = []
  let beltY = Infinity
  let glassMinX = Infinity
  let glassMaxX = -Infinity
  for (const part of p.parts) {
    const g = colorize(extrude(part.pts, W * part.width - 0.08, L), part.color)
    if (part.color === GLASS) {
      glassParts.push(g)
      for (const [x, y] of part.pts) {
        beltY = Math.min(beltY, y)
        glassMinX = Math.min(glassMinX, x)
        glassMaxX = Math.max(glassMaxX, x)
      }
    } else {
      parts.push(g)
    }
  }
  // 車内（ガラスが透けたときに見える座席とダッシュボード）
  if (glassParts.length > 0) {
    const seatW = W * 0.36
    const inX0 = glassMinX - L / 2 + 0.35
    const inX1 = glassMaxX - L / 2 - 0.35
    const rows = Math.max(1, Math.floor((inX1 - inX0) / 1.0))
    for (let r = 0; r < rows; r++) {
      const x = inX0 + ((r + 0.5) * (inX1 - inX0)) / rows
      for (const side of [-1, 1]) {
        const seat = new THREE.BoxGeometry(0.5, 0.55, seatW)
        seat.translate(x, beltY + 0.1, side * W * 0.2)
        parts.push(colorize(seat, INTERIOR))
      }
    }
  }
  for (const wx of p.wheels) {
    for (const side of [-1, 1]) {
      const w = new THREE.CylinderGeometry(p.wheelR, p.wheelR, 0.26, 14)
      w.rotateX(Math.PI / 2)
      w.translate(wx - L / 2, p.wheelR, side * (W / 2 - 0.16))
      parts.push(colorize(w, DARK))
    }
  }
  for (const g of parts) g.deleteAttribute('uv')
  for (const g of glassParts) g.deleteAttribute('uv')
  const body = mergeGeometries(parts)!
  const glass = mergeGeometries(glassParts) ?? new THREE.BufferGeometry()

  const lights: THREE.BufferGeometry[] = []
  const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number, c: THREE.Color) => {
    const b = new THREE.BoxGeometry(sx, sy, sz)
    b.translate(x, y, z)
    b.deleteAttribute('uv')
    lights.push(colorize(b, c))
  }
  const big = name === 'truck' || name === 'bus'
  for (const side of [-1, 1]) {
    box(0.06, 0.14, big ? 0.35 : 0.3, L / 2 + 0.02, p.lightY, side * (W / 2 - 0.3), HEAD)
    box(0.06, big ? 0.3 : 0.12, big ? 0.2 : 0.42, -L / 2 - 0.03, big ? 0.9 : p.lightY + 0.08, side * (W / 2 - 0.28), TAIL)
  }
  const plateY = big ? 0.75 : 0.55
  box(0.04, 0.17, 0.34, -L / 2 - 0.04, plateY, 0, PLATE)
  const lightsGeo = mergeGeometries(lights)!
  // バックランプ（テールランプの内側・少し下）
  lights.length = 0
  for (const side of [-1, 1]) box(0.05, 0.1, 0.16, -L / 2 - 0.035, p.lightY - 0.04, side * (W / 2 - 0.58), REVERSE)
  const reverseGeo = mergeGeometries(lights)!
  return {
    name,
    length: L,
    reverse: reverseGeo,
    body,
    glass,
    lights: lightsGeo,
    plateRear: { x: -L / 2 - 0.07, y: plateY },
    plateFront: { x: L / 2 + 0.06, y: big ? 0.6 : 0.45 },
  }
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

/** 車のボディ用マテリアル（環境マップでツヤが出る） */
export function createBodyMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.55, envMapIntensity: 1.4 })
}

/** ガラスのマテリアル。transparent = true で透明度30%（高画質のみ） */
export function createGlassMaterial(transparent: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.05, metalness: 0.3, envMapIntensity: 1.6 })
  setGlassTransparent(m, transparent)
  return m
}

export function setGlassTransparent(m: THREE.MeshStandardMaterial, transparent: boolean): void {
  m.transparent = transparent
  // 透明度30% = 不透明度0.7
  m.opacity = transparent ? 0.7 : 1
  m.depthWrite = !transparent
  m.color.set(transparent ? 0x22303e : 0x0b0e14)
  m.needsUpdate = true
}

export function createLightsMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })
}
