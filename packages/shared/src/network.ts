/**
 * 道路ネットワーク。
 *
 * - 「エッジ」= 交差点やJCTの間をつなぐ1本の道路（一方通行なら進行方向の向き）
 * - 形は折れ線（点の並び）で持ち、各点に高さ（y）がある
 * - 車線0 が一番左の車線（日本は左側通行）
 *
 * network.json は tools/road/build-network.ts が OSM から作る。
 */
import { buildChunkedFromEdges, type ChunkedRoadCsr } from './csr/chunkedRoadCsr.ts'

export * from './csr/roadCsr.ts'
export * from './csr/chunkedRoadCsr.ts'

/**
 * 道路の種類
 *   motorway 首都高・高速道路 / trunk 主要国道 / primary 国道・主要都道 / secondary 都道
 *   tertiary 区道などの幹線 / residential 区道・生活道路 / service 施設内・ビルの間の道
 */
/** エッジ列が ID 昇順か（edgeById の二分探索可否） */
function isIdSorted(list: readonly { id: number }[]): boolean {
  for (let i = 1; i < list.length; i++) if (list[i].id <= list[i - 1].id) return false
  return true
}

/** ID 昇順のエッジ列を二分探索で引く */
function findByIdSorted<T extends { id: number }>(list: readonly T[], id: number): T | undefined {
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const v = list[mid].id
    if (v === id) return list[mid]
    if (v < id) lo = mid + 1
    else hi = mid - 1
  }
  return undefined
}

/** union-find の根を反復で引く（経路圧縮つき）。再帰だと成分が深いときにスタックが溢れる */
function findRoot(parent: number[], i: number): number {
  let root = i
  while (parent[root] !== root) root = parent[root]
  while (parent[i] !== root) {
    const next = parent[i]
    parent[i] = root
    i = next
  }
  return root
}

export type RoadKind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'

/** network.json に入っている1本分のデータ */
export interface EdgeData {
  id: number
  /**
   * 始点・終点のノード番号。生成直後はOSMのノードIDだが、network.bin 版2では
   * 同一性だけを保つ連番に置き換えて保存するため、復号後は連番になる
   * （「同じノードか」の判定にしか使わない前提。OSM IDとして外部と突き合わせない）
   */
  from: number
  to: number
  /**
   * 折れ線の座標 [x0, y0, z0, x1, y1, z1, ...]（メートル）。
   * 生成側は number[]、network.bin の復号側は大きな Float32Array の
   * subarray を渡す（要素ごとの管理領域と一時ヒープを減らすため）
   */
  pts: number[] | Float32Array
  /** 車線数（一方通行なら進行方向の車線数、対面通行なら合計） */
  lanes: number
  /** 道路の幅（路肩込み、m） */
  width: number
  /** 制限速度（km/h） */
  limit: number
  kind: RoadKind
  /** ランプ・JCTの渡り線 */
  link: boolean
  oneway: boolean
  bridge: boolean
  tunnel: boolean
  name?: string
  ref?: string
  /** 行き先（OSM の destination。案内標識に使う） */
  dest?: string
  /** 制限速度の出どころ（1 = JARTIC の最高速度の線、2 = JARTIC の区域（ゾーン30など）。なし = OSM か推定） */
  ls?: 1 | 2
  /** 駐車禁止（1）・駐停車禁止（2）と、その時間帯（[800, 2000] = 8時〜20時。なし = 終日） */
  np?: 1 | 2
  npt?: [number, number]
  /** 路線バス等専用通行帯（1）・優先通行帯（2）と、その時間帯 */
  bus?: 1 | 2
  bust?: [number, number]
  /** 転回禁止 */
  nu?: 1
  /** この先に進めるエッジ（一方通行の高速道路のみ） */
  next: number[]
  /**
   * 対面通行の逆向きエッジに割り当てる全域ID（タイル分割データのみ）。
   * 全域構築では逆向きIDは構築順に決まるため、近傍タイルだけを構築しても
   * サーバー・Worker（全域構築）とIDが一致するよう、分割時に焼き込む
   */
  rev?: number
}

export interface PointData {
  kind: 'traffic_signals' | 'stop' | 'motorway_junction'
  x: number
  z: number
  name?: string
  /** 英語表記（OSM の name:en。交差点名の板の下の段） */
  en?: string
}

/**
 * 指定方向外進行禁止・右左折禁止（JARTIC）。
 * 交差点の位置 (x, z)、進入する道路の上の点 (ax, az)、進める向きの道路の上の点 allow（または禁止する曲がり方 ban）
 */
export interface TurnData {
  x: number
  z: number
  ax: number
  az: number
  allow?: [number, number][]
  /** L = 左折、R = 右折、S = 直進（組み合わせ可） */
  ban?: string
  /** 規制の時間帯 */
  t?: [number, number]
}

export interface NetworkData {
  version: 1
  origin: { lat: number; lon: number }
  /** 生成範囲のプロファイル名（tools/area.json。旧データにはない） */
  area?: string
  edges: EdgeData[]
  points: PointData[]
  turns?: TurnData[]
  /**
   * 高さに地形の標高が入っているとき、その標高データの名前とハッシュ（build-network.ts の --terrain）。
   * ないときの高さは「地面からの高さ」で、ゲームが読み込み時に地形を足す
   */
  terrain?: { source: string; hash: string }
}

/** 1車線の幅（m） */
export const LANE_WIDTH = 3.5

/**
 * エッジの折れ線（xs・ys・zs・cum）の置き場。
 * 23区全域ではエッジが80万本（逆向き含む）あり、エッジごとに小さな Float32Array を4本ずつ
 * new すると、1本あたり約220バイトの管理領域（ArrayBuffer とその管理オブジェクト）が付いて
 * 中身（平均16バイト）の10倍以上になる（サーバーのヒープ約1.5GBの大半がこれだった）。
 * 大きなかたまりを確保して subarray で切り出すと、管理領域は約100バイトになり、
 * ArrayBuffer も共有されるのでメモリが大きく減り、GC も軽くなる。使う側からは今までどおりの Float32Array
 */
const POOL_CHUNK = 1 << 20
let poolBuf = new Float32Array(0)
let poolUsed = 0
function allocF32(n: number): Float32Array {
  if (poolUsed + n > poolBuf.length) {
    poolBuf = new Float32Array(Math.max(POOL_CHUNK, n))
    poolUsed = 0
  }
  const a = poolBuf.subarray(poolUsed, poolUsed + n)
  poolUsed += n
  return a
}
/** 方向規制のないエッジで共有する空の配列（エッジごとに [] を持たない。足すときは新しい配列に置き換える） */
export const NO_TURN_BANS: { to: number; t?: [number, number] }[] = []

/**
 * エッジは逆向き含め約83万本あるため、1本あたりのプロパティ枠がそのまま数百MBになる。
 * 以前は43項目を全部インスタンスに持っていたが、真偽値8項目はビット列（_flags）に、
 * 名前・路線番号・行き先は1つの組（_label）に、駐車・バス・制限速度の出どころは1つの組
 * （_regs）に、信号の5項目は信号のあるエッジだけが持つ配列（_signal）に、逆向きの
 * 対応（reverseOf / reverseId はどちらか一方しか使わない）は符号付きの1数値（_reverse）に
 * 詰めて24枠にした。読む側からはアクセサで今までどおりの値が見える。
 * 全エッジで枠の並びを同じにする（形がばらけると V8 のプロパティ参照が遅くなるため。
 * 既定値の項目を代入しない方式はメモリは減るが交通シミュレーションが約1割遅くなった）。
 * 注意: Object.keys / スプレッド / JSON 化では詰めた項目が出てこないので、そういう使い方はしないこと
 */
const F_LINK = 1
const F_ONEWAY = 2
const F_BRIDGE = 4
const F_TUNNEL = 8
const F_SIM = 16
const F_INNER_SIGNAL = 32
const F_STOP_SIGN = 64
const F_NO_UTURN = 128

export class Edge {
  readonly id: number
  readonly from: number
  readonly to: number
  readonly lanes: number
  readonly width: number
  readonly limit: number
  readonly kind: RoadKind
  /** link / oneway / bridge / tunnel / sim / innerSignal / stopSign / noUturn のビット列 */
  private _flags = 0
  readonly next: number[]
  /** 前から入ってくるエッジ（シミュレーション用） */
  readonly prev: number[] = []
  /** 折れ線の点 */
  readonly xs: Float32Array
  readonly ys: Float32Array
  readonly zs: Float32Array
  /** 始点からの距離（各点） */
  readonly cum: Float32Array
  readonly length: number
  /** 外接円（ざっくりした範囲判定用） */
  readonly cx: number
  readonly cz: number
  readonly radius: number
  /** 逆向きの対応（0 = なし、正 = reverseId+1、負 = -(reverseOf+1)） */
  private _reverse = 0
  /** 信号の [signal, signalOffset, signalGreen, signalStart, signalGroup]（信号のあるエッジだけ） */
  private _signal: Float64Array | null = null
  /** [name, ref, dest]（どれかがあるエッジだけ） */
  private _label: [string, string, string] | null = null
  /** [noParking, noParkingTime, busLane, busTime, limitSrc]（どれかがあるエッジだけ） */
  private _regs: [number, [number, number] | undefined, number, [number, number] | undefined, number] | null = null
  /** [taperStart, taperEnd]（車線数が変わる首都高だけ） */
  private _taper: [{ side: number; amount: number } | null, { side: number; amount: number } | null] | null = null
  /** 終点の交差点で進めない先（指定方向外進行禁止・右左折禁止）と、その時間帯 */
  turnBans: { to: number; t?: [number, number] }[] = NO_TURN_BANS

  get link(): boolean {
    return (this._flags & F_LINK) !== 0
  }
  get oneway(): boolean {
    return (this._flags & F_ONEWAY) !== 0
  }
  get bridge(): boolean {
    return (this._flags & F_BRIDGE) !== 0
  }
  get tunnel(): boolean {
    return (this._flags & F_TUNNEL) !== 0
  }
  get name(): string {
    return this._label ? this._label[0] : ''
  }
  get ref(): string {
    return this._label ? this._label[1] : ''
  }
  /** 行き先（案内標識用。なければ空） */
  get dest(): string {
    return this._label ? this._label[2] : ''
  }
  /** 交通シミュレーションの対象か（一方通行の高速道路・ランプ、MOB が走る一般道） */
  get sim(): boolean {
    return (this._flags & F_SIM) !== 0
  }
  set sim(v: boolean) {
    this._flags = v ? this._flags | F_SIM : this._flags & ~F_SIM
  }
  /** 対面通行の道路を逆向きにたどるための「逆向きのエッジ」なら、元のエッジの番号（それ以外は -1） */
  get reverseOf(): number {
    return this._reverse < 0 ? -this._reverse - 1 : -1
  }
  set reverseOf(v: number) {
    this._reverse = v >= 0 ? -(v + 1) : 0
  }
  /** 対面通行の道路なら、逆向きのエッジの番号（それ以外は -1） */
  get reverseId(): number {
    return this._reverse > 0 ? this._reverse - 1 : -1
  }
  set reverseId(v: number) {
    this._reverse = v >= 0 ? v + 1 : 0
  }
  private signalPack(): Float64Array {
    return (this._signal ??= new Float64Array([-1, 0, 26, -1, -1]))
  }
  /** 終点の信号（-1 = なし、0 / 1 = どちらの向きの青に従うか） */
  get signal(): number {
    return this._signal ? this._signal[0] : -1
  }
  set signal(v: number) {
    this.signalPack()[0] = v
  }
  /** 信号の周期のずれ（秒） */
  get signalOffset(): number {
    return this._signal ? this._signal[1] : 0
  }
  set signalOffset(v: number) {
    this.signalPack()[1] = v
  }
  /** この向き（現示）の青の長さ（秒。幹線優先の配分で交差点ごとに決まる。assignSignalTiming） */
  get signalGreen(): number {
    return this._signal ? this._signal[2] : 26
  }
  set signalGreen(v: number) {
    this.signalPack()[2] = v
  }
  /** 周期の中でこの向きの青が始まる位置（秒。-1 = 未割当で、向き×半周期として扱う） */
  get signalStart(): number {
    return this._signal ? this._signal[3] : -1
  }
  set signalStart(v: number) {
    this.signalPack()[3] = v
  }
  /** 信号のある交差点のグループID（同じ交差点の進入エッジで共通。代表エッジの番号。信号なしは -1） */
  get signalGroup(): number {
    return this._signal ? this._signal[4] : -1
  }
  set signalGroup(v: number) {
    this.signalPack()[4] = v
  }
  /**
   * 終点の信号が交差点の「内側」にある（中央分離帯を渡る区間や、まとめて1つの交差点になる短いつなぎ）。
   * 入口の信号だけで制御するので、このエッジの signal は -1 になっている（markInnerSignals が決める）
   */
  get innerSignal(): boolean {
    return (this._flags & F_INNER_SIGNAL) !== 0
  }
  set innerSignal(v: boolean) {
    this._flags = v ? this._flags | F_INNER_SIGNAL : this._flags & ~F_INNER_SIGNAL
  }
  /** 終点で一時停止 */
  get stopSign(): boolean {
    return (this._flags & F_STOP_SIGN) !== 0
  }
  set stopSign(v: boolean) {
    this._flags = v ? this._flags | F_STOP_SIGN : this._flags & ~F_STOP_SIGN
  }
  /** 駐車禁止（1）・駐停車禁止（2） */
  get noParking(): number {
    return this._regs ? this._regs[0] : 0
  }
  get noParkingTime(): [number, number] | undefined {
    return this._regs ? this._regs[1] : undefined
  }
  /** 路線バス等専用（1）・優先（2）通行帯 */
  get busLane(): number {
    return this._regs ? this._regs[2] : 0
  }
  get busTime(): [number, number] | undefined {
    return this._regs ? this._regs[3] : undefined
  }
  get noUturn(): boolean {
    return (this._flags & F_NO_UTURN) !== 0
  }
  /** 制限速度の出どころ（0 = OSM か推定、1 = JARTIC の線、2 = JARTIC の区域） */
  get limitSrc(): number {
    return this._regs ? this._regs[4] : 0
  }
  /**
   * 車線数が変わる所で、車線が増える・減る側（首都高のみ。RoadNetwork.alignJunctions が決める）。
   * start は始点側で車線が増えてくる、end は終点側で車線が減っていく。
   * side = -1 左 / 1 右、amount = 増減する幅（m）。simOnly では初期化しない
   * （alignJunctions が実際にずらす数本にだけ後から付く）
   */
  get taperStart(): { side: number; amount: number } | null {
    return this._taper ? this._taper[0] : null
  }
  set taperStart(v: { side: number; amount: number } | null) {
    ;(this._taper ??= [null, null])[0] = v
  }
  get taperEnd(): { side: number; amount: number } | null {
    return this._taper ? this._taper[1] : null
  }
  set taperEnd(v: { side: number; amount: number } | null) {
    ;(this._taper ??= [null, null])[1] = v
  }

