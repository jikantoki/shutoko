/**
 * 水面の旧/新シミュレーション比較と生成コスト計測（Muse 18）。
 * 使い方: node tools/bench-r2-water-sim.ts
 *
 * 実画面ではなく、斜め視点（湾岸・深夜・内部解像度0.5倍相当）の
 * 画面格子上で旧法線合成と新法線合成を再現し、隣接ピクセル間の
 * 明暗差（格子・モアレの代理指標）と極端な明暗の割合を比べる。
 * GPU実測ではない。性能目標との対応は docs/r2-muse-water.md 参照。
 */
import { generateWaterNormalData } from '../apps/client/src/game/world/water/waterNormalData.ts'
import { layerFade } from '../apps/client/src/game/world/water/waterOptics.ts'

// ---- 法線生成コスト ----
for (const size of [256, 512]) {
  const t0 = performance.now()
  const nd = generateWaterNormalData(size)
  const ms = performance.now() - t0
  console.log(
    `normal ${size}x${size}: ${ms.toFixed(1)}ms rmsSlope=${nd.rmsSlope.toFixed(3)} maxSlope=${nd.maxSlope.toFixed(3)}`,
  )
}

// ---- 旧法線（5成分正弦波、textures.ts の再現） ----
const OLD_WAVES: [number, number, number, number][] = [
  [3, 2, 1.0, 0.0], [5, -3, 0.7, 1.7], [8, 6, 0.45, 4.1],
  [-11, 9, 0.3, 2.3], [17, -13, 0.18, 5.2],
]
function oldGrad(u: number, v: number): [number, number] {
  let dx = 0
  let dy = 0
  for (const [fx, fy, amp, phase] of OLD_WAVES) {
    const c = Math.cos(2 * Math.PI * (fx * u + fy * v) + phase) * amp * 0.6
    dx += c * fx
    dy += c * fy
  }
  const inv = 1 / Math.hypot(dx * 0.02, dy * 0.02, 1)
  return [-dx * 0.02 * inv, -dy * 0.02 * inv]
}

// ---- 新法線（生成データのバイリニアサンプル） ----
const nd = generateWaterNormalData(512)
function newGrad(u: number, v: number): [number, number] {
  const S = nd.size
  const x = ((u % 1) + 1) % 1 * S
  const y = ((v % 1) + 1) % 1 * S
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const at = (i: number, j: number, ch: number) =>
    nd.data[(((j % S) + S) % S) * S * 4 + (((i % S) + S) % S) * 4 + ch] / 255 * 2 - 1
  const mix = (ch: number) =>
    at(xi, yi, ch) * (1 - xf) * (1 - yf) + at(xi + 1, yi, ch) * xf * (1 - yf) +
    at(xi, yi + 1, ch) * (1 - xf) * yf + at(xi + 1, yi + 1, ch) * xf * yf
  return [mix(0), mix(1)]
}

const rot = (x: number, z: number, c: number, s: number): [number, number] =>
  [c * x - s * z, s * x + c * z]

// 斜め視点の画面格子: 横方向は距離に比例、奥行きは対数間隔。
// 内部解像度0.5倍相当として横96・縦54サンプルで評価する
function simulate(kind: 'old' | 'new'): { contrast: number; extreme: number; farContrast: number } {
  const W = 96
  const H = 54
  const lum = new Float32Array(W * H)
  for (let j = 0; j < H; j++) {
    // j=0 が水平線際（遠い）、j=H-1 が手前
    const dist = 30 * Math.pow(4000 / 30, 1 - j / (H - 1))
    const footprint = dist * 0.028 // 0.5倍解像度・斜め視点の概算 m/px
    for (let i = 0; i < W; i++) {
      const wx = (i / W - 0.5) * dist * 1.6
      const wz = dist
      let gx = 0
      let gz = 0
      if (kind === 'old') {
        const fadeNear = Math.exp(-dist / 620)
        const fadeFar = Math.exp(-dist / 2600)
        const layers: [number, number, number, number][] = [
          [34, 0.5, 1, 0], [13, 0.72, 0.8, 0.6], [5.2, 0.5 * fadeNear + 0.1, 0.28, 0.96],
        ]
        for (const [scale, amp, c, s] of layers) {
          const [u, v] = rot(wx, wz, c, s)
          const [a, b] = oldGrad(u / scale, v / scale)
          const [ra, rb] = rot(a, b, c, -s)
          gx += ra * amp
          gz += rb * amp
        }
        gx *= 0.3 + 0.7 * fadeFar
        gz *= 0.3 + 0.7 * fadeFar
      } else {
        const layers: [number, number, number, number][] = [
          [47.3, 0.16, 0.93, 0.36], [19.7, 0.13, 0.43, -0.9], [8.31, 0.085, -0.6, 0.8],
        ]
        for (const [scale, amp, c, s] of layers) {
          const [u, v] = rot(wx, wz, c, s)
          const [a, b] = newGrad(u / scale + 0.173, v / scale + 0.731)
          const [ra, rb] = rot(a, b, c, -s)
          const fade = layerFade(scale, footprint, dist)
          gx += ra * amp * fade
          gz += rb * amp * fade
        }
        const windAmp = 0.45 + 2.4 * 0.11
        gx *= windAmp
        gz *= windAmp
        const soft = 1 / (1 + Math.hypot(gx, gz) * 1.5)
        gx *= soft
        gz *= soft
      }
      // 反射方向の高さ → 空の明るさ（地平線ピンク0.32〜天頂0.03の代理）
      const reflH = Math.min(1, Math.max(0, 0.06 + gz * 1.4))
      lum[j * W + i] = 0.03 + 0.29 * Math.exp(-reflH * 5)
    }
  }
  let diff = 0
  let farDiff = 0
  let farCount = 0
  let extreme = 0
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const v = lum[j * W + i]
      
      if (i + 1 < W) {
        const d = Math.abs(v - lum[j * W + i + 1])
        if (d > 0.06) extreme++
        diff += d
        if (j < H / 3) { farDiff += d; farCount++ }
      }
    }
  }
  return {
    contrast: diff / (H * (W - 1)),
    extreme: extreme / (H * (W - 1)),
    farContrast: farDiff / farCount,
  }
}

for (const kind of ['old', 'new'] as const) {
  const r = simulate(kind)
  console.log(
    `${kind}: 隣接明暗差=${r.contrast.toFixed(4)} 遠景明暗差=${r.farContrast.toFixed(4)} 急峻ジャンプ率=${(r.extreme * 100).toFixed(1)}%`,
  )
}
const o = simulate('old')
const n = simulate('new')
console.log(
  `改善率: 明暗差 ${(100 * (1 - n.contrast / o.contrast)).toFixed(0)}%減 / 遠景 ${(100 * (1 - n.farContrast / o.farContrast)).toFixed(0)}%減`,
)
