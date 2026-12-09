/**
 * 画像ファイルを使わず、Canvas に描いてテクスチャを作る。
 * （アスファルト、車線、コンクリート、街灯の光だまり）
 */
import * as THREE from 'three'
import { LANE_WIDTH, type Edge } from '@shutoko/shared'

/** テクスチャ1枚が道路の何m分か（長さ方向） */
export const ROAD_TEX_LENGTH = 20

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!]
}

/** 小さな粒々（アスファルトやコンクリートのざらつき） */
function noise(ctx: CanvasRenderingContext2D, w: number, h: number, base: number, amount: number, count: number) {
  ctx.fillStyle = `rgb(${base},${base},${base + 2})`
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < count; i++) {
    const v = base + (Math.random() - 0.5) * amount
    ctx.fillStyle = `rgba(${v},${v},${v},0.6)`
    ctx.fillRect(Math.random() * w, Math.random() * h, 1 + Math.random() * 2, 1 + Math.random() * 2)
  }
}

function finish(c: HTMLCanvasElement, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.generateMipmaps = true
  t.minFilter = THREE.LinearMipmapLinearFilter
  return t
}

const roadCache = new Map<string, THREE.CanvasTexture>()

/** 道路の見た目のグループ（m = 首都高、g = 国道・都道、t = 区道の幹線、r = 生活道路、s = 施設内の道） */
function group(e: Edge): string {
  if (e.kind === 'motorway') return 'm'
  if (e.kind === 'tertiary') return 't'
  if (e.kind === 'residential') return 'r'
  if (e.kind === 'service') return 's'
  return 'g'
}

/** 車線の幅（build-network.ts の幅の決め方と合わせる） */
function laneWidth(e: Edge): number {
  const g = group(e)
  return g === 'm' ? LANE_WIDTH : g === 'g' ? 3.25 : 3.0
}

/** 道路の種類ごとのテクスチャのキー */
export function roadTextureKey(e: Edge): string {
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  return `${group(e)}${e.link ? 'l' : ''}_${perDir}_${e.oneway ? 1 : 2}_${Math.round(e.width * 2)}`
}

/**
 * 路面テクスチャ（横 = 道路の幅全体、縦 = ROAD_TEX_LENGTH m）
 */
