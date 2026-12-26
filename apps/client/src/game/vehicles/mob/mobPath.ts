/**
 * MOB の前車軸が通る道筋（ガイド曲線）。
 *
 * 道路データは「エッジ（折れ線）＋車線の横ずれ」なので、そのまま辿るとエッジのつなぎ目・
 * 折れ線の角で向きが一瞬で変わり、交差点では車線の端どうしが離れて（または行き過ぎて）いる。
 * ここではサーバーの道のり σ を媒介変数のまま、1m 間隔の制御点に焼き直す:
 *
 *  1. 角ごとに、入る車線と出る車線の延長の交点を求め、車種の旋回半径の円弧で面取りする
 *     （左折は手前で、右折は交差点の中ほどまで進んでから曲がる = 日本の左側通行の形）。
 *     円弧の内側への切り込みは、歩道・対向車線に掛からない量に制限する
 *  2. 円弧で道のりが伸び縮みする分は、角の前後の区間に均して吸収する（サーバーの位置とのずれは
 *     角の近くだけで、エッジの中ほどでは 0 になる）
 *  3. 交点が求まらない・折り返し・極端に短いエッジは 3次エルミート曲線でつなぐ（フォールバック）
 *  4. 最後に二項フィルタを掛け、一様3次Bスプラインの制御点として使う（向き・曲率が連続）
 *
 * 制御点の格子は σ の整数 m にそろえるので、窓をずらして作り直しても同じ所は同じ形になる。
 */
import { RoadNetwork, createSample, type Edge } from '@shutoko/shared'
import type { MobSpec } from './mobSpec.ts'
import { bankingFor } from '../../world/roadBanking.ts' // K2 バンク

/** 制御点の数（1m 間隔）と、現在地より後ろに持つ長さ */
export const PATH_POINTS = 90
export const PATH_BEHIND = 20
/** 経路に入れるエッジの上限 */
export const ROUTE_MAX = 14

/** 車が辿るエッジの並び。start[i] は edges[i] の始点の道のり σ */
export interface MobRoute {
  edges: Edge[]
  start: number[]
  /** 並びが変わるたびに増える番号 */
  rev: number
}

export interface MobPath {
  /** 制御点 0 の σ */
  s0: number
  /** 制御点の座標の原点（Float32 の丸めで向きが震えないよう、近い点からの差で持つ） */
  ox: number
  oz: number
  x: Float32Array
  y: Float32Array
  z: Float32Array
  /** 前車軸の線から車道の左端・右端までの距離（ヘッドライトの照射を車道の中に収めるため） */
  left: Float32Array
  right: Float32Array
  /** 経路が分かっている終わりの σ */
  end: number
  /** 現在地より先の、大きく曲がる角（右左折）の始まりの σ（なければ Infinity） */
  cornerAhead: number
}

export function createMobPath(): MobPath {
  return {
    s0: 0, ox: 0, oz: 0,
    x: new Float32Array(PATH_POINTS), y: new Float32Array(PATH_POINTS), z: new Float32Array(PATH_POINTS),
    left: new Float32Array(PATH_POINTS), right: new Float32Array(PATH_POINTS),
    end: 0, cornerAhead: Infinity,
  }
}

/** 角 1つ分（作業用。使い回す） */
interface Corner {
  s: number
  ax: number; az: number; bx: number; bz: number
  /** 曲がる角度（rad。プラス = 右） */
  turn: number
  /** 入る車線の端・出る車線の始まり */
  pax: number; paz: number; pbx: number; pbz: number
  /** 道路の中心線上の点 */
  nx: number; nz: number
  lat: number
  twoWay: boolean
  motorway: boolean
  /** 前後の区間の長さ・面取りの寸法 */
  ra: number; rb: number
  ca: number; cb: number
  leg: number; radius: number; arc: number
  /** 円弧の始点・終点と、元の車線の点とのずれ */
  sx: number; sz: number
  dax: number; daz: number; dbx: number; dbz: number
  /** 円弧の中ほどでの進み方（道のり 1m あたり rho m）と、前後の直線での進み方 */
  rho: number; ka: number; kb: number
  hermite: boolean
  hx0: number; hz0: number; hx1: number; hz1: number; handle: number
}
const newCorner = (): Corner => ({
  s: 0, ax: 1, az: 0, bx: 1, bz: 0, turn: 0, pax: 0, paz: 0, pbx: 0, pbz: 0, nx: 0, nz: 0, lat: 0, twoWay: false, motorway: false,
  ra: 0, rb: 0, ca: 0, cb: 0, leg: 0, radius: 0, arc: 0, sx: 0, sz: 0, dax: 0, daz: 0, dbx: 0, dbz: 0,
  rho: 1, ka: 1, kb: 1, hermite: false, hx0: 0, hz0: 0, hx1: 0, hz1: 0, handle: 0,
})

