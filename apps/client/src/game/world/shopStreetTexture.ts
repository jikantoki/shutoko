/**
 * 店先アトラス（自作・手続き生成。外部素材なし）。
 *
 * 従来のガラス店先は一律の暖色板で、コンビニも居酒屋も銀行も
 * 同じに見えた。ここでは業態（shopStreet.ts の archetype）ごとに
 * 「ガラス越しの店内」を描いた共有アトラスを1枚だけ作り、
 * 全タイル・全店舗で使い回す。店舗ごとにテクスチャは増えない。
 * 低画質（textureMemory.ts の textureFactor）では半解像度。
 *
 * 描くもの: 天井照明帯・奥壁・商品棚と商品の色点・カウンター・
 * テーブル席・ショーケース・ATM・受付・画面の壁・ポスター・
 * メニュー帯など、業態で変わる店内の手がかり。入口の位置は
 * 店ごとに違うためアトラスには描かず、立体枠（Shops.ts の
 * ディテールインスタンス）で重ねる。
 *
 * 縦書き袖看板のアトラスもここで作る（ラーメン・居酒屋・ホテル等）。
 */
import * as THREE from 'three'
import { textureFactor } from './textureMemory.ts'
import { STOREFRONT_ARCHETYPES, type StorefrontArchetype } from './shopStreet.ts'

export const STOREFRONT_ATLAS_COLS = 6
export const STOREFRONT_ATLAS_ROWS = 6
const CELL = 256

function seeded(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

type Ctx = CanvasRenderingContext2D

function gradient(ctx: Ctx, x: number, y: number, w: number, h: number, top: string, bottom: string): void {
  const g = ctx.createLinearGradient(0, y, 0, y + h)
  g.addColorStop(0, top)
  g.addColorStop(1, bottom)
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, h)
}

/** 天井の照明帯（蛍光灯の列）。夜に店内が光って見える芯になる */
function ceilingLights(ctx: Ctx, x: number, y: number, warm: boolean, count = 3): void {
  ctx.fillStyle = warm ? 'rgba(255,236,200,0.95)' : 'rgba(240,248,255,0.95)'
  for (let i = 0; i < count; i++) {
    const lx = x + 24 + i * ((CELL - 48) / Math.max(1, count - 1 || 1)) - 26
    ctx.fillRect(count === 1 ? x + CELL / 2 - 52 : lx, y + 14, count === 1 ? 104 : 52, 7)
  }
  ctx.fillStyle = warm ? 'rgba(255,214,150,0.20)' : 'rgba(200,228,255,0.18)'
  ctx.fillRect(x, y, CELL, 54)
}

/** 商品棚（横板＋色とりどりの商品の点）。コンビニ・ドラッグ・スーパー・小売 */
function shelves(ctx: Ctx, x: number, y: number, seed: number, rows: number, palette: string[]): void {
  const rnd = seeded(seed)
  const top = y + 74
  const rowH = (CELL - 96) / rows
  for (let r = 0; r < rows; r++) {
    const sy = top + r * rowH
    // 棚の奥（少し暗い）
    ctx.fillStyle = 'rgba(40,36,32,0.35)'
    ctx.fillRect(x + 10, sy, CELL - 20, rowH - 6)
    let px = x + 14
    while (px < x + CELL - 26) {
      const pw = 8 + rnd() * 16
      const ph = rowH * (0.42 + rnd() * 0.34)
      ctx.fillStyle = palette[Math.floor(rnd() * palette.length)]
      ctx.fillRect(px, sy + rowH - 8 - ph, pw, ph)
      px += pw + 2 + rnd() * 5
    }
    // 棚板
    ctx.fillStyle = '#e8e4da'
    ctx.fillRect(x + 8, sy + rowH - 8, CELL - 16, 4)
  }
}

/** カウンター（飲食・カフェ・受付）と、その向こうの厨房/作業台 */
function counter(ctx: Ctx, x: number, y: number, front: string, topColor: string): void {
  ctx.fillStyle = 'rgba(30,24,20,0.45)'
  ctx.fillRect(x + 16, y + 96, CELL - 32, 44)
  ctx.fillStyle = topColor
  ctx.fillRect(x + 10, y + 140, CELL - 20, 10)
  ctx.fillStyle = front
  ctx.fillRect(x + 10, y + 150, CELL - 20, CELL - 162)
  // カウンターの縦の木目/継ぎ目
  ctx.fillStyle = 'rgba(0,0,0,0.18)'
  for (let i = 1; i < 6; i++) ctx.fillRect(x + 10 + (i * (CELL - 20)) / 6, y + 150, 2, CELL - 162)
}

