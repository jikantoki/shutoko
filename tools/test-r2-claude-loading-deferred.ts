/**
 * 遅延タスクの実行順と、低fps時の進め方（apps/client/src/game/finalLoading.ts）の検証。
 * 仮の時計で、正常・低速・失敗・永久待ち・画面退出と、1秒/フレームでの進み方を再現する。
 *
 * 使い方: node tools/test-r2-claude-loading-deferred.ts
 */
import { readFileSync } from 'node:fs'
import {
  DEFERRED_HUNG_AFTER_MS,
  IO_GAP_MAX_MS,
  STREAM_BUDGET_MAX_MS,
  finalIoGapMs,
  finalStreamBudgetMs,
  runDeferredTasks,
  type DeferredTask,
} from '../apps/client/src/game/finalLoading.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

/** 仮の時計。待ちは advance で進めるまで解けない */
class Clock {
  t = 0
  private timers: { at: number; fire: () => void }[] = []
  sleep = (ms: number) => new Promise<void>((r) => this.timers.push({ at: this.t + ms, fire: r }))
  async advanceTo(end: number): Promise<void> {
    for (;;) {
      for (let i = 0; i < 40; i++) await Promise.resolve()
      this.timers.sort((a, b) => a.at - b.at)
      if (!this.timers.length || this.timers[0].at > end) break
      const x = this.timers.shift()!
      this.t = Math.max(this.t, x.at)
      x.fire()
    }
    this.t = end
  }
}

interface Result {
  starts: [string, number][]
  settled: [string, number, boolean][]
  maxParallel: number
  finishedAt: number | null
}

async function run(
  durations: (number | 'fail' | 'hang')[],
  untilMs: number,
  opts: { abortAt?: number } = {},
): Promise<Result> {
  const clock = new Clock()
  const r: Result = { starts: [], settled: [], maxParallel: 0, finishedAt: null }
  let parallel = 0
  const tasks: DeferredTask[] = durations.map((d, i) => ({
    label: `t${i}`,
    run: async () => {
      parallel++
      r.maxParallel = Math.max(r.maxParallel, parallel)
      if (d === 'hang') await new Promise<void>(() => {})
      else if (d === 'fail') {
        await clock.sleep(50)
        parallel--
        throw new Error('取得失敗')
      } else await clock.sleep(d)
      parallel--
    },
  }))
  void runDeferredTasks(tasks, {
    aborted: () => opts.abortAt !== undefined && clock.t >= opts.abortAt,
    now: () => clock.t,
    sleep: clock.sleep,
    gap: () => clock.sleep(150),
    onStart: (_, t) => r.starts.push([t.label, clock.t]),
    onSettled: (_, t, e) => r.settled.push([t.label, clock.t, e !== undefined]),
  }).then(() => (r.finishedAt = clock.t))
  await clock.advanceTo(untilMs)
  return r
}

// ---- 正常 ----
{
  const r = await run([200, 300, 100, 400], 10_000)
  assert(r.maxParallel === 1, '速い端末では1つずつ')
  assert(r.settled.length === 4 && r.finishedAt !== null, '全部終わる')
  assert(r.starts.map((s) => s[0]).join() === 't0,t1,t2,t3', '順番どおり')
  assert(r.starts[1][1] === 350, 'タスクの合間に休みが入る')
}
{
  const r = await run([0, 0, 0, 200], 10_000)
  assert(r.starts[3][1] === 0, '待ちのないタスクのあとには休みを挟まない')
}
// ---- 低速 ----
{
  const r = await run(Array(5).fill(6_000), 120_000)
  assert(r.maxParallel === 1 && r.settled.length === 5, '長引いても重ねず、全部終わる（メモリの山を作らない）')
}
// ---- 失敗 ----
{
  const r = await run([100, 'fail', 100], 10_000)
  assert(r.settled.length === 3 && r.settled[1][2] === true, '失敗しても残りへ進み、失敗として記録する')
}
// ---- 永久待ち ----
{
  const r = await run([100, 'hang', 100, 100], 60_000)
  assert(r.settled.map((s) => s[0]).join() === 't0,t2,t3', '応答のない1つがあっても残りは進む')
  assert(r.starts[2][1] >= DEFERRED_HUNG_AFTER_MS, '応答なしとみなすまで20秒待つ')
  assert(r.finishedAt !== null, '応答なしだけが残れば後始末へ進む')
  const late = await run([25_000, 100], 60_000)
  assert(late.settled.map((s) => s[0]).join() === 't1,t0', '遅れて終わったタスクも完了として数える')
}
// ---- 画面退出 ----
{
  const r = await run([1_000, 1_000, 1_000, 1_000], 30_000, { abortAt: 1_500 })
  assert(r.starts.length === 2 && r.settled.length === 1, '画面を離れたら次を始めず、完了も通知しない')
  const h = await run(['hang', 100], 90_000, { abortAt: 500 })
  assert(h.starts.length === 1 && h.finishedAt !== null, '応答待ちの途中でも抜ける')
}

