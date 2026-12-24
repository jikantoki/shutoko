/**
 * 走行中の先読み範囲を、速度・進行方向・経路・処理の速さから決める純粋関数（R4 Opus7）。
 *
 * 以前は速度に関係なく半径 prefetchRadius（高画質 6,500m）の円を丸ごと予約し、
 * 案内中はさらに経路の先14kmまで予約していた。背後や遠方の分も統合と統合後の
 * 更新を使うため、低fpsでは必要な分の処理が後ろに溜まっていく。
 * ここでは「今の表示に必要な範囲」と「着く前に必要になる範囲」だけを予約する。
 * 表示半径（roadRadius）は変えず、必ずその外側まで含める。
 *
 * 近づけすぎてもいけない。タイルの統合は中心から2,600m以内の交差点を計算し直し、
 * 触れた路面を捨てて作り直す（RoadBuilder.addStreamed）。表示中の路面に届く距離で
 * 統合すると、足元の道路が一瞬消える。そこで「統合しても表示範囲に触れない距離」
 * （静かな範囲）までは、車が近づく前に必ず済ませる。
 */
import type { StreamArea } from '../../regionStream.ts'

/** required=今の表示に必要 / ahead=近づく前に統合を済ませておく / optional=あれば良い（起動待ちに数えない） */
export type PlannedKind = 'required' | 'ahead' | 'optional'

export interface PlannedArea extends StreamArea {
  kind: PlannedKind
}

export interface PredictInput {
  x: number
  z: number
  /** 車の前方向（単位ベクトル） */
  forwardX: number
  forwardZ: number
  /** m/s。後退は負 */
  speed: number
  /** 画質の道路表示半径（m）。メモリ段階で縮める前の値を渡す */
  roadRadius: number
  /** メモリ区分の先読み上限（m） */
  prefetchRadius: number
  /** メモリ劣化段階（0〜4） */
  memoryStage: number
  /** 1タイルの取得〜統合後の更新にかかっている時間（秒）。未計測は null */
  secPerTile: number | null
  /** 案内の残り経路 [x,z,…]。案内なしは null */
  route: ArrayLike<number> | null
  /** 経路から外れている。経路沿いの予約を捨てる */
  offRoute: boolean
}

export interface PredictPlan {
  areas: PlannedArea[]
  /** 今の表示に必要な半径（m） */
  requiredRadius: number
  /** 進行方向へ先読みする距離（m） */
  leadM: number
  horizonSec: number
  /** この中のタイルは、車が近づく前に統合を済ませておく（m） */
  quietRadius: number
}

/** 表示半径の外に足す余裕。交差点・壁の計算が隣の道路を見る分 */
export const REQUIRED_MARGIN_M = 300
/** 1タイルの統合が路面を作り直す範囲（タイル中心から）。Game.stepIntegrationJob の上限と同じ */
export const REBUILD_REACH_M = 2600
/** 路面の描画タイル（1km四方）の中心から角まで */
const ROAD_TILE_HALF_DIAG_M = 710
/** 道路タイル（2km四方）は、端から中心まで少なくともこれだけ離れている */
const TILE_HALF_M = 1000
/** 任意の輪の広さ。走っている間だけ、速度に応じて足す */
const OPTIONAL_RING_MAX_M = 1000
export const HORIZON_DEFAULT_SEC = 45
export const HORIZON_MIN_SEC = 30
export const HORIZON_MAX_SEC = 90
/** 2kmタイルを1列進むと新しく要るのは3〜4枚。測った時間のばらつきを見て1.5倍 */
const TILES_PER_ADVANCE = 4
const HORIZON_SAFETY = 1.5
/** 先読み範囲を置く間隔（m）。タイル（2,000m）の半分なら抜けない */
const LEAD_STEP_M = 1000
/** これより遅ければ止まっているとみなす（停車中の向きのゆれで予約を変えない） */
const MOVING_MPS = 1.5

const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback)

/** 何秒先までを先読みするか。処理が遅いほど長くする */
export function lookaheadSeconds(secPerTile: number | null): number {
  if (secPerTile === null || !Number.isFinite(secPerTile) || secPerTile <= 0) return HORIZON_DEFAULT_SEC
  return Math.min(HORIZON_MAX_SEC, Math.max(HORIZON_MIN_SEC, secPerTile * TILES_PER_ADVANCE * HORIZON_SAFETY))
}

