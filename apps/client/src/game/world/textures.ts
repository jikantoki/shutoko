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

/** 道路の種類ごとのテクスチャのキー */
export function roadTextureKey(e: Edge): string {
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  return `${e.kind === 'motorway' ? 'm' : 'g'}${e.link ? 'l' : ''}_${perDir}_${e.oneway ? 1 : 2}`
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
  noise(ctx, W, H, 64, 28, 6000)

  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  const motorway = e.kind === 'motorway'
  // build-network.ts の幅の決め方と合わせる
  const width = motorway
    ? perDir * LANE_WIDTH + (e.link ? 1.5 : 2.5)
    : (e.oneway ? e.lanes : perDir * 2) * 3.25 + 1.0
  const laneW = motorway ? LANE_WIDTH : 3.25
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

  const t = finish(c)
  roadCache.set(key, t)
  return t
}

let concrete: THREE.CanvasTexture | null = null
/** コンクリート（高架の側面・橋脚・壁） */
export function concreteTexture(): THREE.CanvasTexture {
  if (concrete) return concrete
  const [c, ctx] = canvas(256, 256)
  noise(ctx, 256, 256, 120, 30, 5000)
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
