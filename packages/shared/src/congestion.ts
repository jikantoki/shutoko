/**
 * 渋滞情報（地図に黄色・赤の線で出す混雑区間）。
 *
 * MOB のいる道路を進行方向ごとの区間（エッジを約150mごとに割ったもの）に分け、
 * 区間ごとに「制限速度に対する平均速度の割合」と「1車線あたり1kmに何台いるか（密度）」と
 * 台数を、時定数20秒の指数移動平均でならす。信号待ちで一瞬止まっただけでは色が付かず、
 * 数十秒続く遅さ・固まりだけが黄色（混雑）・赤（渋滞）になる。
 *
 * 集計はサーバー（オフライン時は Web Worker）で行い、色の付いた区間だけを
 * 2秒ごとにバイナリで配る。全体地図でも広域の渋滞が見える。
 * 生活道路・施設内の道（residential / service）は MOB がほぼ走らないので対象外。
 */
import type { Edge, RoadNetwork } from './network.ts'
import type { TrafficSim } from './traffic.ts'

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
}

export class CongestionTracker {
  private state = new Map<number, SegmentState>()
  private net: RoadNetwork
  /** 集計用の作業領域（毎回作り直さない） */
  private agg = new Map<number, { n: number; ratio: number }>()
  private aggPool: { n: number; ratio: number }[] = []

  /** 溜めた移動平均を捨てる（無人で交通が止まっていた明けに、古い渋滞表示を残さないため） */
  reset(): void {
    this.state.clear()
  }

  constructor(net: RoadNetwork) {
    this.net = net
  }

  /**
   * MOB の現在位置から区間ごとの平均速度・密度・台数を測り、移動平均へ混ぜる。
   * dtSec は前回呼んでからの秒数（サーバー・Worker とも1秒ごとに呼ぶ）。
   */
  sample(sims: TrafficSim[], dtSec = 1): void {
    const alpha = 1 - Math.exp(-dtSec / TAU_SEC)
    const agg = this.agg
    agg.clear()
    for (const sim of sims) {
      // 自転車は制限速度より遅いのが普通なので、渋滞判定には入れない
      if (sim.mode === 'bicycle') continue
      for (const v of sim.vehicles) {
        if (!v.active) continue
        const e = this.net.allEdges[v.edge]
        if (!e || e.kind === 'residential' || e.kind === 'service') continue
        const nb = congestionBins(e)
        const bin = Math.min(nb - 1, Math.max(0, Math.floor((v.s / e.length) * nb)))
        const key = v.edge * BIN_STRIDE + bin
        let a = agg.get(key)
        if (!a) {
          a = this.aggPool.pop() ?? { n: 0, ratio: 0 }
          a.n = 0
          a.ratio = 0
          agg.set(key, a)
        }
        a.n++
        a.ratio += Math.min(1.5, v.v / (e.limit / 3.6))
      }
    }
    for (const [key, a] of agg) {
      const e = this.net.allEdges[Math.floor(key / BIN_STRIDE)]
      const binLen = e.length / congestionBins(e)
      // 短いエッジは1台いるだけで密度が跳ねるので、長さは60m以上として数える
      const density = a.n / ((Math.max(binLen, 60) / 1000) * e.simLanes)
      let st = this.state.get(key)
      // 初期値は「空いている」状態。起動直後（一般道の車がまだ止まっている）でも
      // いきなり真っ赤にならず、遅さが続いた区間だけが数十秒かけて色付く
      if (!st) this.state.set(key, (st = { ratio: 1, density: 0, count: 0, level: 0 }))
      st.ratio += (a.ratio / a.n - st.ratio) * alpha
      st.density += (density - st.density) * alpha
      st.count += (a.n - st.count) * alpha
    }
    for (const a of agg.values()) this.aggPool.push(a)
    // 車のいない区間は「空いている」へ戻していく
    for (const [key, st] of this.state) {
      if (agg.has(key)) continue
      st.ratio += (1.1 - st.ratio) * alpha
      st.density += (0 - st.density) * alpha
      st.count += (0 - st.count) * alpha
      if (st.level === 0 && st.density < 0.5 && st.count < 0.05) this.state.delete(key)
    }
  }

  /** 今、色の付いている区間（黄色・赤）。判定にはヒステリシスを付ける */
  segments(): CongestionSegment[] {
    const { yellow, red } = CONGESTION_THRESHOLDS
    const out: CongestionSegment[] = []
    for (const [key, st] of this.state) {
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

  /** 送信用のバイナリにまとめる */
  encode(): ArrayBuffer {
    return encodeCongestion(this.segments())
  }
}

// ---- 通信フォーマット（渋滞） ----

/** バイナリの先頭バイト（交通スナップショットは 1） */
export const MSG_CONGESTION = 2
const HEADER = 4
/** 1区間 6バイト（エッジ×64+区間 u32・色 u8・予備 u8） */
const RECORD = 6

export function encodeCongestion(segs: CongestionSegment[]): ArrayBuffer {
  const n = Math.min(segs.length, 65535)
  const buf = new ArrayBuffer(HEADER + n * RECORD)
  const dv = new DataView(buf)
  dv.setUint8(0, MSG_CONGESTION)
  dv.setUint8(1, 1) // 版
  dv.setUint16(2, n, true)
  let o = HEADER
  for (let i = 0; i < n; i++) {
    dv.setUint32(o, segs[i].edge * BIN_STRIDE + segs[i].bin, true)
    dv.setUint8(o + 4, segs[i].level)
    o += RECORD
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
