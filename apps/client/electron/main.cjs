/**
 * Windows 版（Electron）の起動ファイル。
 *
 * - 開発時: ELECTRON_DEV_URL（http://localhost:5173）を開く
 * - 製品版: dist/ の中身を app://game/ として配信して開く（トップページは /settings に転送される）
 *   （file:// だと fetch や Web Worker が使えないため、独自のスキームを使う）
 *
 * ネイティブ性能・安定性の要点（詳細は docs/r2-muse-native.md）:
 * - V8 ポインタ圧縮のため JS ヒープは約4GBケージが上限。搭載RAM別に
 *   実効のある上限を明示し（低RAM機では既定任せにせず下げる）、
 *   余分な RAM は外部メモリ・GPU・別プロセスで使う前提にする
 * - contextIsolation / sandbox を明示し、preload の安全な API だけ公開
 * - レンダラー/GPU プロセスの異常終了を検出して復旧・記録する
 * - app:// 配信は Range（部分読み込み）対応で巨大バイナリを分割取得できる
 * GPU 起動フラグは根拠なく追加しない（ハードウェアアクセラレーションは
 * 既定有効。無効化も強制有効化もしない）。
 */
const {
  app,
  BrowserWindow,
  protocol,
  ipcMain,
  shell,
  screen,
  powerMonitor,
  utilityProcess,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const v8 = require('node:v8')
const {
  profileForTotalMemory,
  classifyGpuFeatureStatus,
  memoryPressureLevel,
  parseRangeHeader,
  isAllowedSenderUrl,
  sanitizeWindowBounds,
} = require('./nativeProfile.cjs')
const { createCacheStore } = require('./cacheStore.cjs')

const DEV_URL = process.env.ELECTRON_DEV_URL || null
const PROFILE = profileForTotalMemory(os.totalmem(), os.cpus().length)

// レンダラー（とメイン）の V8 old-space 上限。4096 超はポインタ圧縮
// ケージで頭打ちになり無意味なため、プロファイル側で上限済み。
// 低RAM機では既定（約4GB）より下げ、システム圧迫で落ちる前に
// memoryGuard 側の劣化が効くようにする。app ready 前に設定必須。
app.commandLine.appendSwitch('js-flags', PROFILE.jsFlags)

const DIST = path.join(__dirname, '..', 'dist')
const DIST_ABS = path.resolve(DIST)

// secure: true が無いと app://game/ は安全な接続（セキュアコンテキスト）と
// 見なされず、AudioWorklet が使えない。エンジン音は物理モデル
// （vehicles/engineWorklet.ts）を読めず、従来の波形ループの音に落ちてしまう
// （Web 版・スマホアプリ版と音が変わる）。中身は同梱 dist/ の配信だけなので
// https と同じ扱いにしてよい
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

let mainWindow = null
let cacheStore = null
let gpuInfoCache = null
let lastPressureLevel = 'normal'
let pressureTimer = null
const rendererCrashTimes = []

function logNative(...args) {
  // 診断ログ。アカウント情報・セーブデータ・ファイル内容は出さない
  console.log('[shutoko-native]', ...args)
}

function sendEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shutoko-native:event', payload)
  }
}

function windowIcon() {
  // タスクバー等のウィンドウアイコン。製品版の実行ファイル自体のアイコンは
  // electron-builder が build/icon.png（tools/icons/make_icons.py で生成）から
  // 埋め込むが、開発時や未パッケージ実行ではここで指定しないと既定の
  // Electron アイコンになる。製品版のパッケージには build/ が入らないため、
  // dist/ にコピーされた PWA アイコンも候補にする
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(DIST, 'icons', 'icon-512.png'),
    path.join(__dirname, '..', 'public', 'icons', 'icon-512.png'),
  ]
  return candidates.find((p) => fs.existsSync(p))
}

function boundsFile() {
  return path.join(app.getPath('userData'), 'window-bounds.json')
}

function loadWindowBounds() {
  try {
    const raw = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'))
    const displays = screen.getAllDisplays().map((d) => d.workArea)
    return sanitizeWindowBounds(raw, displays)
  } catch {
    return null
  }
}

function saveWindowBounds(win) {
  try {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    fs.writeFileSync(boundsFile(), JSON.stringify(win.getBounds()))
  } catch {
    // 保存できなくても起動には影響しない
  }
}

