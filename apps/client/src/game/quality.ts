/**
 * 画質プリセットとカスタム設定。
 * 低 = スマホで30fps目安 / 中 = オンボードで1080p30fps目安 /
 * 高 = GTX 1080 で1080p60fps目安 / 最高 = 考えられる限りの最高画質
 *
 * 実測（GTX1080）で旧配分は 中30fps・高12fps・最高8fps だったため、
 * 解像度上限・動的解像度・AA方式・影と反射の更新頻度を見直して再配分した。
 */
export type QualityLevel = 'low' | 'mid' | 'high' | 'ultra'
export type QualityChoice = QualityLevel | 'custom'
/**
 * レンダリング解像度（3D描画の内部解像度の倍率）。画質プリセットとは独立した設定で、
 * WQHD・4K等の高解像度環境で表示解像度のまま描く負荷を下げるために使う。
 * 内部解像度 = 画質の解像度倍率 × レンダリング解像度 × 動的解像度。
 * HUD・メーター等のUIは表示解像度のまま。既定は100%（従来どおり）。
 */
export type RenderScale = 0.5 | 0.75 | 1 | 1.5 | 2
export const RENDER_SCALES: RenderScale[] = [0.5, 0.75, 1, 1.5, 2]
export function sanitizeRenderScale(v: unknown): RenderScale {
  return v === 0.5 || v === 0.75 || v === 1.5 || v === 2 ? v : 1
}
/**
 * 内部解像度（3D描画のピクセル数）。
 * 表示サイズ×解像度倍率×レンダリング解像度×動的解像度×メモリ倍率。
 * 総画素上限がある場合はそれも含める（実効式と一致させる。R3）。
 */
export function internalResolution(
  width: number,
  height: number,
  pixelRatio: number,
  renderScale: RenderScale,
  dynamicScale = 1,
  memoryScale = 1,
  maxPixels = Infinity,
): { width: number; height: number } {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  const scale = Math.min(
    pixelRatio * renderScale * dynamicScale * memoryScale,
    Math.sqrt(maxPixels / (w * h)),
  )
  return { width: Math.round(w * scale), height: Math.round(h * scale) }
}
export type AaMode = 'none' | 'fxaa' | 'smaa' | 'msaa' | 'msaa-smaa'

export interface QualityPreset {
  label: string
  /** 画面の解像度の倍率（1 = そのまま）。動的解像度の上限にもなる */
  pixelRatio: number
  /** 動的解像度: fps を見て解像度倍率を自動調整する */
  dynamicResolution: boolean
  /** 動的解像度の目標 fps */
  targetFps: number
  /** 動的解像度で下げる下限（pixelRatio に対する倍率 0.4〜1） */
  minResolutionScale: number
  /** 光のにじみ（ブルーム） */
  bloom: boolean
  /** 接地感を出す環境遮蔽（GTAO、半解像度） */
  ao: boolean
  /** GTAO のサンプル数 */
  aoSamples: number
  /** アンチエイリアス方式。fxaa は安い、smaa は輪郭が綺麗、msaa は綺麗だが帯域を食う。msaa-smaa は併用 */
  aa: AaMode
  /** aa='msaa' のときのサンプル数 */
  msaa: number
  /** 建物を読み込む半径（m） */
  buildingRadius: number
  /** この半径（m）以内は、LOD2（屋根の形・外壁の凹凸）で表示する。0 なら使わない */
  lod2Radius: number
  /** 道路パーツを表示する半径（m） */
  roadRadius: number
  /** 描画する最大距離（霧で隠す） */
  viewDistance: number
  /** 路面の光だまり */
  lightPools: boolean
  antialias: boolean
  /** 太陽の影 */
  shadows: boolean
  shadowMapSize: number
  /** 影マップを更新する間隔（フレーム）。大きいほど軽いが影の動きが粗くなる */
  shadowUpdateInterval: number
  /** 車の細部（ガラスの透過。MOB のナンバーは画質によらず近くの車に出す） */
  carDetail: boolean
  /** ホイールの描画とタイヤの回転（低では省略して真っ黒なタイヤだけ） */
  wheels: boolean
  /** 車のボディ・ガラスに映る景色の画像の大きさ（0 = 空だけ映す）と、1回に撮る方向の数 */
  reflectionSize: number
  reflectionFaces: number
  /** 反射を撮る間隔（フレーム） */
  reflectionInterval: number
  /** 映り込みにほかの車（MOB）も写す */
  reflectTraffic: boolean
  /** 雨で濡れた路面に車が映る反射画像の横の解像度（0 = なし。高・最高のみ） */
  wetReflectionSize: number
  /** 水面の画質段階 0=低（法線2枚＋空反射）/ 1=中 / 2=高（平面反射512）/ 3=最高（平面反射1024） */
  waterQuality: number
  /** 小物（自販機・看板・コーン等）の配置密度 0〜1 */
  propDensity: number
  /** 街路樹・植え込みの配置密度 0〜1 */
  treeDensity: number
  /** 雨粒パーティクルの数（0 = 雨粒なし。路面の濡れだけ） */
  rainParticles: number
  /** 桜の花びらパーティクルの上限（0 = なし。開花期だけ開花度に比例して出す。低画質は0） */
  petalParticles: number
  /** ポストプロセスの段階。0 = なし / 1 = ブルーム+グレード / 2 = +色収差・フレア等 / 3 = +被写界深度・モーションブラー */
  postFx: number
  /** 環境マップ（空の映り込み）の解像度 */
  envSize: number
  /** 太陽の影を落とす範囲の半径（m） */
  shadowRadius: number
  /** 生成テクスチャの解像度倍率 */
  textureScale: number
  /** MOB（ほかの車）を描く半径（m）。1台約2万三角形あるため、低画質では短くする */
  mobRadius: number
  /** 店看板・施設看板・建物名看板・小物などを描く半径（m）。描画命令の主因のため低画質では短くする */
  detailRadius: number
  /** 前方優先表示（後方・側方の遠いものを描かない。近くは全方向。描画距離自体は変えない） */
  frontOnly: boolean
  /** 軽量シェーダー（低画質のみ。インテリアマッピング・影・反射・環境マップ・雲ノイズ等の計算自体をしない） */
  lite: boolean
}

