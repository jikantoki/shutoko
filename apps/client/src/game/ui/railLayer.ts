/**
 * 地図（ミニマップ・全体地図）に鉄道の線路と駅を描くための層。
 * rail.json の線路を Path2D にしておき、stations.json の駅を点と名前で描く。
 */
import { loadJsonCached } from '../world/dataCache.ts'
import { LabelPlacer } from './labelGrid.ts'

interface Station {
  name: string
  x: number
  z: number
}

export class RailLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private path: Path2D | null = null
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
        const path = new Path2D()
        for (const seg of data.segments) {
          if (seg.f & 16) continue // 側線・基地内は描かない
          for (let i = 0; i + 2 < seg.pts.length; i += 3) {
            if (i === 0) path.moveTo(seg.pts[i], seg.pts[i + 2])
            else path.lineTo(seg.pts[i], seg.pts[i + 2])
          }
        }
        this.path = path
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
   * 線路と駅を描く。matrix はゲーム内座標（x, z）から画面座標への変換。
   * toScreen は駅の点と名前を画面座標で描くための変換、scale は 1m あたりの px。
   */
  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    toScreen: (x: number, z: number) => [number, number],
    scale: number,
    dpr: number,
    showNames: boolean,
  ): void {
    if (this.path) {
      ctx.save()
      ctx.setTransform(...matrix)
      ctx.strokeStyle = 'rgba(190, 200, 215, 0.75)'
      // 変換行列の中では単位が m なので、画面で約1.1px になる太さにする
      ctx.lineWidth = Math.max(1.1 * dpr / scale, 2.2)
      ctx.stroke(this.path)
      ctx.restore()
    }
    // 駅（白い丸＋名前）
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
}
