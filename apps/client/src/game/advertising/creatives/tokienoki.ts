/**
 * ボカロP「ときえのき（刻夏P）」の屋外広告クリエイティブ（2026-12-25、Muse51）。
 *
 * アイコンの水彩の空（水色〜青〜淡いピンク）と水色の髪、セーラー服、
 * マイクという世界観から、空色グラデーション＋濃紺の文字＋アクアと
 * ピンクのアクセントで、街中の屋外広告として再設計した。
 * 活動実績として知られているカラオケ配信・CD・楽曲配信の範囲で書き、
 * 未発表の新作や発売日などの事実は作らない。
 *
 * アイコンは原本を改変せず、正方形のまま配置する（assets/tokienokiIcon.ts）。
 * アイコンの外側の背景・文字・装飾だけをここで描く。
 */
import { TOKIENOKI_ICON_ASSET } from '../assets/tokienokiIcon.ts'
import type { AdCreative, AdDrawAssets } from '../types.ts'
import { AD_FONT } from './fictional.ts'

const FONT = AD_FONT
const SKY_TOP = '#4FC3E8'
const SKY_MID = '#9ADCF2'
const SKY_BOTTOM = '#EAF9FF'
const NAVY = '#123A5C'
const NAVY_SOFT = '#2B5B84'
const AQUA = '#0FA8BC'
const PINK = '#FF7FA8'
const WHITE = '#FFFFFF'

type Ctx = CanvasRenderingContext2D

/** 決定的な疑似乱数（装飾の配置用） */
function decoRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** 水彩の空を思わせる背景＋雲の斑＋音符の点（アイコンとは分離した装飾） */
function skyBackground(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number): void {
  const g = ctx.createLinearGradient(x, y, x + w * 0.3, y + h)
  g.addColorStop(0, SKY_TOP)
  g.addColorStop(0.55, SKY_MID)
  g.addColorStop(1, SKY_BOTTOM)
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, h)
  const rnd = decoRandom(seed)
  // 雲の斑（淡い白とピンクの楕円）
  for (let i = 0; i < 14; i++) {
    const cx = x + rnd() * w
    const cy = y + rnd() * h
    const rx = w * (0.06 + rnd() * 0.16)
    const ry = rx * (0.32 + rnd() * 0.25)
    ctx.fillStyle = rnd() < 0.3 ? 'rgba(255,183,213,0.20)' : 'rgba(255,255,255,0.22)'
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  // 音の粒（小さな円と短い線）
  ctx.fillStyle = 'rgba(18,58,92,0.35)'
  for (let i = 0; i < 18; i++) {
    const px = x + rnd() * w
    const py = y + rnd() * h
    const r = 1.6 + rnd() * 2.6
    ctx.beginPath()
    ctx.arc(px, py, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillRect(px + r * 0.7, py - r * 3.2, Math.max(1.4, r * 0.55), r * 3.2)
  }
}

/** 白い背景（ホワイト系デザイン用） */
function whiteBackground(ctx: Ctx, x: number, y: number, w: number, h: number, seed: number): void {
  ctx.fillStyle = '#F4FBFF'
  ctx.fillRect(x, y, w, h)
  const rnd = decoRandom(seed)
  for (let i = 0; i < 10; i++) {
    const cx = x + rnd() * w
    const cy = y + rnd() * h
    const rx = w * (0.08 + rnd() * 0.18)
    ctx.fillStyle = rnd() < 0.4 ? 'rgba(255,183,213,0.16)' : 'rgba(120,205,240,0.16)'
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, rx * 0.36, 0, 0, Math.PI * 2)
    ctx.fill()
  }
}

/**
 * アイコンを正方形のまま置く。外側に白い縁取りパネルを敷いて
 * 空色背景の中で浮かせる。アイコン自体への描画・加工はしない。
 * 素材が無い間は模写せず空のパネルだけを置く。
 */
function drawIcon(ctx: Ctx, assets: AdDrawAssets, x: number, y: number, size: number): void {
  const pad = Math.max(3, size * 0.03)
  ctx.fillStyle = WHITE
  ctx.fillRect(x - pad, y - pad, size + pad * 2, size + pad * 2)
  const img = assets.images.get(TOKIENOKI_ICON_ASSET.id)
  if (img) ctx.drawImage(img, x, y, size, size)
}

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

/** ピンクの帯に白文字（ボカロP の肩書きなど） */
function badge(ctx: Ctx, label: string, x: number, y: number, size: number): number {
  ctx.font = `800 ${size}px ${FONT}`
  const w = ctx.measureText(label).width + size * 0.9
  const h = size * 1.55
  ctx.fillStyle = PINK
  ctx.beginPath()
  ctx.roundRect(x, y - h / 2, w, h, h / 2)
  ctx.fill()
  text(ctx, label, x + w / 2, y + 1, size, WHITE, 'center', 800)
  return w
}

