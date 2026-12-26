/**
 * 積雲（入道雲）の形（K5、2026-12-26）。
 *
 * 従来の雲は空を平面へ投影した2次元ノイズの濃淡だけで、底も頂も同じ
 * ぼんやりした縁だった。実際の積雲は、凝結高度でそろう平らな底と、
 * 上昇流で盛り上がる丸い頂を持つ。ここでは雲層を底（h=0）から頂（h=1）
 * までの鉛直方向に分け、密度の鉛直分布 cumulusProfile(h) を正として、
 * Environment.ts の空シェーダーが3高度（底・中・頂）をサンプルして
 * 重み付けする:
 * - 底: 低い閾値を鋭い縁（狭い smoothstep）で切り、底面らしく平らにそろえ、
 *   色も少し暗い灰青色（雲底の陰）にする
 * - 中: 従来の4オクターブ密度そのもの（分布の山）
 * - 頂: 高い閾値を広い縁で切り、強い柱だけが盛り上がって丸く光る
 * 高い高度ほど投影UVを天頂側へ寄せる（視差）ので、頂は底より
 * 天頂寄りにずれて立体感が出る。追加のパス・テクスチャはなく、
 * 中画質以上（LITEでない空）だけのシェーダー計算。低画質は従来どおり。
 *
 * 効きの強さ cumulusFactor は夏の昼に最大になる。冬・夜・曇天・雨では
 * 弱まり、0のときは従来の雲と完全に同じになる（連続関数なので跳びはない）。
 *
 * 参考: kotohibi_3d さんの昼の街並み表現
 * https://twitter.com/kotohibi_3d/status/2136350596752085348
 * （絵・データは流用せず、密度分布は手続き生成）
 *
 * このモジュールは Three.js に依存しない純粋な計算だけを持つ
 * （tools/test-k5-cumulus.ts から直接検証できるようにするため）。
 * GLSL 側は下の定数から文字列を生成するので、TS と GLSL の数値は
 * 常に一致する（テストでも鏡像の存在を確認する）。
 */

/** 密度分布の形を決める定数（TS・GLSL 共通の正） */
export const CUMULUS_PROFILE = {
  /** 底の立ち上がり幅（h=0 からこの高さでほぼ最大。狭い＝平らな底） */
  baseRise: 0.16,
  /** 頂へ向けて減り始める高さ（これより下は山の平坦部） */
  topTaperStart: 0.45,
  /** 頂（h=1）で残る密度の割合（1-これ が減衰量。0.08 まで落ちる） */
  topResidual: 0.08,
} as const

/** シェーダーがサンプルする3高度（底・中・頂）と、その投影UVの倍率 */
export const CUMULUS_SAMPLES = {
  /** 底の高度（分布の立ち上がり途中。重みは山の約半分） */
  baseH: 0.08,
  /** 中の高度（分布の山。従来密度をそのまま使う） */
  midH: 0.42,
  /** 頂の高度（分布の減衰部。重みは山の約1/4） */
  topH: 0.82,
  /** 底の投影UV倍率（低い面ほど地平線寄り＝UVが大きい） */
  baseUvScale: 1.1,
  /** 頂の投影UV倍率（高い面ほど天頂寄り＝UVが小さい。視差） */
  topUvScale: 0.78,
} as const

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** 5次スムースステップ（DayNight / colorGrade と同じ形。端で傾き0） */
const smootherstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/**
 * 積雲の密度の鉛直分布。h は雲層内の正規化高度（0=底、1=頂）。
 * - h<=0（底より下）: 0（雲はない。平らな底はこの急な立ち上がりで作る）
 * - h=0.15〜0.45: ほぼ1（山。中層が最も濃い）
 * - h=1: 0.08 まで減衰し、h>=1.2 で0（頂は丸く消える）
 * 全域で連続（5次スムースステップの積）。
 */
export function cumulusProfile(h: number): number {
  if (!Number.isFinite(h) || h <= 0) return 0
  const p = CUMULUS_PROFILE
  const base = smootherstep(0, p.baseRise, h)
  const top = 1 - (1 - p.topResidual) * smootherstep(p.topTaperStart, 1, h)
  const above = 1 - smootherstep(1, 1.2, h)
  return base * top * above
}

