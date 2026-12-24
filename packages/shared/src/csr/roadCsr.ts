/**
 * クライアント向け道路ネットワーク CSR（Compressed Sparse Row / Structure of Arrays）。
 *
 * 背景（docs/r2-muse-csr.md）:
 * - 既存の compactForSimulation() はサーバー／オフライン Worker 用で、表示用文字列
 *   （name / ref / dest）・駐車／バス規制・制限速度の出どころ・テーパー・転回禁止を
 *   捨てるため、クライアントのメインスレッドでは使えない。
 * - こちらは Edge の全属性を保持したまま、エッジごとのオブジェクト・next/prev 配列・
 *   折れ線 subarray 4本を、連続した型付き配列（SoA）へ詰め替える。
 * - 値は元の Edge からそのまま写す。座標・累積距離は元の Float32 のまま（精度は
 *   従来と同一で、継ぎ目・車線位置・勾配・衝突判定の入力は変わらない）、
 *   長さと信号位相（offset / green / start）は Float64 で厳密に保持する。
 *   width は mm 単位で厳密に表せる場合だけ Uint16、それ以外は Float32
 *   （元の Edge.width が倍精度で、Float32 化で最大 2^-24 相対の誤差が出る場合がある。
 *   路面幅の表示用途では問題にならないが、厳密一致が要る場合は stats の
 *   widthExact を確認すること）。
 *
 * メモリ削減の内訳:
 * - スカラーは最小幅の型付き配列（lanes=Uint8、limit=Uint16、kind+flags=Uint16 等）
 * - エッジIDが連番なら ID 配列を持たない（dense）。疎な全域ID（タイル部分構築）は
 *   Int32 配列＋二分探索で引く（Map を常駐させない）
 * - 信号は信号のあるエッジだけの疎行（Int32 行番号＋Float64×3 等）。
 *   信号なしエッジが大半の一都三県規模では、1エッジあたり約24バイト浮く
 * - name / ref / dest は文字列辞書（インターン）＋疎行の辞書番号。
 *   規制・テーパーも同じ疎行に同居させる。疎行の有無はビットセット＋
 *   ブロックランクで引く（1エッジあたり約0.2バイト）
 * - 方向規制（turnBans）もビットセット＋疎 CSR
 * - 折れ線・next・prev の開始位置は「256エッジごとの基準 Uint32＋
 *   ブロック内オフセット Uint16」。オフセットが収まらない場合は
 *   従来どおり Uint32 の開始位置配列へ自動で切り替える
 * - reverseOf / reverseId は Edge と同じ符号付き1数値に統合
 *
 * 読み方:
 * - ホットパスは添字ベースのゼロアロケーション API（nextCount / nextIdAt /
 *   pointX / sampleAt / bannedAt 等）を使うこと
 * - 既存コード互換には RoadCsrEdgeView（Edge と同じプロパティ名）を使う。
 *   chunk.viewAt(i) は再利用カーソル（同じオブジェクトを書き換えて返す）なので
 *   保持してはいけない。保持が要る場合は chunk.materializeView(i) で
 *   個別ビューを作る（エッジ数分の小さなオブジェクトが戻る分だけヒープが増える）
 * - xs / next 等の subarray getter は呼ぶたびにビューオブジェクトを1つ作る。
 *   毎フレーム・全エッジで呼ぶような使い方は避けること
 */
import type { Edge, RoadKind, Sample } from '../network.ts'

export const CSR_ROAD_KINDS: RoadKind[] = [
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service',
]

const F_LINK = 1
const F_ONEWAY = 2
const F_BRIDGE = 4
const F_TUNNEL = 8
const F_SIM = 16
const F_INNER_SIGNAL = 32
const F_STOP_SIGN = 64
const F_NO_UTURN = 128

/** 開始位置のブロック差分の単位（エッジ数） */
const START_BLOCK = 256
/** 疎ビットセットのランクブロック（エッジ数。64 = ビットセット8バイト） */
const SPARSE_BLOCK = 64

function inTimeCsr(t0: number, t1: number, hour: number): boolean {
  // network.ts の inTime と同一判定（循環 import を避けるためここに写す）
  if (t0 < 0) return true
  const hm = Math.floor(hour) * 100 + Math.floor((hour % 1) * 60)
  return t0 <= t1 ? hm >= t0 && hm < t1 : hm >= t0 || hm < t1
}

/**
 * 開始位置配列（CSR の行ポインタ）。
 * 256エッジごとの基準値＋ブロック内 Uint16 オフセットで持ち、
 * オフセットが 65535 を超えるブロックがある場合だけ Uint32 全配列に切り替える。
 */
class CsrStarts {
  readonly total: number
  private readonly base: Uint32Array | null
  private readonly off: Uint16Array | null
  private readonly full: Uint32Array | null
  private readonly n: number

  constructor(n: number, countAt: (i: number) => number) {
    this.n = n
    const blocks = Math.ceil(n / START_BLOCK)
    const base = new Uint32Array(blocks + 1)
    const off = new Uint16Array(n)
    let running = 0
    let fits = true
    for (let i = 0; i < n; i++) {
      if (i % START_BLOCK === 0) base[i / START_BLOCK] = running
      const o = running - base[Math.floor(i / START_BLOCK)]
      if (o > 0xffff) fits = false
      else off[i] = o
      running += countAt(i)
    }
    base[blocks] = running
    this.total = running
    if (fits) {
      this.base = base
      this.off = off
      this.full = null
    } else {
      const full = new Uint32Array(n + 1)
      let r = 0
      for (let i = 0; i < n; i++) {
        full[i] = r
        r += countAt(i)
      }
      full[n] = r
      this.base = null
      this.off = null
      this.full = full
    }
  }

  start(i: number): number {
    if (this.full) return this.full[i]
    return this.base![Math.floor(i / START_BLOCK)] + this.off![i]
  }

  count(i: number): number {
    const end = i + 1 < this.n ? this.start(i + 1) : this.total
    return end - this.start(i)
  }

  get byteLength(): number {
    return (this.base?.byteLength ?? 0) + (this.off?.byteLength ?? 0) + (this.full?.byteLength ?? 0)
  }
}

/** 疎行の有無ビットセット＋ブロックランク（行番号 = 自分より前の立ったビット数） */
class SparseBits {
  readonly count: number
  private readonly bits: Uint8Array
  private readonly blockRank: Uint32Array

  constructor(n: number, has: (i: number) => boolean) {
    this.bits = new Uint8Array(Math.ceil(n / 8))
    const blocks = Math.ceil(n / SPARSE_BLOCK)
    this.blockRank = new Uint32Array(blocks + 1)
    let rank = 0
    for (let i = 0; i < n; i++) {
      if (i % SPARSE_BLOCK === 0) this.blockRank[i / SPARSE_BLOCK] = rank
      if (has(i)) {
        this.bits[i >> 3] |= 1 << (i & 7)
        rank++
      }
    }
    this.blockRank[blocks] = rank
    this.count = rank
  }

