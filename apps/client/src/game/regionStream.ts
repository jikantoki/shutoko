/**
 * 連続走行・ジャンプ先準備のための道路タイル先読み。
 *
 * 初期常駐（粗グラフ全域＋近傍詳細タイル）の外へ走ってもページを
 * 再読み込みしない。同じ RoadNetwork へ詳細タイルを裏で取得し、
 * 1フレームの予算で少しずつ統合する。遠ざかった詳細タイルだけを
 * 破棄して常駐量を上限内に保つ。配達・ナビ・自動運転・高速入場地点は
 * Game 側のメモリ上の状態のままなので途切れない。
 *
 * 統合の段階（エッジ追加 → 交差点再計算 → 索引・描画・標識・小物）は
 * Game 側のフックが担当し、ここでは取得・待ち行列・破棄判定・計測だけ
 * を持つ。失敗しても読み込み画面には戻らず、粗グラフの幹線は常駐して
 * いるので走行は続けられる（詳細が後から埋まる）。
 */
import {
  networkTilesInRadius,
  type AddEdgesResult,
  type Edge,
  type NetworkData,
  type NetworkTileLoader,
  type NetworkTilesManifest,
  type RoadNetwork,
} from '@shutoko/shared'
import type { StreamMemoryProfile } from './memoryGuard.ts'

export interface StreamArea {
  x: number
  z: number
  radius: number
  /** 小さいほど優先（ジャンプ先・進行方向を先に読む） */
  priority?: number
}

export interface RegionStreamHooks {
  /** エッジ統合直後（交差点・索引・描画・標識・小物の更新） */
  onIntegrated: (result: AddEdgesResult, tileKey: string, cx: number, cz: number) => void
  /** 詳細エッジ破棄の直前（索引・描画・標識・小物から外す） */
  onEvict: (ids: ReadonlySet<number>, removed: Edge[], x: number, z: number, keepRadius: number) => void
}

export interface RegionStreamStats {
  residentTiles: number
  pendingFetch: number
  pendingIntegrate: number
  residentEdges: number
  cacheBytes: number
  integratedTiles: number
  evictedTiles: number
  failedTiles: number
  lastIntegrateMs: number
  maxStepMs: number
  lagging: boolean
  /** キュー内訳（取得待ち／取得中／取得済み統合待ち／統合中） */
  queuedFetch: number
  fetching: number
  fetchedWaiting: number
  integratingTiles: number
  /** 向き直しで不要になったが再取得回避のため有界保持している取得済みタイル */
  retainedTiles: number
  retainedBytes: number
  /** 直近の evict() で上限のため次回へ回した退避候補数 */
  evictPendingTiles: number
  /** 累計: 取得開始／到着時に不要だった取得／保持上限で捨てた取得済み／保持から再利用 */
  fetchStartedTiles: number
  staleFetchTiles: number
  droppedFetchedTiles: number
  retainedReusedTiles: number
}

interface QueuedTile {
  key: string
  priority: number
  dist: number
}

interface FetchedTile {
  key: string
  data: NetworkData
  priority: number
  dist: number
}

const tileCenter = (key: string, tileSize: number) => {
  const [tx, tz] = key.split('_').map(Number)
  return { x: (tx + 0.5) * tileSize, z: (tz + 0.5) * tileSize }
}

