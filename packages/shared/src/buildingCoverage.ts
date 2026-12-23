/**
 * 立体の建物が入っている地域かどうか（建物タイル索引からの判定）。
 *
 * 建物データ（data/bldg/index.json）は500mタイルごとの棟数を持つ。
 * 1タイルだけ見ると、都心でも公園・駅・河川敷のタイルは棟数0になり、
 * 逆に建物の無い地域でも孤立した1棟で「入っている」ことになってしまう。
 * そこで対象タイルを中心とする5×5タイル（2.5km四方）の合計棟数で判定し、
 * 合計が BUILDING_COVERAGE_MIN_AROUND 未満の場所を「立体の建物が
 * 入っていない地域」とする（2026-12-24）。
 *
 * 実データ（タイル13,964枚）での目安: 東京駅付近は5×5合計約2,000棟、
 * 袖ケ浦駅付近約140棟、市原市南部約80棟、建物データの無い千葉市若葉区
 * 東部や対象範囲外は0棟。閾値50棟なら、都心の公園・駅まわりを
 * 誤って無建物地域にせず、建物のほとんど無い地域だけを拾える。
 *
 * 使い道は3つで、判定はすべてこの1か所に寄せる:
 *   - 地図（全体地図・ミニマップ・/view）で無建物地域をグレーアウトする
 *   - 配達・タクシーの集荷地点／配送先に選ばない（クライアント）
 *   - サーバー抜き打ちイベントの目的地に選ばない（サーバー）
 *
 * 索引が読めない環境では判定自体を作らない（呼び出し側は「判定なし＝
 * 従来どおり」として扱う。建物データが無いだけで配達やイベントが
 * 全滅する形にはしない）。
 */

/** 建物タイル索引（data/bldg/index.json）の形 */
export interface BuildingTileIndex {
  tileSize: number
  tiles: { x: number; z: number; count: number }[]
}

/** 5×5タイル（2.5km四方）の合計棟数がこれ未満なら無建物地域 */
export const BUILDING_COVERAGE_MIN_AROUND = 50
/** 近傍合計を取る半径（タイル数。2 なら5×5タイル） */
export const BUILDING_COVERAGE_RADIUS_TILES = 2

export class BuildingCoverage {
  readonly tileSize: number
  /** 索引に入っていたタイル数 */
  readonly tileCount: number
  /** 近傍合計を焼き込んだ格子（索引の範囲＋半径ぶん広げた範囲） */
  private around: Int32Array
  private gx0: number
  private gz0: number
  private gw: number
  private gh: number

  constructor(index: BuildingTileIndex) {
    this.tileSize = index.tileSize > 0 ? index.tileSize : 500
    this.tileCount = index.tiles.length
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
    for (const t of index.tiles) {
      if (t.x < minX) minX = t.x
      if (t.x > maxX) maxX = t.x
      if (t.z < minZ) minZ = t.z
      if (t.z > maxZ) maxZ = t.z
    }
    if (!Number.isFinite(minX)) {
      // 空の索引。どこも無建物地域として扱う
      this.gx0 = 0
      this.gz0 = 0
      this.gw = 0
      this.gh = 0
      this.around = new Int32Array(0)
      return
    }
    const r = BUILDING_COVERAGE_RADIUS_TILES
    this.gx0 = minX - r
    this.gz0 = minZ - r
    this.gw = maxX - minX + 1 + r * 2
    this.gh = maxZ - minZ + 1 + r * 2
    // 棟数の格子 → 積分画像 → 各セルの近傍合計を O(1) で引ける形にする
    // （地図のグレーアウトは表示範囲の全タイルを引くため）
    const counts = new Int32Array(this.gw * this.gh)
    for (const t of index.tiles) {
      counts[(t.z - this.gz0) * this.gw + (t.x - this.gx0)] += Math.max(0, t.count)
    }
    const integral = new Int32Array((this.gw + 1) * (this.gh + 1))
    for (let gz = 0; gz < this.gh; gz++) {
      let rowSum = 0
      for (let gx = 0; gx < this.gw; gx++) {
        rowSum += counts[gz * this.gw + gx]
        integral[(gz + 1) * (this.gw + 1) + gx + 1] =
          integral[gz * (this.gw + 1) + gx + 1] + rowSum
      }
    }
    this.around = new Int32Array(this.gw * this.gh)
    for (let gz = 0; gz < this.gh; gz++) {
      for (let gx = 0; gx < this.gw; gx++) {
        const x0 = Math.max(0, gx - r)
        const z0 = Math.max(0, gz - r)
        const x1 = Math.min(this.gw, gx + r + 1)
        const z1 = Math.min(this.gh, gz + r + 1)
        const w = this.gw + 1
        this.around[gz * this.gw + gx] =
          integral[z1 * w + x1] - integral[z0 * w + x1] -
          integral[z1 * w + x0] + integral[z0 * w + x0]
      }
    }
  }

  /** タイル座標（索引の x / z）での近傍合計棟数。範囲外は0 */
  countAroundTile(tx: number, tz: number): number {
    const gx = tx - this.gx0
    const gz = tz - this.gz0
    if (gx < 0 || gz < 0 || gx >= this.gw || gz >= this.gh) return 0
    return this.around[gz * this.gw + gx]
  }

  /** そのタイルが建物のある地域か */
  tileHasBuildings(tx: number, tz: number): boolean {
    return this.countAroundTile(tx, tz) >= BUILDING_COVERAGE_MIN_AROUND
  }

  /** その地点（ゲーム内座標）の近傍合計棟数 */
  countAround(x: number, z: number): number {
    return this.countAroundTile(
      Math.floor(x / this.tileSize),
      Math.floor(z / this.tileSize),
    )
  }

  /** その地点が立体の建物が入っている地域か */
  hasBuildings(x: number, z: number): boolean {
    return this.countAround(x, z) >= BUILDING_COVERAGE_MIN_AROUND
  }
}
