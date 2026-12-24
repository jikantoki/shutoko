/**
 * 道路どうしが重なる場所（JCT・IC の分岐と合流、上下線が隣り合う高架）の「見た目と当たり判定の整理」。
 *
 * OSM の道路は中心線しかないので、幅を付けて描くと分岐・合流の根元で道路が重なる。
 * そのままだと、白線が二重になったり、壁（ガードレール）が相手の道路の上に立ったりする。
 * ここでは壁のある道路（首都高・トンネル）について、頂点ごとに次を決める。
 *
 *   路面の範囲 clipL〜clipR … 優先度の高い道路（本線）に覆われている部分は描かない
 *   壁の位置 wallL / wallR   … 相手の路面の中に入ってしまう壁は作らない（NaN）。
 *                              逆向きの道路と重なるときは、2本の間に壁を立てる
 *   ゼブラ zebra0〜zebra1     … 本線の外側の線と、ランプの線の間（導流帯）
 *   点線 dash                 … ランプが本線のすぐ隣を走る区間（ゼブラの先〜車線がなくなるまで）では、
 *                              本線の外側の実線を、車線の境目の太い点線に描き直す
 *
 * 横の位置はすべて「その頂点の右方向 r（角では前後の区間の平均）に沿った距離（m）」。右がプラス。
 * 見た目（RoadBuilder）と、プレイヤーの車の壁への当たり判定（PlayerCar）の両方がこの結果を使うので、
 * 「壁が見えているのに通り抜けられる」「何もないのにぶつかる」がなくなる。
 */
import type { Edge, RoadNetwork } from '@shutoko/shared'
import { Underpass } from './Underpass.ts'
import { cleanGoreZebra, goreZebraValid } from './roadMarkings/goreMedian.ts'

const CELL = 40
/** 壁は路面の端から少し外 */
export const WALL_GAP = 0.15

export interface EdgeLayout {
  /** 各頂点の右方向 */
  rx: Float32Array
  rz: Float32Array
  /** 角で幅が細くならないための倍率（1/cos） */
  scale: Float32Array
  /** 各頂点の道路の半幅（路面の模様の幅。車線数の増減で端が動いても、模様は伸び縮みさせない） */
  halfWidth: Float32Array
  /** 路面の左端・右端（中心から、角の倍率をかける前）。車線が増減する側だけ端が動く */
  extL: Float32Array
  extR: Float32Array
  /** 車線が増減する区間で、動いていく外側の線の位置（NaN = なし） */
  taperLine: Float32Array
  /** 路面を描く範囲（左端・右端） */
  clipL: Float32Array
  clipR: Float32Array
  /** 壁の位置（NaN = 壁なし） */
  wallL: Float32Array
  wallR: Float32Array
  /** ゼブラ（導流帯）の範囲（NaN = なし） */
  zebra0: Float32Array
  zebra1: Float32Array
  /** 本線の外側の線を点線にする位置（NaN = なし） */
  dash: Float32Array
  /**
   * 壁で仕切られていない中央分離帯（逆向きの首都高が、路面の端どうし 3.5m 以内で
   * 同じ高さに並ぶ側）。値は分離帯の中心の横位置（NaN = その側は分離帯ではない）。
   * RoadBuilder はこの側の壁を低いコンクリートの縁石＋白いガードレールにし、
   * 分離帯の中央に街灯を立て、反対側（外側）の壁をパネル壁＋金網フェンスにする。
   * 当たり判定の壁の位置（wallL/wallR）は変えない
   */
  medianL: Float32Array
  medianR: Float32Array
  /** 分離帯の相手（逆向きの道路）の ID（NaN = なし）。ガードレール・街灯を2重に置かないため */
  medianPeerL: Float32Array
  medianPeerR: Float32Array
  /**
   * 対向車線への中央バリアの横位置（NaN = なし）。
   * 上下線が平面上で重なる区間（2層構造・重層トンネルで中心線が数mしか離れていない所や、
   * OSM の中心線が近い所）では、中央の壁が両方向の車線の中に立つため wallL/wallR は
   * 消してある。そのままだと壁が両側とも無く、対向車線へそのまま突っ込めてしまう。
   * バリアは上下線の境目（路面が切り替わる線）に置き、車の中心が越えられない境界として
   * PlayerCar が判定する（車体の角は越えてよい。壁の当たり判定で止めると、壁が車線の
   * 中にある分だけ使える車線が狭くなり、千代田トンネルのように通れなくなるため）。
   * 壁が消えている所では、RoadBuilder がこの位置に中央分離帯のガードレールを描く
   */
  barrierL: Float32Array
  barrierR: Float32Array
  /** バリアの相手（逆向きの道路）の ID（NaN = なし）。ガードレールを2重に置かないため */
  barrierPeerL: Float32Array
  barrierPeerR: Float32Array
}

/** 壁で仕切られていない中央分離帯とみなす、上下線の路面の端どうしの最大のすき間（m） */
export const OPEN_MEDIAN_GAP = 3.5

/**
 * 対向車線への中央バリアを置く、上下線の路面の端どうしの最大のすき間（m）。
 * すき間がこれより広い所は、壁が消えていても高架の外として移動側で止まるか、
 * 分離帯の帯を走って渡る余地が小さい。重なっている所（すき間が負）も含む
 */
export const BARRIER_MAX_GAP = 6

/** 壁がある道路か（首都高・トンネル・一般道の橋。橋の欄干も壁として描き、当たり判定を付ける） */
export const hasWalls = (e: Edge): boolean => e.kind === 'motorway' || e.tunnel || e.bridge

