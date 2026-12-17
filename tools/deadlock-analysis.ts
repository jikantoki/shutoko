/**
 * デッドロック検証ハーネスの解析ヘルパー（tools/traffic-map.ts から使う）。
 *
 * 共有コード（packages/shared）の公開情報だけから、次を数値化する:
 * - 車両ごとの「ほぼ止まったまま」の継続時間と、「一定距離も進んでいない」
 *   継続時間（進んだ距離ベース）。車両IDの再利用・実体化／密度戻しで
 *   誤って継続扱いしないよう、odo の巻き戻し・位置の跳び・サンプル欠落で
 *   追跡を切り直す。
 * - 前車（同車線の先行車、なければ次エッジ先頭の最後尾）への待ち関係の
 *   有向グラフと、その閉路（循環待ち）。合流譲り先・信号・一時停止への
 *   待ちは公開情報から取れないため含めない（前車関係のみ）。
 * - stuck 最大値・held 台数・停止台数の時系列（stuck の意味が変わっても
 *   比較できるよう、自前追跡の停止継続も併記する）。
 * - 密度セルの jam 張り付き（占有率 = count / (セル長×車線数/8m)）と、
 *   下流関係で環状につながる成分（jam 環）の検出・継続時間。
 *
 * このファイルは共有コードに依存しない純粋な解析だけを持つので、
 * 合成データの単体テスト（tools/test-deadlock-analysis.ts）で検証できる。
 */

// ---------------------------------------------------------------------------
// 地域フィルタ
// ---------------------------------------------------------------------------

export type RegionSpec =
  | { kind: 'bbox'; lat0: number; lon0: number; lat1: number; lon1: number }
  | { kind: 'circle'; lat: number; lon: number; radiusM: number }

export interface AreaPreset {
  name: string
  label: string
  lat: number
  lon: number
  radiusM: number
}

/** 銀座・霞が関をすぐ指定できるプリセット（中心＋半径） */
export const AREA_PRESETS: Record<string, AreaPreset> = {
  // 銀座四丁目交差点付近。丸の内〜新橋・築地側まで入る半径
  ginza: { name: 'ginza', label: '銀座', lat: 35.6717, lon: 139.7649, radiusM: 1500 },
  // 霞が関駅付近。官庁街〜虎ノ門・日比谷側まで入る半径
  kasumigaseki: { name: 'kasumigaseki', label: '霞が関', lat: 35.6738, lon: 139.7498, radiusM: 1200 },
}

export function areaPreset(name: string): RegionSpec {
  const p = AREA_PRESETS[name]
  if (!p) {
    throw new Error(`--area は ${Object.keys(AREA_PRESETS).join(' / ')} のどれかです（指定: ${name}）`)
  }
  return { kind: 'circle', lat: p.lat, lon: p.lon, radiusM: p.radiusM }
}

function parseNumbers(spec: string, n: number, opt: string): number[] {
  const parts = spec.split(',').map((s) => Number(s.trim()))
  if (parts.length !== n || parts.some((v) => !Number.isFinite(v))) {
    throw new Error(`${opt} は数値${n}個をカンマ区切りで指定してください（指定: ${spec}）`)
  }
  return parts
}

/** `--region lat0,lon0,lat1,lon1`（順序は問わない） */
export function parseRegionArg(spec: string): RegionSpec {
  const [a, b, c, d] = parseNumbers(spec, 4, '--region lat0,lon0,lat1,lon1')
  return {
    kind: 'bbox',
    lat0: Math.min(a, c),
    lon0: Math.min(b, d),
    lat1: Math.max(a, c),
    lon1: Math.max(b, d),
  }
}

/** `--near lat,lon,radiusM` */
export function parseNearArg(spec: string): RegionSpec {
  const [lat, lon, radiusM] = parseNumbers(spec, 3, '--near lat,lon,radiusM')
  if (radiusM <= 0) throw new Error('--near の半径は正の数にしてください')
  return { kind: 'circle', lat, lon, radiusM }
}

export function regionCenter(r: RegionSpec): { lat: number; lon: number } {
  return r.kind === 'circle'
    ? { lat: r.lat, lon: r.lon }
    : { lat: (r.lat0 + r.lat1) / 2, lon: (r.lon0 + r.lon1) / 2 }
}

export function describeRegion(r: RegionSpec | null): string {
  if (!r) return '全域'
  return r.kind === 'circle'
    ? `中心(${r.lat.toFixed(4)},${r.lon.toFixed(4)}) 半径${Math.round(r.radiusM)}m`
    : `緯度${r.lat0.toFixed(4)}〜${r.lat1.toFixed(4)} 経度${r.lon0.toFixed(4)}〜${r.lon1.toFixed(4)}`
}

const M_PER_DEG_LAT = 110_950
function mPerDegLon(lat: number): number {
  return 111_320 * Math.cos((lat * Math.PI) / 180)
}

/** 緯度経度が地域内か。marginM ぶん外側まで含める（待ち関係の境界用） */
export function regionContains(r: RegionSpec, lat: number, lon: number, marginM = 0): boolean {
  if (r.kind === 'circle') {
    const dy = (lat - r.lat) * M_PER_DEG_LAT
    const dx = (lon - r.lon) * mPerDegLon(r.lat)
    return Math.hypot(dx, dy) <= r.radiusM + marginM
  }
  const dLat = marginM / M_PER_DEG_LAT
  const dLon = marginM / mPerDegLon((r.lat0 + r.lat1) / 2)
  return lat >= r.lat0 - dLat && lat <= r.lat1 + dLat && lon >= r.lon0 - dLon && lon <= r.lon1 + dLon
}

