/**
 * 全プレイヤー向けチャットの履歴の記録と取得。
 *
 * 配った発言をアカウントAPIの内部API（/internal/chat/batch、X-Internal-Key 必須）へ送り、
 * MySQL の chat_messages に保管する（行は消さず、画面には過去30日分だけ出す）。送信は数秒ごとにまとめて行い、失敗しても
 * ゲームは止めない（溜めて再送し、上限を超えた分は古い方から捨てて数える）。
 * 再送で二重に入らないよう、発言ごとのランダムID（randId）をここで付ける。
 * 見られるのは管理画面の認証を通した /analysis だけ。
 */
import { randomUUID } from 'node:crypto'

export interface ChatRecord {
  randId: string
  userId: string
  userName: string
  text: string
  ip: string
  /** 送信日時（epoch ms） */
  sentAt: number
}

const QUEUE_MAX = 5000
const FLUSH_MS = 2000

export class ChatLogger {
  private queue: ChatRecord[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private sending: Promise<void> | null = null
  private droppedCount = 0
  private failedCount = 0

  private apiUrl: string
  private internalKey: string

  constructor(apiUrl: string, internalKey: string) {
    this.apiUrl = apiUrl
    this.internalKey = internalKey
  }

  /** 記録できない理由（記録できていれば null） */
  get problem(): string | null {
    return this.internalKey
      ? null
      : 'ACCOUNT_INTERNAL_KEY が未設定のためDBに記録できません（両サービスに同じ値を設定してください）'
  }

  status(): { problem: string | null; queued: number; dropped: number } {
    return { problem: this.problem, queued: this.queue.length, dropped: this.droppedCount }
  }

  /** 発言を1件記録する */
  record(m: Omit<ChatRecord, 'randId'>): void {
    if (this.problem) return
    if (this.queue.length >= QUEUE_MAX) {
      this.queue.shift()
      this.droppedCount++
    }
    this.queue.push({ randId: randomUUID(), ...m })
    if (!this.timer) {
      this.timer = setInterval(() => void this.flush(), FLUSH_MS)
      this.timer.unref?.()
    }
  }

  private post(path: string, body: unknown, timeoutMs: number): Promise<Response> {
    return fetch(`${this.apiUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': this.internalKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  private flush(): Promise<void> {
    if (this.sending) return this.sending
    if (this.queue.length === 0 || this.problem) return Promise.resolve()
    this.sending = this.send().finally(() => {
      this.sending = null
    })
    return this.sending
  }

  private async send(): Promise<void> {
    const batch = this.queue.splice(0, 500)
    try {
      const res = await this.post('/internal/chat/batch', { messages: batch }, 5000)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch (e) {
      // 失敗分は先頭へ戻して次回再送する（上限を超えたら古い分から捨てる）
      this.failedCount++
      this.queue = batch.concat(this.queue)
      if (this.queue.length > QUEUE_MAX) {
        this.droppedCount += this.queue.length - QUEUE_MAX
        this.queue = this.queue.slice(this.queue.length - QUEUE_MAX)
      }
      if (this.failedCount === 1 || this.failedCount % 30 === 0) {
        console.error(`チャット履歴をDBへ送れません（${this.failedCount}回目）: ${e instanceof Error ? e.message : e}`)
      }
    }
  }

  /** 履歴を新しい順に取る（取れなければ null） */
  async history(opts: {
    limit: number
    beforeAt: number | null
    beforeId: string
    query: string
  }): Promise<{ messages: ChatRecord[]; hasMore: boolean; total: number; displayDays: number } | null> {
    if (this.problem) return null
    await this.flush()
    try {
      const res = await this.post('/internal/chat/list', opts, 10000)
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; messages: ChatRecord[]; hasMore: boolean; total: number; displayDays: number }
        | null
      if (!res.ok || data?.ok !== true || !Array.isArray(data.messages)) return null
      return { messages: data.messages, hasMore: data.hasMore, total: data.total, displayDays: data.displayDays }
    } catch {
      return null
    }
  }
}
