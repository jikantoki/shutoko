import assert from 'node:assert/strict'
import { GpuTimer } from '../apps/client/src/game/gpuTimer.ts'

let available = true, disjoint = false, outstanding = 0
const gl = {
  getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
  getParameter: () => disjoint,
  isContextLost: () => false,
  createQuery() { outstanding++; return {} },
  beginQuery() {},
  endQuery() {},
  QUERY_RESULT_AVAILABLE: 3,
  QUERY_RESULT: 4,
  getQueryParameter: (_q: object, key: number) => key === 3 ? available : 9e6,
  deleteQuery() { outstanding-- },
}
const timer = new GpuTimer({ getContext: () => gl } as never)
function frame() {
  timer.begin()
  timer.end()
}
frame()
assert.equal(timer.emaMs, 9)
assert.ok(timer.emaAgeMs(performance.now()) < 1000, 'fresh after resolve')
// R3: 上限は32件（反射込み約8フレーム分）。飽和しても emaMs は
// 最終正常値を保持する（鮮度で古さを判断する）
available = false
for (let i = 0; i < 60; i++) frame()
assert.equal(outstanding, 32)
assert.equal(timer.emaMs, 9)
disjoint = true
frame()
assert.equal(outstanding, 0)
assert.equal(timer.emaMs, 9, 'disjoint keeps last good value')
assert.ok(timer.emaAgeMs(performance.now()) > 1000, 'disjoint expires freshness')
disjoint = false
available = true
frame()
assert.equal(timer.emaMs, 9)
assert.ok(timer.emaAgeMs(performance.now()) < 1000, 'fresh again after recovery')
timer.dispose()
assert.equal(outstanding, 0)
console.log('GPU timer saturation, disjoint, recovery OK')
