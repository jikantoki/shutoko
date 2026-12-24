/**
 * チャンク単位で常駐を管理する道路 CSR。
 *
 * 目的は「地図全体の規模に常駐メモリが比例しない」こと:
 * - 静的グラフはタイル等のチャンク（RoadCsrChunk）ごとに保持し、
 *   近傍チャンクだけ常駐させて遠方は evictChunk で丸ごと捨てる
 *   （型付き配列ごと解放されるので、エッジ単位の破棄より GC スパイクが小さい）
 * - 粗グラフ（全域・幹線のみ）と詳細タイルのように同じ全域IDが
 *   複数チャンクにある場合は、後から追加したチャンクが優先される。
 *   詳細を破棄すれば粗グラフ側が再び見える
 * - 走行中の動的追加（ジャンプ先の準備・一時的な道路）はオーバーレイ
 *   （通常の Edge オブジェクトの小さい Map）に置き、まとまったら
 *   compactOverlay でチャンク化してオーバーレイを空にする
 * - 削除は墓標（tombstone）で表し、チャンク自体は書き換えない
 *
 * 構築ピークについて:
 * RoadNetwork 全域を構築してから詰め替えるとピークは下がらない。
 * タイルごとに部分構築した RoadNetwork からチャンクを作って
 * RoadNetwork を捨てる運用にすると、ピークも常駐もタイル規模に比例する
 * （docs/r2-muse-csr.md の接続手順参照）。
 */
import type { Edge, Sample } from '../network.ts'
import {
  RoadCsrChunk,
  RoadCsrEdgeView,
  sampleEdgeLike,
  type RoadCsrRouteOptions,
  type RoadCsrStats,
} from './roadCsr.ts'

export interface ChunkedRoadCsrStats {
  chunks: number
  /** チャンク内エッジ数の合計（粗＋詳細の重複を含む） */
  residentEdges: number
  overlayEdges: number
  tombstones: number
  arrayBufferBytes: number
  dictHeapEstimateBytes: number
  totalBytes: number
  perChunk: { key: string; stats: RoadCsrStats }[]
}

export interface ChunkedRoute {
  edgeIds: number[]
  cost: number
  visited: number
}

export class ChunkedRoadCsr {
  private readonly chunks = new Map<string, RoadCsrChunk>()
  /** 追加順（後勝ち検索のため逆順に引く） */
  private order: string[] = []
  private readonly overlay = new Map<number, Edge>()
  private readonly tombstones = new Set<number>()

  /** チャンクを追加（同じキーなら差し替え。差し替え分は最新として優先される） */
  addChunk(key: string, chunk: RoadCsrChunk): void {
    if (this.chunks.has(key)) this.order = this.order.filter((k) => k !== key)
    this.chunks.set(key, chunk)
    this.order.push(key)
  }

  /** Edge 列からチャンクを作って追加する */
  addEdgesChunk(key: string, edges: readonly Edge[]): RoadCsrChunk {
    const chunk = new RoadCsrChunk(edges)
    this.addChunk(key, chunk)
    return chunk
  }

  /** チャンクを破棄する（型付き配列ごと解放対象になる）。無ければ false */
  evictChunk(key: string): boolean {
    if (!this.chunks.delete(key)) return false
    this.order = this.order.filter((k) => k !== key)
    return true
  }

  hasChunk(key: string): boolean {
    return this.chunks.has(key)
  }

  chunkKeys(): string[] {
    return [...this.order]
  }

  getChunk(key: string): RoadCsrChunk | undefined {
    return this.chunks.get(key)
  }

  /**
   * 常駐ウィンドウを keys の集合に合わせる（長距離移動・ジャンプ用）。
   * keep に無いチャンクは破棄し、足りない分は loader で作る。
   * protectedKeys は keep に無くても破棄しない（粗グラフ等）。
   * 戻り値は追加・破棄したキー（呼び出し側の描画側破棄と同期するため）。
   */
  setResidentWindow(
    keys: readonly string[],
    loader: (key: string) => RoadCsrChunk | null,
    protectedKeys?: ReadonlySet<string>,
  ): { added: string[]; evicted: string[]; missing: string[] } {
    const keep = new Set(keys)
    const evicted: string[] = []
    for (const key of [...this.order]) {
      if (!keep.has(key) && !protectedKeys?.has(key)) {
        this.evictChunk(key)
        evicted.push(key)
      }
    }
    const added: string[] = []
    const missing: string[] = []
    for (const key of keys) {
      if (this.chunks.has(key)) continue
      const chunk = loader(key)
      if (chunk) {
        this.addChunk(key, chunk)
        added.push(key)
      } else {
        missing.push(key)
      }
    }
    return { added, evicted, missing }
  }