// ---------------------------------------------------------------------------
// サンプル入力
// ---------------------------------------------------------------------------

export interface VehicleSample {
  /** sim 区分込みの一意キー（例: "ground:1000123"）。ID再利用は解析側で切り直す */
  key: string
  id: number
  sim: string
  edge: number
  /** 次に進むエッジ（-1 = 出口） */
  next: number
  lane: number
  /** エッジ始点からの距離（m） */
  s: number
  edgeLength: number
  /** 速度（m/s） */
  v: number
  held: boolean
  /** 共有コード側の stuck 値（意味が変わりうるので生値として扱う） */
  stuck: number
  /** 累計走行距離（m）。実体化・スポーンで 0 に戻る */
  odo: number
  /** ローカル座標（m）。位置の跳び検出用 */
  x: number
  z: number
  lat: number
  lon: number
  /** 地域内か（false は境界マージン内の補助ノード。集計には数えない） */
  inRegion: boolean
  /** 車長（m。省略時 5） */
  length?: number
  /** 道路名などの表示用ラベル */
  label?: string
  /** 解析側が書き込む停止継続秒数（閉路の代表値用） */
  stoppedSec?: number
  lowProgressSec?: number
}

export interface DensityCellSample {
  /** sim 区分込みの一意キー（例: "ground:12345:2" = sim:edge:bin） */
  key: string
  sim: string
  edge: number
  bin: number
  /** セル内の台数（小数） */
  count: number
  speed: number
  lat: number
  lon: number
  /** セルが受け持つ距離の範囲 [s0, s1]（m） */
  s0: number
  s1: number
  lanes: number
  inRegion: boolean
  /** 下流セルのキー候補（同じ sim 内。存在しないキーは無視される） */
  downstream: string[]
  label?: string
}

/** jam 占有率 = count / jam容量。jam容量はセル長×車線数/8m（密度側と同じ推定） */
export function jamOccupancy(c: Pick<DensityCellSample, 'count' | 's0' | 's1' | 'lanes'>): number {
  const jam = ((c.s1 - c.s0) * Math.max(1, c.lanes)) / 8
  return jam > 0 ? c.count / jam : 0
}

// ---------------------------------------------------------------------------
// 強連結成分（閉路・環の検出）
// ---------------------------------------------------------------------------

/** Kosaraju 法。nodes はキー一覧、edges は key → 行き先キー一覧 */
export function stronglyConnectedComponents(
  nodes: Iterable<string>,
  edges: Map<string, string[]>,
): string[][] {
  const nodeSet = new Set(nodes)
  const visited = new Set<string>()
  const order: string[] = []
  for (const start of nodeSet) {
    if (visited.has(start)) continue
    // 反復 DFS（再帰だと大きな成分でスタックが溢れる）
    const stack: [string, number][] = [[start, 0]]
    visited.add(start)
    while (stack.length) {
      const top = stack[stack.length - 1]
      const outs = edges.get(top[0]) ?? []
      if (top[1] < outs.length) {
        const next = outs[top[1]++]
        if (nodeSet.has(next) && !visited.has(next)) {
          visited.add(next)
          stack.push([next, 0])
        }
      } else {
        order.push(top[0])
        stack.pop()
      }
    }
  }
  const reverse = new Map<string, string[]>()
  for (const [from, outs] of edges) {
    if (!nodeSet.has(from)) continue
    for (const to of outs) {
      if (!nodeSet.has(to)) continue
      const list = reverse.get(to)
      if (list) list.push(from)
      else reverse.set(to, [from])
    }
  }
  const assigned = new Set<string>()
  const components: string[][] = []
  for (let i = order.length - 1; i >= 0; i--) {
    const start = order[i]
    if (assigned.has(start)) continue
    const comp: string[] = []
    const stack = [start]
    assigned.add(start)
    while (stack.length) {
      const cur = stack.pop()!
      comp.push(cur)
      for (const prev of reverse.get(cur) ?? []) {
        if (!assigned.has(prev)) {
          assigned.add(prev)
          stack.push(prev)
        }
      }
    }
    components.push(comp)
  }
  return components
}

// ---------------------------------------------------------------------------
// 待ち関係の閉路
// ---------------------------------------------------------------------------

export interface WaitCycle {
  size: number
  sim: string
  /** 成分内のエッジ数（相異なるもの） */
  edgeCount: number
  lat: number
  lon: number
  heldCount: number
  maxStoppedSec: number
  maxLowProgressSec: number
  memberIds: number[]
  memberKeys: string[]
}

export interface WaitGraphOptions {
  /** この速度以下（m/s）の車だけが「待っている」として辺を張る */
  waitSpeed: number
  /** 前車との車間（m）がこれ以下なら待ち関係とみなす */
  waitGapM: number
}

/**
 * 前車への待ち関係グラフを作る。
 * - 同エッジ同車線の先行車（車間が waitGapM 以下）
 * - 同車線に先行車がいない／遠い場合は、エッジ終点付近にいる車について
 *   次エッジ（v.next）先頭の最後尾車（同車線優先、なければ全車線の最小 s）
 * 合流譲り・信号・一時停止への待ちは含めない。
 */
