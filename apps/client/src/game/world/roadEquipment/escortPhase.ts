/**
 * エスコートライト（ペースメーカーライト）の位相・発光強度の純粋関数。
 *
 * 実物は道路脇の LED 灯具を進行方向へ順次発光させ、光の流れが一定の物理速度で
 * 道路上を移動することで、無意識の速度低下を防いだり速度を誘導したりする設備
 * （首都高速道路株式会社「エスコートライト」公式資料）。
 *
 * ここでは光の移動をプレイヤーの車速に追従させず、道路に沿った累積距離 s（m）と
 * 共通時刻 t（秒）だけから位相 phase = s - v*t を決める。v は誘導速度（m/s）。
 * そのため停車中は光が前方へ流れ、誘導速度ちょうどで走ると発光パターンが
 * ほぼ静止して見え、それより速いとパターンを追い越す、という実物の見え方になる。
 * 時刻 t のみに依存するのでフレームレート（30/60/120fps）には依存しない。
 *
 * s はエッジやタイルごとにリセットせず、区間（エッジ列チェーン）を通算した
 * 累積距離を使うこと（escortChainOffsets）。タイル再生成で位相がずれないのは、
 * s が地理に対して固定で、t が共通時刻だからである。
 *
 * GPU 側（escortLights.ts のシェーダー）はここの escortBrightness と同じ式を
 * 実装する。式を変えるときは両方をそろえること。
 */

/** 灯具を付ける側（進行方向に対して） */
export type EscortSide = 'left' | 'right' | 'both'
/** 灯具の形（区間ごとのバリエーション） */
export type EscortFixtureShape = 'vertical' | 'horizontal' | 'round'
/** 点灯パターン。今は進行方向へ流れる1種類のみ */
export type EscortPattern = 'flow'
/** 点灯条件。always = 昼夜常時（昼は輝度を落とす）、night-or-tunnel = 夜間・トンネル内のみ */
export type EscortCondition = 'always' | 'night-or-tunnel'

/**
 * エスコートライト1区間の設定。
 * 数値のうち実物仕様を確認できていないものは、各区間定義の provisional に
 * フィールド名を挙げて「仮値」と明示する（escortLightRoutes.ts）。
 */
export interface EscortSectionConfig {
  /** 道路ID（例: 首都高速3号渋谷線） */
  roadId: string
  /** 区間ID（安定した識別子） */
  sectionId: string
  /** 区間の開始位置（チェーン累積距離 m。0 = チェーン先頭） */
  startM: number
  /** 区間の終了位置（チェーン累積距離 m。Infinity = チェーン末尾まで） */
  endM: number
  /** 進行方向の表示名（例: 下り（池尻→三軒茶屋）） */
  directionLabel: string
  /** 進行方向の方位角（度。北=0、東=90、南=180、西=270） */
  headingDeg: number
  /** 設置する左右位置 */
  side: EscortSide
  /** 設置高さ（路面から灯具中心まで m） */
  mountHeightM: number
  /** 灯具間隔（m） */
  spacingM: number
  /** 灯具の形状 */
  shape: EscortFixtureShape
  /** 発光色（リニアRGB、各0〜1） */
  color: readonly [number, number, number]
  /** 誘導速度（km/h）。光の移動速度そのもの */
  guideSpeedKmh: number
  /** 同時点灯灯数（1群の中で同時に明るく見える灯の数） */
  simultaneous: number
  /** 発光グループ間隔（m。群と群の間の暗い部分の長さ） */
  groupGapM: number
  /** 発光強度（基準倍率。0で停止） */
  intensity: number
  /** 点灯条件 */
  condition: EscortCondition
  /** 点灯パターン */
  pattern: EscortPattern
  /** 実物仕様未確認の仮値フィールド名の一覧 */
  provisional: readonly string[]
}

/** km/h → m/s */
export function kmhToMs(kmh: number): number {
  return kmh / 3.6
}

/** m/s → km/h */
export function msToKmh(ms: number): number {
  return ms * 3.6
}

/**
 * 位相（m）。s は区間累積距離、t は共通時刻（秒）、guideSpeedKmh は誘導速度。
 * phase が一定の場所（発光の山）は s = phase + v*t なので、時刻とともに
 * 誘導速度 v で前方へ移動する。
 */
export function escortPhaseM(sM: number, tSec: number, guideSpeedKmh: number): number {
  return sM - kmhToMs(guideSpeedKmh) * tSec
}

