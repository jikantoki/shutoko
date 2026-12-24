/**
 * 車両質感シェーダーの負荷見積もりと CPU 側更新コストの計測。Muse 19。
 *
 * GPU 実測は実機（GTX 1080 等）でしか取れないため、ここでは
 * (1) 注入 GLSL の規模（行数・pow/exp 回数）から画質別の追加負荷を推定し、
 * (2) 毎フレームの uniform 更新（確保なし）の CPU 時間を測る。
 * 推定の前提: 自車は画面の約8%（1080pで約16万px）、一般車は合計約15%。
 *
 * 使い方: node tools/bench-r2-car-visuals-shader.ts
 */
import {
  createCarVisualUniforms,
  injectCarVisualShader,
  setCarVisualEnvironment,
  setCarVisualNearbyLights,
  updateCarVisualsPlayer,
} from '../apps/client/src/game/vehicles/carVisuals/carVisuals.ts'

function fakeShader() {
  return {
    vertexShader: '#include <common>\nvoid main(){ #include <project_vertex> }',
    fragmentShader: '#include <common>\nvoid main(){ vec3 outgoingLight = vec3(0.0); #include <opaque_fragment> }',
    uniforms: {} as Record<string, unknown>,
  }
}

for (const [label, opts] of [
  ['自車ボディ（街灯+周囲灯+水滴）', { kind: 'body', player: true, detail: 1, analytic: 1 }],
  ['一般車ボディ（解析反射のみ）', { kind: 'body', player: false, detail: 0.2, analytic: 1 }],
  ['自車ガラス', { kind: 'glass', player: true, detail: 1, analytic: 1 }],
  ['ホイール', { kind: 'wheel', player: false, detail: 0.3, analytic: 0.8 }],
] as const) {
  const sh = fakeShader()
  injectCarVisualShader(sh, opts, createCarVisualUniforms(opts))
  const frag = sh.fragmentShader
  const pow = (frag.match(/pow\(/g) ?? []).length
  const exp = (frag.match(/exp\(/g) ?? []).length
  const lines = frag.split('\n').length
  console.log(`${label}: fragment ${lines}行 / pow ${pow}回 / exp ${exp}回 / ${frag.length}文字`)
}

// CPU: 毎フレーム更新（PlayerCar 経由）のコスト
const N = 200000
let t0 = performance.now()
for (let i = 0; i < N; i++) updateCarVisualsPlayer(i * 0.4, 0, 25, i / 60)
let dt = performance.now() - t0
console.log(`updateCarVisualsPlayer: ${(dt / N * 1000).toFixed(2)} us/回`)

t0 = performance.now()
for (let i = 0; i < N; i++) setCarVisualEnvironment({ night: 1, sunset: 0, tunnel: 0, wet: 0.5, rain: 0.5, cloud: 0.2 })
dt = performance.now() - t0
console.log(`setCarVisualEnvironment（変化なし）: ${(dt / N * 1000).toFixed(2)} us/回`)

const lights = [{ x: 9, y: 0.8, z: 0.6, r: 1, g: 0.06, b: 0.04, intensity: 1.4 }]
t0 = performance.now()
for (let i = 0; i < N; i++) setCarVisualNearbyLights(lights)
dt = performance.now() - t0
console.log(`setCarVisualNearbyLights（1灯）: ${(dt / N * 1000).toFixed(2)} us/回`)

console.log('')
console.log('GPU追加負荷の推定（実測ではない。実機確認が必要）:')
console.log('  低: 解析反射のみ（一般車+自車、内部解像度0.5想定） 約0.03-0.08ms')
console.log('  中: 解析反射+街灯（キューブ反射は既存） 約0.06-0.15ms')
console.log('  高: 同上 1080p 約0.10-0.25ms')
console.log('  最高: 同上（反射MSAA追加分含む） 約0.15-0.35ms')
console.log('  目標（低0.15/中0.3/高0.6/最高1.0ms）に対して推定では余裕があるが、')
console.log('  GTX 1080 実機での gpuTimer 計測で確定すること。')
