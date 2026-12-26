/**
 * K13: 固定点撮影の並置コンタクトシート生成（純粋関数。DOM/Three 非依存）。
 *
 * 各固定点について「ゲーム撮影（左）／参照画像（右）」を同じ大きさで
 * 横に並べ、条件・撮影URL・チェック項目を下に付けた1枚の HTML を作る。
 * 画像そのものは埋め込まない。決まったファイル名で置けば表示される
 * スロット（プレースホルダ）だけを出す:
 *   captures/<pointId>-<conditionSet>-game.png   ゲーム撮影
 *   refs/<pointId>-<conditionSet>-ref.jpg        参照画像
 *
 * 参照画像のライセンス（重要）:
 * - 使ってよいのは「本人が撮った写真」と「国土地理院の空中写真・
 *   地理院タイル（出典明示）」だけ
 * - Google ストリートビュー等のスクレイピング・スクリーンショット転載は
 *   しない（validateReferenceSource が種類として受け付けない）
 * - 国土地理院の素材を使う場合はシート下部の出典表記を消さないこと
 */
import {
  CAPTURE_POINTS,
  applyCaptureConditionSet,
  captureConditionSetById,
  captureHourLabel,
  captureParamsOf,
  captureUrl,
  type CaptureConditionSetId,
  type CaptureParams,
  type CapturePoint,
} from './capturePoints.ts'

export type ReferenceSourceKind = 'user-photo' | 'gsi-aerial' | 'none'

export const REFERENCE_SOURCE_LABELS: Record<ReferenceSourceKind, string> = {
  'user-photo': '本人が撮った写真',
  'gsi-aerial': '国土地理院 空中写真（出典明示）',
  none: '未用意',
}

/** 国土地理院素材を使うときの出典表記（消さないこと） */
export const GSI_ATTRIBUTION = '出典：国土地理院ウェブサイト（空中写真・地理院タイル）'

/** 参照画像の種類がライセンス上使えるか。不正なら理由を返す（null = 可） */
export function validateReferenceSource(kind: string): string | null {
  if (kind === 'user-photo' || kind === 'gsi-aerial' || kind === 'none') return null
  return (
    `参照画像の種類 ${kind} は使えない。使えるのは user-photo（本人が撮った写真）/` +
    'gsi-aerial（国土地理院・出典明示）/none だけ。ストリートビューのスクレイピング・転載はしない'
  )
}

export interface ContactSheetEntry {
  point: CapturePoint
  params: CaptureParams
  /** 撮影URL（条件を丸ごと再現できる） */
  url: string
  conditionLabel: string
  /** ゲーム撮影スロットのファイル名（captures/ 以下） */
  gameFile: string
  /** 参照画像スロットのファイル名（refs/ 以下） */
  referenceFile: string
  referenceKind: ReferenceSourceKind
}

export function buildContactSheetEntries(
  conditionSet: CaptureConditionSetId,
  baseUrl: string,
  points: readonly CapturePoint[] = CAPTURE_POINTS,
  referenceKind: ReferenceSourceKind = 'none',
): ContactSheetEntry[] {
  const set = captureConditionSetById(conditionSet)
  if (!set) throw new Error(`未知の条件セット: ${conditionSet}`)
  const issue = validateReferenceSource(referenceKind)
  if (issue) throw new Error(issue)
  return points.map((point) => {
    const params = applyCaptureConditionSet(captureParamsOf(point), conditionSet)
    return {
      point,
      params,
      url: captureUrl(baseUrl, params),
      conditionLabel: set.label,
      gameFile: `captures/${point.id}-${conditionSet}-game.png`,
      referenceFile: `refs/${point.id}-${conditionSet}-ref.jpg`,
      referenceKind,
    }
  })
}

// ---------------------------------------------------------------------------
// レイアウト計算（ピクセル。HTML の寸法とテストの両方がこれを使う）
// ---------------------------------------------------------------------------

export interface ContactSheetLayoutOptions {
  count: number
  columns?: number
  cellWidth?: number
  /** 画像スロット1枚の高さ（左右2枚は同じ高さ） */
  imageHeight?: number
  captionHeight?: number
  gap?: number
  padding?: number
  headerHeight?: number
  footerHeight?: number
}

export interface ContactSheetCellLayout {
  index: number
  x: number
  y: number
  width: number
  height: number
  /** 左: ゲーム撮影スロット */
  game: { x: number; y: number; width: number; height: number }
  /** 右: 参照画像スロット */
  reference: { x: number; y: number; width: number; height: number }
  caption: { x: number; y: number; width: number; height: number }
}

export interface ContactSheetLayout {
  width: number
  height: number
  rows: number
  columns: number
  cells: ContactSheetCellLayout[]
}

export function contactSheetLayout(opts: ContactSheetLayoutOptions): ContactSheetLayout {
  const columns = Math.max(1, Math.floor(opts.columns ?? 2))
  const cellWidth = opts.cellWidth ?? 880
  const imageHeight = opts.imageHeight ?? 270
  const captionHeight = opts.captionHeight ?? 150
  const gap = opts.gap ?? 16
  const padding = opts.padding ?? 20
  const headerHeight = opts.headerHeight ?? 96
  const footerHeight = opts.footerHeight ?? 64
  const count = Math.max(0, Math.floor(opts.count))
  const rows = count === 0 ? 0 : Math.ceil(count / columns)
  const cellHeight = imageHeight + captionHeight
  // 左右スロットは等幅で、間だけ gap の半分を空ける
  const slotGap = Math.floor(gap / 2)
  const slotWidth = Math.floor((cellWidth - slotGap) / 2)
  const cells: ContactSheetCellLayout[] = []
  for (let i = 0; i < count; i++) {
    const col = i % columns
    const row = Math.floor(i / columns)
    const x = padding + col * (cellWidth + gap)
    const y = padding + headerHeight + row * (cellHeight + gap)
    cells.push({
      index: i,
      x,
      y,
      width: cellWidth,
      height: cellHeight,
      game: { x, y, width: slotWidth, height: imageHeight },
      reference: { x: x + slotWidth + slotGap, y, width: cellWidth - slotWidth - slotGap, height: imageHeight },
      caption: { x, y: y + imageHeight, width: cellWidth, height: captionHeight },
    })
  }
  const width = padding * 2 + columns * cellWidth + (columns - 1) * gap
  const height =
    padding * 2 + headerHeight + footerHeight + (rows === 0 ? 0 : rows * cellHeight + (rows - 1) * gap)
  return { width, height, rows, columns, cells }
}

