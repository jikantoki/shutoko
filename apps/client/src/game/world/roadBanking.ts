/**
 * K2: カーブのバンク（片勾配・カント）。
 *
 * 中心線の曲率から横断勾配を推定し、路面・壁・路面標示・プレイヤー/MOB の
 * 高さとロールをすべて同じ値で傾ける。中心線の高さ（ys）は変えず、
 * 横位置 lat（右がプラス）での路面高さは「中心高さ + cant * lat」。
 * cant は符号つき横断勾配（dy/dlat）。右カーブでは右側が低くなるので負。
 *
 * 推定の根拠（実測ではない。docs/roads-traffic.md「カーブのバンク」参照）:
 * - 必要片勾配は設計速度 v・曲率 κ に対して e ≒ f * v^2 * κ / g。
 *   f は摩擦で受け持つ分を除いた配分率（0.4〜0.55）。
 * - 上限は道路構造令の片勾配の範囲に寄せ、ランプ 7%・本線 6%・
 *   一般道 3.5%/3%。生活道路・施設内道路とトンネルは 0
 *   （トンネルは箱の壁・天井が水平前提のため。橋はバンクする）。
 * - 0.4% の排水クラウン相当を差し引くので、直線と緩いカーブ
 *   （本線で半径約3.2km以上）は 0 になる。
 * - 曲率は前後 ±15〜18m の3点の外接円で測り、±20m 移動平均2回と
 *   すり付け率（相対勾配）の上限で滑らかにする。分岐・合流・交差点で
 *   接続先の種別が変わる端では、ランプ50m・一般道18mかけて 0 へ戻す。
 *   同種別でほぼ直進する接続（エッジの分割点）では戻さず、
 *   接続先の線形を延長して曲率を測るので、分割点で段差はできない。
 *
 * Three.js に依存しない純粋計算。BankingField は net ごとに1つ共有し
 * （bankingFor）、描画・当たり判定・MOB が同じプロファイルを読む。
 */
import type { Edge, RoadNetwork } from '@shutoko/shared'

export interface BankingParams {
  /** 片勾配の上限（絶対値） */
  maxCant: number
  /** 設計速度（m/s） */
  designSpeed: number
  /** v^2κ/g のうち片勾配で受け持つ配分率 */
  share: number
  /** 曲率を測る前後の距離（m） */
  curveWindow: number
  /** 分岐・交差点の端で 0 へ戻す長さ（m） */
  taperM: number
}

const G = 9.81
/** 排水クラウン相当の差し引き（これ以下の必要片勾配は付けない） */
export const CANT_CROWN = 0.004
/** すり付けの相対勾配上限（路面端が中心に対して上がる速さ） */
const REL_GRAD_MOTORWAY = 0.006
const REL_GRAD_GROUND = 0.008

/** エッジの種別ごとのバンク参数。null = バンクしない */
export function bankingParams(e: Pick<Edge, 'kind' | 'link' | 'tunnel'>): BankingParams | null {
  if (e.tunnel) return null
  switch (e.kind) {
    case 'motorway':
      return e.link
        ? { maxCant: 0.07, designSpeed: 40 / 3.6, share: 0.55, curveWindow: 18, taperM: 50 }
        : { maxCant: 0.06, designSpeed: 60 / 3.6, share: 0.45, curveWindow: 18, taperM: 50 }
    case 'trunk':
    case 'primary':
      return { maxCant: 0.035, designSpeed: 50 / 3.6, share: 0.4, curveWindow: 15, taperM: 18 }
    case 'secondary':
    case 'tertiary':
      return { maxCant: 0.03, designSpeed: 40 / 3.6, share: 0.4, curveWindow: 15, taperM: 18 }
    default:
      return null
  }
}

/**
 * 符号つき曲率 κ（1/m、右カーブがプラス）→ 符号つき横断勾配 cant。
 * 右カーブでは内側（右）が低いので cant は負。|κ| に対して単調で上限つき。
 */
export function cantForCurvature(kappa: number, p: BankingParams): number {
  const e = (p.share * p.designSpeed * p.designSpeed * Math.abs(kappa)) / G - CANT_CROWN
  if (e <= 0) return 0
  return -Math.sign(kappa) * Math.min(p.maxCant, e)
}

/** すり付け率の上限（cant が 1m 進む間に変われる量） */
export function cantRunoffRate(e: Pick<Edge, 'kind' | 'width'>): number {
  const hw = Math.max(e.width / 2, 3)
  return e.kind === 'motorway'
    ? Math.min(0.002, Math.max(0.0008, REL_GRAD_MOTORWAY / hw))
    : Math.min(0.0025, Math.max(0.001, REL_GRAD_GROUND / hw))
}

interface Pt { x: number; z: number; s: number }

