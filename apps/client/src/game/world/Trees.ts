/**
 * 街路樹・植え込みのジオメトリ（樹種パターンつき）。
 *
 * 実物の街路樹らしく、樹種ごとに樹形（扇形・円錐・傘型・球形・松の段形など）、
 * 幹の太さ・枝分かれ・樹皮の色、葉の色味を変える。樹冠は1つの塊ではなく、
 * 暗い芯の周りに大きさの違う葉の塊を重ね、頂点色で明暗と色むらを付けて
 * 葉の密度感を出す。配置側（Props.ts）は道路の区間ごとに樹種を選び、
 * 個体ごとに回転・縦横のスケール・色味を変えるので、同じ並びでも単調にならない。
 *
 * ローカル座標: 原点 = 足元、+Y = 上。頂点色つき（インスタンス色で微調整）。
 * 1本あたり数百三角形程度に抑え、インスタンシングで大量に描く前提。
 */
import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { gustFactor } from './natureMath.ts'
import { currentBloom } from './season.ts'

type Col = [number, number, number]

export interface TreeSpecies {
  /** 表示名（README・確認用） */
  name: string
  /** 出現の重み（合計に対する割合は Props 側で正規化） */
  weight: number
}

/**
 * 樹種。並び（番号）は GLB・登録簿（tree/0〜6）と対応しているので変えないこと。
 * 樹冠の広い木（ケヤキ・クスノキ・プラタナス・マツ）は歩道から車道の上へ枝が張り出すため
 * 街路樹には植えない（重み 0。2026-12-14）。通常は樹冠の細いイチョウとハナミズキだけを使い、
 * さらに Props.ts で幹から車道の縁までの距離に樹冠が収まるよう横幅を絞る。
 * 例外として開花期（season.ts）だけサクラも街路樹の抽選に入る（2026-12-26 P3。
 * 横幅を絞る処理と樹冠が収まらない場所には植えない判定は従来どおり効く）。
 */
export const TREE_SPECIES: TreeSpecies[] = [
  { name: 'ケヤキ風', weight: 0 },
  { name: 'イチョウ風', weight: 0.6 },
  { name: 'サクラ風', weight: 0 },
  { name: 'クスノキ風', weight: 0 },
  { name: 'プラタナス風', weight: 0 },
  { name: 'マツ風', weight: 0 },
  { name: 'ハナミズキ風', weight: 0.4 },
]

/** サクラの樹種番号（TREE_SPECIES・GLB tree/2 と対応） */
export const SAKURA_SPECIES = 2

export const HEDGE_KINDS = ['刈り込み', '丸い低木', '花つき低木'] as const

/** 決定的な乱数（ジオメトリ生成専用。毎回同じ形になる） */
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

/** 方向ベクトルから決まる疑似ノイズ（-1〜1）。重なった頂点でも同じ値になる */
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

/**
 * 頂点色を付ける。面ごとに明暗のばらつき（jitter）を入れ、
 * 高さによるグラデーション（下は暗く、上は明るく）も掛ける。
 */
function colorize(
  geo: THREE.BufferGeometry,
  base: Col,
  opts: { seed?: number; jitter?: number; topLight?: number; y0?: number; y1?: number; accent?: Col; accentRate?: number } = {},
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
    const faceCol = useAccent ? opts.accent! : base
    const shade = 1 + (rand() * 2 - 1) * jitter
    for (let k = 0; k < 3; k++) {
      const i = f + k
      const t = y1 > y0 ? Math.min(1, Math.max(0, (pos.getY(i) - y0) / (y1 - y0))) : 0.5
      const grad = 1 - (opts.topLight ?? 0) / 2 + (opts.topLight ?? 0) * t
      const c = shade * grad
      arr[i * 3] = faceCol[0] * c
      arr[i * 3 + 1] = faceCol[1] * c
      arr[i * 3 + 2] = faceCol[2] * c
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return g
}

interface Palette {
  dark: Col
  base: Col
  light: Col
  accent?: Col
  accentRate?: number
}

/**
 * 葉の塊1つ。球を方向ノイズで凸凹にし、色は芯に近い下側を暗く、
 * 外側・上側を明るくして葉の密度感を出す。
 */
function leafCluster(
  cx: number, cy: number, cz: number,
  rx: number, ry: number, rz: number,
  pal: Palette, seed: number, detail = 0,
): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail)
  const pos = g.attributes.position
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize()
    const bump = 1 + dirNoise(v.x, v.y, v.z, seed) * 0.24 + dirNoise(v.x * 2.7, v.y * 2.7, v.z * 2.7, seed + 5) * 0.07
    pos.setXYZ(i, cx + v.x * rx * bump, cy + v.y * ry * bump, cz + v.z * rz * bump)
  }
  // 頂点を溶接して滑らかな法線にする（面のカクつきを消し、葉の塊らしく）
  g = mergeVertices(g)
  g.computeVertexNormals()
  const out = finish(g)
  const p2 = out.attributes.position
  const n = p2.count
  const arr = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    // 塊の中での相対位置: 上ほど・外ほど明るい。細かいノイズで葉の明暗を付ける
    const dy = (p2.getY(i) - cy) / Math.max(ry, 0.001)
    const dx = (p2.getX(i) - cx) / Math.max(rx, 0.001)
    const dz = (p2.getZ(i) - cz) / Math.max(rz, 0.001)
    const outness = Math.min(1, Math.hypot(dx, dz))
    let t = 0.32 + dy * 0.34 + outness * 0.22 + dirNoise(dx, dy, dz, seed + 3) * 0.16
    t = Math.min(1, Math.max(0, t))
    let col = t < 0.5 ? mix(pal.dark, pal.base, t * 2) : mix(pal.base, pal.light, (t - 0.5) * 2)
    // 花・紅葉の混ざりはノイズの山の所だけ薄く
    if (pal.accent && dy > -0.2) {
      const a = dirNoise(dx * 1.8, dy * 1.8, dz * 1.8, seed + 21)
      const th = 1 - (pal.accentRate ?? 0.05) * 6
      if (a > th) col = mix(col, pal.accent, Math.min(0.65, (a - th) * 2.2))
    }
    const shade = 1 + dirNoise(dx * 3.4, dy * 3.4, dz * 3.4, seed + 9) * 0.17
    arr[i * 3] = col[0] * shade
    arr[i * 3 + 1] = col[1] * shade
    arr[i * 3 + 2] = col[2] * shade
  }
  out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return out
}

