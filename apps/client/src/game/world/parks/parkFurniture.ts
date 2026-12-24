/**
 * 公園設備・小物・フェンス・入口・公園灯。
 *
 * 実在情報（barrier=fence/hedge/wall、gate、bollard、street_lamp、toilets）を
 * 優先し、不足分は公園規模と園路に合わせて補完する。ベンチ・水飲み場・
 * ゴミ箱・駐輪場の実位置は既存の小物POI（PoiProps）が描くため、ここでは
 * 二重生成を避けて園路沿いの補完配置だけを行う（位置をずらして置く）。
 * 公園灯は PointLight を使わず、発光部＋地面の光だまり（加算合成）で表す。
 */
import { GK, rgb } from './parkGeometry.ts'
import {
  LINE_KIND, PARK_KIND, POINT_KIND, pointInPoly, rng, type DecodedPark,
} from './parkTypes.ts'
import type { TileBuildContext } from './parkBuild.ts'
import { findEntrances } from './parkVegetation.ts'

const POLE = rgb(0x3c4448)
const FENCE_COL = rgb(0x4a5a50)
const WOOD = rgb(0x8a6a48)
const METAL = rgb(0x5a6a72)
const LAMP_GLOW = rgb(0xffd9a0, 0.85)
const POOL_COL = rgb(0xffc98a, 0.34)

export function buildFurniture(ctx: TileBuildContext): void {
  buildRealLines(ctx)
  buildRealPoints(ctx)
  for (const park of ctx.parks) {
    if (park.k === PARK_KIND.pitch || park.k === PARK_KIND.track
      || park.k === PARK_KIND.parking || park.k === PARK_KIND.water) continue
    buildPerimeterFence(ctx, park)
    buildEntrances(ctx, park)
    if (park.k === PARK_KIND.playground || park.type === 'playground') {
      buildPlayground(ctx, park)
    }
    if ((park.type === 'large' || park.type === 'district') && ctx.quality.detail) {
      buildGazebo(ctx, park)
    }
    if (park.k === PARK_KIND.flowerbed) {
      const rand = rng(park.seed)
      const count = Math.min(40, Math.floor(park.area / 6))
      for (let i = 0; i < count; i++) {
        const x = park.minX + rand() * (park.maxX - park.minX)
        const z = park.minZ + rand() * (park.maxZ - park.minZ)
        if (!pointInPoly(park.simplePts, x, z)) continue
        ctx.hedges.push({ kind: 2, x, z, yaw: rand() * Math.PI, scale: 0.7 + rand() * 0.4 })
      }
    }
  }
  buildPathFurniture(ctx)
}

/** 実データのフェンス・生垣・塀 */
function buildRealLines(ctx: TileBuildContext): void {
  for (const line of ctx.lines) {
    if (line.k === LINE_KIND.fence) {
      for (let i = 0; i + 1 < line.pts.length; i++) {
        const [ax, az] = line.pts[i]
        const [bx, bz] = line.pts[i + 1]
        ctx.net.wall([ax, az], [bx, bz], 0, 1.4, FENCE_COL, 0, ctx.height)
        ctx.solid.cylinder(ax, ctx.height(ax, az), az, 0.045, 1.45, POLE, 5)
      }
    } else if (line.k === LINE_KIND.hedge) {
      const rand = rng(Math.round(line.pts[0][0]) ^ Math.round(line.pts[0][1]))
      for (let i = 0; i + 1 < line.pts.length; i++) {
        const [ax, az] = line.pts[i]
        const [bx, bz] = line.pts[i + 1]
        const len = Math.hypot(bx - ax, bz - az)
        const steps = Math.max(1, Math.floor(len / 1.9))
        for (let s = 0; s < steps; s++) {
          const t = (s + 0.5) / steps
          ctx.hedges.push({
            kind: 0, x: ax + (bx - ax) * t, z: az + (bz - az) * t,
            yaw: Math.atan2(bz - az, bx - ax), scale: 1.05 + rand() * 0.3,
          })
        }
      }
    } else if (line.k === LINE_KIND.wall) {
      for (let i = 0; i + 1 < line.pts.length; i++) {
        const [ax, az] = line.pts[i]
        const [bx, bz] = line.pts[i + 1]
        const len = Math.hypot(bx - ax, bz - az)
        const mx = (ax + bx) / 2, mz = (az + bz) / 2
        ctx.solid.box(mx, ctx.height(mx, mz) + 0.55, mz, len, 1.1, 0.28,
          -Math.atan2(bz - az, bx - ax), rgb(0x8d8880))
      }
    }
  }
}

