/**
 * プレイ画面の初回読み込みの進捗計算。
 *
 * 段階ごとに [開始, 終了] の区間（全体に対する割合）を割り当て、
 * 段階内の進み具合（0〜1）を全体の進捗に直す。配分は実態に寄せてある:
 * 道路データ（network.bin）の取得が一番重いので全体の半分を占める。
 */
export const LOADING_STAGES = {
  /** 準備（レンダラー作成など） */
  prepare: [0, 0.02],
  /** 道路データのダウンロード（受信バイト数で進む） */
  networkFetch: [0.02, 0.52],
  /** 道路データのJSONパース */
  networkParse: [0.52, 0.58],
  /** 地形（標高）の読み込み */
  terrain: [0.58, 0.68],
  /** 道路ネットワークの構築・標高適用・索引 */
  networkBuild: [0.68, 0.72],
  /** 環境・地図の組み立て */
  environment: [0.72, 0.76],
  /** 道路ジオメトリの組み立て */
  roads: [0.76, 0.84],
  /** 小物・鉄道の組み立て */
  propsRailway: [0.84, 0.88],
  /** 建物の初期化（タイル一覧の取得） */
  buildings: [0.88, 0.94],
  /** MOB・信号・標識・自車・ポストプロセス */
  finishing: [0.94, 0.99],
} as const

export type LoadingStage = keyof typeof LOADING_STAGES

/** 段階内の進み具合（0〜1）を全体の進捗（0〜1）に直す */
export function stageProgress(stage: LoadingStage, ratio: number): number {
  const [from, to] = LOADING_STAGES[stage]
  const r = Math.min(1, Math.max(0, ratio))
  return from + (to - from) * r
}

/** 進捗は単調増加にする（戻らない・1を超えない） */
export function monotonicProgress(previous: number, next: number): number {
  return Math.min(1, Math.max(previous, next))
}

/**
 * プレイ画面が出たあとの「最終処理」の進み具合（0〜1）。表示用で、完了判定には使わない。
 * 遅延タスク45%、周囲の残作業50%（これまでの最大に対する減り具合）、安定確認5%。
 * 以前は遅延タスクだけで85%まで進み、残作業が減っても増えても止まって見えた。
 */
export function finalLoadingRatio(deferredRatio: number, work: number, peakWork: number, stableRatio: number): number {
  const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0))
  const deferred = clamp(deferredRatio)
  // 遅延タスクが部品を足すまで残作業は少なく見えるので、その進みを上限にする
  const settled = work <= 0 ? 1 : clamp(1 - work / Math.max(work, peakWork))
  return deferred * 0.45 + Math.min(settled, deferred) * 0.5 + (work <= 0 ? clamp(stableRatio) * 0.05 : 0)
}

/**
 * 受信バイト数からダウンロードの進み具合（0〜1）を出す。
 * - Content-Length がある場合: 受信/全体。ただし gzip 等で圧縮されていると
 *   Content-Length は圧縮後のサイズで、受信バイト（展開後）の方が大きくなるため、
 *   圧縮時は全体を約5.5倍に見積もる（network.json の実測比に近い）。
 * - Content-Length がない場合: 受信量から漸近的に進める（終わるまで1にはならない）。
 * どちらも完了前は 0.99 までで、1 になるのは受信完了時だけ。
 */
export function byteRatio(received: number, contentLength: number | null, contentEncoding: string | null): number {
  if (received <= 0) return 0
  if (contentLength && contentLength > 0) {
    const compressed = !!contentEncoding && contentEncoding !== 'identity'
    const total = compressed ? contentLength * 5.5 : contentLength
    return Math.min(0.99, received / total)
  }
  // 全体量が分からないときは、受信が進むほどゆっくり近づく形にする
  return Math.min(0.95, received / (received + 4 * 1024 * 1024))
}

export interface FetchJsonResult<T> {
  ok: boolean
  status: number
  data: T | null
}

/** 取り直すまでの待ち（ms）。この回数だけ試し、それでも駄目なら呼び出し側へ返す */
export const FETCH_RETRY_DELAYS_MS: readonly number[] = [500, 1500]

/** 時間をおけば直りうる応答か。404 等はデータが無いだけなので取り直さない */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/**
 * ストリーム読みしながら取得し、受信バイト数で進捗を通知する。
 * 起動に必須のデータなので、一時的な通信失敗（切断・5xx・受信途中の中断）は
 * 短い間隔で取り直す。以前は1回の失敗で起動ごと失敗していた。
 */
async function fetchBytesWithProgress(
  url: string,
  onRatio: (ratio: number) => void,
): Promise<FetchJsonResult<ArrayBuffer>> {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= FETCH_RETRY_DELAYS_MS.length
    try {
      const r = await fetchBytesOnce(url, onRatio)
      if (r.ok || last || !isRetryableStatus(r.status)) return r
      console.warn(`[読み込み] ${url} が ${r.status} のため取り直します（${attempt + 1}回目）`)
    } catch (e) {
      if (last) throw e
      console.warn(`[読み込み] ${url} の取得に失敗したため取り直します（${attempt + 1}回目）`, e)
    }
    await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAYS_MS[attempt]))
  }
}

/** JSONを取得する。進捗と取り直しは fetchBytesWithProgress と同じ */
export async function fetchJsonWithProgress<T>(
  url: string,
  onRatio: (ratio: number) => void,
  onParsing?: () => void,
): Promise<FetchJsonResult<T>> {
  const r = await fetchBytesWithProgress(url, onRatio)
  if (!r.ok || !r.data) return { ok: false, status: r.status, data: null }
  onParsing?.()
  return { ok: true, status: r.status, data: JSON.parse(new TextDecoder().decode(r.data)) as T }
}

/**
 * 道路データを取得する。network.bin を優先し、なければ network.json
 * （移行前のデータ）にフォールバックする。baseUrl は拡張子なし。
 */
export async function fetchNetworkWithProgress<T>(
  baseUrl: string,
  decode: (buf: ArrayBuffer) => T,
  onRatio: (ratio: number) => void,
  onParsing?: () => void,
): Promise<FetchJsonResult<T>> {
  const bin = await fetchBytesWithProgress(`${baseUrl}.bin`, onRatio)
  if (bin.ok && bin.data) {
    onParsing?.()
    return { ok: true, status: bin.status, data: decode(bin.data) }
  }
  return fetchJsonWithProgress<T>(`${baseUrl}.json`, onRatio, onParsing)
}

async function fetchBytesOnce(
  url: string,
  onRatio: (ratio: number) => void,
): Promise<FetchJsonResult<ArrayBuffer>> {
  const res = await fetch(url)
  if (!res.ok) return { ok: false, status: res.status, data: null }
  const reader = res.body?.getReader()
  if (!reader) {
    onRatio(0.99)
    return { ok: true, status: res.status, data: await res.arrayBuffer() }
  }
  const lengthHeader = res.headers.get('content-length')
  const contentLength = lengthHeader ? Number(lengthHeader) : null
  const contentEncoding = res.headers.get('content-encoding')
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.byteLength
      onRatio(byteRatio(received, contentLength, contentEncoding))
    }
  }
  onRatio(1)
  const buf = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) { buf.set(chunk, offset); offset += chunk.byteLength }
  chunks.length = 0 // デコードの前に受信分を解放し、ピークを下げる
  return { ok: true, status: res.status, data: buf.buffer }
}
