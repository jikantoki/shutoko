/**
 * 物流密度（K10、2026-12-26）の配置計画。Three.js 非依存の純粋計算
 * （tools/test-k9k10-power-logistics.ts から直接検証できる。描画は
 * LandUse.ts のヤード用 InstancedMesh）。
 *
 * 意図: 工業・倉庫用地（landuse カテゴリ2）の大きな面に、従来は
 * 32m格子へ推定配置のコンテナ積み＋クレーン風フレームを置いていた
 * （buildYards）。格子配置は倉庫の前面（ドック側）と無関係な向き・
 * 位置に積み上がり、実写の物流施設（前面に並ぶトラックバース、
 * 背中合わせに付けたトレーラー、前面と平行なコンテナ列、構内の
 * フォークリフト・配送車）の密度感にならなかった。K10 では面の
 * 最長辺を倉庫前面の向きとして、前面と平行なドック列＋直角に付けた
 * トラック、前面平行のコンテナ列、エプロン内の作業車両を置く。
 *
 * 前提の正直な注意: 建物の style 16（大型倉庫・商業施設）は
 * buildingMaterial.ts のシェーダー内で用途・足元規模から決まる値で、
 * LandUse 側からは建物フットプリントも style も読めない。そのため
 * 「倉庫前面」は landuse 工業面の最長辺で代用する推定であり、
 * 実在の倉庫棟のドック位置とは同期しない（ドック列が建物と重なる
 * ことがある。従来の格子コンテナも同じ前提だった）。面の外へは
 * 一切出さない（全部品の四隅＋辺中点が面内にあること）ため、
 * 前面辺の外側の道路へ食い込むことはない。
 *
 * 上限は従来のタイル単位上限を引き継ぐ: コンテナ900個・クレーン6基
 * （クレーンは LandUse 側）。バース・トラック・作業車両にも別上限を
 * 付け、画質（中以上だけ。低画質は従来の格子配置）で密度を変える。
 * 配置は座標由来の決定的ハッシュだけで決まる（到着順に依らない）。
 */

export type LogisticsQualityLevel = 'low' | 'mid' | 'high' | 'ultra'

export interface LogisticsCaps {
  /** コンテナ個数（従来上限900を引き継ぐ） */
  containers: number
  berths: number
  trucks: number
  vehicles: number
  /** 占有率（バースにトラックが付く割合等） */
  density: number
}

export function logisticsCaps(level: LogisticsQualityLevel, lite = false): LogisticsCaps | null {
  if (lite || level === 'low') return null
  switch (level) {
    case 'mid': return { containers: 900, berths: 72, trucks: 56, vehicles: 48, density: 0.65 }
    case 'high': return { containers: 900, berths: 96, trucks: 76, vehicles: 64, density: 0.85 }
    case 'ultra': return { containers: 900, berths: 120, trucks: 96, vehicles: 80, density: 1 }
  }
}

export type LogisticsKind = 'container' | 'berth' | 'truck' | 'vehicle'

/** 描画1部品（箱）。yaw は three.js の Y 回転（local X が sx 方向） */
export interface LogisticsPart {
  kind: LogisticsKind
  x: number
  z: number
  /** 地面からの中心高さ m */
  yOff: number
  yaw: number
  sx: number
  sy: number
  sz: number
  color: number
}

export interface LogisticsCounts {
  containers: number
  berths: number
  trucks: number
  vehicles: number
}

export interface LogisticsPlan {
  parts: LogisticsPart[]
  counts: LogisticsCounts
  /** 前面の向き（単位ベクトル）。対象外の面では null */
  frontage: { dx: number; dz: number; len: number } | null
}

