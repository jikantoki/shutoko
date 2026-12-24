/**
 * エノキ電気（ENOKI ELECTRONICS）の屋外広告クリエイティブ（2026-12-25、Muse51）。
 *
 * 公式サイト https://enoki.xyz/ と横長参考画像から、ブランドカラー
 * （ブラックグリーン＋ライムグリーン）、白い日本語ロゴタイプ、電子回路の
 * 世界観、キャッチコピー「自由」をデザインする、活動内容（音楽・ボカロP・
 * ソフトウェア開発・ハード／弱電）を引き継ぎ、街中の屋外広告として
 * 80km/h 通過でもブランド名が読めるよう情報量を絞って再設計した。
 * 参考画像そのものを貼ることはしていない。
 *
 * 公式アイコン（回路基板風Eマーク）は原本を改変せず、正方形のまま配置する。
 * 取り扱いの詳細は assets/enokiIcon.ts のコメント参照。アイコンの外側の
 * 背景・文字・装飾だけをここで描く。背景装飾の回路模様はアイコンとは
 * 明確に分離し、アイコン内部には一切触れない。
 */
import { ENOKI_ICON_ASSET } from '../assets/enokiIcon.ts'
import type { AdCreative, AdDrawAssets } from '../types.ts'
import { AD_FONT } from './fictional.ts'

const FONT = AD_FONT
const BG_TOP = '#10241A'
const BG_BOTTOM = '#050A07'
const BG_MID = '#08140F'
const LIME = '#A3D65C'
const LIME_BRIGHT = '#B8EF73'
const LIME_DEEP = '#91CA51'
const WHITE = '#FFFFFF'
const OFF_WHITE = '#F7FAF7'
const ICON_BG = '#212121'
const DARK_GREEN_TEXT = '#0B2E1A'

type Ctx = CanvasRenderingContext2D

/** 決定的な疑似乱数（装飾の配置用。毎回同じ絵になる） */
function decoRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 黒緑の背景＋ドットグリッド＋回路トレース（アイコンとは分離した装飾） */
function darkBackground(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number): void {
  const g = ctx.createLinearGradient(x, y, x + w * 0.4, y + h)
  g.addColorStop(0, BG_TOP)
  g.addColorStop(0.55, BG_MID)
  g.addColorStop(1, BG_BOTTOM)
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, h)
  // ドットグリッド
  ctx.fillStyle = 'rgba(163,214,92,0.10)'
  const step = Math.max(14, w / 26)
  for (let gy = y + step * 0.7; gy < y + h; gy += step) {
    for (let gx = x + step * 0.7; gx < x + w; gx += step) {
      ctx.fillRect(gx, gy, 1.6, 1.6)
    }
  }
  circuitTraces(ctx, x, y, w, h, seed, 0.16)
}

/** 電子回路風のトレース（直角に曲がる配線＋四角いパッド）。装飾専用 */
function circuitTraces(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number, alpha: number): void {
  const rnd = decoRandom(seed)
  ctx.save()
  ctx.strokeStyle = `rgba(145,202,81,${alpha})`
  ctx.fillStyle = `rgba(163,214,92,${alpha + 0.08})`
  ctx.lineWidth = Math.max(1.4, w / 320)
  const lines = 9
  for (let i = 0; i < lines; i++) {
    let px = x + rnd() * w
    let py = y + rnd() * h
    ctx.beginPath()
    ctx.moveTo(px, py)
    const bends = 2 + Math.floor(rnd() * 3)
    for (let b = 0; b < bends; b++) {
      if (rnd() < 0.55) px += (rnd() - 0.25) * w * 0.42
      else py += (rnd() - 0.5) * h * 0.5
      px = Math.min(x + w - 4, Math.max(x + 4, px))
      py = Math.min(y + h - 4, Math.max(y + 4, py))
      ctx.lineTo(px, py)
    }
    ctx.stroke()
    const pad = 3 + rnd() * 4
    ctx.fillRect(px - pad / 2, py - pad / 2, pad, pad)
  }
  ctx.restore()
}

