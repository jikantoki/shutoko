/**
 * 交差点の床（junctions.ts の ring）の形を合成ネットワークで計測する（P6）。
 *
 * 床の輪郭を変える変更の前後で同じ合成ケースを測り、張り出し・自己交差・
 * 口の隙間・高さ段差がどう動いたかを数値で比べるための道具。
 *
 * 指標:
 *   ringArea      床ポリゴンの面積（m²）
 *   overhang      床の中にあって、どの腕の車道回廊にも入らない面積の近似（m²）。
 *                 0.25m 格子で数える。回廊は腕の口から交差点中心側へ車道半幅で
 *                 伸ばした帯で、交差点内部の道路（統合クラスタの内側）は含まないため
 *                 複合交差点では大きめに出る。絶対値より変更前後の差を見る
 *   selfCross     床ポリゴンの自己交差（辺どうしの交わり）の数
 *   mouthGap      腕の口の角から床の輪郭までの最大距離（m）。
 *                 口の角が輪郭の上にあれば 0。弦が口を切り落とすと大きくなる
 *   heightStep    輪郭の隣り合う頂点の高さ差の最大値（m）
 *   corners       歩道の角（corners）の数
 *
 * 使い方: node tools/measure-junction-floor.ts [--json]
 */
import {
  RoadNetwork,
  junctionsOf,
  type EdgeData,
  type Junction,
  type NetworkData,
} from '../packages/shared/src/index.ts'

interface Opts { link?: boolean; oneway?: boolean; width?: number }
/** pts は [x, z] または [x, z, y] */
function makeNet(build: (road: (pts: [number, number, number?][], kind: EdgeData['kind'], lanes: number, opts?: Opts) => number) => void): RoadNetwork {
  const edges: EdgeData[] = []
  const nodeIds = new Map<string, number>()
  const nodeOf = (x: number, z: number) => {
    const k = `${x},${z}`
    let id = nodeIds.get(k)
    if (id === undefined) nodeIds.set(k, (id = nodeIds.size))
    return id
  }
  let id = 0
  const road = (pts: [number, number, number?][], kind: EdgeData['kind'], lanes: number, opts: Opts = {}): number => {
    const e: EdgeData = {
      id: id++,
      from: nodeOf(pts[0][0], pts[0][1]),
      to: nodeOf(pts[pts.length - 1][0], pts[pts.length - 1][1]),
      pts: pts.flatMap(([x, z, y]) => [x, y ?? 0, z]),
      lanes, width: opts.width ?? lanes * 3.5, limit: 40, kind,
      link: opts.link ?? false, oneway: opts.oneway ?? false,
      bridge: false, tunnel: false, next: [],
    }
    edges.push(e)
    return e.id
  }
  build(road)
  return new RoadNetwork({ edges, points: [] } as unknown as NetworkData)
}

type Pt = { x: number; y: number; z: number }
const ringPts = (j: Junction): Pt[] => {
  const pts: Pt[] = []
  for (let i = 0; i + 2 < j.ring.length; i += 3) pts.push({ x: j.ring[i], y: j.ring[i + 1], z: j.ring[i + 2] })
  return pts
}
const polyArea = (pts: Pt[]): number => {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length]
    a += p.x * q.z - q.x * p.z
  }
  return Math.abs(a) / 2
}
const inPoly = (pts: Pt[], x: number, z: number): boolean => {
  let inside = false
  for (let i = 0, k = pts.length - 1; i < pts.length; k = i++) {
    const a = pts[i], b = pts[k]
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside
  }
  return inside
}
const segDist = (px: number, pz: number, a: Pt, b: Pt): number => {
  const vx = b.x - a.x, vz = b.z - a.z
  const l2 = vx * vx + vz * vz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a.x) * vx + (pz - a.z) * vz) / l2)) : 0
  return Math.hypot(px - a.x - vx * t, pz - a.z - vz * t)
}
const segCross = (a: Pt, b: Pt, c: Pt, d: Pt): boolean => {
  const cr = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x)
  const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

