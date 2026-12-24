/**
 * サーバーの道路網イメージ（packages/shared/src/simnet）の同等性の検証。
 *
 * 従来の作り方（RoadNetwork simOnly → TrafficSim → compactForSimulation）と、
 * 直接構築（buildSimImage）・ファイル形式を往復した復元（packSimImage → openSimImage）で、
 * 道路網・信号・規制・停止線・密度・出現の全部の値と、同じシードで回した
 * シミュレーション・配信・渋滞集計が完全に一致することを確認する。
 *
 * network.ts / junctions.ts / density.ts / traffic.ts の規則を変えて、直接構築の側（特に
 * 停止線だけを計算する simnet/stopLines.ts）を直し忘れると、ここで落ちる。
 *
 * 使い方:
 *   node tools/test-r3-sim-image.ts                       合成データ（数秒）
 *   node --max-old-space-size=6144 tools/test-r3-sim-image.ts --real [network.bin]
 *                                                         実データ（一都三県では従来経路が数分・約6GB）
 */
import { crc32 } from 'node:zlib'
import { readFileSync } from 'node:fs'
import {
  CongestionTracker, NETWORK_KINDS, RoadNetwork, SignalPriority, TrafficSim, createSample, decodeNetwork, decodeTraffic, edgeGeom, encodeNetwork,
  encodeSimsNearMulti, encodeViewerMob, stopLinesOf, trafficPools, trafficSliceTable, type Edge, type TrafficMode,
} from '../packages/shared/src/index.ts'
import { EventCandidates, buildSimImage, networkFromSimImage, openSimImage, packSimImage, type SimImage } from '../packages/shared/src/simnet/index.ts'
import { syntheticNetwork } from './r3-synthetic-network.ts'

let checks = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  checks++
}
function same(name: string, a: ArrayLike<number>, b: ArrayLike<number>): void {
  assert(a.length === b.length, `${name}: 件数が違う（${a.length} / ${b.length}）`)
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !(Number.isNaN(a[i]) && Number.isNaN(b[i]))) throw new Error(`NG: ${name}[${i}] が違う（従来 ${a[i]} / 新 ${b[i]}）`)
  }
  checks++
}

function reopen(image: SimImage): SimImage {
  const parts = [...packSimImage(image, { test: '1' }, crc32)]
  const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    buf.set(p, o)
    o += p.length
  }
  return openSimImage(buf.buffer, crc32).image
}

/** Edge の全項目を比べる */
function compareEdge(a: Edge, b: Edge, net: RoadNetwork, netB: RoadNetwork): void {
  const keys = ['id', 'from', 'to', 'lanes', 'limit', 'kind', 'link', 'oneway', 'bridge', 'tunnel', 'sim', 'innerSignal', 'stopSign', 'length',
    'reverseOf', 'reverseId', 'signal', 'signalOffset', 'signalGreen', 'signalStart', 'signalGroup', 'simLanes', 'pointCount'] as const
  for (const k of keys) if (a[k] !== b[k]) throw new Error(`NG: エッジ${a.id} の ${k} が違う（従来 ${a[k]} / 新 ${b[k]}）`)
  for (const k of ['width', 'cx', 'cz', 'radius'] as const) if (Math.fround(a[k]) !== b[k]) throw new Error(`NG: エッジ${a.id} の ${k} が違う`)
  for (const k of ['xs', 'ys', 'zs', 'cum', 'next', 'prev'] as const) {
    const x = a[k], y = b[k]
    if (x.length !== y.length) throw new Error(`NG: エッジ${a.id} の ${k} の件数が違う`)
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) throw new Error(`NG: エッジ${a.id} の ${k}[${i}] が違う（従来 ${x[i]} / 新 ${y[i]}）`)
  }
  if (JSON.stringify(a.turnBans) !== JSON.stringify(b.turnBans)) throw new Error(`NG: エッジ${a.id} の方向規制が違う`)
  for (const to of a.next) for (const h of [0, 7.5, 12, 23]) if (a.banned(to, h) !== b.banned(to, h)) throw new Error(`NG: エッジ${a.id} の規制判定が違う`)
  const p = createSample(), q = createSample()
  for (const u of [-0.1, 0, 0.31, 0.77, 1, 1.1]) {
    if (a.segmentAt(a.length * u) !== b.segmentAt(a.length * u)) throw new Error(`NG: エッジ${a.id} の segmentAt が違う`)
    net.sample(a, a.length * u, 1.7, p)
    netB.sample(b, a.length * u, 1.7, q)
    if (JSON.stringify(p) !== JSON.stringify(q)) throw new Error(`NG: エッジ${a.id} の sample が違う`)
  }
}