/** 枝・幹の1区間（2点を結ぶ円錐台。樹皮の色むらつき） */
function limb(
  from: [number, number, number], to: [number, number, number],
  r0: number, r1: number, bark: Col, seed: number, seg = 6,
  mottle?: Col,
): THREE.BufferGeometry {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const dir = b.clone().sub(a)
  const len = dir.length()
  const g = new THREE.CylinderGeometry(r1, r0, len, seg, 1, true)
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize())
  g.applyQuaternion(q)
  const mid = a.clone().add(b).multiplyScalar(0.5)
  g.translate(mid.x, mid.y, mid.z)
  // 樹皮: 縦の筋と斑（プラタナスのまだら等）
  const out = finish(g)
  const pos = out.attributes.position
  const n = pos.count
  const arr = new Float32Array(n * 3)
  const rand = rng(seed * 31 + 5)
  for (let f = 0; f < n; f += 3) {
    const shade = 0.82 + rand() * 0.36
    const patch = mottle !== undefined && rand() < 0.3
    const col = patch ? mottle! : bark
    for (let k = 0; k < 3; k++) {
      const i = f + k
      const stripe = 1 + Math.sin(Math.atan2(pos.getZ(i) - mid.z, pos.getX(i) - mid.x) * seg * 1.5 + seed) * 0.07
      const c = shade * stripe
      arr[i * 3] = col[0] * c
      arr[i * 3 + 1] = col[1] * c
      arr[i * 3 + 2] = col[2] * c
    }
  }
  out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  return out
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, col: Col, seed = 1): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d)
  g.translate(x, y, z)
  return colorize(g, col, { seed, jitter: 0.05 })
}

/** 植え枡と土（全樹種共通）。根張りと落ち葉で地面への接地感を出す */
function planter(seed: number): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [
    box(1.2, 0.17, 1.2, 0, 0.085, 0, [0.44, 0.42, 0.4], seed),
    box(1.0, 0.06, 1.0, 0, 0.18, 0, [0.27, 0.22, 0.17], seed + 1),
  ]
  // 根張り（幹の付け根が太る部分）。幹が土から唐突に生える見え方を消す
  const flare = new THREE.CylinderGeometry(0.16, 0.3, 0.34, 8, 1)
  flare.translate(0, 0.3, 0)
  parts.push(colorize(flare, [0.26, 0.21, 0.17], { seed: seed + 2, jitter: 0.12 }))
  // 落ち葉の輪（植え枡の周りの歩道に薄く広がる。色むらで円盤感を消す）
  const litter = new THREE.CircleGeometry(0.92, 14)
  litter.rotateX(-Math.PI / 2)
  const lp = litter.attributes.position
  const rand = rng(seed * 101 + 7)
  for (let i = 1; i < lp.count; i++) {
    const k = 0.82 + rand() * 0.3
    lp.setX(i, lp.getX(i) * k)
    lp.setZ(i, lp.getZ(i) * k)
  }
  litter.translate(0, 0.012, 0)
  parts.push(colorize(litter, [0.3, 0.24, 0.14], {
    seed: seed + 3, jitter: 0.3, accent: [0.36, 0.3, 0.13], accentRate: 0.35,
  }))
  return parts
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false)
  if (!g) throw new Error('Trees: geometry merge failed')
  g.computeBoundingSphere()
  return g
}

interface ClusterSpec {
  x: number; y: number; z: number; r: number; sy?: number
}

/**
 * 樹冠を組む。暗い芯（detail 1）を置き、周りに葉の塊を重ねる。
 * 芯が隙間を埋めるので、塊の間から空が透けて見えない。
 */
