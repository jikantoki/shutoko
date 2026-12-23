/** 地図（ミニマップ・全体地図）に土地利用を色分けして描く層。 */
import { LANDUSE_MAP_COLORS, loadLandUseData } from '../world/landuseData.ts'
import { BBoxGrid } from './bboxGrid.ts'

interface Shape {
  path: Path2D
  k: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export class LandUseLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private shapes: Shape[] | null = null
  private grid: BBoxGrid | null = null
  private started = false

  constructor(private url: string, defer = false) {
    if (!defer) this.start()
  }

  /** 読み込み開始（defer 時は初回表示後に呼ぶ。landuse.json は一都三県で約35MBあり、
   * 起動直後に読むと取得・JSON解析が初期表示と競合して普通のパソコンでも重い） */
  start(): void {
    if (this.started || !this.url) return
    this.started = true
    void loadLandUseData(this.url).then((data) => {
      if (!data) return
      this.shapes = data.polygons.map((poly) => {
        const path = new Path2D()
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
        for (let i = 0; i + 1 < poly.pts.length; i += 2) {
          const x = poly.pts[i]
          const z = poly.pts[i + 1]
          if (i === 0) path.moveTo(x, z)
          else path.lineTo(x, z)
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
          minZ = Math.min(minZ, z)
          maxZ = Math.max(maxZ, z)
        }
        path.closePath()
        return { path, k: poly.k, minX, maxX, minZ, maxZ }
      })
      this.grid = new BBoxGrid(this.shapes)
      this.version++
    })
  }

  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    cx: number,
    cz: number,
    radius: number,
  ): void {
    if (!this.shapes || !this.grid) return
    ctx.save()
    ctx.setTransform(...matrix)
    for (const i of this.grid.query(cx, cz, radius)) {
      const s = this.shapes[i]
      ctx.fillStyle = LANDUSE_MAP_COLORS[s.k] ?? 'rgba(150,150,150,0.4)'
      ctx.fill(s.path)
    }
    ctx.restore()
  }
}
