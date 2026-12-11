/**
 * サーバーの使用状況（CPU・メモリ・ネットワーク帯域）の計測。
 * 1秒ごとにサンプルを取り、直近3分ぶんを履歴として持つ。
 * Web画面（/stats）からは /stats.json を読んで表示する。
 *
 * ネットワーク量は、HTTP と WebSocket の両方を通る TCP ソケットの
 * bytesRead / bytesWritten の合計で数える（ヘッダー込みの実転送量）。
 * WebSocket の内訳は、送受信のたびに数えて別に持つ。
 */
import { cpus, freemem, loadavg, totalmem } from 'node:os'
import type { Server as HttpServer } from 'node:http'
import type { Socket } from 'node:net'

/** tick 1回分の処理時間の内訳（ms。平均） */
export interface TickBreakdown {
  /** 首都高 MOB の更新 */
  sim: number
  /** 一般道 MOB の更新（信号優先制御の tick 含む） */
  ground: number
  /** 配信データの符号化（可視判定・MOB・観覧・プレイヤー一覧） */
  encode: number
  /** WebSocket への送信 */
  send: number
  /** 渋滞集計・符号化 */
  congestion: number
  /** その他（時計・風・天気・ゴースト設定等） */
  other: number
}

export interface StatsSample {
  /** 時刻（epoch ms） */
  t: number
  /** CPU 使用率（1コア = 100%） */
  cpu: number
  /** メモリ使用量 RSS（bytes） */
  rss: number
  /** 受信・送信の速さ（bytes/秒） */
  rx: number
  tx: number
  /** 接続中のプレイヤー数 */
  clients: number
  /** シミュレーション1回（0.1秒ぶん）の処理時間（ms、平均） */
  tickMs: number
  /** tick の内訳（ms、平均） */
  tickBreakdown: TickBreakdown
  /** 無人（プレイヤー・観覧者ゼロ）で交通シミュレーションを止めているか */
  idle: boolean
}

const HISTORY_MAX = 180

export class ServerStats {
  private sockets = new Set<Socket>()
  private closedRx = 0
  private closedTx = 0
  private wsRx = 0
  private wsTx = 0
  private history: StatsSample[] = []
  private lastAt = Date.now()
  private lastCpu = process.cpuUsage()
  private lastRx = 0
  private lastTx = 0
  private startedAt = Date.now()
  readonly cores = cpus().length

  /** HTTP サーバーの全接続（WebSocket 含む）の転送量を数える */
  attach(http: HttpServer): void {
    http.on('connection', (socket: Socket) => {
      this.sockets.add(socket)
      socket.on('close', () => {
        this.closedRx += socket.bytesRead
        this.closedTx += socket.bytesWritten
        this.sockets.delete(socket)
      })
    })
  }

  recordWsIn(bytes: number): void {
    this.wsRx += bytes
  }

  recordWsOut(bytes: number): void {
    this.wsTx += bytes
  }

  private totals(): { rx: number; tx: number } {
    let rx = this.closedRx
    let tx = this.closedTx
    for (const s of this.sockets) {
      rx += s.bytesRead
      tx += s.bytesWritten
    }
    return { rx, tx }
  }

  /** 1秒ごとに呼ぶ */
  sample(clients: number, tickMs: number, breakdown?: TickBreakdown, idle = false): void {
    const now = Date.now()
    const elapsed = Math.max(now - this.lastAt, 1)
    const cpu = process.cpuUsage(this.lastCpu)
    const { rx, tx } = this.totals()
    this.history.push({
      t: now,
      cpu: Math.round(((cpu.user + cpu.system) / (elapsed * 1000)) * 1000) / 10,
      rss: process.memoryUsage().rss,
      rx: Math.round(((rx - this.lastRx) / elapsed) * 1000),
      tx: Math.round(((tx - this.lastTx) / elapsed) * 1000),
      clients,
      tickMs: Math.round(tickMs * 100) / 100,
      tickBreakdown: breakdown
        ? {
            sim: Math.round(breakdown.sim * 100) / 100,
            ground: Math.round(breakdown.ground * 100) / 100,
            encode: Math.round(breakdown.encode * 100) / 100,
            send: Math.round(breakdown.send * 100) / 100,
            congestion: Math.round(breakdown.congestion * 100) / 100,
            other: Math.round(breakdown.other * 100) / 100,
          }
        : { sim: 0, ground: 0, encode: 0, send: 0, congestion: 0, other: 0 },
      idle,
    })
    if (this.history.length > HISTORY_MAX) this.history.shift()
    this.lastAt = now
    this.lastCpu = process.cpuUsage()
    this.lastRx = rx
    this.lastTx = tx
  }

  snapshot(extra: { players: number; vehicles: number; time: string; mobLod?: { near: number; mid: number; far: number } }) {
    const mem = process.memoryUsage()
    const { rx, tx } = this.totals()
    const latest = this.history[this.history.length - 1]
    return {
      ok: true,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      players: extra.players,
      vehicles: extra.vehicles,
      time: extra.time,
      cpu: {
        /** 1コア = 100% */
        percent: latest?.cpu ?? 0,
        /** 全コアに対する割合（%） */
        percentTotal: Math.round(((latest?.cpu ?? 0) / this.cores) * 10) / 10,
        cores: this.cores,
        loadavg: loadavg().map((v) => Math.round(v * 100) / 100),
      },
      memory: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        external: mem.external,
        systemTotal: totalmem(),
        systemFree: freemem(),
      },
      network: {
        rxPerSec: latest?.rx ?? 0,
        txPerSec: latest?.tx ?? 0,
        rxTotal: rx,
        txTotal: tx,
        wsRxTotal: this.wsRx,
        wsTxTotal: this.wsTx,
        connections: this.sockets.size,
      },
      tickMs: latest?.tickMs ?? 0,
      tickBreakdown: latest?.tickBreakdown ?? { sim: 0, ground: 0, encode: 0, send: 0, congestion: 0, other: 0 },
      idle: latest?.idle ?? false,
      mobLod: extra.mobLod ?? { near: 0, mid: 0, far: 0 },
      history: this.history,
    }
  }
}