const CORNER_MIN = 0.03
/** 右左折とみなす角度（rad。約25度） */
const TURN_BIG = 0.44
const ZONE = 30
const corners: Corner[] = Array.from({ length: 96 }, newCorner)
let cornerCount = 0
const smp = createSample()
const tx = new Float64Array(PATH_POINTS)
const tz = new Float64Array(PATH_POINTS)
const ty = new Float64Array(PATH_POINTS)

/** 自転車は車道の左端から 0.5m、ほかは車線の中心 */
export function mobLateral(edge: Edge, lane: number, bicycle: boolean): number {
  if (bicycle) return -Math.max(edge.width / 2 - 0.5, 0.3)
  return RoadNetwork.laneOffset(edge, Math.min(Math.max(lane, 0), edge.simLanes - 1))
}

/** 折れ線を持つ本物のエッジか（形状が無い・壊れていれば滑らかな道筋は作らず、生の位置で描く） */
export function edgeUsable(e: Edge | undefined): e is Edge {
  return !!e && !!e.cum && !!e.xs && e.cum.length >= 2 && Number.isFinite(e.length)
}

function addCorner(
  s: number, ax: number, az: number, bx: number, bz: number,
  nx: number, nz: number, latA: number, latB: number, mx: number, mz: number, twoWay: boolean, motorway: boolean,
): void {
  const al = Math.hypot(ax, az), bl = Math.hypot(bx, bz)
  if (al < 1e-4 || bl < 1e-4 || cornerCount >= corners.length) return
  ax /= al; az /= al; bx /= bl; bz /= bl
  const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz)
  const pax = nx - az * latA, paz = nz + ax * latA
  const pbx = mx - bz * latB, pbz = mz + bx * latB
  if (Math.abs(turn) < CORNER_MIN && Math.hypot(pax - pbx, paz - pbz) < 0.12) return
  const c = corners[cornerCount++]
  c.s = s; c.ax = ax; c.az = az; c.bx = bx; c.bz = bz; c.turn = turn
  c.pax = pax; c.paz = paz; c.pbx = pbx; c.pbz = pbz
  c.nx = nx; c.nz = nz; c.lat = (latA + latB) / 2; c.twoWay = twoWay; c.motorway = motorway
}

/** 経路のエッジごとの、車線の中心の横位置（作業用） */
const lats = new Float64Array(ROUTE_MAX + 8)
/** これより短いエッジだけ車線数が違うときは、横へ振らずに前後の車線をまっすぐつなぐ（m） */
const FLICKER_M = 45

/** エッジ a から b へほぼまっすぐ進むか */
function straight(a: Edge, b: Edge): boolean {
  const n = a.cum.length - 1
  const ax = a.xs[n] - a.xs[n - 1], az = a.zs[n] - a.zs[n - 1], bx = b.xs[1] - b.xs[0], bz = b.zs[1] - b.zs[0]
  return ax * bx + az * bz > 0.95 * Math.hypot(ax, az) * Math.hypot(bx, bz)
}

/**
 * 経路の各エッジで車線の中心の横位置を求める。実際の道路データには、交差点のそばの 10m ほどだけ
 * 2車線 → 4車線 → 2車線と車線数が変わる短いエッジが多く、そのまま辿ると同じ車線のまま走っているのに
 * 左右へ3m以上振られる。短いエッジの横位置だけが前後から飛び出しているときは、近い方の隣に合わせる
 * （先がまだ分からない短いエッジは、手前の横位置のまま進むとみなす）
 */
