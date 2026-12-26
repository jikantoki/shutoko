/**
 * MOB の動きの復元（交通データ → 描く位置・向き・舵角・車体の傾き）。
 *
 * サーバーは「どのエッジの始点から何 m・どの車線」だけを 5Hz で送ってくる。その値はそのまま正とし、
 * クライアントでは次の順で車らしい動きに直す。通信の形式・シミュレーションは変えない。
 *
 *  1. 道のり: 車ごとに辿ったエッジの並び（経路）を覚え、交通データの位置を連続した道のり σ に直して、
 *     速度つきの3次エルミート補間（行き過ぎ防止つき）で求める。データが遅れたら最大0.45秒だけ先読みし、
 *     先読みの外れは短い時間でなだらかに消す
 *  2. 道筋: 前車軸が通る曲線（mobPath.ts）の σ の位置を取る
 *  3. 横ずれ: 車線変更・経路の変化は、今の横位置・横の傾きから 5次多項式で新しい道筋へ合流させる
 *     （時間ではなく道のりの関数なので、止まっている車が横へ滑らない。途中で行き先が変わっても続きから引き直す）
 *  4. 向き: 前車軸だけを道筋に乗せ、後車軸は車体に引かれて付いてくる（トラクトリクス = 二輪モデル）。
 *     後車軸の速度は常に車体の向きと一致し（横滑りしない）、内輪差・操舵角は計算の結果として出てくる
 *  5. 車体: 横・前後の加速度を減衰付きばねに入れて、ロールとピッチを付ける（近い車だけ）
 *
 * 状態は型付き配列（スロット）に持ち、毎フレームのオブジェクト生成はしない。
 * 交通データから消えた車のスロットと道筋のバッファは使い回し置き場へ戻す。
 */
import { RoadNetwork, createSample, type Edge, type TrafficSnapshot } from '@shutoko/shared'
import type { MobSpec } from './mobSpec.ts'
import {
  ROUTE_MAX, PATH_BEHIND, PATH_POINTS,
  buildMobPath, createMobPath, edgeUsable, evalPath, mobLateral, pathOut, pathY,
  type MobPath, type MobRoute,
} from './mobPath.ts'
import { bankingFor } from '../../world/roadBanking.ts' // K2 バンク

/** 1台あたりに覚えておく交通データの数 */
const RING = 6
/** 最新のデータより先を読む上限（秒） */
export const MAX_LEAD = 0.45
/** 滑らかな道筋と二輪モデルを使う距離（m）。これより遠い車は生の位置＋向きの追従だけ */
export const DETAIL_IN_M = 380
export const DETAIL_OUT_M = 420
/** 操舵・サスペンションを計算する距離（m） */
export const BODY_M = 150
/** 経路をさかのぼって覚えておく長さ（m） */
const ROUTE_KEEP = 60
/** これ以上位置が食い違ったら、つながった動きとはみなさず置き直す（m） */
const TELEPORT_M = 9

export interface MobPose {
  /** 車の中心（路面の高さ） */
  x: number
  y: number
  z: number
  /** 車体の向き（単位ベクトル） */
  dx: number
  dz: number
  /** 路面の勾配（上りがプラス） */
  grade: number
  /** 速度（m/s） */
  v: number
  /** このフレームで進んだ距離（m。押し戻されたらマイナス） */
  moved: number
  /** 前輪の舵角（rad、プラス = 右） */
  steer: number
  /** 車体のロール（プラス = 右下がり）・ピッチ（プラス = 前上がり） */
  roll: number
  pitch: number
  /** 二輪の傾き（プラス = 右） */
  lean: number
  /** K2: 路面バンクによる車体全体の傾き（rad、プラス = 右下がり。タイヤごと傾く） */
  bank: number
  /** 車体の旋回の速さ（rad/s、プラス = 右） */
  yawRate: number
  /** 車線変更の途中（1 = 左へ、2 = 右へ、0 = していない） */
  laneChange: number
  /** 今いるエッジ */
  edge: Edge
  /** 滑らかな道筋で描いているか（ヘッドライトの照射は道筋がある車だけ） */
  detail: boolean
}

const smp = createSample()

function grown<T extends Float32Array | Float64Array | Int32Array | Uint8Array | Uint32Array>(a: T, n: number): T {
  const b = new (a.constructor as new (n: number) => T)(n)
  b.set(a as never)
  return b
}

export class MobMotion {
  /** 車の番号 → スロット */
  private slots = new Map<number, number>()
  private free: number[] = []
  private cap = 0
  private used = 0

  // ---- 交通データ（RING 個ずつ、古い順） ----
  private rn = new Uint8Array(0)
  private rt = new Float64Array(0)
  private rs = new Float64Array(0)
  private rv = new Float32Array(0)
  private seen = new Float64Array(0)
  private idOf = new Uint32Array(0)
  private typeOf = new Uint8Array(0)
  private routes: (MobRoute | null)[] = []
  private routePool: MobRoute[] = []
  /** 最新のデータが経路の何番目のエッジか */
  private head = new Uint8Array(0)
  private lanePos = new Float32Array(0)
  private lane = new Uint8Array(0)

