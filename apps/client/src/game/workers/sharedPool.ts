/**
 * ゲーム全体で1つだけの Worker Pool を貸し出す。
 *
 * 担当ごとに Pool を作ると Worker の本数が予算を超えるため、必ずここから借りる。
 * 最後の借り手が返したら、少し待って Pool ごと終了する（全域データを扱った
 * Worker のヒープを残さない）。待っている間に借り直せば同じ Pool を使い続ける。
 */
import { createGameWorkerPool } from './index.ts'
import type { WorkerPool } from './pool.ts'

/** 返却から終了までの猶予(ms) */
const LINGER_MS = 3000

export interface PoolLease {
  readonly pool: WorkerPool
  /** 返す。2回目以降は何もしない */
  release(): void
}

export function createPoolLender(make: () => WorkerPool, lingerMs = LINGER_MS): () => PoolLease {
  let pool: WorkerPool | null = null
  let users = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    clearTimeout(timer)
    const current = (pool ??= make())
    users++
    let released = false
    return {
      pool: current,
      release() {
        if (released) return
        released = true
        if (--users > 0) return
        timer = setTimeout(() => {
          pool = null
          // 借り手はもういないので、取り消し済みで計算中のタスクも待たずに止める
          void current.shutdown(false)
        }, lingerMs)
        ;(timer as { unref?: () => void }).unref?.()
      },
    }
  }
}

/** ゲーム本体が使う Pool を借りる */
export const borrowGameWorkerPool = createPoolLender(() => createGameWorkerPool())
