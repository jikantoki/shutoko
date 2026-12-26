/**
 * オフライン（1人用）のときに、ブラウザの中で交通シミュレーションを動かす Web Worker。
 * サーバーと同じ TrafficSim を使い、同じ形式のバイナリを返す。
 *
 * メモリ（L8・2026-12-25）: 従来は network.bin 全域を構築してから
 * compactForSimulation() で常駐を落としていたが、構築ピーク（一都三県で
 * 有向エッジ約342万本）が Android OOM の主因だった。タイルmanifest があれば
 * 粗グラフ（幹線の全域分）＋プレイヤー近傍タイル（半径3,500m）だけを
 * 部分構築し、局所IDへ連番化する（offlineGraph.ts）。これで構築ピークも
 * edgeGeom 等の全域ID容量配列も常駐分だけになる。移動で中心から1,500m
 * 離れたら新しい中心で構築し直し、車両状態（全域ID経由）を移して差し替える。
 * 差し替え中は旧ウィンドウで走り続け、失敗したら15秒後に再試行する
 * （全域構築へは落とさない）。manifest が無い旧データだけ従来の全域構築。
 *
 * MOB台数の意味（決定）: 設定台数は「常駐グラフ（粗グラフ全域＋近傍詳細）上に
 * 存在する総台数」で、近傍密度の指定ではない。首都高は粗グラフに全線入るため
 * 全域台数と同義。一般道・自転車は幹線が粗グラフで全域、生活道路は近傍分だけ
 * なので、遠方の生活道路 MOB は存在しない（配信半径の外で見えない）。
 * 台数を近傍密度へ換算し直すと既存設定の見た目が変わるため、総台数のまま保つ。
 */
import {
  RoadNetwork, TrafficSim, CongestionTracker, SignalPriority, decodeNetwork, encodeSimsNear,
  encodeCongestionDelta, MOB_ENTITY_CAP, OFFLINE_TRAFFIC_MAX, sanitizeMobCount,
  type Ghost, type NetworkData, type NetworkTilesManifest, type SignalUpdate, type VehicleState,
} from '@shutoko/shared'
import {
  OfflineGraph, dataBaseFromNetworkUrl, fetchOfflineManifest, loadOfflineGraph,
} from './offlineGraph.ts'

type InMsg =
  | { type: 'init'; networkUrl: string; count: number }
  | { type: 'player'; x: number; z: number; ghost: Ghost | null }
  | { type: 'count'; count: number }
  | { type: 'push'; id: number; dv: number; ds: number }
  | { type: 'sigReq'; edge: number; dist: number; eta: number }
  | { type: 'sigRel' }

let sim: TrafficSim | null = null
/** 一般道の MOB（首都高の台数の 0.8 倍） */
let ground: TrafficSim | null = null
/** 自転車 MOB（首都高の台数の 5/3 倍。既定1500台なら2500台。オフライン既定はサーバー既定30,000台の変更に連動させていない。
 * 実体上限8,000台を超えた分はサーバーと同じく遠方を密度で持つ。既定2,500台では全部実体） */
let bicycle: TrafficSim | null = null
let net: RoadNetwork | null = null
/** 部分構築時のID変換アダプタ（全域構築フォールバック時は null＝IDは全域のまま） */
let graph: OfflineGraph | null = null
let congestion: CongestionTracker | null = null
/** 信号優先制御（オフラインでもサーバーと同じ制御を Worker 内で動かす） */
let signalPriority: SignalPriority | null = null
let tick = 0
let px = 0
let pz = 0
let hasPlayer = false
let ghostGlobal: Ghost | null = null
let mobCount = 0
let baseUrl = ''
let manifest: NetworkTilesManifest | null = null
let building = false
let rebuildRetryAt = 0
let centerWaiter: (() => void) | null = null

/** 車両状態を全域IDで書き出す（ウィンドウ差し替え用） */
function exportGlobal(s: TrafficSim | null): VehicleState[] {
  if (!s) return []
  const states = s.exportVehicles()
  if (!graph) return states
  const g = graph
  return states.map((st) => ({ ...st, edge: g.toGlobal(st.edge), next: st.next >= 0 ? g.toGlobal(st.next) : -1 }))
}

/** 全域IDの車両状態を現在のグラフの局所IDへ変換する（常駐外は落とす） */
function importLocal(states: VehicleState[]): VehicleState[] {
  if (!graph) return states
  const g = graph
  const out: VehicleState[] = []
  for (const st of states) {
    const edge = g.toLocal(st.edge)
    if (edge < 0) continue
    out.push({ ...st, edge, next: st.next >= 0 ? g.toLocal(st.next) : -1 })
  }
  return out
}

interface TransferState {
  motorway: VehicleState[]
  ground: VehicleState[]
  bicycle: VehicleState[]
  time: number
}

/**
 * 道路網（部分構築 or 全域）に対してシミュレーション一式を構築して差し替える。
 * transfer があれば車両・時刻を引き継ぐ（近傍と粗グラフ上の車は途切れない）。
 */
