/**
 * 最終処理の完了判定・巡回の確認・診断（apps/client/src/game/finalLoading.ts）の検証。
 * 時刻とフレーム時間を外から渡し、正常・低速・再流入・永久待ちを描画なしで再現する。
 *
 * 使い方: node tools/test-r2-claude-loading-tracker.ts
 */
import {
  DIAG_WINDOW_MS,
  FINAL_LOADING_STABLE_FRAME_MAX_MS,
  FINAL_LOADING_STABLE_MS,
  FINAL_LOADING_TIMEOUT_MS,
  FinalLoadingDiagnostics,
  FinalLoadingTracker,
  StreamSweepGate,
} from '../apps/client/src/game/finalLoading.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const NAMES = ['deferred', 'buildings', 'shops']

/** frameMs 間隔で進め、work(t) の内訳を渡す。終わった時刻を返す */
function run(
  frameMs: number | ((t: number) => number),
  work: (t: number) => number[],
  untilMs = 70_000,
): { t: number; tracker: FinalLoadingTracker; diag: FinalLoadingDiagnostics } {
  const start = 5_000 // 0以外から始めても同じになること
  const tracker = new FinalLoadingTracker(start)
  const diag = new FinalLoadingDiagnostics(start, NAMES)
  let t = 0
  while (t < untilMs) {
    const f = typeof frameMs === 'number' ? frameMs : frameMs(t)
    t += f
    const w = work(t)
    const done = tracker.update(start + t, f, w.reduce((a, b) => a + b, 0))
    diag.observe(start + t, f, w, 0, tracker)
    if (done) break
  }
  return { t, tracker, diag }
}

// ---- 基準値を緩めていないこと ----
assert(FINAL_LOADING_TIMEOUT_MS === 60_000, '打ち切りは60秒のまま')
assert(FINAL_LOADING_STABLE_MS === 1_500, '安定の確認は1.5秒のまま')
assert(FINAL_LOADING_STABLE_FRAME_MAX_MS === 50, '重いフレームの下限は50msのまま')

// ---- 正常 ----
{
  const r = run(16.7, (t) => [t < 4_000 ? 3 : 0, t < 5_000 ? 2 : 0, 0])
  assert(!r.tracker.timedOut && r.t >= 6_500 && r.t < 6_600, `60fps: 残作業0の1.5秒後に完了（${r.t.toFixed(0)}ms）`)
  const rep = r.diag.report(r.tracker)
  assert(rep.outcome === 'complete' && rep.stall === null, '診断も完了')
}

// ---- 低速（1フレーム1.4秒） ----
{
  const r = run(1_400, (t) => [0, t < 20_000 ? 5 : 0, 0])
  assert(!r.tracker.timedOut && r.t >= 21_500 && r.t < 25_000, `0.7fps: 早すぎず完了（${r.t}ms）`)
}

// ---- 60秒判定と完了判定の順序 ----
{
  // 58.4秒で0になり、次のフレームが60秒をまたぐ。1.5秒の安定は満たしている
  const tr = new FinalLoadingTracker(0)
  tr.update(57_000, 1_400, 1)
  tr.update(58_400, 1_400, 0)
  assert(tr.update(60_100, 1_700, 0) && !tr.timedOut, '安定を満たしたフレームが60秒をまたいでも正規の完了')
  const tr2 = new FinalLoadingTracker(0)
  tr2.update(58_400, 1_400, 1)
  tr2.update(59_000, 600, 0)
  assert(tr2.update(60_000, 1_000, 0) && tr2.timedOut, '安定が1.5秒に届かなければ60秒で打ち切り')
  const tr3 = new FinalLoadingTracker(0)
  tr3.update(59_000, 1_000, 0)
  assert(tr3.update(61_000, 1_000, 1) && tr3.timedOut, '残作業があれば60秒で打ち切り（完了扱いにしない）')
}

// ---- 3系統の分離 ----
{
  const r = run(100, () => [0, 3, 0]) // 永久待ち
  const rep = r.diag.report(r.tracker)
  assert(r.tracker.timedOut && rep.outcome === 'timeout' && rep.stall === 'work', '残り続ける → work')
  assert(rep.systems[0].name === 'buildings' && rep.systems[0].last === 3, '残した系統が分かる')
  assert(rep.resets.work === 0 && rep.events.length === 0, '一度も0になっていない')
}
{
  const r = run(100, (t) => [0, 0, t % 1_000 < 200 ? 2 : 0]) // 1秒ごとに再投入
  const rep = r.diag.report(r.tracker)
  assert(rep.outcome === 'timeout' && rep.stall === 'reentry', '0になって再投入 → reentry')
  assert(rep.resets.work > 30 && rep.resets.heavy === 0, `再投入の回数（${rep.resets.work}）`)
  assert(rep.events.length === 24 && rep.events[23].detail === 'shops:2', '記録は24件まで、系統名つき')
}
{
  // 残作業は0。1秒ごとに突出して重いフレーム
  let n = 0
  const r = run(() => (++n % 20 === 0 ? 300 : 40), () => [0, 0, 0])
  const rep = r.diag.report(r.tracker)
  assert(rep.outcome === 'timeout' && rep.stall === 'unstable', '0のまま重いフレームが続く → unstable')
  assert(rep.resets.heavy > 30 && rep.resets.work === 0, `重いフレームの回数（${rep.resets.heavy}）`)
}
{
  // 再流入のあと落ち着けば完了する
  const r = run(33, (t) => [0, 0, (t > 3_000 && t < 3_500) || t < 2_000 ? 1 : 0])
  assert(!r.tracker.timedOut && r.t >= 5_000 && r.t < 5_100, `再流入後に改めて1.5秒待って完了（${r.t}ms）`)
}
{
  // 常に遅いだけなら重いフレーム扱いにしない
  const r = run(1_000, () => [0, 0, 0])
  assert(!r.tracker.timedOut && r.t <= 3_000, '一定の低fpsだけでは安定を妨げない')
}

// ---- 記録の大きさと30秒の範囲 ----
{
  const r = run(16.7, () => [1, 0, 0])
  const s = r.diag.recent()
  const span = s[s.length - 1].t - s[0].t
  assert(span <= DIAG_WINDOW_MS && span > DIAG_WINDOW_MS - 600, `60fpsでも直近30秒が残る（${span}ms）`)
  assert(s.length <= 132, `記録は固定長（${s.length}件）`)
  assert(s.every((v, i) => i === 0 || v.t > s[i - 1].t), '古い順に並ぶ')
  assert(JSON.stringify(r.diag.report(r.tracker)).length < 20_000, 'JSONにしても20KB未満')
}
{
  const r = run(1_400, () => [1, 0, 0])
  assert(r.diag.recent().length >= 20, '低fpsでは全フレームが残る')
}

// ---- 部品を追加した直後の「見かけの0」 ----
{
  const g = new StreamSweepGate()
  assert(g.pendingWork === 0, '最初は残りなし')
  g.require()
  assert(g.pendingWork === 1, '部品を追加したら巡回が終わるまで残り1')
  g.begin()
  g.finish()
  assert(g.pendingWork === 0, '追加後に始めた巡回が終われば0')
  g.begin()
  g.require() // 巡回の途中で追加
  g.finish()
  assert(g.pendingWork === 1, '途中で追加した分は、その巡回では済んだことにしない')
  g.begin()
  g.finish()
  assert(g.pendingWork === 0, '次の巡回で0になる')
}

console.log('すべて成功')