/** 実データの点設備（既存POIと重なるものは除く） */
function buildRealPoints(ctx: TileBuildContext): void {
  for (const p of ctx.points) {
    const gy = ctx.height(p.x, p.z)
    switch (p.k) {
      case POINT_KIND.streetLamp:
        buildParkLamp(ctx, p.x, p.z, 0)
        break
      case POINT_KIND.gate:
        for (const off of [-1.6, 1.6]) {
          ctx.solid.cylinder(p.x + off, gy, p.z, 0.07, 1.5, POLE, 6)
        }
        ctx.solid.beam([p.x - 1.6, gy + 1.5, p.z], [p.x + 1.6, gy + 1.5, p.z], 0.06, POLE)
        break
      case POINT_KIND.bollard:
        ctx.solid.cylinder(p.x, gy, p.z, 0.09, 0.75, rgb(0x6a7076), 7)
        ctx.solid.cylinder(p.x, gy + 0.58, p.z, 0.095, 0.12, rgb(0xe8e4da), 7)
        break
      case POINT_KIND.toilets: {
        // 公衆トイレ棟（施設看板は既存側。建物自体はここで出す）
        ctx.solid.box(p.x, gy + 1.35, p.z, 4.6, 2.7, 3.2, 0, rgb(0xb8b0a0))
        ctx.solid.box(p.x, gy + 2.85, p.z, 5.0, 0.3, 3.6, 0, rgb(0x5a6a62))
        ctx.solid.box(p.x - 1.1, gy + 1.05, p.z + 1.62, 0.95, 2.1, 0.08, 0, rgb(0x3a464e))
        ctx.solid.box(p.x + 1.1, gy + 1.05, p.z + 1.62, 0.95, 2.1, 0.08, 0, rgb(0x3a464e))
        ctx.glow.box(p.x, gy + 2.3, p.z + 1.66, 1.6, 0.35, 0.06, 0, rgb(0xffe2b0, 0.5))
        break
      }
      default:
        break
    }
  }
}

/**
 * 公園外周の低い鉄柵。道路に面した辺を優先し、入口（園路の横切り点）は開ける。
 * 大型公園は全周を囲わず道路側だけ（実物の総合公園は開放的なことが多い）。
 */
function buildPerimeterFence(ctx: TileBuildContext, park: DecodedPark): void {
  if (park.type === 'woodland' || park.type === 'riverside' || park.type === 'lawn') return
  const entrances = findEntrances(ctx, park)
  const n = park.pts.length / 2
  const fenceH = park.type === 'playground' || park.type === 'block' ? 1.15 : 1.0
  for (let i = 0; i < n; i++) {
    const ax = park.pts[i * 2], az = park.pts[i * 2 + 1]
    const bx = park.pts[((i + 1) % n) * 2], bz = park.pts[((i + 1) % n) * 2 + 1]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 5) continue
    const mx = (ax + bx) / 2, mz = (az + bz) / 2
    const roadD = ctx.roadDist(mx, mz)
    const nearRoad = roadD < 20
    if ((park.type === 'large' || park.type === 'district' || park.type === 'garden')
      && !nearRoad) continue
    if (!nearRoad && park.area > 6000 && ctx.pathDist(mx, mz, 10) > 6) continue
    // 入口で分割する
    const cuts = entrances
      .map(([ex, ez]) => {
        const dx = bx - ax, dz = bz - az
        const t = ((ex - ax) * dx + (ez - az) * dz) / (len * len)
        const px = ax + dx * t, pz = az + dz * t
        return { t, d: Math.hypot(ex - px, ez - pz) }
      })
      .filter((c) => c.d < 3 && c.t > 0.02 && c.t < 0.98)
      .sort((a, b) => a.t - b.t)
    let spans: [number, number][] = [[0, 1]]
    for (const cut of cuts) {
      const gap = 2.6 / len
      const next: [number, number][] = []
      for (const [t0, t1] of spans) {
        if (cut.t - gap > t0) next.push([t0, Math.min(t1, cut.t - gap)])
        if (cut.t + gap < t1) next.push([Math.max(t0, cut.t + gap), t1])
      }
      spans = next
    }
    for (const [t0, t1] of spans) {
      if ((t1 - t0) * len < 2.5) continue
      const a: [number, number] = [ax + (bx - ax) * t0, az + (bz - az) * t0]
      const b: [number, number] = [ax + (bx - ax) * t1, az + (bz - az) * t1]
      ctx.net.wall(a, b, 0, fenceH, FENCE_COL, 0, ctx.height)
      const posts = Math.max(1, Math.round((t1 - t0) * len / 4.6))
      for (let s = 0; s <= posts; s++) {
        const t = s / posts
        const x = a[0] + (b[0] - a[0]) * t
        const z = a[1] + (b[1] - a[1]) * t
        ctx.solid.beam([x, ctx.height(x, z), z], [x, ctx.height(x, z) + fenceH + 0.05, z], 0.045, POLE)
      }
      const ya = ctx.height(a[0], a[1]) + fenceH
      const yb = ctx.height(b[0], b[1]) + fenceH
      ctx.solid.beam([a[0], ya, a[1]], [b[0], yb, b[1]], 0.04, POLE)
    }
  }
}

