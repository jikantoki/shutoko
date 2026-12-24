/** MOB の動きの検証に使う合成の道路（計測・回帰テスト・目視確認のページで共用） */
import { RoadNetwork, TrafficSim, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'

export interface Scene {
  edges: () => EdgeData[]
  sims: (net: RoadNetwork) => TrafficSim[]
  x: number
  z: number
}
export type SceneName = string

let nextId = 0
interface RoadOpt { lanes?: number; limit?: number; oneway?: boolean; link?: boolean; kind?: EdgeData['kind']; y?: (x: number, z: number) => number; tunnel?: boolean }
export function road(from: number, to: number, pts: [number, number][], o: RoadOpt = {}): EdgeData {
  const lanes = o.lanes ?? 2
  return {
    id: nextId++, from, to, pts: pts.flatMap(([x, z]) => [x, o.y ? o.y(x, z) : 0, z]), lanes, width: lanes * 3.25 + 1, limit: o.limit ?? 40,
    kind: o.kind ?? 'secondary', link: o.link ?? false, oneway: o.oneway ?? false, bridge: false, tunnel: o.tunnel ?? false, next: [],
  }
}
export function makeNet(s: Pick<Scene, 'edges'>): RoadNetwork {
  nextId = 0
  const edges = s.edges()
  // 首都高のつながりは道路データ側に入っているものなので、ここで作る（一般道は RoadNetwork が作る）
  for (const e of edges) if (e.kind === 'motorway') e.next = edges.filter((n) => n.from === e.to).map((n) => n.id)
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}
const ground = (count: number) => (net: RoadNetwork): TrafficSim[] => [new TrafficSim(net, { count, mode: 'ground', idBase: 1_000_000, seed: 11 })]
const highway = (count: number) => (net: RoadNetwork): TrafficSim[] => [new TrafficSim(net, { count, seed: 5 })]

/** 碁盤の目（n×n、間隔 step m）。角度 skew で斜めに交わらせる */
function grid(n: number, step: number, lanes: number, limit: number, skew = 0): EdgeData[] {
  const p = (i: number, j: number): [number, number] => [(i - (n - 1) / 2) * step + (j - (n - 1) / 2) * step * skew, (j - (n - 1) / 2) * step]
  const id = (i: number, j: number): number => i * n + j
  const out: EdgeData[] = []
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i + 1 < n) out.push(road(id(i, j), id(i + 1, j), [p(i, j), p(i + 1, j)], { lanes, limit }))
    if (j + 1 < n) out.push(road(id(i, j), id(i, j + 1), [p(i, j), p(i, j + 1)], { lanes, limit }))
  }
  return out
}
/** 半径 r の周回路（首都高。lanes 車線の一方通行） */
function ring(r: number, parts: number, lanes: number, limit: number): EdgeData[] {
  const at = (k: number): [number, number] => [Math.cos((k / 48) * 2 * Math.PI) * r, Math.sin((k / 48) * 2 * Math.PI) * r]
  const out: EdgeData[] = []
  for (let i = 0; i < parts; i++) {
    const a = (i * 48) / parts, b = ((i + 1) * 48) / parts
    const pts: [number, number][] = []
    for (let k = a; k <= b; k++) pts.push(at(k))
    out.push(road(i, (i + 1) % parts, pts, { lanes, limit, oneway: true, kind: 'motorway' }))
  }
  return out
}

export const scenes: Record<string, Scene> = {
  '直角交差点・片側1車線（30〜40km/h）': { edges: () => grid(4, 90, 2, 40), sims: ground(45), x: 0, z: 0 },
  '直角交差点・片側3車線': { edges: () => grid(4, 140, 6, 50), sims: ground(110), x: 0, z: 0 },
  '鋭角・鈍角の交差点': { edges: () => grid(4, 100, 2, 40, 0.8), sims: ground(50), x: 0, z: 0 },
  '短い交差点の連続（18m間隔）': { edges: () => grid(7, 18, 2, 30), sims: ground(22), x: 0, z: 0 },
  '首都高の車線変更（80km/h・3車線）': { edges: () => ring(900, 12, 3, 80), sims: highway(170), x: 900, z: 0 },
  'カーブ中の車線変更（半径120m・2車線）': { edges: () => ring(120, 4, 2, 60), sims: highway(26), x: 0, z: 0 },
  '渋滞中の車線変更': { edges: () => ring(150, 4, 3, 60), sims: highway(190), x: 0, z: 0 },
  '合流と分岐（首都高）': {
    edges: () => [
      road(0, 1, [[-600, 0], [-300, 0]], { lanes: 2, limit: 80, oneway: true, kind: 'motorway' }),
      road(1, 2, [[-300, 0], [0, 0]], { lanes: 3, limit: 80, oneway: true, kind: 'motorway' }),
      road(2, 3, [[0, 0], [300, 0]], { lanes: 2, limit: 80, oneway: true, kind: 'motorway' }),
      road(3, 0, [[300, 0], [420, 60], [420, 260], [300, 320], [-600, 320], [-720, 260], [-720, 60], [-600, 0]], { lanes: 2, limit: 80, oneway: true, kind: 'motorway' }),
      road(1, 4, [[-300, 0], [-200, -14], [-120, -60], [-90, -140]], { lanes: 1, limit: 40, oneway: true, link: true, kind: 'motorway' }),
      road(4, 5, [[-90, -140], [-60, -170], [20, -170], [60, -140]], { lanes: 1, limit: 40, oneway: true, link: true, kind: 'motorway' }),
      road(5, 3, [[60, -140], [100, -70], [180, -16], [300, 0]], { lanes: 1, limit: 40, oneway: true, link: true, kind: 'motorway' }),
    ],
    sims: highway(80), x: 0, z: 0,
  },
}
