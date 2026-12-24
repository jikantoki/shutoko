/**
 * プレイ画面が出たあとの「ローディング最終処理」の完了判定。
 *
 * 初回描画のあとも、店・施設・看板などの遅延読み込み（合計約23MBのJSON解析と
 * ジオメトリ化）と、周囲タイルの生成（道路・地形・建物・小物・看板アトラス等）が
 * 数秒〜10秒ほど続き、その間フレームが重くなる。ここでは
 * 「明示的な残作業が0」かつ「突出して重いフレームが1.5秒続けて出ていない」ことを
 * 完了条件にする。後者は、新しく追加された部品のシェーダーコンパイルや
 * テクスチャ転送が描画側でまだ走っている場合を拾うため。
 *
 * ただし周囲の読み込みは移動に伴って永遠に続くものなので、これは
 * 「開始地点まわりの初期分が落ち着いた」判定であり、移動先の生成までは含まない。
 * データ取得の失敗で残作業が0にならない場合に備え、60秒で打ち切る
 * （失敗したタイルは通常のストリーミング側で再試行され続ける）。
 *
 * 同じファイルに、最終処理の進め方（遅延タスクの実行・低fps時の消化量）と、
 * 打ち切り直前の推移を残す診断も置く。どれも時刻を外から渡せるので、
 * tools/test-r2-claude-loading-*.ts で描画なしに検証できる。
 * 診断の読み方は docs/r2-claude-loading.md を参照。
 */

/** 最終処理の上限。これを超えたら残作業があってもダイアログを消す */
export const FINAL_LOADING_TIMEOUT_MS = 60_000
/** 残作業0のまま、この時間だけ重いフレームが出なければ完了 */
export const FINAL_LOADING_STABLE_MS = 1_500
/** フレーム間隔がこれを超え、かつ直近平均の2.2倍も超えたら「まだ重い」とみなす。
 *  絶対値だけで判定すると、常時15fps程度の端末では読み込みが終わっても
 *  安定と判定できずダイアログが残り続けるため、相対判定と組み合わせる */
export const FINAL_LOADING_STABLE_FRAME_MAX_MS = 50

/** 安定区間が振り出しに戻った理由（work=残作業が再び出た、heavy=突出して重いフレーム） */
export type FinalLoadingReset = 'work' | 'heavy'

export class FinalLoadingTracker {
  /** 安定区間（残作業0）が振り出しに戻った回数 */
  readonly resets: Record<FinalLoadingReset, number> = { work: 0, heavy: 0 }
  /** 最後に安定を妨げた理由。残作業が0になってからは heavy だけが入る */
  lastBlock: FinalLoadingReset | null = null
  /** このフレームで安定を妨げた理由（なければ null） */
  blockedBy: FinalLoadingReset | null = null
  private stableSince: number | null = null
  private startedAt: number
  /** フレーム間隔の指数平均（突出した重さの相対判定用） */
  private frameEmaMs = 0
  done = false
  timedOut = false

  constructor(startedAt: number) {
    this.startedAt = startedAt
  }

  /** 完了までの安定区間の進み具合（0〜1）。残作業がある間は0 */
  stableRatio(now: number): number {
    if (this.done) return 1
    if (this.stableSince === null) return 0
    return Math.min(1, (now - this.stableSince) / FINAL_LOADING_STABLE_MS)
  }

  /**
   * 毎フレーム呼ぶ。workRemaining は遅延読み込みの未完了件数と
   * 周囲タイルの未生成・未取得件数の合計。完了したら true を返す。
   */
  update(now: number, frameMs: number, workRemaining: number): boolean {
    if (this.done) return true
    this.frameEmaMs = this.frameEmaMs === 0 ? frameMs : this.frameEmaMs + (frameMs - this.frameEmaMs) * 0.05
    const heavy =
      frameMs > FINAL_LOADING_STABLE_FRAME_MAX_MS && frameMs > this.frameEmaMs * 2.2
    this.blockedBy = workRemaining > 0 ? 'work' : heavy ? 'heavy' : null
    if (this.blockedBy) {
      this.lastBlock = this.blockedBy
      if (this.stableSince !== null) this.resets[this.lastBlock]++
      this.stableSince = null
    } else {
      if (this.stableSince === null) this.stableSince = now
      if (now - this.stableSince >= FINAL_LOADING_STABLE_MS) {
        this.done = true
        return true
      }
    }
    // 打ち切りは完了判定のあとに見る。先に見ると、フレームが長い端末で
    // 「1.5秒の安定を満たしたフレームが60秒をまたいだ」だけで打ち切り扱いになる
    if (now - this.startedAt >= FINAL_LOADING_TIMEOUT_MS) {
      this.done = true
      this.timedOut = true
      return true
    }
    return false
  }
}