const dpr = () => globalThis.devicePixelRatio ?? 1

export const QUALITY: Record<QualityLevel, QualityPreset> = {
  low: {
    label: '低',
    pixelRatio: 0.85,
    dynamicResolution: true,
    targetFps: 30,
    minResolutionScale: 0.85,
    bloom: false,
    ao: false,
    aoSamples: 8,
    aa: 'none',
    msaa: 0,
    buildingRadius: 500,
    lod2Radius: 0,
    roadRadius: 600,
    viewDistance: 700,
    lightPools: false,
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    shadowUpdateInterval: 4,
    carDetail: false,
    wheels: false,
    reflectionSize: 0,
    reflectionFaces: 0,
    reflectionInterval: 6,
    reflectTraffic: false,
    wetReflectionSize: 0,
    waterQuality: 0,
    propDensity: 0.05,
    treeDensity: 0.1,
    rainParticles: 0,
    petalParticles: 0,
    postFx: 0,
    envSize: 64,
    shadowRadius: 120,
    textureScale: 0.5,
    mobRadius: 500,
    detailRadius: 500,
    frontOnly: true,
    lite: true,
  },
  mid: {
    label: '中',
    pixelRatio: 1,
    dynamicResolution: true,
    targetFps: 30,
    // 下限を上げて、近くの青看板の文字が読めなくなるほど内部解像度を落とさない
    // （ブルーム・FXAA を外した分で相殺する）
    minResolutionScale: 0.75,
    // 低・中ではぼやけさせる効果（ブルーム・FXAA・被写界深度・モーションブラー・色収差）は使わない。
    // スマホで近くの青看板が読めなかったため（2026-12-12）
    bloom: false,
    ao: false,
    aoSamples: 8,
    aa: 'none',
    msaa: 0,
    buildingRadius: 1200,
    lod2Radius: 400,
    roadRadius: 1500,
    viewDistance: 1700,
    lightPools: true,
    antialias: false,
    shadows: false,
    shadowMapSize: 1024,
    shadowUpdateInterval: 3,
    carDetail: false,
    wheels: true,
    reflectionSize: 64,
    reflectionFaces: 1,
    reflectionInterval: 4,
    reflectTraffic: false,
    wetReflectionSize: 0,
    waterQuality: 1,
    propDensity: 0.35,
    treeDensity: 0.4,
    rainParticles: 1000,
    petalParticles: 1500,
    postFx: 0,
    envSize: 128,
    shadowRadius: 200,
    textureScale: 1,
    mobRadius: 700,
    detailRadius: 900,
    frontOnly: false,
    lite: false,
  },
  high: {
    label: '高',
    pixelRatio: Math.min(dpr(), 1.25),
    dynamicResolution: true,
    targetFps: 60,
    minResolutionScale: 0.6,
    bloom: true,
    ao: true,
    aoSamples: 8,
    aa: 'smaa',
    msaa: 0,
    buildingRadius: 2000,
    lod2Radius: 800,
    roadRadius: 2200,
    viewDistance: 2600,
    lightPools: true,
    antialias: false,
    shadows: true,
    shadowMapSize: 2048,
    shadowUpdateInterval: 2,
    carDetail: true,
    wheels: true,
    reflectionSize: 128,
    reflectionFaces: 1,
    reflectionInterval: 3,
    reflectTraffic: false,
    wetReflectionSize: 512,
    waterQuality: 2,
    propDensity: 0.7,
    treeDensity: 0.7,
    rainParticles: 3000,
    petalParticles: 6000,
    postFx: 2,
    envSize: 256,
    shadowRadius: 240,
    textureScale: 1,
    mobRadius: 1100,
    detailRadius: 1400,
    frontOnly: true,
    lite: false,
  },
  ultra: {
    label: '最高',
    pixelRatio: Math.min(dpr(), 1.5),
    dynamicResolution: true,
    targetFps: 60,
    minResolutionScale: 0.7,
    bloom: true,
    ao: true,
    aoSamples: 16,
    aa: 'msaa-smaa',
    msaa: 4,
    buildingRadius: 3000,
    lod2Radius: 1300,
    roadRadius: 3200,
    viewDistance: 3800,
    lightPools: true,
    antialias: true,
    shadows: true,
    shadowMapSize: 4096,
    shadowUpdateInterval: 1,
    carDetail: true,
    wheels: true,
    reflectionSize: 256,
    reflectionFaces: 2,
    reflectionInterval: 2,
    reflectTraffic: false,
    wetReflectionSize: 1024,
    waterQuality: 3,
    propDensity: 1,
    treeDensity: 1,
    rainParticles: 9000,
    petalParticles: 16000,
    postFx: 3,
    envSize: 512,
    shadowRadius: 400,
    textureScale: 2,
    mobRadius: 1500,
    detailRadius: 2000,
    frontOnly: true,
    lite: false,
  },
}