// ---------------------------------------------------------------------------
// A: メイン広告
// ---------------------------------------------------------------------------
function drawMain(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 111)
  if (w >= h * 1.4) {
    const icon = h * 0.82
    drawIcon(ctx, assets, x + w * 0.035, y + (h - icon) / 2, icon)
    const tx = x + w * 0.035 + icon + w * 0.055
    const tw = x + w * 0.965 - tx
    text(ctx, 'ときえのき', tx, y + h * 0.34, h * 0.3, NAVY, 'left', 900, tw)
    badge(ctx, 'ボカロP（刻夏P）', tx, y + h * 0.63, h * 0.115)
    text(ctx, 'enoki.xyz', tx, y + h * 0.86, h * 0.13, NAVY_SOFT, 'left', 800, tw)
  } else {
    const icon = w * 0.62
    drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.04, icon)
    text(ctx, 'ときえのき', x + w / 2, y + h * 0.76, w * 0.17, NAVY, 'center', 900, w * 0.92)
    text(ctx, 'ボカロP（刻夏P）　enoki.xyz', x + w / 2, y + h * 0.9, w * 0.075, NAVY_SOFT, 'center', 800, w * 0.92)
  }
}

// ---------------------------------------------------------------------------
// B: キャッチコピー広告
// ---------------------------------------------------------------------------
function drawCatchcopy(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 222)
  const icon = h * 0.66
  drawIcon(ctx, assets, x + w - icon - w * 0.04, y + h * 0.06, icon)
  const tx = x + w * 0.05
  text(ctx, '走る街に、', tx, y + h * 0.28, h * 0.26, NAVY, 'left', 900, w * 0.62)
  text(ctx, '歌を。', tx, y + h * 0.58, h * 0.26, PINK, 'left', 900, w * 0.62)
  text(ctx, 'ときえのき', tx, y + h * 0.86, h * 0.14, NAVY, 'left', 900, w * 0.45)
  text(ctx, 'enoki.xyz', x + w * 0.96, y + h * 0.88, h * 0.11, NAVY_SOFT, 'right', 800, w * 0.34)
}

// ---------------------------------------------------------------------------
// C: 縦長壁面広告
// ---------------------------------------------------------------------------
function drawVertical(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 333)
  const icon = w * 0.86
  drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.025, icon)
  const chars = ['と', 'き', 'え', 'の', 'き']
  const top = y + h * 0.025 + icon + h * 0.045
  const step = h * 0.105
  chars.forEach((ch, i) => {
    text(ctx, ch, x + w / 2, top + step * i + step / 2, w * 0.52, NAVY, 'center', 900)
  })
  const badgeY = top + step * chars.length + h * 0.035
  ctx.save()
  ctx.translate(x + w / 2, badgeY)
  const label = 'ボカロP'
  ctx.font = `800 ${w * 0.2}px ${FONT}`
  const bw = ctx.measureText(label).width + w * 0.18
  ctx.fillStyle = PINK
  ctx.beginPath()
  ctx.roundRect(-bw / 2, -w * 0.16, bw, w * 0.32, w * 0.16)
  ctx.fill()
  text(ctx, label, 0, 1, w * 0.2, WHITE, 'center', 800)
  ctx.restore()
  // URL は縦に回して下部へ
  ctx.save()
  ctx.translate(x + w / 2, y + h * 0.955)
  ctx.rotate(Math.PI / 2)
  text(ctx, 'enoki.xyz', 0, 0, w * 0.3, NAVY_SOFT, 'center', 800, h * 0.085)
  ctx.restore()
}

// ---------------------------------------------------------------------------
// D: 英字広告
// ---------------------------------------------------------------------------
function drawEnglish(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 444)
  const icon = h * 0.82
  drawIcon(ctx, assets, x + w - icon - w * 0.035, y + (h - icon) / 2, icon)
  const tx = x + w * 0.05
  const tw = w - icon - w * 0.14
  text(ctx, 'TOKIENOKI', tx, y + h * 0.3, h * 0.24, NAVY, 'left', 900, tw)
  text(ctx, 'MUSIC PRODUCER', tx, y + h * 0.55, h * 0.13, AQUA, 'left', 800, tw)
  text(ctx, 'ときえのき（刻夏P）', tx, y + h * 0.78, h * 0.14, NAVY, 'left', 900, tw)
  text(ctx, 'enoki.xyz', tx, y + h * 0.92, h * 0.1, NAVY_SOFT, 'left', 800, tw)
}

// ---------------------------------------------------------------------------
// E: カラオケ配信広告
// ---------------------------------------------------------------------------
function drawKaraoke(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 555)
  const icon = h * 0.7
  drawIcon(ctx, assets, x + w * 0.04, y + h * 0.05, icon)
  const tx = x + w * 0.04 + icon + w * 0.05
  const tw = x + w * 0.96 - tx
  badge(ctx, 'カラオケ配信中', tx, y + h * 0.22, h * 0.13)
  text(ctx, 'ときえのき', tx, y + h * 0.52, h * 0.26, NAVY, 'left', 900, tw)
  text(ctx, 'ボカロP（刻夏P）', tx, y + h * 0.76, h * 0.13, NAVY_SOFT, 'left', 800, tw)
  text(ctx, 'enoki.xyz', tx, y + h * 0.91, h * 0.11, NAVY_SOFT, 'left', 800, tw)
}