/** 入口: 舗装の前庭・車止め・園名板・自転車置き場（大型のみ） */
function buildEntrances(ctx: TileBuildContext, park: DecodedPark): void {
  const rand = rng(park.seed ^ 0x51ab)
  for (const [ex, ez] of findEntrances(ctx, park)) {
    const gy = ctx.height(ex, ez)
    // 入口の舗装前庭
    ctx.ground.disc(ex, ez, 3.2, ctx.height, 0.08, rgb(0xa8a094), GK.paved, 18)
    // 車止め（入口の両脇と中央寄り）
    const toCenter = Math.atan2(park.cz - ez, park.cx - ex)
    const px = -Math.sin(toCenter), pz = Math.cos(toCenter)
    for (const off of [-2.2, 2.2]) {
      const x = ex + px * off, z = ez + pz * off
      ctx.solid.cylinder(x, ctx.height(x, z), z, 0.09, 0.75, rgb(0x6a7076), 7)
      ctx.solid.cylinder(x, ctx.height(x, z) + 0.58, z, 0.095, 0.12, rgb(0xe8e4da), 7)
    }
    // 園名板（緑の板＋白帯。文字は施設看板側が実名を出す）
    const sx = ex + px * 3.4, sz = ez + pz * 3.4
    if (pointInPoly(park.simplePts, sx, sz) || ctx.roadDist(sx, sz) > 2) {
      const sgy = ctx.height(sx, sz)
      ctx.solid.cylinder(sx, sgy, sz, 0.06, 1.7, POLE, 6)
      ctx.solid.box(sx, sgy + 1.45, sz, 1.7, 0.62, 0.09, -toCenter + Math.PI / 2, rgb(0x2e5a3e))
      ctx.solid.box(sx, sgy + 1.45, sz, 1.5, 0.3, 0.11, -toCenter + Math.PI / 2, rgb(0xeef2e8))
    }
    // 駐輪ラック（近隣公園以上、入口脇）
    if (park.area > 5000 && ctx.quality.detail) {
      const bx = ex - px * 4.2, bz = ez - pz * 4.2
      if (pointInPoly(park.simplePts, bx, bz)) {
        for (let i = 0; i < 5; i++) {
          const x = bx + Math.cos(toCenter) * i * 0.55
          const z = bz + Math.sin(toCenter) * i * 0.55
          ctx.solid.beam(
            [x, ctx.height(x, z), z - 0.35],
            [x, ctx.height(x, z) + 0.75, z - 0.35], 0.045, METAL)
          ctx.solid.beam(
            [x, ctx.height(x, z) + 0.75, z - 0.35],
            [x, ctx.height(x, z) + 0.75, z + 0.35], 0.045, METAL)
          ctx.solid.beam(
            [x, ctx.height(x, z) + 0.75, z + 0.35],
            [x, ctx.height(x, z), z + 0.35], 0.045, METAL)
        }
      }
    }
    void rand
    void gy
  }
}

