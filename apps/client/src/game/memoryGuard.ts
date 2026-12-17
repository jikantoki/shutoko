/**
 * メモリ予算制（段階的劣化）と、プレイ中セッションの異常終了検出の判定。
 *
 * 背景（Issue #1、Android OOM）: Android 13 の WebView で走るだけで
 * メモリ約1.24GB に達して落ちる報告がある。常駐データが1GB級で、
 * 走行中にテクスチャ等が増え、落ちても次回が省メモリにならなかった。
 * ここでは (1) JS ヒープ・ジオメトリ数・テクスチャ数を予算と比べて
 * 段階的に劣化させる判定、(2) プレイ中ずっと残るセッションフラグの
 * 鮮度判定、(3) deviceMemory を使った初期画質判定、を純粋関数として
 * 切り出す（tools/test-memory-guard.ts で検証する）。
 *
 * 中画質以上では通常時に発動しないよう、予算は画質が上がるほど
 * 大きく取る。劣化はセッション中は戻さない（Game 側で最大段階を保持。
 * 行き来すると表示半径の縮小・復帰でタイルの作り直しが繰り返され、
 * かえってメモリとフレーム時間を圧迫するため）。
 */
import type { QualityChoice, QualityLevel } from './quality.ts'

const MB = 1024 * 1024

/** 劣化段階。0 = 通常、1 = 解像度低下、2 = 表示半径縮小、3 = キャッシュ解放＋さらに縮小、4 = 省メモリ再読み込み提案 */
export type MemoryStage = 0 | 1 | 2 | 3 | 4

export interface MemorySample {
  /** performance.memory.usedJSHeapSize（取れない環境では null） */
  heapUsedBytes: number | null
  /** performance.memory.jsHeapSizeLimit（取れない環境では null） */
  heapLimitBytes: number | null
  /** renderer.info.memory.geometries */
  geometries: number
  /** renderer.info.memory.textures */
  textures: number
}

export interface MemoryBudget {
  heapBytes: number
  geometries: number
  textures: number
}

/**
 * 画質ごとの予算。ヒープは「これを超えたら劣化を始める」値で、
 * 実測の常駐量より少し上に置く（低画質のスマホで通常走行する分には
 * 触れず、走行中に膨らんだときだけ効く想定）。
 * 高・最高はデスクトップで JS ヒープが3GB級になる実測があるため、
 * 予算もそれより上に置いて通常時は発動させない。
 */
const BASE_BUDGET: Record<QualityLevel, MemoryBudget> = {
  low: { heapBytes: 750 * MB, geometries: 6000, textures: 900 },
  mid: { heapBytes: 1600 * MB, geometries: 12000, textures: 1600 },
  high: { heapBytes: 3400 * MB, geometries: 22000, textures: 2800 },
  ultra: { heapBytes: 3800 * MB, geometries: 32000, textures: 4200 },
}

/**
 * 予算を決める。deviceMemory（navigator.deviceMemory、GB単位で
 * 0.25〜8に丸められる。取れない環境では null）が小さい端末では、
 * ヒープ予算を端末メモリに見合う値まで下げる。低メモリ端末で
 * 中画質以上を選んでいても、落ちる前に劣化させるため。
 * ただし高・最高では下げ幅を緩める（自分で選んだ画質を通常時に
 * 崩さない。deviceMemory は上限8で丸められるため、8GB超の
 * デスクトップでも 8 と出る点に注意）。
 */
