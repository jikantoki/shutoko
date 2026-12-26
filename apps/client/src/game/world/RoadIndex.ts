/**
 * 「この地点の道路の高さは？」を素早く調べるための索引。
 * プレイヤーの車を路面に乗せる・壁に当てる・今いる道路名と制限速度を出すのに使う。
 *
 * 高架の上と下の一般道のように道路が重なる場所では、今の車の高さに一番近い路面を選ぶ。
 *
 * 格子は型付き配列の CSR（升目ごとの開始位置＋「エッジ番号・区間番号」の並び）で持つ。
 * 以前は Map<number, number[]> で、23区全域では升目ごとの配列の管理領域だけで
 * 数十MBあった（junctions.ts の roadSegIndex と同じ形）。升目内の並びは従来と同じ
 * （エッジ番号順・区間番号順）なので、query の同点の選び方も変わらない。
 */
import { junctionsOf, type Edge, type JunctionData, type RoadNetwork } from '@shutoko/shared'
import { bankingFor } from './roadBanking.ts' // K2 バンク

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
  /** K2: 横断勾配（dy/dlat、右が上がプラス）。y はこの傾き込み */
  cant: number
}

export class RoadIndex {
  /** 格子の原点（升目番号）と大きさ */
  private gx0 = 0
  private gz0 = 0
  private gw = 0
  private gh = 0
  /** 升目ごとの開始位置（items の要素番号。長さ gw*gh+1） */
  private start = new Int32Array(1)
  /** 「全域エッジID, 区間番号」の並び（破棄で net.edges が詰め直されてもずれない） */
  private items = new Int32Array(0)
  /** 走行中に追加した詳細エッジの上書き索引（升目キー → [全域ID, 区間番号]） */
  private overlay = new Map<number, number[]>()
  private overlayIds = new Set<number>()
  private mergedCache = new Map<number, Int32Array>()
  /** 交差点の形（最初に必要になったときに取る。RoadBuilder が先に計算済みのことが多い） */
  private junctionData: JunctionData | null = null

  private net: RoadNetwork