/** 音声波形（音楽側の装飾） */
function waveform(ctx: Ctx, x: number, cy: number, w: number, amp: number, seed: number): void {
  const rnd = decoRandom(seed)
  ctx.save()
  ctx.fillStyle = LIME
  const bars = Math.floor(w / 9)
  for (let i = 0; i < bars; i++) {
    const t = i / Math.max(1, bars - 1)
    const env = Math.sin(t * Math.PI) * 0.75 + 0.25
    const bh = amp * env * (0.35 + rnd() * 0.65)
    ctx.globalAlpha = 0.35 + env * 0.65
    ctx.fillRect(x + i * 9, cy - bh / 2, 4.5, bh)
  }
  ctx.restore()
}

/**
 * 公式アイコンを正方形のまま置く。原本の背景色（#212121）のパネルを
 * アイコンの外側に少しだけ広げて敷き、広告背景と自然につなげる。
 * アイコン自体への描画・加工はしない。素材が無い間はロゴを模写せず、
 * 空のパネルだけを置く（読み込み後にアトラスが描き直される）。
 */
function drawIcon(ctx: Ctx, assets: AdDrawAssets, x: number, y: number, size: number): void {
  const pad = Math.max(2, size * 0.012)
  ctx.fillStyle = ICON_BG
  ctx.fillRect(x - pad, y - pad, size + pad * 2, size + pad * 2)
  const img = assets.images.get(ENOKI_ICON_ASSET.id)
  if (img) ctx.drawImage(img, x, y, size, size)
}

/** 幅に収まるまで文字を縮めて font を設定し、実サイズを返す */
function fitFont(ctx: Ctx, text: string, maxWidth: number, baseSize: number, weight = 900): number {
  let size = baseSize
  ctx.font = `${weight} ${size}px ${FONT}`
  const width = ctx.measureText(text).width
  if (width > maxWidth) {
    size = Math.max(10, Math.floor((size * maxWidth) / width))
    ctx.font = `${weight} ${size}px ${FONT}`
  }
  return size
}

function text(
  ctx: Ctx,
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  align: CanvasTextAlign = 'left',
  weight = 900,
  maxWidth?: number,
): number {
  const actual = maxWidth ? fitFont(ctx, value, maxWidth, size, weight) : size
  if (!maxWidth) ctx.font = `${weight} ${size}px ${FONT}`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  ctx.fillText(value, x, y)
  return actual
}

/** 字間を空けた英字（ENOKI ELECTRONICS / SINCE 2019 など） */
function spacedText(ctx: Ctx, value: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left'): void {
  ctx.save()
  ctx.font = `700 ${size}px ${FONT}`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.textBaseline = 'middle'
  try {
    ;(ctx as Ctx & { letterSpacing: string }).letterSpacing = `${Math.round(size * 0.22)}px`
  } catch {
    // letterSpacing 非対応環境では通常の字間で描く
  }
  ctx.fillText(value, x, y)
  ctx.restore()
}

function limeRule(ctx: Ctx, x: number, y: number, w: number, thickness = 4): void {
  ctx.fillStyle = LIME
  ctx.fillRect(x, y, w, thickness)
}

// ---------------------------------------------------------------------------
// A: メインブランド広告
// ---------------------------------------------------------------------------
function drawMain(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 101)
  if (w >= h * 1.4) {
    const icon = h * 0.8
    drawIcon(ctx, assets, x + w * 0.04, y + (h - icon) / 2, icon)
    const tx = x + w * 0.04 + icon + w * 0.045
    const tw = x + w * 0.965 - tx
    text(ctx, 'エノキ電気', tx, y + h * 0.4, h * 0.34, WHITE, 'left', 900, tw)
    limeRule(ctx, tx + 2, y + h * 0.6, tw * 0.42, Math.max(3, h * 0.016))
    text(ctx, 'enoki.xyz', tx, y + h * 0.76, h * 0.17, LIME_BRIGHT, 'left', 800, tw)
    spacedText(ctx, 'ENOKI ELECTRONICS', tx + 2, y + h * 0.9, h * 0.062, 'rgba(247,250,247,0.75)')
  } else {
    const icon = w * 0.5
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.06, icon)
    text(ctx, 'エノキ電気', x + w / 2, y + h * 0.72, w * 0.17, WHITE, 'center', 900, w * 0.92)
    limeRule(ctx, x + w * 0.32, y + h * 0.815, w * 0.36, Math.max(3, h * 0.012))
    text(ctx, 'enoki.xyz', x + w / 2, y + h * 0.9, w * 0.085, LIME_BRIGHT, 'center', 800, w * 0.8)
  }
}

