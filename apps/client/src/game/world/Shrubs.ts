/**
 * 低木・植栽帯・樹木足元の土の描画（G10、2026-12-26）。
 *
 * 配置計画は shrubPlan.ts（純粋計算）。ここは 200m タイルごとの
 * InstancedMesh（種類ごとに最大1つ = タイルあたり最大6描画命令。K12 の
 * 立体草を含む）で、文脈つき区間（盛土法面・高架下・敷地境界・河川敷）も
 * 同じ setInputs/addInputs の strips で受ける。
 * update() で近くのタイルだけ作って表示し、遠ざかったタイルは捨てる
 * （Props.ts と同じ流儀）。中画質以上だけ有効（shrubGate）。
 *
 * 接続（統合担当向け。Game.ts / Props.ts はこのモジュールからは触らない）:
 * - 生成: Props 生成直後に `new Shrubs({ quality: this.quality... })` し
 *   `scene.add(shrubs.group)`。画質プリセット名が無い場合は
 *   `{ treeDensity: quality.treeDensity, lite: quality.lite }` でもよい
 * - 入力: `shrubs.setInputs(trees, strips)`。trees は Props の配置
 *   （kind=K_TREE の x/y/z/variant=species/clear に、計画時の
 *   outX/outZ/dirX/dirZ を足したもの）、strips は Props の植樹帯ループ
 *   （sideAt の plant>=0.9 区間）から作る。公園の木は habitat:'park' で
 *   addInputs() により後から足せる
 * - 更新: ストリーム更新で `shrubs.update(streamCx, streamCz, detail())`
 * - 画質変更: `shrubs.setQuality(level, lite)`（作ったタイルは作り直す）
 * - 季節: 既定で season.ts の現在値を読む。明示するなら setSeason(bloom, doy)
 * - 破棄: `shrubs.dispose()`（group は呼び出し側で scene から外す）
 *
 * 風の揺れは Trees.ts の applyTreeWindSway を葉マテリアルに当てる。
 * 揺れ量は高さ1.2mから効く形（natureMath.treeSwayAmount）で、低木は
 * 高さ約0.9m以下なので実質静止し、樹冠だけが揺れる実物どおりの見え方になる。
 * 逆光透過（P2）も同じパッチで効き、花つき低木は僅かに透けて光る。
 */
import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {
  contextTint,
  filterShrubsByGate,
  grassBrightness,
  planShrubs,
  seasonalShrubTint,
  shrubGate,
  shrubGateForDensity,
  shrubTileKey,
  SHRUB_TILE,
  type ShrubContext,
  type ShrubGate,
  type ShrubKind,
  type ShrubPlacement,
  type ShrubQualityLevel,
  type ShrubStripInput,
  type ShrubTreeInput,
} from './shrubPlan.ts'
import { currentBloom, currentDayOfYear } from './season.ts'
import { applyTreeWindSway } from './Trees.ts'

export type { ShrubQualityLevel, ShrubStripInput, ShrubTreeInput } from './shrubPlan.ts'

const KINDS: ShrubKind[] = ['round', 'trimmed', 'flower', 'soilRing', 'soilStrip', 'grass']
const KIND_INDEX: Record<ShrubKind, number> = {
  round: 0, trimmed: 1, flower: 2, soilRing: 3, soilStrip: 4, grass: 5,
}
/** 種類ごとの表示距離の倍率（土は小さいので早めに消す） */
const KIND_VIEW_FACTOR: Record<ShrubKind, number> = {
  round: 1, trimmed: 1, flower: 1, soilRing: 0.75, soilStrip: 0.85, grass: 0.85,
}
/** K12 文脈の詰め込み番号（配置の空き要素に入れる） */
const CONTEXTS: ShrubContext[] = ['planting', 'embankment', 'viaduct', 'boundary', 'riverside']
const CONTEXT_INDEX: Record<ShrubContext, number> = {
  planting: 0, embankment: 1, viaduct: 2, boundary: 3, riverside: 4,
}
/** 1回の update で作るタイル数の上限（残りは次の update。Props の時間予算と同趣旨） */
const MAX_BUILDS_PER_UPDATE = 3

