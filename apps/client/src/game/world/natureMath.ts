/**
 * 自然環境（空・霧・雨・水面・樹木・地形・土地利用）の純粋関数。
 * three.js に依存しないので tools/test-muse-nature.ts でそのまま検証できる。
 *
 * 方針:
 * - 色や濃さの「決め方」をここに集め、シェーダー側は結果を受け取るだけにする
 * - 既存の上限（太陽グレア・雨粒の薄さ・濡れ路面反射の濃さ）は変えない。
 *   ここで増やすのは時間変化・天候差・個体差の「幅」だけ
 * - 毎フレーム呼ばれるものは割り当てなしの数値計算だけにする
 */

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** GLSL の smoothstep と同じ形（a < b 前提） */
export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/**
 * ブルーアワー（日没直後・夜明け前）の強さ 0〜1。
 * sunY は太陽方向の y（地平線で0）。太陽が地平線の少し下にある間だけ立ち上がり、
 * 昼（sunY が大きい）と真夜中（sunY が小さい）の両方で0に戻る。
 * 夕焼け（sunset）が太陽の見える時間帯の橙なら、こちらは沈んだ後の深い青と残照。
 */
export function twilightFactor(sunY: number): number {
  return smoothstep(-0.28, -0.1, sunY) * (1 - smoothstep(-0.03, 0.07, sunY))
}

export interface FogInputs {
  day: number
  night: number
  cloud: number
  rain: number
  twilight: number
}

/**
 * 霧の濃さの倍率（基準は Environment.update の 1.73 / (viewDistance - FOG_CLEAR)）。
 * 昼は遠くまで見え、夜・曇り・雨で視程が落ちる従来の関係を保ちつつ、
 * 湿度（雨＋曇りの重なり）とブルーアワーの霞を少しだけ足す。
 * 上限を切って、描画距離の境界が霧で真っ白に潰れないようにする。
 */
export function fogDensityFactor(f: FogInputs): number {
  const day = clamp01(f.day)
  const night = clamp01(f.night)
  const cloud = clamp01(f.cloud)
  const rain = clamp01(f.rain)
  const twilight = clamp01(f.twilight)
  const humidity = rain * cloud // 雨雲の下は空気が湿って遠景が白く霞む
  const v =
    (1 - 0.35 * day) *
    (1 + 0.18 * night) *
    (1 + 0.35 * cloud + 0.85 * rain + 0.22 * humidity + 0.1 * twilight)
  return Math.min(2.6, Math.max(0.4, v))
}

/**
 * 雨粒のうち実際に描く割合。雨の強さは「濃さ」ではなく本数で表すほうが
 * 視認性を落とさずに雨量の差が出る（不透明度は従来の薄いまま）。
 * 弱い雨でも最低3割は描いて、降り始めが分からない状態にしない。
 */
export function rainActiveFraction(rain: number): number {
  const r = clamp01(rain)
  if (r <= 0) return 0
  return 0.3 + 0.7 * Math.pow(r, 0.8)
}

/** 雨粒の落下速度の倍率（強い雨ほど速く、筋が長くなる） */
export function rainSpeedScale(rain: number): number {
  return 0.82 + 0.38 * clamp01(rain)
}

/**
 * 風の息（ガスト）0.65〜1.25。周期の違う正弦を重ねて規則性を消す。
 * 雨粒の横流れと樹木の揺れで共用し、同じ風が両方に効いている感じにする。
 */
export function gustFactor(time: number): number {
  const g =
    0.95 +
    0.16 * Math.sin(time * 0.37) +
    0.1 * Math.sin(time * 1.13 + 1.7) +
    0.05 * Math.sin(time * 2.9 + 0.4)
  return Math.min(1.25, Math.max(0.65, g))
}

/**
 * 地面の濡れ具合の時間変化。雨が降れば数秒で濡れ、止んだ後は
 * ゆっくり乾く（雨上がりの路面がしばらく暗く光る状態を残す）。
 * dt は秒。大きな跳び（設定変更・タブ復帰）では呼び出し側で丸める前提。
 */
export function wetGroundStep(current: number, rain: number, dt: number): number {
  const cur = clamp01(current)
  const target = clamp01(rain)
  const step = Math.max(0, Math.min(dt, 1))
  // 濡れるのは速く（時定数約3秒）、乾くのは遅く（時定数約50秒）
  const rate = target > cur ? 0.35 : 0.02
  return clamp01(cur + (target - cur) * (1 - Math.exp(-step * rate)))
}

/**
 * 水たまりのマスク。noiseVal は -1.5〜1.5 程度の値ノイズ。
 * 濡れ具合 wet が下がるほど閾値が上がって水たまりが縮み、
 * 乾くにつれて「全面が鏡」から「溜まった所だけ映る」へ戻る。
 * 戻り値は 0（乾いた路面）〜1（水たまりの中心）。
 */
export function puddleMaskValue(noiseVal: number, wet: number): number {
  const w = clamp01(wet)
  const lo = 0.55 - 0.95 * w
  const hi = lo + 0.9
  return smoothstep(lo, hi, noiseVal)
}

/** 樹木の揺れ量（m）。根元は動かず、樹冠の上ほど大きく揺れる */
export function treeSwayAmount(heightM: number, strength: number): number {
  const h = smoothstep(1.2, 6.5, heightM)
  return h * h * 0.055 * Math.max(0, strength)
}

/**
 * 地形の頂点色係数（地面テクスチャに掛ける RGB 倍率）。
 * y: 標高 m、slope: 勾配（rise/run）、gradX/gradZ: 標高の勾配ベクトル、
 * x/z: ワールド座標（低周波のむら用）。
 * 低地は湿った緑褐色、台地は乾いた明色、斜面は苔・土、急斜面は岩。
 * 南向き斜面（gradZ が負＝南へ下る）は日が当たって暖かく明るく、
 * 北向きは冷たく暗い。タイル境界で値が跳ばないよう、入力はすべて
 * ワールド座標と標高の連続関数だけから作る。
 */