function laneLaterals(route: MobRoute, lane: number, bicycle: boolean): void {
  const n = route.edges.length
  for (let k = 0; k < n; k++) lats[k] = mobLateral(route.edges[k], lane, bicycle)
  for (let k = 1; k < n; k++) {
    const e = route.edges[k], a = route.edges[k - 1]
    if (e.length > FLICKER_M || !straight(a, e)) continue
    let want = lats[k - 1]
    if (k + 1 < n) {
      const b = route.edges[k + 1]
      if (!straight(e, b)) continue
      const la = lats[k - 1], lb = lats[k + 1]
      if ((lats[k] - la) * (lats[k] - lb) <= 0) continue
      want = Math.abs(lats[k] - la) < Math.abs(lats[k] - lb) ? la : lb
    }
    // 道路からはみ出す位置には合わせない
    const lim = Math.max(0.3, e.width / 2 - 1)
    lats[k] = Math.min(e.oneway ? lim : -0.8, Math.max(-lim, want))
  }
}

/** σ の位置のエッジの番号 */
export function routeIndexAt(route: MobRoute, s: number): number {
  let k = 0
  while (k + 1 < route.edges.length && s >= route.start[k + 1]) k++
  return k
}

function lanePoint(net: RoadNetwork, route: MobRoute, s: number): void {
  const k = routeIndexAt(route, s)
  const e = route.edges[k]
  const sLocal = Math.min(Math.max(s - route.start[k], 0), e.length)
  net.sample(e, sLocal, lats[k], smp)
  // K2: バンクした路面の高さ（描画・プレイヤーと同じ cant * 横位置）
  smp.y += bankingFor(net).cantAt(e, sLocal) * lats[k]
  // 経路の端より外は、端の向きにまっすぐ延ばす
  const over = s - route.start[k] - e.length
  if (over > 0) { smp.x += smp.dx * over; smp.z += smp.dz * over; smp.y += smp.grade * over }
  else if (s < route.start[0]) {
    const u = s - route.start[0]
    smp.x += smp.dx * u; smp.z += smp.dz * u; smp.y += smp.grade * u
  }
}

/** 角 c に入る車線（side = -1）・出る車線（+1）の σ の点。角を越えた分はその車線の端の向きに延ばす */
function legPoint(net: RoadNetwork, route: MobRoute, c: Corner, side: number, s: number): void {
  if (side < 0 && s > c.s - 0.01) {
    smp.x = c.pax + c.ax * (s - c.s); smp.z = c.paz + c.az * (s - c.s)
  } else if (side > 0 && s < c.s + 0.01) {
    smp.x = c.pbx + c.bx * (s - c.s); smp.z = c.pbz + c.bz * (s - c.s)
  } else lanePoint(net, route, s)
}

function collectCorners(route: MobRoute, from: number, to: number): void {
  cornerCount = 0
  const n = route.edges.length
  for (let k = 0; k < n; k++) {
    const e = route.edges[k]
    const s0 = route.start[k]
    if (s0 > to) break
    if (s0 + e.length < from) continue
    const lat = lats[k]
    const last = e.cum.length - 1
    // 首都高の中心線は約4m間隔の曲線に補間済みなので、途中の角は二項フィルタだけで足りる
    if (e.kind !== 'motorway' && last > 1) {
      const i0 = Math.max(1, e.segmentAt(from - s0))
      for (let i = i0; i < last; i++) {
        if (s0 + e.cum[i] > to) break
        addCorner(s0 + e.cum[i], e.xs[i] - e.xs[i - 1], e.zs[i] - e.zs[i - 1], e.xs[i + 1] - e.xs[i], e.zs[i + 1] - e.zs[i],
          e.xs[i], e.zs[i], lat, lat, e.xs[i], e.zs[i], !e.oneway, false)
      }
    }
    if (k + 1 < n && s0 + e.length >= from && s0 + e.length <= to) {
      const f = route.edges[k + 1]
      addCorner(route.start[k + 1], e.xs[last] - e.xs[last - 1], e.zs[last] - e.zs[last - 1], f.xs[1] - f.xs[0], f.zs[1] - f.zs[0],
        e.xs[last], e.zs[last], lat, lats[k + 1], f.xs[0], f.zs[0], !e.oneway || !f.oneway,
        e.kind === 'motorway' && f.kind === 'motorway')
    }
  }
}