export function buildWaitEdges(
  vehicles: VehicleSample[],
  opts: WaitGraphOptions,
): Map<string, string[]> {
  const byLane = new Map<string, VehicleSample[]>()
  const byEdge = new Map<string, VehicleSample[]>()
  for (const v of vehicles) {
    const lk = `${v.sim}|${v.edge}|${v.lane}`
    const laneList = byLane.get(lk)
    if (laneList) laneList.push(v)
    else byLane.set(lk, [v])
    const ek = `${v.sim}|${v.edge}`
    const edgeList = byEdge.get(ek)
    if (edgeList) edgeList.push(v)
    else byEdge.set(ek, [v])
  }
  const laneIndex = new Map<string, number>()
  for (const list of byLane.values()) {
    list.sort((a, b) => a.s - b.s)
    list.forEach((v, i) => laneIndex.set(v.key, i))
  }

  const edges = new Map<string, string[]>()
  for (const v of vehicles) {
    if (v.v > opts.waitSpeed) continue
    let leader: VehicleSample | undefined
    let gap = Infinity
    const laneList = byLane.get(`${v.sim}|${v.edge}|${v.lane}`)!
    // 同車線で自分の次にいる車（s 昇順。ほぼ同位置の重なりは飛ばす）
    let li = (laneIndex.get(v.key) ?? -1) + 1
    while (li < laneList.length && laneList[li].s <= v.s + 0.01) li++
    if (li < laneList.length) {
      leader = laneList[li]
      gap = leader.s - (leader.length ?? 5) - v.s
    }
    if ((!leader || gap > opts.waitGapM) && v.next >= 0) {
      const remain = v.edgeLength - v.s
      if (remain <= opts.waitGapM + 10) {
        const nextLane = byLane.get(`${v.sim}|${v.next}|${v.lane}`) ?? []
        const nextAll = byEdge.get(`${v.sim}|${v.next}`) ?? []
        const tail = (list: VehicleSample[]) =>
          list.reduce<VehicleSample | undefined>(
            (best, c) => (c.key !== v.key && (!best || c.s < best.s) ? c : best),
            undefined,
          )
        const cand = tail(nextLane) ?? tail(nextAll)
        if (cand) {
          const candGap = remain + cand.s - (cand.length ?? 5)
          // 同車線の先行車より近い場合だけ次エッジ側を前車とする
          if (candGap < gap) {
            leader = cand
            gap = candGap
          }
        }
      }
    }
    if (leader && leader.key !== v.key && gap <= opts.waitGapM && gap >= -15) {
      edges.set(v.key, [leader.key])
    }
  }
  return edges
}

/** 待ち関係の閉路（サイズ2以上の強連結成分）を規模の大きい順に返す */
export function findWaitCycles(
  vehicles: VehicleSample[],
  opts: WaitGraphOptions,
): WaitCycle[] {
  const edges = buildWaitEdges(vehicles, opts)
  const byKey = new Map(vehicles.map((v) => [v.key, v]))
  const cycles: WaitCycle[] = []
  for (const comp of stronglyConnectedComponents(edges.keys(), edges)) {
    if (comp.length < 2) continue
    const members = comp.map((k) => byKey.get(k)!).filter(Boolean)
    if (members.length < 2) continue
    cycles.push({
      size: members.length,
      sim: members[0].sim,
      edgeCount: new Set(members.map((m) => m.edge)).size,
      lat: members.reduce((a, m) => a + m.lat, 0) / members.length,
      lon: members.reduce((a, m) => a + m.lon, 0) / members.length,
      heldCount: members.filter((m) => m.held).length,
      maxStoppedSec: Math.max(0, ...members.map((m) => m.stoppedSec ?? 0)),
      maxLowProgressSec: Math.max(0, ...members.map((m) => m.lowProgressSec ?? 0)),
      memberIds: members.slice(0, 20).map((m) => m.id),
      memberKeys: members.map((m) => m.key),
    })
  }
  return cycles.sort((a, b) => b.size - a.size)
}

// ---------------------------------------------------------------------------
// 密度セルの jam 環
// ---------------------------------------------------------------------------

export interface JamRing {
  size: number
  /** 地域内のセル数 */
  inRegionSize: number
  sim: string
  edgeCount: number
  lat: number
  lon: number
  maxOccupancy: number
  memberKeys: string[]
}

/** 占有率が threshold 以上のセル同士の下流関係で環状につながる成分 */
export function findJamRings(cells: DensityCellSample[], threshold: number): JamRing[] {
  const jammed = cells.filter((c) => jamOccupancy(c) >= threshold)
  const jammedKeys = new Set(jammed.map((c) => c.key))
  const edges = new Map<string, string[]>()
  for (const c of jammed) {
    const outs = c.downstream.filter((k) => jammedKeys.has(k) && k !== c.key)
    if (outs.length) edges.set(c.key, outs)
  }
  const byKey = new Map(jammed.map((c) => [c.key, c]))
  const rings: JamRing[] = []
  for (const comp of stronglyConnectedComponents(jammedKeys, edges)) {
    if (comp.length < 2) continue
    const members = comp.map((k) => byKey.get(k)!).filter(Boolean)
    if (members.length < 2) continue
    rings.push({
      size: members.length,
      inRegionSize: members.filter((m) => m.inRegion).length,
      sim: members[0].sim,
      edgeCount: new Set(members.map((m) => m.edge)).size,
      lat: members.reduce((a, m) => a + m.lat, 0) / members.length,
      lon: members.reduce((a, m) => a + m.lon, 0) / members.length,
      maxOccupancy: Math.max(...members.map((m) => jamOccupancy(m))),
      memberKeys: members.slice(0, 20).map((m) => m.key),
    })
  }
  return rings.sort((a, b) => b.size - a.size)
}

// ---------------------------------------------------------------------------
// 時系列アナライザ
// ---------------------------------------------------------------------------

export interface DeadlockOptions {
  /** 「ほぼ止まった」とみなす速度（m/s） */
  stopSpeed: number
  /** この距離（m）進んだら停止継続・低進捗継続を切り直す */
  progressWindowM: number
  waitSpeed: number
  waitGapM: number
  /** 継続時間の分布しきい値（秒） */
  thresholdsSec: number[]
  /** jam 張り付きの占有率しきい値 [緩い, 厳しい] */
  jamThresholds: [number, number]
  topN: number
  regionLabel: string
}

