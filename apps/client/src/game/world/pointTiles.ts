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

interface FetchWaiter {
  resolve: (granted: boolean) => void
  granted: boolean
  cancelled: boolean
}
const waiters: FetchWaiter[] = []

/**
 * 取得待ちの中断用チケット。待機列にいる間だけ cancel でき、
 * 開始済みの取得は止めない（結果を捨てるかどうかは呼び出し側が決める）。
 */
interface FetchTicket {
  started: boolean
  cancel: () => boolean
}

function createFetchTicket(): FetchTicket {
  const ticket: FetchTicket = {
    started: false,
    cancel: () => false,
  }
  return ticket
}

type FetchResult =
  | { status: 'ok'; data: unknown }
  | { status: 'missing' }
  | { status: 'error' }
  | { status: 'cancelled' }

/**
 * 上限付き取得。枠は待機者へ直接引き継ぐ（解放直後に新規要求が
 * 割り込んで上限を超えたり、待機者が後回しになり続けたりしない）。
 * 404/410 は missing、それ以外の失敗は error として区別する
 * （manifest の一時障害で旧形式の全域取得へ落とさないため）。
 */
async function fetchJsonLimited(url: string, ticket?: FetchTicket): Promise<FetchResult> {
  if (inflight >= MAX_INFLIGHT || waiters.length > 0) {
    const granted = await new Promise<boolean>((resolve) => {
      const waiter: FetchWaiter = { resolve, granted: false, cancelled: false }
      waiters.push(waiter)
      if (ticket) {
        ticket.cancel = () => {
          if (waiter.granted || waiter.cancelled) return false
          waiter.cancelled = true
          const i = waiters.indexOf(waiter)
          if (i >= 0) waiters.splice(i, 1)
          resolve(false)
          return true
        }
      }
    })
    if (!granted) return { status: 'cancelled' }
    // 枠は引き継ぎ済み（inflight は増やさない）
  } else {
    inflight++
  }
  if (ticket) ticket.started = true
  try {
    const res = await fetch(url)
    if (!res.ok) return res.status === 404 || res.status === 410 ? { status: 'missing' } : { status: 'error' }
    return { status: 'ok', data: (await res.json()) as unknown }
  } catch {
    return { status: 'error' }
  } finally {
    // 次の待機者へ枠を引き継ぐ。いなければ枠を空ける
    let next = waiters.shift()
    while (next && next.cancelled) next = waiters.shift()
    if (next) {
      next.granted = true
      next.resolve(true)
    } else {
      inflight--
    }
  }
}

/** ensure の詳細結果（失敗したタイルを呼び出し側が再試行判断に使う） */
export interface EnsurePointTilesResult<T = unknown> {
  tiles: LoadedPointTile<T>[]
  /** 欲しかったが読めなかったキー（取得失敗・中断） */
  missingKeys: string[]
  /** manifest の一時障害でタイル範囲自体が分からない */
  unavailable: boolean
}

/** 取得中のタイルへの関心（中心と保持上限）。共有源の早期解放・中断を防ぐ */
interface TileInterest {
  x: number
  z: number
  limit: number
  /** 関心の持ち主（常駐管理）。本人が遠ざかった関心は保護対象にしない */
  owner?: object
}

interface LoadingTile {
  ticket: FetchTicket
  interests: Set<TileInterest>
  /** 完了後にキャッシュへ残すか（遠ざかったら残さない） */
  retain: boolean
  promise: Promise<unknown | null>
}