/** 前後の区間を分け合う重み（曲がる角度と、車線の段差の大きさ） */
function cornerWeight(c: Corner): number {
  return Math.abs(c.turn) + 0.02 + (Math.abs(c.turn) < 0.3 ? Math.hypot(c.pax - c.pbx, c.paz - c.pbz) * 0.12 : 0)
}

/** 角の面取りの寸法を決める */
function shapeCorners(net: RoadNetwork, route: MobRoute, spec: MobSpec): void {
  const lastEdge = route.edges.length - 1
  const begin = route.start[0], end = route.start[lastEdge] + route.edges[lastEdge].length
  for (let m = 0; m < cornerCount; m++) {
    const c = corners[m]
    const w = cornerWeight(c)
    const prev = m > 0 ? corners[m - 1] : null
    const next = m + 1 < cornerCount ? corners[m + 1] : null
    // 隣の角との間は、曲がる角度の大きい方に多く配る（短いエッジでも大きい角の半径を確保する）
    c.ra = Math.min(ZONE, prev ? ((c.s - prev.s) * w) / (w + cornerWeight(prev)) : c.s - begin)
    c.rb = Math.min(ZONE, next ? ((next.s - c.s) * w) / (w + cornerWeight(next)) : end - c.s)
  }
  for (let m = 0; m < cornerCount; m++) {
    const c = corners[m]
    const th = Math.abs(c.turn)
    const sin = Math.sin(c.turn)
    c.hermite = false
    let px: number, pz: number
    if (th > 0.6 && th < 2.7) {
      // 車線の延長どうしの交点
      const wx = c.pbx - c.pax, wz = c.pbz - c.paz
      c.ca = -(wx * c.bz - wz * c.bx) / sin
      // 交点 P = pa - a·ca = pb + b·cb
      px = c.pax - c.ax * c.ca; pz = c.paz - c.az * c.ca
      c.cb = (px - c.pbx) * c.bx + (pz - c.pbz) * c.bz
    } else {
      // ほぼまっすぐ: 交点は不安定なので、横ずれと角度から求め、残りの段差は前後の区間へ均す
      const half = Math.tan(Math.min(th, 0.7) / 2) * Math.sign(c.turn)
      c.ca = c.cb = c.lat * half
      px = (c.pax - c.ax * c.ca + c.pbx + c.bx * c.cb) / 2
      pz = (c.paz - c.az * c.ca + c.pbz + c.bz * c.cb) / 2
    }
    const freeA = c.ra - c.ca, freeB = c.rb - c.cb
    if (th >= 2.7 || (th > 0.3 && (freeA < 1.2 || freeB < 1.2)) || Math.abs(c.ca) > 25 || Math.abs(c.cb) > 25) {
      // 折り返し・交点が遠い・エッジが短すぎる: 両側の車線をエルミート曲線でつなぐ
      c.hermite = true
      c.ra = Math.min(c.ra, 12); c.rb = Math.min(c.rb, 12)
      lanePoint(net, route, c.s - c.ra)
      c.hx0 = smp.x; c.hz0 = smp.z
      lanePoint(net, route, c.s + c.rb)
      c.hx1 = smp.x; c.hz1 = smp.z
      const chord = Math.hypot(c.hx1 - c.hx0, c.hz1 - c.hz0)
      c.handle = th >= 2.7 ? Math.max(4, chord * 1.4) : chord * 1.1
      continue
    }
    // 大型車は曲がる前に外へ少し振る
    const swing = th > 0.8 ? spec.swing : 0
    if (swing > 0) {
      const ox = c.ax - c.bx, oz = c.az - c.bz
      const l = Math.hypot(ox, oz) || 1
      px += (ox / l) * swing; pz += (oz / l) * swing
    }
    const tan = Math.tan(th / 2)
    const cutK = 1 / Math.cos(th / 2) - 1
    let cut: number
    if (th < TURN_BIG) cut = 0.55
    else if (c.turn < 0) cut = 2.7 + swing
    else if (c.twoWay) cut = Math.max(1.3, Math.hypot(px - c.nx, pz - c.nz) * 0.95)
    else cut = 4.5
    let r = cutK > 1e-6 ? cut / cutK : 1e4
    if (th > 0.8) r = Math.min(r, c.turn < 0 ? spec.leftRadius : spec.rightRadius)
    const gap = Math.hypot(c.pax - c.pbx, c.paz - c.pbz)
    // 車線の段差が大きい所は、段差を均す区間を残す
    const use = th < 0.3 && gap > 0.3 ? 0.4 : 0.97
    const leg = Math.max(0, Math.min(freeA, freeB)) * use
    // 首都高の緩いカーブは、つなぎ目の小さな折れを広いフィルタでならす（直線の脚を長く取るとカーブから外れる）
    const legMax = c.motorway && th < 0.3 ? Math.min(leg, 1.5) : leg
    if (tan > 1e-6) r = Math.min(r, legMax / tan)
    c.radius = Math.max(r, 0.01)
    c.leg = c.radius * tan
    c.arc = c.radius * th
    paceCorner(c, th)
    c.sx = px - c.ax * c.leg; c.sz = pz - c.az * c.leg
    const ex = px + c.bx * c.leg, ez = pz + c.bz * c.leg
    legPoint(net, route, c, -1, c.s - c.ca - c.leg)
    c.dax = c.sx - smp.x; c.daz = c.sz - smp.z
    legPoint(net, route, c, 1, c.s + c.cb + c.leg)
    c.dbx = ex - smp.x; c.dbz = ez - smp.z
  }
}

