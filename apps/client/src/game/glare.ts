/**
 * 夜の眩しさ（店の発光・ブルーム・車のライトの路面反射）の数値を一箇所に集める。
 *
 * 2026-12-19、春日通り・夜・高画質のスクリーンショットで、営業中の店の
 * ファサードが白飛びして看板・店内が読めず、路面のヘッドライト反射も
 * 眩しいと指摘された。原因は複合で、(1) 建物シェーダーの1階店内・看板帯・
 * 繁華街の壁看板の発光が夜に1.3〜1.4倍まで上がり、(2) ブルームの閾値1.0を
 * 広い面積で超えて強さ0.55（雨で0.77）・半径0.6で大きくにじみ、
 * (3) 濡れた路面は粗さが0.42倍・環境反射2.1倍まで上がって
 * ヘッドライト（雨で+45%）の鏡面反射が伸びていた。
 *
 * 方針は「広い面はブルーム閾値未満に収め、にじむのは灯りの芯だけにする」。
 * 店内・看板帯・壁看板・窓明かりの上限はおおむね0.7〜0.85に抑え
 * （buildingMaterial.ts の係数）、ブルーム閾値は夜1.35・強さは雨でも0.4以下、
 * 半径も小さくする。ブルームは高・最高画質だけの効果なので、低・中画質の
 * 見た目はブルーム側では変わらない（店の発光自体は全画質で少し落ち着く）。
 * 路面反射は、濡れても粗さを下げすぎず、映り込みの濃さと明るさの頭を
 * 抑える（WetRoadReflection のソフトクリップ）。
 * 検証は node tools/test-glare.ts。
 */

export interface BloomParams {
  threshold: number
  strength: number
  radius: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * ブルーム（高・最高のみ）。day / rain / tunnel は0〜1。
 * 夜・雨・トンネルでも強さ0.45を超えず、閾値は店の看板帯（上限約0.85）や
 * 店内（約0.7）がにじまない1.35から始める。昼は白線等が光らないよう高くする。
 */
export function bloomParams(day: number, rain: number, tunnel: number): BloomParams {
  const d = clamp01(day)
  const r = clamp01(rain)
  const t = clamp01(tunnel)
  return {
    threshold: 1.35 + 2.15 * d * (1 - t),
    strength: 0.3 - 0.14 * d + 0.07 * r + 0.08 * t,
    radius: 0.22 + 0.08 * r,
  }
}

/** 店看板・袖看板・実店舗名プレートの発光（テクスチャの色に掛ける） */
export const SHOP_SIGN_EMISSIVE = 0.22

/** ガラスの店先（店内の暖色）の発光。night 0〜1 */
export function shopGlassEmissive(night: number): number {
  return 0.04 + 0.3 * clamp01(night)
}

export interface WetRoadParams {
  /** 路面マテリアルの roughness に入れる倍率（粗さマップに掛かる） */
  roughness: number
  envMapIntensity: number
  /** 路面色の沈み具合（1で通常） */
  shade: number
}

/**
 * 濡れた路面の質感。wet 0〜1、lite は低画質（反射計算なし）。
 * 従来は粗さ0.42倍・環境反射2.1倍で、粗さマップの水たまり（約0.23）が
 * 0.1未満の鏡面になりヘッドライトが白く伸びていた。粗さは0.66倍まで、
 * 環境反射は1.35倍までに抑え、濡れた感じは映り込み側で出す。
 */
export function wetRoadParams(wet: number, lite: boolean): WetRoadParams {
  const w = clamp01(wet)
  if (lite) return { roughness: 1, envMapIntensity: 0, shade: 1 - 0.22 * w }
  return {
    roughness: 1 - 0.34 * w,
    envMapIntensity: 0.8 + 0.55 * w,
    shade: 1 - 0.22 * w,
  }
}

/**
 * 濡れた路面への車の映り込みの濃さ。wet / night は0〜1。
 * 従来の最大0.64から0.34へ。明るさの頭はシェーダー側でも抑える。
 */
export function wetReflectionStrength(wet: number, night: number): number {
  return clamp01(wet) * (0.2 + 0.14 * clamp01(night))
}

/**
 * ヘッドライトの雨・トンネルでの増し分と補助灯の比率。
 * 従来は雨で+45%・補助灯38%で、濡れた路面の反射と重なって眩しかった。
 * 照らす明るさ自体は主灯の通常値を保ち、増し分だけを控えめにする。
 */
export function headlightBoost(rain: number, tunnel: number): number {
  return 1 + 0.18 * clamp01(rain) + 0.2 * clamp01(tunnel)
}

export const HEADLIGHT_FILL_RATIO = 0.3

/**
 * ヘッドライトの色による地面照射の倍率（2026-12-24）。
 * 白色は地面を今の二倍よく照らす。ハロゲンと黄色は従来どおり。
 * 配光角・向き（ライトカット）は変えず、主灯の強さだけに掛ける。
 * 補助灯は主灯の HEADLIGHT_FILL_RATIO 倍として追従するので、
 * 主灯＋補助灯の合計も白色だけ二倍になる。
 */
export function headlightGroundScale(head: 'white' | 'halogen' | 'yellow'): number {
  return head === 'white' ? 2 : 1
}

/**
 * 自車スポットライトの配光（ライトカット）。
 * 実車のロービームとフォグランプはカットラインより上を照らさない。
 * three.js の SpotLight.map（クッキー）は castShadow 必須で影パスが増え
 * 低画質方針に反するため使わず、円錐の上端がほぼ水平になるよう
 * 「下向きの照射角 aimDown >= 円錐の半角 angle」にしてカットする。
 * このとき光はライト位置より高い場所には当たらない。
 * パッシング（ハイビーム）だけはカットなしで上も照らす。
 * フォグ相当の補助灯はパッシング中もカットしたままにする。
 */
export interface BeamParams {
  /** 円錐の半角（rad） */
  angle: number
  penumbra: number
  /** 中心軸の下向き角（rad）。angle 以上なら上端が水平以下＝ライトカット */
  aimDown: number
}

/** ロービーム: 上端を水平にそろえ、カットライン際まで明るく（penumbra小さめ） */
export const LOW_BEAM: BeamParams = { angle: 0.4, penumbra: 0.45, aimDown: 0.42 }
/** パッシング（ハイビーム）: 従来どおり広く上まで照らす */
export const HIGH_BEAM: BeamParams = { angle: 0.62, penumbra: 0.9, aimDown: 0.08 }
/** フォグランプ相当の補助灯: 手前を横に広く、常時カット */
export const FOG_BEAM: BeamParams = { angle: 0.6, penumbra: 0.6, aimDown: 0.62 }