  // ---- 描いている状態 ----
  /** 描いている道のり・先読みの外れ（なだらかに消す分）・最後に描いたフレーム */
  private sOut = new Float64Array(0)
  private sErr = new Float32Array(0)
  private lastRt = new Float64Array(0)
  private frame = new Int32Array(0)
  private paths: (MobPath | null)[] = []
  private pathPool: MobPath[] = []
  private pathRev = new Int32Array(0)
  private pathLane = new Uint8Array(0)
  private hx = new Float64Array(0)
  private hz = new Float64Array(0)
  private fx = new Float64Array(0)
  private fz = new Float64Array(0)
  /** 横ずれの5次多項式（始まりの σ・長さ・始点の値・傾き・曲がり）と、前後のずれ */
  private qs = new Float64Array(0)
  private qd = new Float32Array(0)
  private q0 = new Float32Array(0)
  private q1 = new Float32Array(0)
  private q2 = new Float32Array(0)
  private ql = new Float32Array(0)
  private qdir = new Uint8Array(0)
  private dist = new Float32Array(0)
  private latPos = new Float32Array(0)
  private steer = new Float32Array(0)
  private roll = new Float32Array(0)
  private rollV = new Float32Array(0)
  private pitch = new Float32Array(0)
  private pitchV = new Float32Array(0)
  private accel = new Float32Array(0)
  private yawRate = new Float32Array(0)
  /** 向き（hx・hz）が道筋の上で決まっているか */
  private hasPose = new Uint8Array(0)

  private frameNo = 1
  private dt = 0
  /** 経路のつながりをたどれずに置き直した回数・道筋を作り直した回数（計測用） */
  readonly stats = { resets: 0, builds: 0, active: 0 }
  /** update の結果（使い回す） */
  readonly pose: MobPose = {
    x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0, v: 0, moved: 0, steer: 0, roll: 0, pitch: 0, lean: 0, yawRate: 0,
    laneChange: 0, bank: 0, edge: null as unknown as Edge, detail: false,
  }

  constructor(private net: RoadNetwork, private specs: MobSpec[], private isBicycle: (type: number) => boolean) {}

  /** 使用中のスロット・道筋バッファの数（メモリの検査用） */
  get counts(): { slots: number; paths: number; pooledPaths: number; capacity: number } {
    let paths = 0
    for (const p of this.paths) if (p) paths++
    return { slots: this.slots.size, paths, pooledPaths: this.pathPool.length, capacity: this.cap }
  }

  private grow(): void {
    const n = Math.max(256, this.cap * 2)
    for (const k of ['rn', 'seen', 'idOf', 'typeOf', 'head', 'lanePos', 'lane', 'sOut', 'sErr', 'lastRt', 'frame', 'pathRev',
      'pathLane', 'hx', 'hz', 'fx', 'fz', 'qs', 'qd', 'q0', 'q1', 'q2', 'ql', 'qdir', 'dist', 'latPos', 'steer', 'roll', 'rollV',
      'pitch', 'pitchV', 'accel', 'yawRate', 'hasPose'] as const) {
      ;(this as unknown as Record<string, Float32Array>)[k] = grown(this[k] as Float32Array, n)
    }
    for (const k of ['rt', 'rs', 'rv'] as const) {
      ;(this as unknown as Record<string, Float32Array>)[k] = grown(this[k] as unknown as Float32Array, n * RING)
    }
    this.cap = n
  }

  private alloc(id: number): number {
    let k = this.free.pop()
    if (k === undefined) {
      if (this.used >= this.cap) this.grow()
      k = this.used++
    }
    this.slots.set(id, k)
    this.idOf[k] = id
    this.rn[k] = 0
    this.routes[k] = this.routePool.pop() ?? { edges: [], start: [], rev: 0 }
    this.paths[k] = null
    this.resetPose(k)
    return k
  }

  /** 描いている状態だけを捨てる（次に描くときは置き直す） */
  private resetPose(k: number): void {
    this.frame[k] = 0
    this.hasPose[k] = 0
    this.sErr[k] = 0
    this.qd[k] = 0
    this.qdir[k] = 0
    this.ql[k] = 0
    this.dist[k] = Infinity
    this.steer[k] = this.roll[k] = this.rollV[k] = this.pitch[k] = this.pitchV[k] = this.accel[k] = this.yawRate[k] = 0
    this.lastRt[k] = -Infinity
    this.releasePath(k)
  }

  private releasePath(k: number): void {
    const p = this.paths[k]
    if (!p) return
    this.paths[k] = null
    this.hasPose[k] = 0
    if (this.pathPool.length < 512) this.pathPool.push(p)
  }

