/**
 * 長いフレームの原因追跡（R3 Muse31）。
 *
 * 旧来の「長いフレーム」ログは、前フレームからの間隔（rawDt）に対して
 * 今フレームの内訳を表示していたため、100ms かかったフレームの内訳と
 * 対応していなかった。ここでは各フレームの終了時に「そのフレームの
 * 内訳」を固定長リングバッファへ数値だけ記録し、次のフレーム冒頭で
 * 実間隔と突き合わせる。毎フレームのオブジェクト・文字列生成はしない
 * （TypedArray への書き込みのみ）。文字列化は表示更新（4回/秒）と
 * 閾値超過時のログだけ。
 *
 * 内訳で説明できない分（unattributed）は、GC・非同期完了処理・
 * シェーダーコンパイル・GPU完了待ち等の候補として正直に残す。
 * 観測できないものを原因として断定しない。
 */

import type { FrameContext, FramePhase, ResolutionMode } from '../frameStats.ts'

export type { FrameContext, FramePhase, ResolutionMode }

/** 内訳の項目数（stream/region/traffic/reflect/render/otherCpu） */
const PARTS = 6
/** リング容量（直近この件数のフレームだけ保持） */
const CAPACITY = 240

export const SPIKE_THRESHOLDS_MS = [16.7, 25, 33.3, 50, 100, 200] as const

export interface FrameParts {
  /** 周囲ストリーミング（地域統合を含む） */
  stream: number
  /** 地域ストリーム単独 */
  region: number
  /** MOB・交通 */
  traffic: number
  /** 反射撮影 */
  reflect: number
  /** 本描画の提出 */
  render: number
  /** 上記以外のCPU（入力・物理・HUD等） */
  otherCpu: number
}

export interface SpikeSnapshot {
  /** 記録したフレーム数（累計） */
  frames: number
  /** 閾値ごとの超過件数（SPIKE_THRESHOLDS_MS と同じ順） */
  over: number[]
  /** 直近の最大フレーム時間と、その内訳 */
  worstMs: number
  worstParts: FrameParts
  /** 直近の最大フレームで内訳で説明できない分（ms） */
  worstUnattributedMs: number
  /** 直近ウィンドウで最も大きかった内訳項目名 */
  dominantPart: string
}

const PART_NAMES = ['stream', 'region', 'traffic', 'reflect', 'render', 'otherCpu'] as const

export class FrameSpikeRecorder {
  private frameMsBuf = new Float32Array(CAPACITY)
  private partsBuf = new Float32Array(CAPACITY * PARTS)
  private head = 0
  private count = 0
  private total = 0
  private over = new Uint32Array(SPIKE_THRESHOLDS_MS.length)

  /**
   * フレーム1件を記録する。frameMs は「このフレームの処理が占めた
   * 間隔」として、次フレーム冒頭で前フレーム分として渡す想定
   * （Game 側で1フレーム遅らせて対応付ける）。
   */
  record(frameMs: number, parts: FrameParts): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return
    const at = (this.head + this.count) % CAPACITY
    if (this.count === CAPACITY) this.head = (this.head + 1) % CAPACITY
    else this.count++
    this.frameMsBuf[at] = frameMs
    const base = at * PARTS
    this.partsBuf[base] = parts.stream
    this.partsBuf[base + 1] = parts.region
    this.partsBuf[base + 2] = parts.traffic
    this.partsBuf[base + 3] = parts.reflect
    this.partsBuf[base + 4] = parts.render
    this.partsBuf[base + 5] = parts.otherCpu
    this.total++
    for (let i = 0; i < SPIKE_THRESHOLDS_MS.length; i++) {
      if (frameMs > SPIKE_THRESHOLDS_MS[i]) this.over[i]++
    }
  }

  snapshot(): SpikeSnapshot {
    let worst = 0
    let worstAt = -1
    for (let i = 0; i < this.count; i++) {
      const at = (this.head + i) % CAPACITY
      if (this.frameMsBuf[at] > worst) {
        worst = this.frameMsBuf[at]
        worstAt = at
      }
    }
    const parts: FrameParts = { stream: 0, region: 0, traffic: 0, reflect: 0, render: 0, otherCpu: 0 }
    let dominant = 'none'
    if (worstAt >= 0) {
      const base = worstAt * PARTS
      let best = -1
      for (let p = 0; p < PARTS; p++) {
        const v = this.partsBuf[base + p]
        parts[PART_NAMES[p]] = v
        // region は stream の内数なので支配項目の比較からは外す
        if (p !== 1 && v > best) {
          best = v
          dominant = PART_NAMES[p]
        }
      }
    }
    const attributed = parts.stream + parts.traffic + parts.reflect + parts.render + parts.otherCpu
    return {
      frames: this.total,
      over: [...this.over],
      worstMs: worst,
      worstParts: parts,
      worstUnattributedMs: Math.max(0, worst - attributed),
      dominantPart: dominant,
    }
  }
}

/** 解像度倍率の内訳（なぜこの倍率なのかを答えるための純粋計算） */
export interface ResolutionBreakdown {
  /** 画質倍率×ユーザー設定（ユーザーの指定そのもの） */
  userScale: number
  dynamicScale: number
  memoryScale: number
  /** 総画素上限で決まる倍率（上限なしは Infinity） */
  pixelCapScale: number
  /** 実効倍率 */
  effective: number
  /** 実効倍率を決めている要因 */
  limiter: 'user' | 'dynamic' | 'memory' | 'pixel-cap' | 'texture-size'
}