export class RegionStream {
  private profile: StreamMemoryProfile
  private resident = new Set<string>()
  /**
   * 統合が終わってフック（索引・描画等の増分更新）まで渡したタイル。
   * resident は統合開始時点で入るため、ジャンプ先の準備完了判定には
   * こちらを使う（resident だけで判定すると、統合途中のタイルを
   * 「揃った」とみなして描画・索引が無い場所へ飛んでしまう）
   */
  private integratedKeys = new Set<string>()
  /** タイルキー → そのタイル由来の詳細エッジID（粗グラフ分は含めない） */
  private tileEdges = new Map<string, number[]>()
  /** 詳細エッジID → 常駐タイル数（0になったら破棄候補） */
  private edgeTileCount = new Map<number, number>()
  private fetchQueue: QueuedTile[] = []
  private queued = new Set<string>()
  private wanted = new Set<string>()
  private fetching = new Set<string>()
  private fetched: FetchedTile[] = []
  /**
   * 取得済みだが向き直し・ジャンプ先変更で一旦不要になったタイルの有界保持。
   * 連続方向転換で戻ったときに同一タイルを再取得しないためのもので、
   * 上限（枚数と推定バイト）を超えた分は古い順に捨てる。統合待ち
   * （pendingIntegrate）には数えない＝完了判定を遅らせない。
   */
  private retained = new Map<string, FetchedTile>()
  private retainedBytes = 0
  /** manifest は不変なのでタイル推定バイトをキャッシュする（tileInfo は線形探索） */
  private tileBytesCache = new Map<string, number>()
  private residentBytes = 0
  private evictPendingTiles = 0
  private fetchStartedTiles = 0
  private staleFetchTiles = 0
  private droppedFetchedTiles = 0
  private retainedReusedTiles = 0
  private integrating: {
    key: string
    gen: Generator<void, AddEdgesResult, void>
    startedAt: number
  } | null = null
  private desired: StreamArea[] = []
  private protectedAreas: StreamArea[] = []
  private protectedEdgeIds = new Set<number>()
  private waiters: { keys: Set<string>; resolve: (ok: boolean) => void }[] = []
  /** prepareArea で要求された範囲（updateDesired で消されないよう保持） */
  private prepareAreas: (StreamArea & { until: number })[] = []
  private failed = new Map<string, number>()
  private integratedTiles = 0
  private evictedTiles = 0
  private failedTiles = 0
  private lastIntegrateMs = 0
  private maxStepMs = 0
  private disposed = false
  /** 先読みが進行方向に追いついていないか（小さな表示・遠方簡略化用） */
  lagging = false

  private net: RoadNetwork
  private loader: NetworkTileLoader
  private manifest: NetworkTilesManifest
  private coarseEdgeIds: ReadonlySet<number>
  private hooks: RegionStreamHooks

  constructor(
    net: RoadNetwork,
    loader: NetworkTileLoader,
    manifest: NetworkTilesManifest,
    coarseEdgeIds: ReadonlySet<number>,
    initialTileKeys: string[],
    profile: StreamMemoryProfile,
    hooks: RegionStreamHooks,
  ) {
    this.net = net
    this.loader = loader
    this.manifest = manifest
    this.coarseEdgeIds = coarseEdgeIds
    this.hooks = hooks
    this.profile = profile
    for (const key of initialTileKeys) {
      const data = loader.cachedTile(key)
      if (data) this.registerTile(key, data)
      else if (!this.resident.has(key)) {
        this.resident.add(key)
        this.residentBytes += this.tileBytes(key)
      }
      // 初期常駐分は構築時に索引・描画へ入っている
      this.integratedKeys.add(key)
      // 統合済みタイルの復号データは保持しない（Edge 化済み）
      loader.dropTile(key)
    }
    loader.dropCoarse()
  }

  setProfile(profile: StreamMemoryProfile): void {
    this.profile = profile
  }

  get currentProfile(): StreamMemoryProfile {
    return this.profile
  }

  private registerTile(key: string, data: NetworkData): void {
    if (this.resident.has(key)) return
    this.resident.add(key)
    this.residentBytes += this.tileBytes(key)
    const ids: number[] = []
    const seen = new Set<number>()
    for (const e of data.edges) {
      if (this.coarseEdgeIds.has(e.id) || seen.has(e.id)) continue
      seen.add(e.id)
      ids.push(e.id)
      this.edgeTileCount.set(e.id, (this.edgeTileCount.get(e.id) ?? 0) + 1)
    }
    this.tileEdges.set(key, ids)
  }

  private tileBytes(key: string): number {
    const cached = this.tileBytesCache.get(key)
    if (cached !== undefined) return cached
    const info = this.loader.tileInfo(key)
    // bytes が無い生成データ向けの概算（エッジ数 × 約240B）
    const bytes = info?.bytes && info.bytes > 0
      ? info.bytes
      : (info?.edges ?? this.tileEdges.get(key)?.length ?? 0) * 240
    this.tileBytesCache.set(key, bytes)
    return bytes
  }

  cacheBytes(): number {
    return this.residentBytes
  }

  /** 不要になった取得済みタイルを有界保持へ移す（上限超過分は古い順に捨てる） */
  private retain(tile: FetchedTile): void {
    if (this.disposed || this.resident.has(tile.key)) {
      this.loader.dropTile(tile.key)
      return
    }
    const prev = this.retained.get(tile.key)
    if (prev) this.retainedBytes -= this.tileBytes(tile.key)
    this.retained.delete(tile.key)
    this.retained.set(tile.key, tile)
    this.retainedBytes += this.tileBytes(tile.key)
    const maxTiles = Math.max(2, this.profile.fetchConcurrency * 2)
    const maxBytes = Math.max(1024 * 1024, Math.floor(this.profile.cacheBytes / 8))
    while (this.retained.size > maxTiles || this.retainedBytes > maxBytes) {
      const oldest = this.retained.keys().next().value as string
      this.retained.delete(oldest)
      this.retainedBytes -= this.tileBytes(oldest)
      this.loader.dropTile(oldest)
      this.droppedFetchedTiles++
    }
  }