  private release(k: number): void {
    this.slots.delete(this.idOf[k])
    this.resetPose(k)
    const r = this.routes[k]
    if (r) {
      // エッジへの参照を残さない（離れた地域の道路データを掴み続けないため）
      r.edges.length = 0
      r.start.length = 0
      this.routes[k] = null
      if (this.routePool.length < 1024) this.routePool.push(r)
    }
    this.free.push(k)
  }

  /** 全部忘れる（再接続・オンライン/オフラインの切り替え） */
  clear(): void {
    for (const k of [...this.slots.values()]) this.release(k)
  }

  private startRoute(k: number, e: Edge): void {
    const r = this.routes[k]!
    r.edges.length = 1
    r.start.length = 1
    r.edges[0] = e
    r.start[0] = 0
    r.rev++
    this.head[k] = 0
  }

  private append(r: MobRoute, e: Edge): void {
    const last = r.edges.length - 1
    r.start.push(r.start[last] + r.edges[last].length)
    r.edges.push(e)
    r.rev++
  }

  /** 経路の先頭（最新のデータのエッジ）を e に進める。つながりが分からなければ false */
  private advanceRoute(k: number, r: MobRoute, e: Edge): boolean {
    let h = this.head[k]
    if (r.edges[h] === e) return true
    for (let i = h + 1; i < r.edges.length; i++) if (r.edges[i] === e) { this.head[k] = i; return true }
    // 押し戻されて前のエッジへ戻った
    for (let i = h - 1; i >= 0 && i >= h - 2; i--) if (r.edges[i] === e) { this.head[k] = i; return true }
    // 道路の形が無いエッジは、つながりをたどらない（同じエッジの中の補間だけ行う）
    if (!edgeUsable(e) || !edgeUsable(r.edges[h])) return false
    // 短いエッジを 5Hz の間に通り過ぎた: 接続先を3本先まで探す
    const from = r.edges[h]
    let e1: Edge | null = null, e2: Edge | null = null
    if (from.next.includes(e.id)) { /* 直接つながっている */ } else {
      outer: for (const a of from.next) {
        const ea = this.net.allEdgeById(a)
        if (!edgeUsable(ea) || ea.length > 60) continue
        if (ea.next.includes(e.id)) { e1 = ea; e2 = null; break }
        for (const b of ea.next) {
          const eb = this.net.allEdgeById(b)
          if (edgeUsable(eb) && eb.length < 40 && eb.next.includes(e.id)) { e1 = ea; e2 = eb; break outer }
        }
      }
      if (!e1) return false
    }
    r.edges.length = r.start.length = h + 1
    if (e1) this.append(r, e1)
    if (e2) this.append(r, e2)
    this.append(r, e)
    h = r.edges.length - 1
    this.head[k] = h
    return true
  }

  /** 次に進むエッジを経路に足し、使い終わった分を捨てる */
  private extendRoute(k: number, r: MobRoute, next: number, s: number): void {
    const h = this.head[k]
    if (next >= 0 && edgeUsable(r.edges[h])) {
      if (r.edges.length === h + 1 || r.edges[h + 1].id !== next) {
        const ne = this.net.allEdgeById(next)
        if (edgeUsable(ne)) {
          if (r.edges.length > h + 1) { r.edges.length = r.start.length = h + 1; r.rev++ }
          this.append(r, ne)
        }
      }
      // その先が一本道なら、先の形も分かる（短いエッジが続く所で曲線を早めに確定する）
      for (let g = 0; g < 3 && r.edges.length < ROUTE_MAX; g++) {
        const last = r.edges[r.edges.length - 1]
        if (r.start[r.edges.length - 1] + last.length - s > 70 || last.next.length !== 1) break
        const ne = this.net.allEdgeById(last.next[0])
        if (!edgeUsable(ne) || ne === last) break
        this.append(r, ne)
      }
    }
    let drop = 0
    while (drop < h && (r.start[drop + 1] < s - ROUTE_KEEP || r.edges.length - drop > ROUTE_MAX)) drop++
    if (drop > 0) {
      r.edges.splice(0, drop)
      r.start.splice(0, drop)
      this.head[k] = h - drop
    }
  }

