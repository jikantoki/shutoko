/**
 * 点データ（店・施設・看板・駐車場・バス停など）の1kmタイル遅延読み込み。
 *
 * エリアは今後も拡大していくため、全域の地図データを一括で読む処理は
 * 基本的に避ける（2026-12-23 ユーザー方針、docs/development.md L2）。
 * 生成側（tools/osm/tile_points.py）が各JSONを1kmタイルへ切り分けてあり、
 * ここではプレイヤー近傍のタイルだけを取得して、離れたら捨てる。
 *
 * 形式（データフォルダ内）:
 *   shops/shops.json          → shops/tiles/manifest.json + shops/tiles/<tx>_<tz>.json
 *   facilities/facilities.json → facilities/tiles/…
 *   buildings/building-names.json → buildings/tiles/…
 *   それ以外（signs.json 等）  → <名前>-tiles/…（signs-tiles/ 等。
 *                                以前 signs と building-names が同じ tiles/ へ
 *                                書いて上書き衝突していたため分離した）
 *   extras/bus.json（実ファイルなし）→ extras/bus-tiles/…
 * manifest は {version, tileSize, key, total, tiles:{キー:件数}}、
 * タイル本体は元のJSONと同じ形（{shops:[…], fronts:[…]} 等）。
 *
 * manifest が無い古いデータでは、従来の全域JSONを1枚の疑似タイルとして
 * 読むフォールバックにする（移行期・古いデータパック用）。
 * 低画質ゲート対象（dataGating.ts）は manifest も読まず null を返す。
 */
import { liteDataGatingEnabled, shouldSkipLiteData } from './dataGating.ts'

export interface PointManifest {
  tileSize: number
  key: string
  total: number
  tiles: Record<string, number>
}

export interface LoadedPointTile<T = unknown> {
  key: string
  data: T
}

/** 全域JSONフォールバックの疑似タイルキー（破棄しない） */
export const LEGACY_TILE_KEY = '__all__'

/** 既存の出力先を維持するもの（tile_points.py の LEGACY_TILE_DIR と合わせる） */
const LEGACY_TILE_DIR: Record<string, string> = {
  shops: 'tiles',
  facilities: 'tiles',
  'building-names': 'tiles',
}

/** 元JSONのURLからタイルフォルダのURLを決める */
export function pointTileDirUrl(url: string): string {
  const m = /^(.*\/)([^/]+)\.json(\?.*)?$/.exec(url)
  if (!m) return `${url.replace(/\/+$/, '')}/tiles`
  const stem = m[2]
  return `${m[1]}${LEGACY_TILE_DIR[stem] ?? `${stem}-tiles`}`
}

/** manifest JSON の検証。形が合わなければ null（旧形式フォールバックへ） */
export function parsePointManifest(raw: unknown): PointManifest | null {
  if (typeof raw !== 'object' || raw === null) return null
  const m = raw as Record<string, unknown>
  if (typeof m.tileSize !== 'number' || !Number.isFinite(m.tileSize) || m.tileSize <= 0) return null
  if (typeof m.key !== 'string' || !m.key) return null
  if (typeof m.total !== 'number') return null
  if (typeof m.tiles !== 'object' || m.tiles === null || Array.isArray(m.tiles)) return null
  for (const v of Object.values(m.tiles as Record<string, unknown>)) {
    if (typeof v !== 'number') return null
  }
  return {
    tileSize: m.tileSize,
    key: m.key,
    total: m.total,
    tiles: m.tiles as Record<string, number>,
  }
}

/**
 * 中心 (cx, cz) から radiusM 以内に少しでも入るタイルキーの一覧。
 * manifest に在るものだけ返す（データの無いセルは読まない）。
 */
export function pointTilesInRadius(
  manifest: PointManifest,
  cx: number,
  cz: number,
  radiusM: number,
): string[] {
  const cell = manifest.tileSize
  const tx0 = Math.floor((cx - radiusM) / cell)
  const tx1 = Math.floor((cx + radiusM) / cell)
  const tz0 = Math.floor((cz - radiusM) / cell)
  const tz1 = Math.floor((cz + radiusM) / cell)
  const out: string[] = []
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      const nx = Math.max(tx * cell, Math.min(cx, (tx + 1) * cell))
      const nz = Math.max(tz * cell, Math.min(cz, (tz + 1) * cell))
      if (Math.hypot(nx - cx, nz - cz) > radiusM) continue
      const key = `${tx}_${tz}`
      if (key in manifest.tiles) out.push(key)
    }
  }
  return out
}