  /** 保持中のタイルを統合待ちへ戻す（再取得しない）。戻せたら true */
  private reuseRetained(key: string, priority: number, dist: number): boolean {
    const tile = this.retained.get(key)
    if (!tile) return false
    this.retained.delete(key)
    this.retainedBytes -= this.tileBytes(key)
    tile.priority = Math.min(tile.priority, priority)
    tile.dist = Math.min(tile.dist, dist)
    this.fetched.push(tile)
    this.retainedReusedTiles++
    return true
  }

  /**
   * 先読みしたい範囲と、破棄から守る範囲・経路エッジを更新する。
   * 取得待ち行列は優先度とプレイヤーからの距離で並べ直す。
   */
  updateDesired(
    desired: StreamArea[],
    protectedAreas: StreamArea[],
    protectedEdgeIds: ReadonlySet<number>,
    playerX: number,
    playerZ: number,
  ): void {
    if (this.disposed) return
    this.desired = desired
    this.protectedAreas = protectedAreas
    this.protectedEdgeIds = new Set(protectedEdgeIds)
    const want = new Map<string, QueuedTile>()
    // 取得済み／保持中のタイルは再取得せず、優先度だけ更新する
    const already = new Map<string, QueuedTile>()
    const fetchedKeys = new Set(this.fetched.map((f) => f.key))
    const now = Date.now()
    this.wanted.clear()
    this.prepareAreas = this.prepareAreas.filter((a) => a.until > now)
    for (const area of [...desired, ...this.prepareAreas]) {
      const priority = area.priority ?? 10
      for (const key of networkTilesInRadius(area.x, area.z, area.radius, this.manifest.tileSize)) {
        if (!this.loader.hasTile(key) || this.resident.has(key)) continue
        this.wanted.add(key)
        if (this.fetching.has(key)) continue
        const failedAt = this.failed.get(key)
        if (failedAt && now - failedAt < 15000 && priority > 0) continue
        const target = fetchedKeys.has(key) || this.retained.has(key) ? already : want
        const prev = target.get(key)
        // 既により高い優先度で入っている分は距離計算も省く
        // （desired は同心の入れ子半径＋経路沿いエリアで重なりが多い）
        if (prev && priority > prev.priority) continue
        const c = tileCenter(key, this.manifest.tileSize)
        const dist = Math.hypot(c.x - playerX, c.z - playerZ)
        if (!prev || priority < prev.priority || dist < prev.dist) {
          target.set(key, { key, priority, dist })
        }
      }
    }
    // 保持中タイルが再び必要になったら統合待ちへ戻す（同一タイル再取得の回避）
    let reused = false
    for (const q of already.values()) {
      if (this.reuseRetained(q.key, q.priority, q.dist)) reused = true
      const f = this.fetched.find((t) => t.key === q.key)
      if (f) {
        f.priority = Math.min(f.priority, q.priority)
        f.dist = Math.min(f.dist, q.dist)
      }
    }
    if (reused) this.fetched.sort((a, b) => a.priority - b.priority || a.dist - b.dist)
    // 統合開始後はネットワークを途中で切れない。未着手で不要になった分は
    // 即捨てず有界保持へ回し、向き直して戻ったときの再取得を避ける。
    this.fetched = this.fetched.filter(f => {
      if (this.wanted.has(f.key)) return true
      this.retain(f)
      return false
    })
    // 欲しい範囲から外れた取得待ちは捨てる（ジャンプ先変更・向き直しで無駄読みしない）
    this.fetchQueue = [...want.values()].sort((a, b) => a.priority - b.priority || a.dist - b.dist)
    this.queued = new Set(this.fetchQueue.map((q) => q.key))
    this.pumpFetch()
    this.updateLagging(playerX, playerZ)
  }

