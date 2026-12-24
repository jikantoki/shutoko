/**
 * アスファルト／路面照明の純粋計算（three.js に依存しない）。
 *
 * シェーダー（asphaltShader.ts）と同じ考え方を CPU 側にも置き、
 * tools/test-r2-asphalt-*.ts で配光・濡れ・色温度・詳細テクスチャ生成を
 * ヘッドレス検証できるようにする。ここにある数値は実写資料
 * （docs/r2-muse-asphalt.md）から決めたもので、既存ゲームのアセットや
 * 数値のコピーではない。
 */

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** 決定的なハッシュ（0〜1）。同じ入力では常に同じ値（走行中のちらつき防止） */
export function hash01(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** 周期付き値ノイズ（格子 n で繰り返すのでタイル境界に継ぎ目が出ない） */
export function periodicValueNoise(x: number, y: number, period: number, seed = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y)
  const xf = x - xi, yf = y - yi
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf)
  const wrap = (v: number) => ((v % period) + period) % period
  const a = hash01(wrap(xi), wrap(yi), seed)
  const b = hash01(wrap(xi + 1), wrap(yi), seed)
  const c = hash01(wrap(xi), wrap(yi + 1), seed)
  const d = hash01(wrap(xi + 1), wrap(yi + 1), seed)
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy)
}

// ---------------------------------------------------------------- 色温度

export type LampKind = 'lps' | 'hps' | 'warmLed' | 'whiteLed' | 'tunnel' | 'tollgate'

/**
 * 灯具の色温度（K）。実写・資料の目安:
 * 低圧ナトリウム ≈1800K（ほぼ単色の橙黄）、高圧ナトリウム ≈2000〜2200K（橙白）、
 * 暖色LED ≈3000K、白色LED ≈4000〜5000K、トンネル本線（山手トンネル等）は
 * 自然光に近い白色、分合流の注意喚起だけ高圧ナトリウム色。
 * 料金所は視認性のため白色寄りで明るい。
 */
export const LAMP_KELVIN: Record<LampKind, number> = {
  lps: 1800,
  hps: 2100,
  warmLed: 3000,
  whiteLed: 4500,
  tunnel: 4200,
  tollgate: 5000,
}

/**
 * 黒体放射の近似（Tanner Helland 法）で色温度 → sRGB 0〜1。
 * ナトリウム灯は黒体ではない（輝線スペクトル）ため、lps/hps は
 * 青成分をさらに落として橙の単色感を出す。
 */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = kelvin / 100
  let r: number, g: number, b: number
  r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592)
  g = t <= 66
    ? 99.4708025861 * Math.log(t) - 161.1195681661
    : 288.1221695283 * Math.pow(t - 60, -0.0755148492)
  b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307
  const c = (v: number) => clamp01(v / 255)
  return [c(r), c(g), c(b)]
}

export function lampColor(kind: LampKind): [number, number, number] {
  const [r, g, b] = kelvinToRgb(LAMP_KELVIN[kind])
  if (kind === 'lps') return [r, g * 0.82, b * 0.12]
  if (kind === 'hps') return [r, g * 0.92, b * 0.45]
  return [r, g, b]
}

/**
 * 区間種別から灯具の色を選ぶ（決定的）。
 * 首都高の高架は歴史的に高圧ナトリウム＋水銀灯で、2009年の晴海線以降
 * 白色LED化が進むため「古い区間は橙、新しい区間は白」が混在する。
 * seed（エッジID等）で区間ごとに固定し、走行中に色が変わらないようにする。
 */
export function lampKindForSection(
  opts: { motorway: boolean; tunnel: boolean; tollgate?: boolean; caution?: boolean },
  seed: number,
): LampKind {
  if (opts.tollgate) return 'tollgate'
  if (opts.tunnel) return opts.caution ? 'hps' : 'tunnel'
  const h = hash01(seed, 811)
  if (opts.motorway) return h < 0.45 ? 'hps' : h < 0.8 ? 'warmLed' : 'whiteLed'
  return h < 0.16 ? 'hps' : h < 0.42 ? 'warmLed' : 'whiteLed'
}

// ---------------------------------------------------------------- 街灯の配光

