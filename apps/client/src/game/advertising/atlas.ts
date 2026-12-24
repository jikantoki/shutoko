/**
 * 広告アトラスの配置と描画（2026-12-25、Muse51）。
 *
 * 全クリエイティブ（架空16＋登録広告）を1枚の Canvas アトラスに描き、
 * 屋上広告（InstancedMesh）と壁面・縦長広告（建物シェーダー）で共有する。
 * 建物ごとの Canvas 生成・マテリアル乱立・広告数に比例する描画命令増加は無い。
 *
 * - コマ同士は gutter px 空け、縁のピクセルを外へ伸ばして（edge extrusion）
 *   ミップマップでの色漏れ・文字のちらつきを抑える。
 * - アトラス上限（config.atlas.maxWidth/Height）を超える登録は、
 *   重みの低い登録クリエイティブから落として架空広告へ戻す（架空は落とさない）。
 * - 低画質（textureScale 0.5）では半解像度で描く（textureMemory の方針に合わせる）。
 * - 色空間は sRGB。Three 側で SRGBColorSpace を設定する。
 */
import { ADVERTISING_CONFIG, type AdvertisingConfig } from './config.ts'
import type { AdCreative, AdDrawAssets } from './types.ts'

export interface AtlasCell {
  creativeId: string
  /** ALL_CREATIVES 内のインデックス（シェーダーへ渡す番号） */
  index: number
  x: number
  y: number
  width: number
  height: number
  /** UV 矩形 [u0, v0, du, dv]（v は上原点。サンプリング側で反転する） */
  uv: [number, number, number, number]
}

export interface AtlasLayout {
  width: number
  height: number
  cells: AtlasCell[]
  /** 上限超過で落としたクリエイティブID（架空広告へ戻る） */
  dropped: string[]
}

interface Shelf {
  y: number
  height: number
  cursorX: number
}

/**
 * 棚詰め（shelf packing）でコマを並べる。高いコマから置くことで
 * 縦長・正方形・横長が混ざっても無駄を抑える。配置は決定的。
 */
export function packAtlas(
  creatives: readonly AdCreative[],
  config: AdvertisingConfig = ADVERTISING_CONFIG,
  scale = 1,
): AtlasLayout {
  const gutter = config.atlas.gutter
  const targetWidth = Math.min(config.atlas.maxWidth, Math.max(1024, config.atlas.budgetWidth))
  const enabled = creatives
    .map((creative, index) => ({ creative, index }))
    .filter(({ creative }) => creative.enabled)

  const pack = (items: { creative: AdCreative; index: number }[]): { cells: AtlasCell[]; width: number; height: number } => {
    const sorted = [...items].sort(
      (a, b) => b.creative.cellHeight - a.creative.cellHeight || b.creative.cellWidth - a.creative.cellWidth || a.index - b.index,
    )
    const shelves: Shelf[] = []
    const placed = new Map<number, { x: number; y: number }>()
    let maxX = 0
    let maxY = 0
    for (const { creative, index } of sorted) {
      const w = creative.cellWidth
      const h = creative.cellHeight
      let shelf = shelves.find((s) => s.cursorX + w <= targetWidth && h <= s.height)
      if (!shelf) {
        const y = shelves.length === 0 ? 0 : shelves[shelves.length - 1].y + shelves[shelves.length - 1].height + gutter
        shelf = { y, height: h, cursorX: 0 }
        shelves.push(shelf)
      }
      placed.set(index, { x: shelf.cursorX, y: shelf.y })
      shelf.cursorX += w + gutter
      maxX = Math.max(maxX, shelf.cursorX - gutter)
      maxY = Math.max(maxY, shelf.y + h)
    }
    const width = Math.max(1, Math.ceil(maxX * scale))
    const height = Math.max(1, Math.ceil(maxY * scale))
    const cells: AtlasCell[] = items.map(({ creative, index }) => {
      const p = placed.get(index)!
      // サンプリング時の色漏れ防止に、UV はコマの内側へ少し寄せる
      const inset = 1.5
      return {
        creativeId: creative.id,
        index,
        x: p.x,
        y: p.y,
        width: creative.cellWidth,
        height: creative.cellHeight,
        uv: [
          ((p.x + inset) * scale) / width,
          ((p.y + inset) * scale) / height,
          ((creative.cellWidth - inset * 2) * scale) / width,
          ((creative.cellHeight - inset * 2) * scale) / height,
        ],
      }
    })
    return { cells, width, height }
  }

  let items = enabled
  const dropped: string[] = []
  let result = pack(items)
  // 上限を超えたら、重みの低い登録クリエイティブ（架空以外）から落とす
  while (result.width > config.atlas.maxWidth || result.height > config.atlas.maxHeight) {
    const droppable = items
      .filter(({ creative }) => creative.advertiserId !== 'fictional')
      .sort((a, b) => a.creative.weight - b.creative.weight || b.index - a.index)
    const victim = droppable[0]
    if (!victim) break
    dropped.push(victim.creative.id)
    items = items.filter((it) => it.index !== victim.index)
    result = pack(items)
  }
  return { width: result.width, height: result.height, cells: result.cells, dropped }
}

