/**
 * 観覧画面（/view）の拡大時だけ使う生活道路タイル層。
 *
 * 一都三県級では /view の地図は粗グラフ（幹線＋ランプ）だけで構築するため
 * 生活道路が出ない。そこで表示範囲が十分に狭くなったら（拡大したら）、
 * その範囲の道路タイル（2km）だけを遅延読み込みし、粗グラフに無い種別
 * （service / residential / tertiary）を Path2D にして重ね描きする。
 *
 * RoadNetwork は組み立て直さない（構築ヒープ・時間が大きい）。タイルの
 * 復号結果から描画用の Path2D だけを作り、元のデータは捨てる。
 * 常駐は LRU で上限を付け、表示範囲外のタイルは解放するので、
 * スマホでも全域分のメモリにはならない。
 */
import { decodeNetwork, type NetworkTilesManifest } from '@shutoko/shared'

/** 生活道路タイルを読み始める最小の縮尺（px/m） */
export const VIEW_DETAIL_MIN_SCALE = 0.1
/** 1回の表示で読み込むタイル数の上限（超える広さでは読まない） */
export const VIEW_DETAIL_MAX_TILES = 36
/** 常駐タイル数の上限（LRU で古いものから解放） */
export const VIEW_DETAIL_CACHE_MAX = 48
/** 同時に取得するタイル数の上限 */
const FETCH_CONCURRENCY = 6

/** 粗グラフに無い種別だけを描く（幹線は粗グラフ側で描かれる） */
const DETAIL_STYLES: { kind: string; color: string; minPx: number }[] = [
  { kind: 'service', color: '#2b303d', minPx: 0.6 },
  { kind: 'residential', color: '#323848', minPx: 0.6 },
  { kind: 'tertiary', color: '#3a4152', minPx: 1 },
]

/**
 * 表示範囲（中心 cx,cz・半幅 halfW・半高 halfH、単位 m）と縮尺から、
 * 読み込むべきタイルキーを返す。縮尺が小さい・範囲が広すぎる場合は
 * null（＝生活道路は出さない）。純粋関数なのでテストできる。
 */
export function viewDetailTileKeys(
  tileSize: number,
  cx: number,
  cz: number,
  halfW: number,
  halfH: number,
  scale: number,
): string[] | null {
  if (!(scale >= VIEW_DETAIL_MIN_SCALE)) return null
  if (![cx, cz, halfW, halfH].every(Number.isFinite)) return null
  const tx0 = Math.floor((cx - halfW) / tileSize)
  const tx1 = Math.floor((cx + halfW) / tileSize)
  const tz0 = Math.floor((cz - halfH) / tileSize)
  const tz1 = Math.floor((cz + halfH) / tileSize)
  const count = (tx1 - tx0 + 1) * (tz1 - tz0 + 1)
  if (count > VIEW_DETAIL_MAX_TILES) return null
  const keys: string[] = []
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) keys.push(`${tx}_${tz}`)
  }
  return keys
}

interface DetailTile {
  /** 種別ごとの Path2D（ゲーム内座標）。幅は種別ごとの下限で描く */
  paths: (Path2D | null)[]
  edges: number
}

export class ViewDetailTiles {
  /** 常駐集合が変わるたびに増える（静的レイヤーキャッシュの無効化用） */
  version = 0
  private cache = new Map<string, DetailTile>()
  private inflight = new Set<string>()
  private queue: string[] = []
  private tileFiles: Map<string, string>
  private baseUrl: string
  private manifest: NetworkTilesManifest
  /** 直近に要求されたタイル集合（解放判定で残す分） */
  private wanted = new Set<string>()

  constructor(baseUrl: string, manifest: NetworkTilesManifest) {
    this.baseUrl = baseUrl
    this.manifest = manifest
    this.tileFiles = new Map(manifest.tiles.map((t) => [t.key, t.file]))
  }

  get residentTiles(): number {
    return this.cache.size
  }

  get loadingTiles(): number {
    return this.inflight.size + this.queue.length
  }

  /**
   * 表示範囲に必要なタイルの読み込みを始める。毎フレーム呼んでよい
   * （同じ集合なら何もしない）。生活道路を出す条件を満たさない範囲では
   * 要求集合を空にし、常駐分は LRU 上限まで保持する（再拡大で再利用）。
   */
  ensure(cx: number, cz: number, halfW: number, halfH: number, scale: number): void {
    const keys = viewDetailTileKeys(this.manifest.tileSize, cx, cz, halfW, halfH, scale)
    const want = new Set((keys ?? []).filter((k) => this.tileFiles.has(k)))
    const same =
      want.size === this.wanted.size && [...want].every((k) => this.wanted.has(k))
    this.wanted = want
    if (same) return
    for (const k of want) {
      const hit = this.cache.get(k)
      if (hit) {
        // LRU の新しい側へ寄せる
        this.cache.delete(k)
        this.cache.set(k, hit)
      } else if (!this.inflight.has(k) && !this.queue.includes(k)) {
        this.queue.push(k)
      }
    }
    this.pump()
    this.evict()
  }

  private pump(): void {
    while (this.inflight.size < FETCH_CONCURRENCY && this.queue.length > 0) {
      const key = this.queue.shift()!
      if (this.cache.has(key)) continue
      this.inflight.add(key)
      void this.load(key).finally(() => {
        this.inflight.delete(key)
        this.pump()
      })
    }
  }

  private async load(key: string): Promise<void> {
    try {
      const file = this.tileFiles.get(key)
      if (!file) return
      const res = await fetch(`${this.baseUrl}/road/tiles/${file}`)
      if (!res.ok) return
      const data = decodeNetwork(await res.arrayBuffer())
      const paths: (Path2D | null)[] = DETAIL_STYLES.map(() => null)
      let edges = 0
      for (const e of data.edges) {
        const si = DETAIL_STYLES.findIndex((s) => s.kind === e.kind)
        if (si < 0) continue
        edges++
        let path = paths[si]
        if (!path) path = paths[si] = new Path2D()
        const pts = e.pts
        for (let i = 0; i + 2 < pts.length; i += 3) {
          if (i === 0) path.moveTo(pts[i], pts[i + 2])
          else path.lineTo(pts[i], pts[i + 2])
        }
      }
      this.cache.set(key, { paths, edges })
      this.version++
      this.evict()
    } catch {
      // 取得失敗はそのタイルだけ生活道路が出ない（次に範囲が変われば再試行）
    }
  }

  private evict(): void {
    while (this.cache.size > VIEW_DETAIL_CACHE_MAX) {
      let evicted = false
      for (const key of this.cache.keys()) {
        if (this.wanted.has(key)) continue
        this.cache.delete(key)
        this.version++
        evicted = true
        break
      }
      if (!evicted) break
    }
  }

  /**
   * 常駐タイルの生活道路を描く。matrix はゲーム内座標→画面座標、
   * k は 1m あたりの px（dpr 込み）。
   */
  draw(
    ctx: CanvasRenderingContext2D,
    matrix: [number, number, number, number, number, number],
    k: number,
    dpr: number,
  ): void {
    if (this.cache.size === 0) return
    ctx.save()
    ctx.setTransform(...matrix)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (let si = 0; si < DETAIL_STYLES.length; si++) {
      const st = DETAIL_STYLES[si]
      ctx.strokeStyle = st.color
      // 変換行列の中では単位が m。画面で minPx になる太さにする
      ctx.lineWidth = (st.minPx * dpr) / k
      for (const key of this.wanted) {
        const tile = this.cache.get(key)
        const path = tile?.paths[si]
        if (path) ctx.stroke(path)
      }
    }
    ctx.restore()
  }
}
