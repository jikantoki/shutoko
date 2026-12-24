/** レポートの出力: report.html（単体で開ける）・results.json・summary.csv・report.md と生データ */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FRAME_FIELDS } from './probe.mjs'
import { STALL_LIMITS } from './frameAnalysis.mjs'
import { BOOT_METRICS, METRICS } from './metrics.mjs'
import { STYLE, CHART_SCRIPT } from './reportAssets.mjs'

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const num = (v, d = 1) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('ja-JP', { maximumFractionDigits: d, minimumFractionDigits: 0 }) : '—')
const sec = (ms) => (typeof ms === 'number' ? `${num(ms / 1000, 1)}秒` : '—')
const ICON = { PASS: '✓', WARN: '!', FAIL: '✕', SKIP: '–', INCONCLUSIVE: '?' }
export const LABEL = { PASS: '合格', WARN: '警告', FAIL: '不合格', SKIP: '未実施', INCONCLUSIVE: '判定不能' }
const badge = (v) => `<span class="badge ${v}"><i>${ICON[v]}</i>${v}</span>`
const table = (head, rows, cls = '') => `<div class="scroll"><table class="${cls}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(typeof v === 'number' ? Math.round(v * 1000) / 1000 : v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const csv = (rows) => `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\n')}\n`

/** 認証情報が紛れていたら消す（合成アカウントの値でも残さない） */
export function redact(text, secrets) {
  let s = text
  for (const v of secrets) if (v && String(v).length >= 6) s = s.split(String(v)).join('***')
  return s
}

/** グラフ用に間引く。各区間の最大値を残すので、短い停止も消えない */
function thinFrames(frames, max = 900) {
  if (!frames.length) return []
  const t0 = frames[0][0]
  const step = Math.max(250, (frames[frames.length - 1][0] - t0) / max)
  const out = []
  let cur = null
  const mid = (a) => { const v = a.filter((x) => typeof x === 'number').sort((p, q) => p - q); return v.length ? v[v.length >> 1] : null }
  const flush = () => cur && out.push([Math.round(cur.t), r1(mid(cur.dt)), r1(Math.max(...cur.dt)), r1(mid(cur.cpu)), r1(mid(cur.render)), r1(mid(cur.gpu)), mid(cur.calls)])
  for (const f of frames) {
    const k = Math.floor((f[0] - t0) / step)
    if (!cur || cur.k !== k) { flush(); cur = { k, t: f[0], dt: [], cpu: [], render: [], gpu: [], calls: [] } }
    cur.dt.push(f[1]); cur.cpu.push(f[2]); cur.render.push(f[3]); cur.gpu.push(f[4]); cur.calls.push(f[8])
  }
  flush()
  return out
}
const r1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null)

function chartData(sess) {
  const every = Math.max(1, Math.ceil(sess.samples.length / 900))
  return {
    id: sess.name, segments: sess.segments.filter((s) => s.t1 !== null).map((s) => ({ name: s.name, kind: s.kind, t0: s.t0, t1: s.t1 })), frames: thinFrames(sess.frames),
    samples: sess.samples.filter((_, i) => i % every === 0).map((s) => [s.t, r1(s.heap / 1048576), s.scale === null ? null : Math.round(s.scale * 1000) / 1000, s.memoryStage, s.geometries, s.textures, r1(s.kmh)]),
    events: sess.events.filter((e) => ['memory-stage', 'context-lost', 'notice'].includes(e.kind)).slice(0, 80),
  }
}

const TIMELINE = [
  ['htmlReceived', 'HTML取得'], ['domContentLoaded', 'DOMContentLoaded'], ['loginDone', 'ログイン完了'], ['gameInitStart', 'ゲーム初期化の開始'], ['scriptReady', 'ゲームの入口が使える'], ['roadFetched', '道路データ取得'], ['roadDecoded', '道路デコード'],
  ['roadBuilt', '道路の組み立て'], ['environmentReady', '環境初期化'], ['buildingsReady', '建物初期化'], ['firstFrame', '最初の描画'], ['loadingScreenGone', '読み込み表示が消えた'], ['finalStart', '最終処理の開始'], ['finalEnd', '最終処理の終了'], ['controllable', '操作に反応した'],
]

