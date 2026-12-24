/**
 * サーバー基盤（R3）の検証・計測で使う合成の道路網。
 *
 * 道路網の構築で分岐する要素を、乱数シードで決まる形で混ぜる: 格子の街路（種別・車線・一方通行）、
 * 上下線の分かれた幹線（中央分離帯）、短いつなぎ、施設内の道、橋・トンネル、浅い角度の取付道路、
 * 首都高の本線・JCT・車線の増減・一般道へのランプ、信号・一時停止・方向規制（時間帯つき）。
 */
import type { EdgeData, NetworkData, PointData, RoadKind, TurnData } from '../packages/shared/src/index.ts'

export function makeRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** size × size の交差点を持つ街（size=40 で道路 約5,000本・有向エッジ 約8,500本） */
export function syntheticNetwork(size: number, seed = 1): NetworkData {
  const rnd = makeRng(seed)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]
  const edges: EdgeData[] = []
  const points: PointData[] = []
  const turns: TurnData[] = []
  const nodes: [number, number, number][] = []
  const node = (x: number, y: number, z: number): number => nodes.push([x, y, z]) - 1
  const road = (from: number, to: number, kind: RoadKind, opts: Partial<EdgeData> = {}, bend = 0): EdgeData => {
    const [ax, ay, az] = nodes[from], [bx, by, bz] = nodes[to]
    const pts = [ax, ay, az]
    const mids = Math.floor(rnd() * 4)
    for (let i = 1; i <= mids; i++) {
      const u = i / (mids + 1)
      const off = Math.sin(u * Math.PI) * bend + (rnd() - 0.5) * 2
      const l = Math.hypot(bx - ax, bz - az) || 1
      pts.push(ax + (bx - ax) * u - ((bz - az) / l) * off, ay + (by - ay) * u, az + (bz - az) * u + ((bx - ax) / l) * off)
    }
    pts.push(bx, by, bz)
    const lanes = kind === 'trunk' ? pick([2, 4, 6]) : kind === 'primary' ? pick([2, 4]) : kind === 'service' ? 1 : pick([1, 2])
    const e: EdgeData = {
      id: edges.length, from, to, pts, lanes, width: Math.round((lanes * 3.2 + rnd() * 2) * 100) / 100,
      limit: pick([30, 40, 50, 60]), kind, link: false, oneway: false, bridge: false, tunnel: false, next: [], ...opts,
    }
    edges.push(e)
    return e
  }
  const at: number[][] = []
  for (let gz = 0; gz < size; gz++) {
    at.push([])
    for (let gx = 0; gx < size; gx++) at[gz].push(node(gx * 95 + (rnd() - 0.5) * 30, rnd() * 2, gz * 80 + (rnd() - 0.5) * 30))
  }
  const names = ['中央通り', '環状7号線', '国道1号', '晴海通り', '']
  for (let gz = 0; gz < size; gz++) {
    for (let gx = 0; gx < size; gx++) {
      for (const [dx, dz] of [[1, 0], [0, 1]] as const) {
        if (gx + dx >= size || gz + dz >= size || rnd() < 0.06) continue
        const a = at[gz][gx], b = at[gz + dz][gx + dx]
        const line = dx ? gz : gx
        const kind: RoadKind = line % 9 === 4 ? 'trunk' : line % 5 === 2 ? 'primary' : line % 4 === 1 ? 'secondary' : line % 2 ? 'tertiary' : 'residential'
        const r = rnd()
        const label = { name: names[line % names.length] || undefined, ref: rnd() < 0.2 ? `R${line}` : undefined }
        if (kind === 'trunk' && r < 0.75) {
          // 上下線の分かれた幹線。両端に短いつなぎが付き、中央分離帯を渡る区間ができる
          const gap = 9 + rnd() * 8
          const off = (n: number, s: number): number => {
            const [x, y, z] = nodes[n]
            return node(x + (dz ? s * gap : 0), y, z + (dx ? s * gap : 0))
          }
          const a2 = off(a, 1), b2 = off(b, 1)
          road(a, b, kind, { oneway: true, lanes: 3, width: 10, ...label })
          road(b2, a2, kind, { oneway: true, lanes: 3, width: 10, ...label })
          road(a, a2, 'secondary', { lanes: 2, width: 7 })
          if (rnd() < 0.5) road(b, b2, 'secondary', { lanes: 2, width: 7 })
          continue
        }
        const e = road(a, b, kind, {
          ...label, oneway: r < 0.12, bridge: r > 0.95, tunnel: r > 0.92 && r <= 0.95,
          np: rnd() < 0.1 ? 1 : undefined, dest: rnd() < 0.05 ? '都心' : undefined,
        }, (rnd() - 0.5) * 12)
        if (rnd() < 0.12) {
          // 施設内の道（行き止まり）と、浅い角度で分かれる取付道路
          const [x, y, z] = nodes[a]
          road(a, node(x + 25 + rnd() * 20, y, z + 20 + rnd() * 20), 'service')
        }
        if (rnd() < 0.06) {
          const [x, y, z] = nodes[b]
          road(e.from, node(x + (dz ? 7 : 0), y, z + (dx ? 7 : 0)), kind, { link: true, oneway: true, lanes: 1, width: 4 })
        }
      }
    }
  }
  for (let gz = 0; gz < size; gz++) {
    for (let gx = 0; gx < size; gx++) {
      const [x, , z] = nodes[at[gz][gx]]
      const r = rnd()
      if (r < 0.35) points.push({ kind: 'traffic_signals', x: x + (rnd() - 0.5) * 8, z: z + (rnd() - 0.5) * 8 })
      else if (r < 0.5) {
        // 停止線の位置に置かれた信号（ノードから離れている）
        points.push({ kind: 'traffic_signals', x: x - 22, z: z + (rnd() - 0.5) * 3 })
      } else if (r < 0.75) points.push({ kind: 'stop', x: x - 6 + (rnd() - 0.5) * 3, z: z + (rnd() - 0.5) * 3 })
      if (rnd() < 0.25 && gx > 0 && gx < size - 1 && gz < size - 1) {
        const w = nodes[at[gz][gx - 1]], s = nodes[at[gz + 1][gx]], e = nodes[at[gz][gx + 1]]
        const t: [number, number] | undefined = rnd() < 0.5 ? [700, 900] : rnd() < 0.3 ? [2200, 500] : undefined
        turns.push(rnd() < 0.5
          ? { x, z, ax: (x + w[0]) / 2, az: (z + w[2]) / 2, allow: [[(x + e[0]) / 2, (z + e[2]) / 2], [(x + s[0]) / 2, (z + s[2]) / 2]], ...(t ? { t } : {}) }
          : { x, z, ax: (x + w[0]) / 2, az: (z + w[2]) / 2, ban: pick(['R', 'L', 'LS']), ...(t ? { t } : {}) })
      }
    }
  }
  // 首都高: 街の上を斜めに横切る本線。途中で分岐・合流し、車線数が変わり、ランプで一般道へ降りる
  const links: [number, number][] = []
  const span = size * 95
  for (const lane of [0, 1]) {
    let prev = node(-200, 9, 40 + lane * 260), last = -1
    for (let i = 1; i <= Math.ceil(size / 2); i++) {
      const next = node(-200 + (i * (span + 400)) / Math.ceil(size / 2), 9, 40 + lane * 260 + Math.sin(i) * 60 + i * 25)
      const lanes = 2 + (i % 3 === 0 ? 1 : 0)
      const e = road(prev, next, 'motorway', { oneway: true, lanes, width: lanes * 3.5 + 1.5, limit: 60, name: '環状線' }, 8)
      if (last >= 0) links.push([last, e.id])
      if (i % 4 === 2) {
        // 出口ランプ: 近くの街路の交差点へ降りる
        const gx = Math.min(size - 1, Math.max(0, Math.round(nodes[next][0] / 95) + 1)), gz = Math.min(size - 1, Math.max(0, Math.round(nodes[next][2] / 80)))
        const mid = node((nodes[next][0] + nodes[at[gz][gx]][0]) / 2, 5, (nodes[next][2] + nodes[at[gz][gx]][2]) / 2 + 6)
        const r1 = road(next, mid, 'motorway', { oneway: true, link: true, lanes: 1, width: 5, limit: 40 }, 4)
        const r2 = road(mid, at[gz][gx], 'motorway', { oneway: true, link: true, lanes: 1, width: 5, limit: 40 }, 3)
        links.push([e.id, r1.id], [r1.id, r2.id])
      }
      if (i % 5 === 3) {
        const gx = Math.min(size - 1, Math.max(0, Math.round(nodes[next][0] / 95) - 1)), gz = Math.min(size - 1, Math.max(0, Math.round(nodes[next][2] / 80)))
        const r1 = road(at[gz][gx], next, 'motorway', { oneway: true, link: true, lanes: 1, width: 5, limit: 40 }, 5)
        // 入口ランプの先は、次に作る本線
        links.push([r1.id, -1 - next])
      }
      prev = next
      last = e.id
    }
  }
  const startAt = new Map<number, number>()
  for (const e of edges) if (e.kind === 'motorway' && !e.link) startAt.set(e.from, e.id)
  for (const [a, b] of links) {
    const to = b >= 0 ? b : startAt.get(-1 - b)
    if (to !== undefined) edges[a].next.push(to)
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, area: 'synthetic', edges, points, turns }
}
