/**
 * 公園の植生配置（樹木・低木・立体草）。
 *
 * 公園全体へランダムに木を撒くのではなく、ゾーニングで置く:
 *  - 外周樹林帯（道路から見える縁を優先）
 *  - 局所的に密集した樹林クラスタ（値ノイズの濃い所）
 *  - 園路沿いの並木（規則性を持たせつつ個体差）
 *  - 芝生中央の独立木（疎に）
 *  - 入口・園路端の低木と立体草
 * 実データ（natural=tree / tree_row）があればそれを優先し、補完は
 * 運動場・駐車場・水辺・遊具広場・園路・車道を避けて行う。
 * シードは公園IDから決まるので再読み込みで同じ公園になる。
 */
import { pickTreeSpeciesFor } from '../Trees.ts'

/** 公園の樹種抽選。サクラ（淡い花色のジオメトリ）は春以外でも浮くため少なめに */
function pickParkSpecies(u: number): number {
  const weights = [0.30, 0.14, 0.06, 0.20, 0.10, 0.08, 0.12]
  let acc = 0
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i]
    if (u < acc) return i
  }
  return 0
}
import {
  LINE_KIND, PARK_KIND, POINT_KIND, distToEdge, hash01, pointInPoly, rng,
  type DecodedPark,
} from './parkTypes.ts'
import type { TileBuildContext } from './parkBuild.ts'

const MAX_TREES_PER_TILE = 240
const MAX_HEDGES_PER_TILE = 110
const MAX_GRASS_PER_TILE = 4000

/** 値ノイズ（クラスタの濃淡） */
function valueNoise(x: number, z: number, scale: number, seed: number): number {
  const gx = x / scale, gz = z / scale
  const ix = Math.floor(gx), iz = Math.floor(gz)
  const fx = gx - ix, fz = gz - iz
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz)
  const h = (a: number, b: number) => hash01(a * 37.7 + seed, b * 53.3 - seed, 99)
  return (h(ix, iz) * (1 - ux) + h(ix + 1, iz) * ux) * (1 - uz)
    + (h(ix, iz + 1) * (1 - ux) + h(ix + 1, iz + 1) * ux) * uz
}

/** 園路が公園境界を横切る点（入口の推定） */
export function findEntrances(ctx: TileBuildContext, park: DecodedPark): [number, number][] {
  const out: [number, number][] = []
  for (const path of ctx.paths) {
    for (let i = 0; i + 1 < path.pts.length; i++) {
      const [ax, az] = path.pts[i]
      const [bx, bz] = path.pts[i + 1]
      const aIn = pointInPoly(park.simplePts, ax, az)
      const bIn = pointInPoly(park.simplePts, bx, bz)
      if (aIn === bIn) continue
      // 二分法で境界点を探す
      let lo = 0, hi = 1
      for (let s = 0; s < 10; s++) {
        const mid = (lo + hi) / 2
        const inside = pointInPoly(park.simplePts, ax + (bx - ax) * mid, az + (bz - az) * mid)
        if (inside === aIn) lo = mid
        else hi = mid
      }
      const t = (lo + hi) / 2
      const x = ax + (bx - ax) * t
      const z = az + (bz - az) * t
      if (!out.some(([ex, ez]) => Math.hypot(ex - x, ez - z) < 14)) out.push([x, z])
    }
  }
  return out
}

interface TypeProfile {
  /** 外周樹林の確率 */
  perimeter: number
  /** クラスタ採用のしきい値（低いほど密） */
  cluster: number
  /** 園路沿い並木の確率 */
  pathSide: number
  /** 芝生中央の独立木の確率 */
  specimen: number
  /** 低木の量 */
  shrub: number
}

const PROFILES: Record<string, TypeProfile> = {
  large: { perimeter: 0.8, cluster: 0.52, pathSide: 0.5, specimen: 0.10, shrub: 0.7 },
  district: { perimeter: 0.78, cluster: 0.55, pathSide: 0.5, specimen: 0.10, shrub: 0.7 },
  neighborhood: { perimeter: 0.72, cluster: 0.58, pathSide: 0.45, specimen: 0.12, shrub: 0.65 },
  block: { perimeter: 0.6, cluster: 0.66, pathSide: 0.35, specimen: 0.14, shrub: 0.6 },
  playground: { perimeter: 0.45, cluster: 0.8, pathSide: 0.2, specimen: 0.08, shrub: 0.5 },
  sports: { perimeter: 0.55, cluster: 0.85, pathSide: 0.3, specimen: 0.02, shrub: 0.4 },
  riverside: { perimeter: 0.5, cluster: 0.6, pathSide: 0.55, specimen: 0.06, shrub: 0.45 },
  greenway: { perimeter: 0.7, cluster: 0.62, pathSide: 0.6, specimen: 0.04, shrub: 0.75 },
  garden: { perimeter: 0.65, cluster: 0.6, pathSide: 0.55, specimen: 0.16, shrub: 0.95 },
  woodland: { perimeter: 0.85, cluster: 0.34, pathSide: 0.3, specimen: 0.05, shrub: 0.5 },
  lawn: { perimeter: 0.55, cluster: 0.72, pathSide: 0.4, specimen: 0.08, shrub: 0.4 },
  other: { perimeter: 0.5, cluster: 0.7, pathSide: 0.3, specimen: 0.05, shrub: 0.4 },
}