/** manifest 一時障害の再取得までの最小間隔（ms）。直後の重複取得を防ぐ */
const MANIFEST_RETRY_MS = 500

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
  private manifest: PointManifest | null = null
  private manifestState: 'unknown' | 'ready' | 'legacy' | 'error' = 'unknown'
  private manifestPromise: Promise<PointManifest | null> | null = null
  private manifestErrorAt = 0
  /** 取得済みタイル（key → データ）。失敗したタイルは入れない（次回再試行） */
  private loaded = new Map<string, unknown>()
  private loading = new Map<string, LoadingTile>()
  /** 各常駐管理の配置済みキー集合。配置中の共有タイルは releaseFar で捨てない */
  private plannedSets = new Set<Set<string>>()

  private constructor(url: string) {
    this.url = url
    this.dirUrl = pointTileDirUrl(url)
  }

  /** 低画質ゲート対象で読まないデータか */
  get gated(): boolean {
    return shouldSkipLiteData(this.url, liteDataGatingEnabled())
  }

  /**
   * manifest を読む。無ければ null（旧形式フォールバック）。ゲート時は読まない。
   * 一時障害（5xx・通信失敗）では null を確定させず、少し置いて再取得できる
   * ようにする（全域JSONの取得・解析へ落とさない）。ゲート時の null も
   * 確定させない（画質を上げたときにタイル形式で読み直せるように）。
   */
  async init(): Promise<PointManifest | null> {
    if (this.manifestState === 'ready' || this.manifestState === 'legacy') return this.manifest
    if (this.gated) return null
    if (this.manifestState === 'error' && Date.now() - this.manifestErrorAt < MANIFEST_RETRY_MS) return null
    this.manifestPromise ??= (async () => {
      const result = await fetchJsonLimited(`${this.dirUrl}/manifest.json`)
      if (result.status === 'ok') {
        const parsed = parsePointManifest(result.data)
        this.manifest = parsed
        this.manifestState = parsed ? 'ready' : 'legacy'
      } else if (result.status === 'missing') {
        this.manifest = null
        this.manifestState = 'legacy'
      } else {
        this.manifest = null
        this.manifestState = 'error'
        this.manifestErrorAt = Date.now()
      }
      return this.manifest
    })()
    try {
      return await this.manifestPromise
    } finally {
      this.manifestPromise = null
    }
  }

  get tileSize(): number {
    return this.manifest?.tileSize ?? 1000
  }

  /** 旧形式フォールバックで全域を読んでいるか */
  get isLegacy(): boolean {
    return this.manifestState === 'legacy' && !this.gated
  }

  /** 常駐管理の配置済みキー集合を登録する（共有キャッシュの早期解放防止） */
  protectPlannedKeys(keys: Set<string>): void {
    this.plannedSets.add(keys)
  }

  private isPlanned(key: string): boolean {
    for (const set of this.plannedSets) if (set.has(key)) return true
    return false
  }

  /**
   * タイル1枚を取得する。同じキーの取得中は関心を足して同じ取得を共有し、
   * 失敗はキャッシュへ入れない。旧形式の疑似タイルも同じ経路で共有する
   * （先に読んだ系統だけが受け取り、他が空のまま完了するのを防ぐ）。
   */
  private loadTile(key: string, url: string, interest: TileInterest): Promise<unknown | null> {
    const cached = this.loaded.get(key)
    if (cached !== undefined) return Promise.resolve(cached)
    let entry = this.loading.get(key)
    if (!entry) {
      const ticket = createFetchTicket()
      const created = {
        ticket,
        interests: new Set<TileInterest>(),
        retain: true,
        promise: null as unknown as Promise<unknown | null>,
      } satisfies LoadingTile
      created.promise = (async () => {
          const result = await fetchJsonLimited(url, ticket)
          const data = result.status === 'ok' ? result.data : null
          if (data !== null && created.retain) this.loaded.set(key, data)
          if (this.loading.get(key) === created) this.loading.delete(key)
          return data
        })()
      entry = created
      this.loading.set(key, entry)
    }
    entry.retain = true
    entry.interests.add(interest)
    return entry.promise.finally(() => entry.interests.delete(interest))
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
    return (await this.ensureDetailed<T>(x, z, radiusM)).tiles
  }

  /** ensure の詳細版。読めなかったキーを返し、常駐管理の再試行判断に使う */
  async ensureDetailed<T = unknown>(
    x: number,
    z: number,
    radiusM: number,
    owner?: object,
    shouldContinue?: () => boolean,
  ): Promise<EnsurePointTilesResult<T>> {
    if (this.gated) return { tiles: [], missingKeys: [], unavailable: false }
    const manifest = await this.init()
    // manifest 待ちの間に大きく移動していたら、旧範囲の取得を始めない
    if (shouldContinue && !shouldContinue()) return { tiles: [], missingKeys: [], unavailable: false }
    if (!manifest) {
      if (this.manifestState === 'error') return { tiles: [], missingKeys: [], unavailable: true }
      const data = await this.loadTile(LEGACY_TILE_KEY, this.url, { x, z, limit: Infinity })
      return data === null
        ? { tiles: [], missingKeys: [LEGACY_TILE_KEY], unavailable: false }
        : { tiles: [{ key: LEGACY_TILE_KEY, data: data as T }], missingKeys: [], unavailable: false }
    }
    const wanted = pointTilesInRadius(manifest, x, z, radiusM)
    const interest: TileInterest = { x, z, limit: radiusM + this.tileSize, owner }
    const results = new Map<string, unknown>()
    // 取得の開始は中心に近い順（待機列でも近傍が先に進む）。
    // 返す順序は従来どおり wanted の順で、配置順を変えない
    const byDistance = [...wanted].sort(
      (a, b) => pointTileDistance(a, this.tileSize, x, z) - pointTileDistance(b, this.tileSize, x, z),
    )
    await Promise.all(
      byDistance.map(async (key) => {
        const data = await this.loadTile(key, `${this.dirUrl}/${key}.json`, interest)
        if (data !== null) results.set(key, data)
      }),
    )
    const tiles: LoadedPointTile<T>[] = []
    const missingKeys: string[] = []
    for (const key of wanted) {
      const data = results.get(key)
      if (data !== undefined) tiles.push({ key, data: data as T })
      else missingKeys.push(key)
    }
    return { tiles, missingKeys, unavailable: false }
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
   * キーの距離で判断する。ただし、どれかの常駐管理が配置中のタイルは
   * 捨てない（保持半径の小さい系統が共有キャッシュを先に解放して、
   * 大きい系統に再取得・再解析させるのを防ぐ）。取得中のタイルは、
   * 関心を持つ全系統から遠ければ、待機中なら取得自体を中断し、
   * 実行中なら完了後にキャッシュへ残さない（遠方タイルの復活防止）。
   * 疑似タイルは捨てない。
   */
  releaseFar(x: number, z: number, radiusM: number, owner?: object): string[] {
    const removed: string[] = []
    for (const key of [...this.loaded.keys()]) {
      if (key === LEGACY_TILE_KEY) continue
      if (this.isPlanned(key)) continue
      if (pointTileDistance(key, this.tileSize, x, z) > radiusM) {
        this.loaded.delete(key)
        removed.push(key)
      }
    }
    for (const [key, entry] of [...this.loading]) {
      if (key === LEGACY_TILE_KEY) continue
      if (pointTileDistance(key, this.tileSize, x, z) <= radiusM) continue
      if (this.isPlanned(key)) continue
      let wanted = false
      for (const interest of entry.interests) {
        if (owner && interest.owner === owner) continue
        if (pointTileDistance(key, this.tileSize, interest.x, interest.z) <= interest.limit) {
          wanted = true
          break
        }
      }
      if (wanted) continue
      entry.retain = false
      entry.ticket.cancel()
    }
    return removed
  }
}