// ---------------------------------------------------------------------------
// B: キャッチコピー広告
// ---------------------------------------------------------------------------
function drawCatchcopy(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 202)
  const landscape = w >= h * 1.4
  const icon = landscape ? h * 0.46 : w * 0.26
  drawIcon(ctx, assets, x + w - icon - w * 0.045, y + h * 0.07, icon)
  const tx = x + w * 0.055
  const size = landscape ? h * 0.3 : w * 0.155
  // 「自由」をライムグリーン、残りを白で
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  const line1Y = y + h * (landscape ? 0.3 : 0.34)
  let s = fitFont(ctx, '「自由」を', w * 0.62, size)
  ctx.fillStyle = WHITE
  ctx.fillText('「', tx, line1Y)
  const bracketW = ctx.measureText('「').width
  ctx.fillStyle = LIME_BRIGHT
  ctx.fillText('自由', tx + bracketW, line1Y)
  const jiyuW = ctx.measureText('自由').width
  ctx.fillStyle = WHITE
  ctx.fillText('」を', tx + bracketW + jiyuW, line1Y)
  s = fitFont(ctx, 'デザインする。', w * 0.88, size)
  ctx.fillStyle = WHITE
  ctx.fillText('デザインする。', tx, line1Y + s * 1.18)
  const footY = y + h * 0.88
  text(ctx, 'エノキ電気', tx, footY, h * 0.11, OFF_WHITE, 'left', 900, w * 0.4)
  text(ctx, 'enoki.xyz', x + w * 0.96, footY, h * 0.1, LIME, 'right', 800, w * 0.34)
}

// ---------------------------------------------------------------------------
// C: 縦長壁面広告
// ---------------------------------------------------------------------------
function drawVertical(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 303)
  const icon = w * 0.84
  drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.025, icon)
  const chars = ['エ', 'ノ', 'キ', '電', '気']
  const top = y + h * 0.025 + icon + h * 0.045
  const bottom = y + h * 0.9
  const cell = (bottom - top) / chars.length
  chars.forEach((ch, i) => {
    text(ctx, ch, x + w / 2, top + cell * (i + 0.5), Math.min(w * 0.62, cell * 0.92), WHITE, 'center')
  })
  limeRule(ctx, x + w * 0.3, y + h * 0.915, w * 0.4, 3)
  text(ctx, 'enoki.xyz', x + w / 2, y + h * 0.955, w * 0.17, LIME_BRIGHT, 'center', 800, w * 0.92)
}

// ---------------------------------------------------------------------------
// D: 英字ブランド広告
// ---------------------------------------------------------------------------
function drawEnglish(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 404)
  if (w >= h * 1.4) {
    const icon = h * 0.62
    drawIcon(ctx, assets, x + w - icon - w * 0.05, y + (h - icon) / 2, icon)
    const tx = x + w * 0.055
    const tw = w * 0.6
    text(ctx, 'ENOKI', tx, y + h * 0.32, h * 0.34, WHITE, 'left', 900, tw)
    text(ctx, 'ELECTRONICS', tx, y + h * 0.58, h * 0.185, OFF_WHITE, 'left', 800, tw)
    limeRule(ctx, tx + 2, y + h * 0.72, tw * 0.3, Math.max(3, h * 0.016))
    spacedText(ctx, 'SINCE 2019', tx + 2, y + h * 0.85, h * 0.085, LIME_BRIGHT)
  } else {
    // 縦長: アイコン＋ENOKI を縦に積む
    const icon = w * 0.8
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.03, icon)
    const letters = ['E', 'N', 'O', 'K', 'I']
    const top = y + h * 0.03 + icon + h * 0.04
    const cell = (h * 0.52) / letters.length
    letters.forEach((ch, i) => {
      text(ctx, ch, x + w / 2, top + cell * (i + 0.5), Math.min(w * 0.55, cell * 0.9), WHITE, 'center')
    })
    spacedText(ctx, 'ELECTRONICS', x + w / 2, y + h * 0.86, w * 0.105, OFF_WHITE, 'center')
    spacedText(ctx, 'SINCE 2019', x + w / 2, y + h * 0.925, w * 0.105, LIME_BRIGHT, 'center')
  }
}

