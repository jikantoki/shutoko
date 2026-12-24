/**
 * 水面専用の法線データ生成（three.js 非依存、tools で検証可能）。
 *
 * 旧法線（textures.ts waterNormalTexture）は正弦波5成分だけで、
 * 波長と方向が少なく、3スケールで重ねても格子・縞の繰り返しが残った。
 * ここでは独自に次を合成する（既存ゲームのアセット・シェーダーは不使用）:
 * - 方向性スペクトル: 整数波数ベクトル（タイル可能）の波を約44成分、
 *   波長は対数分布、方向は主風向へ寄せつつ全方位へ分散、振幅は
 *   Phillips 風に k^-1.15 で減衰。位相は決定的な疑似乱数。
 * - タイル可能な値ノイズFBM: 周期が互いに素に近い 3/5/9/17/33 の
 *   オクターブを重ね、波だけでは出ない不規則なうねりと、
 *   まだら（濁り・白波・泡のマスク）を出す。
 * 出力 RGBA: RG=法線xy（-1..1→0..255）、B=局所勾配の大きさ
 * （specular AA と白波判定用）、A=FBMマスク（0..1）。
 * 法線zはシェーダー側で sqrt(1-x²-y²) により復元する。
 */

export interface WaterNormalData {
  size: number
  data: Uint8Array
  /** 生成した勾配の RMS（スケール正規化後） */
  rmsSlope: number
  maxSlope: number
}

/** 決定的な疑似乱数（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface WaveComponent {
  kx: number // 整数波数（タイル周期内）
  ky: number
  amp: number
  phase: number
}

function waveComponents(rand: () => number): WaveComponent[] {
  const out: WaveComponent[] = []
  const windAngle = Math.atan2(0.57, 0.82) // 主風向（南東向き）
  // 波長（タイル内周期数）は 2〜42 を対数分布で。整数波数ベクトルに
  // 丸めることでタイル境界の連続性を保ちつつ方向をばらす
  for (let i = 0; i < 44; i++) {
    const cycles = 2 * Math.pow(21, rand())
    // 方向: 主風向まわりの集中（cos^2 的）と全方位成分の混合
    const spread = (rand() + rand() - 1) * 1.9
    const ang = rand() < 0.72 ? windAngle + spread : rand() * Math.PI * 2
    let kx = Math.round(Math.cos(ang) * cycles)
    let ky = Math.round(Math.sin(ang) * cycles)
    if (kx === 0 && ky === 0) kx = 1
    const k = Math.hypot(kx, ky)
    // 方向の合致度で振幅を弱める（横・逆向きの波は小さい）
    const align = 0.35 + 0.65 * Math.max(0, Math.cos(ang - windAngle)) ** 2
    const amp = (align * (0.75 + 0.5 * rand())) / Math.pow(k, 1.15)
    out.push({ kx, ky, amp, phase: rand() * Math.PI * 2 })
  }
  return out
}


/** 周期 period の値ノイズ格子（タイル可能） */
function noiseGrid(period: number, rand: () => number): Float32Array {
  const g = new Float32Array(period * period)
  for (let i = 0; i < g.length; i++) g[i] = rand() * 2 - 1
  return g
}

/**
 * 法線データを生成する。size は 2の冪（ミップマップ用）。
 * 勾配 RMS は targetRms（タイル座標系）へ正規化する。実効の傾きは
 * シェーダー側のレイヤー振幅で決めるので、ここでは形だけ作る。
 */
