/**
 * 前後の結果を並べる。node tools/qa/r4-frame-budget/compare.mjs --before a.json,b.json --after c.json,d.json
 * 「止まった時間」= 読み込み（stream。共通予算を含む）＋フレーム外の処理。描画と GPU の時間は含まない。
 */
import { readFileSync } from 'node:fs'

const arg = (k) => process.argv[process.argv.indexOf(`--${k}`) + 1].split(',').map((p) => JSON.parse(readFileSync(p, 'utf8')))
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : 0 }
const low1 = (a) => { const s = [...a].sort((x, y) => y - x).slice(0, Math.max(1, Math.round(a.length * 0.01))); return 1000 / (s.reduce((x, y) => x + y, 0) / s.length) }
const group = (f) => (!f.seg ? '起動・最終処理' : f.seg.startsWith('burst') ? '連続ジャンプ' : 'ジャンプ後の走行準備')
const stop = (f) => f.fp.stream + f.off
/** 直前のフレームから100MB以上ヒープが減った = そのフレームでメジャーGCが片付いた */
const markGc = (runs) => { for (const r of runs) r.frames.forEach((f, i) => { f.gc = i > 0 && r.frames[i - 1].heap - f.heap > 100 * 1048576 }) }
const rows = {
  フレーム数: (f) => f.length,
  '止まった時間 p99 ms': (f) => q(f.map(stop), 0.99),
  '止まった時間 最大 ms': (f) => q(f.map(stop), 1),
  '止まった時間 最大 ms（メジャーGCのフレームを除く）': (f) => q(f.filter((v) => !v.gc).map(stop), 1),
  'うち400ms超（同）': (f) => f.filter((v) => !v.gc && stop(v) > 400).length,
  メジャーGCのフレーム数: (f) => f.filter((v) => v.gc).length,
  '100ms超の回数': (f) => f.filter((v) => stop(v) > 100).length,
  '1000フレームあたり100ms超': (f) => (f.filter((v) => stop(v) > 100).length / f.length) * 1000,
  '転送 最大MB/フレーム': (f) => q(f.map((v) => v.bytes), 1) / 1048576,
  '転送 p99MB/フレーム': (f) => q(f.map((v) => v.bytes), 0.99) / 1048576,
  '転送 最大ms': (f) => q(f.map((v) => v.gl), 1),
  'フレーム間隔 p99 ms': (f) => q(f.map((v) => v.prevDt), 0.99),
  'フレーム間隔 最大 ms': (f) => q(f.map((v) => v.prevDt), 1),
  '1% LOW fps（ソフト描画）': (f) => low1(f.map((v) => v.prevDt)),
  '足元の路面なし フレーム': (f) => f.filter((v) => v.hole).length,
  '行列 最大件数': (f) => q(f.map((v) => v.queue?.queued ?? 0), 1),
  '行列 最長待ち 秒': (f) => q(f.map((v) => v.queue?.maxWaitMs ?? 0), 1) / 1000,
  '描画命令 p50': (f) => q(f.map((v) => v.calls), 0.5),
  '三角形 p50 万': (f) => q(f.map((v) => v.tri), 0.5) / 1e4,
  'ヒープ最大 MB': (f) => q(f.map((v) => v.heap ?? 0), 1) / 1048576,
  解像度倍率: (f) => f.at(-1).scale,
  '劣化段階 最大': (f) => q(f.map((v) => v.stage), 1),
}
const before = arg('before')
const after = arg('after')
markGc(before)
markGc(after)
const fmt = (v) => (Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(Math.abs(v) < 1 ? 2 : 1))
for (const g of ['起動・最終処理', 'ジャンプ後の走行準備', '連続ジャンプ']) {
  console.log(`\n### ${g}\n\n| 項目 | 変更前（各回） | 変更後（各回） |\n|---|---|---|`)
  for (const [name, f] of Object.entries(rows)) {
    const cell = (runs) => runs.map((r) => fmt(f(r.frames.filter((v) => group(v) === g)))).join(' / ')
    console.log(`| ${name} | ${cell(before)} | ${cell(after)} |`)
  }
}
const parts = (runs) => {
  const by = {}
  runs.forEach((r, i) => { for (const f of r.frames.filter((v) => v.seg)) for (const [k, v] of Object.entries(f.parts)) (by[k] ??= runs.map(() => 0))[i] = Math.max((by[k] ??= runs.map(() => 0))[i], v) })
  return by
}
const b = parts(before)
const a = parts(after)
console.log('\n### 処理別の1フレーム最大（起動後、ms）\n\n| 処理 | 変更前 | 変更後 |\n|---|---|---|')
const top = (v) => (v ? Math.max(...v) : 0)
for (const k of [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => Math.max(top(b[k]), top(a[k])) >= 25).sort((x, y) => Math.max(top(b[y]), top(a[y])) - Math.max(top(b[x]), top(a[x])))) console.log(`| ${k} | ${b[k]?.map(fmt).join(' / ') ?? '—'} | ${a[k]?.map(fmt).join(' / ') ?? '—'} |`)
