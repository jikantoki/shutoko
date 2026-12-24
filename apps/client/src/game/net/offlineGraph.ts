/**
 * オフラインWorker専用の道路グラフアダプタ（L8: 全域構築の解消）。
 *
 * 従来のオフラインWorkerは network.bin 全域を復号して RoadNetwork を全域構築し、
 * compactForSimulation() で常駐だけ落としていた。構築ピーク（一都三県では
 * 有向エッジ約342万本のオブジェクト）が Android OOM の主因だったため、
 * メインスレッドと同じ「粗グラフ（幹線の全域分）＋近傍タイル」で部分構築する。
 *
 * ただし部分構築のまま全域IDで持つと、edgeGeom・停止線・渋滞・密度スライス等の
 * 「全域ID容量ぶんの型付き配列」が常駐し続ける（一都三県で合計200MB級）。
 * そこでこのアダプタは常駐分だけを 0..N-1 の局所IDへ連番化して構築し、
 * Worker の外（メインスレッド）との境界で全域IDへ変換する:
 *
 * - 交通スナップショット: 版2レコードの edge / next を全域IDへ書き換える
 * - 渋滞区間・信号更新: edge / グループIDを全域IDへ変換する
 * - ゴースト・信号優先要求: 全域IDから局所IDへ変換する（常駐外は無効）
 *
 * サーバー側のシミュレーション形式・配信形式は変えない（変換はWorker内だけ）。
 * 移動で近傍タイルがずれたら、新しい中心で部分構築し直して車両状態を移す
 * （simWorker.ts。旧グラフと新グラフが重なるのは差し替えの瞬間だけ）。
 * 粗グラフは常に常駐するので、首都高と幹線の MOB は全域で途切れない。
 * 詳細タイル外の生活道路 MOB は存在しない（配信半径800m・信号要求240mの
 * 外側なので見た目には出ない。全体地図の渋滞は粗グラフ分だけになる）。
 */
import {
  RoadNetwork,
  decodeNetwork,
  mergeNetworkData,
  networkTilesInRadius,
  type CongestionSegment,
  type EdgeData,
  type Ghost,
  type NetworkData,
  type NetworkTilesManifest,
  type SignalUpdate,
} from '@shutoko/shared'

/** 近傍詳細タイルを常駐させる半径（m。メインスレッドの RESIDENT_RADIUS と同じ） */
export const OFFLINE_RESIDENT_RADIUS = 3500
/**
 * 中心からこの距離（m）離れたら常駐ウィンドウを差し替える。
 * 常駐半径3,500m − 配信半径1,500m = 2,000m より手前で差し替え、
 * 差し替え中もプレイヤー周辺の詳細が欠けないようにする。
 */
export const OFFLINE_REBUILD_DIST = 1500
/**
 * 常駐有向エッジ数の安全上限。これを超える部分構築はメモリ安全のため
 * 受け付けない（粗グラフ自体が巨大化した場合の容量制限。呼び出し側は
 * 旧ウィンドウのまま走り続けるか、全域構築へは落とさない）。
 * 一都三県の実測見込みは粗グラフ約13.4万＋近傍詳細約2.5万＝約16万本。
 */
export const OFFLINE_MAX_RESIDENT_EDGES = 600_000

export interface OfflineGraphStats {
  /** 常駐した元のエッジ数（edges） */
  edges: number
  /** 常駐した有向エッジ数（逆向き含む） */
  allEdges: number
  /** 全域の有向エッジ数（manifest） */
  totalAllEdges: number
  /** 境界で落とした next の本数（常駐外を指していた接続） */
  boundaryNextDropped: number
  /** 常駐タイル数 */
  tiles: number
}

/** 連番化の結果（構築前） */
export interface RenumberedNetwork {
  data: NetworkData
  /** 局所ID（有向）→ 全域ID */
  localToGlobal: Int32Array
  /** 全域ID（有向）→ 局所ID */
  globalToLocal: Map<number, number>
  boundaryNextDropped: number
}

/**
 * 部分構築データを局所IDへ連番化する。
 * - 元エッジは入力順に 0..N-1、逆向きは buildGround の割り当て順
 *   （入力順に motorway・一方通行・長さ1m未満を除く）に N.. を振る。
 *   タイルデータに焼き込まれた rev（全域の逆向きID）が無いエッジは
 *   逆向きの全域IDを特定できないため、連番化自体を諦めて null を返す
 *   （呼び出し側は従来の全域構築へフォールバックする）。
 * - next は常駐分だけ残す。常駐外を指す接続は境界として落とす
 *   （部分構築で allEdgeById が undefined を返すのと同じ意味で、
 *   MOB はその先へ進まず出口として消えて出し直される）。
 * - points / turns は座標参照なのでそのまま渡す（信号・方向規制の
 *   割り当ては常駐エッジに対してだけ行われる）。
 */
