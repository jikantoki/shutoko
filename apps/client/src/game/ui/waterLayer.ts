/**
 * 地図（ミニマップ・全体地図）に海・川を描くための層。
 * water.json のポリゴンをゲーム内座標のまま Path2D にしておき、
 * 描くときに地図の変換行列をかけて塗る。
 */
import { loadWaterData } from '../world/waterData.ts'

interface Shape {
  path: Path2D
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export class WaterLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private shapes: Shape[] | null = null

  constructor(url: string) {
    void loadWaterData(url).then((data) => {
      if (!data) return
      this.shapes = data.polygons.map((poly) => {
        const path = new Path2D()
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
        for (const ring of [poly.outer, ...poly.holes]) {
          for (let i = 0; i + 1 < ring.length; i += 2) {
            const x = ring[i]
            const z = ring[i + 1]
            if (i === 0) path.moveTo(x, z)
            else path.lineTo(x, z)
            minX = Math.min(minX, x)
            maxX = Math.max(maxX, x)
            minZ = Math.min(minZ, z)
            maxZ = Math.max(maxZ, z)
          }
          path.closePath()
        }
        return { path, minX, maxX, minZ, maxZ }
      })
      this.version++
    })
  }

  /**
   * 水面を塗る。matrix はゲーム内座標（x, z）から画面座標への変換、
   * (cx, cz, radius) は表示範囲（範囲外のポリゴンは省く）。
   */
  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    cx: number,
    cz: number,
    radius: number,
    color: string,
  ): void {
    if (!this.shapes) return
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.fillStyle = color
    for (const s of this.shapes) {
      if (s.maxX < cx - radius || s.minX > cx + radius) continue
      if (s.maxZ < cz - radius || s.minZ > cz + radius) continue
      ctx.fill(s.path, 'evenodd')
    }
    ctx.restore()
  }
}
