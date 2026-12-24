/**
 * 屋外広告の開発専用プレビュー（2026-12-25、Muse51）。
 *
 * 使い方: npm run dev:client のあと /ad-preview.html を開く。
 * 東京全域を読み込まず、全クリエイティブ・配置種別・昼夕夜・距離・斜め方向・
 * 出現率・強制表示を確認できる。本番ビルドには含まれない
 * （vite の入力は index.html のみで、このページは開発サーバー専用）。
 *
 * クエリ: ?scene=all|rooftop|wall|vertical|distance|mixed|rates
 *         &theme=day|dusk|night &quality=high|low &force=1
 */
import { drawAtlas, packAtlas } from './atlas.ts'
import { ADVERTISING_CONFIG } from './config.ts'
import { decodeBase64Bytes, ENOKI_ICON_ASSET, loadIconAsset } from './assets/enokiIcon.ts'
import { TOKIENOKI_ICON_ASSET } from './assets/tokienokiIcon.ts'
import { ALL_CREATIVES, AD_REGISTRY, REGISTERED_CREATIVES } from './registry.ts'
import { dedupeNeighborCreatives, selectAd } from './selector.ts'
import type { AdCreative, AdDrawAssets, AdPlacementKind } from './types.ts'

const params = new URLSearchParams(location.search)
const scene = params.get('scene') ?? 'all'
const theme = params.get('theme') ?? 'day'
const quality = params.get('quality') ?? 'high'
const force = params.get('force') === '1'
const renderScale = quality === 'low' ? 0.5 : 1

const THEMES: Record<string, { sky: string; building: string; road: string; label: string; filter: string }> = {
  day: { sky: 'linear-gradient(#7fb2d9,#cfe3ef)', building: '#5a646e', road: '#3c4147', label: '昼', filter: 'none' },
  dusk: { sky: 'linear-gradient(#2c3e63,#c96f3b)', building: '#333a44', road: '#26292e', label: '夕方', filter: 'brightness(1.06) saturate(1.05)' },
  night: { sky: 'linear-gradient(#05070f,#10182b)', building: '#14181f', road: '#0c0e12', label: '夜', filter: 'brightness(1.18) saturate(1.08)' },
}

async function loadIcons(): Promise<Map<string, CanvasImageSource>> {
  const images = new Map<string, CanvasImageSource>()
  // スクリーンショット生成スクリプトが埋め込む場合（tools/advertising/render-preview.mjs）
  const embedded = (window as unknown as {
    __AD_PREVIEW_ICONS_B64__?: Record<string, { b64: string; mimeType: string }>
  }).__AD_PREVIEW_ICONS_B64__
  for (const asset of [ENOKI_ICON_ASSET, TOKIENOKI_ICON_ASSET]) {
    const entry = embedded?.[asset.id]
    if (entry) {
      const bytes = decodeBase64Bytes(entry.b64)
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: entry.mimeType })
      images.set(asset.id, await createImageBitmap(blob))
    } else {
      const icon = await loadIconAsset(asset)
      if (icon) images.set(asset.id, icon)
    }
  }
  return images
}

