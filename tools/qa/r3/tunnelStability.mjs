/**
 * トンネル残響が発振しないかを、ゲームの実コード（acoustics.ts）だけを取り出して確かめる。
 *   node tools/qa/r3/tunnelStability.mjs
 * 短い雑音を入れて止め、そのあと音が小さくなり続けるかを標本化周波数ごとに見る。
 * 計算式の上で安定でも、Chrome は循環する接続の一部を128標本遅らせるため、実物で確かめる必要がある。
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { findBrowser, loadPlaywright } from './browser.mjs'
import { REPO_ROOT } from './paths.mjs'

const code = stripTypeScriptTypes(readFileSync(join(REPO_ROOT, 'apps/client/src/game/acoustics.ts'), 'utf8'))
const server = createServer((q, r) => {
  r.setHeader('content-type', q.url === '/a.js' ? 'text/javascript' : 'text/html')
  r.end(q.url === '/a.js' ? code : '<!doctype html>')
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ executablePath: findBrowser()?.path })
try {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  const rows = await page.evaluate(async () => {
    const { createTunnelSpace } = await import('/a.js')
    const out = []
    for (const rate of [44100, 48000, 96000]) {
      const ctx = new OfflineAudioContext(1, rate * 12, rate)
      const space = createTunnelSpace(ctx, ctx.destination)
      space.input.gain.value = 0.55
      const buffer = ctx.createBuffer(1, rate / 2, rate)
      let x = 1
      buffer.getChannelData(0).forEach((_, i, d) => { x = (x * 16807) % 2147483647; d[i] = x / 1073741823.5 - 1 })
      const src = new AudioBufferSourceNode(ctx, { buffer })
      src.connect(space.input)
      src.start()
      const y = (await ctx.startRendering()).getChannelData(0)
      const rms = (a, b) => Math.sqrt(y.subarray(a * rate, b * rate).reduce((s, v) => s + v * v, 0) / ((b - a) * rate))
      let cross = 0
      for (let i = 11 * rate + 1; i < 12 * rate; i++) if ((y[i] >= 0) !== (y[i - 1] >= 0)) cross++
      const late = rms(11, 12)
      out.push({ rate, perSec: (late / rms(4, 5)) ** (1 / 7), hz: cross / 2, silent: late < 1e-12 })
    }
    return out
  })
  for (const r of rows) console.log(`${r.rate}Hz: 1秒ごとに ${r.perSec.toFixed(3)}倍（約${Math.round(r.hz)}Hz）${r.perSec >= 1 ? ' ← 発振' : r.perSec > 0.1 ? ' ← 減り方が設計（0.017倍）よりかなり遅い' : ''}`)
  process.exitCode = rows.some((r) => !(r.silent || r.perSec < 1)) ? 1 : 0
} finally { await browser.close(); server.close() }
