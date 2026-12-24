/**
 * 公園の地面（芝・土・舗装）と園路。
 *
 * 面ごとに種別・surface・公園タイプで質感を決め、境界は暗い縁取り帯と
 * 頂点色のグラデーションで「ポリゴンの切れ目」に見せない。
 * 園路は実データ（footway/path 等）を優先し、縁石・摩耗帯を添える。
 * 道路ネットワーク側で描かれる歩道とは重ならないよう、データ生成側で
 * 公園内・縁近くの園路だけに絞ってある。
 */
import { GK, rgb, type GroundKind } from './parkGeometry.ts'
import { PARK_KIND, PATH_KIND, SURFACE, distToEdge, hash01, type DecodedPark } from './parkTypes.ts'
import type { TileBuildContext } from './parkBuild.ts'

const GRASS = rgb(0x416e34)
const GRASS_DRY = rgb(0x6d8a42)
const FOREST_FLOOR = rgb(0x2e4a26)
const DIRT = rgb(0x9a7a52)
const SAND = rgb(0xc4ab7d)
const PAVED = rgb(0x9b968c)
const ASPHALT = rgb(0x55565a)
const COURT = rgb(0x4a7a5a)
const POOL = rgb(0x3a7ca8)

function surfaceKind(surface: number): GroundKind | null {
  switch (surface) {
    case SURFACE.grass: return GK.grass
    case SURFACE.artificialTurf: return GK.turf
    case SURFACE.dirt: case SURFACE.ground: return GK.dirt
    case SURFACE.gravel: case SURFACE.sand: return GK.sand
    case SURFACE.asphalt: case SURFACE.pavingStones: case SURFACE.wood: return GK.paved
    case SURFACE.court: return GK.court
    default: return null
  }
}

function groundStyle(park: DecodedPark): { kind: GroundKind; col: [number, number, number] } {
  const bySurface = surfaceKind(park.surface)
  const vary = 0.92 + hash01(park.cx, park.cz, 41) * 0.16
  const tint = (c: [number, number, number]): [number, number, number] =>
    [c[0] * vary, c[1] * vary, c[2] * vary]
  switch (park.k) {
    case PARK_KIND.wood:
      return { kind: GK.grass, col: tint(FOREST_FLOOR) }
    case PARK_KIND.scrub:
      return { kind: GK.grass, col: tint(rgb(0x3d6030)) }
    case PARK_KIND.grassland:
      return { kind: bySurface ?? GK.grass, col: tint(GRASS_DRY) }
    case PARK_KIND.garden:
      return { kind: bySurface ?? GK.grass, col: tint(rgb(0x3f7034)) }
    case PARK_KIND.flowerbed:
      return { kind: GK.dirt, col: tint(rgb(0x4a3a28)) }
    case PARK_KIND.playground:
      return { kind: bySurface ?? GK.sand, col: tint(SAND) }
    case PARK_KIND.parking:
      return { kind: GK.paved, col: tint(ASPHALT) }
    case PARK_KIND.water:
      return { kind: GK.court, col: tint(POOL) }
    case PARK_KIND.fitness:
      return { kind: bySurface ?? GK.paved, col: tint(PAVED) }
    case PARK_KIND.golf:
      return { kind: GK.grass, col: tint(rgb(0x558540)) }
    case PARK_KIND.pitch:
    case PARK_KIND.sportsCentre:
    case PARK_KIND.stadium:
      if (bySurface !== null) {
        const col = bySurface === GK.dirt ? DIRT
          : bySurface === GK.court ? COURT
          : bySurface === GK.paved ? PAVED : GRASS
        return { kind: bySurface, col: tint(col) }
      }
      // surface 不明の運動場: 競技で既定を決める（野球・サッカーは芝＋土を
      // スポーツ側で重ねるので下地は芝、テニスはコート色）
      if (park.sport === 'tennis') return { kind: GK.court, col: tint(rgb(0x3f7a52)) }
      if (park.sport === 'basketball') return { kind: GK.court, col: tint(rgb(0x6a7a72)) }
      return { kind: GK.grass, col: tint(GRASS) }
    case PARK_KIND.track:
      return { kind: GK.court, col: tint(rgb(0x9a5a44)) }
    default: {
      // 一般公園: 芝が基本。河川敷は乾燥寄り、緑道は濃い緑
      if (bySurface !== null) {
        const col = bySurface === GK.dirt ? DIRT : bySurface === GK.paved ? PAVED : GRASS
        return { kind: bySurface, col: tint(col) }
      }
      if (park.type === 'riverside') return { kind: GK.grass, col: tint(GRASS_DRY) }
      if (park.type === 'greenway') return { kind: GK.grass, col: tint(rgb(0x406e32)) }
      return { kind: GK.grass, col: tint(GRASS) }
    }
  }
}

