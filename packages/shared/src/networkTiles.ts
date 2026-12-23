/**
 * 道路ネットワークのタイル分割・遅延読み込み。
 *
 * 背景: 一都三県全域では有向エッジオブジェクトの構築ヒープが数GB級になり、
 * 全域分を最初に読み込む方式ではスマホ等に収まらない（docs/development.md）。
 * そこで network.bin を2kmタイル群＋粗い全体グラフに分割し、クライアントは
 * 近傍タイル＋粗グラフだけを常駐させる。
 *
 * - エッジは外接矩形が交わる全タイルに入れる（境界をまたぐ道路が欠けない。
 *   重複はマージ時に全域IDで除去する）
 * - エッジID・ノードID・逆向きエッジID（rev）は全域のまま保つ。サーバー・
 *   オフラインWorkerは従来どおり全域構築で、MOBスナップショットのエッジIDが
 *   部分構築のクライアントでも同じ道路を指す
 * - 粗い全体グラフは motorway / trunk / primary / secondary（＋ランプ）。
 *   長距離の経路探索・全体地図・遠方の道路表示はこれでつながり、生活道路の
 *   詳細は近傍タイルが受け持つ
 * - points（信号・一時停止・JCT名）と turns（方向規制）は位置のタイルにだけ入れる
 */
import type { EdgeData, NetworkData } from './network.ts'

export const NETWORK_TILE_SIZE = 2000
/** 粗い全体グラフに入れる道路種別 */
export const COARSE_KINDS = new Set(['motorway', 'trunk', 'primary', 'secondary'])

export interface NetworkTileInfo {
  /** "tx_tz" */
  key: string
  file: string
  edges: number
  bytes?: number
}

export interface NetworkTilesManifest {
  version: 1
  tileSize: number
  origin: NetworkData['origin']
  area?: string
  terrain?: NetworkData['terrain']
  /** 全域のエッジ数 */
  totalEdges: number
  /** 全域の有向エッジ数（逆向き含む） */
  totalAllEdges: number
  coarse: { file: string; edges: number; bytes?: number }
  tiles: NetworkTileInfo[]
}

export function networkTileKey(tx: number, tz: number): string {
  return `${tx}_${tz}`
}

export function networkTileOf(x: number, z: number, tileSize = NETWORK_TILE_SIZE): [number, number] {
  return [Math.floor(x / tileSize), Math.floor(z / tileSize)]
}

/** 中心 (x,z) から半径 radius の円に交わるタイルキー */
export function networkTilesInRadius(
  x: number,
  z: number,
  radius: number,
  tileSize = NETWORK_TILE_SIZE,
): string[] {
  const keys: string[] = []
  const tx0 = Math.floor((x - radius) / tileSize)
  const tx1 = Math.floor((x + radius) / tileSize)
  const tz0 = Math.floor((z - radius) / tileSize)
  const tz1 = Math.floor((z + radius) / tileSize)
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      // タイル矩形と円の交わり判定
      const cx = Math.max(tx * tileSize, Math.min(x, (tx + 1) * tileSize))
      const cz = Math.max(tz * tileSize, Math.min(z, (tz + 1) * tileSize))
      if (Math.hypot(cx - x, cz - z) <= radius) keys.push(networkTileKey(tx, tz))
    }
  }
  return keys
}

/**
 * 全域構築（RoadNetwork）で逆向きエッジに割り当てられるIDを再現する。
 * buildGround は edges の順に、motorway以外・長さ1m以上・対面通行の
 * エッジへ allEdges の続き番号を振る。長さは折れ線の平面距離で判定する
 * （Edge.length と同じ計算）。
 */
export function reverseEdgeIds(data: NetworkData): Map<number, number> {
  const rev = new Map<number, number>()
  let nextId = data.edges.length
  for (const e of data.edges) {
    if (e.kind === 'motorway' || e.oneway) continue
    let len = 0
    for (let i = 3; i < e.pts.length; i += 3) {
      len += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
    }
    if (Math.max(len, 0.01) < 1) continue
    rev.set(e.id, nextId++)
  }
  return rev
}

