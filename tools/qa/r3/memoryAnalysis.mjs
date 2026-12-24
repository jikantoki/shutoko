/** メモリの分析（純粋関数）。GC による上下と、戻らない増加を分ける */
import { median } from './frameAnalysis.mjs'

const MB = 1048576
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/** 直線の傾き（1分あたり）と、増えた回数の割合 */
export function trend(points) {
  const p = points.filter((q) => finite(q.v) && finite(q.t))
  if (p.length < 3) return null
  const mt = p.reduce((a, q) => a + q.t, 0) / p.length
  const mv = p.reduce((a, q) => a + q.v, 0) / p.length
  let top = 0
  let bottom = 0
  for (const q of p) { top += (q.t - mt) * (q.v - mv); bottom += (q.t - mt) ** 2 }
  let up = 0
  let down = 0
  for (let i = 1; i < p.length; i++) { if (p[i].v > p[i - 1].v) up++; else if (p[i].v < p[i - 1].v) down++ }
  return { perMin: bottom ? (top / bottom) * 60000 : 0, first: p[0].v, last: p[p.length - 1].v, growth: p[p.length - 1].v - p[0].v, up, down, points: p.length }
}

/** GC直後の底だけを拾う（区間を分け、それぞれの最小値）。のこぎり状の上下に惑わされない */
export function heapFloor(samples, buckets = 8) {
  const s = samples.filter((q) => finite(q.heap))
  if (s.length < buckets * 2) return null
  const t0 = s[0].t
  const span = (s[s.length - 1].t - t0) / buckets || 1
  const out = []
  for (let i = 0; i < buckets; i++) {
    const b = s.filter((q) => q.t >= t0 + span * i && (i === buckets - 1 || q.t < t0 + span * (i + 1)))
    if (b.length) out.push(b.reduce((a, q) => (q.heap < a.heap ? q : a)))
  }
  return out.map((q) => ({ t: q.t, v: q.heap / MB }))
}

/**
 * 同じ地点・同じ状態へ戻るたびの値で漏れを見る（一番確かな方法）。
 * visits: [{ t, heapMb, geometries, textures, programs, workers, audioLive, ... }]（GC後の値）
 */
export function analyzeVisits(visits, { heapTolMb = 60 } = {}) {
  const tol = { heapMb: heapTolMb, geometries: 0.05, textures: 0.05, programs: 0.1, workers: 0, audioLive: 0.2, domNodes: 0.2, gpuMb: 0.1 }
  const out = {}
  for (const [key, limit] of Object.entries(tol)) {
    // 最初の1回は作り置きの分が乗るので、比較の起点にしない
    const points = visits.slice(1).map((v) => ({ t: v.t, v: v[key] }))
    const tr = trend(points)
    if (!tr) { out[key] = { verdict: 'INCONCLUSIVE', reason: `再訪が足りない（有効${points.filter((p) => finite(p.v)).length}回、3回以上必要）` }; continue }
    const allowed = key === 'heapMb' || key === 'workers' ? limit : Math.max(3, Math.abs(tr.first) * limit)
    const steady = tr.up >= (tr.points - 1) * 0.7 && tr.growth > allowed
    out[key] = { verdict: steady ? 'WARN' : 'PASS', ...tr, allowed, reason: steady ? `戻るたびに増えている（${fmt(tr.first)} → ${fmt(tr.last)}）` : '戻るたびの継続的な増加はない' }
  }
  return out
}
const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10)

/** 劣化段階・解像度の推移。いつ下がり、戻ったか、どれだけ続いたか */
export function analyzeStages(samples) {
  const s = samples.filter((q) => finite(q.memoryStage))
  if (!s.length) return null
  const spans = []
  for (const q of s) {
    const cur = spans[spans.length - 1]
    if (!cur || cur.stage !== q.memoryStage) spans.push({ stage: q.memoryStage, from: q.t, to: q.t })
    else cur.to = q.t
  }
  for (let i = 0; i < spans.length - 1; i++) spans[i].to = spans[i + 1].from
  const end = s[s.length - 1].t
  const first = spans.find((p) => p.stage > 0)
  const worst = Math.max(...spans.map((p) => p.stage))
  let recovery = null
  if (first) {
    const back = spans.find((p) => p.from > first.from && p.stage === 0)
    recovery = back ? back.from - first.from : null
  }
  return {
    spans, worst, final: spans[spans.length - 1].stage, degradedMs: spans.filter((p) => p.stage > 0).reduce((a, p) => a + p.to - p.from, 0),
    firstDegradedAt: first?.from ?? null, recoveryMs: recovery, observedAfterMs: first ? end - first.from : null,
  }
}

/** 画質の指定と実際のずれ。fps が良くても画質を落としていれば改善とみなさないための材料 */
export function analyzeQuality(samples, requested) {
  const s = samples.filter((q) => finite(q.scale) && !q.loading)
  if (!s.length) return null
  const nominal = median(s.map((q) => q.pixelRatio))
  const ratio = s.map((q) => q.scale / (q.pixelRatio || 1))
  const last = s[s.length - 1]
  const names = { low: '低', mid: '中', high: '高', ultra: '最高' }
  return {
    requested, actual: last.quality, presetMatches: last.quality === names[requested], memorySaver: last.memorySaver,
    nominalScale: nominal, scaleMedian: median(s.map((q) => q.scale)), scaleMin: Math.min(...s.map((q) => q.scale)),
    relativeMedian: median(ratio), relativeMin: Math.min(...ratio), dynScaleMin: Math.min(...s.map((q) => q.dynScale ?? 1)),
    internal: last.width ? { width: Math.round(last.width * last.scale), height: Math.round(last.height * last.scale) } : null,
    canvas: { width: last.canvasW, height: last.canvasH }, stage: analyzeStages(s),
    radiusScale: { 0: 1, 1: 1, 2: 0.7, 3: 0.55, 4: 0.45 }[last.memoryStage] ?? null,
    buildingRadius: last.buildingRadius, roadRadius: last.roadRadius, mobRadius: last.mobRadius,
    waterExpected: (last.waterQuality ?? 0) >= 2, waterReflection: last.waterReflection,
  }
}

/** 測定が長いときの、GC後の底の増え方 */
export function analyzeHeap(samples) {
  const s = samples.filter((q) => finite(q.heap) && !q.loading)
  if (!s.length) return null
  const floor = heapFloor(s)
  return {
    firstMb: s[0].heap / MB, lastMb: s[s.length - 1].heap / MB, peakMb: Math.max(...s.map((q) => q.heap)) / MB,
    medianMb: median(s.map((q) => q.heap)) / MB, limitMb: finite(s[0].heapLimit) ? s[0].heapLimit / MB : null,
    minutes: (s[s.length - 1].t - s[0].t) / 60000, floor, floorTrend: floor ? trend(floor) : null,
  }
}