// ---------------------------------------------------------------------------
// HTML 生成（外部画像・外部スクリプトなし。スロットに置いた画像だけ読む）
// ---------------------------------------------------------------------------

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function renderContactSheetHtml(
  entries: readonly ContactSheetEntry[],
  opts: { title?: string; generatedLabel?: string } = {},
): string {
  const layout = contactSheetLayout({ count: entries.length })
  const conditionLabel = entries[0]?.conditionLabel ?? ''
  const title = opts.title ?? `固定点撮影コンタクトシート（${conditionLabel}）`
  const cells = entries
    .map((e, i) => {
      const cell = layout.cells[i]
      const p = e.params
      const checks = e.point.looksFakeChecks.map((c) => `<li>${esc(c)}</li>`).join('')
      return `<section class="cell" style="left:${cell.x}px;top:${cell.y}px;width:${cell.width}px">
  <div class="slots" style="height:${cell.game.height}px">
    <figure class="slot" style="width:${cell.game.width}px">
      <img src="${esc(e.gameFile)}" alt="${esc(e.point.label)} ゲーム撮影（未配置）"
        onerror="this.classList.add('missing')">
      <figcaption>ゲーム撮影: ${esc(e.gameFile)} に置く（HUDなし・同じ条件で2枚）</figcaption>
    </figure>
    <figure class="slot" style="width:${cell.reference.width}px">
      <img src="${esc(e.referenceFile)}" alt="${esc(e.point.label)} 参照画像（未配置）"
        onerror="this.classList.add('missing')">
      <figcaption>参照（${esc(REFERENCE_SOURCE_LABELS[e.referenceKind])}）: ${esc(e.referenceFile)} に置く。
      本人が撮った写真か国土地理院の空中写真（出典明示）だけ。ストリートビュー転載はしない</figcaption>
    </figure>
  </div>
  <div class="caption" style="height:${cell.caption.height}px">
    <h2>${esc(e.point.label)}（${esc(e.point.id)}）— ${esc(e.conditionLabel)}</h2>
    <p>条件: ${p.lat}, ${p.lon} / 方位${p.headingDeg}° / 俯仰${p.pitchDeg}° / 垂直画角${p.fovDeg}° /
    カメラ高${p.cameraHeightM}m / ${captureHourLabel(p.hour)} / ${esc(p.weather)}（濡れ${p.wet}）/
    通日${p.dayOfYear} / 画質${esc(p.quality)} / 種${p.seed} / 座標:${e.point.coordSource === 'repo' ? 'リポジトリ内' : '概ね（要精密化）'}</p>
    <p>撮影URL: <a href="${esc(e.url)}">${esc(e.url)}</a></p>
    <p>実写メモ: ${esc(e.point.photoNote)}</p>
    <ul>${checks}</ul>
  </div>
</section>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
body{font-family:sans-serif;background:#f4f4f2;color:#222;margin:0}
.sheet{position:relative;margin:0 auto;background:#fff}
header{position:absolute;left:20px;top:20px;right:20px}
h1{font-size:22px;margin:0 0 6px}
header p,footer p{font-size:13px;color:#555;margin:2px 0}
.cell{position:absolute;border:1px solid #ccc;background:#fff;overflow:hidden}
.slots{display:flex;gap:8px}
.slot{margin:0;position:relative;background:#e8e8e4}
.slot img{width:100%;height:100%;object-fit:cover;display:block}
.slot img.missing{visibility:hidden}
.slot figcaption{position:absolute;left:0;right:0;bottom:0;background:rgba(255,255,255,.88);
  font-size:11px;padding:4px 6px}
.caption{padding:8px 10px;overflow:auto;font-size:12px}
.caption h2{font-size:15px;margin:0 0 4px}
.caption p{margin:2px 0;word-break:break-all}
.caption ul{margin:4px 0;padding-left:18px}
footer{position:absolute;left:20px;right:20px;bottom:12px}
</style>
</head>
<body>
<div class="sheet" style="width:${layout.width}px;height:${layout.height}px">
<header>
<h1>${esc(title)}</h1>
<p>左=ゲーム撮影、右=参照画像。同じカメラ条件で並べ、「嘘っぽい」点を列挙して1点ずつ直すための記録。${opts.generatedLabel ? esc(opts.generatedLabel) : ''}</p>
<p>参照画像は本人が撮った写真か国土地理院の空中写真（出典明示）だけを使う。ストリートビューのスクレイピング・転載はしない。プレビュー描画を貼る場合は「プレビュー（ゲーム画面ではない）」と明記する。</p>
</header>
${cells}
<footer><p>${esc(GSI_ATTRIBUTION)}（国土地理院の素材を使った場合）。ゲーム撮影の条件は各セルの撮影URLが正。</p></footer>
</div>
</body>
</html>
`
}
