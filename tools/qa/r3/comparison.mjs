/** 2つの結果の比較（数値・画像・条件）。コマンドの入口は compare.mjs */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { median } from './frameAnalysis.mjs'
import { compareImages, decodePng, encodePng } from './imageCompare.mjs'
import { BOOT_METRICS, METRICS, spread } from './metrics.mjs'

/** 撮影の組を比べ、差分画像を outDir/diff に書く */
export function compareShots(base, head, outDir) {
  mkdirSync(join(outDir, 'diff'), { recursive: true })
  const read = (dir, file) => (file && existsSync(join(dir, file)) ? decodePng(readFileSync(join(dir, file))) : null)
  return head.shots.filter((s) => s.compare !== false).map((h) => {
    const b = base.shots.find((s) => s.id === h.id)
    if (!b) return { id: h.id, comparable: false, reason: '基準に同じ画像がない' }
    // 描き方そのものが違うときの差は、変更の影響とは言えない
    const cond = []
    if (b.memoryStage !== h.memoryStage) cond.push(`メモリ劣化段階 ${b.memoryStage} / ${h.memoryStage}`)
    if (Math.abs((b.scale ?? 0) - (h.scale ?? 0)) > 0.02) cond.push(`内部解像度 ${b.scale} / ${h.scale}`)
    const p = read(base.dir, b.file)
    const q = read(head.dir, h.file)
    if (!p || !q) return { id: h.id, comparable: false, reason: '画像ファイルがない' }
    const r = compareImages(p, q, { baseNoise: read(base.dir, b.second), headNoise: read(head.dir, h.second) })
    const { diff, ...rest } = r
    if (diff) writeFileSync(join(outDir, 'diff', `${h.id}.png`), encodePng(diff))
    const out = { id: h.id, title: h.title, ...rest, diffFile: diff ? `diff/${h.id}.png` : null, baseFile: join(base.dir, b.file), headFile: h.file }
    if (cond.length) return { ...out, comparable: false, reason: `描画条件が違う（${cond.join('、')}）。差は参考値` }
    return out
  })
}

const CONDITIONS = [
  ['描画（GPU）', (r) => r.browser.renderer], ['ブラウザ', (r) => r.browser.version], ['OS', (r) => r.host.os], ['CPU', (r) => r.host.cpu],
  ['画面の大きさ', (r) => `${r.config.width}x${r.config.height}@${r.config.dpr}`], ['画質', (r) => `${r.config.quality}・描画解像度${r.config.renderScale * 100}%`], ['時刻', (r) => r.config.hour], ['天候', (r) => r.config.weather],
  ['車種', (r) => r.config.car], ['交通', (r) => `${r.config.traffic}/${r.config.trafficCount}`], ['乱数の種', (r) => r.config.seed], ['道路データ', (r) => r.roadData], ['VSync', (r) => r.config.vsync],
  ['走行時間', (r) => r.config.driveSec], ['ヘッドレス', (r) => r.config.headless],
]

/** 条件の一致。違えば「比較不能（参考値）」 */
export function checkConditions(a, b) {
  const out = []
  for (const [name, get] of CONDITIONS) {
    const x = [...new Set(a.map(get).map(String))]
    const y = [...new Set(b.map(get).map(String))]
    if (x.join() !== y.join()) out.push({ name, base: x.join(' / '), head: y.join(' / ') })
  }
  return out
}

/**
 * 差の判定。ばらつきの範囲が重なる差や、小さな差を「改善・悪化」と言わない。
 * どちらも3回以上測っていなければ「参考」。
 */
export function verdictOf(base, head, better) {
  if (!base || !head) return { change: null, verdict: '測定なし' }
  const change = base.median ? (head.median - base.median) / Math.abs(base.median) : head.median === base.median ? 0 : null
  if (head.median === base.median) return { change: 0, verdict: '同じ' }
  const overlap = base.min <= head.max && head.min <= base.max
  const enough = base.n >= 3 && head.n >= 3
  if (change !== null && Math.abs(change) < 0.03) return { change, verdict: '差は3%未満' }
  if (base.n > 1 && head.n > 1 && overlap) return { change, verdict: 'ばらつきの範囲' }
  if (better === 0) return { change, verdict: '変化' }
  const word = Math.sign(head.median - base.median) === better ? '改善' : '悪化'
  return { change, verdict: enough ? word : `${word}（${Math.min(base.n, head.n)}回・参考）` }
}

