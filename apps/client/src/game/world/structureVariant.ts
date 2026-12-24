/**
 * 景観設備の配置・バリエーションを決める純粋関数。
 *
 * 実データに根拠がない設備（伸縮継手・遮音壁の種類・橋脚形式・路面補修など）は、
 * エッジIDと距離から決定的に選ぶ。起動のたびに配置が変わらず、タイルを
 * 作り直しても同じ形になる。実在しない方面・出口・距離の表示には使わない。
 */

/** 決定的な 0〜1 の乱数 */
export function structureHash(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 2654435761)
    ^ Math.imul(b + 0x85ebca6b, 1597334677)
    ^ Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/**
 * 伸縮継手の位置か。橋脚間隔36mの倍数にそろえ、72mまたは108mごとに置く。
 * エッジごとに位相をずらすので、上下線で継手が横一列に並びすぎない。
 */
export function isExpansionJoint(edgeId: number, s: number): boolean {
  const step = 36
  const k = Math.round(s / step)
  if (Math.abs(s - k * step) > 0.01) return false
  const period = structureHash(edgeId, 101, 0) < 0.55 ? 2 : 3
  const offset = Math.floor(structureHash(edgeId, 102, 0) * period)
  return ((k - offset) % period + period) % period === 0
}

/** 遮音壁の種類。0=透光パネル、1=金属パネル、2=透明板（網点） */
export type BarrierVariant = 0 | 1 | 2

export function barrierVariant(edgeId: number, side: number, block: number): BarrierVariant {
  const v = structureHash(edgeId, side + 109, block)
  return v < 0.52 ? 0 : v < 0.82 ? 1 : 2
}

/** 橋脚形式。0=単柱、1=2柱式（広いデッキだけ） */
export function pierForm(edgeId: number, s: number, deckWidth: number, across: number): 0 | 1 {
  if (deckWidth < 10 || across < 3.1) return 0
  return structureHash(edgeId, 113, Math.round(s / 36)) < 0.55 ? 1 : 0
}

/** 路面補修デカールを置くか（37m周期。基底テクスチャの20m周期と干渉させる） */
export function roadPatchAt(edgeId: number, s: number, motorway: boolean): boolean {
  const k = Math.round(s / 37)
  return structureHash(edgeId, 127, k) < (motorway ? 0.42 : 0.58)
}

/** トンネル設備の間隔判定（距離の倍数にそろえる） */
export function tunnelGearAt(s: number, step: number, offset = 0): boolean {
  const k = Math.round((s - offset) / step)
  return Math.abs(s - offset - k * step) < 4.01
}

/** ランドマークを遠くまで出す半径。高さに比例させ、巨大な塔だけ遠景に残す */
export function landmarkViewRadius(baseRadius: number, height: number, iconic: boolean): number {
  if (height >= 180) return Math.max(baseRadius, Math.min(12000, height * 20))
  if (iconic && height >= 100) return Math.max(baseRadius, Math.min(8000, height * 28))
  if (height >= 120) return Math.max(baseRadius, 5500)
  return baseRadius
}