function canopy(
  core: ClusterSpec, clusters: ClusterSpec[], pal: Palette, seed: number,
): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = []
  const corePal: Palette = { dark: pal.dark, base: mix(pal.dark, pal.base, 0.45), light: pal.base }
  parts.push(leafCluster(core.x, core.y, core.z, core.r, core.r * (core.sy ?? 1), core.r, corePal, seed, 1))
  clusters.forEach((c, i) => {
    parts.push(leafCluster(c.x, c.y, c.z, c.r, c.r * (c.sy ?? 0.88), c.r, pal, seed + 11 + i * 7, 0))
  })
  return parts
}

/** 楕円体の表面に葉の塊を散らす（上側に寄せると傘型、下を絞ると扇形になる） */
function shellClusters(
  rand: () => number, count: number,
  cx: number, cy: number, cz: number, rx: number, ry: number,
  rMin: number, rMax: number, yBias = 0,
): ClusterSpec[] {
  const out: ClusterSpec[] = []
  for (let i = 0; i < count; i++) {
    const th = rand() * Math.PI * 2
    // yBias > 0 で上側に、< 0 で下側に寄る
    let u = rand() * 2 - 1
    u = Math.sign(u) * Math.pow(Math.abs(u), 1 - yBias * 0.55)
    const ring = Math.sqrt(Math.max(0, 1 - u * u))
    const depth = 0.72 + rand() * 0.3
    out.push({
      x: cx + Math.cos(th) * ring * rx * depth,
      y: cy + u * ry * depth,
      z: cz + Math.sin(th) * ring * rx * depth,
      r: rMin + rand() * (rMax - rMin),
      sy: 0.8 + rand() * 0.25,
    })
  }
  return out
}

/** 幹から樹冠の数か所へ枝を伸ばす */
function branches(
  parts: THREE.BufferGeometry[], from: [number, number, number],
  targets: ClusterSpec[], bark: Col, seed: number, r = 0.055, mottle?: Col,
): void {
  targets.forEach((t, i) => {
    const mid: [number, number, number] = [
      from[0] + (t.x - from[0]) * 0.45,
      from[1] + (t.y - from[1]) * 0.5,
      from[2] + (t.z - from[2]) * 0.45,
    ]
    parts.push(limb(from, mid, r, r * 0.72, bark, seed + i * 3, 5, mottle))
    parts.push(limb(mid, [t.x, t.y - t.r * 0.35, t.z], r * 0.72, r * 0.34, bark, seed + i * 3 + 1, 5, mottle))
  })
}

// ---------------------------------------------------------------------------
// 樹種ごとの形
// ---------------------------------------------------------------------------

function keyaki(): THREE.BufferGeometry {
  // ケヤキ: 幹から枝が扇状に分かれ、上ほど広い樹冠
  const rand = rng(101)
  const bark: Col = [0.3, 0.25, 0.21]
  const pal: Palette = { dark: [0.07, 0.16, 0.06], base: [0.15, 0.33, 0.12], light: [0.31, 0.5, 0.19] }
  const parts: THREE.BufferGeometry[] = [...planter(1)]
  parts.push(limb([0, 0.1, 0], [0.04, 1.6, 0.02], 0.21, 0.155, bark, 2, 7))
  parts.push(limb([0.04, 1.6, 0.02], [0.08, 2.7, 0.04], 0.155, 0.11, bark, 3, 7))
  const clusters = shellClusters(rand, 17, 0.1, 5.0, 0, 2.15, 1.55, 0.62, 1.05, 0.25)
  // 下側は絞る（扇形）
  for (const c of clusters) if (c.y < 4.3) { c.x *= 0.62; c.z *= 0.62 }
  branches(parts, [0.08, 2.55, 0.04], clusters.filter((_, i) => i % 3 === 0), bark, 10, 0.075)
  parts.push(...canopy({ x: 0.1, y: 5.0, z: 0, r: 1.85, sy: 0.82 }, clusters, pal, 20))
  return merge(parts)
}

function icho(): THREE.BufferGeometry {
  // イチョウ: まっすぐな幹に円錐形の樹冠。黄緑で、所々に黄色が混ざる
  const rand = rng(202)
  const bark: Col = [0.26, 0.22, 0.19]
  const pal: Palette = {
    dark: [0.1, 0.2, 0.07], base: [0.24, 0.42, 0.14], light: [0.46, 0.58, 0.2],
    accent: [0.66, 0.56, 0.16], accentRate: 0.1,
  }
  const parts: THREE.BufferGeometry[] = [...planter(2)]
  parts.push(limb([0, 0.1, 0], [0.02, 2.2, 0], 0.19, 0.13, bark, 2, 7))
  parts.push(limb([0.02, 2.2, 0], [0.05, 4.6, 0.02], 0.13, 0.05, bark, 3, 6))
  const clusters: ClusterSpec[] = []
  for (let tier = 0; tier < 6; tier++) {
    const y = 2.9 + tier * 0.78
    const ringR = 1.55 * (1 - tier / 7.5)
    const n = tier < 2 ? 5 : 4
    for (let i = 0; i < n; i++) {
      const th = (i / n) * Math.PI * 2 + tier * 0.7 + rand() * 0.5
      clusters.push({
        x: Math.cos(th) * ringR * (0.75 + rand() * 0.3),
        y: y + (rand() - 0.5) * 0.4,
        z: Math.sin(th) * ringR * (0.75 + rand() * 0.3),
        r: 0.62 + rand() * 0.34, sy: 0.95,
      })
    }
  }
  clusters.push({ x: 0.05, y: 7.15, z: 0.02, r: 0.55, sy: 1.15 })
  branches(parts, [0.03, 2.6, 0.01], clusters.filter((_, i) => i % 5 === 0), bark, 10, 0.05)
  parts.push(...canopy({ x: 0.03, y: 4.9, z: 0, r: 1.25, sy: 1.55 }, clusters, pal, 30))
  return merge(parts)
}

