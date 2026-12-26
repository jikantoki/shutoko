/**
 * 面ごとの明度抽選と路面標示の摩耗（K7、2026-12-26。three.js 非依存）。
 *
 * 意図は、実写で目立つ「同じ壁・同じ遮音壁が続くのに、パネル1枚ごとに
 * 明るさが少しずつ違う」「白線・横断歩道が場所ごとに剥げて薄くなる」
 * という経年差を出すことです（参考: kotohibi_3d の街並み表現
 * https://twitter.com/kotohibi_3d/status/2136350596752085348 。
 * 絵・データは流用せず手続き生成）。
 *
 * 面ごとの明度抽選:
 *   - 対象は擁壁・壁高欄（wall）、鋼桁（girder）、遮音壁パネル
 *     （noisePanel）、中央分離帯外側・オーバーパスの金属パネル
 *     （panelWall）。いずれも RoadBuilder の既存共有マテリアルへ
 *     faceVariationMaterial.ts がシェーダーを注入するだけで、
 *     新規マテリアル・描画命令・テクスチャは増えません（面ごとの
 *     マテリアルは作らない）。
 *   - 「面」はノイズではなくパネル単位です。対象ジオメトリの UV u は
 *     道路沿い距離/4m（テクスチャ1周=4m）なので、パネル番号は
 *     floor(u × panelsPerRepeat) で決まり、境界は既存の継ぎ目・支柱
 *     間隔に一致します（遮音壁4m=支柱間隔、金属パネル2m=テクスチャ
 *     継ぎ目、壁2m=型枠・ブロック単位、桁8m=塗装・継手の区間）。
 *     床版裏のように u が幅方向になる水平面（wall のみ）は v
 *     （距離/4m）を使います。
 *   - パネル番号だけでは全エッジで同じ抽選列が繰り返されるため、
 *     64m 区画（section）と面の置かれた側（sideCell、正準化した
 *     法線方向の符号付き距離/8m）を種に混ぜます。区画境界を跨ぐ
 *     パネルと、道路が大きく曲がって sideCell が変わる箇所では
 *     パネル途中で明度が切り替わることがあります（振幅が小さい
 *     ため継ぎ目として目立つ量ではありません。既知の制限）。
 *   - 明度は三角分布（ハッシュ2個の平均）で平均1・大半は±数%、
 *     6% のパネルだけ張り替え・塗り替え相当の外れ値が乗ります。
 *     色味も暖色⇔寒色へわずかに振ります（平均は中立）。
 *   - 遠方ではピクセル footprint がパネル長に近づくほど平均へ
 *     戻します（遠景のモザイク・ちらつき防止）。
 *
 * 路面標示の摩耗:
 *   - 既存アスファルトシェーダー（asphalt/asphaltShader.ts）の中で、
 *     標示と判定された部分（路面テクスチャ内の白線・黄線は輝度判定、
 *     横断歩道・停止線・矢印等の標示専用マテリアルは全面）へ、
 *     7m セル単位の「経年」抽選×骨材詳細テクスチャのチップ模様で
 *     剥げ（peel）と汚れ（grime）を入れます。別ジオメトリは重ねず
 *     描画命令は増えません。轍（タイヤの通り道）では経年が進みます。
 *   - 剥げはアスファルト色へ寄せる混ぜ率に上限があり、汚れと
 *     合わせても標示輝度は元の MARKING_WEAR.legibilityFloor 倍を
 *     下回りません（視認性の下限）。夜間の再帰反射（emissive）は
 *     触らないため、夜の標示の浮き方は従来どおりです。
 *   - 自転車通行帯・カラー舗装・伸縮継手も標示専用マテリアルとして
 *     同じ摩耗を受けます（塗装の剥げ・金物の汚れとして扱います）。
 *     路面テクスチャ内の明るい歩道部分にも弱く掛かることがあります。
 *
 * 画質ゲートは G4 路面デカールと同じ状態を共有します（中画質以上
 * だけ有効、低画質は強さ0で従来表示と完全一致。接続は
 * asphalt/asphaltMaterial.ts の setRoadDecalQuality /
 * setAsphaltQuality から）。
 * 検証は tools/test-k7-face-variation.ts。
 */

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// ---------------------------------------------------------------- 面抽選