/** 車線の外側の線の位置（中心から） */
export function laneHalf(e: Edge): number {
  const perDir = e.oneway ? e.lanes : Math.max(1, Math.round(e.lanes / 2))
  return ((e.oneway ? e.lanes : perDir * 2) * (e.kind === 'motorway' ? 3.5 : 3.25)) / 2
}

/** 重なったとき上に描く順（本線 > ランプ、車線が多いほど上） */
const priority = (e: Edge) => (e.link ? 0 : 100) + e.lanes * 10 - e.id * 1e-6

/** 各頂点の右方向（RoadBuilder の路面の作り方と同じ） */
export function edgeNormals(e: Edge): { rx: Float32Array; rz: Float32Array; scale: Float32Array } {
  const n = e.pointCount
  const rx = new Float32Array(n)
  const rz = new Float32Array(n)
  const scale = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1)
    const b = Math.min(n - 1, i + 1)
    let d0x = e.xs[i] - e.xs[a], d0z = e.zs[i] - e.zs[a]
    let d1x = e.xs[b] - e.xs[i], d1z = e.zs[b] - e.zs[i]
    const l0 = Math.hypot(d0x, d0z) || 1
    const l1 = Math.hypot(d1x, d1z) || 1
    d0x /= l0; d0z /= l0; d1x /= l1; d1z /= l1
    if (i === 0) { d0x = d1x; d0z = d1z }
    if (i === n - 1) { d1x = d0x; d1z = d0z }
    let tx = d0x + d1x, tz = d0z + d1z
    const tl = Math.hypot(tx, tz) || 1
    tx /= tl; tz /= tl
    rx[i] = -tz
    rz[i] = tx
    const cos = Math.max(0.5, tx * d1x + tz * d1z)
    scale[i] = 1 / cos
  }
  return { rx, rz, scale }
}

interface Near {
  f: Edge
  /** 最も近い区間 */
  seg: number
  /** 区間上の位置（0〜1） */
  u: number
  /** 点の、相手の中心線からの横の距離（相手の右がプラス） */
  lat: number
  /** 相手の右方向 */
  fx: number
  fz: number
  /** 相手の路面の高さ */
  y: number
}

/**
 * 道路の路面が占める範囲の判定。
 * 他の道路の路面に刺さる橋脚・電柱・架線を描かないために使う。
 */
export class RoadOccupancy {
  private cells = new Map<number, (Edge | number)[]>()
  private indexed = new Set<number>()

  /** 点 (x, z) の升目に登録された区間（[net.edges の添字, 区間番号] の組の並び）。RoadLayout と索引を共有する */
  segmentList(x: number, z: number): (Edge | number)[] | undefined {
    return this.cells.get((Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768))
  }

  constructor(private net: RoadNetwork) {
    for (const e of net.edges) this.addEdge(e)
  }

  addEdges(edges: Edge[]): void { for (const e of edges) this.addEdge(e) }