/** 園路沿いのベンチと公園灯（補完配置。実位置POIとは位置をずらす） */
function buildPathFurniture(ctx: TileBuildContext): void {
  const rand = rng(0x3c6ef372)
  const density = 0.35 + 0.65 * ctx.quality.propDensity
  let benches = 0
  let lamps = 0
  for (const path of ctx.paths) {
    let sinceBench = 12 + rand() * 20
    let sinceLamp = 8 + rand() * 16
    for (let i = 0; i + 1 < path.pts.length; i++) {
      const [ax, az] = path.pts[i]
      const [bx, bz] = path.pts[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 3) continue
      const dx = (bx - ax) / len, dz = (bz - az) / len
      sinceBench += len
      sinceLamp += len
      const mx = (ax + bx) / 2, mz = (az + bz) / 2
      if (sinceLamp > 30 && lamps < 220) {
        sinceLamp = 0
        const side = (lamps % 2 === 0 ? 1 : -1) * (path.width / 2 + 1.1)
        const x = mx - dz * side, z = mz + dx * side
        if (!ctx.inExclusion(x, z, 0.5) && ctx.roadDist(x, z) > 2.5) {
          buildParkLamp(ctx, x, z, Math.atan2(-dx * Math.sign(side), -dz * Math.sign(side)))
          lamps++
        }
      }
      if (sinceBench > 38 && benches < 260 && rand() < density) {
        sinceBench = 0
        const side = (rand() < 0.5 ? -1 : 1) * (path.width / 2 + 1.5)
        const x = mx - dz * side, z = mz + dx * side
        if (ctx.inExclusion(x, z, 0.5)) continue
        buildBench(ctx, x, z, Math.atan2(dz * Math.sign(side), dx * Math.sign(side)))
        benches++
      }
    }
  }
}

export function buildBench(ctx: TileBuildContext, x: number, z: number, facingYaw: number): void {
  const gy = ctx.height(x, z)
  // 舗装パッドと接地陰影
  ctx.ground.disc(x, z, 1.5, ctx.height, 0.078, rgb(0x9d978b), GK.paved, 14, 0.62, facingYaw)
  const yaw = -facingYaw
  // 座面・背もたれ（木部）と脚（金属）
  ctx.solid.box(x, gy + 0.45, z, 1.85, 0.09, 0.52, yaw, WOOD)
  const backOff = 0.3
  const bx = x - Math.cos(facingYaw) * backOff
  const bz = z - Math.sin(facingYaw) * backOff
  ctx.solid.box(bx, gy + 0.78, bz, 1.85, 0.42, 0.08, yaw, WOOD)
  for (const off of [-0.78, 0.78]) {
    const lx = x + Math.sin(facingYaw) * off
    const lz = z - Math.cos(facingYaw) * off
    ctx.solid.box(lx, gy + 0.22, lz, 0.09, 0.45, 0.5, yaw, METAL)
  }
}

/** 公園灯: 支柱＋発光ヘッド＋地面の光だまり（夜間だけ光る） */
export function buildParkLamp(
  ctx: TileBuildContext, x: number, z: number, armYaw: number,
): void {
  const gy = ctx.height(x, z)
  const h = 3.7
  ctx.solid.cylinder(x, gy, z, 0.07, h, rgb(0x3a4248), 7, 0.05)
  const hx = x + Math.cos(armYaw) * 0.55
  const hz = z + Math.sin(armYaw) * 0.55
  ctx.solid.beam([x, gy + h, z], [hx, gy + h + 0.12, hz], 0.055, rgb(0x3a4248))
  ctx.solid.box(hx, gy + h + 0.16, hz, 0.62, 0.13, 0.3, -armYaw, rgb(0x2e3438))
  ctx.glow.box(hx, gy + h + 0.08, hz, 0.52, 0.07, 0.24, -armYaw, LAMP_GLOW)
  // 光だまり（芝・園路を柔らかく照らす。加算合成で夜だけ見える）
  ctx.glow.disc(hx, hz, 5.2, ctx.height, 0.12, POOL_COL, 0, 20)
  ctx.glow.disc(hx, hz, 2.6, ctx.height, 0.13, rgb(0xffd9a0, 0.42), 0, 16)
}

