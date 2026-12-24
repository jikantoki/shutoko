/**
 * タイル構築の共通コンテキスト。
 *
 * ゾーニングの要: 樹木・低木・ベンチ等を置く前に「置いてはいけない場所」
 * （運動場・駐車場・水辺・遊具広場・園路・車道）を判定できるようにする。
 * 野球場の中に木やベンチを置かない、樹木が車道へ張り出さないための仕組み。
 */
import { MeshBuilder, type HeightFn } from './parkGeometry.ts'
import {
  PARK_KIND, distToSegment, pointInPoly,
  type DecodedPark, type ParkLine, type ParkPath, type ParkPoint,
} from './parkTypes.ts'

export interface DecodedPath {
  k: number
  surface: number
  width: number
  pts: [number, number][]
}

export interface DecodedLine {
  k: number
  pts: [number, number][]
}

export interface DecodedPoint {
  k: number
  x: number
  z: number
}

export interface TreeInstance {
  species: number
  x: number
  z: number
  yaw: number
  scale: number
  scaleY: number
  tint: number
}

export interface HedgeInstance {
  kind: number
  x: number
  z: number
  yaw: number
  scale: number
}

export interface GrassInstance {
  x: number
  z: number
  yaw: number
  scale: number
  tint: number
}

export interface ParkQuality {
  /** 樹木密度 0〜1（画質プリセットの treeDensity を公園向けに読み替えた値） */
  treeDensity: number
  /** 小物密度 0〜1 */
  propDensity: number
  /** 立体草・細部を出すか（低画質・メモリ圧迫時は false） */
  detail: boolean
  /** 影を落とすか */
  shadows: boolean
}

export class TileBuildContext {
  ground = new MeshBuilder()
  solid = new MeshBuilder()
  net = new MeshBuilder()
  glow = new MeshBuilder()
  trees: TreeInstance[] = []
  hedges: HedgeInstance[] = []
  grass: GrassInstance[] = []
  /** 配置済みの木の位置（最小間隔の判定用） */
  placedTrees: [number, number][] = []

  /** 除外ポリゴン（運動場・駐車場・水辺・遊具広場） */
  private exclusions: DecodedPark[]
  /** 園路セグメントの格子索引 */
  private pathGrid = new Map<string, [number, number, number, number][]>()

  readonly parks: DecodedPark[]
  readonly paths: DecodedPath[]
  readonly lines: DecodedLine[]
  readonly points: DecodedPoint[]
  readonly height: HeightFn
  readonly quality: ParkQuality
  /** 車道までの距離（m）。不明なら Infinity */
  readonly roadDist: (x: number, z: number) => number

  constructor(
    parks: DecodedPark[],
    paths: DecodedPath[],
    lines: DecodedLine[],
    points: DecodedPoint[],
    height: HeightFn,
    quality: ParkQuality,
    roadDist: (x: number, z: number) => number,
  ) {
    this.parks = parks
    this.paths = paths
    this.lines = lines
    this.points = points
    this.height = height
    this.quality = quality
    this.roadDist = roadDist
    this.exclusions = parks.filter((p) =>
      p.k === PARK_KIND.pitch || p.k === PARK_KIND.track || p.k === PARK_KIND.stadium
      || p.k === PARK_KIND.parking || p.k === PARK_KIND.water
      || p.k === PARK_KIND.playground || p.k === PARK_KIND.fitness)
    for (const path of paths) {
      for (let i = 0; i + 1 < path.pts.length; i++) {
        const [ax, az] = path.pts[i]
        const [bx, bz] = path.pts[i + 1]
        const seg: [number, number, number, number] = [ax, az, bx, bz]
        const gx0 = Math.floor(Math.min(ax, bx) / 40)
        const gx1 = Math.floor(Math.max(ax, bx) / 40)
        const gz0 = Math.floor(Math.min(az, bz) / 40)
        const gz1 = Math.floor(Math.max(az, bz) / 40)
        for (let gx = gx0; gx <= gx1; gx++) {
          for (let gz = gz0; gz <= gz1; gz++) {
            const key = `${gx}_${gz}`
            let arr = this.pathGrid.get(key)
            if (!arr) this.pathGrid.set(key, (arr = []))
            arr.push(seg)
          }
        }
      }
    }
  }