  /**
   * 交通データを1回分取り込む。slotOf[i] に i 番目の車のスロットを入れる（無ければ -1 = 生の位置で描く）。
   * oldest は補間に使ういちばん古いデータの時刻（それより前に消えた車のスロットを返す）
   */
  ingest(snap: TrafficSnapshot, t: number, slotOf: Int32Array, oldest: number): void {
    for (let i = 0; i < snap.count; i++) {
      const id = snap.id[i]
      const e = this.net.allEdgeById(snap.edge[i])
      if (!e) {
        slotOf[i] = -1
        continue
      }
      let k = this.slots.get(id)
      if (k === undefined) k = this.alloc(id)
      slotOf[i] = k
      this.seen[k] = t
      const type = snap.type[i]
      const o = k * RING
      const v = snap.v[i]
      const r = this.routes[k]!
      let n = this.rn[k]
      let s = 0
      if (n > 0 && type === this.typeOf[k] && this.advanceRoute(k, r, e)) {
        s = r.start[this.head[k]] + snap.s[i]
        // 速度に見合わない移動（消えて別の所に出た・同じ番号の使い回し）は、つながった動きにしない
        const gap = t - this.rt[o + n - 1]
        const ds = s - this.rs[o + n - 1]
        const fastest = Math.max(v, this.rv[o + n - 1])
        if (gap > 5 || ds < -8 || ds > (fastest + 3) * gap * 1.5 + 8) n = 0
      } else n = 0
      const wasExtrapolating = n > 0 && this.frame[k] >= this.frameNo - 1 && this.lastRt[k] > this.rt[o + n - 1]
      const before = wasExtrapolating ? this.positionAt(k, this.lastRt[k]) : 0
      if (n === 0) {
        if (this.rn[k] > 0) this.stats.resets++
        this.resetPose(k)
        this.startRoute(k, e)
        s = snap.s[i]
        this.typeOf[k] = type
        this.lane[k] = Math.round(snap.lanePos[i])
      } else {
        // 車線は、見た目の車線位置が動き出した向きの車線を行き先とみなす（サーバーは約1.25秒の一定速度で移す）
        const lp = snap.lanePos[i], old = this.lanePos[k]
        const near = Math.round(lp)
        if (Math.abs(lp - near) < 0.02) this.lane[k] = near
        else if (lp > old + 0.01) this.lane[k] = Math.ceil(lp)
        else if (lp < old - 0.01) this.lane[k] = Math.floor(lp)
      }
      this.lanePos[k] = snap.lanePos[i]
      if (n === RING) {
        this.rt.copyWithin(o, o + 1, o + RING)
        this.rs.copyWithin(o, o + 1, o + RING)
        this.rv.copyWithin(o, o + 1, o + RING)
        n--
      }
      this.rt[o + n] = t
      this.rs[o + n] = s
      this.rv[o + n] = v
      this.rn[k] = n + 1
      if (wasExtrapolating) {
        // 先読みの外れ: 新しいデータで同じ時刻を求め直した差を、なだらかに消す
        const err = this.sErr[k] + before - this.positionAt(k, this.lastRt[k])
        this.sErr[k] = Math.abs(err) > TELEPORT_M ? 0 : err
      }
      this.extendRoute(k, r, snap.next[i], s)
    }
    for (let k = 0; k < this.used; k++) if (this.routes[k] && this.seen[k] < oldest) this.release(k)
  }

  private vAt = 0
  /** 時刻 t の道のり（速度は vAt に入れる） */
  private positionAt(k: number, t: number): number {
    const o = k * RING
    const n = this.rn[k]
    const T = this.rt, S = this.rs, V = this.rv
    const last = o + n - 1
    if (t >= T[last]) {
      const x = Math.min(t - T[last], MAX_LEAD)
      let a = 0
      if (n > 1) a = Math.min(1.5, Math.max(-6, (V[last] - V[last - 1]) / Math.max(T[last] - T[last - 1], 0.05)))
      // 減速中は止まる所まで（バックはしない）
      const stop = a < -0.01 ? Math.min(x, V[last] / -a) : x
      this.vAt = Math.max(0, V[last] + a * stop)
      return S[last] + V[last] * stop + 0.5 * a * stop * stop
    }
    if (t <= T[o]) {
      this.vAt = V[o]
      return S[o] - V[o] * Math.min(T[o] - t, 0.6)
    }
    let i = last - 1
    while (i > o && T[i] > t) i--
    const h = T[i + 1] - T[i]
    const u = (t - T[i]) / h
    const d = S[i + 1] - S[i]
    if (d <= 0.12 && V[i] < 0.3 && V[i + 1] < 0.3) {
      // 停車中: 位置の刻み（圧縮形式は0.1m）の揺れで震えないよう、まっすぐつなぐ
      this.vAt = 0
      return S[i] + d * u
    }
    if (d <= 0) {
      // 押し戻されたとき
      this.vAt = V[i] + (V[i + 1] - V[i]) * u
      return S[i] + d * u
    }
    // 端の速度を (3 × 平均) までに抑えると、行き過ぎ・後戻りしない（Fritsch-Carlson）
    const m0 = Math.min(V[i] * h, 3 * d), m1 = Math.min(V[i + 1] * h, 3 * d)
    const u2 = u * u, u3 = u2 * u
    this.vAt = V[i] + (V[i + 1] - V[i]) * u
    return S[i] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * d + (u3 - u2) * m1
  }

  beginFrame(dt: number): void {
    this.frameNo++
    this.dt = dt
    this.stats.active = 0
  }

  private accelAt(k: number, t: number): number {
    const o = k * RING
    const n = this.rn[k]
    if (n < 3) return 0
    let i = o + n - 2
    while (i > o + 1 && this.rt[i] > t) i--
    const a = (this.rv[i + 1] - this.rv[i - 1]) / Math.max(0.1, this.rt[i + 1] - this.rt[i - 1])
    // 圧縮形式の速度は 0.25m/s 刻みなので、刻みの揺れ（約0.6m/s²）は無視する
    return Math.abs(a) < 0.65 ? 0 : a - Math.sign(a) * 0.35
  }