export type FaceKind = 'wall' | 'girder' | 'noisePanel' | 'panelWall'

export interface FaceParams {
  /** パネル長（m）。UV 1周=4m に対する panelsPerRepeat = 4 / panelLenM */
  panelLenM: number
  /** 明度の三角分布の振幅（±この値まで。外れ値分は別） */
  amp: number
  /** 張り替えパネル（6%）に乗る追加明度の最大値 */
  outlierAmp: number
  /** 暖色⇔寒色の色味振幅（R と B を逆向きに振る量） */
  tintAmp: number
  seed: number
  /** 水平面（法線が上下）でパネル座標に v を使うか（床版裏対策） */
  horizontalUseV: boolean
}

export const FACE_PARAMS: Record<FaceKind, FaceParams> = {
  // 擁壁・壁高欄: 型枠/ブロック2m単位。コンクリートの打ち継ぎ差
  wall: { panelLenM: 2, amp: 0.075, outlierAmp: 0.05, tintAmp: 0.03, seed: 7101, horizontalUseV: true },
  // 鋼桁: 塗装・継手の区間8m単位。塗り替え区間との差
  girder: { panelLenM: 8, amp: 0.06, outlierAmp: 0.045, tintAmp: 0.02, seed: 7207, horizontalUseV: false },
  // 遮音壁: 支柱間隔4m=パネル1枚。張り替えで一番差が出る
  noisePanel: { panelLenM: 4, amp: 0.09, outlierAmp: 0.06, tintAmp: 0.025, seed: 7309, horizontalUseV: false },
  // 金属パネル（分離帯外側・オーバーパス防音壁）: 継ぎ目2m単位
  panelWall: { panelLenM: 2, amp: 0.07, outlierAmp: 0.05, tintAmp: 0.02, seed: 7411, horizontalUseV: false },
}

/** 張り替え・塗り替え相当の外れ値パネルになる割合 */
export const FACE_OUTLIER_SHARE = 0.06
/** 抽選の区画（m）。同じパネル番号でも区画が違えば引き直す */
export const FACE_SECTION_M = 64
/** 面の側を分ける符号付き距離の量子化（m） */
export const FACE_SIDE_CELL_M = 8
/** 対象の既存共有マテリアル数（新規は作らない。予算の固定用） */
export const FACE_MATERIAL_BUDGET = { existingShared: 5, added: 0, addedDrawCalls: 0 } as const

/** 画質段階ごとの強さ。0=低（無効・従来表示）、1=中、2=高、3=最高 */
export type FaceQualityLevel = 0 | 1 | 2 | 3
export const FACE_QUALITY: Record<FaceQualityLevel, number> = {
  0: 0, 1: 0.85, 2: 1, 3: 1,
}

/**
 * 決定的ハッシュ 0〜1（整数入力）。GLSL 側（faceVariationMaterial.ts の
 * k7Hash）と同じ整数演算で、CPU 検証と GPU 実装で値が一致します。
 */
