/**
 * 渋滞情報（地図に黄色・赤の線で出す混雑区間）。
 *
 * MOB のいる道路を進行方向ごとの区間（エッジを約150mごとに割ったもの）に分け、
 * 区間ごとに「制限速度に対する平均速度の割合」と「1車線あたり1kmに何台いるか（密度）」と
 * 台数を、時定数20秒の指数移動平均でならす。信号待ちで一瞬止まっただけでは色が付かず、
 * 数十秒続く遅さ・固まりだけが黄色（混雑）・赤（渋滞）になる。
 *
 * 集計はサーバー（オフライン時は Web Worker）で2秒ごとに行い、色の付いた区間だけを
 * バイナリで配る。全体地図でも広域の渋滞が見える。
 * 生活道路・施設内の道（residential / service）は MOB がほぼ走らないので対象外。
 */
import type { DensityField } from './density.ts'
import { IntList } from './intList.ts'
import type { Edge, RoadNetwork } from './network.ts'
import { edgeGeom, type TrafficSim } from './traffic.ts'

/** 区間の長さの目安（m）。長いエッジはこの長さごとに割る */
export const CONGESTION_BIN_M = 150
/** 区間の番号をエッジ番号と1つの整数にまとめるための倍率（区間は最大でも32個） */
const BIN_STRIDE = 64
/** 移動平均の時定数（秒） */
const TAU_SEC = 20

/**
 * 色の判定（しきい値は実データ＋シミュレーションの分布から決めた。README の「地図」参照）。
 * 入るときと出るときで少し差を付け、境界で色が点滅しないようにする。
 */
export const CONGESTION_THRESHOLDS = {
  /** 黄色（混雑）: 平均速度が制限速度の60%未満、密度12台/km/車線以上、平均1.8台以上 */
  yellow: { ratio: 0.6, density: 12, count: 1.8, exitRatio: 0.7, exitDensity: 8, exitCount: 1 },
  /** 赤（渋滞）: 平均速度が制限速度の35%未満、密度18台/km/車線以上、平均2.2台以上 */
  red: { ratio: 0.35, density: 18, count: 2.2, exitRatio: 0.45, exitDensity: 12, exitCount: 1.4 },
} as const

/** エッジを何区間に割るか */
export function congestionBins(e: Edge): number {
  return Math.max(1, Math.ceil(e.length / CONGESTION_BIN_M))
}

/** 区間 bin が受け持つ、エッジ始点からの距離の範囲 [s0, s1]（m） */
export function congestionRange(e: Edge, bin: number): [number, number] {
  const n = congestionBins(e)
  const b = Math.min(n - 1, Math.max(0, bin))
  return [(e.length * b) / n, (e.length * (b + 1)) / n]
}

/** 色の付いた区間。level 1 = 黄色（混雑）、2 = 赤（渋滞） */
export interface CongestionSegment {
  /** 向きのあるエッジの番号（allEdges の番号。対面通行は向きごとに別） */
  edge: number
  bin: number
  level: 1 | 2
}

/**
 * エッジごとの集計用定数を型付き配列に写したもの（道路網ごとに1回だけ作る）。
 * 集計は全車を回すので、Edge オブジェクトと箱入りの小数を引かないようにする
 */