  constructor(d: EdgeData, simOnly = false) {
    this.id = d.id
    this.from = d.from
    this.to = d.to
    this.lanes = Math.max(1, d.lanes)
    this.width = d.width
    this.limit = d.limit
    this.kind = d.kind
    this._flags =
      (d.link ? F_LINK : 0) | (d.oneway ? F_ONEWAY : 0) | (d.bridge ? F_BRIDGE : 0) |
      (d.tunnel ? F_TUNNEL : 0) | (d.nu === 1 ? F_NO_UTURN : 0)
    // name / ref は simOnly でも持つ（交差点内側の信号判定 isDividedPair が同じ道路かを
    // 名前・路線番号で見るため）。dest と規制類は simOnly では持たない
    if (d.name || d.ref || (d.dest && !simOnly)) this._label = [d.name ?? '', d.ref ?? '', simOnly ? '' : (d.dest ?? '')]
    if (!simOnly && (d.np || d.npt || d.bus || d.bust || d.ls)) {
      this._regs = [d.np ?? 0, d.npt, d.bus ?? 0, d.bust, d.ls ?? 0]
    }
    this.next = d.next
    // カーブがカクカクしないよう、Catmull-Rom 曲線で点を密にする（元の点は通る）
    const raw = d.pts
    const rn = raw.length / 3
    let pts: number[] | Float32Array = raw
    if (rn >= 3 && d.kind === 'motorway') {
      const dense: number[] = []
      pts = dense
      const P = (i: number, c: number) => raw[Math.min(rn - 1, Math.max(0, i)) * 3 + c]
      for (let i = 0; i < rn - 1; i++) {
        const segLen = Math.hypot(P(i + 1, 0) - P(i, 0), P(i + 1, 2) - P(i, 2))
        const sub = Math.max(1, Math.min(8, Math.ceil(segLen / 4)))
        for (let j = 0; j < sub; j++) {
          const t = j / sub
          const t2 = t * t, t3 = t2 * t
          for (let c = 0; c < 3; c++) {
            const p0 = P(i - 1, c), p1 = P(i, c), p2 = P(i + 1, c), p3 = P(i + 2, c)
            let v =
              0.5 *
              (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
            if (c === 1) v = Math.min(Math.max(v, Math.min(p1, p2) - 0.25), Math.max(p1, p2) + 0.25)
            dense.push(v)
          }
        }
      }
      dense.push(raw[(rn - 1) * 3], raw[(rn - 1) * 3 + 1], raw[(rn - 1) * 3 + 2])
    }
    const n = pts.length / 3
    this.xs = allocF32(n)
    this.ys = allocF32(n)
    this.zs = allocF32(n)
    this.cum = allocF32(n)
    let len = 0
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2]
      this.xs[i] = x
      this.ys[i] = y
      this.zs[i] = z
      if (i > 0) len += Math.hypot(x - this.xs[i - 1], z - this.zs[i - 1])
      this.cum[i] = len
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z)
    }
    this.length = Math.max(len, 0.01)
    this.cx = (minX + maxX) / 2
    this.cz = (minZ + maxZ) / 2
    this.radius = Math.hypot(maxX - minX, maxZ - minZ) / 2
    if (this.oneway && this.kind === 'motorway') this.sim = true
  }

  /** 折れ線の点を、間が step 以下になるまで足す（形は変えない。shiftLateral でなめらかにずらすため） */
  subdivide(step: number): void {
    const xs: number[] = [], ys: number[] = [], zs: number[] = [], cum: number[] = []
    for (let i = 0; i < this.pointCount; i++) {
      const j = Math.min(i + 1, this.pointCount - 1)
      const n = Math.max(1, Math.ceil((this.cum[j] - this.cum[i]) / step))
      for (let k = 0; k < n; k++) {
        const u = k / n
        xs.push(this.xs[i] + (this.xs[j] - this.xs[i]) * u)
        ys.push(this.ys[i] + (this.ys[j] - this.ys[i]) * u)
        zs.push(this.zs[i] + (this.zs[j] - this.zs[i]) * u)
        cum.push(this.cum[i] + (this.cum[j] - this.cum[i]) * u)
      }
    }
    const self = this as unknown as { xs: Float32Array; ys: Float32Array; zs: Float32Array; cum: Float32Array }
    self.xs = Float32Array.from(xs)
    self.ys = Float32Array.from(ys)
    self.zs = Float32Array.from(zs)
    self.cum = Float32Array.from(cum)
  }

  /**
   * 中心線を横にずらす（JCT・IC や車線数の変わる所で、前後の道路と路面の端・車線の位置をそろえるため）。
   * off(s) は始点からの距離 s での右方向のずれ（m、左はマイナス）
   */
  shiftLateral(off: (s: number) => number): void {
    const n = this.pointCount
    const xs = this.xs, zs = this.zs
    const ox = Float32Array.from(xs), oz = Float32Array.from(zs)
    for (let i = 0; i < n; i++) {
      const o = off(this.cum[i])
      if (o === 0) continue
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
      const tx = ox[b] - ox[a], tz = oz[b] - oz[a]
      const tl = Math.hypot(tx, tz) || 1
      xs[i] = ox[i] - (tz / tl) * o
      zs[i] = oz[i] + (tx / tl) * o
    }
    // 長さ・範囲を測り直す
    const self = this as unknown as { length: number; cx: number; cz: number; radius: number }
    let len = 0
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < n; i++) {
      if (i > 0) len += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1])
      this.cum[i] = len
      minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i])
      minZ = Math.min(minZ, zs[i]); maxZ = Math.max(maxZ, zs[i])
    }
    self.length = Math.max(len, 0.01)
    self.cx = (minX + maxX) / 2
    self.cz = (minZ + maxZ) / 2
    self.radius = Math.hypot(maxX - minX, maxZ - minZ) / 2
  }

  /** 終点から edge へ進むのが禁止されているか（時刻 hour は 0〜24） */
  banned(to: number, hour: number): boolean {
    for (const b of this.turnBans) if (b.to === to && inTime(b.t, hour)) return true
    return false
  }

  /** この向きに走れる車線の数（対面通行は片側の車線数） */
  get simLanes(): number {
    return this.oneway ? this.lanes : Math.max(1, Math.round(this.lanes / 2))
  }

  get pointCount(): number {
    return this.xs.length
  }
  /** i 番目の点の x / z（サーバーの道路網イメージでは subarray を作らずに読める） */
  px(i: number): number {
    return this.xs[i]
  }
  pz(i: number): number {
    return this.zs[i]
  }

  /** 距離 s が何番目の区間にあるか（二分探索） */
  segmentAt(s: number): number {
    const cum = this.cum
    let lo = 0, hi = cum.length - 2
    if (s <= 0) return 0
    if (s >= cum[hi + 1]) return hi
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cum[mid] <= s) lo = mid
      else hi = mid - 1
    }
    return lo
  }
}

/** sample() の結果を入れる入れ物（毎フレームの new を避けるため使い回す） */
export interface Sample {
  x: number
  y: number
  z: number
  /** 進行方向（単位ベクトル） */
  dx: number
  dz: number
  /** 勾配（上りがプラス） */
  grade: number
}

