/**
 * 屋根材質の違い（G6、2026-12-26）。
 *
 * 従来は屋上面（法線 y >= 0.55）が用途によらず一律「防水シートの継ぎ目＋
 * 水たまり＋設備パッド」だった。実在の街では一軒家の瓦・化粧スレート、
 * 工場・倉庫の金属折板／立平、マンション・オフィスの陸屋根防水が
 * 上空・高架・坂道からの見え方を大きく分けるため、材質を4種に分ける。
 *   0 陸屋根防水（シート継ぎ目・砂利・水たまり・設備パッド）
 *   1 瓦（段の影・丸瓦のうねり・千鳥の縦目地）
 *   2 化粧スレート（薄い段・板ごとの色むら・縦の筋）
 *   3 金属（立平／折板の縦ハゼ・光の筋・横継ぎ）
 *
 * 分類入力はシェーダーに既にあるものだけを使う（新しい頂点属性は足さない）:
 * 建物分類 bcls（一軒家／アパート寄り／マンション寄り／その他）、用途 usage、
 * 高さ bh、規模 bscale（足元面積の段）、公共施設 pubKind、外壁 style、
 * 面の勾配 n.y、建物ごとの決定的ハッシュ。LOD1（箱）の上面は勾配が無いが、
 * 一軒家なら実物は勾配屋根のことが多いので、材質は用途・高さから推定して
 * 箱の上面にも同じ模様を出す（LOD2 の勾配面と材質がそろい、切替で跳ばない）。
 * 逆に勾配面なのに陸屋根防水と出た場合はスレート／金属／瓦へ寄せ直し、
 * 緩勾配（瓦・スレートが葺けない）では金属／防水へ寄せる。
 *
 * 航空写真の平均色（P5）との関係: 色がある建物は屋根色が既に写真色へ
 * 0.8 寄せてあるので、材質側は地色を上書きせず、模様の明暗（平均≒1の
 * スカラー）と粗さ・鏡面だけを掛ける。色相は写真のまま、模様は残る。
 * 色が無い建物だけ材質パレット（いぶし瓦・テラコッタ・ガルバリウム等）へ寄せる。
 *
 * 模様は実寸（瓦の働き長さ 0.32m、スレート 0.24m、立平ハゼ 0.40m／折板
 * 0.60m、防水シート幅 1.0m、砂利 0.07m）で描き、1ピクセルが模様周期の
 * 0.20 倍を超えたら薄め始め 0.55 倍で消す（モアレ防止。遠景では地色だけが
 * 残るので、航空写真色の面としての見え方は壊れない）。
 * 低画質（LITE）では分類も模様も計算せず、従来の単色屋根のまま。
 *
 * 濡れは SkyState.rain を applySkyToBuildings が roofWet ユニフォームへ
 * 渡す（暗く・粗さを下げて鏡面を強める）。積雪は天候側に既存フックが
 * 無いため roofSnow ユニフォーム（既定 0）と setBuildingRoofSnow だけ用意し、
 * 季節システム側が接続するまで見た目は変わらない。雪は陸屋根に厚く、
 * 勾配の急な瓦・金属では滑り落ちる分だけ薄くする。
 *
 * 分類表・模様定数はこのファイルが正で、GLSL は同じ表から生成する
 * （TS 側 classifyRoof / roofShade は検証用の鏡写し。検証は
 * tools/test-roof-material-g6.ts）。
 */

/** 屋根材質。0 陸屋根防水 / 1 瓦 / 2 化粧スレート / 3 金属 */
export type RoofKind = 0 | 1 | 2 | 3
export const ROOF_FLAT: RoofKind = 0
export const ROOF_TILE: RoofKind = 1
export const ROOF_SLATE: RoofKind = 2
export const ROOF_METAL: RoofKind = 3
export const ROOF_NAMES = ['陸屋根防水', '瓦', '化粧スレート', '金属'] as const

