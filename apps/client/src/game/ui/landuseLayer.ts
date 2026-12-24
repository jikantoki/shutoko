/**
 * 地図（ミニマップ・全体地図）に土地利用を色分けして描く層。
 *
 * 常駐削減（L3、docs/r4-muse41.md）: 従来は Minimap と WorldMap が
 * それぞれ全域（202,836面）の Path2D を別々に構築して常駐させていた。
 * 現在は実体を URL ごとに共有し、タイル形式データでは
 *   - 全体表示（表示半径5km超）: coarse.json（簡略化した粗全体版）
 *   - 拡大時: 表示範囲の詳細タイルだけ（上限つき LRU、境界の重複は
 *     ポリゴン id で除く）
 * を切り替える。詳細タイルが届くまでは coarse で描くため、ジャンプ・
 * 拡縮の直後でも土地利用が欠けない。manifest が無い旧形式では
 * landuse.json を1回読んで compact 化し、共有 Path2D を1組だけ作る。
 */
import {
  LANDUSE_MAP_COLORS,
  loadLandUseCoarse,
  loadLandUseLegacyCompact,
  loadLandUseManifest,
  loadLandUseTile,
  type CompactLandUse,
  type LandUseManifest,
} from '../world/landuseData.ts'
import { BoundedLruCache, tilesInRadius } from '../world/tileResident.ts'
import { BBoxGrid } from './bboxGrid.ts'

interface Shape {
  path: Path2D
  k: number
  id: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

interface ShapeSet {
  shapes: Shape[]
  grid: BBoxGrid
}

/** これより広い表示では粗全体版（coarse）で描く */
const COARSE_RADIUS = 5000
/** 詳細タイル Path2D の常駐上限（L5） */
const DETAIL_CACHE_MAX_ENTRIES = 48
const DETAIL_CACHE_MAX_BYTES = 16 * 1024 * 1024

function buildShapes(data: CompactLandUse): Shape[] {
  const shapes: Shape[] = []
  for (let i = 0; i < data.count; i++) {
    const path = new Path2D()
    const start = data.offsets[i]
    const end = data.offsets[i + 1]
    for (let j = start; j < end; j++) {
      const x = data.pts[j * 2]
      const z = data.pts[j * 2 + 1]
      if (j === start) path.moveTo(x, z)
      else path.lineTo(x, z)
    }
    path.closePath()
    shapes.push({
      path,
      k: data.k[i],
      id: data.ids[i],
      minX: data.bbox[i * 4],
      maxX: data.bbox[i * 4 + 1],
      minZ: data.bbox[i * 4 + 2],
      maxZ: data.bbox[i * 4 + 3],
    })
  }
  return shapes
}

/** URL ごとに共有する実体（Minimap / WorldMap で二重に持たない） */
interface SharedLayer {
  manifest: LandUseManifest | null
  manifestLoaded: boolean
  coarse: ShapeSet | null
  legacy: ShapeSet | null
  detail: BoundedLruCache<Shape[]>
  fetching: Set<string>
  listeners: Set<LandUseLayer>
}

const sharedByUrl = new Map<string, SharedLayer>()

function sharedFor(url: string): SharedLayer {
  let s = sharedByUrl.get(url)
  if (!s) {
    s = {
      manifest: null,
      manifestLoaded: false,
      coarse: null,
      legacy: null,
      detail: new BoundedLruCache(DETAIL_CACHE_MAX_ENTRIES, DETAIL_CACHE_MAX_BYTES),
      fetching: new Set(),
      listeners: new Set(),
    }
    sharedByUrl.set(url, s)
  }
  return s
}

export class LandUseLayer {
  /** 読み込み完了で増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private started = false
  private shared: SharedLayer

  constructor(
    private url: string,
    defer = false,
  ) {
    this.shared = sharedFor(url)
    this.shared.listeners.add(this)
    if (!defer) this.start()
  }

  /** 読み込み開始（defer 時は初回表示後に呼ぶ） */
  start(): void {
    if (this.started || !this.url) return
    this.started = true
    const shared = this.shared
    if (shared.manifestLoaded) return
    shared.manifestLoaded = true
    void loadLandUseManifest(this.url).then(async (manifest) => {
      shared.manifest = manifest
      if (manifest) {
        const coarse = await loadLandUseCoarse(this.url)
        if (coarse) {
          const shapes = buildShapes(coarse)
          shared.coarse = { shapes, grid: new BBoxGrid(shapes) }
          this.notify()
        }
      } else {
        // 旧形式フォールバック: 一括取得は1回だけ共有し、JSON は解放済み
        const compact = await loadLandUseLegacyCompact(this.url)
        if (compact) {
          const shapes = buildShapes(compact)
          shared.legacy = { shapes, grid: new BBoxGrid(shapes) }
          this.notify()
        }
      }
    })
  }