function installSims(built: RoadNetwork, nextGraph: OfflineGraph | null, transfer: TransferState | null): void {
  net = built
  graph = nextGraph
  const count = mobCount
  sim = new TrafficSim(net, { count })
  ground = new TrafficSim(net, { count: Math.round(count * 0.8), mode: 'ground', idBase: 1_000_000 })
  bicycle = new TrafficSim(net, { count: Math.round((count * 5) / 3), mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle })
  signalPriority = new SignalPriority(net)
  // 渋滞方向優先（感応制御）の需要は一般道MOBの待ち行列から取る（サーバーと同じ）
  signalPriority.demandProvider = () => ground!.signalQueueDemand()
  ground.signalControl = signalPriority.control
  bicycle.signalControl = signalPriority.control
  congestion = new CongestionTracker(net)
  if (transfer) {
    // 車両状態は全域IDで受け取り、新グラフの局所IDへ変換して復元する。
    // 復元は compact 前でも後でもよいが、車線リスト等の内部状態は
    // restoreVehicles が作り直す。時刻は信号位相の連続性のため引き継ぐ
    const restored =
      sim.restoreVehicles(importLocal(transfer.motorway)) +
      ground.restoreVehicles(importLocal(transfer.ground)) +
      bicycle.restoreVehicles(importLocal(transfer.bicycle))
    for (const s of [sim, ground, bicycle]) {
      s.time = transfer.time
      s.tick = tick
    }
    console.info(`[オフラインWorker] 常駐ウィンドウ差し替え: 車両${restored}台を引き継ぎ`)
  }
  // 構築時キャッシュ（edgeGeom・停止線・渋滞ジオメトリ）が揃った後で CSR へ詰め替える
  const stats = net.compactForSimulation()
  sim.refreshEdgeRefs()
  ground.refreshEdgeRefs()
  bicycle.refreshEdgeRefs()
  signalPriority.refreshEdgeRefs()
  applyPlayer()
  if (graph) {
    console.info(
      `[オフラインWorker] 部分構築: 常駐エッジ${graph.stats.allEdges}本（全域${graph.stats.totalAllEdges}本）` +
        `・タイル${graph.stats.tiles}枚・境界接続${graph.stats.boundaryNextDropped}本切り` +
        `・CSR約${Math.round(stats.csrBytes / 1048576)}MB`,
    )
  } else {
    console.info(
      `[オフラインWorker] 全域構築（タイルmanifestなし）: エッジ${stats.edges}本・CSR約${Math.round(stats.csrBytes / 1048576)}MB`,
    )
  }
}

/** 現在のプレイヤー位置・ゴーストをシミュレーションへ反映する */
function applyPlayer(): void {
  const ghost = graph ? graph.ghostToLocal(ghostGlobal) : ghostGlobal
  for (const s of [sim, ground, bicycle]) {
    s?.setGhosts(ghost ? [ghost] : [])
    // 遠い MOB の更新間引きの基準点はプレイヤーの位置（サーバーと同じ）
    s?.setFocus([{ x: px, z: pz }])
  }
}

/** 従来の全域構築（manifest が無い旧データ用フォールバック） */
async function initLegacy(networkUrl: string): Promise<void> {
  const binRes = await fetch(`${networkUrl}.bin`)
  // 復号結果と bin バッファはこの関数のスコープだけに置き、構築後に解放する
  let data: NetworkData | null = binRes.ok
    ? decodeNetwork(await binRes.arrayBuffer())
    : ((await (await fetch(`${networkUrl}.json`)).json()) as NetworkData)
  const built = new RoadNetwork(data, { simOnly: true })
  data = null
  installSims(built, null, null)
}

/** 中心まわりの部分構築を試みる（失敗時は null） */
async function buildWindow(center: { x: number; z: number }): Promise<OfflineGraph | null> {
  if (!manifest) return null
  return loadOfflineGraph(baseUrl, manifest, center)
}

/** 移動に合わせた常駐ウィンドウの差し替え（旧ウィンドウで走りながら裏で構築） */
async function rebuildWindow(): Promise<void> {
  if (building || !manifest) return
  building = true
  try {
    const center = { x: px, z: pz }
    const next = await buildWindow(center)
    if (!next) {
      rebuildRetryAt = Date.now() + 15_000
      console.warn('[オフラインWorker] 常駐ウィンドウの差し替えに失敗。旧ウィンドウで継続し15秒後に再試行')
      return
    }
    const transfer: TransferState = {
      motorway: exportGlobal(sim),
      ground: exportGlobal(ground),
      bicycle: exportGlobal(bicycle),
      time: ground?.time ?? sim?.time ?? 0,
    }
    installSims(next.net, next, transfer)
  } catch (e) {
    rebuildRetryAt = Date.now() + 15_000
    console.warn('[オフラインWorker] 常駐ウィンドウの差し替えで例外。旧ウィンドウで継続', e)
  } finally {
    building = false
  }
}

