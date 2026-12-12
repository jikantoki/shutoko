/**
 * ナビ案内（目的地までのコース表示と、次の曲がり角の案内）。
 *
 * 経路そのものは自動運転と同じ探索（autopilot.ts の Autopilot.plan）で作り、
 * ここでは「経路上のどこまで進んだか」「次に曲がる交差点／分岐はどこか」を
 * 追跡するだけ。手動運転の案内と自動運転中の表示の両方で使う。
 *
 * - 曲がり角（マニューバ）はレッグの境目で、右左折・Uターンと、
 *   首都高の出入口・分岐（本線⇔ランプの切り替わり）を拾う。
 *   交差点が複数の短いエッジに分かれている場合は、30m以内の同じ向きの
 *   曲がりを1つにまとめる（案内が何度も出ないように）。
 * - 進捗は経路上の投影で測る。コースアウトは横ずれ（offDist）・
 *   経路区間でない道路にいるか（isOnRouteEdge）・逆向き走行（wrongWay）で
 *   検出し、呼び出し側（Game）が現在位置から再計算する。近道や後戻りで
 *   経路へ戻った場合は全区間から復帰先を探して進捗を合わせる。
 *
 * 描画に依存しない（Three.js を使わない）ので、Node でそのまま検証できる。
 */
import { RoadNetwork, createSample, turnType, type Edge } from '@shutoko/shared'
import type { PlannedRoute } from './autopilot.ts'

export type ManeuverDir = 'L' | 'R' | 'U' | 'S'

export interface Maneuver {
  /** 経路の始点からこの曲がり角までの距離（m） */
  at: number
  dir: ManeuverDir
  /** 曲がった先の道路名（なければ空） */
  roadName: string
  /** 首都高の分岐・出入口か（右左折ではなく分岐として案内する） */
  diverge: boolean
}

export interface NavUpdate {
  /** 経路の始点から進んだ距離（m） */
  progress: number
  /** 目的地までの残り距離（m） */
  remaining: number
  /**
   * 経路からの横ずれ（m）。経路へ投影できる場所が近くに無い
   * （大きく後戻りした・経路から離れた）ときは Infinity。
   * 以前は投影候補が消えると前回の小さい値が残り、コースアウトを
   * 検出できなかった。
   */
  offDist: number
  /** 経路の進行方向と逆向きに走っているか（Uターン・逆走の検出用） */
  wrongWay: boolean
  /** 次の曲がり角（なければ null = 目的地まで直進） */
  next: (Maneuver & { dist: number }) | null
  /** 目的地に着いたか（残りが短く、経路の近くにいる） */
  arrived: boolean
}

/** 曲がった先の道路名。名前がなければ路線番号、それもなければ高速／ランプの別 */
function roadLabel(e: Edge): string {
  if (e.name) return e.name
  if (e.ref) return e.ref
  if (e.kind === 'motorway') return e.link ? '首都高のランプ' : '首都高速'
  return ''
}

/** レッグの境目の向きの変化（右回りがプラス。turnType と同じ測り方） */
function turnAngle(from: Edge, to: Edge): number {
  const m = from.pointCount - 1
  const fx = from.xs[m] - from.xs[m - 1], fz = from.zs[m] - from.zs[m - 1]
  const k = Math.min(to.segmentAt(Math.min(20, to.length)) + 1, to.pointCount - 1)
  const tx = to.xs[k] - to.xs[0], tz = to.zs[k] - to.zs[0]
  return Math.atan2(fx * tz - fz * tx, fx * tx + fz * tz)
}

/** 経路から曲がり角の一覧を作る */
export function buildManeuvers(route: PlannedRoute): Maneuver[] {
  const out: Maneuver[] = []
  let at = 0
  for (let i = 0; i < route.legs.length - 1; i++) {
    const leg = route.legs[i]
    const next = route.legs[i + 1]
    at += leg.sTo - leg.sFrom
    const turn = turnType(leg.edge, next.edge)
    // 首都高の分岐・出入口（本線⇔ランプ、一般道⇔ランプの切り替わり）は
    // 直進寄りでも「分岐」として案内する
    const diverge =
      turn === 'S' &&
      (leg.edge.link !== next.edge.link ||
        (leg.edge.kind === 'motorway') !== (next.edge.kind === 'motorway'))
    if (turn === 'S' && !diverge) continue
    const dir: ManeuverDir = diverge
      ? turnAngle(leg.edge, next.edge) < -0.12
        ? 'L'
        : turnAngle(leg.edge, next.edge) > 0.12
          ? 'R'
          : 'S'
      : turn
    const m: Maneuver = { at, dir, roadName: roadLabel(next.edge), diverge }
    // 交差点が短いエッジに分かれていると、同じ向きの曲がりが続けて出る。
    // 30m以内の同じ向きは1つにまとめ、道路名は最後のものを使う
    const prev = out[out.length - 1]
    if (prev && m.at - prev.at < 30 && prev.dir === m.dir && prev.diverge === m.diverge) {
      if (m.roadName) prev.roadName = m.roadName
      continue
    }
    out.push(m)
  }
  return out
}