function sakura(bloom: number): THREE.BufferGeometry {
  // サクラ: 横に広い傘型。開花期以外は淡い緑に薄桃色が少し混ざる葉桜、
  // 満開（bloom=1）では樹冠全体が淡い桃色〜白桃色になる（2026-12-26 P3）。
  // ジオメトリは起動時に1回作るため、花色はその時点の開花度で決まる
  const rand = rng(303)
  const bark: Col = [0.24, 0.19, 0.17]
  const b = Math.min(1, Math.max(0, bloom))
  const pal: Palette = {
    dark: mix([0.09, 0.18, 0.08], [0.4, 0.24, 0.29], b),
    base: mix([0.2, 0.38, 0.16], [0.76, 0.52, 0.58], b),
    light: mix([0.4, 0.56, 0.24], [0.97, 0.8, 0.84], b),
    accent: mix([0.74, 0.5, 0.52], [1.0, 0.91, 0.93], b),
    accentRate: 0.12 + 0.1 * b,
  }
  const parts: THREE.BufferGeometry[] = [...planter(3)]
  parts.push(limb([0, 0.1, 0], [-0.12, 1.5, 0.06], 0.23, 0.17, bark, 2, 7))
  parts.push(limb([-0.12, 1.5, 0.06], [-0.2, 2.5, 0.1], 0.17, 0.12, bark, 3, 7))
  const clusters = shellClusters(rand, 19, 0, 4.35, 0, 2.5, 1.05, 0.6, 1.0, 0.35)
  branches(parts, [-0.2, 2.4, 0.1], clusters.filter((_, i) => i % 3 === 0), bark, 10, 0.08)
  parts.push(...canopy({ x: 0, y: 4.35, z: 0, r: 2.05, sy: 0.52 }, clusters, pal, 40))
  return merge(parts)
}

function kusunoki(): THREE.BufferGeometry {
  // クスノキ: 太い幹に丸く密な常緑の樹冠（濃い緑）
  const rand = rng(404)
  const bark: Col = [0.22, 0.18, 0.15]
  const pal: Palette = { dark: [0.05, 0.13, 0.06], base: [0.11, 0.27, 0.11], light: [0.24, 0.42, 0.17] }
  const parts: THREE.BufferGeometry[] = [...planter(4)]
  parts.push(limb([0, 0.1, 0], [0.05, 1.7, -0.03], 0.27, 0.2, bark, 2, 8))
  parts.push(limb([0.05, 1.7, -0.03], [0.1, 2.9, -0.05], 0.2, 0.14, bark, 3, 7))
  const clusters = shellClusters(rand, 20, 0.1, 4.9, 0, 2.0, 1.8, 0.6, 1.0, 0)
  branches(parts, [0.1, 2.75, -0.05], clusters.filter((_, i) => i % 4 === 0), bark, 10, 0.09)
  parts.push(...canopy({ x: 0.1, y: 4.9, z: 0, r: 1.9, sy: 0.95 }, clusters, pal, 50))
  return merge(parts)
}

function platanus(): THREE.BufferGeometry {
  // プラタナス: 背が高く、樹皮がまだら。大きな葉の塊
  const rand = rng(505)
  const bark: Col = [0.34, 0.3, 0.25]
  const mottle: Col = [0.55, 0.52, 0.44]
  const pal: Palette = { dark: [0.08, 0.18, 0.07], base: [0.18, 0.37, 0.14], light: [0.38, 0.56, 0.22] }
  const parts: THREE.BufferGeometry[] = [...planter(5)]
  parts.push(limb([0, 0.1, 0], [-0.05, 2.0, 0.04], 0.24, 0.17, bark, 2, 8, mottle))
  parts.push(limb([-0.05, 2.0, 0.04], [-0.1, 3.6, 0.08], 0.17, 0.11, bark, 3, 7, mottle))
  const clusters = shellClusters(rand, 16, -0.05, 5.9, 0.05, 2.2, 1.9, 0.78, 1.25, 0.1)
  branches(parts, [-0.1, 3.45, 0.08], clusters.filter((_, i) => i % 3 === 0), bark, 10, 0.08, mottle)
  parts.push(...canopy({ x: -0.05, y: 5.9, z: 0.05, r: 1.95, sy: 0.95 }, clusters, pal, 60))
  return merge(parts)
}