export function faceHash01(
  panel: number, sectionX: number, sectionZ: number, sideCell: number, seed: number,
): number {
  let h = Math.imul(panel | 0, 374761393)
    ^ Math.imul(sectionX | 0, 668265263)
    ^ Math.imul(sectionZ | 0, 2246822519)
    ^ Math.imul(sideCell | 0, 3266489917)
    ^ Math.imul(seed | 0, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** パネル番号（UV u=距離/4m。wall の水平面だけ v） */
export function facePanelIndex(kind: FaceKind, u: number, v: number, normalY: number): number {
  const p = FACE_PARAMS[kind]
  const coord = p.horizontalUseV && Math.abs(normalY) > 0.7 ? v : u
  return Math.floor(coord * (4 / p.panelLenM))
}

export function faceSection(worldX: number, worldZ: number): [number, number] {
  return [Math.floor(worldX / FACE_SECTION_M), Math.floor(worldZ / FACE_SECTION_M)]
}

/**
 * 面の側のセル。法線を半球へ正準化してから符号付き距離を量子化する
 * ため、道路の両側の壁（法線が逆向き）でも別の抽選になります。
 * 水平面（法線の水平成分がほぼ無い）は 0 です。
 */
export function faceSideCell(
  worldX: number, worldZ: number, normalX: number, normalZ: number,
): number {
  const len = Math.hypot(normalX, normalZ)
  if (len < 0.1) return 0
  let nx = normalX / len
  let nz = normalZ / len
  if (nx < 0 || (nx === 0 && nz < 0)) { nx = -nx; nz = -nz }
  return Math.floor((worldX * nx + worldZ * nz) / FACE_SIDE_CELL_M)
}

/** 遠方フェード（footprint がパネル長に近づくほど 0=平均へ戻す） */
export function faceFade(footprintM: number, panelLenM: number): number {
  return 1 - smoothstep(panelLenM * 0.1, panelLenM * 0.4, Math.max(0, footprintM))
}

export interface FaceVariation {
  /** 明度倍率（平均1） */
  brightness: number
  /** 暖色+ / 寒色- の色味（-tintAmp〜+tintAmp） */
  warm: number
  /** RGB 倍率（strength 適用前） */
  mul: [number, number, number]
  /** 外れ値パネルか */
  outlier: boolean
}

/** パネル1枚分の抽選（決定的。同じ入力は常に同じ明度） */
export function faceVariation(
  kind: FaceKind, panel: number, sectionX: number, sectionZ: number, sideCell: number,
): FaceVariation {
  const p = FACE_PARAMS[kind]
  const h1 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed)
  const h2 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed + 101)
  const h3 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed + 202)
  const h4 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed + 303)
  const h5 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed + 404)
  const h6 = faceHash01(panel, sectionX, sectionZ, sideCell, p.seed + 505)
  const outlier = h3 < FACE_OUTLIER_SHARE
  const brightness = 1
    + ((h1 + h2) / 2 - 0.5) * 2 * p.amp
    + (outlier ? (h4 < 0.5 ? -1 : 1) * p.outlierAmp * (0.5 + 0.5 * h5) : 0)
  const warm = (h6 - 0.5) * 2 * p.tintAmp
  return {
    brightness,
    warm,
    mul: [brightness * (1 + warm), brightness * (1 + warm * 0.35), brightness * (1 - warm)],
    outlier,
  }
}

/** 強さ（画質×遠方フェード）を掛けた RGB 倍率。強さ0では完全に従来色 */
export function faceMulAtStrength(
  v: FaceVariation, strength: number,
): [number, number, number] {
  const s = clamp01(strength)
  return [
    1 + (v.mul[0] - 1) * s,
    1 + (v.mul[1] - 1) * s,
    1 + (v.mul[2] - 1) * s,
  ]
}

// ---------------------------------------------------------------- 標示摩耗

export const MARKING_WEAR = {
  /** 経年抽選のセル（m）。部分的な塗り直し区間の粒度 */
  cellM: 7,
  seed: 7507,
  /** 剥げでアスファルト色へ寄せる混ぜ率の上限 */
  peelMaxMix: 0.52,
  /** 経年による汚れの最大暗化率 */
  grimeMax: 0.16,
  /** 轍で経年が進む量 */
  rutAgeBoost: 0.22,
  /**
   * 剥げ閾値 = thresholdBase - 経年×thresholdSlope（チップ模様がこれを
   * 超えた所から剥げる）。経年0.1以下では閾値が1を超えて剥げず、
   * 最古（経年1）では 0.44 まで下がる
   */
  thresholdBase: 1.08,
  thresholdSlope: 0.64,
  /** 剥げ先のアスファルト色（線形 RGB。シェーダーへ埋め込む正） */
  asphaltRgb: [0.035, 0.037, 0.042] as const,
  /** 標示輝度の下限（元の輝度に対する倍率。これを下回らない） */
  legibilityFloor: 0.4,
} as const