  private pumpFetch(): void {
    while (!this.disposed && this.fetching.size < this.profile.fetchConcurrency && this.fetchQueue.length) {
      const next = this.fetchQueue.shift()!
      this.queued.delete(next.key)
      if (this.resident.has(next.key)) continue
      // 保持中／取得済みを再取得しない（キュー再構築との競合対策）
      if (this.retained.has(next.key) || this.fetched.some((f) => f.key === next.key)) continue
      this.fetching.add(next.key)
      this.fetchStartedTiles++
      void this.loader
        .fetchTileData(next.key)
        .then((data) => {
          this.fetching.delete(next.key)
          if (this.disposed) {
            this.loader.dropTile(next.key)
            this.pumpFetch()
            return
          }
          if (!this.wanted.has(next.key)) {
            // 取得自体は共有ローダーの inflight を他利用者と共有しうるため
            // 中断しない。到着分は有界保持へ回し、戻ったとき再取得しない。
            this.staleFetchTiles++
            if (data) this.retain({ key: next.key, data, priority: next.priority, dist: next.dist })
            this.pumpFetch()
            return
          }
          if (!data) {
            this.failedTiles++
            this.failed.set(next.key, Date.now())
            this.resolveWaiters()
            this.pumpFetch()
            return
          }
          this.failed.delete(next.key)
          this.fetched.push({ key: next.key, data, priority: next.priority, dist: next.dist })
          this.fetched.sort((a, b) => a.priority - b.priority || a.dist - b.dist)
          this.pumpFetch()
        })
        .catch(() => {
          this.fetching.delete(next.key)
          if (this.disposed || !this.wanted.has(next.key)) {
            this.pumpFetch()
            return
          }
          this.failedTiles++
          this.failed.set(next.key, Date.now())
          this.resolveWaiters()
          this.pumpFetch()
        })
    }
  }

  private updateLagging(playerX: number, playerZ: number): void {
    // プレイヤーから1.6km以内の未常駐タイルが残っていれば「先読み中」。
    // 遠方の先読み待ちだけでは表示も簡略化もしない
    let lag = false
    const check = (key: string) => {
      const c = tileCenter(key, this.manifest.tileSize)
      if (Math.hypot(c.x - playerX, c.z - playerZ) < 1600) lag = true
    }
    for (const q of this.fetchQueue) check(q.key)
    for (const key of this.fetching) check(key)
    for (const f of this.fetched) check(f.key)
    if (this.integrating) check(this.integrating.key)
    this.lagging = lag
  }

  /**
   * 取得済みタイルの統合を予算（ms）まで進める。1タイルの統合は
   * addEdgesSteps の yield で刻み、交差点・描画等のフックはタイル完了時に
   * 1回だけ呼ぶ。最低1ステップは進めるので止まらない。
   * フックは予算の外で走る重い処理（Game 側で段階分割する）ため、
   * 1回の step で完了させるタイル数にも上限を付ける。ジャンプ直後に
   * 先読み分が一斉に完了して同じフレームへ積み上がるのを防ぐ
   */
  step(budgetMs = this.profile.integrationBudgetMs, maxHooks = 1): void {
    if (this.disposed) return
    const started = performance.now()
    let progressed = false
    let hooks = 0
    while (!progressed || performance.now() - started < budgetMs) {
      if (!this.integrating) {
        let next = this.fetched.shift()
        // 統合済み／常駐済みの重複エントリは無効な再統合になるため捨てる
        while (next && (this.integratedKeys.has(next.key) || this.resident.has(next.key))) {
          this.loader.dropTile(next.key)
          this.droppedFetchedTiles++
          next = this.fetched.shift()
        }
        if (!next) break
        this.registerTile(next.key, next.data)
        this.integrating = {
          key: next.key,
          gen: this.net.addEdgesSteps(next.data),
          startedAt: performance.now(),
        }
        this.loader.dropTile(next.key)
      }
      const cur = this.integrating
      const r = cur.gen.next()
      progressed = true
      if (r.done) {
        this.integrating = null
        this.integratedKeys.add(cur.key)
        this.integratedTiles++
        hooks++
        this.lastIntegrateMs = performance.now() - cur.startedAt
        const c = tileCenter(cur.key, this.manifest.tileSize)
        try {
          this.hooks.onIntegrated(r.value, cur.key, c.x, c.z)
        } catch (e) {
          console.warn('[道路タイル] 統合後の更新に失敗しました（走行は続けます）', e)
        }
        this.resolveWaiters()
      }
      if (hooks >= maxHooks) break
      if (performance.now() - started >= budgetMs) break
    }
    const elapsed = performance.now() - started
    if (elapsed > this.maxStepMs) this.maxStepMs = elapsed
  }