  private addEdge(e: Edge): void {
    if (this.indexed.has(e.id)) return
    this.indexed.add(e.id)
    {
      const pad = e.width / 2 + 1
      for (let i = 0; i < e.pointCount - 1; i++) {
        const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - pad) / CELL)
        const x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + pad) / CELL)
        const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - pad) / CELL)
        const z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + pad) / CELL)
        for (let cx = x0; cx <= x1; cx++) {
          for (let cz = z0; cz <= z1; cz++) {
            const k = (cx + 32768) * 65536 + (cz + 32768)
            let list = this.cells.get(k)
            if (!list) this.cells.set(k, (list = []))
            list.push(e, i)
          }
        }
      }
    }
  }

  evictEdges(ids: ReadonlySet<number>): void {
    if (!ids.size) return
    for (const id of ids) this.indexed.delete(id)
    for (const [k, list] of this.cells) {
      let dirty=false
      for(let i=0;i<list.length;i+=2) if(ids.has((list[i] as Edge).id)){dirty=true;break}
      if(!dirty) continue
      const kept:(Edge|number)[]=[]
      for(let i=0;i<list.length;i+=2) if(!ids.has((list[i] as Edge).id)) kept.push(list[i],list[i+1])
      if(kept.length) this.cells.set(k,kept); else this.cells.delete(k)
    }
  }

  /** 点 (x, z) が車道（幅の半分＋pad）に入っている道路ごとに、その位置 s と路面の高さを渡す */
  each(x: number, z: number, pad: number, cb: (f: Edge, s: number, y: number) => void): void {
    const list = this.cells.get((Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768))
    if (!list) return
    for (let k = 0; k < list.length; k += 2) {
      const f = list[k] as Edge
      const i = list[k + 1] as number
      const ax = f.xs[i], az = f.zs[i]
      const sx = f.xs[i + 1] - ax, sz = f.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const u = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
      const dx = x - ax - sx * u, dz = z - az - sz * u
      const lim = f.width / 2 + pad
      if (dx * dx + dz * dz > lim * lim) continue
      cb(f, f.cum[i] + (f.cum[i + 1] - f.cum[i]) * u, f.ys[i] + (f.ys[i + 1] - f.ys[i]) * u)
    }
  }

  /**
   * 点 (x, z) が、高さ y0〜y1 の範囲で他の道路の路面と重なるか。
   * excludeId の道路（自分の道路）は除く。
   */
  inside(x: number, z: number, y0: number, y1: number, excludeId = -1): boolean {
    const list = this.cells.get((Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768))
    if (!list) return false
    for (let k = 0; k < list.length; k += 2) {
      const f = list[k] as Edge
      if (f.id === excludeId) continue
      const i = list[k + 1] as number
      const ax = f.xs[i], az = f.zs[i]
      const sx = f.xs[i + 1] - ax, sz = f.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const u = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
      const px = ax + sx * u, pz = az + sz * u
      if (Math.hypot(x - px, z - pz) > f.width / 2 - 0.2) continue
      const fy = f.ys[i] + (f.ys[i + 1] - f.ys[i]) * u
      if (fy >= y0 && fy <= y1) return true
    }
    return false
  }

  /**
   * 点 (x, z) の真上を通る他の道路のうち、一番低い路面の高さ（なければ Infinity）。
   * トンネルの箱（壁・天井）が上の道路に食い込まないよう、天井の高さの上限を決めるのに使う。
   *
   * 対象は、トンネルの路面 yBase から見て「箱の上端 5.5m より下に路面がある」道路だけ。
   * - 地上・高架の道路は、路面が yBase の少し下（-1m）までなら対象にする。並んで走る
   *   地上車線と同じ高さの浅いトンネルでは、天井が地上車線の上に 5.5m の箱として
   *   出てしまうため（新橋付近の昭和通りなど）。それより下を横切る道路は
   *   トンネルが跨ぐ形（天井が橋の床版になる）なので対象にしない
   * - 相手もトンネルの場合は、相手が上にある（積層）ときだけ対象にする。同レベルの
   *   対向ボアどうしは天井が同じ高さで並ぶだけなので対象にしない
   *   （三宅坂JCTの千代田トンネルのような積層区間では、下の天井が上の車線に
   *   食い込むため対象になる）
   * - 自分の道路と、前後につながるだけの道路（トンネルの出入口の先の地上区間）は除く
   * 点が相手の路面の帯（幅の半分＋0.4m の余裕）の中にあるかで見る。
   */
  lowestOverhead(x: number, z: number, yBase: number, self: Edge | null): number {
    const list = this.cells.get((Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768))
    if (!list) return Infinity
    let best = Infinity
    for (let k = 0; k < list.length; k += 2) {
      const f = list[k] as Edge
      if (f === self) continue
      if (self && (f.from === self.to || f.to === self.from)) continue
      const i = list[k + 1] as number
      const y0 = f.ys[i], y1 = f.ys[i + 1]
      // 区間の高さの範囲が対象範囲（yBase-1 〜 yBase+5.62）と重ならなければ飛ばす
      if (Math.max(y0, y1) <= yBase - 1 || Math.min(y0, y1) > yBase + 5.62) continue
      const ax = f.xs[i], az = f.zs[i]
      const sx = f.xs[i + 1] - ax, sz = f.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const u = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
      const px = ax + sx * u, pz = az + sz * u
      const lim = f.width / 2 + 0.4
      const ddx = x - px, ddz = z - pz
      if (ddx * ddx + ddz * ddz > lim * lim) continue
      const fy = y0 + (y1 - y0) * u
      const dh = fy - yBase
      if (dh > 5.62) continue
      if (f.tunnel ? dh <= 0.35 : dh <= -1) continue
      if (fy < best) best = fy
      if (best <= yBase - 0.9) break // これ以上低くても上限の扱いは変わらない
    }
    return best
  }

  /**
   * 長方形の footprint（中心 (x, z)、前方向 (fx, fz) に半分 ha、右方向 (rx, rz) に半分 hc）が、
   * 高さ y0〜y1 の範囲で他の道路の路面（幅の帯）と重なるか。excludeId の道路（自分の道路）は除く。
   * 橋脚のように面積のあるものが下の道路にぶつかるかの判定に使う（中心や四隅の点だけでは、
   * 帯が footprint の辺の途中を通る場合を取りこぼす）。
   * 路面の高さは区間の両端の範囲で見る（傾いた区間では少し多めに重なるとみなす）。
   */
  overlaps(
    x: number, z: number,
    fx: number, fz: number, ha: number,
    rx: number, rz: number, hc: number,
    y0: number, y1: number, excludeId = -1,
  ): boolean {
    const R = Math.hypot(ha, hc)
    const seen = new Set<number>()
    for (let cx = Math.floor((x - R) / CELL); cx <= Math.floor((x + R) / CELL); cx++) {
      for (let cz = Math.floor((z - R) / CELL); cz <= Math.floor((z + R) / CELL); cz++) {
        const list = this.cells.get((cx + 32768) * 65536 + (cz + 32768))
        if (!list) continue
        for (let k = 0; k < list.length; k += 2) {
          const key = (list[k] as Edge).id * 100000 + (list[k + 1] as number)
          if (seen.has(key)) continue
          seen.add(key)
          const f = list[k] as Edge
          if (f.id === excludeId) continue
          const i = list[k + 1] as number
          // 区間の両端を footprint の座標系（前 = u、右 = v）へ
          const ax = f.xs[i] - x, az = f.zs[i] - z
          const bx = f.xs[i + 1] - x, bz = f.zs[i + 1] - z
          const au = ax * fx + az * fz, av = ax * rx + az * rz
          const bu = bx * fx + bz * fz, bv = bx * rx + bz * rz
          // 区間と長方形の距離（中に入っていれば 0）
          let dist: number
          if ((Math.abs(au) <= ha && Math.abs(av) <= hc) || (Math.abs(bu) <= ha && Math.abs(bv) <= hc)) {
            dist = 0
          } else {
            dist = Math.min(
              segSegDist(au, av, bu, bv, -ha, -hc, ha, -hc),
              segSegDist(au, av, bu, bv, ha, -hc, ha, hc),
              segSegDist(au, av, bu, bv, ha, hc, -ha, hc),
              segSegDist(au, av, bu, bv, -ha, hc, -ha, -hc),
            )
          }
          if (dist > f.width / 2) continue
          const fy0 = Math.min(f.ys[i], f.ys[i + 1])
          const fy1 = Math.max(f.ys[i], f.ys[i + 1])
          if (fy1 >= y0 && fy0 <= y1) return true
        }
      }
    }
    return false
  }
}

