/**
 * フレーム停止とアップロードの帰属計測（R4 Opus5）。
 *   node tools/qa/r4-frame-budget/run.mjs --out work/r4-frame-budget/before.json [--dist フォルダ] [--quality high] [--viewport 320x180]
 * 起動→世田谷→渋谷→東京駅→世田谷を続けてジャンプし、各ジャンプ後の停止を記録する。
 * GPU の無い環境ではフレーム時間そのものは参考にならない。登録時間・転送バイト・1回の最大を比べる。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { buildConfig } from '../r3/config.mjs'
import { buildCurrent, ensureDeps } from '../r3/build.mjs'
import { REPO_ROOT, WORK_DIR } from '../r3/paths.mjs'
import * as paths from '../r3/paths.mjs'
import { loadResolvedRoutes, routeById, resolveAll } from '../r3/routes.mjs'
import { roadDataHash } from '../r3/network.mjs'
import { startServer } from '../r3/server.mjs'
import { Session } from '../r3/scenario.mjs'
import { installAttribution } from './attribution.mjs'
import { summarize } from './summary.mjs'

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`)
const out = resolve(REPO_ROOT, arg('out', 'work/r4-frame-budget/result.json'))
const cfg = buildConfig(['--preset', 'smoke', '--quality', arg('quality', 'high'), '--viewport', arg('viewport', '320x180'), '--render-scale', '0.5',
  '--traffic', 'none', '--login', 'token', '--no-audio', '--no-vsync', '--wall-factor', '20', '--load-timeout-sec', '600', '--runs', '1'])
ensureDeps(log)
const dist = arg('dist', null) ? resolve(REPO_ROOT, arg('dist')) : buildCurrent({ log }).dist
const resolved = loadResolvedRoutes(roadDataHash()) ?? (await resolveAll()).routes
const stops = arg('stops', 'residential,shibuya,urban,residential').split(',').filter((id) => id !== 'none').map((id) => routeById(id, resolved))
const server = await startServer({ dist, dataDir: paths.DATA_DIR ?? resolve(REPO_ROOT, 'apps/client/public/data'), seed: cfg.seed, traffic: { mode: 'none' } })
const s = new Session(cfg, server, { dir: dirname(out), log, name: 'r4' })
mkdirSync(dirname(out), { recursive: true })
const all = { frames: [], jobs: [], big: [] }
const pull = async () => { const d = await s.ev(() => window.__fb.drain()); all.frames.push(...d.frames); all.jobs.push(...d.jobs); all.big.push(...d.big) }
try {
  await s.open()
  await s.context.addInitScript(installAttribution)
  await s.boot({ start: routeById('urban', resolved).start, checkControl: false })
  await pull()
  for (const [i, r] of stops.entries()) {
    await s.jump(r.start, { name: `jump${i + 1}-${r.id}`, wallSec: 240 })
    await pull()
    log(`${r.id}: フレーム ${all.frames.length}`)
  }
  // 連続ジャンプ: 着いた直後に次へ飛ぶ（古い中心の仕事が残るか）
  for (let i = 0; stops.length && i < Number(arg('burst', 2)); i++) await s.jump(stops[i % stops.length].start, { name: `burst${i + 1}`, settle: false, wallSec: 240 })
  if (stops.length && Number(arg('burst', 2)) > 0) await s.jump(stops[0].start, { name: 'burst-end', wallSec: 240 })
  await pull()
} catch (e) { log(`中断: ${e.message}`); await pull().catch(() => {}); all.error = e.message } finally {
  all.console = s.console?.filter((c) => /長いフレーム|劣化段階|最終|エラー|error/i.test(c.text) || c.type === 'error').slice(-200)
  all.errors = s.errors
  await s.close().catch(() => {})
  await server.close()
}
all.conditions = { dist, quality: cfg.quality, width: cfg.width, height: cfg.height, renderScale: cfg.renderScale, hour: cfg.hour, weather: cfg.weather, traffic: 'none', stops: stops.map((r) => r.id) }
writeFileSync(out, JSON.stringify(all))
console.log(summarize(all))
process.exit(0)