export interface CongestionGeom {
  bins: Uint8Array
  /** 制限速度の逆数（割合 = v × これ） */
  invLimitMs: Float32Array
  /** 密度 = 台数 × これ（区間長・車線数を織り込み済み） */
  densityFactor: Float32Array
  /** 集計対象か（生活道路・施設内の道は除く） */
  eligible: Uint8Array
  length: Float64Array
}
const congestionGeomCache = new WeakMap<RoadNetwork, CongestionGeom>()
/** 事前に計算した集計用の表を使わせる（サーバーの道路網イメージ simnet/ 用） */
export function primeCongestionGeom(net: RoadNetwork, g: CongestionGeom): void {
  congestionGeomCache.set(net, g)
}
export function congestionGeom(net: RoadNetwork): CongestionGeom {
  let g = congestionGeomCache.get(net)
  if (!g) {
    const n = net.allEdgeIdCapacity
    g = {
      bins: new Uint8Array(n), invLimitMs: new Float32Array(n),
      densityFactor: new Float32Array(n), eligible: new Uint8Array(n),
      // 長さは交通側の表と同じ値なので共有する（有向エッジ342万本で約27MB）
      length: edgeGeom(net).length,
    }
    const { bins, invLimitMs, densityFactor, eligible } = g
    net.eachEdge((e) => {
      const nb = congestionBins(e)
      bins[e.id] = nb
      invLimitMs[e.id] = 3.6 / e.limit
      const binLen = e.length / nb
      // 短いエッジは1台いるだけで密度が跳ねるので、長さは60m以上として数える
      densityFactor[e.id] = 1 / ((Math.max(binLen, 60) / 1000) * e.simLanes)
      eligible[e.id] = e.kind !== 'residential' && e.kind !== 'service' ? 1 : 0
    })
    congestionGeomCache.set(net, g)
  }
  return g
}

/**
 * 区間の状態の並び（1区間 ROW 個の倍精度）。
 * 割合（制限速度に対する平均速度）・密度（台/km/車線）・台数は移動平均、
 * 最後に車がいた集計時刻は車のいない間の減衰をまとめて適用するため、
 * 今回の台数・割合の合計は sample の作業用、制限速度の逆数・密度の係数は区間ごとの定数
 */
const ROW = 8
const R_RATIO = 0, R_DENSITY = 1, R_COUNT = 2, R_SEEN = 3, R_AGG_N = 4, R_AGG_RATIO = 5, R_INV_LIMIT = 6, R_FACTOR = 7
/** 区間の有無と色（0 = 状態なし、1 = 色なし、2 = 黄色、3 = 赤） */
const NO_STATE = 0

/**
 * 区間ごとの状態は、区間に初めて車が来たときに割り当てる行番号で引く型付き配列に持つ。
 *
 * 以前は区間キー → 小さいオブジェクトの Map で、集計のたびに一時のハッシュ表を作って
 * Map を引き直しており、一都三県では区間が多くその大半がキャッシュミスだった。
 * 密度セルは区間と1対1なので、セル番号 → 行番号の表を引くだけで済み、
 * 行も密度セルの並び（近い道が隣り合う順）に近い順で並ぶ。
 * 配る順（区間に初めて車が来た順。車がいなくなって消えた区間は、次に来たとき最後に付く）は以前と同じ
 */
export class CongestionTracker {
  private net: RoadNetwork
  /** 集計時刻（秒。sample の dtSec を積み上げる） */
  private nowSec = 0
  private rows = new Float64Array(ROW * 4096)
  private keys = new Int32Array(4096)
  private level = new Uint8Array(4096)
  private rowCount = 0
  /** 密度セルの番号 → 行番号+1（首都高・一般道の密度モデルごと） */
  private cellRow = new WeakMap<object, Int32Array>()
  /** 密度モデルのない道（オフラインの少台数など）の区間キー → 行番号 */
  private keyRow = new Map<number, number>()
  /** 状態のある行（車が来た順）。order の先頭から orderCount 個が有効 */
  private order = new Int32Array(4096)
  private orderCount = 0
  private used = new IntList(4096)

  /** 溜めた移動平均を捨てる（無人で交通が止まっていた明けに、古い渋滞表示を残さないため） */
  reset(): void {
    this.level.fill(NO_STATE)
    this.orderCount = 0
  }

  constructor(net: RoadNetwork) {
    this.net = net
  }

