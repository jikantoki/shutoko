import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RollingFrameStats } from '../../../../apps/client/src/game/frameStats.ts'
import { audioAnalysis, logFindings, maskText, physicsFindings, qualityFindings } from '../diagnostics.mjs'
import { gameLow1Series, longFrames, summarizeFrames } from '../frameAnalysis.mjs'
import { classifyLoading, parseStages } from '../loadingAnalysis.mjs'
import { analyzeStages, analyzeVisits, heapFloor, trend } from '../memoryAnalysis.mjs'
import { FRAME_FIELDS } from '../probe.mjs'

const frame = (o) => FRAME_FIELDS.map((k) => o[k] ?? null)
const series = (dts, extra = {}) => { let t = 0; return dts.map((dt) => { t += dt; return frame({ t, dt, gameTime: t / 1000, ...extra }) }) }

test('1% LOW はゲーム内の frameStats.ts と同じ値になる', () => {
  const dts = Array.from({ length: 900 }, (_, i) => (i % 97 === 0 ? 48 : i % 251 === 0 ? 400 : 10 + (i % 5)))
  const game = new RollingFrameStats()
  let t = 0
  const times = dts.map((dt) => { t += dt; game.push(t, dt); return t })
  const mine = gameLow1Series(times, dts, 0)
  assert.ok(Math.abs(mine.at(-1).fps - game.low1Fps(t)) < 0.01, `${mine.at(-1).fps} / ${game.low1Fps(t)}`)
})

test('長い停止を集計から黙って外さない', () => {
  const s = summarizeFrames(series([...Array(500).fill(10), 1200]))
  assert.equal(s.max, 1200)
  assert.equal(s.over['1000'], 1)
  assert.equal(s.game.excludedOver250, 1)
  assert.ok(s.low1Fps < 5 && s.game.low1Fps === 100)
})

test('標本が足りない値は 0 ではなく null', () => {
  assert.equal(summarizeFrames([]).frames, 0)
  const s = summarizeFrames(series(Array(50).fill(16)))
  assert.equal(s.low01Fps, null)
  assert.equal(s.gpu.median, null)
})

test('長いフレームに直前の出来事と主因の目安が付く', () => {
  const rows = [frame({ t: 1000, dt: 16, cpu: 3, render: 2 }), frame({ t: 1300, dt: 300, cpu: 250, render: 5, stream: 240 })]
  const [l] = longFrames(rows, { events: [{ t: 1100, kind: 'memory-stage', detail: '0 → 1' }], resources: [{ t: 900, ms: 150, path: '/data/x.bin' }] })
  assert.equal(l.cause, '周囲の読み込み')
  assert.deepEqual(l.events, ['memory-stage: 0 → 1'])
  assert.deepEqual(l.requests, ['/data/x.bin'])
})

const ok = { crashed: false, contextLost: false, onAccountPage: false, loadingGone: true, essentialFailures: [], reportOutcome: 'complete', framesBefore: 3, framesAfter: 90, blank: false, controllable: true }
test('起動の結末を7種類以上に分ける', () => {
  const kind = (o) => classifyLoading({ ...ok, ...o }).kind
  assert.equal(kind({}), 'complete')
  assert.equal(kind({ reportOutcome: 'timeout' }), 'timeout60')
  assert.equal(kind({ crashed: true }), 'browser-crash')
  assert.equal(kind({ blank: true }), 'blank-screen')
  assert.equal(kind({ contextLost: true }), 'blank-screen')
  assert.equal(kind({ framesAfter: 3 }), 'render-stalled')
  assert.equal(kind({ controllable: false }), 'not-controllable')
  assert.equal(kind({ loadingGone: false, startError: '読み込みに失敗しました' }), 'init-failed')
  assert.equal(kind({ loadingGone: false, essentialFailures: ['/data/road/tiles/coarse.bin'] }), 'network-error')
})
test('読み込み表示が消えただけでは完了にしない', () => {
  assert.notEqual(classifyLoading({ ...ok, reportOutcome: null, consoleOutcome: null }).kind, 'complete')
})
test('読み込みログの段階を読む', () => {
  const s = parseStages([{ t: 5000, text: '[読み込み] networkFetch: 1581ms' }, { t: 9000, text: '[読み込み] シェーダー事前コンパイル: 30000ms（タイムアウト、描画しながら続けます）' }])
  assert.deepEqual(s.networkFetch, { ms: 1581, endAt: 5000 })
  assert.equal(s.shaderCompile.timedOut, true)
})

