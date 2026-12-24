/**
 * Muse45 色調検証の固定シーン定義（合成）。
 *
 * 実画面の代わりではなく、同じカメラ・同じ条件で変更前後を比べるための
 * プローブ色の集合。空・霧色は DayNight.ts の代表値（リニア）、
 * 露出は Game.ts の目標式、物体色は「黒い自車の陰影」「看板の白」
 * 「店看板の発光上限」など既存の調整値から取った代表値。
 * 実画面・実機の確認とは分けて扱うこと（docs/r4-muse45.md）。
 */
import { sampleOutputRgb, type Rgb } from '../apps/client/src/game/rendering/colorGrade.ts'

export interface ProbeScene {
  id: string
  label: string
  exposure: number
  night: number
  sunset: number
  skyHorizon: Rgb
  skyZenith: Rgb
  /** 遠景建物が霧に溶けた色（DayNight の fog 色） */
  fog: Rgb
}

export const PROBE_SCENES: ProbeScene[] = [
  {
    id: 'day',
    label: '昼・晴れ',
    exposure: 1.0,
    night: 0,
    sunset: 0,
    skyHorizon: [0.42, 0.54, 0.72],
    skyZenith: [0.05, 0.16, 0.52],
    fog: [0.399, 0.513, 0.684],
  },
  {
    id: 'sunset',
    label: '夕方',
    exposure: 1.05,
    night: 0.2,
    sunset: 1,
    skyHorizon: [0.95, 0.42, 0.16],
    skyZenith: [0.16, 0.18, 0.4],
    fog: [0.63, 0.302, 0.185],
  },
  {
    id: 'night',
    label: '夜',
    exposure: 1.1,
    night: 1,
    sunset: 0,
    skyHorizon: [0.05, 0.04, 0.075],
    skyZenith: [0.004, 0.006, 0.018],
    fog: [0.061, 0.042, 0.061],
  },
  {
    id: 'rain',
    label: '昼・雨',
    exposure: 1.07,
    night: 0,
    sunset: 0,
    skyHorizon: [0.3, 0.33, 0.37],
    skyZenith: [0.11, 0.13, 0.17],
    fog: [0.285, 0.314, 0.352],
  },
]

/** 物体の代表色（リニア HDR。時刻によらず同じ入力で比べる） */
export const PROBE_COLORS: Record<string, { label: string; linear: Rgb }> = {
  blackCarShade: { label: '黒い自車・陰', linear: [0.004, 0.004, 0.005] },
  blackCarMid: { label: '黒い自車・中間調', linear: [0.015, 0.016, 0.02] },
  blackCarSpec: { label: '黒い自車・映り込み', linear: [0.08, 0.09, 0.11] },
  whiteSign: { label: '看板の白文字', linear: [1.1, 1.08, 1.02] },
  greenSign: { label: '案内標識の緑地', linear: [0.03, 0.42, 0.16] },
  shopSign: { label: '店看板の発光上限付近', linear: [0.85, 0.62, 0.34] },
  asphalt: { label: 'アスファルト', linear: [0.16, 0.16, 0.17] },
  lampCore: { label: '灯具の芯', linear: [3.4, 2.0, 0.05] },
  pureBlack: { label: '純黒', linear: [0, 0, 0] },
}

/**
 * 変更前（2026-12-25 以前）のグレード。彩度1.09・コントラスト0.16・
 * 最終クランプなし。前後比較のためだけに残す（本番コードではない）。
 */
export function legacyDisplayRgb(
  linear: Rgb,
  exposure: number,
  night: number,
  sunset: number,
): [number, number, number] {
  let col = sampleOutputRgb(linear, exposure)
  const lum0 = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2]
  col = col.map((v) => lum0 + (v - lum0) * 1.09) as [number, number, number]
  col = col.map((v) => v + (v * v * (3 - 2 * v) - v) * 0.16) as [number, number, number]
  const smooth = (a: number, b: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  const shadow = 1 - smooth(0, 0.45, lum0)
  const highlight = smooth(0.55, 1, lum0) * (0.4 + sunset)
  col = [
    col[0] - 0.006 * shadow + 0.012 * highlight,
    col[1] + 0.004 * shadow + 0.004 * highlight,
    col[2] + 0.01 * shadow - 0.006 * highlight,
  ]
  const lum = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2]
  const nightBand = night * (1 - smooth(0, 0.35, lum))
  return [col[0] - 0.004 * nightBand, col[1], col[2] + 0.01 * nightBand]
}