/** 腕の口の中心と外向き（エッジの折れ線から近似） */
function armMouth(j: Junction): { cx: number; cz: number; dx: number; dz: number; hw: number; corners: Pt[] }[] {
  return j.arms.map((a) => {
    const e = a.edge
    // 口の位置はエッジ端から mouth。折れ線をたどって近似する
    const s = a.atStart ? a.mouth : e.length - a.mouth
    let i = 0
    while (i < e.pointCount - 2 && e.cum[i + 1] < s) i++
    const segLen = e.cum[i + 1] - e.cum[i] || 1
    const u = Math.max(0, Math.min(1, (s - e.cum[i]) / segLen))
    const x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * u
    const z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * u
    const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * u
    let dx = (e.xs[i + 1] - e.xs[i]) / segLen
    let dz = (e.zs[i + 1] - e.zs[i]) / segLen
    const l = Math.hypot(dx, dz) || 1
    dx /= l; dz /= l
    if (!a.atStart) { dx = -dx; dz = -dz } // 外向きにそろえる
    const corners = [-1, 1].map((side) => ({
      x: x - dz * side * a.hw * (a.atStart ? 1 : -1),
      y,
      z: z + dx * side * a.hw * (a.atStart ? 1 : -1),
    }))
    return { cx: x, cz: z, dx, dz, hw: a.hw, corners }
  })
}

interface Metrics {
  junctions: number
  concave: number
  fallback: number
  cornerFallback: number
  ringArea: number
  overhang: number
  selfCross: number
  mouthGap: number
  heightStep: number
  corners: number
}

function measure(net: RoadNetwork): Metrics {
  const J = junctionsOf(net)
  const m: Metrics = {
    junctions: 0, ringArea: 0, overhang: 0, selfCross: 0, mouthGap: 0, heightStep: 0, corners: 0,
    concave: J.floorStats.concave, fallback: J.floorStats.fallback, cornerFallback: J.floorStats.cornerFallback,
  }
  for (const j of J.junctions) {
    if (j.midblock || j.ring.length < 9) continue
    m.junctions++
    const pts = ringPts(j)
    m.ringArea += polyArea(pts)
    m.corners += j.corners.length / 12
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length]
      m.heightStep = Math.max(m.heightStep, Math.abs(a.y - b.y))
      for (let k = i + 2; k < pts.length; k++) {
        if (i === 0 && k === pts.length - 1) continue
        if (segCross(a, b, pts[k], pts[(k + 1) % pts.length])) m.selfCross++
      }
    }
    const mouths = armMouth(j)
    for (const mo of mouths) {
      for (const c of mo.corners) {
        let d = Infinity
        for (let i = 0; i < pts.length; i++) d = Math.min(d, segDist(c.x, c.z, pts[i], pts[(i + 1) % pts.length]))
        m.mouthGap = Math.max(m.mouthGap, d)
      }
    }
    // 張り出し: 床の中にあって腕の車道回廊に入らない格子点
    const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z)
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs)
    const CELL = 0.25
    let cells = 0
    for (let x = x0 + CELL / 2; x < x1; x += CELL) {
      for (let z = z0 + CELL / 2; z < z1; z += CELL) {
        if (!inPoly(pts, x, z)) continue
        const inCorridor = mouths.some((mo) => {
          // 口から中心側へ伸ばした帯（中心を越えて hw まで許す）
          const rx = x - mo.cx, rz = z - mo.cz
          const along = rx * mo.dx + rz * mo.dz // 外向きがプラス
          const lat = -rx * mo.dz + rz * mo.dx
          return along <= 0.01 && along >= -(Math.hypot(mo.cx - j.x, mo.cz - j.z) + mo.hw) && Math.abs(lat) <= mo.hw
        })
        if (!inCorridor) cells++
      }
    }
    m.overhang += cells * CELL * CELL
  }
  return m
}