/** テーブル席のシルエット（カフェ・飲食・ファストフード） */
function tables(ctx: Ctx, x: number, y: number, seed: number, dark: string): void {
  const rnd = seeded(seed)
  ctx.fillStyle = dark
  for (let i = 0; i < 3; i++) {
    const tx = x + 34 + i * 76 + rnd() * 10
    const ty = y + 168 + (i % 2) * 26
    ctx.fillRect(tx, ty, 46, 6)
    ctx.fillRect(tx + 20, ty + 6, 6, 34)
    ctx.fillRect(tx - 12, ty + 12, 12, 26)
    ctx.fillRect(tx + 46, ty + 12, 12, 26)
  }
}

/** 壁のメニュー帯・価格表（文字は読ませず、行の筋で表す） */
function menuBand(ctx: Ctx, x: number, y: number, bg: string, fg: string, seed: number): void {
  const rnd = seeded(seed)
  ctx.fillStyle = bg
  ctx.fillRect(x + 18, y + 44, CELL - 36, 42)
  ctx.fillStyle = fg
  for (let r = 0; r < 3; r++) {
    let px = x + 28
    while (px < x + CELL - 60) {
      const w = 18 + rnd() * 34
      ctx.fillRect(px, y + 54 + r * 12, w, 5)
      px += w + 14
    }
  }
}

/** 窓際ポスター（色面＋見出しの筋）。価格ポスター/セール告知の手がかり */
function posters(ctx: Ctx, x: number, y: number, seed: number, palette: string[]): void {
  const rnd = seeded(seed)
  const spots: [number, number][] = [[14, 62], [CELL - 62, 58], [18, 150]]
  for (const [ox, oy] of spots) {
    if (rnd() < 0.25) continue
    ctx.fillStyle = palette[Math.floor(rnd() * palette.length)]
    ctx.fillRect(x + ox, y + oy, 46, 64)
    ctx.fillStyle = 'rgba(255,255,255,0.92)'
    ctx.fillRect(x + ox + 6, y + oy + 8, 34, 10)
    ctx.fillStyle = 'rgba(30,30,34,0.75)'
    for (let r = 0; r < 4; r++) ctx.fillRect(x + ox + 6, y + oy + 26 + r * 9, 22 + rnd() * 12, 4)
  }
}

/** ガラスの映り込み（斜めの薄い光）と下部の影で、板でなく窓に見せる */
function glassSheen(ctx: Ctx, x: number, y: number): void {
  const g = ctx.createLinearGradient(x, y, x + CELL, y + CELL)
  g.addColorStop(0, 'rgba(190,220,240,0.20)')
  g.addColorStop(0.35, 'rgba(190,220,240,0.02)')
  g.addColorStop(0.62, 'rgba(190,220,240,0.12)')
  g.addColorStop(1, 'rgba(20,26,34,0.16)')
  ctx.fillStyle = g
  ctx.fillRect(x, y, CELL, CELL)
  // 足元の巾木
  ctx.fillStyle = 'rgba(52,50,48,0.85)'
  ctx.fillRect(x, y + CELL - 12, CELL, 12)
}