/** 折れ線上の距離 s の点（端の外は端点）。pts は s 昇順 */
function pointAt(pts: Pt[], s: number): Pt {
  if (s <= pts[0].s) return pts[0]
  const last = pts[pts.length - 1]
  if (s >= last.s) return last
  let lo = 0, hi = pts.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (pts[mid].s <= s) lo = mid
    else hi = mid
  }
  const a = pts[lo], b = pts[hi]
  const u = (s - a.s) / Math.max(b.s - a.s, 1e-6)
  return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u, s }
}

/** 3点の外接円の符号つき曲率（右カーブがプラス。x 東・z 南の平面） */
export function curvatureOf(a: Pt, b: Pt, c: Pt): number {
  const abx = b.x - a.x, abz = b.z - a.z
  const acx = c.x - a.x, acz = c.z - a.z
  const bcx = c.x - b.x, bcz = c.z - b.z
  const cross = abx * acz - abz * acx
  const d = Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(acx, acz)
  return d < 1e-6 ? 0 : (2 * cross) / d
}

const smooth01 = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u))

/**
 * エッジ頂点ごとの cant プロファイル。
 * before/after は接続先の線形（s はこのエッジ基準で、before は負・after は length 超）。
 * taperStart/taperEnd は分岐・交差点の端で 0 へ戻すかどうか。
 */
export function edgeCantProfile(
  e: Pick<Edge, 'kind' | 'link' | 'tunnel' | 'width' | 'xs' | 'zs' | 'cum' | 'length'>,
  opts: { before?: Pt[]; after?: Pt[]; taperStart?: boolean; taperEnd?: boolean } = {},
): Float32Array {
  const n = e.xs.length
  const out = new Float32Array(n)
  const p = bankingParams(e)
  if (!p || n < 2) return out
  const pts: Pt[] = [
    ...(opts.before ?? []),
    ...Array.from({ length: n }, (_, i) => ({ x: e.xs[i], z: e.zs[i], s: e.cum[i] })),
    ...(opts.after ?? []),
  ].sort((a, b) => a.s - b.s)
  const W = p.curveWindow
  for (let i = 0; i < n; i++) {
    const s = e.cum[i]
    const kappa = curvatureOf(pointAt(pts, s - W), pointAt(pts, s), pointAt(pts, s + W))
    out[i] = cantForCurvature(kappa, p)
  }
  // ±20m 移動平均を2回（頂点間隔が不均一なので距離で重み付け）
  for (let pass = 0; pass < 2; pass++) {
    const src = Float32Array.from(out)
    for (let i = 0; i < n; i++) {
      let sum = 0, wsum = 0
      for (let j = i; j >= 0 && e.cum[i] - e.cum[j] <= 20; j--) {
        const w = 1 - (e.cum[i] - e.cum[j]) / 21
        sum += src[j] * w; wsum += w
      }
      for (let j = i + 1; j < n && e.cum[j] - e.cum[i] <= 20; j++) {
        const w = 1 - (e.cum[j] - e.cum[i]) / 21
        sum += src[j] * w; wsum += w
      }
      out[i] = sum / wsum
    }
  }
  // すり付け率の上限（前後両方向に伝播させて Lipschitz にする）
  const rate = cantRunoffRate(e)
  for (let i = 1; i < n; i++) {
    const lim = rate * Math.max(e.cum[i] - e.cum[i - 1], 0)
    out[i] = Math.max(out[i - 1] - lim, Math.min(out[i - 1] + lim, out[i]))
  }
  for (let i = n - 2; i >= 0; i--) {
    const lim = rate * Math.max(e.cum[i + 1] - e.cum[i], 0)
    out[i] = Math.max(out[i + 1] - lim, Math.min(out[i + 1] + lim, out[i]))
  }
  // 分岐・合流・交差点の端では 0 へ戻す（相手の路面・交差点の床は水平前提）
  const taper = Math.min(p.taperM, e.length * 0.45)
  if (taper > 0.5 && (opts.taperStart || opts.taperEnd)) {
    for (let i = 0; i < n; i++) {
      let f = 1
      if (opts.taperStart) f = Math.min(f, smooth01(e.cum[i] / taper))
      if (opts.taperEnd) f = Math.min(f, smooth01((e.length - e.cum[i]) / taper))
      out[i] *= f
    }
  }
  return out
}

/** プロファイルを距離 s で補間する */
export function cantAtS(e: Pick<Edge, 'cum'>, profile: Float32Array, s: number): number {
  const n = profile.length
  if (n === 0) return 0
  if (s <= e.cum[0]) return profile[0]
  if (s >= e.cum[n - 1]) return profile[n - 1]
  let lo = 0, hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (e.cum[mid] <= s) lo = mid
    else hi = mid
  }
  const u = (s - e.cum[lo]) / Math.max(e.cum[hi] - e.cum[lo], 1e-6)
  return profile[lo] + (profile[hi] - profile[lo]) * u
}