  /** 車のいなかった間の減衰を適用する（空いている状態へ時定数で戻す） */
  private decay(o: number, elapsed: number): void {
    if (elapsed <= 0) return
    const rows = this.rows
    const f = Math.exp(-elapsed / TAU_SEC)
    rows[o + R_RATIO] = 1.1 + (rows[o + R_RATIO] - 1.1) * f
    rows[o + R_DENSITY] *= f
    rows[o + R_COUNT] *= f
  }

  private newRow(edge: number, bin: number): number {
    if (this.rowCount === this.keys.length) {
      const n = this.rowCount * 2
      const grow = <T extends Float64Array | Int32Array | Uint8Array>(next: T, old: T): T => {
        next.set(old as never)
        return next
      }
      this.rows = grow(new Float64Array(n * ROW), this.rows)
      this.keys = grow(new Int32Array(n), this.keys)
      this.level = grow(new Uint8Array(n), this.level)
      this.order = grow(new Int32Array(n), this.order)
    }
    const r = this.rowCount++
    const geom = congestionGeom(this.net)
    this.keys[r] = edge * BIN_STRIDE + bin
    this.rows[r * ROW + R_INV_LIMIT] = geom.invLimitMs[edge]
    this.rows[r * ROW + R_FACTOR] = geom.densityFactor[edge]
    return r
  }

  /** 密度モデルのセル番号 → 行番号+1 の表（なければ作る） */
  private rowsOf(density: DensityField): Int32Array {
    let t = this.cellRow.get(density)
    if (!t) this.cellRow.set(density, (t = new Int32Array(density.cellCount)))
    return t
  }

  /** 区間 bin の行番号（初めてなら割り当てる） */
  private rowFor(density: DensityField | null, edge: number, bin: number): number {
    const first = density ? density.firstCellOf(edge) : -1
    if (first >= 0) {
      const table = this.rowsOf(density!)
      const r = table[first + bin] - 1
      if (r >= 0) return r
      // 密度モデルを後から作った場合に備え、キーで割り当て済みならそれを使う
      const known = this.keyRow.get(edge * BIN_STRIDE + bin)
      const row = known ?? this.newRow(edge, bin)
      table[first + bin] = row + 1
      return row
    }
    const key = edge * BIN_STRIDE + bin
    let r = this.keyRow.get(key)
    if (r === undefined) this.keyRow.set(key, (r = this.newRow(edge, bin)))
    return r
  }