export const DEADLOCK_DEFAULTS: DeadlockOptions = {
  stopSpeed: 0.5,
  progressWindowM: 10,
  waitSpeed: 2.0,
  waitGapM: 25,
  thresholdsSec: [30, 60, 120, 300],
  jamThresholds: [0.85, 0.92],
  topN: 10,
  regionLabel: '全域',
}

export interface DeadlockSamplePoint {
  /** 計測開始からの秒 */
  t: number
  vehicles: number
  stopped: number
  held: number
  stuckMax: number
  stuckOver10: number
  stoppedOver60: number
  lowProgressOver60: number
  cycles: number
  cycleVehicles: number
  largestCycle: number
  jamCellsLo: number
  jamCellsHi: number
  jamRings: number
  jamRingCells: number
  maxOccupancy: number
}

interface VehicleTrack {
  lastT: number
  lastOdo: number
  lastX: number
  lastZ: number
  inStopped: boolean
  stoppedSec: number
  stoppedAnchorOdo: number
  lowProgressSec: number
  lowProgressAnchorOdo: number
  sample: VehicleSample
}

interface CellTrack {
  sec: number
  sample: DensityCellSample
  occupancy: number
}

type OverCounts = Record<string, number>

function overCounts(values: number[], thresholds: number[]): OverCounts {
  const out: OverCounts = {}
  for (const th of thresholds) out[String(th)] = values.filter((v) => v >= th).length
  return out
}

function mergePeakOver(peak: OverCounts, cur: OverCounts): void {
  for (const k of Object.keys(cur)) peak[k] = Math.max(peak[k] ?? 0, cur[k])
}

export interface DeadlockSummary {
  regionLabel: string
  options: Omit<DeadlockOptions, 'regionLabel'>
  samples: number
  /** 記録区間の長さ（秒。暖機中のサンプルは含めない） */
  recordedSec: number
  stopped: {
    peakMaxSec: number
    finalMaxSec: number
    peakOver: OverCounts
    finalOver: OverCounts
    topFinal: { id: number; sim: string; edge: number; label: string; lat: number; lon: number; sec: number; held: boolean; stuck: number }[]
  }
  lowProgress: {
    peakMaxSec: number
    finalMaxSec: number
    peakOver: OverCounts
    finalOver: OverCounts
  }
  stuck: { peakMax: number; finalMax: number; peakOver10: number; finalOver10: number }
  held: { peak: number; final: number; mean: number }
  cycles: {
    peakCount: number
    finalCount: number
    peakVehicles: number
    finalVehicles: number
    largestEver: number
    /** 閉路が存在した記録時間の合計（秒） */
    presentSec: number
    /** 閉路が途切れず存在した最長（秒） */
    longestPresentSec: number
    finalTop: WaitCycle[]
    peakTop: WaitCycle[]
  }
  jam: {
    thresholds: [number, number]
    peakCellsLo: number
    finalCellsLo: number
    peakCellsHi: number
    finalCellsHi: number
    maxOccupancy: number
    peakRings: number
    finalRings: number
    peakRingCells: number
    finalRingCells: number
    largestRingEver: number
    presentSec: number
    longestPresentSec: number
    cellDuration: {
      peakMaxSec: number
      finalMaxSec: number
      peakOver: OverCounts
      finalOver: OverCounts
      topFinal: { key: string; edge: number; bin: number; label: string; lat: number; lon: number; sec: number; occupancy: number }[]
    }
    finalTopRings: JamRing[]
  }
  /** 記録区間を最大10等分した平均（推移の要約） */
  buckets: { t0: number; t1: number; held: number; stopped: number; stuckMax: number; cycleVehicles: number; jamRingCells: number }[]
  series: DeadlockSamplePoint[]
  notes: string[]
}

export class DeadlockAnalyzer {
  private readonly opts: DeadlockOptions
  private tracks = new Map<string, VehicleTrack>()
  private cellTracks = new Map<string, CellTrack>()
  private lastSampleT: number | null = null
  private lastRecordedT: number | null = null
  private series: DeadlockSamplePoint[] = []

  // 記録区間だけのピーク（暖機は継続時間の土台にだけ使う）
  private peakStoppedMax = 0
  private peakLowProgressMax = 0
  private peakStoppedOver: OverCounts = {}
  private peakLowProgressOver: OverCounts = {}
  private peakStuckMax = 0
  private peakStuckOver10 = 0
  private peakHeld = 0
  private heldSum = 0
  private peakCycleCount = 0
  private peakCycleVehicles = 0
  private largestCycle = 0
  private peakCyclesTop: WaitCycle[] = []
  private cyclePresentSec = 0
  private cycleRunSec = 0
  private cycleLongestRunSec = 0
  private peakJamLo = 0
  private peakJamHi = 0
  private maxOccupancy = 0
  private peakRings = 0
  private peakRingCells = 0
  private largestRing = 0
  private ringPresentSec = 0
  private ringRunSec = 0
  private ringLongestRunSec = 0
  private peakCellDurMax = 0
  private peakCellOver: OverCounts = {}

  private finalPoint: DeadlockSamplePoint | null = null
  private finalCycles: WaitCycle[] = []
  private finalRings: JamRing[] = []
  private finalStoppedOver: OverCounts = {}
  private finalLowProgressOver: OverCounts = {}
  private finalCellOver: OverCounts = {}

  constructor(opts: Partial<DeadlockOptions> = {}) {
    this.opts = { ...DEADLOCK_DEFAULTS, ...opts }
  }

