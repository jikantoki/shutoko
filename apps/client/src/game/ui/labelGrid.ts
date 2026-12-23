/**
 * 地図ラベル（駅名・JCT名）の重なり判定を画面グリッドで行うための道具。
 *
 * 従来は配置済みラベル全件との総当たり（placed.some）で、引いた全体地図では
 * 駅名が千件級になり判定が O(n²) になっていた。除外ボックス（幅 w・高さ h）を
 * そのまま升目の大きさにすると、重なりうる相手は自分の升目と隣接8升目だけに
 * 限られるため、判定結果は総当たりと完全に同じまま走査だけが減る。
 */
export class LabelPlacer {
  private cells = new Map<number, [number, number][]>()
  private w: number
  private h: number

  /** w/h は「この距離未満なら重なる」とみなす画面px（dpr込み） */
  constructor(w: number, h: number) {
    this.w = Math.max(1, w)
    this.h = Math.max(1, h)
  }

  /**
   * (x, y) にラベルを置けるか判定し、置ける場合は配置済みとして記録する。
   * 置けない（既存ラベルと |dx| < w かつ |dy| < h）場合は false。
   */
  tryPlace(x: number, y: number): boolean {
    const gx = Math.floor(x / this.w)
    const gy = Math.floor(y / this.h)
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const list = this.cells.get((gx + a) * 100000 + (gy + b))
        if (!list) continue
        for (const [px, py] of list) {
          if (Math.abs(px - x) < this.w && Math.abs(py - y) < this.h) return false
        }
      }
    }
    const key = gx * 100000 + gy
    let list = this.cells.get(key)
    if (!list) this.cells.set(key, (list = []))
    list.push([x, y])
    return true
  }
}