/** 時刻 t に発光の山（群の中心）がいる累積距離（m）。t=0 で s=0 基準 */
export function escortFrontM(tSec: number, guideSpeedKmh: number): number {
  return kmhToMs(guideSpeedKmh) * tSec
}

/**
 * プレイヤーから見た光の相対速度（m/s）。
 * 正 = 光が前方へ離れていく（プレイヤーが誘導速度より遅い）、
 * 0 = 発光パターンが静止して見える、負 = パターンを追い越す。
 */
export function escortRelativeSpeedMs(playerSpeedKmh: number, guideSpeedKmh: number): number {
  return kmhToMs(guideSpeedKmh) - kmhToMs(playerSpeedKmh)
}

/**
 * 1群の発光が占める長さ（m）。
 * 同時点灯灯数 n に対して (n+1)×間隔 の台形（立ち上がり1間隔・平坦 (n-1) 間隔・
 * 減衰1間隔）にすると、間隔ごとに並んだ灯のうち n 灯前後が明るく見え、
 * 隣接灯が連動して自然に立ち上がり・減衰する。
 */
export function escortGroupWidthM(spacingM: number, simultaneous: number): number {
  return (Math.max(1, simultaneous) + 1) * spacingM
}

/** 発光パターンの繰り返し周期（m）= 群の幅 + 群間隔 */
export function escortGroupPeriodM(spacingM: number, simultaneous: number, groupGapM: number): number {
  return escortGroupWidthM(spacingM, simultaneous) + Math.max(0, groupGapM)
}

const smoothstep01 = (x: number): number => {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

/**
 * 位相 phaseM（m）における発光強度（0〜1）。
 * 群の中では台形（smoothstep の立ち上がり・平坦・減衰）、群間隔では0。
 * シェーダー側も同じ式（escortLights.ts）。
 */
export function escortPulse(phaseM: number, spacingM: number, simultaneous: number, groupGapM: number): number {
  const spacing = Math.max(0.1, spacingM)
  const width = escortGroupWidthM(spacing, simultaneous)
  const period = width + Math.max(0, groupGapM)
  const q = ((phaseM % period) + period) % period
  if (q >= width) return 0
  const rise = smoothstep01(q / spacing)
  const fall = smoothstep01((width - q) / spacing)
  return Math.min(rise, fall)
}

/** 累積距離 s・時刻 t における発光強度（0〜1）。区間設定から直接求める */
export function escortBrightness(
  sM: number,
  tSec: number,
  cfg: Pick<EscortSectionConfig, 'guideSpeedKmh' | 'spacingM' | 'simultaneous' | 'groupGapM'>,
): number {
  return escortPulse(escortPhaseM(sM, tSec, cfg.guideSpeedKmh), cfg.spacingM, cfg.simultaneous, cfg.groupGapM)
}

/**
 * エッジ列チェーンの各エッジ先頭の累積距離（m）。
 * エッジ境界で s をリセットしないための通算。gapsM[i] はエッジ i の手前の
 * 空き（チェーンが途切れた所の投影距離など。省略時は0）。
 */
export function escortChainOffsets(lengthsM: readonly number[], gapsM?: readonly number[]): number[] {
  const out: number[] = []
  let acc = 0
  for (let i = 0; i < lengthsM.length; i++) {
    acc += Math.max(0, gapsM?.[i] ?? 0)
    out.push(acc)
    acc += Math.max(0, lengthsM[i])
  }
  return out
}

/** チェーン全体の長さ（m） */
export function escortChainLengthM(lengthsM: readonly number[], gapsM?: readonly number[]): number {
  if (!lengthsM.length) return 0
  const offsets = escortChainOffsets(lengthsM, gapsM)
  return offsets[offsets.length - 1] + Math.max(0, lengthsM[lengthsM.length - 1])
}

/**
 * 区間 [startM, endM] 内に灯具を置く累積距離の一覧（m）。
 * 開始位置から間隔ごとに置き、終了位置を超えたら止める。
 * 位置はチェーン累積距離で固定されるので、タイル再生成でも同じ場所に同じ s で戻る。
 */
export function escortLampPositionsM(startM: number, endM: number, spacingM: number): number[] {
  const out: number[] = []
  if (!(spacingM > 0) || !(endM > startM)) return out
  for (let s = startM; s <= endM + 1e-6; s += spacingM) out.push(s)
  return out
}
