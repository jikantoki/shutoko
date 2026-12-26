/**
 * 歩道舗装のバリエーション（K6、2026-12-26）。
 *
 * 従来は立体歩道（RoadBuilder の curb）がどこでも同じ灰色の平板
 * （textures.ts sidewalkTexture）だった。実在の街では、都心の石張り、
 * 商店街・下町の赤茶色インターロッキング、幹線・湾岸の平板というように
 * 地区と道路の格で舗装が切り替わり、それが街の表情になる
 * （参考: kotohibi_3d の歩道表現。絵・データは流用せず手続き生成）。
 *
 * 割り当ては決定的で、入力は既にあるものだけを使う:
 *   - 地区: cityDistrict.ts の地区重み（オフィス/商業/下町/湾岸/郊外）で
 *     重みを寄せ、600m 格子（地区セル）のハッシュで1つ選ぶ。同じ地区・
 *     同じ格の道は原則そろい、格子境界で切り替わる（実物の舗装替えの
 *     区切りが街区・管理境界で起きるのと同じ粒度）。
 *   - 道路の格: 幹線ほど平板、細い幹線・区道ほどインターロッキング寄り。
 *   - エッジ: 18% だけエッジ単位の「張り替え区間」として同じ重みで
 *     引き直す。両側の歩道と逆向きエッジは同じ舗装になるよう、側は
 *     入力に入れず、エッジIDは呼び出し側で正規化する。
 *
 * 予算（マテリアル爆発を防ぐための上限）:
 *   - テクスチャは最大3枚（平板/インターロッキング/石張り、各 256×TS px。
 *     平板は従来の1枚そのもの。追加2枚は中画質以上で初めて必要になった
 *     ときだけ生成する）。
 *   - 共有マテリアルは最大3個（タイル・エッジごとに作らない）。
 *   - ジオメトリはタイルごとに舗装種別バッファへ分けるため、歩道
 *     メッシュは1タイルあたり最大3描画命令（従来1、増加は最大+2。
 *     そのタイルに現れる種別だけ）。頂点数は不変。
 *   - 低画質（lite）では常に平板＝従来表示で、追加テクスチャも
 *     マテリアルも作らない。
 *
 * 点字ブロックと縁石の帯は全種別で共通（下の UV 定数が正）。
 * 歩道上面の UV は u=距離/2m、v=車道側0〜外側1で、縁石面は v 0〜0.07、
 * 点字ブロック帯は v 0.09〜0.26。舗装模様はその上（v>0.26）にだけ
 * 読める形で描き、帯は最後に上書きするので、どの舗装でも点字ブロックの
 * 黄色と突起は同じ位置・同じ色で残る。
 */
import { districtWeights } from './cityDistrict.ts'

/** 舗装種別。0 平板（従来） / 1 インターロッキング（赤茶） / 2 石張り */
export type SidewalkPaving = 0 | 1 | 2
export const PAVING_SLAB: SidewalkPaving = 0
export const PAVING_INTERLOCKING: SidewalkPaving = 1
export const PAVING_STONE: SidewalkPaving = 2
export const SIDEWALK_PAVING_NAMES = ['平板', 'インターロッキング', '石張り'] as const
export const SIDEWALK_PAVING_COUNT = 3

/** 予算の上限（検証 tools/test-k6-sidewalk-paving.ts が固定する） */
export const SIDEWALK_PAVING_BUDGET = {
  /** 共有マテリアルの最大数（平板含む） */
  materials: 3,
  /** 手続き生成テクスチャの最大枚数（平板含む） */
  textures: 3,
  /** 1タイルあたりの歩道メッシュ最大数（従来1からの増加は最大+2） */
  meshesPerTile: 3,
  /** 地区セルの一辺（m）。舗装が切り替わる最小の区切り */
  districtCellM: 600,
  /** エッジ単位で張り替え区間になる割合 */
  edgeOverrideShare: 0.18,
} as const

/**
 * 点字ブロック・縁石帯の UV（全舗装共通。textures.ts がこの定数で描く）。
 * v は車道側0〜歩道外側1。canvas では y = (1-v)*H。
 */
export const SIDEWALK_UV = {
  /** 縁石帯（縁石面そのもの）v 0〜0.07 */
  kerbV1: 0.07,
  /** 点字ブロック帯 v 0.09〜0.26（縁石帯との間に舗装の細い余白） */
  tactileV0: 0.09,
  tactileV1: 0.26,
  /** 突起の列: u 方向の間隔と開始位置（テクスチャ1周=2m） */
  tactileDotStepU: 0.125,
  tactileDotFirstU: 0.06,
  /** 突起の行（帯の中の相対位置）と半径（テクスチャ解像度倍率 TS 単位 px） */
  tactileDotRows: [0.3, 0.7] as const,
  tactileDotRadiusPx: 3.2,
  tactileColor: '#c39a1f',
  tactileDotColor: 'rgba(90,66,10,0.55)',
  kerbColor: '#b6b2a7',
} as const

