/**
 * 遠方MOBの密度モデルの1歩を、tick と tick の間に別スレッドで先に計算しておく。
 *
 * 1歩の入力は「前の tick の終わりの状態と時刻」だけなので、結果は tick の中で計算した場合と
 * 完全に同じで、tick の処理時間からその分がなくなる（一都三県の実測で約10ms/tick）。
 * CPU の総使用量は変わらないので、使えるコアが1つの環境では使わない。
 */
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import type { DensityField, DensityRemote } from '@shutoko/shared'

/** DensityJob.control の並び: 依頼の番号・終わった番号（同じなら依頼なし） */
export const REQUEST = 0, DONE = 1
/** DensityJob.args の並び */
export const ARG_H = 0, ARG_TIME = 1, ARG_SLICE = 2, ARG_SLICES = 3
/** DensityStepMemory.sums の、所要時間を書く場所（shared の S_STEP_MS） */
export const STEP_MS_SUM = 4
/** 応答を待つ上限（ms）。1歩は10ms前後なので、これを超えるのは別スレッドが止まっているとき */
const TIMEOUT_MS = 5000

export interface DensityJob {
  control: Int32Array
  args: Float64Array
}

/** 別スレッドを使うか。DENSITY_THREAD=0 で止める */
export function densityThreadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DENSITY_THREAD !== '0' && availableParallelism() >= 2
}

/** 別スレッドを起動し、fields の step をそこで先に計算させる。止める関数を返す */
export function startDensityThread(fields: DensityField[], onStop: (reason: string) => void = () => {}): () => void {
  const bell = new Int32Array(new SharedArrayBuffer(4))
  const jobs = fields.map((f) => ({
    control: new Int32Array(new SharedArrayBuffer(8)), args: new Float64Array(new SharedArrayBuffer(32)), memory: f.stepMemory,
  }))
  const worker = new Worker(new URL('./densityWorker.ts', import.meta.url), { workerData: { bell, jobs } })
  worker.unref() // これだけが残っているときに、終了を妨げない
  let stopped = false
  /** スレッドが終わっている（待っても応答は来ない） */
  let dead = false
  const stop = (reason: string): void => {
    if (stopped) return
    stopped = true
    for (const f of fields) f.setRemote(null)
    onStop(reason)
  }
  worker.on('error', (e) => {
    dead = true
    stop(e.message)
  })
  worker.on('exit', (code) => {
    dead = true
    stop(`終了コード ${code}`)
  })
  fields.forEach((f, i) => {
    const { control, args } = jobs[i]
    const remote: DensityRemote = {
      begin(h, time, slice, slices) {
        args[ARG_H] = h
        args[ARG_TIME] = time
        args[ARG_SLICE] = slice
        args[ARG_SLICES] = slices
        Atomics.add(control, REQUEST, 1)
        Atomics.add(bell, 0, 1)
        Atomics.notify(bell, 0)
      },
      finish() {
        const request = Atomics.load(control, REQUEST)
        const until = performance.now() + TIMEOUT_MS
        for (;;) {
          const done = Atomics.load(control, DONE)
          if (done === request) return true
          const left = until - performance.now()
          if (dead || left <= 0) {
            void worker.terminate()
            return false
          }
          Atomics.wait(control, DONE, done, left)
        }
      },
    }
    f.setRemote(remote)
  })
  return () => {
    stop('停止')
    void worker.terminate()
  }
}
