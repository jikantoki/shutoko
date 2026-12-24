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
import { effectiveHeapBudgetBytes } from './memory/budget.ts'
import type { MemoryStage } from './memory/types.ts'

const MB = 1024 * 1024

/** 劣化段階。0 = 通常、1 = 解像度低下、2 = 表示半径縮小、3 = キャッシュ解放＋さらに縮小、4 = 省メモリ再読み込み提案 */
export type { MemoryStage } from './memory/types.ts'

/**
 * R2 Muse 13: 適応型メモリ管理（計測・予算・圧迫判定・解放要求・
 * リーク検出・バッファプール）の新API。既存APIは互換維持。
 * Game.ts への接続は docs/r2-muse-memory.md 参照。
 */
export * from './memory/index.ts'

/** 道路タイル先読みのメモリ方針。auto は画質・端末メモリ・JSヒープ上限から決める */
export type MemoryMode = 'auto' | 'low' | 'high'
export type StreamMemoryTier = 'compact' | 'standard' | 'large' | 'xlarge'

export interface StreamMemoryProfile {
  tier: StreamMemoryTier
  /** プレイヤー周辺で詳細タイルを先読みする半径（m） */
  prefetchRadius: number
  /** 詳細タイル・エッジを保持する半径（m）。これより外は保護対象を除いて破棄する */
  keepRadius: number
  /** 交差点形状を拡張する半径（m） */
  junctionRadius: number
  /** 取得済み道路タイルのキャッシュ上限（バイト。manifest の bytes 基準） */
  cacheBytes: number
  /** 同時に取得するタイル数 */
  fetchConcurrency: number
  /** 1フレームでタイル統合に使う目安（ms） */
  integrationBudgetMs: number
}

const STREAM_PROFILES: Record<StreamMemoryTier, StreamMemoryProfile> = {
  // 低画質・低メモリ・省メモリ起動・劣化中は従来常駐半径を基準にし、落ちない既定を守る
  compact: { tier: 'compact', prefetchRadius: 3500, keepRadius: 5600, junctionRadius: 5200, cacheBytes: 24 * MB, fetchConcurrency: 2, integrationBudgetMs: 2 },
  standard: { tier: 'standard', prefetchRadius: 4500, keepRadius: 7200, junctionRadius: 6500, cacheBytes: 64 * MB, fetchConcurrency: 3, integrationBudgetMs: 3 },
  large: { tier: 'large', prefetchRadius: 6500, keepRadius: 10400, junctionRadius: 9000, cacheBytes: 160 * MB, fetchConcurrency: 4, integrationBudgetMs: 4 },
  // 明示的に「メモリを多く使う」を選び、ヒープ上限も大きい環境だけ。ブラウザの上限自体は上げられない
  xlarge: { tier: 'xlarge', prefetchRadius: 9000, keepRadius: 14400, junctionRadius: 12000, cacheBytes: 384 * MB, fetchConcurrency: 6, integrationBudgetMs: 5 },
}

/**
 * 連続走行の先読み半径・保持半径・タイルキャッシュ上限を決める。
 * ブラウザは JS ヒープ上限をページから上げられないため、ここでは
 * 「上限が大きい環境では常駐を広げ、小さい環境では従来半径へ寄せる」
 * だけを行う。deviceMemory は 8GB で頭打ちに丸められる点に注意し、
 * 高画質＋8GB表示だけでは最大段階にしない（performance.memory の
 * jsHeapSizeLimit が取れる場合はそちらも見る）。
 */
export function streamProfileFor(opts: {
  level: QualityLevel
  mode: MemoryMode
  deviceMemoryGb: number | null
  heapLimitBytes: number | null
  memorySaver?: boolean
  stage?: MemoryStage
}): StreamMemoryProfile {
  const stage = opts.stage ?? 0
  if (opts.mode === 'low' || opts.memorySaver || stage >= 2 || opts.level === 'low') {
    return { ...STREAM_PROFILES.compact }
  }
  const dev = opts.deviceMemoryGb !== null && Number.isFinite(opts.deviceMemoryGb) && opts.deviceMemoryGb > 0
    ? opts.deviceMemoryGb
    : null
  if (dev !== null && dev <= 2) return { ...STREAM_PROFILES.compact }
  const heapGb = opts.heapLimitBytes !== null && Number.isFinite(opts.heapLimitBytes) && opts.heapLimitBytes > 0
    ? opts.heapLimitBytes / (1024 * MB)
    : null
  if (opts.mode === 'high') {
    if ((opts.level === 'high' || opts.level === 'ultra') && ((heapGb !== null && heapGb >= 6) || (heapGb === null && dev !== null && dev >= 8))) {
      return { ...STREAM_PROFILES.xlarge }
    }
    return { ...STREAM_PROFILES.large }
  }
  if ((opts.level === 'high' || opts.level === 'ultra') && ((heapGb !== null && heapGb >= 3) || (dev !== null && dev >= 8))) {
    return { ...STREAM_PROFILES.large }
  }
  if (opts.level === 'mid' && dev !== null && dev <= 4 && (heapGb === null || heapGb < 2)) {
    return { ...STREAM_PROFILES.compact }
  }
  return { ...STREAM_PROFILES.standard }
}