export function memoryBudgetFor(level: QualityLevel, deviceMemoryGb: number | null): MemoryBudget {
  const base = BASE_BUDGET[level]
  if (deviceMemoryGb === null || !Number.isFinite(deviceMemoryGb) || deviceMemoryGb <= 0) return { ...base }
  // deviceMemory は8で頭打ちのため、8と出た高・最高では実メモリが
  // それ以上ある可能性を排除できない。デスクトップで通常時に劣化
  // させないよう、この場合は上限を掛けない（低・中は予算自体が
  // 8GB換算の上限より小さいため影響しない）
  if ((level === 'high' || level === 'ultra') && deviceMemoryGb >= 8) return { ...base }
  // 端末メモリに対するヒープ予算の上限。WebView 全体（GPU・ネイティブ分を
  // 含む）で落ちるため、JS ヒープだけでも端末メモリの2割前後に抑える
  const capRatio = level === 'low' ? 0.2 : level === 'mid' ? 0.22 : 0.3
  const cap = deviceMemoryGb * 1024 * MB * capRatio
  return { ...base, heapBytes: Math.min(base.heapBytes, Math.max(320 * MB, cap)) }
}

/**
 * カスタム画質を予算判定用の段階に寄せる。表示半径が大きいほど
 * 常駐量も増えるため、建物半径で見る。軽量シェーダー（lite）は低扱い。
 */
export function budgetLevelFor(
  choice: QualityChoice,
  preset: { lite: boolean; buildingRadius: number },
  memorySaver: boolean,
): QualityLevel {
  if (memorySaver) return 'low'
  if (choice !== 'custom') return choice
  if (preset.lite || preset.buildingRadius <= 700) return 'low'
  if (preset.buildingRadius <= 1500) return 'mid'
  return 'high'
}

/**
 * 予算に対する逼迫度（1 = 予算ちょうど）。ヒープ上限が取れる場合は
 * 「上限の78%」も予算として効かせる（上限に張り付く前に劣化させる。
 * 上限の値自体は端末・ブラウザで大きく違うため、画質別予算との
 * 小さい方を取る）。
 */
export function memoryPressure(sample: MemorySample, budget: MemoryBudget): number {
  let pressure = 0
  if (sample.heapUsedBytes !== null && sample.heapUsedBytes > 0) {
    let heapBudget = budget.heapBytes
    if (sample.heapLimitBytes !== null && sample.heapLimitBytes > 0) {
      heapBudget = Math.min(heapBudget, sample.heapLimitBytes * 0.78)
    }
    pressure = Math.max(pressure, sample.heapUsedBytes / heapBudget)
  }
  if (budget.geometries > 0) pressure = Math.max(pressure, sample.geometries / budget.geometries)
  if (budget.textures > 0) pressure = Math.max(pressure, sample.textures / budget.textures)
  return pressure
}

/** 逼迫度から劣化段階を決める。段階が上がるほど閾値の間隔を広げる */
export function memoryStageFor(pressure: number): MemoryStage {
  if (pressure >= 1.55) return 4
  if (pressure >= 1.35) return 3
  if (pressure >= 1.18) return 2
  if (pressure >= 1) return 1
  return 0
}

/** 段階ごとの内部解像度倍率（動的解像度とは別に掛ける） */
export function memoryResolutionScale(stage: MemoryStage): number {
  return stage >= 3 ? 0.6 : stage >= 1 ? 0.75 : 1
}

/** 段階ごとの表示半径倍率（道路・建物・小物・MOB 等の読み込み半径に掛ける） */
export function memoryRadiusScale(stage: MemoryStage): number {
  if (stage >= 4) return 0.45
  if (stage >= 3) return 0.55
  if (stage >= 2) return 0.7
  return 1
}

/** 段階が上がったときに出す説明（ユーザー向け） */
export function memoryStageLabel(stage: MemoryStage): string {
  switch (stage) {
    case 1:
      return 'メモリ使用量が多いため、解像度を下げました'
    case 2:
      return 'メモリ使用量が多いため、表示範囲を狭めました'
    case 3:
      return 'メモリ使用量が多いため、キャッシュを解放して表示範囲をさらに狭めました'
    case 4:
      return 'メモリ使用量が限界に近いため、省メモリ（低画質）での再読み込みをおすすめします'
    default:
      return ''
  }
}