export interface SplitNetwork {
  manifest: NetworkTilesManifest
  /** タイルキー → そのタイルのデータ（rev 焼き込み済み） */
  tiles: Map<string, NetworkData>
  /** 粗い全体グラフ */
  coarse: NetworkData
}

/** 全域データをタイル群＋粗グラフに分ける（生成側・検証用） */
export function splitNetworkData(
  data: NetworkData,
  tileSize = NETWORK_TILE_SIZE,
): SplitNetwork {
  const rev = reverseEdgeIds(data)
  const totalAllEdges = data.edges.length + rev.size
  const withRev = (e: EdgeData): EdgeData => {
    const r = rev.get(e.id)
    return r === undefined ? e : { ...e, rev: r }
  }
  const tileEdges = new Map<string, EdgeData[]>()
  const coarseEdges: EdgeData[] = []
  for (const raw of data.edges) {
    const e = withRev(raw)
    if (COARSE_KINDS.has(e.kind) || e.link) coarseEdges.push(e)
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < e.pts.length; i += 3) {
      if (e.pts[i] < minX) minX = e.pts[i]
      if (e.pts[i] > maxX) maxX = e.pts[i]
      if (e.pts[i + 2] < minZ) minZ = e.pts[i + 2]
      if (e.pts[i + 2] > maxZ) maxZ = e.pts[i + 2]
    }
    const tx0 = Math.floor(minX / tileSize), tx1 = Math.floor(maxX / tileSize)
    const tz0 = Math.floor(minZ / tileSize), tz1 = Math.floor(maxZ / tileSize)
    for (let tx = tx0; tx <= tx1; tx++) {
      for (let tz = tz0; tz <= tz1; tz++) {
        const key = networkTileKey(tx, tz)
        const list = tileEdges.get(key)
        if (list) list.push(e)
        else tileEdges.set(key, [e])
      }
    }
  }
  const tilePoints = new Map<string, NetworkData['points']>()
  for (const p of data.points) {
    const [tx, tz] = networkTileOf(p.x, p.z, tileSize)
    const key = networkTileKey(tx, tz)
    const list = tilePoints.get(key)
    if (list) list.push(p)
    else tilePoints.set(key, [p])
    if (!tileEdges.has(key)) tileEdges.set(key, [])
  }
  const tileTurns = new Map<string, NonNullable<NetworkData['turns']>>()
  for (const t of data.turns ?? []) {
    const [tx, tz] = networkTileOf(t.x, t.z, tileSize)
    const key = networkTileKey(tx, tz)
    const list = tileTurns.get(key)
    if (list) list.push(t)
    else tileTurns.set(key, [t])
    if (!tileEdges.has(key)) tileEdges.set(key, [])
  }
  const base = {
    version: 1 as const,
    origin: data.origin,
    ...(data.area ? { area: data.area } : {}),
    ...(data.terrain ? { terrain: data.terrain } : {}),
  }
  const tiles = new Map<string, NetworkData>()
  const infos: NetworkTileInfo[] = []
  for (const key of [...tileEdges.keys()].sort()) {
    const edges = tileEdges.get(key)!
    tiles.set(key, {
      ...base,
      edges,
      points: tilePoints.get(key) ?? [],
      ...(data.turns ? { turns: tileTurns.get(key) ?? [] } : {}),
    })
    infos.push({ key, file: `tile_${key}.bin`, edges: edges.length })
  }
  // 粗グラフの信号・JCT名は全域分を持つ（全体地図・長距離経路の信号判定用。
  // 件数はエッジに比べて小さい）
  const coarse: NetworkData = {
    ...base,
    edges: coarseEdges,
    points: data.points,
    ...(data.turns ? { turns: data.turns } : {}),
  }
  return {
    manifest: {
      version: 1,
      tileSize,
      origin: data.origin,
      ...(data.area ? { area: data.area } : {}),
      ...(data.terrain ? { terrain: data.terrain } : {}),
      totalEdges: data.edges.length,
      totalAllEdges,
      coarse: { file: 'coarse.bin', edges: coarseEdges.length },
      tiles: infos,
    },
    tiles,
    coarse,
  }
}