export interface PoolShape {
  /** 灯具の高さ（m）。高いほど広く薄く、低いほど狭く濃い */
  heightM: number
  /** 進行方向への投光の偏り（プロビーム。0=対称、1=強く前方へ） */
  proBeam: number
  /** 横方向の広がり倍率（楕円の短軸／長軸） */
  acrossScale: number
}

/**
 * 街灯の路面照度の解析モデル。
 * 点光源の照度 E ∝ cosθ / d²（θ=入射角）を、灯具直下で 1 に正規化した形。
 * これに配光の指向性（真下より前方を強く照らすプロビーム）と、
 * プールの矩形端で光が漏れて見えないよう楕円の外周フェードを掛ける。
 *
 * along/across は灯具直下を原点とした路面上の位置（m、along+ = 進行方向）。
 * 戻り値は 0〜1 程度（直下で最大、距離とともに単調に落ちる）。
 */
export function poolIrradiance(along: number, across: number, shape: PoolShape): number {
  const h = Math.max(2.5, shape.heightM)
  // プロビーム: 光の中心を前方へずらす（山手トンネルの進行方向照射と同じ考え方）
  const cx = along - shape.proBeam * h * 0.55
  const cz = across / Math.max(0.3, shape.acrossScale)
  const d2 = cx * cx + cz * cz + h * h
  const cosInc = h / Math.sqrt(d2)
  // cosθ/d² を直下（1/h²）で正規化。指向性として cos の冪を足す
  const e = Math.pow(cosInc, 2.6) * (h * h) / d2 * h * h / (h * h)
  const normalized = Math.pow(cosInc, 3.6)
  void e
  // 楕円の外周フェード（半径は高さの約2.2倍でゼロ。壁の向こうへ漏らさない）
  const r = Math.hypot(cx / (h * 2.2), cz / (h * 2.2))
  const edge = 1 - smoothstep(0.72, 1.0, r)
  return clamp01(normalized * edge * 1.15)
}

/** プールの推奨サイズ（m）。灯具高さと間隔から、重なりと暗部が両立する大きさ */
export function poolExtent(heightM: number, spacingM: number): { along: number; across: number } {
  return {
    along: Math.max(spacingM * 1.05, heightM * 3.4),
    across: heightM * 2.6,
  }
}

// ---------------------------------------------------------------- 濡れ状態

export interface WetState {
  /** 路面全体の水膜 0〜1（拡散反射の低下＝黒さ） */
  film: number
  /** 水たまりの広がり 0〜1（鏡面反射が効く面積） */
  puddle: number
  /** アルベドの暗化倍率（1=乾燥） */
  darkening: number
  /** 粗さの倍率（1=乾燥。骨材頂部は濡れても鈍いので下限を残す） */
  roughnessScale: number
  /** 雨粒の波紋の強さ 0〜1（降っている間だけ） */
  ripple: number
}

/**
 * 乾燥→降り始め→雨天→雨上がりの連続状態。
 * wet: 路面の濡れ 0〜1、raining: 今降っている強さ 0〜1、
 * drying: 雨上がりの乾き具合 0〜1（0=降りたて、1=ほぼ乾いた）。
 *
 * 首都高の排水性舗装（ポーラスアスファルト、空隙率17〜20%）は雨水が
 * 空隙へ抜けるため、濡れても全面が鏡にはならない。水膜は空隙を満たして
 * 路面を黒くし、鏡面反射は轍・継ぎ目・補修跡・排水不良部（水たまり）に限る。
 * そのため puddle は film より遅れて立ち上がり、roughnessScale に下限を置く。
 */
export function wetState(wet: number, raining = 0, drying = 0): WetState {
  const w = clamp01(wet)
  // 雨上がりはタイヤの通り道から水膜が切れる（水たまりより先に乾く）
  const film = smoothstep(0.02, 0.55, w) * (1 - 0.45 * clamp01(drying))
  // 水たまりは濡れが進んでから広がり、雨上がりは最後まで残る
  const puddle = smoothstep(0.3, 0.95, w) * (1 - 0.35 * clamp01(drying))
  return {
    film,
    puddle,
    darkening: 1 - 0.34 * film - 0.1 * puddle,
    roughnessScale: 1 - 0.42 * film - 0.3 * puddle,
    ripple: clamp01(raining) * smoothstep(0.15, 0.6, w),
  }
}

