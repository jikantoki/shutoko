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
  /** 夕方・朝焼けの効き 0〜1（G2。閾値を下げた分量の内訳） */
  evening: number
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * ブルーム（高・最高のみ）。day / rain / tunnel / sunset は0〜1。
 * 夜・雨・トンネルでも強さ0.45を超えず、閾値は店の看板帯（上限約0.85）や
 * 店内（約0.7）がにじまない1.35から始める。昼は白線等が光らないよう高くする。
 *
 * G2（2026-12-26）時刻位相の再調整:
 * - 昼（day=1）: 閾値3.5のまま。白線・白壁はにじまない
 * - 夕方（sunset≈1、太陽高度2度で day≈0.21）: 閾値を約1.12まで下げ、
 *   点き始めた街灯・ヘッドライト・水面の反射の芯だけが暖かくにじむ。
 *   店の看板帯・壁看板（上限約0.82）や窓明かり（約1.0）は閾値未満に残る
 * - 夜（day=0、sunset=0）: 閾値1.35・強さ0.30で従来どおり抑える
 *   （2026-12-19 の夜の眩しさ対策を緩めない）
 * sunset を渡さない呼び出し（従来の Game.ts 等）では day の中間で
 * 山になる近似で夕方分を補う。正確な位相には sky.sunset を渡すこと。
 */
export function bloomParams(day: number, rain: number, tunnel: number, sunset?: number): BloomParams {
  const d = clamp01(Number.isFinite(day) ? day : 0)
  const r = clamp01(Number.isFinite(rain) ? rain : 0)
  const t = clamp01(Number.isFinite(tunnel) ? tunnel : 0)
  const evening =
    sunset !== undefined && Number.isFinite(sunset)
      ? clamp01(sunset)
      : clamp01(4 * d * (1 - d)) * 0.85
  return {
    // 夕方の下げ幅はトンネル内では効かせない（外の夕焼けで中がにじまない）
    threshold: Math.max(1.05, 1.35 + 2.15 * d * (1 - t) - 0.7 * evening * (1 - t)),
    strength: Math.min(0.45, 0.3 - 0.14 * d + 0.07 * r + 0.08 * t + 0.06 * evening * (1 - t)),
    radius: Math.min(0.34, 0.22 + 0.08 * r + 0.06 * evening * (1 - t)),
    evening,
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

/**
 * フォグ補助灯は主灯の75%。主灯を遠距離寄りに狭めた分（下記 LOW_BEAM）、
 * 手前〜中距離は補助灯が旧ヘッドライト相当の配光で受け持つ。
 */
export const HEADLIGHT_FILL_RATIO = 0.75

/** 主灯の基本強さ。白色は headlightGroundScale で二倍（64）になる */
export const HEADLIGHT_BASE_INTENSITY = 32
/** パッシング時の主灯強さ（従来の通常75→パッシング140の比率を保つ） */
export const HEADLIGHT_FLASH_INTENSITY = 60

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
  /** SpotLight.distance（m）。この距離で光が消える */
  distance: number
  /** SpotLight.decay。距離減衰の指数（小さいほど遠くまで届く） */
  decay: number
}

/**
 * ロービーム: 狭く遠くへ（2026-12-24）。
 * 従来は半角0.4・下向き0.42で軸が約1.8m先で地面に当たり、20m先の路面は
 * 円錐の縁でほぼ消えていた（照度モデルで8m先の約1%、30m先はほぼ0）。
 * 半角0.2・下向き0.21でも上端は水平以下でライトカットは維持しつつ、
 * 減衰0.7・到達180mで20〜30m先まで届く。手前〜中距離の広がりは
 * フォグ補助灯（旧ヘッドライト相当の配光）が受け持つ。
 */
export const LOW_BEAM: BeamParams = { angle: 0.2, penumbra: 0.45, aimDown: 0.21, distance: 180, decay: 0.7 }
/** パッシング（ハイビーム）: 従来どおり広く上まで照らす。距離・減衰は主灯共通 */
export const HIGH_BEAM: BeamParams = { angle: 0.62, penumbra: 0.9, aimDown: 0.08, distance: 180, decay: 0.7 }
/**
 * フォグランプ相当の補助灯: 旧ヘッドライト（半角0.4・下向き0.42）相当の
 * 配光で、手前を横に広く照らす。減衰1.0・到達90m・主灯比75%で、
 * フォグ単体でも12m先まで旧ヘッドライトに近い明るさで地面に届く。
 */
export const FOG_BEAM: BeamParams = { angle: 0.4, penumbra: 0.45, aimDown: 0.42, distance: 90, decay: 1 }

/**
 * 路面照度の簡易モデル（three.js SpotLight の減衰・円錐・入射角を再現）。
 * ライト高さ lightHeight（m）から前方 ahead（m）の路面中心が受ける明るさ。
 * 配光変更で遠くまで届くかを tools/test-glare.ts で数値検証するために置く。
 */
export function beamRoadIlluminance(
  beam: BeamParams,
  intensity: number,
  ahead: number,
  lightHeight = 0.8,
): number {
  const d = Math.hypot(ahead, lightHeight)
  if (d >= beam.distance) return 0
  const diff = Math.abs(beam.aimDown - Math.atan2(lightHeight, ahead))
  const inner = beam.angle * (1 - beam.penumbra)
  let spot = 0
  if (diff <= inner) spot = 1
  else if (diff < beam.angle) {
    const t = (Math.cos(diff) - Math.cos(beam.angle)) / (Math.cos(inner) - Math.cos(beam.angle))
    spot = t * t * (3 - 2 * t)
  }
  const cutoff = Math.pow(Math.max(0, 1 - Math.pow(d / beam.distance, 4)), 2)
  // 距離減衰 × 円錐 × 路面への入射角（cos = 高さ/距離）
  return (intensity * spot * cutoff * (lightHeight / d)) / Math.pow(d, beam.decay)
}
