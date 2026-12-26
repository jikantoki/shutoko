/**
 * 色調（出力変換＋仕上げグレード）の定数と CPU 参照実装。
 *
 * 意図: outputGradePass.ts の GLSL と同じ数式を、three に依存しない
 * 純粋な TypeScript でも持つことで、固定シーンのプローブ色
 * （黒い自車・看板・空と霧の境界など）をヘッドレスで数値検証できる
 * ようにする（tools/test-r4-color-grade.ts）。定数はここが正で、
 * GLSL へは文字列として埋め込むため、両者がずれることはない。
 *
 * 色の流れ（現行パイプライン、二重適用なし）:
 *   シーン（リニア HDR、HalfFloat 描画先）
 *     → GTAO / Bloom（リニアのまま）
 *     → OutputGradePass: 露出 × ACES → sRGB 変換 → グレード（表示参照）
 *     → SMAA / FXAA → Sharpen → 画面
 * three.js は描画先がレンダーターゲットの間はマテリアル側の
 * トーンマッピングと出力色空間変換を行わないため、変換は
 * OutputGradePass（低・中画質では素の OutputPass）の1回だけになる。
 */

export type Rgb = readonly [number, number, number]

/**
 * グレード定数（昼の基準値。2026-12-26 G1 で時刻位相依存へ拡張）。
 *
 * G1 の意図: 低い暖色の太陽光（明部の暖色）と青い環境光（暗部の青寄せ）の
 * 分離を、夕方に最も強く、昼はほぼ中立、夜は黒を潰さない範囲で弱くする。
 * 位相は太陽高度から DayNight.ts が作る night / sunset 係数で表すため、
 * 季節で日の出・日没・南中高度が変わっても（P1）同じ高度で同じ色になる。
 * 朝焼けと夕焼けは高度が同じなら同じグレード（方位では変えない）。
 * 彩度・コントラストの増幅は空と霧の境界差を legacy 以下に保つ範囲に抑え、
 * 分離の主役はスプリットトーンと明部ショルダー（白飛び前の圧縮）に置く。
 */
export const GRADE = {
  /** 昼の彩度の倍率（表示参照空間） */
  saturation: 1.04,
  /** 昼の smoothstep 型コントラストの混ぜ率 */
  contrastMix: 0.11,
  /** 昼の暗部の色寄せ（わずかに青） */
  shadowTint: [-0.003, 0.001, 0.005] as Rgb,
  /** 昼の明部の色寄せ（わずかに暖色） */
  highlightTint: [0.005, 0.002, -0.003] as Rgb,
  /** 夜の暗部の青寄せ（shadowTint の夜分と合算される） */
  nightTint: [-0.004, 0, 0.01] as Rgb,
  /** 粒子感の振幅 */
  grain: 0.016,
  /** 明部ショルダーの膝（表示参照値。これより上をなだらかに圧縮する） */
  shoulderKnee: 0.77,
} as const

/**
 * 位相パラメータの係数。CPU 参照実装と GLSL（outputGradePass.ts）は
 * この表だけを共有し、数式の形も両者で同じに保つ。
 * warm = 夕焼け・朝焼けの暖かさ、blueHour = 日没後・日の出前の青さ、
 * daylight = 夏の昼（高い太陽・快晴）の効き（K4、2026-12-26）。
 *
 * K4 の意図: 夏の正午の実写は、直射の明部がわずかに暖かく鮮やかな一方、
 * 影は青空の拡散光で青灰色に持ち上がり、黒く潰れない。昼の基準値
 * （彩度1.04・ほぼ中立）のままだと影が灰色に沈んで眠く見えるため、
 * 太陽高度が高い快晴の昼だけ、彩度と露出トリムを少し上げ、コントラストを
 * 緩め、暗部を青灰色にリフトし、白壁・コンクリートの明部はショルダーで
 * 飛ばさない。高度40度以下（冬の正午・朝夕・夜）では daylight=0 で
 * G1 の夕方・夜のグレードは一切変わらない。
 */