  /**
   * MOB の現在位置から区間ごとの平均速度・密度・台数を測り、移動平均へ混ぜる。
   * dtSec は前回呼んでからの秒数（サーバー・Worker とも2秒ごとに呼ぶ）。
   * 車のいない区間の減衰は毎回全区間を回さず、次に車が来たとき／segments() でまとめて適用する
   */
  sample(sims: TrafficSim[], dtSec = 2, slice = 0, slices = 1): void {
    // slices 分割すると、エッジの組（trafficSliceTable）で分けて毎tick少しずつ集計できる
    // （密度セル約15万個を2秒ごとに一括集計すると100ms級のスパイクになるため。
    // 各区間は dtSec ごとに1回集計される点は変わらない）
    this.nowSec += dtSec / slices
    const alpha = 1 - Math.exp(-dtSec / TAU_SEC)
    const { bins, eligible, length } = congestionGeom(this.net)
    const used = this.used
    used.clear()
    const fround = Math.fround
    /** 今回の集計へ足す（台数 n 台・割合の合計 ratio。以前の単精度の表と同じ丸めで足す） */
    const add = (r: number, n: number, ratio: number): void => {
      const rows = this.rows
      const o = r * ROW
      if (rows[o + R_AGG_N] === 0) {
        used.push(r)
        rows[o + R_AGG_RATIO] = 0
      }
      rows[o + R_AGG_N] = fround(rows[o + R_AGG_N] + n)
      rows[o + R_AGG_RATIO] = fround(rows[o + R_AGG_RATIO] + ratio)
    }
    for (const sim of sims) {
      // 自転車は制限速度より遅いのが普通なので、渋滞判定には入れない
      if (sim.mode === 'bicycle') continue
      const density = sim.densityField
      const { vehicles } = sim
      // 車ごとの分割の番は、エッジが変わるときに交通側が書いてある（全車のエッジを引き直さない）
      const { sliceOf } = sim.scan
      for (let i = 0; i < vehicles.length; i++) {
        const k = sliceOf[i]
        if (k === 255 || (slices > 1 && k % slices !== slice)) continue
        const v = vehicles[i]
        const ei = v.edge
        if (!eligible[ei]) continue
        const nb = bins[ei]
        const bin = Math.min(nb - 1, Math.max(0, Math.floor((v.s / length[ei]) * nb)))
        const r = this.rowFor(density, ei, bin)
        const ratio = v.v * this.rows[r * ROW + R_INV_LIMIT]
        add(r, 1, ratio > 1.5 ? 1.5 : ratio)
      }
    }
    // 遠方の密度分も同じ区間へ混ぜる（実体＋密度で見た目台数になる。
    // 密度セルの区切りは渋滞集計と同じ約150mなので、そのまま同じキーに入る。
    // 1台未満のセルは単独では黄色の密度しきい値に届かないため省く。
    // 一般道の密度セルは約15万個あり、全セルを混ぜると集計が大きなスパイクになる）
    for (const sim of sims) {
      if (sim.mode === 'bicycle') continue
      const density = sim.densityField
      if (!density) continue
      const table = this.rowsOf(density)
      density.forEachCellRaw(1, (ei, bin, count, speed, cell) => {
        let r = table[cell] - 1
        if (r < 0) {
          if (!eligible[ei]) return
          r = this.rowFor(density, ei, bin)
        }
        const ratio = speed * this.rows[r * ROW + R_INV_LIMIT]
        add(r, count, (ratio > 1.5 ? 1.5 : ratio) * count)
      }, slice, slices)
    }
    const { rows, level } = this
    const now = this.nowSec
    for (let i = 0; i < used.count; i++) {
      const r = used.items[i]
      const o = r * ROW
      const n = rows[o + R_AGG_N]
      const density = n * rows[o + R_FACTOR]
      if (level[r] === NO_STATE) {
        // 初期値は「空いている」状態。起動直後（一般道の車がまだ止まっている）でも
        // いきなり真っ赤にならず、遅さが続いた区間だけが数十秒かけて色付く
        rows[o + R_RATIO] = 1
        rows[o + R_DENSITY] = 0
        rows[o + R_COUNT] = 0
        level[r] = 1
        this.order[this.orderCount++] = r
      } else if (now - rows[o + R_SEEN] > dtSec * 1.5) {
        // 車のいなかった間は空いている状態へ戻っていた分を先に適用する
        this.decay(o, now - rows[o + R_SEEN] - dtSec)
      }
      rows[o + R_SEEN] = now
      rows[o + R_RATIO] += (rows[o + R_AGG_RATIO] / n - rows[o + R_RATIO]) * alpha
      rows[o + R_DENSITY] += (density - rows[o + R_DENSITY]) * alpha
      rows[o + R_COUNT] += (n - rows[o + R_COUNT]) * alpha
      rows[o + R_AGG_N] = 0
    }
  }

