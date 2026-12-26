/**
 * 自転車ライダーのペダリング（P11、2026-12-26）の純粋関数。
 * three.js に依存しない。脚・クランク・ペダルの変形はボディ材質の
 * 頂点シェーダー（CarFactory.ts createBodyMaterial）が aPedal 属性と
 * インスタンスごとの位相・振幅（TrafficRenderer.ts）で行い、
 * ここはその位相と振幅の決め方（式の正）を持つ。
 *
 * 位相は速度から決まるケイデンスで進める。ギア比は「クランク1回転で
 * 進む距離」で持ち、ママチャリ約4.6m・スポーツ約6.2m とする
 * （時速18kmのママチャリで約65rpm、時速29kmのスポーツで約78rpm）。
 * 振幅は停止時と遠方（110m超）で 0 に落とし、近くの動いている
 * 自転車だけ脚が回る。傾き（lean）と舵角は従来の行列のままなので、
 * ペダリングはその上に重なるだけ。
 */

/** クランク1回転で進む距離（m） */
export const PEDAL_DEVELOPMENT_M = { mamachari: 4.6, sport: 6.2 } as const
/** クランク半径（m）。モデル側のペダル位置と合わせる */
export const PEDAL_CRANK_R_M = 0.17
/** ペダリングがフルになる距離（m）と、消える距離（m） */
export const PEDAL_FULL_DIST_M = 70
export const PEDAL_ZERO_DIST_M = 110

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** ケイデンス（回転/秒）。速度に比例し、極端な速度では頭打ち */
export function pedalCadenceHz(speedMps: number, sport: boolean): number {
  const dev = sport ? PEDAL_DEVELOPMENT_M.sport : PEDAL_DEVELOPMENT_M.mamachari
  return Math.min(2.2, Math.max(0, speedMps) / dev)
}

/** 位相（rad）を dt 秒進める。2π で巻き戻す */
export function advancePedalPhase(
  phase: number,
  speedMps: number,
  dt: number,
  sport: boolean,
): number {
  const next = phase + pedalCadenceHz(speedMps, sport) * Math.PI * 2 * Math.max(0, dt)
  return next % (Math.PI * 2)
}

/**
 * ペダリングの振幅 0..1。止まっている（0.4m/s未満）ときと
 * 遠い（110m超）ときは 0 で、脚は静止姿勢に戻る。
 */
export function pedalAmplitude(speedMps: number, distM: number): number {
  return smoothstep(0.4, 1.8, speedMps) * (1 - smoothstep(PEDAL_FULL_DIST_M, PEDAL_ZERO_DIST_M, distM))
}

/**
 * 足（ペダル）の静止位置からのずれ（車体ローカル xy、x=前・y=上）。
 * 静止姿勢は右ペダルが前下（-45°）、左が後上（135°）。
 * 前進ペダリングではクランク上部が前へ動くので角度は減る向きに回る。
 * GLSL 側（createBodyMaterial）と同じ式。
 */
export function pedalFootOffset(phase: number, side: 1 | -1): { x: number; y: number } {
  const rest = -Math.PI / 4 + (side < 0 ? Math.PI : 0)
  const ang = rest - phase
  return {
    x: PEDAL_CRANK_R_M * (Math.cos(ang) - Math.cos(rest)),
    y: PEDAL_CRANK_R_M * (Math.sin(ang) - Math.sin(rest)),
  }
}
