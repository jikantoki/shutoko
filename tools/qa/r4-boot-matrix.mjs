/**
 * 実機で「各画質 × コールド/ウォーム × 3回」の起動をまとめて測り、表にする（R4 Opus7）。
 * 測定と判定は tools/qa/r3/run.mjs をそのまま使い、ここでは繰り返しと集計だけを行う。
 *
 * 使い方: node tools/qa/r4-boot-matrix.mjs [--runs 3] [--qualities low,mid,high,ultra]
 *          [--viewport 1920x1080] [--gpu hardware] [run.mjs へ渡すほかの引数…]
 * 結果: 画面と work/qa/r4-boot-matrix.md
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const args = process.argv.slice(2)
const take = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? fallback : args.splice(i, 2)[1]
}
const runs = Number(take('runs', '3'))
const qualities = take('qualities', 'low,mid,high,ultra').split(',')
const viewport = take('viewport', '1920x1080')
const gpu = take('gpu', 'hardware')
if (!Number.isInteger(runs) || runs < 1 || runs > 20 || qualities.some((q) => !['low', 'mid', 'high', 'ultra'].includes(q))) {
  console.error('--runs は1〜20、--qualities は low,mid,high,ultra から選んでください')
  process.exit(4)
}

const rows = []
const missing = []
const work = join(ROOT, 'work', 'qa')
mkdirSync(work, { recursive: true })
for (const quality of qualities) {
  for (let n = 1; n <= runs; n++) {
    const out = join(work, 'results', `r4-boot-${quality}-${n}-${Date.now().toString(36)}`)
    console.log(`\n=== ${quality} ${n}/${runs}`)
    const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'qa', 'r3', 'run.mjs'), '--quality', quality, '--viewport', viewport,
      '--gpu', gpu, '--scenarios', 'boot,warm-boot', '--no-unit', '--out', out, ...args], { cwd: ROOT, stdio: 'inherit' })
    // 3=環境の不足（実GPUが使えない等）、4=指定の誤り。続けても測れない
    if (r.status === 3 || r.status === 4) process.exit(r.status)
    let boots = []
    try { boots = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')).sessions.flatMap((s) => s.boots ?? []) } catch { /* 下で欠測にする */ }
    for (const cache of ['cold', 'warm']) {
      const b = boots.find((x) => x.cache === cache)
      if (!b) { missing.push(`${quality} ${cache} ${n}回目`); continue }
      const f = b.final
      rows.push({
        quality, cache, n, kind: b.verdict?.kind ?? null, label: b.verdict?.label ?? '取得できず',
        first: b.timeline?.loadingScreenGone ?? null, ms: f?.elapsedMs ?? null, frames: f?.frames ?? null,
        left: f?.systems?.filter((s) => s.last > 0).map((s) => `${s.name}:${s.last}`).join(' ') || (f ? 'なし' : '取得できず'),
      })
    }
  }
}
const sec = (v) => (v === null ? '取得できず' : (v / 1000).toFixed(1))
const lines = [
  `# 起動の測定（${viewport}・${gpu}・各${runs}回）`, '',
  '| 画質 | 起動 | 回 | 初回表示（秒） | 最終処理（秒） | 結末 | 残り | フレーム |', '|---|---|---:|---:|---:|---|---|---:|',
  ...rows.map((r) => `| ${r.quality} | ${r.cache === 'cold' ? 'コールド' : 'ウォーム'} | ${r.n} | ${sec(r.first)} | ${sec(r.ms)} | ${r.label} | ${r.left} | ${r.frames ?? '取得できず'} |`), '',
  `正常完了 ${rows.filter((r) => r.kind === 'complete').length} / 打ち切り ${rows.filter((r) => r.kind === 'timeout60').length} / そのほか ${rows.filter((r) => r.kind !== 'complete' && r.kind !== 'timeout60').length} / 欠測 ${missing.length}`,
  ...(missing.length ? [`欠測: ${missing.join('、')}`] : []),
]
const file = join(work, 'r4-boot-matrix.md')
writeFileSync(file, `${lines.join('\n')}\n`)
console.log(`\n${lines.join('\n')}\n\n${file}`)
process.exit(missing.length || rows.some((r) => r.kind !== 'complete') ? 1 : 0)