export type SidewalkRoadKind =
  | 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'

/** 道路の格ごとの基礎重み [平板, インターロッキング, 石張り]（合計1） */
export const PAVING_BASE_WEIGHTS: Record<SidewalkRoadKind, readonly [number, number, number]> = {
  motorway: [1, 0, 0],
  trunk: [0.62, 0.23, 0.15],
  primary: [0.48, 0.34, 0.18],
  secondary: [0.34, 0.48, 0.18],
  tertiary: [0.3, 0.55, 0.15],
  residential: [0.45, 0.45, 0.1],
  service: [1, 0, 0],
}

export interface SidewalkPavingInput {
  kind: SidewalkRoadKind
  /** エッジ中心のワールド座標（m。地区判定と地区セルに使う） */
  x: number
  z: number
  /** 正規化済みエッジID（逆向きエッジは元のID。張り替え区間の判定用） */
  edgeId: number
  /** 低画質（軽量シェーダー）では常に平板 */
  lite: boolean
}

/** 決定的ハッシュ 0〜1（整数入力。同じ入力は常に同じ値） */
export function pavingHash01(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 2654435761)
  h ^= Math.imul(b + 0x85ebca6b, 1597334677)
  h ^= Math.imul(c + 0xc2b2ae35, 3266489917)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/**
 * 地区重みで寄せた舗装の重み（合計1）。
 * オフィス・銀座は石張り、商業・下町はインターロッキング、湾岸は平板へ寄せる。
 * どの地区でも種別が完全には消えないよう下限を残す（湾岸の石張りだけは
 * ほぼ出ない程度まで落とす）。
 */
export function sidewalkPavingWeights(
  kind: SidewalkRoadKind, x: number, z: number,
): [number, number, number] {
  const base = PAVING_BASE_WEIGHTS[kind]
  if (base[1] === 0 && base[2] === 0) return [1, 0, 0]
  const d = districtWeights(x, z)
  const w: [number, number, number] = [
    base[0] * (1 + 1.2 * d.bay + 0.3 * d.suburban),
    base[1] * (1 + 1.1 * d.commercial + 0.9 * d.shitamachi + 0.35 * d.suburban) * (1 - 0.55 * d.bay),
    base[2] * (1 + 2.2 * d.office + 1.6 * d.ginza + 0.8 * d.commercial) * (1 - 0.8 * d.bay),
  ]
  const sum = w[0] + w[1] + w[2]
  return [w[0] / sum, w[1] / sum, w[2] / sum]
}

function pick(weights: readonly [number, number, number], roll: number): SidewalkPaving {
  if (roll < weights[0]) return PAVING_SLAB
  if (roll < weights[0] + weights[1]) return PAVING_INTERLOCKING
  return PAVING_STONE
}

/** 道路の格をハッシュの塩にする（同じ地区でも格が違えば舗装が分かれうる） */
const KIND_SALT: Record<SidewalkRoadKind, number> = {
  motorway: 11, trunk: 23, primary: 37, secondary: 41, tertiary: 53, residential: 67, service: 71,
}

/**
 * エッジの歩道舗装を決める（決定的）。
 * 地区セル（600m）＋格で原則を決め、18% のエッジだけ張り替え区間として
 * エッジIDで引き直す。低画質は常に平板（従来表示）。
 */
export function sidewalkPavingVariant(input: SidewalkPavingInput): SidewalkPaving {
  if (input.lite) return PAVING_SLAB
  const weights = sidewalkPavingWeights(input.kind, input.x, input.z)
  if (weights[1] === 0 && weights[2] === 0) return PAVING_SLAB
  const cell = SIDEWALK_PAVING_BUDGET.districtCellM
  const cx = Math.floor(input.x / cell)
  const cz = Math.floor(input.z / cell)
  const salt = KIND_SALT[input.kind]
  // 張り替え区間かどうかと、その引き直しは別のハッシュで決める
  if (pavingHash01(input.edgeId, salt, 0x6b36) < SIDEWALK_PAVING_BUDGET.edgeOverrideShare) {
    return pick(weights, pavingHash01(input.edgeId, salt, 0x6b37))
  }
  return pick(weights, pavingHash01(cx, cz, salt))
}