  /**
   * 指定範囲のタイルが常駐するまで待つ（ジャンプ先・遠方目的地の準備）。
   * 取得・統合自体は Game の毎フレーム step() が進める。失敗したタイルが
   * あっても、粗グラフで目的地エッジが引ける場合は呼び出し側で判定する。
   */
  prepareArea(x: number, z: number, radius: number, priority = 0): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    const keys = new Set(
      networkTilesInRadius(x, z, radius, this.manifest.tileSize).filter((k) => this.loader.hasTile(k)),
    )
    const missing = [...keys].filter((k) => !this.integratedKeys.has(k))
    if (!missing.length) return Promise.resolve(true)
    // 同じ目的地への重複呼び出しで prepareAreas を増やさない
    // （updateDesired のタイル列挙が重複分だけ膨らむため）。期限だけ延ばす
    const sameArea = this.prepareAreas.find(
      (a) => a.x === x && a.z === z && a.radius === radius)
    if (sameArea) {
      sameArea.until = Date.now() + 25000
      sameArea.priority = Math.min(sameArea.priority ?? priority, priority)
    } else {
      this.prepareAreas.push({ x, z, radius, priority, until: Date.now() + 25000 })
    }
    for (const key of missing) {
      this.wanted.add(key)
      this.failed.delete(key)
    }
    // 取得済みで統合待ちの分も、ジャンプ先に近い順へ並べ直す
    for (const f of this.fetched) {
      if (!keys.has(f.key)) continue
      const c = tileCenter(f.key, this.manifest.tileSize)
      f.priority = Math.min(f.priority, priority)
      f.dist = Math.min(f.dist, Math.hypot(c.x - x, c.z - z))
    }
    this.fetched.sort((a, b) => a.priority - b.priority || a.dist - b.dist)
    // 既存の先読みより優先して取得待ちへ入れる（保持中は再取得せず統合待ちへ）
    for (const key of missing) {
      if (this.fetching.has(key) || this.fetched.some((f) => f.key === key)) continue
      const c = tileCenter(key, this.manifest.tileSize)
      const dist = Math.hypot(c.x - x, c.z - z)
      if (this.reuseRetained(key, priority, dist)) continue
      const existing = this.fetchQueue.find((q) => q.key === key)
      if (existing) {
        existing.priority = Math.min(existing.priority, priority)
        existing.dist = Math.min(existing.dist, dist)
      } else {
        this.fetchQueue.push({ key, priority, dist })
        this.queued.add(key)
      }
    }
    this.fetchQueue.sort((a, b) => a.priority - b.priority || a.dist - b.dist)
    this.fetched.sort((a, b) => a.priority - b.priority || a.dist - b.dist)
    this.pumpFetch()
    return new Promise((resolve) => {
      // 取得失敗が続いても画面を止めない。一定時間で諦めて呼び出し側へ返す
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((w) => w.keys === keys)
        if (i >= 0) {
          this.waiters.splice(i, 1)
          resolve([...keys].every((k) => this.integratedKeys.has(k)))
        }
      }, 20000)
      this.waiters.push({ keys, resolve: ok => {
        clearTimeout(timer)
        resolve(ok)
      } })
    })
  }

  private resolveWaiters(): void {
    if (!this.waiters.length) return
    const keep: typeof this.waiters = []
    for (const w of this.waiters) {
      const done = [...w.keys].every((k) => this.integratedKeys.has(k) || this.failed.has(k))
      if (done) w.resolve([...w.keys].every((k) => this.integratedKeys.has(k)))
      else keep.push(w)
    }
    this.waiters = keep
  }

  /**
   * 保持半径の外・キャッシュ上限超過分の詳細タイルを破棄する。
   * 保護範囲（プレイヤー・目的地・ジャンプ先）と保護エッジ（経路等）は残す。
   * 粗グラフは決して破棄しない。
   */
  evict(playerX: number, playerZ: number): void {
    if (this.disposed) return
    const keepRadius = this.profile.keepRadius
    this.prepareAreas = this.prepareAreas.filter((a) => a.until > Date.now())
    const areas = [...this.protectedAreas, ...this.prepareAreas].length
      ? [...this.protectedAreas, ...this.prepareAreas]
      : [{ x: playerX, z: playerZ, radius: keepRadius }]
    const candidates: { key: string; dist: number; bytes: number }[] = []
    for (const key of this.resident) {
      const c = tileCenter(key, this.manifest.tileSize)
      let dist = Infinity
      for (const a of areas) {
        const d = Math.hypot(c.x - a.x, c.z - a.z) - a.radius
        if (d < dist) dist = d
      }
      candidates.push({ key, dist, bytes: this.tileBytes(key) })
    }
    candidates.sort((a, b) => b.dist - a.dist)
    let bytes = this.cacheBytes()
    const dropKeys: string[] = []
    let eligible = 0
    for (const cand of candidates) {
      const outsideKeep = cand.dist > keepRadius
      const overCache = bytes > this.profile.cacheBytes && cand.dist > this.profile.prefetchRadius
      if (!outsideKeep && !overCache) continue
      // 統合中のタイルは退避しない。統合ジェネレータがエッジを追加中のため、
      // ここで消すと完了後に常駐登録の無いエッジだけが残り、次回退避でも
      // 消せない（リーク＋索引・描画との不整合）。完了後の evict で捨てる
      if (this.integrating?.key === cand.key) continue
      // 保護エッジを含むタイルは残す（経路の詳細が消えて案内が粗くならないように）
      const ids = this.tileEdges.get(cand.key) ?? []
      if (ids.some((id) => this.protectedEdgeIds.has(id))) continue
      eligible++
      // 1回の破棄で固まらないよう上限を付ける（次回に続きを捨てる。
      // ジャンプ直後は旧地域分が一斉に対象になるため小さく刻む）。
      // 上限で回した分は evictPendingTiles として計測する（残件から隠さない）
      if (dropKeys.length >= 2) continue
      dropKeys.push(cand.key)
      bytes -= cand.bytes
    }
    this.evictPendingTiles = eligible - dropKeys.length
    if (!dropKeys.length) return
    const dropIds = new Set<number>()
    for (const key of dropKeys) {
      this.resident.delete(key)
      this.residentBytes -= this.tileBytes(key)
      this.integratedKeys.delete(key)
      this.evictedTiles++
      for (const id of this.tileEdges.get(key) ?? []) {
        const n = (this.edgeTileCount.get(id) ?? 1) - 1
        if (n > 0) this.edgeTileCount.set(id, n)
        else {
          this.edgeTileCount.delete(id)
          if (!this.coarseEdgeIds.has(id) && !this.protectedEdgeIds.has(id)) dropIds.add(id)
        }
      }
      this.tileEdges.delete(key)
      this.loader.dropTile(key)
    }
    if (!dropIds.size) return
    const removed = [...dropIds]
      .map((id) => this.net.edgeById(id))
      .filter((e): e is Edge => !!e)
    try {
      this.hooks.onEvict(dropIds, removed, playerX, playerZ, keepRadius)
    } catch (e) {
      console.warn('[道路タイル] 破棄前の更新に失敗しました（走行は続けます）', e)
    }
    this.net.evictEdges(dropIds)
  }

  stats(): RegionStreamStats {
    return {
      residentTiles: this.resident.size,
      pendingFetch: this.fetchQueue.length + this.fetching.size,
      pendingIntegrate: this.fetched.length + (this.integrating ? 1 : 0),
      residentEdges: this.net.edges.length,
      cacheBytes: this.cacheBytes(),
      integratedTiles: this.integratedTiles,
      evictedTiles: this.evictedTiles,
      failedTiles: this.failedTiles,
      lastIntegrateMs: this.lastIntegrateMs,
      maxStepMs: this.maxStepMs,
      lagging: this.lagging,
      queuedFetch: this.fetchQueue.length,
      fetching: this.fetching.size,
      fetchedWaiting: this.fetched.length,
      integratingTiles: this.integrating ? 1 : 0,
      retainedTiles: this.retained.size,
      retainedBytes: this.retainedBytes,
      evictPendingTiles: this.evictPendingTiles,
      fetchStartedTiles: this.fetchStartedTiles,
      staleFetchTiles: this.staleFetchTiles,
      droppedFetchedTiles: this.droppedFetchedTiles,
      retainedReusedTiles: this.retainedReusedTiles,
    }
  }

  dispose(): void {
    this.disposed = true
    this.fetchQueue = []
    for (const f of this.fetched) this.loader.dropTile(f.key)
    this.fetched = []
    for (const key of this.retained.keys()) this.loader.dropTile(key)
    this.retained.clear()
    this.retainedBytes = 0
    this.prepareAreas = []
    this.integrating = null
    for (const w of this.waiters) w.resolve(false)
    this.waiters = []
  }
}
