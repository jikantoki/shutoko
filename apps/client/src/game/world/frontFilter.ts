/**
 * 低画質（スマホ向け）の前方優先表示。
 * 半径500m程度に絞ったうえで、後方・側方の遠いタイルは描かない。
 * 近く（nearAll 以内）は全方向出すので、振り向いたときに足元が欠けない。
 * 判定は緩め（前方±約120度）にして、急に消える・現れる感じを抑える。
 * ミニマップ・全体地図・渋滞・自動運転などのロジック側には影響しない。
 */
export interface FrontDir {
  x: number
  z: number
}

export function inFront(
  cx: number,
  cz: number,
  x: number,
  z: number,
  front: FrontDir | null | undefined,
  nearAll = 180,
): boolean {
  if (!front) return true
  const dx = cx - x
  const dz = cz - z
  const d = Math.hypot(dx, dz)
  if (d < nearAll) return true
  // cos が -0.5 より大きい = 前方±120度以内
  return (dx * front.x + dz * front.z) / d > -0.5
}