/** 低画質でも主要な樹木群を残すための密度読み替え */
export function parkTreeDensity(treeDensity: number): number {
  return 0.30 + 0.58 * Math.max(0, Math.min(1, treeDensity))
}

export function buildVegetation(ctx: TileBuildContext): void {
  const density = parkTreeDensity(ctx.quality.treeDensity)

  // --- 実データの樹木・並木を優先 ---
  for (const p of ctx.points) {
    if (p.k !== POINT_KIND.tree) continue
    if (ctx.trees.length >= MAX_TREES_PER_TILE) break
    const rand = rng(Math.round(p.x * 10) ^ Math.round(p.z * 10))
    ctx.addTree({
      species: pickParkSpecies(rand()),
      x: p.x, z: p.z, yaw: rand() * Math.PI * 2,
      scale: 1.05 + rand() * 0.7, scaleY: 1 + rand() * 0.45,
      tint: 0.85 + rand() * 0.3,
    })
  }
  for (const line of ctx.lines) {
    if (line.k !== LINE_KIND.treeRow) continue
    for (let i = 0; i + 1 < line.pts.length; i++) {
      const [ax, az] = line.pts[i]
      const [bx, bz] = line.pts[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      const steps = Math.max(1, Math.floor(len / 8))
      for (let s = 0; s <= steps; s++) {
        if (ctx.trees.length >= MAX_TREES_PER_TILE) break
        const t = s / steps
        const x = ax + (bx - ax) * t
        const z = az + (bz - az) * t
        const rand = rng(Math.round(x * 10) * 31 ^ Math.round(z * 10))
        if (ctx.placedTrees.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 5)) continue
        ctx.addTree({
          species: pickParkSpecies(rand()),
          x, z, yaw: rand() * Math.PI * 2,
          scale: 1 + rand() * 0.55, scaleY: 1.05 + rand() * 0.4,
          tint: 0.88 + rand() * 0.24,
        })
      }
    }
  }

  // --- 公園ごとのプロシージャル補完 ---
  // 大きな公園から植える（タイル上限を小公園群に食われて大型公園の
  // 内部が空き地に戻るのを防ぐ）
  const byArea = [...ctx.parks].sort((a, b) => b.area - a.area)
  for (const park of byArea) {
    if (ctx.trees.length >= MAX_TREES_PER_TILE) break
    // 運動場・駐車場・水辺・花壇の中には植えない（外周は親公園側で植える）
    if (park.k === PARK_KIND.pitch || park.k === PARK_KIND.track
      || park.k === PARK_KIND.parking || park.k === PARK_KIND.water
      || park.k === PARK_KIND.flowerbed || park.k === PARK_KIND.fitness) continue
    plantPark(ctx, park, density)
  }

  if (ctx.quality.detail) buildGrass(ctx)
}

