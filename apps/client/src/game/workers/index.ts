/**
 * Web Worker 並列処理基盤の入口と、既存処理への接続アダプター。
 *
 * 使う側は sharedPool.ts の borrowGameWorkerPool() でゲーム全体に1つの Pool を
 * 借りる。基盤の説明は docs/r2-muse-workers.md、最初の接続先である土地利用
 * （landUse.ts）は docs/r4-opus6.md。
 */
import { WorkerPool, planWorkerCount, type PoolOptions } from './pool.ts'
import type {
  BuildBoxMeshPayload,
  BuildBoxMeshResult,
  DecodePointsPayload,
  DecodePointsResult,
  GroupPointsPayload,
  GroupPointsResult,
  TerrainGradientPayload,
  TerrainGradientResult,
  TransformCoordsPayload,
  TransformCoordsResult,
} from './tasks.ts'
import type { TaskLane, TaskOptions, WorkerLike } from './types.ts'

export { WorkerPool, planWorkerCount, type PoolOptions, type PoolStats, type WorkerPlanInput } from './pool.ts'
export { BufferPool, OwnedBuffer } from './bufferPool.ts'
export { ByteRingBuffer, detectSharedArrayBuffer, type SharedMemorySupport } from './sharedRing.ts'
export {
  BackpressureError,
  StaleGenerationError,
  TaskTimeoutError,
  WorkerCrashError,
  LANE_PRIORITY,
  type TaskLane,
  type TaskOptions,
  type WorkerLike,
} from './types.ts'
export type {
  BuildBoxMeshPayload,
  BuildBoxMeshResult,
  DecodePointsResult,
  GroupPointsResult,
  TerrainGradientResult,
  TransformCoordsResult,
} from './tasks.ts'

/**
 * ブラウザ用 Pool を作る。Worker が使えない環境では inline 実行へ落ちる。
 * deviceMemory / hardwareConcurrency は取れる範囲で自動取得する。
 */
export function createGameWorkerPool(options: PoolOptions = {}): WorkerPool {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const deviceMemoryGb =
    options.deviceMemoryGb ??
    (nav as { deviceMemory?: number } | undefined)?.deviceMemory ??
    null
  const workerFactory =
    options.workerFactory ??
    (typeof Worker !== 'undefined'
      ? () =>
          new Worker(new URL('./workerEntry.ts', import.meta.url), {
            type: 'module',
          }) as unknown as WorkerLike
      : null)
  return new WorkerPool({
    hardwareConcurrency: nav?.hardwareConcurrency,
    ...options,
    deviceMemoryGb,
    workerFactory,
  })
}

/** 距離と画面内かどうかからレーンを決める（タイル系タスクの既定判定）。 */
export function laneForDistance(distanceM: number, visible: boolean): TaskLane {
  if (visible && distanceM < 800) return 'visible'
  if (distanceM < 1500) return 'near'
  if (distanceM < 4000) return 'prefetch'
  return 'background'
}

// ---- 接続アダプター ---------------------------------------------------------
// 入力 TypedArray のバッファは transfer され、呼び側では使えなくなる。
// 残したい場合はコピー（.slice()）してから渡すこと。

export function submitTransformCoords(
  pool: WorkerPool,
  payload: TransformCoordsPayload,
  options: TaskOptions = {},
): Promise<TransformCoordsResult> {
  return pool.submit<TransformCoordsResult>('transformCoords', payload, {
    ...options,
    transfer: [payload.coords.buffer as ArrayBuffer],
  })
}

export function submitGroupPoints(
  pool: WorkerPool,
  payload: GroupPointsPayload,
  options: TaskOptions = {},
): Promise<GroupPointsResult> {
  return pool.submit<GroupPointsResult>('groupPointsByCell', payload, {
    ...options,
    transfer: [payload.points.buffer as ArrayBuffer],
  })
}

export function submitBoxMesh(
  pool: WorkerPool,
  payload: BuildBoxMeshPayload,
  options: TaskOptions = {},
): Promise<BuildBoxMeshResult> {
  return pool.submit<BuildBoxMeshResult>('buildBoxMesh', payload, {
    ...options,
    transfer: [payload.boxes.buffer as ArrayBuffer],
  })
}

export function submitTerrainGradient(
  pool: WorkerPool,
  payload: TerrainGradientPayload,
  options: TaskOptions = {},
): Promise<TerrainGradientResult> {
  return pool.submit<TerrainGradientResult>('terrainGradient', payload, {
    ...options,
    transfer: [payload.heights.buffer as ArrayBuffer],
  })
}

export function submitDecodePoints(
  pool: WorkerPool,
  payload: DecodePointsPayload,
  options: TaskOptions = {},
): Promise<DecodePointsResult> {
  return pool.submit<DecodePointsResult>('decodePoints', payload, {
    ...options,
    transfer: [payload.buffer],
  })
}

/**
 * 利用例（接続担当向けの雛形。実コードへは各担当が組み込む）。
 *
 * - 長距離ジャンプ時は pool.setGeneration(gen+1) で古いタイル計算を捨てる
 * - タイル単位の dedupeKey で同じタイルの二重計算を防ぐ
 * - 距離でレーンを決め、画面内・近傍を先に処理する
 */
export async function exampleTileMesh(
  pool: WorkerPool,
  tileKey: string,
  boxes: Float32Array,
  distanceM: number,
  visible: boolean,
  generation: number,
): Promise<BuildBoxMeshResult> {
  return submitBoxMesh(pool, { boxes }, {
    lane: laneForDistance(distanceM, visible),
    distanceM,
    visible,
    dedupeKey: `boxMesh:${tileKey}`,
    generation,
    retryable: false, // transfer 付きは再試行不可（バッファが detach されるため）
  })
}