export function terrainTint(
  y: number,
  slope: number,
  gradX: number,
  gradZ: number,
  x: number,
  z: number,
): [number, number, number] {
  // 低地・河川敷（湿って暗い緑褐色）
  const low = 1 - smoothstep(0.5, 4.5, y)
  let r = 1 - 0.11 * low
  let g = 1 - 0.03 * low
  let b = 1 - 0.17 * low
  // 水際の砂・泥（標高がほぼ水面で平坦な所だけ、控えめに）
  const shore = (1 - smoothstep(0.25, 1.1, y)) * (1 - smoothstep(0.04, 0.16, slope))
  r += 0.05 * shore
  g += 0.03 * shore
  b -= 0.02 * shore
  // 台地・丘陵（乾いて明るい）
  const hill = smoothstep(25, 85, y)
  r *= 1 + 0.05 * hill
  g *= 1 + 0.03 * hill
  b *= 1 - 0.04 * hill
  // 斜面の苔と土（法面・崖地の緑褐色）
  const moss = smoothstep(0.12, 0.47, slope)
  r *= 1 - 0.22 * moss
  g *= 1 - 0.05 * moss
  b *= 1 - 0.24 * moss
  // 急斜面の岩（灰色へ寄せる）
  const rock = smoothstep(0.55, 1.05, slope)
  r = r * (1 - rock) + 0.92 * rock
  g = g * (1 - rock) + 0.9 * rock
  b = b * (1 - rock) + 0.88 * rock
  // 斜面の向き（南面は暖色・明るく、北面は寒色・暗く）。平坦地では効かない
  const facing = slope > 0.02 ? -gradZ / Math.max(slope, 1e-4) : 0 // +1 = 南向き
  const aspect = facing * smoothstep(0.08, 0.4, slope)
  r *= 1 + 0.035 * aspect
  g *= 1 + 0.012 * aspect
  b *= 1 - 0.03 * aspect
  const shade = 1 + 0.03 * aspect
  // 低周波のむら2系統（6m地面テクスチャの周期感を弱める。周期は約90mと約35m）
  const mottle =
    0.965 +
    0.035 * Math.sin(x * 0.011 + Math.sin(z * 0.007) * 2.1) * Math.sin(z * 0.009 + Math.sin(x * 0.006) * 1.7) +
    0.018 * Math.sin(x * 0.031 + 1.3) * Math.sin(z * 0.027 - 0.6)
  return [r * shade * mottle, g * shade * mottle, b * shade * mottle]
}

/**
 * 土地利用の頂点色係数。面ごとの色味（base）に、ワールド座標の
 * 低周波むらを重ねる。大きな公園・農地の内部が一色にならず、
 * 隣り合う面でも境界で色が跳ばない（座標の連続関数）。
 * category: 0緑地 1農地 2工業 3商業 4住宅 5学校・病院 6鉄道 7墓地 8砂浜 9空き地
 */
export function landUseVertexTint(
  category: number,
  x: number,
  z: number,
  base: [number, number, number],
): [number, number, number] {
  // 緑地・農地・墓地・空き地は植生のむらが強く、工業・商業・住宅は弱い。
  // K12: 芝・草地の明るさむらを強め（amp 0.09→0.13）、立体草の個体むら
  // （shrubPlan.grassBrightness）と合わせて一様な緑の面に見えないようにする
  const veg = category === 0 || category === 1 || category === 7 || category === 9
  const amp = veg ? 0.13 : category === 8 ? 0.05 : 0.035
  const n1 = Math.sin(x * 0.013 + Math.sin(z * 0.009) * 2.3) * Math.sin(z * 0.011 - Math.sin(x * 0.008) * 1.9)
  const n2 = Math.sin(x * 0.047 + 0.7) * Math.sin(z * 0.041 - 1.1)
  const m = 1 + amp * n1 + amp * 0.45 * n2
  // 緑地・農地はむらの山で黄緑へ、谷で深緑へ寄せる
  const hue = veg ? n1 * 0.06 : 0
  return [
    base[0] * m * (1 + hue),
    base[1] * m * (1 + hue * 0.4),
    base[2] * m * (1 - hue * 0.8),
  ]
}

/**
 * 水の色の混ぜ具合（0 = 深い色、1 = 浅い・濁った色）。
 * calm は水域の穏やかさ（池・お堀で1、海・大きな川で0）、
 * patch1/patch2 は大規模なまだら、streak は流れの筋（-1〜1）。
 */
export function waterBodyMix(calm: number, patch1: number, patch2: number, streak: number): number {
  return clamp01(patch1 * 0.42 + patch2 * 0.18 + clamp01(calm) * 0.34 + streak * 0.07)
}

/**
 * 太陽・月のきらめきの鋭さ（反射ローブの指数）。
 * 遠くでは波の細部が潰れるので指数を下げて裾を広げ、
 * 遠距離のちらつき（エイリアシング）を抑える。
 */
export function glitterExponent(viewDistM: number, nearExponent: number): number {
  const t = smoothstep(250, 2400, Math.max(0, viewDistM))
  return nearExponent * (1 - 0.72 * t)
}

/**
 * 雲の濃さから覆い具合への変換。cover は目標の雲量 0〜1。
 * 密度の山だけが雲になるよう閾値を切り、縁は柔らかくする。
 */
export function cloudAlpha(density: number, cover: number): number {
  const c = clamp01(cover)
  return smoothstep(1.02 - c, 1.3 - c, density)
}
