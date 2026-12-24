/**
 * R2 独立計測（tools/qa/r2/lib.mjs）の合成テスト。
 * 実ブラウザなしで、最終処理判定（完了/60秒打ち切り/観測上限/判定材料不足）、
 * マスク、同条件チェック、変更前後比較、コールド/ウォーム集計、
 * パーセンタイル、終了コードを確認する。
 *
 * 使い方: node tools/test-r2-muse-qa-lib.ts
 */
// @ts-expect-error 型定義のない .mjs をそのまま読む
import {
  aggregateRuns,
  checkConditions,
  classifyOutcome,
  compareRuns,
  exitCodeForStatus,
  extractRuns,
  maskText,
  parseFinalLoadingConsole,
  sanitizeUrl,
  summarizeFrameTimes,
  totalWork,
  workBreakdown,
  worstExitCode,
} from './qa/r2/lib.mjs'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

const baseConditions = {
  scenario: 'stop',
  quality: 'low',
  hour: 12,
  weather: 'clear',
  viewport: { width: 848, height: 480 },
  cache: 'cold',
  locationNote: 'spawn:808,0,-2159,0',
  spawnPos: { x: 808, z: -2159 },
  serverNote: 'wide-area',
  dataNote: 'prod-data',
  trafficNote: '1580',
  webglRenderer: 'SwiftShader',
  revision: 'aaa',
}

function syntheticRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: 'synthetic',
    conditions: { ...baseConditions },
    firstDisplayMs: 5000,
    loadCompleteMs: 8000,
    loadComplete: true,
    observationTimedOut: false,
    contextLost: false,
    pageErrors: [],
    counts: { consoleErrors: 0, consoleWarnings: 0, webglErrors: 0, pageErrors: 0 },
    network: { requests: 100, totalBytes: 10_000_000 },
    frames: summarizeFrameTimes(Array(600).fill(16.7)),
    timeline: {
      samples: [
        { tMs: 8000, finalLoadingActive: true, work: { deferred: 5, buildings: 10, railway: 1 }, heapUsed: 100 },
        { tMs: 20000, finalLoadingActive: true, work: { deferred: 0, buildings: 0, railway: 0 }, heapUsed: 200 },
        { tMs: 22000, finalLoadingActive: false, work: { deferred: 0, buildings: 0, railway: 0 }, heapUsed: 210 },
      ],
      console: [{ tMs: 22000, type: 'info', text: '[読み込み] 最終処理が完了しました' }],
      longTasks: [{ startMs: 9000, durationMs: 120 }],
    },
    ...overrides,
  }
}

// コンソール文言の判定（Game.ts の実文言）
{
  assert(parseFinalLoadingConsole('[読み込み] 最終処理が完了しました')?.kind === 'completed', '完了文言')
  const t = parseFinalLoadingConsole(
    '[読み込み] 最終処理は60秒で打ち切りました（残作業11件。読み込み自体は裏で続けます）',
  )
  assert(t?.kind === 'timeout' && t.remaining === 11, '打ち切り文言と残件数')
  assert(parseFinalLoadingConsole('関係ないログ') === null, '無関係なログは null')
}

// 正規完了は completed、60秒打ち切りは timeout（成功扱いしない）
{
  const done = classifyOutcome(syntheticRun())
  assert(done.status === 'completed' && done.finalLoadingMs === 22000, '正規完了の判定')
  assert(exitCodeForStatus(done.status) === 0, 'completed の終了コードは 0')

  const timedOut = syntheticRun({
    timeline: {
      samples: [
        { tMs: 8000, finalLoadingActive: true, work: { deferred: 3, shops: 8 }, heapUsed: 100 },
        { tMs: 68000, finalLoadingActive: false, work: { deferred: 3, shops: 8 }, heapUsed: 300 },
      ],
      console: [
        {
          tMs: 68000,
          type: 'info',
          text: '[読み込み] 最終処理は60秒で打ち切りました（残作業11件。読み込み自体は裏で続けます）',
        },
      ],
      longTasks: [],
    },
  })
  const out = classifyOutcome(timedOut)
  assert(out.status === 'timeout' && out.remainingAtEnd === 11, '打ち切りは timeout で残11件')
  assert(exitCodeForStatus(out.status) === 2, 'timeout の終了コードは 2（成功ではない）')
}

// コンソールが無くても active→inactive 遷移と残作業で判定する
{
  const noConsole = syntheticRun({
    timeline: {
      samples: [
        { tMs: 8000, finalLoadingActive: true, work: { deferred: 2 }, heapUsed: 1 },
        { tMs: 68000, finalLoadingActive: false, work: { deferred: 2 }, heapUsed: 1 },
      ],
      console: [],
      longTasks: [],
    },
  })
  const out = classifyOutcome(noConsole)
  assert(out.status === 'timeout' && out.source === 'sample-transition', '遷移判定でも残件ありは timeout')
}

