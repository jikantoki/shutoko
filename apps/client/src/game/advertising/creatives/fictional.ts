/**
 * 架空の広告16種類（実在の商品・作品・ロゴは使わない）。
 * もとは RooftopBillboards.ts にあった描画を、汎用広告システムの
 * クリエイティブとして切り出したもの（2026-12-25、Muse51）。
 * 登録広告に当たらなかった枠の既定表示として使う。
 */
import type { AdCreative } from '../types.ts'

export const AD_FONT = `"Hiragino Sans", "Noto Sans JP", "Noto Sans CJK JP", "Yu Gothic UI", "Meiryo", sans-serif`
const FONT = AD_FONT

interface AdDesign {
  /** 背景のグラデーション（上→下） */
  bg: [string, string]
  /** 大きな文字 */
  title: string
  titleColor: string
  /** 文字のふち */
  stroke: string
  /** 小さな文字 */
  sub: string
  subColor: string
  /** 飾り */
  motif: 'bubbles' | 'rays' | 'bowl' | 'phone' | 'person' | 'burst' | 'stripes' | 'can' | 'stars' | 'glasses' | 'drop' | 'note'
  accent: string
}

const FICTIONAL_DESIGNS: AdDesign[] = [
  { bg: ['#1aa0e6', '#0a4fa8'], title: '爽快サイダー', titleColor: '#ffffff', stroke: '#0a3a7a', sub: 'ゼロカロリー 新発売', subColor: '#fff36a', motif: 'bubbles', accent: '#bfefff' },
  { bg: ['#2a0a4a', '#c0248a'], title: 'ネオンシティ', titleColor: '#fff', stroke: '#ff3ac8', sub: '新作ゲーム 好評発売中', subColor: '#7ff3ff', motif: 'person', accent: '#7ff3ff' },
  { bg: ['#c8161e', '#7a0a10'], title: 'らーめん 極', titleColor: '#fff6d8', stroke: '#3a0406', sub: '濃厚とんこつ 深夜2時まで', subColor: '#ffd23a', motif: 'bowl', accent: '#ffd23a' },
  { bg: ['#ffffff', '#ffe3c2'], title: '英会話ハロー', titleColor: '#ff6a00', stroke: '#ffffff', sub: '無料体験レッスン受付中', subColor: '#333', motif: 'note', accent: '#ff6a00' },
  { bg: ['#05060a', '#1b1e2c'], title: 'TOKYO LIVE', titleColor: '#ffffff', stroke: '#e0005a', sub: '2027 ドーム公演決定', subColor: '#ffcf3a', motif: 'rays', accent: '#ffcf3a' },
  { bg: ['#ffe600', '#ffb800'], title: '家電のミナト', titleColor: '#d40000', stroke: '#ffffff', sub: '最大50%OFF 決算セール', subColor: '#111', motif: 'burst', accent: '#d40000' },
  { bg: ['#16a34a', '#0b5a2a'], title: 'バイトはワークル', titleColor: '#ffffff', stroke: '#06381a', sub: '今すぐアプリで探そう', subColor: '#d9ff7a', motif: 'phone', accent: '#d9ff7a' },
  { bg: ['#f2b01e', '#8a5a08'], title: '黄金麦', titleColor: '#fffbe8', stroke: '#5a3a04', sub: '仕事終わりの一杯に', subColor: '#ffffff', motif: 'can', accent: '#fff2b0' },
  { bg: ['#0e1116', '#2a3140'], title: 'Lumio X', titleColor: '#ffffff', stroke: '#4a8cff', sub: '新しいスマホ、登場。', subColor: '#9cc2ff', motif: 'phone', accent: '#4a8cff' },
  { bg: ['#6ec6ff', '#ffd1e8'], title: '星の旅人', titleColor: '#ffffff', stroke: '#2a4a9a', sub: '劇場版 全国ロードショー', subColor: '#2a4a9a', motif: 'person', accent: '#ff8ac4' },
  { bg: ['#ffffff', '#dfe9f5'], title: 'ペンギン引越便', titleColor: '#0a3a8a', stroke: '#ffffff', sub: '単身パック 見積もり無料', subColor: '#e2231a', motif: 'stripes', accent: '#0a3a8a' },
  { bg: ['#ff4fa3', '#8a1a8a'], title: 'カラオケ ドレミ', titleColor: '#ffffff', stroke: '#5a0a5a', sub: '30分 100円〜 学割あり', subColor: '#fff36a', motif: 'note', accent: '#fff36a' },
  { bg: ['#0aa8a0', '#06605c'], title: 'メガネのヒカリ', titleColor: '#ffffff', stroke: '#043a38', sub: '度付きレンズ込み 5,500円', subColor: '#fff', motif: 'glasses', accent: '#c8fff8' },
  { bg: ['#e8f8ff', '#7fd3ff'], title: 'クリアアイ', titleColor: '#0060c0', stroke: '#ffffff', sub: '目のつかれに すっきり目薬', subColor: '#0a2a5a', motif: 'drop', accent: '#00a0ff' },
  { bg: ['#1a0b3a', '#4a1a7a'], title: 'ホテル ルナ', titleColor: '#ffe9a8', stroke: '#2a0a4a', sub: '駅から徒歩3分 空室あり', subColor: '#ffffff', motif: 'stars', accent: '#ffe9a8' },
  { bg: ['#ff7a00', '#ff3a00'], title: '牛丼 たつ屋', titleColor: '#ffffff', stroke: '#7a1a00', sub: '24時間営業 並盛 390円', subColor: '#fff36a', motif: 'bowl', accent: '#fff36a' },
]