/** 点と区間の距離 */
function ptSegDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const sx = bx - ax, sz = bz - az
  const l2 = sx * sx + sz * sz
  const u = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * sx + (pz - az) * sz) / l2)) : 0
  return Math.hypot(px - (ax + sx * u), pz - (az + sz * u))
}

/** 区間どうしの距離（交われば 0） */
function segSegDist(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): number {
  const o = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number) =>
    Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px))
  if (o(ax, az, bx, bz, cx, cz) * o(ax, az, bx, bz, dx, dz) < 0 &&
      o(cx, cz, dx, dz, ax, az) * o(cx, cz, dx, dz, bx, bz) < 0) return 0
  return Math.min(
    ptSegDist(ax, az, cx, cz, dx, dz),
    ptSegDist(bx, bz, cx, cz, dx, dz),
    ptSegDist(cx, cz, ax, az, bx, bz),
    ptSegDist(dx, dz, ax, az, bx, bz),
  )
}

export class RoadLayout {
  /** 他の道路の路面との重なり判定 */
  readonly occupancy: RoadOccupancy
  /** 並んだ道路とのすき間・トンネルの開口の判定 */
  readonly underpass: Underpass
  /** アンダーパスの出入口の坂（一般道。両側に擁壁を立てる） */
  private approaches = new Set<number>()
  /** 出入口の坂かどうかを判定済みのエッジ（判定は地形サンプルを伴うため覚える） */
  private approachChecked = new Set<number>()
  /** 計算済みの整理結果（null = 壁も出入口もないので整理不要） */
  private layouts = new Map<number, EdgeLayout | null>()

  constructor(private net: RoadNetwork, groundY: (x: number, z: number) => number = () => 0) {
    // 索引（occupancy）だけ先に作り、エッジごとの整理（compute）は
    // タイル生成・当たり判定で実際に引かれたときに計算して覚える。
    // 常駐の大半は遠方の粗グラフ（幹線）で、詳細タイルが先読みされる前に画面へ
    // 出ることがほぼないため、起動時に全エッジ分を計算すると
    // 普通のパソコンでも数秒かかる（2026-12-24 起動軽量化）。
    // 区間索引は occupancy と共有する（以前は同じ登録を2回していた）
    this.occupancy = new RoadOccupancy(net)
    this.underpass = new Underpass(net, this.occupancy, groundY)
  }

  /** 走行中に常駐した詳細エッジを占有索引へ足し、近くの整理キャッシュを捨てる */
  addEdges(edges: Edge[]): void {
    if (!edges.length) return
    this.occupancy.addEdges(edges)
    this.underpass.addEdges(edges)
    // 新しい詳細道路が壁・中央分離帯・出入口判定を変えうる近傍だけ再計算させる
    for (const id of [...this.layouts.keys()]) {
      const e = this.net.edgeById(id)
      if (!e || edges.some((a) => Math.hypot(e.cx - a.cx, e.cz - a.cz) <= e.radius + a.radius + 80)) {
        this.layouts.delete(id)
        this.approaches.delete(id)
        this.approachChecked.delete(id)
      }
    }
  }

  evictEdges(ids: ReadonlySet<number>): void {
    if (!ids.size) return
    this.occupancy.evictEdges(ids)
    this.underpass.evictEdges(ids)
    for (const id of ids) {
      this.layouts.delete(id)
      this.approaches.delete(id)
      this.approachChecked.delete(id)
    }
  }

  /** アンダーパスの出入口の坂か（初回参照時に判定して覚える） */
  isApproach(e: Edge): boolean {
    if (this.approaches.has(e.id)) return true
    if (this.approachChecked.has(e.id)) return false
    this.approachChecked.add(e.id)
    // 壁のある道路は出入口として扱わない（従来どおり。壁の整理で足りる）
    if (hasWalls(e)) return false
    if (!this.underpass.isApproach(e)) return false
    this.approaches.add(e.id)
    return true
  }

  /** 出入口の坂の壁（擁壁）は、脇の地表が路面より高い所だけ残す（となりの頂点まで。壁は地表の高さへ下がっていく） */
  private keepRetaining(e: Edge, lay: EdgeLayout): void {
    for (const [wall, side] of [[lay.wallL, -1], [lay.wallR, 1]] as const) {
      const low = Array.from(wall, (t, i) => {
        if (Number.isNaN(t)) return false
        const lat = t + side * 0.6
        return this.underpass.surfaceY(e.xs[i] + lay.rx[i] * lat, e.zs[i] + lay.rz[i] * lat, e.ys[i], e) - e.ys[i] > 0.35
      })
      for (let i = 0; i < wall.length; i++) if (!low[i] && !low[i - 1] && !low[i + 1]) wall[i] = NaN
    }
  }

  /** 壁のある道路の整理結果（壁のない道路は undefined。初回参照時に計算して覚える） */
  get(e: Edge): EdgeLayout | undefined {
    const hit = this.layouts.get(e.id)
    if (hit !== undefined) return hit ?? undefined
    let lay: EdgeLayout | null = null
    if (hasWalls(e)) lay = this.compute(e)
    else if (this.isApproach(e)) {
      lay = this.compute(e)
      this.keepRetaining(e, lay)
    }
    this.layouts.set(e.id, lay)
    return lay ?? undefined
  }