export function generateWaterNormalData(size = 512, targetRms = 0.42): WaterNormalData {
  const rand = rng(0x5eed1234)
  const waves = waveComponents(rand)
  const octaves = [3, 5, 9, 17, 33].map((period, i) => ({
    period,
    grid: noiseGrid(period, rand),
    amp: 0.55 / Math.pow(1.9, i),
  }))
  // 高さ場（波は x/y 分離テーブルで高速化）
  const height = new Float32Array(size * size)
  const mask = new Float32Array(size * size)
  for (const w of waves) {
    const sx = new Float32Array(size)
    const cx = new Float32Array(size)
    const sy = new Float32Array(size)
    const cy = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const ax = (2 * Math.PI * w.kx * i) / size + w.phase
      const ay = (2 * Math.PI * w.ky * i) / size
      sx[i] = Math.sin(ax)
      cx[i] = Math.cos(ax)
      sy[i] = Math.sin(ay)
      cy[i] = Math.cos(ay)
    }
    for (let y = 0; y < size; y++) {
      const row = y * size
      for (let x = 0; x < size; x++) {
        height[row + x] += w.amp * (sx[x] * cy[y] + cx[x] * sy[y])
      }
    }
  }
  // FBM は軸ごとの添字・重み表を先に作り、画素ごとの剰余計算を避ける
  const octaveTables = octaves.map((o) => {
    const idx0 = new Int32Array(size)
    const idx1 = new Int32Array(size)
    const wgt = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const p = (i / size) * o.period
      const pi = Math.floor(p)
      const pf = p - pi
      idx0[i] = ((pi % o.period) + o.period) % o.period
      idx1[i] = (idx0[i] + 1) % o.period
      wgt[i] = pf * pf * (3 - 2 * pf)
    }
    return { ...o, idx0, idx1, wgt }
  })
  for (let y = 0; y < size; y++) {
    const row = y * size
    for (let x = 0; x < size; x++) {
      let fbm = 0
      for (const o of octaveTables) {
        const g = o.grid
        const x0 = o.idx0[x]
        const x1 = o.idx1[x]
        const y0 = o.idx0[y] * o.period
        const y1 = o.idx1[y] * o.period
        const sx = o.wgt[x]
        const sy = o.wgt[y]
        const a = g[y0 + x0]
        const b = g[y0 + x1]
        const c = g[y1 + x0]
        const d = g[y1 + x1]
        fbm += o.amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy)
      }
      height[row + x] += fbm * 0.35
      mask[row + x] = fbm
    }
  }
  // 勾配（周期境界の中心差分）と RMS 正規化
  const gx = new Float32Array(size * size)
  const gy = new Float32Array(size * size)
  let sumSq = 0
  for (let y = 0; y < size; y++) {
    const yp = ((y + 1) % size) * size
    const ym = ((y - 1 + size) % size) * size
    const row = y * size
    for (let x = 0; x < size; x++) {
      const xp = (x + 1) % size
      const xm = (x - 1 + size) % size
      const dx = (height[row + xp] - height[row + xm]) * 0.5 * size * 0.02
      const dy = (height[yp + x] - height[ym + x]) * 0.5 * size * 0.02
      gx[row + x] = dx
      gy[row + x] = dy
      sumSq += dx * dx + dy * dy
    }
  }
  const rms = Math.sqrt(sumSq / (size * size)) || 1
  const scale = targetRms / rms
  const data = new Uint8Array(size * size * 4)
  let maxSlope = 0
  let outSumSq = 0
  for (let i = 0; i < size * size; i++) {
    let nx = -gx[i] * scale
    let ny = -gy[i] * scale
    const slope = Math.hypot(nx, ny)
    // 法線として破綻しないよう傾きに上限（soft clamp）
    const capped = slope / (1 + slope * 0.55)
    if (slope > 1e-9) {
      nx *= capped / slope
      ny *= capped / slope
    }
    const s2 = Math.hypot(nx, ny)
    maxSlope = Math.max(maxSlope, s2)
    outSumSq += s2 * s2
    const m = Math.min(1, Math.max(0, 0.5 + mask[i] * 0.55))
    data[i * 4] = Math.round((nx * 0.5 + 0.5) * 255)
    data[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255)
    data[i * 4 + 2] = Math.round(Math.min(1, s2) * 255)
    data[i * 4 + 3] = Math.round(m * 255)
  }
  return {
    size,
    data,
    rmsSlope: Math.sqrt(outSumSq / (size * size)),
    maxSlope,
  }
}