/**
 * 「周囲の各系統を、必要になった時点より後にひととおり更新し終えたか」の確認。
 *
 * 各系統の pendingWork は直近の update の結果なので、遅延タスクが部品を
 * 追加した直後（まだ一度も update されていない）は、仕事があっても0に見える。
 * 通常のfpsでは1.5秒の安定待ちの間に次の巡回が来るため表に出ないが、巡回に
 * 数秒かかる低fpsでは、作り始めてもいない看板等を「残り0」と数えて完了しうる。
 * 部品が増えるたびに require() し、それより後に始まった巡回が終わるまで残作業1とする。
 */
export class StreamSweepGate {
  private required = 0
  private covering = 0
  private covered = 0

  /** これより後に始まる巡回が1周終わるまで、未完了とする */
  require(): void {
    this.required++
  }

  /** 巡回を始めた（待ち行列へ全系統を入れた） */
  begin(): void {
    this.covering = this.required
  }

  /** 巡回が終わった（待ち行列が空になった） */
  finish(): void {
    this.covered = this.covering
  }

  get pendingWork(): number {
    return this.covered < this.required ? 1 : 0
  }
}

/** 最終処理中、周囲の更新に使ってよい時間のフレーム時間に対する割合 */
export const STREAM_FRAME_SHARE = 0.05
/** 同、1フレームあたりの上限（ms）。入力の遅れを増やしすぎないため */
export const STREAM_BUDGET_MAX_MS = 40

/**
 * 最終処理中に、周囲19系統の更新へ1フレームで使う時間（ms）。
 *
 * 通常の予算（1.5〜5ms）は30〜60fps向けの値で、1フレーム1秒かかる状態では
 * 「1フレームに1系統」になり、0.5秒ごとのつもりの巡回が1周20秒前後かかる。
 * フレーム時間の5%（最大40ms）までは使ってよいことにして、fpsが低くても
 * 実時間でほぼ同じペースで進める。約30ms以下のフレームでは通常の予算と同じ。
 * 単発の引っかかりの直後に重ねないよう、直近2フレームの短い方で決める
 */
export function finalStreamBudgetMs(baseMs: number, frameMs: number, prevFrameMs: number): number {
  const steady = Math.min(frameMs, prevFrameMs)
  return Math.max(baseMs, Math.min(STREAM_BUDGET_MAX_MS, steady * STREAM_FRAME_SHARE))
}

/** これより遅いフレームが続くとき、フレームの間に受信処理の時間を空ける */
export const IO_GAP_MIN_FRAME_MS = 250
/** 同、空ける時間の上限（ms） */
export const IO_GAP_MAX_MS = 60

/**
 * 最終処理中、次のフレームを頼む前に空ける時間（ms）。0なら空けない。
 *
 * 描画でメインスレッドが埋まり続けると、通信の受信やWorkerの返事は
 * フレームの合間に1段ずつしか進まない。「一覧 → タイル → 重複確認用のタイル」と
 * 続く読み込みは、データが数KBでも段数ぶんのフレーム（1秒/フレームなら十数秒）を待つ。
 * フレーム時間の5%（最大60ms）だけ譲り、その間に何段も進める。
 * 4fps以上では何もしない（合間が十分にあり、描画の間隔も変えない）
 */
export function finalIoGapMs(frameMs: number, prevFrameMs: number): number {
  const steady = Math.min(frameMs, prevFrameMs)
  return steady < IO_GAP_MIN_FRAME_MS ? 0 : Math.min(IO_GAP_MAX_MS, steady * STREAM_FRAME_SHARE)
}

// ------------------------------------------------------------- 遅延タスク

/** これより短く終わったタスク（開始の合図だけ・取得済みなど）のあとは、休みを挟まない */
export const DEFERRED_GAP_MIN_MS = 16
/** この時間たっても終わらないタスクは応答なしとみなし、待たずに次へ進む（残作業には数え続ける） */
export const DEFERRED_HUNG_AFTER_MS = 20_000

export interface DeferredTask {
  label: string
  run: () => Promise<void>
}

export interface DeferredRunner<T extends DeferredTask> {
  /** 画面を離れた・GPUが止まった等で、以後のタスクを始めない */
  aborted: () => boolean
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** タスクの合間の休み（描画とGCの機会） */
  gap: () => Promise<void>
  onStart: (index: number, task: T) => void
  /** error はタスクが失敗したときだけ入る */
  onSettled: (index: number, task: T, error: unknown) => void
}