type NetLike = Pick<RoadNetwork, 'edgeById'>

/**
 * net 単位で cant プロファイルを共有・キャッシュする。
 * 接続先（next/prev）を見て、線形の延長と端のテーパーを決める。
 * 描画（RoadBuilder）・路面判定（RoadIndex）・MOB（mobPath/mobMotion）が
 * 同じインスタンスを読むので、高さとロールの食い違いが出ない。
 */
export class BankingField {
  private cache = new WeakMap<Edge, Float32Array>()
  private net: NetLike

  constructor(net: NetLike) {
    this.net = net
  }

  /** 距離 s・横位置 lat での路面高さの中心からのずれ（m） */
  heightOffset(e: Edge, s: number, lat: number): number {
    return this.cantAt(e, s) * lat
  }

  cantAt(e: Edge, s: number): number {
    // 対面通行の逆向きエッジ（MOB用）は、描画される元のエッジの
    // プロファイルを反転して使う（横位置の符号も反転するので高さは一致）
    if (e.reverseOf >= 0) {
      const orig = this.net.edgeById(e.reverseOf)
      if (orig) return -cantAtS(orig, this.profile(orig), orig.length - s)
    }
    // trimEdge/refine の派生エッジは cum が元のままなので、元のエッジで引く
    const orig = this.net.edgeById(e.id) ?? e
    return cantAtS(orig, this.profile(orig), s)
  }

  profile(e: Edge): Float32Array {
    let prof = this.cache.get(e)
    if (!prof) {
      prof = this.compute(e)
      this.cache.set(e, prof)
    }
    return prof
  }

  private compute(e: Edge): Float32Array {
    if (!bankingParams(e)) return new Float32Array(e.xs.length)
    const start = this.endInfo(e, e.prev, true)
    const end = this.endInfo(e, e.next, false)
    return edgeCantProfile(e, {
      before: start.extend,
      after: end.extend,
      taperStart: start.taper,
      taperEnd: end.taper,
    })
  }

  /**
   * 端の接続を見る。同種別（kind と link が同じ）でほぼ直進する接続先があれば
   * その線形を延長に使い、テーパーはしない。ただし一般道で接続先が複数ある
   * （交差点）場合は、交差点の床が水平なのでテーパーする。
   */
  private endInfo(e: Edge, ids: number[], atStart: boolean): { extend: Pt[]; taper: boolean } {
    const n = e.xs.length
    const dir = atStart
      ? norm(e.xs[1] - e.xs[0], e.zs[1] - e.zs[0])
      : norm(e.xs[n - 1] - e.xs[n - 2], e.zs[n - 1] - e.zs[n - 2])
    let best: Edge | null = null
    let bestDot = 0.94 // 約20度以内
    let others = 0
    for (const id of ids) {
      const c = this.net.edgeById(id)
      if (!c || c.xs.length < 2) continue
      others++
      if (c.kind !== e.kind || c.link !== e.link || c.tunnel !== e.tunnel) continue
      const m = c.xs.length
      const cd = atStart
        ? norm(c.xs[m - 1] - c.xs[m - 2], c.zs[m - 1] - c.zs[m - 2])
        : norm(c.xs[1] - c.xs[0], c.zs[1] - c.zs[0])
      const dot = dir.x * cd.x + dir.z * cd.z
      if (dot > bestDot) {
        bestDot = dot
        best = c
      }
    }
    if (!best) return { extend: [], taper: true }
    const taper = e.kind !== 'motorway' && others > 1
    const extend: Pt[] = []
    const m = best.xs.length
    if (atStart) {
      for (let i = m - 1; i >= 0; i--) {
        const s = -(best.length - best.cum[i])
        if (s < -60) break
        extend.push({ x: best.xs[i], z: best.zs[i], s })
      }
    } else {
      for (let i = 0; i < m; i++) {
        const s = e.length + best.cum[i]
        if (s > e.length + 60) break
        extend.push({ x: best.xs[i], z: best.zs[i], s })
      }
    }
    return { extend, taper }
  }
}

function norm(x: number, z: number): { x: number; z: number } {
  const l = Math.hypot(x, z) || 1
  return { x: x / l, z: z / l }
}

const fields = new WeakMap<object, BankingField>()

/** net ごとに共有する BankingField（描画・判定・MOB で同じプロファイルを使う） */
export function bankingFor(net: RoadNetwork): BankingField {
  let f = fields.get(net)
  if (!f) {
    f = new BankingField(net)
    fields.set(net, f)
  }
  return f
}