export interface RoofClassifyInput {
  /** 建物の高さ（m） */
  heightM: number
  /** 用途クラス（seed 下位4bit。1住宅 2共同住宅 3店舗 4業務 5宿泊 6文化厚生 7教育 8官公庁 9運輸倉庫 10工場 11その他 0不明） */
  usage: number
  /** 建物分類（0不明 1一軒家 2アパート寄り 3マンション寄り 4その他） */
  bcls: number
  /** 規模（0小〜3特大。足元面積と高さの段） */
  bscale: number
  /** 公共施設詳細分類（0=公共施設でない。用途6/7/8 の汎用フォールバック込み） */
  pubKind: number
  /** 外壁パターン（buildingMaterial の style） */
  style: number
  /** 面の法線 y（1=水平、0.8≒勾配37度）。屋根面として描かれるのは 0.55 以上 */
  slopeNy: number
  /** 建物ごとの決定的乱数 0〜1 */
  hash01: number
}

interface RoofRule {
  when: {
    styleIn?: number[]
    pub?: boolean
    bclsIn?: number[]
    usageIn?: number[]
    /** 高さの下限（含む） */
    bhMin?: number
    /** 高さの上限（含まない） */
    bhMax?: number
    bscaleMin?: number
    bscaleMax?: number
  }
  /** [陸屋根防水, 瓦, スレート, 金属] の割合（合計1） */
  weights: [number, number, number, number]
}

/**
 * 分類表（先に当たった行を採用）。割合は東京の実在の分布の目安:
 * 一軒家は瓦とスレートが拮抗し金属が増えつつある、アパートはスレート／金属、
 * マンション・オフィスは陸屋根、工場・倉庫は金属折板が大半。
 */
export const ROOF_RULES: RoofRule[] = [
  { when: { styleIn: [15] }, weights: [1, 0, 0, 0] }, // 立体駐車場のデッキ
  { when: { styleIn: [2, 10] }, weights: [1, 0, 0, 0] }, // ガラス張りタワー
  { when: { styleIn: [20] }, weights: [0.15, 0, 0, 0.85] }, // 体育館（金属の大屋根）
  { when: { pub: true, bhMin: 14 }, weights: [0.9, 0, 0, 0.1] }, // 公共施設・中高層
  { when: { pub: true }, weights: [0.4, 0, 0.15, 0.45] }, // 校舎・庁舎等の低層
  { when: { usageIn: [10] }, weights: [0.15, 0, 0, 0.85] }, // 工場
  { when: { usageIn: [9] }, weights: [0.2, 0, 0, 0.8] }, // 運輸倉庫
  { when: { styleIn: [16] }, weights: [0.45, 0, 0, 0.55] }, // 大型倉庫・商業施設
  { when: { styleIn: [6] }, weights: [0.25, 0, 0, 0.75] }, // 工場・倉庫の外壁
  { when: { bclsIn: [1], bhMax: 10.5 }, weights: [0, 0.42, 0.36, 0.22] }, // 一軒家（低層）
  { when: { bclsIn: [1] }, weights: [0, 0.2, 0.45, 0.35] }, // 一軒家（3階建て等）
  { when: { usageIn: [1] }, weights: [0.1, 0.38, 0.34, 0.18] }, // 住宅（分類不明）
  { when: { bclsIn: [2], bhMax: 13 }, weights: [0.15, 0.1, 0.42, 0.33] }, // アパート寄り・低層
  { when: { bclsIn: [2] }, weights: [0.7, 0, 0.18, 0.12] }, // アパート寄り・中層
  { when: { bclsIn: [3], bhMax: 16 }, weights: [0.4, 0, 0.35, 0.25] }, // マンション寄り・低層（勾配屋根あり）
  { when: { bclsIn: [3] }, weights: [0.92, 0, 0, 0.08] }, // マンション寄り・中高層
  { when: { usageIn: [2], bhMax: 14 }, weights: [0.3, 0.1, 0.35, 0.25] }, // 共同住宅（分類不明）・低層
  { when: { usageIn: [2] }, weights: [0.9, 0, 0, 0.1] }, // 共同住宅・中高層
  { when: { usageIn: [3], bhMax: 8, bscaleMax: 1 }, weights: [0.3, 0.18, 0.17, 0.35] }, // 小さい店舗（店舗併用住宅含む）
  { when: { usageIn: [3] }, weights: [0.65, 0, 0, 0.35] }, // 店舗
  { when: { usageIn: [4, 5], bhMax: 9 }, weights: [0.7, 0, 0, 0.3] }, // 業務・宿泊・低層
  { when: { usageIn: [4, 5] }, weights: [0.95, 0, 0, 0.05] }, // 業務・宿泊
  { when: { usageIn: [11], bhMax: 10 }, weights: [0.15, 0.15, 0.25, 0.45] }, // その他・低層（車庫・小屋等）
  { when: { usageIn: [11] }, weights: [0.8, 0, 0, 0.2] }, // その他
  { when: { bhMax: 8 }, weights: [0.2, 0.3, 0.28, 0.22] }, // 用途不明・低層
  { when: { bhMax: 16 }, weights: [0.45, 0.1, 0.22, 0.23] }, // 用途不明・中低層
  { when: { bhMax: 30 }, weights: [0.85, 0, 0, 0.15] }, // 用途不明・中高層
  { when: {}, weights: [0.96, 0, 0, 0.04] }, // 高層
]

