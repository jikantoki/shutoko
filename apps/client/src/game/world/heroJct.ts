/**
 * K3: ヒーローJCT上書き（2026-12-26）。
 *
 * 意図は、実写で目立つ大規模JCT（多層のランプ・太い橋脚・緑の案内標識。
 * 参考: kotohibi_3d の港北JCTの投稿
 * https://twitter.com/kotohibi_3d/status/2136350596752085348 。絵・データは
 * 流用せず手続き生成）だけを、通常の自動生成より一段作り込むことです。
 * ただし形状を分岐（fork）させず、K1 の橋脚・桁計画
 * （roadStructures.ts / RoadBuilder.ts）と既存の遮音壁・案内標識
 * （GuideSigns.ts）へ「パラメータ」として渡します。JCT型ランドマーク
 * （landmarkRegistry.ts の type:'jct'）に中心とパラメータを1行登録すると、
 * その半径内だけ次が変わります。
 *
 *   - 橋脚の配置・形式: 高画質以上では間隔を詰め（既定36m→登録値。
 *     36の約数だけ）、形式は登録した候補からエッジごとに決定的に選び、
 *     柱の厚さを少し太くします（footprint の重なり判定は実際の太さで
 *     行うため、下の道路に当たる橋脚は従来どおり描かれません）。
 *   - 桁の形式・深さ: K1 の形式選択を登録形式で上書きし（狭いランプ
 *     幅6.5m未満は K1 の鋼桁ガードを優先）、桁高へ倍率を掛けます
 *     （K1 の上下限＋ハンチ上限で頭打ち）。
 *   - 遮音壁の区間: 高画質以上では区間長・被覆率・素材を登録値にし、
 *     区間ごとに決定的に有無を決めます（従来の60m区間・確率抽選の置換）。
 *   - 案内標識の位置: 高画質以上では緑看板を進行方向の手前へ少しだけ
 *     寄せます（分岐の鼻先や遮音壁に隠れにくくする。移動量は上限つき）。
 *
 * 効きは中心からの距離で減衰します（coreRadius 以内は全力、radius で
 * ちょうど0になる smoothstep）。半径の外では上書き自体が返らないため、
 * 従来表示と完全一致します。画質は high（全部）/ mid（橋脚形式・太さと
 * 桁だけ半分の効き）/ off（無効）の3段階で、Game 側が詳細半径から
 * 決めて RoadBuilder / GuideSigns へ渡します（essential hook）。
 *
 * 精度について: 中心座標は登録簿の概算（港北JCTは K13 固定点の
 * 35.5174, 139.5924・±300m級で未照合）です。半径はその誤差を飲み込む
 * 大きさにしてありますが、実物の橋脚位置・桁形式・遮音壁区間・標識位置
 * そのものの再現ではありません。収録範囲は metro-expanded
 * （tools/area.json: 横浜市を含み、道路範囲 35.3〜36.0 / 138.92〜140.3
 * の内側）ですが、この座標付近の道路・建物タイルが実際に生成・配信
 * されているかは未確認です（タイルはこの作業の対象外）。
 */
import {
  GIRDER_DEPTH_BOUNDS,
  GIRDER_HAUNCH_AMP,
  PIER_STEP,
  roadHash01,
  type BarrierKind,
  type GirderKind,
  type PierKind,
} from './roadStructures.ts'

/** 画質段階。high=全部、mid=橋脚・桁だけ半分、off=無効 */
export type HeroJctQuality = 'off' | 'mid' | 'high'

/** 詳細半径（quality.ts: 低500・中900・高1400・最高2000）から段階を決める */
export function heroJctQualityFor(detailRadius: number, lite: boolean): HeroJctQuality {
  if (lite) return 'off'
  if (detailRadius >= 1400) return 'high'
  if (detailRadius >= 900) return 'mid'
  return 'off'
}