function matsu(): THREE.BufferGeometry {
  // マツ: 曲がった幹に、平たい葉の段（パッド）が不規則に付く
  const rand = rng(606)
  const bark: Col = [0.2, 0.15, 0.12]
  const pal: Palette = { dark: [0.04, 0.11, 0.06], base: [0.09, 0.23, 0.1], light: [0.2, 0.36, 0.15] }
  const parts: THREE.BufferGeometry[] = [...planter(6)]
  const trunkPts: [number, number, number][] = [
    [0, 0.1, 0], [0.18, 1.3, 0.05], [0.05, 2.5, -0.08], [0.34, 3.7, 0.1], [0.3, 4.8, 0.05],
  ]
  for (let i = 0; i < trunkPts.length - 1; i++) {
    parts.push(limb(trunkPts[i], trunkPts[i + 1], 0.2 - i * 0.035, 0.165 - i * 0.035, bark, 2 + i, 7))
  }
  // 段形のパッド（平たく広い塊を枝先に）
  const pads: { from: [number, number, number]; c: ClusterSpec }[] = [
    { from: trunkPts[1], c: { x: -1.35, y: 2.15, z: 0.5, r: 1.05, sy: 0.34 } },
    { from: trunkPts[2], c: { x: 1.5, y: 3.15, z: -0.45, r: 1.2, sy: 0.34 } },
    { from: trunkPts[2], c: { x: -1.15, y: 3.55, z: -0.75, r: 0.95, sy: 0.36 } },
    { from: trunkPts[3], c: { x: 1.35, y: 4.45, z: 0.65, r: 1.05, sy: 0.36 } },
    { from: trunkPts[4], c: { x: 0.3, y: 5.55, z: 0.05, r: 1.15, sy: 0.42 } },
    { from: trunkPts[3], c: { x: -0.85, y: 4.85, z: 0.35, r: 0.8, sy: 0.38 } },
  ]
  for (const [i, pad] of pads.entries()) {
    const mid: [number, number, number] = [
      pad.from[0] + (pad.c.x - pad.from[0]) * 0.55,
      pad.from[1] + (pad.c.y - pad.from[1]) * 0.45,
      pad.from[2] + (pad.c.z - pad.from[2]) * 0.55,
    ]
    parts.push(limb(pad.from, mid, 0.07, 0.05, bark, 20 + i * 2, 5))
    parts.push(limb(mid, [pad.c.x, pad.c.y - 0.12, pad.c.z], 0.05, 0.028, bark, 21 + i * 2, 5))
    // パッドは小さい塊の寄せ集めで縁を不規則に
    parts.push(leafCluster(pad.c.x, pad.c.y, pad.c.z, pad.c.r, pad.c.r * (pad.c.sy ?? 0.35), pad.c.r * 0.85, pal, 70 + i * 9, 1))
    for (let k = 0; k < 3; k++) {
      const th = rand() * Math.PI * 2
      parts.push(leafCluster(
        pad.c.x + Math.cos(th) * pad.c.r * 0.8,
        pad.c.y + (rand() - 0.5) * 0.22,
        pad.c.z + Math.sin(th) * pad.c.r * 0.68,
        pad.c.r * 0.42, pad.c.r * 0.2, pad.c.r * 0.42, pal, 75 + i * 9 + k, 0,
      ))
    }
  }
  return merge(parts)
}

function hanamizuki(): THREE.BufferGeometry {
  // ハナミズキ: 小ぶりで、枝が横に張って層状になる。淡い色の混ざり
  const rand = rng(707)
  const bark: Col = [0.28, 0.23, 0.2]
  const pal: Palette = {
    dark: [0.08, 0.17, 0.07], base: [0.17, 0.35, 0.14], light: [0.36, 0.53, 0.21],
    accent: [0.78, 0.68, 0.62], accentRate: 0.09,
  }
  const parts: THREE.BufferGeometry[] = [...planter(7)]
  parts.push(limb([0, 0.1, 0], [0.06, 1.4, 0.02], 0.15, 0.11, bark, 2, 7))
  parts.push(limb([0.06, 1.4, 0.02], [0.1, 2.3, 0.04], 0.11, 0.08, bark, 3, 6))
  const clusters: ClusterSpec[] = []
  for (let tier = 0; tier < 4; tier++) {
    const y = 2.75 + tier * 0.62
    const ringR = 1.45 - Math.abs(tier - 1.2) * 0.32
    const n = 6
    for (let i = 0; i < n; i++) {
      const th = (i / n) * Math.PI * 2 + tier * 0.55 + rand() * 0.4
      clusters.push({
        x: Math.cos(th) * ringR * (0.8 + rand() * 0.3),
        y: y + (rand() - 0.5) * 0.3,
        z: Math.sin(th) * ringR * (0.8 + rand() * 0.3),
        r: 0.52 + rand() * 0.3, sy: 0.62,
      })
    }
  }
  clusters.push({ x: 0.1, y: 4.95, z: 0.04, r: 0.62, sy: 0.8 })
  branches(parts, [0.1, 2.2, 0.04], clusters.filter((_, i) => i % 4 === 0), bark, 10, 0.055)
  parts.push(...canopy({ x: 0.05, y: 3.7, z: 0.02, r: 1.35, sy: 0.95 }, clusters, pal, 80))
  return merge(parts)
}

/** 樹種パターン全件（TREE_SPECIES と同じ順） */
export function buildTreeGeometries(bloom = currentBloom()): THREE.BufferGeometry[] {
  return [keyaki(), icho(), sakura(bloom), kusunoki(), platanus(), matsu(), hanamizuki()]
}