  /** 園路までの距離（上限つき。limit 以上なら limit を返す） */
  pathDist(x: number, z: number, limit = 30): number {
    let best = limit
    const gx = Math.floor(x / 40)
    const gz = Math.floor(z / 40)
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const segs = this.pathGrid.get(`${ix}_${iz}`)
        if (!segs) continue
        for (const [ax, az, bx, bz] of segs) {
          const d = distToSegment(x, z, ax, az, bx, bz)
          if (d < best) best = d
        }
      }
    }
    return best
  }

  /** 運動場・駐車場・水辺・遊具広場の中か（margin だけ広げて判定） */
  inExclusion(x: number, z: number, margin = 0): boolean {
    for (const p of this.exclusions) {
      if (x < p.minX - margin || x > p.maxX + margin
        || z < p.minZ - margin || z > p.maxZ + margin) continue
      if (pointInPoly(p.simplePts, x, z)) return true
      if (margin > 0) {
        // 縁までの距離で広げる
        const n = p.simplePts.length / 2
        for (let i = 0; i < n; i++) {
          const ax = p.simplePts[i * 2], az = p.simplePts[i * 2 + 1]
          const bx = p.simplePts[((i + 1) % n) * 2], bz = p.simplePts[((i + 1) % n) * 2 + 1]
          if (distToSegment(x, z, ax, az, bx, bz) < margin) return true
        }
      }
    }
    return false
  }

  /**
   * 木を置けるか: 公園内・除外ゾーン外・園路から離れ・車道へ張り出さず・
   * 既存の木と近すぎない。canopyR は樹冠半径の目安。
   */
  canPlantTree(park: DecodedPark, x: number, z: number, canopyR: number): boolean {
    if (!pointInPoly(park.simplePts, x, z)) return false
    for (const hole of park.holes) if (pointInPoly(hole, x, z)) return false
    if (this.inExclusion(x, z, 1.5)) return false
    if (this.pathDist(x, z, canopyR + 1.2) < canopyR * 0.55 + 1.2) return false
    // 車道: 樹冠が車道へ大きく張り出さない（歩道上の並木は Props 側の担当）
    if (this.roadDist(x, z) < canopyR * 0.7 + 1.0) return false
    for (const [tx, tz] of this.placedTrees) {
      const dx = tx - x, dz = tz - z
      if (dx * dx + dz * dz < 30) return false // 約5.5m未満は植えない
    }
    return true
  }

  addTree(t: TreeInstance): void {
    this.trees.push(t)
    this.placedTrees.push([t.x, t.z])
  }
}

export function decodePaths(paths: ParkPath[], tileSize: number, tx: number, tz: number): DecodedPath[] {
  const ox = tx * tileSize
  const oz = tz * tileSize
  return paths.map((p) => {
    const pts: [number, number][] = []
    for (let i = 0; i + 1 < p.pts.length; i += 2) {
      pts.push([ox + p.pts[i] / 10, oz + p.pts[i + 1] / 10])
    }
    return { k: p.k, surface: p.f ?? -1, width: p.w ?? 0, pts }
  }).filter((p) => p.pts.length >= 2)
}

export function decodeLines(lines: ParkLine[], tileSize: number, tx: number, tz: number): DecodedLine[] {
  const ox = tx * tileSize
  const oz = tz * tileSize
  return lines.map((l) => {
    const pts: [number, number][] = []
    for (let i = 0; i + 1 < l.pts.length; i += 2) {
      pts.push([ox + l.pts[i] / 10, oz + l.pts[i + 1] / 10])
    }
    return { k: l.k, pts }
  }).filter((l) => l.pts.length >= 2)
}

export function decodePoints(points: ParkPoint[], tileSize: number, tx: number, tz: number): DecodedPoint[] {
  const ox = tx * tileSize
  const oz = tz * tileSize
  return points.map((p) => ({ k: p.k, x: ox + p.x / 10, z: oz + p.z / 10 }))
}
