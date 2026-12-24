/**
 * 夜景エミッシブ統一（Muse35、docs/r4-muse35.md）。
 *
 * 店看板・建物名看板・窓明かり・1階店内の発光を、1つの「発光度」
 * （emission factor、0=昼〜1=夜）でそろえる。発光度は太陽高度由来の
 * cityLights（日没前から点き始め薄明で全点灯。DayNight.ts）を主軸にし、
 * 曇り・雨の昼は周囲が暗い分だけ少し早めに点ける。すべて連続関数で、
 * 夕暮れ・夜明け・0時跨ぎに段差を作らない。
 *
 * 接続（Game.ts を触らない）: 毎フレーム applySkyToBuildings
 * （buildingMaterial.ts）が setNightEmissionFromSky で共有 uniform を
 * 更新し、Shops.setNight / BuildingSigns のマテリアルパッチが同じ
 * uniform を読む。追加の実ライト・追加テクスチャ・追加描画命令はない
 * （既存アトラスと既存インスタンス属性のまま係数だけを変える）。
 * 低・中画質（ブルームなし）でも同じ係数が効く。
 *
 * 白飛び防止: 広い面の発光上限はブルーム閾値（夜1.35、glare.ts）を
 * 大きく下回る値にそろえる（EMISSIVE_CAPS）。夜景の密度は上限を
 * 上げるのではなく、点灯率（繁華街の窓）と昼夜の落差で作る。
 */

/** 発光体マテリアル基準（広い面の上限。テクスチャ色1.0・aLit最大1.2前提） */
export const EMISSIVE_CAPS = {
  /** 店看板・袖看板・名前プレート（昼→夜） */
  shopSignDay: 0.07,
  shopSignNight: 0.36,
  /** 建物名看板（昼→夜。用途係数1.0のとき） */
  buildingSignDay: 0.08,
  buildingSignNight: 0.52,
  /** ガラス店先（glare.ts shopGlassEmissive の夜上限と一致） */
  shopGlassNight: 0.34,
  /** 建物シェーダー: 窓明かりの色の上限（wc の係数上限） */
  windowColor: 1.0,
  /** 建物シェーダー: 窓の点灯率の上限（density の clamp） */
  windowDensity: 0.92,
  /** 建物シェーダー: 1階看板帯・袖看板・繁華街壁看板の係数上限（夜・営業中） */
  signBand: 0.78,
  vertSign: 0.82,
  wallSign: 0.82,
  /** 建物シェーダー: 1階店内の係数上限（夜・営業中） */
  shopInterior: 0.7,
  /** 店ディテール（ネオン帯・提灯等）の加算上限（色×0.85） */
  shopDetail: 0.85,
  /** 窓まわりのフェイクグロー（にじみ）の加算上限 */
  windowHalo: 0.1,
  /** 高・最高画質ブルームの夜の閾値（glare.ts）。上の全上限がこれ未満 */
  bloomThresholdNight: 1.35,
} as const

const clamp01 = (v: number): number =>
  Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0

/** なめらかな立ち上がり（smoothstep） */
export function smooth01(v: number): number {
  const t = clamp01(v)
  return t * t * (3 - 2 * t)
}

export interface EmissionSky {
  /** 夜の深さ 0〜1（DayNight SkyState.night） */
  night: number
  /** 街灯・窓明かりの点灯度 0〜1（同 cityLights。日没前から立ち上がる） */
  cityLights: number
  /** 昼の明るさ 0〜1（同 day） */
  day: number
  /** 曇り 0〜1 */
  cloud: number
  /** 雨 0〜1 */
  rain: number
}

/**
 * 発光度 0〜1。cityLights を主軸にし、曇り・雨の昼だけ
 * （周囲が暗く店の明かりが目立つ分）最大0.3まで早めに点ける。
 * 入力はすべて連続値なので出力にも段差は出ない。
 */
export function emissionFactor(sky: EmissionSky): number {
  const base = Math.max(clamp01(sky.night), clamp01(sky.cityLights))
  const weather = clamp01(sky.day) * (0.22 * clamp01(sky.cloud) + 0.08 * clamp01(sky.rain))
  return clamp01(base + (1 - base) * weather)
}

