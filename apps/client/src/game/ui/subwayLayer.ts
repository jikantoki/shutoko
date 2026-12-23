/**
* 地図（ミニマップ・全体地図）に地下鉄の路線と駅を描くための層。
* データは tools/osm/extract_extras.py が作る extras/subway.json
* （subway_line 1,118区間・subway_station 599件・subway_route 68路線）。
*
* 駅は名前付き369件を同名・近接（400m以内）で約200駅にまとめ、
* 路線色は subway_route の停留所点列（stops）から近い路線の colour を拾う
* （駅側の colour は122件しかなく、色名表記も混ざるため）。
* 無名のホーム点230件は重複が多く散らかるので描かない。
*
* 地下鉄は地上からは見えないため、地図を拡大したときだけ出す前提で、
* 読み込みも最初に表示条件を満たしたときまで遅らせる（904KB、gzip約177KB）。
*/
import { loadJsonCached} from '../world/dataCache.ts'
import { LabelPlacer } from './labelGrid.ts'

interface ExtraItem {
k: string
x?: number
z?: number
pts?: number[]
stops?: number[]
tags?: Record<string, string>
}

interface SubwayStation {
name: string
x: number
z: number
/** 路線色（最大3色。乗り換え駅は複数） */
colors: string[]
}

/** 駅側 colour の色名表記を hex に直す（路線側で拾えなかった分用） */
const NAMED_COLORS: Record<string, string> = {
violet: '#8b5cf6', purple: '#8b5cf6', orange: '#f97316', green: '#22c55e',
lightgreen: '#84cc16', yellow: '#eab308', gray: '#9ca3af', grey: '#9ca3af',
red: '#ef4444', blue: '#3b82f6', brown: '#92400e', silver: '#c0c8d0',
pink: '#ec4899', teal: '#14b8a6',
}

function cleanName(raw: string): string {
return raw
.replace(/]*】/g, '')
.replace(/（[^）]*）/g, '')
.replace(/\([^)]*\)/g, '')
.replace(/駅$/, '')
.trim()
}

