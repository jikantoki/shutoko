/**
 * 圧縮形式（交通版3・プレイヤー近傍/遠方版2・渋滞差分）の往復テスト。
 * 使い方: node tools/test-compact.ts
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RoadNetwork,
  TrafficSim,
  decodeNetwork,
  decodeTraffic,
  encodeSims,
  encodeSimsNearMulti,
  decodePlayersNear,
  decodePlayersFar,
  encodeCongestionDelta,
  CongestionDecoder,
  type PlayerMeta,
  type RemotePlayer,
} from '../packages/shared/src/index.ts'
import { PlayerDistributor, mobIntervalTicks, nearIntervalTicks } from '../apps/server/src/distribution.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const b = readFileSync(join(root, 'apps/client/public/data/road/network.bin'))
const net = new RoadNetwork(decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))

// ---- 交通版3 ----
{
  const sim = new TrafficSim(net, { count: 4500 })
  const ground = new TrafficSim(net, { count: 9500, mode: 'ground', idBase: 1_000_000 })
  const bicycle = new TrafficSim(net, { count: 7500, mode: 'bicycle', idBase: 2_000_000 })
  const sims = [sim, ground, bicycle]
  for (let i = 0; i < 30; i++) for (const s of sims) s.step(0.1)
  const center = net.simEdges[Math.floor(net.simEdges.length / 2)]
  const [legacy] = encodeSimsNearMulti(net, sims, [{ x: center.cx, z: center.cz }], 1677, 977)
  const [compact] = encodeSimsNearMulti(net, sims, [{ x: center.cx, z: center.cz, compact: true }], 1677, 977)
  const a = decodeTraffic(legacy, net)
  const c = decodeTraffic(compact, net)
  check('交通: 台数が同じ', a.count === c.count, `${a.count}台`)
  check('交通: 圧縮形式が小さい', compact.byteLength < legacy.byteLength * 0.7,
    `${legacy.byteLength}→${compact.byteLength}バイト`)
  const byId = new Map<number, number>()
  for (let i = 0; i < a.count; i++) byId.set(a.id[i], i)
  let maxS = 0
  let maxV = 0
  let nextMismatch = 0
  let edgeMismatch = 0
  for (let i = 0; i < c.count; i++) {
    const j = byId.get(c.id[i])
    if (j === undefined) continue
    if (a.edge[j] !== c.edge[i]) edgeMismatch++
    if (a.next[j] !== c.next[i]) nextMismatch++
    maxS = Math.max(maxS, Math.abs(a.s[j] - c.s[i]))
    maxV = Math.max(maxV, Math.abs(a.v[j] - c.v[i]))
  }
  check('交通: エッジが一致', edgeMismatch === 0)
  check('交通: 次のエッジが一致', nextMismatch === 0, `不一致${nextMismatch}`)
  check('交通: 位置誤差10cm以内', maxS <= 0.06, `最大${maxS.toFixed(3)}m`)
  check('交通: 速度誤差0.25m/s以内', maxV <= 0.26, `最大${maxV.toFixed(3)}m/s`)
  // 中心が多い場合（格子引き）でも同じ台数になる
  const centers = Array.from({ length: 64 }, (_, i) => {
    const e = net.simEdges[Math.floor(((i + 0.5) / 64) * net.simEdges.length)]
    return { x: e.cx, z: e.cz, compact: true }
  })
  const many = encodeSimsNearMulti(net, sims, centers, 1677, 977)
  const singles = centers.map((ct) => encodeSimsNearMulti(net, sims, [ct], 1677, 977)[0])
  check('交通: 中心64件の格子引きでも台数が同じ',
    many.every((buf, i) => decodeTraffic(buf, net).count === decodeTraffic(singles[i], net).count))
  // encodeSims の圧縮形式
  const all = decodeTraffic(encodeSims(sims, undefined, true, net), net)
  check('交通: encodeSims 圧縮形式', all.count > 0, `${all.count}台`)
}

// ---- プレイヤー近傍/遠方 版2 ----
{
  const players: RemotePlayer[] = []
  for (let i = 0; i < 200; i++) {
    players.push({
      id: i + 1,
      name: `p${i}`,
      model: 'sedan',
      color: '#3366cc',
      plate: { region: '品川', classNo: '300', kana: 'あ', number: '12-34', kind: 'private' } as RemotePlayer['plate'],
      x: -12345.67 + i * 10.5,
      y: 34.5,
      z: 9876.54 - i * 3.25,
      h: -2.5 + i * 0.01,
      v: -3.5 + i * 0.2,
      lights: i % 2 === 0,
      brake: i % 3 === 0,
      horn: i % 5 === 0,
      indicator: i % 7 === 0 ? -1 : i % 11 === 0 ? 1 : undefined,
      hornFreqs: [400, 500],
      hornType: i % 4 === 0 ? 'flat' : 'spiral',
    } as RemotePlayer)
  }
  const dist = new PlayerDistributor()
  dist.begin(players)
  const meta = new Map<number, PlayerMeta>(players.map((p) => [p.id, { id: p.id, name: p.name, model: p.model, color: p.color }]))
  const nearLegacy = dist.near(players[100].x, players[100].z, null, false)
  const nearCompact = dist.near(players[100].x, players[100].z, null, true)
  const a = decodePlayersNear(nearLegacy.buf, meta)
  const c = decodePlayersNear(nearCompact.buf, meta)
  check('近傍: 人数が同じ', a.list.length === c.list.length, `${a.list.length}人`)
  check('近傍: 圧縮形式が小さい', nearCompact.buf.byteLength < nearLegacy.buf.byteLength * 0.6,
    `${nearLegacy.buf.byteLength}→${nearCompact.buf.byteLength}バイト`)
  let maxPos = 0
  let flagMismatch = 0
  const byId = new Map(a.list.map((p) => [p.id, p]))
  for (const p of c.list) {
    const q = byId.get(p.id)!
    maxPos = Math.max(maxPos, Math.abs(p.x - q.x), Math.abs(p.z - q.z), Math.abs(p.y - q.y))
    if (!!p.lights !== !!q.lights || !!p.brake !== !!q.brake || !!p.horn !== !!q.horn ||
      p.indicator !== q.indicator || p.hornType !== q.hornType) flagMismatch++
  }
  check('近傍: 位置誤差11cm以内', maxPos <= 0.11, `最大${maxPos.toFixed(3)}m`)
  check('近傍: フラグ・ウィンカー・クラクションが一致', flagMismatch === 0, `不一致${flagMismatch}`)

  const farLegacy = decodePlayersFar(dist.far(false))
  const farCompact = decodePlayersFar(dist.far(true))
  check('遠方: 人数が同じ', farLegacy.list.length === farCompact.list.length)
  check('遠方: 圧縮形式が小さい', dist.far(true).byteLength < dist.far(false).byteLength * 0.75,
    `${dist.far(false).byteLength}→${dist.far(true).byteLength}バイト`)
  let farMax = 0
  for (let i = 0; i < farCompact.list.length; i++)
    farMax = Math.max(farMax, Math.abs(farCompact.list[i].x - farLegacy.list[i].x))
  check('遠方: 位置誤差1cm以内', farMax <= 0.011, `最大${farMax.toFixed(3)}m`)
}

// ---- 渋滞差分 ----
{
  const segs1 = [
    { edge: 100, bin: 0, level: 1 as const },
    { edge: 200, bin: 3, level: 2 as const },
    { edge: 300, bin: 1, level: 1 as const },
  ]
  const segs2 = [
    { edge: 100, bin: 0, level: 2 as const },
    { edge: 300, bin: 1, level: 1 as const },
    { edge: 400, bin: 0, level: 1 as const },
  ]
  const dec = new CongestionDecoder()
  const full = encodeCongestionDelta(segs1, null)
  check('渋滞: 全区間の復元', dec.apply(full.buf).length === 3)
  const delta = encodeCongestionDelta(segs2, full.state)
  const restored = dec.apply(delta.buf)
  const key = (s: { edge: number; bin: number; level: number }) => `${s.edge}/${s.bin}/${s.level}`
  check('渋滞: 差分の復元',
    JSON.stringify(restored.map(key).sort()) === JSON.stringify(segs2.map(key).sort()),
    `${restored.length}区間`)
  check('渋滞: 差分が全区間より小さい', delta.buf.byteLength <= full.buf.byteLength)
}

// ---- 間隔の適応 ----
check('間隔: 通常は5Hz', mobIntervalTicks(100, 8000) === 2)
check('間隔: 1000人では2.5Hz', mobIntervalTicks(1000, 8000) === 4)
check('間隔: 大きいスナップショットは上限40KB/秒に収まる',
  48000 * (10 / mobIntervalTicks(1000, 48000)) <= 40000, `${mobIntervalTicks(1000, 48000)}tick`)
check('間隔: 近傍の適応', nearIntervalTicks(10) === 1 && nearIntervalTicks(100) === 2 && nearIntervalTicks(160) === 5)

console.log(failures === 0 ? '\nすべて合格' : `\n${failures}件不合格`)
process.exit(failures === 0 ? 0 : 1)