type Col = [number, number, number]

/** 決定的な乱数（ジオメトリ生成専用。Trees.ts と同じ形） */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function mix(a: Col, b: Col, t: number): Col {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

function dirNoise(x: number, y: number, z: number, seed: number): number {
  const s = seed * 1.618
  return (
    Math.sin(x * 3.1 + s) * 0.45 +
    Math.sin(y * 4.3 + z * 2.2 + s * 1.7) * 0.35 +
    Math.sin(z * 5.1 + x * 1.9 + s * 0.6) * 0.2
  )
}

function finish(geoIn: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = geoIn.index ? geoIn.toNonIndexed() : geoIn
  geo.deleteAttribute('uv')
  return geo
}

/** 面ごとの明暗＋高さグラデーションの頂点色（Trees.ts colorize の簡易版） */
function colorize(
  geo: THREE.BufferGeometry,
  base: Col,
  opts: { seed?: number; jitter?: number; y0?: number; y1?: number; dark?: Col; accent?: Col; accentRate?: number } = {},
): THREE.BufferGeometry {
  const g = finish(geo)
  const pos = g.attributes.position
  const n = pos.count
  const arr = new Float32Array(n * 3)
  const rand = rng((opts.seed ?? 1) * 7919 + 13)
  const jitter = opts.jitter ?? 0.16
  const y0 = opts.y0 ?? 0
  const y1 = opts.y1 ?? 1
  for (let f = 0; f < n; f += 3) {
    const faceRand = rand()
    const useAccent = opts.accent !== undefined && faceRand < (opts.accentRate ?? 0.06)
    const shade = 1 + (rand() * 2 - 1) * jitter
    for (let k = 0; k < 3; k++) {
      const i = f + k
      const t = y1 > y0 ? Math.min(1, Math.max(0, (pos.getY(i) - y0) / (y1 - y0))) : 0.5
      const col = useAccent
        ? opts.accent!
        : opts.dark
          ? mix(opts.dark, base, 0.35 + t * 0.65)
          : base
      const c = shade * (0.82 + t * 0.3)
      arr[i * 3] = col[0] * c
      arr[i * 3 + 1] = col[1] * c
      arr[i * 3 + 2] = col[2] * c
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return g
}

interface Palette { dark: Col; base: Col; light: Col; accent?: Col; accentRate?: number }

/** 葉の塊1つ（Trees.ts leafCluster の簡易版。detail 0 = 20三角形） */
function leafCluster(
  cx: number, cy: number, cz: number,
  rx: number, ry: number, rz: number,
  pal: Palette, seed: number,
): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 0)
  const pos = g.attributes.position
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize()
    const bump = 1 + dirNoise(v.x, v.y, v.z, seed) * 0.22
    pos.setXYZ(i, cx + v.x * rx * bump, cy + v.y * ry * bump, cz + v.z * rz * bump)
  }
  g = mergeVertices(g)
  g.computeVertexNormals()
  const out = finish(g)
  const p2 = out.attributes.position
  const n = p2.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const dy = (p2.getY(i) - cy) / Math.max(ry, 0.001)
    const dx = (p2.getX(i) - cx) / Math.max(rx, 0.001)
    const dz = (p2.getZ(i) - cz) / Math.max(rz, 0.001)
    let t = 0.35 + dy * 0.35 + dirNoise(dx, dy, dz, seed + 3) * 0.18
    t = Math.min(1, Math.max(0, t))
    let col = t < 0.5 ? mix(pal.dark, pal.base, t * 2) : mix(pal.base, pal.light, (t - 0.5) * 2)
    if (pal.accent && dy > -0.1) {
      const a = dirNoise(dx * 1.8, dy * 1.8, dz * 1.8, seed + 21)
      const th = 1 - (pal.accentRate ?? 0.05) * 6
      if (a > th) col = mix(col, pal.accent, Math.min(0.7, (a - th) * 2.4))
    }
    const shade = 1 + dirNoise(dx * 3.4, dy * 3.4, dz * 3.4, seed + 9) * 0.16
    arr[i * 3] = col[0] * shade
    arr[i * 3 + 1] = col[1] * shade
    arr[i * 3 + 2] = col[2] * shade
  }
  out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return out
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)
  if (!g) throw new Error('Shrubs: geometry merge failed')
  g.computeBoundingSphere()
  return g
}

