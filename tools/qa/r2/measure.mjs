#!/usr/bin/env node
/**
 * R2 独立計測ランナー（起動〜最終処理完了の時系列計測）。
 *
 * 本体コードは変えない。使うのは既存の口だけ:
 * - window.__game（常時）/ window.__shutoko（shutoko.debug=1 時）
 * - localStorage 設定プリセット、account-api スタブ（tools/qa/browser-qa.mjs と同じ方式）
 * - キーボード W（走行）、__game.jumpTo（ジャンプ。private だが実行時には
 *   呼べる。free=true で料金・精算なしの QA 専用移動として結果に明記する）
 *
 * 記録するもの（時系列 JSON）:
 * - 各段階の時刻（navigation / DOMContentLoaded / 初回表示 / 読み込み完了 /
 *   最終処理開始・終了 / シナリオ開始・終了）
 * - 1秒間隔サンプル: 残作業の系統別内訳（取得できない系統は null。0 と
 *   区別する）、heap、renderer.info、交通台数、自車位置・速度
 * - console（マスク済み・長さ制限）、WebGL/シェーダーエラー、pageerror
 * - Long Tasks（PerformanceObserver）、実フレーム（rAF 間隔。既定では
 *   要約と秒別集計だけ残し、--keep-frames で生配列も残す）
 * - 通信量（requestfinished の sizes 合計と秒別バケット、失敗要求）
 *
 * 判定: 最終処理の正規完了と60秒打ち切りを区別する（lib.mjs classifyOutcome）。
 * ダイアログ消失＝完了ではない。タイムアウトは成功扱いしない。
 * 終了コード: completed=0 / error=1 / timeout=2 / incomplete=3。
 *
 * 認証情報・個人データは記録しない（URL はクエリを落とし、console は
 * マスクする。QA_TOKEN は結果に書かない）。
 *
 * 前提: playwright-core が解決できること（解決順は browser-qa.mjs と同じ:
 * QA_PLAYWRIGHT_CORE → tools/qa/node_modules → 通常 import）。
 * ブラウザ本体は QA_CHROMIUM_PATH で明示もできる。
 * ローカルビルド＋本番データの場合は tools/qa/serve.mjs の --data-proxy を
 * 使う（Worker 経由の取得も中継できるため。--data-proxy のルート差し替えは
 * Worker を横取りできない）。
 *
 * 使い方:
 *   node tools/qa/serve.mjs --port 4173 --data-proxy https://shutoko.enoki.xyz/data &
 *   node tools/qa/r2/measure.mjs --url http://localhost:4173 \
 *     --scenario stop|drive|jump --quality low --viewport 848x480 \
 *     --hour 12 --weather clear --cache cold|warm --runs 3 \
 *     --swiftshader --out result.json
 *   同条件の記録用: --location-note / --server-note / --data-note /
 *     --traffic-note / --device-note / --revision / --label
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  WORK_SYSTEMS,
  classifyOutcome,
  maskText,
  parseFinalLoadingConsole,
  sanitizeUrl,
  summarizeFrameTimes,
  totalWork,
  worstExitCode,
} from './lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const url = opt('--url', 'http://localhost:4173')
const scenario = opt('--scenario', 'stop')
const quality = opt('--quality', 'low')
const hour = Number(opt('--hour', '12'))
const weather = opt('--weather', 'clear')
const cacheMode = opt('--cache', 'cold')
const runsWanted = Math.max(1, Number(opt('--runs', '1')))
const observeSec = Number(opt('--observe-sec', '10'))
const loadTimeoutSec = Number(opt('--load-timeout-sec', '180'))
const finalObserveSec = Number(opt('--final-observe-sec', '75'))
const outPath = opt('--out', '')
const shotPath = opt('--screenshot', '')
const accountStub = !args.includes('--no-account-stub')
const dataProxy = opt('--data-proxy', '')
const swiftshader = args.includes('--swiftshader')
const keepFrames = args.includes('--keep-frames')
const [vw, vh] = opt('--viewport', '848x480').split('x').map(Number)
// 新規スポーンは候補地点からランダム（spawnPoints.ts）。同地点比較のため
// --spawn x,y,z,h で account スタブの保存位置として固定できる
const spawnOpt = opt('--spawn', '')
const spawnPos = spawnOpt
  ? (() => {
      const [x, y, z, h] = spawnOpt.split(',').map(Number)
      return [x, y, z, h].every(Number.isFinite) ? { x, y, z, h } : null
    })()
  : null
if (spawnOpt && !spawnPos) {
  console.error(`--spawn は x,y,z,h の数値4つ（指定: ${spawnOpt}）`)
  process.exit(1)
}

if (!['stop', 'drive', 'jump'].includes(scenario)) {
  console.error(`--scenario は stop|drive|jump のいずれか（指定: ${scenario}）`)
  process.exit(1)
}
if (!['cold', 'warm'].includes(cacheMode)) {
  console.error(`--cache は cold|warm のいずれか（指定: ${cacheMode}）`)
  process.exit(1)
}

function detectRevision() {
  const explicit = opt('--revision', '')
  if (explicit) return explicit
  if (args.includes('--no-revision')) return null
  try {
    return execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

async function loadPlaywright() {
  const candidates = []
  if (process.env.QA_PLAYWRIGHT_CORE) candidates.push(process.env.QA_PLAYWRIGHT_CORE)
  candidates.push(join(here, 'node_modules', 'playwright-core', 'index.mjs'))
  candidates.push(join(here, '..', 'node_modules', 'playwright-core', 'index.mjs'))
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

/** ページ内で1秒間隔に読むサンプル（自己完結。クロージャを使わない） */
function sampleInPage() {
  const g = window.__game ?? window.__shutoko ?? null
  const num = (v) => (Number.isFinite(v) ? v : null)
  const pending = (obj) => {
    try {
      return obj ? num(obj.pendingWork) : null
    } catch {
      return null
    }
  }
  const work = {}
  if (g) {
    work.deferred =
      Number.isFinite(g.deferredTotal) && Number.isFinite(g.deferredDone)
        ? Math.max(0, g.deferredTotal - g.deferredDone)
        : null
    work.roads = pending(g.roads)
    work.terrain = pending(g.terrain)
    work.buildings = pending(g.buildings)
    work.props = pending(g.props)
    work.env = pending(g.env)
    work.railway = pending(g.railway)
    work.shops = pending(g.shops)
    work.parking = pending(g.parking)
    work.facilities = pending(g.facilities)
    work.autoFacilities = pending(g.autoFacilities)
    work.poiProps = pending(g.poiProps)
    work.busStops = pending(g.busStops)
    work.buildingSigns = pending(g.buildingSigns)
    work.rooftopBillboards = pending(g.rooftopBillboards)
    work.largeFacilities = pending(g.largeFacilities)
    // streamQueue は firstStreamDone 後は最終処理の対象外（Game.ts と同じ扱い。
    // 対象外は 0 ではなく null にして区別する）
    work.streamQueue =
      g.firstStreamDone === false && Array.isArray(g.streamQueue) ? g.streamQueue.length : null
  }
  const info = g?.renderer?.info
  return {
    path: location.pathname,
    hasGame: !!g,
    canvas: !!document.querySelector('canvas'),
    loadingText: document.querySelector('.loading-label')?.textContent ?? null,
    loadingPercent: document.querySelector('.loading-percent')?.textContent ?? null,
    loadingStage: g?.loadingStage ?? null,
    finalLoadingActive: g ? g.finalLoading != null : null,
    finalLoadingTimedOut: g?.finalLoading ? g.finalLoading.timedOut === true : null,
    deferredTotal: num(g?.deferredTotal),
    deferredDone: num(g?.deferredDone),
    firstStreamDone: g ? g.firstStreamDone === true : null,
    work: g ? work : null,
    heapUsed: performance.memory?.usedJSHeapSize ?? null,
    heapTotal: performance.memory?.totalJSHeapSize ?? null,
    drawCalls: info?.render?.calls ?? null,
    triangles: info?.render?.triangles ?? null,
    geometries: info?.memory?.geometries ?? null,
    textures: info?.memory?.textures ?? null,
    trafficVisible: num(g?.traffic?.visibleCount),
    playerPos: g?.player?.position
      ? { x: Math.round(g.player.position.x), z: Math.round(g.player.position.z) }
      : null,
    speedKmh: num(g?.player?.speedKmh),
    contextLost: window.__r2ContextLost === true,
  }
}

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