function plantPark(ctx: TileBuildContext, park: DecodedPark, density: number): void {
  const prof = PROFILES[park.type] ?? PROFILES.other
  const rand = rng(park.seed)
  const maxTrees = Math.min(240, Math.floor(park.area / 270) + 10)
  let planted = 0
  const tryPlant = (x: number, z: number, scaleBase: number): boolean => {
    if (planted >= maxTrees || ctx.trees.length >= MAX_TREES_PER_TILE) return false
    const scale = scaleBase * (0.82 + rand() * 0.55)
    const canopyR = 2.6 * scale
    if (!ctx.canPlantTree(park, x, z, canopyR)) return false
    ctx.addTree({
      species: park.type === 'riverside' ? pickTreeSpeciesFor('riverside', rand()) : pickParkSpecies(rand()),
      x, z, yaw: rand() * Math.PI * 2,
      scale, scaleY: 0.92 + rand() * 0.55,
      tint: 0.82 + rand() * 0.36,
    })
    planted++
    return true
  }

  // 1) 外周樹林帯: 辺に沿って内側へ少し入れた位置（道路側の景観を優先）
  const n = park.pts.length / 2
  for (let i = 0; i < n; i++) {
    const ax = park.pts[i * 2], az = park.pts[i * 2 + 1]
    const bx = park.pts[((i + 1) % n) * 2], bz = park.pts[((i + 1) % n) * 2 + 1]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 6) continue
    // 内向き法線（重心側）
    let nx = -(bz - az) / len, nz = (bx - ax) / len
    const mx = (ax + bx) / 2, mz = (az + bz) / 2
    if ((park.cx - mx) * nx + (park.cz - mz) * nz < 0) { nx = -nx; nz = -nz }
    const steps = Math.floor(len / (park.area > 25000 ? 11 : 9.5))
    for (let s = 0; s < steps; s++) {
      if (rand() > prof.perimeter * density) continue
      const t = (s + 0.5 + (rand() - 0.5) * 0.7) / Math.max(1, steps)
      const inset = 3.2 + rand() * 3.4
      const x = ax + (bx - ax) * t + nx * inset + (rand() - 0.5) * 2
      const z = az + (bz - az) * t + nz * inset + (rand() - 0.5) * 2
      tryPlant(x, z, 1.18)
      // 大型公園は二列目も（樹林の奥行き）
      if (park.area > 25000 && rand() < 0.55 * density) {
        tryPlant(x + nx * (5.5 + rand() * 3), z + nz * (5.5 + rand() * 3), 1.3)
      }
    }
    // 外周の低木（植え込み・生垣の代わり。入口付近は開ける）
    if (ctx.hedges.length < MAX_HEDGES_PER_TILE) {
      const hSteps = Math.floor(len / 3.4)
      for (let s = 0; s < hSteps; s++) {
        if (rand() > prof.shrub * 0.62 * density) continue
        const t = (s + 0.5) / Math.max(1, hSteps)
        const x = ax + (bx - ax) * t + nx * 1.5
        const z = az + (bz - az) * t + nz * 1.5
        if (!pointInPoly(park.simplePts, x, z) || ctx.inExclusion(x, z, 0.5)) continue
        if (ctx.pathDist(x, z, 4) < 2.6) continue // 入口・園路を塞がない
        if (ctx.roadDist(x, z) < 1.2) continue
        ctx.hedges.push({
          kind: Math.floor(rand() * 3), x, z,
          yaw: Math.atan2(bz - az, bx - ax) + (rand() - 0.5) * 0.15,
          scale: 0.9 + rand() * 0.5,
        })
        if (ctx.hedges.length >= MAX_HEDGES_PER_TILE) break
      }
    }
  }

  // 2) 樹林クラスタ＋芝生の独立木: 格子＋ジッタ＋値ノイズ（Poisson風の間隔は
  //    canPlantTree の最小間隔で担保）
  // 巨大な河川敷等で格子候補が爆発しないよう、候補数を上限で抑える
  const bboxArea = Math.max(1, (park.maxX - park.minX) * (park.maxZ - park.minZ))
  const step = Math.max(
    park.type === 'woodland' ? 9.5 : park.type === 'large' ? 11 : 13,
    Math.sqrt(bboxArea / 5500),
  )
  for (let gx = park.minX + step / 2; gx < park.maxX; gx += step) {
    for (let gz = park.minZ + step / 2; gz < park.maxZ; gz += step) {
      if (planted >= maxTrees) break
      const x = gx + (rand() - 0.5) * step * 0.8
      const z = gz + (rand() - 0.5) * step * 0.8
      if (!pointInPoly(park.simplePts, x, z)) continue
      const edgeD = distToEdge(park.simplePts, x, z, 30)
      if (edgeD < 6.5) continue // 外周帯と二重にしない
      const cluster = valueNoise(x, z, 46, park.seed % 97)
        * 0.65 + valueNoise(x, z, 17, park.seed % 57) * 0.35
      const inCluster = cluster > prof.cluster
      if (inCluster) {
        if (rand() < density) tryPlant(x, z, 1.28)
      } else if (rand() < prof.specimen * density) {
        // 芝生中央の独立木（木陰の休憩エリア）
        tryPlant(x, z, 1.45)
      }
    }
  }

  // 3) 園路沿いの並木（公園の bbox 近くを通る園路だけ）
  for (const path of ctx.paths) {
    if (!path.pts.some(([px, pz]) => px > park.minX - 15 && px < park.maxX + 15
      && pz > park.minZ - 15 && pz < park.maxZ + 15)) continue
    for (let i = 0; i + 1 < path.pts.length; i++) {
      const [ax, az] = path.pts[i]
      const [bx, bz] = path.pts[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 8) continue
      const dx = (bx - ax) / len, dz = (bz - az) / len
      const steps = Math.floor(len / 11)
      for (let s = 0; s < steps; s++) {
        if (rand() > prof.pathSide * density) continue
        const t = (s + 0.5) / Math.max(1, steps)
        const side = (s % 2 === 0 ? 1 : -1) * (3.4 + rand() * 1.4)
        const x = ax + (bx - ax) * t - dz * side
        const z = az + (bz - az) * t + dx * side
        tryPlant(x, z, 1.05)
      }
    }
  }

  // 4) 入口まわりの低木
  for (const [ex, ez] of findEntrances(ctx, park)) {
    for (let i = 0; i < 5; i++) {
      if (ctx.hedges.length >= MAX_HEDGES_PER_TILE) break
      const ang = rand() * Math.PI * 2
      const r = 2.6 + rand() * 2.6
      const x = ex + Math.cos(ang) * r
      const z = ez + Math.sin(ang) * r
      if (!pointInPoly(park.simplePts, x, z) || ctx.inExclusion(x, z, 0.5)) continue
      if (ctx.pathDist(x, z, 4) < 2.2) continue
      ctx.hedges.push({
        kind: Math.floor(rand() * 3), x, z, yaw: rand() * Math.PI,
        scale: 0.85 + rand() * 0.45,
      })
    }
  }
}