  /**
   * 1サンプル取り込む。t は単調増加するシミュレーション時刻（秒）。
   * record=false（暖機中）は継続時間の追跡だけ行い、ピーク・時系列には入れない。
   * densityMaxOccupancy は、呼び出し側が低占有セルを間引いた場合に
   * 全セルの最大占有率を別途渡すためのもの。
   */
  sample(
    t: number,
    vehicles: VehicleSample[],
    cells: DensityCellSample[],
    extra: { record?: boolean; densityMaxOccupancy?: number } = {},
  ): DeadlockSamplePoint {
    const record = extra.record ?? true
    const dt = this.lastSampleT === null ? 0 : Math.max(0, t - this.lastSampleT)
    this.lastSampleT = t
    const o = this.opts

    // --- 車両の停止継続・低進捗継続 ---
    const seen = new Set<string>()
    for (const v of vehicles) {
      seen.add(v.key)
      let tr = this.tracks.get(v.key)
      if (tr) {
        const jump = Math.hypot(v.x - tr.lastX, v.z - tr.lastZ)
        const odoDelta = v.odo - tr.lastOdo
        // ID再利用・実体化・スポーン直し: odo 巻き戻し、ありえない跳びで切り直す
        if (odoDelta < -0.01 || odoDelta > 70 * dt + 50 || jump > 70 * dt + 50) tr = undefined
      }
      if (!tr) {
        tr = {
          lastT: t,
          lastOdo: v.odo,
          lastX: v.x,
          lastZ: v.z,
          inStopped: v.v <= o.stopSpeed,
          stoppedSec: 0,
          stoppedAnchorOdo: v.odo,
          lowProgressSec: 0,
          lowProgressAnchorOdo: v.odo,
          sample: v,
        }
        this.tracks.set(v.key, tr)
      } else {
        const step = Math.max(0, t - tr.lastT)
        if (v.v <= o.stopSpeed) {
          if (tr.inStopped) tr.stoppedSec += step
          else {
            tr.inStopped = true
            tr.stoppedSec = 0
            tr.stoppedAnchorOdo = v.odo
          }
          // 低速のまま這って進んだ場合は「止まったまま」とは数え直す
          if (v.odo - tr.stoppedAnchorOdo > o.progressWindowM) {
            tr.stoppedSec = 0
            tr.stoppedAnchorOdo = v.odo
          }
        } else {
          tr.inStopped = false
          tr.stoppedSec = 0
          tr.stoppedAnchorOdo = v.odo
        }
        if (v.odo - tr.lowProgressAnchorOdo >= o.progressWindowM) {
          tr.lowProgressAnchorOdo = v.odo
          tr.lowProgressSec = 0
        } else {
          tr.lowProgressSec += step
        }
        tr.lastT = t
        tr.lastOdo = v.odo
        tr.lastX = v.x
        tr.lastZ = v.z
        tr.sample = v
      }
      v.stoppedSec = tr.stoppedSec
      v.lowProgressSec = tr.lowProgressSec
    }
    // 見えなくなった車（密度戻し・出口・地域外へ）は追跡を終える。
    // 同じIDで戻ってきても新しい継続として数える。
    for (const key of this.tracks.keys()) {
      if (!seen.has(key)) this.tracks.delete(key)
    }

    // --- 密度セルの jam 張り付き継続 ---
    const [jamLo, jamHi] = o.jamThresholds
    const jamSeen = new Set<string>()
    let sampleMaxOcc = extra.densityMaxOccupancy ?? 0
    for (const c of cells) {
      const occ = jamOccupancy(c)
      if (c.inRegion && occ > sampleMaxOcc) sampleMaxOcc = occ
      if (occ < jamLo) continue
      jamSeen.add(c.key)
      const tr = this.cellTracks.get(c.key)
      if (tr) {
        tr.sec += dt
        tr.sample = c
        tr.occupancy = occ
      } else {
        this.cellTracks.set(c.key, { sec: 0, sample: c, occupancy: occ })
      }
    }
    for (const key of this.cellTracks.keys()) {
      if (!jamSeen.has(key)) this.cellTracks.delete(key)
    }

    // --- その時点の集計（地域内のみ。閉路・環はマージン込みで検出し地域内を含むものだけ数える） ---
    const inRegion = vehicles.filter((v) => v.inRegion)
    const stoppedSecs = inRegion.map((v) => v.stoppedSec ?? 0)
    const lowSecs = inRegion.map((v) => v.lowProgressSec ?? 0)
    const inRegionKeys = new Set(inRegion.map((v) => v.key))
    const cyclesUsed = findWaitCycles(vehicles, o).filter((c) =>
      c.memberKeys.some((k) => inRegionKeys.has(k)),
    )
    const ringsAll = findJamRings(cells, jamLo)
    const rings = ringsAll.filter((r) => r.inRegionSize > 0)
    const jamCellsLo = cells.filter((c) => c.inRegion && jamOccupancy(c) >= jamLo).length
    const jamCellsHi = cells.filter((c) => c.inRegion && jamOccupancy(c) >= jamHi).length

    const point: DeadlockSamplePoint = {
      t,
      vehicles: inRegion.length,
      stopped: inRegion.filter((v) => v.v <= o.stopSpeed).length,
      held: inRegion.filter((v) => v.held).length,
      stuckMax: Math.max(0, ...inRegion.map((v) => v.stuck)),
      stuckOver10: inRegion.filter((v) => v.stuck >= 10).length,
      stoppedOver60: stoppedSecs.filter((s) => s >= 60).length,
      lowProgressOver60: lowSecs.filter((s) => s >= 60).length,
      cycles: cyclesUsed.length,
      cycleVehicles: cyclesUsed.reduce((a, c) => a + c.size, 0),
      largestCycle: Math.max(0, ...cyclesUsed.map((c) => c.size)),
      jamCellsLo,
      jamCellsHi,
      jamRings: rings.length,
      jamRingCells: rings.reduce((a, r) => a + r.inRegionSize, 0),
      maxOccupancy: sampleMaxOcc,
    }

    if (record) {
      const rdt = this.lastRecordedT === null ? 0 : Math.max(0, t - this.lastRecordedT)
      this.lastRecordedT = t
      this.series.push(point)
      this.finalPoint = point
      this.finalCycles = cyclesUsed
      this.finalRings = rings
      this.finalStoppedOver = overCounts(stoppedSecs, o.thresholdsSec)
      this.finalLowProgressOver = overCounts(lowSecs, o.thresholdsSec)
      mergePeakOver(this.peakStoppedOver, this.finalStoppedOver)
      mergePeakOver(this.peakLowProgressOver, this.finalLowProgressOver)
      this.peakStoppedMax = Math.max(this.peakStoppedMax, ...stoppedSecs, 0)
      this.peakLowProgressMax = Math.max(this.peakLowProgressMax, ...lowSecs, 0)
      this.peakStuckMax = Math.max(this.peakStuckMax, point.stuckMax)
      this.peakStuckOver10 = Math.max(this.peakStuckOver10, point.stuckOver10)
      this.peakHeld = Math.max(this.peakHeld, point.held)
      this.heldSum += point.held
      if (point.cycles > 0) {
        this.cyclePresentSec += rdt
        this.cycleRunSec += rdt
        this.cycleLongestRunSec = Math.max(this.cycleLongestRunSec, this.cycleRunSec)
      } else {
        this.cycleRunSec = 0
      }
      if (point.cycleVehicles > this.peakCycleVehicles) {
        this.peakCycleVehicles = point.cycleVehicles
        this.peakCyclesTop = cyclesUsed.slice(0, o.topN)
      }
      this.peakCycleCount = Math.max(this.peakCycleCount, point.cycles)
      this.largestCycle = Math.max(this.largestCycle, point.largestCycle)
      this.peakJamLo = Math.max(this.peakJamLo, jamCellsLo)
      this.peakJamHi = Math.max(this.peakJamHi, jamCellsHi)
      this.maxOccupancy = Math.max(this.maxOccupancy, sampleMaxOcc)
      if (rings.length > 0) {
        this.ringPresentSec += rdt
        this.ringRunSec += rdt
        this.ringLongestRunSec = Math.max(this.ringLongestRunSec, this.ringRunSec)
      } else {
        this.ringRunSec = 0
      }
      this.peakRings = Math.max(this.peakRings, rings.length)
      this.peakRingCells = Math.max(this.peakRingCells, point.jamRingCells)
      this.largestRing = Math.max(this.largestRing, ...rings.map((r) => r.size), 0)
      const cellSecs = [...this.cellTracks.values()]
        .filter((tr) => tr.sample.inRegion)
        .map((tr) => tr.sec)
      this.finalCellOver = overCounts(cellSecs, o.thresholdsSec)
      mergePeakOver(this.peakCellOver, this.finalCellOver)
      this.peakCellDurMax = Math.max(this.peakCellDurMax, ...cellSecs, 0)
    }
    return point
  }

