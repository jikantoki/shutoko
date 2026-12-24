/**
 * 野球以外のスポーツ施設（サッカー・テニス・バスケット・陸上・多目的）。
 *
 * 実データの面形状（主軸）からコートの向きと寸法を決め、ライン・ゴール・
 * ネット・リング・外周フェンスを置く。篠崎公園の野球場と一般公園の品質を
 * 優先し、こちらは「競技が区別できる」水準を軽量に保つ。
 */
import { GK, rgb } from './parkGeometry.ts'
import { PARK_KIND, principalAxis, type DecodedPark } from './parkTypes.ts'
import type { TileBuildContext } from './parkBuild.ts'
import { buildBaseballField, buildNetWall, buildPerimeterNet, type BaseballLayout } from './baseballField.ts'

const LINE = rgb(0xf2f0e8)
const POLE = rgb(0x3c4448)
const WHITE = rgb(0xeef0ee)

export interface SportsResult {
  baseball?: BaseballLayout
}

/** 運動場1面を競技に応じて描く */
export function buildSportsField(ctx: TileBuildContext, park: DecodedPark): SportsResult {
  const sport = park.sport
  if (sport === 'baseball' || sport === 'softball') {
    return { baseball: buildBaseballField(ctx, park) }
  }
  const axis = principalAxis(park.pts)
  const { cx, cz, ux, uz, lenU, lenV } = axis
  const rx = -uz, rz = ux
  const at = (along: number, side: number): [number, number] =>
    [cx + ux * along + rx * side, cz + uz * along + rz * side]
  const yaw = Math.atan2(uz, ux)

  if (sport === 'soccer' || sport === 'futsal') {
    const L = Math.min(lenU * 0.92, 105)
    const W = Math.min(lenV * 0.9, 68)
    rectLines(ctx, at, L, W)
    ctx.ground.ribbon([at(0, -W / 2), at(0, W / 2)], 0.13, ctx.height, 0.1, LINE, GK.line)
    circleLine(ctx, cx, cz, Math.min(9.15, W * 0.22))
    for (const s of [-1, 1]) {
      // ペナルティエリア
      const paL = Math.min(16.5, L * 0.18)
      const paW = Math.min(40.3, W * 0.72)
      ctx.ground.ribbon([
        at(s * L / 2, -paW / 2), at(s * (L / 2 - paL), -paW / 2),
        at(s * (L / 2 - paL), paW / 2), at(s * L / 2, paW / 2),
      ], 0.13, ctx.height, 0.1, LINE, GK.line)
      // ゴール（枠＋ネット）
      const gw = Math.min(7.32, W * 0.3)
      const gh = 2.44
      const g0 = at(s * L / 2, -gw / 2)
      const g1 = at(s * L / 2, gw / 2)
      for (const g of [g0, g1]) {
        ctx.solid.cylinder(g[0], ctx.height(g[0], g[1]), g[1], 0.06, gh, WHITE, 6)
      }
      const gy = ctx.height(cx, cz) + gh
      ctx.solid.beam([g0[0], gy, g0[1]], [g1[0], gy, g1[1]], 0.09, WHITE)
      const back0 = at(s * (L / 2 + 1.6), -gw / 2)
      const back1 = at(s * (L / 2 + 1.6), gw / 2)
      ctx.net.wall(back0, back1, 0, gh * 0.92, rgb(0xd8dcd8), 0, ctx.height)
      ctx.net.wall(g0, back0, 0, gh * 0.92, rgb(0xd8dcd8), 0, ctx.height)
      ctx.net.wall(back1, g1, 0, gh * 0.92, rgb(0xd8dcd8), 0, ctx.height)
    }
    if (park.area > 2500) buildPerimeterNet(ctx, park, 5)
    return {}
  }

  if (sport === 'tennis') {
    // 1面か複数面かは面積で判断（複数面は主軸方向に並べる）
    const courts = Math.max(1, Math.min(6, Math.round(park.area / 650)))
    const courtL = Math.min(23.77, lenU * 0.9)
    for (let i = 0; i < courts; i++) {
      const off = (i - (courts - 1) / 2) * Math.min(15, lenV / courts)
      const cAt = (along: number, side: number): [number, number] => at(along, side + off)
      const W = Math.min(10.97, lenV / courts * 0.86)
      rectLines(ctx, cAt, courtL, W)
      // サービスラインとセンターライン
      for (const s of [-1, 1]) {
        ctx.ground.ribbon([cAt(s * 6.4, -W * 0.38), cAt(s * 6.4, W * 0.38)],
          0.1, ctx.height, 0.1, LINE, GK.line)
      }
      ctx.ground.ribbon([cAt(-6.4, 0), cAt(6.4, 0)], 0.1, ctx.height, 0.1, LINE, GK.line)
      // 中央ネット
      const n0 = cAt(0, -W / 2 - 0.9)
      const n1 = cAt(0, W / 2 + 0.9)
      ctx.net.wall(n0, n1, 0, 1.07, rgb(0x22282c), 0, ctx.height)
      for (const p of [n0, n1]) {
        ctx.solid.cylinder(p[0], ctx.height(p[0], p[1]), p[1], 0.05, 1.15, POLE, 6)
      }
      const ny = ctx.height(cx, cz) + 1.07
      ctx.solid.beam([n0[0], ny, n0[1]], [n1[0], ny, n1[1]], 0.05, WHITE)
    }
    buildPerimeterNet(ctx, park, 3.6)
    return {}
  }

  if (sport === 'basketball') {
    const L = Math.min(lenU * 0.9, 28)
    const W = Math.min(lenV * 0.9, 15)
    rectLines(ctx, at, L, W)
    ctx.ground.ribbon([at(0, -W / 2), at(0, W / 2)], 0.11, ctx.height, 0.1, LINE, GK.line)
    circleLine(ctx, cx, cz, 1.8)
    for (const s of [-1, 1]) {
      const bx = at(s * (L / 2 - 1.6), 0)
      const gy = ctx.height(bx[0], bx[1])
      ctx.solid.cylinder(bx[0], gy, bx[1], 0.09, 3.9, POLE, 7)
      const board: [number, number] = [bx[0] - ux * s * 0.7, bx[1] - uz * s * 0.7]
      ctx.solid.box(board[0], gy + 3.45, board[1], 1.8, 1.05, 0.08, -yaw, WHITE)
      ctx.solid.box(board[0] - ux * s * 0.06, gy + 3.3, board[1] - uz * s * 0.06,
        0.59, 0.45, 0.04, -yaw, rgb(0xc8552e))
      // リング（簡易: 小さい円盤の縁）
      const ringC: [number, number] = [board[0] - ux * s * 0.38, board[1] - uz * s * 0.38]
      ctx.ground.disc(ringC[0], ringC[1], 0.23, () => gy + 3.02, 0, rgb(0xd06030), GK.line, 12)
    }
    return {}
  }

  if (park.k === PARK_KIND.track || sport === 'athletics' || sport === 'running') {
    // トラック: 面の縁に沿うレーン帯＋中央グラウンドは下地の芝
    const ring: [number, number][] = []
    for (let i = 0; i + 1 < park.pts.length; i += 2) ring.push([park.pts[i], park.pts[i + 1]])
    ctx.ground.ribbon(ring, 7.5, ctx.height, 0.085, rgb(0xa05a40), GK.court, true)
    for (let lane = 0; lane < 4; lane++) {
      // レーンラインは縮小した輪郭で近似（重心方向へ寄せる）
      const scaled = ring.map(([x, z]): [number, number] => {
        const dx = cx - x, dz = cz - z
        const d = Math.hypot(dx, dz) || 1
        const inset = 1.2 + lane * 1.22
        return [x + (dx / d) * inset, z + (dz / d) * inset]
      })
      ctx.ground.ribbon(scaled, 0.09, ctx.height, 0.1, LINE, GK.line, true)
    }
    buildPerimeterNet(ctx, park, 2.2)
    return {}
  }

  if (sport === 'volleyball' || sport === 'badminton') {
    const L = Math.min(lenU * 0.85, 18)
    const W = Math.min(lenV * 0.85, 9)
    rectLines(ctx, at, L, W)
    const n0 = at(0, -W / 2 - 0.6)
    const n1 = at(0, W / 2 + 0.6)
    ctx.net.wall(n0, n1, 0, 2.3, rgb(0x2c3438), 0, ctx.height)
    for (const p of [n0, n1]) {
      ctx.solid.cylinder(p[0], ctx.height(p[0], p[1]), p[1], 0.05, 2.55, POLE, 6)
    }
    return {}
  }

  // 多目的広場・不明競技: 簡易ラインと外周フェンスだけ（大型施設を捏造しない）
  if (park.k === PARK_KIND.pitch && park.area > 900) {
    const L = Math.min(lenU * 0.88, 90)
    const W = Math.min(lenV * 0.88, 60)
    rectLines(ctx, at, L, W)
    if (park.area > 3000) buildPerimeterNet(ctx, park, 4.5)
  }
  if (park.k === PARK_KIND.stadium || park.k === PARK_KIND.sportsCentre) {
    buildPerimeterNet(ctx, park, 6)
  }
  return {}
}

function rectLines(
  ctx: TileBuildContext,
  at: (along: number, side: number) => [number, number],
  L: number, W: number,
): void {
  ctx.ground.ribbon([
    at(-L / 2, -W / 2), at(L / 2, -W / 2), at(L / 2, W / 2), at(-L / 2, W / 2),
  ], 0.13, ctx.height, 0.1, LINE, GK.line, true)
}

function circleLine(ctx: TileBuildContext, cx: number, cz: number, r: number): void {
  const pts: [number, number][] = []
  const seg = 36
  for (let i = 0; i < seg; i++) {
    const th = (i / seg) * Math.PI * 2
    pts.push([cx + Math.cos(th) * r, cz + Math.sin(th) * r])
  }
  ctx.ground.ribbon(pts, 0.13, ctx.height, 0.1, LINE, GK.line, true)
  ctx.ground.disc(cx, cz, 0.22, ctx.height, 0.1, LINE, GK.line, 10)
}

export { buildNetWall }
