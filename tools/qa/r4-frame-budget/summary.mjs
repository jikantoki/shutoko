/** 計測結果の要約。node tools/qa/r4-frame-budget/summary.mjs 結果.json [結果2.json …] */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const q = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
const f1 = (v) => (Math.round(v * 10) / 10).toString()
const mb = (v) => (v / 1048576).toFixed(2)

export function metrics(all, filter = () => true) {
  const fr = all.frames.filter(filter)
  const up = fr.filter((f) => f.bytes > 0)
  return {
    フレーム数: fr.length,
    '転送MB/フレーム p99': mb(q(fr.map((f) => f.bytes), 0.99)), '転送MB 最大': mb(q(fr.map((f) => f.bytes), 1)), '転送MB 合計': mb(fr.reduce((a, f) => a + f.bytes, 0)),
    '1回の最大転送MB': mb(q(fr.map((f) => f.maxUpload), 1)),
    '転送ms p99': f1(q(up.map((f) => f.gl), 0.99)), '転送ms 最大': f1(q(up.map((f) => f.gl), 1)),
    '読み込み登録ms p99': f1(q(fr.map((f) => f.fp.stream), 0.99)), '読み込み登録ms 最大': f1(q(fr.map((f) => f.fp.stream), 1)),
    'フレーム外ms 最大': f1(q(fr.map((f) => f.off), 1)),
    'コンパイルms 最大': f1(q(fr.map((f) => f.compile), 1)),
    'フレーム間隔ms p99': f1(q(fr.map((f) => f.prevDt), 0.99)), 'フレーム間隔ms 最大': f1(q(fr.map((f) => f.prevDt), 1)),
    '足元に路面が無いフレーム': fr.filter((f) => f.hole).length, 行列の最大件数: q(fr.map((f) => f.queue?.queued ?? 0), 1),
    描画命令p50: q(fr.map((f) => f.calls), 0.5), 三角形p50: q(fr.map((f) => f.tri), 0.5), 解像度倍率: fr.at(-1)?.scale ?? null,
    ヒープMB最大: Math.round(q(fr.map((f) => f.heap ?? 0), 1) / 1048576), 劣化段階最大: q(fr.map((f) => f.stage ?? 0), 1),
  }
}
export function summarize(all) {
  const lines = []
  for (const seg of [...new Set(all.frames.map((f) => f.seg ?? '起動・最終処理'))]) {
    lines.push(`## ${seg}`, JSON.stringify(metrics(all, (f) => (f.seg ?? '起動・最終処理') === seg)))
  }
  const by = {}
  for (const f of all.frames) for (const [k, v] of Object.entries(f.parts)) { const b = (by[k] ??= { n: 0, sum: 0, max: 0, o8: 0, all: [] }); b.n++; b.sum += v; b.max = Math.max(b.max, v); if (v > 8) b.o8++; b.all.push(v) }
  lines.push('## 処理別（1フレームあたり）')
  for (const [k, b] of Object.entries(by).sort((a, c) => c[1].max - a[1].max)) lines.push(`${k}: 最大${f1(b.max)}ms p99 ${f1(q(b.all, 0.99))}ms 8ms超${b.o8}回 合計${Math.round(b.sum)}ms (${b.n}フレーム)`)
  lines.push(`ページ内エラー ${all.errors?.length ?? 0}件 ${all.error ? `中断: ${all.error}` : ''}`)
  return lines.join('\n')
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const p of process.argv.slice(2)) console.log(`# ${p}\n${summarize(JSON.parse(readFileSync(p, 'utf8')))}\n`)
}