function drawStorefront(ctx: Ctx, arch: StorefrontArchetype, variant: number, x: number, y: number): void {
  const seed = STOREFRONT_ARCHETYPES.indexOf(arch) * 7 + variant * 131 + 17
  switch (arch) {
    case 'convenience':
      gradient(ctx, x, y, CELL, CELL, '#fdf6e2', '#e8ddc2')
      ceilingLights(ctx, x, y, false, 3)
      shelves(ctx, x, y, seed, 4, ['#e86a10', '#1a7a4a', '#d23b3b', '#f2c200', '#3a7bd5', '#ffffff', '#8a5aa0'])
      posters(ctx, x, y, seed + 1, ['#e86a10', '#1a7a4a', '#d23b3b'])
      break
    case 'supermarket':
      gradient(ctx, x, y, CELL, CELL, '#f6f2e4', '#ddd2b8')
      ceilingLights(ctx, x, y, false, 3)
      shelves(ctx, x, y, seed, 3, ['#7ab648', '#e8a13a', '#d23b3b', '#f2e2a0', '#4a90c8', '#ffffff'])
      menuBand(ctx, x, y, '#1d4e9e', '#ffffff', seed + 2)
      posters(ctx, x, y, seed + 1, ['#f2c200', '#d23b3b', '#1d4e9e'])
      break
    case 'drugstore':
      gradient(ctx, x, y, CELL, CELL, '#f2fafc', '#d8e8ea')
      ceilingLights(ctx, x, y, false, 3)
      shelves(ctx, x, y, seed, 5, ['#ffffff', '#7fd4de', '#f2a0b8', '#a8d88a', '#f2c200', '#3a7bd5'])
      posters(ctx, x, y, seed + 1, ['#0e7a8a', '#e85a8a', '#f2c200'])
      break
    case 'cafe':
      gradient(ctx, x, y, CELL, CELL, '#f2e2c8', '#c8a878')
      ceilingLights(ctx, x, y, true, 2)
      menuBand(ctx, x, y, '#3a2c20', '#f2e2c8', seed + 2)
      counter(ctx, x, y, '#8a6a4a', '#e8d8bc')
      tables(ctx, x, y, seed + 3, 'rgba(74,54,40,0.75)')
      break
    case 'fastfood':
      gradient(ctx, x, y, CELL, CELL, '#fff2dc', '#ecd8ae')
      ceilingLights(ctx, x, y, true, 3)
      menuBand(ctx, x, y, '#c8102e', '#ffffff', seed + 2)
      counter(ctx, x, y, '#e8e2d8', '#8a8d90')
      tables(ctx, x, y, seed + 3, 'rgba(90,70,50,0.75)')
      posters(ctx, x, y, seed + 1, ['#f2c200', '#c8102e'])
      break
    case 'ramen':
      gradient(ctx, x, y, CELL, CELL, '#f6e4c4', '#c89868')
      ceilingLights(ctx, x, y, true, 2)
      menuBand(ctx, x, y, '#fff6e8', '#7a2e22', seed + 2)
      counter(ctx, x, y, '#a87e4e', '#e8d0a8')
      // 券売機風の箱と提灯の暖色点
      ctx.fillStyle = '#3a3e46'
      ctx.fillRect(x + CELL - 52, y + 118, 38, 92)
      ctx.fillStyle = '#bfe0ff'
      ctx.fillRect(x + CELL - 46, y + 128, 26, 30)
      ctx.fillStyle = 'rgba(255,120,60,0.9)'
      ctx.beginPath(); ctx.arc(x + 36, y + 66, 15, 0, Math.PI * 2); ctx.fill()
      break
    case 'izakaya':
      gradient(ctx, x, y, CELL, CELL, '#e8c898', '#9a6a42')
      ceilingLights(ctx, x, y, true, 2)
      // 木格子
      ctx.fillStyle = 'rgba(74,52,40,0.85)'
      for (let i = 0; i <= 6; i++) ctx.fillRect(x + i * (CELL / 6) - 3, y + 40, 6, CELL - 52)
      counter(ctx, x, y, '#7a5238', '#caa878')
      ctx.fillStyle = 'rgba(255,140,70,0.95)'
      for (const lx of [52, 128, 204]) {
        ctx.beginPath(); ctx.arc(x + lx, y + 64, 17, 0, Math.PI * 2); ctx.fill()
      }
      menuBand(ctx, x, y, '#3a2418', '#ffe2b8', seed + 2)
      break
    case 'restaurant':
      gradient(ctx, x, y, CELL, CELL, '#f2e6d2', '#cbb28c')
      ceilingLights(ctx, x, y, true, 2)
      menuBand(ctx, x, y, '#54483c', '#ffe9c9', seed + 2)
      tables(ctx, x, y, seed + 3, 'rgba(70,54,40,0.85)')
      counter(ctx, x, y, '#9a7c5c', '#e8d8bc')
      break
    case 'bakery':
      gradient(ctx, x, y, CELL, CELL, '#fdf0da', '#e6c898')
      ceilingLights(ctx, x, y, true, 2)
      shelves(ctx, x, y, seed, 3, ['#e0a458', '#c87e3a', '#f2d8a0', '#a85a34', '#ffffff'])
      // ショーケース
      ctx.fillStyle = 'rgba(200,230,240,0.55)'
      ctx.fillRect(x + 22, y + 176, CELL - 44, 44)
      ctx.fillStyle = '#8a6238'
      ctx.fillRect(x + 22, y + 220, CELL - 44, 22)
      break
    case 'bank':
      gradient(ctx, x, y, CELL, CELL, '#eef3f8', '#c4d2e0')
      ceilingLights(ctx, x, y, false, 2)
      // ATM列と待合椅子
      for (let i = 0; i < 3; i++) {
        const ax = x + 26 + i * 62
        ctx.fillStyle = '#8a97a8'
        ctx.fillRect(ax, y + 92, 48, 104)
        ctx.fillStyle = '#bfe0ff'
        ctx.fillRect(ax + 8, y + 104, 32, 36)
        ctx.fillStyle = '#123a6e'
        ctx.fillRect(ax + 8, y + 150, 32, 8)
      }
      ctx.fillStyle = 'rgba(58,72,92,0.85)'
      ctx.fillRect(x + 30, y + 214, CELL - 60, 16)
      menuBand(ctx, x, y, '#123a6e', '#ffffff', seed + 2)
      break
    case 'electronics':
      gradient(ctx, x, y, CELL, CELL, '#dceaf6', '#a8c2da')
      ceilingLights(ctx, x, y, false, 3)
      // 画面の壁
      const rnd = seeded(seed)
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          ctx.fillStyle = ['#2a7ae8', '#7fc4e8', '#e8f4ff', '#3a4656'][Math.floor(rnd() * 4)]
          ctx.fillRect(x + 18 + c * 58, y + 56 + r * 52, 50, 42)
        }
      }
      shelves(ctx, x, y + 120, seed + 4, 2, ['#ffffff', '#3a4656', '#e86a10', '#2a7ae8'])
      posters(ctx, x, y, seed + 1, ['#2a7ae8', '#e6007e'])
      break
    case 'auto':
      gradient(ctx, x, y, CELL, CELL, '#e8f0f6', '#b8c8d4')
      ceilingLights(ctx, x, y, false, 3)
      // ショールームの車シルエット（自作の単純な形）
      ctx.fillStyle = 'rgba(42,58,78,0.92)'
      ctx.beginPath()
      ctx.moveTo(x + 26, y + 196)
      ctx.lineTo(x + 52, y + 160)
      ctx.lineTo(x + 96, y + 140)
      ctx.lineTo(x + 164, y + 140)
      ctx.lineTo(x + 206, y + 162)
      ctx.lineTo(x + 232, y + 196)
      ctx.closePath(); ctx.fill()
      ctx.fillStyle = '#14181f'
      for (const wx of [66, 192]) {
        ctx.beginPath(); ctx.arc(x + wx, y + 200, 20, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#c8ccd4'
        ctx.beginPath(); ctx.arc(x + wx, y + 200, 9, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#14181f'
      }
      ctx.fillStyle = 'rgba(190,225,250,0.8)'
      ctx.fillRect(x + 100, y + 148, 58, 20)
      menuBand(ctx, x, y, '#e86a10', '#ffffff', seed + 2)
      break
    case 'hotel':
      gradient(ctx, x, y, CELL, CELL, '#f6ead2', '#cbb28c')
      ceilingLights(ctx, x, y, true, 2)
      counter(ctx, x, y, '#6a563e', '#e8d8bc')
      // ロビーの柱とソファ
      ctx.fillStyle = 'rgba(138,122,98,0.9)'
      ctx.fillRect(x + 20, y + 40, 18, CELL - 52)
      ctx.fillRect(x + CELL - 38, y + 40, 18, CELL - 52)
      ctx.fillStyle = 'rgba(90,66,48,0.9)'
      ctx.fillRect(x + 62, y + 202, 132, 30)
      ctx.fillStyle = '#c8a44a'
      ctx.fillRect(x + 96, y + 58, 64, 10)
      break
    case 'service':
      gradient(ctx, x, y, CELL, CELL, '#f4fafc', '#d4e2e6')
      ceilingLights(ctx, x, y, false, 2)
      counter(ctx, x, y, '#dfe6e8', '#ffffff')
      ctx.fillStyle = 'rgba(90,120,134,0.8)'
      for (let i = 0; i < 3; i++) ctx.fillRect(x + 36 + i * 68, y + 196, 42, 34)
      posters(ctx, x, y, seed + 1, ['#7ab8c8', '#f2a0b8'])
      break
    case 'game':
      gradient(ctx, x, y, CELL, CELL, '#2a2e52', '#14162e')
      ceilingLights(ctx, x, y, false, 3)
      const rnd2 = seeded(seed)
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 5; c++) {
          ctx.fillStyle = ['#e6007e', '#2a7ae8', '#f2c200', '#3ad06a', '#b45ae8'][Math.floor(rnd2() * 5)]
          ctx.fillRect(x + 16 + c * 47, y + 66 + r * 74, 40, 62)
          ctx.fillStyle = 'rgba(10,12,24,0.85)'
          ctx.fillRect(x + 21 + c * 47, y + 74 + r * 74, 30, 30)
        }
      }
      posters(ctx, x, y, seed + 1, ['#e6007e', '#f2c200', '#2a7ae8'])
      break
    case 'fresh':
      gradient(ctx, x, y, CELL, CELL, '#f6ecd4', '#d8bc8c')
      ceilingLights(ctx, x, y, true, 2)
      shelves(ctx, x, y, seed, 3, ['#7ab648', '#e86a10', '#d23b3b', '#f2c200', '#8a6238'])
      // 木箱
      ctx.fillStyle = '#a87e4e'
      for (let i = 0; i < 4; i++) ctx.fillRect(x + 18 + i * 58, y + 204, 50, 34)
      ctx.fillStyle = 'rgba(90,60,34,0.7)'
      for (let i = 0; i < 4; i++) ctx.fillRect(x + 18 + i * 58, y + 218, 50, 4)
      posters(ctx, x, y, seed + 1, ['#f2c200', '#3a7a34'])
      break
    case 'retail':
      gradient(ctx, x, y, CELL, CELL, '#f4efe6', '#d8cbb4')
      ceilingLights(ctx, x, y, true, 2)
      shelves(ctx, x, y, seed, 4, ['#c8102e', '#44506a', '#e8a13a', '#7ab648', '#ffffff', '#8a5aa0'])
      posters(ctx, x, y, seed + 1, ['#c8102e', '#f2c200'])
      break
    default:
      gradient(ctx, x, y, CELL, CELL, '#f2ead8', '#d4c2a2')
      ceilingLights(ctx, x, y, true, 2)
      shelves(ctx, x, y, seed, 3, ['#a03c26', '#44506a', '#e8a13a', '#ffffff'])
      posters(ctx, x, y, seed + 1, ['#44506a', '#e8a13a'])
  }
  glassSheen(ctx, x, y)
}

