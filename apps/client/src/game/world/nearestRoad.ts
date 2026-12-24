/**
 * 点から一番近い一般道の場所を探す小さな索引（駐車場・施設の看板を
 * 道路の方へ向けるため）。Shops.ts の店先向き付けと同じ考え方で、
 * 道路の中心線を25mごとに格子へ入れて近傍だけ調べる。
 *
 * 施設・駐車場・バス停・POI の遅延読み込みがそれぞれ作り直していたため、
 * 道路網ごとに1つを共有する（new しても同じ実体が返る）。点はオブジェクトではなく
 * 型付き配列（x, z, dx, dz の並び。Float32 で1mm未満の誤差）＋ CSR の格子で持つので、23区全域でも
 * 200万個級の点オブジェクト（100MB級の一時ヒープ）にはならない。
 * 最後に使われてから60秒たったら共有を手放す（常駐させない。query の
 * 使用中は手放さない。手放した後も、どこかの仕組みが実体を保持していれば
 * 作り直さず同じ索引を再共有するので、二重の索引が同時に常駐しない）。
 */
import type { RoadNetwork } from '@shutoko/shared'

export interface NearestRoad {
  x: number
  z: number
  /** 道路の進行方向 */
  dx: number
  dz: number
  dist: number
}

const CELL = 60
/** 共有を手放すまでの無使用時間（ms）。遅延読み込みが続く間は作り直さない */
const IDLE_RELEASE_MS = 60_000

const shared = new WeakMap<RoadNetwork, NearestRoadIndex>()
/** 無使用で共有を手放した後も、保持中の実体があれば再共有するための弱参照 */
const sharedWeak = new WeakMap<RoadNetwork, WeakRef<NearestRoadIndex>>()
const releaseTimers = new WeakMap<RoadNetwork, ReturnType<typeof setTimeout>>()
const lastTouchAt = new WeakMap<RoadNetwork, number>()
/** 使用中の手放しタイマー張り直し間隔（query ごとに張り直さない） */
const TOUCH_INTERVAL_MS = 10_000

/** 共有中の索引を今すぐ手放す（次に new したときに作り直す） */
export function releaseNearestRoadIndex(net: RoadNetwork): void {
  shared.delete(net)
  sharedWeak.delete(net)
  lastTouchAt.delete(net)
  const t = releaseTimers.get(net)
  if (t) clearTimeout(t)
  releaseTimers.delete(net)
}

export class NearestRoadIndex {
  /** 格子の原点（升目番号）と大きさ */
  private gx0 = 0
  private gz0 = 0
  private gw = 0
  private gh = 0
  /** 升目ごとの開始位置（点の番号。長さ gw*gh+1） */
  private start = new Int32Array(1)
  /** 点の並び（x, z, dx, dz ずつ）。升目順に並べ直してある */
  private pts = new Float32Array(0)

  private net: RoadNetwork

  /** 索引に入っている点の数（計測・検証用） */
  get size(): number {
    return this.pts.length / 4
  }