export const GRADE_TUNING = {
  /** warm を night で弱める率（沈んだ後は暖色を残しすぎない） */
  warmNightDamp: 0.55,
  /** 曇天で warm を弱める率（曇りの夕方は橙に寄せない） */
  warmCloudDamp: 0.65,
  /** 曇天で blueHour を弱める率 */
  blueHourCloudDamp: 0.5,
  /** daylight が立ち上がる太陽高度（度）。これ以下は G1 の昼のまま */
  daylightElevationStart: 40,
  /** daylight が最大になる太陽高度（度。東京の夏の正午は約78度） */
  daylightElevationFull: 64,
  /** 曇天で daylight を弱める率（曇りの昼は青空の拡散光がない） */
  daylightCloudDamp: 0.75,
  saturationWarm: 0.035,
  saturationBlueHour: 0.01,
  saturationNight: -0.02,
  /** 曇天の昼の彩度低下（灰色の空に合わせる） */
  saturationCloudDay: -0.025,
  /** 夏の昼の彩度増し（鮮やかだが夕方1.075は超えない） */
  saturationDaylight: 0.028,
  contrastWarm: 0.045,
  contrastBlueHour: 0.01,
  /** 夜はコントラストを下げ、路面の黒潰れを避ける */
  contrastNight: -0.035,
  /** 夏の昼はコントラストを緩め、影の段差を潰さない */
  contrastDaylight: -0.018,
  shoulderBase: 0.15,
  shoulderWarm: 0.24,
  shoulderBlueHour: 0.09,
  shoulderNight: 0.1,
  /** 夏の昼の明部ショルダー増し（白壁・コンクリートを飛ばさない） */
  shoulderDaylight: 0.06,
  /** 夏の昼の露出トリム（表示参照空間のゲイン増し。明部はショルダーが受ける） */
  gainDaylight: 0.025,
  shadowWarm: [-0.008, -0.001, 0.01] as Rgb,
  shadowBlueHour: [-0.005, 0, 0.004] as Rgb,
  shadowNight: [-0.002, 0, 0.004] as Rgb,
  /** 夏の昼の暗部（青空の拡散光で青灰色へ。赤も潰さない範囲） */
  shadowDaylight: [-0.002, 0, 0.007] as Rgb,
  highlightWarm: [0.029, 0.004, -0.017] as Rgb,
  highlightBlueHour: [0.004, 0.001, -0.004] as Rgb,
  highlightNight: [0.005, 0.002, -0.001] as Rgb,
  /** 夏の昼の明部（直射のわずかな暖かさ。夕方の分離よりずっと弱い） */
  highlightDaylight: [0.002, 0.001, -0.004] as Rgb,
  /** 暗部の持ち上げ（黒潰れ防止。青寄りで夜の路面の段差を残す） */
  liftBase: [0.0012, 0.0014, 0.0016] as Rgb,
  liftWarm: [0.0008, 0.001, 0.0012] as Rgb,
  liftBlueHour: [0.002, 0.0024, 0.0016] as Rgb,
  liftNight: [0.0025, 0.003, 0.002] as Rgb,
  /** 夏の昼の暗部リフト（青灰色に持ち上げ、純黒も青灰色に留める） */
  liftDaylight: [0.0045, 0.0042, 0.0048] as Rgb,
} as const

export interface GradePhaseInput {
  /** 0 = 昼、1 = 夜（DayNight.ts の sky.night） */
  night: number
  /** 夕焼け・朝焼けの強さ 0〜1（sky.sunset） */
  sunset: number
  /** 雲量 0〜1（省略時 0 = 快晴として扱う） */
  cloud?: number
  /**
   * 夏の昼の効き 0〜1（K4。省略時 0 = 従来の昼）。
   * 本番は daylightFactorForSunElevation(sky.sunElevationDeg) を
   * daylight uniform へ渡す。曇天・夕方・夜では内部で弱まるため、
   * 高度由来の値をそのまま渡してよい。
   */
  daylight?: number
}

export interface GradeParams {
  /** 夕焼け・朝焼けの暖かさ 0〜1 */
  warm: number
  /** ブルーアワーの青さ 0〜1（night の中間で最大） */
  blueHour: number
  /** 夏の昼の効き 0〜1（曇天・夕方・夜で弱めた後の実効値） */
  daylight: number
  saturation: number
  contrastMix: number
  /** 明部ショルダーの圧縮率 0〜1 */
  shoulder: number
  /** 露出トリム（表示参照空間のゲイン。昼の基準は 1） */
  gain: number
  shadowTint: [number, number, number]
  highlightTint: [number, number, number]
  lift: [number, number, number]
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const luminance = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

/** 5次スムースステップ（DayNight.ts の smoother と同じ形） */
const smootherstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * t * (t * (t * 6 - 15) + 10)
}
const finite01 = (v: number | undefined): number =>
  v !== undefined && Number.isFinite(v) ? clamp01(v) : 0

