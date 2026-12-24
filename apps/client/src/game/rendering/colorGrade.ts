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
 * グレード定数（2026-12-25、Muse45 で1回だけ再調整）。
 * 変更前は saturation 1.09 / contrastMix 0.16 で、最終段の
 * クランプがなかった。固定シーンのプローブ実測（合成）で
 * - 夕方の灯具芯が 1.010 まで振り切り、純黒の赤成分が -0.010 と
 *   表示範囲 [0,1] の外へ出て後段 SMAA / Sharpen へ渡っていた
 * - 空と霧の境界の色差がグレードで増幅されていた
 *   （夕方 最大0.084 → 0.090、夜 0.039 → 0.045）
 * ため、彩度とコントラストを少し戻し、最後に [0,1] へ丸める。
 * 黒い自車の中間調はわずかに持ち上がり、白い看板はわずかに下がる。
 */
export const GRADE = {
  /** 彩度の倍率（表示参照空間） */
  saturation: 1.05,
  /** smoothstep 型コントラストの混ぜ率 */
  contrastMix: 0.12,
  /** 暗部の色寄せ（青緑） */
  shadowTint: [-0.006, 0.004, 0.01] as Rgb,
  /** 明部の色寄せ（暖色。夕方は sunset 係数で強まる） */
  highlightTint: [0.012, 0.004, -0.006] as Rgb,
  /** 夜の暗部の青寄せ */
  nightTint: [-0.004, 0, 0.01] as Rgb,
  /** 粒子感の振幅 */
  grain: 0.016,
} as const

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const luminance = (c: Rgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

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

export interface GradeOptions {
  /** 0 = 昼、1 = 夜 */
  night: number
  /** 夕焼けの強さ 0〜1 */
  sunset: number
  /** ポストプロセス段階（2以上で色調が効く） */
  fxLevel: number
  /** 周辺減光の係数（画面中心では 1 - r2 * vignette の r2 = 0） */
  vignetteFactor?: number
  /** 粒子感の値 -0.5〜0.5（既定0。実画面ではハッシュで決まる） */
  grainValue?: number
}

/**
 * グレード本体（色収差・速度ブラー・フレアのタップを除く点演算）。
 * 入力は sampleOutputRgb 済みの表示参照色。出力は [0,1] に丸める。
 */
export function applyGradeRgb(input: Rgb, opts: GradeOptions): [number, number, number] {
  let col: [number, number, number] = [input[0], input[1], input[2]]
  if (opts.fxLevel >= 2) {
    const lum0 = luminance(col)
    col = col.map((v) => lum0 + (v - lum0) * GRADE.saturation) as [number, number, number]
    col = col.map((v) => v + (v * v * (3 - 2 * v) - v) * GRADE.contrastMix) as [
      number,
      number,
      number,
    ]
    const shadow = 1 - smoothstep(0, 0.45, lum0)
    const highlight = smoothstep(0.55, 1, lum0) * (0.4 + opts.sunset)
    col = [
      col[0] + GRADE.shadowTint[0] * shadow + GRADE.highlightTint[0] * highlight,
      col[1] + GRADE.shadowTint[1] * shadow + GRADE.highlightTint[1] * highlight,
      col[2] + GRADE.shadowTint[2] * shadow + GRADE.highlightTint[2] * highlight,
    ]
  }
  const vignetteFactor = opts.vignetteFactor ?? 1
  col = col.map((v) => v * vignetteFactor) as [number, number, number]
  const lum = luminance(col)
  const nightBand = opts.night * (1 - smoothstep(0, 0.35, lum))
  col = [
    col[0] + GRADE.nightTint[0] * nightBand,
    col[1] + GRADE.nightTint[1] * nightBand,
    col[2] + GRADE.nightTint[2] * nightBand,
  ]
  const grain = (opts.grainValue ?? 0) * GRADE.grain * (0.35 + 0.65 * opts.night) * (1 - lum * 0.7)
  col = col.map((v) => clamp01(v + grain)) as [number, number, number]
  return col
}

/** リニア HDR 色から最終表示色まで（固定カメラのプローブ比較用） */
export function displayRgb(linear: Rgb, exposure: number, opts: GradeOptions): [number, number, number] {
  return applyGradeRgb(sampleOutputRgb(linear, exposure), opts)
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
