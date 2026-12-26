/**
 * 駐車枠と車輪止め（K8、2026-12-26）の配置計画。Three.js 非依存の純粋計算
 * （tools/test-k8-bollards.ts から直接検証できる。描画は Parking.ts）。
 *
 * 駐車枠は Parking.ts が従来から描いている白線と同じ規則で決める:
 * 一番長い辺に沿って幅2.5m・奥行き5m、面の外に出る枠は作らない。
 * 車輪止めは各枠の奥側（車の後輪/前輪が当たる側）に2個ずつ、枠の
 * 長辺方向へ平行に、中心から左右±0.72m（後輪の位置）に置く。
 *
 * 奥側の判定: 一番長い辺が道路側（入口側）の辺か反対側（奥の辺）かは
 * 面の形だけでは分からないため、道路方向（roadDir、駐車場中心から
 * 最寄り道路へ向かう単位ベクトル）で決める。内向き法線が道路方向と
 * 同じ向きなら、その辺は奥の辺なので止めは辺寄り（奥行き0.65m）に、
 * 逆向きなら入口側の辺なので止めは反対端寄り（奥行き4.35m）に置く。
 * 道路方向が無い場合は反対端寄りを既定にする。
 *
 * 表示ゲート（中画質以上・近距離）は Parking.update が渡す detail 半径で
 * 判定する。プリセットの detailRadius は低500m・中900m・高1400m・
 * 最高2000m（quality.ts）で、路面デカールの段階判定と同じ物差し。
 * 低画質（500m）では出ず、中以上で近距離（220m以内）だけ出る。
 * Game.ts へ画質フックを足さないための既存方式の流用で、メモリ圧迫で
 * 半径が縮んだときは車輪止めも一緒に消える（負荷側に倒れる）。
 */

/** 駐車枠の幅 m（白線と同じ） */
export const BAY_WIDTH = 2.5
/** 駐車枠の奥行き m（白線と同じ） */
export const BAY_DEPTH = 5
/** 車輪止めの中心が枠中心から左右へずれる量 m（後輪位置） */
export const WHEEL_STOP_OFFSET = 0.72
/** 車輪止めの奥側の辺からの距離 m */
export const WHEEL_STOP_INSET = 0.65
/** 400m内部タイルあたりの車輪止め上限（個） */
export const WHEEL_STOP_CAP_PER_TILE = 800
/** 車輪止めの表示距離 m（近くだけ） */
export const WHEEL_STOP_VIEW_DIST = 220
/** これ以上の detail 半径でだけ出す（低500mを除き中900m以上。冒頭コメント参照） */
export const WHEEL_STOP_MIN_RADIUS = 700

export interface ParkingBay {
  /** 枠の中心（奥行きの半分の位置） */
  cx: number
  cz: number
  /** 一番長い辺の方向（単位ベクトル。枠の長辺方向） */
  dx: number
  dz: number
  /** 内向き法線（辺から枠の奥へ向かう単位ベクトル） */
  nx: number
  nz: number
  width: number
  depth: number
}

export interface WheelStop {
  x: number
  z: number
  /** 長辺方向（枠の辺方向と平行） */
  dx: number
  dz: number
  /** 上限選別用（小さいほど優先。決定的） */
  priority: number
}