/**
 * 太陽高度（度）から DayNight.ts と同じ night / sunset 係数を作る。
 * 本番は sky.night / sky.sunset をそのまま uniform へ渡すため不要だが、
 * 代表高度での検証と、高度から直接グレードを決めたい呼び出し側のために置く。
 */
export function skyPhaseForSunElevation(sunElevationDeg: number): {
  night: number
  sunset: number
} {
  const el = Number.isFinite(sunElevationDeg) ? sunElevationDeg : 35
  return {
    night: 1 - smootherstep(-9, -1, el),
    sunset: smootherstep(-7, 1, el) * (1 - smootherstep(3, 14, el)),
  }
}

/**
 * 太陽高度（度）から夏の昼の効き daylight を作る（K4）。
 * 高度40度以下は 0（冬の正午・朝夕は G1 の昼のまま）、64度以上で 1
 * （東京の夏の正午は約78度、春秋の正午は約55度で半分強）。
 * 5次スムースステップなので高度に対して跳びはない。
 */
export function daylightFactorForSunElevation(sunElevationDeg: number): number {
  const el = Number.isFinite(sunElevationDeg) ? sunElevationDeg : 35
  return smootherstep(
    GRADE_TUNING.daylightElevationStart,
    GRADE_TUNING.daylightElevationFull,
    el,
  )
}

const mixTint = (
  base: Rgb,
  warmDelta: Rgb,
  blueHourDelta: Rgb,
  nightDelta: Rgb,
  daylightDelta: Rgb,
  warm: number,
  blueHour: number,
  night: number,
  daylight: number,
): [number, number, number] => [
  base[0] +
    warmDelta[0] * warm +
    blueHourDelta[0] * blueHour +
    nightDelta[0] * night +
    daylightDelta[0] * daylight,
  base[1] +
    warmDelta[1] * warm +
    blueHourDelta[1] * blueHour +
    nightDelta[1] * night +
    daylightDelta[1] * daylight,
  base[2] +
    warmDelta[2] * warm +
    blueHourDelta[2] * blueHour +
    nightDelta[2] * night +
    daylightDelta[2] * daylight,
]

/**
 * 時刻位相からグレードパラメータを決める（G1＋K4）。
 * 代表値（快晴）: 昼（高度35度）彩度1.040/コントラスト0.110、
 * 夏の正午（72度）1.068/0.092＋露出トリム1.025＋青灰色の暗部リフト、
 * 夕方（2度）1.075/0.155＋明部暖色・暗部青の分離最大、
 * 薄明（-4度）1.051/0.119＋青い暗部と残照の明部、
 * 夜（-15度）1.020/0.075＋暗部リフトで黒を潰さない。
 * すべて night / sunset / cloud / daylight の連続関数で、段階切替はない。
 * daylight は曇天で弱め、夕方・夜では消え薄明でもほぼ消えるよう
 * (1-night)(1-sunset)^2(1-blueHour)^2 を掛ける
 * （高度由来なら夕方・薄明・夜では元々0だが、誤って渡されても G1 を壊さない）。
 */