test('GCの上下を漏れとみなさず、底が上がり続けるときだけ増加とみる', () => {
  const saw = (leak) => Array.from({ length: 160 }, (_, i) => ({ t: i * 1000, heap: (500 + (i % 10) * 20 + i * leak) * 1048576 }))
  assert.ok(Math.abs(trend(heapFloor(saw(0))).growth) < 1)
  assert.ok(trend(heapFloor(saw(1))).growth > 100)
})
test('同じ地点へ戻るたびの増加を見つけ、取得できない値は判定しない', () => {
  const v = (g) => Array.from({ length: 7 }, (_, i) => ({ t: i * 60000, heapMb: null, geometries: 1000 + i * g, textures: 200, programs: 90, workers: 2, audioLive: null }))
  assert.equal(analyzeVisits(v(80)).geometries.verdict, 'WARN')
  assert.equal(analyzeVisits(v(0)).geometries.verdict, 'PASS')
  assert.equal(analyzeVisits(v(0)).heapMb.verdict, 'INCONCLUSIVE')
})
test('劣化段階の回復までの時間と、戻らない場合を分ける', () => {
  const s = (list) => list.map((memoryStage, i) => ({ t: i * 1000, memoryStage }))
  assert.equal(analyzeStages(s([0, 0, 2, 2, 1, 0])).recoveryMs, 3000)
  assert.equal(analyzeStages(s([0, 4, 4, 4])).recoveryMs, null)
})
test('解像度 1.0 → 0.53 と劣化段階4を回帰候補にする', () => {
  const sample = (scale, memoryStage) => ({ t: 0, scale, memoryStage, pixelRatio: 1, dynScale: 1, quality: '高', width: 1920, height: 1080, waterQuality: 2, waterReflection: false, buildingRadius: 2000 })
  const { findings } = qualityFindings([sample(1, 0), sample(0.53, 4)], 'high', { minResolutionScale: 0.75, maxMemoryStage: 0 })
  const ids = findings.map((f) => f.id)
  for (const id of ['quality-resolution', 'quality-memory-stage', 'quality-radius', 'quality-water']) assert.ok(ids.includes(id), id)
})

