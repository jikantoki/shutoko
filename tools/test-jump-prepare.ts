/**
 * 遠方ジャンプ準備でブラウザが固まる不具合（2026-12-24 本番）の検証。
 *
 * 原因は、準備完了後に prepareAndJump が jumpTo を呼ぶと、jumpTo が
 * 「600m超の遠方ジャンプ」とみなして準備を最初からやり直し、
 * 完了→再準備を延々と繰り返していたこと。await が即座に解決する
 * ため描画・入力へ制御が戻らず、表示のままブラウザごと固まった。
 *
 * 使い方: node tools/test-jump-prepare.ts
 */
import { readFileSync } from 'node:fs'
import {
  RoadNetwork,
  splitNetworkData,
  NetworkTileLoader,
  junctionsOf,
  extendJunctions,
  extendJunctionsSteps,
  networkTilesInRadius,
  type EdgeData,
  type NetworkData,
} from '../packages/shared/src/index.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

// ---- 配線: 準備完了後は prepared=true で移り、再準備に入らない ----
const game = readFileSync(new URL('../apps/client/src/game/Game.ts', import.meta.url), 'utf8')
check(
  'jumpTo は prepared のとき遠方準備へ入らない',
  game.includes('jumpDist > 600 && !prepared'),
)
check(
  'prepareAndJump は prepared=true で jumpTo する',
  game.includes('this.jumpTo(t, free, true)'),
)
check(
  'prepareAndJump は失敗時も保留と表示を片付ける（finally）',
  game.includes('this.pendingJump?.seq === seq'),
)
check(
  '統合後ジョブは小分け実行（stepIntegrationJob）',
  game.includes('private stepIntegrationJob(') && game.includes('extendJunctionsSteps('),
)

// ---- 合成の密な街で、分割版が同期版と同じ結果になり、1ステップが短い ----
function makeData(n = 60, step = 80): NetworkData {
  const edges: EdgeData[] = []
  let id = 0
  const node = (i: number, j: number) => j * 10000 + i
  const add = (from: number, to: number, pts: number[], kind: EdgeData['kind']) =>
    edges.push({
      id: id++, from, to, pts,
      lanes: kind === 'primary' ? 4 : 2,
      width: kind === 'primary' ? 14 : 7,
      limit: kind === 'primary' ? 50 : 30,
      kind, link: false, oneway: false, bridge: false, tunnel: false, next: [],
    })
  for (let j = 0; j <= n; j++)
    for (let i = 0; i < n; i++)
      add(node(i, j), node(i + 1, j),
        [i * step, 0, j * step, (i + 1) * step, 0, j * step],
        j % 8 === 0 ? 'primary' : 'residential')
  for (let i = 0; i <= n; i++)
    for (let j = 0; j < n; j++)
      add(node(i, j), node(i, j + 1),
        [i * step, 0, j * step, i * step, 0, (j + 1) * step],
        i % 8 === 0 ? 'primary' : 'residential')
  const points: NetworkData['points'] = []
  for (let j = 0; j <= n; j += 4)
    for (let i = 0; i <= n; i += 4)
      points.push({ kind: 'traffic_signals', x: i * step, z: j * step })
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points, turns: [] }
}

const data = makeData()
const split = splitNetworkData(data, 2000)
const loader = new NetworkTileLoader(
  split.manifest,
  async (key) => split.tiles.get(key) ?? null,
  async () => split.coarse,
)
await loader.loadCoarse()
await loader.ensureAround(0, 0, 1500)
const net = new RoadNetwork(loader.data(), {
  partial: true,
  totalEdges: split.manifest.totalEdges,
  totalAllEdges: split.manifest.totalAllEdges,
  focus: { x: 0, z: 0, radius: 2500 },
})
junctionsOf(net)
for (const key of networkTilesInRadius(3600, 3600, 2200, 2000)) {
  const tile = split.tiles.get(key)
  if (tile && !loader.residentKeys().includes(key)) net.addEdges(structuredClone(tile))
}

const sync = extendJunctions(net, 3600, 3600, 2600)
const gen = extendJunctionsSteps(net, 3600, 3600, 2600)
let steps = 0
let maxStepMs = 0
let stepped = null as ReturnType<typeof extendJunctions> | null
for (;;) {
  const started = performance.now()
  const r = gen.next()
  maxStepMs = Math.max(maxStepMs, performance.now() - started)
  steps++
  if (r.done) {
    stepped = r.value
    break
  }
}
check('分割版は複数ステップに分かれる', steps > 10, `${steps}ステップ`)
check(
  '分割版と同期版で交差点数が一致する',
  stepped !== null && stepped.added.length === sync.added.length,
  `同期 ${sync.added.length} / 分割 ${stepped?.added.length}`,
)
check('1ステップが同期一括より十分短い', maxStepMs < 100, `最大 ${maxStepMs.toFixed(1)}ms`)

if (failures) throw new Error(`${failures}件失敗`)
console.log('全件合格')
