/**
 * 地図の渋滞表示（黄色＝混雑・赤＝渋滞の線）。
 * サーバー（オフライン時は Worker）から届く区間（congestion.ts）を、
 * 道路に沿って進行方向の左側に少し寄せて描く。対面通行の道路では
 * 上り・下りが左右に分かれて見える（左側通行のため、進む向きの左が自分の車線側）。
 */
import { congestionRange, type CongestionSegment, type Edge, type RoadNetwork } from '@shutoko/shared'

export const CONGESTION_COLORS = { 1: '#ffc400', 2: '#ff2d20' } as const

/** エッジ始点から距離 s の点と進行方向 */
function pointAt(e: Edge, s: number): [number, number, number, number] {
  const i = e.segmentAt(Math.min(Math.max(s, 0), e.length))
  const s0 = e.cum[i], s1 = e.cum[i + 1]
  const t = s1 > s0 ? (Math.min(Math.max(s, s0), s1) - s0) / (s1 - s0) : 0
  const x = e.xs[i] + (e.xs[i + 1] - e.xs[i]) * t
  const z = e.zs[i] + (e.zs[i + 1] - e.zs[i]) * t
  let dx = e.xs[i + 1] - e.xs[i], dz = e.zs[i + 1] - e.zs[i]
  const l = Math.hypot(dx, dz) || 1
  dx /= l
  dz /= l
  return [x, z, dx, dz]
}

/**
 * 渋滞区間を描く。
 * project はゲーム内座標→画面座標、k は 1m あたりの px（dpr 込み）、
 * center / radius は画面に入っている範囲（範囲外の区間は省く）。
 */
export function drawCongestion(
  ctx: CanvasRenderingContext2D,
  net: RoadNetwork,
  segs: CongestionSegment[],
  project: (x: number, z: number) => [number, number],
  k: number,
  dpr: number,
  centerX: number,
  centerZ: number,
  radius: number,
): void {
  if (segs.length === 0) return
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  // 区間ごとに beginPath/stroke すると一都三県級では数千回になるため、
  // レベル×太さ（1px刻み）ごとに Path2D へまとめて一括で描く。
  // 全区間は1パスで振り分け（従来はレベルごとに2回全走査していた）、
  // 黄色を先に、赤を後に描く（重なったら赤が勝つ）
  const bucketsByLevel: [Map<number, Path2D>, Map<number, Path2D>] = [new Map(), new Map()]
  for (const seg of segs) {
    const e = net.allEdgeById(seg.edge)
    if (!e) continue
    if (
      Math.abs(e.cx - centerX) - e.radius > radius ||
      Math.abs(e.cz - centerZ) - e.radius > radius
    ) {
      continue
    }
    const [s0, s1] = congestionRange(e, seg.bin)
    // 進む向きの左へ寄せる量。対面通行は自分の車線側の真ん中あたり、一方通行は少しだけ
    const off = e.oneway ? Math.min(2, e.width / 6) : e.width / 4
    const widthPx = Math.max(2.4 * dpr, Math.min(7 * dpr, e.width * k * 0.5))
    const bucketKey = Math.round(widthPx)
    const buckets = bucketsByLevel[seg.level - 1]
    let path = buckets.get(bucketKey)
    if (!path) buckets.set(bucketKey, (path = new Path2D()))
    // 区間の両端と、間にある折れ線の点をたどる。引いて見るときは
    // 画面上で数pxにしかならないため、点の間隔を縮尺で間引く
    const steps = Math.max(
      1,
      Math.min(Math.ceil((s1 - s0) / 25), Math.ceil(((s1 - s0) * k) / 8)),
    )
    for (let i = 0; i <= steps; i++) {
      const [x, z, dx, dz] = pointAt(e, s0 + ((s1 - s0) * i) / steps)
      // 左向きの法線は (dz, -dx)（x が東・z が南のため）
      const [u, v] = project(x + dz * off, z - dx * off)
      if (i === 0) path.moveTo(u, v)
      else path.lineTo(u, v)
    }
  }
  for (const level of [1, 2] as const) {
    ctx.strokeStyle = CONGESTION_COLORS[level]
    for (const [widthPx, path] of bucketsByLevel[level - 1]) {
      ctx.lineWidth = widthPx
      ctx.stroke(path)
    }
  }
}
