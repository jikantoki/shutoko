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
  return `${group(e)}${e.link ? 'l' : ''}_${perDir}_${e.oneway ? 1 : 2}_${Math.round(e.width * 2)}_${group(e) === 'm' && !e.link ? (e.ref ?? '') : ''}`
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
  // 路面標示（高速本線）: 車線ごとの進行方向矢印と、路線番号の文字
  if (motorway && !e.link && e.oneway) {
    ctx.fillStyle = 'rgba(232,232,224,0.85)'
    const lanesTotal2 = e.lanes * laneW
    const left2 = (width - lanesTotal2) / 2
    for (let i = 0; i < e.lanes; i++) {
      const cxm = left2 + (i + 0.5) * laneW
      const cx = px(cxm)
      const aw = px(0.55)
      const ah = H * 0.24 // 約4.8m
      const cy = H * 0.5
      ctx.beginPath()
      ctx.moveTo(cx, cy - ah / 2)
      ctx.lineTo(cx + aw, cy - ah * 0.08)
      ctx.lineTo(cx + aw * 0.38, cy - ah * 0.08)
      ctx.lineTo(cx + aw * 0.38, cy + ah / 2)
      ctx.lineTo(cx - aw * 0.38, cy + ah / 2)
      ctx.lineTo(cx - aw * 0.38, cy - ah * 0.08)
      ctx.lineTo(cx - aw, cy - ah * 0.08)
      ctx.closePath()
      ctx.fill()
    }
    if (e.ref) {
      // 路線番号（進行方向に縦長に伸ばした文字。左から2車線目あたり）
      const lane = Math.min(1, e.lanes - 1)
      const cx = px(left2 + (lane + 0.5) * laneW)
      ctx.save()
      ctx.translate(cx, H * 0.08)
      ctx.scale(1, 2.4)
      ctx.font = `bold ${Math.round(px(1.15))}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(e.ref, 0, 0)
      ctx.restore()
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