const clamp = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.min(hi, Math.max(lo, n))
}
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback)

/** 保存されたカスタム設定を安全な範囲に直す（壊れた値・古い形式でも動くように） */
export function sanitizeQuality(input: unknown, base: QualityPreset = QUALITY.mid): QualityPreset {
  const o = (input && typeof input === 'object' ? input : {}) as Partial<QualityPreset>
  const aa: AaMode = ['none','fxaa','smaa','msaa','msaa-smaa'].includes(o.aa as string) ? (o.aa as AaMode) : base.aa
  return {
    label: 'カスタム',
    pixelRatio: clamp(o.pixelRatio, 0.4, 2, base.pixelRatio),
    dynamicResolution: bool(o.dynamicResolution, base.dynamicResolution),
    targetFps: clamp(o.targetFps, 15, 144, base.targetFps),
    minResolutionScale: clamp(o.minResolutionScale, 0.4, 1, base.minResolutionScale),
    bloom: bool(o.bloom, base.bloom),
    ao: bool(o.ao, base.ao),
    aoSamples: Math.round(clamp(o.aoSamples, 4, 32, base.aoSamples)),
    aa,
    msaa: [0, 2, 4, 8].includes(o.msaa as number) ? (o.msaa as number) : base.msaa,
    buildingRadius: clamp(o.buildingRadius, 300, 4000, base.buildingRadius),
    lod2Radius: clamp(o.lod2Radius, 0, 2500, base.lod2Radius),
    roadRadius: clamp(o.roadRadius, 500, 4500, base.roadRadius),
    viewDistance: clamp(o.viewDistance, 600, 5000, base.viewDistance),
    lightPools: bool(o.lightPools, base.lightPools),
    antialias: bool(o.antialias, base.antialias),
    shadows: bool(o.shadows, base.shadows),
    shadowMapSize: [512, 1024, 2048, 4096].includes(o.shadowMapSize as number)
      ? (o.shadowMapSize as number)
      : base.shadowMapSize,
    shadowUpdateInterval: Math.round(clamp(o.shadowUpdateInterval, 1, 8, base.shadowUpdateInterval)),
    carDetail: bool(o.carDetail, base.carDetail),
    wheels: bool(o.wheels, base.wheels),
    reflectionSize: [0, 64, 128, 256, 512].includes(o.reflectionSize as number)
      ? (o.reflectionSize as number)
      : base.reflectionSize,
    reflectionFaces: Math.round(clamp(o.reflectionFaces, 0, 3, base.reflectionFaces)),
    reflectionInterval: Math.round(clamp(o.reflectionInterval, 1, 12, base.reflectionInterval)),
    reflectTraffic: bool(o.reflectTraffic, base.reflectTraffic),
    wetReflectionSize: [0, 256, 512, 1024].includes(o.wetReflectionSize as number)
      ? (o.wetReflectionSize as number)
      : base.wetReflectionSize,
    waterQuality: Math.round(clamp(o.waterQuality, 0, 3, base.waterQuality)),
    propDensity: clamp(o.propDensity, 0, 1, base.propDensity),
    treeDensity: clamp(o.treeDensity, 0, 1, base.treeDensity),
    rainParticles: Math.round(clamp(o.rainParticles, 0, 12000, base.rainParticles)),
    petalParticles: Math.round(clamp(o.petalParticles, 0, 20000, base.petalParticles)),
    postFx: Math.round(clamp(o.postFx, 0, 3, base.postFx)),
    envSize: [64, 128, 256, 512].includes(o.envSize as number) ? (o.envSize as number) : base.envSize,
    shadowRadius: clamp(o.shadowRadius, 60, 600, base.shadowRadius),
    textureScale: clamp(o.textureScale, 0.5, 2, base.textureScale),
    mobRadius: clamp(o.mobRadius, 150, 2000, base.mobRadius),
    detailRadius: clamp(o.detailRadius, 200, 3000, base.detailRadius),
    frontOnly: bool(o.frontOnly, base.frontOnly),
    lite: bool(o.lite, base.lite),
  }
}