function createWindow() {
  const saved = loadWindowBounds()
  const win = new BrowserWindow({
    width: saved?.width ?? 1600,
    height: saved?.height ?? 900,
    ...(saved?.x !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 800,
    minHeight: 500,
    show: false,
    backgroundColor: '#05070f',
    autoHideMenuBar: true,
    title: 'Shutoko Drive',
    icon: windowIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // スペルチェック辞書の常駐を避ける（ゲーム画面では不要）
      spellcheck: false,
      // バックグラウンド時のタイマー/rAF 間引きは既定のまま。
      // 無効化すると最小化中も描画し続けて発熱・消費電力が増えるため
      backgroundThrottling: true,
    },
  })
  mainWindow = win

  win.once('ready-to-show', () => win.show())
  let boundsTimer = null
  const queueSaveBounds = () => {
    clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => saveWindowBounds(win), 500)
  }
  win.on('resize', queueSaveBounds)
  win.on('move', queueSaveBounds)
  win.on('close', () => saveWindowBounds(win))
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  // 真っ黒・読み込み失敗の切り分け用に F12 / Ctrl+Shift+I で開発者ツールを開けるようにする
  // （メニューバーは隠しているため、既定のショートカットが効かない）
  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return
    const devToolsKey =
      input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')
    if (devToolsKey) win.webContents.toggleDevTools()
  })

  // 自アプリ外への遷移・新規ウィンドウを止める。外部 https は既定ブラウザへ
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedSenderUrl(url, DEV_URL)) event.preventDefault()
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // 権限要求は既定で拒否（カメラ・マイク・位置情報等は使わない）。
  // フルスクリーンは権限 API を通らないため影響しない
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))

  // レンダラー異常終了（OOM / クラッシュ）からの復旧。
  // 短時間に繰り返す場合は再読み込みループを避けて止め、ログに残す。
  // セーブデータは localStorage / サーバー側にあり、再読み込みで壊れない
  win.webContents.on('render-process-gone', (_event, details) => {
    logNative('render-process-gone', details.reason, `exitCode=${details.exitCode}`)
    const now = Date.now()
    while (rendererCrashTimes.length && now - rendererCrashTimes[0] > 5 * 60 * 1000) {
      rendererCrashTimes.shift()
    }
    rendererCrashTimes.push(now)
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    if (rendererCrashTimes.length > 3) {
      logNative('renderer crash loop: reload stopped after 3 crashes in 5min')
      return
    }
    const delay = Math.min(5000, 500 * 2 ** (rendererCrashTimes.length - 1))
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload()
    }, delay)
  })
  win.on('unresponsive', () => logNative('window unresponsive'))
  win.on('responsive', () => logNative('window responsive again'))

  if (DEV_URL) win.loadURL(DEV_URL)
  else win.loadURL('app://game/index.html')
  return win
}

// ---- app:// 配信（Range 対応・ストリーミング） ----

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.gz': 'application/gzip',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function serveDistFile(req) {
  const url = new URL(req.url)
  let p = decodeURIComponent(url.pathname)
  if (p === '/' || p === '') p = '/index.html'
  let file = path.resolve(DIST_ABS, `.${p}`)
  // DIST の接頭辞一致だけでは dist2 等へ抜けられるため区切りまで見る
  if (file !== DIST_ABS && !file.startsWith(DIST_ABS + path.sep)) {
    return new Response('forbidden', { status: 403 })
  }
  let stat = null
  try {
    stat = fs.statSync(file)
    if (stat.isDirectory()) stat = null
  } catch {
    stat = null
  }
  if (!stat) {
    // データ・素材・拡張子のあるファイルの欠落は 404 にする。index.html を
    // 200 で返すと、欠落が HTML として読み込まれて失敗が見えなくなる
    if (p.startsWith('/data/') || p.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(p)) {
      return new Response('not found', { status: 404 })
    }
    // /settings や /play のようなページは index.html を返す（画面の切り替えは Vue が行う）
    file = path.join(DIST_ABS, 'index.html')
    try {
      stat = fs.statSync(file)
    } catch {
      return new Response('not found', { status: 404 })
    }
  }

  const ext = path.extname(file).toLowerCase()
  const headers = {
    'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
    'accept-ranges': 'bytes',
    etag: `"${stat.size}-${Math.floor(stat.mtimeMs)}"`,
    // 同梱ファイルはアプリ更新で丸ごと入れ替わる。HTML だけ再検証させ、
    // データ・素材は長期キャッシュで再読み込みを速くする
    'cache-control':
      ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  }
  if (req.headers.get('if-none-match') === headers.etag) {
    return new Response(null, { status: 304, headers })
  }

  const range = parseRangeHeader(req.headers.get('range'), stat.size)
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'content-range': `bytes */${stat.size}` },
    })
  }
  const start = range ? range.start : 0
  const end = range ? range.end : stat.size - 1
  headers['content-length'] = String(Math.max(0, end - start + 1))
  if (range) headers['content-range'] = `bytes ${start}-${end}/${stat.size}`
  if (req.method === 'HEAD' || stat.size === 0) {
    return new Response(null, { status: range ? 206 : 200, headers })
  }
  // 巨大バイナリも全量をメモリに載せずストリームで返す
  const stream = fs.createReadStream(file, { start, end })
  return new Response(stream, { status: range ? 206 : 200, headers })
}