// ---------------------------------------------------------------------------
// E: 音楽・開発広告
// ---------------------------------------------------------------------------
function drawMusicDev(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 505)
  const icon = h * 0.34
  drawIcon(ctx, assets, x + w - icon - w * 0.045, y + h * 0.06, icon)
  waveform(ctx, x + w * 0.05, y + h * 0.18, w * 0.68, h * 0.24, 77)
  const tx = x + w * 0.055
  text(ctx, '音楽も、', tx, y + h * 0.46, h * 0.22, WHITE, 'left', 900, w * 0.82)
  text(ctx, 'プログラミングも。', tx, y + h * 0.69, h * 0.22, WHITE, 'left', 900, w * 0.88)
  text(ctx, 'エノキ電気', tx, y + h * 0.9, h * 0.12, LIME_BRIGHT, 'left', 900, w * 0.4)
  text(ctx, 'enoki.xyz', x + w * 0.96, y + h * 0.9, h * 0.105, OFF_WHITE, 'right', 700, w * 0.32)
}

// ---------------------------------------------------------------------------
// F: ホワイトベース広告
// ---------------------------------------------------------------------------
function drawWhite(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  ctx.fillStyle = '#F4F7F2'
  ctx.fillRect(x, y, w, h)
  // 薄い回路装飾（アイコンとは分離）
  ctx.save()
  ctx.globalAlpha = 0.5
  circuitTraces(ctx, x, y, w, h, 606, 0.1)
  ctx.restore()
  ctx.fillStyle = LIME_DEEP
  if (w >= h * 1.4) {
    ctx.fillRect(x, y + h - Math.max(5, h * 0.03), w, Math.max(5, h * 0.03))
    const icon = h * 0.72
    drawIcon(ctx, assets, x + w * 0.05, y + (h - icon) / 2 - h * 0.02, icon)
    const tx = x + w * 0.05 + icon + w * 0.05
    const tw = x + w * 0.96 - tx
    text(ctx, 'エノキ電気', tx, y + h * 0.38, h * 0.3, DARK_GREEN_TEXT, 'left', 900, tw)
    spacedText(ctx, 'ENOKI ELECTRONICS', tx + 2, y + h * 0.6, h * 0.07, '#3E6B4F')
    text(ctx, 'enoki.xyz', tx, y + h * 0.78, h * 0.14, '#2E7D32', 'left', 800, tw)
  } else if (h >= w * 1.4) {
    ctx.fillRect(x, y + h - 5, w, 5)
    const icon = w * 0.8
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.03, icon)
    const chars = ['エ', 'ノ', 'キ', '電', '気']
    const top = y + h * 0.03 + icon + h * 0.05
    const cell = (h * 0.9 - top + y) / chars.length
    chars.forEach((ch, i) => {
      text(ctx, ch, x + w / 2, top + cell * (i + 0.5), Math.min(w * 0.58, cell * 0.9), DARK_GREEN_TEXT, 'center')
    })
    text(ctx, 'enoki.xyz', x + w / 2, y + h * 0.955, w * 0.17, '#2E7D32', 'center', 800, w * 0.92)
  } else {
    ctx.fillRect(x, y + h - Math.max(5, h * 0.025), w, Math.max(5, h * 0.025))
    const icon = w * 0.46
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.07, icon)
    text(ctx, 'エノキ電気', x + w / 2, y + h * 0.7, w * 0.16, DARK_GREEN_TEXT, 'center', 900, w * 0.92)
    text(ctx, 'enoki.xyz', x + w / 2, y + h * 0.86, w * 0.085, '#2E7D32', 'center', 800, w * 0.8)
  }
}

