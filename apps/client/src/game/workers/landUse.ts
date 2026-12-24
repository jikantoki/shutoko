/**
 * 土地利用の読み込みを Worker Pool へ流す呼出アダプタ。
 *
 * 取得したバイト列を Worker へ transfer し、JSON解析・三角分割・標高・色・
 * 配置計算をまとめて任せる。メインスレッドに残るのは、地形の写しの作成と、
 * 返ってきた配列を BufferGeometry に載せる処理だけ。
 * 接続のしかたは docs/r4-opus6.md。
 */
import { buildLandUseMesh, type BuildLandUsePayload, type BuildLandUseResult, type TerrainSnapshot } from './landUseMesh.ts'
import type { WorkerPool } from './pool.ts'
import { borrowGameWorkerPool, type PoolLease } from './sharedPool.ts'
import { BackpressureError, TaskTimeoutError, WorkerCrashError, abortError } from './types.ts'

/**
 * 既定で Worker を使うか。実測（docs/r4-opus6.md）で判断した値。
 * false にすると同じ関数をメインスレッドで実行する。
 */
export const LAND_USE_WORKER_DEFAULT = true

/** Worker が応答しないと見なすまでの時間(ms)。超えたらメインスレッドで作り直す */
const TIMEOUT_MS = 45_000

export interface LoadLandUseOptions {
  /** 地形の写しを作る関数。取得の完了後、投入の直前に1回だけ呼ぶ */
  terrain?: () => TerrainSnapshot | null
  wantPolygons?: boolean
  signal?: AbortSignal
  useWorker?: boolean
  /** テスト用の差し替え */
  borrow?: () => PoolLease
  fetchBytes?: (url: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>
  timeoutMs?: number
}

async function defaultFetch(url: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  const res = await fetch(url, { signal })
  return res.ok ? res.arrayBuffer() : null
}

export function submitLandUseMesh(
  pool: WorkerPool,
  payload: BuildLandUsePayload,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<BuildLandUseResult> {
  return pool.submit<BuildLandUseResult>('buildLandUseMesh', payload, {
    ...options,
    lane: 'background',
    // 解析後の中間データと結果を合わせた見込み（実データの実測で入力の約6倍）
    memoryBytes: payload.json.byteLength * 6,
    // 地形の写しは呼び側が持っている必要がないので、json だけでなく全部 transfer する
    transfer: [payload.json, ...terrainBuffers(payload.terrain)],
  })
}

function terrainBuffers(t: TerrainSnapshot | null): ArrayBuffer[] {
  if (!t) return []
  const views = t.kind === 'grid' ? [t.groundCm] : [t.coarseCm, ...t.tiles.map((x) => x.groundCm)]
  return views.map((v) => v.buffer as ArrayBuffer)
}

/**
 * landuse.json を読んで表示用の配列を作る。データが無ければ null。
 * 中断されたら AbortError、データが壊れていれば例外。
 *
 * Worker の異常終了・無応答・投入拒否では、取り直して同じ計算を
 * メインスレッドで行う（入力は transfer 済みで手元に残らないため。
 * 2回目の取得は普通ブラウザのキャッシュから返る）。
 */
export async function loadLandUseMesh(url: string, options: LoadLandUseOptions = {}): Promise<BuildLandUseResult | null> {
  const { signal, terrain = () => null, wantPolygons = false } = options
  const fetchBytes = options.fetchBytes ?? defaultFetch
  const payload = async (): Promise<BuildLandUsePayload | null> => {
    const json = await fetchBytes(url, signal)
    if (signal?.aborted) throw abortError()
    return json && { json, terrain: terrain(), wantPolygons }
  }
  const input = await payload()
  if (!input) return null
  if (!(options.useWorker ?? LAND_USE_WORKER_DEFAULT)) return buildLandUseMesh(input)

  const lease = (options.borrow ?? borrowGameWorkerPool)()
  try {
    return await submitLandUseMesh(lease.pool, input, { signal, timeoutMs: options.timeoutMs ?? TIMEOUT_MS })
  } catch (e) {
    const workerTrouble = e instanceof WorkerCrashError || e instanceof TaskTimeoutError || e instanceof BackpressureError
    if (!workerTrouble) throw e
    console.warn('[土地利用] Worker が使えなかったため、メインスレッドで作ります。', e)
  } finally {
    lease.release()
  }
  const again = await payload()
  return again && buildLandUseMesh(again)
}

/**
 * 最後に頼んだ1件だけを有効にする窓口。
 * 新しい依頼や dispose の後に古い結果が届いても null にして捨てる。
 */
export class LandUseRequester {
  private current: AbortController | null = null
  private disposed = false

  async request(url: string, options: Omit<LoadLandUseOptions, 'signal'> = {}): Promise<BuildLandUseResult | null> {
    if (this.disposed) return null
    this.current?.abort()
    const mine = (this.current = new AbortController())
    try {
      const result = await loadLandUseMesh(url, { ...options, signal: mine.signal })
      return mine.signal.aborted ? null : result
    } catch (e) {
      if (mine.signal.aborted) return null
      throw e
    } finally {
      if (this.current === mine) this.current = null
    }
  }

  dispose(): void {
    this.disposed = true
    this.current?.abort()
    this.current = null
  }
}