// ---- ネイティブ連携 IPC ----

function assertSender(event) {
  const url = event.senderFrame?.url ?? ''
  if (!mainWindow || event.sender !== mainWindow.webContents || !isAllowedSenderUrl(url, DEV_URL)) {
    throw new Error('forbidden sender')
  }
}

function processMetrics() {
  // app.getAppMetrics: Browser(メイン)/Tab(レンダラー)/GPU/Utility 等。
  // workingSetSize は KB 単位
  const byType = {}
  for (const m of app.getAppMetrics()) {
    const t = m.type || 'Unknown'
    byType[t] = (byType[t] ?? 0) + (m.memory?.workingSetSize ?? 0) * 1024
  }
  return byType
}

function memorySnapshot() {
  const total = os.totalmem()
  const free = os.freemem()
  const heap = v8.getHeapStatistics()
  const main = process.memoryUsage()
  return {
    totalMemoryBytes: total,
    freeMemoryBytes: free,
    freeRatio: total > 0 ? free / total : null,
    profile: PROFILE,
    mainProcess: {
      rssBytes: main.rss,
      heapUsedBytes: main.heapUsed,
      heapTotalBytes: main.heapTotal,
      externalBytes: main.external,
      arrayBuffersBytes: main.arrayBuffers,
      heapSizeLimitBytes: heap.heap_size_limit,
    },
    processesBytes: processMetrics(),
    pressureLevel: memoryPressureLevel({ freeRatio: total > 0 ? free / total : null }),
  }
}

async function gpuSnapshot() {
  const featureStatus = classifyGpuFeatureStatus(app.getGPUFeatureStatus())
  if (!gpuInfoCache) {
    try {
      const info = await app.getGPUInfo('basic')
      // 個人を特定する情報は含めない。GPU 名とドライバ版のみ
      gpuInfoCache = {
        auxAttributes: {
          glRenderer: info?.auxAttributes?.glRenderer ?? null,
          glVendor: info?.auxAttributes?.glVendor ?? null,
          glVersion: info?.auxAttributes?.glVersion ?? null,
        },
        gpuDevice: (info?.gpuDevice ?? []).map((d) => ({
          vendorId: d.vendorId ?? null,
          deviceId: d.deviceId ?? null,
          active: d.active ?? null,
        })),
      }
    } catch {
      gpuInfoCache = null
    }
  }
  return { featureStatus, info: gpuInfoCache }
}

// utilityProcess は必要時に1つだけ起動し、終わったら落とす
let utilityChild = null
let utilitySeq = 0
const utilityPending = new Map()

function runUtilityTask(type, key, outKey) {
  return new Promise((resolve, reject) => {
    if (!utilityChild) {
      utilityChild = utilityProcess.fork(path.join(__dirname, 'utilityWorker.cjs'), [], {
        serviceName: 'shutoko-native-utility',
      })
      utilityChild.on('message', (msg) => {
        const pending = utilityPending.get(msg?.id)
        if (!pending) return
        utilityPending.delete(msg.id)
        clearTimeout(pending.timer)
        if (msg.ok) pending.resolve(msg)
        else pending.reject(new Error(msg.error || 'utility task failed'))
        if (utilityPending.size === 0 && utilityChild) {
          utilityChild.kill()
          utilityChild = null
        }
      })
      utilityChild.on('exit', (code) => {
        // utility の OOM はここに exit として現れ、アプリは落ちない
        logNative('utility process exited', `code=${code}`)
        for (const pending of utilityPending.values()) {
          clearTimeout(pending.timer)
          pending.reject(new Error(`utility process exited (${code})`))
        }
        utilityPending.clear()
        utilityChild = null
      })
    }
    const id = ++utilitySeq
    const timer = setTimeout(() => {
      utilityPending.delete(id)
      reject(new Error('utility task timeout'))
    }, 120 * 1000)
    utilityPending.set(id, { resolve, reject, timer })
    utilityChild.postMessage({ id, type, root: cacheStore.root, key, outKey })
  })
}