/**
 * 水たまりマスク（ワールド座標、0〜1）。
 * 単純な均一ノイズにせず、周期の合わない2スケールの値ノイズと
 * 轍（rut: 0=車線中央の轍、1=轍の外）・低所（lowSpot）を組み合わせ、
 * 降り始めは轍と低い所から、雨上がりは轍から乾く（drying で閾値が動く）。
 */
export function puddleMask(
  x: number, z: number, wet: number,
  opts: { rut?: number; lowSpot?: number; drying?: number } = {},
): number {
  const n = periodicValueNoise(x * 0.14, z * 0.14, 64, 17) * 0.65
    + periodicValueNoise(x * 0.045 + 31, z * 0.045 + 7, 64, 23) * 0.35
  const rut = clamp01(opts.rut ?? 0.5)
  const low = clamp01(opts.lowSpot ?? 0.5)
  // 轍と低所ほど水が溜まりやすい。乾くときは轍（タイヤの通り道）から乾く
  const bias = (1 - rut) * 0.22 + low * 0.18 - clamp01(opts.drying ?? 0) * (1 - rut) * 0.3
  const threshold = 1.25 - clamp01(wet) * 0.75 - bias
  return smoothstep(threshold, threshold + 0.28, n)
}

// ---------------------------------------------------------------- 道路種別

export type RoadKind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service'

export interface RoadTypeParams {
  /** 骨材の粗さ（1=首都高の排水性舗装 13mm骨材。住宅街の密粒度は細かい） */
  aggregateScale: number
  /** 舗装の明るさ倍率（新しい黒い舗装〜古い灰色の舗装） */
  albedoScale: number
  /** 汚れ・経年変化の量 0〜1（整備された高速は少なく、住宅街は多い） */
  grime: number
  /** 轍・タイヤ摩耗の強さ 0〜1 */
  rutWear: number
  /** 路肩の埃 0〜1 */
  shoulderDust: number
  /** 排水性舗装かどうか（濡れても全面が光らない） */
  porous: boolean
}

export function roadTypeParams(kind: RoadKind, opts: { tunnel?: boolean; bridge?: boolean } = {}): RoadTypeParams {
  const base: Record<RoadKind, RoadTypeParams> = {
    motorway: { aggregateScale: 1.0, albedoScale: 0.92, grime: 0.3, rutWear: 0.85, shoulderDust: 0.45, porous: true },
    trunk: { aggregateScale: 0.92, albedoScale: 0.98, grime: 0.45, rutWear: 0.9, shoulderDust: 0.55, porous: true },
    primary: { aggregateScale: 0.9, albedoScale: 1.0, grime: 0.5, rutWear: 0.85, shoulderDust: 0.6, porous: false },
    secondary: { aggregateScale: 0.82, albedoScale: 1.04, grime: 0.55, rutWear: 0.7, shoulderDust: 0.65, porous: false },
    tertiary: { aggregateScale: 0.75, albedoScale: 1.08, grime: 0.65, rutWear: 0.55, shoulderDust: 0.75, porous: false },
    residential: { aggregateScale: 0.68, albedoScale: 1.14, grime: 0.8, rutWear: 0.4, shoulderDust: 0.9, porous: false },
    service: { aggregateScale: 0.7, albedoScale: 1.1, grime: 0.75, rutWear: 0.35, shoulderDust: 0.85, porous: false },
  }
  const p = { ...base[kind] }
  // トンネル内は排水性舗装ではなく（首都高はトンネルを除き排水性）、排気の汚れが付く
  if (opts.tunnel) { p.porous = false; p.grime = Math.min(1, p.grime + 0.25); p.albedoScale *= 0.94 }
  // 橋梁は伸縮継手と補修境界が目立ち、舗装が少し明るいことが多い
  if (opts.bridge) { p.albedoScale *= 1.03; p.grime = Math.min(1, p.grime + 0.1) }
  return p
}

