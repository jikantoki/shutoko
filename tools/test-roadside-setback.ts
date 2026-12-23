/**
 * setback.bin（道路と建物のすき間）の読み込み検証。
 * - タイル方式の部分構築（常駐分 < 全域分）でも全域分の setback が採用され、
 *   広い歩道・植樹帯プロファイルが効く（以前は常駐分と比較して常に対象外だった）
 * - 全域構築では従来どおり採用される
 * - 本数が合わない・形式が違う・途中で切れたデータは採用されず、警告が出る
 * 使い方: node tools/test-roadside-setback.ts
 */
import { RoadNetwork, type EdgeData, type NetworkData } from '../packages/shared/src/index.ts'
import { loadRoadside, parseSetbackData, sideProfile } from '../apps/client/src/game/world/Roadside.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const edge = (id: number, extra: Partial<EdgeData> = {}): EdgeData => ({
  id, from: id * 2 + 1, to: id * 2 + 2,
  pts: [0, 0, id * 1000, 500, 0, id * 1000],
  lanes: 2, width: 7, limit: 40, kind: 'primary',
  link: false, oneway: false, bridge: false, tunnel: false, next: [],
  ...extra,
})
const data = (edges: EdgeData[]): NetworkData => ({
  version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points: [],
})

/** 全域 total 本分・対象エッジだけ区切り n 個（すき間 gapM m）・他は n=0 の setback.bin */
function setbackBin(total: number, targetId: number, n = 50, gapM = 10): Uint8Array {
  const buf = new Uint8Array(8 + total * 2 + n * 2)
  buf.set([0x53, 0x42, 0x4b, 0x31], 0) // 'SBK1'
  new DataView(buf.buffer).setUint32(4, total, true)
  let o = 8
  for (let i = 0; i < total; i++) {
    if (i === targetId) {
      new DataView(buf.buffer).setUint16(o, n, true)
      buf.fill(Math.round(gapM * 10), o + 2, o + 2 + n * 2)
      o += 2 + n * 2
    } else {
      o += 2
    }
  }
  return buf
}

const warnings: string[] = []
const origWarn = console.warn
console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')) }
const stubFetch = (buf: Uint8Array) => {
  globalThis.fetch = (async () => ({
    ok: true,
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  })) as typeof fetch
}

try {
  // 部分構築: 全域10本のうち常駐は id=5 の幹線1本だけ。setback は全域10本分
  {
    const net = new RoadNetwork(data([edge(5)]), { partial: true, totalEdges: 10, totalAllEdges: 11 })
    check('部分構築の常駐は全域より少ない', net.edges.length === 1 && net.edgeIdCapacity === 10)
    stubFetch(setbackBin(10, 5))
    warnings.length = 0
    await loadRoadside(net, 'setback.bin')
    const p = sideProfile(net, net.edges[0], 1)
    check('部分構築でも全域分setbackが採用される', p !== null && warnings.length === 0,
      warnings.join(' / '))
    check('植樹帯と広い歩道が効く', p !== null && Math.max(...p.plant) > 0 && Math.max(...p.walk) > 2.2,
      p ? `plant=${Math.max(...p.plant)} walk=${Math.max(...p.walk).toFixed(1)}` : 'null')
    const left = sideProfile(net, net.edges[0], -1)
    check('反対側も引ける', left !== null && Math.max(...left.plant) > 0)
  }
  // 部分構築で本数が合わない（古いデータ）: 採用されず警告
  {
    const net = new RoadNetwork(data([edge(5)]), { partial: true, totalEdges: 10, totalAllEdges: 11 })
    stubFetch(setbackBin(9, 5))
    warnings.length = 0
    await loadRoadside(net, 'setback.bin')
    check('本数不一致は採用されず警告が出る',
      sideProfile(net, net.edges[0], 1) === null && warnings.some((w) => w.includes('合いません')),
      warnings.join(' / '))
  }
  // 全域構築: 従来どおり
  {
    const net = new RoadNetwork(data([edge(0), edge(1)]))
    stubFetch(setbackBin(2, 0))
    warnings.length = 0
    await loadRoadside(net, 'setback.bin')
    check('全域構築でも採用される',
      sideProfile(net, net.edges[0], 1) !== null && warnings.length === 0, warnings.join(' / '))
  }
  // 解析単体: 形式違い・切り捨て
  {
    check('形式違いは null', parseSetbackData(new Uint8Array([1, 2, 3, 4, 0, 0, 0, 0]), 0) === null)
    const full = setbackBin(10, 5)
    check('途中で切れたデータは null', parseSetbackData(full.subarray(0, full.length - 10), 10) === null)
    check('本数違いは null', parseSetbackData(full, 11) === null)
    const parsed = parseSetbackData(full, 10)
    check('正常データは区切り数と値が読める',
      parsed !== null && parsed.count[5] === 50 && parsed.bytes[parsed.offset[5]] === 100)
  }
} finally {
  console.warn = origWarn
}

console.log(failures ? `\n${failures}件失敗` : '\n全て合格')
process.exit(failures ? 1 : 0)