let atlas: THREE.CanvasTexture | null = null

/** 店先アトラス（全店舗共有・1枚だけ。低画質は半解像度） */
export function storefrontAtlasTexture(): THREE.CanvasTexture {
  if (atlas) return atlas
  const factor = textureFactor()
  const canvas = document.createElement('canvas')
  canvas.width = STOREFRONT_ATLAS_COLS * CELL * factor
  canvas.height = STOREFRONT_ATLAS_ROWS * CELL * factor
  const ctx = canvas.getContext('2d')!
  ctx.scale(factor, factor)
  STOREFRONT_ARCHETYPES.forEach((arch, i) => {
    for (let variant = 0; variant < 2; variant++) {
      const cell = i * 2 + variant
      const cx = (cell % STOREFRONT_ATLAS_COLS) * CELL
      const cy = Math.floor(cell / STOREFRONT_ATLAS_COLS) * CELL
      drawStorefront(ctx, arch, variant, cx, cy)
    }
  })
  atlas = new THREE.CanvasTexture(canvas)
  atlas.colorSpace = THREE.SRGBColorSpace
  atlas.anisotropy = 4
  return atlas
}

/** 縦書き袖看板の文言と色（業態ごと） */
const VERTICAL_SIGNS: Partial<Record<StorefrontArchetype, [string, string, string]>> = {
  ramen: ['ラーメン', '#c8102e', '#ffffff'],
  izakaya: ['居酒屋', '#7a0e14', '#ffe9c9'],
  hotel: ['ホテル', '#2a3444', '#f2d88a'],
  bank: ['銀行', '#123a6e', '#ffffff'],
  game: ['ゲーム', '#14264c', '#7fc4e8'],
  drugstore: ['薬', '#0e7a8a', '#ffffff'],
  cafe: ['カフェ', '#3a2c20', '#f2e2c8'],
  convenience: ['コンビニ', '#1a7a4a', '#ffffff'],
  supermarket: ['スーパー', '#1d4e9e', '#ffffff'],
  electronics: ['家電', '#2a3444', '#7fc4e8'],
  bakery: ['パン', '#8a5a34', '#fff6e8'],
  restaurant: ['食事', '#7a2e22', '#ffe9c9'],
  fastfood: ['バーガー', '#c8102e', '#ffffff'],
  fresh: ['生鮮', '#3a7a34', '#ffffff'],
  auto: ['車', '#3a4656', '#ffffff'],
  retail: ['お店', '#44506a', '#ffffff'],
  service: ['受付', '#5a7a8a', '#ffffff'],
  generic: ['お店', '#44506a', '#ffffff'],
}