  // ---- 動的オーバーレイ ----
  /** 動的に追加された道路（通常の Edge）を置く。チャンク側より優先される */
  addOverlayEdge(edge: Edge): void {
    this.overlay.set(edge.id, edge)
    this.tombstones.delete(edge.id)
  }

  /** 道路を削除扱いにする（オーバーレイからも消し、墓標を立てる） */
  removeEdge(id: number): void {
    this.overlay.delete(id)
    this.tombstones.add(id)
  }

  /** 墓標を外す（削除を取り消す） */
  restoreEdge(id: number): void {
    this.tombstones.delete(id)
  }

  get overlaySize(): number {
    return this.overlay.size
  }

  /**
   * オーバーレイを1チャンクに詰め替えて空にする。
   * next / prev は Edge 側に設定済みであることが前提
   * （RoadNetwork.addEdges の結果を渡す形を想定）。
   */
  compactOverlay(key: string): RoadCsrChunk | null {
    if (!this.overlay.size) return null
    const edges = [...this.overlay.values()].sort((a, b) => a.id - b.id)
    const chunk = this.addEdgesChunk(key, edges)
    this.overlay.clear()
    return chunk
  }

  // ---- ID 引き ----
  /**
   * 全域IDで引く。オーバーレイ → 新しいチャンク順に探す。
   * 戻り値は再利用カーソル（チャンク分）かオーバーレイの Edge 自体。
   * カーソルは保持禁止。保持が要る場合は materializeById を使う。
   */
  viewById(id: number): RoadCsrEdgeView | Edge | undefined {
    if (this.tombstones.has(id)) return undefined
    const ov = this.overlay.get(id)
    if (ov) return ov
    for (let k = this.order.length - 1; k >= 0; k--) {
      const chunk = this.chunks.get(this.order[k])!
      if (id < chunk.minId || id > chunk.maxId) continue
      const view = chunk.viewById(id)
      if (view) return view
    }
    return undefined
  }

  /** 保持できる個別ビューで引く（オーバーレイは Edge 自体） */
  materializeById(id: number): RoadCsrEdgeView | Edge | undefined {
    if (this.tombstones.has(id)) return undefined
    const ov = this.overlay.get(id)
    if (ov) return ov
    for (let k = this.order.length - 1; k >= 0; k--) {
      const chunk = this.chunks.get(this.order[k])!
      if (id < chunk.minId || id > chunk.maxId) continue
      const idx = chunk.indexOfId(id)
      if (idx >= 0) return chunk.materializeView(idx)
    }
    return undefined
  }

  hasId(id: number): boolean {
    return this.viewById(id) !== undefined
  }

  /** 距離 s・横オフセット lateral の位置（RoadNetwork.sample と同一計算） */
  sampleById(id: number, s: number, lateral: number, out: Sample): Sample | undefined {
    const e = this.viewById(id)
    if (!e) return undefined
    return sampleEdgeLike(e, s, lateral, out)
  }

  /**
   * 常駐分（チャンク＋オーバーレイ、墓標除く）を走査する。
   * 粗＋詳細で重複するIDは新しいチャンク側だけを出す。
   * カーソルは保持禁止。件数が多い場合は重複判定用の Set が一時的に要るため、
   * 重複が無いと分かっている場合は forEachChunk を使うこと。
   */
  forEach(cb: (view: RoadCsrEdgeView | Edge) => void): void {
    const seen = new Set<number>()
    for (const e of this.overlay.values()) {
      if (this.tombstones.has(e.id)) continue
      seen.add(e.id)
      cb(e)
    }
    for (let k = this.order.length - 1; k >= 0; k--) {
      const chunk = this.chunks.get(this.order[k])!
      chunk.forEach((view) => {
        if (seen.has(view.id) || this.tombstones.has(view.id)) return
        seen.add(view.id)
        cb(view)
      })
    }
  }

  /** チャンクごとに走査する（重複判定なし・ゼロアロケーション寄り） */
  forEachChunk(cb: (key: string, chunk: RoadCsrChunk) => void): void {
    for (const key of this.order) cb(key, this.chunks.get(key)!)
  }

