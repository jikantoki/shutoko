/**
 * 最終処理（起動直後の仕上げ）を実時間で収束させるための予算と順番（R4 Opus7）。
 *
 * 残作業の数え方・60秒の打ち切り・1.5秒の安定条件には触れない。
 * 仕事を減らすのではなく、残っている系統へ使う時間を増やす。すべて最終処理の間だけ使う。
 */

/** 60fpsの1フレーム */
const FRAME_60_MS = 1000 / 60
/** 標識側が自分で毎フレーム使う分（GuideSigns の loadingBudgetMs）。二重に取らない */
const GUIDE_OWN_MS = 4
/** 遅いフレームで、標識の計画に使う割合と上限 */
export const GUIDE_FRAME_SHARE = 0.15
export const GUIDE_MAX_MS = 250

const steadyMs = (frameMs: number, prevFrameMs: number) => {
  const s = Math.min(frameMs, prevFrameMs)
  return Number.isFinite(s) && s > 0 ? s : FRAME_60_MS
}

/**
 * 案内標識の計画へ、このフレームで追加する時間（ms）。0なら追加しない。
 *
 * 標識の初期計画は常駐エッジ全部（約16万本）が対象で、CPU時間の総量が決まっている。
 * 標識側は1フレーム4〜12msしか進めないので、fpsが低いほど終わらない。
 * 60fps前後では1フレームの空き時間だけ、遅いときはフレーム時間の15%を足す。
 */
export function guidePumpBudgetMs(frameMs: number, prevFrameMs: number, cpuMs: number): number {
  const steady = steadyMs(frameMs, prevFrameMs)
  if (steady <= 20) {
    const idle = FRAME_60_MS - Math.max(0, cpuMs) - GUIDE_OWN_MS - 2
    return Math.max(0, Math.min(8, idle))
  }
  return Math.min(GUIDE_MAX_MS, steady * GUIDE_FRAME_SHARE)
}

export const IO_GAP_MIN_FRAME_MS = 250
export const IO_GAP_SHARE = 0.12
export const IO_GAP_MAX_MS = 250

/**
 * 次のフレームの前に、受信と配置のために空ける時間（ms）。
 *
 * finalLoading.ts の finalIoGapMs（5%・最大60ms）は、続きの処理が一瞬で終わる前提の値。
 * その後、点データの配置が「4ms進めて1回休む」形になり、60msの合間には数十ms分しか
 * 入らなくなった（施設・看板・広告塔が残り続ける）。割合と上限を広げる。
 * 4fps以上では従来どおり何もしない。
 */
export function ioGapMs(frameMs: number, prevFrameMs: number): number {
  const steady = steadyMs(frameMs, prevFrameMs)
  return steady < IO_GAP_MIN_FRAME_MS ? 0 : Math.min(IO_GAP_MAX_MS, steady * IO_GAP_SHARE)
}

/** Game.enqueueStreamTasks が並べる順。pendingName は残作業の項目名（数えない系統は null） */
export const STREAM_TASK_NAMES = [
  'roads', 'buildings', null, 'terrain', 'railway', null, 'guideSigns', null, null, 'props',
  'shops', 'buildingSigns', 'rooftopBillboards', 'parking', 'facilities', 'autoFacilities',
  'poiProps', 'busStops', 'largeFacilities', 'parks',
] as const

/** 最終処理中、周囲の更新に使う割合と上限（finalLoading.ts は5%・40ms） */
export const STREAM_SHARE = 0.12
export const STREAM_MAX_MS = 200

/**
 * 最終処理中に、周囲の更新へ1フレームで使う時間（ms）。
 * 2秒/フレームで40msだと、巡回1周に3フレーム（約5秒）かかり、「1周に1段階」しか
 * 進まない系統が60秒で終わらない。速いフレームでは通常の予算（baseMs）のまま
 */
export function streamBudgetMs(baseMs: number, frameMs: number, prevFrameMs: number): number {
  return Math.max(baseMs, Math.min(STREAM_MAX_MS, steadyMs(frameMs, prevFrameMs) * STREAM_SHARE))
}

/** 残っている系統だけの追加巡回の間隔（ms） */
export const FOCUSED_SWEEP_MS = 100
/** 1フレームに重ねる追加巡回の上限。取得待ちで進まない系統を回し続けない */
export const FOCUSED_MAX_PASSES = 8

/**
 * 全系統の巡回の合間に、残作業がある系統だけをもう一度進める。
 *
 * 1回の更新で進む量は系統ごとに上限がある（公園は1段階＝1/4枚、地形は4枚など）。
 * 巡回が0.5秒に1回だと、fpsが高くても「枚数 × 0.5秒」より速くならない。
 * 速いフレームでは100msに1回、遅いフレームでは1フレームの中で予算まで重ねる。
 */
export class FocusedSweep {
  private lastAt = -Infinity

  /**
   * 残っている系統を近景から順に進める。予算（ms）を使い切るか、残作業がなくなるまで。
   * work は呼ぶたびに数え直した値を返すこと。戻り値は進めた回数
   */
  run(env: {
    budgetMs: number
    now: () => number
    /** 残作業を数え直す */
    recount: () => void
    work: (name: string) => number
    /** STREAM_TASK_NAMES と同じ並びの index */
    exec: (index: number) => void
  }): number {
    const started = env.now()
    if (env.budgetMs <= 0 || started - this.lastAt < FOCUSED_SWEEP_MS) return 0
    let ran = 0
    for (let pass = 0; pass < FOCUSED_MAX_PASSES; pass++) {
      env.recount()
      let any = false
      for (let i = 0; i < STREAM_TASK_NAMES.length; i++) {
        const name = STREAM_TASK_NAMES[i]
        if (!name || env.work(name) <= 0) continue
        any = true
        env.exec(i)
        ran++
        if (env.now() - started >= env.budgetMs) {
          this.lastAt = env.now()
          return ran
        }
      }
      if (!any) break
    }
    if (ran) this.lastAt = env.now()
    return ran
  }
}