/**
 * 立体草: 園路の端・フェンス下・木の根元・公園境界に重点配置。
 * 芝生中央はテクスチャ表現に任せ、全面には撒かない。
 */
function buildGrass(ctx: TileBuildContext): void {
  const rand = rng(0x9e3779b9)
  const add = (x: number, z: number) => {
    if (ctx.grass.length >= MAX_GRASS_PER_TILE) return
    if (ctx.inExclusion(x, z, 0.3)) return
    ctx.grass.push({
      x, z, yaw: rand() * Math.PI,
      scale: 0.75 + rand() * 0.8, tint: 0.8 + rand() * 0.45,
    })
  }
  // 園路の両端
  for (const path of ctx.paths) {
    for (let i = 0; i + 1 < path.pts.length; i++) {
      const [ax, az] = path.pts[i]
      const [bx, bz] = path.pts[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      const steps = Math.min(60, Math.floor(len / 1.1))
      const dx = (bx - ax) / (len || 1), dz = (bz - az) / (len || 1)
      for (let s = 0; s < steps; s++) {
        if (rand() > 0.62) continue
        const t = (s + rand()) / Math.max(1, steps)
        const side = (rand() < 0.5 ? -1 : 1) * (path.width / 2 + 0.5 + rand() * 1.3)
        add(ax + (bx - ax) * t - dz * side, az + (bz - az) * t + dx * side)
      }
    }
  }
  // 木の根元
  for (const [tx, tz] of ctx.placedTrees) {
    const count = 3 + Math.floor(rand() * 4)
    for (let i = 0; i < count; i++) {
      const ang = rand() * Math.PI * 2
      const r = 0.7 + rand() * 1.6
      add(tx + Math.cos(ang) * r, tz + Math.sin(ang) * r)
    }
    if (ctx.grass.length >= MAX_GRASS_PER_TILE) return
  }
  // 公園境界（フェンス下・歩道沿い）
  for (const park of ctx.parks) {
    if (park.k === PARK_KIND.pitch || park.k === PARK_KIND.parking) continue
    const n = park.pts.length / 2
    for (let i = 0; i < n; i++) {
      const ax = park.pts[i * 2], az = park.pts[i * 2 + 1]
      const bx = park.pts[((i + 1) % n) * 2], bz = park.pts[((i + 1) % n) * 2 + 1]
      const len = Math.hypot(bx - ax, bz - az)
      const steps = Math.min(80, Math.floor(len / 1.4))
      let nx = -(bz - az) / (len || 1), nz = (bx - ax) / (len || 1)
      if ((park.cx - ax) * nx + (park.cz - az) * nz < 0) { nx = -nx; nz = -nz }
      for (let s = 0; s < steps; s++) {
        if (rand() > 0.5) continue
        const t = (s + rand()) / Math.max(1, steps)
        const inset = 0.4 + rand() * 1.2
        add(ax + (bx - ax) * t + nx * inset, az + (bz - az) * t + nz * inset)
      }
      if (ctx.grass.length >= MAX_GRASS_PER_TILE) return
    }
  }
}
