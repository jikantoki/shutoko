/**
 * 建物タイル読み込みの純粋な判定部分（優先度・適応並列数・保持量）。
 *
 * Buildings.ts 本体は THREE / Worker / fetch を持つため、ここには
 * 端末情報とキューの状態から上限を決める計算だけを置く。時刻も外から
 * 渡すので、tools/test-r2-muse-building-pipeline.ts で決定的に検証できる。
 *
 * 設計の要点:
 * - 取得（fetch）は非同期I/Oなので、低FPSでも並列数を落とさない。
 *   低FPSで絞るのはメインスレッドへ反映する時間予算の方である。
 * - 取得を増やしても、受信済み・生成済みデータの保持量で止める
 *   （バックプレッシャー）。上限は件数とバイト数の両方で持つ。
 * - 形状づくり Worker は端末に応じて複数本まで増やすが、低メモリ・
 *   lite・ヒープ逼迫時は1本へ戻す（既存 Worker の強制終了はしない）。
 */

export interface BuildingPipelineLimits {
  /** 同時に走らせる fetch の上限 */
  fetchConcurrency: number
  /** Worker 群へ送ってよい（実行中＋Worker内待ち）上限。メイン生成時は1 */
  buildDispatchConcurrency: number
  /** 目標 Worker 本数（必要になった時点で遅延生成する） */
  workerTarget: number
  /** 受信済みで形状づくり待ちの保持上限 */
  fetchedQueueMaxCount: number
  fetchedQueueMaxBytes: number
  /** 生成済みでメイン反映待ちの保持上限 */
  applyQueueMaxCount: number
  applyQueueMaxBytes: number
  /** メイン反映を1回のマクロタスクで使う時間予算（最低1枚は必ず進める） */
  applyBudgetMs: number
  /** 反映チャンク間の最小間隔（GPUアップロード集中を避ける。0なら即時） */
  applyIntervalMs: number
}

export interface BuildingPipelineSample {
  now: number
  /** 未着手（取得待ち）の欲しい層の数 */
  queued: number
  activeFetch: number
  fetchedCount: number
  fetchedBytes: number
  buildInFlight: number
  applyCount: number
  applyBytes: number
  lite: boolean
  /** 建物表示半径（m）。画質の大きさの目安としてだけ使う */
  radius: number
  workerAvailable: boolean
  hardwareConcurrency?: number | null
  /** navigator.deviceMemory（GB、8で頭打ち）。取れなければ null */
  deviceMemoryGb?: number | null
  /** performance.memory の used/limit。取れなければ null */
  heapUsedRatio?: number | null
  /** 直近フレーム時間のEMA（ms）。取れなければ null */
  frameMs?: number | null
  /** 直近 fetch 所要時間のEMA（ms） */
  fetchMs?: number | null
  /** 直近の形状づくり所要時間のEMA（ms、Worker内待ちを含む） */
  buildMs?: number | null
  /** 直近のメイン反映所要時間のEMA（ms） */
  applyMs?: number | null
  /** 直近タイルの平均受信バイト数 */
  averageTileBytes?: number | null
}

const MB = 1024 * 1024

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function positive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/**
 * 状態から「望ましい上限」を決める純粋関数。
 * 実際の並列数は AdaptiveBuildingConcurrency が急な増減をならす。
 */
