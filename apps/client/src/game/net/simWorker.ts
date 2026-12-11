/**
 * オフライン（1人用）のときに、ブラウザの中で交通シミュレーションを動かす Web Worker。
 * サーバーと同じ TrafficSim を使い、同じ形式のバイナリを返す。
 */
import { RoadNetwork, TrafficSim, CongestionTracker, decodeNetwork, encodeSims, visibleEdges, type Ghost, type NetworkData } from '@shutoko/shared'

type InMsg =
  | { type: 'init'; networkUrl: string; count: number }
  | { type: 'player'; x: number; z: number; ghost: Ghost | null }
  | { type: 'count'; count: number }
  | { type: 'push'; id: number; dv: number; ds: number }

let sim: TrafficSim | null = null
/** 一般道の MOB（首都高の台数の 0.8 倍） */
let ground: TrafficSim | null = null
let net: RoadNetwork | null = null
let px = 0
let pz = 0
let vis: Uint8Array | null = null
let congestion: CongestionTracker | null = null
let tick = 0

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data
  if (msg.type === 'init') {
    const binRes = await fetch(`${msg.networkUrl}.bin`)
    const data = binRes.ok
      ? decodeNetwork(await binRes.arrayBuffer())
      : ((await (await fetch(`${msg.networkUrl}.json`)).json()) as NetworkData)
    net = new RoadNetwork(data)
    sim = new TrafficSim(net, { count: msg.count })
    ground = new TrafficSim(net, { count: Math.round(msg.count * 0.8), mode: 'ground', idBase: 1_000_000 })
    vis = new Uint8Array(net.allEdges.length)
    congestion = new CongestionTracker(net)
    setInterval(() => {
      if (!sim || !ground || !net || !vis) return
      sim.step(0.1)
      ground.step(0.1)
      // 渋滞情報は1秒ごとに集計し、2秒ごとに送る（サーバーと同じ）
      tick++
      if (congestion && tick % 10 === 0) congestion.sample([sim, ground], 1)
      if (congestion && tick % 20 === 0) {
        const cbuf = congestion.encode()
        ;(self as unknown as Worker).postMessage(cbuf, [cbuf])
      }
      visibleEdges(net, px, pz, 1500, vis)
      const buf = encodeSims([sim, ground], vis)
      ;(self as unknown as Worker).postMessage(buf, [buf])
    }, 100)
  } else if (msg.type === 'player') {
    px = msg.x
    pz = msg.z
    sim?.setGhosts(msg.ghost ? [msg.ghost] : [])
    ground?.setGhosts(msg.ghost ? [msg.ghost] : [])
  } else if (msg.type === 'push') {
    // プレイヤーの車に押された MOB（一般道は番号が 1,000,000 から）
    ;(msg.id >= 1_000_000 ? ground : sim)?.push(msg.id, msg.dv, msg.ds)
  } else if (msg.type === 'count' && sim) {
    sim.setCount(msg.count)
    ground?.setCount(Math.round(msg.count * 0.8))
  }
}