  /** 今、色の付いている区間（黄色・赤）。判定にはヒステリシスを付ける */
  segments(): CongestionSegment[] {
    const { yellow, red } = CONGESTION_THRESHOLDS
    const { rows, order, keys } = this
    const now = this.nowSec
    const out: CongestionSegment[] = []
    let kept = 0
    for (let i = 0; i < this.orderCount; i++) {
      const r = order[i]
      const o = r * ROW
      let level = this.level[r] - 1
      // 車のいない区間は空いている状態へ戻していく（まとめて適用）
      const idle = now - rows[o + R_SEEN]
      if (idle > 0) {
        this.decay(o, idle)
        rows[o + R_SEEN] = now
        if (level === 0 && rows[o + R_DENSITY] < 0.5 && rows[o + R_COUNT] < 0.05) {
          this.level[r] = NO_STATE
          continue
        }
      }
      order[kept++] = r
      const ratio = rows[o + R_RATIO], density = rows[o + R_DENSITY], count = rows[o + R_COUNT]
      if (level === 2) {
        if (ratio > red.exitRatio || density < red.exitDensity || count < red.exitCount) level = 1
      }
      if (level === 1) {
        if (ratio > yellow.exitRatio || density < yellow.exitDensity || count < yellow.exitCount) level = 0
      }
      if (ratio < red.ratio && density >= red.density && count >= red.count) level = 2
      else if (level === 0 && ratio < yellow.ratio && density >= yellow.density && count >= yellow.count) level = 1
      this.level[r] = level + 1
      if (level === 1 || level === 2) out.push({ edge: Math.floor(keys[r] / BIN_STRIDE), bin: keys[r] % BIN_STRIDE, level })
    }
    this.orderCount = kept
    return out
  }

  /**
   * 旧形式（版1）で送信用のバイナリにまとめる。compact を申し出ない
   * 旧クライアント向けで、件数は u16 のため 65,535 区間が上限
   * （超えた分は赤を優先して残し、黄色から落とす。encodeCongestion 参照）
   */
  encode(): ArrayBuffer {
    return encodeCongestion(this.segments())
  }

  /**
   * 差分形式（版2）の全区間として送信用のバイナリにまとめる。
   * 件数は u32 なので 65,535 区間の上限がない。オフライン Worker は
   * 相手が同じ版のクライアント（CongestionDecoder が版2を読める）なので
   * こちらを使い、拡大で区間数が増えても遠方から欠けないようにする
   */
  encodeFull(): ArrayBuffer {
    return encodeCongestionDelta(this.segments(), null).buf
  }
}

// ---- 通信フォーマット（渋滞） ----

/** バイナリの先頭バイト（交通スナップショットは 1） */
export const MSG_CONGESTION = 2
const HEADER = 4
/** 1区間 6バイト（エッジ×64+区間 u32・色 u8・予備 u8） */
const RECORD = 6

/**
 * 旧形式（版1）の符号化。件数が u16 のため 65,535 区間が上限で、
 * compact を申し出ない旧クライアント向けにだけ使う（現行クライアントは
 * hello / view で compact を申し出し、件数 u32 の差分形式（版2）で受けるため
 * 上限に当たらない。オフライン Worker も版2の全区間形式を使う）。
 * 上限を超えた場合は並び順で黙って切り捨てず、赤（渋滞）を優先して残し、
 * 黄色（混雑）から落とす。形式自体を変えると旧クライアントが読めなくなるため、
 * 上限の撤廃は版2への移行で済ませ、版1は互換維持に留める
 */
export function encodeCongestion(segs: CongestionSegment[]): ArrayBuffer {
  const n = Math.min(segs.length, 65535)
  const buf = new ArrayBuffer(HEADER + n * RECORD)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_CONGESTION)
  dv.setUint8(1, 1) // 版
  dv.setUint16(2, n, true)
  let o = HEADER
  let written = 0
  // 上限内なら従来どおりの並び。超えた場合だけ赤→黄の順に詰める
  const passes: (1 | 2 | 0)[] = segs.length > n ? [2, 1] : [0]
  for (const level of passes) {
    for (const seg of segs) {
      if (written >= n) break
      if (level !== 0 && seg.level !== level) continue
      dv.setUint32(o, seg.edge * BIN_STRIDE + seg.bin, true)
      dv.setUint8(o + 4, seg.level)
      o += RECORD
      written++
    }
  }
  return buf
}