  /** (x, z) の近くにある道路ごとの、一番近い区間 */
  private nearby(x: number, z: number, y: number, self: Edge): Near[] {
    const best = new Map<number, Near & { dist: number }>()
    const list = this.occupancy.segmentList(x, z)
    if (!list) return []
    for (let k = 0; k < list.length; k += 2) {
      const f = list[k] as Edge
      if (f === self) continue
      const i = list[k + 1] as number
      const ax = f.xs[i], az = f.zs[i]
      const sx = f.xs[i + 1] - ax, sz = f.zs[i + 1] - az
      const l2 = sx * sx + sz * sz
      if (l2 < 1e-6) continue
      const u = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
      const px = ax + sx * u, pz = az + sz * u
      const dist = Math.hypot(x - px, z - pz)
      if (dist > f.width / 2 + 25) continue
      const fy = f.ys[i] + (f.ys[i + 1] - f.ys[i]) * u
      if (Math.abs(fy - y) > 1.6) continue
      const prev = best.get(f.id)
      if (prev && prev.dist <= dist) continue
      const l = Math.sqrt(l2)
      const fx = -sz / l, fz = sx / l
      best.set(f.id, { f, seg: i, u, lat: (x - px) * fx + (z - pz) * fz, fx, fz, y: fy, dist })
    }
    return [...best.values()]
  }

  /** 区間の端（道路の始まり・終わり）より外の点は「相手の路面の中」とみなさない */
  private within(n: Near): boolean {
    const f = n.f
    if (n.seg === 0 && n.u <= 0) return false
    if (n.seg === f.pointCount - 2 && n.u >= 1) return false
    return true
  }

  /** つながっているだけの前後の道路（重なりの相手にしない） */
  private sequential(e: Edge, f: Edge): boolean {
    if (!hasWalls(f) || f.kind !== e.kind) return false
    return f.from === e.to || f.to === e.from
  }

  /**
   * 車線数が変わる所の路面の端。片側の端は前後の道路とそろえてあり（RoadNetwork.alignJunctions）、
   * 反対側（増減する側）の端だけを 80m かけて動かす。動く端に沿って外側の線も斜めに引く。
   */
  private extents(e: Edge, sc: Float32Array): { l: Float32Array; r: Float32Array; line: Float32Array } {
    const n = e.pointCount
    const hw = e.width / 2
    const lh = laneHalf(e)
    const l = new Float32Array(n).fill(-hw)
    const r = new Float32Array(n).fill(hw)
    const line = new Float32Array(n).fill(NaN)
    const smooth = (t: number) => {
      const x = Math.min(1, Math.max(0, t))
      return x * x * (3 - 2 * x)
    }
    const T = Math.min(80, e.length * 0.8)
    for (let i = 0; i < n; i++) {
      let cutL = 0, cutR = 0
      // 始点側で車線が増えてくる（始点では amount だけ狭い）
      if (e.taperStart) {
        const c = e.taperStart.amount * smooth(1 - e.cum[i] / T)
        if (e.taperStart.side < 0) cutL += c
        else cutR += c
      }
      // 終点側で車線が減っていく
      if (e.taperEnd) {
        const c = e.taperEnd.amount * smooth(1 - (e.length - e.cum[i]) / T)
        if (e.taperEnd.side < 0) cutL += c
        else cutR += c
      }
      l[i] = -hw + cutL
      r[i] = hw - cutR
      if (cutL > 0.02) line[i] = (-lh + cutL) * sc[i]
      else if (cutR > 0.02) line[i] = (lh - cutR) * sc[i]
    }
    return { l, r, line }
  }