/**
 * 夏らしさ 0〜1（通日）。5月末（150日）から立ち上がり、
 * 7月初め（185日）〜9月初め（245日）が最大、10月初め（280日）で消える。
 * 東京で積雲が発達する時期の目安で、季節設定（season.ts）の通日を使う。
 */
export function cumulusSeasonFactor(dayOfYear: number): number {
  const d = Number.isFinite(dayOfYear) ? dayOfYear : 1
  return smootherstep(150, 185, d) * (1 - smootherstep(245, 280, d))
}

export interface CumulusGateInput {
  /** 季節の通日 1〜365（SkyState.dayOfYear） */
  dayOfYear: number
  /** 太陽高度（度。SkyState.sunElevationDeg） */
  sunElevationDeg: number
  /** 雲量 0〜1（SkyState.cloud） */
  cloud: number
  /** 雨 0〜1（SkyState.rain） */
  rain: number
}

/**
 * 積雲の形の効き 0〜1（Environment が uniform へ渡す）。
 * - 夏の昼（通日185〜245・太陽高度32度以上）・快晴で1（最大）
 * - 冬の昼でも約0.22残る（形自体は年中少し効かせ、夏に強調する）
 * - 夜・朝夕（太陽高度10度以下）は昼の約1/3以下まで弱まる
 * - 曇天（雲量0.9以上）・雨では0へ落ち、従来の雲に戻る
 * すべて連続関数なので、時刻・季節・天候の変化で見た目は跳ばない。
 */
export function cumulusFactor(input: CumulusGateInput): number {
  const el = Number.isFinite(input.sunElevationDeg) ? input.sunElevationDeg : -90
  const cloud = clamp01(Number.isFinite(input.cloud) ? input.cloud : 0)
  const rain = clamp01(Number.isFinite(input.rain) ? input.rain : 0)
  const season = cumulusSeasonFactor(input.dayOfYear)
  // 昼ゲート: 太陽高度10度で0、32度で1（午前遅く〜午後が積雲の時間）
  const dayGate = smootherstep(10, 32, el)
  // 快晴ゲート: 雲量0.5までは全開、0.9で閉じる。雨では完全に閉じる
  const fairGate = (1 - smootherstep(0.5, 0.9, cloud)) * (1 - rain)
  const emphasis = 0.22 + 0.78 * season * dayGate
  const dayScale = 0.35 + 0.65 * dayGate
  return clamp01(emphasis * dayScale * fairGate)
}

/** GLSL の float リテラル（整数でも小数点付きで出す） */
const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : `${v}`)

/**
 * 空シェーダーへ埋め込む GLSL（密度分布＋3高度の重み）。
 * 定数は CUMULUS_PROFILE / CUMULUS_SAMPLES から生成するので TS と一致する。
 * 呼び出し側（Environment.ts）は中画質以上（#ifndef LITE）でのみ使う。
 */
export const CUMULUS_GLSL = /* glsl */ `
  // 積雲の密度の鉛直分布（K5。cumulus.ts の cumulusProfile と同じ式・定数）。
  // h=0 が平らな底、0.15〜0.45 が山、h=1 で ${f(CUMULUS_PROFILE.topResidual)} まで減衰する
  float cumulusProfile(float h) {
    if (h <= 0.0) return 0.0;
    float tBase = clamp(h / ${f(CUMULUS_PROFILE.baseRise)}, 0.0, 1.0);
    float base = tBase * tBase * tBase * (tBase * (tBase * 6.0 - 15.0) + 10.0);
    float tTop = clamp((h - ${f(CUMULUS_PROFILE.topTaperStart)}) / ${f(1 - CUMULUS_PROFILE.topTaperStart)}, 0.0, 1.0);
    float top = 1.0 - ${f(1 - CUMULUS_PROFILE.topResidual)} * tTop * tTop * tTop * (tTop * (tTop * 6.0 - 15.0) + 10.0);
    float tAbove = clamp((h - 1.0) / 0.2, 0.0, 1.0);
    float above = 1.0 - tAbove * tAbove * tAbove * (tAbove * (tAbove * 6.0 - 15.0) + 10.0);
    return base * top * above;
  }
`