/** 設定（プリセット名 or カスタム）から実際に使う画質を決める */
export function resolveQuality(choice: QualityChoice, custom: unknown): QualityPreset {
  if (choice === 'custom') return sanitizeQuality(custom)
  return QUALITY[choice] ?? QUALITY.mid
}

/**
 * GTAO の乗算ブレンドを入力の描画先へ直接かけてよいか。
 *
 * 被写界深度（postFx 3）があるときは、ブレンド先は被写界深度の出力で、
 * GTAO が読んだ本番描画の深度とは別の描画先になるため直接かけられる。
 * 被写界深度がないとき（高画質など）は、ブレンド先が本番描画そのもので、
 * 直前に深度として読んだ深度ステンシルテクスチャがアタッチメントとして
 * 付いたままの描画先へ描くことになる。このフィードバック状態での描画は
 * ドライバ依存で結果が保証されず、実際に高画質だけ路面（ステンシル
 * マスクの領域）が真っ黒になる不具合が出た（2026-12-17、亀戸付近・夜）。
 * そのため被写界深度がない場合は、入力をもう一方の描画先へコピーして
 * から乗算する従来方式を使う（フルスクリーンコピー1回分のコストは戻る）。
 */
export function useDirectGtaoBlend(preset: Pick<QualityPreset, 'ao' | 'bloom' | 'postFx'>): boolean {
  return preset.ao && preset.bloom && preset.postFx >= 3
}

/**
 * 描画バッファを合成後も保持するか（WebGL の preserveDrawingBuffer）。
 *
 * 保持しない場合、合成が終わったキャンバスのバッファはクリアされる。
 * 通常のフレーム落ちではコンポジタが前フレームを再提示するので
 * 黒くはならないが、キャンバスのバッファが作り直された直後
 * （コンテナサイズ・DPR の変化）や、GPU メモリ圧迫でキャンバスの
 * 裏面が破棄・部分提示されたときは、クリア済み・半分だけの
 * バッファが見えて黒いチラ付きになる。動的解像度の変更で
 * キャンバスを作り直さない対策（2026-12-16）を入れても高負荷時に
 * 残ったため、描画先一式の再確保スパイク（1ステップで200MB級の
 * 解放・再確保になりうる）が裏面破棄の引き金になっている疑いが強い。
 *
 * 保持すると再提示時も直前の絵がそのまま残る。代わりに合成の
 * たびにバッファのコピーが入りうるため、ポストプロセスのある
 * 高・最高（postFx 1以上）だけ有効にする。低・中はスマホ・オンボードの
 * 性能を優先して従来どおり保持しない。
 * コンテキスト生成時にしか決められないため、プレイ中の画質変更では
 * 切り替わらない（走り直しで反映）。
 */