/**
 * タイル群＋粗グラフを1つの NetworkData にマージする。
 * エッジは全域IDで重複除去し、points / turns は粗グラフ側（全域分）が
 * あればそれを正とし、なければタイル分を集める。
 */
export function mergeNetworkData(
  manifest: NetworkTilesManifest,
  coarse: NetworkData | null,
  tileData: Iterable<NetworkData>,
): NetworkData {
  const byId = new Map<number, EdgeData>()
  const points: NetworkData['points'] = []
  const turns: NonNullable<NetworkData['turns']> = []
  const add = (d: NetworkData, withPoints: boolean) => {
    for (const e of d.edges) if (!byId.has(e.id)) byId.set(e.id, e)
    if (withPoints) {
      // push(...配列) は引数個数ぶんスタックを使う。一都三県の粗グラフは
      // points 226,558件で V8 の引数上限（約12.5万）を超え、読み込み時に
      // Maximum call stack size exceeded で落ちた（2026-12-23）。必ずループで足す
      for (const p of d.points) points.push(p)
      if (d.turns) for (const t of d.turns) turns.push(t)
    }
  }
  if (coarse) add(coarse, true)
  for (const d of tileData) add(d, !coarse)
  const edges = [...byId.values()].sort((a, b) => a.id - b.id)
  return {
    version: 1,
    origin: manifest.origin,
    ...(manifest.area ? { area: manifest.area } : {}),
    ...(manifest.terrain ? { terrain: manifest.terrain } : {}),
    edges,
    points,
    turns,
  }
}

export interface NetworkTileLoaderStats {
  residentTiles: number
  residentEdges: number
  fetchedTiles: number
  evictedTiles: number
}

/**
 * 近傍タイルの遅延読み込みキャッシュ。
 * fetchTile はタイルキーから復号済みデータを返す（取得失敗は null）。
 * ensureAround で半径内のタイルを読み、keepRadius の外は破棄する。
 * マージ結果は data() で得る（RoadNetwork の部分構築に渡す）。
 */
export class NetworkTileLoader {
  private cache = new Map<string, NetworkData>()
  private inflight = new Map<string, Promise<NetworkData | null>>()
  private fetched = 0
  private evicted = 0
  readonly manifest: NetworkTilesManifest
  private coarse: NetworkData | null = null
  private fetchTile: (key: string, file: string) => Promise<NetworkData | null>
  private fetchCoarse: (() => Promise<NetworkData | null>) | null
  private tileFiles: Map<string, string>

  constructor(
    manifest: NetworkTilesManifest,
    fetchTile: (key: string, file: string) => Promise<NetworkData | null>,
    fetchCoarse?: () => Promise<NetworkData | null>,
  ) {
    this.manifest = manifest
    this.fetchTile = fetchTile
    this.fetchCoarse = fetchCoarse ?? null
    this.tileFiles = new Map(manifest.tiles.map((t) => [t.key, t.file]))
  }

  /** 粗い全体グラフを読む（1回だけ） */
  async loadCoarse(): Promise<NetworkData | null> {
    if (!this.coarse && this.fetchCoarse) this.coarse = await this.fetchCoarse()
    return this.coarse
  }

  setCoarse(data: NetworkData | null): void {
    this.coarse = data
  }

  get coarseData(): NetworkData | null {
    return this.coarse
  }

  residentKeys(): string[] {
    return [...this.cache.keys()]
  }

  has(key: string): boolean {
    return this.cache.has(key)
  }

  /** タイル情報（bytes は生成側が入れた場合だけ） */
  tileInfo(key: string): NetworkTileInfo | undefined {
    return this.manifest.tiles.find((t) => t.key === key)
  }