  summary(): DeadlockSummary {
    const o = this.opts
    const inRegionTracks = [...this.tracks.values()].filter((tr) => tr.sample.inRegion)
    const topFinal = [...inRegionTracks]
      .sort((a, b) => b.stoppedSec - a.stoppedSec)
      .slice(0, o.topN)
      .map((tr) => ({
        id: tr.sample.id,
        sim: tr.sample.sim,
        edge: tr.sample.edge,
        label: tr.sample.label ?? '',
        lat: tr.sample.lat,
        lon: tr.sample.lon,
        sec: tr.stoppedSec,
        held: tr.sample.held,
        stuck: tr.sample.stuck,
      }))
    const cellTracksIn = [...this.cellTracks.values()].filter((tr) => tr.sample.inRegion)
    const buckets: DeadlockSummary['buckets'] = []
    if (this.series.length) {
      const t0 = this.series[0].t
      const t1 = this.series[this.series.length - 1].t
      const n = Math.min(10, this.series.length)
      for (let i = 0; i < n; i++) {
        const from = Math.floor((i * this.series.length) / n)
        const to = Math.max(from + 1, Math.floor(((i + 1) * this.series.length) / n))
        const slice = this.series.slice(from, to)
        const mean = (f: (p: DeadlockSamplePoint) => number) =>
          slice.reduce((a, p) => a + f(p), 0) / slice.length
        buckets.push({
          t0: t0 + ((t1 - t0) * i) / n,
          t1: t0 + ((t1 - t0) * (i + 1)) / n,
          held: mean((p) => p.held),
          stopped: mean((p) => p.stopped),
          stuckMax: mean((p) => p.stuckMax),
          cycleVehicles: mean((p) => p.cycleVehicles),
          jamRingCells: mean((p) => p.jamRingCells),
        })
      }
    }
    const fp = this.finalPoint
    return {
      regionLabel: o.regionLabel,
      options: {
        stopSpeed: o.stopSpeed,
        progressWindowM: o.progressWindowM,
        waitSpeed: o.waitSpeed,
        waitGapM: o.waitGapM,
        thresholdsSec: o.thresholdsSec,
        jamThresholds: o.jamThresholds,
        topN: o.topN,
      },
      samples: this.series.length,
      recordedSec: this.series.length
        ? this.series[this.series.length - 1].t - this.series[0].t
        : 0,
      stopped: {
        peakMaxSec: this.peakStoppedMax,
        finalMaxSec: Math.max(0, ...inRegionTracks.map((tr) => tr.stoppedSec)),
        peakOver: this.peakStoppedOver,
        finalOver: this.finalStoppedOver,
        topFinal,
      },
      lowProgress: {
        peakMaxSec: this.peakLowProgressMax,
        finalMaxSec: Math.max(0, ...inRegionTracks.map((tr) => tr.lowProgressSec)),
        peakOver: this.peakLowProgressOver,
        finalOver: this.finalLowProgressOver,
      },
      stuck: {
        peakMax: this.peakStuckMax,
        finalMax: fp?.stuckMax ?? 0,
        peakOver10: this.peakStuckOver10,
        finalOver10: fp?.stuckOver10 ?? 0,
      },
      held: {
        peak: this.peakHeld,
        final: fp?.held ?? 0,
        mean: this.series.length ? this.heldSum / this.series.length : 0,
      },
      cycles: {
        peakCount: this.peakCycleCount,
        finalCount: fp?.cycles ?? 0,
        peakVehicles: this.peakCycleVehicles,
        finalVehicles: fp?.cycleVehicles ?? 0,
        largestEver: this.largestCycle,
        presentSec: this.cyclePresentSec,
        longestPresentSec: this.cycleLongestRunSec,
        finalTop: this.finalCycles.slice(0, o.topN),
        peakTop: this.peakCyclesTop,
      },
      jam: {
        thresholds: o.jamThresholds,
        peakCellsLo: this.peakJamLo,
        finalCellsLo: fp?.jamCellsLo ?? 0,
        peakCellsHi: this.peakJamHi,
        finalCellsHi: fp?.jamCellsHi ?? 0,
        maxOccupancy: this.maxOccupancy,
        peakRings: this.peakRings,
        finalRings: fp?.jamRings ?? 0,
        peakRingCells: this.peakRingCells,
        finalRingCells: fp?.jamRingCells ?? 0,
        largestRingEver: this.largestRing,
        presentSec: this.ringPresentSec,
        longestPresentSec: this.ringLongestRunSec,
        cellDuration: {
          peakMaxSec: this.peakCellDurMax,
          finalMaxSec: Math.max(0, ...cellTracksIn.map((tr) => tr.sec)),
          peakOver: this.peakCellOver,
          finalOver: this.finalCellOver,
          topFinal: [...cellTracksIn]
            .sort((a, b) => b.sec - a.sec)
            .slice(0, o.topN)
            .map((tr) => ({
              key: tr.sample.key,
              edge: tr.sample.edge,
              bin: tr.sample.bin,
              label: tr.sample.label ?? '',
              lat: tr.sample.lat,
              lon: tr.sample.lon,
              sec: tr.sec,
              occupancy: tr.occupancy,
            })),
        },
        finalTopRings: this.finalRings.slice(0, o.topN),
      },
      buckets,
      series: this.series,
      notes: [
        '待ち関係は前車（同車線の先行車・次エッジ先頭の最後尾）のみ。合流譲り・信号・一時停止への待ちは公開情報から取れないため含めない',
        '停止継続は実体車両のみ。密度セル内の車両は jam 張り付き側で見る',
        '地域指定時は境界マージン内の車両・セルも閉路/環検出の補助ノードに含めるが、台数集計は地域内のみ',
      ],
    }
  }
}