export function resolutionBreakdown(opts: {
  qualityPixelRatio: number
  renderScale: number
  dynamicScale: number
  memoryScale: number
  width: number
  height: number
  maxTextureSize: number
  maxPixels: number
}): ResolutionBreakdown {
  const w = Math.max(1, opts.width)
  const h = Math.max(1, opts.height)
  const userScale = opts.qualityPixelRatio * opts.renderScale
  const product = userScale * opts.dynamicScale * opts.memoryScale
  const pixelCapScale = Math.sqrt(opts.maxPixels / (w * h))
  const texCap = opts.maxTextureSize / Math.max(w, h)
  const effective = Math.min(product, pixelCapScale, texCap)
  let limiter: ResolutionBreakdown['limiter'] = 'user'
  if (effective === texCap && texCap < product) limiter = 'texture-size'
  else if (effective === pixelCapScale && pixelCapScale < product) limiter = 'pixel-cap'
  else if (opts.memoryScale < 1 && opts.memoryScale <= opts.dynamicScale) limiter = 'memory'
  else if (opts.dynamicScale < 1) limiter = 'dynamic'
  return {
    userScale,
    dynamicScale: opts.dynamicScale,
    memoryScale: opts.memoryScale,
    pixelCapScale,
    effective,
    limiter,
  }
}

/**
 * 生時刻フック（R4 Muse44、Opus5 の Game.ts 接続用・未接続）。
 *
 * 意図: 1% LOW の信頼性は「頭打ち・除外前の生フレーム間隔」で判定する。
 * Game.ts 側は毎フレーム冒頭で performance.now() を渡すだけでよく、
 * 間隔の計算・局面（走行中/非表示/初期ロード）・解像度モードの付与は
 * ここで行う。計測だけで画質設定は変更しない。
 *
 * 接続例（Game.ts、Opus5 担当。初期化はコンストラクタ、dispose は
 * Game.dispose() 内）:
 *
 *   private framePacing = new RawFrameClockHook(this.frameStats, () => ({
 *     phase: document.hidden ? 'hidden'
 *       : this.finalLoading ? 'initial-loading' : 'driving',
 *     resolutionMode: resolutionModeFor({
 *       dynamicResolution: this.quality.dynamicResolution,
 *       dynamicScale: this.dynRes.scale,
 *     }),
 *   }))
 *   // 毎フレーム冒頭（timer.getDelta() の前後どちらでもよいが毎回同じ位置）:
 *   this.framePacing.frame(performance.now())
 *   // 破棄時:
 *   this.framePacing.dispose()
 *
 * 注意: 局面は「間隔の終わり時点」で判定する。タブ復帰直後の長い間隔は
 * hidden ではなく driving に入りうるため、visibilitychange で
 * hook.reset() を呼ぶか、復帰フレームだけ phase:'hidden' を明示すること。
 * 既存の frameStats.push(nowMs, rawDt*1000) と二重記録しないこと
 * （どちらか一方に寄せる。rawDt は頭打ち前であることを確認済み）。
 */
/** 生間隔の受け口（RollingFrameStats がそのまま合う） */
export interface RawFrameSink {
  push(nowMs: number, frameMs: number, context?: FrameContext): void
}

export class RawFrameClockHook {
  private prevMs: number | null = null
  private disposed = false

  private sink: RawFrameSink
  private contextOf: () => FrameContext

  constructor(sink: RawFrameSink, contextOf: () => FrameContext = () => ({})) {
    this.sink = sink
    this.contextOf = contextOf
  }

  /** フレーム冒頭で呼ぶ。初回と dispose 後は何も記録しない */
  frame(nowMs: number): void {
    if (this.disposed || !Number.isFinite(nowMs)) return
    if (this.prevMs !== null) {
      const rawMs = nowMs - this.prevMs
      if (rawMs > 0) this.sink.push(nowMs, rawMs, this.contextOf())
    }
    this.prevMs = nowMs
  }

  /** 次の間隔を捨てる（タブ復帰・ジャンプ直後など、局面が切り替わる時） */
  reset(): void {
    this.prevMs = null
  }

  dispose(): void {
    this.disposed = true
    this.prevMs = null
  }
}

/**
 * 解像度モードの判定。動的解像度が有効なら倍率が1でも dynamic
 * （下げる余地がある条件で測った値を固定条件と混ぜないため）。
 */
export function resolutionModeFor(opts: {
  dynamicResolution: boolean
  dynamicScale?: number
}): ResolutionMode {
  return opts.dynamicResolution ? 'dynamic' : 'fixed'
}

/**
 * ヒープ上限の確認可否（R4 Muse44）。
 * performance.memory は Chromium 系（Electron 含む）中心で、Safari /
 * Firefox では上限そのものが取れない。取れない環境で上限を推測して
 * 予算に使わず、「測れない」ことと代替の確認手段を返す。
 */
export interface HeapCapability {
  /** 上限を実測できるか */
  measurable: boolean
  limitBytes: number | null
  /** 測れない場合の理由と代替確認（測れる場合は空） */
  note: string
}

export function heapCapabilityFor(opts: {
  platformKind: string
  heapLimitBytes: number | null
}): HeapCapability {
  if (opts.heapLimitBytes !== null && Number.isFinite(opts.heapLimitBytes) && opts.heapLimitBytes > 0) {
    return { measurable: true, limitBytes: opts.heapLimitBytes, note: '' }
  }
  const note =
    opts.platformKind === 'ios-safari'
      ? 'Safari/WebKit は performance.memory が無く上限を測れない。低画質固定＋省メモリ起動の範囲で実機確認し、タブ再読み込みの有無で判定する'
      : opts.platformKind === 'electron'
        ? 'Electron でも performance.memory が取れていない。--max-old-space-size の反映を実機で確認するまで上限緩和を前提にしない'
        : 'performance.memory が無い環境では上限を測れない。予算は deviceMemory と劣化段階で守り、上限を推測しない'
  return { measurable: false, limitBytes: null, note }
}