  private notify(): void {
    for (const layer of this.shared.listeners) layer.version++
  }

  /** 表示範囲の詳細タイルを取得開始する（届いたら version が増える） */
  private ensureDetailTiles(cx: number, cz: number, radius: number): string[] {
    const shared = this.shared
    if (!shared.manifest) return []
    const keys = tilesInRadius(
      shared.manifest.cell,
      new Set(shared.manifest.tiles),
      cx,
      cz,
      radius,
    )
    for (const key of keys) {
      if (shared.detail.has(key) || shared.fetching.has(key)) continue
      shared.fetching.add(key)
      void loadLandUseTile(this.url, key)
        .then((compact) => {
          shared.fetching.delete(key)
          if (!compact) return
          shared.detail.set(key, buildShapes(compact), compact.bytes)
          this.notify()
        })
        .catch(() => shared.fetching.delete(key))
    }
    return keys
  }

  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    cx: number,
    cz: number,
    radius: number,
  ): void {
    const shared = this.shared
    ctx.save()
    ctx.setTransform(...matrix)
    const fill = (s: Shape) => {
      ctx.fillStyle = LANDUSE_MAP_COLORS[s.k] ?? 'rgba(150,150,150,0.4)'
      ctx.fill(s.path)
    }
    if (shared.legacy) {
      for (const i of shared.legacy.grid.query(cx, cz, radius)) fill(shared.legacy.shapes[i])
    } else if (shared.manifest && radius <= COARSE_RADIUS) {
      // 拡大時: 詳細タイル。揃っていない分は coarse で補い、欠落させない
      const keys = this.ensureDetailTiles(cx, cz, radius)
      const ready = keys.filter((k) => shared.detail.has(k))
      if (ready.length === keys.length && keys.length > 0) {
        const seen = new Set<number>()
        for (const key of ready) {
          for (const s of shared.detail.get(key) ?? []) {
            if (seen.has(s.id)) continue // タイル境界の重複排除
            seen.add(s.id)
            if (s.maxX < cx - radius || s.minX > cx + radius) continue
            if (s.maxZ < cz - radius || s.minZ > cz + radius) continue
            fill(s)
          }
        }
      } else if (shared.coarse) {
        for (const i of shared.coarse.grid.query(cx, cz, radius)) fill(shared.coarse.shapes[i])
      }
    } else if (shared.coarse) {
      // 全体表示: 粗全体版
      for (const i of shared.coarse.grid.query(cx, cz, radius)) fill(shared.coarse.shapes[i])
    }
    ctx.restore()
  }

  /** 常駐ヒープ内訳（L5 実測用） */
  residentStats(): {
    coarseShapes: number
    legacyShapes: number
    detailTiles: number
    detailBytes: number
    detailMaxEntries: number
  } {
    return {
      coarseShapes: this.shared.coarse?.shapes.length ?? 0,
      legacyShapes: this.shared.legacy?.shapes.length ?? 0,
      detailTiles: this.shared.detail.size,
      detailBytes: this.shared.detail.bytes,
      detailMaxEntries: DETAIL_CACHE_MAX_ENTRIES,
    }
  }
}