  has(i: number): boolean {
    return (this.bits[i >> 3] & (1 << (i & 7))) !== 0
  }

  /** エッジ i の疎行番号。行がなければ -1 */
  rowOf(i: number): number {
    if ((this.bits[i >> 3] & (1 << (i & 7))) === 0) return -1
    const block = Math.floor(i / SPARSE_BLOCK)
    let rank = this.blockRank[block]
    const startByte = block * (SPARSE_BLOCK / 8)
    const byte = i >> 3
    for (let b = startByte; b < byte; b++) rank += popcount8(this.bits[b])
    rank += popcount8(this.bits[byte] & ((1 << (i & 7)) - 1))
    return rank
  }

  get byteLength(): number {
    return this.bits.byteLength + this.blockRank.byteLength
  }
}

function popcount8(v: number): number {
  v = v - ((v >> 1) & 0x55)
  v = (v & 0x33) + ((v >> 2) & 0x33)
  return (v + (v >> 4)) & 0x0f
}

export interface RoadCsrStats {
  edges: number
  points: number
  nextRefs: number
  prevRefs: number
  signalRows: number
  extrasRows: number
  banRows: number
  banRefs: number
  dictStrings: number
  dictChars: number
  /** 型付き配列（ArrayBuffer）の合計バイト数 */
  arrayBufferBytes: number
  /** 文字列辞書のヒープ見積もり（V8 の文字列オブジェクト＋本文の概算） */
  dictHeapEstimateBytes: number
  /** ArrayBuffer ＋辞書見積もり。ビューオブジェクト分は含まない */
  totalBytes: number
  bytesPerEdge: number
  /** width が mm 整数として厳密に保持されているか */
  widthExact: boolean
  /** エッジIDが連番で ID 配列を持っていないか */
  denseIds: boolean
  breakdown: Record<string, number>
}

export interface RoadCsrRouteOptions {
  /** 方向規制の判定時刻（0〜24）。省略時は規制を無視しない既定 12時 */
  hour?: number
  /** 費用: 'time' = 長さ/制限速度（秒）、'length' = 長さ（m） */
  cost?: 'time' | 'length'
}

export interface RoadCsrRoute {
  /** 経路のエッジID列（始点エッジ含む） */
  edgeIds: number[]
  /** 経路のチャンク内添字列 */
  edgeIndices: number[]
  cost: number
  /** 探索で確定したエッジ数（負荷の目安） */
  visited: number
}

/** エッジが疎行（文字列・規制・テーパー）を持つか */
function hasExtras(e: Edge): boolean {
  return (
    e.name !== '' || e.ref !== '' || e.dest !== '' ||
    e.noParking !== 0 || e.noParkingTime !== undefined ||
    e.busLane !== 0 || e.busTime !== undefined ||
    e.limitSrc !== 0 || e.taperStart !== null || e.taperEnd !== null
  )
}

/** エッジが信号の疎行を持つか（既定値から外れているもの全部） */
function hasSignalRow(e: Edge): boolean {
  return (
    e.signal >= 0 || e.signalGroup >= 0 ||
    e.signalOffset !== 0 || e.signalGreen !== 26 || e.signalStart !== -1
  )
}

/**
 * 1チャンク分の道路 CSR。構築後は不変（信号・sim 等の書き換えは
 * ビュー経由で型付き配列へ直接書く。エッジの追加・削除は
 * ChunkedRoadCsr のチャンク差し替え／オーバーレイで行う）。
 */
export class RoadCsrChunk {
  readonly edgeCount: number
  readonly pointCountTotal: number
  readonly minId: number
  readonly maxId: number
  private readonly firstId: number
  private readonly ids: Int32Array | Float64Array | null
  private readonly sortedIds: Int32Array | null
  private readonly sortedIdx: Uint32Array | null
  private readonly from: Int32Array | Float64Array
  private readonly to: Int32Array | Float64Array
  private readonly lanes: Uint8Array | Uint16Array
  private readonly widthMm: Uint16Array | null
  private readonly widthF32: Float32Array | null
  private readonly limit: Uint16Array | Float32Array
  /** kind（下位3ビット）＋ flags（上位） */
  private readonly kindFlags: Uint16Array
  private readonly length: Float64Array
  private readonly cx: Float32Array
  private readonly cz: Float32Array
  private readonly radius: Float32Array
  /** 0 = なし、正 = reverseId+1、負 = -(reverseOf+1)（Edge と同じ符号化） */
  private readonly reverse: Int32Array
  private readonly ptStarts: CsrStarts
  private readonly xs: Float32Array
  private readonly ys: Float32Array
  private readonly zs: Float32Array
  private readonly cum: Float32Array
  private readonly nextStarts: CsrStarts
  private readonly nextIds: Int32Array
  private readonly prevStarts: CsrStarts
  private readonly prevIds: Int32Array
  // 信号の疎行
  private readonly signalRow: Int32Array
  private readonly sigValue: Int8Array
  private readonly sigOffset: Float64Array
  private readonly sigGreen: Float64Array
  private readonly sigStart: Float64Array
  private readonly sigGroup: Int32Array
  // 文字列・規制・テーパーの疎行
  private readonly extrasBits: SparseBits
  private readonly dict: string[]
  private readonly nameIdx: Uint32Array
  private readonly refIdx: Uint32Array
  private readonly destIdx: Uint32Array
  /** noParking(2b) busLane(2b) limitSrc(2b) hasNpt hasBust hasTaperStart hasTaperEnd taperStartSideSign taperEndSideSign */
  private readonly regsPacked: Uint32Array
  private readonly npt0: Int16Array
  private readonly npt1: Int16Array
  private readonly bust0: Int16Array
  private readonly bust1: Int16Array
  private readonly taperStartAmount: Float32Array
  private readonly taperEndAmount: Float32Array
  // 方向規制の疎 CSR
  private readonly banBits: SparseBits
  private readonly banStarts: Uint32Array
  private readonly banTo: Int32Array
  private readonly banT0: Int16Array
  private readonly banT1: Int16Array
  // 空間格子（任意構築）
  private grid: {
    cellSize: number
    minX: number
    minZ: number
    cols: number
    rows: number
    starts: Uint32Array
    entries: Uint32Array
    stamp: Uint32Array
    serial: number
  } | null = null
  private cursorView: RoadCsrEdgeView | null = null