export function createSample(): Sample {
  return { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
}

/** MOB が主に走る道路（生活道路・施設内の道には、ほかに行き先がないときだけ入る） */
export const MAJOR_KINDS: RoadKind[] = ['trunk', 'primary', 'secondary', 'tertiary']

/** 時刻（0〜24の小数）が、規制の時間帯 [800, 2000] に入っているか（夜をまたぐ時間帯にも対応） */
export function inTime(t: [number, number] | undefined, hour: number): boolean {
  if (!t) return true
  const hm = Math.floor(hour) * 100 + Math.floor((hour % 1) * 60)
  return t[0] <= t[1] ? hm >= t[0] && hm < t[1] : hm >= t[0] || hm < t[1]
}

/** 曲がり方（S = 直進、L = 左折、R = 右折、U = Uターン）。from の終点から to へ進むとき */
export function turnType(from: Edge, to: Edge): 'S' | 'L' | 'R' | 'U' {
  const m = from.pointCount - 1
  const fx = from.xs[m] - from.xs[m - 1], fz = from.zs[m] - from.zs[m - 1]
  // to の 20m 先までの向き
  const k = Math.min(to.segmentAt(Math.min(20, to.length)) + 1, to.pointCount - 1)
  const tx = to.xs[k] - to.xs[0], tz = to.zs[k] - to.zs[0]
  // 角度そのものは要らないので atan2 を使わず cos で判定する
  // （経路探索で隣接エッジごとに呼ばれるため。|角度| < 0.6 ⇔ cos > cos(0.6)、
  // |角度| > 2.6 ⇔ cos < cos(2.6)。左右は外積の符号で決まる）
  const fl = Math.sqrt(fx * fx + fz * fz)
  const tl = Math.sqrt(tx * tx + tz * tz)
  if (fl === 0 || tl === 0) return 'S'
  const cos = (fx * tx + fz * tz) / (fl * tl)
  if (cos > 0.8253356149096782) return 'S' // cos(0.6)
  if (cos < -0.8568887533685471) return 'U' // cos(2.6)
  return fx * tz - fz * tx < 0 ? 'L' : 'R'
}

/**
 * 信号の周期（秒）。向き 0 の青 → 黄4（東京都の基本）→ 全赤2 → 向き 1 の青 → 黄4 → 全赤2。
 * 青の配分は交差点ごとに幹線優先で決める（assignSignalTiming）。青の合計は
 * 64 - 2×(4+2) = 52秒で、等分なら各26秒。従道路側にも最低限の青を残し、
 * 幹線側も青が長くなりすぎないよう上下限を付ける
 */
export const SIGNAL_CYCLE = 64
const CYCLE_IS_POW2 = (SIGNAL_CYCLE & (SIGNAL_CYCLE - 1)) === 0
/**
 * 時刻や位相を 0 以上 SIGNAL_CYCLE 未満へ折り返す。((x % 周期) + 周期) % 周期 と同じ値を返す。
 * 倍精度の % は1回数十nsかかり、信号の色は毎tick何万回も計算するため、周期が2のべき乗の間は
 * 割り算（2のべき乗なので誤差が出ない）と引き算で求める
 */
export function wrapSignalCycle(x: number): number {
  if (!CYCLE_IS_POW2) return ((x % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
  const r = x - Math.trunc(x / SIGNAL_CYCLE) * SIGNAL_CYCLE + SIGNAL_CYCLE
  return r < SIGNAL_CYCLE ? r : r < 2 * SIGNAL_CYCLE ? r - SIGNAL_CYCLE : 0
}
/** 青の配分の下限（秒。従道路側が永久に待たされないため） */
export const SIGNAL_GREEN_MIN = 14
/** 青の配分の上限（秒） */
export const SIGNAL_GREEN_MAX = 38
/** 黄＋全赤（秒。現示の切り替えにかかる時間） */
export const SIGNAL_CHANGE_TIME = 6
/** 連動制御の対象にする信号間の距離の上限（m。これ以内の連続した信号は青の波でつなぐ） */
export const SIGNAL_LINK_MAX_M = 200
/**
 * 信号位相の正準化。位相0は東西に近い軸、位相1は南北に近い軸とする。
 * 以前は交差点で一番車線の多い進入路を位相0にしていたが、走行中の
 * タイル追加では進入路が揃う前にグループができ、後から来た進入路で
 * 位相が全域構築（サーバー）と逆転しうる。軸だけで決めれば、どの順で
 * タイルが常駐しても同じ位相になり、見えている信号の色も急に変わらない。
 * 青の長さは従来どおり道路の格で配分するので、幹線が南北でも青は長い。
 */
export function signalPhaseForAngle(angle: number): 0 | 1 {
  return Math.abs(Math.cos(angle)) >= Math.abs(Math.sin(angle)) ? 0 : 1
}

/**
 * 道路種別の交通量の重み（国道・都道・その他）。
 * スポーン・経路選択・密度配分・信号の青配分で共通に使う（以前は場所ごとに
 * ばらばらで、国道と都道が無差別だったため、延長の長い区道幹線へ車が薄く
 * 広がり、幹線が思ったほど混まなかった）。trunk = 主要国道、primary = 国道・
 * 主要都道、secondary = 都道、tertiary = 区道幹線
 */
export function roadKindWeight(kind: RoadKind): number {
  switch (kind) {
    case 'trunk': return 4
    case 'primary': return 3
    case 'secondary': return 1.8
    case 'tertiary': return 0.7
    case 'motorway': return 4
    case 'residential': return 0.15
    case 'service': return 0.05
    default: return 0.3
  }
}
/** 中央分離帯を渡る区間とみなす長さの上限（m。分離帯 25m ＋ 上下線の車道の半分ずつ） */
const INNER_CROSS_MAX = 45
/** 1つの交差点の中の短いつなぎとみなす長さの上限（m。junctions.ts の JUNCTION_MERGE と同じ） */
const INNER_LINK_MAX = 20
/** 信号を外した区間がまっすぐ続いてよい長さの上限（m） */
const INNER_RUN_MAX = 60
/** 中央分離帯とみなす、上下線の車道の端どうしのすき間の上限（m） */
export const MEDIAN_GAP_MAX = 25

/**
 * 2本の一方通行が、上下線の分かれた1本の道路か（gap = 車道の端どうしのすき間）。
 * 向きの確認は呼び出し側で行う。隣の街区の一方通行どうし（銀座など）と区別するため、
 * 種類が同じで、名前か路線番号も同じものだけを認める（どちらも無名なら、すき間が 12m 以内のとき）
 */
export function isDividedPair(a: Edge, b: Edge, gap: number): boolean {
  if (gap > MEDIAN_GAP_MAX || a.kind !== b.kind) return false
  if (a.name && b.name) return a.name === b.name || (a.ref !== '' && a.ref === b.ref)
  if (a.ref && b.ref) return a.ref === b.ref
  return gap <= 12
}
export const SIGNAL_GREEN = 26
export const SIGNAL_YELLOW = 4
const GREEN = SIGNAL_GREEN
const YELLOW = SIGNAL_YELLOW

/** この向きの青が周期の中で始まる位置（秒） */
export function signalStartOf(edge: Edge): number {
  return edge.signalStart >= 0 ? edge.signalStart : edge.signal === 1 ? SIGNAL_CYCLE / 2 : 0
}

/** 信号の色（0 = 青、1 = 黄、2 = 赤） */
export function signalState(edge: Edge, time: number): 0 | 1 | 2 {
  return signalPhaseShifted(edge, time, 0).state
}

/** 信号の色と、その色があと何秒続くか（自動運転が黄信号の手前で止まるか判断するのに使う） */
export function signalPhase(edge: Edge, time: number): { state: 0 | 1 | 2; remain: number } {
  return signalPhaseShifted(edge, time, 0)
}

/** 周期のずれを shift 秒ずらしたときの信号の色と残り時間（信号優先制御で位相をずらした交差点用） */
export function signalPhaseShifted(edge: Edge, time: number, shift: number): { state: 0 | 1 | 2; remain: number } {
  if (edge.signal < 0) return { state: 0, remain: Infinity }
  const t = wrapSignalCycle(time + edge.signalOffset + shift)
  // 青の開始位置からの経過。配分で青の長さが向きごとに違う
  const local = wrapSignalCycle(t - signalStartOf(edge))
  const green = edge.signalGreen > 0 ? edge.signalGreen : GREEN
  if (local < green) return { state: 0, remain: green - local }
  if (local < green + YELLOW) return { state: 1, remain: green + YELLOW - local }
  return { state: 2, remain: SIGNAL_CYCLE - local }
}

export interface RoadNetworkOptions {
  /**
   * 交通シミュレーション専用（サーバーとオフラインWorker用）。
   * 表示・案内・違反判定にしか使わないフィールド（dest・駐車禁止・バスレーン・
   * 転回禁止・制限速度の出どころ・テーパー）を持たず、構築後に信号・一時停止の
   * 割り当て元である points も捨てる。信号の付き方・中心線のずらし・つながりは
   * 通常構築と同一で、MOB の挙動は変わらない（tools/test-sim-network-compact.ts）。
   * 構築後に compactForSimulation() で型付き配列CSRへ詰め替えると常駐が大きく減る
   */
  simOnly?: boolean
  /**
   * 近傍タイルだけの部分構築（タイル遅延読み込み）。
   * edges / allEdges には常駐分だけが入り、IDは全域IDのまま（添字とは一致しない）。
   * IDで引く場合は edgeById / allEdgeById を使うこと。常駐外を指す next は
   * そのまま残る（粗い全体グラフでつながる先もあるため）ので、たどる側は
   * allEdgeById が undefined を返したら止まること
   */
  partial?: boolean
  /** 全域のエッジ数（部分構築時のID容量。省略時は常駐分の最大ID+1） */
  totalEdges?: number
  /** 全域の有向エッジ数（逆向き含む。部分構築時のID容量） */
  totalAllEdges?: number
  /**
   * 部分構築時の中心と、交差点形状・索引を計算する半径（m）。
   * 粗い全体グラフは全域分が常駐するが、交差点形状（junctionsOf）は
   * 中心からこの半径内だけ計算する。地域再読み込み（中心から3,000m）より
   * 先に画面へ出る範囲＋表示半径を覆えば足り、遠方は再読み込み時に
   * 新しい中心で計算し直される。省略時は全域計算（サーバー・全域構築）
   */
  focus?: { x: number; z: number; radius: number }
}

/** compactForSimulation() の結果（計測・ログ用） */
export interface SimCompactStats {
  /** 詰め替えたエッジ数（allEdges） */
  edges: number
  /** 折れ線の総点数 */
  points: number
  /** CSR 型付き配列の合計バイト数（フライウェイトのオブジェクト分は含まない） */
  csrBytes: number
}

/** addEdges / addEdgesSteps の結果 */
export interface AddEdgesResult {
  /** 新しく常駐した元のエッジ（edges 側） */
  added: Edge[]
  /** 新しく常駐した一般道エッジ（逆向き含む） */
  addedGround: Edge[]
  /** 触れたノード（つながり・信号を局所再計算した範囲） */
  touchedNodes: Set<number>
}

export class RoadNetwork {
  /** 道路（network.json のまま） */
  readonly edges: Edge[]
  /** edges ＋ 対面通行の道路の逆向き（MOB 用。番号は edges の続き） */
  readonly allEdges: Edge[]
  readonly points: PointData[]
  /** 首都高の MOB が走るエッジ */
  readonly simEdges: Edge[]
  /** 一般道のエッジ（向きごと。生活道路・施設内の道も含む） */
  readonly groundEdges: Edge[]
  /** 当てはめられた方向規制の数 */
  turnRulesApplied = 0
  /** 信号の統計（交差点数・200m連動のつながり数。検証・計測用） */
  signalStats = { groups: 0, linkedLinks: 0 }
  private readonly simOnly: boolean
  protected compactStats: SimCompactStats | null = null
  /** 部分構築（近傍タイルだけ）か */
  readonly partial: boolean
  /** エッジIDの容量（ID添字の型付き配列を確保する側用。全域構築では edges.length と同じ） */
  readonly edgeIdCapacity: number
  /** 有向エッジIDの容量（逆向き含む） */
  readonly allEdgeIdCapacity: number
  /** 部分構築時の計算中心・半径（交差点形状などの近傍限定用。省略時は null＝全域） */
  focus: { x: number; z: number; radius: number } | null
  private edgeMap: Map<number, Edge> | null = null
  private allEdgeMap: Map<number, Edge> | null = null
  /**
   * edges / allEdges が ID 昇順か。昇順なら edgeById / allEdgeById は
   * 二分探索で引き、ID→Edge の Map（部分構築では常駐分でも数十MB級）を
   * 作らない。タイル追加で順序が崩れたら Map 方式へ戻る
   */
  private edgesSorted = false
  private allEdgesSorted = false
  /**
   * 方向規制（部分構築のときだけ保持する。走行中のタイル追加で、新しく
   * 常駐したエッジへ規制を当て直すために要る。全域構築では構築後に捨てる）
   */
  private turnsData: TurnData[] = []
  /** ノード→そこに触れる一般道エッジ（タイル追加・破棄の局所再計算用。初回追加時に作る） */
  private nodeGround: Map<number, Edge[]> | null = null
  /** 一般道エッジの終点の格子（信号・一時停止・方向規制の局所割当用。初回追加時に作る） */
  private endGrid: Map<number, Edge[]> | null = null
  private pointsGrid: Map<number, PointData[]> | null = null
  private turnsGrid: Map<number, TurnData[]> | null = null

  constructor(data: NetworkData, opts?: RoadNetworkOptions) {
    this.simOnly = opts?.simOnly === true
    this.partial = opts?.partial === true
    this.focus = opts?.focus ?? null
    // 逆向きIDの焼き込み（タイル分割データ）。構築後半まで data を抱えないよう先に写す
    const revOf = new Map<number, number>()
    let maxEdgeId = -1
    let maxAllId = -1
    for (const e of data.edges) {
      if (e.id > maxEdgeId) maxEdgeId = e.id
      if (e.rev !== undefined) {
        revOf.set(e.id, e.rev)
        if (e.rev > maxAllId) maxAllId = e.rev
      }
    }
    this.edges = data.edges.map((e) => new Edge(e, this.simOnly))
    this.edgesSorted = isIdSorted(this.edges)
    this.points = data.points
    const turns = data.turns
    // 部分構築では走行中にタイルを追加する（addEdges）ため方向規制を保持する。
    // 粗グラフには全域分の turns が入っている前提（networkTiles.ts）
    if (this.partial && turns) this.turnsData = turns
    // ここから先は data（復号直後の EdgeData 約46万件と折れ線。23区全域で200MB級）を
    // 参照しない。逆向きエッジも元の Edge から作るので、構築の後半（逆向き生成・信号割当の
    // 一時 Map が膨らむ所）と復号データが重ならず、構築ピークが平らになる。
    // 呼び出し側も構築後に data を持ち続けないこと（decodeNetwork の戻り値を直接渡す形が前提）
    for (const e of this.edges) {
      for (const n of e.next) {
        const t = this.edges[n]?.id === n ? this.edges[n] : this.edgeById(n)
        if (t) t.prev.push(e.id)
      }
    }
    this.alignJunctions()
    this.alignRamps()
    this.simEdges = this.edges.filter((e) => e.sim)
    this.allEdges = [...this.edges]
    this.groundEdges = this.buildGround(turns, revOf)
    // つながり（next・prev）を必要な長さちょうどの配列に詰め直す。push で伸ばした配列は
    // 余分な容量を持ったままで、80万本ぶんだと next・prev だけで約300MBになっていた。
    // 空の配列は1つを共有する（作り終えた後で push する所はない）
    const EMPTY: number[] = []
    for (const e of this.allEdges) {
      const w = e as unknown as { next: number[]; prev: number[] }
      w.next = e.next.length ? e.next.slice() : EMPTY
      w.prev = e.prev.length ? e.prev.slice() : EMPTY
    }
    this.edgeIdCapacity = Math.max(opts?.totalEdges ?? 0, maxEdgeId + 1, this.edges.length)
    this.allEdgeIdCapacity = Math.max(
      opts?.totalAllEdges ?? 0,
      maxAllId + 1,
      maxEdgeId + 1,
      this.allEdges.length,
    )
    this.allEdgesSorted = isIdSorted(this.allEdges)
    // 昇順なら二分探索で引けるので、構築中に作られた ID Map は捨てる
    if (this.edgesSorted) this.edgeMap = null
    if (this.allEdgesSorted) this.allEdgeMap = null
    // simOnly では信号・一時停止の割り当てが終わった points（交差点名等）を常駐させない
    if (this.simOnly) (this as { points: PointData[] }).points = []
  }

  /** 道路の本数（edges.length。サーバーの道路網イメージでは配列を作らずに答える） */
  get edgeCount(): number {
    return this.edges.length
  }
  /** 有向エッジの本数（allEdges.length） */
  get allEdgeCount(): number {
    return this.allEdges.length
  }

  /**
   * 有向エッジを allEdges の並び順に1本ずつ渡す。渡したエッジを呼び出しの外で保持しないこと
   * （サーバーの道路網イメージ simnet/ では、使い回しの読み取り口を渡すため）
   */
  eachEdge(fn: (e: Edge) => void): void {
    for (const e of this.allEdges) fn(e)
  }

  /** 首都高の MOB が走るエッジ（simEdges）・一般道のエッジ（groundEdges）を並び順に渡す */
  eachSimEdge(fn: (e: Edge) => void): void {
    for (const e of this.simEdges) fn(e)
  }
  eachGroundEdge(fn: (e: Edge) => void): void {
    for (const e of this.groundEdges) fn(e)
  }

  /** 信号のある有向エッジを番号順に渡す（渡したエッジは保持してよい） */
  eachSignalEdge(fn: (e: Edge) => void): void {
    for (const e of this.allEdges) if (e.signal >= 0) fn(e)
  }

  /** nodes のどれかにつながる道路（edges 側）を並び順に渡す（markInnerSignals 用） */
  protected eachEdgeTouching(nodes: ReadonlySet<number>, fn: (e: Edge) => void): void {
    for (const e of this.edges) if (nodes.has(e.from) || nodes.has(e.to)) fn(e)
  }

  /** 全域IDでエッジを引く（部分構築では常駐外は undefined） */
  edgeById(id: number): Edge | undefined {
    const direct = this.edges[id]
    if (direct?.id === id) return direct
    if (this.edgesSorted) return findByIdSorted(this.edges, id)
    this.edgeMap ??= new Map(this.edges.map((e) => [e.id, e]))
    return this.edgeMap.get(id)
  }

  /** 全域IDで有向エッジ（逆向き含む）を引く（部分構築では常駐外は undefined） */
  allEdgeById(id: number): Edge | undefined {
    const direct = this.allEdges[id]
    if (direct?.id === id) return direct
    if (this.allEdgesSorted) return findByIdSorted(this.allEdges, id)
    this.allEdgeMap ??= new Map(this.allEdges.map((e) => [e.id, e]))
    return this.allEdgeMap.get(id)
  }

  /**
   * 全属性保持のクライアント向け CSR（ChunkedRoadCsr）へ詰め替えた写しを作る。
   * compactForSimulation と違い name / ref / dest・規制・テーパー・転回禁止も保持する。
   * この RoadNetwork 自体は変更しない。常駐を減らすには、詰め替え後に
   * 呼び出し側が RoadNetwork への参照を捨て、以降は CSR の
   * viewById / sampleById / route / チャンク破棄で扱うこと
   * （接続手順は docs/r2-muse-csr.md）。
   * chunkSize は1チャンクのエッジ数。タイル単位で常駐管理する場合は
   * 部分構築した RoadNetwork ごとに呼んでチャンクを取り出す形が基本。
   */
  toChunkedCsr(chunkSize = 65536): ChunkedRoadCsr {
    return buildChunkedFromEdges(this.allEdges, chunkSize)
  }

  /**
   * 走行中のタイル追加（連続走行化）。部分構築の常駐へ、新しく読み込んだ
   * タイルのエッジだけを足す。既に常駐しているエッジ（粗グラフ分など）は
   * 全域IDで除去する。逆向きエッジ・つながり（next / prev）・信号・
   * 一時停止・方向規制は、触れたノードの周辺だけ局所再計算する。
   *
   * 既存エッジの信号位相は変えない（見えている信号の色が急に変わらない
   * ため）。新しく付く信号は近くの既存グループへ寄せ、無ければ
   * buildGround と同じ決め方（ノードのハッシュで周期のずれ、格で青配分）
   * で新しいグループを作る。連動制御（青の波）は、既存グループから
   * 伝播できる場合だけ合わせる。部分構築の境界付近で全域構築と
   * 派生属性が完全には一致しない点は従来の部分構築と同じ前提。
   *
   * ジェネレータ版は数千本ごとに yield するので、呼び出し側が
   * 1フレームの予算で少しずつ進められる（走行を止めない）。
   * 途中で止めた状態では常駐が中途半端になるため、必ず最後まで回すこと。
   */
  *addEdgesSteps(data: NetworkData): Generator<void, AddEdgesResult, void> {
    const added: Edge[] = []
    const addedGround: Edge[] = []
    const touched = new Set<number>()
    if (this.compactStats) return { added, addedGround, touchedNodes: touched }
    this.ensureStreamIndexes()
    // ---- 1. エッジ本体（常駐済みは除去） ----
    const fresh: EdgeData[] = []
    for (const d of data.edges) if (!this.edgeById(d.id)) fresh.push(d)
    // 末尾追加で ID 昇順が崩れるため、以降の ID 引きは Map 方式に戻す
    // （Map は必要になった時点で現在の常駐分から作り、追加分は下で追随させる）
    if (fresh.length) {
      this.edgesSorted = false
      this.allEdgesSorted = false
    }
    for (let i = 0; i < fresh.length; i++) {
      const e = new Edge(fresh[i], this.simOnly)
      added.push(e)
      this.edges.push(e)
      this.allEdges.push(e)
      this.edgeMap?.set(e.id, e)
      this.allEdgeMap?.set(e.id, e)
      if (e.sim) this.simEdges.push(e)
      if (i % 500 === 499) yield
    }
    // 高速（粗グラフに全域分が常駐する前提なので通常は来ない）の prev を
    // データの next から引く。一般道のつながりは下の局所再計算で作る
    let scan = 0
    for (const e of added) {
      if (++scan % 1000 === 0) yield
      for (const n of e.next) {
        const t = this.allEdgeById(n)
        if (t && !t.prev.includes(e.id)) (t as { prev: number[] }).prev = [...t.prev, e.id]
      }
    }
    // ---- 2. 逆向きエッジと一般道の登録 ----
    const revOf = new Map<number, number>()
    for (const d of fresh) if (d.rev !== undefined) revOf.set(d.id, d.rev)
    for (let i = 0; i < added.length; i++) {
      const e = added[i]
      if (e.kind === 'motorway' || e.length < 1) continue
      e.sim = true
      this.simEdges.push(e)
      this.groundEdges.push(e)
      addedGround.push(e)
      this.registerGround(e)
      touched.add(e.from).add(e.to)
      if (!e.oneway) {
        const n = e.pointCount
        const pts = new Float32Array(n * 3)
        for (let a = 0, j = n - 1; j >= 0; a += 3, j--) {
          pts[a] = e.xs[j]
          pts[a + 1] = e.ys[j]
          pts[a + 2] = e.zs[j]
        }
        const r = new Edge({
          id: revOf.get(e.id) ?? this.allEdges.length, from: e.to, to: e.from, pts,
          lanes: e.lanes, width: e.width, limit: e.limit, kind: e.kind,
          link: e.link, oneway: e.oneway, bridge: e.bridge, tunnel: e.tunnel,
          name: e.name || undefined, ref: e.ref || undefined, dest: e.dest || undefined,
          ls: (e.limitSrc || undefined) as 1 | 2 | undefined,
          np: (e.noParking || undefined) as 1 | 2 | undefined, npt: e.noParkingTime,
          bus: (e.busLane || undefined) as 1 | 2 | undefined, bust: e.busTime,
          nu: e.noUturn ? 1 : undefined,
          next: [],
        }, this.simOnly)
        r.reverseOf = e.id
        r.sim = true
        e.reverseId = r.id
        this.allEdges.push(r)
        this.groundEdges.push(r)
        addedGround.push(r)
        this.allEdgeMap?.set(r.id, r)
        this.registerGround(r)
      }
      if (i % 500 === 499) yield
    }
    // ---- 3. 触れたノードのつながりを局所再計算 ----
    yield* this.relinkNodesSteps(touched)
    yield
    // ---- 4. 信号・一時停止・方向規制（新しく常駐した分だけ） ----
    yield* this.assignSignalsLocalSteps(addedGround, touched)
    yield
    yield* this.assignStopAndTurnsLocalSteps(addedGround, touched)
    yield
    // 交差点の内側の信号を外す（新しい短い区間だけ。既存は変えない）
    this.markInnerSignals(addedGround)
    return { added, addedGround, touchedNodes: touched }
  }

  /** addEdgesSteps を最後まで回す同期版（テスト・ジャンプ先の準備用） */
  addEdges(data: NetworkData): AddEdgesResult {
    const gen = this.addEdgesSteps(data)
    let r = gen.next()
    while (!r.done) r = gen.next()
    return r.value
  }

  /**
   * 常駐からエッジを破棄する（遠ざかった詳細タイル分。連続走行化）。
   * ids は元のエッジ（edges 側）の全域ID。逆向きも一緒に消える。
   * 触れたノードのつながりは局所再計算する。ナビ経路など Edge オブジェクト
   * 自体を保持している側は、幾何が同じなのでそのまま使える（ID引きだけ
   * undefined になる）。粗グラフ分を渡さないこと（呼び出し側で守る）。
   */
  evictEdges(ids: ReadonlySet<number>): { removed: Edge[]; removedGround: Edge[] } {
    const removed: Edge[] = []
    const removedGround: Edge[] = []
    if (!ids.size || this.compactStats) return { removed, removedGround }
    this.ensureStreamIndexes()
    const touched = new Set<number>()
    const dropAll = new Set<number>()
    for (const id of ids) {
      const e = this.edgeById(id)
      if (!e) continue
      removed.push(e)
      dropAll.add(e.id)
      if (e.reverseId >= 0) dropAll.add(e.reverseId)
      touched.add(e.from).add(e.to)
    }
    if (!removed.length) return { removed, removedGround }
    for (const e of this.groundEdges) if (dropAll.has(e.id)) removedGround.push(e)
    const keep = <T extends Edge>(list: T[]): T[] => list.filter((e) => !dropAll.has(e.id))
    const w = this as unknown as { edges: Edge[]; allEdges: Edge[]; simEdges: Edge[]; groundEdges: Edge[] }
    w.edges = keep(this.edges)
    w.allEdges = keep(this.allEdges)
    w.simEdges = keep(this.simEdges)
    w.groundEdges = keep(this.groundEdges)
    for (const id of dropAll) {
      this.edgeMap?.delete(id)
      this.allEdgeMap?.delete(id)
    }
    for (const e of removedGround) this.unregisterGround(e)
    const relink = this.relinkNodesSteps(touched)
    let rr = relink.next()
    while (!rr.done) rr = relink.next()
    return { removed, removedGround }
  }

  /** タイル追加・破棄に要る索引（ノード・終点・点・方向規制）を一度だけ作る */
  private ensureStreamIndexes(): void {
    if (this.nodeGround) return
    this.nodeGround = new Map()
    this.endGrid = new Map()
    for (const e of this.groundEdges) this.registerGround(e)
    const CELL = 20
    const key = (x: number, z: number) =>
      (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
    this.pointsGrid = new Map()
    for (const p of this.points) {
      const k = key(p.x, p.z)
      const l = this.pointsGrid.get(k)
      if (l) l.push(p)
      else this.pointsGrid.set(k, [p])
    }
    this.turnsGrid = new Map()
    for (const t of this.turnsData) {
      const k = key(t.x, t.z)
      const l = this.turnsGrid.get(k)
      if (l) l.push(t)
      else this.turnsGrid.set(k, [t])
    }
  }

  private registerGround(e: Edge): void {
    const ng = this.nodeGround!
    for (const n of [e.from, e.to]) {
      const l = ng.get(n)
      if (l) {
        if (!l.includes(e)) l.push(e)
      } else ng.set(n, [e])
    }
    const m = e.pointCount - 1
    const k = (Math.floor(e.xs[m] / 20) + 32768) * 65536 + (Math.floor(e.zs[m] / 20) + 32768)
    const l = this.endGrid!.get(k)
    if (l) {
      if (!l.includes(e)) l.push(e)
    } else this.endGrid!.set(k, [e])
  }

  private unregisterGround(e: Edge): void {
    const ng = this.nodeGround!
    for (const n of [e.from, e.to]) {
      const l = ng.get(n)
      if (!l) continue
      const i = l.indexOf(e)
      if (i >= 0) l.splice(i, 1)
      if (!l.length) ng.delete(n)
    }
    const m = e.pointCount - 1
    const k = (Math.floor(e.xs[m] / 20) + 32768) * 65536 + (Math.floor(e.zs[m] / 20) + 32768)
    const l = this.endGrid!.get(k)
    if (l) {
      const i = l.indexOf(e)
      if (i >= 0) l.splice(i, 1)
      if (!l.length) this.endGrid!.delete(k)
    }
  }

  /**
   * ノードごとに一般道のつながり（next / prev）を引き直す。
   * Uターンはほかに行き先がないときだけ（buildGround と同じ規則）。
   * 高速側から来る prev（ランプ等）は残す。
   */
  private *relinkNodesSteps(nodes: ReadonlySet<number>): Generator<void, void, void> {
    const ng = this.nodeGround!
    let scan = 0
    for (const node of nodes) {
      if (++scan % 500 === 0) yield
      const incident = ng.get(node) ?? []
      const incoming = incident.filter((e) => e.to === node)
      const outgoing = incident.filter((e) => e.from === node)
      for (const e of incoming) {
        let noUCount = 0
        for (const c of outgoing) if (c.to !== e.from || c.from !== e.to) noUCount++
        const next: number[] = []
        for (const c of outgoing) {
          if (c === e) continue
          if (noUCount > 0 && c.to === e.from && c.from === e.to) continue
          next.push(c.id)
        }
        ;(e as unknown as { next: number[] }).next = next
      }
      for (const c of outgoing) {
        const prev: number[] = []
        // 高速（motorway）から入ってくる prev は一般道の再計算で消さない
        for (const id of c.prev) {
          const p = this.allEdgeById(id)
          if (p && p.kind === 'motorway') prev.push(id)
        }
        for (const e of incoming) if (e.next.includes(c.id)) prev.push(e.id)
        ;(c as unknown as { prev: number[] }).prev = prev
      }
    }
  }

  /** 点 (x, z) の近く（半径 r）にある信号・一時停止の点 */
  private pointsNear(x: number, z: number, kind: PointData['kind'], r: number): PointData[] {
    const CELL = 20
    const span = Math.ceil(r / CELL)
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL)
    const out: PointData[] = []
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const k = (gx + dx + 32768) * 65536 + (gz + dz + 32768)
        for (const p of this.pointsGrid!.get(k) ?? []) {
          if (p.kind === kind && Math.hypot(p.x - x, p.z - z) < r) out.push(p)
        }
      }
    }
    return out
  }

  /** 終点が (x, z) から半径 r 以内にある一般道エッジ */
  private endsNear(x: number, z: number, r: number): Edge[] {
    const CELL = 20
    const span = Math.ceil(r / CELL)
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL)
    const out: Edge[] = []
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const k = (gx + dx + 32768) * 65536 + (gz + dz + 32768)
        for (const e of this.endGrid!.get(k) ?? []) {
          const n = e.pointCount - 1
          if (Math.hypot(e.xs[n] - x, e.zs[n] - z) < r) out.push(e)
        }
      }
    }
    return out
  }

  /**
   * 新しく常駐した一般道エッジへ信号を割り当てる（局所版 buildGround）。
   * 既存エッジの位相・周期のずれ・青配分は変えない。
   */
  private *assignSignalsLocalSteps(
    addedGround: Edge[],
    touched: ReadonlySet<number>,
  ): Generator<void, void, void> {
    if (!addedGround.length) return
    const addedSet = new Set(addedGround)
    const angle = (e: Edge) => {
      const m = e.pointCount - 1
      return Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
    }
    const totalGreen = SIGNAL_CYCLE - 2 * SIGNAL_CHANGE_TIME
    /** 既存の信号グループへ寄せる（位相は向きで決め、ずれ・青・開始はグループの値） */
    const joinGroup = (e: Edge, ref: Edge): void => {
      const phase = signalPhaseForAngle(angle(e))
      const green0 = ref.signal === 0 ? ref.signalGreen : totalGreen - ref.signalGreen
      e.signal = phase
      e.signalOffset = ref.signalOffset
      e.signalGroup = ref.signalGroup
      e.signalGreen = phase === 0 ? green0 : totalGreen - green0
      e.signalStart = phase === 0 ? 0 : green0 + SIGNAL_CHANGE_TIME
    }
    // ノード単位: 信号の点がノードから 14m 以内にある交差点
    const assigned = new Set<Edge>()
    const newGroups = new Map<number, Edge[]>()
    let scan = 0
    for (const node of touched) {
      if (++scan % 250 === 0) yield
      const incident = this.nodeGround!.get(node) ?? []
      const incoming = incident.filter((e) => e.to === node)
      const fresh = incoming.filter((e) => addedSet.has(e))
      if (!fresh.length || !incoming.length) continue
      const last = incoming[0]
      const n = last.pointCount - 1
      const x = last.xs[n], z = last.zs[n]
      if (!this.pointsNear(x, z, 'traffic_signals', 14).length) continue
      const existing = incoming.find((e) => !addedSet.has(e) && e.signal >= 0)
        ?? this.endsNear(x, z, 45).find((e) => !addedSet.has(e) && e.signal >= 0)
      if (existing) {
        for (const e of fresh) {
          joinGroup(e, existing)
          assigned.add(e)
        }
        continue
      }
      // 新しいグループ。位相は軸の正準化で決める（進入路の揃い方に依らない）
      const offset = ((Math.imul(node | 0, 2654435761) >>> 0) % 1000) / 1000 * SIGNAL_CYCLE
      const groupId = Math.min(...incoming.map((e) => e.id))
      const score: [number, number] = [0, 0]
      for (const e of incoming) {
        const phase = signalPhaseForAngle(angle(e))
        score[phase] = Math.max(score[phase], roadKindWeight(e.kind) * e.simLanes)
      }
      const [s0, s1] = score
      let green0 = s0 > 0 && s1 > 0
        ? totalGreen / 2 + 12 * Math.tanh(0.5 * Math.log(s0 / s1))
        : s0 > 0 ? SIGNAL_GREEN_MAX : SIGNAL_GREEN_MIN
      green0 = Math.min(SIGNAL_GREEN_MAX, Math.max(SIGNAL_GREEN_MIN, green0))
      for (const e of fresh) {
        const phase = signalPhaseForAngle(angle(e))
        e.signal = phase
        e.signalOffset = offset
        e.signalGroup = groupId
        e.signalGreen = phase === 0 ? green0 : totalGreen - green0
        e.signalStart = phase === 0 ? 0 : green0 + SIGNAL_CHANGE_TIME
        assigned.add(e)
        const l = newGroups.get(groupId)
        if (l) l.push(e)
        else newGroups.set(groupId, [e])
      }
    }
    // 大きな交差点: 信号の点が進入エッジの終端 35m 以内の線上にある場合
    // （buildGround の追加割当と同じ条件。既存グループが近くにあれば寄せる）
    const distTail = (e: Edge, x: number, z: number, len: number): { dist: number; fromEnd: number } => {
      let best = Infinity
      let bestFromEnd = Infinity
      const start = e.segmentAt(Math.max(0, e.length - len))
      for (let i = start; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        const d = Math.hypot(x - ax - sx * t, z - az - sz * t)
        if (d < best) {
          best = d
          bestFromEnd = e.length - (e.cum[i] + Math.hypot(sx, sz) * t)
        }
      }
      return { dist: best, fromEnd: bestFromEnd }
    }
    for (const e of addedGround) {
      if (assigned.has(e) || e.signal >= 0) continue
      const n = e.pointCount - 1
      const x = e.xs[n], z = e.zs[n]
      const nearPts = this.pointsNear(x, z, 'traffic_signals', 40)
      if (!nearPts.some((p) => {
        const info = distTail(e, p.x, p.z, 35)
        return info.dist <= 4 && info.fromEnd <= 35
      })) continue
      const existing = this.endsNear(x, z, 50).find((o) => o !== e && o.signal >= 0)
      if (existing) {
        joinGroup(e, existing)
        assigned.add(e)
      } else {
        // 近くに既存グループがなければ単独グループ（位相は軸の正準化）
        e.signal = signalPhaseForAngle(angle(e))
        e.signalOffset = ((Math.imul(e.to | 0, 2654435761) >>> 0) % 1000) / 1000 * SIGNAL_CYCLE
        e.signalGroup = e.id
        e.signalGreen = SIGNAL_GREEN
        e.signalStart = e.signal === 0 ? 0 : SIGNAL_GREEN + SIGNAL_CHANGE_TIME
        assigned.add(e)
        const l = newGroups.get(e.id)
        if (l) l.push(e)
        else newGroups.set(e.id, [e])
      }
    }
    // 連動制御: 新しいグループの進入エッジの始点近くに既存グループがあれば、
    // 青の波がつながるよう周期のずれだけ合わせる（既存側は変えない）
    for (const group of newGroups.values()) {
      for (const e of group) {
        if (e.length > SIGNAL_LINK_MAX_M || e.length < 15) continue
        const prev = this.endsNear(e.xs[0], e.zs[0], 60)
          .find((o) => o.signal >= 0 && o.signalGroup !== e.signalGroup && !addedSet.has(o))
        if (!prev) continue
        const speed = Math.min(50, Math.max(30, e.limit)) / 3.6
        const travel = Math.max(0, e.length / speed - 1)
        const prevStart = prev.signalStart >= 0 ? prev.signalStart : prev.signal === 1 ? SIGNAL_CYCLE / 2 : 0
        const want = prevStart - prev.signalOffset + travel
        const start = e.signalStart >= 0 ? e.signalStart : 0
        const offset = (((start - want) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
        for (const g of group) g.signalOffset = offset
        break
      }
    }
  }

  /** 新しく常駐した分の一時停止と、触れたノードまわりの方向規制を当て直す */
  private *assignStopAndTurnsLocalSteps(
    addedGround: Edge[],
    touched: ReadonlySet<number>,
  ): Generator<void, void, void> {
    if (!addedGround.length) return
    const distTail = (e: Edge, x: number, z: number, len: number): number => {
      let best = Infinity
      const start = e.segmentAt(Math.max(0, e.length - len))
      for (let i = start; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        best = Math.min(best, Math.hypot(x - ax - sx * t, z - az - sz * t))
      }
      return best
    }
    // 一時停止: 点ごとに一番近い進入エッジ（buildGround と同じ選び方。
    // 既存エッジが勝っている点では新しい分に付けない）
    const stopPts = new Set<PointData>()
    let scan = 0
    for (const e of addedGround) {
      if (++scan % 500 === 0) yield
      const n = e.pointCount - 1
      for (const p of this.pointsNear(e.xs[n], e.zs[n], 'stop', 24)) stopPts.add(p)
    }
    // 後から来た進入路が真の最寄りになることがあるため、触れた点と
    // その候補が関わる近くの点をまとめて引き直す。候補の既存印を一度
    // 外してから点ごとに最寄りへ付け直す（複数点が同じ進入路を指す場合も保つ）
    const addedSet = new Set(addedGround)
    const affected = new Set<PointData>(stopPts)
    const candidates = new Set<Edge>()
    for (const p of stopPts) for (const e of this.endsNear(p.x, p.z, 24)) candidates.add(e)
    for (const e of candidates) {
      const n = e.pointCount - 1
      for (const p of this.pointsNear(e.xs[n], e.zs[n], 'stop', 24)) affected.add(p)
    }
    for (const p of affected) for (const e of this.endsNear(p.x, p.z, 24)) candidates.add(e)
    for (const e of candidates) if (e.stopSign) e.stopSign = false
    for (const p of affected) {
      let best: Edge | null = null
      let bd = 7
      for (const e of this.endsNear(p.x, p.z, 24)) {
        if (e.signal >= 0) continue
        const d = distTail(e, p.x, p.z, 30)
        if (d < bd || (best && d === bd && e.id < best.id)) {
          bd = d
          best = e
        }
      }
      if (best) best.stopSign = true
    }
    void addedSet
    // 方向規制: 触れたノードへ入るエッジは、行き先が増減しているため
    // 禁止先を引き直す（既存エッジも対象。表示ではなく経路の規則なので
    // 見た目の急変にはならない）
    if (!this.turnsData.length) return
    const distHead = (e: Edge, x: number, z: number, len: number): number => {
      let best = Infinity
      const end = e.segmentAt(Math.min(e.length, len))
      for (let i = 0; i <= end && i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        best = Math.min(best, Math.hypot(x - ax - sx * t, z - az - sz * t))
      }
      return best
    }
    const incomingAll = new Set<Edge>()
    for (const node of touched) {
      for (const e of this.nodeGround!.get(node) ?? []) if (e.to === node) incomingAll.add(e)
    }
    scan = 0
    for (const from of incomingAll) {
      if (++scan % 250 === 0) yield
      const n = from.pointCount - 1
      const x = from.xs[n], z = from.zs[n]
      const CELL = 20
      const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL)
      const turns: TurnData[] = []
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const k = (gx + dx + 32768) * 65536 + (gz + dz + 32768)
          for (const t of this.turnsGrid!.get(k) ?? []) {
            if (Math.hypot(t.x - x, t.z - z) < 32) turns.push(t)
          }
        }
      }
      if (!turns.length) continue
      // この交差点の規制だけを引き直すため、まず既存の禁止を消す。
      // 同じエッジ終点の規制はこの交差点分しか無い前提（終点は1か所）
      from.turnBans = []
      if (from.next.length < 2) continue
      const headAngle = (c: Edge): number => {
        let e = c
        let s = 20
        if (e.length < s && e.next.length === 1) {
          s -= e.length
          e = this.allEdgeById(e.next[0]) ?? e
        }
        const k = Math.min(e.segmentAt(Math.min(s, e.length)) + 1, e.pointCount - 1)
        return Math.atan2(e.zs[k] - z, e.xs[k] - x)
      }
      const angDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
      for (const tr of turns) {
        // 進入路の同定（buildGround と同じ: 交差点近くで終わり、進入点が手前）
        let bestFrom: Edge | null = null
        let bd = 15
        for (const e of this.endsNear(tr.x, tr.z, 32)) {
          const d = distTail(e, tr.ax, tr.az, 60)
          if (d < bd) {
            bd = d
            bestFrom = e
          }
        }
        if (bestFrom !== from) continue
        const banned: number[] = []
        if (tr.allow) {
          const ok = new Set<number>()
          for (const [ax, az] of tr.allow) {
            const want = Math.atan2(az - z, ax - x)
            let best = -1
            let bd2 = 0.8
            for (const id of from.next) {
              const t = this.allEdgeById(id)
              if (!t) continue
              const d = angDiff(headAngle(t), want)
              if (d < bd2) {
                bd2 = d
                best = id
              }
            }
            if (best >= 0) ok.add(best)
          }
          if (!ok.size) continue
          for (const id of from.next) if (!ok.has(id)) banned.push(id)
        } else if (tr.ban) {
          for (const id of from.next) {
            const t = this.allEdgeById(id)
            if (t && tr.ban.includes(turnType(from, t))) banned.push(id)
          }
        }
        if (!banned.length || banned.length >= from.next.length) continue
        for (const id of banned) from.turnBans.push(tr.t ? { to: id, t: tr.t } : { to: id })
      }
      if (!from.turnBans.length) from.turnBans = NO_TURN_BANS
    }
  }

  /** compactForSimulation() 済みか */
  get compactedForSimulation(): boolean {
    return this.compactStats !== null
  }

  /**
   * エッジを型付き配列CSR＋フライウェイト（id だけを持つ軽いオブジェクト）へ詰め替える。
   *
   * 背景: オフライン（Android既定）ではメインスレッドの表示用 RoadNetwork とは別に
   * Worker が network.bin を読み直してもう1部持つ。23区全域では allEdges 約83万本で、
   * Edge オブジェクト（約40フィールド）＋折れ線 subarray 4本/エッジ＋next/prev 配列で
   * Node 実測ヒープ約940MBになる（シミュレーション自体は約45MB）。Android の
   * レンダラプロセスではこの二重保持が OOM の主因になるため、Worker 側だけ
   * シミュレーションに要る値（長さ・車線・制限速度・信号・つながり・折れ線・方向規制）を
   * CSR（開始位置配列＋中身配列）に写し、Edge は CSR を引くフライウェイトに置き換える。
   * 値はすべて元の Edge からそのまま写す（長さ・信号の位相は Float64 で厳密に保持）ので
   * MOB の挙動は変わらない。name / ref / dest 等の表示用文字列は捨てる（空文字になる）。
   *
   * 呼ぶタイミング: TrafficSim / SignalPriority / CongestionTracker の構築後。
   * それらの構築時キャッシュ（edgeGeom・停止線 junctions・渋滞ジオメトリ）は
   * 折れ線を全エッジ分なめるため、詰め替え前（通常の Edge）の方が速い。
   * 詰め替え後に next / prev へ push したり subdivide / shiftLateral を呼ぶことは
   * できない（構築時専用の操作。呼ぶと例外）。表示・経路探索・交差点形状が
   * 通常の Edge を前提にしているクライアントのメインスレッドでは呼ばない
   * （サーバーは2026-12-23から simOnly 構築＋詰め替えで常駐を落としている。L1）。
   * 2回目以降は何もせず前回の統計を返す
   */
  compactForSimulation(): SimCompactStats {
    if (this.compactStats) return this.compactStats
    const all = this.allEdges
    const n = all.length
    let totalPoints = 0
    let totalNext = 0
    let totalPrev = 0
    let totalBans = 0
    let nodeIdFitsI32 = true
    for (const e of all) {
      totalPoints += e.pointCount
      totalNext += e.next.length
      totalPrev += e.prev.length
      totalBans += e.turnBans.length
      if (Math.abs(e.from) > 0x7fffffff || Math.abs(e.to) > 0x7fffffff) nodeIdFitsI32 = false
    }
    const store: SimEdgeStore = {
      from: nodeIdFitsI32 ? new Int32Array(n) : new Float64Array(n),
      to: nodeIdFitsI32 ? new Int32Array(n) : new Float64Array(n),
      lanes: new Uint16Array(n),
      width: new Float32Array(n),
      limit: new Uint16Array(n),
      kind: new Uint8Array(n),
      flags: new Uint8Array(n),
      length: new Float64Array(n),
      cx: new Float32Array(n),
      cz: new Float32Array(n),
      radius: new Float32Array(n),
      reverseOf: new Int32Array(n),
      reverseId: new Int32Array(n),
      signal: new Int8Array(n),
      signalOffset: new Float64Array(n),
      signalGreen: new Float64Array(n),
      signalStart: new Float64Array(n),
      signalGroup: new Int32Array(n),
      ptStart: new Uint32Array(n + 1),
      xs: new Float32Array(totalPoints),
      ys: new Float32Array(totalPoints),
      zs: new Float32Array(totalPoints),
      cum: new Float32Array(totalPoints),
      nextStart: new Uint32Array(n + 1),
      nextIds: new Int32Array(totalNext),
      prevStart: new Uint32Array(n + 1),
      prevIds: new Int32Array(totalPrev),
      banStart: new Uint32Array(n + 1),
      banTo: new Int32Array(totalBans),
      banT0: new Int16Array(totalBans),
      banT1: new Int16Array(totalBans),
    }
    let p = 0
    let nx = 0
    let pv = 0
    let bn = 0
    // CSRの添字は常駐順の連番で、全域IDとは分けて持つ（SimEdge.id は全域IDのまま）。
    // 全域構築では allEdges の並びがID順なので添字=IDとなり従来と同一。
    // 部分構築（近傍タイル＋粗グラフ）でも添字が溢れず、オフラインWorkerの
    // タイル化（O-1）の前提になる。next / prev / turnBans の中身は全域IDのまま
    for (let i = 0; i < all.length; i++) {
      const e = all[i]
      store.from[i] = e.from
      store.to[i] = e.to
      store.lanes[i] = e.lanes
      store.width[i] = e.width
      store.limit[i] = e.limit
      store.kind[i] = SIM_KINDS.indexOf(e.kind)
      store.flags[i] =
        (e.link ? SIM_FLAG_LINK : 0) |
        (e.oneway ? SIM_FLAG_ONEWAY : 0) |
        (e.bridge ? SIM_FLAG_BRIDGE : 0) |
        (e.tunnel ? SIM_FLAG_TUNNEL : 0) |
        (e.sim ? SIM_FLAG_SIM : 0) |
        (e.innerSignal ? SIM_FLAG_INNER_SIGNAL : 0) |
        (e.stopSign ? SIM_FLAG_STOP_SIGN : 0)
      store.length[i] = e.length
      store.cx[i] = e.cx
      store.cz[i] = e.cz
      store.radius[i] = e.radius
      store.reverseOf[i] = e.reverseOf
      store.reverseId[i] = e.reverseId
      store.signal[i] = e.signal
      store.signalOffset[i] = e.signalOffset
      store.signalGreen[i] = e.signalGreen
      store.signalStart[i] = e.signalStart
      store.signalGroup[i] = e.signalGroup
      store.ptStart[i] = p
      store.xs.set(e.xs, p)
      store.ys.set(e.ys, p)
      store.zs.set(e.zs, p)
      store.cum.set(e.cum, p)
      p += e.pointCount
      store.nextStart[i] = nx
      store.nextIds.set(e.next, nx)
      nx += e.next.length
      store.prevStart[i] = pv
      store.prevIds.set(e.prev, pv)
      pv += e.prev.length
      store.banStart[i] = bn
      for (const b of e.turnBans) {
        store.banTo[bn] = b.to
        store.banT0[bn] = b.t ? b.t[0] : -1
        store.banT1[bn] = b.t ? b.t[1] : -1
        bn++
      }
    }
    store.ptStart[n] = p
    store.nextStart[n] = nx
    store.prevStart[n] = pv
    store.banStart[n] = bn
    // フライウェイトは全配列で同一インスタンスを共有する（同一エッジは
    // edges / allEdges / simEdges / groundEdges のどこから引いても同じもの。
    // TrafficSim の pool / entries も同じものを指す）
    const fly: Edge[] = new Array(n)
    const flyById = new Map<number, Edge>()
    for (let i = 0; i < n; i++) {
      fly[i] = new SimEdge(store, i, all[i].id) as unknown as Edge
      flyById.set(all[i].id, fly[i])
    }
    const w = this as unknown as { edges: Edge[]; allEdges: Edge[]; simEdges: Edge[]; groundEdges: Edge[]; points: PointData[] }
    w.edges = this.edges.map((e) => flyById.get(e.id)!)
    w.simEdges = this.simEdges.map((e) => flyById.get(e.id)!)
    w.groundEdges = this.groundEdges.map((e) => flyById.get(e.id)!)
    w.allEdges = fly
    w.points = []
    this.edgeMap = null
    this.allEdgeMap = null
    // 折れ線プールの最後のチャンク（4MB）をモジュールが抱えたままにしない。
    // 既存の subarray はチャンク自体を参照しているので、他所の RoadNetwork には影響しない
    poolBuf = new Float32Array(0)
    poolUsed = 0
    let csrBytes = 0
    for (const v of Object.values(store)) csrBytes += v.byteLength
    this.compactStats = { edges: n, points: totalPoints, csrBytes }
    return this.compactStats
  }

  /**
   * 首都高の分岐・合流・車線数の変わる所で、道路の端と車線の位置をそろえる。
   *
   * OSM の道路は中心線しかなく、分岐では2本の道路が元の道路の「中心」から出ていく。
   * そのまま幅を付けると、分岐した道路が元の道路の外にはみ出したり、車線の位置が飛んだりする。
   * 実際の道路に合わせて、次のように中心線を横にずらす（ずれは JCT から最大 110m で 0 に戻す）。
   *
   *   分岐（1本 → 2本）… 左の道路の左端を元の道路の左端に、右の道路の右端を元の道路の右端にそろえる
   *   合流（2本 → 1本）… 同じく、合流する前の2本の外側の端を、合流した後の道路の端にそろえる
   *   車線数の変化（1本 → 1本）… 片側の端をそろえ（細い方の道路をずらす）、反対側で車線を増減させる。
   *       増減する側は、直前の合流・直後の分岐の側（加速車線・減速車線）。どちらもなければ右側
   *
   * 車（MOB）もずらした中心線の上を走るので、車線の位置は前後の道路とつながる。
   */
  private alignJunctions(): void {
    const mw = (e: Edge) => e.kind === 'motorway' && e.oneway && e.pointCount >= 2
    const outOf = new Map<number, Edge[]>()
    const inOf = new Map<number, Edge[]>()
    for (const e of this.edges) {
      if (!mw(e)) continue
      ;(outOf.get(e.from) ?? outOf.set(e.from, []).get(e.from)!).push(e)
      ;(inOf.get(e.to) ?? inOf.set(e.to, []).get(e.to)!).push(e)
    }
    const main = (list: Edge[]) =>
      list.reduce((a, b) => (Number(!b.link) * 100 + b.lanes > Number(!a.link) * 100 + a.lanes ? b : a))
    // 向き（単位ベクトル）: 始点側 / 終点側
    const dirStart = (e: Edge) => {
      const k = Math.min(e.segmentAt(Math.min(15, e.length)) + 1, e.pointCount - 1)
      const dx = e.xs[k] - e.xs[0], dz = e.zs[k] - e.zs[0]
      const l = Math.hypot(dx, dz) || 1
      return [dx / l, dz / l]
    }
    const dirEnd = (e: Edge) => {
      const n = e.pointCount - 1
      const k = Math.max(0, Math.min(e.segmentAt(Math.max(0, e.length - 15)), n - 1))
      const dx = e.xs[n] - e.xs[k], dz = e.zs[n] - e.zs[k]
      const l = Math.hypot(dx, dz) || 1
      return [dx / l, dz / l]
    }
    // 点 (x, z) が、(px, pz) から向き d の道路の右にどれだけあるか
    const lateral = (x: number, z: number, px: number, pz: number, d: number[]) => (x - px) * -d[1] + (z - pz) * d[0]
    const at = (e: Edge, s: number) => {
      const i = Math.min(e.segmentAt(s) + 1, e.pointCount - 1)
      return [e.xs[i], e.zs[i]]
    }
    const startShift = new Map<Edge, number>()
    const endShift = new Map<Edge, number>()
    const add = (m: Map<Edge, number>, e: Edge, v: number) => {
      if (Math.abs(v) > 0.05) m.set(e, (m.get(e) ?? 0) + v)
    }
    // 分岐・合流でのずらし（車線の増減の側を決めるのに使う: ノード → ランプの出ていく / 入ってくる側）
    const divergeSide = new Map<number, number>()
    const mergeSide = new Map<number, number>()
    for (const [node, outs] of outOf) {
      const ins = inOf.get(node) ?? []
      if (outs.length !== 2 || ins.length !== 1) continue
      const m = ins[0]
      const n = m.pointCount - 1
      const d = dirEnd(m)
      const lat = (e: Edge) => {
        const [x, z] = at(e, Math.min(60, e.length * 0.9))
        return lateral(x, z, m.xs[n], m.zs[n], d)
      }
      const [a, b] = outs
      const left = lat(a) <= lat(b) ? a : b
      const right = left === a ? b : a
      const W = m.width / 2
      add(startShift, left, -Math.max(0, W - left.width / 2))
      add(startShift, right, Math.max(0, W - right.width / 2))
      const ramp = main(outs) === left ? right : left
      divergeSide.set(node, ramp === left ? -1 : 1)
    }
    for (const [node, ins] of inOf) {
      const outs = outOf.get(node) ?? []
      if (ins.length !== 2 || outs.length !== 1) continue
      const m = outs[0]
      const d = dirStart(m)
      const lat = (e: Edge) => {
        const [x, z] = at(e, Math.max(0, e.length - Math.min(60, e.length * 0.9)))
        return lateral(x, z, m.xs[0], m.zs[0], d)
      }
      const [a, b] = ins
      const left = lat(a) <= lat(b) ? a : b
      const right = left === a ? b : a
      const W = m.width / 2
      add(endShift, left, -Math.max(0, W - left.width / 2))
      add(endShift, right, Math.max(0, W - right.width / 2))
      const ramp = main(ins) === left ? right : left
      mergeSide.set(node, ramp === left ? -1 : 1)
    }
    // 車線数の変化（1本 → 1本）
    for (const [node, outs] of outOf) {
      const ins = inOf.get(node) ?? []
      if (outs.length !== 1 || ins.length !== 1) continue
      const a = ins[0], b = outs[0]
      const D = a.width - b.width
      if (Math.abs(D) < 0.5) continue
      // 増減する側 S: 減るときは直前の合流の側、増えるときは直後の分岐の側
      const S = D > 0 ? (mergeSide.get(a.from) ?? 1) : (divergeSide.get(b.to) ?? 1)
      const K = -S // 端をそろえる側
      if (D > 0) {
        // 減る: 細い b の始点をずらし、太い a の終点側で S 側の車線を消す
        add(startShift, b, K * (a.width / 2 - b.width / 2))
        a.taperEnd = { side: S, amount: D }
      } else {
        // 増える: 細い a の終点をずらし、太い b の始点側で S 側の車線を足す
        add(endShift, a, K * (b.width / 2 - a.width / 2))
        b.taperStart = { side: S, amount: -D }
      }
    }
    const smooth = (t: number) => {
      const x = Math.min(1, Math.max(0, t))
      return x * x * (3 - 2 * x)
    }
    for (const e of new Set([...startShift.keys(), ...endShift.keys()])) {
      const s0 = startShift.get(e) ?? 0
      const s1 = endShift.get(e) ?? 0
      // 両端をずらすときは、真ん中で 0 に戻す
      const L = Math.min(110, e.length * (s0 && s1 ? 0.45 : 0.85))
      e.shiftLateral((s) => s0 * smooth(1 - s / L) + s1 * smooth(1 - (e.length - s) / L))
    }
  }

  /**
   * 首都高の出入口のランプを、一般道の車道の外へ寄せる。
   *
   * OSM のランプは一般道の「中心線」の点から始まる（終わる）。そのまま幅を付けて勾配も付けると、
   * ランプが一般道の車線の上に重なったまま高くなり（低くなり）、坂と壁が車道の真ん中に飛び出す。
   * 実際の出入口は一番外側の車線から分かれるので、一般道との高さの差が RAMP_LEVEL を超える所では
   * 車道に重ならないように、中心線を横にずらす（重なりがなければ何もしない）。
   *
   *   - つなぎ目から RAMP_REACH まで、1本道でつながるランプをまとめて扱う（途中でずれが途切れないように）
   *   - 左右のどちらへ寄せるかは、両方試して重なりの残りが少ない方（同じならずれの小さい方）
   *   - つなぎ目でのずれは、ランプが一般道の端の車線に収まる所まで。前後は RAMP_SLOPE の傾きでなめらかに戻す
   *   - ずらした先でほかの首都高の道路に食い込むぶんも重なりに数える（寄せてかえって悪くなるなら動かさない）
   *   - 一般道の上を高架で並んで走る区間（高さの差が RAMP_CLEAR 以上）は重なりとみなさない
   * 車（MOB）も当たり判定もずらした中心線を使うので、見た目と食い違わない
   */
  private alignRamps(): void {
    const RAMP_REACH = 132, STEP = 4, MAX_SHIFT = 7, RAMP_LEVEL = 0.25, RAMP_CLEAR = 4, RAMP_SLOPE = 0.16, CELL = 40
    const mwIn = new Map<number, Edge[]>(), mwOut = new Map<number, Edge[]>()
    const push = <K>(m: Map<K, Edge[]>, k: K, e: Edge) => {
      const l = m.get(k)
      if (l) l.push(e)
      else m.set(k, [e])
    }
    for (const e of this.edges) {
      if (e.kind !== 'motorway' || !e.oneway || e.pointCount < 2) continue
      push(mwOut, e.from, e)
      push(mwIn, e.to, e)
    }
    /** つなぎ目のノード → そこにつながる一般道の一番広い幅 */
    const joint = new Map<number, number>()
    for (const e of this.edges) {
      if (e.kind === 'motorway') continue
      for (const k of [e.from, e.to]) if (mwIn.has(k) || mwOut.has(k)) joint.set(k, Math.max(joint.get(k) ?? 0, e.width))
    }
    // つなぎ目からたどったランプの列（fwd = つなぎ目から走り出す向き = 入口）
    interface Chain { node: number; fwd: boolean; edges: Edge[]; len: number; closed: boolean }
    const chains: Chain[] = []
    const used = new Set<Edge>()
    for (const node of joint.keys()) {
      for (const fwd of [true, false]) {
        for (const first of (fwd ? mwOut : mwIn).get(node) ?? []) {
          if (used.has(first)) continue
          const c: Chain = { node, fwd, edges: [], len: 0, closed: false }
          let e: Edge | null = first
          while (e) {
            if (used.has(e)) {
              c.closed = true
              break
            }
            used.add(e)
            c.edges.push(e)
            c.len += e.length
            if (c.len >= RAMP_REACH * 1.6) break
            const k: number = fwd ? e.to : e.from
            const on: Edge[] = (fwd ? mwOut : mwIn).get(k) ?? [], back: Edge[] = (fwd ? mwIn : mwOut).get(k) ?? []
            if (joint.has(k) || on.length !== 1 || back.length !== 1) {
              c.closed = true
              break
            }
            e = on[0]
          }
          if (c.edges.length) chains.push(c)
        }
      }
    }
    if (!chains.length) return
    // ランプの近くの一般道だけを升目に入れる
    const key = (gx: number, gz: number) => (gx + 32768) * 65536 + (gz + 32768)
    const cells = new Map<number, Edge[] | null>()
    for (const c of chains) {
      for (const e of c.edges) {
        for (let i = 0; i < e.pointCount; i++) {
          const j = Math.min(i + 1, e.pointCount - 1)
          const n = Math.max(1, Math.ceil(Math.hypot(e.xs[j] - e.xs[i], e.zs[j] - e.zs[i]) / CELL))
          for (let k = 0; k <= n; k++) {
            const gx = Math.floor((e.xs[i] + ((e.xs[j] - e.xs[i]) * k) / n) / CELL)
            const gz = Math.floor((e.zs[i] + ((e.zs[j] - e.zs[i]) * k) / n) / CELL)
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) cells.set(key(gx + a, gz + b), null)
          }
        }
      }
    }
    for (const e of this.edges) {
      if (e.kind === 'service' || (e.tunnel && e.kind !== 'motorway')) continue
      const h = e.width / 2
      for (let i = 0; i < e.pointCount - 1; i++) {
        const x0 = Math.floor((Math.min(e.xs[i], e.xs[i + 1]) - h) / CELL), x1 = Math.floor((Math.max(e.xs[i], e.xs[i + 1]) + h) / CELL)
        const z0 = Math.floor((Math.min(e.zs[i], e.zs[i + 1]) - h) / CELL), z1 = Math.floor((Math.max(e.zs[i], e.zs[i + 1]) + h) / CELL)
        for (let gx = x0; gx <= x1; gx++) {
          for (let gz = z0; gz <= z1; gz++) {
            const k = key(gx, gz)
            const l = cells.get(k)
            if (l === undefined) continue
            if (!l) cells.set(k, [e])
            else if (l[l.length - 1] !== e) l.push(e)
          }
        }
      }
    }
    /** 高さ y の点が、高さの違う一般道の車道（mw = ランプにつながっていない首都高の道路）に入っているか */
    const blocked = (x: number, z: number, y: number, mw: Set<number> | null): boolean => {
      const l = cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL)))
      if (!l) return false
      for (const e of l) {
        if ((e.kind === 'motorway') !== (mw !== null)) continue
        if (mw && (mw.has(e.from) || mw.has(e.to))) continue
        // 首都高どうしは、壁の整理（RoadLayout）で片付く 1m までの重なりは数えない
        const h = e.width / 2 - (mw ? 1 : 0.2)
        for (let i = 0; i < e.pointCount - 1; i++) {
          const ax = e.xs[i], az = e.zs[i]
          const vx = e.xs[i + 1] - ax, vz = e.zs[i + 1] - az
          const u = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)))
          const dx = x - ax - vx * u, dz = z - az - vz * u
          if (dx * dx + dz * dz > h * h) continue
          const dy = Math.abs(y - e.ys[i] - (e.ys[i + 1] - e.ys[i]) * u)
          if ((mw || dy > RAMP_LEVEL) && dy < RAMP_CLEAR) return true
        }
      }
      return false
    }
    const smp: Sample = { x: 0, y: 0, z: 0, dx: 1, dz: 0, grade: 0 }
    for (const c of chains) {
      const reach = Math.min(RAMP_REACH, c.len)
      // つなぎ目からの距離 d の点
      const at = (d: number): Edge => {
        let e = c.edges[0], rest = d
        for (e of c.edges) {
          if (rest <= e.length) break
          rest -= e.length
        }
        this.sample(e, c.fwd ? Math.min(rest, e.length) : Math.max(0, e.length - rest), 0, smp)
        return e
      }
      const st: { d: number; x: number; y: number; z: number; rx: number; rz: number; h: number }[] = []
      for (let d = 0; d <= reach; d += STEP) {
        const e = at(d)
        st.push({ d, x: smp.x, y: smp.y, z: smp.z, rx: -smp.dz, rz: smp.dx, h: e.width / 2 + 0.3 })
      }
      const own = new Set(c.edges.flatMap((e) => [e.from, e.to]))
      const hit = (p: (typeof st)[number], o: number, mw = false): boolean => {
        for (const k of [-1, 0, 1]) {
          const lat = o + k * p.h
          if (blocked(p.x + p.rx * lat, p.z + p.rz * lat, p.y, mw ? own : null)) return true
        }
        return false
      }
      let before = st.filter((p) => hit(p, 0)).length
      if (before < 2) continue
      before += st.filter((p) => hit(p, 0, true)).length / 2
      const cap0 = Math.max(0, ((joint.get(c.node) ?? 0) - c.edges[0].width) / 2)
      let best: { left: number; cost: number; off: number[] } | null = null
      for (const side of [-1, 1]) {
        const need = st.map((p) => {
          if (!hit(p, 0)) return 0
          for (let o = 0.5; o <= MAX_SHIFT; o += 0.5) if (!hit(p, side * o)) return o
          return 0
        })
        const off = st.map((p) => {
          let o = 0
          // ±6m は最大のままにして、あとの平均でも足りるようにする
          for (let j = 0; j < st.length; j++) o = Math.max(o, need[j] - RAMP_SLOPE * Math.max(0, Math.abs(p.d - st[j].d) - 6))
          o = Math.min(o, cap0 + p.d * 0.25)
          // 分岐・合流で終わる列は、そこで 0 に戻す
          if (c.closed) o = Math.min(o, Math.max(0, (c.len - p.d) * 0.25))
          return o * side
        }).map((_, i, a) => {
          // 折れ目を丸める（前後 8m の平均。端は近い側だけで平均し、つなぎ目の値を保つ）
          const r = Math.min(2, i, a.length - 1 - i)
          let sum = 0
          for (let j = i - r; j <= i + r; j++) sum += a[j]
          return sum / (2 * r + 1)
        })
        const left = st.filter((p, i) => hit(p, off[i])).length + st.filter((p, i) => hit(p, off[i], true)).length / 2
        const cost = Math.max(...off.map(Math.abs))
        if (!best || left < best.left || (left === best.left && cost < best.cost)) best = { left, cost, off }
      }
      if (!best || best.left > before - 2) continue
      const { off } = best
      const shift = (d: number): number => {
        const last = off.length - 1
        const f = Math.max(0, d) / STEP
        if (f >= last) return off[last] * Math.max(0, 1 - ((d - last * STEP) * RAMP_SLOPE) / Math.max(0.01, Math.abs(off[last])))
        const i = Math.floor(f)
        return off[i] + (off[i + 1] - off[i]) * (f - i)
      }
      let d0 = 0
      for (const e of c.edges) {
        const len = e.length, base = d0
        e.subdivide(STEP)
        e.shiftLateral((s) => shift(base + (c.fwd ? s : len - s)))
        d0 += len
      }
    }
  }

  /**
   * 一般道の MOB 用に、向きのあるエッジのつながりを作る。
   * 対面通行の道路は、逆向きのエッジを作って両方向に走れるようにする（日本は左側通行）。
   * 交差点の信号・一時停止も、ここでエッジの終点に割り当てる。
   */
  private buildGround(turns: TurnData[] | undefined, revOf?: Map<number, number>): Edge[] {
    const out: Edge[] = []
    for (const e of this.edges) {
      // 一般道は motorway 以外の全種類。種類リストの線形探索を避ける
      // （範囲拡大でエッジが数百万本になると、構築時の割り当てとGCが支配的になる）
      if (e.kind === 'motorway' || e.length < 1) continue
      e.sim = true
      out.push(e)
      if (e.oneway) continue
      // 逆向きエッジは元の Edge から作る（復号データ data を構築の後半まで抱えないため。
      // 一般道の中心線は alignJunctions / alignRamps の対象外なので、元の折れ線そのもの）。
      // 逆向きの折れ線は Float32Array に直接書く（number[] の push は
      // 逆向きエッジ約37万本ぶんの配列割り当てとGCを生んでいた）
      const n = e.pointCount
      const pts = new Float32Array(n * 3)
      for (let i = 0, j = n - 1; j >= 0; i += 3, j--) {
        pts[i] = e.xs[j]
        pts[i + 1] = e.ys[j]
        pts[i + 2] = e.zs[j]
      }
      const r = new Edge({
        id: revOf?.get(e.id) ?? this.allEdges.length, from: e.to, to: e.from, pts,
        lanes: e.lanes, width: e.width, limit: e.limit, kind: e.kind,
        link: e.link, oneway: e.oneway, bridge: e.bridge, tunnel: e.tunnel,
        name: e.name || undefined, ref: e.ref || undefined, dest: e.dest || undefined,
        ls: (e.limitSrc || undefined) as 1 | 2 | undefined,
        np: (e.noParking || undefined) as 1 | 2 | undefined, npt: e.noParkingTime,
        bus: (e.busLane || undefined) as 1 | 2 | undefined, bust: e.busTime,
        nu: e.noUturn ? 1 : undefined,
        next: [],
      }, this.simOnly)
      r.reverseOf = e.id
      r.sim = true
      e.reverseId = r.id
      this.allEdges.push(r)
      out.push(r)
    }
    // ノードごとに、そこから出ていくエッジ
    const fromNode = new Map<number, Edge[]>()
    for (const e of out) {
      let l = fromNode.get(e.from)
      if (!l) fromNode.set(e.from, (l = []))
      l.push(e)
    }
    for (const e of out) {
      const cands = fromNode.get(e.to)
      if (!cands) continue
      // Uターンは、ほかに行き先がないときだけ。filter で配列を作らず2周で数える
      // （一般道エッジ約83万本ぶんの割り当てを避ける。範囲拡大対策）
      let noUCount = 0
      for (const c of cands) if (c.to !== e.from || c.from !== e.to) noUCount++
      for (const c of cands) {
        if (c === e) continue
        if (noUCount > 0 && c.to === e.from && c.from === e.to) continue
        e.next.push(c.id)
        c.prev.push(e.id)
      }
    }
    // 大きな一時Mapは使い終わったら明示的に空にする。ヒープが大きい状態では
    // 参照が残っているだけでGCの走査対象になり、構築が数十秒級に膨らむ
    fromNode.clear()
    this.assignControls(out, turns)
    return out
  }

  /**
   * 信号・一時停止・方向規制を一般道エッジの終点へ割り当てる。
   *
   * サーバーの直接構築（simnet/buildSimImage.ts）も、信号・規制の点の近くで終わるエッジだけを
   * 元と同じ順に渡してこの処理を共用する（規則を二重に持たないため）。そのため、ここでは
   * 「点の近くにないエッジ」が out に含まれることを前提にしないこと。点から終点を探す半径
   * （信号40m・一時停止24m・方向規制32m）を広げるときは、そちらの CONTROL_REACH も広げること
   */
  protected assignControls(out: Edge[], turns: TurnData[] | undefined): void {
    // ---- 信号・一時停止をエッジの終点に割り当てる ----
    const CELL = 20
    const grid = new Map<number, PointData[]>()
    const key = (x: number, z: number) => (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
    for (const p of this.points) {
      if (p.kind !== 'traffic_signals' && p.kind !== 'stop') continue
      const k = key(p.x, p.z)
      let l = grid.get(k)
      if (!l) grid.set(k, (l = []))
      l.push(p)
    }
    const near = (x: number, z: number, kind: string, r: number): boolean => {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const p of grid.get(key(x + dx * CELL, z + dz * CELL)) ?? []) {
            if (p.kind === kind && Math.hypot(p.x - x, p.z - z) < r) return true
          }
        }
      }
      return false
    }
    // 交差点（ノード）ごとに、入ってくるエッジの向きで 0 / 1 に分ける
    const intoNode = new Map<number, Edge[]>()
    for (const e of out) {
      let l = intoNode.get(e.to)
      if (!l) intoNode.set(e.to, (l = []))
      l.push(e)
    }
    for (const [node, list] of intoNode) {
      const last = list[0]
      const n = last.pointCount - 1
      const x = last.xs[n], z = last.zs[n]
      if (!near(x, z, 'traffic_signals', 14)) continue
      const angle = (e: Edge) => {
        const m = e.pointCount - 1
        return Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      }
      const offset = ((Math.imul(node | 0, 2654435761) >>> 0) % 1000) / 1000 * SIGNAL_CYCLE
      for (const e of list) {
        e.signal = signalPhaseForAngle(angle(e))
        e.signalOffset = offset
      }
    }
    // 使い終わった大きな一時 Map は、次の大きな格子を作る前に空にする（構築ピークを平らにする。
    // fromNode と同じ理由。参照が残るだけで GC の走査対象にもなる）
    intoNode.clear()
    grid.clear()
    // 大きな交差点（中央分離帯・分離した車線）では、OSM の信号の点が
    // 進入路の停止線の位置（交差点のノードから 20m 前後手前）に置かれていて、
    // ノードから 14m 以内に入らないため信号が付かない進入方向がある
    // （例: 万世橋交差点の中央通り南行き・靖国通り東西行き）。
    // 信号の点が進入エッジの終端 35m 以内の線上（4m 以内）に乗っている
    // 場合も信号ありとし、位相は近く（終点 50m 以内）の既存の信号に合わせる。
    // 近くに既存の信号がない場合は、同じ交差点の進入方向同士でまとめて
    // 軸の正準化で位相を決める
    {
      const angle = (e: Edge) => {
        const m = e.pointCount - 1
        return Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      }
      /** 点からエッジの終点側（手前 len m）までの距離と、投影位置の終点からの距離 */
      const distTailSig = (e: Edge, x: number, z: number, len: number): { dist: number; fromEnd: number } => {
        let best = Infinity
        let bestFromEnd = Infinity
        const start = e.segmentAt(Math.max(0, e.length - len))
        for (let i = start; i < e.pointCount - 1; i++) {
          const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
          const l2 = sx * sx + sz * sz
          if (l2 < 1e-6) continue
          const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
          const d = Math.hypot(x - ax - sx * t, z - az - sz * t)
          if (d < best) {
            best = d
            bestFromEnd = e.length - (e.cum[i] + Math.hypot(sx, sz) * t)
          }
        }
        return { dist: best, fromEnd: bestFromEnd }
      }
      // 信号の点から、終点が 40m 以内にある未割当のエッジを引いて調べる
      const endGridSig = new Map<number, Edge[]>()
      for (const e of out) {
        if (e.signal >= 0) continue
        const n = e.pointCount - 1
        const k = key(e.xs[n], e.zs[n])
        let l = endGridSig.get(k)
        if (!l) endGridSig.set(k, (l = []))
        l.push(e)
      }
      const extraSet = new Set<Edge>()
      for (const p of this.points) {
        if (p.kind !== 'traffic_signals') continue
        for (let dx = -2; dx <= 2; dx++) {
          for (let dz = -2; dz <= 2; dz++) {
            for (const e of endGridSig.get(key(p.x + dx * CELL, p.z + dz * CELL)) ?? []) {
              if (extraSet.has(e)) continue
              const n = e.pointCount - 1
              if (Math.hypot(e.xs[n] - p.x, e.zs[n] - p.z) > 40) continue
              const info = distTailSig(e, p.x, p.z, 35)
              if (info.dist <= 4 && info.fromEnd <= 35) extraSet.add(e)
            }
          }
        }
      }
      const extra = [...extraSet]
      // 既存の信号付きエッジの終点を引けるようにする
      const sigEndGrid = new Map<number, Edge[]>()
      for (const e of out) {
        if (e.signal < 0) continue
        const n = e.pointCount - 1
        const k = key(e.xs[n], e.zs[n])
        let l = sigEndGrid.get(k)
        if (!l) sigEndGrid.set(k, (l = []))
        l.push(e)
      }
      const sigEndsNear = (x: number, z: number, r: number): Edge[] => {
        const res: Edge[] = []
        const span = Math.ceil(r / CELL)
        for (let dx = -span; dx <= span; dx++) {
          for (let dz = -span; dz <= span; dz++) {
            for (const e of sigEndGrid.get(key(x + dx * CELL, z + dz * CELL)) ?? []) {
              const n = e.pointCount - 1
              if (Math.hypot(e.xs[n] - x, e.zs[n] - z) < r) res.push(e)
            }
          }
        }
        return res
      }
      const rest: Edge[] = []
      for (const e of extra) {
        const n = e.pointCount - 1
        const nearSig = sigEndsNear(e.xs[n], e.zs[n], 50)
        if (!nearSig.length) {
          rest.push(e)
          continue
        }
        const ref = nearSig.reduce((a, b) => (b.lanes > a.lanes ? b : a))
        e.signal = signalPhaseForAngle(angle(e))
        e.signalOffset = ref.signalOffset
      }
      // 近くに既存の信号がないものは、終点が 50m 以内のもの同士を
      // 1つの交差点としてまとめて位相を決める
      const parent = rest.map((_, i) => i)
      const find = (i: number): number => findRoot(parent, i)
      const restGrid = new Map<number, number[]>()
      rest.forEach((e, i) => {
        const n = e.pointCount - 1
        const cx = Math.floor(e.xs[n] / CELL)
        const cz = Math.floor(e.zs[n] / CELL)
        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
            for (const j of restGrid.get(key((cx + dx) * CELL, (cz + dz) * CELL)) ?? []) {
              const o = rest[j]
              const m = o.pointCount - 1
              if (Math.hypot(e.xs[n] - o.xs[m], e.zs[n] - o.zs[m]) < 50) parent[find(i)] = find(j)
            }
          }
        }
        const k = key(e.xs[n], e.zs[n])
        ;(restGrid.get(k) ?? restGrid.set(k, []).get(k)!).push(i)
      })
      const groups = new Map<number, Edge[]>()
      rest.forEach((e, i) => {
        const r = find(i)
        ;(groups.get(r) ?? groups.set(r, []).get(r)!).push(e)
      })
      for (const group of groups.values()) {
        const ref = group.reduce((a, b) => (b.lanes > a.lanes || (b.lanes === a.lanes && b.id < a.id) ? b : a))
        const n = ref.pointCount - 1
        const seed = (Math.round(ref.xs[n]) * 73856093) ^ (Math.round(ref.zs[n]) * 19349663)
        const offset = ((Math.imul(seed | 0, 2654435761) >>> 0) % 1000) / 1000 * SIGNAL_CYCLE
        for (const e of group) {
          e.signal = signalPhaseForAngle(angle(e))
          e.signalOffset = offset
        }
      }
    }
    // 同じ交差点の信号は位相と周期のずれを統一する。大きな交差点は
    // ノードが複数に分かれていて、ノードごとに周期のずれを決めると
    // 同じ交差点・同じ方向の信号機が別々の色を表示してしまうため、
    // 信号付き進入エッジの終点が 45m 以内のものを1つの交差点として
    // まとめ、軸の正準化（東西=0・南北=1）で位相を決め直す
    {
      const angle = (e: Edge) => {
        const m = e.pointCount - 1
        return Math.atan2(e.zs[m] - e.zs[m - 1], e.xs[m] - e.xs[m - 1])
      }
      const sig = out.filter((e) => e.signal >= 0)
      const parent = sig.map((_, i) => i)
      const find = (i: number): number => findRoot(parent, i)
      const sigGrid = new Map<number, number[]>()
      sig.forEach((e, i) => {
        const n = e.pointCount - 1
        const cx = Math.floor(e.xs[n] / CELL)
        const cz = Math.floor(e.zs[n] / CELL)
        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
            for (const j of sigGrid.get(key((cx + dx) * CELL, (cz + dz) * CELL)) ?? []) {
              const o = sig[j]
              const m = o.pointCount - 1
              if (Math.hypot(e.xs[n] - o.xs[m], e.zs[n] - o.zs[m]) < 45) parent[find(i)] = find(j)
            }
          }
        }
        const k = key(e.xs[n], e.zs[n])
        ;(sigGrid.get(k) ?? sigGrid.set(k, []).get(k)!).push(i)
      })
      const groups = new Map<number, Edge[]>()
      sig.forEach((e, i) => {
        const r = find(i)
        ;(groups.get(r) ?? groups.set(r, []).get(r)!).push(e)
      })
      for (const group of groups.values()) {
        if (group.length < 2) continue
        const ref = group.reduce((a, b) => (b.lanes > a.lanes || (b.lanes === a.lanes && b.id < a.id) ? b : a))
        const offset = ref.signalOffset
        // 斜めの交差点で位相の境界（基準から45°）を跨いでも、同じ方向
        // （24°以内）の信号が別々の色にならないよう、方向ごとにまとめて
        // 位相を決める
        const byHeading: { heading: number; edges: Edge[] }[] = []
        for (const e of [...group].sort((a, b) => b.lanes - a.lanes)) {
          const h = angle(e)
          const g = byHeading.find(
            (g) => Math.abs(Math.atan2(Math.sin(g.heading - h), Math.cos(g.heading - h))) < 0.42,
          )
          if (g) g.edges.push(e)
          else byHeading.push({ heading: h, edges: [e] })
        }
        for (const g of byHeading) {
          const phase = signalPhaseForAngle(g.heading)
          for (const e of g.edges) {
            e.signal = phase
            e.signalOffset = offset
          }
        }
      }
    }
    // 一時停止: 点の近くで終わるエッジのうち、点が一番近く（終点の手前 30m の中）にあるもの
    const endGrid = new Map<number, Edge[]>()
    for (const e of out) {
      const n = e.pointCount - 1
      const k = key(e.xs[n], e.zs[n])
      let l = endGrid.get(k)
      if (!l) endGrid.set(k, (l = []))
      l.push(e)
    }
    const endsNear = (x: number, z: number, r: number): Edge[] => {
      const res: Edge[] = []
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const e of endGrid.get(key(x + dx * CELL, z + dz * CELL)) ?? []) {
            const n = e.pointCount - 1
            if (Math.hypot(e.xs[n] - x, e.zs[n] - z) < r) res.push(e)
          }
        }
      }
      return res
    }
    /** 点からエッジの終点側（手前 len m）までの距離 */
    const distTail = (e: Edge, x: number, z: number, len: number): number => {
      let best = Infinity
      const start = e.segmentAt(Math.max(0, e.length - len))
      for (let i = start; i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        best = Math.min(best, Math.hypot(x - ax - sx * t, z - az - sz * t))
      }
      return best
    }
    for (const p of this.points) {
      if (p.kind !== 'stop') continue
      let best: Edge | null = null
      let bd = 7
      for (const e of endsNear(p.x, p.z, 24)) {
        if (e.signal >= 0) continue
        const d = distTail(e, p.x, p.z, 30)
        if (d < bd) {
          bd = d
          best = e
        }
      }
      if (best) best.stopSign = true
    }
    // ---- 指定方向外進行禁止・右左折禁止（JARTIC） ----
    /** 点から、エッジの始点側（先 len m）までの距離 */
    const distHead = (e: Edge, x: number, z: number, len: number): number => {
      let best = Infinity
      const end = e.segmentAt(Math.min(e.length, len))
      for (let i = 0; i <= end && i < e.pointCount - 1; i++) {
        const ax = e.xs[i], az = e.zs[i], sx = e.xs[i + 1] - ax, sz = e.zs[i + 1] - az
        const l2 = sx * sx + sz * sz
        if (l2 < 1e-6) continue
        const t = Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / l2))
        best = Math.min(best, Math.hypot(x - ax - sx * t, z - az - sz * t))
      }
      return best
    }
    let applied = 0
    for (const tr of turns ?? []) {
      // 進入する道路: 交差点の近くで終わり、進入方向の点が手前にあるもの
      let from: Edge | null = null
      let bd = 15
      for (const e of endsNear(tr.x, tr.z, 32)) {
        const d = distTail(e, tr.ax, tr.az, 60)
        if (d < bd) {
          bd = d
          from = e
        }
      }
      if (!from || from.next.length < 2) continue
      // 行き先ごとの向き（交差点から 20m 先。交差点の中の短い区間は、その先までたどる）
      const fn = from.pointCount - 1
      const nx = from.xs[fn], nz = from.zs[fn]
      const headAngle = (c: Edge): number => {
        let e = c
        let s = 20
        if (e.length < s && e.next.length === 1) {
          s -= e.length
          e = this.allEdgeById(e.next[0]) ?? e
        }
        const k = Math.min(e.segmentAt(Math.min(s, e.length)) + 1, e.pointCount - 1)
        return Math.atan2(e.zs[k] - nz, e.xs[k] - nx)
      }
      const angDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
      const banned: number[] = []
      if (tr.allow) {
        // 指定された向きの点ごとに、向きが一番近い行き先を「進んでよい先」にする
        const ok = new Set<number>()
        for (const [x, z] of tr.allow) {
          const want = Math.atan2(z - nz, x - nx)
          let best = -1
          let bd = 0.8
          for (const id of from.next) {
            const t = this.allEdgeById(id); if (!t) continue; const d = angDiff(headAngle(t), want)
            if (d < bd) {
              bd = d
              best = id
            }
          }
          if (best >= 0) ok.add(best)
        }
        if (ok.size === 0) continue // うまく当てはめられなかった
        for (const id of from.next) if (!ok.has(id)) banned.push(id)
      } else if (tr.ban) {
        for (const id of from.next) { const t = this.allEdgeById(id); if (t && tr.ban.includes(turnType(from, t))) banned.push(id) }
      }
      if (banned.length === 0 || banned.length >= from.next.length) continue
      if (from.turnBans === NO_TURN_BANS) from.turnBans = []
      for (const id of banned) from.turnBans.push(tr.t ? { to: id, t: tr.t } : { to: id })
      applied++
    }
    this.turnRulesApplied = applied
    endGrid.clear() // 使い終わった大きな一時 Map（構築ピーク対策。intoNode と同じ理由）
    // 信号のある交差点のグループID。位相統一と同じく、信号付き進入エッジの
    // 終点が 45m 以内のものを1つの交差点とみなし、最小のエッジ番号をIDにする。
    // サーバーとクライアントで同じデータから決まるので、優先制御の対象を
    // このIDでやり取りできる（単独の信号も自分自身をIDにする）
    {
      const sig = out.filter((e) => e.signal >= 0)
      const parent = sig.map((_, i) => i)
      const find = (i: number): number => findRoot(parent, i)
      const gGrid = new Map<number, number[]>()
      sig.forEach((e, i) => {
        const n = e.pointCount - 1
        const cx = Math.floor(e.xs[n] / CELL)
        const cz = Math.floor(e.zs[n] / CELL)
        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
            for (const j of gGrid.get(key((cx + dx) * CELL, (cz + dz) * CELL)) ?? []) {
              const o = sig[j]
              const m = o.pointCount - 1
              if (Math.hypot(e.xs[n] - o.xs[m], e.zs[n] - o.zs[m]) < 45) parent[find(i)] = find(j)
            }
          }
        }
        const k = key(e.xs[n], e.zs[n])
        ;(gGrid.get(k) ?? gGrid.set(k, []).get(k)!).push(i)
      })
      const minId = new Map<number, number>()
      sig.forEach((e, i) => {
        const r = find(i)
        minId.set(r, Math.min(minId.get(r) ?? Infinity, e.id))
      })
      sig.forEach((e, i) => {
        e.signalGroup = minId.get(find(i))!
      })
    }
    this.markInnerSignals(out)
    this.assignSignalTiming(out)
  }

  /**
   * 信号の青の配分と連動制御（系統制御）を決める。
   *
   * 青の配分: 交差点ごとに、向き（現示）ごとの「代表進入路の格」
   * （種別重み × 車線数）の比で青52秒を分ける。幹線と細い道が交わる所では
   * 幹線側が長く青になり、同じ格同士では等分になる。上下限
   * （SIGNAL_GREEN_MIN〜MAX）で従道路側の青も残す。
   *
   * 連動制御: 信号間が SIGNAL_LINK_MAX_M（200m）以内の連続した信号は、
   * 幹線方向へ制限速度で走ると次の信号も青で抜けられるよう、周期のずれ
   * （signalOffset）を伝播させる。つながりは「次の信号の進入エッジの始点が
   * 手前の信号の近くにある」ことで見つけ、格の高いつながりから優先して
   * 木状に割り当てる（両方向の青の波は同時には作れないため、幹線方向を
   * 優先し、反対方向は青の長さの中で吸収する）。割り当ては道路網の構築時に
   * 決定論的に決まるので、サーバーとクライアントで食い違わない。
   */
  private assignSignalTiming(out: Edge[]): void {
    interface Group {
      id: number
      edges: Edge[]
      /** 向きごとの代表進入路の格（種別重み×車線数） */
      score: [number, number]
      /** 向きごとの青の長さ */
      green: [number, number]
      /** 交差点の中心（進入エッジ終点の平均） */
      cx: number
      cz: number
      /** 向きごとの軸の向き（単位ベクトル、符号は任意） */
      axis: [{ x: number; z: number }, { x: number; z: number }]
      offset: number
      linked: boolean
    }
    const groups = new Map<number, Group>()
    for (const e of out) {
      if (e.signal < 0 || e.signalGroup < 0) continue
      let g = groups.get(e.signalGroup)
      if (!g) {
        g = {
          id: e.signalGroup, edges: [], score: [0, 0], green: [SIGNAL_GREEN, SIGNAL_GREEN],
          cx: 0, cz: 0, axis: [{ x: 1, z: 0 }, { x: 0, z: 1 }], offset: e.signalOffset, linked: false,
        }
        groups.set(e.signalGroup, g)
      }
      g.edges.push(e)
      const p = e.signal as 0 | 1
      g.score[p] = Math.max(g.score[p], roadKindWeight(e.kind) * e.simLanes)
      const n = e.pointCount - 1
      g.cx += e.xs[n]
      g.cz += e.zs[n]
    }
    if (groups.size === 0) return
    const totalGreen = SIGNAL_CYCLE - 2 * SIGNAL_CHANGE_TIME
    for (const g of groups.values()) {
      g.cx /= g.edges.length
      g.cz /= g.edges.length
      const [s0, s1] = g.score
      // 線形比だと格差の大きい交差点で上限38秒に張り付きがちなので、対数で緩める
      // （同格で26/26、主要国道2車線対区道1車線で約36/16秒）
      let g0 = s0 > 0 && s1 > 0 ? totalGreen / 2 + 12 * Math.tanh(0.5 * Math.log(s0 / s1)) : s0 > 0 ? SIGNAL_GREEN_MAX : SIGNAL_GREEN_MIN
      g0 = Math.min(SIGNAL_GREEN_MAX, Math.max(SIGNAL_GREEN_MIN, g0))
      g.green = [g0, totalGreen - g0]
      // 軸の向きは進入方向の2倍角の平均（対向どうしが打ち消し合わないように）
      for (const p of [0, 1] as const) {
        let sx = 0, sz = 0
        for (const e of g.edges) {
          if (e.signal !== p) continue
          const m = e.pointCount - 1
          const dx = e.xs[m] - e.xs[m - 1], dz = e.zs[m] - e.zs[m - 1]
          const l = Math.hypot(dx, dz) || 1
          const ux = dx / l, uz = dz / l
          sx += ux * ux - uz * uz
          sz += 2 * ux * uz
        }
        if (sx !== 0 || sz !== 0) {
          const a = Math.atan2(sz, sx) / 2
          g.axis[p] = { x: Math.cos(a), z: Math.sin(a) }
        }
      }
      for (const e of g.edges) {
        const p = e.signal as 0 | 1
        e.signalGreen = g.green[p]
        e.signalStart = p === 0 ? 0 : g.green[0] + SIGNAL_CHANGE_TIME
      }
    }
    // ---- 連動制御: 200m以内の連続した信号へ青の波を伝播させる ----
    // 交差点中心の格子（手前の信号を探すため）
    const CELL = SIGNAL_LINK_MAX_M
    const grid = new Map<number, Group[]>()
    const gkey = (x: number, z: number) => (Math.floor(x / CELL) + 32768) * 65536 + (Math.floor(z / CELL) + 32768)
    for (const g of groups.values()) {
      const k = gkey(g.cx, g.cz)
      const l = grid.get(k)
      if (l) l.push(g)
      else grid.set(k, [g])
    }
    interface Link { from: Group; to: Group; /** 次の信号での現示 */ phase: 0 | 1; /** 手前の信号での現示 */ fromPhase: 0 | 1; travel: number; score: number }
    const links: Link[] = []
    const seenLink = new Set<string>()
    for (const g of groups.values()) {
      for (const e of g.edges) {
        // 進入エッジそのものが信号間の区間。長すぎるものは連動対象外
        if (e.length > SIGNAL_LINK_MAX_M || e.length < 15) continue
        const sx = e.xs[0], sz = e.zs[0]
        // 始点の近く（60m以内）にある手前の信号を探す
        let prev: Group | null = null
        let prevD = 60
        const gx = Math.floor(sx / CELL), gz = Math.floor(sz / CELL)
        for (let ix = gx - 1; ix <= gx + 1; ix++) {
          for (let iz = gz - 1; iz <= gz + 1; iz++) {
            for (const cand of grid.get((ix + 32768) * 65536 + (iz + 32768)) ?? []) {
              if (cand === g) continue
              const d = Math.hypot(cand.cx - sx, cand.cz - sz)
              if (d < prevD) { prevD = d; prev = cand }
            }
          }
        }
        if (!prev) continue
        // 進行方向と軸が合う現示を手前側の現示とする
        const m = e.pointCount - 1
        const dx = e.xs[m] - e.xs[0], dz = e.zs[m] - e.zs[0]
        const dl = Math.hypot(dx, dz) || 1
        const ux = dx / dl, uz = dz / dl
        const align0 = Math.abs(ux * prev.axis[0].x + uz * prev.axis[0].z)
        const align1 = Math.abs(ux * prev.axis[1].x + uz * prev.axis[1].z)
        if (Math.max(align0, align1) < 0.7) continue
        const fromPhase = (align0 >= align1 ? 0 : 1) as 0 | 1
        const key = `${prev.id}->${g.id}:${e.signal}`
        if (seenLink.has(key)) continue
        seenLink.add(key)
        // 制限速度（上限50km/h）で走る時間。青の波は少し手前で青になるよう1秒引く
        const speed = Math.min(50, Math.max(30, e.limit)) / 3.6
        links.push({
          from: prev, to: g, phase: e.signal as 0 | 1, fromPhase,
          travel: Math.max(0, e.length / speed - 1),
          score: roadKindWeight(e.kind) * e.simLanes,
        })
      }
    }
    // 格の高いつながりから木状に割り当てる。種（起点）は格の高い交差点から
    const adj = new Map<number, Link[]>()
    for (const l of links) {
      const a = adj.get(l.from.id)
      if (a) a.push(l)
      else adj.set(l.from.id, [l])
      // 逆向きにもたどれるようにする（割り当ては順方向の式を逆に解く）
      const rev: Link = { from: l.to, to: l.from, phase: l.fromPhase, fromPhase: l.phase, travel: -l.travel, score: l.score }
      const b = adj.get(l.to.id)
      if (b) b.push(rev)
      else adj.set(l.to.id, [rev])
    }
    for (const l of adj.values()) l.sort((a, b) => b.score - a.score || a.to.id - b.to.id)
    const startOf = (g: Group, p: 0 | 1) => (p === 0 ? 0 : g.green[0] + SIGNAL_CHANGE_TIME)
    const seeds = [...groups.values()].sort(
      (a, b) => Math.max(b.score[0], b.score[1]) - Math.max(a.score[0], a.score[1]) || a.id - b.id,
    )
    for (const seed of seeds) {
      if (seed.linked) continue
      seed.linked = true
      // 幅優先で伝播（格の高いつながりを先に処理する）
      const queue: Group[] = [seed]
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi]
        for (const l of adj.get(cur.id) ?? []) {
          if (l.to.linked) continue
          // 青の開始時刻: time ≡ start - offset (mod 周期)。
          // 次の信号の青開始 = 手前の青開始 + 走行時間 になるよう offset を解く
          const want = startOf(cur, l.fromPhase) - cur.offset + l.travel
          l.to.offset = (((startOf(l.to, l.phase) - want) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE
          l.to.linked = true
          queue.push(l.to)
        }
      }
    }
    for (const g of groups.values()) {
      for (const e of g.edges) e.signalOffset = g.offset
    }
    this.signalStats = { groups: groups.size, linkedLinks: links.length }
  }

  /**
   * 交差点の内側にある信号を外す（signal = -1、innerSignal = true）。
   *
   * 中央分離帯のある道路では交差点が上下線で2〜4個の点に分かれ、その間の短い区間の終点にも
   * 信号が付く。実際の交差点には無い信号で、右折車が分離帯の所で赤信号を待ったり、
   * 分離帯の中に信号機の柱が立ったりする原因になる。実際と同じく「入口の信号を青で通ったら抜け切る」
   * 形にするため、次のどちらかの区間で、入ってくる道路がすべて信号で制御されているものは信号なしにする。
   *   - 中央分離帯を渡る区間: 両端が、上下線が分かれた道路（isDividedPair）のそれぞれの車道
   *   - 短いつなぎ: 両端とも交差点（道路が3本以上）で INNER_LINK_MAX 以内
   * 入口に信号のない道路が1本でもあれば、止める所がなくなるので外さない
   */
  private markInnerSignals(out: Edge[]): void {
    const cand = new Set<Edge>()
    const short = out.filter((e) => e.signal >= 0 && !e.link && e.length <= INNER_CROSS_MAX)
    const nodes = new Set<number>()
    for (const e of short) nodes.add(e.from).add(e.to)
    /** 点につながる一般道（施設内の道を除く。対面通行は1本と数える） */
    const touch = new Map<number, Edge[]>()
    this.eachEdgeTouching(nodes, (e) => {
      if (e.kind === 'motorway' || e.kind === 'service') return
      for (const n of [e.from, e.to]) {
        if (!nodes.has(n)) continue
        let l = touch.get(n)
        if (!l) touch.set(n, (l = []))
        l.push(e)
      }
    })
    /** 点 n での一方通行の向き（単位ベクトル） */
    const dirAt = (e: Edge, n: number): [number, number] => {
      const i = e.from === n ? 0 : e.pointCount - 2
      const dx = e.xs[i + 1] - e.xs[i], dz = e.zs[i + 1] - e.zs[i]
      const l = Math.hypot(dx, dz) || 1
      return [dx / l, dz / l]
    }
    const crossesMedian = (e: Edge): boolean => {
      const n = e.pointCount - 1
      const vx = e.xs[n] - e.xs[0], vz = e.zs[n] - e.zs[0]
      const l = Math.hypot(vx, vz) || 1
      for (const a of touch.get(e.from) ?? []) {
        if (!a.oneway || a.link) continue
        const [ax, az] = dirAt(a, e.from)
        // 渡る道路とは 30° 以上の角度で交わり、渡る先は a の右側（左側通行なので分離帯は右）
        if ((-az * vx + ax * vz) / l < 0.5) continue
        for (const b of touch.get(e.to) ?? []) {
          if (!b.oneway || b.link || b === a) continue
          const [bx, bz] = dirAt(b, e.to)
          if (ax * bx + az * bz > -0.85) continue
          if (isDividedPair(a, b, l - a.width / 2 - b.width / 2)) return true
        }
      }
      return false
    }
    for (const e of short) {
      const link =
        e.length <= INNER_LINK_MAX && (touch.get(e.from)?.length ?? 0) >= 3 && (touch.get(e.to)?.length ?? 0) >= 3
      if (link || crossesMedian(e)) cand.add(e)
    }
    // 入ってくる道路に信号のないものがあれば残す（内側から外したあとの区間は、その手前の信号で制御済み）
    for (const e of [...cand]) {
      const gated = e.prev.length > 0 && e.prev.every((id) => {
        const p = this.allEdgeById(id)
        return !p || p.kind === 'service' || p.signal >= 0
      })
      if (!gated) cand.delete(e)
    }
    // 短いつなぎがまっすぐ続く所（小さい交差点が並ぶ道）で、信号が延々と消えないようにする
    for (const e of [...cand]) {
      let run = e.length
      let cur: Edge | undefined = e
      while (cur && run <= INNER_RUN_MAX) {
        const [dx, dz] = dirAt(cur, cur.from)
        cur = cur.prev.map((id) => this.allEdgeById(id)).find((p): p is Edge => {
          if (!p || !cand.has(p)) return false
          const [px, pz] = dirAt(p, p.to)
          return px * dx + pz * dz > 0.7
        })
        if (cur) run += cur.length
      }
      if (run > INNER_RUN_MAX) cand.delete(e)
    }
    for (const e of cand) {
      e.signal = -1
      e.signalGroup = -1
      e.innerSignal = true
    }
  }

  /**
   * エッジ上の距離 s、中心線からの横方向オフセット lateral（右がプラス）の位置を求める。
   */
  sample(edge: Edge, s: number, lateral: number, out: Sample): Sample {
    const i = edge.segmentAt(s)
    const x0 = edge.xs[i], z0 = edge.zs[i], y0 = edge.ys[i]
    const x1 = edge.xs[i + 1], z1 = edge.zs[i + 1], y1 = edge.ys[i + 1]
    const segLen = Math.max(edge.cum[i + 1] - edge.cum[i], 1e-4)
    const t = Math.min(Math.max((s - edge.cum[i]) / segLen, 0), 1)
    const dx = (x1 - x0) / segLen
    const dz = (z1 - z0) / segLen
    // 右方向 = (-dz, dx)
    out.x = x0 + (x1 - x0) * t - dz * lateral
    out.z = z0 + (z1 - z0) * t + dx * lateral
    out.y = y0 + (y1 - y0) * t
    out.dx = dx
    out.dz = dz
    out.grade = (y1 - y0) / segLen
    return out
  }

  /** 横オフセット → 車線の番号（小数。laneOffset の逆） */
  static lanePosOf(edge: Edge, lateral: number): number {
    if (edge.oneway) return lateral / LANE_WIDTH + (edge.lanes - 1) / 2
    const per = edge.simLanes
    const w = Math.min(LANE_WIDTH, edge.width / (per * 2 + 0.6))
    return (lateral + per * w) / w - 0.5
  }

  /**
   * 車線 lanePos（0=左端、小数もOK）の中心の横オフセット。
   * 対面通行の道路は、進む向きの左半分に車線がある（日本は左側通行）
   */
  static laneOffset(edge: Edge, lanePos: number): number {
    if (edge.oneway) return (lanePos - (edge.lanes - 1) / 2) * LANE_WIDTH
    const per = edge.simLanes
    const w = Math.min(LANE_WIDTH, edge.width / (per * 2 + 0.6))
    return -per * w + (lanePos + 0.5) * w
  }
}