// ---------------------------------------------------------------------------
// F: アイコン特化（正方形）
// ---------------------------------------------------------------------------
function drawIconFocus(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  skyBackground(ctx, x, y, w, h, 666)
  const icon = w * 0.68
  drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.03, icon)
  text(ctx, 'ときえのき', x + w / 2, y + h * 0.815, w * 0.15, NAVY, 'center', 900, w * 0.92)
  text(ctx, 'ボカロP（刻夏P）', x + w / 2, y + h * 0.925, w * 0.08, PINK, 'center', 800, w * 0.92)
}

// ---------------------------------------------------------------------------
// G: ホワイト縦長
// ---------------------------------------------------------------------------
function drawWhiteVertical(ctx: Ctx, x: number, y: number, w: number, h: number, assets: AdDrawAssets): void {
  whiteBackground(ctx, x, y, w, h, 777)
  const icon = w * 0.88
  drawIcon(ctx, assets, x + (w - icon) / 2, y + h * 0.03, icon)
  const chars = ['と', 'き', 'え', 'の', 'き']
  const top = y + h * 0.03 + icon + h * 0.05
  const step = h * 0.1
  chars.forEach((ch, i) => {
    text(ctx, ch, x + w / 2, top + step * i + step / 2, w * 0.5, NAVY, 'center', 900)
  })
  text(ctx, 'ボカロP', x + w / 2, top + step * chars.length + h * 0.04, w * 0.24, PINK, 'center', 800, w * 0.94)
  ctx.save()
  ctx.translate(x + w / 2, y + h * 0.95)
  ctx.rotate(Math.PI / 2)
  text(ctx, 'enoki.xyz', 0, 0, w * 0.26, NAVY_SOFT, 'center', 800, h * 0.09)
  ctx.restore()
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

const LANDSCAPE = { cellWidth: 512, cellHeight: 256 } as const
const SQUARE = { cellWidth: 320, cellHeight: 320 } as const
const VERTICAL = { cellWidth: 160, cellHeight: 640 } as const

function tokienokiCreative(
  partial: Omit<AdCreative, 'advertiserId' | 'enabled' | 'category' | 'asset'>,
): AdCreative {
  return {
    ...partial,
    advertiserId: 'tokienoki',
    enabled: true,
    category: 'music',
    asset: TOKIENOKI_ICON_ASSET,
  }
}

export const TOKIENOKI_CREATIVES: AdCreative[] = [
  tokienokiCreative({
    id: 'tokienoki-main-landscape', name: 'A ときえのきメイン（横長）', weight: 3,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 0.98, nightGlow: 0.85, draw: drawMain,
  }),
  tokienokiCreative({
    id: 'tokienoki-main-square', name: 'A ときえのきメイン（正方形）', weight: 3,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 0.98, nightGlow: 0.85, draw: drawMain,
  }),
  tokienokiCreative({
    id: 'tokienoki-catchcopy-landscape', name: 'B 走る街に、歌を。（横長）', weight: 2,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 0.98, nightGlow: 0.9, draw: drawCatchcopy,
  }),
  tokienokiCreative({
    id: 'tokienoki-vertical', name: 'C ときえのき縦長壁面', weight: 3,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 0.98, nightGlow: 0.9, draw: drawVertical,
  }),
  tokienokiCreative({
    id: 'tokienoki-english-landscape', name: 'D TOKIENOKI（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 0.98, nightGlow: 0.85, draw: drawEnglish,
  }),
  tokienokiCreative({
    id: 'tokienoki-karaoke-landscape', name: 'E カラオケ配信中（横長）', weight: 1.5,
    placements: ['rooftop', 'wall'], aspect: 'landscape', ...LANDSCAPE,
    minWidthM: 6, minHeightM: 2.6, dayBrightness: 0.98, nightGlow: 0.9, draw: drawKaraoke,
  }),
  tokienokiCreative({
    id: 'tokienoki-icon-square', name: 'F アイコン特化（正方形）', weight: 2,
    placements: ['wall'], aspect: 'square', ...SQUARE,
    minWidthM: 7, minHeightM: 7, dayBrightness: 0.98, nightGlow: 0.8, draw: drawIconFocus,
  }),
  tokienokiCreative({
    id: 'tokienoki-white-vertical', name: 'G ホワイト縦長', weight: 1,
    placements: ['vertical'], aspect: 'vertical', ...VERTICAL,
    minWidthM: 0.8, minHeightM: 3.2, dayBrightness: 0.96, nightGlow: 0.55, draw: drawWhiteVertical,
  }),
]
