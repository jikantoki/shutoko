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
}

/** フレーム時間（ms）の列から統計を出す。空なら null */
export function summarizeFrames(frameMs: number[]): { fps: number; low1Fps: number; p95Ms: number } | null {
  const frames = frameMs.filter((v) => v > 0 && v <= BENCH_MAX_FRAME_MS)
  if (frames.length < 10) return null
  const sorted = [...frames].sort((a, b) => a - b)
  const total = frames.reduce((a, b) => a + b, 0)
  const fps = (frames.length / total) * 1000
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
  // 下位1%（一番遅い1%のフレーム）の平均から換算
  const tailCount = Math.max(1, Math.floor(sorted.length * 0.01))
  const tail = sorted.slice(sorted.length - tailCount)
  const low1Fps = 1000 / (tail.reduce((a, b) => a + b, 0) / tail.length)
  return { fps, low1Fps, p95Ms: p95 }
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
  return { level, fps: s.fps, low1Fps: s.low1Fps, p95Ms: s.p95Ms, scale, targetFps, pass }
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