export function renumberNetworkData(data: NetworkData): RenumberedNetwork | null {
  const edges = data.edges
  const globalToLocal = new Map<number, number>()
  for (let i = 0; i < edges.length; i++) {
    if (globalToLocal.has(edges[i].id)) return null
    globalToLocal.set(edges[i].id, i)
  }
  // 逆向きの局所IDを buildGround と同じ順序で先に割り当てる
  const revLocal = new Map<number, number>()
  let nextLocal = edges.length
  for (const e of edges) {
    if (e.kind === 'motorway' || e.oneway) continue
    let len = 0
    for (let i = 3; i < e.pts.length; i += 3) {
      len += Math.hypot(e.pts[i] - e.pts[i - 3], e.pts[i + 2] - e.pts[i - 1])
    }
    if (Math.max(len, 0.01) < 1) continue
    if (e.rev === undefined) return null
    revLocal.set(e.id, nextLocal++)
    globalToLocal.set(e.rev, revLocal.get(e.id)!)
  }
  const localToGlobal = new Int32Array(nextLocal)
  for (const [global, local] of globalToLocal) localToGlobal[local] = global
  let boundaryNextDropped = 0
  const localEdges: EdgeData[] = edges.map((e, i) => {
    const next: number[] = []
    for (const n of e.next) {
      const local = globalToLocal.get(n)
      if (local === undefined || local >= edges.length) boundaryNextDropped++
      else if (!next.includes(local)) next.push(local)
    }
    const rev = revLocal.get(e.id)
    return { ...e, id: i, next, ...(rev !== undefined ? { rev } : { rev: undefined }) }
  })
  return {
    data: { ...data, edges: localEdges },
    localToGlobal,
    globalToLocal,
    boundaryNextDropped,
  }
}

/**
 * 部分構築した道路網＋全域ID変換。RoadNetwork 本体は局所IDで動き、
 * 外へ出す値だけここで変換する。dispose は参照を捨てるだけ
 * （型付き配列・CSR は GC 対象。Worker は旧グラフへの参照を残さない）。
 */
export class OfflineGraph {
  readonly net: RoadNetwork
  readonly center: { x: number; z: number }
  readonly stats: OfflineGraphStats
  private readonly localToGlobal: Int32Array
  private readonly globalToLocal: Map<number, number>
  /** 局所の信号グループID（= グループ内最小の局所エッジID）→ 全域グループID */
  private readonly groupLocalToGlobal = new Map<number, number>()

  constructor(data: NetworkData, center: { x: number; z: number }, tiles: number, totalAllEdges: number) {
    const renumbered = renumberNetworkData(data)
    if (!renumbered) throw new Error('rev の無いタイルデータは連番化できません')
    this.localToGlobal = renumbered.localToGlobal
    this.globalToLocal = renumbered.globalToLocal
    this.center = center
    this.net = new RoadNetwork(renumbered.data, { simOnly: true })
    if (this.net.allEdges.length !== this.localToGlobal.length) {
      throw new Error(
        `連番化の想定と構築結果がずれました（想定${this.localToGlobal.length}本・実際${this.net.allEdges.length}本）`,
      )
    }
    // 信号グループIDは「グループ内最小のエッジID」。局所IDで構築すると
    // メインスレッド（全域IDの部分構築）と食い違うため、グループごとに
    // 全域IDの最小値へ変換できるよう対応表を作る（構築直後・compact前）
    this.net.eachSignalEdge((e) => {
      if (e.signalGroup < 0) return
      const global = this.localToGlobal[e.id]
      const cur = this.groupLocalToGlobal.get(e.signalGroup)
      if (cur === undefined || global < cur) this.groupLocalToGlobal.set(e.signalGroup, global)
    })
    this.stats = {
      edges: this.net.edges.length,
      allEdges: this.net.allEdges.length,
      totalAllEdges,
      boundaryNextDropped: renumbered.boundaryNextDropped,
      tiles,
    }
  }

  /** 全域ID → 局所ID（常駐外は -1） */
  toLocal(globalEdge: number): number {
    return this.globalToLocal.get(globalEdge) ?? -1
  }

  /** 局所ID → 全域ID（範囲外は -1） */
  toGlobal(localEdge: number): number {
    return localEdge >= 0 && localEdge < this.localToGlobal.length ? this.localToGlobal[localEdge] : -1
  }

  /** プレイヤーのゴーストを局所IDへ（常駐外の道路上なら null＝MOBは避けない） */
  ghostToLocal(ghost: Ghost | null): Ghost | null {
    if (!ghost) return null
    const local = this.toLocal(ghost.edge)
    return local < 0 ? null : { ...ghost, edge: local }
  }