  private compute(e: Edge): EdgeLayout {
    const n = e.pointCount
    const { rx, rz, scale } = edgeNormals(e)
    const ext = this.extents(e, scale)
    const L: EdgeLayout = {
      rx, rz, scale,
      halfWidth: new Float32Array(n).fill(e.width / 2),
      extL: ext.l,
      extR: ext.r,
      taperLine: ext.line,
      clipL: new Float32Array(n),
      clipR: new Float32Array(n),
      wallL: new Float32Array(n),
      wallR: new Float32Array(n),
      zebra0: new Float32Array(n).fill(NaN),
      zebra1: new Float32Array(n).fill(NaN),
      dash: new Float32Array(n).fill(NaN),
      medianL: new Float32Array(n).fill(NaN),
      medianR: new Float32Array(n).fill(NaN),
      medianPeerL: new Float32Array(n).fill(NaN),
      medianPeerR: new Float32Array(n).fill(NaN),
      barrierL: new Float32Array(n).fill(NaN),
      barrierR: new Float32Array(n).fill(NaN),
      barrierPeerL: new Float32Array(n).fill(NaN),
      barrierPeerR: new Float32Array(n).fill(NaN),
    }
    const lw = laneHalf(e)
    const prio = priority(e)
    for (let i = 0; i < n; i++) {
      const sc = scale[i]
      const w = L.halfWidth[i] * sc
      let cl = L.extL[i] * sc, cr = L.extR[i] * sc
      let wl = cl - WALL_GAP, wr = cr + WALL_GAP
      let suppressL = false, suppressR = false
      /** 本線の外側の線の位置（ランプから見た位置） */
      let lineL = NaN, lineR = NaN
      const x = e.xs[i], z = e.zs[i], y = e.ys[i]
      const r0x = rx[i], r0z = rz[i]

      // ---- 中心の点から見た相手（路面の重なり・逆向きの道路） ----
      for (const nb of this.nearby(x, z, y, e)) {
        const f = nb.f
        if (this.sequential(e, f)) continue
        if (f.kind !== 'motorway' || !f.oneway || !e.oneway) continue
        const c = r0x * nb.fx + r0z * nb.fz // 向きの近さ（1 = 同じ向き、-1 = 逆向き）
        const hwf = f.width / 2
        if (c > 0.6) {
          // 同じ向き（分岐・合流）: 相手の路面が覆う範囲
          const t0 = (-hwf - nb.lat) / c
          const t1 = (hwf - nb.lat) / c
          if (priority(f) <= prio || !this.within(nb)) continue
          // 相手の中心の横位置（自分の座標系）と、車線減少テーパーで動く自分の外側線。
          // ゼブラは相手の中心が相手の線の向こうにある所だけ（分岐前・合流後の
          // 中心線が重なる区間では2本の線の間が相手の走行車線になるため描かない。
          // goreMedian.ts の goreZebraValid）
          const peerCenter = -nb.lat / c
          const cutL = L.extL[i] + e.width / 2
          const cutR = e.width / 2 - L.extR[i]
          if (t0 <= cl + 0.01 && t1 > cl) {
            cl = Math.max(cl, t1)
            // 導流帯: 本線の右の線 〜 自分の左の線
            const lf = laneHalf(f)
            const tLine = (Math.sign(-nb.lat || 1) * -lf - nb.lat) / c
            const own = -(lw - cutL) * sc
            lineL = tLine
            if (goreZebraValid(peerCenter, own, tLine) && cl > -w + 0.01) {
              L.zebra0[i] = tLine
              L.zebra1[i] = own
            }
          } else if (t1 >= cr - 0.01 && t0 < cr) {
            cr = Math.min(cr, t0)
            const lf = laneHalf(f)
            const tLine = (Math.sign(-nb.lat || 1) * -lf - nb.lat) / c
            const own = (lw - cutR) * sc
            lineR = tLine
            if (goreZebraValid(peerCenter, own, tLine) && cr < w - 0.01) {
              L.zebra0[i] = own
              L.zebra1[i] = tLine
            }
          }
        } else if (c < -0.6) {
          // 逆向き（上下線が隣り合う）: 重なっていたら、間で分けて壁を立てる
          const tf = -nb.lat / c
          const hf = hwf * sc
          // 壁で仕切られていない中央分離帯（路面の端どうしが近く、同じ高さで並ぶ。トンネルは除く）
          const gap = Math.abs(tf) - w - hf
          if (gap < OPEN_MEDIAN_GAP && !e.tunnel && !f.tunnel && Math.abs(nb.y - y) < 0.8 && this.within(nb)) {
            const sgn = tf > 0 ? 1 : -1
            const mid = (sgn * w + (tf - sgn * hf)) / 2
            const arr = sgn > 0 ? L.medianR : L.medianL
            if (Number.isNaN(arr[i]) || Math.abs(mid) < Math.abs(arr[i])) {
              arr[i] = mid
              ;(sgn > 0 ? L.medianPeerR : L.medianPeerL)[i] = f.id
            }
          }
          // 対向車線への中央バリア。上下線の境目（路面の端どうしの真ん中。重なっている所では
          // 路面を切り分ける線）に置く。トンネル（重層トンネル）も含む。高さが離れている所は
          // nearby の時点で除かれている（上下に分かれている所に境界は要らない）
          if (gap < BARRIER_MAX_GAP && this.within(nb)) {
            const sgn = tf > 0 ? 1 : -1
            const mid = (sgn * w + (tf - sgn * hf)) / 2
            const arr = sgn > 0 ? L.barrierR : L.barrierL
            if (Number.isNaN(arr[i]) || Math.abs(mid) < Math.abs(arr[i])) {
              arr[i] = mid
              ;(sgn > 0 ? L.barrierPeerR : L.barrierPeerL)[i] = f.id
            }
          }
          if (Math.abs(tf) >= w + hf) continue
          const b = (tf * w) / (w + hf)
          if (tf > 0) {
            cr = Math.min(cr, b)
            wr = Math.min(wr, b - 0.08)
          } else {
            cl = Math.max(cl, b)
            wl = Math.max(wl, b + 0.08)
          }
        }
      }

      // ---- 壁の位置が、相手の路面の中に入っていないか ----
      for (const side of [-1, 1]) {
        const t = side < 0 ? wl : wr
        const px = x + r0x * t, pz = z + r0z * t
        for (const nb of this.nearby(px, pz, y, e)) {
          const f = nb.f
          if (this.sequential(e, f)) continue
          // アンダーパスの脇の、0.5m 以上高い所を通る側道は、間に擁壁が要る
          if (e.kind !== 'motorway' && !e.bridge && !f.tunnel && nb.y - y > 0.5) continue
          const c = r0x * nb.fx + r0z * nb.fz
          const opposite = c < -0.6 && f.oneway && f.kind === 'motorway' && e.oneway
          if (!this.within(nb)) continue
          // 逆向き（上下線）の壁は上で中央分離帯として置くが、相手の車線の中に
          // 入ってしまう所では作らない。千代田トンネル（三宅坂JCT付近）のように
          // 上下線が積み重なって平面では中心線が数mしか離れていない区間では、
          // 高さ推定の差が小さいと中央の壁が両方向の車線の中に立ち、壁が
          // 出たり消えたりする境目で車線を斜めに横切って通れなくなっていた
          const limit = opposite ? laneHalf(f) : f.width / 2 - 0.3
          if (Math.abs(nb.lat) < limit) {
            if (side < 0) suppressL = true
            else suppressR = true
          }
        }
      }
      if (cl > cr) cl = cr = (cl + cr) / 2
      // ゼブラがなく、ランプの車線が本線の外に見えている区間 → 本線の外側の線を点線に
      if (Number.isNaN(L.zebra0[i]) && cr - cl > 0.3) {
        const t = !Number.isNaN(lineL) ? lineL : lineR
        if (!Number.isNaN(t) && t > -w - 0.5 && t < w + 0.5) L.dash[i] = t
      }
      L.clipL[i] = cl
      L.clipR[i] = cr
      L.wallL[i] = suppressL ? NaN : wl
      L.wallR[i] = suppressR ? NaN : wr
    }
    // 1点だけ残った壁（ギザギザ）は消す
    for (const arr of [L.wallL, L.wallR]) {
      for (let i = 0; i < n; i++) {
        if (Number.isNaN(arr[i])) continue
        const a = i > 0 ? arr[i - 1] : NaN
        const b = i < n - 1 ? arr[i + 1] : NaN
        if (Number.isNaN(a) && Number.isNaN(b) && n > 2) arr[i] = NaN
      }
    }
    // 1点だけ内側へ飛び出した壁（上下線の重なりが1頂点だけ判定に入った所など）は消す。
    // 残すと前後の頂点との区間が車線を斜めに横切る壁になる
    for (const arr of [L.wallL, L.wallR]) {
      for (let i = 0; i < n; i++) {
        if (Number.isNaN(arr[i])) continue
        const a = i > 0 ? arr[i - 1] : NaN
        const b = i < n - 1 ? arr[i + 1] : NaN
        const spike =
          (!Number.isNaN(a) && !Number.isNaN(b) &&
            Math.abs(arr[i] - a) > 1.5 && Math.abs(arr[i] - b) > 1.5 && Math.abs(a - b) < 1) ||
          (Number.isNaN(a) && !Number.isNaN(b) && Math.abs(arr[i] - b) > 2.5 && Math.abs(arr[i]) < Math.abs(b)) ||
          (Number.isNaN(b) && !Number.isNaN(a) && Math.abs(arr[i] - a) > 2.5 && Math.abs(arr[i]) < Math.abs(a))
        if (spike) arr[i] = NaN
      }
    }
    // 壁の区間が、他の道路の車線を横切っている所は消す。
    // 頂点だけの判定では、両端が相手の路面の外にあって区間の途中だけが車線を横切る壁を取りこぼす
    // （例: 都心環状線外回り汐留付近で、掘割に架かる新尾張橋の欄干が本線と同じ高さで
    //  全車線を横切り、通れなくなっていた。高さ推定が外れて上下が同じ高さになった立体交差や、
    //  JCTで相手の車線に刺さる壁も同じ）。並んで走る道路の中央分離帯の壁は角度が小さいので残る
    for (const arr of [L.wallL, L.wallR]) {
      for (let i = 0; i + 1 < n; i++) {
        if (Number.isNaN(arr[i]) || Number.isNaN(arr[i + 1])) continue
        const ax = e.xs[i] + rx[i] * arr[i], az = e.zs[i] + rz[i] * arr[i]
        const bx = e.xs[i + 1] + rx[i + 1] * arr[i + 1], bz = e.zs[i + 1] + rz[i + 1] * arr[i + 1]
        if (!this.wallCrossesRoad(e, ax, az, e.ys[i], bx, bz, e.ys[i + 1])) continue
        // 区間を消すにはどちらかの端を消すしかないので、隣の区間への影響が小さい方を消す
        const killLeft = i === 0 || Number.isNaN(arr[i - 1]) ? 0 : 1
        const killRight = i + 2 >= n || Number.isNaN(arr[i + 2]) ? 0 : 1
        arr[killLeft <= killRight ? i : i + 1] = NaN
      }
    }
    // 中央バリアの後始末。
    // まず、相手のエッジの端（within の判定で1頂点だけ抜ける所など）の短い欠けを補間して埋める。
    // 欠けた区間は当たり判定の区間ごと無くなるため、そこだけ対向車線へ入れてしまう
    for (const arr of [L.barrierL, L.barrierR]) {
      let i = 0
      while (i < n) {
        if (!Number.isNaN(arr[i])) {
          i++
          continue
        }
        let j = i
        while (j < n && Number.isNaN(arr[j])) j++
        if (i > 0 && j < n && j - i <= 2 && e.cum[j] - e.cum[i - 1] <= 15 && Math.abs(arr[j] - arr[i - 1]) < 2) {
          for (let k = i; k < j; k++) arr[k] = arr[i - 1] + ((arr[j] - arr[i - 1]) * (k - i + 1)) / (j - i + 1)
        }
        i = j
      }
    }
    // バリアの区間が他の道路の車線を大きい角度で横切っている所は消す（壁と同じ理由。
    // ランプや一般道が正当に横切る所を塞がない。並んで走る対向車線は角度が小さいので残る）
    for (const arr of [L.barrierL, L.barrierR]) {
      for (let i = 0; i + 1 < n; i++) {
        if (Number.isNaN(arr[i]) || Number.isNaN(arr[i + 1])) continue
        const ax = e.xs[i] + rx[i] * arr[i], az = e.zs[i] + rz[i] * arr[i]
        const bx = e.xs[i + 1] + rx[i + 1] * arr[i + 1], bz = e.zs[i + 1] + rz[i + 1] * arr[i + 1]
        if (!this.wallCrossesRoad(e, ax, az, e.ys[i], bx, bz, e.ys[i + 1])) continue
        const killLeft = i === 0 || Number.isNaN(arr[i - 1]) ? 0 : 1
        const killRight = i + 2 >= n || Number.isNaN(arr[i + 2]) ? 0 : 1
        arr[killLeft <= killRight ? i : i + 1] = NaN
      }
    }
    // 1〜2頂点だけの短い区間（すれ違う一瞬）はバリアにしない
    for (const [bar, peer] of [[L.barrierL, L.barrierPeerL], [L.barrierR, L.barrierPeerR]] as const) {
      let a = 0
      while (a < n) {
        if (Number.isNaN(bar[a])) {
          a++
          continue
        }
        let b = a
        while (b + 1 < n && !Number.isNaN(bar[b + 1])) b++
        if (b - a < 2 && e.cum[b] - e.cum[a] < 30) {
          for (let k = a; k <= b; k++) {
            bar[k] = NaN
            peer[k] = NaN
          }
        }
        a = b + 1
      }
    }
    // 中央分離帯は壁のある所だけ。1〜2頂点だけの短い区間（すれ違う一瞬）は従来の壁のまま
    for (const [med, peer, wall] of [[L.medianL, L.medianPeerL, L.wallL], [L.medianR, L.medianPeerR, L.wallR]] as const) {
      for (let k = 0; k < n; k++) if (Number.isNaN(wall[k])) med[k] = NaN
      let a = 0
      while (a < n) {
        if (Number.isNaN(med[a])) {
          a++
          continue
        }
        let b = a
        while (b + 1 < n && !Number.isNaN(med[b + 1])) b++
        if (b - a < 2 && e.cum[b] - e.cum[a] < 30) {
          for (let k = a; k <= b; k++) {
            med[k] = NaN
            peer[k] = NaN
          }
        }
        a = b + 1
      }
    }
    // ゼブラ区間の整形（欠け埋め・切れ端除去・飛び出し均し。goreMedian.ts）。
    // エッジ全体で1回だけ行うのでタイル・piece境界で形が変わらない。
    // 整形でゼブラが入った所の点線は重なるため消す
    {
      const cleaned = cleanGoreZebra(L.zebra0, L.zebra1, e.cum)
      L.zebra0 = cleaned.z0
      L.zebra1 = cleaned.z1
      for (let k = 0; k < n; k++) if (!Number.isNaN(L.zebra0[k])) L.dash[k] = NaN
    }
    return L
  }