export const VERTICAL_ATLAS_COLS = 6
export const VERTICAL_ATLAS_ROWS = 3
const VCELL_W = 128
const VCELL_H = 256

/** 業態の縦書き袖看板コマ番号 */
export function verticalBladeCell(arch: StorefrontArchetype): number {
  return STOREFRONT_ARCHETYPES.indexOf(arch)
}

let verticalAtlas: THREE.CanvasTexture | null = null

/** 縦書き袖看板アトラス（全店舗共有・1枚だけ） */
export function verticalBladeAtlasTexture(): THREE.CanvasTexture {
  if (verticalAtlas) return verticalAtlas
  const factor = textureFactor()
  const canvas = document.createElement('canvas')
  canvas.width = VERTICAL_ATLAS_COLS * VCELL_W * factor
  canvas.height = VERTICAL_ATLAS_ROWS * VCELL_H * factor
  const ctx = canvas.getContext('2d')!
  ctx.scale(factor, factor)
  STOREFRONT_ARCHETYPES.forEach((arch, i) => {
    const [label, bg, fg] = VERTICAL_SIGNS[arch] ?? ['お店', '#44506a', '#ffffff']
    const cx = (i % VERTICAL_ATLAS_COLS) * VCELL_W
    const cy = Math.floor(i / VERTICAL_ATLAS_COLS) * VCELL_H
    ctx.fillStyle = bg
    ctx.fillRect(cx, cy, VCELL_W, VCELL_H)
    ctx.strokeStyle = fg
    ctx.lineWidth = 5
    ctx.strokeRect(cx + 7, cy + 7, VCELL_W - 14, VCELL_H - 14)
    ctx.fillStyle = fg
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const chars = [...label]
    const size = Math.min(64, Math.floor((VCELL_H - 48) / chars.length))
    ctx.font = `bold ${size}px sans-serif`
    chars.forEach((ch, j) => {
      ctx.fillText(ch, cx + VCELL_W / 2, cy + VCELL_H / 2 + (j - (chars.length - 1) / 2) * (size + 6))
    })
  })
  verticalAtlas = new THREE.CanvasTexture(canvas)
  verticalAtlas.colorSpace = THREE.SRGBColorSpace
  verticalAtlas.anisotropy = 4
  return verticalAtlas
}