// ---- 周囲更新の予算 ----
assert(finalStreamBudgetMs(1.5, 33, 33) < 2 && finalStreamBudgetMs(5, 16.7, 16.7) === 5, '30fps以上は通常の予算とほぼ同じ')
assert(finalStreamBudgetMs(1.5, 1_000, 1_000) === STREAM_BUDGET_MAX_MS, '1秒/フレームでも上限40ms')
assert(finalStreamBudgetMs(1.5, 200, 200) === 10, '5fpsではフレームの5%')
assert(finalStreamBudgetMs(1.5, 33, 2_000) < 2, '単発の引っかかりの直後には増やさない')
assert(finalIoGapMs(33, 33) === 0 && finalIoGapMs(200, 200) === 0, '4fps以上では描画の間隔を変えない')
assert(finalIoGapMs(2_000, 33) === 0, '単発の引っかかりでは空けない')
assert(finalIoGapMs(5_000, 5_000) === IO_GAP_MAX_MS, '合間は最大60ms')

// ---- 主因の再現: 描画で埋まったメインスレッドと、段数の多い読み込み ----
{
  /** hops 段の通信（1段 12ms）が終わるまでの時間。受信の続きは合間にしか動かない */
  const chain = (hops: number, frameMs: number, gapMs: (f: number) => number): number => {
    let t = 0
    let left = hops
    let readyAt = 0 // 次の段の返事が届く時刻
    for (;;) {
      t += frameMs // 描画でふさがる
      const end = t + gapMs(frameMs)
      while (readyAt <= Math.max(t, end)) {
        t = Math.max(t, readyAt)
        if (--left === 0) return t
        readyAt = t + 12
      }
      t = end
    }
  }
  const before = chain(20, 1_300, () => 0)
  const after = chain(20, 1_300, (f) => finalIoGapMs(f, f))
  assert(before >= 20 * 1_300, `変更前: 20段の読み込みに20フレーム（${before}ms）`)
  assert(after < before / 4, `変更後: 合間に何段も進む（${after}ms）`)
  assert(chain(20, 33, (f) => finalIoGapMs(f, f)) === chain(20, 33, () => 0), '30fpsでは変わらない')
}
{
  /** 19系統（1系統 1ms）を60秒間に何周できるか */
  const sweeps = (frameMs: number, fixed: boolean): number => {
    let queue = 0
    let since = Infinity
    let n = 0
    for (let t = 0; t < 60_000; t += frameMs) {
      since += fixed ? frameMs : Math.min(frameMs, 100)
      if (since > 500 && queue === 0) {
        queue = 19
        since = 0
      }
      const budget = fixed ? finalStreamBudgetMs(1.5, frameMs, frameMs) : 1.5
      let spent = 0
      while (queue > 0 && (spent === 0 || spent < budget)) {
        spent += 1
        if (--queue === 0) n++
      }
    }
    return n
  }
  const b = sweeps(1_300, false)
  const a = sweeps(1_300, true)
  assert(b <= 5 && a >= 40, `1.3秒/フレームの60秒で巡回 ${b}周 → ${a}周`)
  assert(sweeps(33, true) <= sweeps(33, false) + 5, '30fpsでは巡回の回数がほぼ同じ')
}

// ---- Game.ts とのつなぎ ----
{
  const src = readFileSync(new URL('../apps/client/src/game/Game.ts', import.meta.url), 'utf8')
  const names = src.match(/const FINAL_WORK_NAMES = \[([\s\S]*?)\] as const/)![1].match(/'\w+'/g)!.map((s) => s.slice(1, -1))
  const body = src.match(/private finalLoadingWorkRemaining\(\): number \{([\s\S]*?)\n {2}\}/)![1]
  const rows = body.split('\n').filter((l) => l.includes('w[i++]'))
  assert(rows.length === names.length, `残作業の項目数が一致（${names.length}）`)
  const systems = names.filter((n) => !['deferred', 'firstQueue', 'sweep'].includes(n))
  assert(systems.every((n) => rows[names.indexOf(n)].includes(`this.${n}`)), '名前と並びが一致')
  const expected = [
    'roads', 'terrain', 'buildings', 'props', 'env', 'railway', 'shops', 'parking',
    'facilities', 'autoFacilities', 'poiProps', 'busStops', 'buildingSigns',
    'rooftopBillboards', 'largeFacilities', 'guideSigns', 'parks',
  ]
  assert(systems.length === expected.length && expected.every((n) => systems.includes(n)),
    '案内標識・公園を含む17系統すべてを数えている')
}

console.log('すべて成功')