// 観測上限・判定材料不足・起動失敗はそれぞれ区別する
{
  const obs = syntheticRun({ observationTimedOut: true, timeline: { samples: [], console: [], longTasks: [] } })
  assert(classifyOutcome(obs).status === 'timeout', '観測上限は timeout')
  const inc = syntheticRun({ timeline: { samples: [], console: [], longTasks: [] } })
  assert(classifyOutcome(inc).status === 'incomplete', '材料不足は incomplete（成功ではない）')
  const err = syntheticRun({ loadComplete: false, timeline: { samples: [], console: [], longTasks: [] } })
  assert(classifyOutcome(err).status === 'error', '読み込み未完了は error')
  assert(worstExitCode([syntheticRun(), obs]) === 2, 'timeout が1つ混ざれば全体も成功にしない')
  assert(worstExitCode([syntheticRun(), err]) === 1, 'error が最優先')
}

// 未取得（null）と 0 の区別
{
  assert(totalWork({ deferred: null, roads: null }) === null, '全系統未取得は null（0 ではない）')
  assert(totalWork({ deferred: 0, roads: 0 }) === 0, '取得できて0なら 0')
  const bd = workBreakdown(syntheticRun())
  assert(bd.buildings.max === 10 && bd.buildings.last === 0, '系統別 max/last')
  assert(bd.buildings.lastNonZeroAtMs === 8000, '系統別 lastNonZeroAtMs')
  assert(bd.terrain.last === null && bd.terrain.max === null, '未取得系統は null のまま')
  assert(typeof bd.railway.unit === 'string' && bd.railway.unit.includes('二値'), '単位を保持する')
}

// マスクと URL サニタイズ
{
  const masked = maskText('token=abc123 user@example.com Bearer xyz987 ' + 'a'.repeat(60))
  assert(!masked.includes('abc123') && !masked.includes('example.com') && !masked.includes('xyz987'), '認証情報・メールを伏せる')
  assert(maskText('x'.repeat(1000)).length <= 301, '長さ制限')
  assert(
    sanitizeUrl('https://example.com/data/road.bin?token=secret#frag') === 'https://example.com/data/road.bin',
    'URL はクエリ・フラグメントを落とす',
  )
}

// 同条件チェック（一致・不一致・未記録）
{
  const a = syntheticRun()
  const b = syntheticRun()
  assert(checkConditions(a, b).sameConditions, '同条件なら一致')
  const c = syntheticRun({ conditions: { ...baseConditions, quality: 'high', hour: 18 } })
  const diff = checkConditions(a, c)
  assert(!diff.sameConditions && diff.mismatches.length === 2, '画質・時刻の不一致を検出')
  const d = syntheticRun({ conditions: { ...baseConditions, serverNote: null } })
  const unknown = checkConditions(a, d)
  assert(!unknown.sameConditions && unknown.unknowns.includes('serverNote'), '未記録は一致と言わない')
}

// 変更前後比較（差と未測定）
{
  const before = syntheticRun()
  const after = syntheticRun({
    conditions: { ...baseConditions, revision: 'bbb' },
    firstDisplayMs: 4000,
    frames: summarizeFrameTimes(Array(600).fill(33.4)),
    network: { requests: 90, totalBytes: null },
  })
  const cmp = compareRuns(before, after)
  assert(cmp.metrics.firstDisplayMs.diff === -1000, '初回表示の差')
  assert(cmp.metrics.frameP95Ms.diff > 16, 'フレーム p95 の差')
  assert(cmp.metrics.networkBytes.diff === null, '未測定が混ざる指標は差を出さない')
  assert(cmp.work.buildings.beforeMax === 10, '残件内訳の比較')
  assert(cmp.status.before === 'completed' && cmp.status.after === 'completed', 'status の比較')
}

// コールド/ウォーム集計（中央値と status 件数）
{
  const mk = (cache: string, firstDisplayMs: number, timedOut: boolean) =>
    syntheticRun({
      conditions: { ...baseConditions, cache },
      firstDisplayMs,
      timeline: {
        samples: [],
        console: timedOut
          ? [{ tMs: 68000, type: 'info', text: '[読み込み] 最終処理は60秒で打ち切りました（残作業3件）' }]
          : [{ tMs: 22000, type: 'info', text: '[読み込み] 最終処理が完了しました' }],
        longTasks: [],
      },
    })
  const agg = aggregateRuns([
    mk('cold', 6000, false),
    mk('cold', 5000, false),
    mk('cold', 7000, true),
    mk('warm', 3000, false),
    mk('warm', 3200, false),
    mk('warm', 2800, false),
  ])
  assert(agg['cold/stop'].runs === 3 && agg['cold/stop'].medians.firstDisplayMs === 6000, 'コールド中央値')
  assert(agg['cold/stop'].statusCounts.timeout === 1, 'timeout 件数を残す')
  assert(agg['warm/stop'].medians.firstDisplayMs === 3000, 'ウォーム中央値')
}

// パーセンタイル（既存 stats.mjs の再利用）
{
  const frames = [...Array(950).fill(10), ...Array(50).fill(100)]
  const s = summarizeFrameTimes(frames)
  assert(s.p95Ms === 10 && s.p99Ms === 100, `p95/p99（${s.p95Ms}/${s.p99Ms}）`)
  assert(summarizeFrameTimes([]).p95Ms === null, 'サンプルなしは null')
}

// 結果ファイル形式の取り出し
{
  assert(extractRuns({ runs: [1, 2] }).length === 2, '{runs} 形式')
  assert(extractRuns({ label: 'x' }).length === 1, '単体形式')
  assert(extractRuns(null).length === 0, 'null は空')
}

console.log('全て合格')
