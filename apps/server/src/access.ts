/**
 * アクセス統計（/analysis）の記録。
 *
 * 接続のたびにIPアドレス・地域・開始／生存確認／終了をアカウントAPIの
 * 内部API（/internal/access/batch、X-Internal-Key 必須）へ送り、
 * MySQL の access_sessions に保管する。送信は数秒ごとにまとめて行い、
 * 失敗してもゲームは止めない（キューに溜めて再送し、上限を超えた分は捨てて数える）。
 *
 * 地域判定は外部サービスへIPを送らない方式だけを使う:
 *   1. 逆プロキシが付けるヘッダ（Cloudflare の cf-ipcountry 等、
 *      Vercel の x-vercel-ip-country / -region / -city）
 *   2. ローカルのGeoIP CSV（環境変数 ACCESS_GEOIP_CSV。
 *      形式: 開始IP,終了IP,国,都道府県／州,市区町村。IPv4のみ。
 *      DB-IP や MaxMind の無償データ等をこの形に変換して置く）
 *   3. プライベート／ループバックIPは「ローカル」
 *   4. どれも無ければ「不明」
 *
 * 接続元IPは、逆プロキシ経由のときだけ X-Forwarded-For 等を信用する。
 * 既定では接続元がループバック／プライベートIPの場合（同一ホストの
 * 逆プロキシ）のみヘッダを見て、外部の逆プロキシ（Cloudflare等）を使う
 * 場合は環境変数 TRUST_PROXY=1 で明示する。直接公開しているサーバーで
 * ヘッダを信用するとIP・地域を偽装できるため。
 */
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export interface AccessRecord {
  sessionKey: string
  action: 'start' | 'update' | 'heartbeat' | 'end'
  kind?: 'page' | 'connection' | 'player' | 'viewer'
  ip?: string
  country?: string
  region?: string
  city?: string
  regionSource?: string
  userId?: string | null
  path?: string
  at: number
}

export interface AccessStatus {
  enabled: boolean
  /** 内部キーが無い等で記録できない理由（記録できていれば null） */
  problem: string | null
  queued: number
  sent: number
  dropped: number
  failedBatches: number
  lastSentAt: number | null
  geoipRanges: number
}

const TRUST_PROXY = process.env.TRUST_PROXY === '1'
const RETENTION_DAYS = Math.max(31, Math.min(3650, Number(process.env.ACCESS_RETENTION_DAYS ?? 400) || 400))
const ENABLED = process.env.ACCESS_LOG !== '0'
const QUEUE_MAX = 5000
const FLUSH_MS = 2000

/** IPv4 を数値化する（IPv6・不正な値は null） */
export function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const v = Number(part)
    if (v > 255) return null
    n = n * 256 + v
  }
  return n
}

/** ループバック／プライベート／リンクローカルか */
export function isPrivateIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '')
  if (clean === '::1' || clean === 'localhost') return true
  const n = ipv4ToNumber(clean)
  if (n === null) return /^f[cd]/i.test(clean) || /^fe[89ab]/i.test(clean)
  const a = Math.floor(n / 16777216)
  const b = Math.floor(n / 65536) % 256
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a === 0
  )
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name]
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? ''
}

/**
 * 接続元IPを取り出す。逆プロキシのヘッダは、接続元がローカル
 * （同一ホストの逆プロキシ）か TRUST_PROXY=1 のときだけ信用する。
 */
export function clientIp(req: IncomingMessage): string {
  const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '')
  if (TRUST_PROXY || isPrivateIp(remote)) {
    const forwarded =
      header(req, 'cf-connecting-ip') ||
      header(req, 'x-real-ip') ||
      header(req, 'x-forwarded-for').split(',')[0].trim()
    if (forwarded) return forwarded.replace(/^::ffff:/i, '').slice(0, 45)
  }
  return remote.slice(0, 45)
}

interface GeoRange {
  start: number
  end: number
  country: string
  region: string
  city: string
}

let geoRanges: GeoRange[] = []
let geoLoaded = false

/** ローカルGeoIP CSV（開始IP,終了IP,国,都道府県／州,市区町村）を読み込む */
function loadGeoip(): void {
  if (geoLoaded) return
  geoLoaded = true
  const path = process.env.ACCESS_GEOIP_CSV ?? ''
  if (!path || !existsSync(path)) return
  try {
    const ranges: GeoRange[] = []
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
      const start = ipv4ToNumber(cols[0] ?? '')
      const end = ipv4ToNumber(cols[1] ?? '')
      if (start === null || end === null || end < start) continue
      ranges.push({ start, end, country: cols[2] ?? '', region: cols[3] ?? '', city: cols[4] ?? '' })
    }
    ranges.sort((a, b) => a.start - b.start)
    geoRanges = ranges
    console.log(`アクセス統計: GeoIP CSV ${path} から ${ranges.length} 範囲を読み込みました`)
  } catch (e) {
    console.error(`アクセス統計: GeoIP CSV を読めませんでした (${path}): ${e instanceof Error ? e.message : e}`)
  }
}

export interface RegionInfo {
  country: string
  region: string
  city: string
  source: 'proxy-header' | 'geoip-csv' | 'private' | 'unknown'
}