export function sanitizeMemoryMode(v: unknown): MemoryMode {
  return v === 'low' || v === 'high' ? v : 'auto'
}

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
  /** ソフト予算（画質別基準。実効予算はヒープ上限で調整される） */
  heapBytes: number
  geometries: number
  textures: number
  /** 実効予算算出用（memoryBudgetFor が設定。手組みの場合は省略可） */
  level?: QualityLevel
  deviceMemoryGb?: number | null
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
  if (deviceMemoryGb === null || !Number.isFinite(deviceMemoryGb) || deviceMemoryGb <= 0) return { ...base, level, deviceMemoryGb: null }
  // deviceMemory は8で頭打ちのため、8と出た高・最高では実メモリが
  // それ以上ある可能性を排除できない。デスクトップで通常時に劣化
  // させないよう、この場合は上限を掛けない（低・中は予算自体が
  // 8GB換算の上限より小さいため影響しない）
  if ((level === 'high' || level === 'ultra') && deviceMemoryGb >= 8) return { ...base, level, deviceMemoryGb }
  // 端末メモリに対するヒープ予算の上限。WebView 全体（GPU・ネイティブ分を
  // 含む）で落ちるため、JS ヒープだけでも端末メモリの2割前後に抑える
  const capRatio = level === 'low' ? 0.2 : level === 'mid' ? 0.22 : 0.3
  const cap = deviceMemoryGb * 1024 * MB * capRatio
  return { ...base, level, deviceMemoryGb, heapBytes: Math.min(base.heapBytes, Math.max(320 * MB, cap)) }
}

/**
 * カスタム画質を予算判定用の段階に寄せる。表示半径が大きいほど
 * 常駐量も増えるため、建物半径で見る。軽量シェーダー（lite）は低扱い。
 */
export function budgetLevelFor(
  choice: QualityChoice,
  preset: { lite: boolean; buildingRadius: number; viewDistance?: number },
  memorySaver: boolean,
): QualityLevel {
  if (memorySaver) return 'low'
  if (choice !== 'custom') return choice
  if (preset.lite || preset.buildingRadius <= 700) return 'low'
  if (preset.buildingRadius <= 1500) return 'mid'
  // R3: 最高相当のカスタムでも高予算止まりだったため、半径・描画距離が
  // 最高プリセット級なら最高予算にする
  if (preset.buildingRadius > 2400 || (preset.viewDistance ?? 0) > 3200) return 'ultra'
  return 'high'
}

/**
 * 異常終了がメモリ起因らしいか（R3）。残留フラグだけでは省メモリ起動に
 * しない。タブの強制終了・更新タイミングでもフラグは残り、そのたびに
 * 低画質・低予算へ落ちて段階4に張り付く経路があった。最後に記録された
 * 劣化段階・ヒープが危険域だった場合だけメモリ起因とみなす。
 */
export function isMemoryRelatedAbnormalSession(session: PlaySession | null): boolean {
  if (!session) return false
  return session.stage >= 3 || session.heapMb >= 2048
}

/**
 * 地域再読み込み復元時の劣化段階（R3）。再読み込み自体でメモリは
 * 解放されているため、段階4をそのまま持ち込まない。段階2まで丸めて
 * 保護（半径縮小）は残し、持続圧迫・危険域では再び劣化する。
 */
export function restoredMemoryStage(stage: number): MemoryStage {
  const s = Math.max(0, Math.min(4, Math.floor(stage) || 0))
  return Math.min(s, 2) as MemoryStage
}

/**
 * 予算に対する逼迫度（1 = 予算ちょうど）。
 *
 * R2 Muse 13 で「ヒープ上限の78%」一律制約を廃止した。旧方式は
 * 上限2GB級で高画質でも約1.6GBで劣化が始まり（固定予算が無意味化）、
 * 上限8GB級でも固定予算で頭打ちになる二重の過剰制限だった。
 * 新方式は実効予算（memory/budget.ts）を使う: ハード上限＝上限−確保量
 * （絶対量と割合の両方で決める）を守りつつ、余裕がある環境では
 * 画質別に上限付きで予算を引き上げる。小さい上限・小さい端末では
 * 従来と同等以上に守る。持続判定・解放優先・回復は
 * MemoryPressureController が担う（docs/r2-muse-memory.md）。
 */
export function memoryPressure(sample: MemorySample, budget: MemoryBudget): number {
  let pressure = 0
  if (sample.heapUsedBytes !== null && sample.heapUsedBytes > 0) {
    const heapBudget = effectiveHeapBudgetBytes({
      level: budget.level ?? 'low',
      softHeapBytes: budget.heapBytes,
      heapLimitBytes: sample.heapLimitBytes,
      deviceMemoryGb: budget.deviceMemoryGb ?? null,
    })
    pressure = Math.max(pressure, sample.heapUsedBytes / heapBudget)
  }
  // 個数逼迫はバイト量の裏付け（ヒープ逼迫>0.85）が無い限り段階2相当で
  // 頭打ち（pressure.ts と同じ規則。小さいテクスチャの枚数だけで
  // 段階4にしない）
  let count = 0
  if (budget.geometries > 0) count = Math.max(count, sample.geometries / budget.geometries)
  if (budget.textures > 0) count = Math.max(count, sample.textures / budget.textures)
  pressure = Math.max(pressure, pressure > 0.85 ? count : Math.min(count, 1.18))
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

/**
 * 段階ごとの内部解像度倍率（動的解像度とは別に掛ける）。
 * R3: 旧方式は段階1で0.75・段階3以上で0.6に加えて総画素上限も重なり、
 * JSヒープ逼迫（道路データ等が原因）でもGPU解像度を大きく落としていた。
 * 解像度低下はヒープ逼迫の解決にならないため、段階1-2では触らず
 * （解放・先読み抑制・半径で対処）、段階3で0.85・段階4で0.75まで緩める。
 */
export function memoryResolutionScale(stage: MemoryStage): number {
  return stage >= 4 ? 0.75 : stage >= 3 ? 0.85 : 1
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

/** 描画先の縦横上限と、低メモリ時の総画素数を同じ倍率で守る。 */
export function limitRenderRatio(
  ratio: number, width: number, height: number, maxSide: number, maxPixels = Infinity,
): number {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  return Math.min(ratio, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)))
}