/**
 * compactForSimulation() の CSR 置き場。エッジ番号で引くスカラー配列と、
 * 折れ線・つながり・方向規制の「開始位置配列＋中身配列」（CSR）からなる。
 * 長さと信号の位相（offset / green / start）は MOB の挙動に直結するため
 * Float64 で元の値を厳密に保持する。cx / cz / radius / width は利用側
 * （edgeGeom 等）でも Float32 に写される値なので Float32 で持つ
 */
interface SimEdgeStore {
  from: Int32Array | Float64Array
  to: Int32Array | Float64Array
  lanes: Uint16Array
  width: Float32Array
  limit: Uint16Array
  kind: Uint8Array
  flags: Uint8Array
  length: Float64Array
  cx: Float32Array
  cz: Float32Array
  radius: Float32Array
  reverseOf: Int32Array
  reverseId: Int32Array
  signal: Int8Array
  signalOffset: Float64Array
  signalGreen: Float64Array
  signalStart: Float64Array
  signalGroup: Int32Array
  ptStart: Uint32Array
  xs: Float32Array
  ys: Float32Array
  zs: Float32Array
  cum: Float32Array
  nextStart: Uint32Array
  nextIds: Int32Array
  prevStart: Uint32Array
  prevIds: Int32Array
  banStart: Uint32Array
  banTo: Int32Array
  /** 方向規制の時間帯（-1 = 終日） */
  banT0: Int16Array
  banT1: Int16Array
}

