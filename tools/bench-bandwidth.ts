/**
 * 同時接続1000人でのサーバー送信量の計測（自宅サーバーの共用1Gbps回線対策）。
 * 使い方: node tools/bench-bandwidth.ts
 *
 * 配置3ケース（分散・拠点集中・イベント集中）× MOB台数2条件（既定・現実的密度）で、
 * 旧方式（交通20バイト5Hz・近傍32バイト・遠方16バイト・渋滞全区間）と
 * 新方式（圧縮形式＋配信間隔の適応＋渋滞差分）の1人あたり・全体の送信量を比べる。
 * MOB スナップショットと渋滞区間は実データ（network.bin）と実シミュレーションで測る。
 * 目標は1000人で800Mbps程度（1人あたり100KB/秒）以内。
 */
import { readFileSync, statSync } from 'node:fs'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RoadNetwork,
  TrafficSim,
  CongestionTracker,
  decodeNetwork,
  encodeSimsNearMulti,
  encodeCongestionDelta,
  MOB_ENTITY_CAP,
  MOB_COUNT_DEFAULT,
  type RemotePlayer,
} from '../packages/shared/src/index.ts'
import {
  PlayerDistributor,
  dedupeFocus,
  mobIntervalTicks,
  nearIntervalTicks,
  PLAYER_FAR_EVERY,
} from '../apps/server/src/distribution.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
const net = new RoadNetwork(decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))

const N = 1000
let seed = 123456789
const rand = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}
const sorted = [...net.simEdges].sort((a, c) => a.cx - c.cx)
const roadPoint = (i: number, total: number) => {
  const e = sorted[Math.floor(((i + 0.5) / total) * sorted.length)]
  return { x: e.cx, z: e.cz }
}