export function gradeParamsForPhase(input: GradePhaseInput): GradeParams {
  const night = finite01(input.night)
  const sunset = finite01(input.sunset)
  const cloud = finite01(input.cloud)
  const t = GRADE_TUNING
  const warm = clamp01(sunset * (1 - t.warmNightDamp * night)) * (1 - t.warmCloudDamp * cloud)
  const blueHour = clamp01(4 * night * (1 - night)) * (1 - t.blueHourCloudDamp * cloud)
  const daylight =
    finite01(input.daylight) *
    (1 - night) *
    (1 - sunset) * (1 - sunset) *
    (1 - blueHour) * (1 - blueHour) *
    (1 - t.daylightCloudDamp * cloud)
  return {
    warm,
    blueHour,
    daylight,
    saturation:
      GRADE.saturation +
      t.saturationWarm * warm +
      t.saturationBlueHour * blueHour +
      t.saturationNight * night +
      t.saturationCloudDay * cloud * (1 - night) +
      t.saturationDaylight * daylight,
    contrastMix:
      GRADE.contrastMix +
      t.contrastWarm * warm +
      t.contrastBlueHour * blueHour +
      t.contrastNight * night +
      t.contrastDaylight * daylight,
    shoulder:
      t.shoulderBase +
      t.shoulderWarm * warm +
      t.shoulderBlueHour * blueHour +
      t.shoulderNight * night * (1 - warm) +
      t.shoulderDaylight * daylight,
    gain: 1 + t.gainDaylight * daylight,
    shadowTint: mixTint(
      GRADE.shadowTint,
      t.shadowWarm,
      t.shadowBlueHour,
      t.shadowNight,
      t.shadowDaylight,
      warm,
      blueHour,
      night,
      daylight,
    ),
    highlightTint: mixTint(
      GRADE.highlightTint,
      t.highlightWarm,
      t.highlightBlueHour,
      t.highlightNight,
      t.highlightDaylight,
      warm,
      blueHour,
      night,
      daylight,
    ),
    lift: mixTint(
      t.liftBase,
      t.liftWarm,
      t.liftBlueHour,
      t.liftNight,
      t.liftDaylight,
      warm,
      blueHour,
      night,
      daylight,
    ),
  }
}

/** 太陽高度（度）と雲量から直接グレードパラメータを決める */
export function gradeParamsForSunElevation(sunElevationDeg: number, cloud = 0): GradeParams {
  return gradeParamsForPhase({
    ...skyPhaseForSunElevation(sunElevationDeg),
    cloud,
    daylight: daylightFactorForSunElevation(sunElevationDeg),
  })
}

/**
 * three.js の ACESFilmicToneMapping（ShaderChunk tonemapping_pars_fragment）
 * と同じ計算。露出は toneMappingExposure / 0.6 として掛かる。
 */
