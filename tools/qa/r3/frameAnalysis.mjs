/** フレーム時間の集計（純粋関数）。取れなかった値は null のままにし、0 で埋めない */
import { FRAME_FIELDS } from './probe.mjs'

export const STALL_LIMITS = [16.7, 25, 33.3, 50, 100, 200, 500, 1000]
/** ゲーム内の frameStats.ts・benchmark.ts と同じ除外基準 */
export const GAME_MAX_FRAME_MS = 250

const finite = (v) => typeof v === 'number' && Number.isFinite(v)
export const column = (rows, name) => {
  const i = FRAME_FIELDS.indexOf(name)
  return rows.map((r) => r[i])
}
export const quantile = (values, p) => {
  const v = values.filter(finite).sort((a, b) => a - b)
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))] : null
}
export const median = (values) => {
  const v = values.filter(finite).sort((a, b) => a - b)
  if (!v.length) return null
  const m = v.length >> 1
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}
export const mean = (values) => {
  const v = values.filter(finite)
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
}

/** 遅い側 ratio の平均から換算したfps。件数は切り捨て・最低1件（frameStats.ts と同じ） */
export function tailFps(sorted, ratio) {
  if (!sorted.length) return null
  const n = Math.max(1, Math.floor(sorted.length * ratio))
  let sum = 0
  for (let i = sorted.length - n; i < sorted.length; i++) sum += sorted[i]
  return 1000 / (sum / n)
}

/** ゲーム内の表示と同じ定義（250ms超を除外、10秒窓、100件または9秒ぶん必要）での各時点の 1% Low */
export function gameLow1Series(times, dts, stepMs = 1000) {
  const out = []
  let head = 0
  let next = null
  const win = []
  for (let i = 0; i < dts.length; i++) {
    if (!(dts[i] > 0) || dts[i] > GAME_MAX_FRAME_MS) continue
    win.push([times[i], dts[i]])
    while (head < win.length && win[head][0] <= times[i] - 10000) head++
    next ??= times[i] + stepMs
    if (times[i] < next) continue
    next = times[i] + stepMs
    const n = win.length - head
    if (n < 30 || (n < 100 && win[win.length - 1][0] - win[head][0] < 9000)) continue
    out.push({ t: times[i], fps: tailFps(win.slice(head).map((w) => w[1]).sort((a, b) => a - b), 0.01) })
  }
  return out
}

/** 1区間ぶんの集計。rows は FRAME_FIELDS の並び */
export function summarizeFrames(rows) {
  const dt = column(rows, 'dt').filter((v) => finite(v) && v > 0)
  const over = Object.fromEntries(STALL_LIMITS.map((l) => [String(l), dt.filter((v) => v > l).length]))
  if (!dt.length) return { frames: 0, over }
  const sorted = [...dt].sort((a, b) => a - b)
  const total = dt.reduce((a, b) => a + b, 0)
  const used = sorted.filter((v) => v <= GAME_MAX_FRAME_MS)
  const usedTotal = used.reduce((a, b) => a + b, 0)
  const series = gameLow1Series(column(rows, 't'), column(rows, 'dt'))
  const gt = column(rows, 'gameTime').filter(finite)
  const part = (name) => {
    const v = column(rows, name)
    return { median: median(v), mean: mean(v), p95: quantile(v, 0.95), samples: v.filter(finite).length }
  }
  return {
    frames: dt.length, seconds: total / 1000,
    // 全フレームが対象。長い停止を黙って外さない
    avgFps: 1000 / (total / dt.length), medianFps: 1000 / quantile(dt, 0.5),
    low1Fps: tailFps(sorted, 0.01), low01Fps: dt.length >= 1000 ? tailFps(sorted, 0.001) : null,
    p50: quantile(dt, 0.5), p90: quantile(dt, 0.9), p95: quantile(dt, 0.95), p99: quantile(dt, 0.99),
    p999: dt.length >= 1000 ? quantile(dt, 0.999) : null, max: sorted[sorted.length - 1], over,
    // ゲーム内の表示と同じ定義（250ms超を除外）
    game: {
      frames: used.length, excludedOver250: dt.length - used.length,
      avgFps: used.length ? 1000 / (usedTotal / used.length) : null, low1Fps: used.length ? tailFps(used, 0.01) : null,
      low1WindowMedian: median(series.map((s) => s.fps)), low1WindowMin: series.length ? Math.min(...series.map((s) => s.fps)) : null,
    },
    // 1フレームで進むゲーム内時間は最大0.1秒。10fpsを下回るとゲームの進みが実時間より遅くなる
    gameTimeRatio: gt.length > 1 ? Math.min(1.05, (gt[gt.length - 1] - gt[0]) / ((total - dt[0]) / 1000)) : null,
    cpu: part('cpu'), render: part('render'), gpu: part('gpu'), stream: part('stream'), traffic: part('traffic'), reflect: part('reflect'),
    drawCalls: part('calls'), triangles: part('triangles'), scale: { median: median(column(rows, 'scale')), min: quantile(column(rows, 'scale'), 0) },
  }
}

/** 長いフレームの一覧。直前2秒の出来事と、重なる Long Task・通信を添える */
export function longFrames(rows, { events = [], longTasks = [], resources = [] }, { minMs = 100, limit = 40 } = {}) {
  const f = (r, n) => r[FRAME_FIELDS.indexOf(n)]
  return rows
    .filter((r) => f(r, 'dt') > minMs)
    .sort((a, b) => f(b, 'dt') - f(a, 'dt'))
    .slice(0, limit)
    .map((r) => {
      const end = f(r, 't')
      const start = end - f(r, 'dt')
      const near = (e) => e.t >= start - 2000 && e.t <= end
      const cpu = f(r, 'cpu')
      const render = f(r, 'render')
      const busy = longTasks.filter((l) => l.t < end && l.t + l.ms > start).reduce((a, l) => a + Math.min(end, l.t + l.ms) - Math.max(start, l.t), 0)
      const own = (cpu ?? 0) + (render ?? 0)
      // 主因の目安。フレーム処理の外で塞がったのか、GPU・表示待ちなのかを分ける
      const cause = own > f(r, 'dt') * 0.5
        ? (f(r, 'stream') ?? 0) > own * 0.5 ? '周囲の読み込み' : (render ?? 0) > (cpu ?? 0) ? '描画の提出' : 'フレーム内のCPU処理'
        : busy > f(r, 'dt') * 0.5 ? 'フレーム処理の外（描画の完了待ち・GC・ほかの処理）' : 'GPU・表示待ち（スクリプトは空いている）'
      return {
        t: Math.round(end), ms: Math.round(f(r, 'dt')), cause, cpu: round(cpu), render: round(render), gpu: round(f(r, 'gpu')), stream: round(f(r, 'stream')),
        x: f(r, 'x'), z: f(r, 'z'), kmh: f(r, 'speed'), calls: f(r, 'calls'), scale: f(r, 'scale'),
        events: events.filter(near).slice(-6).map((e) => `${e.kind}: ${String(e.detail).slice(0, 80)}`),
        requests: resources.filter((e) => e.t + e.ms >= start - 2000 && e.t + e.ms <= end).slice(-6).map((e) => e.path),
      }
    })
    .sort((a, b) => a.t - b.t)
}
const round = (v) => (finite(v) ? Math.round(v * 10) / 10 : null)
