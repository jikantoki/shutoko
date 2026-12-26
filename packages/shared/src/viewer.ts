/**
 * 観覧画面（/view）用の MOB 位置配信。
 *
 * プレイ中のクライアントには半径内の車だけを 5回/秒 送るが、観覧画面では
 * 全 MOB を地図に出したい。かといって全車の交通スナップショット（1台20バイト）を
 * そのまま配ると 14,000台で約280KB/回になるため、観覧専用に間引く:
 *
 * - 座標だけを丸めて 1台4バイト（x・z の u16。刻みは範囲に応じて 1m・2m・4m…）
 * - 1秒に1回だけ送る。あいだはクライアントが補間する
 * - 車の並び（スロット）はシミュレーションの配列順のまま固定し、
 *   動いていない車は 0xFFFF で表す。受け手はスロットごとに前回と補間できる
 * - 点の上限は VIEWER_MOB_MAX_DOTS 台。超える場合はシミュレーションごとに
 *   等間隔で抜き取る（2026-12-16追加。MOB上限が全体12万台まで緩和され、
 *   全車を出すと符号化が1秒ごとに全車の座標計算＝tickの大きなスパイクになり、
 *   観覧者1人あたり約260KB/秒の配信にもなるため。地図の点としては
 *   3万点あれば車列・渋滞の広がりは十分見える。既定280,000台でも上限を超えるため間引き表示になる。
 *   従来はスロット上限65,535で先頭から切れていたため、台数が多いと
 *   自転車や一般道の後半が丸ごと出なかった。等間隔の抜き取りで偏りをなくす）
 * - 座標の刻みは道路網の広がりから決める（±32,768m に収まれば1m刻み。
 *   横浜・千葉方面へ範囲を広げても端で潰れないよう、必要なら2m・4m刻みにする）
 * - 遠方の密度分は、実体の後ろのスロットへ区間ごとの代表点として出す
 *   （上限3万点のうち最大1万点を密度分に回す。1区間あたり最大4点。
 *   見た目台数全部は出さないが、車列・渋滞の広がりは見える）
 *
 * 観覧を申し出たクライアント（protocol の { t: 'view' }）にだけ送るので、
 * プレイ中のクライアントの通信量は増えない。符号化は観覧者の人数によらず
 * 1回だけ行い、同じバッファを全観覧者へ配る。
 */
import { createSample, RoadNetwork } from './network.ts'
import { edgeGeom, isBicycleType, type TrafficSim } from './traffic.ts'

/** バイナリの先頭バイト（交通スナップショットは 1、渋滞情報は 2） */
export const MSG_VIEWER_MOB = 3
/** 観覧画面に出す MOB の点の上限（超えた分は等間隔で抜き取る） */
export const VIEWER_MOB_MAX_DOTS = 30000
const HEADER = 16
const HEADER_V1 = 8
/** 1台 4バイト（x u16・z u16。座標 = (値 - 32768) × 刻み、0xFFFF は「いない」） */
const RECORD = 4
const OFFSET = 32768
const ABSENT = 0xffff

export interface ViewerMobSnapshot {
  /** スロット数（抜き取り後の点の枠の合計） */
  count: number
  /** 座標（x, z の並び。count 台分。いない車は active が 0） */
  positions: Float32Array
  active: Uint8Array
  /** 実際に動いている台数（抜き取った場合は全体の台数。表示用） */
  activeCount: number
  /** 点を抜き取って表示しているか（全体台数より点が少ない） */
  sampled: boolean
}

/** 道路網ごとの座標の刻み（2の冪の指数。範囲計算は初回だけ） */
const shiftCache = new WeakMap<RoadNetwork, number>()
function coordShift(net: RoadNetwork): number {
  let shift = shiftCache.get(net)
  if (shift !== undefined) return shift
  let extent = 0
  const { cx, cz, radius } = edgeGeom(net)
  for (let i = 0; i < cx.length; i++) {
    extent = Math.max(extent, Math.abs(cx[i]) + radius[i], Math.abs(cz[i]) + radius[i])
  }
  shift = 0
  // 値の範囲は 0..65534（0xFFFF は「いない」）なので、刻み × 32767 まで届く
  while (extent > 32767 * 2 ** shift && shift < 8) shift++
  shiftCache.set(net, shift)
  return shift
}