export function preserveDrawingBufferFor(preset: Pick<QualityPreset, 'postFx'>): boolean {
  return preset.postFx >= 1
}

/**
 * 動的解像度の制御。フレーム時間の移動平均を見て、解像度倍率を動かす。
 * 戻り値が変わったら resize する。
 *
 * 倍率の上限は通常1（画質の解像度倍率×レンダリング解像度どおり）だが、
 * 最高画質では余力があるときに上限（内部解像度1.5倍相当）まで上げて
 * スーパーサンプリングに回す（maxScale で渡す。Game.dynamicMaxScale 参照）。
 * 余力の判定はフレーム時間だけでは vsync 上限（60Hz で16.7msに張り付く）で
 * 見えないため、GPU 実時間（タイマクエリ）が取れる環境ではそちらも使う。
 *
 * 刻みは固定ではなく、ピクセル数が倍率の2乗で効く前提で目標倍率を推定して
 * 一気に寄せる。解像度を変えるたびに描画先（ポストプロセスのバッファ一式）が
 * 再確保されてそのフレームが重くなるため、変更回数自体を減らすのが目的。
 * 境界付近で上下に振れないよう、しきい値の幅は広く取り、変更間隔も長くする。
 */
export class DynamicResolution {
  scale = 1
  /** 直近の変更理由（診断表示用） */
  lastReason = ''
  private emaMs = 16.7
  /** GPU 実時間の移動平均（ms）。未計測は NaN。null化で即捨てず鮮度で扱う */
  private emaGpuMs = NaN
  private gpuAgeMs = Infinity
  /** 次の変更までの待ち時間（ms） */
  private cooldownMs = 0
  /** 直近の変更方向（1=上げた、-1=下げた、0=なし）。反転時は長く待つ */
  private lastDirection = 0
  /** 下げ条件の持続時間（ms） */
  private overMs = 0
  /** 上げ条件の持続時間（ms） */
  private underMs = 0

  reset(): void {
    this.scale = 1
    this.emaMs = 16.7
    this.emaGpuMs = NaN
    this.gpuAgeMs = Infinity
    this.cooldownMs = 0
    this.lastDirection = 0
    this.overMs = 0
    this.underMs = 0
    this.lastReason = ''
  }