interface ResidentRequest {
  x: number
  z: number
  fetchRadius: number
  retainRadius: number
}

/** 取得・配置の一時失敗の再試行間隔（ms）。上限後は移動・半径変更で再開する */
const RETRY_DELAYS_MS = [500, 1500, 4000]

/**
 * 1つの仕組み（店看板・施設看板など）分の常駐管理。
 * update で取得半径内のタイルを読み、未配置の分を onAdd で配置し、
 * 保持半径の外に出た配置済みタイルを onRemove で捨てる。
 * 取得は中心が200m以上動いたときか半径が変わったときだけ走らせる
 * （update は0.5秒ごとに呼ばれるため、毎回fetch判定しない）。
 * 実行中に離れて戻った場合は実行中の範囲で覆える分を再キューせず、
 * 取得・配置の一時失敗は静止中でも上限付きで再試行する
 * （失敗したまま残作業0になって早すぎる完了扱いになるのを防ぐ）。
 */
export class PointTileResident<T = unknown> {
  private planned = new Set<string>()
  private latest: ResidentRequest | null = null
  private lastAccepted: ResidentRequest | null = null
  private running: ResidentRequest | null = null
  private queued: ResidentRequest | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryAttempt = 0
  private owner = {}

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
    source.protectPlannedKeys(this.planned)
  }

  get plannedCount(): number {
    return this.planned.size
  }

  /** 近傍タイルの取得・配置が進行中か（最終処理ダイアログの残作業判定用） */
  get pendingWork(): number {
    return this.running || this.queued || this.retryTimer ? 1 : 0
  }

  has(key: string): boolean {
    return this.planned.has(key)
  }

  /** onAdd の途中ではまだ planned に含まれない。非同期取得後は最新の保持範囲で判定する。 */
  isRetained(key: string): boolean {
    const view = this.latest
    return !!view && pointTileDistance(key, this.source.tileSize, view.x, view.z) <= view.retainRadius
  }

  private shouldTrigger(req: ResidentRequest): boolean {
    const last = this.lastAccepted
    if (!last) return true
    return (
      Math.hypot(req.x - last.x, req.z - last.z) >= 200 ||
      req.fetchRadius !== last.fetchRadius ||
      req.retainRadius > last.retainRadius
    )
  }

  update(x: number, z: number, fetchRadius: number, retainRadius: number): void {
    const req: ResidentRequest = { x, z, fetchRadius, retainRadius }
    this.latest = req
    // 保持半径の外の配置は即捨てる（取得の完了を待たない）
    for (const key of [...this.planned]) {
      if (pointTileDistance(key, this.source.tileSize, x, z) > retainRadius) {
        this.planned.delete(key)
        this.onRemove(key)
      }
    }
    this.source.releaseFar(x, z, retainRadius + this.source.tileSize, this.owner)
    if (this.running) {
      // 実行中の取得範囲で覆えるなら再キューしない（離れて戻った場合など）。
      // 配置判定は最新の中心・保持半径で行うため、覆える分はそのまま配置される
      const covered =
        Math.hypot(req.x - this.running.x, req.z - this.running.z) + req.fetchRadius <=
        this.running.fetchRadius
      this.queued = covered ? null : req
      return
    }
    if (this.retryTimer) {
      if (!this.shouldTrigger(req)) return
      clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retryAttempt = 0
    } else if (!this.shouldTrigger(req)) {
      return
    }
    this.start(req)
  }

  private start(req: ResidentRequest): void {
    this.lastAccepted = req
    void this.run(req)
  }

  private async run(req: ResidentRequest): Promise<void> {
    this.running = req
    let failures = 0
    try {
      const { tiles, missingKeys, unavailable } = await this.source.ensureDetailed<T>(
        req.x,
        req.z,
        req.fetchRadius,
        this.owner,
        () => {
          const latest = this.latest ?? req
          return (
            Math.hypot(latest.x - req.x, latest.z - req.z) <= req.fetchRadius + latest.retainRadius
          )
        },
      )
      const latest = this.latest ?? req
      if (unavailable) failures++
      for (const key of missingKeys) {
        // すでに遠ざかったタイルの失敗は再試行しない
        if (pointTileDistance(key, this.source.tileSize, latest.x, latest.z) <= latest.retainRadius) {
          failures++
        }
      }
      // R3: onAddが同期処理だと await はマイクロタスクでしかなく、全タイル配置が
      // 1マクロタスクで連続実行されて100ms級フレームになる。4msごとに
      // マクロタスクへ譲り、描画フレームを挟めるようにする（runningは
      // 維持されるため最終読み込みの残作業判定は変わらない）。
      let lastYield = performance.now()
      for (const tile of tiles) {
        if (performance.now() - lastYield > 4) {
          await new Promise<void>((resolve) => { const t = setTimeout(resolve, 0); (t as { unref?: () => void }).unref?.() })
          lastYield = performance.now()
        }
        if (this.planned.has(tile.key)) continue
        // 取得中に遠ざかっていたら配置しない（次のupdateで必要なら読み直す）
        const now = this.latest ?? req
        if (pointTileDistance(tile.key, this.source.tileSize, now.x, now.z) > now.retainRadius) continue
        try {
          await this.onAdd(tile.key, tile.data)
        } catch (e) {
          // 1枚の配置失敗で残りを止めない。部分配置を掃除して再試行対象にする。
          // 掃除も失敗したら二重配置を避けるため配置済みとして諦める
          console.warn('[点データ] タイルの配置に失敗', this.source.url, tile.key, e)
          try {
            this.onRemove(tile.key)
            failures++
          } catch {
            this.planned.add(tile.key)
          }
          continue
        }
        const after = this.latest ?? req
        if (pointTileDistance(tile.key, this.source.tileSize, after.x, after.z) > after.retainRadius) {
          // 配置中に保持半径の外へ出た分は残さない
          try {
            this.onRemove(tile.key)
          } catch {
            this.planned.add(tile.key)
          }
        } else {
          this.planned.add(tile.key)
        }
      }
    } catch (e) {
      console.warn('[点データ] タイルの取得に失敗', this.source.url, e)
      failures++
    } finally {
      this.running = null
      const q = this.queued
      this.queued = null
      if (q) {
        this.retryAttempt = 0
        this.start(q)
      } else if (failures > 0 && this.retryAttempt < RETRY_DELAYS_MS.length) {
        const delay = RETRY_DELAYS_MS[this.retryAttempt++]
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null
          if (this.latest) this.start(this.latest)
        }, delay)
        ;(this.retryTimer as { unref?: () => void }).unref?.()
      } else {
        this.retryAttempt = 0
      }
    }
  }
}
