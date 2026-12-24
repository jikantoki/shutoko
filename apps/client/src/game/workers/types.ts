/**
 * Web Worker 並列処理基盤（Muse 15 担当）の共通型。
 *
 * 既存の buildingWorker.ts（建物1タイル専用・Worker 1本・キューなし）と
 * simWorker.ts（交通シミュレーション常駐）とは別に、ゲーム全体の
 * 「短時間の計算タスク」を複数 Worker へ振り分けるための基盤。
 * 接続方法は docs/r2-muse-workers.md、接続先の状況は docs/r4-opus6.md。
 */

/** 優先度レーン。数値が大きいほど先に処理する。 */
export type TaskLane = 'critical' | 'visible' | 'near' | 'prefetch' | 'background'

export const LANE_PRIORITY: Record<TaskLane, number> = {
  critical: 1000,
  visible: 700,
  near: 500,
  prefetch: 200,
  background: 50,
}

export interface TaskOptions {
  /** レーン（既定 'near'）。priority を直接指定した場合はそちらが優先。 */
  lane?: TaskLane
  /** 明示優先度（大きいほど先）。lane の基準値を上書きする。 */
  priority?: number
  /** プレイヤーからの距離(m)。近いほど優先度が上がる（最大 +200）。 */
  distanceM?: number
  /** 画面内なら +150。 */
  visible?: boolean
  /** 同じキーの未完了タスクがあれば統合し、同じ Promise を返す。 */
  dedupeKey?: string
  /**
   * 世代。pool.setGeneration() で進めた世代より古いタスクは、
   * 投入時・完了時のどちらでも破棄される（長距離ジャンプ対策）。
   * 省略時は投入時点の現在世代。
   */
  generation?: number
  /** このタスクが使うと見込むメモリ量(byte)。同時実行の予算判定に使う。 */
  memoryBytes?: number
  /** Worker が落ちたときに再投入してよいか（冪等なタスクのみ true）。既定 false。 */
  retryable?: boolean
  /** キャンセル用。実行中タスクは結果を破棄する（同期計算自体は止められない）。 */
  signal?: AbortSignal
  /** 投入からこの時間(ms)を超えたら TimeoutError で失敗させる。0/省略で無制限。 */
  timeoutMs?: number
}

/** Worker へ送るメッセージ。 */
export interface WorkerRequest {
  id: number
  kind: string
  payload: unknown
  generation: number
}

/** Worker から返るメッセージ。 */
export interface WorkerResponse {
  id: number
  ok: boolean
  result?: unknown
  error?: string
  /** Worker 側で測った計算時間(ms)。処理時間予測（EMA）の更新に使う。 */
  computeMs?: number
}

/**
 * Pool が使う Worker の最小インターフェース。
 * ブラウザの Worker も、テスト用の fake worker もこれに合わせる。
 */
export interface WorkerLike {
  postMessage(message: WorkerRequest, transfer?: ArrayBuffer[]): void
  terminate(): void
  onmessage: ((ev: { data: WorkerResponse }) => void) | null
  onerror: ((ev: { message?: string }) => void) | null
  onmessageerror?: ((ev: unknown) => void) | null
}

export type WorkerFactory = () => WorkerLike

export class BackpressureError extends Error {
  constructor(message = 'タスクキューが上限に達しています') {
    super(message)
    this.name = 'BackpressureError'
  }
}

export class StaleGenerationError extends Error {
  constructor(message = '古い世代のタスクのため破棄しました') {
    super(message)
    this.name = 'StaleGenerationError'
  }
}

export class WorkerCrashError extends Error {
  constructor(message = 'Worker が終了しました') {
    super(message)
    this.name = 'WorkerCrashError'
  }
}

export class TaskTimeoutError extends Error {
  constructor(message = 'タスクが時間内に終わりませんでした') {
    super(message)
    this.name = 'TaskTimeoutError'
  }
}

export function abortError(): Error {
  const e = new Error('タスクはキャンセルされました')
  e.name = 'AbortError'
  return e
}

/** TypedArray / ArrayBuffer のバイト数をざっくり数える（コピー量の推定用）。 */
export function estimateBytes(value: unknown, seen = new Set<object>()): number {
  if (value === null || value === undefined) return 0
  if (value instanceof ArrayBuffer) return value.byteLength
  if (ArrayBuffer.isView(value)) return value.byteLength
  if (typeof value === 'object') {
    if (seen.has(value)) return 0
    seen.add(value)
    let total = 0
    if (Array.isArray(value)) {
      for (const v of value) total += estimateBytes(v, seen)
    } else {
      for (const v of Object.values(value)) total += estimateBytes(v, seen)
    }
    return total
  }
  if (typeof value === 'string') return value.length * 2
  return 8
}

/** 結果オブジェクトから転送可能な ArrayBuffer を集める（重複・SAB は除く）。 */
export function collectTransferables(value: unknown, out: ArrayBuffer[] = [], seen = new Set<object>()): ArrayBuffer[] {
  if (value === null || value === undefined) return out
  if (value instanceof ArrayBuffer) {
    if (!out.includes(value)) out.push(value)
    return out
  }
  if (ArrayBuffer.isView(value)) {
    const buf = value.buffer
    // SharedArrayBuffer は transfer できない（共有したまま渡す）
    if (buf instanceof ArrayBuffer && !out.includes(buf)) out.push(buf)
    return out
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return out
    seen.add(value)
    if (Array.isArray(value)) {
      for (const v of value) collectTransferables(v, out, seen)
    } else {
      for (const v of Object.values(value)) collectTransferables(v, out, seen)
    }
  }
  return out
}

/** バッファが detach 済みか（転送済みバッファの再利用検出）。 */
export function isDetached(buffer: ArrayBuffer): boolean {
  const b = buffer as ArrayBuffer & { detached?: boolean }
  if (typeof b.detached === 'boolean') return b.detached
  // detached プロパティが無い環境では、長さ0は「空か detach 済みか」区別できない。
  // その場合は所有権管理（OwnedBuffer / Pool の WeakSet）を正とする。
  return false
}