export function roadTexture(e: Edge): THREE.CanvasTexture {
  const key = roadTextureKey(e)
  const cached = roadCache.get(key)
  if (cached) return cached

  const W = 256
  const H = 512
  const [c, ctx] = canvas(W, H)
  const g = group(e)
  // 細い道は少し明るく古いアスファルト
  noise(ctx, W, H, g === 'r' || g === 's' ? 62 : 54, 16, 6000)

  // 補修跡（四角い継ぎはぎ）と油染みとひび割れ
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = `rgba(18,18,20,${0.10 + Math.random() * 0.14})`
    ctx.fillRect(Math.random() * W, Math.random() * H, 30 + Math.random() * 90, 40 + Math.random() * 130)
  }
  for (let i = 0; i < 7; i++) {
    const x = Math.random() * W
    const y = Math.random() * H
    const r = 14 + Math.random() * 42
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r)
    grad.addColorStop(0, 'rgba(12,12,14,0.28)')
    grad.addColorStop(1, 'rgba(12,12,14,0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.strokeStyle = 'rgba(20,20,22,0.5)'
  ctx.lineWidth = 1
  for (let i = 0; i < 6; i++) {
    let x = Math.random() * W
    let y = Math.random() * H
    ctx.beginPath()
    ctx.moveTo(x, y)
    for (let j = 0; j < 7; j++) {
      x += (Math.random() - 0.5) * 26
      y += 12 + Math.random() * 26
      ctx.lineTo(x, y)
    }
    ctx.stroke()
  }

  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const motorway = g === 'm'
  const width = e.width
  const laneW = laneWidth(e)
  const px = (m: number) => (m / width) * W
  const lineW = Math.max(2, px(0.15))

  const solid = (xm: number, color = '#e9e9e2') => {
    ctx.fillStyle = color
    ctx.fillRect(px(xm) - lineW / 2, 0, lineW, H)
  }
  const dashed = (xm: number, line: number, gap: number) => {
    ctx.fillStyle = '#e4e4dc'
    const period = line + gap
    for (let y = 0; y < ROAD_TEX_LENGTH; y += period) {
      ctx.fillRect(px(xm) - lineW / 2, (y / ROAD_TEX_LENGTH) * H, lineW, (line / ROAD_TEX_LENGTH) * H)
    }
  }

  // 生活道路（センターラインなし）: 端に細い白線だけ。施設内の道は線なし
  const narrow = (g === 'r' || g === 's') && e.lanes <= 1
  if (narrow) {
    if (g === 'r' && width >= 4.5) {
      solid(0.45)
      solid(width - 0.45)
    }
    const t = finish(c)
    roadCache.set(key, t)
    return t
  }

  if (e.oneway) {
    const lanesTotal = e.lanes * laneW
    const left = (width - lanesTotal) / 2
    solid(left)
    solid(left + lanesTotal)
    for (let i = 1; i < e.lanes; i++) {
      if (motorway) dashed(left + i * laneW, 8, 12)
      else dashed(left + i * laneW, 5, 5)
    }
  } else {
    const lanesTotal = perDir * 2 * laneW
    const left = (width - lanesTotal) / 2
    solid(left)
    solid(left + lanesTotal)
    solid(width / 2, perDir >= 2 ? '#e8b23a' : '#e9e9e2')
    for (let i = 1; i < perDir; i++) {
      dashed(left + i * laneW, 5, 5)
      dashed(width - left - i * laneW, 5, 5)
    }
  }
  // タイヤの跡（車線の中央を少し暗く）
  ctx.globalAlpha = 0.08
  ctx.fillStyle = '#000'
  const lanes = e.oneway ? e.lanes : perDir * 2
  const left0 = (width - lanes * laneW) / 2
  for (let i = 0; i < lanes; i++) {
    const cx = left0 + (i + 0.5) * laneW
    ctx.fillRect(px(cx - 1.0), 0, px(0.5), H)
    ctx.fillRect(px(cx + 0.5), 0, px(0.5), H)
  }
  ctx.globalAlpha = 1
  // 白線のかすれと、路面全体の摩耗（真っ白な線は実在しない）
  for (let i = 0; i < 2600; i++) {
    const v = 52 + Math.random() * 30
    ctx.fillStyle = `rgba(${v},${v},${v + 2},${0.25 + Math.random() * 0.5})`
    ctx.fillRect(Math.random() * W, Math.random() * H, 1 + Math.random() * 3, 1 + Math.random() * 4)
  }
  // マンホール（ときどき）
  if (Math.random() < 0.55) {
    const x = W * (0.25 + Math.random() * 0.5)
    const y = Math.random() * H
    const r = Math.max(6, px(0.32))
    ctx.fillStyle = '#33343a'
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = 'rgba(140,142,148,0.55)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(x, y, r * 0.78, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y, r * 0.4, 0, Math.PI * 2)
    ctx.stroke()
  }

  const t = finish(c)
  roadCache.set(key, t)
  return t
}

const roadRoughCache = new Map<string, THREE.CanvasTexture>()

/**
 * 路面の粗さ（ラフネスマップ）。暗い所ほどツルツルで、街灯やテールランプが縦に伸びて映る。
 * タイヤの通る跡と、水たまり状のまだらを滑らかにして「半濡れ」の質感にする。
 */