  private lat = 0
  private latSlope = 0
  private latCurve = 0
  /** 横ずれの5次多項式（終わりは値・傾き・曲がりとも 0） */
  private evalLat(k: number, s: number): void {
    const D = this.qd[k]
    if (D <= 0) { this.lat = this.latSlope = this.latCurve = 0; return }
    const u = (s - this.qs[k]) / D
    if (u >= 1) {
      this.qd[k] = 0
      this.qdir[k] = 0
      this.ql[k] = 0
      this.lat = this.latSlope = this.latCurve = 0
      return
    }
    const w = u < 0 ? 0 : u
    const a0 = this.q0[k], a1 = this.q1[k] * D, a2 = (this.q2[k] * D * D) / 2
    const a3 = -(10 * a0 + 6 * a1 + 3 * a2), a4 = 15 * a0 + 8 * a1 + 3 * a2, a5 = -(6 * a0 + 3 * a1 + a2)
    this.lat = a0 + w * (a1 + w * (a2 + w * (a3 + w * (a4 + w * a5))))
    this.latSlope = (a1 + w * (2 * a2 + w * (3 * a3 + w * (4 * a4 + w * 5 * a5)))) / D
    this.latCurve = (2 * a2 + w * (6 * a3 + w * (12 * a4 + w * 20 * a5))) / (D * D)
  }

  private frontX = 0
  private frontZ = 0
  private tanX = 1
  private tanZ = 0
  /** 前車軸の位置と進む向き（道筋＋横ずれ） */
  private frontAt(k: number, p: MobPath, s: number): void {
    evalPath(p, s)
    let x = pathOut.x, z = pathOut.z, dx = pathOut.dx, dz = pathOut.dz
    if (this.qd[k] > 0) {
      const u = Math.min(1, Math.max(0, (s - this.qs[k]) / this.qd[k]))
      const l = this.ql[k] * (1 - u * u * u * (10 - 15 * u + 6 * u * u))
      this.evalLat(k, s)
      x += -dz * this.lat + dx * l
      z += dx * this.lat + dz * l
      const m = this.latSlope / Math.max(0.3, pathOut.speed)
      const tx = dx - dz * m, tz = dz + dx * m
      const n = Math.hypot(tx, tz)
      dx = tx / n; dz = tz / n
    }
    this.frontX = x; this.frontZ = z; this.tanX = dx; this.tanZ = dz
  }

  /** 後車軸を引きずって、向きを前車軸の移動に合わせる */
  private drag(k: number, x: number, z: number, wb: number): void {
    const mx = x - this.fx[k], mz = z - this.fz[k]
    const n = Math.min(12, Math.max(1, Math.ceil(Math.hypot(mx, mz) / 0.5)))
    let hx = this.hx[k], hz = this.hz[k]
    let fx = this.fx[k], fz = this.fz[k]
    for (let i = 0; i < n; i++) {
      const rx = fx - hx * wb, rz = fz - hz * wb
      fx += mx / n; fz += mz / n
      const ux = fx - rx, uz = fz - rz
      const l = Math.hypot(ux, uz)
      if (l > 1e-6) { hx = ux / l; hz = uz / l }
    }
    this.hx[k] = hx; this.hz[k] = hz
    this.fx[k] = x; this.fz[k] = z
  }

  /** 少し手前から道筋を辿り直して、向きを決める（出現・遠くから近づいた・隠れていた後） */
  private settle(k: number, p: MobPath, s: number, wb: number): void {
    const back = Math.min(PATH_BEHIND - 4, wb * 2.5)
    this.frontAt(k, p, s - back)
    this.hx[k] = this.tanX; this.hz[k] = this.tanZ
    this.fx[k] = this.frontX; this.fz[k] = this.frontZ
    const n = Math.ceil(back)
    for (let i = 1; i <= n; i++) {
      this.frontAt(k, p, s - back + (back * i) / n)
      this.drag(k, this.frontX, this.frontZ, wb)
    }
  }