  constructor(edges: readonly Edge[]) {
    const n = edges.length
    this.edgeCount = n
    // ---- 1周目: 規模と表現可能性の確認 ----
    let totalPoints = 0
    let totalNext = 0
    let totalPrev = 0
    let totalBans = 0
    let signalRows = 0
    let maxLanes = 0
    let limitFitsU16 = true
    let widthFitsMm = true
    let nodeFitsI32 = true
    let idFitsI32 = true
    let dense = n > 0
    let sorted = true
    let minId = n ? edges[0].id : 0
    let maxId = minId
    const firstId = n ? edges[0].id : 0
    // 疎行の有無は1周目で判定して一時配列に残す（2周目・ビットセット構築で再判定しない）
    const rowFlags = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const e = edges[i]
      totalPoints += e.pointCount
      totalNext += e.next.length
      totalPrev += e.prev.length
      totalBans += e.turnBans.length
      if (hasSignalRow(e)) { signalRows++; rowFlags[i] |= 1 }
      if (hasExtras(e)) rowFlags[i] |= 2
      if (e.turnBans.length > 0) rowFlags[i] |= 4
      if (e.lanes > maxLanes) maxLanes = e.lanes
      if (!Number.isInteger(e.limit) || e.limit < 0 || e.limit > 0xffff) limitFitsU16 = false
      const mm = e.width * 1000
      if (!(e.width >= 0 && e.width <= 65.535 && Math.abs(mm - Math.round(mm)) < 1e-6)) widthFitsMm = false
      if (Math.abs(e.from) > 0x7fffffff || Math.abs(e.to) > 0x7fffffff) nodeFitsI32 = false
      if (Math.abs(e.id) > 0x7fffffff) idFitsI32 = false
      if (e.id !== firstId + i) dense = false
      if (i > 0 && e.id <= edges[i - 1].id) sorted = false
      if (e.id < minId) minId = e.id
      if (e.id > maxId) maxId = e.id
    }
    this.firstId = firstId
    this.minId = minId
    this.maxId = maxId
    this.pointCountTotal = totalPoints
    // ---- 確保 ----
    this.ids = dense ? null : idFitsI32 ? new Int32Array(n) : new Float64Array(n)
    if (!dense && !sorted && idFitsI32) {
      // ID 順でないチャンク（オーバーレイの詰め替え等）は検索用に
      // ソート済み ID＋添字を持つ。Map より小さく、破棄もチャンク単位で済む
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => edges[a].id - edges[b].id)
      this.sortedIds = new Int32Array(n)
      this.sortedIdx = new Uint32Array(n)
      for (let i = 0; i < n; i++) {
        this.sortedIds[i] = edges[order[i]].id
        this.sortedIdx[i] = order[i]
      }
    } else {
      this.sortedIds = null
      this.sortedIdx = null
    }
    this.from = nodeFitsI32 ? new Int32Array(n) : new Float64Array(n)
    this.to = nodeFitsI32 ? new Int32Array(n) : new Float64Array(n)
    this.lanes = maxLanes <= 0xff ? new Uint8Array(n) : new Uint16Array(n)
    this.widthMm = widthFitsMm ? new Uint16Array(n) : null
    this.widthF32 = widthFitsMm ? null : new Float32Array(n)
    this.limit = limitFitsU16 ? new Uint16Array(n) : new Float32Array(n)
    this.kindFlags = new Uint16Array(n)
    this.length = new Float64Array(n)
    this.cx = new Float32Array(n)
    this.cz = new Float32Array(n)
    this.radius = new Float32Array(n)
    this.reverse = new Int32Array(n)
    this.ptStarts = new CsrStarts(n, (i) => edges[i].pointCount)
    this.xs = new Float32Array(totalPoints)
    this.ys = new Float32Array(totalPoints)
    this.zs = new Float32Array(totalPoints)
    this.cum = new Float32Array(totalPoints)
    this.nextStarts = new CsrStarts(n, (i) => edges[i].next.length)
    this.nextIds = new Int32Array(totalNext)
    this.prevStarts = new CsrStarts(n, (i) => edges[i].prev.length)
    this.prevIds = new Int32Array(totalPrev)
    this.signalRow = new Int32Array(n).fill(-1)
    this.sigValue = new Int8Array(signalRows)
    this.sigOffset = new Float64Array(signalRows)
    this.sigGreen = new Float64Array(signalRows)
    this.sigStart = new Float64Array(signalRows)
    this.sigGroup = new Int32Array(signalRows)
    this.extrasBits = new SparseBits(n, (i) => (rowFlags[i] & 2) !== 0)
    const extrasRows = this.extrasBits.count
    this.dict = ['']
    this.nameIdx = new Uint32Array(extrasRows)
    this.refIdx = new Uint32Array(extrasRows)
    this.destIdx = new Uint32Array(extrasRows)
    this.regsPacked = new Uint32Array(extrasRows)
    this.npt0 = new Int16Array(extrasRows).fill(-1)
    this.npt1 = new Int16Array(extrasRows).fill(-1)
    this.bust0 = new Int16Array(extrasRows).fill(-1)
    this.bust1 = new Int16Array(extrasRows).fill(-1)
    this.taperStartAmount = new Float32Array(extrasRows)
    this.taperEndAmount = new Float32Array(extrasRows)
    this.banBits = new SparseBits(n, (i) => (rowFlags[i] & 4) !== 0)
    this.banStarts = new Uint32Array(this.banBits.count + 1)
    this.banTo = new Int32Array(totalBans)
    this.banT0 = new Int16Array(totalBans)
    this.banT1 = new Int16Array(totalBans)
    // ---- 2周目: 詰め替え ----
    const intern = new Map<string, number>([['', 0]])
    const internStr = (s: string): number => {
      if (s === '') return 0
      let v = intern.get(s)
      if (v === undefined) {
        v = this.dict.length
        intern.set(s, v)
        this.dict.push(s)
      }
      return v
    }
    let sigRow = 0
    let extrasRow = 0
    let banRow = 0
    let banPos = 0
    for (let i = 0; i < n; i++) {
      const e = edges[i]
      if (this.ids) this.ids[i] = e.id
      this.from[i] = e.from
      this.to[i] = e.to
      this.lanes[i] = e.lanes
      if (this.widthMm) this.widthMm[i] = Math.round(e.width * 1000)
      else this.widthF32![i] = e.width
      this.limit[i] = e.limit
      const flags =
        (e.link ? F_LINK : 0) | (e.oneway ? F_ONEWAY : 0) | (e.bridge ? F_BRIDGE : 0) |
        (e.tunnel ? F_TUNNEL : 0) | (e.sim ? F_SIM : 0) | (e.innerSignal ? F_INNER_SIGNAL : 0) |
        (e.stopSign ? F_STOP_SIGN : 0) | (e.noUturn ? F_NO_UTURN : 0)
      this.kindFlags[i] = CSR_ROAD_KINDS.indexOf(e.kind) | (flags << 3)
      this.length[i] = e.length
      this.cx[i] = e.cx
      this.cz[i] = e.cz
      this.radius[i] = e.radius
      this.reverse[i] = e.reverseId >= 0 ? e.reverseId + 1 : e.reverseOf >= 0 ? -(e.reverseOf + 1) : 0
      const p = this.ptStarts.start(i)
      this.xs.set(e.xs, p)
      this.ys.set(e.ys, p)
      this.zs.set(e.zs, p)
      this.cum.set(e.cum, p)
      this.nextIds.set(e.next, this.nextStarts.start(i))
      this.prevIds.set(e.prev, this.prevStarts.start(i))
      if (rowFlags[i] & 1) {
        this.signalRow[i] = sigRow
        this.sigValue[sigRow] = e.signal
        this.sigOffset[sigRow] = e.signalOffset
        this.sigGreen[sigRow] = e.signalGreen
        this.sigStart[sigRow] = e.signalStart
        this.sigGroup[sigRow] = e.signalGroup
        sigRow++
      }
      const xr = (rowFlags[i] & 2) ? extrasRow++ : -1
      if (xr >= 0) {
        this.nameIdx[xr] = internStr(e.name)
        this.refIdx[xr] = internStr(e.ref)
        this.destIdx[xr] = internStr(e.dest)
        let packed = (e.noParking & 3) | ((e.busLane & 3) << 2) | ((e.limitSrc & 3) << 4)
        if (e.noParkingTime) {
          packed |= 1 << 6
          this.npt0[xr] = e.noParkingTime[0]
          this.npt1[xr] = e.noParkingTime[1]
        }
        if (e.busTime) {
          packed |= 1 << 7
          this.bust0[xr] = e.busTime[0]
          this.bust1[xr] = e.busTime[1]
        }
        if (e.taperStart) {
          packed |= 1 << 8
          if (e.taperStart.side >= 0) packed |= 1 << 10
          this.taperStartAmount[xr] = e.taperStart.amount
        }
        if (e.taperEnd) {
          packed |= 1 << 9
          if (e.taperEnd.side >= 0) packed |= 1 << 11
          this.taperEndAmount[xr] = e.taperEnd.amount
        }
        this.regsPacked[xr] = packed
      }
      const br = (rowFlags[i] & 4) ? banRow++ : -1
      if (br >= 0) {
        this.banStarts[br] = banPos
        for (const b of e.turnBans) {
          this.banTo[banPos] = b.to
          this.banT0[banPos] = b.t ? b.t[0] : -1
          this.banT1[banPos] = b.t ? b.t[1] : -1
          banPos++
        }
      }
    }
    this.banStarts[this.banBits.count] = banPos
  }

  // ---- ID 引き ----
  idAt(i: number): number {
    return this.ids ? this.ids[i] : this.firstId + i
  }

  /** 全域ID → チャンク内添字。無ければ -1 */
  indexOfId(id: number): number {
    if (!this.ids) {
      const i = id - this.firstId
      return i >= 0 && i < this.edgeCount ? i : -1
    }
    if (id < this.minId || id > this.maxId) return -1
    const hay = this.sortedIds ?? (this.ids as Int32Array)
    let lo = 0
    let hi = hay.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const v = hay[mid]
      if (v === id) return this.sortedIdx ? this.sortedIdx[mid] : mid
      if (v < id) lo = mid + 1
      else hi = mid - 1
    }
    return -1
  }

  hasId(id: number): boolean {
    return this.indexOfId(id) >= 0
  }

  // ---- スカラー（ゼロアロケーション） ----
  fromAt(i: number): number { return this.from[i] }
  toAt(i: number): number { return this.to[i] }
  lanesAt(i: number): number { return this.lanes[i] }
  widthAt(i: number): number { return this.widthMm ? this.widthMm[i] / 1000 : this.widthF32![i] }
  limitAt(i: number): number { return this.limit[i] }
  kindAt(i: number): RoadKind { return CSR_ROAD_KINDS[this.kindFlags[i] & 7] }
  lengthAt(i: number): number { return this.length[i] }
  cxAt(i: number): number { return this.cx[i] }
  czAt(i: number): number { return this.cz[i] }
  radiusAt(i: number): number { return this.radius[i] }
  flagAt(i: number, flag: number): boolean { return (this.kindFlags[i] >> 3 & flag) !== 0 }
  linkAt(i: number): boolean { return this.flagAt(i, F_LINK) }
  onewayAt(i: number): boolean { return this.flagAt(i, F_ONEWAY) }
  bridgeAt(i: number): boolean { return this.flagAt(i, F_BRIDGE) }
  tunnelAt(i: number): boolean { return this.flagAt(i, F_TUNNEL) }
  simAt(i: number): boolean { return this.flagAt(i, F_SIM) }
  innerSignalAt(i: number): boolean { return this.flagAt(i, F_INNER_SIGNAL) }
  stopSignAt(i: number): boolean { return this.flagAt(i, F_STOP_SIGN) }
  noUturnAt(i: number): boolean { return this.flagAt(i, F_NO_UTURN) }
  setFlagAt(i: number, flag: number, v: boolean): void {
    const cur = this.kindFlags[i]
    this.kindFlags[i] = v ? cur | (flag << 3) : cur & ~(flag << 3)
  }
  reverseOfAt(i: number): number { const r = this.reverse[i]; return r < 0 ? -r - 1 : -1 }
  reverseIdAt(i: number): number { const r = this.reverse[i]; return r > 0 ? r - 1 : -1 }
  setReverseOfAt(i: number, v: number): void { this.reverse[i] = v >= 0 ? -(v + 1) : 0 }
  setReverseIdAt(i: number, v: number): void { this.reverse[i] = v >= 0 ? v + 1 : 0 }
  simLanesAt(i: number): number {
    return this.onewayAt(i) ? this.lanes[i] : Math.max(1, Math.round(this.lanes[i] / 2))
  }

  // ---- 信号 ----
  signalAt(i: number): number {
    const r = this.signalRow[i]
    return r >= 0 ? this.sigValue[r] : -1
  }
  signalOffsetAt(i: number): number {
    const r = this.signalRow[i]
    return r >= 0 ? this.sigOffset[r] : 0
  }
  signalGreenAt(i: number): number {
    const r = this.signalRow[i]
    return r >= 0 ? this.sigGreen[r] : 26
  }
  signalStartAt(i: number): number {
    const r = this.signalRow[i]
    return r >= 0 ? this.sigStart[r] : -1
  }
  signalGroupAt(i: number): number {
    const r = this.signalRow[i]
    return r >= 0 ? this.sigGroup[r] : -1
  }
  /** 信号行を確保して書き込む（無ければ作れないため、行の無いエッジでは例外） */
  private signalRowForWrite(i: number): number {
    const r = this.signalRow[i]
    if (r < 0) {
      throw new Error('RoadCsrChunk: 信号行の無いエッジへ信号は書けません（構築時に信号行を持たせるか、チャンクを作り直してください）')
    }
    return r
  }
  setSignalAt(i: number, v: number): void { this.sigValue[this.signalRowForWrite(i)] = v }
  setSignalOffsetAt(i: number, v: number): void { this.sigOffset[this.signalRowForWrite(i)] = v }
  setSignalGreenAt(i: number, v: number): void { this.sigGreen[this.signalRowForWrite(i)] = v }
  setSignalStartAt(i: number, v: number): void { this.sigStart[this.signalRowForWrite(i)] = v }
  setSignalGroupAt(i: number, v: number): void { this.sigGroup[this.signalRowForWrite(i)] = v }

  // ---- 文字列・規制・テーパー ----
  nameAt(i: number): string {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? this.dict[this.nameIdx[r]] : ''
  }
  refAt(i: number): string {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? this.dict[this.refIdx[r]] : ''
  }
  destAt(i: number): string {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? this.dict[this.destIdx[r]] : ''
  }
  noParkingAt(i: number): number {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? this.regsPacked[r] & 3 : 0
  }
  busLaneAt(i: number): number {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? (this.regsPacked[r] >> 2) & 3 : 0
  }
  limitSrcAt(i: number): number {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 ? (this.regsPacked[r] >> 4) & 3 : 0
  }
  noParkingTimeAt(i: number): [number, number] | undefined {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 && (this.regsPacked[r] & (1 << 6)) ? [this.npt0[r], this.npt1[r]] : undefined
  }
  busTimeAt(i: number): [number, number] | undefined {
    const r = this.extrasBits.rowOf(i)
    return r >= 0 && (this.regsPacked[r] & (1 << 7)) ? [this.bust0[r], this.bust1[r]] : undefined
  }
  taperStartAt(i: number): { side: number; amount: number } | null {
    const r = this.extrasBits.rowOf(i)
    if (r < 0 || !(this.regsPacked[r] & (1 << 8))) return null
    return { side: this.regsPacked[r] & (1 << 10) ? 1 : -1, amount: this.taperStartAmount[r] }
  }
  taperEndAt(i: number): { side: number; amount: number } | null {
    const r = this.extrasBits.rowOf(i)
    if (r < 0 || !(this.regsPacked[r] & (1 << 9))) return null
    return { side: this.regsPacked[r] & (1 << 11) ? 1 : -1, amount: this.taperEndAmount[r] }
  }

  // ---- つながり ----
  nextCount(i: number): number { return this.nextStarts.count(i) }
  nextIdAt(i: number, k: number): number { return this.nextIds[this.nextStarts.start(i) + k] }
  prevCount(i: number): number { return this.prevStarts.count(i) }
  prevIdAt(i: number, k: number): number { return this.prevIds[this.prevStarts.start(i) + k] }
  /** next の subarray（ビューオブジェクトが1つ増える。ホットパスでは nextIdAt を使う） */
  nextArray(i: number): Int32Array {
    const s = this.nextStarts.start(i)
    return this.nextIds.subarray(s, s + this.nextStarts.count(i))
  }
  prevArray(i: number): Int32Array {
    const s = this.prevStarts.start(i)
    return this.prevIds.subarray(s, s + this.prevStarts.count(i))
  }
  forEachNext(i: number, cb: (id: number) => void): void {
    const s = this.nextStarts.start(i)
    const e = s + this.nextStarts.count(i)
    for (let k = s; k < e; k++) cb(this.nextIds[k])
  }
  forEachPrev(i: number, cb: (id: number) => void): void {
    const s = this.prevStarts.start(i)
    const e = s + this.prevStarts.count(i)
    for (let k = s; k < e; k++) cb(this.prevIds[k])
  }

  // ---- 方向規制 ----
  hasTurnBans(i: number): boolean {
    return this.banBits.has(i)
  }
  turnBanCount(i: number): number {
    const r = this.banBits.rowOf(i)
    return r >= 0 ? this.banStarts[r + 1] - this.banStarts[r] : 0
  }
  bannedAt(i: number, to: number, hour: number): boolean {
    const r = this.banBits.rowOf(i)
    if (r < 0) return false
    for (let k = this.banStarts[r]; k < this.banStarts[r + 1]; k++) {
      if (this.banTo[k] === to && inTimeCsr(this.banT0[k], this.banT1[k], hour)) return true
    }
    return false
  }
  turnBansAt(i: number): { to: number; t?: [number, number] }[] {
    const r = this.banBits.rowOf(i)
    if (r < 0) return []
    const out: { to: number; t?: [number, number] }[] = []
    for (let k = this.banStarts[r]; k < this.banStarts[r + 1]; k++) {
      out.push(this.banT0[k] < 0 ? { to: this.banTo[k] } : { to: this.banTo[k], t: [this.banT0[k], this.banT1[k]] })
    }
    return out
  }

  // ---- 折れ線 ----
  pointCountAt(i: number): number { return this.ptStarts.count(i) }
  pointX(i: number, p: number): number { return this.xs[this.ptStarts.start(i) + p] }
  pointY(i: number, p: number): number { return this.ys[this.ptStarts.start(i) + p] }
  pointZ(i: number, p: number): number { return this.zs[this.ptStarts.start(i) + p] }
  pointCum(i: number, p: number): number { return this.cum[this.ptStarts.start(i) + p] }
  xsArray(i: number): Float32Array {
    const s = this.ptStarts.start(i)
    return this.xs.subarray(s, s + this.ptStarts.count(i))
  }
  ysArray(i: number): Float32Array {
    const s = this.ptStarts.start(i)
    return this.ys.subarray(s, s + this.ptStarts.count(i))
  }
  zsArray(i: number): Float32Array {
    const s = this.ptStarts.start(i)
    return this.zs.subarray(s, s + this.ptStarts.count(i))
  }
  cumArray(i: number): Float32Array {
    const s = this.ptStarts.start(i)
    return this.cum.subarray(s, s + this.ptStarts.count(i))
  }

  /** 距離 s が何番目の区間にあるか（Edge.segmentAt と同一の二分探索） */
  segmentAt(i: number, s: number): number {
    const start = this.ptStarts.start(i)
    const count = this.ptStarts.count(i)
    let lo = 0
    let hi = count - 2
    if (s <= 0) return 0
    if (s >= this.cum[start + hi + 1]) return hi
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.cum[start + mid] <= s) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** RoadNetwork.sample と同一計算（横オフセット lateral は右がプラス） */
  sampleAt(i: number, s: number, lateral: number, out: Sample): Sample {
    const start = this.ptStarts.start(i)
    const seg = this.segmentAt(i, s)
    const x0 = this.xs[start + seg], z0 = this.zs[start + seg], y0 = this.ys[start + seg]
    const x1 = this.xs[start + seg + 1], z1 = this.zs[start + seg + 1], y1 = this.ys[start + seg + 1]
    const segLen = Math.max(this.cum[start + seg + 1] - this.cum[start + seg], 1e-4)
    const t = Math.min(Math.max((s - this.cum[start + seg]) / segLen, 0), 1)
    const dx = (x1 - x0) / segLen
    const dz = (z1 - z0) / segLen
    out.x = x0 + (x1 - x0) * t - dz * lateral
    out.z = z0 + (z1 - z0) * t + dx * lateral
    out.y = y0 + (y1 - y0) * t
    out.dx = dx
    out.dz = dz
    out.grade = (y1 - y0) / segLen
    return out
  }

  /** 車線 lanePos の中心の横オフセット（RoadNetwork.laneOffset と同一） */
  laneOffsetAt(i: number, lanePos: number): number {
    const LANE_WIDTH = 3.5
    if (this.onewayAt(i)) return (lanePos - (this.lanes[i] - 1) / 2) * LANE_WIDTH
    const per = this.simLanesAt(i)
    const w = Math.min(LANE_WIDTH, this.widthAt(i) / (per * 2 + 0.6))
    return -per * w + (lanePos + 0.5) * w
  }

  // ---- ビュー ----
  /**
   * 再利用カーソルを添字 i に結び付けて返す。同じオブジェクトが返るので
   * 保持禁止（次の viewAt / forEach で中身が変わる）。アロケーションなし。
   */
  viewAt(i: number): RoadCsrEdgeView {
    this.cursorView ??= new RoadCsrEdgeView(this, i)
    return this.cursorView.bind(this, i)
  }

  /** 全域IDの再利用カーソル。無ければ undefined */
  viewById(id: number): RoadCsrEdgeView | undefined {
    const i = this.indexOfId(id)
    return i >= 0 ? this.viewAt(i) : undefined
  }

  /** 保持できる個別ビュー（既存コードへ渡す用。1エッジ1オブジェクトに戻る） */
  materializeView(i: number): RoadCsrEdgeView {
    return new RoadCsrEdgeView(this, i)
  }

  /** 全エッジを再利用カーソルで走査する（アロケーションなし） */
  forEach(cb: (view: RoadCsrEdgeView, i: number) => void): void {
    for (let i = 0; i < this.edgeCount; i++) cb(this.viewAt(i), i)
  }

  // ---- 経路探索（チャンク内） ----
  /**
   * Dijkstra。next がチャンク外を指す場合はその先へ進めない
   * （全域探索は ChunkedRoadCsr.route を使う）。
   * 一時配列は型付き配列で、結果の経路以外アロケーションしない。
   */
  route(startIdx: number, goalIdx: number, opts?: RoadCsrRouteOptions): RoadCsrRoute | null {
    const n = this.edgeCount
    if (startIdx < 0 || startIdx >= n || goalIdx < 0 || goalIdx >= n) return null
    const hour = opts?.hour ?? 12
    const byTime = (opts?.cost ?? 'time') === 'time'
    const dist = new Float64Array(n).fill(Infinity)
    const prevEdge = new Int32Array(n).fill(-1)
    const done = new Uint8Array(n)
    const heap = new Int32Array(n)
    let heapLen = 0
    const less = (a: number, b: number): boolean =>
      dist[a] < dist[b] || (dist[a] === dist[b] && this.idAt(a) < this.idAt(b))
    const push = (v: number): void => {
      let i = heapLen++
      heap[i] = v
      while (i > 0) {
        const p = (i - 1) >> 1
        if (!less(heap[i], heap[p])) break
        const t = heap[i]; heap[i] = heap[p]; heap[p] = t
        i = p
      }
    }
    const pop = (): number => {
      const top = heap[0]
      heap[0] = heap[--heapLen]
      let i = 0
      for (;;) {
        const l = i * 2 + 1
        const r = l + 1
        let m = i
        if (l < heapLen && less(heap[l], heap[m])) m = l
        if (r < heapLen && less(heap[r], heap[m])) m = r
        if (m === i) break
        const t = heap[i]; heap[i] = heap[m]; heap[m] = t
        i = m
      }
      return top
    }
    const edgeCost = (i: number): number =>
      byTime ? this.length[i] / Math.max(1, this.limit[i]) * 3.6 : this.length[i]
    dist[startIdx] = edgeCost(startIdx)
    push(startIdx)
    let visited = 0
    while (heapLen > 0) {
      const cur = pop()
      if (done[cur]) continue
      done[cur] = 1
      visited++
      if (cur === goalIdx) break
      const s = this.nextStarts.start(cur)
      const e = s + this.nextStarts.count(cur)
      for (let k = s; k < e; k++) {
        const nid = this.nextIds[k]
        if (this.banBits.has(cur) && this.bannedAt(cur, nid, hour)) continue
        const ni = this.indexOfId(nid)
        if (ni < 0 || done[ni]) continue
        const nd = dist[cur] + edgeCost(ni)
        if (nd < dist[ni]) {
          dist[ni] = nd
          prevEdge[ni] = cur
          push(ni)
        }
      }
    }
    if (!done[goalIdx]) return null
    const indices: number[] = []
    for (let cur = goalIdx; cur >= 0; cur = prevEdge[cur]) {
      indices.push(cur)
      if (cur === startIdx) break
    }
    indices.reverse()
    return {
      edgeIds: indices.map((i) => this.idAt(i)),
      edgeIndices: indices,
      cost: dist[goalIdx],
      visited,
    }
  }

  // ---- 空間格子 ----
  /**
   * 外接円で登録する均一格子 CSR を構築する（任意）。
   * セル数が多すぎる場合はセルを大きくして上限に収める。
   */
  buildGrid(cellSize = 500): { cells: number; entries: number; cellSize: number } {
    const n = this.edgeCount
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, this.cx[i] - this.radius[i])
      maxX = Math.max(maxX, this.cx[i] + this.radius[i])
      minZ = Math.min(minZ, this.cz[i] - this.radius[i])
      maxZ = Math.max(maxZ, this.cz[i] + this.radius[i])
    }
    if (!Number.isFinite(minX)) {
      this.grid = { cellSize, minX: 0, minZ: 0, cols: 0, rows: 0, starts: new Uint32Array(1), entries: new Uint32Array(0), stamp: new Uint32Array(0), serial: 0 }
      return { cells: 0, entries: 0, cellSize }
    }
    let cs = Math.max(50, cellSize)
    let cols = Math.max(1, Math.ceil((maxX - minX) / cs))
    let rows = Math.max(1, Math.ceil((maxZ - minZ) / cs))
    while (cols * rows > 4_000_000) {
      cs *= 2
      cols = Math.max(1, Math.ceil((maxX - minX) / cs))
      rows = Math.max(1, Math.ceil((maxZ - minZ) / cs))
    }
    const counts = new Uint32Array(cols * rows)
    const cellRange = (i: number): [number, number, number, number] => [
      Math.max(0, Math.floor((this.cx[i] - this.radius[i] - minX) / cs)),
      Math.min(cols - 1, Math.floor((this.cx[i] + this.radius[i] - minX) / cs)),
      Math.max(0, Math.floor((this.cz[i] - this.radius[i] - minZ) / cs)),
      Math.min(rows - 1, Math.floor((this.cz[i] + this.radius[i] - minZ) / cs)),
    ]
    for (let i = 0; i < n; i++) {
      const [x0, x1, z0, z1] = cellRange(i)
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) counts[z * cols + x]++
    }
    const starts = new Uint32Array(cols * rows + 1)
    for (let c = 0; c < cols * rows; c++) starts[c + 1] = starts[c] + counts[c]
    const entries = new Uint32Array(starts[cols * rows])
    const fill = new Uint32Array(starts.subarray(0, cols * rows))
    for (let i = 0; i < n; i++) {
      const [x0, x1, z0, z1] = cellRange(i)
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const c = z * cols + x
          entries[fill[c]++] = i
        }
      }
    }
    this.grid = {
      cellSize: cs, minX, minZ, cols, rows, starts, entries,
      stamp: new Uint32Array(n), serial: 0,
    }
    return { cells: cols * rows, entries: entries.length, cellSize: cs }
  }

  disposeGrid(): void {
    this.grid = null
  }

  get hasGrid(): boolean {
    return this.grid !== null
  }

  /**
   * 中心 (x, z) 半径 r の円と外接円が交わるエッジを列挙する（重複なし）。
   * 格子が無ければ全走査にフォールバックする。戻り値は件数。
   */
  queryRadius(x: number, z: number, r: number, cb: (i: number) => void): number {
    let found = 0
    const hit = (i: number): boolean => {
      const dx = this.cx[i] - x
      const dz = this.cz[i] - z
      const rr = r + this.radius[i]
      return dx * dx + dz * dz <= rr * rr
    }
    const g = this.grid
    if (!g || g.cols === 0) {
      for (let i = 0; i < this.edgeCount; i++) if (hit(i)) { cb(i); found++ }
      return found
    }
    g.serial++
    if (g.serial >= 0xffffffff) {
      g.stamp.fill(0)
      g.serial = 1
    }
    const x0 = Math.max(0, Math.floor((x - r - g.minX) / g.cellSize))
    const x1 = Math.min(g.cols - 1, Math.floor((x + r - g.minX) / g.cellSize))
    const z0 = Math.max(0, Math.floor((z - r - g.minZ) / g.cellSize))
    const z1 = Math.min(g.rows - 1, Math.floor((z + r - g.minZ) / g.cellSize))
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cz * g.cols + cx
        for (let k = g.starts[c]; k < g.starts[c + 1]; k++) {
          const i = g.entries[k]
          if (g.stamp[i] === g.serial) continue
          g.stamp[i] = g.serial
          if (hit(i)) { cb(i); found++ }
        }
      }
    }
    return found
  }

  stats(): RoadCsrStats {
    const breakdown: Record<string, number> = {}
    const add = (key: string, bytes: number): void => { breakdown[key] = bytes }
    add('ids', (this.ids?.byteLength ?? 0) + (this.sortedIds?.byteLength ?? 0) + (this.sortedIdx?.byteLength ?? 0))
    add('fromTo', this.from.byteLength + this.to.byteLength)
    add('lanesWidthLimitKind', this.lanes.byteLength + (this.widthMm?.byteLength ?? this.widthF32!.byteLength) + this.limit.byteLength + this.kindFlags.byteLength)
    add('lengthBboxReverse', this.length.byteLength + this.cx.byteLength + this.cz.byteLength + this.radius.byteLength + this.reverse.byteLength)
    add('points', this.ptStarts.byteLength + this.xs.byteLength + this.ys.byteLength + this.zs.byteLength + this.cum.byteLength)
    add('nextPrev', this.nextStarts.byteLength + this.nextIds.byteLength + this.prevStarts.byteLength + this.prevIds.byteLength)
    add('signal', this.signalRow.byteLength + this.sigValue.byteLength + this.sigOffset.byteLength + this.sigGreen.byteLength + this.sigStart.byteLength + this.sigGroup.byteLength)
    add('extras', this.extrasBits.byteLength + this.nameIdx.byteLength + this.refIdx.byteLength + this.destIdx.byteLength + this.regsPacked.byteLength + this.npt0.byteLength + this.npt1.byteLength + this.bust0.byteLength + this.bust1.byteLength + this.taperStartAmount.byteLength + this.taperEndAmount.byteLength)
    add('turnBans', this.banBits.byteLength + this.banStarts.byteLength + this.banTo.byteLength + this.banT0.byteLength + this.banT1.byteLength)
    add('grid', this.grid ? this.grid.starts.byteLength + this.grid.entries.byteLength + this.grid.stamp.byteLength : 0)
    let arrayBufferBytes = 0
    for (const v of Object.values(breakdown)) arrayBufferBytes += v
    let dictChars = 0
    for (const s of this.dict) dictChars += s.length
    // V8 の文字列は概ね「ヘッダ約12〜24B＋本文（1文字1〜2B）」。
    // 日本語は2バイト文字として数える保守的な見積もり
    const dictHeapEstimateBytes = this.dict.length * 24 + dictChars * 2
    const totalBytes = arrayBufferBytes + dictHeapEstimateBytes
    return {
      edges: this.edgeCount,
      points: this.pointCountTotal,
      nextRefs: this.nextIds.length,
      prevRefs: this.prevIds.length,
      signalRows: this.sigValue.length,
      extrasRows: this.extrasBits.count,
      banRows: this.banBits.count,
      banRefs: this.banTo.length,
      dictStrings: this.dict.length,
      dictChars,
      arrayBufferBytes,
      dictHeapEstimateBytes,
      totalBytes,
      bytesPerEdge: this.edgeCount ? totalBytes / this.edgeCount : 0,
      widthExact: this.widthMm !== null,
      denseIds: this.ids === null,
      breakdown,
    }
  }
}