/** results はそれぞれ results.json の配列（反復ぶん） */
export function compareResults(base, head) {
  const pool = (list) => {
    const segs = {}
    for (const r of list) for (const s of r.sessions) for (const g of s.segments) {
      if (!g.metrics || !['drive', 'idle'].includes(g.kind)) continue
      ;(segs[g.name.replace(/#\d+$/, '')] ??= []).push(g.metrics)
    }
    return Object.fromEntries(Object.entries(segs).map(([k, v]) => [k, spread(v, Object.keys(METRICS)).values]))
  }
  const a = pool(base)
  const b = pool(head)
  const rows = []
  for (const name of Object.keys(b)) for (const [m, [label, better]] of Object.entries(METRICS)) {
    const x = a[name]?.[m] ?? null
    const y = b[name][m]
    if (x || y) rows.push({ group: name, metric: m, label, base: x, head: y, ...verdictOf(x, y, better) })
  }
  for (const cache of ['cold', 'warm']) {
    const of = (list) => spread(list.flatMap((r) => r.boots.filter((q) => q.cache === cache)), Object.keys(BOOT_METRICS)).values
    const x = of(base)
    const y = of(head)
    for (const [m, [label, better]] of Object.entries(BOOT_METRICS)) if (x[m] && y[m]) rows.push({ group: `起動（${cache === 'cold' ? 'コールド' : 'ウォーム'}）`, metric: m, label, base: x[m], head: y[m], ...verdictOf(x[m], y[m], better) })
  }
  // 起動の種類ごとに中身が違うので、混ぜずに同じ種類どうしで比べる
  const kinds = [...new Set(head.flatMap((r) => r.sessions.filter((s) => s.rss).map((s) => s.id)))]
  for (const id of kinds) {
    const rss = (list) => spread(list.flatMap((r) => r.sessions.filter((s) => s.rss && s.id === id).map((s) => ({ rss: s.rss.totalMb }))), ['rss']).values.rss
    const x = rss(base)
    const y = rss(head)
    if (x && y) rows.push({ group: '全体', metric: `rssMb-${id}`, label: `ブラウザの常駐メモリ・${id} (MB)`, base: x, head: y, ...verdictOf(x, y, -1) })
  }
  const errors = (list) => ({ median: median(list.map((r) => r.counts.FAIL)), min: Math.min(...list.map((r) => r.counts.FAIL)), max: Math.max(...list.map((r) => r.counts.FAIL)), n: list.length })
  rows.push({ group: '全体', metric: 'fails', label: 'FAIL の件数', base: errors(base), head: errors(head), ...verdictOf(errors(base), errors(head), -1) })

  // fps が上がっても、解像度や表示数を落とした結果なら改善とは言えない
  const cautions = []
  for (const name of Object.keys(b)) {
    const get = (m) => rows.find((r) => r.group === name && r.metric === m)
    if (!(get('avgFps')?.change > 0.03)) continue
    const lost = []
    if (get('scale')?.change < -0.03) lost.push('内部解像度')
    if ((get('memoryStage')?.head?.median ?? 0) > (get('memoryStage')?.base?.median ?? 0)) lost.push('メモリ劣化段階')
    if (get('buildings')?.change < -0.1) lost.push('建物表示数')
    if (get('mob')?.change < -0.2) lost.push('MOB表示数')
    if (lost.length) cautions.push(`${name}: 平均FPSは上がったが、${lost.join('・')}が悪化している。性能改善とは判断できない`)
  }
  const ids = (list) => new Set(list.flatMap((r) => r.findings.map((f) => `${f.id}|${f.message.replace(/[\d.]+/g, '#')}`)))
  const fa = ids(base)
  const fb = ids(head)
  const text = (k) => k.split('|')[1]
  const conditions = checkConditions(base, head)
  // 片方だけ実行できなかったシナリオを、黙って「差なし」に見せない
  const undone = (list, side) => list.flatMap((r) => r.scenarios.filter((s) => s.status !== 'done').map((s) => `${side}: ${s.title}（${s.reason}）`))
  const regressions = rows.filter((r) => r.verdict === '悪化')
  return {
    schema: 'r3-compare/1', comparable: conditions.length === 0, conditions, runs: { base: base.length, head: head.length }, rows, cautions,
    incomplete: [...new Set([...undone(base, '変更前'), ...undone(head, '変更後')])], newFindings: [...fb].filter((k) => !fa.has(k)).map(text), goneFindings: [...fa].filter((k) => !fb.has(k)).map(text),
    regressions: regressions.map((r) => `${r.group}: ${r.label}`), base: base.map((r) => r.git), head: head.map((r) => r.git), performanceReference: [...base, ...head].some((r) => !r.performanceJudged),
  }
}