/** レイアウトからコマを引く（落とされた・無効なものは undefined） */
export function cellFor(layout: AtlasLayout, creativeId: string): AtlasCell | undefined {
  return layout.cells.find((c) => c.creativeId === creativeId)
}

/**
 * アトラス Canvas へ全コマを描く。scale は低画質用の縮小率（描画座標系は
 * 等倍のコマ寸法のまま、ctx.scale で縮める）。
 */
export function drawAtlas(
  canvas: HTMLCanvasElement,
  layout: AtlasLayout,
  creatives: readonly AdCreative[],
  assets: AdDrawAssets,
  scale = 1,
): void {
  canvas.width = layout.width
  canvas.height = layout.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#050A07'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const byId = new Map(creatives.map((c) => [c.id, c]))
  for (const cell of layout.cells) {
    const creative = byId.get(cell.creativeId)
    if (!creative) continue
    ctx.save()
    ctx.scale(scale, scale)
    ctx.beginPath()
    ctx.rect(cell.x, cell.y, cell.width, cell.height)
    ctx.clip()
    creative.draw(ctx, cell.x, cell.y, cell.width, cell.height, assets)
    ctx.restore()
  }
  extrudeEdges(ctx, layout, scale)
}

/** コマの縁ピクセルを gutter へ伸ばし、ミップマップでの色漏れを抑える */
function extrudeEdges(ctx: CanvasRenderingContext2D, layout: AtlasLayout, scale: number): void {
  const gutter = Math.max(1, Math.round(ADVERTISING_CONFIG.atlas.gutter * scale))
  const canvas = ctx.canvas
  for (const cell of layout.cells) {
    const x = Math.round(cell.x * scale)
    const y = Math.round(cell.y * scale)
    const w = Math.round(cell.width * scale)
    const h = Math.round(cell.height * scale)
    // 上下左右の1px帯を引き伸ばす
    ctx.drawImage(canvas, x, y, w, 1, x, Math.max(0, y - gutter), w, Math.min(gutter, y))
    ctx.drawImage(canvas, x, y + h - 1, w, 1, x, y + h, w, Math.min(gutter, canvas.height - (y + h)))
    ctx.drawImage(canvas, x, y, 1, h, Math.max(0, x - gutter), y, Math.min(gutter, x), h)
    ctx.drawImage(canvas, x + w - 1, y, 1, h, x + w, y, Math.min(gutter, canvas.width - (x + w)), h)
  }
}

/** アトラスの GPU メモリ概算（RGBA、ミップマップ込みで約4/3倍） */
export function atlasBytes(layout: AtlasLayout): number {
  return Math.round(layout.width * layout.height * 4 * (4 / 3))
}
