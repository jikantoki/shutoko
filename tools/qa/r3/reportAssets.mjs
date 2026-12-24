/** レポートの見た目とグラフ。外部のファイルやサイトは一切読まない */
export const STYLE = `
.viz-root{color-scheme:light;--bg:#f6f7f8;--surface-1:#fff;--text-primary:#191919;--text-secondary:#666;--line:#e3e5e8;--series-1:#257de0;--series-2:#f47230;--series-3:#00b894;--good:#0b7a2b;--warn:#8a5a00;--bad:#c22a2b;--soft:#eef0f2}
@media(prefers-color-scheme:dark){.viz-root{color-scheme:dark;--bg:#111213;--surface-1:#191919;--text-primary:#efefef;--text-secondary:#9c9c9c;--line:#303234;--series-1:#338ced;--series-2:#e76624;--series-3:#00a888;--good:#4fc46c;--warn:#e0a53a;--bad:#f07a7b;--soft:#242628}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text-primary);font:15px/1.65 "Yu Gothic UI","Hiragino Sans","Noto Sans JP",system-ui,sans-serif}
header{display:flex;flex-wrap:wrap;gap:24px;justify-content:space-between;align-items:end;max-width:1320px;margin:auto;padding:28px 24px 12px}h1{margin:0;font-size:26px;display:flex;gap:12px;align-items:center}h2{font-size:19px;margin:0 0 12px}h3{font-size:15px;margin:20px 0 6px}p{margin:6px 0}
.counts{display:flex;gap:22px}.counts div{display:flex;flex-direction:column;align-items:center}.counts b{font-size:22px;line-height:1.2}.counts span,.muted{color:var(--text-secondary);font-size:13px}
nav{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 24px;display:flex;gap:4px 18px;flex-wrap:wrap;max-width:1320px;margin:auto}nav a{color:var(--text-primary);text-decoration:none;font-size:13.5px}nav a:hover{text-decoration:underline}
main{max-width:1320px;margin:auto;padding:16px 24px 60px}section{background:var(--surface-1);border:1px solid var(--line);border-radius:8px;padding:20px;margin:0 0 16px;scroll-margin-top:52px}
.banner{max-width:1320px;margin:8px auto;padding:10px 24px;border-left:4px solid var(--warn);background:var(--soft)}
.scroll{overflow-x:auto;margin:8px 0}table{border-collapse:collapse;width:100%;font-size:13.5px}th{text-align:left;font-weight:600;color:var(--text-secondary);white-space:nowrap}th,td{padding:6px 12px 6px 0;border-bottom:1px solid var(--line);vertical-align:top}td:first-child{white-space:nowrap}.numeric td:not(:first-child),.numeric th:not(:first-child),.num2 td:last-child,.num2 th:last-child{text-align:right;font-variant-numeric:tabular-nums}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(420px,100%),1fr));gap:0 32px;align-items:start}
.badge{display:inline-flex;gap:5px;align-items:center;font-size:12px;font-weight:700;white-space:nowrap}h1 .badge{font-size:16px}.badge i{font-style:normal;display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;color:var(--surface-1);background:var(--text-secondary);font-size:11px}.PASS i{background:var(--good)}.WARN i{background:var(--warn)}.FAIL i{background:var(--bad)}.PASS{color:var(--good)}.WARN{color:var(--warn)}.FAIL{color:var(--bad)}.SKIP,.INCONCLUSIVE{color:var(--text-secondary)}
pre{background:var(--soft);padding:10px;border-radius:6px;overflow-x:auto;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}code{overflow-wrap:anywhere}summary{cursor:pointer;padding:6px 0}
.filters{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;margin-bottom:8px}select{font:inherit;padding:4px 8px;background:var(--surface-1);color:inherit;border:1px solid var(--line);border-radius:6px}
.plot{margin:14px 0 4px}.plot .head{display:flex;flex-wrap:wrap;gap:4px 16px;align-items:baseline;font-size:13.5px}.plot .head b{font-weight:600}.key{display:inline-flex;align-items:center;gap:6px;color:var(--text-secondary)}.key::before{content:"";width:14px;height:2px;background:var(--c)}.plot svg{display:block;width:100%;height:150px}.plot text{fill:var(--text-secondary);font-size:11px}.read{margin-left:auto;font-variant-numeric:tabular-nums}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(300px,100%),1fr));gap:16px}.trio{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:12px}figure{margin:0}img{width:100%;display:block;border-radius:4px;background:var(--soft)}figcaption{font-size:13px;padding-top:4px}
@media print{nav{position:static}section{break-inside:avoid}}
`