  /**
   * 常駐分全体の Dijkstra。探索で触れた分だけ Map を使うので、
   * 一時メモリは地図全体ではなく探索範囲に比例する。
   * 常駐外へ出る next は辿れない（粗グラフを常駐させておく前提）。
   */
  route(startId: number, goalId: number, opts?: RoadCsrRouteOptions): ChunkedRoute | null {
    const hour = opts?.hour ?? 12
    const byTime = (opts?.cost ?? 'time') === 'time'
    const start = this.viewById(startId)
    if (!start || !this.viewById(goalId)) return null
    const costOf = (length: number, limit: number): number =>
      byTime ? length / Math.max(1, limit) * 3.6 : length
    const dist = new Map<number, number>()
    const prevEdge = new Map<number, number>()
    const done = new Set<number>()
    // 二分ヒープ（ID列。比較は dist → ID の順で決定的に）
    const heap: number[] = []
    const less = (a: number, b: number): boolean => {
      const da = dist.get(a) ?? Infinity
      const db = dist.get(b) ?? Infinity
      return da < db || (da === db && a < b)
    }
    const push = (v: number): void => {
      heap.push(v)
      let i = heap.length - 1
      while (i > 0) {
        const p = (i - 1) >> 1
        if (!less(heap[i], heap[p])) break
        const t = heap[i]; heap[i] = heap[p]; heap[p] = t
        i = p
      }
    }
    const pop = (): number => {
      const top = heap[0]
      const last = heap.pop()!
      if (heap.length) {
        heap[0] = last
        let i = 0
        for (;;) {
          const l = i * 2 + 1
          const r = l + 1
          let m = i
          if (l < heap.length && less(heap[l], heap[m])) m = l
          if (r < heap.length && less(heap[r], heap[m])) m = r
          if (m === i) break
          const t = heap[i]; heap[i] = heap[m]; heap[m] = t
          i = m
        }
      }
      return top
    }
    dist.set(startId, costOf(start.length, start.limit))
    push(startId)
    let visited = 0
    while (heap.length) {
      const curId = pop()
      if (done.has(curId)) continue
      done.add(curId)
      visited++
      if (curId === goalId) break
      const cur = this.viewById(curId)
      if (!cur) continue
      // カーソルは viewById で書き換わるため、next と規制判定を先に写す
      const nextIds = Array.from(cur.next as Iterable<number>)
      const banned = nextIds.map((nid) => cur.banned(nid, hour))
      const curDist = dist.get(curId)!
      for (let k = 0; k < nextIds.length; k++) {
        const nid = nextIds[k]
        if (banned[k] || done.has(nid)) continue
        const next = this.viewById(nid)
        if (!next) continue
        const nd = curDist + costOf(next.length, next.limit)
        if (nd < (dist.get(nid) ?? Infinity)) {
          dist.set(nid, nd)
          prevEdge.set(nid, curId)
          push(nid)
        }
      }
    }
    if (!done.has(goalId)) return null
    const edgeIds: number[] = []
    for (let cur = goalId; ; cur = prevEdge.get(cur)!) {
      edgeIds.push(cur)
      if (cur === startId) break
    }
    edgeIds.reverse()
    return { edgeIds, cost: dist.get(goalId)!, visited }
  }

  stats(): ChunkedRoadCsrStats {
    const perChunk: { key: string; stats: RoadCsrStats }[] = []
    let residentEdges = 0
    let arrayBufferBytes = 0
    let dictHeapEstimateBytes = 0
    for (const key of this.order) {
      const stats = this.chunks.get(key)!.stats()
      perChunk.push({ key, stats })
      residentEdges += stats.edges
      arrayBufferBytes += stats.arrayBufferBytes
      dictHeapEstimateBytes += stats.dictHeapEstimateBytes
    }
    return {
      chunks: this.order.length,
      residentEdges,
      overlayEdges: this.overlay.size,
      tombstones: this.tombstones.size,
      arrayBufferBytes,
      dictHeapEstimateBytes,
      totalBytes: arrayBufferBytes + dictHeapEstimateBytes,
      perChunk,
    }
  }
}

/**
 * Edge 列を chunkSize 本ごとのチャンクに分けて ChunkedRoadCsr を作る。
 * 全域構築済み RoadNetwork の allEdges を渡す形を想定
 * （詰め替え後に RoadNetwork への参照を捨てることで初めて常駐が減る）。
 */
export function buildChunkedFromEdges(
  edges: readonly Edge[],
  chunkSize = 65536,
  keyPrefix = 'chunk',
): ChunkedRoadCsr {
  const store = new ChunkedRoadCsr()
  const size = Math.max(1, Math.floor(chunkSize))
  for (let start = 0, part = 0; start < edges.length; start += size, part++) {
    store.addEdgesChunk(`${keyPrefix}-${part}`, edges.slice(start, start + size))
  }
  if (!edges.length) store.addEdgesChunk(`${keyPrefix}-0`, [])
  return store
}
