/**
 * Pool 用 Worker のエントリポイント。
 * 既存 buildingWorker.ts と同じく Vite の module worker として読み込まれる想定
 * （vite.config.ts の worker.format='es' は既存設定のまま使える）。
 */
import { executeTask } from './tasks.ts'
import type { WorkerRequest, WorkerResponse } from './types.ts'

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const { id, kind, payload } = ev.data
  try {
    const { result, transfer, computeMs } = executeTask(kind, payload)
    const response: WorkerResponse = { id, ok: true, result, computeMs }
    ;(self as unknown as Worker).postMessage(response, transfer)
  } catch (err) {
    const response: WorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
    ;(self as unknown as Worker).postMessage(response)
  }
}