/** 勾配の境目。ny < PITCHED は勾配屋根、PITCHED〜GENTLE は緩勾配 */
export const ROOF_PITCHED_NY = 0.96
export const ROOF_GENTLE_NY = 0.995

const fract = (x: number) => x - Math.floor(x)

/** 分類表から材質を引く（勾配による寄せ直し込み）。GLSL の classifyRoof と同じ式 */
export function classifyRoof(input: RoofClassifyInput): RoofKind {
  const { heightM: bh, usage, bcls, bscale, pubKind, style, slopeNy, hash01 } = input
  let kind: RoofKind = ROOF_FLAT
  for (const rule of ROOF_RULES) {
    const w = rule.when
    if (w.styleIn && !w.styleIn.includes(style)) continue
    if (w.pub !== undefined && (pubKind > 0) !== w.pub) continue
    if (w.bclsIn && !w.bclsIn.includes(bcls)) continue
    if (w.usageIn && !w.usageIn.includes(usage)) continue
    if (w.bhMin !== undefined && bh < w.bhMin) continue
    if (w.bhMax !== undefined && bh >= w.bhMax) continue
    if (w.bscaleMin !== undefined && bscale < w.bscaleMin) continue
    if (w.bscaleMax !== undefined && bscale > w.bscaleMax) continue
    let acc = 0
    kind = ROOF_METAL
    for (let k = 0; k < 4; k++) {
      acc += rule.weights[k]
      if (hash01 < acc) { kind = k as RoofKind; break }
    }
    break
  }
  // 勾配による寄せ直し（2つ目の決定的乱数は hash01 から作る。GLSL と同じ）
  const h2 = fract(hash01 * 7.13 + 0.37)
  if (slopeNy < ROOF_PITCHED_NY) {
    // 勾配面に防水シートは無い（ガラス張り・駐車場デッキの斜面は除く）
    if (kind === ROOF_FLAT && style !== 15 && style !== 2 && style !== 10) {
      kind = bh >= 25
        ? (h2 < 0.7 ? ROOF_METAL : ROOF_SLATE)
        : (h2 < 0.55 ? ROOF_SLATE : h2 < 0.85 ? ROOF_METAL : ROOF_TILE)
    }
  } else if (slopeNy < ROOF_GENTLE_NY) {
    // 緩勾配では瓦・スレートは葺けない（最低勾配の目安より緩い）
    if (kind === ROOF_TILE) kind = ROOF_METAL
    else if (kind === ROOF_SLATE) kind = h2 < 0.6 ? ROOF_METAL : ROOF_FLAT
  } else if (bh >= 24 && usage !== 9 && usage !== 10 && style !== 16) {
    // 高層の水平面は陸屋根（倉庫・大型施設の金属大屋根は残す）
    kind = ROOF_FLAT
  }
  return kind
}

/** 材質ごとの模様定数（m）。periodFine は細部、periodCoarse は段・継ぎ目の周期 */
export const ROOF_PARAMS = {
  [ROOF_FLAT]: { periodFine: 0.07, periodCoarse: 1.0, roughness: 0.9, specular: 0.06 },
  [ROOF_TILE]: { periodFine: 0.3, periodCoarse: 0.32, roughness: 0.82, specular: 0.1 },
  [ROOF_SLATE]: { periodFine: 0.24, periodCoarse: 0.455, roughness: 0.68, specular: 0.16 },
  // 金属の細部周期はハゼ間隔そのもの（立平 0.40 / 折板 0.60）なので seamW で差し替える
  [ROOF_METAL]: { periodFine: 0.4, periodCoarse: 3.6, roughness: 0.38, specular: 0.55 },
} as const

