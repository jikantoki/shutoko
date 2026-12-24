/**
 * 土地利用の組み立てを、実ブラウザの中だけで前後比較するベンチ（R4 Opus6）。
 * ゲームは起動せず、実データ（landuse.json 約35MB・粗い標高グリッド）で次の3つを測る。
 *   before … 指定コミットの world/LandUse.ts をそのまま実行（メインスレッド）
 *   main   … 新しい計算をメインスレッドで実行（Worker 不可時と同じ経路）
 *   worker … Worker Pool 経由（取得・transfer・受け取りまで含む）
 * 測るもの: 完了までの時間、メインスレッドが続けて塞がった最長時間、JSヒープ、
 * レンダラープロセスの常駐メモリ（Worker のヒープも含む）。
 *
 * 使い方: node tools/bench-r4-opus6-landuse.mjs [--runs 12] [--before 96875de74]
 * 必要なもの: Chrome か Edge、npm --prefix tools/qa ci
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { build } from 'vite'
import { browserRss } from './qa/r3/environment.mjs'
import { buildConfig } from './qa/r3/config.mjs'
import { openBrowser, removeProfile } from './qa/r3/browser.mjs'
import { DATA_DIR, REPO_ROOT, WORK_DIR } from './qa/r3/paths.mjs'
import { startServer } from './qa/r3/server.mjs'

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const runs = Number(arg('runs', 12))
const ref = arg('before', '96875de7445db7be9fe3aacaa3f07d3ae1604fd1')
const GAME = join(REPO_ROOT, 'apps/client/src/game')
const WORLD = join(GAME, 'world')
const src = join(WORK_DIR, 'landuse-bench', 'src')
const dist = join(WORK_DIR, 'landuse-bench', 'dist')
rmSync(dirname(src), { recursive: true, force: true })
mkdirSync(src, { recursive: true })

writeFileSync(join(src, 'index.html'), '<!doctype html><meta charset="utf-8"><title>bench</title><script type="module" src="./main.ts"></script>')
writeFileSync(join(src, 'main.ts'), `
import { LandUse as Before } from ${JSON.stringify(join(WORLD, 'before-LandUse.ts'))}
import { loadLandUseMesh } from ${JSON.stringify(join(GAME, 'workers/landUse.ts'))}
import { snapshotTiledTerrain, terrainSampler, unpackPolygons } from ${JSON.stringify(join(GAME, 'workers/landUseMesh.ts'))}
import { parseHeightmapBin } from ${JSON.stringify(join(WORLD, 'terrainData.ts'))}
const URL_ = '/data/landuse/landuse.json'
const manifest = await (await fetch('/data/terrain/tiles/manifest.json')).json()
const coarse = parseHeightmapBin(await (await fetch('/data/terrain/tiles/coarse.bin')).arrayBuffer()).cm.subarray(0, manifest.coarse.cols * manifest.coarse.rows)
const snapshot = () => snapshotTiledTerrain(manifest, coarse, [])
const sampler = terrainSampler(snapshot())
const modes = {
  before: () => Before.load(URL_, { sample: sampler }),
  main: async () => { const r = await loadLandUseMesh(URL_, { terrain: snapshot, wantPolygons: true, useWorker: false }); return [r, unpackPolygons(r.polygons)] },
  worker: async () => { const r = await loadLandUseMesh(URL_, { terrain: snapshot, wantPolygons: true }); return [r, unpackPolygons(r.polygons)] },
}
window.__run = async (mode) => {
  window.__beforePolygons = null
  await fetch(URL_).then((r) => r.arrayBuffer())
  window.gc?.()
  // 途切れなく回る小さな仕事の間隔を、メインスレッドが塞がった時間とみなす
  const ch = new MessageChannel()
  let last = performance.now(), maxGap = 0, longSum = 0, peak = 0, on = true, ticks = 0
  const tick = () => {
    const t = performance.now(), gap = t - last
    last = t
    maxGap = Math.max(maxGap, gap)
    if (gap > 50) longSum += gap
    if (++ticks % 200 === 0) peak = Math.max(peak, performance.memory.usedJSHeapSize)
    if (on) ch.port2.postMessage(0)
  }
  ch.port1.onmessage = tick
  tick()
  const t0 = performance.now()
  let result = await modes[mode]()
  const total = performance.now() - t0
  await new Promise((r) => setTimeout(r, 30))
  on = false
  peak = Math.max(peak, performance.memory.usedJSHeapSize)
  const ok = !!result
  // ゲームでは形状の配列をGPUへ送った後に手放すので、地図が持ち続ける輪郭だけを残して測る
  // （before の輪郭は下の差し込みで __beforePolygons に残る。ゲームでは landuseData.ts が持つ）
  window.__kept = mode === 'before' ? null : result[1]
  result = null
  await new Promise((r) => setTimeout(r, 50))
  window.gc?.()
  const held = performance.memory.usedJSHeapSize
  window.__kept = null
  return { total, maxGap, longSum, peakMb: peak / 1e6, heldMb: held / 1e6, ok }
}
window.__ready = true
`)

const beforePlugin = {
  name: 'landuse-before',
  enforce: 'pre',
  resolveId: (id, from) => {
    if (id.endsWith('before-LandUse.ts')) return join(WORLD, 'before-LandUse.ts')
    if (id === './landuseData.ts' && from?.endsWith('before-LandUse.ts')) return join(WORLD, 'before-landuseData.ts')
    return null
  },
  load: (id) => {
    const m = /before-(LandUse|landuseData)\.ts$/.exec(id)
    if (!m) return null
    const code = execFileSync('git', ['-C', REPO_ROOT, 'show', `${ref}:apps/client/src/game/world/${m[1]}.ts`], { encoding: 'utf8' })
    if (m[1] !== 'landuseData') return code
    // 毎回読み直させ（元は1回だけ読んで覚える）、覚えている分が最適化で消えないようにする
    const patched = code.replace('cache ??= fetch', 'cache = fetch').replace('return cache\n', 'return ((globalThis as { __beforePolygons?: unknown }).__beforePolygons = cache)\n')
    if (!patched.includes('cache = fetch') || !patched.includes('__beforePolygons')) throw new Error(`${ref} の landuseData.ts が想定と違います`)
    return patched
  },
}
await build({
  root: src, base: '/', logLevel: 'warn', configFile: false, plugins: [beforePlugin], publicDir: false, worker: { format: 'es' },
  build: { outDir: dist, emptyOutDir: true, target: 'es2022' },
})

const cfg = buildConfig(['--cloud', '--login', 'token'])
const server = await startServer({ dist, dataDir: DATA_DIR })
const quantile = (v, p) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.ceil(v.length * p) - 1)]
const results = { before: [], main: [], worker: [] }
const rss = {}
async function withPage(fn) {
  const b = await openBrowser(cfg)
  try {
    const page = await b.context.newPage()
    page.on('pageerror', (e) => console.error('ページのエラー:', e.message))
    await page.goto(`${server.url}/index.html`)
    await page.waitForFunction(() => window.__ready, undefined, { timeout: 60000 })
    return await fn(page, b.context)
  } finally { await b.context.close().catch(() => {}); removeProfile(b.dir) }
}
try {
  await withPage(async (page) => {
    // 1周目は最適化前の遅い実行になるので捨てる。順番は毎周ずらす
    for (let i = -1; i < runs; i++) {
      const order = ['before', 'main', 'worker']
      for (let j = 0; j < 3; j++) {
        const mode = order[(i + 1 + j) % 3]
        const r = await page.evaluate((m) => window.__run(m), mode)
        if (!r.ok) throw new Error(`${mode}: 結果がありません`)
        if (i >= 0) results[mode].push(r)
      }
    }
  })
  // 初回（最適化前）の値とプロセス全体のメモリは、方式ごとに新しいブラウザで測る
  // （同じページで続けて測ると、前の方式の残りがヒープに混ざる）
  for (const mode of ['before', 'main', 'worker', 'worker', 'main', 'before']) {
    (rss[mode] ??= []).push(await withPage(async (page, context) => {
      const total = async () => (await browserRss(context))?.rendererMb ?? null
      const start = await total()
      let done = false, peak = start
      const run = page.evaluate((m) => window.__run(m), mode).finally(() => { done = true })
      while (!done) { peak = Math.max(peak, await total()); await new Promise((r) => setTimeout(r, 50)) }
      const first = await run
      await new Promise((r) => setTimeout(r, 6000))
      return { start, peak, after: await total(), first }
    }))
  }
} finally { await server.close() }

console.log(`\n${runs}回（最初の1周は除外）。単位は ms / MB`)
for (const [mode, list] of Object.entries(results)) {
  const row = (k) => `中央値 ${quantile(list.map((r) => r[k]), 0.5).toFixed(0)} / p95 ${quantile(list.map((r) => r[k]), 0.95).toFixed(0)}`
  const m = rss[mode]
  console.log(`\n[${mode}]\n  完了まで: ${row('total')}\n  メインの最長占有: ${row('maxGap')}\n  50ms超の占有の合計: ${row('longSum')}`)
  for (const [i, x] of m.entries()) {
    console.log(`  新しいページ${i + 1}: 完了まで ${x.first.total.toFixed(0)}、最長占有 ${x.first.maxGap.toFixed(0)}、JSヒープ（メイン）最大 ${x.first.peakMb.toFixed(0)}・保持 ${x.first.heldMb.toFixed(0)}、レンダラーの常駐メモリ 開始 ${x.start} → 最大 ${x.peak} → 6秒後 ${x.after}`)
  }
}
process.exit(0)
