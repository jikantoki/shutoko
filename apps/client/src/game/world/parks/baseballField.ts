/**
 * 野球場・少年野球場の生成。
 *
 * 向きの推定: OSM の sport=baseball 面は扇形（ホームを頂点にファウルラインが
 * 約90°で開く形）で描かれていることが多い。内角が90°に近く、両隣の辺
 * （ファウルライン）が長い頂点をホーム候補とし、園路・入口に近い方を優先する
 * （ホーム側には園路・ベンチが集まる）。候補が無い矩形の多目的グラウンドは
 * 短辺中央をホームとする推定に落とす。推定の根拠と確度は戻り値に残す。
 *
 * 寸法: 外野フェンスまでの距離から塁間を決める。十分大きければ正規の
 * 27.43m、少年野球級は 16〜23m に縮める。内野は土、外野は芝、境界は円弧。
 */
import { GK, rgb } from './parkGeometry.ts'
import { pointInPoly, type DecodedPark } from './parkTypes.ts'
import type { TileBuildContext } from './parkBuild.ts'

export interface BaseballLayout {
  homeX: number
  homeZ: number
  /** センター方向（単位ベクトル） */
  ux: number
  uz: number
  /** 塁間 m */
  baseDist: number
  /** ホームから外野フェンス（面の縁）までの距離 m */
  fenceDist: number
  /** 推定の確度 0〜1 */
  confidence: number
  /** 推定方法 */
  method: 'fan-corner' | 'rectangle'
}

const DIRT = rgb(0xa87c50)
const DIRT_DARK = rgb(0x8f683f)
const LINE = rgb(0xf2f0e8)
const NET_COL = rgb(0x5d7d66)
const POLE_COL = rgb(0x3c4448)
const BENCH_COL = rgb(0x5a6a72)

/** ホーム候補の評価と向き推定 */
export function estimateBaseball(park: DecodedPark, ctx: TileBuildContext): BaseballLayout {
  const pts = park.pts
  const n = pts.length / 2
  let best: { i: number; score: number; ux: number; uz: number } | null = null
  for (let i = 0; i < n; i++) {
    const px = pts[((i - 1 + n) % n) * 2], pz = pts[((i - 1 + n) % n) * 2 + 1]
    const x = pts[i * 2], z = pts[i * 2 + 1]
    const qx = pts[((i + 1) % n) * 2], qz = pts[((i + 1) % n) * 2 + 1]
    const l1 = Math.hypot(px - x, pz - z)
    const l2 = Math.hypot(qx - x, qz - z)
    if (l1 < 12 || l2 < 12) continue
    const v1x = (px - x) / l1, v1z = (pz - z) / l1
    const v2x = (qx - x) / l2, v2z = (qz - z) / l2
    const dot = Math.max(-1, Math.min(1, v1x * v2x + v1z * v2z))
    const ang = Math.acos(dot) * 180 / Math.PI
    if (ang < 65 || ang > 120) continue
    // センター方向 = 2辺の二等分線
    let ux = v1x + v2x, uz = v1z + v2z
    const ul = Math.hypot(ux, uz) || 1
    ux /= ul; uz /= ul
    // 面の内側を向いているか（少し進んだ点が面内か）
    if (!pointInPoly(pts, x + ux * 8, z + uz * 8)) continue
    const angleScore = 1 - Math.abs(ang - 90) / 35
    const edgeScore = Math.min(1, Math.min(l1, l2) / 70)
    // ホーム側は園路に近いことが多い
    const pathScore = 1 - Math.min(1, ctx.pathDist(x, z, 60) / 60)
    const score = angleScore * 2 + edgeScore * 1.4 + pathScore * 0.9
    if (!best || score > best.score) best = { i, score, ux, uz }
  }
  if (best) {
    const homeX = pts[best.i * 2], homeZ = pts[best.i * 2 + 1]
    // ホームを面の内側へ少し入れる（バックネットの余地）
    const hx = homeX + best.ux * 4
    const hz = homeZ + best.uz * 4
    const fence = rayToEdge(park, hx, hz, best.ux, best.uz)
    return {
      homeX: hx, homeZ: hz, ux: best.ux, uz: best.uz,
      baseDist: baseDistanceFor(fence, park.area),
      fenceDist: fence,
      confidence: Math.min(1, best.score / 4.3),
      method: 'fan-corner',
    }
  }
  // 矩形フォールバック: 重心から一番遠い角の反対側の短辺中央をホームに
  let farI = 0, farD = -1
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(pts[i * 2] - park.cx, pts[i * 2 + 1] - park.cz)
    if (d > farD) { farD = d; farI = i }
  }
  const fx = pts[farI * 2], fz = pts[farI * 2 + 1]
  let ux = fx - park.cx, uz = fz - park.cz
  const ul = Math.hypot(ux, uz) || 1
  ux /= ul; uz /= ul
  const hx = park.cx - ux * Math.min(30, farD * 0.55)
  const hz = park.cz - uz * Math.min(30, farD * 0.55)
  const fence = rayToEdge(park, hx, hz, ux, uz)
  return {
    homeX: hx, homeZ: hz, ux, uz,
    baseDist: baseDistanceFor(fence, park.area),
    fenceDist: fence, confidence: 0.35, method: 'rectangle',
  }
}