const cases: { name: string; pos: (i: number) => { x: number; z: number } }[] = [
  { name: '分散', pos: (i) => roadPoint(i, N) },
  {
    name: '拠点集中（10拠点）',
    pos: (i) => {
      const hub = roadPoint(i % 10, 10)
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 500
      return { x: hub.x + Math.cos(a) * r, z: hub.z + Math.sin(a) * r }
    },
  },
  {
    name: 'イベント集中（半径300m）',
    pos: () => {
      const c = roadPoint(5, 10)
      const a = rand() * Math.PI * 2
      const r = Math.sqrt(rand()) * 300
      return { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r }
    },
  },
]

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)}KB`
const mbpsTotal = (bytesPerSecPerClient: number) => ((bytesPerSecPerClient * N * 8) / 1e6).toFixed(0)

for (const counts of [
  {
    label: `既定台数（首都高${MOB_COUNT_DEFAULT.express.toLocaleString()}・一般道${MOB_COUNT_DEFAULT.ground.toLocaleString()}・自転車${MOB_COUNT_DEFAULT.bicycle.toLocaleString()}）`,
    counts: [MOB_COUNT_DEFAULT.express, MOB_COUNT_DEFAULT.ground, MOB_COUNT_DEFAULT.bicycle],
  },
  { label: '現実的密度（首都高25,000・一般道300,000・自転車7,500）', counts: [25000, 300000, 7500] },
]) {
  console.log(`\n#### MOB ${counts.label}`)
  for (const c of cases) {
    seed = 123456789
    const positions = Array.from({ length: N }, (_, i) => c.pos(i))
    const players: RemotePlayer[] = positions.map((p, i) => ({
      id: i + 1, name: `プレイヤー${i + 1}`, userId: `user${i + 1}`, model: 'sedan', color: '#3366cc',
      plate: { region: '品川', classNo: '300', kana: 'あ', number: '12-34', kind: 'private' } as RemotePlayer['plate'],
      x: p.x, y: 10, z: p.z, h: rand() * Math.PI * 2, v: rand() * 20, lights: true,
    } as RemotePlayer))

    const sim = new TrafficSim(net, { count: counts.counts[0], entityCap: MOB_ENTITY_CAP.express })
    const ground = new TrafficSim(net, { count: counts.counts[1], mode: 'ground', idBase: 1_000_000, entityCap: MOB_ENTITY_CAP.ground })
    const bicycle = new TrafficSim(net, { count: counts.counts[2], mode: 'bicycle', idBase: 2_000_000, entityCap: MOB_ENTITY_CAP.bicycle })
    const sims = [sim, ground, bicycle]
    const focus: { x: number; z: number }[] = []
    dedupeFocus(positions, focus, new Set())
    const congestion = new CongestionTracker(net)
    let congestionPrev: Map<number, number> | null = null
    let deltaBytesTotal = 0
    let deltaCount = 0
    let segments = 0
    // 30秒ぶん進めて、渋滞差分の平均と定常状態のスナップショットを測る
    for (let tick = 0; tick < 300; tick++) {
      for (const s of sims) s.setFocus(focus)
      sim.step(0.1)
      ground.step(0.1)
      bicycle.step(0.1)
      congestion.sample([sim, ground], 2, tick % 20, 20)
      if (tick % 20 === 0 && tick >= 100) {
        const segs = congestion.segments()
        segments = segs.length
        const delta = encodeCongestionDelta(segs, congestionPrev)
        congestionPrev = delta.state
        if (deltaCount > 0) deltaBytesTotal += delta.buf.byteLength
        deltaCount++
      }
    }
    const congestionFullBytes = 4 + segments * 6
    const congestionDeltaAvg = deltaCount > 1 ? deltaBytesTotal / (deltaCount - 1) : 0

    // MOB スナップショット（全員最高画質の半径1500/800m＋格子余裕177m）
    const centersLegacy = positions.map((p) => ({ x: p.x, z: p.z, radius: 1677, groundRadius: 977 }))
    const centersCompact = positions.map((p) => ({ x: p.x, z: p.z, radius: 1677, groundRadius: 977, compact: true }))
    let t0 = performance.now()
    const legacyBufs = encodeSimsNearMulti(net, sims, centersLegacy, 1677, 977)
    const legacyEncodeMs = performance.now() - t0
    t0 = performance.now()
    const compactBufs = encodeSimsNearMulti(net, sims, centersCompact, 1677, 977)
    const compactEncodeMs = performance.now() - t0
    const avg = (bufs: ArrayBuffer[]) => bufs.reduce((a, x) => a + x.byteLength, 0) / bufs.length
    const mobLegacyAvg = avg(legacyBufs)
    const mobCompactAvg = avg(compactBufs)
    const mobCarsAvg = (mobLegacyAvg - 12) / 20

    // プレイヤー近傍・遠方
    const dist = new PlayerDistributor()
    dist.begin(players)
    let nearLegacyPerSec = 0
    let nearCompactPerSec = 0
    let nearCountAvg = 0
    for (const p of players) {
      const nl = dist.near(p.x, p.z, null, false)
      const nc = dist.near(p.x, p.z, null, true)
      const hz = 10 / nearIntervalTicks(nl.count)
      nearLegacyPerSec += nl.buf.byteLength * hz
      nearCompactPerSec += nc.buf.byteLength * hz
      nearCountAvg += nl.count
    }
    nearLegacyPerSec /= N
    nearCompactPerSec /= N
    nearCountAvg /= N
    const farLegacyPerSec = dist.far(false).byteLength / (PLAYER_FAR_EVERY / 10)
    const farCompactPerSec = dist.far(true).byteLength / (PLAYER_FAR_EVERY / 10)

    // 旧: MOB 5Hz固定・渋滞全区間2秒ごと。新: MOB間隔適応・渋滞差分2秒ごと
    const mobLegacyPerSec = mobLegacyAvg * 5
    const mobCompactPerSec = compactBufs.reduce(
      (a, x) => a + x.byteLength * (10 / mobIntervalTicks(N, x.byteLength)), 0) / N
    const oldTotal = mobLegacyPerSec + nearLegacyPerSec + farLegacyPerSec + congestionFullBytes / 2
    const newTotal = mobCompactPerSec + nearCompactPerSec + farCompactPerSec + congestionDeltaAvg / 2
    console.log(`\n== ${c.name}（${N}人・基準点${focus.length}点）==`)
    console.log(`  MOB半径内 平均${mobCarsAvg.toFixed(0)}台・近傍プレイヤー平均${nearCountAvg.toFixed(0)}人・渋滞区間${segments.toLocaleString()}`)
    console.log(`  MOB: 旧 ${kb(mobLegacyPerSec)}/s → 新 ${kb(mobCompactPerSec)}/s（符号化 ${legacyEncodeMs.toFixed(0)}→${compactEncodeMs.toFixed(0)}ms/全員分）`)
    console.log(`  プレイヤー近傍: 旧 ${kb(nearLegacyPerSec)}/s → 新 ${kb(nearCompactPerSec)}/s / 遠方: 旧 ${kb(farLegacyPerSec)}/s → 新 ${kb(farCompactPerSec)}/s`)
    console.log(`  渋滞: 旧 全区間 ${kb(congestionFullBytes / 2)}/s → 新 差分平均 ${kb(congestionDeltaAvg / 2)}/s`)
    console.log(`  合計: 旧 1人 ${kb(oldTotal)}/s・全体 ${mbpsTotal(oldTotal)}Mbps → 新 1人 ${kb(newTotal)}/s・全体 ${mbpsTotal(newTotal)}Mbps`)
  }
}

// 静的配信（初回ダウンロード）の圧縮比較
console.log('\n#### 静的ファイルの圧縮（gzip→Brotli）')
for (const rel of ['data/road/network.bin', 'data/shops/shops.json', 'data/extras/address.json']) {
  const path = join(root, 'apps/client/public', rel)
  try {
    const raw = readFileSync(path)
    const gz = gzipSync(raw, { level: 6 }).length
    const br = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }).length
    console.log(`  ${rel}: ${(statSync(path).size / 1e6).toFixed(1)}MB → gzip ${(gz / 1e6).toFixed(2)}MB / Brotli ${(br / 1e6).toFixed(2)}MB`)
  } catch {
    console.log(`  ${rel}: なし`)
  }
}