/**
 * 遅延タスクを1つずつ順に実行する（解析中のデータを重ねず、メモリの山を作らない）。
 *
 * 応答が返らないタスクがあっても、残りのタスクは進める。以前は1つ止まると
 * 後ろの店・施設・看板などが60秒を過ぎても始まらなかった。止まったタスク自体は
 * 未完了のまま残作業に数え、あとから終われば onSettled で通知する。
 * 全部終わるか、応答なしだけが残ったら返る。
 */
export async function runDeferredTasks<T extends DeferredTask>(
  tasks: readonly T[],
  env: DeferredRunner<T>,
): Promise<void> {
  for (let i = 0; i < tasks.length; i++) {
    if (env.aborted()) return
    const task = tasks[i]
    const startedAt = env.now()
    env.onStart(i, task)
    const running = (async () => {
      let error: unknown = undefined
      try {
        await task.run()
      } catch (e) {
        error = e ?? new Error('理由なしで失敗')
      }
      if (!env.aborted()) env.onSettled(i, task, error)
    })()
    await Promise.race([running, env.sleep(DEFERRED_HUNG_AFTER_MS)])
    if (env.aborted()) return
    if (env.now() - startedAt >= DEFERRED_GAP_MIN_MS) await env.gap()
  }
}

// ------------------------------------------------------------- 診断

/** 診断に残す推移の長さ */
export const DIAG_WINDOW_MS = 30_000
const DIAG_SAMPLE_MS = 250
/** 30秒 ÷ 0.25秒 に余裕を足した数。これ以上は古い順に上書きする */
const DIAG_SAMPLES = DIAG_WINDOW_MS / DIAG_SAMPLE_MS + 12
const DIAG_EVENTS = 24

/**
 * 終わらなかった理由の系統。
 * - work: 残作業が一度も0にならなかった
 * - reentry: 一度0になったあと、また残作業が出た
 * - unstable: 残作業は0だが、突出して重いフレームで1.5秒の安定が続かない
 */
export type FinalLoadingStall = 'work' | 'reentry' | 'unstable'

export interface FinalLoadingSample {
  /** 最終処理の開始からの実時間（ms）と、その時点のフレーム数 */
  t: number
  frame: number
  /** 前の記録からの最長フレーム（ms） */
  maxFrameMs: number
  /** 周囲更新の待ち行列に残っている系統数 */
  queue: number
  /** 1.5秒の安定のうち、どこまで進んだか（0〜1） */
  stable: number
  /** 残作業が0でない項目だけ（単位は項目ごとに違うため、合計で原因を決めない） */
  work: Record<string, number>
}

export interface FinalLoadingReport {
  outcome: 'running' | 'complete' | 'timeout'
  /** 完了したときは null */
  stall: FinalLoadingStall | null
  elapsedMs: number
  frames: number
  /** 周囲19系統の巡回が終わった回数 */
  sweeps: number
  resets: Record<FinalLoadingReset, number>
  /** 項目ごとの、残作業があった延べ時間（ms）と最後の件数。時間の長い順 */
  systems: { name: string; busyMs: number; last: number }[]
  /** 遅延タスクごとの開始時刻・所要時間・その間のフレーム数。ms が null は未完了 */
  tasks: { label: string; at: number; ms: number | null; frames: number; failed: boolean }[]
  /** 0になったあと残作業が戻った／重いフレームが出た記録（新しい方から最大24件） */
  events: { t: number; reason: FinalLoadingReset; detail: string }[]
  /** 直近30秒の推移 */
  samples: FinalLoadingSample[]
}

/**
 * 最終処理の推移を小さな固定長の領域へ残す。毎フレーム呼んでも配列を増やさない。
 * 位置・アカウント情報は入れない。
 */
export class FinalLoadingDiagnostics {
  private readonly names: readonly string[]
  private readonly startedAt: number
  /** 1記録 = [t, frame, maxFrameMs, queue, stable, 残作業…] */
  private readonly ring: Float32Array
  private readonly stride: number
  private count = 0
  private lastSampleAt = -Infinity
  private maxFrameMs = 0
  private frames = 0
  private sweeps = 0
  private lastAt: number
  private readonly busyMs: Float64Array
  private readonly last: Float64Array
  private wasZero = false
  private readonly eventLog: FinalLoadingReport['events'] = []
  private readonly taskLog: { label: string; at: number; ms: number | null; frame: number; frames: number; failed: boolean }[] = []

  constructor(startedAt: number, names: readonly string[]) {
    this.startedAt = startedAt
    this.lastAt = startedAt
    this.names = names
    this.stride = 5 + names.length
    this.ring = new Float32Array(DIAG_SAMPLES * this.stride)
    this.busyMs = new Float64Array(names.length)
    this.last = new Float64Array(names.length)
  }