function creativeCanvas(creative: AdCreative, assets: AdDrawAssets, cssWidth: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(creative.cellWidth * renderScale)
  canvas.height = Math.round(creative.cellHeight * renderScale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(renderScale, renderScale)
  creative.draw(ctx, 0, 0, creative.cellWidth, creative.cellHeight, assets)
  canvas.style.width = `${cssWidth}px`
  canvas.style.height = `${(cssWidth * creative.cellHeight) / creative.cellWidth}px`
  canvas.style.display = 'block'
  return canvas
}

function el(tag: string, style: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  node.style.cssText = style
  if (text) node.textContent = text
  return node
}

function billboardScene(
  creative: AdCreative,
  assets: AdDrawAssets,
  kind: AdPlacementKind,
  angleDeg: number,
): HTMLElement {
  const t = THEMES[theme] ?? THEMES.day
  const wrap = el('div', `position:relative;width:560px;height:360px;overflow:hidden;background:${t.sky};border-radius:6px`)
  // 周辺ビル（シルエット）
  wrap.append(
    el('div', `position:absolute;left:0;bottom:52px;width:110px;height:230px;background:${t.building};opacity:.75`),
    el('div', `position:absolute;right:0;bottom:52px;width:90px;height:190px;background:${t.building};opacity:.65`),
    el('div', `position:absolute;left:150px;bottom:52px;width:260px;height:250px;background:${t.building}`),
  )
  const board = el('div', 'position:absolute;left:50%;top:34px;transform:translateX(-50%);perspective:700px')
  const inner = el('div', `transform:rotateY(${angleDeg}deg);transform-origin:center;box-shadow:0 6px 24px rgba(0,0,0,.45);filter:${t.filter}`)
  const width = creative.aspect === 'vertical' ? 68 : creative.aspect === 'square' ? 238 : kind === 'wall' ? 320 : 380
  inner.append(creativeCanvas(creative, assets, width))
  board.append(inner)
  wrap.append(board)
  if (kind === 'rooftop') {
    // 鉄骨フレームと投光器の簡易表現
    wrap.append(
      el('div', 'position:absolute;left:190px;top:222px;width:8px;height:64px;background:#22262b'),
      el('div', 'position:absolute;right:190px;top:222px;width:8px;height:64px;background:#22262b'),
      el('div', `position:absolute;left:220px;top:26px;width:26px;height:8px;background:${theme === 'night' ? '#ffe9b0' : '#22262b'}`),
      el('div', `position:absolute;right:220px;top:26px;width:26px;height:8px;background:${theme === 'night' ? '#ffe9b0' : '#22262b'}`),
    )
  }
  // 道路（運転視点の手がかり）
  const road = el('div', `position:absolute;left:0;right:0;bottom:0;height:52px;background:${t.road}`)
  road.append(el('div', 'position:absolute;left:0;right:0;top:24px;height:4px;background:repeating-linear-gradient(90deg,#e8e8e8 0 34px,transparent 34px 64px);opacity:.8'))
  wrap.append(road)
  wrap.append(el('div', 'position:absolute;left:10px;bottom:60px;color:#fff;font:700 13px sans-serif;text-shadow:0 1px 3px #000',
    `${creative.name} / ${kind} / ${t.label}${angleDeg ? ` / 斜め${angleDeg}°` : ''}`))
  return wrap
}

async function main(): Promise<void> {
  const assets: AdDrawAssets = { images: await loadIcons() }
  document.body.style.cssText = 'margin:0;padding:20px;background:#101418;color:#e8ecef;font-family:sans-serif'
  const root = document.getElementById('app')!
  const title = el('h1', 'font-size:20px;margin:0 0 6px', '屋外広告プレビュー（開発専用）')
  const nav = el('div', 'font-size:13px;margin-bottom:16px;color:#9fb3c8')
  nav.innerHTML = ['all', 'rooftop', 'wall', 'vertical', 'distance', 'mixed', 'rates']
    .map((s) => `<a style="color:#a3d65c;margin-right:12px" href="?scene=${s}&theme=${theme}&quality=${quality}">${s}</a>`)
    .join('') +
    ['day', 'dusk', 'night']
      .map((s) => `<a style="color:#7fb2d9;margin-right:12px" href="?scene=${scene}&theme=${s}&quality=${quality}">${s}</a>`)
      .join('') +
    `<a style="color:#e8b13a" href="?scene=mixed&theme=${theme}&force=${force ? '0' : '1'}">force=${force ? 'off' : 'on'}</a>`
  root.append(title, nav)

  if (scene === 'all') {
    const grid = el('div', 'display:flex;flex-wrap:wrap;gap:18px;align-items:flex-start')
    for (const creative of REGISTERED_CREATIVES) {
      const card = el('figure', 'margin:0;background:#1a2027;padding:10px;border-radius:8px')
      const width = creative.aspect === 'vertical' ? 130 : creative.aspect === 'square' ? 300 : 430
      card.append(creativeCanvas(creative, assets, width))
      card.append(el('figcaption', 'font-size:12px;margin-top:8px;color:#c8d2dc',
        `${creative.id} / ${creative.placements.join(',')} / weight ${creative.weight}`))
      grid.append(card)
    }
    root.append(grid)
    // アトラス全体
    const layout = packAtlas(ALL_CREATIVES, undefined, renderScale)
    const atlasCanvas = document.createElement('canvas')
    drawAtlas(atlasCanvas, layout, ALL_CREATIVES, assets, renderScale)
    atlasCanvas.style.cssText = 'width:1036px;margin-top:24px;border:1px solid #333'
    root.append(el('h2', 'font-size:16px', `共有アトラス ${layout.width}x${layout.height}（落としたコマ: ${layout.dropped.join(',') || 'なし'}）`), atlasCanvas)
    return
  }

  if (scene === 'rooftop' || scene === 'wall' || scene === 'vertical') {
    const kind = scene as AdPlacementKind
    const list = REGISTERED_CREATIVES.filter((c) => c.placements.includes(kind))
    const grid = el('div', 'display:flex;flex-wrap:wrap;gap:18px')
    list.forEach((creative, i) => grid.append(billboardScene(creative, assets, kind, i % 3 === 2 ? -24 : 0)))
    root.append(grid)
    return
  }

  if (scene === 'distance') {
    const creative = REGISTERED_CREATIVES[0]
    const grid = el('div', 'display:flex;flex-wrap:wrap;gap:18px;align-items:flex-end')
    for (const dist of [20, 50, 100, 200]) {
      const card = el('figure', 'margin:0;background:#1a2027;padding:12px;border-radius:8px;text-align:center')
      // 幅12mの看板を水平画角60°で見たときの画面占有率で縮める（目安）
      const width = Math.min(520, Math.round((12 / (2 * dist * Math.tan(Math.PI / 6))) * 1100))
      card.append(creativeCanvas(creative, assets, width))
      card.append(el('figcaption', 'font-size:13px;margin-top:8px', `約${dist}m`))
      grid.append(card)
    }
    root.append(grid)
    return
  }

  if (scene === 'mixed') {
    const grid = el('div', 'display:flex;flex-wrap:wrap;gap:10px')
    let registered = 0
    const total = 48
    const slots = Array.from({ length: total }, (_, i) => ({
      placement: 'rooftop' as const,
      slotId: `preview:${i}`,
      x: (i % 8) * 180,
      z: Math.floor(i / 8) * 180,
      widthM: 12,
      heightM: 5,
    }))
    const placed = dedupeNeighborCreatives(
      slots.map((slot) => ({ slot, selection: selectAd(slot, AD_REGISTRY, { forceRegistered: force }) })),
      AD_REGISTRY,
    )
    for (const { selection } of placed) {
      const creative =
        selection.kind === 'registered'
          ? selection.creative
          : ALL_CREATIVES[selection.kind === 'fictional' ? selection.index : 0]
      if (selection.kind === 'registered') registered++
      const card = el('figure', 'margin:0')
      card.append(creativeCanvas(creative, assets, 250))
      grid.append(card)
    }
    root.append(
      el('p', 'font-size:14px', `屋上広告48基の混在例: 登録広告 ${registered}基（${((registered / total) * 100).toFixed(1)}%）${force ? ' ※強制表示中' : ''}`),
      grid,
    )
    return
  }

  if (scene === 'rates') {
    const lines: string[] = []
    for (const placement of ['rooftop', 'wall', 'vertical'] as AdPlacementKind[]) {
      const n = 100000
      let registered = 0
      const byCreative = new Map<string, number>()
      for (let i = 0; i < n; i++) {
        const slot = {
          placement,
          slotId: `rates:${i}`,
          x: (i % 1000) * 37,
          z: Math.floor(i / 1000) * 53,
          widthM: placement === 'vertical' ? 1.2 : 12,
          heightM: placement === 'vertical' ? 4.8 : placement === 'wall' ? 12 : 5,
        }
        const selection = selectAd(slot, AD_REGISTRY)
        if (selection.kind === 'registered') {
          registered++
          byCreative.set(selection.creative.id, (byCreative.get(selection.creative.id) ?? 0) + 1)
        }
      }
      lines.push(
        `${placement}: 設定 ${(ADVERTISING_CONFIG.rates[placement] * 100).toFixed(1)}% / 実測 ${((registered / n) * 100).toFixed(2)}% (${registered}/${n})`,
      )
      for (const [id, count] of [...byCreative.entries()].sort((a, b) => b[1] - a[1])) {
        lines.push(`  ${id}: ${count}`)
      }
    }
    const pre = el('pre', 'font-size:14px;line-height:1.7;background:#1a2027;padding:16px;border-radius:8px', lines.join('\n'))
    root.append(pre)
  }
}

void main()
