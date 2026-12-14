/**
 * 「この地点の道路の高さは？」を素早く調べるための索引。
 * プレイヤーの車を路面に乗せる・壁に当てる・今いる道路名と制限速度を出すのに使う。
 *
 * 高架の上と下の一般道のように道路が重なる場所では、今の車の高さに一番近い路面を選ぶ。
 */
import { junctionsOf, type Edge, type JunctionData, type RoadNetwork } from '@shutoko/shared'

const CELL = 32

export interface RoadHit {
  edge: Edge
  /** 路面の高さ */
  y: number
  /** エッジ上の距離 */
  s: number
  /** 中心線からの横距離（右がプラス） */
  lateral: number
  /** 進行方向 */
  dx: number
  dz: number
}

export class RoadIndex {
  private cells = new Map<number, number[]>()
  /** 交差点の形（最初に必要になったときに取る。RoadBuilder が先に計算済みのことが多い） */
  private junctionData: JunctionData | null = null

  constructor(private net: RoadNetwork) {
    net.edges.forEach((e, ei) => {
      const pad = e.width / 2 + 1
      for (let i = 0; i < e.pointCount - 1; i++) {
        const minX = Math.min(e.xs[i], e.xs[i + 1]) - pad
        const maxX = Math.max(e.xs[i], e.xs[i + 1]) + pad
        const minZ = Math.min(e.zs[i], e.zs[i + 1]) - pad
        const maxZ = Math.max(e.zs[i], e.zs[i + 1]) + pad
        for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
          for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz++) {
            const k = this.key(cx, cz)
            let list = this.cells.get(k)
            if (!list) this.cells.set(k, (list = []))
            list.push(ei, i)
          }
        }
      }
    })
    // push で伸ばした配列は余分な容量を抱えているので、ちょうどの長さに詰め直す（23区全域で数十MB減る）
    for (const [k, list] of this.cells) this.cells.set(k, list.slice())
  }

  edge(id: number): Edge {
    return this.net.edges[id]
  }

  /**
   * 点 (x, z, y) が交差点の床（白線のない舗装の範囲）の中か。高さも見るので、
   * 地上の交差点の上を通る高架・首都高の上では false になる。
   * プレイヤーの壁の当たり判定を交差点内だけ無効にするのに使う
   */
  inJunctionFloor(x: number, z: number, y: number): boolean {
    this.junctionData ??= junctionsOf(this.net)
    return this.junctionData.containsJunctionAt(x, z, y)
  }

  /** (x, z) の升目にある区間（エッジ番号, 区間番号 の並び） */
  segmentsAt(x: number, z: number): number[] | undefined {
    return this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL)))
  }

  private key(cx: number, cz: number): number {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  /**
   * (x, z) にある路面のうち、高さ nearY に一番近いものを返す。
   * maxDy より高さが離れている路面は無視する（高架の下にいるときに上の道路を拾わないため）。
   */
  query(x: number, z: number, nearY: number, maxDy = 3, margin = 0.3): RoadHit | null {
    const list = this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL)))
    if (!list) return null
    let best: RoadHit | null = null
    let bestDy = Infinity
    for (let k = 0; k < list.length; k += 2) {
      const e = this.net.edges[list[k]]
      const i = list[k + 1]
      const ax = e.xs[i], az = e.zs[i]
      const bx = e.xs[i + 1], bz = e.zs[i + 1]
      const sx = bx - ax, sz = bz - az
      const len2 = sx * sx + sz * sz
      if (len2 < 1e-6) continue
      const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / len2))
      const px = ax + sx * t, pz = az + sz * t
      const len = Math.sqrt(len2)
      const dx = sx / len, dz = sz / len
      // 右方向 = (-dz, dx)
      const lateral = (x - px) * -dz + (z - pz) * dx
      const along = Math.hypot(x - px, z - pz)
      if (along > e.width / 2 + margin) continue
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t
      const dy = Math.abs(y - nearY)
      if (dy > maxDy || dy >= bestDy) continue
      bestDy = dy
      best = { edge: e, y, s: e.cum[i] + len * t, lateral, dx, dz }
    }
    return best
  }
}