  taskStarted(index: number, label: string, now: number): void {
    this.taskLog[index] = { label, at: Math.round(now - this.startedAt), ms: null, frame: this.frames, frames: 0, failed: false }
  }

  taskSettled(index: number, now: number, failed: boolean): void {
    const t = this.taskLog[index]
    if (!t) return
    t.ms = Math.round(now - this.startedAt) - t.at
    t.frames = this.frames - t.frame
    t.failed = failed
  }

  sweepFinished(): void {
    this.sweeps++
  }

  /** 毎フレーム、tracker.update の直後に呼ぶ。work は names と同じ並び */
  observe(now: number, frameMs: number, work: ArrayLike<number>, queue: number, tracker: FinalLoadingTracker): void {
    this.frames++
    this.maxFrameMs = Math.max(this.maxFrameMs, frameMs)
    const dt = Math.max(0, now - this.lastAt)
    this.lastAt = now
    let zero = true
    for (let i = 0; i < this.names.length; i++) {
      this.last[i] = work[i]
      if (work[i] > 0) {
        zero = false
        this.busyMs[i] += dt
      }
    }
    // 0だった直後の再投入と、0の間の重いフレームだけを残す
    if (this.wasZero && !zero) {
      this.pushEvent(now, 'work', this.names.filter((_, i) => work[i] > 0).map((n) => `${n}:${work[this.names.indexOf(n)]}`).join(' '))
    } else if (zero && tracker.blockedBy === 'heavy') {
      this.pushEvent(now, 'heavy', `${Math.round(frameMs)}ms`)
    }
    this.wasZero = zero
    if (now - this.lastSampleAt < DIAG_SAMPLE_MS && !tracker.done) return
    this.lastSampleAt = now
    const o = (this.count++ % DIAG_SAMPLES) * this.stride
    const r = this.ring
    r[o] = now - this.startedAt
    r[o + 1] = this.frames
    r[o + 2] = this.maxFrameMs
    r[o + 3] = queue
    r[o + 4] = tracker.blockedBy ? 0 : tracker.stableRatio(now)
    for (let i = 0; i < this.names.length; i++) r[o + 5 + i] = work[i]
    this.maxFrameMs = 0
  }

  private pushEvent(now: number, reason: FinalLoadingReset, detail: string): void {
    this.eventLog.push({ t: Math.round(now - this.startedAt), reason, detail })
    if (this.eventLog.length > DIAG_EVENTS) this.eventLog.shift()
  }

  /** 直近30秒の記録を古い順に取り出す */
  recent(): FinalLoadingSample[] {
    const out: FinalLoadingSample[] = []
    const end = this.lastAt - this.startedAt
    for (let n = Math.max(0, this.count - DIAG_SAMPLES); n < this.count; n++) {
      const o = (n % DIAG_SAMPLES) * this.stride
      const r = this.ring
      if (end - r[o] > DIAG_WINDOW_MS) continue
      const work: Record<string, number> = {}
      for (let i = 0; i < this.names.length; i++) if (r[o + 5 + i] > 0) work[this.names[i]] = r[o + 5 + i]
      out.push({
        t: Math.round(r[o]), frame: r[o + 1], maxFrameMs: Math.round(r[o + 2]), queue: r[o + 3],
        stable: Math.round(r[o + 4] * 100) / 100, work,
      })
    }
    return out
  }

  report(tracker: FinalLoadingTracker): FinalLoadingReport {
    const zeroNow = this.last.every((v) => v === 0)
    const complete = tracker.done && !tracker.timedOut
    const reentered = this.eventLog.some((e) => e.reason === 'work')
    // 0のまま終わったなら、最後に安定を妨げたものが理由になる
    const stall: FinalLoadingStall | null = complete ? null
      : zeroNow && tracker.lastBlock === 'heavy' ? 'unstable'
        : reentered ? 'reentry' : 'work'
    return {
      outcome: complete ? 'complete' : tracker.timedOut ? 'timeout' : 'running',
      stall,
      elapsedMs: Math.round(this.lastAt - this.startedAt),
      frames: this.frames,
      sweeps: this.sweeps,
      resets: { ...tracker.resets },
      systems: this.names
        .map((name, i) => ({ name, busyMs: Math.round(this.busyMs[i]), last: this.last[i] }))
        .filter((s) => s.busyMs > 0 || s.last > 0)
        .sort((a, b) => b.busyMs - a.busyMs),
      tasks: this.taskLog.filter(Boolean).map((t) => ({
        label: t.label, at: t.at, ms: t.ms, frames: t.ms === null ? this.frames - t.frame : t.frames, failed: t.failed,
      })),
      events: this.eventLog.slice(),
      samples: this.recent(),
    }
  }
}