// ---------------------------------------------------------------------------
// G: ロゴ特化広告
// ---------------------------------------------------------------------------
function drawLogo(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 707)
  if (w >= h * 1.4) {
    const icon = h * 0.88
    drawIcon(ctx, assets, x + w * 0.06, y + (h - icon) / 2, icon)
    const tx = x + w * 0.06 + icon + w * 0.06
    const tw = x + w * 0.96 - tx
    text(ctx, 'enoki.xyz', tx, y + h * 0.42, h * 0.24, LIME_BRIGHT, 'left', 800, tw)
    text(ctx, 'エノキ電気', tx, y + h * 0.68, h * 0.17, WHITE, 'left', 900, tw)
  } else if (h >= w * 1.4) {
    const icon = w * 0.9
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.03, icon)
    // URL を縦に回して大きく見せる
    ctx.save()
    ctx.translate(x + w / 2, y + h * 0.62)
    ctx.rotate(Math.PI / 2)
    text(ctx, 'enoki.xyz', 0, 0, w * 0.34, LIME_BRIGHT, 'center', 800, h * 0.42)
    ctx.restore()
    text(ctx, 'エノキ電気', x + w / 2, y + h * 0.94, w * 0.2, WHITE, 'center', 900, w * 0.94)
  } else {
    const icon = w * 0.78
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.04, icon)
    text(ctx, 'enoki.xyz', x + w / 2, y + h * 0.9, w * 0.13, LIME_BRIGHT, 'center', 800, w * 0.9)
  }
}

// ---------------------------------------------------------------------------
// H: クリエイター広告
// ---------------------------------------------------------------------------
function drawCreator(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 808)
  const icon = h * 0.42
  drawIcon(ctx, assets, x + w - icon - w * 0.045, y + h * 0.07, icon)
  const tx = x + w * 0.055
  text(ctx, '音楽も、プログラミングも、', tx, y + h * 0.24, h * 0.17, OFF_WHITE, 'left', 800, w * 0.72)
  text(ctx, 'それ以外も。', tx, y + h * 0.44, h * 0.24, WHITE, 'left', 900, w * 0.72)
  // 「自由」をデザインする。
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  const size = fitFont(ctx, '「自由」をデザインする。', w * 0.88, h * 0.17)
  const cy = y + h * 0.68
  ctx.fillStyle = WHITE
  ctx.fillText('「', tx, cy)
  const bw = ctx.measureText('「').width
  ctx.fillStyle = LIME_BRIGHT
  ctx.fillText('自由', tx + bw, cy)
  const jw = ctx.measureText('自由').width
  ctx.fillStyle = WHITE
  ctx.fillText('」をデザインする。', tx + bw + jw, cy)
  void size
  text(ctx, 'エノキ電気', tx, y + h * 0.9, h * 0.12, WHITE, 'left', 900, w * 0.4)
  text(ctx, 'enoki.xyz', x + w * 0.96, y + h * 0.9, h * 0.105, LIME, 'right', 800, w * 0.32)
}

