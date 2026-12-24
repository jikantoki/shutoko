/**
 * QA 用のローカルサーバー。127.0.0.1 だけで待ち受ける。
 *
 * - ビルド成果物（dist）と、リポジトリの地図データをそのまま配信する（コピーしない）
 * - アカウントAPIは合成アカウントだけのメモリ内スタブ。本番へは一切つながない
 * - 交通: オフライン用の network.bin を、測定範囲だけに切り出したものへ差し替えられる
 * - Worker の乱数を固定できる（交通の並びを毎回同じにする。ページ側は probe.mjs が固定する）
 * - 送ったバイト数をサーバー側で数える（ページからは見えない Worker の取得も含む）
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomInt, randomUUID } from 'node:crypto'
import { extname, join, normalize, sep } from 'node:path'

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream', '.glb': 'model/gltf-binary',
}

/** 乱数固定（mulberry32）。Worker の先頭に足す */
const seedPrelude = (seed) =>
  `(()=>{let a=${seed >>> 0};Math.random=()=>{a=(a+0x6D2B79F5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296}})();\n`

const inside = (root, path) => {
  const p = normalize(join(root, path))
  return p.startsWith(normalize(root) + sep) ? p : null
}

/** 合成テストアカウント。値は起動ごとに作り、結果には書かない */
export function createAccount() {
  return { userId: 'qa-local-driver', password: `qa-${randomUUID()}`, token: `qa-${randomUUID()}`, code: String(randomInt(100000, 1000000)) }
}

export async function startServer({ dist, dataDir, port = 0, traffic = {}, seed = null, account = createAccount() }) {
  const state = {
    settings: {}, position: null, networkFile: traffic.networkFile ?? null, trafficMode: traffic.mode ?? 'full',
    bytes: 0, requests: 0, dataBytes: 0, statuses: {}, logins: 0, faults: null,
  }
  const count = (res, path, size, status) => {
    state.requests++
    state.bytes += size
    if (path.startsWith('/data/')) state.dataBytes += size
    if (status >= 400) state.statuses[`${status} ${path}`] = (state.statuses[`${status} ${path}`] ?? 0) + 1
  }
  const sendFile = (req, res, path, file, cache) => {
    const st = statSync(file)
    const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`
    const head = { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', etag, 'cache-control': cache }
    if (req.headers['if-none-match'] === etag) {
      count(res, path, 0, 304)
      res.writeHead(304, head)
      return res.end()
    }
    count(res, path, st.size, 200)
    res.writeHead(200, { ...head, 'content-length': st.size })
    const s = createReadStream(file)
    s.on('error', () => res.destroy())
    return s.pipe(res)
  }
  const sendText = (res, path, status, body, type = 'text/plain; charset=utf-8') => {
    const b = Buffer.from(body)
    count(res, path, b.length, status)
    res.writeHead(status, { 'content-type': type, 'content-length': b.length, 'cache-control': 'no-store' })
    res.end(b)
  }

  const accountApi = async (req, res, path) => {
    const json = (status, body) => sendText(res, path, status, JSON.stringify(body), 'application/json')
    const chunks = []
    for await (const c of req) chunks.push(c)
    let body = {}
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { /* 空として扱う */ }
    const user = { userId: account.userId, playerName: 'QA', role: 'user', isAdmin: false, createdAt: 0 }
    const saved = () => ({
      settings: { ...state.settings, playerName: 'QA' },
      delivery: { coins: 100000, completed: 0 }, violations: {},
      progress: { odometerKm: 0, fuel: 0.82, ...(state.position ? { position: state.position } : {}) },
    })
    // 本番と同じ2段階（パスワード → メールの6桁コード）。コードは合成アカウント専用の固定値
    if (path === '/account-api/auth/login' || path === '/account-api/auth/login/otp') {
      if (body.userId !== account.userId || (body.password !== undefined && body.password !== account.password)) {
        return json(401, { ok: false, error: 'ログインIDかパスワードが違います' })
      }
      if (path.endsWith('/login')) {
        return json(200, { ok: true, needsMailAddress: false, mailHint: 'q***@example.invalid', expiresInSec: 600, resendAfterSec: 60 })
      }
      if (String(body.code ?? body.otp ?? '').replace(/\D/g, '') !== account.code) return json(401, { ok: false, error: '確認コードが違います' })
      state.logins++
      return json(200, { ok: true, token: account.token, user })
    }
    if (req.headers.authorization !== `Bearer ${account.token}`) return json(401, { ok: false, error: 'ログインが必要です' })
    if (path === '/account-api/me') return json(200, { ok: true, user })
    if (path === '/account-api/me/settings' && req.method === 'PUT') state.settings = { ...state.settings, ...(body.settings ?? {}) }
    if (path === '/account-api/me/state' || path === '/account-api/me/settings') {
      return json(200, { ok: true, state: saved(), settingsUpdatedAt: 1 })
    }
    // 位置の保存は受け取るだけ。開始地点は QA 側が決めるので書き戻さない
    return json(200, { ok: true })
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) sendText(res, '?', 500, 'qa server error'); else res.destroy() })
  })
  async function handle(req, res) {
    let path
    try { path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname) } catch { return sendText(res, '?', 400, 'bad url') }
    if (path.startsWith('/account-api/')) return accountApi(req, res, path)
    if (path === '/__qa/blank') return sendText(res, path, 200, '<!doctype html><title>qa</title><canvas></canvas>', MIME['.html'])
    // 判定ロジックの自己診断用。「通信エラー」等を本当に起こして確かめる
    if (state.faults?.some((f) => path.includes(f))) return sendText(res, path, 503, 'qa fault injection')
    if (path === '/data/road/network.bin' || path === '/data/road/network.json') {
      if (state.trafficMode === 'none') return sendText(res, path, 404, 'traffic disabled for QA')
      if (state.networkFile && path.endsWith('.bin')) return sendFile(req, res, path, state.networkFile, 'no-cache')
    }
    if (path.startsWith('/data/')) {
      const f = inside(dataDir, path.slice('/data/'.length))
      if (f && existsSync(f) && statSync(f).isFile()) return sendFile(req, res, path, f, 'public, max-age=86400')
      return sendText(res, path, 404, 'not found')
    }
    const f = inside(dist, path)
    if (f && existsSync(f) && statSync(f).isFile()) {
      if (seed !== null && /simWorker.*\.js$/.test(path)) return sendText(res, path, 200, seedPrelude(seed) + readFileSync(f, 'utf8'), MIME['.js'])
      return sendFile(req, res, path, f, path.startsWith('/assets/') && !extname(path).match(/glb|png|webp/) ? 'public, max-age=31536000, immutable' : 'no-cache')
    }
    if (path.startsWith('/assets/')) return sendText(res, path, 404, 'not found')
    return sendFile(req, res, path, join(dist, 'index.html'), 'no-cache')
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}`, account, state,
    counters: () => ({ requests: state.requests, bytes: state.bytes, dataBytes: state.dataBytes, statuses: { ...state.statuses } }),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()) }),
  }
}