/**
 * コース描画用の点列（左端車線の中心をたどる）。
 * pts は [x, y, z] の繰り返し、cum は始点からの距離、xz は地図描画用の [x, z]。
 * 点はエッジの折れ点＋最大15m間隔で置く（20kmの経路でも1,500点程度）。
 */
export interface RoutePoints {
  pts: Float32Array
  cum: Float32Array
  xz: Float32Array
}

export function routePoints(net: RoadNetwork, route: PlannedRoute): RoutePoints {
  const pts: number[] = []
  const cum: number[] = []
  const xz: number[] = []
  const smp = createSample()
  let total = 0
  let lastX = NaN, lastZ = NaN
  for (const leg of route.legs) {
    const e = leg.edge
    const lane = RoadNetwork.laneOffset(e, 0)
    // 折れ点と、長い区間の中間点（15mごと）を集める
    const ss: number[] = [leg.sFrom]
    for (let i = 0; i < e.pointCount; i++) {
      if (e.cum[i] > leg.sFrom && e.cum[i] < leg.sTo) ss.push(e.cum[i])
    }
    ss.push(leg.sTo)
    ss.sort((a, b) => a - b)
    let prevS = ss[0]
    for (let i = 1; i < ss.length; i++) {
      const seg = ss[i] - prevS
      const steps = Math.max(1, Math.ceil(seg / 15))
      for (let k = i === 1 ? 0 : 1; k <= steps; k++) {
        const s = prevS + (seg * k) / steps
        net.sample(e, s, lane, smp)
        if (pts.length > 0 && Math.hypot(smp.x - lastX, smp.z - lastZ) < 1.5 && s < leg.sTo) continue
        if (pts.length > 0) total += Math.hypot(smp.x - lastX, smp.z - lastZ)
        pts.push(smp.x, smp.y, smp.z)
        cum.push(total)
        xz.push(smp.x, smp.z)
        lastX = smp.x
        lastZ = smp.z
      }
      prevS = ss[i]
    }
  }
  return { pts: new Float32Array(pts), cum: new Float32Array(cum), xz: new Float32Array(xz) }
}

export class RouteTracker {
  readonly route: PlannedRoute
  readonly maneuvers: Maneuver[]
  readonly points: RoutePoints
  /** レッグごとの始点の経路距離 */
  private legStart: number[] = []
  private legIndex = 0
  /** 全レッグ再探索を最後に行った位置（外れている間、毎フレーム全探索しないため） */
  private lastGlobalX = -Infinity
  private lastGlobalZ = -Infinity
  progress = 0
  offDist = 0

  constructor(net: RoadNetwork, route: PlannedRoute) {
    this.route = route
    this.maneuvers = buildManeuvers(route)
    this.points = routePoints(net, route)
    let at = 0
    for (const leg of route.legs) {
      this.legStart.push(at)
      at += leg.sTo - leg.sFrom
    }
  }

  /** 点 (x, z) をエッジの [sMin, sMax] に投影する */
  private project(e: Edge, x: number, z: number, sMin: number, sMax: number) {
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
    let bestS = clamp(sMin, 0, e.length)
    let bestD = Infinity
    const i0 = e.segmentAt(clamp(sMin, 0, e.length))
    const i1 = Math.min(e.pointCount - 2, e.segmentAt(clamp(sMax, 0, e.length)) + 1)
    for (let i = i0; i <= i1; i++) {
      const ax = e.xs[i], az = e.zs[i]
      const sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const t = clamp(((x - ax) * sx + (z - az) * sz) / l2, 0, 1)
      const d = Math.hypot(x - (ax + sx * t), z - (az + sz * t))
      if (d < bestD) {
        bestD = d
        bestS = e.cum[i] + Math.sqrt(l2) * t
      }
    }
    return { s: bestS, dist: bestD }
  }

  /**
   * 今いる道路（向きのあるエッジ）が経路の近く（今のレッグ前後）の
   * レッグかどうか。平行路や曲がり損ねた先の道路にいるかの判定に使う。
   * 逆向きエッジ（対面通行の反対車線）は経路のレッグとはみなさない。
   */
  isOnRouteEdge(edgeId: number): boolean {
    const legs = this.route.legs
    const from = Math.max(0, this.legIndex - 1)
    const to = Math.min(legs.length - 1, this.legIndex + 6)
    for (let i = from; i <= to; i++) {
      if (legs[i].edge.id === edgeId) return true
    }
    return false
  }

