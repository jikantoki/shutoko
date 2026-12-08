/**
 * Windows 版（Electron）の起動ファイル。
 *
 * - 開発時: ELECTRON_DEV_URL（http://localhost:5173）を開く
 * - 製品版: dist/ の中身を app://game/ として配信して開く
 *   （file:// だと fetch や Web Worker が使えないため、独自のスキームを使う）
 */
const { app, BrowserWindow, protocol, net } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const DIST = path.join(__dirname, '..', 'dist')

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    backgroundColor: '#05070f',
    autoHideMenuBar: true,
    title: 'Shutoko Drive',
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
    const file = path.normalize(path.join(DIST, p))
    if (!file.startsWith(DIST)) return new Response('forbidden', { status: 403 })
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
