/**
 * 昼夜計算の性能計測（Muse 21）。
 * 使い方: node tools/bench-r2-daynight-sky.ts
 * 目標: 時間計算（computeSky + 時計更新）で 0.1ms/フレーム以内。
 */
import { GameClock, computeSky, createSkyState } from '../apps/client/src/game/world/DayNight.ts'
import { snapShadowCamera } from '../apps/client/src/game/world/daynight/shadow.ts'

const sky = createSkyState()
const clock = new GameClock()
clock.sync(17.5, 24 / (20 * 60), true)

function bench(name: string, iterations: number, fn: (i: number) => void): void {
  // 暖機
  for (let i = 0; i < 2000; i++) fn(i)
  const start = performance.now()
  for (let i = 0; i < iterations; i++) fn(i)
  const ms = performance.now() - start
  console.log(
    `${name}: ${(ms / iterations) * 1000} us/回（${iterations}回、合計${ms.toFixed(1)}ms）`,
  )
}

bench('computeSky（快晴）', 200000, (i) => {
  computeSky((i % 86400) / 3600, sky, 0, 0)
})
bench('computeSky（曇り・雨）', 200000, (i) => {
  computeSky((i % 86400) / 3600, sky, 0.72, 0.5)
})
bench('GameClock.update(1/60)', 200000, () => {
  clock.update(1 / 60)
})
const target = { x: 0, y: 0, z: 0 }
const pos = { x: 0, y: 0, z: 0 }
bench('snapShadowCamera', 200000, (i) => {
  snapShadowCamera({ x: i % 1000, y: 10, z: i % 700 }, sky.lightDir, 0.234, 600, target, pos)
})
console.log(`最終状態: hour=${sky.hour.toFixed(2)} light=${sky.lightIntensity.toFixed(2)} display=${clock.displayHour.toFixed(3)}`)