// ---------------------------------------------------------------------------
// 植え込み（3パターン）
// ---------------------------------------------------------------------------

function hedgePlanter(seed: number): THREE.BufferGeometry[] {
  return [
    // 足元の影だまり（接地感。歩道に薄く広がる暗い帯）
    box(2.0, 0.015, 0.86, 0, 0.008, 0, [0.16, 0.15, 0.13], seed + 4),
    box(1.8, 0.4, 0.66, 0, 0.2, 0, [0.5, 0.48, 0.45], seed),
    box(1.66, 0.06, 0.54, 0, 0.42, 0, [0.27, 0.22, 0.17], seed + 1),
  ]
}

function hedgeTrimmed(): THREE.BufferGeometry {
  // 刈り込んだ生垣: 角を落とした箱に凸凹と色むら
  const pal: Palette = { dark: [0.06, 0.15, 0.06], base: [0.13, 0.3, 0.11], light: [0.27, 0.46, 0.17] }
  const parts: THREE.BufferGeometry[] = [...hedgePlanter(11)]
  const g = new THREE.BoxGeometry(1.72, 0.62, 0.6, 7, 3, 3)
  const pos = g.attributes.position
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
    const n = dirNoise(v.x * 1.6, v.y * 2.2, v.z * 2.6, 12)
    // 上面と側面だけ膨らませる（底は平ら）
    const lift = v.y > 0 ? n * 0.055 : 0
    pos.setXYZ(i, v.x + Math.sign(v.x) * Math.abs(n) * 0.02, v.y + lift, v.z + Math.sign(v.z) * Math.abs(n) * 0.03)
  }
  g.translate(0, 0.74, 0)
  g.computeVertexNormals()
  const out = finish(g)
  const p2 = out.attributes.position
  const arr = new Float32Array(p2.count * 3)
  const rand = rng(1234)
  for (let f = 0; f < p2.count; f += 3) {
    const shade = 1 + (rand() * 2 - 1) * 0.2
    for (let k = 0; k < 3; k++) {
      const i = f + k
      const t = Math.min(1, Math.max(0, (p2.getY(i) - 0.45) / 0.65))
      const col = t < 0.5 ? mix(pal.dark, pal.base, t * 2) : mix(pal.base, pal.light, (t - 0.5) * 2)
      arr[i * 3] = col[0] * shade
      arr[i * 3 + 1] = col[1] * shade
      arr[i * 3 + 2] = col[2] * shade
    }
  }
  out.setAttribute('color', new THREE.BufferAttribute(arr, 3))
  parts.push(out)
  return merge(parts)
}

function hedgeRound(): THREE.BufferGeometry {
  // 丸い低木の寄せ植え
  const rand = rng(808)
  const pal: Palette = { dark: [0.06, 0.14, 0.06], base: [0.14, 0.31, 0.12], light: [0.3, 0.48, 0.18] }
  const parts: THREE.BufferGeometry[] = [...hedgePlanter(12)]
  const centers: ClusterSpec[] = [
    { x: -0.58, y: 0.72, z: 0.02, r: 0.46 },
    { x: -0.12, y: 0.86, z: -0.06, r: 0.54 },
    { x: 0.38, y: 0.78, z: 0.08, r: 0.5 },
    { x: 0.72, y: 0.66, z: -0.04, r: 0.4 },
  ]
  centers.forEach((c, i) => {
    parts.push(leafCluster(c.x, c.y, c.z, c.r, c.r * 0.82, c.r * 0.9, pal, 90 + i * 7, 1))
    for (let k = 0; k < 3; k++) {
      const th = rand() * Math.PI * 2
      parts.push(leafCluster(
        c.x + Math.cos(th) * c.r * 0.75, c.y + c.r * (0.25 + rand() * 0.4), c.z + Math.sin(th) * c.r * 0.6,
        c.r * 0.45, c.r * 0.38, c.r * 0.45, pal, 95 + i * 7 + k, 0,
      ))
    }
  })
  return merge(parts)
}

function hedgeFlower(): THREE.BufferGeometry {
  // 花つき低木（サツキ風）: 濃い緑に薄桃・白の花が混ざる
  const rand = rng(909)
  const pal: Palette = {
    dark: [0.05, 0.13, 0.06], base: [0.12, 0.28, 0.11], light: [0.25, 0.43, 0.16],
    accent: [0.8, 0.52, 0.58], accentRate: 0.16,
  }
  const parts: THREE.BufferGeometry[] = [...hedgePlanter(13)]
  const centers: ClusterSpec[] = [
    { x: -0.52, y: 0.7, z: 0, r: 0.5 },
    { x: 0.02, y: 0.82, z: 0.04, r: 0.56 },
    { x: 0.56, y: 0.68, z: -0.03, r: 0.47 },
  ]
  centers.forEach((c, i) => {
    parts.push(leafCluster(c.x, c.y, c.z, c.r, c.r * 0.8, c.r * 0.9, pal, 110 + i * 7, 1))
    for (let k = 0; k < 4; k++) {
      const th = rand() * Math.PI * 2
      parts.push(leafCluster(
        c.x + Math.cos(th) * c.r * 0.8, c.y + c.r * (0.1 + rand() * 0.55), c.z + Math.sin(th) * c.r * 0.65,
        c.r * 0.34, c.r * 0.28, c.r * 0.34, pal, 115 + i * 7 + k, 0,
      ))
    }
  })
  return merge(parts)
}

