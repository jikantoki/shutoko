/**
 * 観覧画面（/view）用の MOB 位置配信。
 *
 * プレイ中のクライアントには半径内の車だけを 5回/秒 送るが、観覧画面では
 * 全 MOB を地図に出したい。かといって全車の交通スナップショット（1台20バイト）を
 * そのまま配ると 14,000台で約280KB/回になるため、観覧専用に間引く:
 *
 * - 座標だけを 1m 刻みに丸めて 1台4バイト（x・z の u16、原点は -32768m）
 * - 1秒に1回だけ送る（自転車込み15,500台で約62KB/秒）。あいだはクライアントが補間する
 * - 車の並び（スロット）はシミュレーションの配列順のまま固定し、
 *   動いていない車は 0xFFFF で表す。受け手はスロットごとに前回と補間できる
 *
 * 観覧を申し出たクライアント（protocol の { t: 'view' }）にだけ送るので、
 * プレイ中のクライアントの通信量は増えない。
 */
import { createSample, RoadNetwork } from './network.ts'
import { isBicycleType, type TrafficSim } from './traffic.ts'

/** バイナリの先頭バイト（交通スナップショットは 1、渋滞情報は 2） */
export const MSG_VIEWER_MOB = 3
const HEADER = 8
/** 1台 4バイト（x u16・z u16。座標 = 値 - 32768 m、0xFFFF は「いない」） */
const RECORD = 4
const OFFSET = 32768
const ABSENT = 0xffff

export interface ViewerMobSnapshot {
  /** スロット数（首都高＋一般道＋自転車の MOB の枠の合計） */
  count: number
  /** 座標（x, z の並び。count 台分。いない車は active が 0） */
  positions: Float32Array
  active: Uint8Array
  /** 実際に動いている台数 */
  activeCount: number
}

/** 全 MOB の座標を観覧用のバイナリにまとめる（サーバーが1秒ごとに呼ぶ） */
export function encodeViewerMob(net: RoadNetwork, sims: TrafficSim[]): ArrayBuffer {
  let total = 0
  for (const sim of sims) total += sim.vehicles.length
  const n = Math.min(total, 65535)
  const buf = new ArrayBuffer(HEADER + n * RECORD)
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  u8[0] = MSG_VIEWER_MOB
  u8[1] = 1 // 版
  u16[1] = n
  u32[1] = sims[0]?.tick ?? 0
  const smp = createSample()
  let o = HEADER
  let k = 0
  for (const sim of sims) {
    for (const v of sim.vehicles) {
      if (k >= n) break
      const e = v.active ? net.allEdges[v.edge] : undefined
      if (!e) {
        u16[o >> 1] = ABSENT
        u16[(o >> 1) + 1] = ABSENT
      } else {
        // 自転車は車線0の中心ではなく道路の左端（描画と同じ位置）
        const lat = isBicycleType(v.type)
          ? -Math.max(e.width / 2 - 0.5, 0.3)
          : RoadNetwork.laneOffset(e, Math.min(v.lanePos, e.simLanes - 1))
        net.sample(e, v.s, lat, smp)
        u16[o >> 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.x) + OFFSET))
        u16[(o >> 1) + 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.z) + OFFSET))
      }
      o += RECORD
      k++
    }
  }
  return buf
}

export function decodeViewerMob(buf: ArrayBuffer): ViewerMobSnapshot {
  const dv = new DataView(buf)
  const n = Math.min(dv.getUint16(2, true), Math.floor((buf.byteLength - HEADER) / RECORD))
  const positions = new Float32Array(n * 2)
  const active = new Uint8Array(n)
  let activeCount = 0
  let o = HEADER
  for (let i = 0; i < n; i++) {
    const qx = dv.getUint16(o, true)
    const qz = dv.getUint16(o + 2, true)
    if (qx !== ABSENT && qz !== ABSENT) {
      active[i] = 1
      activeCount++
      positions[i * 2] = qx - OFFSET
      positions[i * 2 + 1] = qz - OFFSET
    }
    o += RECORD
  }
  return { count: n, positions, active, activeCount }
}