/** タイル中心までの距離（破棄判定用）。疑似タイルは常に0 */
export function pointTileDistance(key: string, tileSize: number, x: number, z: number): number {
  if (key === LEGACY_TILE_KEY) return 0
  const [tx, tz] = key.split('_').map(Number)
  return Math.hypot((tx + 0.5) * tileSize - x, (tz + 0.5) * tileSize - z) - tileSize * 0.71
}

// 同時取得の上限（全データセット共通。タイルは小さいが一斉取得で詰まらせない）
const MAX_INFLIGHT = 6
let inflight = 0
const waiters: (() => void)[] = []

async function fetchJsonLimited(url: string): Promise<unknown | null> {
  if (inflight >= MAX_INFLIGHT) await new Promise<void>((r) => waiters.push(r))
  inflight++
  try {
    const res = await fetch(url)
    return res.ok ? ((await res.json()) as unknown) : null
  } catch {
    return null
  } finally {
    inflight--
    waiters.shift()?.()
  }
}

/**
 * 1つの点データセットのタイル取得源。同じURLでは共有する
 * （shops.json は店看板・施設の重複除去・小物が読むため）。
 * 常駐タイルの保持・破棄は呼び出し側が ensure / releaseFar で管理する。
 */
export class PointTileSource {
  private static shared = new Map<string, PointTileSource>()

  static for(url: string): PointTileSource {
    let s = PointTileSource.shared.get(url)
    if (!s) PointTileSource.shared.set(url, (s = new PointTileSource(url)))
    return s
  }

  readonly url: string
  readonly dirUrl: string
  private manifest: PointManifest | null | undefined
  private manifestPromise: Promise<PointManifest | null> | null = null
  /** 取得済みタイル（key → データ）。失敗したタイルは入れない（次回再試行） */
  private loaded = new Map<string, unknown>()
  private loading = new Map<string, Promise<unknown | null>>()
  private legacyLoaded = false

  private constructor(url: string) {
    this.url = url
    this.dirUrl = pointTileDirUrl(url)
  }

  /** 低画質ゲート対象で読まないデータか */
  get gated(): boolean {
    return shouldSkipLiteData(this.url, liteDataGatingEnabled())
  }

  /** manifest を読む。無ければ null（旧形式フォールバック）。ゲート時は読まない */
  async init(): Promise<PointManifest | null> {
    if (this.manifest !== undefined) return this.manifest
    if (this.gated) return (this.manifest = null)
    this.manifestPromise ??= fetchJsonLimited(`${this.dirUrl}/manifest.json`).then(parsePointManifest)
    this.manifest = await this.manifestPromise
    return this.manifest
  }

  get tileSize(): number {
    return this.manifest?.tileSize ?? 1000
  }

  /** 旧形式フォールバックで全域を読んでいるか */
  get isLegacy(): boolean {
    return this.manifest === null && !this.gated
  }

  /**
   * 半径内のタイルを取得し、読めている分を全部返す。
   * 同じ取得源を複数の仕組みが共有するため「新しく読めた分」では返さない
   * （先に読んだ側だけが受け取る形になってしまう）。呼び出し側は
   * 自分が配置済みのキーを覚えておき、未配置の分だけ計画すること。
   * manifest が無い場合は全域JSONを疑似タイル1枚として返す。
   * ゲート時は常に空。
   */
  async ensure<T = unknown>(x: number, z: number, radiusM: number): Promise<LoadedPointTile<T>[]> {
    if (this.gated) return []
    const manifest = await this.init()
    if (!manifest) {
      if (!this.loaded.has(LEGACY_TILE_KEY)) {
        if (this.legacyLoaded) return []
        this.legacyLoaded = true
        const data = await fetchJsonLimited(this.url)
        if (data === null) {
          this.legacyLoaded = false
          return []
        }
        this.loaded.set(LEGACY_TILE_KEY, data)
      }
      return [{ key: LEGACY_TILE_KEY, data: this.loaded.get(LEGACY_TILE_KEY) as T }]
    }
    const wanted = pointTilesInRadius(manifest, x, z, radiusM)
    await Promise.all(
      wanted
        .filter((key) => !this.loaded.has(key))
        .map(async (key) => {
          let p = this.loading.get(key)
          if (!p) {
            p = fetchJsonLimited(`${this.dirUrl}/${key}.json`)
            this.loading.set(key, p)
          }
          const data = await p
          this.loading.delete(key)
          if (data !== null) this.loaded.set(key, data)
        }),
    )
    const out: LoadedPointTile<T>[] = []
    for (const key of wanted) {
      const data = this.loaded.get(key)
      if (data !== undefined) out.push({ key, data: data as T })
    }
    return out
  }