const SIM_KINDS: RoadKind[] = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service']
const SIM_FLAG_LINK = 1
const SIM_FLAG_ONEWAY = 2
const SIM_FLAG_BRIDGE = 4
const SIM_FLAG_TUNNEL = 8
const SIM_FLAG_SIM = 16
const SIM_FLAG_INNER_SIGNAL = 32
const SIM_FLAG_STOP_SIGN = 64

/**
 * 詰め替え後のエッジ（フライウェイト）。自分では id と CSR への参照だけを持ち、
 * Edge と同じプロパティ名で CSR を引く。TrafficSim / SignalPriority /
 * CongestionTracker は Edge としてそのまま使える（型は compactForSimulation 側で合わせる）。
 * 表示用文字列（name / ref / dest）と規制表示用フィールドは持たない
 */
class SimEdge {
  private readonly s: SimEdgeStore
  /** CSRの添字（常駐順の連番。部分構築では全域IDと一致しない） */
  private readonly idx: number
  /** 全域エッジID（MOBスナップショット・渋滞区間と一致する番号） */
  readonly id: number

  constructor(store: SimEdgeStore, idx: number, id: number) {
    this.s = store
    this.idx = idx
    this.id = id
  }

  get from(): number { return this.s.from[this.idx] }
  get to(): number { return this.s.to[this.idx] }
  get lanes(): number { return this.s.lanes[this.idx] }
  get width(): number { return this.s.width[this.idx] }
  get limit(): number { return this.s.limit[this.idx] }
  get kind(): RoadKind { return SIM_KINDS[this.s.kind[this.idx]] }
  get link(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_LINK) !== 0 }
  get oneway(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_ONEWAY) !== 0 }
  get bridge(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_BRIDGE) !== 0 }
  get tunnel(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_TUNNEL) !== 0 }
  /** 表示用文字列は詰め替えで捨てる */
  get name(): string { return '' }
  get ref(): string { return '' }
  get dest(): string { return '' }
  /**
   * 次のエッジ（CSR の subarray。length・添字・反復・indexOf・filter は
   * number[] と同じに使えるが、push 等の変更はできない）
   */
  get next(): Int32Array { return this.s.nextIds.subarray(this.s.nextStart[this.idx], this.s.nextStart[this.idx + 1]) }
  get prev(): Int32Array { return this.s.prevIds.subarray(this.s.prevStart[this.idx], this.s.prevStart[this.idx + 1]) }
  get xs(): Float32Array { return this.s.xs.subarray(this.s.ptStart[this.idx], this.s.ptStart[this.idx + 1]) }
  get ys(): Float32Array { return this.s.ys.subarray(this.s.ptStart[this.idx], this.s.ptStart[this.idx + 1]) }
  get zs(): Float32Array { return this.s.zs.subarray(this.s.ptStart[this.idx], this.s.ptStart[this.idx + 1]) }
  get cum(): Float32Array { return this.s.cum.subarray(this.s.ptStart[this.idx], this.s.ptStart[this.idx + 1]) }
  get length(): number { return this.s.length[this.idx] }
  get cx(): number { return this.s.cx[this.idx] }
  get cz(): number { return this.s.cz[this.idx] }
  get radius(): number { return this.s.radius[this.idx] }
  get sim(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_SIM) !== 0 }
  set sim(v: boolean) { this.setFlag(SIM_FLAG_SIM, v) }
  get reverseOf(): number { return this.s.reverseOf[this.idx] }
  set reverseOf(v: number) { this.s.reverseOf[this.idx] = v }
  get reverseId(): number { return this.s.reverseId[this.idx] }
  set reverseId(v: number) { this.s.reverseId[this.idx] = v }
  get signal(): number { return this.s.signal[this.idx] }
  set signal(v: number) { this.s.signal[this.idx] = v }
  get signalOffset(): number { return this.s.signalOffset[this.idx] }
  set signalOffset(v: number) { this.s.signalOffset[this.idx] = v }
  get signalGreen(): number { return this.s.signalGreen[this.idx] }
  set signalGreen(v: number) { this.s.signalGreen[this.idx] = v }
  get signalStart(): number { return this.s.signalStart[this.idx] }
  set signalStart(v: number) { this.s.signalStart[this.idx] = v }
  get signalGroup(): number { return this.s.signalGroup[this.idx] }
  set signalGroup(v: number) { this.s.signalGroup[this.idx] = v }
  get innerSignal(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_INNER_SIGNAL) !== 0 }
  set innerSignal(v: boolean) { this.setFlag(SIM_FLAG_INNER_SIGNAL, v) }
  get stopSign(): boolean { return (this.s.flags[this.idx] & SIM_FLAG_STOP_SIGN) !== 0 }
  set stopSign(v: boolean) { this.setFlag(SIM_FLAG_STOP_SIGN, v) }
  /** 方向規制（読むたびに組み立てる。判定は banned() が CSR を直接引く） */
  get turnBans(): { to: number; t?: [number, number] }[] {
    const out: { to: number; t?: [number, number] }[] = []
    for (let i = this.s.banStart[this.idx]; i < this.s.banStart[this.idx + 1]; i++) {
      out.push(this.s.banT0[i] < 0 ? { to: this.s.banTo[i] } : { to: this.s.banTo[i], t: [this.s.banT0[i], this.s.banT1[i]] })
    }
    return out
  }
  get noParking(): number { return 0 }
  get noParkingTime(): undefined { return undefined }
  get busLane(): number { return 0 }
  get busTime(): undefined { return undefined }
  get noUturn(): boolean { return false }
  get limitSrc(): number { return 0 }
  get taperStart(): null { return null }
  get taperEnd(): null { return null }

  private setFlag(flag: number, v: boolean): void {
    if (v) this.s.flags[this.idx] |= flag
    else this.s.flags[this.idx] &= ~flag
  }

  /** 終点から edge へ進むのが禁止されているか（Edge.banned と同じ） */
  banned(to: number, hour: number): boolean {
    for (let i = this.s.banStart[this.idx]; i < this.s.banStart[this.idx + 1]; i++) {
      if (this.s.banTo[i] !== to) continue
      if (this.s.banT0[i] < 0 || inTime([this.s.banT0[i], this.s.banT1[i]], hour)) return true
    }
    return false
  }

  get simLanes(): number {
    return this.oneway ? this.lanes : Math.max(1, Math.round(this.lanes / 2))
  }

  get pointCount(): number {
    return this.s.ptStart[this.idx + 1] - this.s.ptStart[this.idx]
  }

  px(i: number): number { return this.s.xs[this.s.ptStart[this.idx] + i] }
  pz(i: number): number { return this.s.zs[this.s.ptStart[this.idx] + i] }

  /** 距離 s が何番目の区間にあるか（Edge.segmentAt と同じ二分探索） */
  segmentAt(s: number): number {
    const start = this.s.ptStart[this.idx]
    const cum = this.s.cum
    let lo = 0
    let hi = this.pointCount - 2
    if (s <= 0) return 0
    if (s >= cum[start + hi + 1]) return hi
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (cum[start + mid] <= s) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** 構築時専用の操作は詰め替え後にはできない（中心線は確定済み） */
  subdivide(): never {
    throw new Error('compactForSimulation() 後のエッジは subdivide できません')
  }
  shiftLateral(): never {
    throw new Error('compactForSimulation() 後のエッジは shiftLateral できません')
  }
}