  /**
   * 交通スナップショット（版2・1台20バイト）の edge / next を全域IDへ書き換える。
   * 形式自体はサーバー配信と同じで、メインスレッドの復号は変えない。
   */
  snapshotToGlobal(buf: ArrayBuffer): ArrayBuffer {
    const dv = new DataView(buf)
    if (dv.getUint8(0) !== 1 || dv.getUint8(1) !== 2) return buf
    const n = dv.getUint16(2, true)
    for (let i = 0; i < n; i++) {
      const o = 12 + i * 20
      dv.setUint32(o + 4, this.toGlobal(dv.getUint32(o + 4, true)) >>> 0, true)
      const next = dv.getUint32(o + 8, true)
      if (next !== 0xffffffff) dv.setUint32(o + 8, this.toGlobal(next) >>> 0, true)
    }
    return buf
  }

  /** 渋滞区間の edge を全域IDへ変換する */
  congestionToGlobal(segs: CongestionSegment[]): CongestionSegment[] {
    return segs.map((s) => ({ ...s, edge: this.toGlobal(s.edge) })).filter((s) => s.edge >= 0)
  }

  /** 信号優先制御の更新のグループIDを全域IDへ変換する */
  signalsToGlobal(list: SignalUpdate[]): SignalUpdate[] {
    return list.map((u) => ({ ...u, g: this.groupLocalToGlobal.get(u.g) ?? u.g }))
  }

  /** 中心から離れすぎて常駐ウィンドウの差し替えが要るか */
  needsRebuild(x: number, z: number): boolean {
    return Math.hypot(x - this.center.x, z - this.center.z) > OFFLINE_REBUILD_DIST
  }
}

/** networkUrl（.../road/network）からデータ基点（.../road の親）を得る */
export function dataBaseFromNetworkUrl(networkUrl: string): string {
  return networkUrl.replace(/\/road\/network$/, '')
}

async function fetchBin(url: string): Promise<NetworkData | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return decodeNetwork(await res.arrayBuffer())
  } catch {
    return null
  }
}

/** タイルmanifestを読む（壊れていれば null。検証はメイン側 fetchTilesManifest と同等） */
export async function fetchOfflineManifest(baseUrl: string): Promise<NetworkTilesManifest | null> {
  try {
    const res = await fetch(`${baseUrl}/road/tiles/manifest.json`)
    if (!res.ok) return null
    const manifest = (await res.json()) as NetworkTilesManifest
    if (manifest.version !== 1 || !Array.isArray(manifest.tiles)) return null
    if (!manifest.coarse?.file || !Number.isFinite(manifest.totalEdges)) return null
    if (!Number.isFinite(manifest.tileSize) || manifest.tileSize <= 0 || manifest.tileSize > 100_000) return null
    if (!Number.isFinite(manifest.totalAllEdges) || manifest.totalEdges < 0 || manifest.totalAllEdges < 0) return null
    for (const t of manifest.tiles) {
      if (!t || typeof t.key !== 'string' || !t.key || typeof t.file !== 'string' || !t.file) return null
      if (!Number.isFinite(t.edges) || t.edges < 0) return null
    }
    return manifest
  } catch {
    return null
  }
}

/**
 * 粗グラフ＋中心半径 OFFLINE_RESIDENT_RADIUS のタイルを取得して部分構築する。
 * 取得失敗・容量上限超過・連番化不能なら null（呼び出し側が旧ウィンドウ維持
 * または従来の全域構築フォールバックを決める）。粗グラフの復号データは
 * 常駐させない（points 全域分を含むため）。差し替え時は HTTP キャッシュ
 * （Capacitor では同梱ファイル）から読み直す。
 */
export async function loadOfflineGraph(
  baseUrl: string,
  manifest: NetworkTilesManifest,
  center: { x: number; z: number },
): Promise<OfflineGraph | null> {
  const coarse = await fetchBin(`${baseUrl}/road/tiles/${manifest.coarse.file}`)
  if (!coarse) return null
  const tileFiles = new Map(manifest.tiles.map((t) => [t.key, t.file]))
  const keys = networkTilesInRadius(center.x, center.z, OFFLINE_RESIDENT_RADIUS, manifest.tileSize)
    .filter((k) => tileFiles.has(k))
  const tileData = await Promise.all(keys.map((k) => fetchBin(`${baseUrl}/road/tiles/${tileFiles.get(k)}`)))
  if (tileData.some((d) => !d)) return null
  const merged = mergeNetworkData(manifest, coarse, tileData as NetworkData[])
  // 容量制限: 粗グラフ＋近傍でも上限を超える規模では構築しない
  // （全域構築へ落とすとピークが跳ねるため、旧ウィンドウ維持が安全側）
  if (merged.edges.length > OFFLINE_MAX_RESIDENT_EDGES) return null
  try {
    const graph = new OfflineGraph(merged, center, keys.length, manifest.totalAllEdges)
    return graph.stats.allEdges > OFFLINE_MAX_RESIDENT_EDGES ? null : graph
  } catch {
    return null
  }
}