function hash01(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0
  h = Math.imul(h ^ (h >>> 13), 1103515245)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function inRing(ring: ReadonlyArray<readonly [number, number]>, x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0]
    const zi = ring[i][1]
    const xj = ring[j][0]
    const zj = ring[j][1]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/**
 * 駐車場の外形（[x,z] 列）と重心から駐車枠を決める。
 * 一番長い辺が7.5m未満・奥行きが面に収まらない枠は作らない。
 */
export function planParkingBays(
  ring: ReadonlyArray<readonly [number, number]>,
  cx: number,
  cz: number,
): ParkingBay[] {
  if (ring.length < 3) return []
  let longest = 0
  let edge: [[number, number], [number, number]] | null = null
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > longest) {
      longest = len
      edge = [[a[0], a[1]], [b[0], b[1]]]
    }
  }
  if (!edge || longest < BAY_WIDTH * 3) return []
  const [[ax, az], [bx, bz]] = edge
  const dx = (bx - ax) / longest
  const dz = (bz - az) / longest
  // 内向き法線（重心のある方）
  let nx = -dz
  let nz = dx
  if ((cx - ax) * nx + (cz - az) * nz < 0) {
    nx = -nx
    nz = -nz
  }
  const bays: ParkingBay[] = []
  for (let s = 0; s + BAY_WIDTH <= longest - 0.25; s += BAY_WIDTH) {
    const mid = s + BAY_WIDTH / 2
    // 奥の両隅（少し内側）と枠中心が面の中にある枠だけ採用する
    const far = BAY_DEPTH - 0.15
    const corners: Array<[number, number]> = [
      [ax + dx * (s + 0.15) + nx * far, az + dz * (s + 0.15) + nz * far],
      [ax + dx * (s + BAY_WIDTH - 0.15) + nx * far, az + dz * (s + BAY_WIDTH - 0.15) + nz * far],
      [ax + dx * mid + nx * (BAY_DEPTH / 2), az + dz * mid + nz * (BAY_DEPTH / 2)],
    ]
    if (!corners.every(([x, z]) => inRing(ring, x, z))) continue
    bays.push({
      cx: ax + dx * mid + nx * (BAY_DEPTH / 2),
      cz: az + dz * mid + nz * (BAY_DEPTH / 2),
      dx, dz, nx, nz,
      width: BAY_WIDTH,
      depth: BAY_DEPTH,
    })
  }
  return bays
}

/**
 * 枠ごとの車輪止め2個。roadDir は駐車場中心から最寄り道路への向き
 * （単位ベクトルでなくてもよい。0ベクトル・省略時は既定の奥側）。
 */
export function planWheelStops(
  bays: readonly ParkingBay[],
  roadDir?: { x: number; z: number } | null,
): WheelStop[] {
  const out: WheelStop[] = []
  for (const bay of bays) {
    // 内向き法線が道路方向と同じ向き = 基準辺は奥の辺 → 止めは辺寄り。
    // 逆向き = 基準辺は入口側 → 止めは反対端寄り（冒頭コメント参照）
    const towardRoad = roadDir ? bay.nx * roadDir.x + bay.nz * roadDir.z : 0
    const depthFromEdge = towardRoad > 0 ? WHEEL_STOP_INSET : bay.depth - WHEEL_STOP_INSET
    const alongNormal = depthFromEdge - bay.depth / 2
    for (const off of [-WHEEL_STOP_OFFSET, WHEEL_STOP_OFFSET]) {
      const x = bay.cx + bay.dx * off + bay.nx * alongNormal
      const z = bay.cz + bay.dz * off + bay.nz * alongNormal
      out.push({
        x, z, dx: bay.dx, dz: bay.dz,
        priority: hash01(Math.round(x * 2), Math.round(z * 2), 20261226),
      })
    }
  }
  return out
}

/** タイル上限で間引く（priority の小さい順・同点は座標順で決定的） */
export function capWheelStops<T extends WheelStop>(stops: readonly T[], cap = WHEEL_STOP_CAP_PER_TILE): T[] {
  if (stops.length <= cap) return [...stops]
  return [...stops]
    .sort((a, b) => a.priority - b.priority || a.x - b.x || a.z - b.z)
    .slice(0, cap)
}

/** 表示ゲート: 中画質相当の detail 半径があり、近距離のときだけ */
export function wheelStopsVisible(detailRadius: number, dist: number): boolean {
  return detailRadius >= WHEEL_STOP_MIN_RADIUS && dist < WHEEL_STOP_VIEW_DIST
}