/** 店看板・袖看板・名前プレートの emissiveIntensity（昼は沈め、夜は上限まで） */
export function shopSignEmissive(emission: number): number {
  const e = smooth01(emission)
  return EMISSIVE_CAPS.shopSignDay + (EMISSIVE_CAPS.shopSignNight - EMISSIVE_CAPS.shopSignDay) * e
}

/** 建物名看板の emissiveIntensity（用途係数を掛ける前の基準） */
export function buildingSignEmissive(emission: number): number {
  const e = smooth01(emission)
  return (
    EMISSIVE_CAPS.buildingSignDay +
    (EMISSIVE_CAPS.buildingSignNight - EMISSIVE_CAPS.buildingSignDay) * e
  )
}

/**
 * 建物名看板の用途係数（安定した属性として頂点に焼く）。
 * 店舗・宿泊は明るく、住宅・倉庫・工場は控えめにする。
 * k は signs.json の用途クラス（0不明/2共同住宅/3店舗/4業務/5宿泊/
 * 6文化厚生/7教育/8官公庁/9運輸倉庫/10工場）。
 */
export function buildingSignUsageFactor(k: number): number {
  switch (k) {
    case 3:
      return 1.0
    case 5:
      return 0.95
    case 4:
      return 0.8
    case 6:
    case 7:
    case 8:
      return 0.65
    case 2:
      return 0.45
    case 9:
    case 10:
      return 0.35
    default:
      return 0.6
  }
}

/** 建物シェーダーの窓点灯率の素（cityLights 駆動。昼0.08→夜0.34） */
export function buildingLitRatio(cityLights: number): number {
  return 0.08 + 0.26 * clamp01(cityLights)
}

/** 建物シェーダーの窓明かりの強さ（昼0.18→夜1.0。曇天の上乗せは Game 側） */
export function buildingWindowGlow(cityLights: number): number {
  return 0.18 + 0.82 * clamp01(cityLights)
}

/**
 * にぎやかさ busy（0〜1）による窓点灯率の地域係数。
 * 繁華街（busy=1）は従来1.35→1.50で発光密度を上げ、
 * 住宅地・郊外（busy≈0）は0.85→0.82で静かに保つ。
 * buildingMaterial.ts のシェーダー内定数と一致させること。
 */
export function windowBusyFactor(busy: number): number {
  return 0.82 + 0.68 * clamp01(busy)
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  return smooth01((x - edge0) / (edge1 - edge0))
}

/**
 * 深夜係数（23時〜5時に向けて住宅・オフィスの残り明かりを落とす）。
 * 0時跨ぎで連続になるよう、時刻を12時起点の24〜36時へ写して計算する。
 * buildingMaterial.ts のシェーダー内式と一致させること。
 */
export function deepNightFactor(hour: number): number {
  const h = ((hour % 24) + 24) % 24
  const t = h < 12 ? h + 24 : h
  return smoothstep(23, 24.5, t) * (1 - smoothstep(26, 29, t))
}

/**
 * 繁華街の壁看板の活動度（10〜24時営業の店が多い前提）。
 * 0時跨ぎで跳ばないよう deepNightFactor と同じ写像を使う。
 * buildingMaterial.ts のシェーダー内式と一致させること。
 */
export function lateActivityFactor(hour: number): number {
  const h = ((hour % 24) + 24) % 24
  // 9.5時起点へ写す（0〜9.5時は24〜33.5時として扱い、0時跨ぎを連続にする）
  const t = h < 9.5 ? h + 24 : h
  return smoothstep(9.5, 10, t) * (1 - smoothstep(23.6, 24.4, t))
}

/**
 * 共有 uniform（発光度）。applySkyToBuildings が毎フレーム書き、
 * BuildingSigns のマテリアルパッチが読む。初期化は0（昼）で、
 * dispose は不要（マテリアル側の dispose でプログラムが解放される）。
 */
export const nightEmissionUniform: { value: number } = { value: 0 }

/** 発光度を直接設定する（Shops.setNight 等のフォールバック用） */
export function setNightEmission(emission: number): number {
  nightEmissionUniform.value = clamp01(emission)
  return nightEmissionUniform.value
}

/** 空の状態から発光度を計算して共有 uniform へ書く */
export function setNightEmissionFromSky(sky: EmissionSky): number {
  return setNightEmission(emissionFactor(sky))
}