function hash01(x: number, z: number, k: number): number {
  let h =
    Math.imul(Math.round(x * 10) | 0, 374761393) ^
    Math.imul(Math.round(z * 10) | 0, 668265263) ^
    Math.imul(k, 974634211)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export function pointInPoly(pts: number[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i]
    const zi = pts[i + 1]
    const xj = pts[j]
    const zj = pts[j + 1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/**
 * 部品（中心・向き・寸法）の footprint が面内に収まるか。
 * 四隅と辺中点と中心が面内にあることを要求する（凹面でも面外・
 * 道路側へはみ出さないための保守的な判定）。
 */
export function partInsidePolygon(
  pts: number[],
  x: number,
  z: number,
  yaw: number,
  sx: number,
  sz: number,
  margin = 0.4,
): boolean {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  // local X = (cos, -sin), local Z = (sin, cos)（three.js Y回転）
  const hx = sx / 2 + margin
  const hz = sz / 2 + margin
  for (const [lx, lz] of [
    [0, 0], [hx, hz], [hx, -hz], [-hx, hz], [-hx, -hz],
    [hx, 0], [-hx, 0], [0, hz], [0, -hz],
  ] as const) {
    const px = x + lx * cos + lz * sin
    const pz = z - lx * sin + lz * cos
    if (!pointInPoly(pts, px, pz)) return false
  }
  return true
}

const CONTAINER_COLORS = [0x2456a6, 0xb03a2e, 0x2e7d5b, 0xc96a1e, 0x6b7280, 0x7a3b69, 0x1f7a8c, 0x8c6d1f]
const CAB_COLORS = [0xe8e8e6, 0xd8dde2, 0x2c4a72, 0xa8322a, 0x2e7d5b, 0x3a3f42]
const VAN_COLORS = [0xe8e8e6, 0xd8dde2, 0xb9bfc4, 0x2c4a72]

/** ドック列の前面辺からの奥行き m（エプロン幅） */
export const DOCK_DEPTH = 30
/** バース間隔 m */
export const BERTH_PITCH = 4.2

/**
 * 工業面1つ分の物流配置。対象外（小さい・前面が短い）なら空。
 * caps はタイル全体の残り上限を渡す（呼び出し側が面ごとに減らす）。
 */
export function planLogistics(pts: number[], caps: LogisticsCaps): LogisticsPlan {
  const empty: LogisticsPlan = {
    parts: [],
    counts: { containers: 0, berths: 0, trucks: 0, vehicles: 0 },
    frontage: null,
  }
  if (pts.length < 8) return empty
  let area2 = 0
  let cx = 0
  let cz = 0
  const n = pts.length / 2
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2]
    const z = pts[i * 2 + 1]
    const j = (i + 1) % n
    area2 += x * pts[j * 2 + 1] - pts[j * 2] * z
    cx += x
    cz += z
  }
  const area = Math.abs(area2) / 2
  cx /= n
  cz /= n
  if (area < 5000) return empty

  // 前面 = 最長辺。内向き法線は重心側
  let front: { ax: number; az: number; dx: number; dz: number; len: number } | null = null
  for (let i = 0; i < n; i++) {
    const ax = pts[i * 2]
    const az = pts[i * 2 + 1]
    const j = (i + 1) % n
    const dx = pts[j * 2] - ax
    const dz = pts[j * 2 + 1] - az
    const len = Math.hypot(dx, dz)
    if (!front || len > front.len) front = { ax, az, dx: dx / len, dz: dz / len, len }
  }
  if (!front || front.len < 40) return empty
  let nx = -front.dz
  let nz = front.dx
  const mx = front.ax + front.dx * front.len * 0.5
  const mz = front.az + front.dz * front.len * 0.5
  if ((cx - mx) * nx + (cz - mz) * nz < 0) {
    nx = -nx
    nz = -nz
  }
  const yawFront = Math.atan2(-front.dz, front.dx) // local X = 前面方向
  const yawIn = Math.atan2(-nz, nx) // local X = 内向き（トラックの長手）
  const parts: LogisticsPart[] = []
  const counts: LogisticsCounts = { containers: 0, berths: 0, trucks: 0, vehicles: 0 }
  const at = (along: number, depth: number): [number, number] => [
    front!.ax + front!.dx * along + nx * depth,
    front!.az + front!.dz * along + nz * depth,
  ]

  // --- ドック列＋トラック（前面平行のプラットフォーム、直角に付くトレーラー） ---
  const berthCount = Math.floor((front.len - 12) / BERTH_PITCH)
  for (let i = 0; i < berthCount && counts.berths < caps.berths; i++) {
    const along = 6 + BERTH_PITCH * (i + 0.5)
    const [bx, bz] = at(along, DOCK_DEPTH)
    // プラットフォーム（前面平行）とドック扉・庇
    if (!partInsidePolygon(pts, bx, bz, yawFront, BERTH_PITCH - 0.3, 2.2)) continue
    parts.push({
      kind: 'berth', x: bx, z: bz, yOff: 0.6, yaw: yawFront,
      sx: BERTH_PITCH - 0.3, sy: 1.2, sz: 2.2, color: 0x9aa0a4,
    })
    const [dx2, dz2] = at(along, DOCK_DEPTH + 1.6)
    if (partInsidePolygon(pts, dx2, dz2, yawFront, 3, 0.4)) {
      parts.push({
        kind: 'berth', x: dx2, z: dz2, yOff: 2.6, yaw: yawFront,
        sx: 3, sy: 3.4, sz: 0.4, color: 0x5d646a,
      })
    }
    const [hx, hz] = at(along, DOCK_DEPTH - 0.6)
    if (partInsidePolygon(pts, hx, hz, yawFront, BERTH_PITCH - 0.3, 3.4)) {
      parts.push({
        kind: 'berth', x: hx, z: hz, yOff: 4.6, yaw: yawFront,
        sx: BERTH_PITCH - 0.3, sy: 0.25, sz: 3.4, color: 0x7e8891,
      })
    }
    counts.berths++
    // トラック: トレーラー後端をドックへ付け、キャブは前面側（道路へは出ない）
    if (counts.trucks >= caps.trucks) continue
    if (hash01(bx, bz, 31) > 0.25 + caps.density * 0.7) continue
    const trailerLen = 9.5 + hash01(bx, bz, 32) * 2.5
    const [tx, tz] = at(along, DOCK_DEPTH - 1.2 - trailerLen / 2)
    if (!partInsidePolygon(pts, tx, tz, yawIn, trailerLen, 2.5)) continue
    const trailerColor = hash01(bx, bz, 33) < 0.75 ? 0xe4e6e2 : CONTAINER_COLORS[Math.floor(hash01(bx, bz, 34) * CONTAINER_COLORS.length)]
    parts.push({
      kind: 'truck', x: tx, z: tz, yOff: 1.95, yaw: yawIn,
      sx: trailerLen, sy: 2.7, sz: 2.5, color: trailerColor,
    })
    const [cabX, cabZ] = at(along, DOCK_DEPTH - 1.2 - trailerLen - 1.5)
    if (partInsidePolygon(pts, cabX, cabZ, yawIn, 2.4, 2.45)) {
      parts.push({
        kind: 'truck', x: cabX, z: cabZ, yOff: 1.55, yaw: yawIn,
        sx: 2.4, sy: 2.7, sz: 2.45,
        color: CAB_COLORS[Math.floor(hash01(bx, bz, 35) * CAB_COLORS.length)],
      })
      parts.push({
        kind: 'truck', x: cabX, z: cabZ, yOff: 0.45, yaw: yawIn,
        sx: 2.5, sy: 0.9, sz: 2.5, color: 0x24262b,
      })
    }
    counts.trucks++
  }

  // --- コンテナ列（前面平行、ドック列の奥に複数列。列間は通路） ---
  for (let row = 0; counts.containers < caps.containers; row++) {
    const depth = DOCK_DEPTH + 12 + row * 8.5
    if (depth > 220) break
    let placedInRow = 0
    for (let along = 10; along + 6 < front.len - 4 && counts.containers < caps.containers; along += 12.8) {
      const [x, z] = at(along + 6.1, depth)
      if (hash01(x, z, 41 + row) > 0.3 + caps.density * 0.65) continue
      if (!partInsidePolygon(pts, x, z, yawFront, 12.2, 2.44, 1.2)) continue
      const levels = 1 + Math.floor(hash01(x, z, 42) * 3)
      const col = CONTAINER_COLORS[Math.floor(hash01(x, z, 43) * CONTAINER_COLORS.length)]
      for (let lv = 0; lv < levels && counts.containers < caps.containers; lv++) {
        parts.push({
          kind: 'container', x, z, yOff: 1.3 + lv * 2.62, yaw: yawFront,
          sx: 12.2, sy: 2.6, sz: 2.44,
          color: lv === 0 ? col : CONTAINER_COLORS[Math.floor(hash01(x, z, 44 + lv) * CONTAINER_COLORS.length)],
        })
        counts.containers++
      }
      placedInRow++
    }
    if (placedInRow === 0 && row >= 2) break
  }

  // --- 作業車両（エプロン内のフォークリフト・配送バン。前面平行に停める） ---
  const vehicleSlots = Math.floor(front.len / 14)
  for (let i = 0; i < vehicleSlots && counts.vehicles < caps.vehicles; i++) {
    const along = 8 + i * 14 + hash01(mx, mz, 51 + i) * 6
    const depth = 8 + hash01(mx, mz, 52 + i) * 7
    const [x, z] = at(along, depth)
    if (hash01(x, z, 53) > caps.density) continue
    if (hash01(x, z, 54) < 0.45) {
      // フォークリフト（本体＋マスト＋頭上ガード）
      if (!partInsidePolygon(pts, x, z, yawFront, 2.4, 1.15)) continue
      const col = hash01(x, z, 55) < 0.6 ? 0xd97c1e : 0xc7a23a
      parts.push({ kind: 'vehicle', x, z, yOff: 0.65, yaw: yawFront, sx: 2.4, sy: 1.1, sz: 1.15, color: col })
      const [mastX, mastZ] = at(along + 1.25, depth)
      if (partInsidePolygon(pts, mastX, mastZ, yawFront, 0.18, 1.05)) {
        parts.push({ kind: 'vehicle', x: mastX, z: mastZ, yOff: 1.25, yaw: yawFront, sx: 0.18, sy: 2.5, sz: 1.05, color: 0x33373b })
      }
      parts.push({ kind: 'vehicle', x, z, yOff: 2.05, yaw: yawFront, sx: 1.7, sy: 0.12, sz: 1.1, color: 0x33373b })
    } else {
      // 配送バン
      if (!partInsidePolygon(pts, x, z, yawFront, 4.7, 1.95)) continue
      parts.push({
        kind: 'vehicle', x, z, yOff: 1.25, yaw: yawFront,
        sx: 4.7, sy: 2.1, sz: 1.95,
        color: VAN_COLORS[Math.floor(hash01(x, z, 56) * VAN_COLORS.length)],
      })
      parts.push({ kind: 'vehicle', x, z, yOff: 0.35, yaw: yawFront, sx: 4.8, sy: 0.7, sz: 2.0, color: 0x24262b })
    }
    counts.vehicles++
  }

  return { parts, counts, frontage: { dx: front.dx, dz: front.dz, len: front.len } }
}