function baseDistanceFor(fenceDist: number, area: number): number {
  // 正規 27.43m（両翼約90m・中堅約120m）。小さい面は比例して縮める
  const byFence = fenceDist / 4.1
  const byArea = Math.sqrt(Math.max(area, 400)) / 3.4
  return Math.max(14, Math.min(27.43, byFence, Math.max(byArea, 16)))
}

/** ホームからセンター方向へ面の縁までの距離 */
function rayToEdge(park: DecodedPark, x: number, z: number, ux: number, uz: number): number {
  let best = 160
  const n = park.pts.length / 2
  for (let i = 0; i < n; i++) {
    const ax = park.pts[i * 2], az = park.pts[i * 2 + 1]
    const bx = park.pts[((i + 1) % n) * 2], bz = park.pts[((i + 1) % n) * 2 + 1]
    const ex = bx - ax, ez = bz - az
    const denom = ux * ez - uz * ex
    if (Math.abs(denom) < 1e-9) continue
    const t = ((ax - x) * ez - (az - z) * ex) / denom
    const s = ((ax - x) * uz - (az - z) * ux) / denom
    if (t > 1 && s >= 0 && s <= 1 && t < best) best = t
  }
  return best
}

/** 野球場1面を描く（地面・ライン・設備・防球ネット） */
export function buildBaseballField(ctx: TileBuildContext, park: DecodedPark): BaseballLayout {
  const L = estimateBaseball(park, ctx)
  const { homeX: hx, homeZ: hz, ux, uz, baseDist: bd } = L
  // 右方向（一塁側）。センター向きに対して右手系で決める
  const rx = -uz, rz = ux
  const at = (along: number, side: number): [number, number] =>
    [hx + ux * along + rx * side, hz + uz * along + rz * side]
  const diag = bd * Math.SQRT2
  const first = at(diag / 2, bd / Math.SQRT2 * 0 + bd * 0.7071)
  const second = at(diag, 0)
  const third = at(diag / 2, -bd * 0.7071)
  const mound = at(bd * 0.66, 0)
  const centerAng = Math.atan2(uz, ux)

  // --- 地面: 内野の土（扇形＋ダイヤモンド周り）、外野は芝の下地のまま ---
  const infieldR = diag * 1.04
  ctx.ground.sector(hx, hz, infieldR, centerAng - Math.PI / 4, centerAng + Math.PI / 4,
    ctx.height, 0.085, DIRT, GK.dirt, 30)
  // ホーム周り・マウンド・各塁周りの土
  ctx.ground.disc(hx, hz, 4.6, ctx.height, 0.09, DIRT_DARK, GK.dirt, 20)
  ctx.ground.disc(mound[0], mound[1], 2.7, ctx.height, 0.095, DIRT_DARK, GK.dirt, 20)
  for (const b of [first, second, third]) {
    ctx.ground.disc(b[0], b[1], 2.0, ctx.height, 0.09, DIRT, GK.dirt, 16)
  }
  // 走路（塁間の踏み固め）
  const home: [number, number] = [hx, hz]
  for (const [a, b] of [[home, first], [first, second], [second, third], [third, home]] as const) {
    ctx.ground.ribbon([a, b], 1.6, ctx.height, 0.088, DIRT_DARK, GK.dirt)
  }
  // 警告トラック（外野フェンス手前の土の帯）: 面の縁に沿う帯で近似
  const ring: [number, number][] = []
  for (let i = 0; i + 1 < park.pts.length; i += 2) ring.push([park.pts[i], park.pts[i + 1]])
  ctx.ground.ribbon(ring, 2.6, ctx.height, 0.08, rgb(0x8a6a48), GK.dirt, true)

  // --- ライン ---
  const foulLen = Math.min(L.fenceDist * 0.98, bd * 3.6)
  const foulR = at(foulLen * 0.7071, foulLen * 0.7071)
  const foulL = at(foulLen * 0.7071, -foulLen * 0.7071)
  ctx.ground.ribbon([home, foulR], 0.24, ctx.height, 0.105, LINE, GK.line)
  ctx.ground.ribbon([home, foulL], 0.24, ctx.height, 0.105, LINE, GK.line)
  for (const [a, b] of [[home, first], [first, second], [second, third], [third, home]] as const) {
    ctx.ground.ribbon([a, b], 0.18, ctx.height, 0.105, LINE, GK.line)
  }
  // バッターボックス
  for (const side of [-1, 1]) {
    const c = at(0, side * 1.05)
    const boxPts: [number, number][] = [
      [c[0] + ux * 0.9 - rx * 0.3 * side, c[1] + uz * 0.9 - rz * 0.3 * side],
      [c[0] + ux * 0.9 + rx * 0.3 * side, c[1] + uz * 0.9 + rz * 0.3 * side],
      [c[0] - ux * 0.9 + rx * 0.3 * side, c[1] - uz * 0.9 + rz * 0.3 * side],
      [c[0] - ux * 0.9 - rx * 0.3 * side, c[1] - uz * 0.9 - rz * 0.3 * side],
    ]
    ctx.ground.ribbon(boxPts, 0.09, ctx.height, 0.105, LINE, GK.line, true)
  }
  // ベースとホームプレート、マウンドの盛り上がり
  const yaw = Math.atan2(uz, ux)
  for (const b of [first, second, third]) {
    ctx.solid.box(b[0], ctx.height(b[0], b[1]) + 0.09, b[1], 0.42, 0.12, 0.42, -yaw, rgb(0xf4f2ea))
  }
  ctx.solid.box(hx, ctx.height(hx, hz) + 0.07, hz, 0.5, 0.08, 0.45, -yaw, rgb(0xf4f2ea))
  ctx.solid.cylinder(mound[0], ctx.height(mound[0], mound[1]) + 0.02, mound[1],
    1.5, 0.28, DIRT_DARK, 12, 0.7)
  ctx.solid.box(mound[0], ctx.height(mound[0], mound[1]) + 0.32, mound[1],
    0.6, 0.07, 0.18, -yaw, rgb(0xf4f2ea))

  // --- バックネット（ホーム後方の高いネット＋支柱） ---
  const backDist = 5.5
  const backC = at(-backDist, 0)
  const backHalf = Math.min(11, bd * 0.45)
  const backH = bd >= 24 ? 7.5 : 5.5
  buildNetWall(ctx, at(-backDist, -backHalf), backC, backH)
  buildNetWall(ctx, backC, at(-backDist, backHalf), backH)
  // 側面の返し
  buildNetWall(ctx, at(-backDist, -backHalf), at(2, -backHalf - 2), backH * 0.75)
  buildNetWall(ctx, at(backDist * 0 + 2, backHalf + 2), at(-backDist, backHalf), backH * 0.75)

  // --- 防球ネット（外周。面の縁に沿って、入口付近は開ける） ---
  const netH = bd >= 24 ? 9 : 7
  buildPerimeterNet(ctx, park, netH, [hx, hz])

  // --- ベンチ・簡易ダッグアウト（一・三塁側） ---
  for (const side of [-1, 1]) {
    const c = at(diag * 0.32, side * (bd * 0.62))
    if (!pointInPoly(park.pts, c[0], c[1])) continue
    const gy = ctx.height(c[0], c[1])
    // ベンチ列と屋根（簡易ダッグアウト）
    ctx.solid.box(c[0], gy + 0.45, c[1], 7.5, 0.12, 0.55, -yaw, BENCH_COL)
    ctx.solid.box(c[0], gy + 0.85, c[1], 7.5, 0.7, 0.1, -yaw, BENCH_COL)
    const roofC: [number, number] = [c[0] + rx * side * 0.9, c[1] + rz * side * 0.9]
    ctx.solid.box(roofC[0], gy + 2.35, roofC[1], 8.2, 0.1, 2.2, -yaw, rgb(0x4a5a52))
    for (const off of [-3.6, 0, 3.6]) {
      const px = roofC[0] + ux * off, pz = roofC[1] + uz * off
      ctx.solid.cylinder(px, ctx.height(px, pz), pz, 0.06, 2.35, POLE_COL, 6)
    }
    // フェンス（ダッグアウト前）
    const fenceC: [number, number] = [c[0] - rx * side * 1.6, c[1] - rz * side * 1.6]
    buildNetWall(ctx,
      [fenceC[0] - ux * 4.2, fenceC[1] - uz * 4.2],
      [fenceC[0] + ux * 4.2, fenceC[1] + uz * 4.2], 1.6)
  }

  // --- 照明塔（大きな面だけ。深夜の全点灯はしない: 発光は控えめ） ---
  if (park.area > 7000 && ctx.quality.detail) {
    for (const [along, side] of [[-6, -bd * 1.15], [-6, bd * 1.15],
      [diag * 1.15, -bd * 1.5], [diag * 1.15, bd * 1.5]] as const) {
      const p = at(along, side)
      if (!pointInPoly(park.pts, p[0], p[1])) continue
      buildLightTower(ctx, p[0], p[1], hx, hz)
    }
  }
  return L
}