/** 瓦の働き長さ・幅、スレートの働き長さ・幅、防水シート幅・砂利粒（m） */
export const ROOF_TILE_ROW_M = 0.32
export const ROOF_TILE_W_M = 0.3
export const ROOF_SLATE_ROW_M = 0.24
export const ROOF_SLATE_W_M = 0.455
export const ROOF_SHEET_W_M = 1.0
export const ROOF_GRAVEL_M = 0.07
/** 金属ハゼ間隔（立平／折板） */
export const ROOF_SEAM_STANDING_M = 0.4
export const ROOF_SEAM_FOLDED_M = 0.6

/** 金属ハゼ間隔の選択。大きな足元・倉庫工場は折板（広い）、住宅は立平 */
export function roofSeamWidthM(usage: number, bscale: number): number {
  return bscale >= 2 || usage === 9 || usage === 10 ? ROOF_SEAM_FOLDED_M : ROOF_SEAM_STANDING_M
}

/**
 * 距離フェード（モアレ防止）。metersPerPixel が周期の 0.20 倍で薄め始め、
 * 0.55 倍（ナイキスト周期 0.5 倍の少し先）で模様を消す。
 */
export function roofPatternFade(periodM: number, metersPerPixel: number): number {
  const a = periodM * 0.2
  const b = periodM * 0.55
  const t = Math.min(1, Math.max(0, (metersPerPixel - a) / (b - a)))
  return 1 - t * t * (3 - 2 * t)
}

/** 材質パレット（航空写真色が無い建物だけ使う。variant 0〜1 で4色から選ぶ） */
export const ROOF_PALETTES: Record<RoofKind, [number, number, number][]> = {
  [ROOF_FLAT]: [
    [0.42, 0.42, 0.4], [0.36, 0.35, 0.33], [0.52, 0.5, 0.46], [0.4, 0.42, 0.44],
  ],
  [ROOF_TILE]: [
    [0.16, 0.18, 0.23], [0.13, 0.13, 0.15], [0.44, 0.23, 0.17], [0.3, 0.24, 0.2],
  ],
  [ROOF_SLATE]: [
    [0.17, 0.18, 0.2], [0.22, 0.25, 0.3], [0.28, 0.24, 0.21], [0.15, 0.16, 0.17],
  ],
  [ROOF_METAL]: [
    [0.55, 0.57, 0.58], [0.3, 0.32, 0.35], [0.32, 0.42, 0.48], [0.36, 0.44, 0.4],
  ],
}

export function roofPalette(kind: RoofKind, variant01: number): [number, number, number] {
  const list = ROOF_PALETTES[kind]
  return list[Math.min(list.length - 1, Math.max(0, Math.floor(variant01 * list.length)))]
}

/**
 * 屋根の地色。航空写真色がある建物は写真色（roofCol に混色済み）をそのまま使い、
 * 模様の明暗スカラーだけを掛けるので色相は写真のまま残る。
 * 色が無い建物だけ材質パレットへ寄せる。
 */
export function roofBaseColor(
  roofCol: [number, number, number],
  kind: RoofKind,
  variant01: number,
  hasAerial: boolean,
): [number, number, number] {
  if (hasAerial) return [...roofCol]
  const p = roofPalette(kind, variant01)
  return [0, 1, 2].map((i) => roofCol[i] + (p[i] - roofCol[i]) * 0.78) as [number, number, number]
}

/** 積雪の付き方。陸屋根に厚く、急勾配・金属では滑って薄い */
export function roofSnowAmount(kind: RoofKind, slopeNy: number, snow01: number): number {
  const t = Math.min(1, Math.max(0, (slopeNy - 0.55) / (0.95 - 0.55)))
  const slopeGate = t * t * (3 - 2 * t)
  const hold = kind === ROOF_FLAT ? 1 : kind === ROOF_TILE ? 0.55 : kind === ROOF_SLATE ? 0.7 : 0.45
  return Math.min(1, Math.max(0, snow01)) * slopeGate * hold
}