// ---------------------------------------------------------------------------
// 前後比較
// ---------------------------------------------------------------------------

/** --compare 用。旧JSON（deadlock なし）でも落ちず、その旨を返す */
export function compareDeadlockLines(
  a: DeadlockSummary | undefined,
  b: DeadlockSummary | undefined,
): string[] {
  if (!a && !b) return ['デッドロック指標: 両方とも旧形式（指標なし）のため比較不可']
  if (!a) return ['デッドロック指標: 比較元が旧形式（指標なし）のため前後差は出せない。比較先の値のみ下に表示', ...deadlockHeadlineLines(b!)]
  if (!b) return ['デッドロック指標: 比較先が旧形式（指標なし）のため前後差は出せない。比較元の値のみ下に表示', ...deadlockHeadlineLines(a)]
  const lines: string[] = []
  if (a.regionLabel !== b.regionLabel) {
    lines.push(`デッドロック指標: 地域が違う（${a.regionLabel} → ${b.regionLabel}）ため単純比較は不可`)
  }
  const row = (label: string, x: number, y: number, unit = '', digits = 0) => {
    const d = y - x
    lines.push(
      `  ${label}: ${x.toFixed(digits)}${unit} → ${y.toFixed(digits)}${unit} (${d >= 0 ? '+' : ''}${d.toFixed(digits)}${unit})`,
    )
  }
  lines.push('デッドロック指標（前 → 後）:')
  row('停止継続 最大（ピーク）', a.stopped.peakMaxSec, b.stopped.peakMaxSec, '秒')
  row('停止継続 60秒超（ピーク台数）', a.stopped.peakOver['60'] ?? 0, b.stopped.peakOver['60'] ?? 0, '台')
  row('停止継続 120秒超（ピーク台数）', a.stopped.peakOver['120'] ?? 0, b.stopped.peakOver['120'] ?? 0, '台')
  row('低進捗継続 最大（ピーク）', a.lowProgress.peakMaxSec, b.lowProgress.peakMaxSec, '秒')
  row('低進捗継続 120秒超（ピーク台数）', a.lowProgress.peakOver['120'] ?? 0, b.lowProgress.peakOver['120'] ?? 0, '台')
  row('stuck 最大（ピーク）', a.stuck.peakMax, b.stuck.peakMax, '', 1)
  row('held 台数（平均）', a.held.mean, b.held.mean, '台', 1)
  row('held 台数（ピーク）', a.held.peak, b.held.peak, '台')
  row('待ち閉路 件数（ピーク）', a.cycles.peakCount, b.cycles.peakCount, '件')
  row('待ち閉路 巻き込まれ台数（ピーク）', a.cycles.peakVehicles, b.cycles.peakVehicles, '台')
  row('待ち閉路 最大規模', a.cycles.largestEver, b.cycles.largestEver, '台')
  row('待ち閉路 存在時間（合計）', a.cycles.presentSec, b.cycles.presentSec, '秒')
  row('待ち閉路 最長連続', a.cycles.longestPresentSec, b.cycles.longestPresentSec, '秒')
  row(`jam張り付きセル ${a.jam.thresholds[0]}以上（ピーク）`, a.jam.peakCellsLo, b.jam.peakCellsLo, 'セル')
  row(`jam張り付きセル ${a.jam.thresholds[1]}以上（ピーク）`, a.jam.peakCellsHi, b.jam.peakCellsHi, 'セル')
  row('jam環 件数（ピーク）', a.jam.peakRings, b.jam.peakRings, '件')
  row('jam環 セル数（ピーク）', a.jam.peakRingCells, b.jam.peakRingCells, 'セル')
  row('jam環 最大規模', a.jam.largestRingEver, b.jam.largestRingEver, 'セル')
  row('jam環 最長連続', a.jam.longestPresentSec, b.jam.longestPresentSec, '秒')
  row('jamセル張り付き継続 最大（ピーク）', a.jam.cellDuration.peakMaxSec, b.jam.cellDuration.peakMaxSec, '秒')
  return lines
}