interface Sims { sims: TrafficSim[]; priority: SignalPriority; congestion: CongestionTracker }
function makeSims(net: RoadNetwork, scale: number): Sims {
  const express = new TrafficSim(net, { count: 900 * scale, entityCap: 300 * scale, seed: 7 })
  const ground = new TrafficSim(net, { count: 4000 * scale, mode: 'ground', idBase: 1_000_000, entityCap: 1200 * scale, seed: 7 })
  const bicycle = new TrafficSim(net, { count: 500 * scale, mode: 'bicycle', idBase: 2_000_000, seed: 7 })
  const priority = new SignalPriority(net)
  priority.demandProvider = () => ground.signalQueueDemand()
  ground.signalControl = priority.control
  bicycle.signalControl = priority.control
  return { sims: [express, ground, bicycle], priority, congestion: new CongestionTracker(net) }
}

function verify(label: string, bytes: Uint8Array, ticks: number, scale: number): void {
  const isEventArea = (x: number, z: number) => Math.floor(x / 700) % 3 !== 1 && z > -1e6
  const built = buildSimImage(bytes, { isEventArea })
  const old = new RoadNetwork(decodeNetwork(bytes), { simOnly: true })
  const image = reopen(built)
  for (const name of Object.keys(built.sections)) same(`${label} 往復 ${name}`, built.sections[name], image.sections[name])
  const net = networkFromSimImage(image)
  assert(net.edgeCount === old.edges.length && net.allEdgeCount === old.allEdges.length, `${label}: 本数が一致`)
  assert(net.turnRulesApplied === old.turnRulesApplied, `${label}: 方向規制の件数が一致`)
  assert(JSON.stringify(net.signalStats) === JSON.stringify(old.signalStats), `${label}: 信号の統計が一致`)

  // ---- イベント候補（サーバーの従来の抽出） ----
  const events = new EventCandidates(image)
  let n = 0
  for (const e of old.edges) {
    if (!e.sim || e.kind === 'motorway' || e.kind === 'service' || e.link || e.tunnel || e.length < 60 || e.next.length === 0) continue
    if (!isEventArea(e.cx, e.cz)) continue
    if (events.ids[n] !== e.id || events.nameAt(n) !== (e.name || e.ref || '一般道')) throw new Error(`NG: イベント候補${n} が違う`)
    n++
  }
  assert(n === events.length, `${label}: イベント候補が一致（${n}件）`)

  // ---- 静的な表 ----
  same(`${label} 停止線`, stopLinesOf(old), stopLinesOf(net))
  same(`${label} 分割`, trafficSliceTable(old), trafficSliceTable(net))
  const ga = edgeGeom(old) as unknown as Record<string, Float32Array>, gb = edgeGeom(net) as unknown as Record<string, Float32Array>
  assert(Object.keys(ga).sort().join() === Object.keys(gb).sort().join(), `${label}: エッジの表の項目が一致`)
  for (const k of Object.keys(ga)) same(`${label} エッジの表 ${k}`, ga[k], gb[k])
  for (const mode of ['motorway', 'ground', 'bicycle'] as TrafficMode[]) {
    const a = trafficPools(old, mode), b = trafficPools(net, mode)
    same(`${label} 出現 ${mode}`, a.pool, b.pool)
    same(`${label} 入口 ${mode}`, a.entries, b.entries)
    same(`${label} 重み ${mode}`, a.weights, b.weights)
  }

  // ---- シミュレーション（従来側はサーバーと同じ手順で詰め替える） ----
  const A = makeSims(old, scale), B = makeSims(net, scale)
  for (let i = 0; i < old.allEdges.length; i++) compareEdge(old.allEdges[i], net.allEdgeById(i)!, old, net)
  checks++
  for (const [k, list] of [['simEdges', old.simEdges], ['groundEdges', old.groundEdges]] as const) {
    const ids: number[] = []
    if (k === 'simEdges') net.eachSimEdge((e) => ids.push(e.id))
    else net.eachGroundEdge((e) => ids.push(e.id))
    same(`${label} ${k} の並び`, list.map((e) => e.id), ids)
  }
  old.compactForSimulation()
  for (const h of [...A.sims, A.priority]) h.refreshEdgeRefs()
  const focus = [0, 1, 2].map((i) => {
    const e = old.groundEdges[Math.floor(((i + 0.5) / 3) * old.groundEdges.length)]
    return { x: e.cx, z: e.cz }
  })
  const ghostEdge = old.groundEdges.find((e) => e.simLanes >= 2 && e.length > 60) ?? old.groundEdges[0]
  for (let tick = 0; tick < ticks; tick++) {
    for (const f of focus) f.x += 1.7
    if (tick === Math.floor(ticks / 2)) focus[1].x += 900 // 瞬間移動（密度と実体の出し入れ）
    for (const [m, S] of [[old, A], [net, B]] as const) {
      const [express, ground, bicycle] = S.sims
      for (const s of S.sims) {
        s.setFocus(focus)
        s.setGhosts(tick % 200 < 150 ? [{ edge: ghostEdge.id, lanePos: 0, s: 40, v: 0 }] : [])
      }
      express.step(0.1)
      S.priority.tick(ground.time)
      ground.hour = bicycle.hour = 7 + tick / 600
      ground.step(0.1)
      bicycle.step(0.1)
      S.congestion.sample([express, ground], 2, tick % 20, 20)
      void m
    }
    if (tick % 50 !== 49) continue
    for (let k = 0; k < 3; k++) {
      const a = A.sims[k], b = B.sims[k]
      for (let i = 0; i < a.vehicles.length; i++) {
        const v = a.vehicles[i], w = b.vehicles[i]
        for (const key of ['active', 'edge', 'next', 'lane', 'lanePos', 's', 'v', 'a', 'type', 'indicator', 'braking', 'odo', 'lod'] as const) {
          if (v[key] !== w[key]) throw new Error(`NG: ${label} tick${tick} ${a.mode} 車両${i} の ${key} が違う（従来 ${v[key]} / 新 ${w[key]}）`)
        }
      }
      if (a.activeCount !== b.activeCount || a.densityCount !== b.densityCount) throw new Error(`NG: ${label} tick${tick} ${a.mode} の台数が違う`)
    }
    const centers = focus.map((f, i) => ({ ...f, compact: i !== 0 }))
    const ba = encodeSimsNearMulti(old, A.sims, centers, 1500), bb = encodeSimsNearMulti(net, B.sims, centers, 1500)
    for (let i = 0; i < ba.length; i++) same(`${label} 配信${i}`, new Uint8Array(ba[i]), new Uint8Array(bb[i]))
    same(`${label} 観覧配信`, new Uint8Array(encodeViewerMob(old, A.sims)), new Uint8Array(encodeViewerMob(net, B.sims)))
    same(`${label} 渋滞`, new Uint8Array(A.congestion.encode()), new Uint8Array(B.congestion.encode()))
    same(`${label} 圧縮形式の復元`, decodeTraffic(ba[1], old).next, decodeTraffic(bb[1], net).next)
  }
  const kinds = new Set<string>()
  net.eachEdge((e) => kinds.add(e.kind))
  console.log(`OK: ${label} 道路${net.edgeCount}本・有向${net.allEdgeCount}本・信号${net.signalStats.groups}・規制${net.turnRulesApplied}・種別${kinds.size}/${NETWORK_KINDS.length}・${ticks}tick が完全一致`)
}

const real = process.argv.indexOf('--real')
if (real >= 0) {
  const file = process.argv[real + 1] ?? new URL('../apps/client/public/data/road/network.bin', import.meta.url).pathname
  verify('実データ', readFileSync(file), 100, 4)
} else {
  for (const [size, seed] of [[12, 1], [26, 2], [26, 3], [40, 4]] as const) {
    verify(`合成${size}×${size}#${seed}`, encodeNetwork(syntheticNetwork(size, seed)), size === 40 ? 700 : 300, 1)
  }
}
console.log(`全て合格（${checks}件）`)