/** 植え込みパターン全件（HEDGE_KINDS と同じ順） */
export function buildHedgeGeometries(): THREE.BufferGeometry[] {
  return [hedgeTrimmed(), hedgeRound(), hedgeFlower()]
}

/**
 * 街路樹の樹種の重み（合計1）。通常はイチョウ0.6・ハナミズキ0.4でサクラ0だが、
 * 開花期は開花度に比例してサクラが最大28%まで入る（2026-12-26 P3）。
 * 公園24%・河川敷30%（HABITAT_WEIGHTS）より控えめにし、並木が全部桃色にはならない。
 */
export function streetSpeciesWeights(bloom: number): number[] {
  const b = Math.min(1, Math.max(0, Number.isFinite(bloom) ? bloom : 0))
  const sakuraShare = 0.28 * b
  const rest = 1 - sakuraShare
  return TREE_SPECIES.map((t, i) => (i === SAKURA_SPECIES ? sakuraShare : t.weight * rest))
}

/** 重みつき抽選（u は 0〜1 の決定的乱数。bloom 省略時は現在の開花度） */
export function pickTreeSpecies(u: number, bloom = currentBloom()): number {
  const weights = streetSpeciesWeights(bloom)
  let acc = 0
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i]
    if (u < acc) return i
  }
  return weights.length - 1
}

// ---------------------------------------------------------------------------
// 風による揺れ
// ---------------------------------------------------------------------------

/**
 * 樹木の揺れ用 uniform（全樹木マテリアルで共有する）。
 * setTreeWind() で時刻と強さを更新する。TreeBatch は葉マテリアルへ
 * applyTreeWindSway() を自動で当てる。手続き生成の街路樹（Props.ts の
 * leafMat）へは、Props 側で applyTreeWindSway(leafMat) を1回呼ぶだけでよい
 * （docs/muse-nature.md の接続要望）。
 */
export const TREE_WIND_UNIFORMS = {
  uTreeWindTime: { value: 0 },
  /** 揺れの強さ（1 = 通常の風。雨・強風では Game 側で上げられる） */
  uTreeWindStrength: { value: 1 },
  uTreeWindDir: { value: new THREE.Vector2(0.82, 0.57) },
}

/** 揺れの時刻・強さ・向きを更新する（毎フレーム呼んでよい。割り当てなし） */
/**
 * 樹冠の逆光透過（2026-12-26 P2）用 uniform（全葉マテリアルで共有）。
 * 太陽へ向かって樹冠を見ると、葉を透けた光で樹冠が明るく光る分を足す。
 * Environment.update が毎フレーム setCanopyBacklight() で更新する。
 * 低画質（LITE）では強さを0にして計算結果を消す（分岐は uniform 乗算のみ）。
 */
export const CANOPY_BACKLIGHT_UNIFORMS = {
  /** 太陽方向（ワールド、単位ベクトル。地表から太陽へ向かう向き） */
  uCanopyLightDir: { value: new THREE.Vector3(0, 1, 0) },
  uCanopyLightColor: { value: new THREE.Color(1, 0.96, 0.9) },
  /** 強さ 0〜約0.5（0 = 無効。夜・曇天・低画質） */
  uCanopyBacklight: { value: 0 },
}

/** 逆光透過の太陽方向・色・強さを更新する（毎フレーム呼んでよい。割り当てなし） */
export function setCanopyBacklight(
  dir: THREE.Vector3, color: THREE.Color, strength: number,
): void {
  CANOPY_BACKLIGHT_UNIFORMS.uCanopyLightDir.value.copy(dir)
  CANOPY_BACKLIGHT_UNIFORMS.uCanopyLightColor.value.copy(color)
  CANOPY_BACKLIGHT_UNIFORMS.uCanopyBacklight.value =
    Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 0
}

export function setTreeWind(time: number, strength = 1, dirX = 0.82, dirZ = 0.57): void {
  TREE_WIND_UNIFORMS.uTreeWindTime.value = time
  // 突風の息を重ね、雨粒の横流れと同じ風が吹いている感じにする
  TREE_WIND_UNIFORMS.uTreeWindStrength.value = strength * gustFactor(time)
  const len = Math.hypot(dirX, dirZ) || 1
  TREE_WIND_UNIFORMS.uTreeWindDir.value.set(dirX / len, dirZ / len)
}

const windPatched = new WeakSet<THREE.Material>()