  /** 常駐中タイルのデータ（無ければ undefined） */
  data<T = unknown>(key: string): T | undefined {
    return this.loaded.get(key) as T | undefined
  }

  residentKeys(): string[] {
    return [...this.loaded.keys()]
  }

  /**
   * 中心から radiusM より遠い取得キャッシュを捨て、捨てたキーを返す。
   * これはキャッシュの掃除で、配置の破棄は呼び出し側が自分の配置済み
   * キーの距離で判断する（共有取得源を他が使っていても配置は壊れない。
   * 捨てたタイルへ戻ったら再取得する）。疑似タイルは捨てない。
   */
  releaseFar(x: number, z: number, radiusM: number): string[] {
    const removed: string[] = []
    for (const key of [...this.loaded.keys()]) {
      if (key === LEGACY_TILE_KEY) continue
      if (pointTileDistance(key, this.tileSize, x, z) > radiusM) {
        this.loaded.delete(key)
        removed.push(key)
      }
    }
    return removed
  }
}

/**
 * 1つの仕組み（店看板・施設看板など）分の常駐管理。
 * update で取得半径内のタイルを読み、未配置の分を onAdd で配置し、
 * 保持半径の外に出た配置済みタイルを onRemove で捨てる。
 * 取得は中心が200m以上動いたときか半径が変わったときだけ走らせる
 * （update は0.5秒ごとに呼ばれるため、毎回fetch判定しない）。
 */
export class PointTileResident<T = unknown> {
  private planned = new Set<string>()
  private lastX = Infinity
  private lastZ = Infinity
  private lastRadius = -1
  private running = false
  private queued: { x: number; z: number; fetchRadius: number; retainRadius: number } | null = null

  private source: PointTileSource
  private onAdd: (key: string, data: T) => void | Promise<void>
  private onRemove: (key: string) => void

  constructor(
    source: PointTileSource,
    onAdd: (key: string, data: T) => void | Promise<void>,
    onRemove: (key: string) => void,
  ) {
    this.source = source
    this.onAdd = onAdd
    this.onRemove = onRemove
  }

  get plannedCount(): number {
    return this.planned.size
  }

  /** 近傍タイルの取得・配置が進行中か（最終処理ダイアログの残作業判定用） */
  get pendingWork(): number {
    return this.running || this.queued ? 1 : 0
  }

  has(key: string): boolean {
    return this.planned.has(key)
  }

  update(x: number, z: number, fetchRadius: number, retainRadius: number): void {
    // 保持半径の外の配置は即捨てる（取得の完了を待たない）
    for (const key of [...this.planned]) {
      if (pointTileDistance(key, this.source.tileSize, x, z) > retainRadius) {
        this.planned.delete(key)
        this.onRemove(key)
      }
    }
    this.source.releaseFar(x, z, retainRadius + this.source.tileSize)
    const moved = Math.hypot(x - this.lastX, z - this.lastZ)
    if (moved < 200 && fetchRadius === this.lastRadius) return
    this.lastX = x
    this.lastZ = z
    this.lastRadius = fetchRadius
    if (this.running) {
      this.queued = { x, z, fetchRadius, retainRadius }
      return
    }
    void this.run(x, z, fetchRadius, retainRadius)
  }

  private async run(x: number, z: number, fetchRadius: number, retainRadius: number): Promise<void> {
    this.running = true
    try {
      const tiles = await this.source.ensure<T>(x, z, fetchRadius)
      for (const tile of tiles) {
        if (this.planned.has(tile.key)) continue
        // 取得中に遠ざかっていたら配置しない（次のupdateで必要なら読み直す）
        if (pointTileDistance(tile.key, this.source.tileSize, this.lastX, this.lastZ) > retainRadius) continue
        this.planned.add(tile.key)
        await this.onAdd(tile.key, tile.data)
      }
    } catch (e) {
      console.warn('[点データ] タイルの配置に失敗', this.source.url, e)
    } finally {
      this.running = false
      const q = this.queued
      this.queued = null
      if (q) {
        this.lastX = Infinity
        this.update(q.x, q.z, q.fetchRadius, q.retainRadius)
      }
    }
  }
}