  /**
   * 壁の区間 (ax, az)-(bx, bz) が、他の道路の車線（首都高は車線の範囲、一般道は路面の幅）を
   * 大きい角度（25度以上）で横切っていて、高さも近い（2m以内 = 当たり判定が効く範囲）か。
   */
  private wallCrossesRoad(e: Edge, ax: number, az: number, ay: number, bx: number, bz: number, by: number): boolean {
    let wx = bx - ax, wz = bz - az
    const wl = Math.hypot(wx, wz)
    if (wl < 0.5) return false
    wx /= wl; wz /= wl
    const seen = new Set<number>()
    const x0 = Math.floor(Math.min(ax, bx) / CELL), x1 = Math.floor(Math.max(ax, bx) / CELL)
    const z0 = Math.floor(Math.min(az, bz) / CELL), z1 = Math.floor(Math.max(az, bz) / CELL)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const list = this.occupancy.segmentList(cx * CELL, cz * CELL)
        if (!list) continue
        for (let k = 0; k < list.length; k += 2) {
          const f = list[k] as Edge, j = list[k + 1] as number
          const ei = f.id
          if (f === e) continue
          const seenKey = ei * 100000 + j
          if (seen.has(seenKey)) continue
          seen.add(seenKey)
          // 高さが離れていれば横切っていても当たらない
          const fy0 = Math.min(f.ys[j], f.ys[j + 1]), fy1 = Math.max(f.ys[j], f.ys[j + 1])
          if (fy1 < Math.min(ay, by) - 2 || fy0 > Math.max(ay, by) + 2) continue
          let dx = f.xs[j + 1] - f.xs[j], dz = f.zs[j + 1] - f.zs[j]
          const dl = Math.hypot(dx, dz)
          if (dl < 1e-6) continue
          dx /= dl; dz /= dl
          // 並んで走る道路（中央分離帯など）の壁は消さない
          if (Math.abs(dx * wz - dz * wx) < 0.4226) continue // sin 25度
          const lh = f.kind === 'motorway' ? laneHalf(f) : f.width / 2
          const fx = -dz, fz = dx
          const quad: [number, number][] = [
            [f.xs[j] - fx * lh, f.zs[j] - fz * lh],
            [f.xs[j] + fx * lh, f.zs[j] + fz * lh],
            [f.xs[j + 1] + fx * lh, f.zs[j + 1] + fz * lh],
            [f.xs[j + 1] - fx * lh, f.zs[j + 1] - fz * lh],
          ]
          // 壁の区間と車線の帯（四角形）が交わるか。交わる所の壁区間上の位置 t を求める
          let t: number | null = null
          if (inQuad(quad, ax, az)) t = 0
          else if (inQuad(quad, bx, bz)) t = 1
          else {
            for (let m = 0; m < 4; m++) {
              const [cx2, cz2] = quad[m]
              const [dx2, dz2] = quad[(m + 1) % 4]
              const hit = segSegParam(ax, az, bx, bz, cx2, cz2, dx2, dz2)
              if (hit !== null) { t = hit; break }
            }
          }
          if (t === null) continue
          const px = ax + (bx - ax) * t, pz = az + (bz - az) * t
          const wy = ay + (by - ay) * t
          const u = Math.max(0, Math.min(1, ((px - f.xs[j]) * dx + (pz - f.zs[j]) * dz) / dl))
          const ry = f.ys[j] + (f.ys[j + 1] - f.ys[j]) * u
          if (Math.abs(wy - ry) <= 2) return true
        }
      }
    }
    return false
  }
}

/** 点が四角形（頂点は周回順）の中にあるか */
function inQuad(quad: [number, number][], x: number, z: number): boolean {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const [ax, az] = quad[i]
    const [bx, bz] = quad[(i + 1) % 4]
    const c = (bx - ax) * (z - az) - (bz - az) * (x - ax)
    if (Math.abs(c) < 1e-9) continue
    const s = Math.sign(c)
    if (sign !== 0 && s !== sign) return false
    sign = s
  }
  return true
}

/** 区間どうしが交われば、1本目の区間上の位置（0〜1）を返す */
function segSegParam(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): number | null {
  const rx = bx - ax, rz = bz - az
  const sx = dx - cx, sz = dz - cz
  const den = rx * sz - rz * sx
  if (Math.abs(den) < 1e-9) return null
  const t = ((cx - ax) * sz - (cz - az) * sx) / den
  const u = ((cx - ax) * rz - (cz - az) * rx) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null
}