/**
 * G4 デカール画質（密度倍率）から標示摩耗の強さへ。
 * 低画質は enabled=false で 0（従来表示）、中は少し控えめ、高・最高は1。
 */
export function markingWearStrength(enabled: boolean, densityScale: number): number {
  if (!enabled) return 0
  return clamp01(0.55 + 0.45 * densityScale)
}

/** セル単位の経年 0〜1（決定的。GLSL 側は decHash と同じ整数ハッシュ） */
export function markingAge(cellX: number, cellZ: number): number {
  // decHash(cell, seed) と同じ式（asphaltCore.hash01）
  let h = Math.imul(cellX | 0, 374761393)
    ^ Math.imul(cellZ | 0, 668265263)
    ^ Math.imul(MARKING_WEAR.seed, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

export interface MarkingWearInput {
  /** 経年 0〜1（markingAge） */
  age: number
  /** チップ模様 0〜1（詳細テクスチャ由来。高い所から剥げる） */
  chipNoise: number
  /** 轍 0〜1 */
  rut?: number
  /** 標示判定 0〜1（asphaltShader の aspMarking） */
  marking?: number
  /** 画質強さ 0〜1（markingWearStrength） */
  strength?: number
  /** 剥げの距離フェード 0〜1（footprint 由来。既定1=近距離） */
  peelFade?: number
  /** 汚れの距離フェード 0〜1（既定1） */
  grimeFade?: number
}

export interface MarkingWearSample {
  effectiveAge: number
  /** 剥げ 0〜1（粗さにも使う） */
  peel: number
  /** アスファルト色への混ぜ率 0〜peelMaxMix */
  peelMix: number
  /** 汚れによる暗化率 0〜grimeMax */
  grime: number
}

/** 標示摩耗の CPU 鏡像（asphaltShader.ts の GLSL と同じ式・定数） */
export function markingWearSample(input: MarkingWearInput): MarkingWearSample {
  const marking = clamp01(input.marking ?? 1)
  const strength = clamp01(input.strength ?? 1)
  const effectiveAge = clamp01(input.age + clamp01(input.rut ?? 0) * MARKING_WEAR.rutAgeBoost)
  const threshold = MARKING_WEAR.thresholdBase - effectiveAge * MARKING_WEAR.thresholdSlope
  const peel = smoothstep(threshold, threshold + 0.1, clamp01(input.chipNoise))
    * marking * clamp01(input.peelFade ?? 1) * strength
  return {
    effectiveAge,
    peel,
    peelMix: clamp01(peel * MARKING_WEAR.peelMaxMix),
    grime: effectiveAge * MARKING_WEAR.grimeMax * marking
      * clamp01(input.grimeFade ?? 1) * strength,
  }
}

/**
 * 摩耗後の標示輝度が元の何倍になるか（視認性の下限確認用）。
 * markingLum は標示色の線形輝度、asphaltLum は剥げ先の輝度。
 */
export function markingWearLuminanceFactor(
  markingLum: number, sample: MarkingWearSample,
  asphaltLum: number = 0.2126 * MARKING_WEAR.asphaltRgb[0]
    + 0.7152 * MARKING_WEAR.asphaltRgb[1] + 0.0722 * MARKING_WEAR.asphaltRgb[2],
): number {
  if (markingLum <= 0) return 1
  const worn = markingLum * (1 - sample.grime) * (1 - sample.peelMix)
    + asphaltLum * sample.peelMix
  return worn / markingLum
}