export function roadRoughnessTexture(e: Edge): THREE.CanvasTexture {
  const key = roadTextureKey(e)
  const cached = roadRoughCache.get(key)
  if (cached) return cached
  const W = 256
  const H = 512
  const [c, ctx] = canvas(W, H)
  // 基本はざらざら（明るい = 粗い）
  noise(ctx, W, H, 205, 34, 5000)
  const g = group(e)
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const laneW = laneWidth(e)
  const px = (m: number) => (m / e.width) * W
  // 水たまり状のまだら（つなぎ目で切れないよう上下にも描く）
  for (let i = 0; i < 16; i++) {
    const x = Math.random() * W
    const y = Math.random() * H
    const r = 22 + Math.random() * 70
    for (const dy of [-H, 0, H]) {
      const grad = ctx.createRadialGradient(x, y + dy, 0, x, y + dy, r)
      grad.addColorStop(0, 'rgba(58,58,58,0.85)')
      grad.addColorStop(0.7, 'rgba(90,90,90,0.45)')
      grad.addColorStop(1, 'rgba(90,90,90,0)')
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(x, y + dy, r, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  // タイヤの跡は磨かれて滑らか
  const lanes = e.oneway ? e.lanes : perDir * 2
  const left0 = (e.width - lanes * laneW) / 2
  ctx.fillStyle = 'rgba(96,96,96,0.75)'
  for (let i = 0; i < lanes; i++) {
    const cx = left0 + (i + 0.5) * laneW
    ctx.fillRect(px(cx - 1.0), 0, px(0.55), H)
    ctx.fillRect(px(cx + 0.45), 0, px(0.55), H)
  }
  void g
  const t = finish(c)
  t.colorSpace = THREE.NoColorSpace
  roadRoughCache.set(key, t)
  return t
}

let asphaltNormal: THREE.CanvasTexture | null = null
/** アスファルトの凹凸（法線マップ）。周期の合うノイズから作るので繰り返してもつなぎ目が出ない */
export function asphaltNormalTexture(): THREE.CanvasTexture {
  if (asphaltNormal) return asphaltNormal
  const S = 256
  const [c, ctx] = canvas(S, S)
  const img = ctx.createImageData(S, S)
  const waves: [number, number, number, number][] = [
    [7, 5, 1.0, 0.4], [13, -9, 0.7, 2.1], [23, 17, 0.5, 4.4],
    [-37, 29, 0.34, 1.2], [53, -41, 0.22, 5.6], [89, 67, 0.13, 3.3],
  ]
  const height = (u: number, v: number) =>
    waves.reduce((sum, [fx, fy, amp, phase]) => sum + amp * Math.sin(2 * Math.PI * (fx * u + fy * v) + phase), 0)
  const eps = 1 / S
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S
      const v = y / S
      const dx = (height(u + eps, v) - height(u - eps, v)) * 0.55
      const dy = (height(u, v + eps) - height(u, v - eps)) * 0.55
      const inv = 1 / Math.hypot(dx, dy, 1)
      const i = (y * S + x) * 4
      img.data[i] = ((-dx * inv) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((-dy * inv) * 0.5 + 0.5) * 255
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  asphaltNormal = finish(c)
  asphaltNormal.colorSpace = THREE.NoColorSpace
  asphaltNormal.repeat.set(2, 4)
  return asphaltNormal
}

let zebra: THREE.CanvasTexture | null = null
/**
 * ゼブラ（導流帯）の斜めの白線。1枚 = 3m × 3m。透明の地に白い斜線
 */
/** 急カーブの赤い矢印標示（dir: -1 = 左向き、1 = 右向き） */
const chevronCache = new Map<number, THREE.CanvasTexture>()
export function chevronTexture(dir: number): THREE.CanvasTexture {
  const hit = chevronCache.get(dir)
  if (hit) return hit
  const [c, ctx] = canvas(256, 96)
  ctx.fillStyle = '#e8e6df'
  ctx.fillRect(0, 0, 256, 96)
  ctx.fillStyle = '#c81e1e'
  for (let k = 0; k < 3; k++) {
    const cx = 48 + k * 80
    ctx.beginPath()
    if (dir > 0) {
      ctx.moveTo(cx - 26, 10)
      ctx.lineTo(cx + 26, 48)
      ctx.lineTo(cx - 26, 86)
      ctx.lineTo(cx - 26, 62)
      ctx.lineTo(cx + 2, 48)
      ctx.lineTo(cx - 26, 34)
    } else {
      ctx.moveTo(cx + 26, 10)
      ctx.lineTo(cx - 26, 48)
      ctx.lineTo(cx + 26, 86)
      ctx.lineTo(cx + 26, 62)
      ctx.lineTo(cx - 2, 48)
      ctx.lineTo(cx + 26, 34)
    }
    ctx.closePath()
    ctx.fill()
  }
  const t = finish(c)
  chevronCache.set(dir, t)
  return t
}

export function zebraTexture(): THREE.CanvasTexture {
  if (zebra) return zebra
  const S = 128
  const [c, ctx] = canvas(S, S)
  ctx.clearRect(0, 0, S, S)
  ctx.strokeStyle = 'rgba(236, 236, 228, 0.95)'
  ctx.lineWidth = S * 0.16
  // 45度の線を1本（つなぎ目でつながるように、はみ出す分も描く）
  for (const o of [-S, 0, S]) {
    ctx.beginPath()
    ctx.moveTo(o, S)
    ctx.lineTo(o + S, 0)
    ctx.stroke()
  }
  zebra = finish(c)
  return zebra
}

let laneDash: THREE.CanvasTexture | null = null
/**
 * 合流・分岐の車線の境目の太い点線。横 = 0.7m（中央に幅0.3mの線）、縦 = 12m（6m 引いて 6m あける）。
 * 下地は路面と同じアスファルトにして、本線の実線を隠す
 */
export function laneDashTexture(): THREE.CanvasTexture {
  if (laneDash) return laneDash
  const W = 18
  const H = 307
  const [c, ctx] = canvas(W, H)
  noise(ctx, W, H, 64, 28, Math.round((6000 * W * H) / (256 * 512)))
  ctx.fillStyle = '#e4e4dc'
  const lw = (0.3 / 0.7) * W
  ctx.fillRect((W - lw) / 2, 0, lw, H / 2)
  laneDash = finish(c, false)
  laneDash.wrapT = THREE.RepeatWrapping
  laneDash.wrapS = THREE.ClampToEdgeWrapping
  return laneDash
}

let concrete: THREE.CanvasTexture | null = null
/** コンクリート（高架の側面・橋脚・壁） */
export function concreteTexture(): THREE.CanvasTexture {
  if (concrete) return concrete
  const [c, ctx] = canvas(256, 256)
  noise(ctx, 256, 256, 158, 22, 5000)
  // 雨だれの筋
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = `rgba(40,40,45,${0.05 + Math.random() * 0.08})`
    ctx.fillRect(Math.random() * 256, 0, 2 + Math.random() * 6, 80 + Math.random() * 176)
  }
  // 継ぎ目
  ctx.fillStyle = 'rgba(30,30,30,0.35)'
  ctx.fillRect(0, 0, 256, 2)
  ctx.fillRect(0, 0, 2, 256)
  concrete = finish(c)
  return concrete
}

let ground: THREE.CanvasTexture | null = null
export function groundTexture(): THREE.CanvasTexture {
  if (ground) return ground
  const [c, ctx] = canvas(256, 256)
  noise(ctx, 256, 256, 92, 22, 8000)
  ground = finish(c)
  return ground
}

let pool: THREE.CanvasTexture | null = null
/** 街灯の下の光だまり（中心が明るい円） */
export function lightPoolTexture(): THREE.CanvasTexture {
  if (pool) return pool
  const [c, ctx] = canvas(128, 128)
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgba(255,255,255,1)')
  g.addColorStop(0.35, 'rgba(255,255,255,0.45)')
  g.addColorStop(0.7, 'rgba(255,255,255,0.1)')
  g.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  pool = finish(c, false)
  pool.colorSpace = THREE.NoColorSpace
  return pool
}

let waterNormal: THREE.CanvasTexture | null = null
/**
 * 水面の波の法線マップ。周期の合う波を重ねて作るので、繰り返してもつなぎ目が出ない。
 * ずらしながら使うと波が流れて見える（Water.ts）。
 */
export function waterNormalTexture(): THREE.CanvasTexture {
  if (waterNormal) return waterNormal
  const S = 256
  const [c, ctx] = canvas(S, S)
  const img = ctx.createImageData(S, S)
  // [x方向の周期, y方向の周期, 強さ, 位相]
  const waves: [number, number, number, number][] = [
    [3, 2, 1.0, 0.0],
    [5, -3, 0.7, 1.7],
    [8, 6, 0.45, 4.1],
    [-11, 9, 0.3, 2.3],
    [17, -13, 0.18, 5.2],
  ]
  const height = (u: number, v: number) =>
    waves.reduce((sum, [fx, fy, amp, phase]) => sum + amp * Math.sin(2 * Math.PI * (fx * u + fy * v) + phase), 0)
  const eps = 1 / S
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S
      const v = y / S
      const dx = (height(u + eps, v) - height(u - eps, v)) * 0.6
      const dy = (height(u, v + eps) - height(u, v - eps)) * 0.6
      const inv = 1 / Math.hypot(dx, dy, 1)
      const i = (y * S + x) * 4
      img.data[i] = ((-dx * inv) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((-dy * inv) * 0.5 + 0.5) * 255
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  waterNormal = finish(c)
  waterNormal.colorSpace = THREE.NoColorSpace
  return waterNormal
}

const railCache = new Map<number, THREE.CanvasTexture>()
/**
 * 線路のテクスチャ（横 = バラストの幅 4.4m、縦 = 6m）。
 * 枕木と2本のレールを描く。gauge は軌間（mm）。
 */
export function railTexture(gauge: number): THREE.CanvasTexture {
  const cached = railCache.get(gauge)
  if (cached) return cached
  const W = 256
  const H = 256
  const [c, ctx] = canvas(W, H)
  // バラスト（砕石）
  noise(ctx, W, H, 74, 36, 9000)
  const px = (m: number) => ((m + 2.2) / 4.4) * W
  // 枕木（0.6m間隔、長さ2.4m）
  ctx.fillStyle = '#4a3a2c'
  for (let i = 0; i < 10; i++) {
    const y = (i / 10) * H
    ctx.fillRect(px(-1.2), y, px(1.2) - px(-1.2), H / 10 * 0.45)
  }
  // レール（頭部の光る面と側面の影）
  const half = gauge / 2000
  for (const side of [-1, 1]) {
    const x = px(side * half)
    ctx.fillStyle = '#2e2e33'
    ctx.fillRect(x - 3, 0, 6, H)
    ctx.fillStyle = '#c8ccd4'
    ctx.fillRect(x - 1.5, 0, 3, H)
  }
  const t = finish(c)
  railCache.set(gauge, t)
  return t
}

// ---------------------------------------------------------------
// 土地利用の地面テクスチャ（カテゴリごとに3種類）
//   0 緑地 / 1 農地 / 2 工業 / 3 商業 / 4 住宅地 / 5 学校・病院 /
//   6 鉄道用地 / 7 墓地 / 8 砂浜 / 9 空き地
// ---------------------------------------------------------------
const landuseCache = new Map<string, THREE.CanvasTexture>()

/** 決定的な乱数（同じテクスチャは毎回同じ絵になる） */
function seeded(seed: number): () => number {
  let s = seed * 2654435761 >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export function landuseTexture(k: number, variant: number): THREE.CanvasTexture {
  const key = `${k}_${variant}`
  let t = landuseCache.get(key)
  if (t) return t
  const S = 256
  const [c, ctx] = canvas(S, S)
  const rnd = seeded(k * 10 + variant + 1)
  const fill = (col: string) => {
    ctx.fillStyle = col
    ctx.fillRect(0, 0, S, S)
  }
  const speckle = (colors: string[], count: number, size: number) => {
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = colors[Math.floor(rnd() * colors.length)]
      ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * size, 1 + rnd() * size)
    }
  }
  const blobs = (colors: string[], count: number, rMin: number, rMax: number) => {
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = colors[Math.floor(rnd() * colors.length)]
      ctx.beginPath()
      ctx.arc(rnd() * S, rnd() * S, rMin + rnd() * (rMax - rMin), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const stripes = (a: string, b: string, w: number, vertical = false) => {
    for (let i = 0; i < S / w; i++) {
      ctx.fillStyle = i % 2 ? a : b
      if (vertical) ctx.fillRect(i * w, 0, w, S)
      else ctx.fillRect(0, i * w, S, w)
    }
  }
  const grid = (line: string, step: number, width = 2) => {
    ctx.fillStyle = line
    for (let i = 0; i <= S; i += step) {
      ctx.fillRect(i - width / 2, 0, width, S)
      ctx.fillRect(0, i - width / 2, S, width)
    }
  }
  const rows = (soil: string, crop: string, step: number) => {
    fill(soil)
    for (let y = step / 2; y < S; y += step) {
      for (let x = 0; x < S; x += 7) {
        ctx.fillStyle = crop
        ctx.beginPath()
        ctx.arc(x + rnd() * 4, y + (rnd() - 0.5) * 4, 2.5 + rnd() * 2, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }

  switch (k) {
    case 0: // 緑地
      if (variant === 0) { fill('#3f6d34'); speckle(['#4c7f3e', '#355e2c', '#598c46', '#2f5527'], 5200, 2.4) }
      else if (variant === 1) { stripes('#47763a', '#3c6831', 32); speckle(['#528544', '#335c29'], 2600, 2) } // 芝生の刈り跡
      else { fill('#2f5228'); blobs(['#3a6531', '#27471f', '#446f38', '#1f3d1a'], 220, 7, 20) } // 林の樹冠
      break
    case 1: // 農地
      if (variant === 0) rows('#5d4a33', '#6f9a44', 26)
      else if (variant === 1) { fill('#7d94a0'); grid('#5d6b52', 64, 5); speckle(['#93aab4', '#6d8591'], 900, 3) } // 水田
      else { fill('#6b5a3e'); for (let y = 16; y < S; y += 42) for (let x = 16; x < S; x += 42) { ctx.fillStyle = '#4c7038'; ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2); ctx.fill() } speckle(['#7d6c4c'], 1200, 2) } // 果樹園
      break
    case 2: // 工業・倉庫
      if (variant === 0) { fill('#8a8781'); grid('#6f6c66', 64, 3); speckle(['#97948d', '#7b7872'], 2400, 2) } // コンクリート舗装
      else if (variant === 1) { fill('#6e6a63'); speckle(['#7d7971', '#5d5952', '#8b867c'], 6000, 3) } // 砂利
      else { fill('#4a4c4f'); speckle(['#56595d', '#3e4043'], 3600, 2); ctx.fillStyle = 'rgba(230,200,80,0.75)'; ctx.fillRect(0, 120, S, 5) } // アスファルト＋区画線
      break
    case 3: // 商業
      if (variant === 0) { fill('#9a8f88'); grid('#7d736c', 32, 2); speckle(['#a89c94', '#8b8078'], 1600, 2) } // 舗装タイル
      else if (variant === 1) { fill('#8f8578'); grid('#776e60', 64, 3); speckle(['#9d9484', '#80776a'], 2000, 2) } // 石畳の広場
      else { fill('#4c4e52'); speckle(['#585b60', '#404245'], 3200, 2); ctx.fillStyle = 'rgba(240,240,235,0.8)'; for (let x = 0; x <= S; x += 64) ctx.fillRect(x, 30, 4, 120) } // 駐車場
      break
    case 4: // 住宅地
      if (variant === 0) { fill('#8d8a84'); grid('#74716b', 42, 2); speckle(['#9a978f', '#7e7b74'], 2000, 2) }
      else if (variant === 1) { fill('#7a7264'); speckle(['#8a8172', '#6a6255', '#968b78'], 5200, 3) } // 砂利敷き
      else { fill('#5c6e4e'); speckle(['#6b7f5a', '#4f6142', '#7d8f68'], 4200, 2.4) } // 庭の草地
      break
    case 5: // 学校・病院の敷地
      if (variant === 0) { fill('#a08b6d'); speckle(['#b09a7a', '#8f7a5e'], 3600, 2.4) } // 土のグラウンド
      else if (variant === 1) { fill('#4a7a3e'); speckle(['#578a48', '#3f6c34'], 3800, 2.2); ctx.strokeStyle = 'rgba(240,240,235,0.85)'; ctx.lineWidth = 4; ctx.strokeRect(28, 28, S - 56, S - 56) } // 芝＋白線
      else { fill('#97938c'); grid('#7f7c75', 52, 2); speckle(['#a5a19a', '#8a877f'], 1800, 2) }
      break
    case 6: // 鉄道用地
      if (variant === 0) { fill('#5e5a55'); speckle(['#6f6a63', '#4e4a45', '#7d786f'], 7000, 3.4) } // バラスト
      else if (variant === 1) { fill('#4c4844'); speckle(['#5a564f', '#3e3a36'], 6000, 3) }
      else { fill('#7c7a74'); grid('#65635d', 86, 3); speckle(['#8a8880', '#6e6c66'], 2200, 2) }
      break
    case 7: // 墓地
      if (variant === 0) { fill('#46663c'); speckle(['#527549', '#3a5832'], 3000, 2.2); ctx.fillStyle = '#9aa0a4'; for (let y = 18; y < S; y += 36) for (let x = 14; x < S; x += 30) ctx.fillRect(x, y, 9, 14) } // 芝＋墓石
      else if (variant === 1) { fill('#8a8274'); speckle(['#9a9282', '#786f60'], 4600, 3); ctx.fillStyle = '#6d675c'; for (let y = 0; y < S; y += 52) ctx.fillRect(0, y, S, 7) } // 砂利＋通路
      else { fill('#3e5c3a'); blobs(['#4a6b44', '#334f30', '#557a4e'], 160, 6, 16); speckle(['#5d8455'], 1800, 2) }
      break
    case 8: // 砂浜・砂地
      if (variant === 0) { fill('#cdbb92'); for (let y = 0; y < S; y += 9) { ctx.fillStyle = 'rgba(180,160,115,0.55)'; ctx.fillRect(0, y + Math.sin(y) * 2, S, 3) } speckle(['#dcc9a2', '#bfa87e'], 1600, 2) }
      else if (variant === 1) { fill('#b3a07c'); speckle(['#c0ac86', '#a08d68'], 2600, 2.2) } // 濡れた砂
      else { fill('#a89a84'); speckle(['#bab09c', '#978a72', '#c6bba6', '#8a7c64'], 5200, 3.6) } // 小石
      break
    default: // 空き地・建設中
      if (variant === 0) { fill('#7d6c52'); speckle(['#8d7c60', '#6b5c44'], 3400, 2.6); blobs(['#5d7248', '#4c613c'], 90, 4, 11) } // 土＋雑草
      else if (variant === 1) { fill('#75706a'); speckle(['#85807a', '#65615c', '#948f87'], 5800, 3.2) }
      else { fill('#8f8c86'); grid('#74716b', 64, 3); ctx.strokeStyle = 'rgba(70,68,64,0.8)'; ctx.lineWidth = 1.6; for (let i = 0; i < 7; i++) { ctx.beginPath(); let x = rnd() * S, y = rnd() * S; ctx.moveTo(x, y); for (let j = 0; j < 5; j++) { x += (rnd() - 0.5) * 70; y += (rnd() - 0.5) * 70; ctx.lineTo(x, y) } ctx.stroke() } } // ひび割れコンクリート
      break
  }
  t = finish(c)
  landuseCache.set(key, t)
  return t
}

/** 店の看板テクスチャ（カテゴリごと。店名を入れる） */
const shopSignCache = new Map<string, THREE.CanvasTexture>()
export function shopSignTexture(k: number, name: string): THREE.CanvasTexture {
  const key = `${k}_${name}`
  let t = shopSignCache.get(key)
  if (t) return t
  if (shopSignCache.size > 400) shopSignCache.clear()
  const [c, ctx] = canvas(512, 128)
  const styles: [string, string, string][] = [
    ['#ffffff', '#1a7a4a', '#e86a10'], // コンビニ: 白地に緑と橙の帯
    ['#1d4e9e', '#ffffff', '#f2c200'], // スーパー: 青地
    ['#7a2e22', '#ffe9c9', '#c8552e'], // 飲食: 暖色
    ['#f4f1ea', '#333a44', '#c8102e'], // 小売: 白地
    ['#0e7a8a', '#ffffff', '#7fd4de'], // 薬局: 青緑
    ['#123a6e', '#ffffff', '#9ec4ea'], // 銀行・郵便
  ]
  const [bg, fg, accent] = styles[k] ?? styles[3]
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, 512, 128)
  ctx.fillStyle = accent
  ctx.fillRect(0, 104, 512, 24)
  if (k === 0) {
    ctx.fillStyle = fg
    ctx.fillRect(0, 0, 512, 18)
  }
  ctx.fillStyle = fg
  ctx.font = 'bold 54px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const label = name || ['コンビニ', 'スーパー', '飲食店', 'お店', '薬局', '銀行'][k] || 'お店'
  ctx.fillText(label, 256, 58, 480)
  t = finish(c, false)
  shopSignCache.set(key, t)
  return t
}
