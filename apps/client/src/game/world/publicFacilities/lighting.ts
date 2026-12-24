/**
 * 公共施設の夜間表現（R4 Muse52）。
 * Muse35 の発光系統（litRatio / windowGlow / hour）へ、施設種別ごとの
 * 残存点灯率・職員室偏り・玄関灯の係数を供給する。シェーダー側の実装は
 * facade.glsl.ts の publicNightResidual と buildingMaterial.ts の密度計算。
 * 時間帯の切替は既存の act（smoothstep）で徐々に変わり、一斉点滅はしない。
 */
export { publicNightProfile } from '@shutoko/shared'
