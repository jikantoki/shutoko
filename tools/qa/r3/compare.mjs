#!/usr/bin/env node
/**
 * 2つの結果・2つのコミットの比較。
 *
 *   npm run qa:compare -- --base 基準名 --head 結果のフォルダ
 *   npm run qa:compare -- --base origin/main --head HEAD --preset performance --runs 3
 *   npm run qa:compare -- --base origin/main --head current
 *
 * --base / --head に書けるもの: 保存済みの基準の名前、結果フォルダ、Git のコミット・ブランチ、
 * current（作業中のソース）。コミットを指定すると、同じ条件で交互に --runs 回ずつ測る。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildCommit, buildCurrent, ensureDeps } from './build.mjs'
import { compareResults, compareShots } from './comparison.mjs'
import { EXIT, UsageError, buildConfig } from './config.mjs'
import { BASELINE_DIR, RESULTS_DIR } from './paths.mjs'
import { writeCompareReport } from './report.mjs'
import { reportError, runQa } from './run.mjs'

const loadDir = (dir) => ({ dir, results: [JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'))] })

async function main() {
  const argv = process.argv.slice(2)
  const take = (name) => { const i = argv.indexOf(name); if (i < 0 || !argv[i + 1]) return null; return argv.splice(i, 2)[1] }
  const names = { base: take('--base'), head: take('--head') }
  if (!names.base || !names.head) throw new UsageError('--base と --head を指定してください（例: --base origin/main --head current）')
  const hasPreset = argv.some((a) => a.startsWith('--preset'))
  const cfg = buildConfig(hasPreset ? argv : ['--preset', 'performance', ...argv])
  const saved = (ref) => [resolve(ref), join(BASELINE_DIR, ref), join(RESULTS_DIR, ref)].find((d) => existsSync(join(d, 'results.json')))
  const sides = {}
  const builds = {}
  for (const k of ['base', 'head']) {
    const dir = saved(names[k])
    if (dir) { sides[k] = loadDir(dir); continue }
    ensureDeps(console.log)
    builds[k] = names[k] === 'current' ? buildCurrent({ log: console.log }) : buildCommit(names[k], { log: console.log })
    if (!builds[k]) throw new UsageError(`${names[k]} は、結果フォルダ・保存済みの基準・Git のコミットのどれでもありません`)
    sides[k] = { dir: null, results: [] }
  }
  // 時間による変化（室温・裏の処理）が片方に偏らないよう、交互に測る。反復はブラウザごと行う
  const repeats = cfg.runs
  if (Object.keys(builds).length) for (let i = 0; i < repeats; i++) for (const k of i % 2 ? ['head', 'base'] : ['base', 'head']) {
    if (!builds[k]) continue
    console.log(`\n===== ${k} ${names[k]}（${i + 1}/${repeats}）=====`)
    const r = await runQa({ ...cfg, runs: 1, unit: false, out: null, label: `${k}-${i + 1}`, saveBaseline: null, baseline: null }, builds[k])
    sides[k].dir ??= r.out
    sides[k].results.push(r.result)
  }
  const cmp = compareResults(sides.base.results, sides.head.results)
  cmp.names = names
  const out = cfg.out ? resolve(cfg.out) : join(RESULTS_DIR, `compare-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`)
  mkdirSync(out, { recursive: true })
  const shots = (s) => ({ dir: s.dir, shots: s.results[0].sessions.flatMap((x) => x.shots) })
  cmp.images = compareShots(shots(sides.base), shots(sides.head), out)
  for (const k of ['base', 'head']) if (builds[k]?.dataDiffers) cmp.conditions.push({ name: '地図データ', base: k === 'base' ? 'コミット時と違う（作業中のデータで測定）' : '作業中のデータ', head: k === 'head' ? 'コミット時と違う（作業中のデータで測定）' : '作業中のデータ' })
  cmp.comparable = cmp.conditions.length === 0
  writeCompareReport(out, cmp, sides)
  console.log(`\n${cmp.comparable ? '条件: 一致' : `条件が違うため参考値: ${cmp.conditions.map((c) => c.name).join('、')}`}`)
  if (cmp.performanceReference) console.log('ソフトウェア描画を含むため、速さは実機の判断に使えません')
  for (const r of cmp.rows.filter((r) => ['改善', '悪化'].some((w) => r.verdict.startsWith(w)))) console.log(`  ${r.verdict} ${r.group} ${r.label}: ${f2(r.base.median)} → ${f2(r.head.median)}${r.change === null ? '' : `（${r.change > 0 ? '+' : ''}${(r.change * 100).toFixed(1)}%）`}`)
  for (const c of cmp.cautions) console.log(`  注意: ${c}`)
  for (const c of cmp.incomplete) console.log(`  未実行 ${c}`)
  for (const c of cmp.newFindings) console.log(`  新しい異常: ${c}`)
  console.log(`\nレポート: ${join(out, 'compare.html')}`)
  if (!cmp.comparable) return EXIT.INCONCLUSIVE
  const failed = sides.head.results.some((r) => r.verdict === 'FAIL') && !sides.base.results.some((r) => r.verdict === 'FAIL')
  return cmp.regressions.length && !cmp.performanceReference || failed ? EXIT.FAIL : EXIT.PASS
}
const f2 = (v) => Math.round(v * 100) / 100

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main().catch(reportError))
}
