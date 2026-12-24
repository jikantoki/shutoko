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
available = false
for (let i = 0; i < 40; i++) frame()
assert.equal(outstanding, 8)
assert.equal(timer.emaMs, null)
disjoint = true
frame()
assert.equal(outstanding, 0)
disjoint = false
available = true
frame()
assert.equal(timer.emaMs, 9)
disjoint = true
frame()
assert.equal(timer.emaMs, null)
timer.dispose()
assert.equal(outstanding, 0)
console.log('GPU timer saturation, disjoint, recovery OK')
