/**
 * NearestRoadIndex（型付き配列化）の検証（Android OOM 対策・Issue #1 項目11）。
 * 従来の「点オブジェクトを格子に入れる」方式と同じ点列・同じ最近傍を
 * 返すこと（Float32 の丸めで数mmの差は許容）、首都高（motorway）を
 * 除くこと、3×3升目の外は null になることを、合成ネットワークと
 * 旧方式の再実装との突き合わせで確認する。
 *
 * 使い方: node tools/test-nearest-road.ts
 */
import { NearestRoadIndex, type NearestRoad } from '../apps/client/src/game/world/nearestRoad.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

interface FakeEdge {
  kind: string
  xs: number[]
  zs: number[]
  pointCount: number
  cx: number
  cz: number
  radius: number
}
const edge = (kind: string, pts: [number, number][]): FakeEdge => {
  const xs = pts.map((p) => p[0])
  const zs = pts.map((p) => p[1])
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2
  return {
    kind, xs, zs, pointCount: pts.length, cx, cz,
    radius: Math.max(...pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz))),
  }
}

const edges: FakeEdge[] = [
  edge('residential', [[0, 0], [300, 0], [300, 400]]),
  edge('primary', [[-500, 200], [500, 200]]),
  edge('motorway', [[0, 10], [300, 10]]), // 除外される（ residential の10m横）
  edge('service', [[1000, -1000], [1100, -900], [900, -800]]),
  edge('tertiary', [[-2000, -2000], [-1900, -2000]]),
]
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const net = { edges } as any

/** 旧方式（点オブジェクトの格子）の再実装 */
function legacyQuery(x: number, z: number): NearestRoad | null {
  const cell = 60
  const grid = new Map<string, { x: number; z: number; dx: number; dz: number }[]>()
  for (const e of edges) {
    if (e.kind === 'motorway') continue
    for (let i = 0; i < e.pointCount - 1; i++) {
      const dx = e.xs[i + 1] - e.xs[i]
      const dz = e.zs[i + 1] - e.zs[i]
      const len = Math.hypot(dx, dz) || 1
      const steps = Math.max(1, Math.floor(len / 25))
      for (let s = 0; s <= steps; s++) {
        const px = e.xs[i] + (dx * s) / steps
        const pz = e.zs[i] + (dz * s) / steps
        const key = `${Math.floor(px / cell)}_${Math.floor(pz / cell)}`
        let list = grid.get(key)
        if (!list) grid.set(key, (list = []))
        list.push({ x: px, z: pz, dx: dx / len, dz: dz / len })
      }
    }
  }
  let best: NearestRoad | null = null
  const gx = Math.floor(x / cell)
  const gz = Math.floor(z / cell)
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      for (const p of grid.get(`${gx + i}_${gz + j}`) ?? []) {
        const dist = Math.hypot(p.x - x, p.z - z)
        if (!best || dist < best.dist) best = { ...p, dist }
      }
    }
  }
  return best
}

const index = new NearestRoadIndex(net)
assert(index.size > 0, `点が入っている（${index.size}点）`)

// 格子状に問い合わせて旧方式と突き合わせる
let compared = 0
let nulls = 0
for (let x = -600; x <= 1200; x += 37) {
  for (let z = -1100; z <= 600; z += 41) {
    const got = index.query(x, z)
    const want = legacyQuery(x, z)
    if (want === null) {
      if (got !== null) throw new Error(`NG: (${x},${z}) 旧方式は null なのに ${JSON.stringify(got)}`)
      nulls++
      continue
    }
    if (!got) throw new Error(`NG: (${x},${z}) 旧方式は ${JSON.stringify(want)} なのに null`)
    const close =
      Math.abs(got.x - want.x) < 0.01 &&
      Math.abs(got.z - want.z) < 0.01 &&
      Math.abs(got.dx - want.dx) < 0.001 &&
      Math.abs(got.dz - want.dz) < 0.001 &&
      Math.abs(got.dist - want.dist) < 0.01
    if (!close) {
      throw new Error(`NG: (${x},${z}) got=${JSON.stringify(got)} want=${JSON.stringify(want)}`)
    }
    compared++
  }
}
assert(compared > 300, `旧方式と一致する問い合わせが十分ある（${compared}件、null一致 ${nulls}件）`)

// 首都高は除く: motorway の真上（z=10）でも residential（z=0）が返る
const nearMotorway = index.query(150, 10)
assert(nearMotorway !== null && Math.abs(nearMotorway.z) < 0.01, '首都高の点は索引に入らない')

// 遠く離れた場所は null（3×3升目の外）
assert(index.query(10000, 10000) === null, '道路のない場所は null')

// 空のネットワークでも落ちない
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const empty = new NearestRoadIndex({ edges: [] } as any)
assert(empty.size === 0 && empty.query(0, 0) === null, '空でも size=0・null')

console.log('全て合格')