  private refreshPath(k: number, s: number, spec: MobSpec, bicycle: boolean, continuous: boolean): MobPath {
    const r = this.routes[k]!
    let p = this.paths[k]
    const lane = this.lane[k]
    const moved = !p || s - p.s0 > PATH_POINTS - 38 || s - p.s0 < 8
    const changed = !p || this.pathRev[k] !== r.rev || this.pathLane[k] !== lane
    if (!moved && !changed) return p!
    const had = p !== null && continuous
    let ox = 0, oz = 0, tx = 1, tz = 0, curve = 0
    let bx = 0, bz = 0, bdx = 1, bdz = 0
    if (had) {
      evalPath(p!, s)
      bx = pathOut.x; bz = pathOut.z; bdx = pathOut.dx; bdz = pathOut.dz
      this.frontAt(k, p!, s)
      ox = this.frontX; oz = this.frontZ; tx = this.tanX; tz = this.tanZ
      if (this.qd[k] > 0) { this.evalLat(k, s); curve = this.latCurve }
    }
    if (!p) this.paths[k] = p = this.pathPool.pop() ?? createMobPath()
    const laneFrom = this.pathLane[k]
    buildMobPath(p, this.net, r, lane, bicycle, spec, s)
    this.stats.builds++
    this.pathRev[k] = r.rev
    this.pathLane[k] = lane
    if (!had) {
      this.qd[k] = 0
      this.qdir[k] = 0
      return p
    }
    // 今の位置・進む向きから、新しい道筋へ 5次多項式で合流する
    evalPath(p, s)
    const dx = pathOut.dx, dz = pathOut.dz
    // 窓をずらしただけで形が同じなら、横ずれの続きをそのまま使う（引き直すと少しずつ長引く）
    if (Math.hypot(pathOut.x - bx, pathOut.z - bz) < 0.004 && Math.abs(bdx * dz - bdz * dx) < 0.001) return p
    const ex = ox - pathOut.x, ez = oz - pathOut.z
    const lat = -ex * dz + ez * dx, lon = ex * dx + ez * dz
    const along = tx * dx + tz * dz, side = -tx * dz + tz * dx
    if (Math.hypot(lat, lon) > TELEPORT_M || along < 0.2) {
      this.qd[k] = 0
      this.qdir[k] = 0
      this.hasPose[k] = 0
      return p
    }
    const slope = (side / along) * pathOut.speed
    const running = this.qd[k] > 0
    if (Math.abs(lat) < 0.004 && Math.abs(lon) < 0.004 && Math.abs(slope) < 0.002 && !running) return p
    const v = this.vAt
    // 横加速度を 2m/s² ほどに抑えるのに要る長さ（5次多項式の最大値から）
    const gentle = Math.min(70, Math.max(v * Math.sqrt(2.9 * Math.abs(lat)), 2 * Math.abs(slope) * v * v))
    const laneMove = !bicycle && laneFrom !== lane && Math.abs(lat) > 1
    let D: number
    if (laneMove) {
      // 車線変更: 高速ほど長い時間をかける（3.4〜4.6秒 × 車種の倍率）。渋滞では距離で決まる
      const T = (3.4 + 1.2 * Math.min(1, Math.max(0, (v - 8) / 14))) * spec.laneTime
      D = Math.max(spec.laneMin, v * T) * Math.min(1.35, Math.max(0.7, Math.sqrt(Math.abs(lat) / 3.25)))
      if (p.cornerAhead < Infinity) D = Math.min(D, Math.max(spec.laneMin * 0.8, p.cornerAhead - s))
      this.qdir[k] = lat > 0 ? 1 : 2
    } else if (running) {
      // 車線変更の途中で先の経路だけが変わった: 残りの距離のまま引き直す
      D = Math.max(spec.laneMin * 0.5, this.qs[k] + this.qd[k] - s, gentle * 0.8)
    } else {
      D = Math.max(6, gentle, Math.min(45, Math.max(Math.abs(lat) * 11, Math.abs(lon) * 6, Math.abs(slope) * 40)))
      this.qdir[k] = 0
    }
    this.qs[k] = s
    this.qd[k] = D
    this.q0[k] = lat
    this.q1[k] = slope
    this.q2[k] = curve
    this.ql[k] = lon
    return p
  }

  /**
   * 1台の姿勢を求めて pose に入れる。push はプレイヤーが押した分のずれ（m）。
   * まだ出現していない時刻なら false
   */
  update(k: number, type: number, rt: number, px: number, pz: number, push: number): boolean {
    const r = this.routes[k]
    if (!r || this.rn[k] === 0) return false
    const spec = this.specs[type]
    const dt = this.dt
    const pose = this.pose
    const continuous = this.frame[k] === this.frameNo - 1
    let s = this.positionAt(k, rt)
    const v = this.vAt
    if (this.sErr[k] !== 0) {
      this.sErr[k] *= Math.exp(-dt / 0.35)
      if (Math.abs(this.sErr[k]) < 0.003) this.sErr[k] = 0
      s += this.sErr[k]
    }
    s += push
    let moved = 0
    if (continuous) {
      moved = s - this.sOut[k]
      if (push === 0 && moved < 0) {
        // 補正で後ろへは下げない（追いつくまで待つ）。大きく外れているときだけ寄せる
        if (moved > -TELEPORT_M) { s = this.sOut[k]; moved = 0 }
      } else if (v < 0.05 && Math.abs(moved) < 0.02 * dt) { s = this.sOut[k]; moved = 0 }
    }
    const end = r.start[r.edges.length - 1] + r.edges[r.edges.length - 1].length
    if (s > end) { s = end; if (continuous) moved = s - this.sOut[k] }
    if (s < r.start[0]) s = r.start[0]
    this.sOut[k] = s
    this.lastRt[k] = rt
    this.frame[k] = this.frameNo
    pose.v = v
    pose.moved = moved
    pose.laneChange = 0
    pose.steer = pose.roll = pose.pitch = pose.lean = pose.bank = 0
    const bicycle = this.isBicycle(type)

    let near = this.dist[k]
    if (near === Infinity) {
      // 初めて描く車: 生の位置で距離を測る
      const e = this.edgeAt(r, s)
      this.net.sample(e, s - this.edgeStart, mobLateral(e, this.lane[k], bicycle), smp)
      near = Math.hypot(smp.x - px, smp.z - pz)
    }
    const detail = near < (this.paths[k] ? DETAIL_OUT_M : DETAIL_IN_M) && edgeUsable(r.edges[0])
    if (!detail) this.updateFar(k, r, s, spec, bicycle, continuous, moved)
    else this.updateNear(k, r, s, spec, bicycle, continuous, moved, near, rt)
    this.dist[k] = Math.hypot(pose.x - px, pose.z - pz)
    return true
  }