function bootHtml(sess) {
  return sess.boots.map((b) => {
    const report = b.final
    return `<h3>${esc(sess.id)}（${b.cache === 'cold' ? 'コールド' : 'ウォーム'}）: ${esc(b.verdict.label)}</h3><p>${esc(b.verdict.reason)}</p>
<div class="cols">${table(['段階', 'ナビゲーション開始から'], TIMELINE.map(([k, l]) => [l, sec(b.timeline[k])]), 'num2')}
${table(['段階の所要時間', '時間'], [['ログイン', sec(b.loginMs)], ...Object.entries(b.stages).map(([k, v]) => [esc(k), sec(v.ms) + (v.timedOut ? '（打ち切り）' : '')]), ['最終処理', sec(b.finalMs)], ['通信', `${num(b.network.requests)}件・${num(b.network.bytes / 1048576)}MB`]], 'num2')}</div>
<details><summary>残作業の系統別（単位は系統ごとに違うので、合計で主因を決めない）</summary>${table(['系統', '最後', '最大', '最後に残っていた時刻'], Object.entries(b.work).map(([k, v]) => [esc(k), v.last ?? '取得できず', v.max ?? '取得できず', sec(v.lastBusyAt)]))}</details>
${report ? `<details><summary>ゲームの診断API（finalLoadingReport）</summary><p>結果 ${esc(report.outcome)}・理由 ${esc(report.stall ?? 'なし')}・${report.frames}フレーム・巡回${report.sweeps}回・やり直し（再投入${report.resets.work}・重いフレーム${report.resets.heavy}）</p>
${table(['系統', '残っていた延べ時間', '最後の件数'], report.systems.map((s) => [esc(s.name), sec(s.busyMs), s.last]))}${table(['遅延タスク', '開始', '所要', 'フレーム数'], report.tasks.map((t) => [esc(t.label), sec(t.at), t.ms === null ? '未完了' : sec(t.ms), t.frames]))}</details>` : '<p class="muted">診断API（finalLoadingReport）は取得できなかった</p>'}
${b.guideSigns ? `<details><summary>案内標識の生成状況</summary><pre>${esc(JSON.stringify(b.guideSigns, null, 1))}</pre></details>` : ''}${b.notes.length ? `<p class="muted">${b.notes.map(esc).join('<br>')}</p>` : ''}`
  }).join('')
}