export function buildingPipelineCapacity(s: BuildingPipelineSample): BuildingPipelineLimits {
  const cores = positive(s.hardwareConcurrency) ?? 4
  const deviceMemory = positive(s.deviceMemoryGb)
  const heap = positive(s.heapUsedRatio)
  const frameMs = positive(s.frameMs)
  const fetchMs = positive(s.fetchMs)
  const buildMs = positive(s.buildMs)

  // ---- 取得並列数の土台（端末性能）----
  let fetchCap = cores <= 2 ? 3 : cores <= 4 ? 6 : cores <= 8 ? 10 : 12
  if (deviceMemory !== null) {
    if (deviceMemory <= 1) fetchCap = Math.min(fetchCap, 2)
    else if (deviceMemory <= 2) fetchCap = Math.min(fetchCap, 3)
    else if (deviceMemory <= 4) fetchCap = Math.min(fetchCap, 5)
    else if (deviceMemory <= 8 && !(cores >= 8 && s.radius >= 1500)) {
      // deviceMemory は8で頭打ち。高画質＋多コアのデスクトップでは
      // 8表示だけで絞らない（memoryGuard の予算判定と同じ考え方）
      fetchCap = Math.min(fetchCap, 8)
    }
  }
  if (s.lite) fetchCap = Math.min(fetchCap, deviceMemory !== null && deviceMemory <= 2 ? 3 : 4)
  if (s.radius > 0 && s.radius <= 700) fetchCap = Math.min(fetchCap, 6)

  // ---- 初期読み込み・遅い回線では待ち時間を隠すため増やす ----
  // ただし保持量の上限（下記）が最終的な歯止めになる。
  const heapRoom = heap === null || heap < 0.7
  if (!s.lite && heapRoom && s.queued >= 40 && cores >= 8) fetchCap = Math.max(fetchCap, 16)
  else if (!s.lite && heapRoom && s.queued >= 20 && cores >= 4) fetchCap = Math.max(fetchCap, 12)
  if (fetchMs !== null && fetchMs >= 1000 && s.queued >= 12 && heapRoom) {
    fetchCap = Math.min(16, fetchCap + 2)
  }
  // 残り件数で上限自体は下げない。開始数は待ち行列で自然に止まり、
  // 上限を下げると次のジャンプ・再キュー時に回復待ちが入ってしまう。

  // ---- Worker 本数 ----
  let workerTarget = cores <= 2 ? 1 : cores <= 4 ? 2 : cores <= 8 ? 3 : 4
  if (deviceMemory !== null) {
    if (deviceMemory <= 2) workerTarget = 1
    else if (deviceMemory <= 4) workerTarget = Math.min(workerTarget, 2)
  }
  if (s.lite) workerTarget = 1
  if (s.radius > 0 && s.radius <= 700) workerTarget = Math.min(workerTarget, 2)
  if (!s.workerAvailable) workerTarget = 0

  // ---- 保持量の上限（バックプレッシャー）----
  let fetchedQueueMaxBytes = s.lite ? 12 * MB : 32 * MB
  let applyQueueMaxBytes = s.lite ? 12 * MB : 32 * MB
  if (deviceMemory !== null && deviceMemory <= 2) {
    fetchedQueueMaxBytes = 8 * MB
    applyQueueMaxBytes = 8 * MB
  } else if (!s.lite && deviceMemory !== null && deviceMemory >= 8 && cores >= 8) {
    fetchedQueueMaxBytes = 48 * MB
    applyQueueMaxBytes = 48 * MB
  }
  const fetchedQueueMaxCount = s.lite ? 6 : 16
  const applyQueueMaxCount = s.lite ? 4 : 10

  // ---- ヒープ逼迫時は新規取得と Worker 追加を絞る ----
  if (heap !== null) {
    if (heap >= 0.85) {
      fetchCap = Math.min(fetchCap, 2)
      workerTarget = Math.min(workerTarget, 1)
    } else if (heap >= 0.78) {
      fetchCap = Math.min(fetchCap, 3)
      workerTarget = Math.min(workerTarget, 2)
    } else if (heap >= 0.7) {
      fetchCap = Math.min(fetchCap, 5)
    }
  }

  // ---- 下流が詰まっていたら取得を増やさない ----
  // pump 側でも硬い上限で止めるが、並列数自体も下げて
  // 「完了のたびに即座に次を始めては止まる」振動を避ける。
  const fetchedFull =
    s.fetchedCount >= fetchedQueueMaxCount || s.fetchedBytes >= fetchedQueueMaxBytes
  const applyFull = s.applyCount >= applyQueueMaxCount || s.applyBytes >= applyQueueMaxBytes
  if (applyFull) fetchCap = Math.min(fetchCap, 1)
  else if (fetchedFull) fetchCap = Math.min(fetchCap, 2)
  else if (s.fetchedBytes >= fetchedQueueMaxBytes * 0.75 || s.applyBytes >= applyQueueMaxBytes * 0.75) {
    fetchCap = Math.min(fetchCap, 4)
  }

  // ---- Worker へ送る上限（実行中＋各Workerの待ち1枚）----
  // メインスレッドが描画で塞がっている間も Worker が止まらないよう、
  // 1本につき待ちを1枚まで許す。生成が重いときは保持量を優先して絞る。
  let buildDispatchConcurrency = 1
  if (s.workerAvailable) {
    const perWorker = buildMs !== null && buildMs >= 250 ? 1 : 2
    buildDispatchConcurrency = clamp(workerTarget * perWorker, 1, 8)
    if (applyFull) buildDispatchConcurrency = 1
  }

  // ---- メイン反映の時間予算 ----
  // 低FPSでは取得ではなく反映を刻む。最低1枚は必ず進めるので、
  // 予算が小さいこと自体で読み込みが止まることはない。
  let applyBudgetMs = 8
  let applyIntervalMs = 0
  if (frameMs !== null) {
    if (frameMs >= 250) { applyBudgetMs = 2; applyIntervalMs = 12 }
    else if (frameMs >= 100) { applyBudgetMs = 4; applyIntervalMs = 6 }
    else if (frameMs >= 50) { applyBudgetMs = 6; applyIntervalMs = 3 }
  }
  if (s.lite) applyBudgetMs = Math.min(applyBudgetMs, 4)

  return {
    fetchConcurrency: clamp(Math.round(fetchCap), 1, 16),
    buildDispatchConcurrency,
    workerTarget,
    fetchedQueueMaxCount,
    fetchedQueueMaxBytes,
    applyQueueMaxCount,
    applyQueueMaxBytes,
    applyBudgetMs,
    applyIntervalMs,
  }
}