/**
 * 初期画質（保存済み設定が無い初回だけ）。スマホ・タッチ端末は従来どおり
 * 「低」。加えて deviceMemory が小さい端末（2GB以下）は、デスクトップ
 * ブラウザでも「低」から始める（常駐データが1GB級のため）。
 * 4GB級は中画質のままにし、予算制の劣化で守る（初回から低に落とすと
 * 性能のある端末でも見た目が悪くなるため）。
 */
export function initialQualityFor(opts: {
  smartphone: boolean
  touch: boolean
  deviceMemoryGb: number | null
}): QualityLevel {
  if (opts.smartphone || opts.touch) return 'low'
  if (opts.deviceMemoryGb !== null && opts.deviceMemoryGb > 0 && opts.deviceMemoryGb <= 2) return 'low'
  return 'mid'
}

/** navigator.deviceMemory（取れない環境では null） */
export function deviceMemoryGb(): number | null {
  const v = (globalThis.navigator as { deviceMemory?: unknown } | undefined)?.deviceMemory
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

// ---- プレイ中セッションフラグ（異常終了検出） ----

/**
 * プレイ開始時に localStorage へ書き、プレイ中は定期更新し、
 * 正常終了（ページ離脱・プレイ終了）で消す。残っていれば前回は
 * プレイ中に落ちた（OOM 等）可能性が高いので、次回は省メモリ
 * （低画質）で起動する。読み込み中チェックポイント
 * （shutoko.loadingCheckpoint）が初回描画後5秒で消えて走行中OOMを
 * 拾えなかった問題への対策で、こちらはプレイ中全体を覆う。
 */
export const PLAY_SESSION_KEY = 'shutoko.playSession.v1'
/** フラグの更新間隔（ms）。30秒ごと */
export const PLAY_SESSION_HEARTBEAT_MS = 30000
/**
 * これより古いフラグは異常終了とみなさない（ms）。何日も前に
 * アプリを強制終了した等の古い痕跡で、いつまでも低画質固定に
 * ならないようにする。直近のクラッシュ（数分〜数時間以内に
 * 開き直す）が対象。
 */
export const PLAY_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000

export interface PlaySession {
  /** セッション識別子（自分のフラグだけ消すため） */
  id: string
  startedAt: number
  updatedAt: number
  /** 開始時の画質表示（理由表示・切り分け用） */
  quality: string
  /** 最後に記録した JS ヒープ（MB。不明は -1） */
  heapMb: number
  /** 最後に記録した劣化段階 */
  stage: number
}

export function parsePlaySession(raw: string | null): PlaySession | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Partial<PlaySession>
    if (typeof o.id !== 'string' || !o.id) return null
    if (typeof o.startedAt !== 'number' || !Number.isFinite(o.startedAt)) return null
    if (typeof o.updatedAt !== 'number' || !Number.isFinite(o.updatedAt)) return null
    return {
      id: o.id,
      startedAt: o.startedAt,
      updatedAt: o.updatedAt,
      quality: typeof o.quality === 'string' ? o.quality : '',
      heapMb: typeof o.heapMb === 'number' && Number.isFinite(o.heapMb) ? o.heapMb : -1,
      stage: typeof o.stage === 'number' && Number.isFinite(o.stage) ? o.stage : 0,
    }
  } catch {
    return null
  }
}

/**
 * 残っていたフラグを異常終了とみなすか。
 * - 壊れたフラグ・未来の時刻（時計のずれ）はみなさない
 * - 古すぎるフラグ（24時間超）はみなさない（古い痕跡）
 * それ以外は、正常終了なら消えているはずなので異常終了とみなす。
 * 別タブでプレイ中のフラグかどうかは、呼び出し側が Web Locks 等で
 * 先に切り分ける（Game 側。ロックが取れなければ別タブが生きている）。
 */
export function isAbnormalPlaySession(session: PlaySession | null, nowMs: number): boolean {
  if (!session) return false
  const age = nowMs - session.updatedAt
  if (age < -5 * 60 * 1000) return false // 未来の時刻は時計ずれとして無視
  if (age > PLAY_SESSION_MAX_AGE_MS) return false
  return true
}