/**
 * 種類ごとのジオメトリ（幅1m・足元原点・+Y上。soilRing は半径1m基準）。
 * 1個あたり数十〜百数十三角形に抑え、インスタンシング前提。
 * 既存の植え込み（Trees.ts hedge*、植え枡つき約1.8m幅）より小さく、
 * 植え枡なしで土の上に直接生える形にして役割を分ける。
 */
export function buildShrubGeometries(): Record<ShrubKind, THREE.BufferGeometry> {
  // 丸い低木: 葉の塊3つ（芯＋脇）
  const roundPal: Palette = { dark: [0.06, 0.14, 0.06], base: [0.14, 0.31, 0.12], light: [0.3, 0.48, 0.18] }
  const round = merge([
    leafCluster(0, 0.42, 0, 0.46, 0.4, 0.44, roundPal, 201),
    leafCluster(-0.3, 0.3, 0.14, 0.3, 0.26, 0.28, roundPal, 208),
    leafCluster(0.32, 0.32, -0.1, 0.28, 0.24, 0.27, roundPal, 215),
  ])
  // 花つき低木（サツキ風）: 濃い緑に薄桃の花
  const flowerPal: Palette = {
    dark: [0.05, 0.13, 0.06], base: [0.12, 0.28, 0.11], light: [0.25, 0.43, 0.16],
    accent: [0.82, 0.54, 0.6], accentRate: 0.18,
  }
  const flower = merge([
    leafCluster(0, 0.4, 0, 0.47, 0.38, 0.45, flowerPal, 301),
    leafCluster(-0.32, 0.28, -0.08, 0.29, 0.24, 0.27, flowerPal, 308),
    leafCluster(0.3, 0.3, 0.16, 0.27, 0.23, 0.26, flowerPal, 315),
  ])
  // 刈り込み: 角を落とした箱（長さ方向は配置側で1.9倍に伸ばす）
  const trimmedGeo = new THREE.BoxGeometry(0.92, 0.58, 0.86, 5, 2, 2)
  {
    const pos = trimmedGeo.attributes.position
    const v = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
      const n = dirNoise(v.x * 2.2, v.y * 2.6, v.z * 2.6, 401)
      const lift = v.y > 0 ? n * 0.05 : 0
      // 上面の角を落として刈り込みらしく
      const taper = v.y > 0.2 ? 0.88 : 1
      pos.setXYZ(i, v.x * taper + Math.sign(v.x) * Math.abs(n) * 0.015, v.y + lift, v.z * taper + Math.sign(v.z) * Math.abs(n) * 0.02)
    }
    trimmedGeo.translate(0, 0.36, 0)
    trimmedGeo.computeVertexNormals()
  }
  const trimmed = merge([
    colorize(trimmedGeo, [0.15, 0.33, 0.12], {
      seed: 402, jitter: 0.18, y0: 0.05, y1: 0.7, dark: [0.06, 0.15, 0.06],
    }),
  ])
  // 足元の土・落ち葉の輪: 内側は植え枡（半幅0.6m）が入るよう空ける。
  // 配置側で半径に合わせて拡縮する（半径1m基準、内半径0.5m）
  const ringGeo = new THREE.RingGeometry(0.5, 1, 16, 1)
  ringGeo.rotateX(-Math.PI / 2)
  {
    const pos = ringGeo.attributes.position
    const rand = rng(501)
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i)
      const r = Math.hypot(x, z)
      if (r > 0.9) {
        const k = 0.88 + rand() * 0.2 // 外周を不揃いにして円盤感を消す
        pos.setX(i, x * k)
        pos.setZ(i, z * k)
      }
    }
    ringGeo.computeVertexNormals()
  }
  const soilRing = merge([
    colorize(ringGeo, [0.29, 0.23, 0.15], {
      seed: 502, jitter: 0.3, accent: [0.37, 0.3, 0.14], accentRate: 0.35,
    }),
  ])
  // 植栽帯の土: 幅1m・長さ1m基準の低い箱（上面=土、側面=縁石風）
  const stripGeo = new THREE.BoxGeometry(1, 0.09, 1)
  stripGeo.translate(0, 0.045, 0)
  const soilStrip = (() => {
    const g = finish(stripGeo)
    const pos = g.attributes.position
    const nor = g.attributes.normal
    const n = pos.count
    const arr = new Float32Array(n * 3)
    const rand = rng(601)
    for (let f = 0; f < n; f += 3) {
      const top = nor.getY(f) > 0.5
      const base: Col = top ? [0.27, 0.21, 0.14] : [0.46, 0.44, 0.41]
      const shade = 1 + (rand() * 2 - 1) * (top ? 0.22 : 0.06)
      for (let k = 0; k < 3; k++) {
        const i = f + k
        arr[i * 3] = base[0] * shade
        arr[i * 3 + 1] = base[1] * shade
        arr[i * 3 + 2] = base[2] * shade
      }
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
    return merge([g])
  })()
  // 立体草（K12）: 低い草の山＋細い葉の房（円錐）。アルファカードにせず
  // 体積で持つので両面描画が要らず、法面・河川敷の量感になる。
  // 明るさのむらは個体色（grassBrightness）で大きく振る
  const grassPal: Palette = { dark: [0.07, 0.17, 0.05], base: [0.18, 0.38, 0.11], light: [0.42, 0.6, 0.2] }
  const grassParts: THREE.BufferGeometry[] = [
    leafCluster(0, 0.16, 0, 0.48, 0.2, 0.46, grassPal, 701),
    leafCluster(-0.28, 0.12, 0.16, 0.3, 0.15, 0.28, grassPal, 708),
    leafCluster(0.3, 0.13, -0.14, 0.28, 0.16, 0.27, grassPal, 715),
  ]
  {
    const rand = rng(721)
    for (let i = 0; i < 9; i++) {
      const ang = rand() * Math.PI * 2
      const dist = rand() * 0.34
      const h = 0.34 + rand() * 0.3
      const cone = new THREE.ConeGeometry(0.055 + rand() * 0.04, h, 5, 1)
      cone.translate(Math.cos(ang) * dist, h / 2, Math.sin(ang) * dist)
      grassParts.push(colorize(cone, [0.3, 0.52, 0.16], {
        seed: 730 + i, jitter: 0.2, y0: 0, y1: 0.6, dark: [0.1, 0.24, 0.07],
      }))
    }
  }
  const grass = merge(grassParts)
  return { round, trimmed, flower, soilRing, soilStrip, grass }
}