/** 1か所分の上書きパラメータ（landmarkRegistry.ts の jct 欄に書く） */
export interface HeroJctParams {
  /** 効きが0になる外側半径（m） */
  radius: number
  /** 全力で効く内側半径（m）。coreRadius < radius */
  coreRadius: number
  /** 橋脚間隔の目標（m）。PIER_STEP(36) の約数だけ（12/18/36） */
  pierStep: number
  /** 橋脚形式の候補（エッジごとに決定的に選ぶ。幅8.5m未満は壁式に倒す） */
  pierKinds: readonly PierKind[]
  /** 柱の厚さの倍率（1〜1.4で頭打ち） */
  pierScale: number
  /** 桁形式（幅6.5m未満は K1 の鋼桁ガードを優先） */
  girderKind: GirderKind
  /** 桁高の倍率（1〜1.35で頭打ち。K1 の上限でも頭打ち） */
  girderDepthScale: number
  /** 遮音壁の区間（高画質以上だけ） */
  barrier: { sectionLength: number; coverage: number; kind: BarrierKind }
  /** 緑看板を手前へ寄せる量（m。高画質以上だけ、0〜20で頭打ち） */
  guideSignUpstreamM: number
}

/** 登録簿から解決した1か所分（中心はゲーム内座標） */
export interface HeroJctSite {
  name: string
  x: number
  z: number
  params: HeroJctParams
}

/**
 * ある地点で効いている上書き（画質と減衰を織り込み済み）。
 * 離散的な切替（形式・区間）は弱い効きの縁でちらつかないよう
 * strength の閾値で切り、連続量（太さ・桁高・標識移動）は
 * strength に比例させます。
 */
export interface HeroJctOverride {
  siteName: string
  /** 中心からの距離（m） */
  distance: number
  /** 効き 0〜1（coreRadius 以内は1、radius で0） */
  strength: number
  quality: Exclude<HeroJctQuality, 'off'>
  /** 橋脚間隔（m）。mid・弱い効きでは従来の PIER_STEP */
  pierStep: number
  /** 橋脚形式の候補。弱い効きでは null（従来の pierKind） */
  pierKinds: readonly PierKind[] | null
  /** 柱の厚さの実効倍率（1以上） */
  pierScale: number
  /** 桁形式。弱い効きでは null（従来の girderKindForEdge） */
  girderKind: GirderKind | null
  /** 桁高の実効倍率（1以上） */
  girderDepthScale: number
  /** 遮音壁の区間パラメータ。mid・弱い効きでは null（従来抽選） */
  barrier: HeroJctParams['barrier'] | null
  /** 緑看板の手前移動量（m）。mid・弱い効きでは0 */
  guideSignUpstreamM: number
}

/** 離散切替（形式・区間・間隔）を有効にする効きの下限 */
export const HERO_JCT_SWITCH_STRENGTH = 0.35
/** 橋脚を増やす（間隔を詰める）効きの下限。増分は中心寄りだけに限る */
export const HERO_JCT_DENSE_STRENGTH = 0.5

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** 距離→効き（coreRadius 以内1、radius 以上0、その間は smoothstep） */
export function heroJctStrength(params: HeroJctParams, distance: number): number {
  const core = clamp(params.coreRadius, 0, params.radius)
  if (distance <= core) return 1
  if (distance >= params.radius) return 0
  const t = (params.radius - distance) / Math.max(1, params.radius - core)
  return t * t * (3 - 2 * t)
}

/**
 * 地点 (x,z) で効く上書き。半径の外・off では null（＝従来表示と一致）。
 * 複数か所が重なったら効きの強い方だけを使う（合成しない＝上限が読める）。
 */