async function runOnce(browser, sharedContext, index) {
  const context = sharedContext ?? (await browser.newContext({ viewport: { width: vw, height: vh } }))
  const page = await context.newPage()
  const t0 = Date.now()
  const elapsed = () => Date.now() - t0

  const run = {
    schema: 'r2-qa-run/1',
    label: opt('--label', `${scenario}-${cacheMode}-${index + 1}`),
    startedAt: new Date(t0).toISOString(),
    conditions: {
      scenario,
      quality,
      hour,
      weather,
      viewport: { width: vw, height: vh },
      cache: cacheMode,
      runIndex: index + 1,
      locationNote: opt('--location-note', spawnPos ? `spawn:${spawnOpt}` : 'random-spawn'),
      spawnPos: null,
      serverNote: opt('--server-note', null),
      dataNote: opt('--data-note', null),
      trafficNote: opt('--traffic-note', null),
      deviceNote: opt('--device-note', 'headless-chromium（実機ではない）'),
      revision: detectRevision(),
      url: sanitizeUrl(url),
      accountStub,
      swiftshaderRequested: swiftshader,
      webglRenderer: null,
    },
    phases: {},
    firstDisplayMs: null,
    loadCompleteMs: null,
    loadComplete: false,
    observationTimedOut: false,
    contextLost: false,
    pageErrors: [],
    counts: { consoleErrors: 0, consoleWarnings: 0, webglErrors: 0, pageErrors: 0, failedRequests: 0 },
    network: { requests: 0, totalBytes: 0, failed: [], bySecond: [] },
    timeline: { samples: [], console: [], longTasks: [], framesBySecond: [] },
    frames: null,
    framesAfterFinal: null,
    scenarioResult: null,
    outcome: null,
    notes: [],
  }
  if (weather !== 'clear') {
    run.notes.push('天候はデバッグフックで差し替え（通常プレイではサーバー天候が正）')
  }
  if (scenario === 'jump') {
    run.notes.push('ジャンプは __game.jumpTo(target, free=true) の QA 専用移動（料金・精算なし）')
  }

  const sizePromises = []
  const networkBySecond = new Map()
  page.on('requestfinished', (req) => {
    run.network.requests++
    sizePromises.push(
      req
        .sizes()
        .then((s) => {
          const bytes = (s.responseBodySize ?? 0) + (s.responseHeadersSize ?? 0)
          run.network.totalBytes += bytes
          const sec = Math.floor(elapsed() / 1000)
          const bucket = networkBySecond.get(sec) ?? { sec, requests: 0, bytes: 0 }
          bucket.requests++
          bucket.bytes += bytes
          networkBySecond.set(sec, bucket)
        })
        .catch(() => {}),
    )
  })
  page.on('requestfailed', (req) => {
    run.counts.failedRequests++
    if (run.network.failed.length < 100) {
      run.network.failed.push({ tMs: elapsed(), url: sanitizeUrl(req.url()), error: req.failure()?.errorText ?? '' })
    }
  })
  page.on('response', (res) => {
    if (res.status() >= 400) {
      run.counts.failedRequests++
      if (run.network.failed.length < 100) {
        run.network.failed.push({ tMs: elapsed(), url: sanitizeUrl(res.url()), status: res.status() })
      }
    }
  })
  page.on('console', (msg) => {
    const text = maskText(msg.text(), 300)
    const type = msg.type()
    if (type === 'error') run.counts.consoleErrors++
    if (type === 'warning') run.counts.consoleWarnings++
    if (text.includes('THREE.WebGLProgram') || text.includes('Shader Error') || text.includes('WebGL')) {
      if (type === 'error' || text.includes('Shader Error')) run.counts.webglErrors++
    }
    if (run.timeline.console.length < 1000) {
      run.timeline.console.push({ tMs: elapsed(), type, text })
    }
  })
  page.on('pageerror', (err) => {
    run.counts.pageErrors++
    run.pageErrors.push(maskText(err?.message ?? err, 300))
  })

  await page.addInitScript(
    ({ preset, token }) => {
      try {
        localStorage.setItem('shutoko.debug', '1')
        localStorage.setItem('shutoko.settings.v1', JSON.stringify(preset))
        if (token) localStorage.setItem('shutoko.accountToken.v1', token)
      } catch {
        // localStorage 不可の環境ではそのまま進める
      }
      window.__r2Frames = []
      window.__r2LongTasks = []
      window.__r2ContextLost = false
      window.__r2T0 = performance.now()
      let last = performance.now()
      const tick = (now) => {
        window.__r2Frames.push({ t: now - window.__r2T0, dt: now - last })
        last = now
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      try {
        const po = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            window.__r2LongTasks.push({
              startMs: e.startTime - window.__r2T0,
              durationMs: e.duration,
            })
          }
        })
        po.observe({ type: 'longtask', buffered: true })
      } catch {
        // Long Tasks 非対応環境では空のまま（未測定として扱う）
      }
      const attachContextLost = () => {
        const canvas = document.querySelector('canvas')
        if (canvas && !canvas.__r2Watched) {
          canvas.__r2Watched = true
          canvas.addEventListener('webglcontextlost', () => {
            window.__r2ContextLost = true
          })
        }
      }
      setInterval(attachContextLost, 1000)
    },
    { preset: settingsPreset, token: accountStub ? 'qa-stub-token' : (process.env.QA_TOKEN ?? '') },
  )

  if (accountStub) {
    await page.route('**/account-api/**', async (route) => {
      const u = new URL(route.request().url())
      const path = u.pathname.replace(/^.*\/account-api/, '')
      const json = (body) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) })
      if (path === '/me') {
        return json({ user: { userId: 'qa-user', playerName: 'QA', role: 'user', isAdmin: false, createdAt: 0 } })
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
          state: {
            settings,
            delivery: { coins: 0, completed: 0 },
            violations: {},
            progress: spawnPos ? { position: spawnPos } : {},
          },
          settingsUpdatedAt: 1,
        })
      }
      return json({})
    })
  }
  if (dataProxy) {
    run.notes.push('データは --data-proxy のルート差し替えで取得（Worker 経由は横取りできない。serve.mjs 推奨）')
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
  }

  run.phases.navigationStartMs = 0
  try {
    await page.goto(`${url.replace(/\/$/, '')}/play`, { waitUntil: 'domcontentloaded', timeout: loadTimeoutSec * 1000 })
    run.phases.domContentLoadedMs = elapsed()
  } catch (e) {
    run.notes.push(`navigation 失敗: ${maskText(e?.message ?? e, 200)}`)
  }

  let finalOutcomeAtMs = null
  let finalStartedAtMs = null
  let scenarioStarted = false
  let scenarioEndsAtMs = null
  let jumpResult = null
  const driveFrom = { pos: null }

  const finalOutcomeSeen = () => {
    for (const e of run.timeline.console) {
      if (parseFinalLoadingConsole(e.text)) return e.tMs
    }
    const samples = run.timeline.samples
    let sawActive = false
    for (const s of samples) {
      if (s.finalLoadingActive === true) sawActive = true
      else if (sawActive && s.finalLoadingActive === false) return s.tMs
    }
    return null
  }

  let sampleTimeouts = 0
  while (true) {
    let sample = null
    try {
      // メインスレッドが長時間塞がると evaluate が返らない。計測側が
      // 無期限に止まらないよう上限を付け、塞がり自体を記録する
      sample = await Promise.race([
        page.evaluate(sampleInPage),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('sample evaluate timeout (30s)')), 30000),
        ),
      ])
      sampleTimeouts = 0
    } catch (e) {
      sampleTimeouts++
      run.notes.push(`サンプル取得失敗 (${sampleTimeouts}回目): ${maskText(e?.message ?? e, 200)}`)
      if (sampleTimeouts >= 3 || elapsed() > loadTimeoutSec * 1000) break
      await page.waitForTimeout(1000).catch(() => {})
      continue
    }
    const tMs = elapsed()
    run.timeline.samples.push({ tMs, ...sample })
    if (sample.contextLost) run.contextLost = true
    // 初回表示 = プレイ画面が出た時点（読み込み表示が消えた時点）。
    // __game/__shutoko は初期化の早い段階で公開されるため、フックの有無では
    // 表示開始を判定できない
    if (run.firstDisplayMs == null && sample.hasGame && sample.canvas && !sample.loadingText) {
      run.firstDisplayMs = tMs
      run.phases.firstDisplayMs = tMs
    }
    if (!run.loadComplete && sample.hasGame && sample.canvas && !sample.loadingText) {
      run.loadComplete = true
      run.loadCompleteMs = tMs
      run.phases.loadCompleteMs = tMs
      if (weather !== 'clear') {
        await page
          .evaluate((w) => {
            const g = window.__game ?? window.__shutoko
            if (g) g.serverWeather = w
          }, weather)
          .catch(() => {})
      }
      run.conditions.webglRenderer = await page
        .evaluate(() => {
          const canvas = document.querySelector('canvas')
          const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
          if (!gl) return null
          const ext = gl.getExtension('WEBGL_debug_renderer_info')
          return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
        })
        .catch(() => null)
    }
    if (finalStartedAtMs == null && sample.finalLoadingActive === true) {
      finalStartedAtMs = tMs
      run.phases.finalLoadingStartMs = tMs
    }
    if (finalOutcomeAtMs == null) {
      finalOutcomeAtMs = finalOutcomeSeen()
      if (finalOutcomeAtMs != null) run.phases.finalLoadingEndMs = finalOutcomeAtMs
    }

    if (run.timeline.samples.length % 5 === 0) {
      const nonzero = WORK_SYSTEMS.filter(({ key }) => (sample.work?.[key] ?? 0) > 0)
        .map(({ key }) => `${key}=${sample.work[key]}`)
        .join(' ')
      console.error(
        `[r2-qa] t=${(tMs / 1000).toFixed(0)}s load=${run.loadComplete} finalActive=${sample.finalLoadingActive} workTotal(参考)=${totalWork(sample.work)} ${nonzero}`,
      )
    }

    // 最終処理の結末が出たらシナリオ観測へ（timeout でも観測は続けるが
    // 判定は timeout のまま。成功扱いにしない）
    if (finalOutcomeAtMs != null && !scenarioStarted) {
      scenarioStarted = true
      run.phases.scenarioStartMs = tMs
      scenarioEndsAtMs = tMs + observeSec * 1000
      driveFrom.pos = sample.playerPos
      if (scenario === 'drive') await page.keyboard.down('KeyW').catch(() => {})
      if (scenario === 'jump') {
        jumpResult = await page
          .evaluate(() => {
            const g = window.__game ?? window.__shutoko
            if (!g || typeof g.jumpTo !== 'function') {
              return { attempted: false, reason: '__game.jumpTo が呼べない' }
            }
            const startEdge = g.player?.hit?.edge
            if (!startEdge) return { attempted: false, reason: '自車の道路判定（player.hit.edge）がない' }
            let edge = startEdge
            let travelled = 0
            for (let i = 0; i < 200 && travelled < 1500; i++) {
              const nextId = edge.next?.[0]
              if (nextId == null) break
              const next = g.net?.edgeById?.(nextId)
              if (!next) break
              travelled += next.length ?? 0
              edge = next
            }
            const x = edge.pts?.[0]
            const z = edge.pts?.[2]
            if (!Number.isFinite(x) || !Number.isFinite(z)) {
              return { attempted: false, reason: 'ジャンプ先エッジの座標が取れない' }
            }
            const from = { x: Math.round(g.player.position.x), z: Math.round(g.player.position.z) }
            g.jumpTo({ edgeId: edge.id, s: (edge.length ?? 2) / 2, x, z, name: 'r2-qa-jump' }, true)
            return { attempted: true, from, target: { x: Math.round(x), z: Math.round(z) }, routeMeters: Math.round(travelled) }
          })
          .catch((e) => ({ attempted: false, reason: String(e).slice(0, 200) }))
      }
    }
    if (scenarioStarted && tMs >= scenarioEndsAtMs) {
      if (scenario === 'drive') await page.keyboard.up('KeyW').catch(() => {})
      run.phases.scenarioEndMs = tMs
      const to = sample.playerPos
      run.scenarioResult = {
        scenario,
        observeSec,
        from: driveFrom.pos,
        to,
        movedMeters:
          driveFrom.pos && to ? Math.round(Math.hypot(to.x - driveFrom.pos.x, to.z - driveFrom.pos.z)) : null,
        ...(scenario === 'jump' ? { jump: jumpResult } : {}),
      }
      break
    }

    if (!run.loadComplete && tMs > loadTimeoutSec * 1000) {
      run.notes.push(`読み込みが ${loadTimeoutSec} 秒で完了しなかった（最終サンプル: loading=${sample.loadingText} ${sample.loadingPercent}）`)
      break
    }
    const finalDeadlineBase = finalStartedAtMs ?? run.loadCompleteMs
    if (finalOutcomeAtMs == null && finalDeadlineBase != null && tMs > finalDeadlineBase + finalObserveSec * 1000) {
      run.observationTimedOut = true
      run.notes.push(
        `最終処理の結末が観測上限（開始から${finalObserveSec}秒）までに出なかった。製品側の60秒打ち切りとは別に timeout として記録する`,
      )
      break
    }
    if (sample.path?.startsWith('/account')) {
      run.notes.push('アカウント画面へリダイレクトされた（ログイン必須。account スタブの可否を確認）')
      break
    }
    await page.waitForTimeout(1000)
  }

  // フレーム・Long Tasks の回収
  const measured = await Promise.race([
    page.evaluate(() => ({
      frames: window.__r2Frames ?? [],
      longTasks: window.__r2LongTasks ?? [],
      contextLost: window.__r2ContextLost === true,
    })),
    new Promise((_, reject) => setTimeout(() => reject(new Error('final evaluate timeout')), 30000)),
  ]).catch((e) => {
    run.notes.push(`フレーム回収失敗: ${maskText(e?.message ?? e, 200)}`)
    return { frames: [], longTasks: [], contextLost: false }
  })
  if (measured.contextLost) run.contextLost = true
  // ページ内 performance.now 基準と Node 側 elapsed のずれは navigation 前後の
  // 数十ms程度。段階分けの境界としてだけ使う
  const frameDts = measured.frames.map((f) => f.dt)
  run.frames = summarizeFrameTimes(frameDts)
  if (finalOutcomeAtMs != null) {
    run.framesAfterFinal = summarizeFrameTimes(
      measured.frames.filter((f) => f.t >= finalOutcomeAtMs).map((f) => f.dt),
    )
  }
  const bySecond = new Map()
  for (const f of measured.frames) {
    const sec = Math.floor(f.t / 1000)
    if (!bySecond.has(sec)) bySecond.set(sec, [])
    bySecond.get(sec).push(f.dt)
  }
  run.timeline.framesBySecond = [...bySecond.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([sec, dts]) => {
      const s = summarizeFrameTimes(dts)
      return { sec, samples: s.samples, medianMs: s.medianMs, p95Ms: s.p95Ms, maxMs: s.maxMs, over50ms: s.longFrames.over50ms }
    })
  if (keepFrames) run.timeline.frameTimesMs = frameDts
  run.timeline.longTasks = measured.longTasks
    .map((t) => ({ startMs: Math.round(t.startMs), durationMs: Math.round(t.durationMs) }))
    .sort((a, b) => a.startMs - b.startMs)

  await Promise.race([Promise.all(sizePromises), new Promise((r) => setTimeout(r, 5000))])
  run.network.bySecond = [...networkBySecond.values()].sort((a, b) => a.sec - b.sec)

  if (shotPath) {
    try {
      await page.screenshot({ path: shotPath, type: 'png', timeout: 60000 })
      run.notes.push(`スクリーンショット: ${shotPath}`)
    } catch (e) {
      run.notes.push(`スクリーンショット取得失敗: ${maskText(e?.message ?? e, 200)}`)
    }
  }

  // 実際の開始地点（スポーン後の最初の自車位置）。同地点比較の裏取り用
  run.conditions.spawnPos =
    run.timeline.samples.find((s) => s.playerPos)?.playerPos ?? null
  run.outcome = classifyOutcome(run)
  run.phases.totalMs = elapsed()
  await page.close().catch(() => {})
  if (!sharedContext) await context.close().catch(() => {})
  return run
}