  constructor(net: RoadNetwork) {
    this.net = net
    const hit = shared.get(net) ?? sharedWeak.get(net)?.deref()
    if (hit) {
      shared.set(net, hit)
      touch(net)
      return hit
    }
    // 点の生成順（エッジ順・区間順・区間内の順）は従来と同じ。query の同点の選び方を変えないため
    const eachPoint = (fn: (x: number, z: number, dx: number, dz: number) => void) => {
      for (const e of net.edges) {
        if (e.kind === 'motorway') continue
        for (let i = 0; i < e.pointCount - 1; i++) {
          const dx = e.xs[i + 1] - e.xs[i]
          const dz = e.zs[i + 1] - e.zs[i]
          const len = Math.hypot(dx, dz) || 1
          const steps = Math.max(1, Math.floor(len / 25))
          for (let s = 0; s <= steps; s++) {
            fn(e.xs[i] + (dx * s) / steps, e.zs[i] + (dz * s) / steps, dx / len, dz / len)
          }
        }
      }
    }
    // 格子の範囲はエッジの外接円から取る（点は必ずその中）。点の数は升目ごとの数え上げで分かる
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const e of net.edges) {
      if (e.kind === 'motorway') continue
      minX = Math.min(minX, e.cx - e.radius); maxX = Math.max(maxX, e.cx + e.radius)
      minZ = Math.min(minZ, e.cz - e.radius); maxZ = Math.max(maxZ, e.cz + e.radius)
    }
    if (!Number.isFinite(minX)) {
      shared.set(net, this)
      sharedWeak.set(net, new WeakRef(this))
      touch(net, true)
      return
    }
    this.gx0 = Math.floor(minX / CELL)
    this.gz0 = Math.floor(minZ / CELL)
    this.gw = Math.floor(maxX / CELL) - this.gx0 + 1
    this.gh = Math.floor(maxZ / CELL) - this.gz0 + 1
    const cellOf = (x: number, z: number) =>
      (Math.floor(x / CELL) - this.gx0) * this.gh + (Math.floor(z / CELL) - this.gz0)
    const start = new Int32Array(this.gw * this.gh + 1)
    eachPoint((x, z) => start[cellOf(x, z) + 1]++)
    for (let i = 0; i < this.gw * this.gh; i++) start[i + 1] += start[i]
    const count = start[this.gw * this.gh]
    const pts = new Float32Array(count * 4)
    const fill = start.slice(0, this.gw * this.gh)
    eachPoint((x, z, dx, dz) => {
      const k = fill[cellOf(x, z)]++ * 4
      pts[k] = x
      pts[k + 1] = z
      pts[k + 2] = dx
      pts[k + 3] = dz
    })
    this.start = start
    this.pts = pts
    shared.set(net, this)
    sharedWeak.set(net, new WeakRef(this))
    touch(net, true)
  }

  query(x: number, z: number): NearestRoad | null {
    // 使用中は共有を手放さない（配置が長引く間に別系統が作り直すのを防ぐ）
    touch(this.net)
    let best: NearestRoad | null = null
    const gx = Math.floor(x / CELL) - this.gx0
    const gz = Math.floor(z / CELL) - this.gz0
    // 3×3升目（180m四方）まで探す。見つからなければ null。
    // 升目の走査順と升目内の並びは従来と同じ（同点では先に見つけた方を残す）
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cx = gx + i, cz = gz + j
        if (cx < 0 || cz < 0 || cx >= this.gw || cz >= this.gh) continue
        const cell = cx * this.gh + cz
        for (let k = this.start[cell] * 4; k < this.start[cell + 1] * 4; k += 4) {
          const px = this.pts[k], pz = this.pts[k + 1]
          const dist = Math.hypot(px - x, pz - z)
          if (!best || dist < best.dist) {
            best = { x: px, z: pz, dx: this.pts[k + 2], dz: this.pts[k + 3], dist }
          }
        }
      }
    }
    return best
  }
}

/**
 * 共有の手放しタイマーを張り直す（Node のテスト等でプロセスを止めないよう
 * unref する）。無使用で手放すときは弱参照を残し、保持中の実体があれば
 * 次の new で再共有する（明示的な releaseNearestRoadIndex は弱参照も消す）。
 */
function touch(net: RoadNetwork, force = false): void {
  const now = Date.now()
  if (!force && now - (lastTouchAt.get(net) ?? 0) < TOUCH_INTERVAL_MS) return
  lastTouchAt.set(net, now)
  const old = releaseTimers.get(net)
  if (old) clearTimeout(old)
  const t = setTimeout(() => {
    shared.delete(net)
    releaseTimers.delete(net)
    lastTouchAt.delete(net)
  }, IDLE_RELEASE_MS)
  ;(t as { unref?: () => void }).unref?.()
  releaseTimers.set(net, t)
}