/** 経路 [x,z,…] を先頭から distM まで、stepM ごとにたどる */
export function pointsAlong(route: ArrayLike<number>, distM: number, stepM: number): { x: number; z: number; d: number }[] {
  const out: { x: number; z: number; d: number }[] = []
  let acc = 0
  let next = stepM
  for (let i = 2; i + 1 < route.length; i += 2) {
    const ax = route[i - 2]
    const az = route[i - 1]
    const len = Math.hypot(route[i] - ax, route[i + 1] - az)
    if (!Number.isFinite(len)) break
    // 点が粗い経路でも抜けないよう、区間の途中にも置く
    while (len > 0 && next <= acc + len) {
      if (next > distM) return out
      const t = (next - acc) / len
      out.push({ x: ax + (route[i] - ax) * t, z: az + (route[i + 1] - az) * t, d: next })
      next += stepM
    }
    acc += len
  }
  return out
}

export function planStreaming(input: PredictInput): PredictPlan {
  const { x, z } = input
  const speed = finite(input.speed, 0)
  const v = Math.abs(speed)
  const moving = v > MOVING_MPS
  const cap = Math.max(1, finite(input.prefetchRadius, 1))
  // 表示半径がメモリ区分の上限を超える設定（カスタム画質）でも、表示に要る分は削らない
  const requiredRadius = Math.max(750, finite(input.roadRadius, 0) + REQUIRED_MARGIN_M)
  // 統合が表示範囲に触れない距離。メモリ区分の上限を超えてまでは広げない
  const quietRadius = Math.max(requiredRadius, Math.min(cap, requiredRadius - REQUIRED_MARGIN_M + REBUILD_REACH_M + ROAD_TILE_HALF_DIAG_M - TILE_HALF_M))
  const horizonSec = lookaheadSeconds(input.secPerTile)
  const leadM = moving ? Math.min(v * horizonSec, cap) : 0

  const areas: PlannedArea[] = [
    // 足元だけは失敗しても待たずに取り直す（regionStream は priority 0 をそう扱う）
    { x, z, radius: 750, priority: 0, kind: 'required' },
    { x, z, radius: requiredRadius, priority: 1, kind: 'required' },
  ]
  if (quietRadius > requiredRadius) areas.push({ x, z, radius: quietRadius, priority: 2, kind: 'ahead' })

  if (leadM > 0) {
    const sign = Math.sign(speed)
    const useRoute = !!input.route && !input.offRoute && sign > 0 && input.route.length >= 4
    const ahead = useRoute ? pointsAlong(input.route!, leadM, Math.min(LEAD_STEP_M, leadM)) : []
    // 経路の終わりや案内なしは、向いている方向へまっすぐ
    if (!ahead.length && !useRoute) {
      const step = Math.min(LEAD_STEP_M, leadM)
      for (let d = step; d < leadM + step - 1; d += step) {
        const at = Math.min(d, leadM)
        ahead.push({ x: x + input.forwardX * sign * at, z: z + input.forwardZ * sign * at, d: at })
      }
    }
    for (const a of ahead) areas.push({ x: a.x, z: a.z, radius: quietRadius, priority: 3, kind: 'ahead' })
  }

  // 急な方向転換への備え。停車中と、圧迫（段階1以上）では持たない
  if (moving && input.memoryStage < 1) {
    const ring = Math.min(cap, quietRadius + Math.min(OPTIONAL_RING_MAX_M, v * 20))
    if (ring > quietRadius) areas.push({ x, z, radius: ring, priority: 5, kind: 'optional' })
  }
  return { areas, requiredRadius, quietRadius, leadM, horizonSec }
}

/**
 * 1タイルあたりの処理時間（取得〜統合後の更新）の実測。
 * 待ちがある間だけ数え、待ちがない時間は「遅い」とみなさない。
 */
export class TileThroughput {
  private lastAt: number | null = null
  private lastDone = 0
  private busySec = 0
  private ema: number | null = null

  get secPerTile(): number | null {
    // 1枚も終わらないまま時間だけ過ぎているときは、その時間を下限として使う
    if (this.busySec > (this.ema ?? HORIZON_DEFAULT_SEC / (TILES_PER_ADVANCE * HORIZON_SAFETY))) return this.busySec
    return this.ema
  }

  /** done=統合後の更新まで終わった累計、backlog=残り */
  observe(nowSec: number, done: number, backlog: number): void {
    if (this.lastAt === null || nowSec < this.lastAt || done < this.lastDone) {
      this.lastAt = nowSec
      this.lastDone = done
      this.busySec = 0
      return
    }
    const finished = done - this.lastDone
    if (backlog > 0 || finished > 0) this.busySec += nowSec - this.lastAt
    this.lastAt = nowSec
    this.lastDone = done
    if (finished > 0) {
      const per = this.busySec / finished
      this.ema = this.ema === null ? per : this.ema + (per - this.ema) * 0.3
      this.busySec = 0
    } else if (backlog === 0) this.busySec = 0
  }
}