const cases: { name: string; net: () => RoadNetwork }[] = [
  {
    name: '十字路',
    net: () => makeNet((road) => {
      road([[-150, 0], [0, 0]], 'trunk', 4)
      road([[0, 0], [150, 0]], 'trunk', 4)
      road([[0, -150], [0, 0]], 'tertiary', 2)
      road([[0, 0], [0, 150]], 'tertiary', 2)
    }),
  },
  {
    name: 'T字路',
    net: () => makeNet((road) => {
      road([[-150, 0], [0, 0]], 'trunk', 4)
      road([[0, 0], [150, 0]], 'trunk', 4)
      road([[0, 0], [0, 150]], 'tertiary', 2)
    }),
  },
  {
    name: '斜交（50°）',
    net: () => makeNet((road) => {
      road([[-150, 0], [0, 0]], 'trunk', 4)
      road([[0, 0], [150, 0]], 'trunk', 4)
      road([[-96, -115], [0, 0]], 'secondary', 2)
      road([[0, 0], [96, 115]], 'secondary', 2)
    }),
  },
  {
    name: '上下線分離',
    net: () => makeNet((road) => {
      road([[-180, -6], [0, -6]], 'trunk', 2, { oneway: true })
      road([[0, -6], [180, -6]], 'trunk', 2, { oneway: true })
      road([[180, 6], [0, 6]], 'trunk', 2, { oneway: true })
      road([[0, 6], [-180, 6]], 'trunk', 2, { oneway: true })
      road([[0, -150], [0, -6]], 'tertiary', 2)
      road([[0, -6], [0, 6]], 'tertiary', 2)
      road([[0, 6], [0, 150]], 'tertiary', 2)
    }),
  },
  {
    name: '短辺（12mのつなぎ）',
    net: () => makeNet((road) => {
      road([[-150, 0], [0, 0]], 'trunk', 4)
      road([[0, 0], [12, 0]], 'trunk', 4)
      road([[12, 0], [162, 0]], 'trunk', 4)
      road([[0, -150], [0, 0]], 'tertiary', 2)
      road([[0, 0], [0, 150]], 'tertiary', 2)
      road([[12, -150], [12, 0]], 'tertiary', 2)
      road([[12, 0], [12, 150]], 'tertiary', 2)
    }),
  },
  {
    name: '複合（L字クラスタ）',
    net: () => makeNet((road) => {
      // 14m 離れた2つの交差点を斜めの短い道路でつなぐ（20m統合で1つになる）
      road([[-150, 0], [0, 0]], 'trunk', 4)
      road([[0, 0], [10, 10]], 'trunk', 4)
      road([[10, 10], [160, 10]], 'trunk', 4)
      road([[0, -150], [0, 0]], 'tertiary', 2)
      road([[0, 0], [0, 150]], 'tertiary', 2)
      road([[10, -140], [10, 10]], 'tertiary', 2)
      road([[10, 10], [10, 160]], 'tertiary', 2)
    }),
  },
  {
    name: '分岐（左折レーン）',
    net: () => makeNet((road) => {
      road([[-180, 0], [0, 0]], 'trunk', 4, { oneway: true })
      road([[0, 0], [180, 0]], 'trunk', 4, { oneway: true })
      road([[0, 0], [170, 46]], 'trunk', 2, { oneway: true, link: true })
    }),
  },
  {
    name: '勾配のあるT字',
    net: () => makeNet((road) => {
      road([[-150, 0, 0], [0, 0, 0]], 'trunk', 4)
      road([[0, 0, 0], [150, 0, 6]], 'trunk', 4)
      road([[0, 0, 0], [0, 150, -4]], 'tertiary', 2)
    }),
  },
]

const results = cases.map((c) => ({ name: c.name, ...measure(c.net()) }))
if ((globalThis as { process?: { argv: string[] } }).process?.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2))
} else {
  const f = (v: number, d = 1) => v.toFixed(d).padStart(8)
  console.log('ケース            交差点   床面積  張り出し 自己交差  口の隙間 高さ段差   角  凹/凸包戻し/弦')
  for (const r of results) {
    console.log(
      `${r.name.padEnd(14, '　')} ${String(r.junctions).padStart(4)} ${f(r.ringArea)} ${f(r.overhang)} ${String(r.selfCross).padStart(6)} ${f(r.mouthGap, 2)} ${f(r.heightStep, 2)} ${String(r.corners).padStart(4)}  ${r.concave}/${r.fallback}/${r.cornerFallback}`,
    )
  }
  const sum = (k: keyof Metrics) => results.reduce((s, r) => s + r[k], 0)
  console.log(
    `${'合計'.padEnd(14, '　')} ${String(sum('junctions')).padStart(4)} ${f(sum('ringArea'))} ${f(sum('overhang'))} ${String(sum('selfCross')).padStart(6)} ${f(Math.max(...results.map((r) => r.mouthGap)), 2)} ${f(Math.max(...results.map((r) => r.heightStep)), 2)} ${String(sum('corners')).padStart(4)}`,
  )
}
