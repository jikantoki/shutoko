/**
 * 同時接続が多いときの交通処理（基準点の格子・配信の範囲判定の格子）の検証。
 *
 * - 100か所へまとめて作った配信が、1か所ずつ全車を総当たりした結果とバイト単位で一致する
 * - 基準点を格子で引く経路でも、総当たりと同じ車が毎tick計算される（遠方間引きの区分が一致する）
 * - 人数や並びが変わっただけでは全車を判定し直さず、離れた場所へ人が現れたときは直ちに判定し直す
 * - 地図のはるか外の座標が混ざっても止まらない
 *
 * 使い方: node tools/test-r3-many-players.ts
 */
import { MOB_LOD_MID_M, RoadNetwork, TrafficSim, edgeGeom, encodeSimsNear, encodeSimsNearMulti } from '../packages/shared/src/index.ts'
import { makeRng, syntheticNetwork } from './r3-synthetic-network.ts'

let n = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  n++
  console.log(`OK: ${msg}`)
}

const net = new RoadNetwork(syntheticNetwork(40, 11), { simOnly: true })
const make = (mode: 'motorway' | 'ground') => new TrafficSim(net, { count: mode === 'ground' ? 6000 : 800, mode, idBase: mode === 'ground' ? 1_000_000 : 0 })
const rng = makeRng(5)
const { cx, cz, radius } = edgeGeom(net)
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
net.eachEdge((e) => {
  minX = Math.min(minX, cx[e.id]); maxX = Math.max(maxX, cx[e.id])
  minZ = Math.min(minZ, cz[e.id]); maxZ = Math.max(maxZ, cz[e.id])
})
const spots = Array.from({ length: 100 }, () => ({ x: minX - 500 + rng() * (maxX - minX + 1000), z: minZ - 500 + rng() * (maxZ - minZ + 1000), radius: 200 + rng() * 1200, groundRadius: 100 + rng() * 700, compact: false }))

const sims = [make('motorway'), make('ground')]
let compared = 0, cars = 0, misses = 0
for (let i = 0; i < 60; i++) {
  for (const f of spots) f.x += 3
  for (const s of sims) { s.setFocus(spots); s.step(0.1) }
  // 区分の再判定は5tickに1回ずつなので、跳びで全車を判定し直した直後（最初の tick）だけ厳密に比べる
  if (i === 0)
    for (const s of sims)
      for (const v of s.vehicles) {
        if (!v.active) continue
        const d = Math.min(...spots.map((f) => Math.hypot(cx[v.edge] - f.x, cz[v.edge] - f.z)))
        // 判定後に次のエッジへ移った車は余裕の分だけずれるので、境目の近くは見ない
        if (d < MOB_LOD_MID_M - 300 && (v.lod ?? 1) > 5) misses++
      }
  if (i % 10 !== 0) continue
  const all = encodeSimsNearMulti(net, sims, spots, 0)
  spots.forEach((f, c) => {
    const one = encodeSimsNear(net, sims, f.x, f.z, f.radius, f.groundRadius)
    if (Buffer.compare(Buffer.from(one), Buffer.from(all[c])) !== 0) throw new Error(`NG: tick ${i} 中心 ${c} の配信が違う`)
    compared++
    cars += (one.byteLength - 12) / 20
  })
}
assert(cars > 10_000, `100か所の配信が、1か所ずつの総当たりとバイト単位で一致する（${compared}件・延べ${cars}台）`)
assert(misses === 0, '基準点の近くの車が遠方扱いにならない')

// 外接円が大きい（格子の余裕を超える）エッジも総当たりと同じになる
const big = net.allEdgeById(sims[1].vehicles.find((v) => v.active)!.edge)!.id
const saved = radius[big]
radius[big] = 5000
const wide = new TrafficSim(net, { count: 3000, mode: 'ground' })
wide.setFocus(spots)
wide.step(0.1)
const all = encodeSimsNearMulti(net, [wide], spots, 0)
assert(spots.every((f, c) => Buffer.compare(Buffer.from(encodeSimsNear(net, [wide], f.x, f.z, f.radius, f.groundRadius)), Buffer.from(all[c])) === 0), '外接円の大きいエッジがあっても一致する')
radius[big] = saved

// 全車の判定し直し（forced）は、遠方の車の区分がその tick に変わったかで見る
const far = new TrafficSim(net, { count: 6000, mode: 'ground' })
const runs = (list: { x: number; z: number }[]): boolean => {
  const before = (far as unknown as { focusSnapshot: unknown }).focusSnapshot
  far.setFocus(list)
  far.step(0.1)
  return (far as unknown as { focusSnapshot: unknown }).focusSnapshot !== before
}
const A = { x: 0, z: 0 }, B = { x: 5000, z: 0 }, C = { x: 9000, z: 9000 }
assert(runs([A, B]), '最初は全車を判定する')
assert(!runs([B, A]) && !runs([A, { x: 100, z: 0 }, B]) && !runs([A, B]), '並びの入れ替わり・近くへの参加・その離脱では判定し直さない')
assert(runs([A, B, C]), '離れた場所への参加では直ちに判定し直す')
assert(!runs([A, B]) && runs([A, B, C]), '去った場所へ戻ってきたときも直ちに判定し直す')
assert(!runs([{ x: 250, z: 0 }, B, C]) && runs([{ x: 310, z: 0 }, B, C]), '300mより動いたら判定し直す（従来と同じ余裕）')

const odd = [...spots.slice(0, 20), ...[1e300, -1e300, 1e9, -1e9].map((x) => ({ ...spots[0], x, z: x }))]
const out = encodeSimsNearMulti(net, sims, odd, 0)
for (const s of sims) { s.setFocus(odd); s.step(0.1) }
assert(out.length === 24 && out.slice(20).every((b) => b.byteLength === 12), '地図のはるか外の座標が混ざっても止まらず、その相手には0台になる')
console.log(`全て合格（${n}件）`)
