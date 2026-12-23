/**
 * 地図（ミニマップ・全体地図）に海・川を描くための層。
 *
 * 全域一括読み込みを避ける方針（2026-12-23）で、水面データはタイル分割
 * されている（world/waterData.ts）。地図では:
 * - 引いて全体を見るとき: 簡略化した coarse.json だけを読む
 * - 拡大して狭い範囲を見るとき: 表示範囲のタイルだけを遅延読み込みして描く
 *   （届くまでは coarse で代用し、届いたら version を上げて描き直させる）
 * manifest が無い旧データでは従来どおり water.json を一括で読む。
 */
import {
  loadWaterCoarse,
  loadWaterLegacy,
  loadWaterManifest,
  loadWaterTile,
  waterTilesInRadius,
  type WaterData,
  type WaterManifest,
} from '../world/waterData.ts'

interface Shape {
  path: Path2D
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

function toShapes(data: WaterData): Shape[] {
  return data.polygons.map((poly) => {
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
}

/** 詳細タイルを使う表示半径の上限（m）。これより広い表示は coarse で描く */
const DETAIL_MAX_RADIUS = 7000
/** 詳細タイルの常駐上限（枚）。超えたら古い順に捨てる */
const DETAIL_CACHE_MAX = 96

export class WaterLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private coarse: Shape[] | null = null
  private manifest: WaterManifest | null = null
  private tileSet: ReadonlySet<string> = new Set()
  private detail = new Map<string, Shape[]>()
  private detailPending = new Set<string>()
  private started = false

  constructor(private baseUrl: string) {}

  /** 初回描画時に読み込みを始める（地図を開かないセッションでは読まない） */
  private start(): void {
    if (this.started) return
    this.started = true
    void loadWaterManifest(this.baseUrl).then(async (manifest) => {
      if (manifest) {
        this.manifest = manifest
        this.tileSet = new Set(manifest.tiles)
        const coarse = await loadWaterCoarse(this.baseUrl)
        if (coarse) {
          this.coarse = toShapes(coarse)
          this.version++
        }
      } else {
        const legacy = await loadWaterLegacy(this.baseUrl)
        if (legacy) {
          this.coarse = toShapes(legacy)
          this.version++
        }
      }
    })
  }

  /** 表示範囲の詳細タイルを読み込む（未取得分だけ）。届いたら version++ */
  private ensureDetail(cx: number, cz: number, radius: number): string[] | null {
    if (!this.manifest || radius > DETAIL_MAX_RADIUS) return null
    const keys = waterTilesInRadius(this.manifest, this.tileSet, cx, cz, radius)
    for (const key of keys) {
      if (this.detail.has(key) || this.detailPending.has(key)) continue
      this.detailPending.add(key)
      void loadWaterTile(this.baseUrl, key).then((data) => {
        this.detailPending.delete(key)
        if (!data) return
        this.detail.set(key, toShapes(data))
        if (this.detail.size > DETAIL_CACHE_MAX) {
          const oldest = this.detail.keys().next().value
          if (oldest !== undefined) this.detail.delete(oldest)
        }
        this.version++
      })
    }
    return keys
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
    this.start()
    const detailKeys = this.ensureDetail(cx, cz, radius)
    // 詳細タイルが表示範囲分そろっていれば詳細で、なければ coarse で描く
    // （一部だけ詳細だと継ぎ目で水面が欠けて見えるため）
    const useDetail =
      detailKeys !== null && detailKeys.length > 0 &&
      detailKeys.every((key) => this.detail.has(key))
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.fillStyle = color
    const paint = (shapes: Shape[]) => {
      for (const s of shapes) {
        if (s.maxX < cx - radius || s.minX > cx + radius) continue
        if (s.maxZ < cz - radius || s.minZ > cz + radius) continue
        ctx.fill(s.path, 'evenodd')
      }
    }
    if (useDetail) {
      for (const key of detailKeys) paint(this.detail.get(key)!)
    } else if (this.coarse) {
      paint(this.coarse)
    }
    ctx.restore()
  }
}
