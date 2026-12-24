/** 見た目以外の異常の検出（純粋関数）。物理・音響・画質・ログを findings にまとめる */
import { analyzeQuality, analyzeStages } from './memoryAnalysis.mjs'
import { median } from './frameAnalysis.mjs'

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

/** 伏せ字。トークン・メール・ID らしい長い文字列・問い合わせ文字列を残さない */
export function maskText(text, max = 400) {
  const s = String(text ?? '')
    .replace(/(bearer\s+)[\w.~+/=-]+/gi, '$1***')
    .replace(/((?:token|password|passwd|secret|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*["']?)[^\s,;"']+/gi, '$1***')
    .replace(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi, '***@***')
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g, '$1')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '***')
    // 端末のユーザー名が入るフォルダ
    .replace(/([\\/](?:Users|home)[\\/])[^\\/\s:]+/g, '$1***')
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** kind: game=ゲームの不具合候補 / env=環境の都合 / harness=検証側の都合 */
export const finding = (id, severity, message, extra = {}) => ({ id, severity, kind: 'game', message, ...extra })

const PHYSICS = {
  nan: ['FAIL', '車両の位置・速度が数値でなくなった'], teleport: ['FAIL', '操作していないのに瞬間移動した'], fall: ['WARN', '急に落下した'],
  accel: ['WARN', '衝突以外で説明しにくい急な速度変化'], spin: ['WARN', '不自然に速い車体の回転'], drift: ['FAIL', '止まっているはずの車が勝手に動いた'],
}

export function physicsFindings(events, samples) {
  const out = []
  for (const [kind, [severity, label]] of Object.entries(PHYSICS)) {
    // 衝突したときの速度変化・回転は正常な動き
    const hits = events.filter((e) => e.kind === kind && !e.impact && (kind !== 'drift' || e.value > 1))
    if (hits.length) out.push(finding(`physics-${kind}`, severity, `${label}（${hits.length}回${kind === 'drift' ? `、最大${Math.max(...hits.map((h) => h.value))}m` : ''}）`, { at: hits[0].t, evidence: hits.slice(0, 5) }))
  }
  const live = samples.filter((s) => !s.loading && finite(s.x))
  const long = (test) => {
    // 2回以上続いたものだけ（1回だけの測り損ねを拾わない）
    let run = []
    let best = []
    for (const s of live) { if (test(s)) { run.push(s); if (run.length > best.length) best = [...run] } else run = [] }
    return best.length >= 2 ? best : null
  }
  const pick = (r) => r.slice(0, 3).map((s) => ({ t: s.t, x: Math.round(s.x), z: Math.round(s.z), road: s.road, kmh: Math.round(s.kmh ?? 0), roadGap: s.roadGap, camGap: s.camGap, groundGap: s.groundGap, integration: s.integration }))
  const checks = [
    ['car-floating', 'WARN', (s) => finite(s.roadGap) && s.onRoad && s.roadGap > 0.35, '車両が路面から浮いている'],
    ['car-sinking', 'WARN', (s) => finite(s.roadGap) && s.onRoad && s.roadGap < -0.3, '車両が路面に沈んでいる'],
    ['camera-underground', 'WARN', (s) => finite(s.camGap) && s.camGap < 0, 'カメラが地面の下にある'],
    ['road-not-drawn', 'WARN', (s) => s.roadDrawn === false && s.onRoad && s.finalActive === false, '道路の上にいるのに、その道路の路面が描かれていない'],
    // 掘割（周りの地面が高い）は正常なので、浅い食い違いだけを目視の候補にする
    ['ground-above-road', 'WARN', (s) => finite(s.groundGap) && s.onRoad && s.inTunnelEdge === false && s.onBridge === false && s.roadKind !== 'motorway' && s.groundGap < -0.4 && s.groundGap > -2.5, '一般道の路面より地面が高く、車が埋まって見える可能性がある'],
  ]
  for (const [id, sev, test, label] of checks) {
    const r = long(test)
    if (r) out.push(finding(id, sev, `${label}（${r.length}秒続いた）`, { at: r[0].t, evidence: pick(r) }))
  }
  return out
}

/** 音響。取れない環境（出力が動いていない）では判定しない */
export function audioAnalysis(rows, totals) {
  const run = rows.filter((r) => r.state === 'running' && finite(r.peak))
  const base = {
    contexts: totals?.audioNodes?.contexts ?? null, states: [...new Set(rows.map((r) => r.state))], measured: run.length,
    nodesCreated: totals?.audioNodes?.created ?? null, nodesCollected: totals?.audioNodes?.collected ?? null,
  }
  if (run.length < 8) return { ...base, available: false, findings: [] }
  const findings = []
  const evidence = (r) => r.slice(0, 4).map((q) => ({ t: q.t, peak: q.peak, clip: q.clip, toneHz: q.toneHz, tunnel: q.tunnel }))
  // 音として聞こえる範囲（±1）を桁違いに超えたら、割れではなく計算の発散
  const huge = run.filter((r) => r.peak > 8)
  if (huge.length) {
    const grow = huge.findIndex((r) => r.bad > 0)
    findings.push(finding('audio-diverge', 'FAIL', `音の計算が発散した（最大 ${Math.max(...huge.map((r) => r.peak)).toExponential(1)}、正常は1以下、${huge[0].toneHz}Hz、トンネル度合い ${huge[0].tunnel}）`, { at: huge[0].t, evidence: evidence(huge.slice(0, grow > 0 ? grow : undefined)) }))
  }
  const bad = run.filter((r) => r.bad > 0)
  if (bad.length) {
    const after = run.filter((r) => r.t > bad[bad.length - 1].t).length
    findings.push(finding('audio-nan', 'FAIL', `音の出力が壊れた（数値でない値が${bad.length}回）。${after >= 4 ? 'そのあと音は戻った' : '以後は正しく鳴らない'}`, { at: bad[0].t, evidence: evidence(bad) }))
  }
  const streak = (test) => {
    let cur = []
    let best = []
    for (const r of run) { if (test(r)) { cur.push(r); if (cur.length > best.length) best = [...cur] } else cur = [] }
    return best
  }
  const clip = streak((r) => r.clip > 0.002 && r.peak <= 8)
  if (clip.length >= 4) findings.push(finding('audio-clipping', 'WARN', `音割れが約${(clip.length * 0.25).toFixed(1)}秒続いた（最大 ${Math.max(...clip.map((r) => r.peak)).toFixed(2)}）`, { at: clip[0].t, evidence: evidence(clip) }))
  // 振り切れ: 音量の上限に張り付くと波形が四角くなり、実効値が最大値とほぼ同じになる（普通の音は0.5以下）
  const pinned = streak((r) => r.peak > 0.5 && r.peak <= 8 && r.rms > r.peak * 0.85)
  if (pinned.length >= 6) findings.push(finding('audio-saturated', 'FAIL', `音量の上限に振り切れたままになった（約${Math.round((pinned[pinned.length - 1].t - pinned[0].t) / 1000)}秒、${pinned[0].toneHz}Hz、最大 ${Math.max(...pinned.map((r) => r.peak)).toFixed(2)}、トンネル度合い ${pinned[0].tunnel}）`, { at: pinned[0].t, evidence: evidence(pinned) }))
  // 発振: 1つの周波数がほぼ全部を占める大きな音が、同じ高さで続く
  const tone = streak((r) => r.toneDb !== null && r.toneDb > -1.5 && r.peak > 0.5 && r.peak <= 8 && r.toneHz > 60)
  if (tone.length >= 6 && Math.max(...tone.map((r) => r.toneHz)) - Math.min(...tone.map((r) => r.toneHz)) < 40) {
    findings.push(finding('audio-oscillation', 'WARN', `発振の疑い（${tone[0].toneHz}Hz が約${(tone.length * 0.25).toFixed(1)}秒）`, { at: tone[0].t, evidence: evidence(tone) }))
  }
  // トンネルへ入った直後の音の跳ね上がり、出たあとの残り
  const passes = []
  for (let i = 1; i < run.length; i++) {
    if (run[i].tunnel > 0.05 && run[i - 1].tunnel <= 0.05) passes.push({ enter: i, exit: null })
    if (run[i].tunnel <= 0.05 && run[i - 1].tunnel > 0.05 && passes.length) passes[passes.length - 1].exit = i
  }
  const rms = (list) => median(list.map((r) => r.rms))
  const tunnels = passes.map((p) => {
    const before = rms(run.slice(Math.max(0, p.enter - 12), p.enter))
    const entering = run.slice(p.enter, p.enter + 20)
    const inside = rms(run.slice(p.enter + 20, (p.exit ?? run.length)))
    const after = p.exit === null ? null : rms(run.slice(p.exit + 16, p.exit + 28))
    return { at: run[p.enter].t, exitAt: p.exit === null ? null : run[p.exit].t, before, entryPeak: entering.length ? Math.max(...entering.map((r) => r.peak)) : null, entryRms: entering.length ? Math.max(...entering.map((r) => r.rms)) : null, inside, after }
  })
  // 壊れたあとの値で、進入・退出の大小は比べない
  for (const t of huge.length || bad.length ? [] : tunnels) {
    if (finite(t.before) && t.before > 0.001 && t.entryRms > t.before * 4 && t.entryPeak > 0.7) findings.push(finding('audio-tunnel-entry', 'WARN', `トンネル進入直後に音が急に大きくなった（実効値 ${t.before.toFixed(3)} → ${t.entryRms.toFixed(3)}）`, { at: t.at, evidence: [t] }))
    if (finite(t.after) && finite(t.before) && t.before > 0.001 && t.after > t.before * 3) findings.push(finding('audio-tunnel-residue', 'WARN', `トンネルを出て4秒以上たっても音が残っている（${t.before.toFixed(3)} → ${t.after.toFixed(3)}）`, { at: t.exitAt, evidence: [t] }))
  }
  return { ...base, available: true, peakMax: Math.max(...run.map((r) => r.peak)), rmsMedian: rms(run), clippedShare: run.filter((r) => r.clip > 0).length / run.length, tunnels, findings }
}

/** 指定した画質どおりに描けているか */
export function qualityFindings(samples, requested, thresholds) {
  const q = analyzeQuality(samples, requested)
  if (!q) return { quality: null, findings: [] }
  const out = []
  if (q.memorySaver) out.push(finding('quality-memory-saver', 'WARN', '省メモリ起動になっている（前回の異常終了とみなされた）'))
  if (!q.presetMatches) out.push(finding('quality-preset', 'WARN', `指定した画質（${requested}）と実際（${q.actual}）が違う`))
  const min = thresholds.minResolutionScale
  if (min !== null && q.relativeMin < min) out.push(finding('quality-resolution', 'WARN', `内部解像度が指定の${Math.round(q.relativeMin * 100)}%まで下がった（倍率 ${q.scaleMin.toFixed(2)}、下限の設定は${Math.round(min * 100)}%）`, { evidence: [{ scaleMin: q.scaleMin, dynScaleMin: q.dynScaleMin, nominal: q.nominalScale }] }))
  const st = q.stage
  if (st && thresholds.maxMemoryStage !== null && st.worst > thresholds.maxMemoryStage) {
    const back = st.recoveryMs !== null ? `${Math.round(st.recoveryMs / 1000)}秒で戻った` : `戻らないまま${Math.round((st.observedAfterMs ?? 0) / 1000)}秒経過`
    out.push(finding('quality-memory-stage', st.worst >= 3 && st.recoveryMs === null ? 'FAIL' : 'WARN', `メモリ劣化段階${st.worst}へ移行し、${back}`, { at: st.firstDegradedAt, evidence: st.spans.slice(0, 8) }))
  }
  if (q.radiusScale !== null && q.radiusScale < 1) out.push(finding('quality-radius', 'WARN', `読み込み半径が${Math.round(q.radiusScale * 100)}%に縮んだまま（建物は指定${q.buildingRadius}m → 約${Math.round(q.buildingRadius * q.radiusScale)}m）`))
  if (q.waterExpected && q.waterReflection === false) out.push(finding('quality-water', 'WARN', '水面の平面反射が無効になっている（画質の指定では有効）'))
  return { quality: q, findings: out }
}

/** 時刻を止めているのに太陽の向きが変わる等、環境の急変 */
export function environmentFindings(samples) {
  const s = samples.filter((q) => finite(q.sunX) && !q.loading && q.finalActive === false)
  const out = []
  let worst = null
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1]
    const b = s[i]
    // 検証側が時刻を変えた区間は比べない
    if (a.seg !== b.seg || Math.abs((a.hour ?? 0) - (b.hour ?? 0)) > 0.05) continue
    const dot = Math.min(1, a.sunX * b.sunX + a.sunY * b.sunY + a.sunZ * b.sunZ)
    const deg = (Math.acos(dot) * 180) / Math.PI
    if (deg > 5 && (!worst || deg > worst.deg)) worst = { t: b.t, deg: Math.round(deg), hour: b.hour }
  }
  if (worst) out.push(finding('sun-jump', 'WARN', `時刻が変わらないのに太陽が${worst.deg}度動いた`, { at: worst.t, evidence: [worst] }))
  return out
}

/** MOB・建物が走行中にごっそり消えていないか */
export function populationFindings(samples, { trafficMode }) {
  const out = []
  const live = samples.filter((q) => !q.loading && q.finalActive === false && (q.streamPending ?? 0) === 0)
  if (live.length < 10) return out
  const none = live.filter((q) => q.buildings === 0)
  if (none.length > live.length * 0.5) out.push(finding('buildings-missing', 'WARN', `建物が1棟も無い時間が${Math.round((none.length / live.length) * 100)}%ある`, { evidence: none.slice(0, 3).map((q) => ({ t: q.t, x: Math.round(q.x), z: Math.round(q.z), road: q.road })) }))
  if (trafficMode !== 'none' && live.every((q) => (q.mob ?? 0) === 0)) out.push(finding('mob-missing', 'WARN', 'ほかの車が一度も表示されない'))
  return out
}

/** コンソール・例外・WebGL。既知の無害な行は数えない */
const NOISE = /GL Driver Message|KHR_parallel_shader_compile|Failed to load resource.*favicon/i
export function logFindings({ console: lines, errors, totals, failedRequests, serverErrors, trafficMode }) {
  const out = []
  const shader = lines.filter((l) => /シェーダー\] コンパイルに失敗|THREE\.WebGLProgram|Shader Error/.test(l.text))
  if (shader.length) out.push(finding('shader-error', 'FAIL', `シェーダーのコンパイル失敗（${shader.length}件）`, { at: shader[0].t, evidence: shader.slice(0, 3).map((l) => l.text) }))
  const gl = lines.filter((l) => /GL_INVALID|WebGL: INVALID|WebGL: CONTEXT/.test(l.text))
  if (gl.length) out.push(finding('webgl-error', 'WARN', `WebGL のエラー（${gl.length}件）`, { at: gl[0].t, evidence: gl.slice(0, 3).map((l) => l.text) }))
  if (totals?.contextLost) out.push(finding('context-lost', 'FAIL', `WebGL コンテキストを${totals.contextLost}回失った`))
  const fromWorker = errors.filter((e) => e.kind === 'worker')
  const js = errors.filter((e) => e.kind !== 'worker')
  if (js.length) out.push(finding('js-error', 'FAIL', `JavaScript の例外（${js.length}件）`, { at: js[0].t, evidence: js.slice(0, 5).map((e) => e.text) }))
  // 交通なしの設定では、交通用 Worker がデータ無しで止まるのは検証側の都合
  const trafficOff = trafficMode === 'none'
  if (fromWorker.length) out.push(finding('worker-error', trafficOff ? 'INFO' : 'FAIL', `Worker が停止・例外（${fromWorker.length}件）`, { kind: trafficOff ? 'harness' : 'game', at: fromWorker[0].t, evidence: fromWorker.slice(0, 3).map((e) => e.text) }))
  const err = lines.filter((l) => l.type === 'error' && !NOISE.test(l.text) && !shader.includes(l) && !/Failed to load resource/.test(l.text))
  if (err.length) out.push(finding('console-error', 'WARN', `コンソールのエラー（${err.length}件）`, { at: err[0].t, evidence: [...new Set(err.map((l) => l.text))].slice(0, 5) }))
  const missing = Object.entries(serverErrors ?? {}).filter(([k]) => !(trafficOff && k.includes('/road/network.')))
  if (missing.length) out.push(finding('http-error', 'WARN', `取得に失敗したファイル（${missing.length}種類）`, { evidence: missing.slice(0, 8).map(([k, n]) => `${k} ×${n}`) }))
  const failed = (failedRequests ?? []).filter((r) => !/ERR_ABORTED/.test(r.error))
  if (failed.length) out.push(finding('request-failed', 'WARN', `通信の失敗（${failed.length}件）`, { evidence: failed.slice(0, 5) }))
  return out
}

export { analyzeStages }