export function acesFilmicRgb(color: Rgb, exposure: number): [number, number, number] {
  const scale = exposure / 0.6
  const r = color[0] * scale
  const g = color[1] * scale
  const b = color[2] * scale
  // ACESInputMat（GLSL の mat3 は列優先。ここでは行として展開）
  let x = 0.59719 * r + 0.35458 * g + 0.04823 * b
  let y = 0.076 * r + 0.90834 * g + 0.01566 * b
  let z = 0.0284 * r + 0.13383 * g + 0.83777 * b
  const fit = (v: number): number =>
    (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
  x = fit(x)
  y = fit(y)
  z = fit(z)
  // ACESOutputMat
  return [
    clamp01(1.60475 * x - 0.53108 * y - 0.07367 * z),
    clamp01(-0.10208 * x + 1.10813 * y - 0.00605 * z),
    clamp01(-0.00327 * x - 0.07276 * y + 1.07602 * z),
  ]
}

/** three.js の sRGBTransferOETF と同じ計算 */
export function srgbOetfRgb(color: Rgb): [number, number, number] {
  const f = (v: number): number => (v <= 0.0031308 ? v * 12.92 : Math.pow(v, 0.41666) * 1.055 - 0.055)
  return [f(color[0]), f(color[1]), f(color[2])]
}

/** リニア HDR 色へ露出・ACES・sRGB 変換を1回だけ適用する（sampleOutput 相当） */
export function sampleOutputRgb(linear: Rgb, exposure: number): [number, number, number] {
  return srgbOetfRgb(acesFilmicRgb(linear, exposure))
}

export interface GradeOptions extends GradePhaseInput {
  /**
   * ポストプロセス段階（quality.postFx）。
   * 色調そのものは全段階で効く（低・中も同じ1パスで受ける想定）。
   * 周辺減光と粒子感は段階1以上、色収差・フレアは2以上（GLSL 側）。
   */
  fxLevel: number
  /** 周辺減光の係数（画面中心では 1 - r2 * vignette の r2 = 0） */
  vignetteFactor?: number
  /** 粒子感の値 -0.5〜0.5（既定0。実画面ではハッシュで決まる） */
  grainValue?: number
}

/**
 * グレード本体（色収差・速度ブラー・フレアのタップを除く点演算）。
 * 入力は sampleOutputRgb 済みの表示参照色。出力は [0,1] に丸める。
 * 順序: 露出トリム（K4 の夏の昼のみ）→ 彩度 → コントラスト
 * → 明部ショルダー → スプリットトーン＋リフト
 * → 周辺減光（段階1以上）→ 夜の青寄せ → 粒子感（段階1以上）。
 * ショルダーを色寄せの前に置くことで、暖色に寄せても赤が先に
 * 振り切れて白へ潰れる前に圧縮され、明部の暖/冷分離が残る。
 * 露出トリムで明部が持ち上がっても、直後のショルダー増し（K4）が
 * 白壁・コンクリートの飛びを抑える。
 */
export function applyGradeRgb(input: Rgb, opts: GradeOptions): [number, number, number] {
  const params = gradeParamsForPhase(opts)
  let col: [number, number, number] = [
    input[0] * params.gain,
    input[1] * params.gain,
    input[2] * params.gain,
  ]
  const lum0 = luminance(col)
  col = col.map((v) => lum0 + (v - lum0) * params.saturation) as [number, number, number]
  col = col.map((v) => v + (v * v * (3 - 2 * v) - v) * params.contrastMix) as [
    number,
    number,
    number,
  ]
  const knee = GRADE.shoulderKnee
  col = col.map((v) => {
    const s = smoothstep(knee, 1.05, v)
    return v - params.shoulder * s * s * Math.max(v - knee, 0)
  }) as [number, number, number]
  const shadow = 1 - smoothstep(0, 0.45, lum0)
  const highlight = smoothstep(0.55, 1, lum0)
  col = [
    col[0] + params.shadowTint[0] * shadow + params.highlightTint[0] * highlight + params.lift[0] * shadow * shadow,
    col[1] + params.shadowTint[1] * shadow + params.highlightTint[1] * highlight + params.lift[1] * shadow * shadow,
    col[2] + params.shadowTint[2] * shadow + params.highlightTint[2] * highlight + params.lift[2] * shadow * shadow,
  ]
  if (opts.fxLevel >= 1) {
    const vignetteFactor = opts.vignetteFactor ?? 1
    col = col.map((v) => v * vignetteFactor) as [number, number, number]
  }
  const lum = luminance(col)
  const nightBand = finite01(opts.night) * (1 - smoothstep(0, 0.35, lum))
  col = [
    col[0] + GRADE.nightTint[0] * nightBand,
    col[1] + GRADE.nightTint[1] * nightBand,
    col[2] + GRADE.nightTint[2] * nightBand,
  ]
  const grain =
    opts.fxLevel >= 1
      ? (opts.grainValue ?? 0) * GRADE.grain * (0.35 + 0.65 * finite01(opts.night)) * (1 - lum * 0.7)
      : 0
  col = col.map((v) => clamp01(v + grain)) as [number, number, number]
  return col
}

/** リニア HDR 色から最終表示色まで（固定カメラのプローブ比較用） */
export function displayRgb(linear: Rgb, exposure: number, opts: GradeOptions): [number, number, number] {
  return applyGradeRgb(sampleOutputRgb(linear, exposure), opts)
}

/**
 * ハレーション（G2、2026-12-26）。夕方の街灯・ヘッドライト・水面反射の
 * 芯から暖色がにじむ現象を、グレードパス内の近傍タップで足す。
 * ブルーム（glare.ts bloomParams、高・最高のみ）とは役割を分ける:
 * ブルームは光源そのものの明るさのにじみ、ハレーションはその周囲へ
 * 暖色だけが薄く回る分。閾値は位相で変え、明るい光源の芯だけが対象。
 *
 * G1 グレードとの二重暖色を避けるため、グレードの warm が強い夕方ほど
 * ハレーション側の暖色混ぜ率を下げる（warmMix）。夕方の明部は G1 が
 * 既に暖色へ寄せているので、こちらはにじみの形だけを足す。
 * 段階は fxLevel>=2（高・最高。色収差・フレアと同じ段）。
 */
export const HALATION = {
  /** 昼の閾値（リニア HDR。太陽・強い鏡面反射だけ） */
  thresholdDay: 2.6,
  /** 夕方の閾値（点き始めた街灯・反射の芯が対象。看板帯0.82・窓1.0は未満） */
  thresholdEvening: 0.85,
  /** 夜の閾値（ブルーム夜1.35より少し低く、芯の周囲だけ薄く回す） */
  thresholdNight: 1.15,
  /** 夕方の強さ（表示参照色への加算上限の目安） */
  strengthEvening: 0.16,
  strengthNight: 0.09,
  strengthDay: 0.03,
  /** にじみの暖色（表示参照） */
  warmTint: [1, 0.62, 0.34] as Rgb,
  /** 暖色混ぜ率の基準。グレード warm が強いほど下げる */
  warmMixBase: 0.5,
  warmMixWarmDamp: 0.25,
  /** 近傍タップ半径（画面高さに対する割合） */
  radiusScreenH: 0.008,
} as const

export interface HalationParams {
  /** 対象になる光源の明るさの下限（リニア HDR の輝度） */
  threshold: number
  /** 加算の強さ 0〜。fxLevel<2 では 0 */
  strength: number
  /** 光源色へ暖色を混ぜる率 0〜1 */
  warmMix: number
  /** 夕方の効き 0〜1（内訳） */
  evening: number
}

export function halationParamsForPhase(input: GradePhaseInput & { fxLevel: number }): HalationParams {
  const night = finite01(input.night)
  const sunset = finite01(input.sunset)
  const cloud = finite01(input.cloud)
  const grade = gradeParamsForPhase(input)
  // 夕方 = sunset が立つ帯と、night が中間の薄明帯の広い方。
  // sunset だけだと太陽高度-4度（薄明・街灯点灯済み）で0.28しかなく、
  // 肝心の薄明でにじみが消えてしまうため。曇天では弱める
  const evening =
    clamp01(Math.max(sunset, 3.6 * night * (1 - night)) * (1 - 0.3 * night)) *
    (1 - 0.5 * cloud)
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  const threshold = mix(
    mix(HALATION.thresholdDay, HALATION.thresholdNight, night),
    HALATION.thresholdEvening,
    evening,
  )
  const strength =
    input.fxLevel >= 2
      ? mix(
          mix(HALATION.strengthDay, HALATION.strengthNight, night),
          HALATION.strengthEvening,
          evening,
        )
      : 0
  return {
    threshold,
    strength,
    warmMix: HALATION.warmMixBase - HALATION.warmMixWarmDamp * grade.warm,
    evening,
  }
}

/**
 * 近傍で平均したリニア HDR 色から、ハレーションの加算分（表示参照色）を
 * 作る CPU 参照実装。outputGradePass.ts の GLSL と同じ式。
 * 閾値未満の光源（看板帯・窓明かり・白壁）は 0 を返す。
 */
export function halationContribution(
  sourceLinear: Rgb,
  params: HalationParams,
): [number, number, number] {
  if (params.strength <= 0) return [0, 0, 0]
  const lum = luminance(sourceLinear)
  const excess = Math.max(lum - params.threshold, 0)
  if (excess <= 0) return [0, 0, 0]
  // 芯がどれだけ明るくても加算は strength で頭打ち（白飛びさせない）
  const amount = (excess / (1 + excess)) * params.strength
  const inv = 1 / Math.max(lum, 1e-6)
  const src: [number, number, number] = [
    sourceLinear[0] * inv,
    sourceLinear[1] * inv,
    sourceLinear[2] * inv,
  ]
  return [
    amount * (src[0] + (HALATION.warmTint[0] - src[0]) * params.warmMix),
    amount * (src[1] + (HALATION.warmTint[1] - src[1]) * params.warmMix),
    amount * (src[2] + (HALATION.warmTint[2] - src[2]) * params.warmMix),
  ]
}

/**
 * 露出の目標値。Game.ts の毎フレーム更新と同じ式をここに写し、
 * テストが Game.ts 側の係数と一致することを確かめる
 * （Game.ts は統合担当のみ編集のため、接続はしていない）。
 */
export function exposureTarget(input: {
  night: number
  day: number
  sunset: number
  rain: number
  tunnel: number
}): number {
  return (
    (1 + 0.1 * input.night + 0.07 * input.rain * input.day + 0.05 * input.sunset) *
    (1 + 0.38 * input.tunnel * input.day + 0.12 * input.tunnel * input.night)
  )
}
