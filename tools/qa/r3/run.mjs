#!/usr/bin/env node
/**
 * 自動ゲームQA。環境確認 → ビルド → サーバー → ブラウザ → シナリオ → 判定 → レポートを1回で行う。
 *
 *   npm run qa:game                                  短時間の起動確認（smoke）
 *   npm run qa:game -- --preset standard --quality high --viewport 1920x1080
 *   npm run qa:game -- --help
 *
 * 詳しい使い方と結果の読み方: docs/r3-claude-automated-qa.md
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildCurrent, ensureDeps } from './build.mjs'
import { EXIT, UsageError, buildConfig, listPresets, loadPreset } from './config.mjs'
import { maskText } from './diagnostics.mjs'
import { browserInfo, browserRss, hostInfo } from './environment.mjs'
import { openBrowser, removeProfile } from './browser.mjs'
import { compareShots } from './comparison.mjs'
import { aggregate, analyzeSession, bootMetrics, scenarioFindings } from './metrics.mjs'
import { hasRoadData, regionalNetworkFile, roadDataHash } from './network.mjs'
import { BASELINE_DIR, CACHE_DIR, DATA_DIR, RESULTS_DIR, WORK_DIR } from './paths.mjs'
import { exitCode, judge, runUnitTests } from './regression.mjs'
import { writeReports } from './report.mjs'
import { ROUTES, REPRESENTATIVE, loadResolvedRoutes, resolveAll, routeById } from './routes.mjs'
import { CrashError, Session, UnsupportedError } from './scenario.mjs'
import { startServer } from './server.mjs'
import basic from './scenarios/basic.mjs'
import drive from './scenarios/drive.mjs'
import graphics from './scenarios/graphics.mjs'
import memory from './scenarios/memory.mjs'

export const SCENARIOS = [...basic, ...drive, ...graphics, ...memory]
const ORDER = ['main', 'warm', 'images', 'memory']

export function usage() {
  return `使い方: npm run qa:game -- [オプション]

プリセット（--preset）
${listPresets().map((p) => `  ${p.padEnd(12)} ${loadPreset(p).title}`).join('\n')}

よく使うオプション
  --quality low|mid|high|ultra   画質
  --viewport 1920x1080           画面の大きさ
  --routes urban,c1              走るルート（既定は代表6ルート。all で全部）
  --drive-sec 120                1ルートの走行時間（ゲーム内の秒）
  --duration 10m|30m|60m         メモリ検証の長さ
  --runs 3                       走行の反復回数（中央値とばらつきを出す）
  --hour 21 --weather rain       時刻・天候
  --browser chrome|msedge        ブラウザ
  --gpu hardware|software        実GPUを必須にする／ソフトウェア描画で動かす
  --cloud                        GPUの無い環境向けの軽い設定（速さは判定しない）
  --render-scale 0.5             3D描画の解像度（ゲームの設定「レンダリング解像度」）
  --no-vsync                     垂直同期を切って、上限を超えた余力も見る
  --traffic regional|full|none   ほかの車（既定は測定範囲だけの道路で動かす）
  --save-baseline 名前           この結果を基準として保存
  --baseline 名前                基準と画像・数値を比べる
  --threshold 名前=値            判定の基準を変える（例: minLow1Fps=45）
  --scenarios boot,drive         シナリオを直接選ぶ
  --inline-images                画像を1つのHTMLへ埋め込む
  --strict                       WARN でも終了コードを0以外にする
  --list                         シナリオとルートの一覧

終了コード: 0=合格 1=ゲームの不具合 2=判定できない項目あり 3=環境の不足 4=指定の誤り 5=警告あり（--strict）`
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')

export async function runQa(cfg, build, { log = console.log } = {}) {
  const startedAt = new Date()
  const out = cfg.out ? resolve(cfg.out) : join(RESULTS_DIR, `${stamp()}-${cfg.preset}-${(build.git.sha ?? 'nogit').slice(0, 9)}${cfg.label ? `-${cfg.label.replace(/[^\w.-]/g, '_')}` : ''}`)
  mkdirSync(join(out, 'shots'), { recursive: true })
  // 道路データはゲームの一部。無ければ走れない
  if (!hasRoadData()) throw Object.assign(new Error(`地図データがありません（${DATA_DIR}）。リポジトリを完全に取得してください`), { environment: true })
  const wanted = cfg.scenarios.map((id) => SCENARIOS.find((s) => s.id === id) ?? (() => { throw new UsageError(`シナリオ ${id} はありません（${SCENARIOS.map((s) => s.id).join(', ')}）`) })())
  const roadHash = roadDataHash()
  const ids = cfg.routes?.includes('all') ? ROUTES.map((r) => r.id) : cfg.routes ?? REPRESENTATIVE
  for (const id of ids) if (!ROUTES.some((r) => r.id === id)) throw new UsageError(`ルート ${id} はありません（${ROUTES.map((r) => r.id).join(', ')}）`)
  let resolved = loadResolvedRoutes(roadHash)
  if (!resolved) {
    log('道路データが変わったので、ルートを解決し直しています…（数分）')
    resolved = (await resolveAll()).routes
  }
  const route = (id) => routeById(id, resolved)
  const routes = ids.map(route).filter(Boolean)
  const routeErrors = ids.filter((id) => !route(id)).map((id) => ({ id, reason: resolved[id]?.reason ?? '解決結果がない' }))
  if (!routes.length) throw new Error('走れるルートがありません')
  const needsAll = cfg.scenarios.includes('drive-all')
  const otherRoutes = needsAll ? ROUTES.map((r) => route(r.id)).filter((r) => r && !ids.includes(r.id)) : []

  const traffic = { mode: cfg.traffic }
  if (cfg.traffic === 'regional') {
    log('測定範囲の交通データを用意しています…')
    const near = [...routes, ...otherRoutes].flatMap((r) => [{ x: r.start.x, z: r.start.z, radius: 2500 }, { x: r.end.x, z: r.end.z, radius: 2500 }])
    traffic.networkFile = regionalNetworkFile(near, CACHE_DIR)
  }
  const server = await startServer({ dist: build.dist, dataDir: DATA_DIR, seed: cfg.seed, traffic })
  const sessions = []
  const records = []
  let current = null
  let warmProfile = null
  let browser = null
  // Ctrl+C でも、自分で開いたブラウザとサーバーは閉じる
  const onSignal = () => { log('中断します…'); Promise.race([current?.close(), new Promise((r) => setTimeout(r, 5000))]).finally(() => process.exit(130)) }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  try {
    const probe = await openBrowser(cfg)
    try { browser = await browserInfo(probe.context, server.url) } finally { await probe.context.close().catch(() => {}); removeProfile(probe.dir) }
    browser.name = probe.browserName
    log(`描画: ${browser.renderer ?? '不明'}${browser.softwareRendering ? '（ソフトウェア描画。速さは実機の参考にならない）' : ''}`)
    if (!browser.webgl2) throw Object.assign(new Error('このブラウザでは WebGL2 が使えません'), { environment: true })
    if (cfg.gpu === 'hardware' && browser.softwareRendering !== false) throw Object.assign(new Error(`実GPUで描画できていません（${browser.renderer}）。ブラウザのハードウェアアクセラレーションとドライバーを確認してください`), { environment: true })

    const ctx = { cfg, log, routes, otherRoutes, first: routes[0], route }
    for (const group of ORDER) {
      const list = wanted.filter((s) => s.session === group)
      if (!list.length) continue
      const s = (current = new Session(cfg, server, { dir: out, log, name: group }))
      const statuses0 = JSON.stringify(server.state.statuses)
      server.state.statuses = {}
      let bootError = null
      try {
        const warm = group === 'warm'
        // ウォームは、直前に同じプロファイルで1回起動していることが条件
        if (warm && !warmProfile) {
          const prep = (current = new Session(cfg, server, { dir: out, log, name: 'warm-prepare' }))
          await prep.open()
          await prep.boot({ start: routes[0].start, checkControl: false })
          warmProfile = prep.profile
          await prep.close({ keepProfile: true })
          current = s
        }
        await s.open({ profile: warm ? warmProfile : null })
        const cloudy = group === 'images' || cfg.weather !== 'clear' || list.some((x) => x.id === 'memory-weather')
        await s.boot({ cache: warm ? 'warm' : 'cold', start: routes[0].start, settings: { alwaysClear: !cloudy, ...(group === 'images' ? { showStats: false } : {}) } })
        if (s.usable && cloudy) await s.setConditions({ hour: cfg.hour, weather: cfg.weather })
      } catch (e) {
        bootError = e
        log(`  準備に失敗: ${maskText(e.message, 300)}`)
      }
      for (const def of list) {
        const rec = { id: def.id, title: def.title, session: group, status: 'done', startedAt: new Date().toISOString() }
        records.push(rec)
        const t0 = Date.now()
        // 起動の結果だけを見るシナリオは、起動に失敗していても記録する
        const bootOnly = def.id === 'boot' || def.id === 'warm-boot'
        if (bootError) Object.assign(rec, failure(bootError, s))
        else if (s.crashed && !bootOnly) Object.assign(rec, { status: 'skip', reason: '前のシナリオでページが落ちたため未実施' })
        else if (!s.usable && !bootOnly) Object.assign(rec, { status: 'skip', reason: `起動できていないため未実施（${s.boots[0]?.verdict.label ?? '起動記録なし'}）` })
        else {
          log(`\n■ ${def.title}`)
          try {
            const r = await def.run(s, ctx)
            if (r?.skip) Object.assign(rec, { status: 'skip', reason: r.skip })
            else Object.assign(rec, r)
          } catch (e) {
            if (!(bootOnly && s.boots.length)) Object.assign(rec, failure(e, s))
            log(`  中断: ${maskText(e.message, 200)}`)
          }
        }
        rec.seconds = Math.round((Date.now() - t0) / 1000)
        rec.findings = scenarioFindings(rec, cfg)
      }
      s.rss = s.crashed || !s.context ? null : await browserRss(s.context)
      s.serverErrors = { ...server.state.statuses }
      server.state.statuses = JSON.parse(statuses0)
      const keep = group === 'main' && wanted.some((x) => x.session === 'warm') && !s.crashed
      await s.close({ keepProfile: keep || cfg.keepProfile })
      if (keep) warmProfile = s.profile
      current = null
      sessions.push(s)
    }
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    await current?.close().catch(() => {})
    if (warmProfile && !cfg.keepProfile) removeProfile(warmProfile)
    await server.close()
  }

  const unit = cfg.unit && cfg.unitTests.length ? await runUnitTests(cfg.unitTests, out, log) : []
  const analyzed = sessions.map((s) => ({ ...analyzeSession(s, cfg), boots: s.boots, shots: s.shots, rss: s.rss, crashed: s.crashed }))
  const base = cfg.baseline ? loadBaseline(cfg.baseline) : null
  const images = base ? compareShots(base, { dir: out, shots: analyzed.flatMap((s) => s.shots) }, out) : null
  const verdict = judge({ cfg, browser, sessions: analyzed, scenarios: records, unit, images })
  for (const r of routeErrors) verdict.checks.push({ id: `route-${r.id}`, group: 'シナリオ', title: `ルート ${r.id}`, verdict: 'SKIP', detail: r.reason })
  const result = {
    schema: 'r3-qa/1', startedAt: startedAt.toISOString(), seconds: Math.round((Date.now() - startedAt) / 1000), label: cfg.label,
    git: build.git, build: { key: build.key, dataDiffers: build.dataDiffers ?? false }, roadData: roadHash,
    config: Object.fromEntries(Object.entries(cfg).filter(([k]) => !['out', 'dist'].includes(k))), host: hostInfo(), browser,
    routes: Object.fromEntries([...routes, ...otherRoutes].map((r) => [r.id, { name: r.name, category: r.category, lengthM: r.lengthM, estSec: r.estSec, kinds: r.kinds, tunnelM: r.tunnelM, bridgeM: r.bridgeM, focus: r.focus, start: r.start, end: r.end }])),
    verdict: verdict.verdict, performanceJudged: verdict.performanceJudged, counts: verdict.counts, checks: verdict.checks, findings: verdict.findings,
    scenarios: records, sessions: analyzed, unit, images, aggregates: aggregate(analyzed.flatMap((s) => s.segments)),
    boots: analyzed.flatMap((s) => s.boots.map((b) => ({ session: s.id, cache: b.cache, verdict: b.verdict.kind, ...bootMetrics(b) }))),
    notRun: SCENARIOS.filter((s) => !wanted.includes(s)).map((s) => ({ id: s.id, title: s.title })),
    baseline: base ? { name: cfg.baseline, git: base.result.git } : null,
  }
  result.exitCode = exitCode(result.verdict, cfg)
  writeReports(out, result, sessions, { secrets: Object.values(server.account), inlineImages: cfg.inlineImages, baseline: base })
  if (cfg.saveBaseline) {
    const to = join(BASELINE_DIR, cfg.saveBaseline)
    rmSync(to, { recursive: true, force: true })
    cpSync(out, to, { recursive: true })
    log(`基準として保存しました: ${cfg.saveBaseline}`)
  }
  return { out, result }
}

function failure(e, session) {
  if (e instanceof UnsupportedError) return { status: 'skip', reason: e.message }
  if (e instanceof CrashError && session?.lowMemoryCrash) return { status: 'env', reason: `${e.message}（PC全体の空きメモリが${Math.round(session.minFreeMb)}MBまで減っていた）` }
  if (e instanceof CrashError) return { status: 'error', kind: 'game', reason: e.message }
  if (e.environment || /ENOSPC|ENOMEM|Failed to launch|Target page, context or browser has been closed/.test(e.message)) return { status: 'env', reason: maskText(e.message, 300) }
  return { status: 'error', kind: 'harness', reason: maskText(e.message, 300) }
}

export function loadBaseline(name) {
  const dir = join(BASELINE_DIR, name)
  if (!existsSync(join(dir, 'results.json'))) {
    const have = existsSync(BASELINE_DIR) ? readdirSync(BASELINE_DIR).join(', ') : ''
    throw new UsageError(`基準 ${name} がありません（保存済み: ${have || 'なし'}。--save-baseline 名前 で作れます）`)
  }
  const result = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'))
  return { dir, result, shots: result.sessions.flatMap((s) => s.shots) }
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help')) { console.log(usage()); return EXIT.PASS }
  if (argv.includes('--list')) {
    console.log('シナリオ:')
    for (const s of SCENARIOS) console.log(`  ${s.id.padEnd(16)} ${s.title}`)
    console.log('\nルート（* は代表）:')
    for (const r of ROUTES) console.log(`  ${r.representative ? '*' : ' '} ${r.id.padEnd(12)} ${r.name}`)
    return EXIT.PASS
  }
  const cfg = buildConfig(argv)
  if (cfg.baseline) loadBaseline(cfg.baseline)
  mkdirSync(WORK_DIR, { recursive: true })
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw Object.assign(new Error(`Node.js 22.18 以上が必要です（今は ${process.version}）`), { environment: true })
  ensureDeps(console.log)
  const build = cfg.dist ? { dist: resolve(cfg.dist), key: 'external', git: { sha: null, dirty: null } } : buildCurrent({ noBuild: cfg.noBuild, log: console.log })
  console.log(`対象: ${build.git.sha?.slice(0, 9) ?? '不明'}${build.git.dirty ? '＋未コミットの変更' : ''} / ${cfg.preset} / ${cfg.quality} / ${cfg.width}x${cfg.height}`)
  const { out, result } = await runQa(cfg, build)
  console.log(`\n総合判定: ${result.verdict}  ${Object.entries(result.counts).map(([k, v]) => `${k} ${v}`).join(' / ')}${result.performanceJudged ? '' : '\n性能: 未判定（ソフトウェア描画）'}`)
  for (const c of result.checks.filter((c) => ['FAIL', 'INCONCLUSIVE', 'WARN'].includes(c.verdict))) console.log(`  ${c.verdict.padEnd(12)} [${c.group}] ${c.title}${c.detail && c.group !== '異常検出' ? `: ${c.detail}` : ''}`)
  console.log(`\nレポート: ${join(out, 'report.html')}\n終了コード: ${result.exitCode}`)
  return result.exitCode
}

export function reportError(e) {
  if (e instanceof UsageError) { console.error(`${e.message}\n使い方は --help で表示します`); return EXIT.USAGE }
  if (e.buildFailed) { console.error(e.message); return EXIT.FAIL }
  console.error(e.environment ? `環境の不足: ${e.message}` : e.stack)
  return EXIT.ENVIRONMENT
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main().catch(reportError))
}
