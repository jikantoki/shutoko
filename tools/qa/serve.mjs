#!/usr/bin/env node
/**
 * QA 用静的サーバー。ビルド成果物（apps/client/dist）を配信し、
 * /data/* だけ指定したデータ取得先へ中継する。
 *
 * なぜ必要か: 道路ネットワーク等の取得は Web Worker からも行われ、
 * ブラウザ自動化のルート差し替え（page.route）では Worker の要求を
 * 横取りできない。サーバー側で中継すれば Worker 経由も同じ取得先になる。
 * ローカルビルド＋本番データで検証したいときに使う（QA 専用）。
 *
 * 使い方:
 *   node tools/qa/serve.mjs [--port 4173] [--root apps/client/dist]
 *        [--data-proxy https://shutoko.enoki.xyz/data]
 * --data-proxy を付けない場合は dist 内の data をそのまま配信する。
 */
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const port = Number(opt('--port', '4173'))
const root = join(here, '..', '..', opt('--root', 'apps/client/dist'))
const dataProxy = opt('--data-proxy', '').replace(/\/$/, '')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
}

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', 'http://localhost')
  const path = decodeURIComponent(u.pathname)

  if (dataProxy && path.startsWith('/data/')) {
    const target = `${dataProxy}${path.slice('/data'.length)}${u.search}`
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const upstream = await fetch(target)
        if (upstream.ok) {
          const body = Buffer.from(await upstream.arrayBuffer())
          res.writeHead(200, {
            'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
            'content-length': body.length,
          })
          return res.end(body)
        }
      } catch {
        // 再試行する（取得先が一時的に 421 等を返すことがある）
      }
    }
    res.writeHead(502)
    return res.end('data-proxy failed')
  }

  // 静的配信。存在しないパスは SPA として index.html を返す（/play 等）
  const filePath = normalize(join(root, path))
  if (filePath.startsWith(root) && existsSync(filePath) && statSync(filePath).isFile()) {
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' })
    return createReadStream(filePath).pipe(res)
  }
  if (path.startsWith('/data/') || path.startsWith('/assets/')) {
    // データ・資産の欠落を HTML で誤魔化さない（magic 不一致の原因究明を難しくするため）
    res.writeHead(404)
    return res.end('not found')
  }
  res.writeHead(200, { 'content-type': MIME['.html'] })
  return createReadStream(join(root, 'index.html')).pipe(res)
})

server.listen(port, () => {
  console.log(`QA serve: http://localhost:${port} root=${root}${dataProxy ? ` data-proxy=${dataProxy}` : ''}`)
})