function registerIpc() {
  ipcMain.handle('shutoko-native:get-info', async (event) => {
    assertSender(event)
    return {
      version: 1,
      platform: process.platform,
      arch: process.arch,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        v8: process.versions.v8,
        node: process.versions.node,
      },
      cpuCount: os.cpus().length,
      totalMemoryBytes: os.totalmem(),
      profile: PROFILE,
      hardwareAccelerationEnabled: app.isHardwareAccelerationEnabled(),
      gpu: await gpuSnapshot(),
      displays: screen.getAllDisplays().map((d) => ({
        width: d.size.width,
        height: d.size.height,
        scaleFactor: d.scaleFactor,
        // 高リフレッシュレート対応の判定材料（実測 fps はレンダラー側）
        displayFrequency: d.displayFrequency ?? null,
      })),
    }
  })
  ipcMain.handle('shutoko-native:get-memory', (event) => {
    assertSender(event)
    return memorySnapshot()
  })
  ipcMain.handle('shutoko-native:cache-stat', (event, key) => {
    assertSender(event)
    return cacheStore.stat(key)
  })
  ipcMain.handle('shutoko-native:cache-read', (event, key, offset, length) => {
    assertSender(event)
    return cacheStore.readRange(key, offset, length)
  })
  ipcMain.handle('shutoko-native:cache-write', (event, key, offset, data, truncate) => {
    assertSender(event)
    return cacheStore.writeChunk(key, offset, data, { truncate: truncate === true })
  })
  ipcMain.handle('shutoko-native:cache-remove', (event, key) => {
    assertSender(event)
    return cacheStore.remove(key)
  })
  ipcMain.handle('shutoko-native:utility-sha256', (event, key) => {
    assertSender(event)
    return runUtilityTask('sha256', key)
  })
  ipcMain.handle('shutoko-native:utility-gunzip', (event, key, outKey) => {
    assertSender(event)
    return runUtilityTask('gunzip', key, outKey)
  })
}

// ---- 起動 ----

// 二重起動でキャッシュ・セーブを競合させない
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    cacheStore = createCacheStore({
      root: path.join(app.getPath('userData'), 'native-cache'),
      quotaBytes: PROFILE.cacheQuotaMb * 1024 * 1024,
      maxFileBytes: PROFILE.maxCacheFileMb * 1024 * 1024,
    })
    protocol.handle('app', serveDistFile)
    registerIpc()
    createWindow()

    const gpu = await gpuSnapshot()
    logNative(
      `profile=${PROFILE.tier} heapOldSpace=${PROFILE.heapOldSpaceMb}MB ` +
        `totalRAM=${PROFILE.totalMb}MB electron=${process.versions.electron} ` +
        `chrome=${process.versions.chrome} v8=${process.versions.v8}`,
    )
    if (gpu.featureStatus.softwareWebgl || gpu.featureStatus.softwareCompositing) {
      logNative('WARNING software rendering detected', JSON.stringify(gpu.featureStatus))
      sendEvent({ type: 'gpu-software-rendering', ...gpu.featureStatus })
    }

    // メモリ圧迫の変化だけをレンダラーへ通知（ポーリング自体は軽量）
    pressureTimer = setInterval(() => {
      const total = os.totalmem()
      const level = memoryPressureLevel({ freeRatio: total > 0 ? os.freemem() / total : null })
      if (level !== lastPressureLevel) {
        lastPressureLevel = level
        logNative('memory pressure', level)
        sendEvent({ type: 'memory-pressure', level })
      }
    }, 15 * 1000)
    pressureTimer.unref?.()

    powerMonitor.on('suspend', () => sendEvent({ type: 'suspend' }))
    powerMonitor.on('resume', () => {
      // 復帰直後は GPU コンテキストが失われている場合があるため通知する
      gpuInfoCache = null
      sendEvent({ type: 'resume' })
    })
    powerMonitor.on('lock-screen', () => sendEvent({ type: 'lock-screen' }))
    powerMonitor.on('unlock-screen', () => sendEvent({ type: 'unlock-screen' }))

    app.on('child-process-gone', (_event, details) => {
      // 自分で落とした utilityProcess の終了は異常ではないので通知しない
      if (details.type === 'Utility' && details.reason === 'killed') return
      logNative('child-process-gone', details.type, details.reason, `exitCode=${details.exitCode}`)
      sendEvent({ type: 'child-process-gone', processType: details.type, reason: details.reason })
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', () => {
    if (pressureTimer) clearInterval(pressureTimer)
    if (utilityChild) utilityChild.kill()
  })
}
