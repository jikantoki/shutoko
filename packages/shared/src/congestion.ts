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
import { trafficSliceTable } from './density.ts'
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

interface SegmentState {
  /** 制限速度に対する平均速度の割合（移動平均） */
  ratio: number
  /** 密度（台/km/車線、移動平均） */
  density: number
  /** 台数（移動平均） */
  count: number
  level: 0 | 1 | 2
  /** 最後に車がいた集計時刻（秒）。車のいない間の減衰は次に触るときにまとめて適用する */
  lastSeen: number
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

export class CongestionTracker {
  private state = new Map<number, SegmentState>()
  private net: RoadNetwork
  /** 集計時刻（秒。sample の dtSec を積み上げる） */
  private nowSec = 0
  /**
   * 集計用の一時表（開番地法のハッシュ表を型付き配列で持つ）。
   * Map と小さいオブジェクトの確保が集計スパイクの主因だったため。
   * 使ったスロットだけ used に覚えて、次回はそこだけ空に戻す
   */
  private aggCap = 1 << 16
  private aggKeys = new Int32Array(this.aggCap).fill(-1)
  private aggN = new Float32Array(this.aggCap)
  private aggRatio = new Float32Array(this.aggCap)
  private aggUsed: number[] = []

  /** 溜めた移動平均を捨てる（無人で交通が止まっていた明けに、古い渋滞表示を残さないため） */
  reset(): void {
    this.state.clear()
  }

  constructor(net: RoadNetwork) {
    this.net = net
  }

  /** 車のいなかった間の減衰を適用する（空いている状態へ時定数で戻す） */
  private decay(st: SegmentState, elapsed: number): void {
    if (elapsed <= 0) return
    const f = Math.exp(-elapsed / TAU_SEC)
    st.ratio = 1.1 + (st.ratio - 1.1) * f
    st.density *= f
    st.count *= f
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
    const geom = congestionGeom(this.net)
    const { bins, invLimitMs, eligible, length } = geom
    const sliceOf = trafficSliceTable(this.net)
    // 一時表が足りなければ広げる（区間数は台数に比例する）
    // 分割時は1回に触る密度セルが約1/slices なので、表もその分小さくて足りる（大きい表は
    // 毎回ばらばらの場所を読むことになり遅い）。実体は1か所に集まりうるので全台ぶん見込む
    let need = 4096
    for (const sim of sims)
      if (sim.mode !== 'bicycle') need += sim.vehicles.length + Math.min(sim.densityCells, (sim.densityCells / slices) * 1.5)
    while (this.aggCap < need * 2) {
      this.aggCap *= 2
      this.aggKeys = new Int32Array(this.aggCap).fill(-1)
      this.aggN = new Float32Array(this.aggCap)
      this.aggRatio = new Float32Array(this.aggCap)
    }
    const mask = this.aggCap - 1
    const keys = this.aggKeys
    const aggN = this.aggN
    const aggRatio = this.aggRatio
    const used = this.aggUsed
    used.length = 0
    for (const sim of sims) {
      // 自転車は制限速度より遅いのが普通なので、渋滞判定には入れない
      if (sim.mode === 'bicycle') continue
      for (const v of sim.vehicles) {
        if (!v.active) continue
        const ei = v.edge
        if (!eligible[ei]) continue
        if (slices > 1 && sliceOf[ei] % slices !== slice) continue
        const nb = bins[ei]
        const bin = Math.min(nb - 1, Math.max(0, Math.floor((v.s / length[ei]) * nb)))
        const key = ei * BIN_STRIDE + bin
        let slot = (key * 2654435761) & mask
        while (keys[slot] !== -1 && keys[slot] !== key) slot = (slot + 1) & mask
        if (keys[slot] === -1) {
          keys[slot] = key
          aggN[slot] = 0
          aggRatio[slot] = 0
          used.push(slot)
        }
        aggN[slot]++
        const ratio = v.v * invLimitMs[ei]
        aggRatio[slot] += ratio > 1.5 ? 1.5 : ratio
      }
    }
    // 遠方の密度分も同じ区間へ混ぜる（実体＋密度で見た目台数になる。
    // 密度セルの区切りは渋滞集計と同じ約150mなので、そのまま同じキーに入る。
    // 1台未満のセルは単独では黄色の密度しきい値に届かないため省く。
    // 一般道の密度セルは約15万個あり、全セルを混ぜると集計が大きなスパイクになる）
    for (const sim of sims) {
      if (sim.mode === 'bicycle') continue
      sim.forEachDensityCellRaw(1, (ei, bin, count, speed) => {
        if (!eligible[ei]) return
        const key = ei * BIN_STRIDE + bin
        let slot = (key * 2654435761) & mask
        while (keys[slot] !== -1 && keys[slot] !== key) slot = (slot + 1) & mask
        if (keys[slot] === -1) {
          keys[slot] = key
          aggN[slot] = 0
          aggRatio[slot] = 0
          used.push(slot)
        }
        aggN[slot] += count
        const ratio = speed * invLimitMs[ei]
        aggRatio[slot] += (ratio > 1.5 ? 1.5 : ratio) * count
      }, slice, slices)
    }
    for (const slot of used) {
      const key = keys[slot]
      const n = aggN[slot]
      const density = n * geom.densityFactor[Math.floor(key / BIN_STRIDE)]
      let st = this.state.get(key)
      // 初期値は「空いている」状態。起動直後（一般道の車がまだ止まっている）でも
      // いきなり真っ赤にならず、遅さが続いた区間だけが数十秒かけて色付く
      if (!st) this.state.set(key, (st = { ratio: 1, density: 0, count: 0, level: 0, lastSeen: this.nowSec }))
      else if (this.nowSec - st.lastSeen > dtSec * 1.5) {
        // 車のいなかった間は空いている状態へ戻っていた分を先に適用する
        this.decay(st, this.nowSec - st.lastSeen - dtSec)
      }
      st.lastSeen = this.nowSec
      st.ratio += (aggRatio[slot] / n - st.ratio) * alpha
      st.density += (density - st.density) * alpha
      st.count += (n - st.count) * alpha
      keys[slot] = -1
    }
  }

  /** 今、色の付いている区間（黄色・赤）。判定にはヒステリシスを付ける */
  segments(): CongestionSegment[] {
    const { yellow, red } = CONGESTION_THRESHOLDS
    const out: CongestionSegment[] = []
    for (const [key, st] of this.state) {
      // 車のいない区間は空いている状態へ戻していく（まとめて適用）
      const idle = this.nowSec - st.lastSeen
      if (idle > 0) {
        this.decay(st, idle)
        st.lastSeen = this.nowSec
        if (st.level === 0 && st.density < 0.5 && st.count < 0.05) {
          this.state.delete(key)
          continue
        }
      }
      if (st.level === 2) {
        if (st.ratio > red.exitRatio || st.density < red.exitDensity || st.count < red.exitCount) st.level = 1
      }
      if (st.level === 1) {
        if (st.ratio > yellow.exitRatio || st.density < yellow.exitDensity || st.count < yellow.exitCount) st.level = 0
      }
      if (st.ratio < red.ratio && st.density >= red.density && st.count >= red.count) st.level = 2
      else if (st.level === 0 && st.ratio < yellow.ratio && st.density >= yellow.density && st.count >= yellow.count)
        st.level = 1
      const level = st.level
      if (level === 1 || level === 2) out.push({ edge: Math.floor(key / BIN_STRIDE), bin: key % BIN_STRIDE, level })
    }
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