/** 実行直後のコンソール表示用サマリ行 */
export function deadlockHeadlineLines(d: DeadlockSummary): string[] {
  const lines: string[] = []
  lines.push(`デッドロック指標（地域: ${d.regionLabel}、記録${d.samples}サンプル/${d.recordedSec.toFixed(0)}秒）:`)
  lines.push(
    `  停止継続 最大 ピーク${d.stopped.peakMaxSec.toFixed(0)}秒 最終${d.stopped.finalMaxSec.toFixed(0)}秒 60秒超ピーク${d.stopped.peakOver['60'] ?? 0}台 120秒超ピーク${d.stopped.peakOver['120'] ?? 0}台 300秒超ピーク${d.stopped.peakOver['300'] ?? 0}台`,
  )
  lines.push(
    `  低進捗継続（${d.options.progressWindowM}m進むまで） 最大 ピーク${d.lowProgress.peakMaxSec.toFixed(0)}秒 最終${d.lowProgress.finalMaxSec.toFixed(0)}秒 120秒超ピーク${d.lowProgress.peakOver['120'] ?? 0}台`,
  )
  lines.push(
    `  stuck最大 ピーク${d.stuck.peakMax.toFixed(1)} 最終${d.stuck.finalMax.toFixed(1)} held 平均${d.held.mean.toFixed(1)}台 ピーク${d.held.peak}台 最終${d.held.final}台`,
  )
  lines.push(
    `  待ち閉路 ピーク${d.cycles.peakCount}件/${d.cycles.peakVehicles}台 最大規模${d.cycles.largestEver}台 存在合計${d.cycles.presentSec.toFixed(0)}秒 最長連続${d.cycles.longestPresentSec.toFixed(0)}秒 最終${d.cycles.finalCount}件/${d.cycles.finalVehicles}台`,
  )
  for (const c of d.cycles.peakTop.slice(0, 3)) {
    lines.push(
      `    閉路代表（ピーク時）: ${c.size}台 ${c.sim} エッジ${c.edgeCount}本 held${c.heldCount}台 最大停止${c.maxStoppedSec.toFixed(0)}秒 (${c.lat.toFixed(4)},${c.lon.toFixed(4)})`,
    )
  }
  lines.push(
    `  jam張り付き ${d.jam.thresholds[0]}以上ピーク${d.jam.peakCellsLo}セル ${d.jam.thresholds[1]}以上ピーク${d.jam.peakCellsHi}セル 最大占有率${d.jam.maxOccupancy.toFixed(2)} セル継続最大ピーク${d.jam.cellDuration.peakMaxSec.toFixed(0)}秒`,
  )
  lines.push(
    `  jam環 ピーク${d.jam.peakRings}件/${d.jam.peakRingCells}セル 最大規模${d.jam.largestRingEver}セル 存在合計${d.jam.presentSec.toFixed(0)}秒 最長連続${d.jam.longestPresentSec.toFixed(0)}秒 最終${d.jam.finalRings}件/${d.jam.finalRingCells}セル`,
  )
  for (const r of d.jam.finalTopRings.slice(0, 3)) {
    lines.push(
      `    jam環代表（最終）: ${r.size}セル ${r.sim} エッジ${r.edgeCount}本 最大占有率${r.maxOccupancy.toFixed(2)} (${r.lat.toFixed(4)},${r.lon.toFixed(4)})`,
    )
  }
  if (d.stopped.topFinal.length && d.stopped.topFinal[0].sec >= 30) {
    lines.push('  停止継続の長い車（最終）:')
    for (const v of d.stopped.topFinal.slice(0, 5)) {
      lines.push(
        `    ${v.sec.toFixed(0)}秒 ${v.sim} id${v.id} ${v.label} held=${v.held} stuck=${v.stuck.toFixed(1)} (${v.lat.toFixed(4)},${v.lon.toFixed(4)})`,
      )
    }
  }
  return lines
}
