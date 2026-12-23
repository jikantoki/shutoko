/**
 * 地図（ミニマップ・全体地図）に鉄道の線路と駅を描くための層。
 * rail.json の線路を Path2D にしておき、stations.json の駅を点と名前で描く。
 *
 * 線路は一都三県で約42万点あり、全線を1つの Path2D で stroke すると
 * 表示範囲が狭くても全点のラスタライズが走る。点は約25m間隔で並ぶため、
 * 区間（点と点の間）を中点の升目（2km四方）へ振り分けて Path2D を分け、
 * 表示範囲の升目だけを stroke する。駅の点と名前は文字が回転しないよう
 * 線とは別に描ける形に分けてある（ミニマップの静的キャッシュ用）。
 */
import { loadJsonCached } from '../world/dataCache.ts'
import { LabelPlacer } from './labelGrid.ts'

interface Station {
  name: string
  x: number
  z: number
}

const CELL = 2000
const cellKey = (x: number, z: number) =>
  (Math.floor(x / CELL) + 512) * 1024 + (Math.floor(z / CELL) + 512)

export class RailLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private lineCells = new Map<number, Path2D>()
  private stations: Station[] = []
  private started = false

  constructor(private railUrl: string, private stationsUrl: string, defer = false) {
    if (!defer) this.start()
  }

  /** 読み込み開始（defer 時は初回表示後に呼ぶ。rail.json は一都三県で約10MB） */
  start(): void {
    if (this.started) return
    this.started = true
    void loadJsonCached<{ segments: { f: number; pts: number[] }[] }>(this.railUrl)
      .then((data) => {
        if (!data) return
        for (const seg of data.segments) {
          if (seg.f & 16) continue // 側線・基地内は描かない
          for (let i = 0; i + 5 < seg.pts.length; i += 3) {
            const x0 = seg.pts[i]
            const z0 = seg.pts[i + 2]
            const x1 = seg.pts[i + 3]
            const z1 = seg.pts[i + 5]
            const key = cellKey((x0 + x1) / 2, (z0 + z1) / 2)
            let path = this.lineCells.get(key)
            if (!path) this.lineCells.set(key, (path = new Path2D()))
            path.moveTo(x0, z0)
            path.lineTo(x1, z1)
          }
        }
        this.version++
      })
      .catch(() => {})
    void loadJsonCached<{ stations: Station[] }>(this.stationsUrl)
      .then((data) => {
        if (data) { this.stations = data.stations; this.version++ }
      })
      .catch(() => {})
  }

  /**
   * 線路だけを描く。matrix はゲーム内座標（x, z）から画面座標への変換、
   * scale は 1m あたりの px。(cx, cz, radius) は表示範囲で、その升目だけ
   * stroke する（省略時は全線）。
   */
  drawLines(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    scale: number,
    dpr: number,
    cx?: number,
    cz?: number,
    radius?: number,
  ): void {
    if (!this.lineCells.size) return
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.strokeStyle = 'rgba(190, 200, 215, 0.75)'
    // 変換行列の中では単位が m なので、画面で約1.1px になる太さにする
    ctx.lineWidth = Math.max(1.1 * dpr / scale, 2.2)
    if (cx === undefined || cz === undefined || radius === undefined) {
      for (const path of this.lineCells.values()) ctx.stroke(path)
    } else {
      // 区間は中点の升目に入っている。点間隔約25mぶん範囲を広げて拾う
      const reach = radius + 50
      const x0 = Math.floor((cx - reach) / CELL)
      const x1 = Math.floor((cx + reach) / CELL)
      const z0 = Math.floor((cz - reach) / CELL)
      const z1 = Math.floor((cz + reach) / CELL)
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const path = this.lineCells.get((x + 512) * 1024 + (z + 512))
          if (path) ctx.stroke(path)
        }
      }
    }
    ctx.restore()
  }

  /** 駅（白い丸＋名前）だけを描く。toScreen はゲーム内座標→画面座標 */
  drawStations(
    ctx: CanvasRenderingContext2D,
    toScreen: (x: number, z: number) => [number, number],
    dpr: number,
    showNames: boolean,
  ): void {
    ctx.font = `${10 * dpr}px system-ui, sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    // 駅名の重なり判定は画面グリッドで（総当たり O(n²) と結果は同じ）
    const placer = new LabelPlacer(64 * dpr, 14 * dpr)
    for (const st of this.stations) {
      const [x, y] = toScreen(st.x, st.z)
      if (x < -60 || y < -20 || x > ctx.canvas.width + 60 || y > ctx.canvas.height + 20) continue
      ctx.beginPath()
      ctx.arc(x, y, 2.6 * dpr, 0, Math.PI * 2)
      ctx.fillStyle = '#f2f4f8'
      ctx.fill()
      ctx.lineWidth = 1.2 * dpr
      ctx.strokeStyle = 'rgba(20, 26, 38, 0.9)'
      ctx.stroke()
      if (!showNames) continue
      if (!placer.tryPlace(x, y)) continue
      ctx.lineWidth = 3 * dpr
      ctx.strokeStyle = 'rgba(10, 14, 24, 0.9)'
      ctx.strokeText(st.name, x + 5 * dpr, y)
      ctx.fillStyle = '#dfe7f2'
      ctx.fillText(st.name, x + 5 * dpr, y)
    }
  }

  /** 線路と駅をまとめて描く（全体地図用） */
  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    toScreen: (x: number, z: number) => [number, number],
    scale: number,
    dpr: number,
    showNames: boolean,
    cx?: number,
    cz?: number,
    radius?: number,
  ): void {
    this.drawLines(ctx, matrix, scale, dpr, cx, cz, radius)
    this.drawStations(ctx, toScreen, dpr, showNames)
  }
}
