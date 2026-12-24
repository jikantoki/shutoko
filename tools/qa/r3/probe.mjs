/**
 * ページ内の計測器。アプリのコードより先に入れ、ゲーム本体は変えずに観測だけする。
 *
 * フレームごとの値は、ゲームが毎フレーム呼ぶ frameStats.push を包んで読む
 * （ゲーム内の 1% Low と同じ入力になる）。CPU・描画提出の時間は、ゲームが持つ
 * 移動平均（係数0.05）から逆算して1フレームぶんに戻す。
 * 入口が見つからない版では requestAnimationFrame の間隔だけで代用し、その旨を残す。
 *
 * 計測自体にかかった時間も毎フレーム積み、レポートに出す。
 */

export const FRAME_FIELDS = [
  't', 'dt', 'cpu', 'render', 'gpu', 'stream', 'traffic', 'reflect', 'calls', 'triangles',
  'x', 'z', 'speed', 'scale', 'gameTime',
]

/** addInitScript に渡す本体。外の変数は参照できない */
export function installProbe(opts) {
  if (window.__qa) return
  const now = () => performance.now()
  const qa = (window.__qa = {
    opts, frames: [], samples: [], events: [], longTasks: [], resources: [], audio: [], physics: [], errors: [],
    overheadMs: 0, overheadFrames: 0, hook: 'none', segment: null, contextLost: 0, contextRestored: 0,
    workers: { created: 0, terminated: 0 }, audioNodes: { created: 0, collected: 0, contexts: 0 },
    droppedFrames: 0, expectTeleportUntil: 0,
  })
  const event = (kind, detail) => { if (qa.events.length < 5000) qa.events.push({ t: Math.round(now()), kind, detail }) }
  qa.event = event

  // ---- 条件の固定 ----
  if (opts.seed !== null && opts.seed !== undefined) {
    let a = opts.seed >>> 0
    Math.random = () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  try {
    if (!sessionStorage.getItem('qa.applied')) {
      localStorage.setItem('shutoko.debug', '1')
      localStorage.setItem('shutoko.settings.v1', JSON.stringify(opts.settings))
      if (opts.token) localStorage.setItem('shutoko.accountToken.v1', opts.token)
      sessionStorage.setItem('qa.applied', '1')
    }
  } catch { event('error', 'localStorage が使えない') }

  // ---- 例外・WebGL ----
  window.addEventListener('error', (e) => qa.errors.push({ t: Math.round(now()), kind: 'error', text: String(e.message) }))
  window.addEventListener('unhandledrejection', (e) => qa.errors.push({ t: Math.round(now()), kind: 'unhandledrejection', text: String(e.reason?.message ?? e.reason) }))
  document.addEventListener('webglcontextlost', () => { qa.contextLost++; event('context-lost', '') }, true)
  document.addEventListener('webglcontextrestored', () => { qa.contextRestored++; event('context-restored', '') }, true)

  // ---- Worker 数 ----
  const NativeWorker = window.Worker
  if (NativeWorker) {
    window.Worker = class extends NativeWorker {
      constructor(url, o) {
        super(url, o)
        qa.workers.created++
        const name = String(url).split('/').pop().slice(0, 60)
        event('worker', name)
        this.addEventListener('error', (e) => qa.errors.push({ t: Math.round(now()), kind: 'worker', text: `${name}: ${e.message || 'Worker が停止した（詳細なし。メモリ不足など）'}` }))
      }
      terminate() {
        qa.workers.terminated++
        super.terminate()
      }
    }
  }

  // ---- 音響: 出力の手前で横から聞く。音の通り道は変えない ----
  if (opts.audio !== false && window.AudioContext) {
    const collected = new FinalizationRegistry(() => { qa.audioNodes.collected++ })
    const track = (n) => { qa.audioNodes.created++; collected.register(n, 0); return n }
    for (const key of Object.getOwnPropertyNames(BaseAudioContext.prototype)) {
      if (!/^create(?!Buffer$|PeriodicWave$)/.test(key)) continue
      const make = BaseAudioContext.prototype[key]
      BaseAudioContext.prototype[key] = function (...a) { return track(make.apply(this, a)) }
    }
    const taps = new WeakMap()
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (dest, ...rest) {
      const out = connect.call(this, dest, ...rest)
      try {
        if (dest instanceof AudioDestinationNode && this.context instanceof AudioContext) {
          let tap = taps.get(this.context)
          if (!tap) {
            const analyser = new AnalyserNode(this.context, { fftSize: 4096, smoothingTimeConstant: 0 })
            tap = { ctx: this.context, analyser, time: new Float32Array(4096), freq: new Float32Array(2048), last: 0 }
            taps.set(this.context, tap)
            qa.audioNodes.contexts++
            qa.tap = tap
            this.context.addEventListener('statechange', () => event('audio-state', tap.ctx.state))
          }
          connect.call(this, tap.analyser)
        }
      } catch (e) { event('error', `音響の観測に失敗: ${e.message}`) }
      return out
    }
  }
  const listen = () => {
    const tap = qa.tap
    if (!tap) return
    const c = tap.ctx
    const row = { t: Math.round(now()), state: c.state, peak: null, rms: null, clip: null, bad: 0, toneHz: null, toneDb: null, tunnel: null }
    if (c.state === 'running' && c.currentTime !== tap.last) {
      tap.last = c.currentTime
      tap.analyser.getFloatTimeDomainData(tap.time)
      let peak = 0, sum = 0, clip = 0, bad = 0
      for (const v of tap.time) {
        if (!Number.isFinite(v)) { bad++; continue }
        const a = Math.abs(v)
        if (a > peak) peak = a
        if (a >= 1) clip++
        sum += v * v
      }
      tap.analyser.getFloatFrequencyData(tap.freq)
      let top = -Infinity, at = 0, pow = 0
      for (let i = 2; i < tap.freq.length; i++) {
        const db = tap.freq[i]
        if (!Number.isFinite(db)) continue
        pow += 10 ** (db / 10)
        if (db > top) { top = db; at = i }
      }
      row.peak = peak
      row.rms = Math.sqrt(sum / tap.time.length)
      row.clip = clip / tap.time.length
      row.bad = bad
      row.toneHz = Math.round((at * c.sampleRate) / 4096)
      // 一番強い周波数が全体に占める割合（dB。0 に近いほど単一の音 = 発振の疑い）
      row.toneDb = pow > 0 ? Math.round((top - 10 * Math.log10(pow)) * 10) / 10 : null
    }
    const g = game()
    row.tunnel = Number.isFinite(g?.tunnelBlend) ? Math.round(g.tunnelBlend * 1000) / 1000 : null
    if (qa.audio.length < 60000) qa.audio.push(row)
  }

  // ---- 通信・Long Task ----
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (qa.longTasks.length < 20000) qa.longTasks.push({ t: Math.round(e.startTime), ms: Math.round(e.duration) })
    }).observe({ type: 'longtask', buffered: true })
  } catch { qa.longTasksUnsupported = true }
  try {
    performance.setResourceTimingBufferSize(100000)
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (qa.resources.length >= 50000) return
        const path = new URL(e.name, location.href).pathname
        qa.resources.push({ t: Math.round(e.startTime), ms: Math.round(e.duration), path, bytes: e.encodedBodySize || null, transfer: e.transferSize ?? null, status: e.responseStatus || null })
      }
    }).observe({ type: 'resource', buffered: true })
  } catch { event('error', 'Resource Timing が使えない') }

  // ---- ゲームへの取り付け ----
  let attached = null
  const game = () => {
    const g = window.__shutoko ?? window.__game ?? null
    if (!g?.disposed) return g
    // 画面を離れたあとのゲームを、検証側の参照で生かし続けない（漏れに見えてしまう）
    window.__shutoko = undefined
    attached = null
    return window.__game && !window.__game.disposed ? window.__game : null
  }
  qa.game = game
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const safe = (f) => { try { return f() } catch { return null } }
  const K = 0.05
  let prevCpu = 0
  let prevRender = 0
  let physicsAt = 0
  let last = null

  const checkPhysics = (g, t) => {
    const p = g.player
    if (!p) return
    const { x, y, z } = p.position
    if (![x, y, z, p.heading, p.speed].every(Number.isFinite)) {
      qa.physics.push({ t, kind: 'nan', x, y, z, speed: p.speed })
      return
    }
    const gt = g.time
    if (last && gt > last.gt) {
      const dt = gt - last.gt
      const moved = Math.hypot(x - last.x, z - last.z)
      const vmax = Math.max(Math.abs(p.speed), Math.abs(last.speed))
      // ジャンプ・リスポーンは操作側が「これから飛ぶ」と宣言してから行う
      const row = { t, x: Math.round(x), y: Math.round(y * 100) / 100, z: Math.round(z), kmh: Math.round(p.speed * 3.6), road: p.edge?.name || p.edge?.kind || null }
      if (t > qa.expectTeleportUntil) {
        if (moved > vmax * dt * 1.6 + 4) qa.physics.push({ ...row, kind: 'teleport', value: Math.round(moved) })
        // 速度0のまま位置だけが動く（押し戻し処理などの暴走）
        if (Math.abs(p.speed) < 0.3 && Math.abs(last.speed) < 0.3 && moved / dt > 1 && moved > 0.1) {
          const prev = qa.physics[qa.physics.length - 1]
          if (prev?.kind === 'drift' && t - prev.until < 2500) { prev.value = Math.round((prev.value + moved) * 10) / 10; prev.until = t } else qa.physics.push({ ...row, kind: 'drift', value: Math.round(moved * 10) / 10, until: t, onRoad: p.hit != null })
        }
        const acc = (p.speed - last.speed) / dt
        if (Math.abs(acc) > 60) qa.physics.push({ ...row, kind: 'accel', value: Math.round(acc), impact: p.crashed > 0 })
        if (last.y - y > 2.5 + Math.abs(p.speed) * dt * 0.35) qa.physics.push({ ...row, kind: 'fall', value: Math.round((last.y - y) * 10) / 10 })
        const turn = Math.abs(Math.atan2(Math.sin(p.heading - last.h), Math.cos(p.heading - last.h))) / dt
        if (turn > 6 && dt > 0.02) qa.physics.push({ ...row, kind: 'spin', value: Math.round(turn * 10) / 10, impact: p.crashed > 0 })
      }
      if (qa.physics.length > 4000) qa.physics.length = 4000
    }
    last = { gt, x, y, z, speed: p.speed, h: p.heading }
  }

  const onFrame = (g, nowMs, dt) => {
    const s = now()
    const perf = g.perf ?? {}
    const cpu = prevCpu + ((perf.cpu ?? 0) - prevCpu) / K
    const render = prevRender + ((perf.render ?? 0) - prevRender) / K
    prevCpu = perf.cpu ?? 0
    prevRender = perf.render ?? 0
    const info = g.renderer?.info?.render
    const p = g.player
    const fp = g.frameParts ?? {}
    if (qa.frames.length < 400000) {
      qa.frames.push([
        Math.round(nowMs * 10) / 10, dt, cpu, render, g.gpuTimer?.lastMs ?? null, fp.stream ?? null, fp.traffic ?? null, fp.reflect ?? null,
        info?.calls ?? null, info?.triangles ?? null, p ? Math.round(p.position.x) : null, p ? Math.round(p.position.z) : null,
        p ? Math.round(p.speed * 36) / 10 : null, qa.scale ?? null, Math.round((g.time ?? 0) * 100) / 100,
      ])
    } else qa.droppedFrames++
    if (nowMs - physicsAt >= 80) {
      physicsAt = nowMs
      checkPhysics(g, Math.round(nowMs))
    }
    qa.overheadMs += now() - s
    qa.overheadFrames++
  }

  const attach = () => {
    const g = game()
    if (!g || g === attached) return
    if (g.frameStats && typeof g.frameStats.push === 'function') {
      const push = g.frameStats.push
      g.frameStats.push = function (nowMs, frameMs) {
        const r = push.call(this, nowMs, frameMs)
        onFrame(g, nowMs, frameMs)
        return r
      }
      qa.hook = 'frameStats'
    } else {
      qa.hook = 'raf'
      let prev = now()
      const tick = (t) => {
        if (attached !== g) return
        onFrame(g, t, t - prev)
        prev = t
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }
    attached = g
    last = null
    prevCpu = prevRender = 0
    qa.gameCount = (qa.gameCount ?? 0) + 1
    event('game', qa.hook)
  }

  const text = (sel) => document.querySelector(sel)?.textContent?.trim() || null
  const pend = (o) => num(safe(() => o?.pendingWork))
  let lastNotice = ''
  let lastStage = null
  let lastScale = null
  const sample = () => {
    attach()
    const s = now()
    const g = game()
    const el = document.querySelector('.view')
    const q = g?.quality
    const m = performance.memory
    const scale = num(g?.composer?._pixelRatio) ?? (el && g?.renderer && q ? num(safe(() => g.effectivePixelRatio(el.clientWidth || 1, el.clientHeight || 1))) : null)
    qa.scale = scale
    const pl = g?.player
    const cam = g?.camera?.position
    const row = {
      t: Math.round(s), seg: qa.segment, hidden: document.hidden, gameTime: num(g?.time),
      loading: text('.loading-label'), loadingPercent: text('.loading-percent'), loadingStage: g?.loadingStage ?? null,
      finalActive: g ? g.finalLoading != null : null, renderedFrames: num(g?.renderedFrames),
      heap: m?.usedJSHeapSize ?? null, heapTotal: m?.totalJSHeapSize ?? null, heapLimit: m?.jsHeapSizeLimit ?? null,
      geometries: num(g?.renderer?.info?.memory?.geometries), textures: num(g?.renderer?.info?.memory?.textures),
      programs: num(g?.renderer?.info?.programs?.length), shaderErrors: num(g?.shaderErrors),
      memoryStage: num(g?.memoryStage), memorySaver: g?.memorySaver ?? null, dynScale: num(g?.dynRes?.scale), scale,
      width: el?.clientWidth ?? null, height: el?.clientHeight ?? null,
      canvasW: g?.renderer?.domElement?.width ?? null, canvasH: g?.renderer?.domElement?.height ?? null,
      quality: q?.label ?? null, pixelRatio: q ? num(q.pixelRatio * (opts.settings?.renderScale ?? 1)) : null, buildingRadius: num(q?.buildingRadius), roadRadius: num(q?.roadRadius),
      viewDistance: num(q?.viewDistance), mobRadius: num(q?.mobRadius), waterQuality: num(q?.waterQuality),
      buildings: num(g?.buildings?.buildingCount), lod2: num(g?.buildings?.lod2Count), buildingTiles: num(g?.buildings?.loadedCount),
      mob: num(g?.traffic?.visibleCount), roadTiles: num(safe(() => g.regionStream.resident.size)),
      edges: num(g?.net?.edges?.length), streamPending: num(safe(() => g.regionStream.fetchQueue.length + g.regionStream.fetching.size)),
      workers: qa.workers.created - qa.workers.terminated, audioCreated: qa.audioNodes.created, audioLive: qa.audioNodes.created - qa.audioNodes.collected,
      audioContexts: qa.audioNodes.contexts, domNodes: document.getElementsByTagName('*').length,
      x: num(pl?.position?.x), y: num(pl?.position?.y), z: num(pl?.position?.z), h: num(pl?.heading), kmh: pl ? num(pl.speed * 3.6) : null,
      road: pl?.edge?.name || pl?.edge?.kind || null, tunnel: num(g?.tunnelBlend), onRoad: pl ? pl.hit != null : null,
      roadGap: null, groundGap: null, camGap: null, roadDrawn: null, roadKind: pl?.edge?.kind ?? null, inTunnelEdge: pl?.edge ? pl.edge.tunnel === true : null, onBridge: pl?.edge ? pl.edge.bridge === true : null,
      integration: num(g?.integrationJobs?.length),
      autopilot: g?.autopilot?.active ?? null, navRemaining: num(safe(() => g.nav.tracker.route.totalLength - g.nav.tracker.progress)),
      sunX: num(g?.sky?.sunDir?.x), sunY: num(g?.sky?.sunDir?.y), sunZ: num(g?.sky?.sunDir?.z), exposure: num(g?.exposure),
      hour: num(g?.displayHour), wet: num(g?.wetBlend), rain: num(g?.rainBlend),
      waterPlanar: num(g?.waterPlanarStrength), waterReflection: g ? g.waterReflection != null : null, nearWater: null,
      composer: g ? g.composer != null : null,
      hud: text('.stats'), notice: text('.notice'), autopilotEnd: text('.autopilot-end'), streamNotice: text('.stream-notice'),
    }
    if (pl && g.index) {
      // 車体の高さと路面・地面の差（プラス = 浮き）
      const hit = safe(() => g.index.query(row.x, row.z, row.y, 3))
      if (hit) row.roadGap = Math.round((pl.object.position.y - hit.y) * 1000) / 1000
      const ground = num(safe(() => g.terrain.sample(row.x, row.z)))
      if (ground !== null) row.groundGap = Math.round((row.y - ground) * 100) / 100
      if (cam) {
        const cg = num(safe(() => g.terrain.sample(cam.x, cam.z)))
        const under = pl.edge?.tunnel || (row.tunnel ?? 0) > 0.05 || (row.groundGap !== null && row.groundGap < -0.5)
        if (cg !== null && !under) row.camGap = Math.round((cam.y - cg) * 100) / 100
      }
      // 走れる道の上にいるのに、その道の路面がまだ作られていない（見た目は草地や穴の上を走る）
      const e = pl.edge
      const tileOf = `${Math.floor(row.x / 1000)}_${Math.floor(row.z / 1000)}`
      if (e && g.roads?.tileEdges instanceof Map && g.roads.built instanceof Map) {
        const list = g.roads.tileEdges.get(tileOf)
        row.roadDrawn = g.roads.built.has(tileOf) && !!list?.some((q) => q.id === e.id || q.id === e.reverseOf)
      }
      row.nearWater = safe(() => g.env.waterNear(row.x, row.z, 380))
    }
    if (row.finalActive || row.loading) {
      row.work = g ? {
        deferred: num(g.deferredTotal) !== null && num(g.deferredDone) !== null ? Math.max(0, g.deferredTotal - g.deferredDone) : null,
        ...Object.fromEntries(['roads', 'terrain', 'buildings', 'props', 'env', 'railway', 'shops', 'parking', 'facilities', 'autoFacilities', 'poiProps', 'busStops', 'buildingSigns', 'rooftopBillboards', 'largeFacilities', 'guideSigns'].map((k) => [k, pend(g[k])])),
        firstQueue: g.firstStreamDone === false && Array.isArray(g.streamQueue) ? g.streamQueue.length : null,
        sweep: pend(g.sweepGate),
      } : null
    }
    if (row.notice && row.notice !== lastNotice) event('notice', row.notice)
    lastNotice = row.notice ?? ''
    if (row.memoryStage !== lastStage) { if (lastStage !== null) event('memory-stage', `${lastStage} → ${row.memoryStage}`); lastStage = row.memoryStage }
    if (scale !== null && lastScale !== null && Math.abs(scale - lastScale) > 0.01) event('resolution', `${lastScale.toFixed(2)} → ${scale.toFixed(2)}`)
    lastScale = scale
    qa.samples.push(row)
    qa.sampleMs = (qa.sampleMs ?? 0) + now() - s
    qa.sampleCount = (qa.sampleCount ?? 0) + 1
    return row
  }
  qa.sampleNow = sample
  setInterval(sample, opts.sampleMs ?? 1000)
  setInterval(listen, 250)
  // 最初のフレームから取り付くため、出てくるまでは細かく見る
  const early = setInterval(() => { attach(); if (attached) clearInterval(early) }, 20)

  /** ためた記録を渡して空にする（クラッシュしても途中までが残るよう、数秒ごとに呼ばれる） */
  qa.drain = () => {
    const out = {}
    for (const k of ['frames', 'samples', 'events', 'longTasks', 'resources', 'audio', 'physics', 'errors']) {
      out[k] = qa[k]
      qa[k] = []
    }
    return out
  }
  qa.totals = () => ({
    hook: qa.hook, overheadMs: qa.overheadMs, overheadFrames: qa.overheadFrames, sampleMs: qa.sampleMs ?? 0, sampleCount: qa.sampleCount ?? 0,
    contextLost: qa.contextLost, contextRestored: qa.contextRestored, workers: { ...qa.workers }, audioNodes: { ...qa.audioNodes },
    droppedFrames: qa.droppedFrames, longTasksUnsupported: !!qa.longTasksUnsupported,
  })
}