export function decodeCongestion(buf: ArrayBuffer): CongestionSegment[] {
  const dv = new DataView(buf)
  const n = Math.min(dv.getUint16(2, true), Math.floor((buf.byteLength - HEADER) / RECORD))
  const out: CongestionSegment[] = []
  let o = HEADER
  for (let i = 0; i < n; i++) {
    const key = dv.getUint32(o, true)
    const level = dv.getUint8(o + 4) === 2 ? 2 : 1
    out.push({ edge: Math.floor(key / BIN_STRIDE), bin: key % BIN_STRIDE, level })
    o += RECORD
  }
  return out
}

/**
 * 渋滞情報の差分形式（版2。hello / view で compact を申し出たクライアントだけ）。
 * 全区間を2秒ごとに送ると、現実的な密度（色の付いた区間約2.7万）では
 * 1人あたり約82KB/秒・1000人で約656Mbpsになり回線を支配してしまう。
 * 色は時定数20秒の移動平均でゆっくり変わるため、変わった区間だけを送る。
 * 形式: ヘッダ8バイト（種別・版=2・全区間か差分かの印・予備・件数u32）
 * ＋1区間5バイト（エッジ×64+区間 u32・色 u8。差分では色0=消えた区間）。
 * 全区間（印=1）は接続直後と定期的な同期（取りこぼし対策）に使い、
 * 差分（印=0）はそれ以外。受信側は CongestionDecoder で状態を保持する
 */
const DELTA_HEADER = 8
const DELTA_RECORD = 5

export function encodeCongestionDelta(
  segs: CongestionSegment[],
  prev: Map<number, number> | null,
): { buf: ArrayBuffer; state: Map<number, number> } {
  const state = new Map<number, number>()
  for (const s of segs) state.set(s.edge * BIN_STRIDE + s.bin, s.level)
  const full = prev === null
  const changes: [number, number][] = []
  if (full) {
    for (const [key, level] of state) changes.push([key, level])
  } else {
    for (const [key, level] of state) if (prev.get(key) !== level) changes.push([key, level])
    for (const key of prev.keys()) if (!state.has(key)) changes.push([key, 0])
  }
  const buf = new ArrayBuffer(DELTA_HEADER + changes.length * DELTA_RECORD)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_CONGESTION)
  dv.setUint8(1, 2)
  dv.setUint8(2, full ? 1 : 0)
  dv.setUint32(4, changes.length, true)
  let o = DELTA_HEADER
  for (const [key, level] of changes) {
    dv.setUint32(o, key, true)
    dv.setUint8(o + 4, level)
    o += DELTA_RECORD
  }
  return { buf, state }
}

/** 渋滞情報の受信側（版1の全区間と版2の全区間／差分のどちらも受けて、現在の全区間を返す） */
export class CongestionDecoder {
  private state = new Map<number, 1 | 2>()

  apply(buf: ArrayBuffer): CongestionSegment[] {
    const dv = new DataView(buf)
    if (dv.getUint8(1) !== 2) {
      const segs = decodeCongestion(buf)
      this.state.clear()
      for (const s of segs) this.state.set(s.edge * BIN_STRIDE + s.bin, s.level)
      return segs
    }
    const full = dv.getUint8(2) === 1
    const n = Math.min(dv.getUint32(4, true), Math.floor((buf.byteLength - DELTA_HEADER) / DELTA_RECORD))
    if (full) this.state.clear()
    let o = DELTA_HEADER
    for (let i = 0; i < n; i++) {
      const key = dv.getUint32(o, true)
      const level = dv.getUint8(o + 4)
      if (level === 1 || level === 2) this.state.set(key, level)
      else this.state.delete(key)
      o += DELTA_RECORD
    }
    const out: CongestionSegment[] = []
    for (const [key, level] of this.state)
      out.push({ edge: Math.floor(key / BIN_STRIDE), bin: key % BIN_STRIDE, level })
    return out
  }
}
