/**
 * 水面の光学・波フィルタの純粋関数（three.js 非依存）。
 * Water.ts の GLSL（waterGlsl.ts）はここの式をそのまま写したもので、
 * tools/test-r2-water-optics.ts が数値で検証する。式を変えたら両方直すこと。
 *
 * 設計の要（2026-12-24 Muse 18、水面全面刷新）:
 * - 格子模様の主因は「法線の傾きが大きすぎる＋遠距離でも高周波が残る＋
 *   反射色が地平線のピンクと天頂の黒の二値に振れる」ことだった。
 *   対策はノイズ増量ではなく、(1) 傾きを実物の水面の RMS 勾配
 *   （風速2〜3m/sで 0.05〜0.12 程度）へ抑える、(2) 画面上の
 *   フットプリント（1ピクセルが覆う水面の大きさ m）で各スケールを
 *   解析的にフェードさせる、(3) フェードで失われた法線分散を粗さへ
 *   移す（specular anti-aliasing）、の3点。
 */

/** 水の屈折率 */
export const WATER_IOR = 1.333
/** 垂直入射の反射率 F0 = ((n-1)/(n+1))^2 ≒ 0.0204 */
export const WATER_F0 = ((WATER_IOR - 1) / (WATER_IOR + 1)) ** 2

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** Schlick フレネル（F0 は屈折率1.333から） */
export function fresnelWater(cosTheta: number): number {
  const c = clamp01(cosTheta)
  return WATER_F0 + (1 - WATER_F0) * Math.pow(1 - c, 5)
}

/**
 * 法線レイヤー（タイル1辺 scaleM m）が画面フットプリント footprintM
 * （m/px）でどれだけ残るか 0〜1。波の代表波長はタイルの約1/7とみなし、
 * フットプリントがその半分を超えると急速に寝かせる。
 * 距離ではなく画面上の大きさで決めるので、内部解像度0.5倍でも
 * 同じ見た目に収束し、斜め視点（奥行き方向に潰れる）でも効く。
 */
export function layerFootprintFade(scaleM: number, footprintM: number): number {
  if (!(scaleM > 0) || !Number.isFinite(footprintM)) return 0
  const r = (Math.max(0, footprintM) * 7) / scaleM
  return 1 / (1 + r * r * 2.2)
}

/** 距離フェード（フットプリントの補助。水平線際の残留高周波を消す） */
export function layerDistanceFade(scaleM: number, viewDistM: number): number {
  // 大きいスケールほど遠くまで残す。47m級は約2.5km、5m級は約350mで半分
  const half = 90 + scaleM * 52
  const r = Math.max(0, viewDistM) / half
  return 1 / (1 + r * r)
}

/** レイヤーの実効振幅係数（フットプリント×距離） */
export function layerFade(scaleM: number, footprintM: number, viewDistM: number): number {
  return layerFootprintFade(scaleM, footprintM) * (0.25 + 0.75 * layerDistanceFade(scaleM, viewDistM))
}

/**
 * 法線分散から粗さへの移し替え（specular AA）。
 * フィルタで寝かせた分だけ反射ローブを広げるので、遠景は
 * 「細かい格子」ではなく「なめらかに広がった映り込み」になる。
 */
export function roughnessFromVariance(baseRoughness: number, normalVariance: number): number {
  const v = Math.max(0, normalVariance)
  return Math.min(0.85, Math.sqrt(baseRoughness * baseRoughness + v * 0.55))
}

/** GGX 法線分布 D（alpha = roughness^2） */
export function ggxD(cosNH: number, roughness: number): number {
  const a = Math.max(0.02, roughness) ** 2
  const a2 = a * a
  const c = clamp01(cosNH)
  const d = c * c * (a2 - 1) + 1
  return a2 / (Math.PI * d * d)
}

/** Smith 幾何減衰 G（Schlick-GGX 近似、k = alpha/2） */
export function smithG(cosNV: number, cosNL: number, roughness: number): number {
  const k = (Math.max(0.02, roughness) ** 2) / 2
  const g1 = (c: number) => {
    const cc = clamp01(c)
    return cc / (cc * (1 - k) + k)
  }
  return g1(cosNV) * g1(cosNL)
}

/**
 * 太陽・月のグリッター（GGX ローブ）。戻り値は反射色へ足す係数。
 * 旧実装の pow(dot,720) のような鋭い芯は、粗さ（＝法線分散込み）で
 * 決まる幅に置き換えた。遠く・荒れた水では芯が広がって裾へ移る。
 */
export function glitterGgx(
  cosNH: number,
  cosNV: number,
  cosNL: number,
  cosVH: number,
  roughness: number,
): number {
  const d = ggxD(cosNH, roughness)
  const g = smithG(cosNV, cosNL, roughness)
  const f = fresnelWater(cosVH)
  const denom = Math.max(1e-4, 4 * clamp01(cosNV) * clamp01(cosNL))
  // D*G*F/(4 cosNV cosNL) はピークで大きな値になるので、
  // 水面の見た目用に 0.02 倍して上限で丸める（白飛び防止）
  return Math.min(2.2, (d * g * f * 0.02) / denom)
}

/** 風速から波の振幅係数（無風でも完全静止にはしない） */
export function windWaveAmp(windSpeedMps: number): number {
  const s = Number.isFinite(windSpeedMps) ? Math.max(0, windSpeedMps) : 2.5
  return Math.min(1.6, 0.45 + s * 0.11)
}

/** 白波の発生量 0〜1（強風の湾・海だけ。池や運河では calm で抑える） */
export function whitecapAmount(windSpeedMps: number, calm: number, rain: number): number {
  const s = Number.isFinite(windSpeedMps) ? Math.max(0, windSpeedMps) : 2.5
  const byWind = clamp01((s - 7) / 9)
  return byWind * (1 - clamp01(calm)) * (1 - 0.5 * clamp01(rain))
}

/**
 * 水深の推定（m）。実測の水深データは無いので、水域種別と
 * 岸からの近さの代理（calm）から保守的に置く推定値。
 * 色の吸収（Beer-Lambert 近似）にだけ使い、透明表現には使わない。
 */
export function estimatedDepthM(kindCode: number, calm: number): number {
  const base = [14, 6, 5, 3.2, 1.6][Math.min(4, Math.max(0, Math.round(kindCode)))] ?? 5
  return base * (1 - 0.35 * clamp01(calm))
}

/** Beer-Lambert 吸収係数（東京湾の濁った青緑。赤を強く吸う） */
export const WATER_ABSORPTION: readonly [number, number, number] = [0.42, 0.16, 0.1]

/** 深さ d での透過率 exp(-sigma*d)（チャンネル別） */
export function beerLambert(depthM: number): [number, number, number] {
  const d = Math.max(0, depthM)
  return [
    Math.exp(-WATER_ABSORPTION[0] * d),
    Math.exp(-WATER_ABSORPTION[1] * d),
    Math.exp(-WATER_ABSORPTION[2] * d),
  ]
}