/**
 * 取得並列数の平滑化。縮小は即時（メモリ・下流保護）、
 * 拡大は250msごとに最大+2（待ち行列が大きいときは+6）まで。
 * 初回だけは端末容量どおりに始める（初期読み込みを遅らせない）。
 */
export class AdaptiveBuildingConcurrency {
  private fetchConcurrency: number | null = null
  private lastIncreaseAt = -Infinity
  private limits: BuildingPipelineLimits | null = null

  update(sample: BuildingPipelineSample): BuildingPipelineLimits {
    const desired = buildingPipelineCapacity(sample)
    if (this.fetchConcurrency === null) {
      this.fetchConcurrency = desired.fetchConcurrency
      this.lastIncreaseAt = sample.now
    } else if (desired.fetchConcurrency < this.fetchConcurrency) {
      this.fetchConcurrency = desired.fetchConcurrency
      this.lastIncreaseAt = sample.now
    } else if (
      desired.fetchConcurrency > this.fetchConcurrency &&
      sample.now - this.lastIncreaseAt >= 250
    ) {
      const step = sample.queued >= 40 && sample.fetchedCount <= 2 && sample.applyCount <= 2 ? 6 : 2
      this.fetchConcurrency = Math.min(desired.fetchConcurrency, this.fetchConcurrency + step)
      this.lastIncreaseAt = sample.now
    }
    this.limits = { ...desired, fetchConcurrency: this.fetchConcurrency }
    return this.limits
  }

  get current(): BuildingPipelineLimits | null {
    return this.limits
  }
}

export interface BuildingPriorityInput {
  /** タイル矩形までの距離（m、負なら内側） */
  distance: number
  /** 進行・カメラ方向との一致（-1〜1）。不明なら0 */
  alignment: number
  /** 速度（m/s）。不明なら0 */
  speedMps: number
  /** 層の順序（0=LOD1本体、1=LOD2/_h）。同じタイルでは本体を先に */
  layerRank: number
  /** この層が欲しくなってからの待ち時間（ms） */
  waitMs: number
  /** LOD2 層かどうか（近距離の見た目を優先する小さな加点） */
  lod2: boolean
}

/**
 * 小さいほど先に読む優先度スコア（単位は概ね m）。
 * - 足元250m以内は方向より優先（振り向いても欠けない）
 * - 進行方向は速度に応じた先読み分だけ実効距離を縮める
 * - 待ち時間で徐々に繰り上げ、低優先度が永久に残らないようにする
 */
export function buildingPriorityScore(p: BuildingPriorityInput): number {
  const d = Math.max(0, p.distance)
  const lookahead = clamp(Math.abs(p.speedMps) * 8, 120, 700)
  const alignment = clamp(p.alignment, -1, 1)
  let score = d - alignment * lookahead
  if (d < 250) score = d - 1000
  if (p.lod2 && d < 900) score -= 40
  score += p.layerRank * 60
  // 30秒待てば最大1500m分繰り上がる（表示半径の外側でもいずれ先頭に来る）
  score -= Math.min(1500, Math.max(0, p.waitMs) / 1000 * 50)
  return score
}

/** 生成結果が保持する型付き配列の合計バイト数（反映待ち保持量の計測用） */
export function buildingResultBytes(r: {
  position: ArrayLike<number> & { byteLength?: number }
  normal: ArrayLike<number> & { byteLength?: number }
  seed: ArrayLike<number> & { byteLength?: number }
  seed2: ArrayLike<number> & { byteLength?: number }
  aerial?: ArrayLike<number> & { byteLength?: number }
  index: ArrayLike<number> & { byteLength?: number }
  beacons: ArrayLike<number> & { byteLength?: number }
  rooftops: ArrayLike<number> & { byteLength?: number }
  facades?: ArrayLike<number> & { byteLength?: number }
}): number {
  let total = 0
  for (const a of [r.position, r.normal, r.seed, r.seed2, r.aerial, r.index, r.beacons, r.rooftops, r.facades]) {
    if (!a) continue
    total += typeof a.byteLength === 'number' ? a.byteLength : a.length * 4
  }
  return total
}