/**
 * 実店舗名プレート（長い名前は店名/支店名の2行）。
 * textures.ts の drawSignNamePlate と同じコマ寸法で描く。
 */
export function drawStreetNamePlate(
  ctx: Ctx,
  cx: number,
  cy: number,
  w: number,
  h: number,
  main: string,
  sub: string,
): void {
  ctx.fillStyle = '#14181f'
  ctx.fillRect(cx, cy, w, h)
  ctx.fillStyle = 'rgba(255,255,255,0.35)'
  ctx.fillRect(cx, cy, w, Math.max(2, h * 0.06))
  ctx.fillStyle = '#f2f4f6'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const fit = (text: string, maxW: number, base: number, min: number): string => {
    let size = base
    ctx.font = `bold ${size}px sans-serif`
    while (size > min && ctx.measureText(text).width > maxW) {
      size -= 2
      ctx.font = `bold ${size}px sans-serif`
    }
    if (ctx.measureText(text).width <= maxW) return text
    let s = text
    while (s.length > 1 && ctx.measureText(`${s}…`).width > maxW) s = s.slice(0, -1)
    return `${s}…`
  }
  if (sub) {
    // 店名を大きく、支店名を小さく右下に（横に潰さない）
    const mainText = fit(main, w * 0.72, Math.floor(h * 0.58), Math.floor(h * 0.36))
    ctx.textAlign = 'left'
    ctx.fillText(mainText, cx + 12, cy + h / 2 + 1)
    ctx.font = `bold ${Math.floor(h * 0.34)}px sans-serif`
    ctx.fillStyle = '#c8d2dc'
    ctx.textAlign = 'right'
    ctx.fillText(fit(sub, w * 0.26, Math.floor(h * 0.34), Math.floor(h * 0.26)), cx + w - 10, cy + h / 2 + 2)
  } else {
    ctx.fillText(fit(main, w - 16, Math.floor(h * 0.62), Math.floor(h * 0.4)), cx + w / 2, cy + h / 2 + 1)
  }
}