export interface ShrubsOptions {
  /** 画質プリセット名（優先）。low / lite では無効 */
  quality?: ShrubQualityLevel
  /** 軽量シェーダー（低画質）か */
  lite?: boolean
  /** quality が無いときの代替（カスタム画質の treeDensity） */
  treeDensity?: number
  /** 開花度・通日の上書き（省略時は season.ts の現在値） */
  bloom?: number
  dayOfYear?: number
}

interface BuiltTile {
  cx: number
  cz: number
  group: THREE.Group
  /** 種類ごとのメッシュと、その配置（季節の色付け直し用） */
  meshes: { kind: ShrubKind; mesh: THREE.InstancedMesh; items: ShrubPlacement[] }[]
}

/** 配置の詰め込み形式（1件13要素。clearDist / lateralRadius は計画時に使い終わるので持たない） */
const PACK_STRIDE = 13

function packPlacements(list: readonly ShrubPlacement[]): Float32Array {
  const out = new Float32Array(list.length * PACK_STRIDE)
  list.forEach((p, i) => {
    const o = i * PACK_STRIDE
    out[o] = KIND_INDEX[p.kind]
    out[o + 1] = p.x; out[o + 2] = p.y; out[o + 3] = p.z
    out[o + 4] = p.yaw
    out[o + 5] = p.sx; out[o + 6] = p.sy; out[o + 7] = p.sz
    out[o + 8] = p.threshold; out[o + 9] = p.priority; out[o + 10] = p.tintSeed
    out[o + 11] = p.sakura ? 1 : 0
    out[o + 12] = CONTEXT_INDEX[p.context]
  })
  return out
}

