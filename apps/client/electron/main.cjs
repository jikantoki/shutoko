/**
 * Windows 版（Electron）の起動ファイル。
 *
 * - 開発時: ELECTRON_DEV_URL（http://localhost:5173）を開く
 * - 製品版: dist/ の中身を app://game/ として配信して開く（トップページは /settings に転送される）
 *   （file:// だと fetch や Web Worker が使えないため、独自のスキームを使う）
 */
const { app, BrowserWindow, protocol, net } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const os = require('node:os')

// Windows版はブラウザと違い、レンダラーの V8 ヒープ上限を起動前に広げられる。
// 実メモリの約35%を上限にし、4GB以下には下げない・8GBで頭打ちにする。
// 低メモリ機では既定のままにし、常駐量の自動調整（memoryGuard.ts）に任せる。
try {
  const totalMb = Math.floor(os.totalmem() / (1024 * 1024))
  const heapMb = Math.min(8192, Math.floor(totalMb * 0.35))
  if (heapMb > 4096) {
    app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${heapMb}`)
  }
} catch {
  // メモリ量が取れない環境では既定の上限で起動する
}

const DIST = path.join(__dirname, '..', 'dist')

// secure: true が無いと app://game/ は安全な接続（セキュアコンテキスト）と
// 見なされず、AudioWorklet が使えない。エンジン音は物理モデル
// （vehicles/engineWorklet.ts）を読めず、従来の波形ループの音に落ちてしまう
// （Web 版・スマホアプリ版と音が変わる）。中身は同梱 dist/ の配信だけなので
// https と同じ扱いにしてよい
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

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

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    backgroundColor: '#05070f',
    autoHideMenuBar: true,
    title: 'Shutoko Drive',
    icon: windowIcon(),
  })
  // 真っ黒・読み込み失敗の切り分け用に F12 / Ctrl+Shift+I で開発者ツールを開けるようにする
  // （メニューバーは隠しているため、既定のショートカットが効かない）
  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return
    const devToolsKey =
      input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')
    if (devToolsKey) win.webContents.toggleDevTools()
  })
  const devUrl = process.env.ELECTRON_DEV_URL
  if (devUrl) win.loadURL(devUrl)
  else win.loadURL('app://game/index.html')
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const url = new URL(req.url)
    let p = decodeURIComponent(url.pathname)
    if (p === '/' || p === '') p = '/index.html'
    let file = path.normalize(path.join(DIST, p))
    if (!file.startsWith(DIST)) return new Response('forbidden', { status: 403 })
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // データ・素材・拡張子のあるファイルの欠落は 404 にする。index.html を
      // 200 で返すと、欠落が HTML として読み込まれて失敗が見えなくなる
      if (p.startsWith('/data/') || p.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(p)) {
        return new Response('not found', { status: 404 })
      }
      // /settings や /play のようなページは index.html を返す（画面の切り替えは Vue が行う）
      file = path.join(DIST, 'index.html')
    }
    return net.fetch(pathToFileURL(file).toString())
  })
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
