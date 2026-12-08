/**
 * オフライン（1人用）のときに、ブラウザの中で交通シミュレーションを動かす Web Worker。
 * サーバーと同じ TrafficSim を使い、同じ形式のバイナリを返す。
 */
import { RoadNetwork, TrafficSim, visibleEdges, type Ghost, type NetworkData } from '@shutoko/shared'

type InMsg =
  | { type: 'init'; networkUrl: string; count: number }
  | { type: 'player'; x: number; z: number; ghost: Ghost | null }
  | { type: 'count'; count: number }

let sim: TrafficSim | null = null
let net: RoadNetwork | null = null
let px = 0
let pz = 0
let vis: Uint8Array | null = null

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data
  if (msg.type === 'init') {
    const data = (await (await fetch(msg.networkUrl)).json()) as NetworkData
    net = new RoadNetwork(data)
    sim = new TrafficSim(net, { count: msg.count })
    vis = new Uint8Array(net.edges.length)
    setInterval(() => {
      if (!sim || !net || !vis) return
      sim.step(0.1)
      visibleEdges(net, px, pz, 1500, vis)
      const buf = sim.encode(vis)
      ;(self as unknown as Worker).postMessage(buf, [buf])
    }, 100)
  } else if (msg.type === 'player') {
    px = msg.x
    pz = msg.z
    sim?.setGhosts(msg.ghost ? [msg.ghost] : [])
  } else if (msg.type === 'count' && sim) {
    sim.setCount(msg.count)
  }
}
