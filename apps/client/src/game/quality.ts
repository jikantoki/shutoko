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
/** 内部解像度（3D描画のピクセル数）。表示サイズ×解像度倍率×レンダリング解像度×動的解像度 */
export function internalResolution(
  width: number,
  height: number,
  pixelRatio: number,
  renderScale: RenderScale,
  dynamicScale = 1,
): { width: number; height: number } {
  const scale = pixelRatio * renderScale * dynamicScale
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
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
  private emaMs = 16.7
  /** GPU 実時間の移動平均（ms）。未計測は NaN */
  private emaGpuMs = NaN
  /**
   * 次の変更までの待ち時間（ms）。以前はフレーム数（下げ90・上げ450・
   * 反転900フレーム）で数えていたため、144〜240Hz では待ちが2〜4倍短く
   * なって描画先の再確保が頻発し、30fps では下げの追随が3秒かかって
   * いた。60fps 換算の時間（1.5秒/7.5秒/15秒）に直し、リフレッシュ
   * レートによらず同じ間隔にする。倍率の上限・下限・刻みは変えない。
   */
  private cooldownMs = 0
  /** 直近の変更方向（1=上げた、-1=下げた、0=なし）。反転時は長く待つ */
  private lastDirection = 0

  reset(): void {
    this.scale = 1
    this.emaMs = 16.7
    this.emaGpuMs = NaN
    this.cooldownMs = 0
    this.lastDirection = 0
  }

  /**
   * 1フレーム進める。倍率が変わったら true。
   * maxScale は倍率の上限（通常1、最高画質で余力を回すときだけ1超）。
   * gpuMs は GPU 実時間の移動平均（取れない環境では null）。
   */
  update(frameMs: number, preset: QualityPreset, maxScale = 1, gpuMs: number | null = null): boolean {
    if (!preset.dynamicResolution) {
      if (this.scale !== 1) {
        this.scale = 1
        return true
      }
      return false
    }
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs >= 250) return false
    const targetMs = 1000 / preset.targetFps
    // 移動平均の重みは時間で正規化する（60fps で従来の 0.05/フレームと
    // 同じ。240Hz で4倍速く振れたり、30fps で半分の速さになったりしない）
    const alpha = 1 - Math.pow(0.95, frameMs / (1000 / 60))
    // 移動平均へ入れる値は目標の3倍で頭打ちにする。読み込み・シェーダー
    // コンパイル・描画先の再確保のような単発の長いフレーム（50〜100ms級）を
    // そのまま入れると、1回のスパイクだけで解像度を下げに行き、再確保の
    // スパイクをもう1回作って黒いチラ付きのきっかけになる。持続的に
    // 重い場合は頭打ちの値でも平均がしきい値を超えるので下げは効く
    this.emaMs += (Math.min(frameMs, targetMs * 3) - this.emaMs) * alpha
    if (gpuMs !== null && gpuMs > 0 && gpuMs < 250) {
      const capped = Math.min(gpuMs, targetMs * 3)
      this.emaGpuMs = Number.isNaN(this.emaGpuMs) ? capped : this.emaGpuMs + (capped - this.emaGpuMs) * alpha
    } else this.emaGpuMs = NaN
    if (this.cooldownMs > 0) {
      this.cooldownMs -= frameMs
      return false
    }
    const min = preset.minResolutionScale
    const max = Math.max(1, maxScale)
    let next = this.scale
    // GPU 実時間が目標に収まっているのにフレーム時間が長いのは CPU 律速
    // （読み込み・MOB・物理等）で、内部解像度を下げても速くならない。
    // それでも下げ続けると描画先の再確保だけが繰り返されてチラ付きの
    // きっかけになるため、GPU に余力がある間は下げない。GPU 実時間が
    // 取れない環境では従来どおりフレーム時間だけで判定する
    const gpuHasHeadroom = !Number.isNaN(this.emaGpuMs) && this.emaGpuMs < targetMs * 0.85
    if (this.emaMs > targetMs * 1.2 && this.scale > min && !gpuHasHeadroom) {
      // 重い: 目標フレーム時間に収まる倍率を推定して寄せる（1回で最大0.15下げる。
      // 固定0.05刻みだと下限まで何度も再確保が走り、その間ずっと重いままになる）
      const desired = this.scale * Math.sqrt((targetMs * 1.02) / this.emaMs)
      next = Math.max(min, Math.max(this.scale - 0.15, Math.min(this.scale - 0.03, desired)))
    } else if (this.scale < max && this.emaMs <= targetMs * 1.05 && frameMs <= targetMs * 1.2) {
      // 余力がある: GPU 実時間を優先し、計測なしの場合はフレーム時間で判定する
      // （vsync 上限ではフレーム時間が張り付くが、GPU 実時間には余力が現れる。
      // CPU が詰まってフレーム時間が目標を超えているときは上げない）
      const headroomMs = Number.isNaN(this.emaGpuMs) ? this.emaMs : this.emaGpuMs
      if (headroomMs < targetMs * 0.65) {
        const desired = this.scale * Math.sqrt((targetMs * 0.85) / headroomMs)
        next = Math.min(max, Math.min(this.scale + 0.15, Math.max(this.scale + 0.025, desired)))
      }
    }
    // 倍率は0.05刻みに丸める。細かい刻みだと、負荷の境目で何度も
    // ポストプロセスの描画先を再確保することになり、そのたびに
    // フレームが引っかかって黒いチラ付きのきっかけになる
    if (next !== this.scale) next = Math.min(max, Math.max(min, Math.round(Math.round(next / 0.05) * 5) / 100))
    if (next !== this.scale) {
      const raised = next > this.scale
      const direction = raised ? 1 : -1
      const reversed = this.lastDirection !== 0 && direction !== this.lastDirection
      this.lastDirection = direction
      this.scale = next
      // 上げた直後は新しい負荷で測り直すため長めに待つ（振動と再確保の頻度を下げる。
      // 下げは重さへの追随を優先して短めのまま）。負荷の境目で上下が
      // 反転した場合は、景色の移り変わりで揺れているだけの可能性が高いので
      // さらに長く待って、再確保を繰り返さない。再確保のたびにそのフレームが
      // 重くなって黒いチラ付きのきっかけになるため、上げ・反転は従来より
      // 長く待つ（下げの追随は変えない）
      // 従来の 900/450/90 フレームを 60fps 換算した時間
      this.cooldownMs = reversed ? 15000 : raised ? 7500 : 1500
      return true
    }
    return false
  }
}