/** ネット壁1枚＋支柱＋上端ワイヤー */
export function buildNetWall(
  ctx: TileBuildContext, a: [number, number], b: [number, number], heightM: number,
): void {
  ctx.net.wall(a, b, 0, heightM, NET_COL, 0, ctx.height)
  const len = Math.hypot(b[0] - a[0], b[1] - a[1])
  const posts = Math.max(1, Math.round(len / 9))
  for (let i = 0; i <= posts; i++) {
    const t = i / posts
    const x = a[0] + (b[0] - a[0]) * t
    const z = a[1] + (b[1] - a[1]) * t
    ctx.solid.cylinder(x, ctx.height(x, z), z, 0.07, heightM, POLE_COL, 6)
  }
  const ya = ctx.height(a[0], a[1]) + heightM
  const yb = ctx.height(b[0], b[1]) + heightM
  ctx.solid.beam([a[0], ya, a[1]], [b[0], yb, b[1]], 0.045, POLE_COL)
}

/**
 * 運動場外周の防球ネット。園路が近い辺（入口）は開け、
 * ホーム後方はバックネットと重なるので低くする。
 */
export function buildPerimeterNet(
  ctx: TileBuildContext, park: DecodedPark, heightM: number,
  home?: [number, number],
): void {
  const n = park.pts.length / 2
  for (let i = 0; i < n; i++) {
    const ax = park.pts[i * 2], az = park.pts[i * 2 + 1]
    const bx = park.pts[((i + 1) % n) * 2], bz = park.pts[((i + 1) % n) * 2 + 1]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 4) continue
    const mx = (ax + bx) / 2, mz = (az + bz) / 2
    // 入口: 園路が縁に接している辺はネットを開ける（短い辺だけ）
    if (len < 26 && ctx.pathDist(mx, mz, 7) < 3.2) continue
    let h = heightM
    if (home && Math.hypot(mx - home[0], mz - home[1]) < 16) h = heightM * 0.62
    // 長い辺は分割して支柱間隔を保つ
    const segs = Math.max(1, Math.ceil(len / 45))
    for (let s = 0; s < segs; s++) {
      const t0 = s / segs, t1 = (s + 1) / segs
      buildNetWall(ctx,
        [ax + (bx - ax) * t0, az + (bz - az) * t0],
        [ax + (bx - ax) * t1, az + (bz - az) * t1], h)
    }
  }
}

/** 照明塔（支柱＋投光器盤）。発光は夜間に控えめに光る程度 */
export function buildLightTower(
  ctx: TileBuildContext, x: number, z: number, targetX: number, targetZ: number,
): void {
  const gy = ctx.height(x, z)
  const h = 17
  ctx.solid.cylinder(x, gy, z, 0.22, h, POLE_COL, 8, 0.13)
  const yaw = Math.atan2(targetZ - z, targetX - x)
  ctx.solid.box(x, gy + h + 0.7, z, 3.4, 1.7, 0.35, -yaw, rgb(0x2c3236))
  // 投光器の面（夜間発光。uParkNight で強さが変わる glow 側）
  const fx = x + Math.cos(yaw) * 0.25, fz = z + Math.sin(yaw) * 0.25
  ctx.glow.box(fx, gy + h + 0.7, fz, 3.1, 1.45, 0.1, -yaw, rgb(0xffe8b8, 0.5))
}