function html(result, charts, img) {
  const r = result
  const flagged = r.checks.filter((c) => ['FAIL', 'WARN', 'INCONCLUSIVE'].includes(c.verdict))
  const order = { FAIL: 0, INCONCLUSIVE: 1, WARN: 2 }
  flagged.sort((a, b) => order[a.verdict] - order[b.verdict])
  const segs = r.sessions.flatMap((s) => s.segments.filter((g) => g.metrics && ['drive', 'idle'].includes(g.kind)).map((g) => ({ ...g, session: s.id })))
  const longs = r.sessions.flatMap((s) => s.segments.filter((g) => ['drive', 'idle', 'jump'].includes(g.kind)).flatMap((g) => g.long.map((l) => ({ ...l, seg: g.name }))))
  const shots = r.sessions.flatMap((s) => s.shots)
  const drives = r.scenarios.flatMap((s) => (s.drives ?? []).map((d) => ({ ...d, scenario: s.title })))
  const visits = r.scenarios.filter((s) => s.visits?.length)
  const b = r.browser ?? {}
  const g = r.git
  const evidence = r.findings.filter((f) => f.evidence?.length)
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA ${esc(r.verdict)} ${esc((g.sha ?? '').slice(0, 9))}</title><style>${STYLE}</style></head><body class="viz-root">
<header><div><p class="muted">shutoko 自動QA・${esc(r.config.preset)}</p><h1>${badge(r.verdict)} ${LABEL[r.verdict]}</h1></div>
<div class="counts">${Object.entries(r.counts).map(([k, v]) => `<div><b>${v}</b><span>${LABEL[k]}</span></div>`).join('')}</div></header>
${r.performanceJudged ? '' : '<p class="banner">ソフトウェア描画で測定した。fps・フレーム時間は実機のGPUの性能を表さないので、性能は判定していない。</p>'}
<nav>${[['issues', '見つかった問題'], ['env', '環境'], ['boot', '読み込み'], ['perf', '性能'], ['charts', '推移'], ['long', '長いフレーム'], ['play', '走行と操作'], ['memory', 'メモリ'], ['shots', '画像'], ['checks', '全項目'], ['not', '未実施']].map(([i, l]) => `<a href="#${i}">${l}</a>`).join('')}</nav>
<main>
<section id="issues"><h2>見つかった問題・調べる項目</h2>${flagged.length ? table(['判定', '分類', '内容'], flagged.map((c) => [badge(c.verdict), esc(c.group), `<b>${esc(c.title)}</b>${c.group === '異常検出' ? '' : `<br><span class="muted">${esc(c.detail)}</span>`}`])) : '<p>なし</p>'}
${evidence.length ? `<details><summary>根拠の記録（${evidence.length}件）</summary>${evidence.map((f) => `<p><b>${esc(f.message)}</b>${f.at ? `・${sec(f.at)}時点` : ''}</p><pre>${esc(f.evidence.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n'))}</pre>`).join('')}</details>` : ''}</section>
<section id="env"><h2>対象と環境</h2><div class="cols">${table(['対象', ''], [['コミット', `<code>${esc(g.sha ?? '不明')}</code>${g.dirty ? '＋未コミットの変更' : ''}`], ['ブランチ', esc(g.branch)], ['内容', esc(g.subject)], ['実行日時', esc(new Date(r.startedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })) + '（日本時間）'], ['所要', sec(r.seconds * 1000)], ['道路データの版', `<code>${esc(r.roadData)}</code>`],
    ['画質', esc(r.config.quality)], ['画面', `${r.config.width}×${r.config.height}（DPR ${r.config.dpr}）`], ['時刻・天候', `${r.config.hour}時・${esc(r.config.weather)}`], ['交通', `${esc(r.config.traffic)}・${num(r.config.trafficCount)}台`]])}
${table(['環境', ''], [['OS', esc(r.host.os)], ['CPU', `${esc(r.host.cpu)}（${r.host.cores}スレッド）`], ['RAM', `${num(r.host.ramGb)}GB（開始時の空き ${num(r.host.freeRamGb)}GB）`], ['ブラウザ', `${esc(b.name)} ${esc(b.version)}${r.config.headless ? '（画面なし）' : ''}`], ['WebGLレンダラー', esc(b.renderer ?? '取得できず')], ['GPU', esc(b.gpu?.devices?.map((d) => d.device).join(' / ') ?? '取得できず')],
    ['ハードウェアアクセラレーション', b.hardwareAcceleration === null || b.hardwareAcceleration === undefined ? '不明' : b.hardwareAcceleration ? '有効' : '無効（ソフトウェア描画）'], ['画面の更新間隔', `空のページで ${num(b.idleFrameMs, 2)}ms（約${num(b.refreshHz, 0)}Hz）・VSync ${r.config.vsync ? '有効' : '無効'}`], ['JSヒープ上限', `${num(b.heapLimit / 1048576, 0)}MB`]])}</div>
${r.sessions.map((s) => s.quality).filter(Boolean).length ? table(['画質の実際', '指定 → 実際', '内部解像度', '倍率（中央値・最小）', '劣化段階（最大・最後）', '劣化していた時間', '回復まで'], r.sessions.filter((s) => s.quality).map(({ id, quality: q }) => [esc(id), `${esc(q.requested)} → ${esc(q.actual)}`, q.internal ? `${q.internal.width}×${q.internal.height}` : '—', `${num(q.scaleMedian, 2)}・${num(q.scaleMin, 2)}`, `${q.stage?.worst ?? '—'}・${q.stage?.final ?? '—'}`, sec(q.stage?.degradedMs), q.stage?.worst ? (q.stage.recoveryMs === null ? '戻らず' : sec(q.stage.recoveryMs)) : '劣化なし'])) : ''}</section>
<section id="boot"><h2>起動と最終読み込み</h2>${r.sessions.map(bootHtml).join('')}</section>
<section id="perf"><h2>性能</h2>${segs.length ? table(['区間', '平均FPS', '中央値FPS', '1% LOW', '1% LOW（ゲームと同じ定義）', '0.1% LOW', 'p50', 'p90', 'p95', 'p99', 'p99.9', '最大'], segs.map(({ name, metrics: m }) => [esc(name), num(m.avgFps), num(m.medianFps), num(m.low1Fps), num(m.gameLow1Fps), m.low01Fps === null ? '1000フレーム未満' : num(m.low01Fps), num(m.p50Ms), num(m.p90Ms), num(m.p95Ms), num(m.p99Ms), num(m.p999Ms), num(m.maxMs)]), 'numeric') + `
<p class="muted">フレーム時間の単位はms。「ゲームと同じ定義」は250ms超のフレームを除いた値（frameStats.ts と同じ）。左の1% LOW は全フレームが対象。</p>` + table(['区間', 'CPU', '描画提出', 'GPU', 'Draw Call', '三角形', 'Geometry', 'Texture', 'ヒープ最大', '解像度倍率', '建物', 'MOB', 'Long Task/分', 'ゲーム内時間の進み'], segs.map(({ name, metrics: m, frames: f }) => [esc(name), num(m.cpuMs), num(m.renderMs), m.gpuMs === null ? '取得できず' : num(m.gpuMs), num(m.drawCalls, 0), num(m.triangles, 0), num(m.geometries, 0), num(m.textures, 0), `${num(m.heapPeakMb, 0)}MB`, num(m.scale, 2), num(m.buildings, 0), num(m.mob, 0), m.longTasksPerMin === null ? '取得できず' : num(m.longTasksPerMin), `${num((f.gameTimeRatio ?? NaN) * 100, 0)}%`]), 'numeric')
    + table(['超えた回数', ...STALL_LIMITS.map((k) => `${k}ms`), '全フレーム'], segs.map(({ name, frames: f }) => [esc(name), ...STALL_LIMITS.map((k) => num(f.over[String(k)])), num(f.frames)]), 'numeric') : '<p>走行・停止の計測区間はない。</p>'}
<p class="muted">計測の負荷: ${r.sessions.filter((s) => s.probe).map((s) => `${esc(s.id)} 1フレーム ${num(s.probe.perFrameMs, 3)}ms・1秒ごとの記録 ${num(s.probe.perSampleMs, 2)}ms${s.probe.hook === 'raf' ? '（ゲーム側の入口が無く、画面更新の間隔で代用）' : ''}`).join(' / ') || '記録なし'}</p></section>
<section id="charts"><h2>推移</h2><div class="filters"><label>ブラウザ起動 <select id="sess"></select></label><label>区間 <select id="seg"></select></label><span class="muted">グラフの上を動かすと同じ時刻の値を読める。数値の一覧は各CSVにある。</span></div><div id="plots"></div></section>
<section id="long"><h2>長いフレーム（100ms超）</h2>${longs.length ? table(['区間', '時刻', '長さ', '主因の目安', 'CPU', '描画提出', '読み込み', '位置', '速度', '直前の出来事・取得'], longs.sort((x, y) => y.ms - x.ms).slice(0, 60).map((l) => [esc(l.seg), sec(l.t), `${num(l.ms, 0)}ms`, esc(l.cause), num(l.cpu), num(l.render), num(l.stream), l.x === null ? '—' : `${l.x}, ${l.z}`, `${num(l.kmh, 0)}km/h`, esc([...l.events, ...l.requests].join('、') || '—')])) : '<p>なし</p>'}</section>
<section id="play"><h2>走行と操作</h2>${table(['ルート', '分類', '長さ', '想定時間', 'トンネル', '重点項目'], Object.values(r.routes).map((x) => [esc(x.name), esc(x.category), `${num(x.lengthM, 0)}m`, `約${x.estSec}秒`, x.tunnelM ? `${num(x.tunnelM, 0)}m` : 'なし', esc(x.focus.join('・'))]))}
${drives.length ? table(['走行', '結果', '走行距離', 'ゲーム内の時間', '最高速度', '衝突', '終わり方'], drives.map((d) => [esc(d.route), esc({ arrived: '到着', time: '時間まで走行', stuck: 'スタック', cancelled: '途中で解除', refused: '開始できず', 'wall-limit': '時間切れ（描画が遅い）', 'jump-failed': 'ジャンプ失敗' }[d.result] ?? d.result), `${num(d.distanceM, 0)}m`, `${num(d.gameSec)}秒`, `${num(d.maxKmh, 0)}km/h`, num(d.impacts), esc(d.reason)])) : ''}
${r.scenarios.filter((s) => s.controls).map((s) => table(['操作', '結果', '確認した内容'], s.controls.map((c) => [esc(c.name), badge(c.verdict), esc(c.detail)]))).join('')}
${r.scenarios.filter((s) => s.jumps?.length).map((s) => table(['ジャンプ先', '移動まで', '周囲が落ち着くまで'], s.jumps.map((j) => [esc(j.route), j.ok ? sec(j.movedMs) : '失敗', j.left ? `終わらない（${esc(Object.entries(j.left).map(([k, v]) => `${k} ${v}`).join('、'))}）` : sec(j.settledMs)]))).join('')}
${table(['音響', '状態', '最大', '音割れ', 'AudioNode（作成・回収）', 'トンネル通過'], r.sessions.map((s) => [esc(s.id), s.audio.available ? '計測できた' : `計測できず（${esc(s.audio.states?.join(',') || '出力なし')}）`, num(s.audio.peakMax, 2), s.audio.available ? `${num(s.audio.clippedShare * 100)}%` : '—', `${s.audio.nodesCreated ?? '—'}・${s.audio.nodesCollected ?? '—'}`, s.audio.tunnels?.map((t) => `実効値 ${num(t.before, 3)}→${num(t.inside, 3)}→${num(t.after, 3)}`).join('、') || 'なし']))}</section>
<section id="memory"><h2>メモリ</h2>${table(['ブラウザ起動', '最初', '最大', '最後', '上限', '測定時間', 'GC後の底の増え方', '常駐メモリ（全プロセス）'], r.sessions.filter((s) => s.heap).map((s) => [esc(s.id), `${num(s.heap.firstMb, 0)}MB`, `${num(s.heap.peakMb, 0)}MB`, `${num(s.heap.lastMb, 0)}MB`, `${num(s.heap.limitMb, 0)}MB`, `${num(s.heap.minutes)}分`, s.heap.floorTrend && s.heap.minutes >= 5 ? `${num(s.heap.floorTrend.perMin)}MB/分` : '5分未満のため判断しない', s.rss ? `${num(s.rss.totalMb, 0)}MB` : '取得できず']), 'numeric')}
${visits.map((s) => `<h3>${esc(s.title)}（${s.done}/${s.planned}${s.note ? `・${esc(s.note)}` : ''}）</h3>${table(['時点', 'ヒープ（GC前）', 'ヒープ（GC後）', 'Geometry', 'Texture', 'シェーダー', 'Worker', 'AudioNode', 'GPU推定', '劣化段階', '解像度倍率'], s.visits.map((v) => [esc(v.label), `${num(v.heapBeforeGcMb, 0)}MB`, v.heapMb === null ? '取得できず' : `${num(v.heapMb, 0)}MB`, num(v.geometries), num(v.textures), num(v.programs), num(v.workers), v.audioLive === null ? '取得できず' : num(v.audioLive), v.gpuMb === null ? '取得できず' : `${num(v.gpuMb, 0)}MB`, v.memoryStage ?? '—', num(v.scale, 2)]), 'numeric')}`).join('')}</section>
<section id="shots"><h2>画像</h2><p class="muted">造形や見た目の良し悪しは自動で判定していない。気になる画像は拡大して確かめる。</p>${r.images ? imagesHtml(r.images, img) : ''}<div class="shots">${shots.map((s) => `<figure><a href="${img(s.file, true)}" target="_blank"><img loading="lazy" src="${img(s.file)}" alt="${esc(s.title ?? s.id)}"></a><figcaption>${esc(s.title ?? s.id)}${s.stats ? `<br><span class="muted">明るさ ${num(s.stats.mean, 0)}・黒つぶれ ${num(s.stats.darkRatio * 100)}%・白飛び ${num(s.stats.brightRatio * 100)}%・劣化段階${s.memoryStage}</span>` : ''}</figcaption></figure>`).join('') || '<p>なし</p>'}</div></section>
<section id="checks"><h2>判定の全項目</h2><div class="filters"><label>判定 <select id="vf"><option value="">すべて</option>${Object.keys(LABEL).map((k) => `<option>${k}</option>`).join('')}</select></label></div><div id="allchecks">${table(['判定', '分類', '項目', '内容'], r.checks.map((c) => [badge(c.verdict), esc(c.group), esc(c.title), esc(c.detail)]))}</div></section>
<section id="not"><h2>今回は実施していないシナリオ</h2><p>${r.notRun.map((s) => esc(s.title)).join('、') || 'なし'}</p></section>
</main><script id="data" type="application/json">${JSON.stringify(charts).replace(/</g, '\\u003c')}</script><script>${CHART_SCRIPT}</script></body></html>`
}

function imagesHtml(images, img, base = '基準', head = '今回') {
  return images.map((i) => `<div class="cmp"><h3>${esc(i.title ?? i.id)}</h3><p>${i.comparable ? '' : `<b>参考値</b>: ${esc(i.reason)}<br>`}${typeof i.changedRatio === 'number' ? `変化した画素 ${num(i.changedRatio * 100)}%・SSIM ${num(i.ssim, 3)}・平均色差 ${num(i.meanDeltaE)}・輪郭の一致 ${num(i.edgeSimilarity, 2)}・明るさの分布の差 ${num(i.histogramDistance, 2)}・動く部分として除外 ${num(i.maskedRatio * 100)}%<br><span class="muted">領域別: ${Object.entries(i.regions).map(([k, v]) => `${k} ${v === null ? '除外' : `${num(v * 100, 0)}%`}`).join('・')}</span>` : ''}</p>
${i.diffFile ? `<div class="trio"><figure><img loading="lazy" src="${img(i.baseCopy)}"><figcaption>${base}</figcaption></figure><figure><img loading="lazy" src="${img(i.headFile)}"><figcaption>${head}</figcaption></figure><figure><img loading="lazy" src="${img(i.diffFile)}"><figcaption>差分（赤 = 変化、暗い灰 = 除外）</figcaption></figure></div>` : ''}</div>`).join('')
}

/** 基準側の画像を結果フォルダへ写す（フォルダごと渡しても見られるように） */
function copyBase(images, dir) {
  for (const i of images ?? []) {
    if (!i.baseFile) continue
    mkdirSync(join(dir, 'base'), { recursive: true })
    i.baseCopy = `base/${i.id}.png`
    if (existsSync(i.baseFile)) copyFileSync(i.baseFile, join(dir, i.baseCopy))
    delete i.baseFile
  }
}

const imageRef = (dir, inline) => (file, link = false) => (inline && file && existsSync(join(dir, file)) ? (link ? '#shots' : `data:image/png;base64,${readFileSync(join(dir, file)).toString('base64')}`) : esc(file))

export function markdown(r) {
  const seg = Object.entries(r.aggregates)
  const v = (g, k, d = 1) => { const x = g.values[k]; return x ? `${num(x.median, d)}${x.n > 1 ? `（${num(x.min, d)}〜${num(x.max, d)}）` : ''}` : '—' }
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  return `# QA結果: ${r.verdict}

- 対象: \`${r.git.sha ?? '不明'}\`${r.git.dirty ? '＋未コミットの変更' : ''}（${r.git.subject ?? ''}）
- 実行: ${r.startedAt} / プリセット ${r.config.preset} / 終了コード ${r.exitCode}
- 環境: ${r.host.os} / ${r.host.cpu} / RAM ${r.host.ramGb}GB / ${r.browser?.name} ${r.browser?.version}
- 描画: ${r.browser?.renderer}${r.performanceJudged ? '' : '（ソフトウェア描画。性能は未判定）'}
- 条件: 画質 ${r.config.quality} / ${r.config.width}x${r.config.height} / ${r.config.hour}時 / ${r.config.weather}
- 件数: ${Object.entries(r.counts).map(([k, n]) => `${k} ${n}`).join(' / ')}

## 問題・調べる項目

| 判定 | 分類 | 項目 | 内容 |
|---|---|---|---|
${r.checks.filter((c) => ['FAIL', 'WARN', 'INCONCLUSIVE'].includes(c.verdict)).map((c) => `| ${c.verdict} | ${c.group} | ${cell(c.title)} | ${cell(c.detail)} |`).join('\n') || '| | | なし | |'}

## 起動

| 起動 | 判定 | 起動時間 | 最終処理 | 通信 |
|---|---|---:|---:|---:|
${r.boots.map((b) => `| ${b.session}（${b.cache}） | ${b.verdict} | ${sec(b.bootMs)} | ${sec(b.finalMs)} | ${num(b.bytes / 1048576)}MB |`).join('\n')}

## 性能（中央値。括弧は反復の範囲）

| 区間 | 平均FPS | 1% LOW | 1% LOW（ゲーム定義） | p99 ms | CPU ms | GPU ms | Draw Call | ヒープ最大MB | 解像度倍率 | 劣化段階 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${seg.map(([k, g]) => `| ${k} | ${v(g, 'avgFps')} | ${v(g, 'low1Fps')} | ${v(g, 'gameLow1Fps')} | ${v(g, 'p99Ms')} | ${v(g, 'cpuMs')} | ${v(g, 'gpuMs')} | ${v(g, 'drawCalls', 0)} | ${v(g, 'heapPeakMb', 0)} | ${v(g, 'scale', 2)} | ${v(g, 'memoryStage', 0)} |`).join('\n') || '| なし | | | | | | | | | | |'}

## 今回は実施していないシナリオ

${r.notRun.map((s) => `- ${s.title}`).join('\n') || 'なし'}
`
}

export function writeReports(dir, result, sessions, { secrets = [], inlineImages = false } = {}) {
  copyBase(result.images, dir)
  const save = (name, text) => writeFileSync(join(dir, name), redact(text, secrets))
  // 長いフレームの一覧などは results.json に入れ、1フレームずつの生データは CSV に分ける
  save('results.json', JSON.stringify(result, null, 1))
  for (const s of sessions) {
    save(`frames-${s.name}.csv`, csv([FRAME_FIELDS, ...s.frames]))
    const keys = [...new Set(s.samples.flatMap((x) => Object.keys(x)))].filter((k) => !['work', 'hud', 'loading'].includes(k))
    save(`samples-${s.name}.csv`, csv([keys, ...s.samples.map((x) => keys.map((k) => x[k]))]))
    save(`log-${s.name}.json`, JSON.stringify({ console: s.console, errors: s.errors, events: s.events, resources: s.resources, longTasks: s.longTasks, audio: s.audio, physics: s.physics }))
  }
  save('summary.csv', csv([['session', 'segment', ...Object.keys(METRICS)], ...result.sessions.flatMap((s) => s.segments.filter((g) => g.metrics).map((g) => [s.id, g.name, ...Object.keys(METRICS).map((k) => g.metrics[k])]))]))
  save('boots.csv', csv([['session', 'cache', 'verdict', ...Object.keys(BOOT_METRICS)], ...result.boots.map((b) => [b.session, b.cache, b.verdict, ...Object.keys(BOOT_METRICS).map((k) => b[k])])]))
  save('report.md', markdown(result))
  save('report.html', html(result, sessions.map(chartData), imageRef(dir, inlineImages)))
}

export function writeCompareReport(dir, cmp, sides) {
  copyBase(cmp.images, dir)
  mkdirSync(join(dir, 'shots'), { recursive: true })
  for (const i of cmp.images) if (i.headFile && existsSync(join(sides.head.dir, i.headFile))) copyFileSync(join(sides.head.dir, i.headFile), join(dir, i.headFile))
  writeFileSync(join(dir, 'compare.json'), JSON.stringify(cmp, null, 1))
  writeFileSync(join(dir, 'compare.csv'), csv([['group', 'metric', 'base', 'baseMin', 'baseMax', 'head', 'headMin', 'headMax', 'change', 'verdict'], ...cmp.rows.map((r) => [r.group, r.label, r.base?.median, r.base?.min, r.base?.max, r.head?.median, r.head?.min, r.head?.max, r.change, r.verdict])]))
  const range = (v) => (v ? `${num(v.median, 2)}${v.n > 1 ? `<br><span class="muted">${num(v.min, 2)}〜${num(v.max, 2)}</span>` : ''}` : '—')
  const cls = (v) => (v.startsWith('悪化') ? 'FAIL' : v.startsWith('改善') ? 'PASS' : 'SKIP')
  const pct = (c) => (c === null ? '—' : `${c > 0 ? '+' : ''}${num(c * 100)}%`)
  const groups = [...new Set(cmp.rows.map((r) => r.group))]
  const name = (k) => `${esc(cmp.names?.[k] ?? k)}<br><code>${esc(cmp[k][0]?.sha?.slice(0, 9) ?? '不明')}</code>・${cmp.runs[k]}回`
  const status = cmp.comparable ? '<p>測定条件は一致している。</p>' : `<p class="banner">測定条件が違うため、この比較は参考値。性能の優劣は判断できない。</p>${table(['条件', '変更前', '変更後'], cmp.conditions.map((c) => [esc(c.name), esc(c.base), esc(c.head)]))}`
  writeFileSync(join(dir, 'compare.html'), `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA比較</title><style>${STYLE}</style></head><body class="viz-root"><header><div><p class="muted">shutoko 自動QA</p><h1>変更前後の比較</h1></div></header><main>
<section>${table(['変更前', '変更後'], [[name('base'), name('head')]])}${status}${cmp.performanceReference ? '<p class="banner">ソフトウェア描画の結果を含む。速さは実機のGPUの性能を表さない。</p>' : ''}${cmp.cautions.map((c) => `<p class="banner">${esc(c)}</p>`).join('')}${cmp.incomplete.length ? `<h3>実行できなかったシナリオ</h3><ul>${cmp.incomplete.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</section>
<section><h2>異常の増減</h2><h3>新しく出たもの</h3><ul>${cmp.newFindings.map((f) => `<li>${esc(f)}</li>`).join('') || '<li>なし</li>'}</ul><h3>出なくなったもの</h3><ul>${cmp.goneFindings.map((f) => `<li>${esc(f)}</li>`).join('') || '<li>なし</li>'}</ul></section>
<section><h2>数値</h2>${groups.map((g) => `<h3>${esc(g)}</h3>${table(['項目', '変更前', '変更後', '変化', '判断'], cmp.rows.filter((r) => r.group === g).map((r) => [esc(r.label), range(r.base), range(r.head), pct(r.change), `<span class="word ${cls(r.verdict)}">${esc(r.verdict)}</span>`]), 'numeric')}`).join('')}</section>
<section><h2>画像</h2>${cmp.images.length ? imagesHtml(cmp.images, imageRef(dir, false), '変更前', '変更後') : '<p>比べられる画像はない。</p>'}</section></main></body></html>`)
}