// ---------------------------------------------------------------------------
// I: ブランドステートメント広告
// ---------------------------------------------------------------------------
function drawStatement(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  darkBackground(ctx, x, y, w, h, 909)
  const icon = h * 0.58
  drawIcon(ctx, assets, x + w - icon - w * 0.05, y + h * 0.08, icon)
  const tx = x + w * 0.055
  text(ctx, '作りたいものを', tx, y + h * 0.3, h * 0.27, WHITE, 'left', 900, w * 0.62)
  text(ctx, '作る。', tx, y + h * 0.58, h * 0.27, LIME_BRIGHT, 'left', 900, w * 0.68)
  text(ctx, 'それだけです。', tx, y + h * 0.8, h * 0.12, 'rgba(247,250,247,0.85)', 'left', 700, w * 0.5)
  text(ctx, 'エノキ電気', x + w * 0.96, y + h * 0.82, h * 0.13, WHITE, 'right', 900, w * 0.36)
  text(ctx, 'enoki.xyz', x + w * 0.96, y + h * 0.93, h * 0.1, LIME, 'right', 800, w * 0.32)
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

const LANDSCAPE = { cellWidth: 512, cellHeight: 256 } as const
const SQUARE = { cellWidth: 320, cellHeight: 320 } as const
const VERTICAL = { cellWidth: 160, cellHeight: 640 } as const

function enokiCreative(
  partial: Omit<AdCreative, 'advertiserId' | 'enabled' | 'category' | 'asset'>,
): AdCreative {
  return {
    ...partial,
    advertiserId: 'enoki-electronics',
    enabled: true,
    category: 'brand',
    asset: ENOKI_ICON_ASSET,
  }
}

export const ENOKI_CREATIVES: AdCreative[] = [
  enokiCreative({
    id: 'enoki-main-landscape', name: 'A メインブランド（横長）', weight: 3,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 0.95, draw: drawMain,
  }),
  enokiCreative({
    id: 'enoki-main-square', name: 'A メインブランド（正方形）', weight: 3,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 1, nightGlow: 0.95, draw: drawMain,
  }),
  enokiCreative({
    id: 'enoki-catchcopy-landscape', name: 'B キャッチコピー（横長）', weight: 2,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 1, draw: drawCatchcopy,
  }),
  enokiCreative({
    id: 'enoki-catchcopy-square', name: 'B キャッチコピー（正方形）', weight: 2,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 1, nightGlow: 1, draw: drawCatchcopy,
  }),
  enokiCreative({
    id: 'enoki-vertical', name: 'C 縦長壁面', weight: 3,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 1, nightGlow: 1, draw: drawVertical,
  }),
  enokiCreative({
    id: 'enoki-english-landscape', name: 'D 英字ブランド（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 0.9, draw: drawEnglish,
  }),
  enokiCreative({
    id: 'enoki-english-vertical', name: 'D 英字ブランド（縦長）', weight: 1,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 1, nightGlow: 0.9, draw: drawEnglish,
  }),
  enokiCreative({
    id: 'enoki-music-dev-landscape', name: 'E 音楽・開発（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 1, draw: drawMusicDev,
  }),
  enokiCreative({
    id: 'enoki-white-landscape', name: 'F ホワイトベース（横長）', weight: 1,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 0.96, nightGlow: 0.55, draw: drawWhite,
  }),
  enokiCreative({
    id: 'enoki-white-square', name: 'F ホワイトベース（正方形）', weight: 1.5,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 0.96, nightGlow: 0.55, draw: drawWhite,
  }),
  enokiCreative({
    id: 'enoki-white-vertical', name: 'F ホワイトベース（縦長）', weight: 1,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 0.96, nightGlow: 0.55, draw: drawWhite,
  }),
  enokiCreative({
    id: 'enoki-logo-landscape', name: 'G ロゴ特化（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 1.05, draw: drawLogo,
  }),
  enokiCreative({
    id: 'enoki-logo-square', name: 'G ロゴ特化（正方形）', weight: 2,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 1, nightGlow: 1.05, draw: drawLogo,
  }),
  enokiCreative({
    id: 'enoki-logo-vertical', name: 'G ロゴ特化（縦長）', weight: 1,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 1, nightGlow: 1.05, draw: drawLogo,
  }),
  enokiCreative({
    id: 'enoki-creator-landscape', name: 'H クリエイター（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 0.95, draw: drawCreator,
  }),
  enokiCreative({
    id: 'enoki-statement-landscape', name: 'I ブランドステートメント（横長）', weight: 1,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 1, nightGlow: 0.95, draw: drawStatement,
  }),
]