/** 1つの単位に1つのグラフ。横軸（時刻）と読み取り線は全部で共有する */
export const CHART_SCRIPT = `
(() => {
const D = JSON.parse(document.getElementById('data').textContent)
const $ = (i) => document.getElementById(i)
const vf = $('vf')
if (vf) vf.onchange = () => document.querySelectorAll('#allchecks tbody tr').forEach((r) => { r.hidden = vf.value && !r.querySelector('.badge.' + vf.value) })
const S = $('sess'), G = $('seg'), P = $('plots')
if (!D.length) { P.textContent = '記録なし'; return }
const PLOTS = [
  ['フレーム時間', 'ms', 'frames', [[1, '中央値', 1], [2, '最大', 2]], 1],
  ['CPU・描画提出・GPU', 'ms', 'frames', [[3, 'CPU', 1], [4, '描画提出', 2], [5, 'GPU', 3]], 1],
  ['JSヒープ', 'MB', 'samples', [[1, 'ヒープ', 1]]],
  ['内部解像度倍率', '倍', 'samples', [[2, '倍率', 1]], 2],
  ['メモリ劣化段階', '段階', 'samples', [[3, '段階', 1]], 0, 4, true],
  ['Draw Call', '回', 'frames', [[6, 'Draw Call', 1]]],
  ['Geometry数・Texture数', '個', 'samples', [[4, 'Geometry', 1], [5, 'Texture', 2]]],
  ['速度', 'km/h', 'samples', [[6, '速度', 1]]],
]
S.innerHTML = D.map((d, i) => '<option value="' + i + '">' + d.id + '</option>').join('')
const fmt = (v, d) => v == null ? '—' : v.toLocaleString('ja-JP', { maximumFractionDigits: d })
const nice = (m) => { if (!(m > 0)) return 1; const e = 10 ** Math.floor(Math.log10(m)); return [1, 2, 2.5, 5, 10].find((k) => k * e >= m) * e }
const NS = 'http://www.w3.org/2000/svg'
const el = (n, a, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p && p.appendChild(e); return e }
let views = []
function fillSegs() {
  const d = D[S.value]
  G.replaceChildren(new Option('全体（起動を含む）', ''), ...d.segments.map((s, i) => new Option(s.name, i)))
  const f = d.segments.findIndex((s) => s.kind === 'drive')
  G.value = f >= 0 ? f : ''
}
function draw() {
  const d = D[S.value], g = G.value === '' ? null : d.segments[G.value]
  const all = [...d.frames.map((r) => r[0]), ...d.samples.map((r) => r[0])]
  const t0 = g ? g.t0 : Math.min(...all), t1 = Math.max(g ? g.t1 : Math.max(...all), t0 + 1)
  P.replaceChildren(); views = []
  const W = Math.max(320, P.clientWidth), H = 150, L = 52, R = 12, T = 8, B = 20
  const X = (t) => L + (t - t0) / (t1 - t0) * (W - L - R)
  for (const [title, unit, src, series, digits = 0, fixed, step] of PLOTS) {
    const rows = d[src].filter((r) => r[0] >= t0 && r[0] <= t1)
    const used = series.filter(([i]) => rows.some((r) => r[i] != null))
    const box = document.createElement('div'); box.className = 'plot'
    const head = document.createElement('div'); head.className = 'head'
    head.innerHTML = '<b>' + title + '（' + unit + '）</b>' + (used.length > 1 ? used.map(([, n, c]) => '<span class="key" style="--c:var(--series-' + c + ')">' + n + '</span>').join('') : '') + '<span class="read"></span>'
    box.append(head); P.append(box)
    if (!used.length) { head.querySelector('.read').textContent = 'この区間では取得できていない'; continue }
    const max = fixed ?? nice(Math.max(...rows.flatMap((r) => used.map(([i]) => r[i] ?? 0))))
    const Y = (v) => T + (1 - Math.min(v, max) / max) * (H - T - B)
    const svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', role: 'img', 'aria-label': title + 'の推移' }); box.append(svg)
    for (const k of fixed ? [0, 2, 4] : [0, max / 2, max]) {
      el('line', { x1: L, x2: W - R, y1: Y(k), y2: Y(k), stroke: 'var(--line)' }, svg)
      el('text', { x: L - 6, y: Y(k) + 4, 'text-anchor': 'end' }, svg).textContent = fmt(k, max < 5 ? 2 : 0)
    }
    for (let i = 0; i <= 4; i++) el('text', { x: L + (W - L - R) * i / 4, y: H - 4, 'text-anchor': i ? i === 4 ? 'end' : 'middle' : 'start' }, svg).textContent = fmt((t0 + (t1 - t0) * i / 4) / 1000, 0) + '秒'
    for (const [i, , c] of used) {
      let p = '', pen = false, y0 = 0
      for (const r of rows) { if (r[i] == null) { pen = false; continue } const x = X(r[0]).toFixed(1), y = Y(r[i]).toFixed(1); p += pen ? (step ? 'V' + y0 : '') + 'L' + x + ' ' + (step ? y0 : y) + (step ? 'V' + y : '') : 'M' + x + ' ' + y; y0 = y; pen = true }
      el('path', { d: p, fill: 'none', stroke: 'var(--series-' + c + ')', 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg)
    }
    const cross = el('line', { y1: T, y2: H - B, stroke: 'var(--text-secondary)', visibility: 'hidden' }, svg)
    views.push({ svg, cross, rows, used, digits, out: head.querySelector('.read') })
  }
  const move = (e) => {
    const b = e.currentTarget.getBoundingClientRect(), t = t0 + ((e.clientX - b.left) / b.width * W - L) / (W - L - R) * (t1 - t0)
    for (const v of views) {
      const r = v.rows.reduce((a, q) => Math.abs(q[0] - t) < Math.abs(a[0] - t) ? q : a)
      v.cross.setAttribute('x1', X(r[0])); v.cross.setAttribute('x2', X(r[0])); v.cross.setAttribute('visibility', 'visible')
      v.out.textContent = fmt(r[0] / 1000, 1) + '秒: ' + v.used.map(([i, n]) => (v.used.length > 1 ? n + ' ' : '') + fmt(r[i], v.digits)).join(' / ')
    }
  }
  const leave = () => views.forEach((v) => { v.cross.setAttribute('visibility', 'hidden'); v.out.textContent = '' })
  for (const v of views) { v.svg.addEventListener('pointermove', move); v.svg.addEventListener('pointerleave', leave) }
}
S.onchange = () => { fillSegs(); draw() }
G.onchange = draw
let timer; addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(draw, 150) })
fillSegs(); draw()
})()
`