  private edgeStart = 0
  private edgeAt(r: MobRoute, s: number): Edge {
    let i = r.edges.length - 1
    while (i > 0 && r.start[i] > s) i--
    this.edgeStart = r.start[i]
    return r.edges[i]
  }

  /** 遠い車: 生の位置に置き、向きは進んだ距離に応じて追従させる（つなぎ目でも一瞬では回らない） */
  private updateFar(k: number, r: MobRoute, s: number, spec: MobSpec, bicycle: boolean, continuous: boolean, moved: number): void {
    this.releasePath(k)
    this.qd[k] = 0
    this.qdir[k] = 0
    const pose = this.pose
    const c = s - spec.length / 2
    const e = this.edgeAt(r, Math.max(c, r.start[0]))
    const target = Math.min(this.lane[k], e.simLanes - 1)
    let lat = target
    let slope = 0
    if (continuous) {
      const d = target - this.latPos[k]
      const step = Math.min(Math.abs(d), Math.abs(moved) * 0.02 * 1.6)
      lat = this.latPos[k] + Math.sign(d) * step
      if (step > 1e-4 && moved > 0.01) slope = (Math.sign(d) * step * 3.5) / moved
    }
    this.latPos[k] = lat
    const sLocal = Math.min(Math.max(c - this.edgeStart, 0), e.length)
    const latM = mobLateral(e, lat, bicycle)
    this.net.sample(e, sLocal, latM, smp)
    // K2: バンクした路面の高さと傾き（二輪は lean が鉛直基準なので足さない）
    const cant = bankingFor(this.net).cantAt(e, sLocal)
    smp.y += cant * latM
    pose.bank = spec.leans ? 0 : -Math.atan(cant)
    let tx = smp.dx - smp.dz * slope, tz = smp.dz + smp.dx * slope
    const n = Math.hypot(tx, tz) || 1
    tx /= n; tz /= n
    const sin = this.hx[k] * tz - this.hz[k] * tx, cos = this.hx[k] * tx + this.hz[k] * tz
    // まっすぐ走っている大半の車は、向きの追従の計算を省く
    if (continuous && Math.abs(moved) < 12 && (cos < 0 || Math.abs(sin) > 1e-3)) {
      const diff = Math.atan2(sin, cos)
      const max = (Math.abs(moved) / spec.wheelbase) * 0.7
      const a = Math.max(-max, Math.min(max, diff * Math.min(1, Math.abs(moved) / spec.wheelbase)))
      const ca = Math.cos(a), sa = Math.sin(a)
      tx = this.hx[k] * ca - this.hz[k] * sa
      tz = this.hz[k] * ca + this.hx[k] * sa
    }
    this.hx[k] = tx; this.hz[k] = tz
    pose.x = smp.x; pose.y = smp.y; pose.z = smp.z
    pose.dx = tx; pose.dz = tz
    pose.grade = smp.grade
    pose.edge = e
    pose.yawRate = 0
    pose.detail = false
  }