/**
 * Edge と同じプロパティ名で CSR を引く互換ビュー。
 * chunk.viewAt() の再利用カーソルと、materializeView() の個別ビューの両方に使う。
 * Edge 型が要る既存 API（RoadNetwork.sample 等）へは `as unknown as Edge` で渡せる。
 */
export class RoadCsrEdgeView {
  private chunk: RoadCsrChunk
  private idx: number

  constructor(chunk: RoadCsrChunk, idx: number) {
    this.chunk = chunk
    this.idx = idx
  }

  bind(chunk: RoadCsrChunk, idx: number): this {
    this.chunk = chunk
    this.idx = idx
    return this
  }

  get csrChunk(): RoadCsrChunk { return this.chunk }
  get csrIndex(): number { return this.idx }
  get id(): number { return this.chunk.idAt(this.idx) }
  get from(): number { return this.chunk.fromAt(this.idx) }
  get to(): number { return this.chunk.toAt(this.idx) }
  get lanes(): number { return this.chunk.lanesAt(this.idx) }
  get width(): number { return this.chunk.widthAt(this.idx) }
  get limit(): number { return this.chunk.limitAt(this.idx) }
  get kind(): RoadKind { return this.chunk.kindAt(this.idx) }
  get link(): boolean { return this.chunk.linkAt(this.idx) }
  get oneway(): boolean { return this.chunk.onewayAt(this.idx) }
  get bridge(): boolean { return this.chunk.bridgeAt(this.idx) }
  get tunnel(): boolean { return this.chunk.tunnelAt(this.idx) }
  get name(): string { return this.chunk.nameAt(this.idx) }
  get ref(): string { return this.chunk.refAt(this.idx) }
  get dest(): string { return this.chunk.destAt(this.idx) }
  get next(): Int32Array { return this.chunk.nextArray(this.idx) }
  get prev(): Int32Array { return this.chunk.prevArray(this.idx) }
  get xs(): Float32Array { return this.chunk.xsArray(this.idx) }
  get ys(): Float32Array { return this.chunk.ysArray(this.idx) }
  get zs(): Float32Array { return this.chunk.zsArray(this.idx) }
  get cum(): Float32Array { return this.chunk.cumArray(this.idx) }
  get length(): number { return this.chunk.lengthAt(this.idx) }
  get cx(): number { return this.chunk.cxAt(this.idx) }
  get cz(): number { return this.chunk.czAt(this.idx) }
  get radius(): number { return this.chunk.radiusAt(this.idx) }
  get sim(): boolean { return this.chunk.simAt(this.idx) }
  set sim(v: boolean) { this.chunk.setFlagAt(this.idx, F_SIM, v) }
  get reverseOf(): number { return this.chunk.reverseOfAt(this.idx) }
  set reverseOf(v: number) { this.chunk.setReverseOfAt(this.idx, v) }
  get reverseId(): number { return this.chunk.reverseIdAt(this.idx) }
  set reverseId(v: number) { this.chunk.setReverseIdAt(this.idx, v) }
  get signal(): number { return this.chunk.signalAt(this.idx) }
  set signal(v: number) { this.chunk.setSignalAt(this.idx, v) }
  get signalOffset(): number { return this.chunk.signalOffsetAt(this.idx) }
  set signalOffset(v: number) { this.chunk.setSignalOffsetAt(this.idx, v) }
  get signalGreen(): number { return this.chunk.signalGreenAt(this.idx) }
  set signalGreen(v: number) { this.chunk.setSignalGreenAt(this.idx, v) }
  get signalStart(): number { return this.chunk.signalStartAt(this.idx) }
  set signalStart(v: number) { this.chunk.setSignalStartAt(this.idx, v) }
  get signalGroup(): number { return this.chunk.signalGroupAt(this.idx) }
  set signalGroup(v: number) { this.chunk.setSignalGroupAt(this.idx, v) }
  get innerSignal(): boolean { return this.chunk.innerSignalAt(this.idx) }
  set innerSignal(v: boolean) { this.chunk.setFlagAt(this.idx, F_INNER_SIGNAL, v) }
  get stopSign(): boolean { return this.chunk.stopSignAt(this.idx) }
  set stopSign(v: boolean) { this.chunk.setFlagAt(this.idx, F_STOP_SIGN, v) }
  get noParking(): number { return this.chunk.noParkingAt(this.idx) }
  get noParkingTime(): [number, number] | undefined { return this.chunk.noParkingTimeAt(this.idx) }
  get busLane(): number { return this.chunk.busLaneAt(this.idx) }
  get busTime(): [number, number] | undefined { return this.chunk.busTimeAt(this.idx) }
  get noUturn(): boolean { return this.chunk.noUturnAt(this.idx) }
  get limitSrc(): number { return this.chunk.limitSrcAt(this.idx) }
  get taperStart(): { side: number; amount: number } | null { return this.chunk.taperStartAt(this.idx) }
  set taperStart(_v: { side: number; amount: number } | null) {
    throw new Error('RoadCsrEdgeView: taper は構築時に確定済みで書き換えできません')
  }
  get taperEnd(): { side: number; amount: number } | null { return this.chunk.taperEndAt(this.idx) }
  set taperEnd(_v: { side: number; amount: number } | null) {
    throw new Error('RoadCsrEdgeView: taper は構築時に確定済みで書き換えできません')
  }
  get turnBans(): { to: number; t?: [number, number] }[] { return this.chunk.turnBansAt(this.idx) }
  set turnBans(_v: { to: number; t?: [number, number] }[]) {
    throw new Error('RoadCsrEdgeView: turnBans は構築時に確定済みで書き換えできません')
  }
  banned(to: number, hour: number): boolean { return this.chunk.bannedAt(this.idx, to, hour) }
  get simLanes(): number { return this.chunk.simLanesAt(this.idx) }
  get pointCount(): number { return this.chunk.pointCountAt(this.idx) }
  segmentAt(s: number): number { return this.chunk.segmentAt(this.idx, s) }
  subdivide(): never {
    throw new Error('RoadCsrEdgeView: CSR 化後のエッジは subdivide できません（構築前に行ってください）')
  }
  shiftLateral(): never {
    throw new Error('RoadCsrEdgeView: CSR 化後のエッジは shiftLateral できません（構築前に行ってください）')
  }
}

/** Edge / RoadCsrEdgeView 共通のサンプリング（RoadNetwork.sample と同一計算） */
export function sampleEdgeLike(
  e: Pick<Edge, 'xs' | 'ys' | 'zs' | 'cum' | 'segmentAt'>,
  s: number,
  lateral: number,
  out: Sample,
): Sample {
  const i = e.segmentAt(s)
  const x0 = e.xs[i], z0 = e.zs[i], y0 = e.ys[i]
  const x1 = e.xs[i + 1], z1 = e.zs[i + 1], y1 = e.ys[i + 1]
  const segLen = Math.max(e.cum[i + 1] - e.cum[i], 1e-4)
  const t = Math.min(Math.max((s - e.cum[i]) / segLen, 0), 1)
  const dx = (x1 - x0) / segLen
  const dz = (z1 - z0) / segLen
  out.x = x0 + (x1 - x0) * t - dz * lateral
  out.z = z0 + (z1 - z0) * t + dx * lateral
  out.y = y0 + (y1 - y0) * t
  out.dx = dx
  out.dz = dz
  out.grade = (y1 - y0) / segLen
  return out
}
