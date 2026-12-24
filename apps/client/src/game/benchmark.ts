/**
 * グラフィックの自動設定ベンチマークの判定ロジックと固定条件。
 *
 * 方式: オフライン（ブラウザ内シミュレーション）に切り替えて、首都高C1の
 * 決まった区間を自動運転しながら画質プリセット（低→中→高→最高）を軽い順に試し、
 * フレーム時間を記録して、目標fpsを満たす一番上のプリセットを採用する。
 * 軽い順なので、目標未達が出た時点でそれより重い画質も満たせないと判断して
 * 計測を打ち切り、目標を満たした最後の画質（最低でも未達なら「低」）で確定する。
 * これにより、性能が足りない端末ほど早く終わる（全段階測る場合の約30秒が上限）。
 * サーバーには一切接続しないので、信号優先要求・違反歴・事故記録・他プレイヤーへの
 * 影響はない（Game.ts 側でも記録系を止める）。
 *
 * 固定条件（再現性のため）:
 * - 経路: 都心環状線のうち原点（東京駅付近）に一番近い本線エッジから、
 *   分岐では本線側（直進に一番近い向き）を選んで約900m先まで
 * - 車種: セダン、開始速度 50km/h で走行開始
 * - 時刻: 昼12時固定、天気: 晴れ固定、風: なし
 * - MOB台数: オフライン固定 3000台（描画負荷の再現性のため）
 * - カメラ: 追従（chase）
 *
 * 計測: プリセット切替直後の BENCH_WARMUP_SEC は読み込み・シェーダーコンパイル
 * 待ちとして捨て、その後 BENCH_MEASURE_SEC のフレーム間隔を記録する。
 * 250msを超えるフレーム（タブ切替・大きな読み込み）は除外する。
 * 動的解像度はプリセットの一部として有効なまま測る（実際のプレイ体験に合わせる）が、
 * 解像度倍率が下がりすぎた場合は「満たした」とはみなさない。
 */
import { QUALITY, type QualityLevel } from './quality.ts'

/** 試す順番（軽い方から。切替のたびに機能が増えるのでコンパイル待ちを暖機で捨てやすい） */
export const BENCH_LEVELS: QualityLevel[] = ['low', 'mid', 'high', 'ultra']
/** プリセット切替後の暖機（計測しない）秒数 */
export const BENCH_WARMUP_SEC = 1.5
/** 1プリセットの計測秒数 */
export const BENCH_MEASURE_SEC = 5
/** 開始地点へ移ってから走り出すまでの待ち（建物・MOBの読み込み待ち）秒数 */
export const BENCH_SETTLE_SEC = 3
/** オフラインMOB台数（固定） */
export const BENCH_TRAFFIC = 3000
/** 開始速度（m/s。約50km/h） */
export const BENCH_START_SPEED = 14
/** 固定する時刻（時） */
export const BENCH_HOUR = 12
/** 経路の長さの目安（m）。計測中に目的地へ着いてしまわない長さ */
export const BENCH_ROUTE_M = 900
/** これを超えるフレーム時間（ms）は計測から除外する */
export const BENCH_MAX_FRAME_MS = 250
/** 採用条件: 平均fpsが目標のこの割合以上 */
export const BENCH_PASS_FPS_RATIO = 0.92
/** 採用条件: フレーム時間の95パーセンタイルが目標フレーム時間のこの倍率以下 */
export const BENCH_PASS_P95_RATIO = 1.35
/** 採用条件: 動的解像度の倍率がこれ以上（下がりすぎは画質低下として不合格） */
export const BENCH_PASS_MIN_SCALE = 0.75

export interface BenchResult {
  level: QualityLevel
  /** 平均fps */
  fps: number
  /** 下位1%のフレームから換算したfps（カクつきの目安） */
  low1Fps: number
  /** フレーム時間の95パーセンタイル（ms） */
  p95Ms: number
  /** 計測終了時の動的解像度倍率 */
  scale: number
  /** 目標fps（プリセットの targetFps） */
  targetFps: number
  /** 採用条件を満たしたか */
  pass: boolean
  /** 詳細統計（summarizeFrames の全項目。古い保存結果には無い） */
  stats?: FrameSummary
}

/**
 * フレーム時間の全統計。fps 系（fps/low1Fps/low01Fps/パーセンタイル）は
 * 従来どおり 250ms 超（タブ切替・大きな読み込み）を除いて出すが、
 * 除いたフレームの件数・最大値・スタッター件数は必ず残す。
 * 重いフレームを黙って計測から消さないための記録で、採用判定
 * （makeResult の pass）は従来の fps/p95/倍率のまま変えていない。
 */
export interface FrameSummary {
  fps: number
  low1Fps: number
  /** 下位0.1%のフレームから換算したfps */
  low01Fps: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  p999Ms: number
  /** 集計対象（250ms以下）内の最大フレーム時間（ms） */
  maxMs: number
  /** 集計対象フレーム数 */
  samples: number
  /** 50/100ms以上のフレーム件数（集計対象内） */
  stalls50: number
  stalls100: number
  /** 250ms超で集計から外した件数と、その最大値（ms。無ければ0） */
  excludedOver250: number
  excludedMaxMs: number
}