test('物理の異常: 衝突による回転は数えない', () => {
  const f = physicsFindings([{ t: 1, kind: 'spin', impact: true }, { t: 2, kind: 'teleport', value: 90 }], [])
  assert.deepEqual(f.map((x) => x.id), ['physics-teleport'])
})
test('音響: 持続する単音を発振の疑い、動かない出力を計測不能とする', () => {
  const row = (i, o) => ({ t: i * 250, state: 'running', peak: 0.2, rms: 0.05, clip: 0, bad: 0, toneHz: 200, toneDb: -12, tunnel: 0, ...o })
  const tone = audioAnalysis(Array.from({ length: 20 }, (_, i) => row(i, i > 5 ? { peak: 0.9, toneHz: 640, toneDb: -0.4 } : {})), null)
  assert.ok(tone.findings.some((f) => f.id === 'audio-oscillation'))
  assert.equal(audioAnalysis([{ t: 0, state: 'suspended', peak: null }], null).available, false)
})
test('トンネルを出たあとの音の残りを見つける', () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({ t: i * 250, state: 'running', clip: 0, bad: 0, toneHz: 100, toneDb: -10, tunnel: i >= 30 && i < 70 ? 1 : 0, peak: 0.3, rms: i >= 70 ? 0.3 : 0.05 }))
  assert.ok(audioAnalysis(rows, null).findings.some((f) => f.id === 'audio-tunnel-residue'))
})
test('交通なしの設定で Worker が止まるのは、ゲームの不具合に数えない', () => {
  const base = { console: [], errors: [{ t: 1, kind: 'worker', text: 'x' }], totals: null, failedRequests: [], serverErrors: { '404 /data/road/network.bin': 1 } }
  assert.equal(logFindings({ ...base, trafficMode: 'none' }).some((f) => f.severity === 'FAIL' || f.severity === 'WARN'), false)
  assert.equal(logFindings({ ...base, trafficMode: 'full' }).some((f) => f.severity === 'FAIL'), true)
})
test('ログから認証情報・個人情報を消す', () => {
  const s = maskText('Bearer abc.def token=xyz123 a@b.co https://x.test/p?token=1 C:\\Users\\taro\\a "password":"hunter2"')
  for (const bad of ['abc.def', 'xyz123', 'a@b.co', '?token', 'taro', 'hunter2']) assert.ok(!s.includes(bad), `${bad}: ${s}`)
})
test('音の計算の発散を、ただの音割れと分けて不合格にする', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ t: i * 250, state: 'running', clip: i > 15 ? 0.9 : 0, bad: i > 25 ? 4096 : 0, toneHz: 1900, toneDb: -2, tunnel: i > 10 ? 1 : 0, peak: i > 15 ? 10 ** (i - 14) : 0.2, rms: 0.05 }))
  const f = audioAnalysis(rows, null).findings
  assert.deepEqual(f.map((x) => [x.id, x.severity]), [['audio-diverge', 'FAIL'], ['audio-nan', 'FAIL']])
})
test('道路の上なのに路面が無い・地面に埋まる状態を候補に挙げ、掘割は挙げない', () => {
  const s = (o) => Array.from({ length: 3 }, (_, i) => ({ t: i * 1000, x: 0, z: 0, onRoad: true, finalActive: false, roadGap: 0, inTunnelEdge: false, onBridge: false, roadKind: 'tertiary', roadDrawn: true, groundGap: 0, ...o }))
  assert.deepEqual(physicsFindings([], s({ roadDrawn: false })).map((f) => f.id), ['road-not-drawn'])
  assert.deepEqual(physicsFindings([], s({ groundGap: -0.77 })).map((f) => f.id), ['ground-above-road'])
  assert.deepEqual(physicsFindings([], s({ groundGap: -6 })), [])
  assert.deepEqual(physicsFindings([], s({ roadDrawn: null, groundGap: null })), [])
})
test('停止中に流された距離が1mを超えたら不合格にする', () => {
  const f = physicsFindings([{ t: 1, kind: 'drift', value: 58.2 }, { t: 9, kind: 'drift', value: 0.3 }], [])
  assert.equal(f.length, 1)
  assert.match(f[0].message, /58\.2m/)
})
test('音量の上限に張り付いた音を見つけ、壊れたあと戻ったかを書き分ける', () => {
  const row = (i, o) => ({ t: i * 400, state: 'running', peak: 0.2, rms: 0.06, clip: 0, bad: 0, toneHz: 54, toneDb: -5, tunnel: 1, ...o })
  const rows = Array.from({ length: 40 }, (_, i) => row(i, i > 9 && i < 30 ? { peak: 0.945, rms: 0.944, toneHz: 1227, toneDb: -3.5 } : i === 30 ? { peak: 0, rms: 0, bad: 4096 } : {}))
  const f = audioAnalysis(rows, null).findings
  assert.ok(f.some((x) => x.id === 'audio-saturated' && x.severity === 'FAIL'))
  assert.match(f.find((x) => x.id === 'audio-nan').message, /音は戻った/)
  assert.ok(!audioAnalysis(rows.slice(0, 9), null).findings.length)
})
