/**
 * オフライン（1人用）のときに、ブラウザの中で交通シミュレーションを動かす Web Worker。
 * サーバーと同じ TrafficSim を使い、同じ形式のバイナリを返す。
 *
 * メモリ: メインスレッドの表示用 RoadNetwork とは別に道路網を持つため、そのままでは
 * 23区全域で Node 実測ヒープ約940MB（allEdges 約83万本の Edge オブジェクト等）を
 * 二重に抱え、Android のレンダラ OOM の主因になる。そこで simOnly で構築し、
 * TrafficSim / SignalPriority / CongestionTracker の構築（構築時キャッシュが
 * 折れ線を全エッジ分なめる）後に compactForSimulation() で型付き配列CSRへ
 * 詰め替えて常駐を落とす。MOB の挙動は通常構築と同一（network.ts 参照）。
 * 復号した NetworkData と network.bin のバッファも初期化関数のスコープに閉じ込め、
 * 初期化が終われば解放されるようにする（setInterval のクロージャに掴ませない）
 */
import { RoadNetwork, TrafficSim, CongestionTracker, SignalPriority, decodeNetwork, encodeSimsNear, OFFLINE_TRAFFIC_MAX, sanitizeMobCount, type Ghost, type NetworkData, type SignalUpdate } from '@shutoko/shared'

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
/** 自転車 MOB（首都高の台数の 5/3 倍。既定1500台なら2500台。サーバー既定5000台の半分に当たる。オフライン既定はサーバー既定の変更に連動させていない） */
let bicycle: TrafficSim | null = null
let net: RoadNetwork | null = null
let px = 0
let pz = 0

let congestion: CongestionTracker | null = null
/** 信号優先制御（オフラインでもサーバーと同じ制御を Worker 内で動かす） */
let signalPriority: SignalPriority | null = null
let tick = 0

async function initSim(networkUrl: string, rawCount: number): Promise<void> {
  const binRes = await fetch(`${networkUrl}.bin`)
  // 復号結果（EdgeData 約46万件）と bin バッファはこの関数のスコープだけに置く。
  // RoadNetwork 構築後は不要で、関数を抜ければ解放される
  let data: NetworkData | null = binRes.ok
    ? decodeNetwork(await binRes.arrayBuffer())
    : ((await (await fetch(`${networkUrl}.json`)).json()) as NetworkData)
  const built = new RoadNetwork(data, { simOnly: true })
  data = null
  net = built
  const count = sanitizeMobCount(rawCount, OFFLINE_TRAFFIC_MAX) ?? 0
  sim = new TrafficSim(net, { count })
  ground = new TrafficSim(net, { count: Math.round(count * 0.8), mode: 'ground', idBase: 1_000_000 })
  bicycle = new TrafficSim(net, { count: Math.round((count * 5) / 3), mode: 'bicycle', idBase: 2_000_000 })
  signalPriority = new SignalPriority(net)
  // 渋滞方向優先（感応制御）の需要は一般道MOBの待ち行列から取る（サーバーと同じ）
  signalPriority.demandProvider = () => ground!.signalQueueDemand()
  ground.signalControl = signalPriority.control
  bicycle.signalControl = signalPriority.control
  congestion = new CongestionTracker(net)
  // 構築時キャッシュ（edgeGeom・停止線・渋滞ジオメトリ）が揃った後で CSR へ詰め替える。
  // TrafficSim の pool / entries と SignalPriority の代表エッジが抱える旧 Edge 参照も
  // 差し替えないと旧 Edge（と折れ線プール）が生き残るため、続けて寄せ直す
  const stats = net.compactForSimulation()
  sim.refreshEdgeRefs()
  ground.refreshEdgeRefs()
  bicycle.refreshEdgeRefs()
  signalPriority.refreshEdgeRefs()
  console.info(
    `[オフラインWorker] 道路網をCSRへ詰め替え: エッジ${stats.edges}本・折れ線${stats.points}点・CSR約${Math.round(stats.csrBytes / 1048576)}MB`,
  )
}

function tickSim(): void {
  if (!sim || !ground || !bicycle || !net) return
  sim.step(0.1)
  if (signalPriority) sendSignals(signalPriority.tick(ground.time))
  ground.step(0.1)
  bicycle.step(0.1)
  // 渋滞情報は2秒ごとに集計して送る（サーバーと同じ）
  tick++
  if (congestion && tick % 20 === 0) {
    congestion.sample([sim, ground], 2)
    // 版2の全区間形式（件数u32）。旧形式は65,535区間で切り捨てられ、
    // エリア拡大で遠方の渋滞から欠けるため使わない
    const cbuf = congestion.encodeFull()
    ;(self as unknown as Worker).postMessage(cbuf, [cbuf])
  }
  // MOB スナップショットはサーバーと同じく 5Hz（クライアントが補間する）
  if (tick % 2 === 0) {
    // 全エッジ（80万本）の可視判定を作らず、車ごとに距離で判定する（結果は同じ）
    const buf = encodeSimsNear(net, [sim, ground, bicycle], px, pz, 1500)
    ;(self as unknown as Worker).postMessage(buf, [buf])
  }
}

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data
  if (msg.type === 'init') {
    await initSim(msg.networkUrl, msg.count)
    setInterval(tickSim, 100)
  } else if (msg.type === 'player') {
    px = msg.x
    pz = msg.z
    sim?.setGhosts(msg.ghost ? [msg.ghost] : [])
    ground?.setGhosts(msg.ghost ? [msg.ghost] : [])
    bicycle?.setGhosts(msg.ghost ? [msg.ghost] : [])
    // 遠い MOB の更新間引きの基準点はプレイヤーの位置（サーバーと同じ）
    sim?.setFocus([{ x: px, z: pz }])
    ground?.setFocus([{ x: px, z: pz }])
    bicycle?.setFocus([{ x: px, z: pz }])
  } else if (msg.type === 'push') {
    // プレイヤーの車に押された MOB（一般道は番号が 1,000,000 から、自転車は 2,000,000 から）
    ;(msg.id >= 2_000_000 ? bicycle : msg.id >= 1_000_000 ? ground : sim)?.push(msg.id, msg.dv, msg.ds)
  } else if (msg.type === 'sigReq' && net && ground && signalPriority) {
    // サーバーと同じく、実際にその交差点へ近づいている場合だけ受け付ける
    const edge = net.allEdgeById(msg.edge)
    if (edge && edge.signal >= 0) {
      const n = edge.pointCount - 1
      const euclid = Math.hypot(edge.xs[n] - px, edge.zs[n] - pz)
      if (euclid <= 240 && msg.dist >= euclid - 170 && msg.dist <= euclid + 130) {
        sendSignals(signalPriority.request(0, { edge: msg.edge, dist: msg.dist, eta: msg.eta }, ground.time))
      }
    }
  } else if (msg.type === 'sigRel' && ground && signalPriority) {
    sendSignals(signalPriority.release(0, ground.time, 'passed'))
  } else if (msg.type === 'count' && sim) {
    const count = sanitizeMobCount(msg.count, OFFLINE_TRAFFIC_MAX)
    if (count === null) return
    sim.setCount(count)
    ground?.setCount(Math.round(count * 0.8))
    bicycle?.setCount(Math.round((count * 5) / 3))
  }
}

function sendSignals(list: SignalUpdate[]): void {
  if (list.length) (self as unknown as Worker).postMessage({ type: 'signals', list })
}
