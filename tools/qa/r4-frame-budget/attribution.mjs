/**
 * ページ内で「どの処理が、どのフレームを止めたか」を記録する（R4 Opus5）。
 * ゲーム本体は変えず、外から関数と WebGL の口を包む。installProbe の後に addInitScript で入れる。
 *
 * - 登録: Three.js の部品を作って Scene へ足すまでの CPU 時間（タスク・タイル反映）
 * - 転送: 描画中の bufferData / texImage* など、初めて描くときに GPU へ送る時間とバイト数
 * - コンパイル: linkProgram / getProgramParameter など
 * を分けて数える。登録が軽くても、同じフレームに転送が集まれば止まるため。
 */
export function installAttribution() {
  if (window.__fb) return
  const now = () => performance.now()
  const fb = (window.__fb = { frames: [], jobs: [], big: [], on: true })
  let cur = null
  const fresh = () => ({ t: now(), gl: 0, bytes: 0, uploads: 0, maxUpload: 0, compile: 0, tex: 0, off: 0, parts: {}, arrays: [], texUploads: [] })
  cur = fresh()
  let inLoop = false
  const add = (name, ms) => {
    cur.parts[name] = (cur.parts[name] ?? 0) + ms
    if (ms >= 4 && fb.jobs.length < 60000) fb.jobs.push({ t: Math.round(now()), name, ms: Math.round(ms * 10) / 10 })
    if (!inLoop) cur.off += ms
  }
  const P = WebGL2RenderingContext.prototype
  const size = (a) => {
    for (const v of a) if (v && typeof v === 'object' && typeof v.byteLength === 'number') return v.byteLength
    return 0
  }
  const img = (a) => {
    for (const v of a) if (v && typeof v === 'object' && v.width > 0 && v.height > 0) return v.width * v.height * 4
    return size(a)
  }
  const wrap = (key, kind) => {
    const f = P[key]
    if (!f) return
    P[key] = function (...a) {
      const s = now()
      const r = f.apply(this, a)
      const ms = now() - s
      if (kind === 'compile') { cur.compile += ms; return r }
      const b = kind === 'tex' ? img(a) : size(a)
      cur.gl += ms
      if (b) { cur.bytes += b; cur.uploads++; if (kind === 'buf') for (const v of a) if (ArrayBuffer.isView(v)) cur.arrays.push(v); if (kind === 'tex') cur.texUploads.push(`${key}:${Math.round(b / 1024)}KB`); if (b > cur.maxUpload) cur.maxUpload = b }
      if (kind === 'tex') cur.tex += b
      // 大きい1回は出どころを残す（どの系統の形状・画像かを後で引く）
      if (b > 4194304 && fb.big.length < 200) fb.big.push({ t: Math.round(s), key, mb: Math.round(b / 104857.6) / 10, ms: Math.round(ms), obj: fb.last ?? null })
      return r
    }
  }
  for (const k of ['bufferData', 'bufferSubData']) wrap(k, 'buf')
  for (const k of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexSubImage2D', 'generateMipmap']) wrap(k, 'tex')
  for (const k of ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getActiveUniform', 'getUniformLocation']) wrap(k, 'compile')

  const method = (o, key, name) => {
    const f = o?.[key]
    if (typeof f !== 'function' || f.__fb) return
    const g = function (...a) {
      const s = now()
      try { return f.apply(this, a) } finally { add(typeof name === 'function' ? name.call(this, a) : name, now() - s) }
    }
    g.__fb = true
    o[key] = g
  }
  const TASKS = ['roads', 'buildings', 'collider', 'terrain', 'railway', 'landmarks', 'guideSigns', 'regSigns', 'countrySigns', 'props',
    'shops', 'buildingSigns', 'rooftopBillboards', 'parking', 'facilities', 'autoFacilities', 'poiProps', 'busStops', 'largeFacilities', 'parks']
  let done = null
  const attach = () => {
    const g = window.__qa?.game?.() ?? window.__shutoko
    if (!g) return
    const sub = [
      [g.buildings, 'onBuilt', '反映:建物'], [g.roads, 'buildTile', '路面:1タイル'], [g.roads, 'buildEdge', '路面:道路列挙'], [g.roads, 'buildJunctions', '路面:交差点'], [g.roads, 'addStreamed', '路面:追加'], [g.props, 'addEdges', '統合:小物'], [g.guideSigns, 'pump', '反映:案内標識'],
      [g, 'stepIntegrationJob', (a) => `統合:段階${a[0].stage}`], [g, 'checkMemoryBudget', 'メモリ判定'], [g.uploadQueue, 'drain', '共通予算'],
    ]
    for (const [o, k, n] of sub) method(o, k, n)
    if (g.regionStream) { method(g.regionStream, 'step', '統合:step'); method(g.regionStream, 'evict', '破棄:全体') }
    method(g, 'ensurePlannerCoverage', '破棄:範囲確認')
    for (const [k, n] of [['index', '索引'], ['roadSlicer', '路面'], ['signals', '信号'], ['medianWarnings', '警戒標'], ['escortLights', '誘導灯'], ['guideSigns', '案内標識'], ['regSigns', '規制標識'], ['props', '小物'], ['net', '道路網']]) {
      for (const m of ['evictEdges', 'evictStreamed', 'evictFar']) method(g[k], m, `破棄:${n}`)
    }
    method(g.roads?.layout, 'evictEdges', '破棄:配置')
    if (done === g) return
    done = g
    // 系統ごとの1回分。1回が長いと、系統間の予算では止められない
    const enq = g.enqueueStreamTasks
    g.enqueueStreamTasks = function () {
      const at = this.streamQueue.length
      const r = enq.call(this)
      for (let i = at; i < this.streamQueue.length; i++) {
        const f = this.streamQueue[i]
        const n = `登録:${TASKS[i - at] ?? i - at}`
        this.streamQueue[i] = () => { const s = now(); try { f() } finally { add(n, now() - s) } }
      }
      return r
    }
    const loop = g.loop
    g.loop = (t) => { inLoop = true; try { return loop.call(g, t) } finally { inLoop = false } }
    const push = g.frameStats.push
    g.frameStats.push = function (n, ms) {
      const r = push.call(this, n, ms)
      const p = g.player?.position
      // 転送の多いフレームだけ、どの系統の形状だったかを Scene から引く
      cur.owners = null
      if (cur.bytes > 4194304) {
        const by = new Map()
        for (const top of g.scene.children) {
          const name = Object.keys(g).find((k) => g[k] === top || g[k]?.root === top || g[k]?.group === top) ?? top.name ?? top.type
          top.traverse((o) => { for (const at of [...Object.values(o.geometry?.attributes ?? {}), o.geometry?.index, o.instanceMatrix, o.instanceColor]) if (at?.array) by.set(at.array, name) })
        }
        const sum = {}
        for (const v of cur.arrays) { const n = by.get(v) ?? '送信後に解放（道路・建物・地形・土地利用）'; sum[n] = Math.round(((sum[n] ?? 0) + v.byteLength / 1048576) * 100) / 100 }
        cur.owners = { ...sum, 画像MB: Math.round(cur.tex / 104857.6) / 10, 画像: cur.texUploads.length }
      }
      delete cur.arrays
      delete cur.texUploads
      if (fb.on && fb.frames.length < 200000) {
        fb.frames.push({ ...cur, end: n, prevDt: ms, seg: window.__qa?.segment ?? null, stage: g.memoryStage, scale: g.composer?._pixelRatio ?? null,
          calls: g.renderer.info.render.calls, tri: g.renderer.info.render.triangles, x: p ? Math.round(p.x) : null, z: p ? Math.round(p.z) : null,
          queue: g.uploadQueue?.stats?.() ?? null, hole: g.roads ? !g.roads.tiles.some((t) => t.key === `${Math.floor((p?.x ?? 0) / 1000)}_${Math.floor((p?.z ?? 0) / 1000)}`) : null, heap: performance.memory?.usedJSHeapSize ?? null,
          fp: { ...g.frameParts } })
      }
      cur = fresh()
      return r
    }
  }
  setInterval(attach, 10)
  fb.drain = () => { const r = { frames: fb.frames, jobs: fb.jobs, big: fb.big }; fb.frames = []; fb.jobs = []; fb.big = []; return r }
}