  hasTile(key: string): boolean {
    return this.tileFiles.has(key)
  }

  /** 取得済みタイルの復号データ（無ければ undefined） */
  cachedTile(key: string): NetworkData | undefined {
    return this.cache.get(key)
  }

  /** 1タイルだけ取得する（連続走行の先読み用。同時取得数の制御は呼び出し側） */
  fetchTileData(key: string): Promise<NetworkData | null> {
    return this.loadTile(key)
  }

  /** 復号済みタイルデータを捨てる（統合後は Edge 化済みなので保持不要） */
  dropTile(key: string): void {
    if (this.cache.delete(key)) this.evicted++
  }

  /** 粗グラフの復号データを捨てる（初期構築後。常駐 Edge は別に残る） */
  dropCoarse(): void {
    this.coarse = null
  }

  /**
   * 中心 (x,z) の半径 radius 内のタイルを読み込み、keepRadius（省略時は
   * radius の1.5倍）の外のタイルを破棄する。読み込み済みで中心が
   * 変わらなければ何もしない。戻り値は常駐タイル集合が変わったか。
   */
  async ensureAround(x: number, z: number, radius: number, keepRadius = radius * 1.5): Promise<boolean> {
    return this.ensureAreas([{ x, z, radius }], keepRadius)
  }

  /**
   * 複数の中心まわりをまとめて常駐させる。主中心（プレイヤー周辺）に加え、
   * 地域再読み込み後のナビ・配達の目的地周辺のように、離れた地点の道路も
   * 経路探索の目的地として要る場合に使う（目的地のエッジが常駐外だと
   * 探索が失敗するため）。破棄は全エリアの keepRadius の和集合の外だけ。
   * keepRadius 省略時は各エリアの radius の1.5倍。
   */
  async ensureAreas(
    areas: { x: number; z: number; radius: number }[],
    keepRadius?: number,
  ): Promise<boolean> {
    const want = new Set<string>()
    const keep = new Set<string>()
    for (const a of areas) {
      for (const k of networkTilesInRadius(a.x, a.z, a.radius, this.manifest.tileSize)) {
        if (this.tileFiles.has(k)) want.add(k)
      }
      for (const k of networkTilesInRadius(a.x, a.z, keepRadius ?? a.radius * 1.5, this.manifest.tileSize)) {
        keep.add(k)
      }
    }
    const missing = [...want].filter((k) => !this.cache.has(k))
    await Promise.all(missing.map((k) => this.loadTile(k)))
    let changed = missing.length > 0
    for (const key of [...this.cache.keys()]) {
      if (!keep.has(key)) {
        this.cache.delete(key)
        this.evicted++
        changed = true
      }
    }
    return changed
  }

  private loadTile(key: string): Promise<NetworkData | null> {
    const hit = this.cache.get(key)
    if (hit) return Promise.resolve(hit)
    let p = this.inflight.get(key)
    if (!p) {
      p = this.fetchTile(key, this.tileFiles.get(key) ?? `tile_${key}.bin`)
        .then((d) => {
          this.inflight.delete(key)
          if (d) {
            this.cache.set(key, d)
            this.fetched++
          }
          return d
        })
        .catch(() => {
          this.inflight.delete(key)
          return null
        })
      this.inflight.set(key, p)
    }
    return p
  }

  /** 常駐タイル＋粗グラフをマージしたデータ */
  data(): NetworkData {
    return mergeNetworkData(this.manifest, this.coarse, this.cache.values())
  }

  stats(): NetworkTileLoaderStats {
    const ids = new Set<number>()
    if (this.coarse) for (const e of this.coarse.edges) ids.add(e.id)
    for (const d of this.cache.values()) for (const e of d.edges) ids.add(e.id)
    return {
      residentTiles: this.cache.size,
      residentEdges: ids.size,
      fetchedTiles: this.fetched,
      evictedTiles: this.evicted,
    }
  }
}