/** 円弧の中の速さの比（右左折）と、直線の速さから変わるまでの長さ（m） */
const ARC_PACE = 0.72
const PACE_RAMP = 8

/**
 * 角の前後での進み方を決める。円弧の長さは車線の折れ線の長さと違うので、どこかで伸び縮みを吸収する必要がある。
 * サーバーは交差点の点を過ぎるとすぐ加速へ移り、車体が曲がる頃には速すぎるので、
 * 円弧の中ほどをゆっくり、その前後の直線をわずかに速く進ませて、角の区間の両端でサーバーの位置に戻す
 */
function paceCorner(c: Corner, th: number): void {
  const t1 = Math.max(0, c.ra - c.ca - c.leg), t3 = Math.max(0, c.rb - c.cb - c.leg)
  const ga = t1 + c.arc / 2, gb = t3 + c.arc / 2
  c.ka = ga / Math.max(1e-3, c.ra)
  c.kb = gb / Math.max(1e-3, c.rb)
  c.rho = -1
  if (th > TURN_BIG) {
    for (let rho = ARC_PACE; rho < 1; rho += 0.07) {
      const area = c.arc / (2 * rho) + PACE_RAMP / 2
      const ka = (ga - rho * area) / (c.ra - area), kb = (gb - rho * area) / (c.rb - area)
      if (c.ra - area < 3 || c.rb - area < 3 || ka < 0.7 || kb < 0.7 || ka > 1.3 || kb > 1.3) continue
      c.rho = rho; c.ka = ka; c.kb = kb
      return
    }
  }
}

/** 角から x m の所までに、円弧の速さで進む分の重み（x の積分） */
function paceArea(c: Corner, x: number): number {
  if (c.rho < 0) return 0
  const h = c.arc / (2 * c.rho)
  if (x <= h) return x
  const u = Math.min(1, (x - h) / PACE_RAMP)
  return h + PACE_RAMP * (u - u * u * u + (u * u * u * u) / 2)
}

const smooth01 = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u))