/** IPとヘッダから地域を決める（外部へは問い合わせない） */
export function regionOf(req: IncomingMessage, ip: string): RegionInfo {
  loadGeoip()
  if (isPrivateIp(ip)) return { country: 'ローカル', region: '', city: '', source: 'private' }
  const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '')
  if (TRUST_PROXY || isPrivateIp(remote)) {
    const country = header(req, 'cf-ipcountry') || header(req, 'x-vercel-ip-country')
    const region = header(req, 'cf-region') || header(req, 'x-vercel-ip-country-region')
    let city = header(req, 'cf-ipcity') || header(req, 'x-vercel-ip-city')
    try {
      city = decodeURIComponent(city)
    } catch {
      // そのまま使う
    }
    if (country && country !== 'XX' && country !== 'T1') {
      return { country: country.slice(0, 64), region: region.slice(0, 128), city: city.slice(0, 128), source: 'proxy-header' }
    }
  }
  const n = ipv4ToNumber(ip)
  if (n !== null && geoRanges.length) {
    // 開始IPで二分探索し、候補の範囲に入っているか見る
    let lo = 0
    let hi = geoRanges.length - 1
    let candidate: GeoRange | null = null
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (geoRanges[mid].start <= n) {
        candidate = geoRanges[mid]
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (candidate && n <= candidate.end) {
      return { country: candidate.country, region: candidate.region, city: candidate.city, source: 'geoip-csv' }
    }
  }
  return { country: '', region: '', city: '', source: 'unknown' }
}

/**
 * 記録の送信キュー。アカウントAPIへ数秒ごとにまとめて送る。
 * 内部キーが無い場合は記録できない旨を status に出し、キューには溜めない
 * （/analysis に理由を表示するため）。
 */
export class AccessLogger {
  private queue: AccessRecord[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private sending = false
  private sentCount = 0
  private droppedCount = 0
  private failedCount = 0
  private lastSentAt: number | null = null

  private apiUrl: string
  private internalKey: string

  constructor(apiUrl: string, internalKey: string) {
    this.apiUrl = apiUrl
    this.internalKey = internalKey
  }

  private get problem(): string | null {
    if (!ENABLED) return 'ACCESS_LOG=0 のため記録を止めています'
    if (!this.internalKey) return 'ACCOUNT_INTERNAL_KEY が未設定のためDBに記録できません（両サービスに同じ値を設定してください）'
    return null
  }

  status(): AccessStatus {
    loadGeoip()
    return {
      enabled: ENABLED,
      problem: this.problem,
      queued: this.queue.length,
      sent: this.sentCount,
      dropped: this.droppedCount,
      failedBatches: this.failedCount,
      lastSentAt: this.lastSentAt,
      geoipRanges: geoRanges.length,
    }
  }

  private push(record: AccessRecord): void {
    if (this.problem) return
    if (this.queue.length >= QUEUE_MAX) {
      this.droppedCount++
      return
    }
    this.queue.push(record)
    if (!this.timer) {
      this.timer = setInterval(() => void this.flush(), FLUSH_MS)
      this.timer.unref?.()
    }
  }

  /** ページ表示を1件記録する */
  page(req: IncomingMessage, path: string): void {
    const ip = clientIp(req)
    const region = regionOf(req, ip)
    this.push({
      sessionKey: randomUUID(),
      action: 'start',
      kind: 'page',
      ip,
      country: region.country,
      region: region.region,
      city: region.city,
      regionSource: region.source,
      path,
      at: Date.now(),
    })
  }

  /** WebSocket接続の開始を記録し、セッションキーを返す */
  connectionStart(req: IncomingMessage): string {
    const sessionKey = randomUUID()
    const ip = clientIp(req)
    const region = regionOf(req, ip)
    this.push({
      sessionKey,
      action: 'start',
      kind: 'connection',
      ip,
      country: region.country,
      region: region.region,
      city: region.city,
      regionSource: region.source,
      at: Date.now(),
    })
    return sessionKey
  }

  /** プレイヤー参加／観覧開始への移行を記録する */
  update(sessionKey: string, kind: 'player' | 'viewer', userId?: string | null): void {
    this.push({ sessionKey, action: 'update', kind, userId: userId ?? null, at: Date.now() })
  }

  /** 生存確認（異常切断時に最後の時刻でプレイ時間を閉じるため） */
  heartbeat(sessionKeys: string[]): void {
    const at = Date.now()
    for (const sessionKey of sessionKeys) this.push({ sessionKey, action: 'heartbeat', at })
  }

  /** 切断を記録する */
  end(sessionKey: string): void {
    this.push({ sessionKey, action: 'end', at: Date.now() })
    void this.flush()
  }

  private async flush(): Promise<void> {
    if (this.sending || this.queue.length === 0 || this.problem) return
    this.sending = true
    const batch = this.queue.splice(0, 500)
    try {
      const res = await fetch(`${this.apiUrl.replace(/\/$/, '')}/internal/access/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.internalKey },
        body: JSON.stringify({ records: batch, retentionDays: RETENTION_DAYS }),
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      this.sentCount += batch.length
      this.lastSentAt = Date.now()
    } catch (e) {
      // 失敗分はキューの先頭へ戻して次回再送する（上限を超えたら古い分から捨てる）
      this.failedCount++
      this.queue = batch.concat(this.queue)
      if (this.queue.length > QUEUE_MAX) {
        this.droppedCount += this.queue.length - QUEUE_MAX
        this.queue = this.queue.slice(this.queue.length - QUEUE_MAX)
      }
      if (this.failedCount === 1 || this.failedCount % 30 === 0) {
        console.error(`アクセス統計をDBへ送れません（${this.failedCount}回目）: ${e instanceof Error ? e.message : e}`)
      }
    } finally {
      this.sending = false
    }
  }

  /** 過去N日の集計をアカウントAPIから取る（取れなければ null） */
  async summary(days: number): Promise<Record<string, unknown> | null> {
    if (this.problem) return null
    await this.flush()
    try {
      const res = await fetch(`${this.apiUrl.replace(/\/$/, '')}/internal/access/summary`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.internalKey },
        body: JSON.stringify({ days }),
        signal: AbortSignal.timeout(10000),
      })
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
      return res.ok && data?.ok === true ? data : null
    } catch {
      return null
    }
  }
}
