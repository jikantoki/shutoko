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
