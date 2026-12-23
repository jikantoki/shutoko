/**
 * 土地利用ポリゴンの空間格子（1km四方）。一都三県で約20万ポリゴンあり、
 * 描くたびに全件の範囲判定をするとミニマップ（15回/秒）でも全体地図の
 * 静的レイヤー描き直しでも定常負荷になるため、表示範囲の升目にある
 * ものだけを候補にする。広いポリゴン（升目36個超にまたがるもの）は
 * 毎回見る側へ回す（海・大きな公園など少数）。候補は元の並び順に戻して
 * 描くので、重なりの塗り順は全件走査と同じになる。
 */
const CELL = 1000
const BIG_CELL_LIMIT = 36

export interface BBox {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export class BBoxGrid {
  private cells = new Map<number, number[]>()
  private big: number[] = []
  private stamp: Uint32Array
  private frame = 0
  private boxes: BBox[]

  constructor(boxes: BBox[]) {
    this.boxes = boxes
    this.stamp = new Uint32Array(boxes.length)
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]
      const x0 = Math.floor(b.minX / CELL)
      const x1 = Math.floor(b.maxX / CELL)
      const z0 = Math.floor(b.minZ / CELL)
      const z1 = Math.floor(b.maxZ / CELL)
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > BIG_CELL_LIMIT) {
        this.big.push(i)
        continue
      }
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          const key = (x + 512) * 1024 + (z + 512)
          let list = this.cells.get(key)
          if (!list) this.cells.set(key, (list = []))
          list.push(i)
        }
      }
    }
  }

  /** 中心 (cx, cz)・半径 radius の正方形範囲と重なるものの添字（元の並び順） */
  query(cx: number, cz: number, radius: number): number[] {
    this.frame++
    const out: number[] = []
    const consider = (i: number) => {
      if (this.stamp[i] === this.frame) return
      this.stamp[i] = this.frame
      const b = this.boxes[i]
      if (b.maxX < cx - radius || b.minX > cx + radius) return
      if (b.maxZ < cz - radius || b.minZ > cz + radius) return
      out.push(i)
    }
    const x0 = Math.floor((cx - radius) / CELL)
    const x1 = Math.floor((cx + radius) / CELL)
    const z0 = Math.floor((cz - radius) / CELL)
    const z1 = Math.floor((cz + radius) / CELL)
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const list = this.cells.get((x + 512) * 1024 + (z + 512))
        if (list) for (const i of list) consider(i)
      }
    }
    for (const i of this.big) consider(i)
    out.sort((a, b) => a - b)
    return out
  }
}

