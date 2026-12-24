/**
 * 案内標識の初期計画に必要なCPU時間を、実データの初期常駐範囲で測る（R4 Opus7）。
 *
 * 最終処理の残作業 guideSigns は「総CPU時間 ÷ 1フレームの予算」だけ残り続けるため、
 * 総量と1区間の最長時間が分かれば、fpsごとの収束時間を見積もれる。
 *
 * 使い方: node --experimental-transform-types tools/bench-r4-opus7-guide-plan.ts [x z]
 */
import { readFileSync } from 'node:fs'
import { NetworkTileLoader, RoadNetwork, decodeNetwork, junctionsOf, type NetworkTilesManifest } from '../packages/shared/src/index.ts'
import { BoundaryIndex } from '../apps/client/src/game/world/boundaries.ts'
import { GuideSigns } from '../apps/client/src/game/world/GuideSigns.ts'
import { RoadLayout } from '../apps/client/src/game/world/RoadLayout.ts'

const ctx = new Proxy({}, {
  get: (_t, k) => (k === 'measureText' ? (s: string) => ({ width: s.length * 10 }) : () => {}),
  set: () => true,
})
;(globalThis as { document?: unknown }).document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) }

const DATA = new URL('../apps/client/public/data/', import.meta.url)
const bin = async (f: string) => {
  const b = readFileSync(new URL(`road/tiles/${f}`, DATA))
  return decodeNetwork(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
}
const x = Number(process.argv[2] ?? -132)
const z = Number(process.argv[3] ?? -359)
const manifest = JSON.parse(readFileSync(new URL('road/tiles/manifest.json', DATA), 'utf8')) as NetworkTilesManifest
const loader = new NetworkTileLoader(manifest, (_k, f) => bin(f), () => bin(manifest.coarse.file))
await loader.loadCoarse()
await loader.ensureAreas([{ x, z, radius: 3500 }])
const net = new RoadNetwork(loader.data())
junctionsOf(net) // 実ゲームでは路面の生成で計算済み。標識の時間に混ぜない
const layout = new RoadLayout(net)
const json = (f: string) => JSON.parse(readFileSync(new URL(f, DATA), 'utf8'))
const signs = new GuideSigns(net, layout, json('extras/exits.json').exits, new BoundaryIndex(json('extras/boundaries.json')), {
  autoStart: false, focus: { x, z },
})
const queue = (signs as unknown as { queue: { queuedLabels(): string[] } }).queue
const byJob: Record<string, { ms: number; steps: number; max: number }> = {}
while (signs.pendingWork > 0) {
  const label = queue.queuedLabels()[0]
  if (!label) break
  const r = signs.pump(0)
  const o = (byJob[label] ??= { ms: 0, steps: 0, max: 0 })
  o.ms += r.elapsedMs
  o.steps++
  o.max = Math.max(o.max, r.elapsedMs)
}
for (const [k, o] of Object.entries(byJob)) console.log(`${k.padEnd(16)} ${o.ms.toFixed(0).padStart(6)}ms  ${String(o.steps).padStart(6)}区間  最長 ${o.max.toFixed(1)}ms`)
const total = Object.values(byJob).reduce((s, o) => s + o.ms, 0)
console.log(`エッジ ${net.edges.length}本 / 標識 ${signs.count}件 / 合計 ${total.toFixed(0)}ms`)
for (const [fps, budget] of [[60, 4], [30, 4], [10, 8], [1, 12]]) {
  console.log(`  ${fps}fps・${budget}ms/フレーム: 約${(total / budget / fps).toFixed(1)}秒`)
}
