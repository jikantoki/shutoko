/**
 * ゲームサーバーの同時接続の負荷試験（このマシンの中だけで完結する。本番へは向けないこと）。
 *
 * 検証用のサーバーを別プロセスで起動し、合成クライアントを WebSocket でつないで、
 * tick 時間・CPU・メモリ・送信量・イベントループの遅れ・応答の遅れを測る。
 * ログインはこのツールの中の偽のアカウントAPIで通す（実際のアカウントには触れない）。
 *
 * 使い方:
 *   node tools/bench-r3-server-load.ts [--players 1,5,10,20,50,100] [--layout both|cluster|spread]
 *     [--warm 秒] [--measure 秒] [--root サーバーのチェックアウト] [--json 書き出し先]
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION } from '../packages/shared/src/protocol.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const PLAYERS = arg('players', '1,5,10,20,50,100').split(',').map(Number)
const LAYOUTS = arg('layout', 'both') === 'both' ? ['cluster', 'spread'] : [arg('layout', 'both')]
const WARM = Number(arg('warm', '15')) * 1000, MEASURE = Number(arg('measure', '30')) * 1000
const serverRoot = resolve(arg('root', root))
const PORT = 18787, ACCOUNT_PORT = 18788
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---- 偽のアカウントAPI ----
const account = createServer((req, res) => {
  const user = /Bearer (\w+)/.exec(req.headers.authorization ?? '')?.[1] ?? 'none'
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(req.url === '/me' ? { ok: true, user: { userId: user } } : { ok: true, state: { delivery: { coins: 0 } } }))
}).listen(ACCOUNT_PORT, '127.0.0.1')

// ---- サーバー。tick とイベントループの遅れは、先に読み込ませる計測コードで測る ----
const probe = `
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks'
const loop = monitorEventLoopDelay({ resolution: 5 }); loop.enable()
let ticks = [], gcs = []
new PerformanceObserver((l) => { for (const e of l.getEntries()) gcs.push(e.duration) }).observe({ entryTypes: ['gc'] })
const real = globalThis.setInterval
globalThis.setInterval = (fn, ms, ...rest) => real(ms === 100 ? () => { const t = performance.now(); fn(); ticks.push(performance.now() - t) } : fn, ms, ...rest)
let cpu = process.cpuUsage(), at = performance.now()
const q = (a, f) => a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : 0
process.on('message', (m) => {
  if (m === 'reset') { ticks = []; gcs = []; loop.reset(); cpu = process.cpuUsage(); at = performance.now(); return }
  const c = process.cpuUsage(cpu), sec = (performance.now() - at) / 1000, mem = process.memoryUsage()
  const s = ticks.slice().sort((a, b) => a - b)
  process.send({ ticks: s.length, rate: s.length / sec, mean: s.reduce((a, b) => a + b, 0) / (s.length || 1), p50: q(s, .5), p95: q(s, .95), p99: q(s, .99), max: s.at(-1) ?? 0,
    cpuPct: (c.user + c.system) / 1e4 / sec, rssMb: mem.rss / 1048576, heapMb: mem.heapUsed / 1048576,
    loopP50: loop.percentile(50) / 1e6 - 5, loopP99: loop.percentile(99) / 1e6 - 5, loopMax: loop.max / 1e6 - 5,
    gcCount: gcs.length, gcMs: gcs.reduce((a, b) => a + b, 0), gcMax: Math.max(0, ...gcs) })
})
`
const server = spawn(process.execPath, ['--max-old-space-size=6144', '--import', `data:text/javascript,${encodeURIComponent(probe)}`, 'src/index.ts'], {
  cwd: join(serverRoot, 'apps/server'), stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  env: {
    ...process.env, PORT: String(PORT), ACCOUNT_API_URL: `http://127.0.0.1:${ACCOUNT_PORT}`, ACCESS_LOG: '0',
    DATA_DIR: process.env.DATA_DIR ?? join(root, 'apps/client/public/data'),
  },
})
let log = ''
server.stdout!.on('data', (d) => { log += d })
const startedAt = Date.now()
while (!log.includes('サーバー起動')) {
  if (server.exitCode !== null || Date.now() - startedAt > 900_000) throw new Error(`サーバーが起動しませんでした\n${log.slice(-2000)}`)
  await sleep(200)
}
console.log(`サーバー起動 ${((Date.now() - startedAt) / 1000).toFixed(1)}秒（${serverRoot}）`)
const ask = (): Promise<Record<string, number>> => new Promise((done) => {
  server.once('message', (m) => done(m as Record<string, number>))
  server.send('get')
})

// ---- 走る場所。同じ場所（都心の50m四方）と、関東全域（都心から半径42km） ----
function place(layout: string, i: number, n: number): { x: number; z: number } {
  if (layout === 'cluster') return { x: (i % 10) * 6, z: Math.floor(i / 10) * 6 }
  const a = i * 2.399963, r = 42_000 * Math.sqrt((i + 0.5) / n)
  return { x: Math.cos(a) * r, z: Math.sin(a) * r }
}

interface Bot { ws: WebSocket; bytes: number; mobAt: number; gaps: number[]; pings: number[]; timer: NodeJS.Timeout; pinger: NodeJS.Timeout }
async function join1(layout: string, i: number, n: number): Promise<Bot> {
  const p = place(layout, i, n)
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`)
  const bot: Bot = { ws, bytes: 0, mobAt: 0, gaps: [], pings: [], timer: null as never, pinger: null as never }
  ws.on('message', (d: Buffer, binary: boolean) => {
    bot.bytes += d.length
    if (!binary || d[0] !== 1) return
    const now = performance.now()
    if (bot.mobAt) bot.gaps.push(now - bot.mobAt)
    bot.mobAt = now
  })
  let sentAt = 0
  ws.on('pong', () => bot.pings.push(performance.now() - sentAt))
  await new Promise((done, fail) => { ws.on('open', done); ws.on('error', fail) })
  ws.send(JSON.stringify({
    t: 'hello', protocol: PROTOCOL_VERSION, token: `bot${i}`, name: `bot${i}`, model: 'sedan', color: '#ffffff',
    plate: { kind: 'normal', region: '品川', classNo: '300', kana: 'さ', number: '12-34' }, congestion: true, signals: true, chat: true, event: false, playersTier: true, compact: true, mobRadius: 1500,
  }))
  const heading = (i * 0.7) % (Math.PI * 2)
  bot.timer = setInterval(() => {
    p.x += Math.cos(heading) * 1.4
    p.z -= Math.sin(heading) * 1.4
    ws.send(JSON.stringify({ t: 'state', s: { x: p.x, y: 0, z: p.z, h: heading, v: 14 } }))
  }, 100)
  bot.pinger = setInterval(() => { sentAt = performance.now(); ws.ping() }, 250)
  return bot
}

const rows: Record<string, unknown>[] = []
const r1 = (n: number) => Math.round(n * 10) / 10
try {
  for (const layout of LAYOUTS) {
    for (const n of PLAYERS) {
      const bots: Bot[] = []
      for (let i = 0; i < n; i++) bots.push(await join1(layout, i, n))
      await sleep(WARM)
      for (const b of bots) { b.bytes = 0; b.gaps = []; b.pings = [] }
      server.send('reset')
      await sleep(MEASURE)
      const s = await ask()
      const pings = bots.flatMap((b) => b.pings).sort((a, b) => a - b), gaps = bots.flatMap((b) => b.gaps).sort((a, b) => a - b)
      const at = (a: number[], f: number) => a[Math.min(a.length - 1, Math.floor(a.length * f))] ?? 0
      const row = {
        layout, players: n, tickMean: r1(s.mean), tickP50: r1(s.p50), tickP95: r1(s.p95), tickP99: r1(s.p99), tickMax: r1(s.max), tickPerSec: r1(s.rate),
        cpuPct: Math.round(s.cpuPct), rssMb: Math.round(s.rssMb), heapMb: Math.round(s.heapMb),
        sendKBps: Math.round(bots.reduce((a, b) => a + b.bytes, 0) / 1024 / (MEASURE / 1000)),
        loopP99: r1(s.loopP99), loopMax: r1(s.loopMax), pingP50: r1(at(pings, 0.5)), pingP95: r1(at(pings, 0.95)), pingP99: r1(at(pings, 0.99)), pingMax: r1(pings.at(-1) ?? 0),
        mobGapP50: r1(at(gaps, 0.5)), mobGapP99: r1(at(gaps, 0.99)), gcMsPerSec: r1(s.gcMs / (MEASURE / 1000)), gcMax: r1(s.gcMax),
      }
      rows.push(row)
      console.log(JSON.stringify(row))
      for (const b of bots) { clearInterval(b.timer); clearInterval(b.pinger); b.ws.close() }
      await sleep(1500)
    }
  }
} finally {
  const out = arg('json', '')
  if (out) writeFileSync(out, JSON.stringify(rows, null, 1))
  server.kill('SIGTERM')
  account.close()
  await sleep(1500)
  process.exit(0)
}
