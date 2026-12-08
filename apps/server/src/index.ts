/**
 * ゲームサーバー
 *
 * - MOB の交通シミュレーションを 10回/秒 で進める
 * - 各プレイヤーの周り（半径 RADIUS m）の車だけをバイナリで送る
 * - プレイヤーどうしの位置・ナンバーを JSON で配る
 * - ビルド済みのクライアント（apps/client/dist）とデータも配信する（ブラウザで遊べる）
 *
 * 環境変数
 *   PORT           待ち受けポート（既定 8787）
 *   STATIC_DIR     クライアントのビルド結果（既定 ../client/dist）
 *   DATA_DIR       道路・建物データ（既定 ../client/public/data）
 *   TRAFFIC_COUNT  MOB の台数（既定 2500）
 */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  RoadNetwork,
  TrafficSim,
  sanitizePlate,
  visibleEdges,
  type ClientMessage,
  type Ghost,
  type NetworkData,
  type PlayerState,
  type RemotePlayer,
  type ServerMessage,
} from '@shutoko/shared'

const PORT = Number(process.env.PORT ?? 8787)
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? '../client/dist')
const DATA_DIR = resolve(process.env.DATA_DIR ?? '../client/public/data')
const TRAFFIC_COUNT = Number(process.env.TRAFFIC_COUNT ?? 2500)
const TICK = 0.1
const RADIUS = 1500

// ---- 交通シミュレーション ----
const networkFile = join(DATA_DIR, 'road', 'network.json')
if (!existsSync(networkFile)) {
  console.error(`道路データがありません: ${networkFile}\n先に npm run data を実行してください。`)
  process.exit(1)
}
const net = new RoadNetwork(JSON.parse(readFileSync(networkFile, 'utf8')) as NetworkData)
const sim = new TrafficSim(net, { count: TRAFFIC_COUNT })
console.log(`道路 ${net.edges.length} 本（シミュレーション対象 ${net.simEdges.length} 本）/ MOB ${TRAFFIC_COUNT} 台`)

// ---- HTTP（静的ファイル配信） ----
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

function sendFile(res: import('node:http').ServerResponse, file: string): boolean {
  if (!existsSync(file) || !statSync(file).isFile()) return false
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Access-Control-Allow-Origin': '*',
  })
  createReadStream(file).pipe(res)
  return true
}

const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
  if (path.startsWith('/data/')) {
    if (sendFile(res, join(DATA_DIR, path.slice('/data/'.length)))) return
  } else if (path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, players: clients.size, vehicles: sim.activeCount }))
    return
  } else {
    if (sendFile(res, join(STATIC_DIR, path === '/' ? 'index.html' : path))) return
    if (sendFile(res, join(STATIC_DIR, 'index.html'))) return
  }
  res.writeHead(404)
  res.end('not found')
})

// ---- WebSocket ----
interface Client {
  id: number
  ws: WebSocket
  player: RemotePlayer | null
  ghost: Ghost | null
  visible: Uint8Array
}

const clients = new Map<WebSocket, Client>()
let nextId = 1
const wss = new WebSocketServer({ server: http })

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
}

wss.on('connection', (ws) => {
  const c: Client = { id: nextId++, ws, player: null, ghost: null, visible: new Uint8Array(net.edges.length) }
  clients.set(ws, c)
  send(ws, { t: 'welcome', id: c.id, vehicles: sim.vehicles.length })
  console.log(`接続: プレイヤー${c.id}（${clients.size}人）`)

  ws.on('message', (data, isBinary) => {
    if (isBinary) return
    let msg: ClientMessage
    try {
      msg = JSON.parse(String(data))
    } catch {
      return
    }
    if (msg.t === 'hello' || msg.t === 'plate') {
      const base: PlayerState = c.player ?? { x: 0, y: 0, z: 0, h: 0, v: 0 }
      c.player = { ...base, id: c.id, plate: sanitizePlate(msg.plate), color: String(msg.color).slice(0, 16) }
    } else if (msg.t === 'state' && c.player) {
      const s = msg.s
      if (![s.x, s.y, s.z, s.h, s.v].every(Number.isFinite)) return
      Object.assign(c.player, { x: s.x, y: s.y, z: s.z, h: s.h, v: s.v })
      c.ghost =
        Number.isInteger(s.e) && Number.isFinite(s.s) && Number.isFinite(s.l)
          ? { edge: s.e!, s: s.s!, lanePos: s.l!, v: s.v }
          : null
    }
  })
  ws.on('close', () => {
    clients.delete(ws)
    console.log(`切断: プレイヤー${c.id}（${clients.size}人）`)
  })
})

// ---- メインループ ----
setInterval(() => {
  sim.setGhosts([...clients.values()].flatMap((c) => (c.ghost ? [c.ghost] : [])))
  sim.step(TICK)
  const players = [...clients.values()].flatMap((c) => (c.player ? [c.player] : []))
  const playersMsg = JSON.stringify({ t: 'players', list: players } satisfies ServerMessage)
  for (const c of clients.values()) {
    if (c.ws.readyState !== c.ws.OPEN) continue
    const p = c.player
    if (p) visibleEdges(net, p.x, p.z, RADIUS, c.visible)
    c.ws.send(sim.encode(p ? c.visible : undefined))
    c.ws.send(playersMsg)
  }
}, TICK * 1000)

http.listen(PORT, () => {
  console.log(`サーバー起動: http://localhost:${PORT}`)
})