function unpackPlacements(packed: Float32Array): ShrubPlacement[] {
  const out: ShrubPlacement[] = []
  for (let o = 0; o + PACK_STRIDE <= packed.length; o += PACK_STRIDE) {
    out.push({
      kind: KINDS[packed[o]] ?? 'round',
      x: packed[o + 1], y: packed[o + 2], z: packed[o + 3],
      yaw: packed[o + 4],
      sx: packed[o + 5], sy: packed[o + 6], sz: packed[o + 7],
      lateralRadius: 0,
      clearDist: Infinity,
      threshold: packed[o + 8],
      priority: packed[o + 9],
      tintSeed: packed[o + 10],
      sakura: packed[o + 11] > 0,
      context: CONTEXTS[packed[o + 12]] ?? 'planting',
    })
  }
  return out
}

export class Shrubs {
  readonly group = new THREE.Group()

  private gate: ShrubGate
  private bloom: number
  private dayOfYear: number
  private seasonPinned: boolean
  /**
   * タイルキー → 配置（全件保持。描画は近傍タイルだけインスタンス化する）。
   * 全域分の配置をオブジェクトで持つと数十MBになりうるため、
   * 1件13要素の Float32Array に詰めて保持し、タイル構築時だけ戻す
   */
  private byTile = new Map<string, Float32Array>()
  private totalPlacements = 0
  private tiles = new Map<string, BuiltTile>()
  private geos: Record<ShrubKind, THREE.BufferGeometry> | null = null
  private leafMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.95, envMapIntensity: 0.35,
  })
  private soilMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 1, envMapIntensity: 0.2,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  })
  private disposed = false
  private pendingBuild = false
  private lastX = 0
  private lastZ = 0
  private hasUpdated = false

  constructor(opts: ShrubsOptions = {}) {
    this.gate = opts.quality !== undefined
      ? shrubGate(opts.quality, opts.lite)
      : shrubGateForDensity(opts.treeDensity ?? 0, opts.lite)
    this.seasonPinned = opts.bloom !== undefined || opts.dayOfYear !== undefined
    this.bloom = opts.bloom ?? currentBloom()
    this.dayOfYear = opts.dayOfYear ?? currentDayOfYear()
    applyTreeWindSway(this.leafMat)
  }

  get enabled(): boolean {
    return this.gate.enabled && !this.disposed
  }

  /** 配置の総数（間引き前） */
  get placementCount(): number {
    return this.totalPlacements
  }

  /** 入力を置き換える（街路樹・植樹帯の一括投入用） */
  setInputs(trees: readonly ShrubTreeInput[], strips: readonly ShrubStripInput[] = []): void {
    this.byTile.clear()
    this.totalPlacements = 0
    this.clearTiles()
    this.addPlacements(planShrubs(trees, strips))
    this.rebuildIfUpdated()
  }

  /** 入力を追加する（公園タイルの到着など、後から足す用） */
  addInputs(trees: readonly ShrubTreeInput[], strips: readonly ShrubStripInput[] = []): void {
    const placements = planShrubs(trees, strips)
    const touched = new Set<string>()
    for (const p of placements) touched.add(shrubTileKey(p.x, p.z))
    this.addPlacements(placements)
    // 既に作ってあるタイルへ足した分は作り直す
    for (const key of touched) {
      const tile = this.tiles.get(key)
      if (tile) {
        this.disposeTile(tile)
        this.tiles.delete(key)
      }
    }
    this.rebuildIfUpdated()
  }

  private addPlacements(placements: ShrubPlacement[]): void {
    const grouped = new Map<string, ShrubPlacement[]>()
    for (const p of placements) {
      const key = shrubTileKey(p.x, p.z)
      const arr = grouped.get(key)
      if (arr) arr.push(p)
      else grouped.set(key, [p])
    }
    for (const [key, arr] of grouped) {
      const packed = packPlacements(arr)
      const prev = this.byTile.get(key)
      if (prev) {
        const merged = new Float32Array(prev.length + packed.length)
        merged.set(prev)
        merged.set(packed, prev.length)
        this.byTile.set(key, merged)
      } else {
        this.byTile.set(key, packed)
      }
      this.totalPlacements += arr.length
    }
  }

  private rebuildIfUpdated(): void {
    if (this.hasUpdated) this.update(this.lastX, this.lastZ, this.gate.viewDist)
  }

  /** 画質変更（ゲートが変われば作ったタイルを作り直す） */
  setQuality(level: ShrubQualityLevel, lite = false): void {
    this.applyGate(shrubGate(level, lite))
  }

  /** カスタム画質用（treeDensity からゲートを決める） */
  setDensity(treeDensity: number, lite = false): void {
    this.applyGate(shrubGateForDensity(treeDensity, lite))
  }

  private applyGate(gate: ShrubGate): void {
    const same =
      gate.enabled === this.gate.enabled &&
      gate.density === this.gate.density &&
      gate.viewDist === this.gate.viewDist &&
      gate.capPerTile === this.gate.capPerTile &&
      gate.massCapPerTile === this.gate.massCapPerTile
    this.gate = gate
    if (same || this.disposed) return
    this.clearTiles()
    this.rebuildIfUpdated()
  }

  /** 季節を明示する（省略時は update ごとに season.ts の現在値を読む） */
  setSeason(bloom: number, dayOfYear: number): void {
    this.seasonPinned = true
    this.bloom = bloom
    this.dayOfYear = dayOfYear
    this.recolorAll()
  }

  /**
   * 近傍タイルの構築・表示切替・破棄。radius は呼び出し側の詳細半径で、
   * 実際の表示は画質ゲートの viewDist で頭打ちになる。
   */
  update(x: number, z: number, radius = this.gate.viewDist): void {
    if (this.disposed) return
    this.lastX = x
    this.lastZ = z
    this.hasUpdated = true
    if (!this.gate.enabled) return
    if (!this.seasonPinned) {
      const bloom = currentBloom()
      const doy = currentDayOfYear()
      if (Math.abs(bloom - this.bloom) > 0.02 || doy !== this.dayOfYear) {
        this.bloom = bloom
        this.dayOfYear = doy
        this.recolorAll()
      }
    }
    const view = Math.min(Math.max(radius, 0), this.gate.viewDist)
    if (view <= 0) return
    const halfDiag = SHRUB_TILE * 0.71

    // 近いタイルから作る（1回の構築数を区切る）
    const wanted: { key: string; cx: number; cz: number; d: number }[] = []
    const tx0 = Math.floor((x - view) / SHRUB_TILE)
    const tx1 = Math.floor((x + view) / SHRUB_TILE)
    const tz0 = Math.floor((z - view) / SHRUB_TILE)
    const tz1 = Math.floor((z + view) / SHRUB_TILE)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const key = `${tx}_${tz}`
        if (!this.byTile.has(key) || this.tiles.has(key)) continue
        const cx = (tx + 0.5) * SHRUB_TILE
        const cz = (tz + 0.5) * SHRUB_TILE
        const d = Math.hypot(cx - x, cz - z)
        if (d < view + halfDiag) wanted.push({ key, cx, cz, d })
      }
    }
    wanted.sort((a, b) => a.d - b.d)
    this.pendingBuild = wanted.length > MAX_BUILDS_PER_UPDATE
    for (const w of wanted.slice(0, MAX_BUILDS_PER_UPDATE)) {
      const tile = this.buildTile(w.key, w.cx, w.cz)
      this.tiles.set(w.key, tile)
      this.group.add(tile.group)
    }

    // 遠ざかったタイルは捨てる（少し余分に残して往復で作り直さない）。
    // 近いタイルは種類ごとの表示距離で切り替える
    for (const [key, tile] of this.tiles) {
      const d = Math.hypot(tile.cx - x, tile.cz - z)
      if (d > view + halfDiag + 160) {
        this.disposeTile(tile)
        this.tiles.delete(key)
        continue
      }
      const near = d - halfDiag
      tile.group.visible = near < view
      if (!tile.group.visible) continue
      for (const m of tile.meshes) {
        m.mesh.visible = near < view * KIND_VIEW_FACTOR[m.kind]
      }
    }
  }

  private buildTile(key: string, cx: number, cz: number): BuiltTile {
    if (!this.geos) this.geos = buildShrubGeometries()
    const packed = this.byTile.get(key)
    const all = packed ? unpackPlacements(packed) : []
    // 密度とタイル上限の間引き（shrubPlan の判定そのまま）
    const kept = filterShrubsByGate(all, this.gate)
    const byKind = new Map<ShrubKind, ShrubPlacement[]>()
    for (const p of kept) {
      const arr = byKind.get(p.kind)
      if (arr) arr.push(p)
      else byKind.set(p.kind, [p])
    }
    const group = new THREE.Group()
    const meshes: BuiltTile['meshes'] = []
    const m4 = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    for (const kind of KINDS) {
      const items = byKind.get(kind)
      if (!items?.length) continue
      const isSoil = kind === 'soilRing' || kind === 'soilStrip'
      const mesh = new THREE.InstancedMesh(
        this.geos[kind],
        isSoil ? this.soilMat : this.leafMat,
        items.length,
      )
      items.forEach((p, i) => {
        e.set(0, p.yaw, 0)
        q.setFromEuler(e)
        pos.set(p.x, p.y, p.z)
        scl.set(p.sx, p.sy, p.sz)
        m4.compose(pos, q, scl)
        mesh.setMatrixAt(i, m4)
      })
      mesh.instanceMatrix.needsUpdate = true
      // 小さい物なので影は落とさない（影マップの描画命令を増やさない）。
      // 受ける側は有効にして樹冠・建物の影が落ちるようにする
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.computeBoundingSphere()
      group.add(mesh)
      meshes.push({ kind, mesh, items })
    }
    const tile: BuiltTile = { cx, cz, group, meshes }
    this.recolorTile(tile)
    return tile
  }

  private recolorTile(tile: BuiltTile): void {
    const col = new THREE.Color()
    for (const { kind, mesh, items } of tile.meshes) {
      items.forEach((p, i) => {
        const [r, g, b] = seasonalShrubTint(kind, p.sakura, this.bloom, this.dayOfYear)
        const [cr, cg, cb] = contextTint(p.context)
        if (kind === 'grass') {
          // 草は明るさ・黄緑のむらを大きく振る（K12）
          const [br, bg, bb] = grassBrightness(p.tintSeed)
          col.setRGB(r * cr * br, g * cg * bg, b * cb * bb)
        } else {
          const bright = 0.88 + p.tintSeed * 0.2
          col.setRGB(r * cr * bright, g * cg * bright, b * cb * bright)
        }
        mesh.setColorAt(i, col)
      })
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
  }

  private recolorAll(): void {
    for (const tile of this.tiles.values()) this.recolorTile(tile)
  }

  /** 現在の描画規模（確認・診断用） */
  stats(): { placements: number; tilesBuilt: number; instances: number; drawCalls: number; pendingBuild: boolean } {
    let instances = 0
    let drawCalls = 0
    for (const tile of this.tiles.values()) {
      if (!tile.group.visible) continue
      for (const m of tile.meshes) {
        if (!m.mesh.visible) continue
        instances += m.items.length
        drawCalls++
      }
    }
    return {
      placements: this.placementCount,
      tilesBuilt: this.tiles.size,
      instances,
      drawCalls,
      pendingBuild: this.pendingBuild,
    }
  }

  /** タイルのインスタンスバッファを解放する（ジオメトリ・マテリアルは共有なので残す） */
  private disposeTile(tile: BuiltTile): void {
    this.group.remove(tile.group)
    for (const m of tile.meshes) m.mesh.dispose()
  }

  private clearTiles(): void {
    for (const tile of this.tiles.values()) this.disposeTile(tile)
    this.tiles.clear()
    this.pendingBuild = false
  }

  dispose(): void {
    this.disposed = true
    this.clearTiles()
    this.byTile.clear()
    this.totalPlacements = 0
    if (this.geos) for (const kind of KINDS) this.geos[kind].dispose()
    this.geos = null
    this.leafMat.dispose()
    this.soilMat.dispose()
    this.group.clear()
  }
}
