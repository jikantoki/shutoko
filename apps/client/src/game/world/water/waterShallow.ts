/**
 * 浅瀬コースティクス（P9）と頂点波（P10）の純粋関数（2026-12-26）。
 * three.js に依存しない。GLSL（waterGlsl.ts）はここの式の写しで、
 * tools/test-water-people.ts が数値で性質を固定する。
 *
 * P9: 水面本体はポリゴン境界の頂点しか持たないため、岸からの距離は
 * 本体の属性補間では作れない（大きな湾では内側まで岸際扱いになる）。
 * そこで泡帯と同じ考え方で、岸から CAUSTIC_WIDTH_M だけ水側へ入る
 * 帯ジオメトリ（buildShoreRibbon の幅違い）にコースティクスを描く。
 * 帯の外＝深い側では幾何的に存在しないので、深水では必ず 0 になる。
 * 模様は格子の屈折近似: 波で格子座標を歪ませ、歪みのヤコビアン行列式
 * （面積の圧縮率）の逆数で明るさを決める。圧縮される所ほど明るい。
 *
 * P10: 頂点変位はワールド座標だけの関数にする。タイル境界で切られた
 * 頂点も同じ座標なら同じ変位になるため、タイルの継ぎ目で割れない。
 * 振幅はカメラ距離でフェードし、最高画質（tier 3）だけ有効。
 * 平面反射は水面自体を映さず、反射UVは変位前の座標で引くので、
 * 変位で反射がずれることはない（Water.ts / waterGlsl.ts 参照）。
 */

/** コースティクス帯の幅（m）。これより岸から離れた水では 0 */
export const CAUSTIC_WIDTH_M = 12
/** 画質段階ごとのコースティクス強さ（低=なし、中=簡略、高・最高=フル） */
export const CAUSTIC_STRENGTH = [0, 0.4, 0.85, 1] as const
/** 画質段階ごとの格子オクターブ数（中は1枚だけの簡略版） */
export const CAUSTIC_OCTAVES = [0, 1, 2, 2] as const
/** 頂点波の最大振幅（m）。3成分の合計の上限 */
export const WAVE_MAX_AMP_M = 0.095
/** 頂点波がフルになるカメラ距離（m）と、消える距離（m） */
export const WAVE_FULL_DIST_M = 140
export const WAVE_ZERO_DIST_M = 360

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/**
 * 岸からの距離（m）に対するコースティクスの効き 0..1。
 * 岸際 0.6m までは泡帯に譲って立ち上げ、2m でピーク、
 * CAUSTIC_WIDTH_M で正確に 0 になる（深水では出ない）。
 */
export function causticShoreFade(shoreDistM: number): number {
  if (!(shoreDistM > 0) || shoreDistM >= CAUSTIC_WIDTH_M) return 0
  return smoothstep(0, 0.6, shoreDistM) * (1 - smoothstep(2, CAUSTIC_WIDTH_M, shoreDistM))
}

/** 浅い色への寄り 0..1（岸際=1、帯の端=0）。浅瀬の色勾配に使う */
export function shallowGradient(shoreDistM: number): number {
  return clamp01(1 - shoreDistM / CAUSTIC_WIDTH_M)
}

/**
 * 格子屈折コースティクスの明るさ（おおよそ 0..1.6）。
 * 座標を波で歪ませ（屈折の近似）、歪んだ格子の稜線を光の網とし、
 * ヤコビアン行列式 det（面積比）の逆数＝圧縮率で明るさを重み付ける。
 * GLSL の causticField と同じ式。
 */
export function causticField(x: number, z: number, t: number, octaves: number): number {
  if (octaves <= 0) return 0
  let sum = 0
  let px = x
  let pz = z
  let tt = t
  let weight = 1
  for (let o = 0; o < Math.min(2, octaves); o++) {
    // 歪み w = p + A・[sin(k1·p), sin(k2·p)] とその偏微分
    const a1 = 0.9 * pz + 1.3 * tt
    const a2 = 1.7 * px - 0.9 * tt + 1.7
    const b1 = 0.8 * px - 1.1 * tt + 0.6
    const b2 = 1.9 * pz + 0.8 * tt + 4.1
    const wx = px + 0.35 * Math.sin(a1) + 0.21 * Math.sin(a2)
    const wz = pz + 0.35 * Math.sin(b1) + 0.21 * Math.sin(b2)
    const dwxdx = 1 + 0.21 * 1.7 * Math.cos(a2)
    const dwxdz = 0.35 * 0.9 * Math.cos(a1)
    const dwdx = 0.35 * 0.8 * Math.cos(b1)
    const dwdz = 1 + 0.21 * 1.9 * Math.cos(b2)
    const det = dwxdx * dwdz - dwxdz * dwdx
    // 圧縮（det<1）で明るく、膨張（det>1）で暗く。発散しないよう頭打ち
    const compression = Math.min(2.4, Math.max(0.45, 1 / Math.max(0.35, det)))
    // 回転した格子の稜線（sin が 0 になる線の近くが光の網）
    const gx = (wx * 0.83 - wz * 0.55) * 2.4
    const gz = (wx * 0.55 + wz * 0.83) * 2.4
    const ridge = Math.pow(
      Math.max(1 - Math.abs(Math.sin(gx)), 1 - Math.abs(Math.sin(gz))),
      6,
    )
    sum += ridge * compression * weight
    // 2枚目は細かく・向きを変えて重ねる
    const nx = (px * 0.6 - pz * 0.8) * 2.3
    const nz = (px * 0.8 + pz * 0.6) * 2.3
    px = nx
    pz = nz
    tt = t * 1.31 + 7.3
    weight = 0.5
  }
  return sum
}

/** 頂点波の距離フェード 0..1（近い水面だけ波打つ） */
export function waveDistanceFade(camDistM: number): number {
  return 1 - smoothstep(WAVE_FULL_DIST_M, WAVE_ZERO_DIST_M, camDistM)
}

/**
 * 頂点波の高さ（m）。ワールド座標 (x,z) と時刻だけの関数なので、
 * どのタイルの頂点でも同じ座標なら同じ高さになる（継ぎ目で割れない）。
 * 波長は約48m・45m・23m のうねりで、水面ポリゴンの境界頂点間隔でも
 * サンプルできる長さに抑えた。GLSL の waterWaveHeight と同じ式。
 */
export function waveHeight(x: number, z: number, t: number, camDistM: number): number {
  const fade = waveDistanceFade(camDistM)
  if (fade <= 0) return 0
  const h =
    0.045 * Math.sin(0.11 * x + 0.07 * z + 0.9 * t) +
    0.032 * Math.sin(-0.06 * x + 0.13 * z - 0.7 * t) +
    0.018 * Math.sin(0.21 * x - 0.17 * z + 1.4 * t)
  return h * fade
}