/** GPU 側の使用量の推定（実測ではない）。シーンを全部たどるので、測定区間の外で呼ぶ */
export function estimateGpu() {
  const g = window.__qa?.game()
  if (!g?.scene) return null
  const geo = new Set()
  const tex = new Set()
  let geometryBytes = 0
  let textureBytes = 0
  const addTex = (t) => {
    if (!t?.isTexture || tex.has(t.uuid)) return
    tex.add(t.uuid)
    const i = t.image ?? {}
    const w = i.width ?? 0
    const h = i.height ?? 0
    const layers = i.depth ?? (Array.isArray(t.image) ? t.image.length : 1)
    textureBytes += w * h * layers * 4 * (t.generateMipmaps ? 4 / 3 : 1)
  }
  const visit = (root) => root?.traverse((o) => {
    if (o.geometry && !geo.has(o.geometry.uuid)) {
      geo.add(o.geometry.uuid)
      for (const a of [...Object.values(o.geometry.attributes), o.geometry.index]) {
        if (a) geometryBytes += a.count * a.itemSize * (a.array?.BYTES_PER_ELEMENT ?? 4)
      }
    }
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      for (const v of Object.values(m)) addTex(v)
      for (const u of Object.values(m.uniforms ?? {})) addTex(u?.value)
    }
  })
  visit(g.scene)
  const c = g.renderer?.domElement
  return {
    geometryBytes, textureBytes: Math.round(textureBytes), canvasBytes: c ? c.width * c.height * 4 * 2 : null,
    sceneGeometries: geo.size, sceneTextures: tex.size,
    note: 'シーンに入っている部品から計算した推定。描画先・影・ドライバの確保分は含まない',
  }
}