// ---------------------------------------------------------------- ヘッドライト

/**
 * ロービームのカットオフ（日本・左側通行）。
 * lateral: 光軸からの横ずれ（m、+ = 左＝路肩側）、dist: 前方距離（m）。
 * 左側は標識・路肩を照らすためカットオフが上がり、右側（対向車線側）は
 * 眩惑防止で低く抑える。戻り値は照度の相対値 0〜1。
 */
export function headlightBeam(lateral: number, dist: number, opts: { highBeam?: boolean } = {}): number {
  if (dist <= 0.5) return 0
  const spread = 2.2 + dist * 0.16
  const lateralFall = Math.exp(-Math.pow(lateral / spread, 2) * 1.6)
  const reach = opts.highBeam ? 130 : 62
  const distFall = Math.exp(-dist / reach) * smoothstep(0.5, 4.5, dist)
  // カットオフ: 右側（lateral<0）は遠方で急に落ち、左側は緩やか
  const cutoffDist = lateral >= 0 ? reach * 1.25 : reach * 0.72
  const cutoff = 1 - smoothstep(cutoffDist * 0.8, cutoffDist, dist) * (opts.highBeam ? 0.25 : 0.92)
  // 手前の明るい帯（フォグランプ相当の補助配光は既存システム側。ここは主灯のみ）
  return clamp01(lateralFall * distFall * cutoff * 2.4)
}

// ---------------------------------------------------------------- 詳細テクスチャ

export interface DetailTextureData {
  size: number
  /** RGBA: R=骨材の高さ, G=粗さのむら, B=低所/水たまりの素地, A=骨材の色むら */
  data: Uint8Array
}

/**
 * チャンネルパッキングした詳細テクスチャを手続き生成する（1枚だけ共有）。
 * 全チャンネル周期ノイズなので繰り返しても継ぎ目が出ない。
 * 骨材は点接触の粗い質感（排水性舗装）として、格子ノイズの山を
 * 尖らせて「石の頂部」と「空隙の穴」を作る。
 */
export function generateDetailData(size = 256, seed = 20): DetailTextureData {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size
      // 骨材: 周期の合わない複数スケール。細かい骨材を主役に、大きなうねりは弱く
      const agg = periodicValueNoise(u * 96, v * 96, 96, seed) * 0.55
        + periodicValueNoise(u * 48, v * 48, 48, seed + 1) * 0.3
        + periodicValueNoise(u * 24, v * 24, 24, seed + 2) * 0.15
      // 石の頂部を尖らせ、空隙（穴）を深くする
      const height = Math.pow(clamp01(agg), 1.35)
      // 粗さのむら: 骨材頂部は磨かれてやや滑らか、空隙とバインダーは粗い
      const roughVar = clamp01(0.72 - height * 0.34
        + (periodicValueNoise(u * 32, v * 32, 32, seed + 3) - 0.5) * 0.3)
      // 低所（水が溜まる素地）: 大きめのスケールでまだらに
      const low = periodicValueNoise(u * 8, v * 8, 8, seed + 4) * 0.6
        + periodicValueNoise(u * 17, v * 17, 17, seed + 5) * 0.4
      // 骨材の色むら（明るい石・茶色い石・暗い石の混ざり）
      const tint = periodicValueNoise(u * 64, v * 64, 64, seed + 6)
      const i = (y * size + x) * 4
      data[i] = Math.round(height * 255)
      data[i + 1] = Math.round(roughVar * 255)
      data[i + 2] = Math.round(clamp01(low) * 255)
      data[i + 3] = Math.round(clamp01(tint) * 255)
    }
  }
  return { size, data }
}

/** 詳細テクスチャの統計（前後比較・検証用） */
export function detailStats(d: DetailTextureData): { mean: number[]; std: number[] } {
  const mean = [0, 0, 0, 0], sq = [0, 0, 0, 0]
  const n = d.size * d.size
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 4; c++) {
      const v = d.data[i * 4 + c] / 255
      mean[c] += v / n
      sq[c] += (v * v) / n
    }
  }
  return { mean, std: sq.map((s, c) => Math.sqrt(Math.max(0, s - mean[c] * mean[c]))) }
}