  /**
   * 1フレーム進める。倍率が変わったら true。
   * maxScale は倍率の上限（通常1、最高画質で余力を回すときだけ1超）。
   * gpuMs は GPU 実時間の移動平均（取れない環境では null）。
   * opts.freezeLower は最終読み込み・ジャンプ準備・メモリ画素上限支配中など、
   * 下げても負荷が減らない／一時的な重さの間、下げだけを止める
   * （anti-windup。上げは止めない）。
   *
   * R3の是正点:
   * - 単発スパイク（GC・コンパイル・読み込み）では下げない。EMA入力を
   *   目標の1.5倍で頭打ちにし、下げ条件の持続（GPU実測あり500ms／
   *   なし1500ms）を要求する。旧方式はGPUタイマがnull化した瞬間に
   *   100ms級1回で即0.85まで下がった。
   * - GPUタイマの一時的なnullで「GPU余力あり」の記憶を捨てない。
   *   最終正常値を鮮度1秒まで使う。
   * - 上げ判定はGPU実測がある場合フレームEMA条件を外す。旧方式は
   *   50Hz表示（フレーム20ms張り付き）等でGPU 4.8msでも永久に
   *   回復しない死角があった。
   * - 回復クールダウンを7.5秒→2.5秒（反転15秒→5秒）にし、
   *   0.60→1.00 の回復を約24秒から約8秒へ。
   */
  update(
    frameMs: number,
    preset: QualityPreset,
    maxScale = 1,
    gpuMs: number | null = null,
    opts?: { freezeLower?: boolean },
  ): boolean {
    if (!preset.dynamicResolution) {
      if (this.scale !== 1) {
        this.scale = 1
        return true
      }
      return false
    }
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs >= 250) return false
    const targetMs = 1000 / preset.targetFps
    const alpha = 1 - Math.pow(0.95, frameMs / (1000 / 60))
    // EMA入力は目標の1.5倍で頭打ち。単発100msでもEMAは閾値を越えず、
    // 持続的に重い場合だけ平均が上がる
    this.emaMs += (Math.min(frameMs, targetMs * 1.5) - this.emaMs) * alpha
    if (gpuMs !== null && gpuMs > 0 && gpuMs < 250) {
      const capped = Math.min(gpuMs, targetMs * 1.5)
      this.emaGpuMs = Number.isNaN(this.emaGpuMs) ? capped : this.emaGpuMs + (capped - this.emaGpuMs) * alpha
      this.gpuAgeMs = 0
    } else {
      this.gpuAgeMs += frameMs
    }
    const gpuFresh = !Number.isNaN(this.emaGpuMs) && this.gpuAgeMs <= 1000
    if (this.cooldownMs > 0) {
      this.cooldownMs -= frameMs
      return false
    }
    const min = preset.minResolutionScale
    const max = Math.max(1, maxScale)
    let next = this.scale
    let reason = ''
    // 下げ: GPU律速の証明を要求する。GPU実測がある場合はGPU自体が
    // 目標近傍まで重いことが条件（CPU/GC/読み込みでは下げない）。
    // 実測が無い場合はフレームEMAの持続で判定する
    const lowerWanted =
      !opts?.freezeLower &&
      this.scale > min &&
      this.emaMs > targetMs * 1.2 &&
      (!gpuFresh || this.emaGpuMs > targetMs * 0.92)
    this.overMs = lowerWanted ? this.overMs + frameMs : 0
    const lowerSustainedMs = gpuFresh ? 500 : 1500
    if (lowerWanted && this.overMs >= lowerSustainedMs) {
      const loadMs = gpuFresh ? this.emaGpuMs : this.emaMs
      const desired = this.scale * Math.sqrt((targetMs * 1.02) / Math.max(loadMs, targetMs))
      next = Math.max(min, Math.max(this.scale - 0.1, Math.min(this.scale - 0.03, desired)))
      reason = gpuFresh
        ? `GPU律速持続（GPU平均${this.emaGpuMs.toFixed(1)}ms）`
        : `フレーム時間持続（平均${this.emaMs.toFixed(1)}ms・GPU計測なし）`
    } else {
      // 上げ: GPU実測がある場合はフレームEMA条件を外す（vsync張り付き・
      // CPU律速の死角を無くす）。実測が無い場合は従来条件
      const raiseWanted =
        this.scale < max &&
        (gpuFresh
          ? // フレームEMA条件は緩める（50Hz張り付き20msでも回復）が、
            // CPUで大きく詰まっている間（平均25ms超）は上げない
            this.emaGpuMs < targetMs * 0.7 && this.emaMs <= targetMs * 1.5 && frameMs <= targetMs * 1.5
          : this.emaMs <= targetMs * 1.05 && frameMs <= targetMs * 1.2 && this.emaMs < targetMs * 0.65)
      this.underMs = raiseWanted ? this.underMs + frameMs : 0
      if (raiseWanted && this.underMs >= 500) {
        const headroomMs = gpuFresh ? this.emaGpuMs : this.emaMs
        const desired = this.scale * Math.sqrt((targetMs * 0.85) / Math.max(headroomMs, 0.1))
        next = Math.min(max, Math.min(this.scale + 0.15, Math.max(this.scale + 0.025, desired)))
        reason = gpuFresh
          ? `GPU余力（GPU平均${this.emaGpuMs.toFixed(1)}ms）`
          : `フレーム余力（平均${this.emaMs.toFixed(1)}ms）`
      }
    }
    if (opts?.freezeLower) this.overMs = 0
    // 倍率は0.05刻みに丸める（描画先再確保の頻度を下げる）
    if (next !== this.scale) next = Math.min(max, Math.max(min, Math.round(Math.round(next / 0.05) * 5) / 100))
    if (next !== this.scale) {
      const raised = next > this.scale
      const direction = raised ? 1 : -1
      const reversed = this.lastDirection !== 0 && direction !== this.lastDirection
      this.lastDirection = direction
      this.scale = next
      this.lastReason = reason
      this.overMs = 0
      this.underMs = 0
      this.cooldownMs = reversed ? 5000 : raised ? 2500 : 1500
      return true
    }
    return false
  }
}