/** 角 c の区間の中の点を out（tx・tz の番号 j）へ書く */
function cornerPoint(net: RoadNetwork, route: MobRoute, c: Corner, s: number, j: number): void {
  if (c.hermite) {
    const u = (s - (c.s - c.ra)) / Math.max(1e-3, c.ra + c.rb)
    const u2 = u * u, u3 = u2 * u
    const h0 = 2 * u3 - 3 * u2 + 1, h1 = u3 - 2 * u2 + u, h2 = 3 * u2 - 2 * u3, h3 = u3 - u2
    tx[j] = h0 * c.hx0 + h1 * c.ax * c.handle + h2 * c.hx1 + h3 * c.bx * c.handle
    tz[j] = h0 * c.hz0 + h1 * c.az * c.handle + h2 * c.hz1 + h3 * c.bz * c.handle
    return
  }
  const t1 = Math.max(0, c.ra - c.ca - c.leg), t3 = Math.max(0, c.rb - c.cb - c.leg)
  const x = s - c.s
  const g = x < 0
    ? t1 + c.arc / 2 - (c.ka * -x + (c.rho - c.ka) * paceArea(c, -x))
    : t1 + c.arc / 2 + (c.kb * x + (c.rho - c.kb) * paceArea(c, x))
  if (g < t1) {
    legPoint(net, route, c, -1, c.s - c.ra + g)
    const w = smooth01(g / t1)
    tx[j] = smp.x + c.dax * w
    tz[j] = smp.z + c.daz * w
  } else if (g < t1 + c.arc) {
    const phi = (g - t1) / c.radius
    const sg = Math.sign(c.turn)
    const si = Math.sin(phi) * c.radius, co = (1 - Math.cos(phi)) * c.radius * sg
    tx[j] = c.sx + c.ax * si - c.az * co
    tz[j] = c.sz + c.az * si + c.ax * co
  } else {
    const over = g - t1 - c.arc
    legPoint(net, route, c, 1, c.s + c.cb + c.leg + over)
    const w = 1 - smooth01(over / Math.max(t3, 1e-3))
    tx[j] = smp.x + c.dbx * w
    tz[j] = smp.z + c.dbz * w
  }
}

const box = new Float64Array(PATH_POINTS)
/** 前後 half m の移動平均（端は幅を縮める） */
function boxFilter(a: Float64Array, half: number): void {
  box.set(a)
  for (let j = 1; j < PATH_POINTS - 1; j++) {
    const w = Math.min(half, j, PATH_POINTS - 1 - j)
    let sum = 0
    for (let i = j - w; i <= j + w; i++) sum += box[i]
    a[j] = sum / (2 * w + 1)
  }
}