  /**
   * 現在位置で進捗を更新する。
   * heading は車の前向き（単位ベクトル）と前進速度（m/s、後退は負）。
   * 渡すと経路と逆向きに走っているか（wrongWay）も判定する。
   */
  update(
    x: number,
    z: number,
    heading?: { dx: number; dz: number; speed: number },
  ): NavUpdate {
    const legs = this.route.legs
    // 今のレッグの少し前から数レッグ先まで投影し、一番近いものを採用する。
    // 後戻りは少しだけ許す（交差点で膨らんだとき等）が、大きく巻き戻らない
    let best: { leg: number; progress: number; dist: number; s: number } | null = null
    const from = Math.max(0, this.legIndex - 1)
    const to = Math.min(legs.length - 1, this.legIndex + 6)
    for (let i = from; i <= to; i++) {
      const leg = legs[i]
      const p = this.project(leg.edge, x, z, leg.sFrom, leg.sTo)
      const progress = this.legStart[i] + (p.s - leg.sFrom)
      if (progress < this.progress - 40) continue
      if (!best || p.dist < best.dist - 1 || (p.dist < best.dist + 1 && progress > best.progress)) {
        best = { leg: i, progress, dist: p.dist, s: p.s }
      }
    }
    if (
      (!best || best.dist > 35) &&
      Math.hypot(x - this.lastGlobalX, z - this.lastGlobalZ) > 10
    ) {
      this.lastGlobalX = x
      this.lastGlobalZ = z
      // 近くのレッグに投影できない／大きく外れているときは、全レッグから
      // 経路へ戻れる場所を探す（近道で先のレッグへ合流した、大きく
      // 後戻りして前のレッグへ戻った等）。十分近いときだけ採用し、
      // そうでなければ「経路から外れている」として offDist を無限大にする
      // （前回の小さい値を残すとコースアウトを検出できない）。
      let rejoin: { leg: number; progress: number; dist: number; s: number } | null = null
      for (let i = 0; i < legs.length; i++) {
        // 近くのレッグも含める（大きく後戻りしたとき、戻った先は
        // 今のレッグ上だが進捗の後戻り制限で通常の投影から外れている）
        const leg = legs[i]
        const p = this.project(leg.edge, x, z, leg.sFrom, leg.sTo)
        if (p.dist > 12) continue
        const progress = this.legStart[i] + (p.s - leg.sFrom)
        if (!rejoin || p.dist < rejoin.dist) rejoin = { leg: i, progress, dist: p.dist, s: p.s }
      }
      if (rejoin && (!best || rejoin.dist < best.dist)) best = rejoin
    }
    let wrongWay = false
    if (best && best.dist <= 35) {
      this.legIndex = best.leg
      this.progress = Math.min(best.progress, this.route.totalLength)
      this.offDist = best.dist
      if (heading && heading.speed > 3) {
        // 経路上の投影点での進行方向と車の前向きを比べる。
        // 対面通行で逆向きに走ると横ずれは小さいままなので、向きで拾う
        const e = legs[best.leg].edge
        const i = Math.min(e.segmentAt(Math.min(best.s, e.length)), e.pointCount - 2)
        const sx = e.xs[i + 1] - e.xs[i], sz = e.zs[i + 1] - e.zs[i]
        const l = Math.hypot(sx, sz)
        if (l > 1e-6 && (heading.dx * sx + heading.dz * sz) / l < -0.5) wrongWay = true
      }
    } else {
      // 投影できるレッグが無い／大きく外れている。進捗は据え置き、
      // 横ずれは無限大として呼び出し側の再検索判定に確実に引っ掛ける
      this.offDist = best ? best.dist : Infinity
    }
    const remaining = Math.max(0, this.route.totalLength - this.progress)
    // 次の曲がり角（8m以内に迫ったものは通過したものとして次を出す）
    let next: NavUpdate['next'] = null
    for (const m of this.maneuvers) {
      if (m.at > this.progress + 8) {
        next = { ...m, dist: m.at - this.progress }
        break
      }
    }
    return {
      progress: this.progress,
      remaining,
      offDist: this.offDist,
      wrongWay,
      next,
      arrived: remaining < 25 && this.offDist < 40,
    }
  }

  /** 地図に描く点列（進んだ分を除いた残り。コピーせず subarray で返す） */
  remainingXz(): Float32Array {
    const cum = this.points.cum
    let i = 0
    while (i < cum.length - 1 && cum[i] < this.progress) i++
    return this.points.xz.subarray(i * 2)
  }
}

/** 案内の矢印と文言（HUD 表示用） */
export function maneuverLabel(m: Maneuver & { dist: number }): { arrow: string; text: string } {
  const arrow = m.dir === 'L' ? '←' : m.dir === 'R' ? '→' : m.dir === 'U' ? '↩' : '↑'
  const action =
    m.dir === 'L'
      ? m.diverge
        ? '左の分岐へ'
        : '左折'
      : m.dir === 'R'
        ? m.diverge
          ? '右の分岐へ'
          : '右折'
        : m.dir === 'U'
          ? 'Uターン'
          : '直進'
  const dist =
    m.dist < 30
      ? 'まもなく'
      : m.dist < 1000
        ? `${Math.round(m.dist / 10) * 10}m先`
        : `${(m.dist / 1000).toFixed(1)}km先`
  return { arrow, text: `${dist} ${action}` }
}