/** 遊具（ブランコ・滑り台・砂場・鉄棒）。児童公園の中央付近にまとめる */
function buildPlayground(ctx: TileBuildContext, park: DecodedPark): void {
  const rand = rng(park.seed ^ 0x77)
  // 中央付近で園路・除外に当たらない場所を探す
  let cx = park.cx, cz = park.cz
  for (let i = 0; i < 24; i++) {
    const x = park.cx + (rand() - 0.5) * Math.min(40, park.maxX - park.minX)
    const z = park.cz + (rand() - 0.5) * Math.min(40, park.maxZ - park.minZ)
    if (pointInPoly(park.simplePts, x, z) && ctx.pathDist(x, z, 8) > 3.5) { cx = x; cz = z; break }
  }
  const gy = ctx.height(cx, cz)
  const yaw = rand() * Math.PI
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const at = (lx: number, lz: number): [number, number] =>
    [cx + lx * cos - lz * sin, cz + lx * sin + lz * cos]
  // 砂場
  const sb = at(-4.5, 2.5)
  ctx.ground.disc(sb[0], sb[1], 2.3, ctx.height, 0.09, rgb(0xd0ba90), GK.sand, 4, 1, yaw)
  ctx.solid.box(sb[0], ctx.height(sb[0], sb[1]) + 0.14, sb[1], 4.4, 0.28, 0.24, -yaw, rgb(0xa8a094))
  // ブランコ
  const sw = at(3.5, -2)
  const swGy = ctx.height(sw[0], sw[1])
  for (const off of [-2.4, 2.4]) {
    const p = at(3.5 + off, -2)
    ctx.solid.beam([p[0] - sin * 0.9, ctx.height(p[0], p[1]), p[1] + cos * 0.9],
      [p[0], swGy + 2.5, p[1]], 0.07, rgb(0x4a7a9a))
    ctx.solid.beam([p[0] + sin * 0.9, ctx.height(p[0], p[1]), p[1] - cos * 0.9],
      [p[0], swGy + 2.5, p[1]], 0.07, rgb(0x4a7a9a))
  }
  const barA = at(1.1, -2), barB = at(5.9, -2)
  ctx.solid.beam([barA[0], swGy + 2.5, barA[1]], [barB[0], swGy + 2.5, barB[1]], 0.06, rgb(0x4a7a9a))
  for (const off of [-1.2, 1.2]) {
    const seat = at(3.5 + off, -2)
    ctx.solid.box(seat[0], swGy + 0.55, seat[1], 0.55, 0.06, 0.24, -yaw, rgb(0xc8552e))
    ctx.solid.beam([seat[0], swGy + 0.58, seat[1]], [seat[0], swGy + 2.5, seat[1]], 0.025, POLE)
  }
  // 滑り台
  const sl = at(-1, -4.5)
  const slGy = ctx.height(sl[0], sl[1])
  ctx.solid.box(sl[0], slGy + 1.5, sl[1], 1.1, 0.12, 1.1, -yaw, rgb(0xd8a03a))
  for (const [ox, oz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]] as const) {
    const p = at(-1 + ox, -4.5 + oz)
    ctx.solid.cylinder(p[0], ctx.height(p[0], p[1]), p[1], 0.05, 1.5, POLE, 5)
  }
  const chuteEnd = at(-1, -8.2)
  ctx.solid.beam([sl[0], slGy + 1.45, sl[1]],
    [chuteEnd[0], ctx.height(chuteEnd[0], chuteEnd[1]) + 0.35, chuteEnd[1]], 0.5, rgb(0xd8a03a))
  // 鉄棒
  const hb = at(5, 3.5)
  const hbGy = ctx.height(hb[0], hb[1])
  for (const off of [-1.1, 1.1]) {
    const p = at(5 + off, 3.5)
    ctx.solid.cylinder(p[0], ctx.height(p[0], p[1]), p[1], 0.045, 1.5, METAL, 5)
  }
  const hbA = at(3.9, 3.5), hbB = at(6.1, 3.5)
  ctx.solid.beam([hbA[0], hbGy + 1.5, hbA[1]], [hbB[0], hbGy + 1.5, hbB[1]], 0.045, METAL)
  void gy
}

/** 四阿（大型公園の休憩所） */
function buildGazebo(ctx: TileBuildContext, park: DecodedPark): void {
  const rand = rng(park.seed ^ 0x1234)
  for (let i = 0; i < 30; i++) {
    const x = park.cx + (rand() - 0.5) * (park.maxX - park.minX) * 0.5
    const z = park.cz + (rand() - 0.5) * (park.maxZ - park.minZ) * 0.5
    if (!pointInPoly(park.simplePts, x, z) || ctx.inExclusion(x, z, 4)) continue
    if (ctx.pathDist(x, z, 12) > 10) continue
    const gy = ctx.height(x, z)
    ctx.ground.disc(x, z, 3.4, ctx.height, 0.085, rgb(0xa8a094), GK.paved, 6)
    for (let s = 0; s < 6; s++) {
      const ang = (s / 6) * Math.PI * 2
      const px = x + Math.cos(ang) * 2.5
      const pz = z + Math.sin(ang) * 2.5
      ctx.solid.cylinder(px, ctx.height(px, pz), pz, 0.09, 2.7, WOOD, 6)
    }
    ctx.solid.cylinder(x, gy + 2.7, z, 3.3, 1.15, rgb(0x5a6a5e), 6, 0.4)
    buildBench(ctx, x, z + 1.2, Math.PI)
    ctx.glow.disc(x, z, 3.0, ctx.height, 0.12, POOL_COL, 0, 16)
    return
  }
}