/** 前車軸が σ にいる車の道筋を作る（lane は向かう車線） */
export function buildMobPath(
  out: MobPath, net: RoadNetwork, route: MobRoute, lane: number, bicycle: boolean, spec: MobSpec, s: number,
): void {
  laneLaterals(route, lane, bicycle)
  const s0 = Math.floor(s) - PATH_BEHIND
  const s1 = s0 + PATH_POINTS - 1
  out.s0 = s0
  const last = route.edges.length - 1
  out.end = route.start[last] + route.edges[last].length
  collectCorners(route, s0 - ZONE * 2, s1 + ZONE * 2)
  shapeCorners(net, route, spec)
  out.cornerAhead = Infinity
  for (let m = 0; m < cornerCount; m++) {
    const c = corners[m]
    if (Math.abs(c.turn) > TURN_BIG && c.s > s) { out.cornerAhead = Math.max(s, c.s - Math.max(0, c.ca) - c.leg); break }
  }
  let m = 0
  for (let j = 0; j < PATH_POINTS; j++) {
    const sj = s0 + j
    while (m < cornerCount && sj > corners[m].s + corners[m].rb) m++
    lanePoint(net, route, sj)
    ty[j] = smp.y
    tx[j] = smp.x
    tz[j] = smp.z
    const k = routeIndexAt(route, sj)
    const e = route.edges[k]
    const lat = lats[k]
    const c = m < cornerCount ? corners[m] : null
    const inZone = c !== null && sj >= c.s - c.ra
    // 交差点の中は舗装が広いので、車道の端の制限を緩める
    const wide = inZone && Math.abs(c!.turn) > TURN_BIG && Math.abs(sj - c!.s) < 12 ? 6 : 0
    out.left[j] = Math.max(0.6, e.width / 2 + lat) + wide
    out.right[j] = Math.max(0.6, e.width / 2 - lat) + wide
    if (inZone) cornerPoint(net, route, c!, sj, j)
  }
  const here = route.edges[routeIndexAt(route, s)]
  if (here.kind === 'motorway') {
    // 首都高: 折れ線のつなぎ目の小さな折れを、制限速度に応じた長さ（ランプ 4m・本線 5〜8m）で移動平均3回
    const half = Math.max(3, Math.min(8, Math.round(here.limit / 11)))
    for (let pass = 0; pass < 3; pass++) { boxFilter(tx, half); boxFilter(tz, half) }
  }
  // 二項フィルタ [1 2 1]/4 を3回（円弧の始まり・終わりの曲率の段差をならす）
  for (let pass = 0; pass < 3; pass++) {
    let px = tx[0], pz = tz[0], py = ty[0]
    for (let j = 1; j < PATH_POINTS - 1; j++) {
      const cx = tx[j], cz = tz[j], cy = ty[j]
      tx[j] = (px + 2 * cx + tx[j + 1]) / 4
      tz[j] = (pz + 2 * cz + tz[j + 1]) / 4
      ty[j] = (py + 2 * cy + ty[j + 1]) / 4
      px = cx; pz = cz; py = cy
    }
  }
  out.ox = tx[PATH_BEHIND]
  out.oz = tz[PATH_BEHIND]
  for (let j = 0; j < PATH_POINTS; j++) {
    out.x[j] = tx[j] - out.ox
    out.z[j] = tz[j] - out.oz
    out.y[j] = ty[j]
  }
}

/** evalPath の結果（使い回す） */
export const pathOut = { x: 0, z: 0, dx: 1, dz: 0, speed: 1 }

/** 道筋の位置と向き（一様3次Bスプライン。speed は σ 1m あたり実際に進む距離） */
export function evalPath(p: MobPath, s: number): void {
  let u = s - p.s0
  u = u < 1 ? 1 : u > PATH_POINTS - 2.001 ? PATH_POINTS - 2.001 : u
  const i = Math.floor(u)
  const t = u - i
  const t2 = t * t, t3 = t2 * t
  const b0 = (1 - 3 * t + 3 * t2 - t3) / 6, b1 = (4 - 6 * t2 + 3 * t3) / 6, b2 = (1 + 3 * t + 3 * t2 - 3 * t3) / 6, b3 = t3 / 6
  const d0 = (-1 + 2 * t - t2) / 2, d1 = (-4 * t + 3 * t2) / 2, d2 = (1 + 2 * t - 3 * t2) / 2, d3 = t2 / 2
  const x = p.x, z = p.z
  pathOut.x = p.ox + b0 * x[i - 1] + b1 * x[i] + b2 * x[i + 1] + b3 * x[i + 2]
  pathOut.z = p.oz + b0 * z[i - 1] + b1 * z[i] + b2 * z[i + 1] + b3 * z[i + 2]
  const dx = d0 * x[i - 1] + d1 * x[i] + d2 * x[i + 1] + d3 * x[i + 2]
  const dz = d0 * z[i - 1] + d1 * z[i] + d2 * z[i + 1] + d3 * z[i + 2]
  const l = Math.hypot(dx, dz)
  if (l > 1e-4) { pathOut.dx = dx / l; pathOut.dz = dz / l }
  pathOut.speed = l
}

/** 道筋の高さ（線形補間） */
export function pathY(p: MobPath, s: number): number {
  let u = s - p.s0
  u = u < 0 ? 0 : u > PATH_POINTS - 1.001 ? PATH_POINTS - 1.001 : u
  const i = Math.floor(u)
  return p.y[i] + (p.y[i + 1] - p.y[i]) * (u - i)
}