/**
 * 葉マテリアルへ風の揺れと樹冠の逆光透過（P2）を足す。
 * 逆光透過はフラグメントで pow(max(dot(太陽方向, 視線方向), 0), n) を
 * 拡散色に掛けて足すだけなので描画命令は増えない。桃色の樹冠
 * （満開のサクラ。拡散色の赤が緑より強い）ほど強く・広く光らせ、
 * 常緑・緑の樹冠は弱くする。強さは uniform で、低画質（LITE）と
 * 夜・曇天では0になる（Environment 側で制御）。
 * 頂点シェーダーで樹冠の上ほど大きく
 * ずらすだけなので描画命令・テクスチャは増えない。個体ごとの位相は
 * インスタンス（または BatchedMesh）のワールド位置から作るため、
 * 並木が一斉に同じ動きをしない。影の深度マテリアルには効かないが、
 * 揺れ幅は最大で約5cmなので影のずれは目立たない。
 * 同じマテリアルへ二重に当てても何もしない。
 */
export function applyTreeWindSway(material: THREE.Material): void {
  if (windPatched.has(material)) return
  windPatched.add(material)
  const prev = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer)
    Object.assign(shader.uniforms, TREE_WIND_UNIFORMS, CANOPY_BACKLIGHT_UNIFORMS)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uTreeWindTime;
         uniform float uTreeWindStrength;
         uniform vec2 uTreeWindDir;
         uniform vec3 uCanopyLightDir;
         varying vec3 vCanopyLightDirView;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vCanopyLightDirView = normalize((viewMatrix * vec4(uCanopyLightDir, 0.0)).xyz);
         {
           // 個体のワールド位置から位相を作る（並木の同期を防ぐ）
           vec2 treePhasePos = vec2(0.0);
           #ifdef USE_INSTANCING
             treePhasePos = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
           #elif defined(USE_BATCHING)
             treePhasePos = getBatchingMatrix(getIndirectIndex(gl_DrawID))[3].xz;
           #endif
           float treePhase = dot(treePhasePos, vec2(0.37, 0.53));
           // 根元は動かず樹冠の上ほど揺れる（natureMath.treeSwayAmount と同じ形）
           float treeH = smoothstep(1.2, 6.5, transformed.y);
           float treeAmp = treeH * treeH * 0.055 * uTreeWindStrength;
           float treeSway = sin(uTreeWindTime * 1.35 + treePhase)
             + 0.45 * sin(uTreeWindTime * 2.7 + treePhase * 1.7);
           transformed.xz += uTreeWindDir * (treeSway * treeAmp);
           // 葉先の細かい震え（高さ方向にも僅かに）
           transformed.y += sin(uTreeWindTime * 3.4 + treePhase * 2.3) * treeAmp * 0.22;
         }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform vec3 uCanopyLightColor;
         uniform float uCanopyBacklight;
         varying vec3 vCanopyLightDirView;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
           // 逆光透過: 太陽へ向かって見るほど樹冠が透けて光る。
           // vViewPosition は地表→カメラ向きなので、視線方向はその逆
           vec3 canopyLook = normalize(-vViewPosition);
           float canopyDot = max(dot(normalize(vCanopyLightDirView), canopyLook), 0.0);
           // 桃色（満開のサクラ）ほど強く広く、緑の樹冠は弱く狭く
           float canopyPink = clamp((diffuseColor.r - diffuseColor.g) * 2.2, 0.0, 1.0);
           float canopyTrans = pow(canopyDot, mix(3.0, 1.6, canopyPink));
           float canopyStrength = mix(0.35, 1.0, canopyPink);
           outgoingLight += uCanopyLightColor
             * (diffuseColor.rgb * 1.6 + vec3(0.07, 0.03, 0.035) * canopyPink)
             * canopyTrans * canopyStrength * uCanopyBacklight;
         }
         #include <opaque_fragment>`,
      )
  }
  const prevKey = material.customProgramCacheKey
  material.customProgramCacheKey = () => `${prevKey?.call(material) ?? ''}|tree-wind-canopy`
  material.needsUpdate = true
}

// ---------------------------------------------------------------------------
// 公園・河川敷の樹種（街路樹とは別の選び方）
// ---------------------------------------------------------------------------

/**
 * 植栽の場所の種類。街路樹は樹冠が車道へ張り出さない細い樹種だけだが、
 * 公園・河川敷では広い樹冠の樹種（ケヤキ・サクラ・クスノキ・マツ）が主役になる。
 * 配置側（Props.ts / LandUse.ts の担当）が場所に応じて使い分けるための API。
 */
export type TreeHabitat = 'street' | 'park' | 'riverside'

const HABITAT_WEIGHTS: Record<TreeHabitat, number[]> = {
  // TREE_SPECIES と同じ並び（ケヤキ・イチョウ・サクラ・クスノキ・プラタナス・マツ・ハナミズキ）
  street: [0, 0.6, 0, 0, 0, 0, 0.4],
  park: [0.26, 0.14, 0.24, 0.16, 0.08, 0.06, 0.06],
  riverside: [0.3, 0.08, 0.3, 0.18, 0.06, 0.04, 0.04],
}

/** 場所に応じた樹種の重みつき抽選（u は 0〜1 の決定的乱数） */
export function pickTreeSpeciesFor(habitat: TreeHabitat, u: number, bloom = currentBloom()): number {
  // 街路樹だけ開花期にサクラが入る（公園・河川敷は通年サクラあり）
  const weights = habitat === 'street' ? streetSpeciesWeights(bloom) : HABITAT_WEIGHTS[habitat]
  const total = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i] / total
    if (u < acc) return i
  }
  return weights.length - 1
}