export function heroJctOverrideAt(
  sites: readonly HeroJctSite[], x: number, z: number, quality: HeroJctQuality,
): HeroJctOverride | null {
  if (quality === 'off') return null
  let best: { site: HeroJctSite; distance: number; strength: number } | null = null
  for (const site of sites) {
    const dx = x - site.x
    const dz = z - site.z
    const r = site.params.radius
    if (dx > r || dx < -r || dz > r || dz < -r) continue // 外接矩形で早期に外す
    const distance = Math.hypot(dx, dz)
    const strength = heroJctStrength(site.params, distance)
    if (strength <= 0) continue
    if (!best || strength > best.strength) best = { site, distance, strength }
  }
  if (!best) return null
  const p = best.site.params
  const s = best.strength
  const high = quality === 'high'
  // mid は橋脚・桁だけを半分の効きで出す（部分適用）
  const cont = s * (high ? 1 : 0.5)
  const step = clamp(p.pierStep, 6, PIER_STEP)
  return {
    siteName: best.site.name,
    distance: best.distance,
    strength: s,
    quality,
    pierStep: high && s >= HERO_JCT_DENSE_STRENGTH && PIER_STEP % step === 0 ? step : PIER_STEP,
    pierKinds: s >= HERO_JCT_SWITCH_STRENGTH && p.pierKinds.length > 0 ? p.pierKinds : null,
    pierScale: 1 + (clamp(p.pierScale, 1, 1.4) - 1) * cont,
    girderKind: s >= HERO_JCT_SWITCH_STRENGTH ? p.girderKind : null,
    girderDepthScale: 1 + (clamp(p.girderDepthScale, 1, 1.35) - 1) * cont,
    barrier: high && s >= HERO_JCT_SWITCH_STRENGTH ? p.barrier : null,
    guideSignUpstreamM: high && s >= HERO_JCT_SWITCH_STRENGTH
      ? clamp(p.guideSignUpstreamM, 0, 20) * s
      : 0,
  }
}

/**
 * 橋脚形式の選択。上書きが無ければ従来の pierKind の結果（base）をそのまま
 * 返す。候補からはエッジごとに決定的に選ぶ（同じ橋の橋脚形式はそろえ、
 * ランプごとに変える）。狭いランプは2柱式が footprint をはみ出すため壁式。
 */
export function heroJctPierKind(
  override: HeroJctOverride | null, edgeId: number, width: number, base: PierKind,
): PierKind {
  if (!override?.pierKinds) return base
  if (width < 8.5) return 'wall'
  const kinds = override.pierKinds
  const i = Math.min(kinds.length - 1, Math.floor(roadHash01(edgeId, 702, 0) * kinds.length))
  return kinds[i]
}

/**
 * 桁形式の選択。上書きが無ければ K1 の結果（base）。幅6.5m未満は
 * K1 の「狭いランプは鋼桁」ガードを優先する（箱が潰れるため）。
 */
export function heroJctGirderKind(
  override: HeroJctOverride | null, width: number, base: GirderKind,
): GirderKind {
  if (!override?.girderKind || width < 6.5) return base
  return override.girderKind
}

/**
 * 桁高への倍率。K1 の girderDepthAt の結果へ掛け、K1 の上限
 * （bounds.max × (1+ハンチ上限)）で頭打ちにする。上書き無しでは
 * 入力をそのまま返す（半径外は従来と完全一致）。
 */
export function heroJctGirderDepth(
  override: HeroJctOverride | null, depth: number, motorway: boolean, kind: GirderKind,
): number {
  if (!override) return depth
  const b = motorway ? GIRDER_DEPTH_BOUNDS.motorway : GIRDER_DEPTH_BOUNDS.ground
  const cap = b.max * (1 + GIRDER_HAUNCH_AMP[kind])
  return Math.min(cap, Math.max(depth, depth * override.girderDepthScale))
}

/**
 * 遮音壁の区間判定（高画質以上・半径内だけ）。null なら従来抽選。
 * 区間はエッジ座標 s の倍数で切るため piece・タイル境界で欠けたり
 * 二重になったりしない。同じ入力なら毎回同じ区間になる（決定的）。
 */
export function heroJctBarrierSection(
  override: HeroJctOverride | null, edgeId: number, side: number, s: number,
): { present: boolean; kind: BarrierKind } | null {
  if (!override?.barrier) return null
  const { sectionLength, coverage, kind } = override.barrier
  const section = Math.floor(s / Math.max(4, sectionLength))
  const present = roadHash01(edgeId, 701 + side, section) < clamp(coverage, 0, 1)
  return { present, kind }
}

/**
 * 緑看板の手前移動量（m）。上書き無し・mid・弱い効きでは0。
 * 移動方向（進行方向の逆）は GuideSigns 側が yaw から決める。
 */
export function heroJctGuideSignShift(override: HeroJctOverride | null): number {
  return override?.guideSignUpstreamM ?? 0
}