export class SubwayLayer {
private stations: SubwayStation[] = []
/** 路線色ごとの線路 Path2D（色なしは灰色にまとめる） */
private linePaths: { color: string; path: Path2D}[] = []
private loading = false
/** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
version = 0
private loaded = false

constructor(private url: string) {}

private ensureLoaded(): void {
if (!this.url || this.loading || this.loaded) return
this.loading = true
void loadJsonCached<{ items: ExtraItem[]}>(this.url)
.then((data) => {
this.loaded = true
if (!data?.items) return
this.build(data.items)
this.version++
})
.catch(() => {
this.loaded = true
})
}

private build(items: ExtraItem[]): void {
// 路線の停留所点 → 色。駅の色付けに使う
const routeStops: { x: number; z: number; color: string}[] = []
for (const it of items) {
if (it.k!== 'subway_route') continue
const color = it.tags?.colour
if (!color ||!it.stops) continue
for (let i = 0; i + 1 < it.stops.length; i += 2) {
routeStops.push({ x: it.stops[i], z: it.stops[i + 1], color})
}
}
const stopGrid = new Map<string, typeof routeStops>()
for (const s of routeStops) {
const key = `${Math.floor(s.x / 250)}_${Math.floor(s.z / 250)}`
let list = stopGrid.get(key)
if (!list) stopGrid.set(key, (list = []))
list.push(s)
}
const colorsNear = (x: number, z: number): string[] => {
const found: { color: string; d: number}[] = []
const gx = Math.floor(x / 250)
const gz = Math.floor(z / 250)
for (let a = -1; a <= 1; a++) {
for (let b = -1; b <= 1; b++) {
for (const s of stopGrid.get(`${gx + a}_${gz + b}`)?? []) {
const d = Math.hypot(s.x - x, s.z - z)
if (d < 250) found.push({ color: s.color, d})
}
}
}
found.sort((p, q) => p.d - q.d)
const colors: string[] = []
for (const f of found) {
if (!colors.includes(f.color)) colors.push(f.color)
if (colors.length >= 3) break
}
return colors
}

// 名前付き駅を同名・近接でまとめる（ホームごとの点が複数あるため）
const clusters: (SubwayStation & { n: number; ownColor?: string})[] = []
for (const it of items) {
if (it.k!== 'subway_station' || it.x === undefined || it.z === undefined) continue
const raw = it.tags?.name
if (!raw) continue
const name = cleanName(raw)
if (!name || /ホーム/.test(name)) continue
const own = it.tags?.colour
const ownColor = own? (own.startsWith('#')? own: NAMED_COLORS[own.toLowerCase()]): undefined
const found = clusters.find(
(c) => c.name === name && Math.hypot(c.x - it.x!, c.z - it.z!) < 400,
)
if (found) {
found.n++
found.x += (it.x - found.x) / found.n
found.z += (it.z - found.z) / found.n
if (!found.ownColor && ownColor) found.ownColor = ownColor
} else {
clusters.push({ name, x: it.x, z: it.z, colors: [], n: 1, ownColor})
}
}
for (const c of clusters) {
const colors = colorsNear(c.x, c.z)
if (!colors.length && c.ownColor) colors.push(c.ownColor)
this.stations.push({ name: c.name, x: c.x, z: c.z, colors})
}

// 線路は色ごとに Path2D へ（地下区間も含む。地図でだけ出す）
const byColor = new Map<string, Path2D>()
for (const it of items) {
if (it.k!== 'subway_line' ||!it.pts || it.pts.length < 4) continue
const raw = it.tags?.colour
const color = raw?.startsWith('#')? raw: '#7d8aa0'
let path = byColor.get(color)
if (!path) byColor.set(color, (path = new Path2D()))
for (let i = 0; i + 1 < it.pts.length; i += 2) {
if (i === 0) path.moveTo(it.pts[i], it.pts[i + 1])
else path.lineTo(it.pts[i], it.pts[i + 1])
}
}
this.linePaths = [...byColor.entries()].map(([color, path]) => ({ color, path}))
}

/**
* 地下鉄の線路だけを描く。show が false の間は読み込みもしない。
* matrix はゲーム内座標（x, z）から画面座標への変換、scale は 1m あたりの px。
* 駅名の文字が回転しないよう、駅とは別に描ける形に分けてある
* （ミニマップの静的キャッシュ用）。
*/
drawLines(
ctx: CanvasRenderingContext2D,
matrix: [number, number, number, number, number, number],
scale: number,
dpr: number,
show: boolean,
): void {
if (!show) return
this.ensureLoaded()
if (!this.loaded) return
// 線路（路線色を薄く。地上の鉄道より控えめに）
ctx.save()
ctx.setTransform(...matrix)
ctx.globalAlpha = 0.55
ctx.lineWidth = Math.max(1.4 * dpr / scale, 3)
for (const { color, path} of this.linePaths) {
ctx.strokeStyle = color
ctx.stroke(path)
}
ctx.restore()
}

/** 地下鉄の駅（白丸＋路線色の輪。乗り換えは色を分割して描く）だけを描く */
drawStations(
ctx: CanvasRenderingContext2D,
toScreen: (x: number, z: number) => [number, number],
dpr: number,
show: boolean,
showNames: boolean,
): void {
if (!show) return
this.ensureLoaded()
if (!this.loaded) return
ctx.font = `${10 * dpr}px system-ui, sans-serif`
ctx.textAlign = 'left'
ctx.textBaseline = 'middle'
// 駅名の重なり判定は画面グリッドで（総当たり O(n²) と結果は同じ）
const placer = new LabelPlacer(64 * dpr, 14 * dpr)
for (const st of this.stations) {
const [x, y] = toScreen(st.x, st.z)
if (x < -60 || y < -20 || x > ctx.canvas.width + 60 || y > ctx.canvas.height + 20) continue
const r = 4 * dpr
ctx.beginPath()
ctx.arc(x, y, r, 0, Math.PI * 2)
ctx.fillStyle = '#f2f4f8'
ctx.fill()
const colors = st.colors.length? st.colors: ['#7d8aa0']
ctx.lineWidth = 2 * dpr
colors.forEach((color, i) => {
ctx.beginPath()
ctx.arc(x, y, r, (i / colors.length) * Math.PI * 2, ((i + 1) / colors.length) * Math.PI * 2)
ctx.strokeStyle = color
ctx.stroke()
})
if (!showNames) continue
if (!placer.tryPlace(x, y)) continue
ctx.lineWidth = 3 * dpr
ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
ctx.strokeText(st.name, x + 6 * dpr, y)
ctx.fillStyle = '#cfe3ff'
ctx.fillText(st.name, x + 6 * dpr, y)
}
}

/** 地下鉄の線路と駅をまとめて描く（全体地図用） */
draw(
ctx: CanvasRenderingContext2D,
matrix: [number, number, number, number, number, number],
toScreen: (x: number, z: number) => [number, number],
scale: number,
dpr: number,
show: boolean,
showNames: boolean,
): void {
this.drawLines(ctx, matrix, scale, dpr, show)
this.drawStations(ctx, toScreen, dpr, show, showNames)
}
}
