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

/**
 * JSONをストリーム読みしながら取得し、受信バイト数で進捗を通知する。
 * ストリームが使えない環境では通常の res.json() にフォールバックする。
 */
export async function fetchJsonWithProgress<T>(
  url: string,
  onRatio: (ratio: number) => void,
  onParsing?: () => void,
): Promise<FetchJsonResult<T>> {
  const res = await fetch(url)
  if (!res.ok) return { ok: false, status: res.status, data: null }
  const reader = res.body?.getReader()
  if (!reader) {
    onRatio(0.99)
    return { ok: true, status: res.status, data: (await res.json()) as T }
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
  for (const chunk of chunks) {
    buf.set(chunk, offset)
    offset += chunk.byteLength
  }
  chunks.length = 0 // 解析の前に受信分を解放し、ピークを下げる
  onParsing?.()
  const text = new TextDecoder().decode(buf)
  return { ok: true, status: res.status, data: JSON.parse(text) as T }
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

async function fetchBytesWithProgress(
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