// ---- 模様の明暗（GLSL roofPattern の鏡写し。ハッシュだけ TS 用の決定的乱数） ----
function cellHash(x: number, y: number, seed: number): number {
  let h = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453
  h = h - Math.floor(h)
  return h
}
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
function vnoise2(x: number, y: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y)
  const fx = x - ix, fy = y - iy
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy)
  const a = cellHash(ix, iy, seed), b = cellHash(ix + 1, iy, seed)
  const c = cellHash(ix, iy + 1, seed), d = cellHash(ix + 1, iy + 1, seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

export interface RoofShade {
  /** 地色に掛ける明暗スカラー（平均≒1。航空写真色の平均を壊さない） */
  shade: number
  /** 高さ場の勾配（疑似法線用。u=軒方向、v=勾配を下る方向） */
  gradU: number
  gradV: number
  roughness: number
  specular: number
}

/**
 * 模様の明暗。rp は軒方向 u・勾配を下る方向 v の m 座標（位相ずらし込み）、
 * fadeFine / fadeCoarse は roofPatternFade の結果。
 */
export function roofShade(
  kind: RoofKind,
  u: number,
  v: number,
  fadeFine: number,
  fadeCoarse: number,
  seamW: number,
  seed: number,
): RoofShade {
  const params = ROOF_PARAMS[kind]
  let shade = 1
  let gradU = 0
  let gradV = 0
  if (kind === ROOF_TILE) {
    const row = Math.floor(v / ROOF_TILE_ROW_M)
    const fv = fract(v / ROOF_TILE_ROW_M)
    const fu = fract(u / ROOF_TILE_W_M + 0.5 * ((row % 2 + 2) % 2))
    const col = Math.floor(u / ROOF_TILE_W_M + 0.5 * ((row % 2 + 2) % 2))
    shade = 0.84 + 0.26 * Math.sin(fu * Math.PI)
    shade *= 0.7 + 0.3 * smoothstep(0, 0.25, fv)
    shade *= 1 - 0.25 * (1 - smoothstep(0, 0.06, Math.min(fu, 1 - fu)))
    shade *= 0.93 + 0.14 * cellHash(col, row, seed)
    gradU = Math.cos(fu * Math.PI) * 0.22
    gradV = fv < 0.25 ? -0.3 * (1 - fv / 0.25) : 0
    shade = 1 + (shade - 1) * fadeFine
    gradU *= fadeFine; gradV *= fadeFine
  } else if (kind === ROOF_SLATE) {
    const row = Math.floor(v / ROOF_SLATE_ROW_M)
    const fv = fract(v / ROOF_SLATE_ROW_M)
    const off = 0.5 * ((row % 2 + 2) % 2)
    const fu = fract(u / ROOF_SLATE_W_M + off)
    const col = Math.floor(u / ROOF_SLATE_W_M + off)
    shade = 0.92 + 0.1 * Math.sin(fu * Math.PI)
    shade *= 0.78 + 0.22 * smoothstep(0, 0.18, fv)
    shade *= 1 - 0.3 * (1 - smoothstep(0, 0.03, Math.min(fu, 1 - fu)))
    shade *= 0.95 + 0.1 * cellHash(col, row, seed)
    shade *= 1 + (0.97 + 0.06 * vnoise2(u * 6, v * 0.8, seed) - 1) * fadeCoarse
    gradU = Math.cos(fu * Math.PI) * 0.06
    gradV = fv < 0.18 ? -0.18 * (1 - fv / 0.18) : 0
    shade = 1 + (shade - 1) * fadeFine
    gradU *= fadeFine; gradV *= fadeFine
  } else if (kind === ROOF_METAL) {
    const fu = fract(u / seamW)
    const d = (fu < 0.5 ? fu : fu - 1) * seamW
    const seamHi = Math.exp(-(((d - 0.014) / 0.016) ** 2))
    const seamSh = Math.exp(-(((d + 0.022) / 0.022) ** 2))
    shade = 0.94 + 0.1 * Math.sin(fu * Math.PI) + 0.3 * seamHi - 0.24 * seamSh
    shade = 1 + (shade - 1) * fadeFine
    // 雨筋・横継ぎは周期が大きいので粗いフェードで残す
    shade *= 1 + (0.96 + 0.08 * vnoise2(u * 2.5, v * 0.12, seed) - 1) * fadeCoarse
    const cv = fract(v / ROOF_PARAMS[ROOF_METAL].periodCoarse)
    const cross = 1 - smoothstep(0, 0.02, Math.min(cv, 1 - cv) * ROOF_PARAMS[ROOF_METAL].periodCoarse)
    shade *= 1 - 0.18 * cross * fadeCoarse
    gradU = (-d / 0.02) * Math.exp(-((d / 0.02) ** 2)) * 0.35 * fadeFine
  } else {
    const cellU = Math.floor(u / ROOF_SHEET_W_M)
    const cellV = Math.floor(v / 7.5)
    const du = Math.min(fract(u / ROOF_SHEET_W_M), 1 - fract(u / ROOF_SHEET_W_M)) * ROOF_SHEET_W_M
    const dv = Math.min(fract(v / 7.5), 1 - fract(v / 7.5)) * 7.5
    const seam = 1 - smoothstep(0.004, 0.03, Math.min(du, dv))
    let coarse = (0.95 + 0.1 * cellHash(cellU, cellV, seed)) * (1 - 0.28 * seam)
    coarse *= 0.94 + 0.12 * vnoise2(u * 0.3, v * 0.3, seed)
    shade = 1 + (coarse - 1) * fadeCoarse
    const gravel = 0.9 + 0.2 * cellHash(Math.floor(u / ROOF_GRAVEL_M), Math.floor(v / ROOF_GRAVEL_M), seed)
    shade *= 1 + (gravel - 1) * fadeFine
  }
  return { shade, gradU, gradV, roughness: params.roughness, specular: params.specular }
}

// ---- GLSL 生成（分類表・定数は上の TS と共有） ----
const f = (n: number) => (Number.isInteger(n) ? `${n}.0` : `${n}`)

function ruleConditionGlsl(rule: RoofRule): string {
  const w = rule.when
  const parts: string[] = []
  if (w.styleIn) parts.push(`(${w.styleIn.map((s) => `style == ${s}`).join(' || ')})`)
  if (w.pub !== undefined) parts.push(w.pub ? 'pubKind > 0' : 'pubKind == 0')
  if (w.bclsIn) parts.push(`(${w.bclsIn.map((s) => `bcls == ${s}`).join(' || ')})`)
  if (w.usageIn) parts.push(`(${w.usageIn.map((s) => `usage == ${s}`).join(' || ')})`)
  if (w.bhMin !== undefined) parts.push(`bh >= ${f(w.bhMin)}`)
  if (w.bhMax !== undefined) parts.push(`bh < ${f(w.bhMax)}`)
  if (w.bscaleMin !== undefined) parts.push(`bscale >= ${w.bscaleMin}`)
  if (w.bscaleMax !== undefined) parts.push(`bscale <= ${w.bscaleMax}`)
  return parts.length ? parts.join(' && ') : 'true'
}

function classifyGlsl(): string {
  const lines: string[] = []
  ROOF_RULES.forEach((rule, i) => {
    const cond = ruleConditionGlsl(rule)
    let acc = 0
    const picks: string[] = []
    for (let k = 0; k < 4; k++) {
      if (rule.weights[k] <= 0) continue
      acc += rule.weights[k]
      picks.push(acc >= 0.999 ? `kind = ${k};` : `if (rRoof < ${f(Math.round(acc * 1000) / 1000)}) kind = ${k}; else`)
    }
    // 末尾の else を落として1文にする
    const body = picks.join(' ').replace(/ else$/, '')
    lines.push(`    ${i === 0 ? 'if' : 'else if'} (${cond}) { ${body} }`)
  })
  return lines.join('\n')
}

function paletteGlsl(): string {
  const lines: string[] = []
  ;([ROOF_FLAT, ROOF_TILE, ROOF_SLATE, ROOF_METAL] as RoofKind[]).forEach((kind) => {
    const cols = ROOF_PALETTES[kind]
      .map((c) => `vec3(${c.map(f).join(', ')})`)
    lines.push(
      `    if (kind == ${kind}) return vi < 1 ? ${cols[0]} : (vi < 2 ? ${cols[1]} : (vi < 3 ? ${cols[2]} : ${cols[3]}));`,
    )
  })
  return lines.join('\n')
}

/**
 * 屋根材質の GLSL。buildingMaterial の hash / hash21 / vnoise / gridLine が
 * 定義済みの場所に差し込む。LITE では呼び出し側ごと外す（分類も模様も無し）。
 * roofWet / roofSnow はここで宣言し、applySkyToBuildings / setBuildingRoofSnow が書く。
 */
export const ROOF_GLSL = /* glsl */ `
  uniform float roofWet;
  uniform float roofSnow;
  #ifndef LITE

  // 屋根材質の分類（roofMaterial.ts の ROOF_RULES から生成。0防水 1瓦 2スレート 3金属）
  int classifyRoof(float bh, int usage, int bcls, int bscale, int pubKind, int style,
      float slopeNy, float rRoof) {
    int kind = 0;
${classifyGlsl()}
    float h2 = fract(rRoof * 7.13 + 0.37);
    if (slopeNy < ${f(ROOF_PITCHED_NY)}) {
      if (kind == 0 && style != 15 && style != 2 && style != 10) {
        kind = bh >= 25.0 ? (h2 < 0.7 ? 3 : 2)
          : (h2 < 0.55 ? 2 : (h2 < 0.85 ? 3 : 1));
      }
    } else if (slopeNy < ${f(ROOF_GENTLE_NY)}) {
      if (kind == 1) kind = 3;
      else if (kind == 2) kind = h2 < 0.6 ? 3 : 0;
    } else if (bh >= 24.0 && usage != 9 && usage != 10 && style != 16) {
      kind = 0;
    }
    return kind;
  }

  vec3 roofPalette(int kind, float variant) {
    int vi = int(clamp(variant, 0.0, 0.999) * 4.0);
${paletteGlsl()}
    return vec3(0.4);
  }

  // 距離フェード（周期の0.20倍で薄め始め0.55倍で消す。モアレ防止）
  float roofFade(float period, float metersPerPixel) {
    return 1.0 - smoothstep(period * 0.2, period * 0.55, metersPerPixel);
  }

  // 模様の周期（細部・粗部）。金属の細部はハゼ間隔そのもの
  void roofPeriods(int kind, float seamW, out float periodFine, out float periodCoarse) {
    if (kind == 1) { periodFine = ${f(ROOF_PARAMS[ROOF_TILE].periodFine)}; periodCoarse = ${f(ROOF_PARAMS[ROOF_TILE].periodCoarse)}; }
    else if (kind == 2) { periodFine = ${f(ROOF_PARAMS[ROOF_SLATE].periodFine)}; periodCoarse = ${f(ROOF_PARAMS[ROOF_SLATE].periodCoarse)}; }
    else if (kind == 3) { periodFine = seamW; periodCoarse = ${f(ROOF_PARAMS[ROOF_METAL].periodCoarse)}; }
    else { periodFine = ${f(ROOF_PARAMS[ROOF_FLAT].periodFine)}; periodCoarse = ${f(ROOF_PARAMS[ROOF_FLAT].periodCoarse)}; }
  }

  // 模様の明暗（平均≒1のスカラー）と高さ勾配・粗さ・鏡面の強さ。
  // rp は軒方向 u・勾配を下る方向 v の m 座標（建物ごとの位相ずらし込み）
  void roofPattern(int kind, vec2 rp, float fadeFine, float fadeCoarse, float seamW,
      float seed, out float shade, out vec2 grad, out float rough, out float specAmt) {
    shade = 1.0;
    grad = vec2(0.0);
    if (kind == 1) {
      // 瓦: 丸瓦のうねり＋段の影＋千鳥の縦目地＋1枚ごとの色むら
      float row = floor(rp.y / ${f(ROOF_TILE_ROW_M)});
      float fv = fract(rp.y / ${f(ROOF_TILE_ROW_M)});
      float off = 0.5 * mod(row, 2.0);
      float fu = fract(rp.x / ${f(ROOF_TILE_W_M)} + off);
      float colI = floor(rp.x / ${f(ROOF_TILE_W_M)} + off);
      shade = 0.84 + 0.26 * sin(fu * 3.14159);
      shade *= 0.7 + 0.3 * smoothstep(0.0, 0.25, fv);
      shade *= 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.06, min(fu, 1.0 - fu)));
      shade *= 0.93 + 0.14 * hash(vec3(colI, row, seed));
      grad = vec2(cos(fu * 3.14159) * 0.22, fv < 0.25 ? -0.3 * (1.0 - fv / 0.25) : 0.0);
      shade = mix(1.0, shade, fadeFine);
      grad *= fadeFine;
      rough = ${f(ROOF_PARAMS[ROOF_TILE].roughness)}; specAmt = ${f(ROOF_PARAMS[ROOF_TILE].specular)};
    } else if (kind == 2) {
      // 化粧スレート: 薄い段＋板ごとの色むら＋縦の筋
      float row = floor(rp.y / ${f(ROOF_SLATE_ROW_M)});
      float fv = fract(rp.y / ${f(ROOF_SLATE_ROW_M)});
      float off = 0.5 * mod(row, 2.0);
      float fu = fract(rp.x / ${f(ROOF_SLATE_W_M)} + off);
      float colI = floor(rp.x / ${f(ROOF_SLATE_W_M)} + off);
      shade = 0.92 + 0.1 * sin(fu * 3.14159);
      shade *= 0.78 + 0.22 * smoothstep(0.0, 0.18, fv);
      shade *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.03, min(fu, 1.0 - fu)));
      shade *= 0.95 + 0.1 * hash(vec3(colI, row, seed));
      shade *= 1.0 + (0.97 + 0.06 * vnoise(vec2(rp.x * 6.0, rp.y * 0.8), seed) - 1.0) * fadeCoarse;
      grad = vec2(cos(fu * 3.14159) * 0.06, fv < 0.18 ? -0.18 * (1.0 - fv / 0.18) : 0.0);
      shade = mix(1.0, shade, fadeFine);
      grad *= fadeFine;
      rough = ${f(ROOF_PARAMS[ROOF_SLATE].roughness)}; specAmt = ${f(ROOF_PARAMS[ROOF_SLATE].specular)};
    } else if (kind == 3) {
      // 金属: 立平／折板の縦ハゼ（光る稜＋脇の影）＋雨筋＋横継ぎ
      float fu = fract(rp.x / seamW);
      float d = (fu < 0.5 ? fu : fu - 1.0) * seamW;
      float seamHi = exp(-pow((d - 0.014) / 0.016, 2.0));
      float seamSh = exp(-pow((d + 0.022) / 0.022, 2.0));
      shade = 0.94 + 0.1 * sin(fu * 3.14159) + 0.3 * seamHi - 0.24 * seamSh;
      shade = mix(1.0, shade, fadeFine);
      shade *= 1.0 + (0.96 + 0.08 * vnoise(vec2(rp.x * 2.5, rp.y * 0.12), seed) - 1.0) * fadeCoarse;
      float cv = fract(rp.y / ${f(ROOF_PARAMS[ROOF_METAL].periodCoarse)});
      float cross = 1.0 - smoothstep(0.0, 0.02, min(cv, 1.0 - cv) * ${f(ROOF_PARAMS[ROOF_METAL].periodCoarse)});
      shade *= 1.0 - 0.18 * cross * fadeCoarse;
      grad = vec2((-d / 0.02) * exp(-pow(d / 0.02, 2.0)) * 0.35 * fadeFine, 0.0);
      rough = ${f(ROOF_PARAMS[ROOF_METAL].roughness)}; specAmt = ${f(ROOF_PARAMS[ROOF_METAL].specular)};
    } else {
      // 陸屋根防水: シート継ぎ目（1m幅）＋シートごとの色むら＋砂利の粒
      vec2 cell = vec2(floor(rp.x / ${f(ROOF_SHEET_W_M)}), floor(rp.y / 7.5));
      float du = min(fract(rp.x / ${f(ROOF_SHEET_W_M)}), 1.0 - fract(rp.x / ${f(ROOF_SHEET_W_M)})) * ${f(ROOF_SHEET_W_M)};
      float dv = min(fract(rp.y / 7.5), 1.0 - fract(rp.y / 7.5)) * 7.5;
      float seam = 1.0 - smoothstep(0.004, 0.03, min(du, dv));
      float coarse = (0.95 + 0.1 * hash(vec3(cell, seed))) * (1.0 - 0.28 * seam);
      coarse *= 0.94 + 0.12 * vnoise(rp * 0.3, seed);
      shade = mix(1.0, coarse, fadeCoarse);
      float gravel = 0.9 + 0.2 * hash21(floor(rp / ${f(ROOF_GRAVEL_M)}) + seed);
      shade *= mix(1.0, gravel, fadeFine);
      rough = ${f(ROOF_PARAMS[ROOF_FLAT].roughness)}; specAmt = ${f(ROOF_PARAMS[ROOF_FLAT].specular)};
    }
  }
  #endif
`