function drawFictionalAd(ctx: CanvasRenderingContext2D, x: number, y: number, W: number, H: number, ad: AdDesign, index: number): void {
  const g = ctx.createLinearGradient(x, y, x, y + H)
  g.addColorStop(0, ad.bg[0])
  g.addColorStop(1, ad.bg[1])
  ctx.fillStyle = g
  ctx.fillRect(x, y, W, H)

  // 飾り（右側に置き、文字は左寄せ）
  const mx = x + W * 0.8
  const my = y + H * 0.5
  ctx.save()
  ctx.fillStyle = ad.accent
  ctx.strokeStyle = ad.accent
  switch (ad.motif) {
    case 'bubbles':
      for (let i = 0; i < 26; i++) {
        const r = 4 + ((i * 37) % 17)
        ctx.globalAlpha = 0.35 + ((i * 13) % 5) * 0.1
        ctx.lineWidth = 3
        ctx.beginPath()
        ctx.arc(x + W * 0.55 + ((i * 71) % 220), y + ((i * 53) % H), r, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
      // 瓶
      ctx.fillStyle = 'rgba(255,255,255,0.85)'
      ctx.fillRect(mx - 22, my - 50, 44, 110)
      ctx.fillRect(mx - 10, my - 90, 20, 44)
      ctx.fillStyle = '#e2231a'
      ctx.fillRect(mx - 22, my - 10, 44, 34)
      break
    case 'rays':
      for (let i = 0; i < 9; i++) {
        ctx.globalAlpha = 0.18
        ctx.beginPath()
        ctx.moveTo(x + W * (0.1 + i * 0.1), y + H)
        ctx.lineTo(x + W * (0.05 + i * 0.1), y)
        ctx.lineTo(x + W * (0.12 + i * 0.1), y)
        ctx.closePath()
        ctx.fill()
      }
      ctx.globalAlpha = 1
      break
    case 'bowl':
      ctx.beginPath()
      ctx.ellipse(mx, my + 20, 72, 26, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(mx - 72, my + 20)
      ctx.quadraticCurveTo(mx, my + 120, mx + 72, my + 20)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'
      ctx.lineWidth = 4
      for (let i = 0; i < 3; i++) {
        ctx.beginPath()
        ctx.moveTo(mx - 30 + i * 30, my - 10)
        ctx.bezierCurveTo(mx - 40 + i * 30, my - 40, mx - 20 + i * 30, my - 60, mx - 30 + i * 30, my - 90)
        ctx.stroke()
      }
      break
    case 'phone':
      ctx.fillStyle = '#111'
      roundRect(ctx, mx - 40, my - 95, 80, 170, 14)
      ctx.fill()
      ctx.fillStyle = ad.accent
      roundRect(ctx, mx - 34, my - 86, 68, 150, 8)
      ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.5)'
      for (let i = 0; i < 4; i++) ctx.fillRect(mx - 26, my - 70 + i * 34, 52, 22)
      break
    case 'person': {
      // 架空の人物（頭と髪のシルエット＋光）
      ctx.globalAlpha = 0.35
      ctx.beginPath()
      ctx.arc(mx, my, 110, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalAlpha = 1
      ctx.fillStyle = index % 2 ? '#2a2a6a' : '#3a0a3a'
      ctx.beginPath()
      ctx.ellipse(mx, my - 20, 52, 60, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.moveTo(mx - 52, my - 10)
      ctx.quadraticCurveTo(mx - 70, my + 90, mx - 30, my + 130)
      ctx.lineTo(mx + 30, my + 130)
      ctx.quadraticCurveTo(mx + 70, my + 90, mx + 52, my - 10)
      ctx.fill()
      ctx.fillStyle = '#ffe1cc'
      ctx.beginPath()
      ctx.ellipse(mx, my - 4, 36, 44, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = index % 2 ? '#2a2a6a' : '#3a0a3a'
      ctx.beginPath()
      ctx.ellipse(mx + 6, my - 40, 44, 22, -0.25, 0, Math.PI * 2)
      ctx.fill()
      break
    }
    case 'burst':
      ctx.beginPath()
      for (let i = 0; i < 24; i++) {
        const r = i % 2 ? 58 : 92
        const a = (i / 24) * Math.PI * 2
        ctx.lineTo(mx + Math.cos(a) * r, my + Math.sin(a) * r)
      }
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = `900 50px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('50%', mx, my - 6)
      ctx.font = `900 26px ${FONT}`
      ctx.fillText('OFF', mx, my + 32)
      break
    case 'stripes':
      for (let i = 0; i < 6; i++) {
        ctx.globalAlpha = 0.12
        ctx.fillRect(x, y + H - 20 - i * 14, W, 6)
      }
      ctx.globalAlpha = 1
      // ペンギンっぽい丸
      ctx.beginPath()
      ctx.ellipse(mx, my + 10, 46, 70, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.ellipse(mx, my + 24, 30, 50, 0, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffb000'
      ctx.beginPath()
      ctx.moveTo(mx - 8, my - 30)
      ctx.lineTo(mx + 8, my - 30)
      ctx.lineTo(mx, my - 18)
      ctx.fill()
      break
    case 'can':
      ctx.fillStyle = ad.accent
      roundRect(ctx, mx - 38, my - 80, 76, 160, 10)
      ctx.fill()
      ctx.fillStyle = '#c08a10'
      ctx.fillRect(mx - 38, my - 30, 76, 50)
      ctx.fillStyle = '#ffffff'
      ctx.globalAlpha = 0.5
      ctx.fillRect(mx - 26, my - 74, 10, 148)
      ctx.globalAlpha = 1
      break
    case 'stars':
      for (let i = 0; i < 30; i++) {
        ctx.globalAlpha = 0.4 + ((i * 7) % 6) * 0.1
        ctx.beginPath()
        ctx.arc(x + ((i * 97) % W), y + ((i * 61) % H), 1.5 + (i % 3), 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
      ctx.beginPath()
      ctx.arc(mx, my, 60, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = ad.bg[1]
      ctx.beginPath()
      ctx.arc(mx + 24, my - 14, 54, 0, Math.PI * 2)
      ctx.fill()
      break
    case 'glasses':
      ctx.lineWidth = 9
      ctx.beginPath()
      ctx.arc(mx - 46, my, 36, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(mx + 46, my, 36, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(mx - 10, my - 6)
      ctx.quadraticCurveTo(mx, my - 18, mx + 10, my - 6)
      ctx.stroke()
      break
    case 'drop':
      ctx.beginPath()
      ctx.moveTo(mx, my - 90)
      ctx.bezierCurveTo(mx + 70, my, mx + 60, my + 80, mx, my + 80)
      ctx.bezierCurveTo(mx - 60, my + 80, mx - 70, my, mx, my - 90)
      ctx.fill()
      ctx.fillStyle = 'rgba(255,255,255,0.6)'
      ctx.beginPath()
      ctx.ellipse(mx - 20, my + 20, 10, 24, -0.4, 0, Math.PI * 2)
      ctx.fill()
      break
    case 'note':
      ctx.lineWidth = 8
      for (const [dx, dy] of [[0, 0], [60, -30]] as const) {
        ctx.beginPath()
        ctx.ellipse(mx - 30 + dx, my + 50 + dy, 20, 14, -0.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.beginPath()
        ctx.moveTo(mx - 12 + dx, my + 46 + dy)
        ctx.lineTo(mx - 12 + dx, my - 50 + dy)
        ctx.stroke()
      }
      ctx.beginPath()
      ctx.moveTo(mx - 12, my - 50)
      ctx.lineTo(mx + 48, my - 80)
      ctx.stroke()
      break
  }
  ctx.restore()

  // 文字（左寄せ。幅に合わせて縮める）
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const maxW = W * 0.54
  let size = 72
  ctx.font = `900 ${size}px ${FONT}`
  const tw = ctx.measureText(ad.title).width
  if (tw > maxW) {
    size = Math.max(30, Math.floor((size * maxW) / tw))
    ctx.font = `900 ${size}px ${FONT}`
  }
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(6, size * 0.14)
  ctx.strokeStyle = ad.stroke
  ctx.strokeText(ad.title, x + 26, y + H * 0.42)
  ctx.fillStyle = ad.titleColor
  ctx.fillText(ad.title, x + 26, y + H * 0.42)
  ctx.font = `bold 26px ${FONT}`
  ctx.fillStyle = ad.subColor
  let sub = ad.sub
  while (sub.length > 1 && ctx.measureText(sub).width > W * 0.7) sub = sub.slice(0, -1)
  ctx.fillText(sub, x + 28, y + H * 0.72)
  // 下端の帯
  ctx.fillStyle = ad.accent
  ctx.globalAlpha = 0.85
  ctx.fillRect(x, y + H - 10, W, 10)
  ctx.globalAlpha = 1
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 架空広告をクリエイティブとして登録する（広告主 fictional、登録抽選の対象外） */
export const FICTIONAL_CREATIVES: AdCreative[] = FICTIONAL_DESIGNS.map((ad, i) => ({
  id: `fictional-${i}`,
  advertiserId: 'fictional',
  name: `架空広告「${ad.title}」`,
  enabled: true,
  category: 'fictional',
  weight: 1,
  placements: ['rooftop'],
  aspect: 'landscape',
  cellWidth: 512,
  cellHeight: 256,
  minWidthM: 4,
  minHeightM: 2,
  dayBrightness: 1,
  nightGlow: 1,
  draw: (ctx, x, y, w, h) => drawFictionalAd(ctx, x, y, w, h, ad, i),
}))