const { chromium } = await loadPlaywright()
const launchArgs = ['--autoplay-policy=no-user-gesture-required']
if (swiftshader) launchArgs.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader')
const proxyUrl = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? ''
const browser = await chromium.launch({
  headless: true,
  args: launchArgs,
  ...(process.env.QA_CHROMIUM_PATH ? { executablePath: process.env.QA_CHROMIUM_PATH } : {}),
  ...(args.includes('--proxy-from-env') && proxyUrl
    ? { proxy: { server: proxyUrl, bypass: 'localhost,127.0.0.1' } }
    : {}),
})

const runs = []
let sharedContext = null
if (cacheMode === 'warm') {
  // ウォーム: 同じ context を使い回し、HTTP キャッシュ・Service Worker を残す
  sharedContext = await browser.newContext({ viewport: { width: vw, height: vh } })
}
for (let i = 0; i < runsWanted; i++) {
  console.error(`[r2-qa] run ${i + 1}/${runsWanted} scenario=${scenario} cache=${cacheMode} quality=${quality} viewport=${vw}x${vh}`)
  runs.push(await runOnce(browser, sharedContext, i))
  const r = runs[runs.length - 1]
  console.error(
    `[r2-qa] run ${i + 1} status=${r.outcome.status} firstDisplay=${r.firstDisplayMs}ms final=${r.outcome.finalLoadingMs}ms remaining=${r.outcome.remainingAtEnd} p95=${r.frames?.p95Ms}ms renderer=${r.conditions.webglRenderer}`,
  )
}
if (sharedContext) await sharedContext.close().catch(() => {})
await browser.close().catch(() => {})

const output = { schema: 'r2-qa/1', generatedAt: new Date().toISOString(), runs }
if (outPath) {
  writeFileSync(outPath, JSON.stringify(output, null, 2))
  console.log(`結果を書きました: ${outPath}（${runs.length} run）`)
} else {
  console.log(JSON.stringify(output, null, 2))
}
process.exit(worstExitCode(runs))
