#!/usr/bin/env node
/**
 * ブラウザ QA ハーネス（起動・操作・性能・安定性の自動検証）。
 *
 * 本番ゲームの挙動は変えない。使うのは既存の口だけ:
 * - localStorage `shutoko.debug=1` で公開される `window.__shutoko`（Game）と
 *   `window.__THREE`（Game.ts の性能調査用フック）
 * - localStorage `shutoko.settings.v1` の部分指定（state.ts が既定値へマージする）
 * - キーボード操作（W/A/S/D 等。input/Input.ts の実在の割り当て）
 * - 画質・時刻は設定値、雨はデバッグフック経由で serverWeather を差し替える
 *   （通常プレイではサーバー天候が正。QA 専用の差し替えであることを結果に明記する）
 *
 * /play はログイン必須のため、既定では account-api をハーネス側でスタブする
 * （--no-account-stub で無効化。実トークンを使う場合は環境変数 QA_TOKEN に
 * 入れて --no-account-stub を付ける。トークンは結果に書かない）。
 * スタブは QA 専用アカウントの応答だけを返し、本番サーバーへは送らない。
 *
 * 前提: playwright-core が解決できること。解決順は
 *   1. 環境変数 QA_PLAYWRIGHT_CORE（playwright-core のパス）
 *   2. tools/qa/node_modules/playwright-core
 *   3. 通常の import('playwright-core')
 * ブラウザ本体は `npx playwright-core install --only-shell chromium` 等で用意する。
 * SwiftShader（ソフトウェア描画）では実機 GPU の fps を判断しない。
 * 結果 JSON の webglRenderer に実レンダラ名を必ず記録する。
 *
 * 使い方:
 *   node tools/qa/browser-qa.mjs --url http://localhost:4173 \
 *     [--quality low|mid|high|ultra] [--hour 12] [--weather clear|cloudy|rain] \
 *     [--drive-sec 20] [--hold-w] [--long-sec 0] [--out result.json] \
 *     [--screenshot shot.png] [--viewport 1280x720] [--no-account-stub] \
 *     [--swiftshader] [--proxy-from-env] [--data-proxy https://example/data] [--load-timeout-sec 180]
 *
 * 終了コード: 起動失敗・真っ黒疑い・コンテキスト喪失・未処理例外があれば 1。
 * コンソールエラーは件数と内容を記録するが、それだけでは落とさない
 * （既存エラーと新規エラーの切り分けは docs/muse-integration.md の基準表で行う）。
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { analyzePixels, median, summarizeFrameTimes } from './stats.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const url = opt('--url', 'http://localhost:4173')
const quality = opt('--quality', 'low')
const hour = Number(opt('--hour', '12'))
const weather = opt('--weather', 'clear')
const driveSec = Number(opt('--drive-sec', '15'))
const longSec = Number(opt('--long-sec', '0'))
const outPath = opt('--out', '')
const shotPath = opt('--screenshot', '')
const loadTimeoutSec = Number(opt('--load-timeout-sec', '180'))
const accountStub = !args.includes('--no-account-stub')
const dataProxy = opt('--data-proxy', '')
const swiftshader = args.includes('--swiftshader')
const [vw, vh] = opt('--viewport', '1280x720').split('x').map(Number)

async function loadPlaywright() {
  const candidates = []
  if (process.env.QA_PLAYWRIGHT_CORE) candidates.push(process.env.QA_PLAYWRIGHT_CORE)
  candidates.push(join(here, 'node_modules', 'playwright-core', 'index.mjs'))
  candidates.push('playwright-core')
  for (const c of candidates) {
    try {
      return await import(c.startsWith('/') ? pathToFileURL(c).href : c)
    } catch {
      // 次の候補へ
    }
  }
  throw new Error(
    'playwright-core が解決できません。tools/qa で `npm i -D playwright-core` するか QA_PLAYWRIGHT_CORE を指定してください',
  )
}

const result = {
  startedAt: new Date().toISOString(),
  url,
  quality,
  hour,
  weather,
  accountStub,
  viewport: { width: vw, height: vh },
  consoleErrors: [],
  consoleWarnings: [],
  pageErrors: [],
  failedRequests: [],
  shaderErrors: [],
  contextLost: false,
  loadMs: null,
  loadComplete: false,
  redirectedToAccount: false,
  webglRenderer: null,
  frames: null,
  rendererInfo: null,
  heap: null,
  screenshot: null,
  drive: null,
  notes: [],
}

const { chromium } = await loadPlaywright()
const launchArgs = ['--autoplay-policy=no-user-gesture-required']
if (swiftshader) launchArgs.push('--use-angle=swiftshader')
// プロキシ必須の環境（CI 等）では環境変数から渡す。認証情報は結果に書かない
const proxyUrl = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? ''
const browser = await chromium.launch({
  headless: true,
  args: launchArgs,
  ...(args.includes('--proxy-from-env') && proxyUrl ? { proxy: { server: proxyUrl, bypass: 'localhost,127.0.0.1' } } : {}),
})
const context = await browser.newContext({ viewport: { width: vw, height: vh } })
const page = await context.newPage()

page.on('console', (msg) => {
  const text = msg.text()
  if (text.includes('THREE.WebGLProgram') || text.includes('Shader Error')) {
    result.shaderErrors.push(text.slice(0, 500))
  }
  if (msg.type() === 'error') result.consoleErrors.push(text.slice(0, 500))
  else if (msg.type() === 'warning') result.consoleWarnings.push(text.slice(0, 300))
})
page.on('pageerror', (err) => result.pageErrors.push(String(err?.message ?? err).slice(0, 500)))
page.on('requestfailed', (req) =>
  result.failedRequests.push({ url: req.url().slice(0, 200), error: req.failure()?.errorText ?? '' }),
)
page.on('response', (res) => {
  if (res.status() >= 400) result.failedRequests.push({ url: res.url().slice(0, 200), status: res.status() })
})

// 設定とデバッグフックを、アプリの JS が読む前に仕込む
const settingsPreset = {
  quality,
  serverUrl: '',
  offlineHour: hour,
  offlineDayMinutes: 0,
  alwaysDay: false,
  alwaysClear: weather === 'clear',
  fullscreenOnPlay: false,
  tutorialDone: true,
  engineVolume: 0,
  otherEngineVolume: 0,
  windVolume: 0,
  rainVolume: 0,
  reverseVolume: 0,
}
await page.addInitScript(
  ({ preset, token }) => {
    try {
      localStorage.setItem('shutoko.debug', '1')
      localStorage.setItem('shutoko.settings.v1', JSON.stringify(preset))
      if (token) localStorage.setItem('shutoko.accountToken.v1', token)
      window.__qaErrors = []
      window.addEventListener('error', (e) => window.__qaErrors.push(String(e.message)))
      window.addEventListener('unhandledrejection', (e) =>
        window.__qaErrors.push(`unhandledrejection: ${String(e.reason)}`),
      )
    } catch {
      // localStorage 不可の環境ではそのまま進める（結果側で未確認になる）
    }
  },
  { preset: settingsPreset, token: accountStub ? 'qa-stub-token' : (process.env.QA_TOKEN ?? '') },
)

if (accountStub) {
  // account-api だけをスタブする。設定はプリセットをそのまま返し、
  // ゲーム側の同期で画質・時刻が巻き戻らないようにする
  await page.route('**/account-api/**', async (route) => {
    const u = new URL(route.request().url())
    const path = u.pathname.replace(/^.*\/account-api/, '')
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) })
    if (path === '/me') {
      return json({
        user: { userId: 'qa-user', playerName: 'QA', role: 'user', isAdmin: false, createdAt: 0 },
      })
    }
    if (path === '/me/state' || path === '/me/settings') {
      let settings = { ...settingsPreset, playerName: 'QA', ownedCars: ['kei', 'moped'] }
      if (route.request().method() === 'PUT') {
        try {
          const sent = JSON.parse(route.request().postData() ?? '{}')
          if (sent.settings) settings = { ...settings, ...sent.settings }
        } catch {
          // 壊れた送信はプリセットのまま返す
        }
      }
      return json({
        state: { settings, delivery: { coins: 0, completed: 0 }, violations: {}, progress: {} },
        settingsUpdatedAt: 1,
      })
    }
    return json({})
  })
}

if (dataProxy) {
  // データだけ別オリジンからハーネス経由で取る（ローカルビルド＋本番データの検証用。
  // ブラウザから直接届かない環境でも Node 側の取得で賄える）
  await page.route('**/data/**', async (route) => {
    const u = new URL(route.request().url())
    const idx = u.pathname.indexOf('/data/')
    const rel = u.pathname.slice(idx + '/data/'.length)
    const target = `${dataProxy.replace(/\/$/, '')}/${rel}${u.search}`
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(target)
        if (res.ok) {
          const body = Buffer.from(await res.arrayBuffer())
          return route.fulfill({
            status: 200,
            contentType: res.headers.get('content-type') ?? 'application/octet-stream',
            body,
          })
        }
      } catch {
        // 再試行する
      }
    }
    return route.fulfill({ status: 502, body: 'data-proxy failed' })
  })
  result.notes.push(`データは ${dataProxy} からハーネス経由で取得`)
}

const t0 = Date.now()
await page.goto(`${url.replace(/\/$/, '')}/play`, { waitUntil: 'domcontentloaded' })

// 読み込み完了（hud.loading が消える）を待つ。進捗は DOM の % 表示から読む
const deadline = Date.now() + loadTimeoutSec * 1000
let lastProgress = null
while (Date.now() < deadline) {
  const state = await page.evaluate(() => ({
    path: location.pathname,
    loadingText: document.querySelector('.loading-label')?.textContent ?? null,
    percent: document.querySelector('.loading-percent')?.textContent ?? null,
    hasGame: typeof window.__shutoko !== 'undefined',
    canvas: !!document.querySelector('canvas'),
  }))
  lastProgress = state
  if (state.path.startsWith('/account')) {
    result.redirectedToAccount = true
    break
  }
  if (state.loadingText?.includes('失敗')) break
  if (state.hasGame && state.canvas && !state.loadingText) {
    result.loadComplete = true
    result.loadMs = Date.now() - t0
    break
  }
  await page.waitForTimeout(500)
}
if (!result.loadComplete) {
  result.notes.push(`読み込み未完了（最終状態: ${JSON.stringify(lastProgress)}）`)
}

// WebGL レンダラ名（SwiftShader 判定用）とコンテキスト喪失の監視
result.webglRenderer = await page.evaluate(() => {
  const canvas = document.querySelector('canvas')
  const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
  if (!gl) return null
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
})
await page.evaluate(() => {
  window.__qaContextLost = false
  document.querySelector('canvas')?.addEventListener('webglcontextlost', () => {
    window.__qaContextLost = true
  })
})

// 雨・曇りはデバッグフック経由で差し替える（通常はサーバー天候が正）
if (weather !== 'clear') {
  const applied = await page.evaluate((w) => {
    const g = window.__shutoko
    if (!g) return false
    g.serverWeather = w
    return true
  }, weather)
  result.notes.push(`天候 ${weather} はデバッグフックで差し替え（適用=${applied}）`)
}

// フレーム計測を仕込む（rAF 間隔＋ renderer.info の定期サンプル）
await page.evaluate(() => {
  window.__qaFrames = []
  window.__qaInfoSamples = []
  let last = performance.now()
  const tick = (now) => {
    window.__qaFrames.push(now - last)
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  window.__qaInfoTimer = setInterval(() => {
    const g = window.__shutoko
    const info = g?.renderer?.info
    if (info) {
      window.__qaInfoSamples.push({
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        heapUsed: performance.memory?.usedJSHeapSize ?? null,
        heapTotal: performance.memory?.totalJSHeapSize ?? null,
        playerPos: g.player?.position
          ? { x: g.player.position.x, z: g.player.position.z }
          : null,
        speedKmh: typeof g.player?.speedKmh === 'number' ? g.player.speedKmh : null,
      })
    }
  }, 1000)
})

const posBefore = await page.evaluate(() => {
  const p = window.__shutoko?.player?.position
  return p ? { x: p.x, z: p.z } : null
})

// 基本操作: W を押し続けて走行（--hold-w なしでも drive-sec の間は走る）
if (driveSec > 0 && result.loadComplete) {
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(driveSec * 1000)
  await page.keyboard.up('KeyW')
}
if (longSec > 0 && result.loadComplete) {
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(longSec * 1000)
  await page.keyboard.up('KeyW')
  result.notes.push(`長時間走行 ${longSec} 秒を実施`)
}

const posAfter = await page.evaluate(() => {
  const p = window.__shutoko?.player?.position
  return p ? { x: p.x, z: p.z } : null
})
if (posBefore && posAfter) {
  result.drive = {
    movedMeters: Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z),
    from: posBefore,
    to: posAfter,
  }
}

const measured = await page.evaluate(() => {
  clearInterval(window.__qaInfoTimer)
  return {
    frames: window.__qaFrames ?? [],
    infoSamples: window.__qaInfoSamples ?? [],
    contextLost: window.__qaContextLost === true,
    qaErrors: window.__qaErrors ?? [],
    heap: performance.memory
      ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize, limit: performance.memory.jsHeapSizeLimit }
      : null,
  }
})
result.frames = summarizeFrameTimes(measured.frames)
result.contextLost = measured.contextLost
result.heap = measured.heap
for (const e of measured.qaErrors) {
  if (!result.pageErrors.includes(e)) result.pageErrors.push(e.slice(0, 500))
}
if (measured.infoSamples.length > 0) {
  const pick = (k) => median(measured.infoSamples.map((s) => s[k]).filter((v) => v != null))
  result.rendererInfo = {
    samples: measured.infoSamples.length,
    drawCallsMedian: pick('calls'),
    trianglesMedian: pick('triangles'),
    geometriesMedian: pick('geometries'),
    texturesMedian: pick('textures'),
    heapUsedMedian: pick('heapUsed'),
    heapUsedFirst: measured.infoSamples[0].heapUsed,
    heapUsedLast: measured.infoSamples[measured.infoSamples.length - 1].heapUsed,
    speedKmhMax: Math.max(...measured.infoSamples.map((s) => s.speedKmh ?? 0)),
  }
}

// スクリーンショットと真っ黒判定（PNG をページ内でデコードして画素を見る）
let shot = null
try {
  shot = await page.screenshot({ type: 'png', timeout: 60000 })
} catch (e) {
  result.notes.push(`スクリーンショット取得失敗: ${String(e).slice(0, 200)}`)
}
if (shotPath && shot) writeFileSync(shotPath, shot)
result.screenshot = shot ? await page.evaluate(async (b64) => {
  const img = new Image()
  await new Promise((resolve, reject) => {
    img.onload = resolve
    img.onerror = reject
    img.src = `data:image/png;base64,${b64}`
  })
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const data = ctx.getImageData(0, 0, img.width, img.height).data
  return { width: img.width, height: img.height, rgba: Array.from(data.filter((_, i) => i % 16 < 4)) }
}, shot.toString('base64')).then(({ width, height, rgba }) => {
  // 4画素に1画素だけ残した配列なので、幅は 1/4 として扱う
  const a = analyzePixels(Uint8ClampedArray.from(rgba), Math.floor(width / 4), height)
  return { width, height, ...a }
}).catch((e) => ({ error: String(e) })) : { error: 'screenshot timeout', suspectBlank: null }

await browser.close()

const failed =
  !result.loadComplete ||
  result.contextLost ||
  result.pageErrors.length > 0 ||
  result.screenshot?.suspectBlank === true
result.verdict = failed ? 'fail' : 'pass'
console.log(JSON.stringify(result, null, 2))
if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2))
process.exit(failed ? 1 : 0)