/** 全 MOB の座標を観覧用のバイナリにまとめる（サーバーが1秒ごとに呼ぶ） */
export function encodeViewerMob(net: RoadNetwork, sims: TrafficSim[]): ArrayBuffer {
  let total = 0
  let totalActive = 0
  let densitySlotsWanted = 0
  for (const sim of sims) {
    total += sim.vehicles.length
    totalActive += sim.activeCount
    densitySlotsWanted += sim.densityCells * 2
  }
  const shift = coordShift(net)
  const unit = 2 ** shift
  // 密度分の代表点に最大1万点を回し、残りを実体に配る
  const densitySlots = Math.min(10000, densitySlotsWanted, Math.max(0, VIEWER_MOB_MAX_DOTS - Math.min(total, 20000)))
  const entityBudget = VIEWER_MOB_MAX_DOTS - densitySlots
  // シミュレーションごとに台数比例で点の枠を配り、等間隔で抜き取る。
  // 枠の並びは毎回同じなので、台数が変わらない間はスロットごとに補間できる
  const strides = sims.map((sim) => {
    if (total <= entityBudget || sim.vehicles.length === 0) return 1
    const alloc = Math.max(1, Math.floor((entityBudget * sim.vehicles.length) / total))
    return Math.ceil(sim.vehicles.length / alloc)
  })
  let entityN = 0
  for (let i = 0; i < sims.length; i++) entityN += Math.ceil(sims[i].vehicles.length / strides[i])
  const n = entityN + densitySlots
  const buf = new ArrayBuffer(HEADER + n * RECORD)
  const u8 = new Uint8Array(buf)
  const u16 = new Uint16Array(buf)
  const u32 = new Uint32Array(buf)
  u8[0] = MSG_VIEWER_MOB
  u8[1] = 2 // 版（1 はヘッダ8バイト・1m刻み・全車。受け手は両方読める）
  u16[1] = n
  u32[1] = sims[0]?.tick ?? 0
  u32[2] = totalActive
  u8[12] = shift
  u8[13] = strides.some((st) => st > 1) ? 1 : 0 // 点を抜き取っているか
  const smp = createSample()
  let o = HEADER
  let k = 0
  for (let i = 0; i < sims.length; i++) {
    const stride = strides[i]
    const vehicles = sims[i].vehicles
    for (let vi = 0; vi < vehicles.length; vi += stride) {
      const v = vehicles[vi]
      const e = v.active ? net.allEdgeById(v.edge)! : undefined
      if (!e) {
        u16[o >> 1] = ABSENT
        u16[(o >> 1) + 1] = ABSENT
      } else {
        // 自転車は車線0の中心ではなく道路の左端（描画と同じ位置）
        const lat = isBicycleType(v.type)
          ? -Math.max(e.width / 2 - 0.5, 0.3)
          : RoadNetwork.laneOffset(e, Math.min(v.lanePos, e.simLanes - 1))
        net.sample(e, v.s, lat, smp)
        u16[o >> 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.x / unit) + OFFSET))
        u16[(o >> 1) + 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.z / unit) + OFFSET))
      }
      o += RECORD
      k++
    }
  }
  // 密度分の代表点（実体のスロットの後ろ。区間の台数に応じて最大4点）
  for (const sim of sims) {
    if (k >= n) break
    sim.forEachDensityCell((cell) => {
      if (k >= n || cell.count < 2) return
      const e = net.allEdgeById(cell.edge)!
      const dots = Math.min(4, Math.floor(cell.count / 3))
      for (let d = 0; d < dots && k < n; d++) {
        const sPos = cell.s0 + ((cell.s1 - cell.s0) * (d + 0.5)) / dots
        // 自転車の密度分も実体と同じく道路の左端に出す
        const lat =
          sim.mode === 'bicycle'
            ? -Math.max(e.width / 2 - 0.5, 0.3)
            : RoadNetwork.laneOffset(e, Math.min(d % cell.lanes, e.simLanes - 1))
        net.sample(e, sPos, lat, smp)
        u16[o >> 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.x / unit) + OFFSET))
        u16[(o >> 1) + 1] = Math.min(ABSENT - 1, Math.max(0, Math.round(smp.z / unit) + OFFSET))
        o += RECORD
        k++
      }
    })
  }
  // 使い切らなかったスロットは「いない」で埋める
  while (k < n) {
    u16[o >> 1] = ABSENT
    u16[(o >> 1) + 1] = ABSENT
    o += RECORD
    k++
  }
  return buf
}

export function decodeViewerMob(buf: ArrayBuffer): ViewerMobSnapshot {
  const dv = new DataView(buf)
  const version = dv.getUint8(1)
  const header = version >= 2 ? HEADER : HEADER_V1
  const unit = version >= 2 ? 2 ** dv.getUint8(12) : 1
  const n = Math.min(dv.getUint16(2, true), Math.max(0, Math.floor((buf.byteLength - header) / RECORD)))
  const positions = new Float32Array(n * 2)
  const active = new Uint8Array(n)
  let shownActive = 0
  let o = header
  for (let i = 0; i < n; i++) {
    const qx = dv.getUint16(o, true)
    const qz = dv.getUint16(o + 2, true)
    if (qx !== ABSENT && qz !== ABSENT) {
      active[i] = 1
      shownActive++
      positions[i * 2] = (qx - OFFSET) * unit
      positions[i * 2 + 1] = (qz - OFFSET) * unit
    }
    o += RECORD
  }
  const totalActive = version >= 2 ? dv.getUint32(8, true) : shownActive
  return { count: n, positions, active, activeCount: totalActive, sampled: version >= 2 ? dv.getUint8(13) === 1 : false }
}
