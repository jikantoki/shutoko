#!/usr/bin/env node
/**
 * 既存テスト（tools/test-*.ts / tools/test-*.py）の一括実行ランナー。
 *
 * 使い方:
 *   node tools/qa/run-existing-tests.mjs [--only <部分一致>] [--timeout 60]
 *        [--python] [--json <出力先>] [--list]
 *
 * - TypeScript テストは `node tools/test-xxx.ts` で実行する（各テストの
 *   ヘッダに書かれた従来の実行方法）。Node の strip-only モードで
 *   読めない構文（パラメータプロパティ等）で落ちた場合は
 *   --experimental-transform-types で 1 回だけ再実行し、その旨を記録する。
 * - apps/client/public/data 配下の実データが無い環境（sparse checkout 等）で
 *   ENOENT になったテストは「失敗」ではなく data-missing として分ける。
 *   既存不具合と環境要因を混同しないため。
 * - 終了コード: fail が 1 件でもあれば 1、無ければ 0（data-missing は含めない）。
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const only = opt('--only', '')
const timeoutSec = Number(opt('--timeout', '60'))
const jsonOut = opt('--json', '')
const includePython = args.includes('--python')
const listOnly = args.includes('--list')

const files = readdirSync(join(root, 'tools'))
  .filter((f) => /^test-.*\.(ts|py)$/.test(f))
  .filter((f) => includePython || f.endsWith('.ts'))
  .filter((f) => !only || f.includes(only))
  .sort()

if (listOnly) {
  for (const f of files) console.log(f)
  console.log(`合計 ${files.length} 件`)
  process.exit(0)
}

function runOnce(file, extraNodeArgs) {
  const isPy = file.endsWith('.py')
  const cmd = isPy ? 'python3' : process.execPath
  const argv = isPy ? [join('tools', file)] : [...extraNodeArgs, join('tools', file)]
  const started = Date.now()
  const res = spawnSync(cmd, argv, {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    maxBuffer: 64 * 1024 * 1024,
  })
  return {
    status: res.status,
    timedOut: res.error?.code === 'ETIMEDOUT',
    ms: Date.now() - started,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
  }
}

const results = []
for (const file of files) {
  let r = runOnce(file, [])
  let retriedWithTransform = false
  if (r.status !== 0 && r.output.includes('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX')) {
    retriedWithTransform = true
    r = runOnce(file, ['--experimental-transform-types'])
  }
  let verdict = 'pass'
  if (r.timedOut) verdict = 'timeout'
  else if (r.status !== 0) {
    verdict =
      r.output.includes('ENOENT') && r.output.includes('public/data') ? 'data-missing' : 'fail'
  }
  const tail = r.output.trim().split('\n').slice(-3).join(' / ')
  results.push({ file, verdict, ms: r.ms, retriedWithTransform, tail })
  console.log(`${verdict.padEnd(12)} ${file} (${r.ms}ms)${retriedWithTransform ? ' [transform-types再実行]' : ''}`)
  if (verdict === 'fail' || verdict === 'timeout') console.log(`             ${tail}`)
}

const count = (v) => results.filter((r) => r.verdict === v).length
const summary = {
  total: results.length,
  pass: count('pass'),
  fail: count('fail'),
  timeout: count('timeout'),
  dataMissing: count('data-missing'),
  results,
}
console.log(
  `\n合計 ${summary.total} 件: pass ${summary.pass} / fail ${summary.fail} / timeout ${summary.timeout} / data-missing ${summary.dataMissing}`,
)
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(summary, null, 2))
process.exit(summary.fail + summary.timeout > 0 ? 1 : 0)
