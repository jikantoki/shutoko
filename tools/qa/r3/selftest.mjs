#!/usr/bin/env node
/**
 * 判定の自己診断。通信エラー・クラッシュ・画面消失を本当に起こし、
 * それぞれを正しく見分けるか（正常完了と言わないか）を実ブラウザで確かめる。
 *   npm run qa:selftest
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildCurrent, ensureDeps } from './build.mjs'
import { buildConfig } from './config.mjs'
import { roadDataHash } from './network.mjs'
import { DATA_DIR, RESULTS_DIR } from './paths.mjs'
import { loadResolvedRoutes } from './routes.mjs'
import { reportError } from './run.mjs'
import { Session } from './scenario.mjs'
import { startServer } from './server.mjs'

const CASES = [
  { want: 'network-error', title: '道路データを取得できない', faults: ['/data/road/'] },
  { want: 'browser-crash', title: '読み込み中にページが落ちる', act: (s) => s.context.newCDPSession(s.page).then((c) => c.send('Page.crash')) },
  {
    want: 'blank-screen', title: '読み込み中にWebGLコンテキストを失う',
    act: (s) => s.ev(() => { window.__qa.game().renderer.getContext().getExtension('WEBGL_lose_context').loseContext() }),
    ready: () => !!window.__qa?.game()?.renderer,
  },
]

async function main() {
  const cfg = { ...buildConfig(['--cloud', '--login', 'token', '--traffic', 'none', ...process.argv.slice(2)]), loadTimeoutSec: 60 }
  ensureDeps(console.log)
  const build = buildCurrent({ log: console.log })
  const start = Object.values(loadResolvedRoutes(roadDataHash()) ?? {}).find((r) => r.ok)?.start ?? null
  const dir = join(RESULTS_DIR, 'selftest')
  mkdirSync(join(dir, 'shots'), { recursive: true })
  let bad = 0
  for (const c of CASES) {
    const server = await startServer({ dist: build.dist, dataDir: DATA_DIR, seed: cfg.seed, traffic: { mode: 'none' } })
    server.state.faults = c.faults ?? null
    const s = new Session(cfg, server, { dir, name: c.want })
    try {
      await s.open()
      const boot = s.boot({ start })
      if (c.act) {
        const end = Date.now() + 40000
        while (Date.now() < end && !(s.page && await s.page.evaluate(c.ready ?? (() => !!document.querySelector('.loading-label'))).catch(() => false))) await new Promise((r) => setTimeout(r, 200))
        // 落ちたページは応答を返さないので、待ち続けない
        await Promise.race([c.act(s).catch(() => {}), new Promise((r) => setTimeout(r, 3000))])
      }
      const { verdict } = await boot
      const ok = verdict.kind === c.want
      if (!ok) bad++
      console.log(`${ok ? 'ok' : 'NG'} ${c.title}: ${verdict.label}（${verdict.reason}）`)
    } finally {
      await s.close()
      await server.close()
    }
  }
  return bad ? 1 : 0
}
process.exit(await main().catch(reportError))
