/**
 * 密度モデルの1歩を計算する別スレッド（densityThread.ts が起動する）。
 *
 * 配列はすべて SharedArrayBuffer で共有しており、メッセージのやり取りも写しもしない。
 * 依頼が来るまでは Atomics.wait で眠っているので、待っている間は CPU を使わない
 */
import { workerData } from 'node:worker_threads'
import { DensityStepper, type DensityStepMemory } from '@shutoko/shared'
import { ARG_H, ARG_SLICE, ARG_SLICES, ARG_TIME, DONE, REQUEST, STEP_MS_SUM, type DensityJob } from './densityThread.ts'

const { bell, jobs } = workerData as { bell: Int32Array; jobs: (DensityJob & { memory: DensityStepMemory })[] }
const steppers = jobs.map((j) => new DensityStepper(j.memory))
for (;;) {
  const rung = Atomics.load(bell, 0)
  for (let i = 0; i < jobs.length; i++) {
    const { control, args, memory } = jobs[i]
    const request = Atomics.load(control, REQUEST)
    if (request === Atomics.load(control, DONE)) continue
    const t0 = performance.now()
    steppers[i].stepOnce(args[ARG_H], args[ARG_TIME], args[ARG_SLICE], args[ARG_SLICES], true)
    memory.sums[STEP_MS_SUM] = performance.now() - t0
    Atomics.store(control, DONE, request)
    Atomics.notify(control, DONE)
  }
  // 計算中に次の依頼が来ていれば（bell が進んでいれば）眠らずに回る
  Atomics.wait(bell, 0, rung)
}