  constructor(net: RoadNetwork) {
    this.net = net
    // 部分構築では中心半径内だけ索引する（当たり判定・交差点名は
    // プレイヤー近傍でしか引かず、遠方は走行中のタイル追加で overlay へ足す）。
    // 粗グラフ全域ぶんの区間登録（数百万参照）を起動時に払わない。
    // items には全域IDを入れる（詳細エッジ破棄で net.edges が詰め直されても
    // 添字ずれで別の道路を指さないため）
    const picked: { e: (typeof net.edges)[number]; ei: number }[] = []
    net.edges.forEach((e) => {
      if (
        !net.focus ||
        Math.hypot(e.cx - net.focus.x, e.cz - net.focus.z) - e.radius <= net.focus.radius
      ) {
        picked.push({ e, ei: e.id })
      }
    })
    const edges = picked.map((p) => p.e)
    if (!edges.length) return
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const e of edges) {
      const p = e.radius + e.width / 2 + 1
      if (e.cx - p < minX) minX = e.cx - p
      if (e.cx + p > maxX) maxX = e.cx + p
      if (e.cz - p < minZ) minZ = e.cz - p
      if (e.cz + p > maxZ) maxZ = e.cz + p
    }
    this.gx0 = Math.floor(minX / CELL)
    this.gz0 = Math.floor(minZ / CELL)
    this.gw = Math.floor(maxX / CELL) - this.gx0 + 1
    this.gh = Math.floor(maxZ / CELL) - this.gz0 + 1
    const each = (fn: (cell: number, ei: number, i: number) => void) => {
      picked.forEach(({ e, ei }) => {
        const pad = e.width / 2 + 1
        for (let i = 0; i < e.pointCount - 1; i++) {
          const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL) - this.gx0
          const x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL) - this.gx0
          const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL) - this.gz0
          const z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL) - this.gz0
          for (let cx = x0; cx <= x1; cx++) {
            for (let cz = z0; cz <= z1; cz++) fn(cx * this.gh + cz, ei, i)
          }
        }
      })
    }
    const start = new Int32Array(this.gw * this.gh + 1)
    each((c) => start[c + 1]++)
    for (let i = 0; i < this.gw * this.gh; i++) start[i + 1] += start[i]
    const items = new Int32Array(start[this.gw * this.gh] * 2)
    const fill = start.slice(0, this.gw * this.gh)
    each((c, ei, i) => {
      const k = fill[c]++ * 2
      items[k] = ei
      items[k + 1] = i
    })
    // start は「組」の番号で数えたので、items の要素番号に直す
    for (let i = 0; i < start.length; i++) start[i] *= 2
    this.start = start
    this.items = items
  }

  /** K2: エッジ距離 s の横断勾配（placeOn 用） */
  cantAt(e: Edge, s: number): number {
    return bankingFor(this.net).cantAt(e, s)
  }

  edge(id: number): Edge {
    return this.net.edgeById(id) as Edge
  }

  /** 走行中に常駐した詳細エッジを索引へ足す（連続走行化） */
  addEdges(edges: Edge[]): void {
    for (const e of edges) {
      if (this.overlayIds.has(e.id)) continue
      this.overlayIds.add(e.id)
      const pad = e.width / 2 + 1
      for (let i = 0; i < e.pointCount - 1; i++) {
        const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL)
        const x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL)
        const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL)
        const z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL)
        for (let cx = x0; cx <= x1; cx++) {
          for (let cz = z0; cz <= z1; cz++) {
            const k = (cx + 32768) * 65536 + (cz + 32768)
            const list = this.overlay.get(k)
            if (list) list.push(e.id, i)
            else this.overlay.set(k, [e.id, i])
            this.mergedCache.delete(k)
          }
        }
      }
    }
  }

  /** 遠ざかった詳細エッジを上書き索引から外す。土台分は ID 引きで外れる */
  evictEdges(ids: ReadonlySet<number>): void {
    if (!ids.size) return
    for (const id of ids) this.overlayIds.delete(id)
    for (const [k, list] of this.overlay) {
      let dirty = false
      for (let i = 0; i < list.length; i += 2) if (ids.has(list[i])) { dirty = true; break }
      if (!dirty) continue
      const kept: number[] = []
      for (let i = 0; i < list.length; i += 2) if (!ids.has(list[i])) kept.push(list[i], list[i + 1])
      if (kept.length) this.overlay.set(k, kept)
      else this.overlay.delete(k)
      this.mergedCache.delete(k)
    }
  }

  private cellKey(x: number, z: number): number {
    return (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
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

  /** (x, z) の升目にある区間（エッジ番号, 区間番号 の並び）。共有配列の切り出しなので書き換えないこと */
  segmentsAt(x: number, z: number): Int32Array | undefined {
    const r = this.cellRange(x, z)
    const over = this.overlay.get(this.cellKey(x, z))
    if (!over?.length) {
      if (!r || r[0] === r[1]) return undefined
      return this.items.subarray(r[0], r[1])
    }
    const k = this.cellKey(x, z)
    let merged = this.mergedCache.get(k)
    if (!merged) {
      const base = r ? this.items.subarray(r[0], r[1]) : new Int32Array(0)
      merged = new Int32Array(base.length + over.length)
      merged.set(base)
      merged.set(over, base.length)
      this.mergedCache.set(k, merged)
    }
    return merged
  }

  /** 点の升目にある区間の範囲（items の [開始, 終了)。範囲外は null） */
  private cellRange(x: number, z: number): [number, number] | null {
    const gx = Math.floor(x / CELL) - this.gx0
    const gz = Math.floor(z / CELL) - this.gz0
    if (gx < 0 || gz < 0 || gx >= this.gw || gz >= this.gh) return null
    const c = gx * this.gh + gz
    return [this.start[c], this.start[c + 1]]
  }

  /**
   * (x, z) にある路面のうち、高さ nearY に一番近いものを返す。
   * maxDy より高さが離れている路面は無視する（高架の下にいるときに上の道路を拾わないため）。
   * 高さがほぼ同じ路面が並走しているとき（首都高と並ぶ一般道の高架など）は、
   * 中心線からの横距離が小さい方を選ぶ（高さだけで選ぶと、並走する一般道を拾って
   * 高速から降りた判定になることがあった。池袋の川越街道の高架が5号池袋線と同高で並走）
   */
  query(x: number, z: number, nearY: number, maxDy = 3, margin = 0.3): RoadHit | null {
    const list = this.segmentsAt(x, z)
    if (!list) return null
    let best: RoadHit | null = null
    let bestScore = Infinity
    for (let k = 0; k < list.length; k += 2) {
      const e = this.net.edgeById(list[k])
      if (!e) continue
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
      // K2: バンクした路面の高さ（中心高さ + cant * 横位置）。描画と同じ関数
      const cant = bankingFor(this.net).cantAt(e, e.cum[i] + len * t)
      const y = e.ys[i] + (e.ys[i + 1] - e.ys[i]) * t + cant * lateral
      const dy = Math.abs(y - nearY)
      if (dy > maxDy) continue
      // 高さを主、横距離を従にした点数（小さいほどよい）
      const score = dy * 2 + along * 0.5
      if (score >= bestScore) continue
      bestScore = score
      best = { edge: e, y, s: e.cum[i] + len * t, lateral, dx, dz, cant }
    }
    return best
  }
}
