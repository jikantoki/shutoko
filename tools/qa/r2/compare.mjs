#!/usr/bin/env node
/**
 * R2 独立計測の比較・集計。
 *
 * 使い方:
 *   変更前後の比較（各ファイルの先頭 run 同士。--index で指定可）:
 *     node tools/qa/r2/compare.mjs before.json after.json [--json]
 *   コールド/ウォーム集計（複数ファイル可。中央値と status 件数）:
 *     node tools/qa/r2/compare.mjs --aggregate cold.json warm.json [--json]
 *
 * 同条件でない比較は警告を出す（地点・時刻・天候・画質・viewport・
 * サーバー/データ/交通の注記・WebGL レンダラ）。未記録の条件は
 * 「一致」とは言わず unknown として出す。
 * 残作業の合計は単位が系統ごとに違うため参考値。主因は系統別の
 * last / max / lastNonZeroAtMs で見ること。
 */
import { readFileSync } from 'node:fs'
import { aggregateRuns, compareRuns, extractRuns } from './lib.mjs'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const aggregate = args.includes('--aggregate')
const indexArg = args.indexOf('--index')
const runIndex = indexArg >= 0 ? Number(args[indexArg + 1] ?? 0) : 0
const files = args.filter((a, i) => !a.startsWith('--') && !(indexArg >= 0 && i === indexArg + 1))

if (files.length === 0 || (!aggregate && files.length !== 2)) {
  console.error('使い方: node tools/qa/r2/compare.mjs before.json after.json [--index N] [--json]')
  console.error('        node tools/qa/r2/compare.mjs --aggregate file.json... [--json]')
  process.exit(1)
}

const load = (path) => extractRuns(JSON.parse(readFileSync(path, 'utf8')))
const fmt = (v) => (v == null ? '未測定' : typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v))

if (aggregate) {
  const runs = files.flatMap(load)
  const result = aggregateRuns(runs)
  if (asJson) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    for (const [key, group] of Object.entries(result)) {
      console.log(`## ${key}（${group.runs} run）status: ${JSON.stringify(group.statusCounts)}`)
      for (const [metric, value] of Object.entries(group.medians)) {
        console.log(`- ${metric} 中央値: ${fmt(value)}`)
      }
    }
  }
  process.exit(0)
}

const before = load(files[0])[runIndex]
const after = load(files[1])[runIndex]
if (!before || !after) {
  console.error(`run index ${runIndex} がどちらかのファイルにありません`)
  process.exit(1)
}
const result = compareRuns(before, after)
if (asJson) {
  console.log(JSON.stringify(result, null, 2))
  process.exit(0)
}

console.log(`status: ${result.status.before} -> ${result.status.after}`)
console.log(`revision: ${fmt(result.revision.before)} -> ${fmt(result.revision.after)}`)
if (result.conditions.sameConditions) {
  console.log('同条件: 一致')
} else {
  console.log('同条件: 不一致または未記録あり（比較の前提を確認すること）')
  for (const m of result.conditions.mismatches) {
    console.log(`- 不一致 ${m.field}: ${m.before} -> ${m.after}`)
  }
  if (result.conditions.unknowns.length > 0) {
    console.log(`- 未記録: ${result.conditions.unknowns.join(', ')}`)
  }
}
console.log('')
console.log('| 指標 | 変更前 | 変更後 | 差 |')
console.log('|---|---|---|---|')
for (const [metric, v] of Object.entries(result.metrics)) {
  console.log(`| ${metric} | ${fmt(v.before)} | ${fmt(v.after)} | ${fmt(v.diff)} |`)
}
console.log('')
console.log('残作業の系統別（単位が違うため合計で主因を断定しない）:')
console.log('| 系統 | 単位 | 前last | 後last | 前max | 後max | 前lastNonZeroAtMs | 後lastNonZeroAtMs |')
console.log('|---|---|---|---|---|---|---|---|')
for (const [system, v] of Object.entries(result.work)) {
  console.log(
    `| ${system} | ${v.unit} | ${fmt(v.beforeLast)} | ${fmt(v.afterLast)} | ${fmt(v.beforeMax)} | ${fmt(v.afterMax)} | ${fmt(v.beforeLastNonZeroAtMs)} | ${fmt(v.afterLastNonZeroAtMs)} |`,
  )
}