  private updateNear(
    k: number, r: MobRoute, s: number, spec: MobSpec, bicycle: boolean, continuousIn: boolean, moved: number, near: number, rt: number,
  ): void {
    this.stats.active++
    const pose = this.pose
    const dt = this.dt
    const sf = s - spec.frontOverhang
    const wb = spec.wheelbase
    const p = this.refreshPath(k, sf, spec, bicycle, continuousIn && this.paths[k] !== null)
    const continuous = continuousIn && this.hasPose[k] === 1
    const ox = this.hx[k], oz = this.hz[k]
    this.frontAt(k, p, sf)
    if (continuous && Math.hypot(this.frontX - this.fx[k], this.frontZ - this.fz[k]) < Math.max(TELEPORT_M, Math.abs(moved) * 2)) {
      this.drag(k, this.frontX, this.frontZ, wb)
    } else this.settle(k, p, sf, wb)
    this.hasPose[k] = 1
    const dx = this.hx[k], dz = this.hz[k]
    this.frontAt(k, p, sf)
    pose.x = this.frontX - dx * spec.frontAxle
    pose.z = this.frontZ - dz * spec.frontAxle
    const yf = pathY(p, sf), yr = pathY(p, sf - wb)
    pose.grade = (yf - yr) / wb
    pose.y = yf - pose.grade * spec.frontAxle
    pose.dx = dx; pose.dz = dz
    pose.edge = this.edgeAt(r, Math.max(r.start[0], s - spec.length / 2))
    // K2: バンクの傾き（高さは mobPath の道筋に cant 込み。二輪は lean が絶対角）
    pose.bank = spec.leans ? 0 : -Math.atan(bankingFor(this.net).cantAt(
      pose.edge, Math.min(Math.max(s - spec.length / 2 - this.edgeStart, 0), pose.edge.length)))
    pose.detail = true
    pose.laneChange = this.qd[k] > 0 && sf - this.qs[k] < this.qd[k] * 0.86 ? this.qdir[k] : 0
    // 旋回の速さ（プラス = 右）
    const turned = continuous ? Math.atan2(ox * dz - oz * dx, ox * dx + oz * dz) : 0
    const rate = dt > 1e-4 ? turned / dt : 0
    if (near > BODY_M) {
      this.yawRate[k] = pose.yawRate = rate
      this.steer[k] = this.roll[k] = this.rollV[k] = this.pitch[k] = this.pitchV[k] = 0
      if (spec.leans) pose.lean = this.leanStep(k, pose.v, rate, dt)
      return
    }
    // 舵角 = 前車軸の進む向き − 車体の向き。切れる速さは車速が高いほど遅い
    const want = Math.max(-spec.maxSteer, Math.min(spec.maxSteer,
      Math.atan2(dx * this.tanZ - dz * this.tanX, dx * this.tanX + dz * this.tanZ)))
    if (!continuous) this.steer[k] = want
    else if (pose.v > 0.05 || Math.abs(moved) > 1e-4) {
      const max = (spec.steerRate / (1 + pose.v * 0.05)) * dt
      this.steer[k] += Math.max(-max, Math.min(max, want - this.steer[k]))
    }
    pose.steer = this.steer[k]
    // 平滑した旋回の速さから横加速度を求める
    this.yawRate[k] += (rate - this.yawRate[k]) * (1 - Math.exp(-dt / 0.12))
    pose.yawRate = this.yawRate[k]
    this.accel[k] += (this.accelAt(k, rt) - this.accel[k]) * (1 - Math.exp(-dt / 0.18))
    if (spec.leans) pose.lean = this.leanStep(k, pose.v, rate, dt)
    const ay = Math.max(-4.5, Math.min(4.5, pose.v * this.yawRate[k]))
    const ax = Math.max(-6, Math.min(3.5, this.accel[k]))
    // 右へ曲がると車体は左（外側）へ傾く
    if (spec.rollGain > 0) this.spring(k, this.roll, this.rollV, -ay * spec.rollGain, spec, dt)
    if (spec.pitchGain > 0) this.spring(k, this.pitch, this.pitchV, ax * spec.pitchGain, spec, dt)
    pose.roll = spec.leans ? 0 : this.roll[k]
    pose.pitch = this.pitch[k]
  }

  /** 二輪の傾き（遠心力とつり合う角度へ、少し遅れて） */
  private leanStep(k: number, v: number, rate: number, dt: number): number {
    const target = v > 0.8 ? Math.max(-0.75, Math.min(0.75, Math.atan((v * rate) / 9.8))) : 0
    this.roll[k] += (target - this.roll[k]) * (1 - Math.exp(-dt / 0.22))
    return this.roll[k]
  }

  /** 減衰付きばねの厳密解で1フレーム進める（フレームレートによらず同じ動き） */
  private spring(k: number, x: Float32Array, vel: Float32Array, target: number, spec: MobSpec, dt: number): void {
    const w = spec.omega, z = spec.zeta
    const wd = w * Math.sqrt(1 - z * z)
    const ex = Math.exp(-z * w * dt), c = Math.cos(wd * dt), s = Math.sin(wd * dt)
    const d = x[k] - target, v = vel[k]
    const b = (v + z * w * d) / wd
    x[k] = target + ex * (d * c + b * s)
    vel[k] = ex * (v * c - ((z * w * v + w * w * d) / wd) * s)
  }

  /** プレイヤーが押した分のずれを、なだらかに消す分へ移す（サーバーに反映されたとき） */
  absorb(k: number, ds: number): void {
    this.sErr[k] += ds
  }

  /** 道筋（ヘッドライトの照射が路面の高さと車道の端を引く）。detail の車だけ */
  pathOf(k: number): MobPath | null {
    return this.paths[k]
  }

  /** 描いている前車軸の道のり */
  frontS(k: number, type: number): number {
    return this.sOut[k] - this.specs[type].frontOverhang
  }
}