/** 公園・運動場の地面面を合体メッシュへ入れる */
export function buildParkGround(ctx: TileBuildContext): void {
  // 大きい面から描く（小さい面・運動場が上に来る）。高さも少しずつ上げる
  const sorted = [...ctx.parks].sort((a, b) => b.area - a.area)
  sorted.forEach((park, i) => {
    if (park.k === PARK_KIND.water && park.sport !== 'swimming') {
      // 池・川は既存の水面が描く。公園データ側では描かない（二重防止）
      if (park.area > 400) return
    }
    const { kind, col } = groundStyle(park)
    const yOff = 0.045 + Math.min(i, 40) * 0.0012
    ctx.ground.groundPolygon(park.pts, park.holes, ctx.height, yOff, col, kind,
      (x, z) => {
        // 境界付近を少し暗く・茶色寄りにして切れ目をぼかす（根元の土・摩耗）
        const d = distToEdge(park.pts, x, z, 6)
        const edge = d < 6 ? 0.82 + (d / 6) * 0.18 : 1
        return edge * (0.94 + hash01(x, z, 7) * 0.12)
      })
    // 駐車場の白線（外周と駐車枠の目安）。既存 Parking と重なる一般駐車場は
    // データ生成側で除いてあるので、ここは公園内駐車場だけ
    if (park.k === PARK_KIND.parking && park.area > 200) {
      const ring: [number, number][] = []
      for (let j = 0; j + 1 < park.pts.length; j += 2) ring.push([park.pts[j], park.pts[j + 1]])
      ctx.ground.ribbon(ring, 0.14, ctx.height, yOff + 0.02, rgb(0xe8e8e2), GK.line, true)
    }
  })
}

const PATH_WIDTH: Record<number, number> = {
  [PATH_KIND.footway]: 2.2,
  [PATH_KIND.path]: 1.6,
  [PATH_KIND.pedestrian]: 4.2,
  [PATH_KIND.cycleway]: 2.6,
  [PATH_KIND.steps]: 2.0,
  [PATH_KIND.service]: 4.6,
  [PATH_KIND.track]: 3.0,
}

/** 園路（実データ）を描く。縁の摩耗帯＋路面＋縁石の3層 */
export function buildParkPaths(ctx: TileBuildContext): void {
  for (const path of ctx.paths) {
    const width = path.width > 0 ? Math.min(path.width, 14) : (PATH_WIDTH[path.k] ?? 2)
    const bySurface = surfaceKind(path.surface)
    let kind: GroundKind = GK.paved
    let col = rgb(0xa39a8c)
    if (bySurface === GK.dirt) { kind = GK.dirt; col = rgb(0x8f7350) }
    else if (bySurface === GK.sand) { kind = GK.sand; col = rgb(0xbfae8d) }
    else if (bySurface === GK.grass) { kind = GK.grass; col = rgb(0x5d7d40) }
    else if (path.k === PATH_KIND.path || path.k === PATH_KIND.track) {
      kind = GK.dirt; col = rgb(0x93765a)
    } else if (path.k === PATH_KIND.cycleway) {
      col = rgb(0x7a7d80)
    } else if (path.k === PATH_KIND.service) {
      col = rgb(0x6d6e72)
    }
    // 縁の摩耗帯（芝が薄くなった土の帯）で境界をぼかす
    ctx.ground.ribbon(path.pts, width + 0.9, ctx.height, 0.055,
      rgb(0x5d5a3a), GK.dirt)
    ctx.ground.ribbon(path.pts, width, ctx.height, 0.07, col, kind)
    // 縁石（舗装園路だけ、細い明るい帯）
    if (kind === GK.paved && width >= 1.8) {
      ctx.ground.ribbon(path.pts, width + 0.24, ctx.height, 0.062,
        rgb(0xb8b4aa), GK.paved)
      ctx.ground.ribbon(path.pts, width, ctx.height, 0.075, col, kind)
    }
    // 階段は段差の横線を入れる
    if (path.k === PATH_KIND.steps) {
      for (let i = 0; i + 1 < path.pts.length; i++) {
        const [ax, az] = path.pts[i]
        const [bx, bz] = path.pts[i + 1]
        const len = Math.hypot(bx - ax, bz - az)
        const steps = Math.min(24, Math.floor(len / 0.9))
        for (let sIdx = 1; sIdx < steps; sIdx++) {
          const t = sIdx / steps
          const x = ax + (bx - ax) * t
          const z = az + (bz - az) * t
          const dx = (bx - ax) / (len || 1), dz = (bz - az) / (len || 1)
          const half = width / 2
          ctx.ground.ribbon(
            [[x - dz * half, z + dx * half], [x + dz * half, z - dx * half]],
            0.12, ctx.height, 0.09, rgb(0x8a857a), GK.paved)
        }
      }
    }
  }
}