/** フレーム時間（ms）の列から統計を出す。集計対象が10件未満なら null */
export function summarizeFrames(frameMs: ArrayLike<number>): FrameSummary | null {
  const frames: number[] = []
  let excludedOver250 = 0
  let excludedMaxMs = 0
  for (let i = 0; i < frameMs.length; i++) {
    const v = frameMs[i]
    if (!(v > 0) || !Number.isFinite(v)) continue
    if (v > BENCH_MAX_FRAME_MS) {
      excludedOver250++
      if (v > excludedMaxMs) excludedMaxMs = v
    } else frames.push(v)
  }
  if (frames.length < 10) return null
  const sorted = frames.sort((a, b) => a - b)
  const n = sorted.length
  let total = 0
  let stalls50 = 0
  let stalls100 = 0
  for (const v of sorted) {
    total += v
    if (v >= 50) stalls50++
    if (v >= 100) stalls100++
  }
  const pct = (r: number) => sorted[Math.min(n - 1, Math.floor(n * r))]
  const tailFps = (r: number) => {
    const tailCount = Math.max(1, Math.floor(n * r))
    let tailTotal = 0
    for (let i = n - tailCount; i < n; i++) tailTotal += sorted[i]
    return 1000 / (tailTotal / tailCount)
  }
  return {
    fps: (n / total) * 1000,
    low1Fps: tailFps(0.01),
    low01Fps: tailFps(0.001),
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    p99Ms: pct(0.99),
    p999Ms: pct(0.999),
    maxMs: sorted[n - 1],
    samples: n,
    stalls50,
    stalls100,
    excludedOver250,
    excludedMaxMs,
  }
}

export function makeResult(level: QualityLevel, frameMs: number[], scale: number): BenchResult {
  const targetFps = QUALITY[level].targetFps
  const s = summarizeFrames(frameMs)
  if (!s) {
    return { level, fps: 0, low1Fps: 0, p95Ms: 0, scale, targetFps, pass: false }
  }
  const pass =
    s.fps >= targetFps * BENCH_PASS_FPS_RATIO &&
    s.p95Ms <= (1000 / targetFps) * BENCH_PASS_P95_RATIO &&
    scale >= BENCH_PASS_MIN_SCALE
  return { level, fps: s.fps, low1Fps: s.low1Fps, p95Ms: s.p95Ms, scale, targetFps, pass, stats: s }
}

/**
 * 変更前後の比較で固定する計測ケース（第二弾の共通条件）。
 * 画質プリセット・内部/出力解像度・画面サイズ・車種と交通量・カメラ・
 * 走行ルート・天候と時刻・描画距離・ウォームアップは前後で一致させ、
 * 比較測定では動的解像度を固定する（製品動作の確認は別に行う）。
 * ここは条件の定義だけで、実行は QA ハーネス（tools/qa）側の担当。
 */
export interface BenchCase {
  id: string
  label: string
  hour: number
  weather: 'clear' | 'cloudy' | 'rain'
  /** 想定する負荷の主因（切り分けの目安） */
  focus: string
}

export const BENCH_CASES: BenchCase[] = [
  { id: 'day-city', label: '昼間の市街地', hour: 12, weather: 'clear', focus: '建物・店看板・MOBの描画命令' },
  { id: 'night-entertainment', label: '夜間の繁華街', hour: 21, weather: 'clear', focus: '発光・ブルーム・光だまり' },
  { id: 'rainy-night-expressway', label: '雨天の夜間高速道路', hour: 22, weather: 'rain', focus: '濡れ路面反射・雨粒・ブルーム' },
  { id: 'high-speed', label: '高速走行', hour: 12, weather: 'clear', focus: 'タイル生成・GPUアップロードの集中' },
  { id: 'congestion', label: '渋滞中', hour: 17, weather: 'clear', focus: 'MOB台数・インスタンス更新' },
  { id: 'tunnel', label: 'トンネル', hour: 12, weather: 'clear', focus: '露出遷移・照明・遮蔽' },
  { id: 'junction', label: 'ジャンクション', hour: 12, weather: 'clear', focus: '立体交差・道路部品の密度' },
  { id: 'fast-rotation', label: '視点の高速回転', hour: 21, weather: 'clear', focus: '前方優先表示の切替・ポップイン有無' },
  { id: 'after-jump', label: '長距離ジャンプ直後', hour: 12, weather: 'clear', focus: '初回生成・シェーダー初回コンパイル' },
  { id: 'long-drive', label: '長時間連続走行', hour: 12, weather: 'clear', focus: 'メモリ断片化・保持タイルの劣化' },
]

