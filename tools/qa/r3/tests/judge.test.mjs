import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkConditions, compareResults, verdictOf } from '../comparison.mjs'
import { EXIT, UsageError, buildConfig, listPresets, parseDuration } from '../config.mjs'
import { isSoftwareRenderer } from '../environment.mjs'
import { redact } from '../report.mjs'
import { exitCode, judge } from '../regression.mjs'
import { ROUTES } from '../routes.mjs'
import { barelyMoved } from '../scenario.mjs'
import { SCENARIOS } from '../run.mjs'

const env = { platform: 'win32', env: {} }
test('全プリセットが読め、存在するシナリオだけを指している', () => {
  for (const p of listPresets()) for (const s of buildConfig(['--preset', p], env).scenarios) assert.ok(SCENARIOS.some((x) => x.id === s), `${p}: ${s}`)
  for (const p of ['smoke', 'standard', 'graphics', 'performance', 'memory', 'full']) assert.ok(listPresets().includes(p))
})
test('指定の誤りを黙って無視しない', () => {
  for (const a of [['--qualty', 'high'], ['--quality', 'best'], ['--viewport', 'big'], ['--threshold', 'x=1'], ['--preset', '../x'], ['--duration', 'long'], ['--runs']]) assert.throws(() => buildConfig(a, env), UsageError, a.join(' '))
  assert.equal(parseDuration('1h'), 60)
  assert.equal(buildConfig(['--threshold', 'minLow1Fps=45'], env).thresholds.minLow1Fps, 45)
})
test('Windows では画面のある窓、画面の無い Linux ではヘッドレス', () => {
  assert.equal(buildConfig([], env).headless, false)
  assert.equal(buildConfig([], { platform: 'linux', env: {} }).headless, true)
})
test('ソフトウェア描画を見分け、不明を実GPU扱いしない', () => {
  assert.equal(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)'), true)
  assert.equal(isSoftwareRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)'), true)
  assert.equal(isSoftwareRenderer('ANGLE (NVIDIA, NVIDIA GeForce GTX 1080 Direct3D11 vs_5_0 ps_5_0, D3D11)'), false)
  assert.equal(isSoftwareRenderer(null), null)
})

const cfg = buildConfig([], env)
const seg = (fps) => ({ name: 'drive-c1', kind: 'drive', metrics: { avgFps: fps, low1Fps: fps * 0.7, maxMs: 40, longTasksPerMin: 1 } })
const session = (o = {}) => ({ id: 'main', boots: [], shots: [], findings: [], audio: { available: true, findings: [], tunnels: [] }, segments: [seg(20)], ...o })
const run = (browser, o = {}) => judge({ cfg, browser, sessions: [session(o)], scenarios: [{ id: 'drive', title: '走行', status: 'done' }], unit: [], images: null })
test('同じ遅さでも、実GPUなら不合格、ソフトウェア描画なら未判定', () => {
  assert.equal(run({ softwareRendering: false }).verdict, 'FAIL')
  const soft = run({ softwareRendering: true })
  assert.equal(soft.verdict, 'PASS')
  assert.equal(soft.performanceJudged, false)
  assert.ok(soft.checks.filter((c) => c.group === '性能').every((c) => c.verdict === 'SKIP'))
  assert.equal(run({ softwareRendering: null }).performanceJudged, false)
})
test('実行できなかったものを合格にしない', () => {
  const j = judge({ cfg, browser: { softwareRendering: false }, sessions: [], scenarios: [{ id: 'a', title: 'a', status: 'skip', reason: 'x' }], unit: [], images: null })
  assert.equal(j.verdict, 'INCONCLUSIVE')
  assert.equal(judge({ cfg, browser: null, sessions: [], scenarios: [{ id: 'a', title: 'a', status: 'env', reason: 'x' }], unit: [], images: null }).verdict, 'INCONCLUSIVE')
})
test('終了コード', () => {
  assert.deepEqual(['PASS', 'WARN', 'FAIL', 'INCONCLUSIVE'].map((v) => exitCode(v)), [0, 0, EXIT.FAIL, EXIT.INCONCLUSIVE])
  assert.equal(exitCode('WARN', { strict: true }), EXIT.WARN_STRICT)
})

const v = (median, min = median, max = median, n = 3) => ({ median, min, max, n })
test('ばらつきの範囲の差を改善・悪化と言わない', () => {
  assert.equal(verdictOf(v(60, 50, 66), v(64, 58, 70), 1).verdict, 'ばらつきの範囲')
  assert.equal(verdictOf(v(60, 59, 61), v(45, 44, 46), 1).verdict, '悪化')
  assert.match(verdictOf(v(60, 60, 60, 1), v(45, 45, 45, 1), 1).verdict, /1回・参考/)
  assert.equal(verdictOf(null, v(1), 1).verdict, '測定なし')
})
const result = (fps, scale, renderer = 'GTX', o = {}) => ({
  git: { sha: 'a' }, performanceJudged: true, counts: { FAIL: 0 }, scenarios: [], findings: [], boots: [], roadData: 'r', browser: { renderer, version: '1' }, host: { os: 'w', cpu: 'c' }, config: { ...cfg },
  sessions: [{ rss: null, segments: [{ name: 'drive-c1', kind: 'drive', metrics: { avgFps: fps, scale, memoryStage: 0, buildings: 100, mob: 30 } }] }], ...o,
})
test('解像度を落としてfpsが上がっても、改善とみなさない注意を出す', () => {
  const c = compareResults([result(50, 1)], [result(90, 0.53)])
  assert.match(c.cautions[0], /内部解像度/)
})
test('GPUが違えば比較不能', () => {
  assert.equal(compareResults([result(50, 1)], [result(50, 1, 'SwiftShader')]).comparable, false)
  assert.deepEqual(checkConditions([result(50, 1)], [result(50, 1)]), [])
})
test('認証情報をレポートに残さない', () => assert.equal(redact('x qa-secret-token y', ['qa-secret-token']), 'x *** y'))
test('ルートの番号に重複がなく、代表6分類がそろう', () => {
  assert.equal(new Set(ROUTES.map((r) => r.id)).size, ROUTES.length)
  assert.deepEqual(ROUTES.filter((r) => r.representative).map((r) => r.category).sort(), ['密集市街地', '首都高高速走行', 'トンネル進入退出', '湾岸・水面反射', '一般住宅街', '公園周辺'].sort())
})
test('進めなかった走行を合格にしない', () => {
  for (const result of ['no-move', 'refused', 'wall-limit']) {
    const c = judge({ cfg, browser: { softwareRendering: false }, sessions: [], scenarios: [{ id: 'drive', title: '走行', status: 'done', drives: [{ route: 'c1', result, reason: 'x' }] }], unit: [], images: null })
    assert.equal(c.checks.find((x) => x.id === 'scenario-drive').verdict, 'INCONCLUSIVE')
  }
})
test('渋滞で少しだけ動いた走行は、走れたと数えない', () => {
  assert.equal(barelyMoved(9, 20), true)
  assert.equal(barelyMoved(103, 25), false)
})
