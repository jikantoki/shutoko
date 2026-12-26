/**
 * 歩行者（P12、2026-12-26）の歩容と配置密度の純粋関数。
 * three.js に依存しない。描画と配置は Pedestrians.ts が受け持ち、
 * ここは「歩幅は速度から決まる」「画質ごとの上限」の式の正を持つ。
 *
 * 歩容はシェーダー側の脚振り（shader leg swing）で、IK ではない。
 * ただし振り角と位相の進みは歩幅から逆算するので、足の前後移動量と
 * 進む距離がおおよそ一致し、足が地面を滑って見えないようにする。
 * バネ／P制御は使わない（歩行の見た目には歩幅連動で足りるため）。
 */

export interface PedestrianQuality {
  /** 同時に描く上限（人） */
  cap: number
  /** 配置・描画する半径（m） */
  radiusM: number
}

/** 画質段階 0=低〜3=最高ごとの上限。低は最小限（近くだけ少し） */
export const PEDESTRIAN_QUALITY: readonly PedestrianQuality[] = [
  { cap: 16, radiusM: 140 },
  { cap: 72, radiusM: 220 },
  { cap: 144, radiusM: 300 },
  { cap: 224, radiusM: 380 },
]

export function pedestrianQuality(tier: number): PedestrianQuality {
  const t = Number.isFinite(tier) ? Math.round(tier) : 1
  return PEDESTRIAN_QUALITY[Math.min(3, Math.max(0, t))]
}

/** 脚の長さ（股関節から足まで、m）。モデルの股関節高さと合わせる */
export const PEDESTRIAN_LEG_LEN_M = 0.86

/**
 * 1歩の歩幅（m）。速度が上がるほど広がる。
 * 時速4.3km（1.2m/s）で約0.73m、時速6.5km（1.8m/s）で約0.89m。
 */
export function pedestrianStepLengthM(speedMps: number): number {
  return Math.min(0.95, Math.max(0.45, 0.42 + 0.26 * Math.max(0, speedMps)))
}

/** 歩行周期（左右2歩ぶんの距離、m） */
export function pedestrianCycleLengthM(speedMps: number): number {
  return pedestrianStepLengthM(speedMps) * 2
}

/** 進んだ距離に対する歩行位相の進み（rad）。1周期で 2π */
export function pedestrianPhaseAdvance(distM: number, speedMps: number): number {
  return (Math.PI * 2 * distM) / pedestrianCycleLengthM(speedMps)
}

/**
 * 脚の振り角の振幅（rad）。足の前後移動量 2・L・sin(振幅) が
 * 歩幅と一致するよう逆算する（足滑りの抑制）。
 */
export function pedestrianSwingAmpRad(speedMps: number): number {
  const s = pedestrianStepLengthM(speedMps) / (2 * PEDESTRIAN_LEG_LEN_M)
  return Math.asin(Math.min(0.6, Math.max(0, s)))
}

/** 決定的なハッシュ 0..1（配置をクライアント間で同じにするため） */
export function pedestrianHash01(a: number, b: number, c: number): number {
  let h = (a | 0) ^ Math.imul(b | 0, 0x9e3779b1) ^ Math.imul(c | 0, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/**
 * 道路種別ごとの「歩行者がいる確率」（配置スロット1つあたり）。
 * 幹線・名前のある通り（名所コリドーの近似）ほど高く、生活道路は低く。
 * 高速・施設内は 0（歩道が無い）。hotspotBoost は名所スポットの
 * 近くで密度を上げる倍率（POI 由来の点を渡した場合のみ効く）。
 */
export function pedestrianSpawnProbability(
  kind: string,
  named: boolean,
  hotspotBoost = 1,
): number {
  const base =
    kind === 'trunk' ? 0.85
    : kind === 'primary' ? 0.8
    : kind === 'secondary' ? 0.55
    : kind === 'tertiary' ? 0.35
    : kind === 'residential' ? 0.12
    : 0
  if (base === 0) return 0
  return Math.min(0.95, (base + (named ? 0.1 : 0)) * Math.max(0, hotspotBoost))
}

/** 配置スロットの間隔（m）。幹線ほど密に候補を置く */
export function pedestrianSlotSpacingM(kind: string): number {
  return kind === 'trunk' || kind === 'primary' ? 38
    : kind === 'secondary' ? 55
    : kind === 'tertiary' ? 75
    : 110
}