async function initSim(networkUrl: string, rawCount: number): Promise<void> {
  mobCount = sanitizeMobCount(rawCount, OFFLINE_TRAFFIC_MAX) ?? 0
  baseUrl = dataBaseFromNetworkUrl(networkUrl)
  manifest = await fetchOfflineManifest(baseUrl)
  if (!manifest) {
    await initLegacy(networkUrl)
    return
  }
  // 初期中心は最初のプレイヤー位置（保存位置・ジャンプ先から始まる場合に
  // 原点まわりを構築してすぐ差し替える無駄を避ける）。来なければ原点で始める
  if (!hasPlayer) {
    await Promise.race([
      new Promise<void>((resolve) => { centerWaiter = resolve }),
      new Promise<void>((resolve) => setTimeout(resolve, 5000)),
    ])
    centerWaiter = null
  }
  // 取得失敗は数回再試行し、それでも駄目なら可用性優先で全域構築へ落とす
  // （manifest がある＝データは存在するはずで、失敗は一時的な通信障害が主。
  // ただし差し替え時の失敗では全域構築へ落とさない＝rebuildWindow 参照）
  for (let attempt = 0; attempt < 3; attempt++) {
    const first = await buildWindow({ x: px, z: pz })
    if (first) {
      installSims(first.net, first, null)
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)))
  }
  console.warn('[オフラインWorker] タイル部分構築に失敗したため全域構築へフォールバック')
  manifest = null
  await initLegacy(networkUrl)
}

function tickSim(): void {
  if (!sim || !ground || !bicycle || !net) return
  // 移動・遠方ジャンプで中心から離れたら裏で差し替える（構築中も旧で走る）
  if (graph && graph.needsRebuild(px, pz) && Date.now() >= rebuildRetryAt) void rebuildWindow()
  sim.step(0.1)
  if (signalPriority) sendSignals(signalPriority.tick(ground.time))
  ground.step(0.1)
  bicycle.step(0.1)
  // 渋滞情報は2秒ごとに集計して送る（サーバーと同じ）
  tick++
  if (congestion && tick % 20 === 0) {
    congestion.sample([sim, ground], 2)
    // 版2の全区間形式（件数u32）。部分構築時は区間のエッジを全域IDへ変換する
    const rawSegs = congestion.segments()
    const segs = graph ? graph.congestionToGlobal(rawSegs) : rawSegs
    const cbuf = encodeCongestionDelta(segs, null).buf
    ;(self as unknown as Worker).postMessage(cbuf, [cbuf])
  }
  // MOB スナップショットはサーバーと同じく 5Hz（クライアントが補間する）
  if (tick % 2 === 0) {
    const buf = encodeSimsNear(net, [sim, ground, bicycle], px, pz, 1500)
    if (graph) graph.snapshotToGlobal(buf)
    ;(self as unknown as Worker).postMessage(buf, [buf])
  }
}

let intervalStarted = false
self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data
  if (msg.type === 'init') {
    await initSim(msg.networkUrl, msg.count)
    if (!intervalStarted) {
      intervalStarted = true
      setInterval(tickSim, 100)
    }
  } else if (msg.type === 'player') {
    px = msg.x
    pz = msg.z
    hasPlayer = true
    ghostGlobal = msg.ghost
    centerWaiter?.()
    applyPlayer()
  } else if (msg.type === 'push') {
    // プレイヤーの車に押された MOB（一般道は番号が 1,000,000 から、自転車は 2,000,000 から）
    ;(msg.id >= 2_000_000 ? bicycle : msg.id >= 1_000_000 ? ground : sim)?.push(msg.id, msg.dv, msg.ds)
  } else if (msg.type === 'sigReq' && net && ground && signalPriority) {
    // 信号優先要求のエッジは全域IDで来る。部分構築時は局所IDへ変換する
    const localEdge = graph ? graph.toLocal(msg.edge) : msg.edge
    const edge = localEdge >= 0 ? net.allEdgeById(localEdge) : undefined
    if (edge && edge.signal >= 0) {
      const n = edge.pointCount - 1
      const euclid = Math.hypot(edge.xs[n] - px, edge.zs[n] - pz)
      if (euclid <= 240 && msg.dist >= euclid - 170 && msg.dist <= euclid + 130) {
        sendSignals(signalPriority.request(0, { edge: localEdge, dist: msg.dist, eta: msg.eta }, ground.time))
      }
    }
  } else if (msg.type === 'sigRel' && ground && signalPriority) {
    sendSignals(signalPriority.release(0, ground.time, 'passed'))
  } else if (msg.type === 'count' && sim) {
    const count = sanitizeMobCount(msg.count, OFFLINE_TRAFFIC_MAX)
    if (count === null) return
    mobCount = count
    sim.setCount(count)
    ground?.setCount(Math.round(count * 0.8))
    bicycle?.setCount(Math.round((count * 5) / 3))
  }
}

function sendSignals(list: SignalUpdate[]): void {
  if (list.length) {
    ;(self as unknown as Worker).postMessage({ type: 'signals', list: graph ? graph.signalsToGlobal(list) : list })
  }
}
