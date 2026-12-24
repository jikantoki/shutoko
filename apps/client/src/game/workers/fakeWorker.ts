/**
 * テスト・ベンチ用の WorkerLike 実装。
 * 本物の Worker と同じハンドラ（executeTask）を非同期実行し、
 * structuredClone の transfer で detach セマンティクスも再現する。
 * ブラウザ無し（Node）で Pool 全体を検証するために使う。
 * 本番コードから import しないこと（index.ts からは export しない）。
 */
import { executeTask } from './tasks.ts'
import type { WorkerLike, WorkerRequest, WorkerResponse } from './types.ts'

export interface FakeWorkerOptions {
  /** 応答までの遅延(ms)。並列度・優先度の検証用。 */
  latencyMs?: number | ((req: WorkerRequest) => number)
}

export class FakeWorker implements WorkerLike {
  onmessage: ((ev: { data: WorkerResponse }) => void) | null = null
  onerror: ((ev: { message?: string }) => void) | null = null
  onmessageerror: ((ev: unknown) => void) | null = null
  terminated = false
  received = 0
  private timers: ReturnType<typeof setTimeout>[] = []
  private options: FakeWorkerOptions

  constructor(options: FakeWorkerOptions = {}) {
    this.options = options
  }

  postMessage(message: WorkerRequest, transfer: ArrayBuffer[] = []): void {
    if (this.terminated) throw new Error('終了済み Worker へ postMessage しました')
    this.received++
    // 本物と同じく、転送バッファは送信側で detach される
    const cloned = structuredClone(message, { transfer }) as WorkerRequest
    const latency =
      typeof this.options.latencyMs === 'function'
        ? this.options.latencyMs(cloned)
        : this.options.latencyMs ?? 0
    const timer = setTimeout(() => {
      if (this.terminated) return
      let response: WorkerResponse
      let responseTransfer: ArrayBuffer[] = []
      try {
        const { result, transfer: outTransfer, computeMs } = executeTask(cloned.kind, cloned.payload)
        response = { id: cloned.id, ok: true, result, computeMs }
        responseTransfer = outTransfer
      } catch (err) {
        response = { id: cloned.id, ok: false, error: err instanceof Error ? err.message : String(err) }
      }
      const clonedResponse = structuredClone(response, { transfer: responseTransfer }) as WorkerResponse
      this.onmessage?.({ data: clonedResponse })
    }, latency)
    this.timers.push(timer)
  }

  terminate(): void {
    this.terminated = true
    for (const t of this.timers) clearTimeout(t)
    this.timers = []
  }

  /** 障害注入: onerror を発火して終了する。 */
  crash(message = 'fake crash'): void {
    this.terminate()
    this.onerror?.({ message })
  }
}

export function fakeWorkerFactory(options: FakeWorkerOptions = {}): () => FakeWorker {
  return () => new FakeWorker(options)
}