export interface BenchComparison {
  /** 平均fpsの改善率（%）。+200 で3倍 */
  fpsGainPct: number
  /** 1% Low の改善率（%）。+150 で2.5倍 */
  low1GainPct: number
  low01GainPct: number
  /** p99 フレーム時間の変化率（%。負が改善） */
  p99ChangePct: number
  /** 100ms以上スタッター件数の削減率（%。before が0なら null） */
  stalls100ReductionPct: number | null
}

/** 変更前後の FrameSummary から改善率を出す（どちらか欠けたら null） */
export function compareFrameSummaries(
  before: FrameSummary | null,
  after: FrameSummary | null,
): BenchComparison | null {
  if (!before || !after || before.fps <= 0 || before.low1Fps <= 0) return null
  const gain = (b: number, a: number) => (b > 0 ? ((a - b) / b) * 100 : 0)
  return {
    fpsGainPct: gain(before.fps, after.fps),
    low1GainPct: gain(before.low1Fps, after.low1Fps),
    low01GainPct: gain(before.low01Fps, after.low01Fps),
    p99ChangePct: gain(before.p99Ms, after.p99Ms),
    stalls100ReductionPct:
      before.stalls100 > 0 ? ((before.stalls100 - after.stalls100) / before.stalls100) * 100 : null,
  }
}

/**
 * 採用するプリセットを決める。目標（低・中=30fps、高・最高=60fps）を満たす
 * 一番上のプリセット。打ち切りで結果が途中までしかない場合も同じ判定で、
 * どれも満たさなければ一番軽い「低」。
 * 画質目標との対応: 低=スマホ、中=オンボード、高=GTX1080で快適、最高=可能な限り最高。
 * 最高も60fps維持を条件にする（カクつく最高画質より滑らかな高画質を優先）。
 */
export function chooseLevel(results: BenchResult[]): QualityLevel {
  let chosen: QualityLevel = 'low'
  for (const level of BENCH_LEVELS) {
    const r = results.find((v) => v.level === level)
    if (r?.pass) chosen = level
  }
  return chosen
}

/** 経路選択に必要なエッジの最小限の形（shared の Edge がそのまま合う） */
export interface BenchEdge {
  id: number
  sim: boolean
  oneway: boolean
  link: boolean
  kind: string
  name?: string
  lanes: number
  length: number
  cx: number
  cz: number
  next: number[]
  xs: ArrayLike<number>
  zs: ArrayLike<number>
  pointCount: number
}

export interface BenchRoute {
  startEdgeId: number
  startS: number
  destEdgeId: number
  destS: number
  /** 経路の概算長（m） */
  lengthM: number
}

function dirAt(e: BenchEdge, fromStart: boolean): [number, number] {
  const n = e.pointCount - 1
  const a = fromStart ? 0 : Math.max(0, n - 1)
  const b = fromStart ? Math.min(1, n) : n
  const dx = e.xs[b] - e.xs[a]
  const dz = e.zs[b] - e.zs[a]
  const l = Math.hypot(dx, dz) || 1
  return [dx / l, dz / l]
}

/**
 * ベンチマークの固定経路を選ぶ。都心環状線の本線（linkでない首都高）のうち
 * 原点に一番近いエッジを始点にし、分岐では本線側（車線が多く、向きが直進に近い方）を
 * 選んで BENCH_ROUTE_M だけ進んだ地点を目的地にする。データが同じなら毎回同じ経路。
 * 見つからなければ null（呼び出し側で中止する）。
 */
export function pickBenchRoute(edges: BenchEdge[]): BenchRoute | null {
  const candidates = edges.filter(
    (e) => e.sim && e.oneway && !e.link && e.kind === 'motorway' && (e.name ?? '').includes('都心環状線') && e.length >= 80,
  )
  if (candidates.length === 0) return null
  candidates.sort((a, b) => Math.hypot(a.cx, a.cz) - Math.hypot(b.cx, b.cz) || a.id - b.id)
  const start = candidates[0]
  const startS = Math.min(30, start.length * 0.25)
  let lengthM = start.length - startS
  let cur = start
  const seen = new Set<number>([start.id])
  // next は全域ID。部分構築では edges の添字と一致しない
  const byId = new Map(edges.map((e) => [e.id, e]))
  while (lengthM < BENCH_ROUTE_M) {
    const nexts = cur.next
      .map((id) => byId.get(id))
      .filter((e): e is BenchEdge => !!e && e.sim && !seen.has(e.id))
    if (nexts.length === 0) break
    const [dx, dz] = dirAt(cur, false)
    nexts.sort((a, b) => {
      // 本線（linkでない・車線が多い）を優先し、次に向きが直進に近い方
      const score = (e: BenchEdge) => {
        const [ex, ez] = dirAt(e, true)
        return (e.link ? 0 : 100) + e.lanes * 10 + (dx * ex + dz * ez)
      }
      return score(b) - score(a) || a.id - b.id
    })
    cur = nexts[0]
    seen.add(cur.id)
    lengthM += cur.length
  }
  if (lengthM < 300) return null
  return {
    startEdgeId: start.id,
    startS,
    destEdgeId: cur.id,
    destS: Math.max(10, cur.length - 10),
    lengthM,
  }
}
