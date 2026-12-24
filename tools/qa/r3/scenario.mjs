/**
 * 1回のブラウザ起動ぶんの操作役。起動・ログイン・ジャンプ・自動運転・撮影・記録の回収を受け持つ。
 *
 * 走行はすべてゲーム本体の入力（キーボード）か自動運転で行い、車両の位置は書き換えない。
 * 位置を直接決めるのは、シナリオ開始前のジャンプと、静止画の構図合わせだけ。
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openBrowser, removeProfile } from './browser.mjs'
import { maskText } from './diagnostics.mjs'
import { availableMemoryMb } from './environment.mjs'
import { classifyLoading, consoleOutcome, parseStages, workTimeline } from './loadingAnalysis.mjs'
import { decodePng, luminanceStats } from './imageCompare.mjs'
import { estimateGpu, installProbe } from './probe.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export class CrashError extends Error {}
/** 検証するコミットに、その操作の入口が無い（古い版との比較で起きる） */
export class UnsupportedError extends Error {}

/** 平均で時速3.6km（毎秒1m）未満。渋滞にはまった走行を、走れた扱いにしないため */
export const barelyMoved = (distanceM, sec) => distanceM < Math.max(5, sec)

export class Session {
  constructor(cfg, server, { dir, log = () => {}, name = 'session' }) {
    Object.assign(this, { cfg, server, dir, log, name })
    this.frames = []
    this.samples = []
    this.events = []
    this.longTasks = []
    this.resources = []
    this.audio = []
    this.physics = []
    this.errors = []
    this.console = []
    this.failedRequests = []
    this.segments = []
    this.shots = []
    this.totals = null
    this.crashed = false
    this.boots = []
    this.draining = null
  }

  async open({ profile = null } = {}) {
    const o = await openBrowser(this.cfg, { profile })
    Object.assign(this, { context: o.context, profile: o.dir, browserName: o.browserName })
    return this
  }

  settings(extra = {}) {
    const c = this.cfg
    return {
      quality: c.quality, serverUrl: '', offlineHour: c.hour, offlineDayMinutes: 0, alwaysDay: false, alwaysClear: c.weather === 'clear',
      offlineTraffic: c.trafficCount, fullscreenOnPlay: false, tutorialDone: true, showStats: true, showShortcuts: false, deliveryEnabled: false,
      carModel: c.car, playerName: 'QA', renderScale: c.renderScale, ...extra,
    }
  }

  /** ページ内で実行する。メインスレッドが塞がり続けても、いつまでも待たない */
  async ev(fn, arg, timeoutMs = 90000) {
    if (this.crashed) throw new CrashError('ページのプロセスが落ちた')
    let timer
    try {
      return await Promise.race([
        this.page.evaluate(fn, arg), this.crashSignal,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`ページが${timeoutMs / 1000}秒応答しない`)), timeoutMs) }),
      ])
    } finally { clearTimeout(timer) }
  }

  now() { return Date.now() - this.timeOrigin }

  async newPage(extraSettings, { seed = this.cfg.seed, token = null } = {}) {
    this.page = this.context.pages().find((p) => p.url() === 'about:blank') ?? await this.context.newPage()
    this.crashSignal = new Promise((_, reject) => { this.onCrash = () => reject(new CrashError('ページのプロセスが落ちた')) })
    this.crashSignal.catch(() => {})
    this.timeOrigin = Date.now()
    this.page.on('crash', () => {
      this.crashed = true
      // PC 全体の空きが尽きて落ちたのか、ゲームの中だけの問題かを分ける材料
      this.lowMemoryCrash = this.minFreeMb !== null && this.minFreeMb < 700
      this.onCrash()
    })
    this.page.on('console', (m) => {
      if (this.console.length < 5000) this.console.push({ t: this.now(), type: m.type(), text: maskText(m.text()) })
    })
    this.page.on('pageerror', (e) => { if (this.errors.length < 500) this.errors.push({ t: this.now(), kind: 'error', text: maskText(e.message) }) })
    this.page.on('requestfailed', (r) => { if (this.failedRequests.length < 200) this.failedRequests.push({ t: this.now(), url: maskText(r.url(), 160), error: r.failure()?.errorText ?? '' }) })
    this.page.on('dialog', (d) => d.dismiss().catch(() => {}))
    await this.page.addInitScript(installProbe, { seed, settings: this.settings(extraSettings), token, audio: this.cfg.audio })
  }

  /** ためた記録を回収する。数秒ごとに裏で呼ぶ（落ちても途中までが残る） */
  drain() {
    this.draining ??= (async () => {
      const d = await this.ev(() => (window.__qa ? { ...window.__qa.drain(), totals: window.__qa.totals() } : null), undefined, 120000)
      if (!d) return
      for (const k of ['frames', 'samples', 'events', 'longTasks', 'resources', 'audio', 'physics']) for (const v of d[k]) this[k].push(v)
      for (const e of d.errors) {
        const text = maskText(e.text)
        // pageerror と window.onerror の両方に出る同じ例外は1件にする
        if (!this.errors.some((x) => x.text === text && Math.abs(x.t - e.t) < 3000)) this.errors.push({ ...e, text })
      }
      this.totals = d.totals
    })().finally(() => { this.draining = null })
    return this.draining
  }

  startDraining() {
    this.drainTimer = setInterval(() => { this.drain().catch(() => {}) }, 4000)
    this.recentFree = []
    this.minFreeMb = null
    this.memoryTimer = setInterval(() => {
      this.recentFree.push(availableMemoryMb())
      if (this.recentFree.length > 40) this.recentFree.shift()
      this.minFreeMb = Math.min(...this.recentFree)
    }, 500)
  }

  sample() { return this.ev(() => window.__qa.sampleNow()) }

  /** 条件が真になるまで待つ。gameSec はゲーム内の経過、wallSec は実時間の上限 */
  async until(test, arg, { wallSec = 30, everyMs = 200 } = {}) {
    const end = Date.now() + wallSec * 1000
    for (;;) {
      const v = await this.ev(test, arg)
      if (v) return v
      if (Date.now() >= end) return null
      await sleep(everyMs)
    }
  }

  /** ゲーム内の時間で待つ（低fpsではゲームの進みが遅くなるため）。実時間は wallFactor 倍で打ち切る */
  async gameWait(sec) {
    const t0 = await this.ev(() => window.__qa.game()?.time ?? 0)
    return !!(await this.until(([t, s]) => (window.__qa.game()?.time ?? 0) - t >= s, [t0, sec], { wallSec: sec * this.cfg.wallFactor + 5 }))
  }

  async segment(kind, name, fn) {
    const [t0, outer] = await this.ev((n) => { const o = window.__qa.segment; window.__qa.segment = n; return [performance.now(), o] }, name)
    const seg = { kind, name, t0: Math.round(t0), t1: null }
    this.segments.push(seg)
    try { return await fn(seg) } finally {
      seg.t1 = Math.round(await this.ev((o) => { window.__qa.segment = o; return performance.now() }, outer).catch(() => this.now()))
    }
  }

  // ------------------------------------------------------------ 起動

  async login() {
    const p = this.page
    const { userId, password, code } = this.server.account
    const t0 = this.now()
    await p.locator('input[name="username"]').first().fill(userId, { timeout: 30000 })
    await p.locator('input[type="password"]').first().fill(password)
    await p.locator('form[name="account"] button[type="submit"]').click()
    await p.locator('input[name="one-time-code"]').fill(code, { timeout: 30000 })
    await p.locator('form[name="account"] button[type="submit"]').click()
    await p.waitForURL('**/play', { timeout: 30000 })
    return Math.round(this.now() - t0)
  }

  /**
   * 起動から最終処理の結末まで。結末の判定は loadingAnalysis.mjs。
   * cache: cold（新しいプロファイル）/ warm（同じプロファイルの2回目）
   */
  async boot({ cache = 'cold', start = null, settings = {}, checkControl = true } = {}) {
    const { cfg, server } = this
    server.state.position = start ? { x: start.x, y: start.y, z: start.z, h: start.h } : null
    // 車種などはアカウント側が正なので、合成アカウントにも入れておく（所有車種は全車種にする）
    const owned = ['sedan', 'kei', 'minivan', 'truck', 'moped', 'sport-sedan', 'compact-car', cfg.car]
    server.state.settings = { tutorialDone: true, deliveryEnabled: false, carModel: cfg.car, ownedCars: [...new Set(owned)] }
    const net0 = server.counters()
    await this.newPage(settings, { token: cfg.login === 'token' && cache === 'cold' ? server.account.token : null })
    const rec = { cache, startedAt: new Date().toISOString(), loginMs: null, loginBy: cfg.login, notes: [] }
    let gotoError = null
    try {
      await this.page.goto(`${server.url}/play`, { waitUntil: 'domcontentloaded', timeout: cfg.loadTimeoutSec * 1000 })
    } catch (e) { gotoError = maskText(e.message, 200) }
    if (!gotoError) this.timeOrigin = await this.ev(() => performance.timeOrigin)
    // ログインが要るかどうかは、アプリの画面遷移が落ち着いてから見る
    if (!gotoError) {
      const where = await this.until(() => (location.pathname.startsWith('/account') && document.querySelector('input[name="username"]') ? 'account' : document.querySelector('.view') ? 'play' : null), undefined, { wallSec: 40 })
      if (where === 'account') {
        try { rec.loginMs = await this.login() } catch (e) {
          rec.notes.push(`画面からのログインに失敗したため、トークンで入り直した: ${maskText(e.message, 160)}`)
          rec.loginBy = 'token（画面からは失敗）'
          await this.ev((t) => localStorage.setItem('shutoko.accountToken.v1', t), server.account.token)
          await this.page.goto(`${server.url}/play`, { waitUntil: 'domcontentloaded' }).catch(() => {})
          this.timeOrigin = await this.ev(() => performance.timeOrigin)
        }
      }
    }
    this.startDraining()
    this.log(`起動中（${cache === 'cold' ? 'コールド' : 'ウォーム'}）…`)

    const loadStart = this.now()
    let goneAt = null
    let framesBefore = null
    let last = null
    let startError = null
    let finalEndAt = null
    try {
      while (!gotoError && this.now() - loadStart < cfg.loadTimeoutSec * 1000) {
        last = await this.sample()
        if (last.loadingPercent === null && last.loading && /失敗|停止|ありません/.test(last.loading)) { startError = last.loading; break }
        if (goneAt === null && !last.loading && last.renderedFrames > 0) { goneAt = last.t; framesBefore = last.renderedFrames }
        if (goneAt !== null && last.finalActive === false && (consoleOutcome(this.console) || last.t - goneAt > 3000)) { finalEndAt = last.t; break }
        await sleep(500)
      }
    } catch (e) { if (!(e instanceof CrashError)) rec.notes.push(maskText(e.message)) }
    await this.drain().catch(() => {})

    const report = this.crashed ? null : await this.ev(() => {
      const g = window.__qa.game()
      const r = g?.finalLoadingReport ?? null
      let guide = null
      try { guide = g?.guideSigns?.progress ?? null } catch { /* 無い版 */ }
      return { report: r, guideSigns: guide && typeof guide === 'object' ? guide : null, tasksLeft: g?.deferredTasks?.length ?? null }
    }).catch(() => null)
    const nav = this.crashed || gotoError ? null : await this.ev(() => {
      const n = performance.getEntriesByType('navigation')[0]
      const fp = performance.getEntriesByName('first-paint')[0]
      return n ? { responseStart: n.responseStart, responseEnd: n.responseEnd, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd || null, transfer: n.transferSize, firstPaint: fp?.startTime ?? null } : null
    }).catch(() => null)
    let blank = null
    let controllable = null
    let framesAfter = null
    let interactiveAt = null
    if (goneAt !== null && !this.crashed) {
      await sleep(1500)
      framesAfter = await this.ev(() => window.__qa.game()?.renderedFrames ?? null).catch(() => null)
      const img = await this.capture().catch(() => null)
      if (img) blank = luminanceStats(decodePng(img)).blank
      if (checkControl && framesAfter > framesBefore && !blank) {
        const r = await this.pulseThrottle().catch(() => null)
        controllable = r?.moved ?? null
        interactiveAt = r?.at ?? null
      }
    }
    const outcome = consoleOutcome(this.console)
    const stages = parseStages(this.console)
    const left = report?.report?.systems?.filter((s) => s.last > 0).map((s) => `${s.name}:${s.last}`).join(' ') || null
    const firstFrame = this.frames.length ? Math.round(this.frames[0][0]) : null
    const verdict = classifyLoading({
      crashed: this.crashed, contextLost: (this.totals?.contextLost ?? 0) > 0, onAccountPage: !this.crashed && !gotoError && this.page.url().includes('/account'),
      loadingGone: goneAt !== null, failedLabel: startError, startError: gotoError, essentialFailures: Object.keys(server.counters().statuses).map((k) => k.replace(/^\d+ /, '')),
      reportOutcome: report?.report?.outcome === 'running' ? null : report?.report?.outcome, consoleOutcome: outcome?.outcome, remaining: left,
      framesBefore: goneAt === null ? 0 : framesBefore, framesAfter: goneAt === null ? last?.renderedFrames ?? null : framesAfter, blank, controllable,
    })
    const finalStart = stages.finishing?.endAt ?? goneAt
    const finalEnd = outcome?.at ?? finalEndAt
    const net1 = server.counters()
    Object.assign(rec, {
      verdict, navigation: nav, stages, final: report?.report ?? null, guideSigns: report?.guideSigns ?? null, work: workTimeline(this.samples),
      // すべて「ナビゲーション開始」からの経過ms
      timeline: {
        navigationStart: 0, htmlReceived: r0(nav?.responseEnd), domContentLoaded: r0(nav?.dcl), scriptReady: this.events.find((e) => e.kind === 'game')?.t ?? null,
        loginDone: rec.loginMs === null ? null : loadStart, gameInitStart: stages.prepare ? r0(stages.prepare.endAt - stages.prepare.ms) : null,
        roadFetched: r0(stages.networkFetch?.endAt), roadDecoded: r0(stages.networkParse?.endAt), roadBuilt: r0(stages.networkBuild?.endAt), environmentReady: r0(stages.environment?.endAt),
        buildingsReady: r0(stages.buildings?.endAt), firstFrame, loadingScreenGone: r0(stages.finishing?.endAt ?? goneAt), finalStart: r0(finalStart), finalEnd: r0(finalEnd), controllable: r0(interactiveAt),
      },
      finalMs: finalStart !== null && finalStart !== undefined && finalEnd ? r0(finalEnd - finalStart) : null,
      network: { requests: net1.requests - net0.requests, bytes: net1.bytes - net0.bytes, dataBytes: net1.dataBytes - net0.dataBytes },
      blank, controllable, framesAfter, crashed: this.crashed,
    })
    this.boots.push(rec)
    this.log(`起動の判定: ${verdict.label}（${verdict.reason}）最終処理 ${rec.finalMs === null ? '不明' : `${(rec.finalMs / 1000).toFixed(1)}秒`}`)
    this.usable = !this.crashed && goneAt !== null && ['complete', 'timeout60', 'not-controllable'].includes(verdict.kind)
    return rec
  }

  /** アクセルを踏んで動くか。動いた時刻を「操作可能」とする */
  async pulseThrottle() {
    await this.page.keyboard.down('KeyW')
    try {
      const v = await this.until(() => { const g = window.__qa.game(); return g.player.speed > 0.6 ? { t: performance.now(), v: g.player.speed } : null }, undefined, { wallSec: 25, everyMs: 100 })
      return { moved: !!v, at: v?.t ?? null }
    } finally {
      await this.page.keyboard.up('KeyW')
      await this.brakeToStop()
    }
  }

  /**
   * 画面のボタンを押す前に、上に重なる警告を人と同じように閉じる。
   * 閉じる必要があったことは記録に残す（小さい画面ではボタンが隠れて押せなくなるため）
   */
  async clearOverlays() {
    const b = this.page.locator('.memory-warning').getByRole('button', { name: 'このまま続ける' })
    if (!await b.isVisible().catch(() => false)) return
    const covered = await this.ev(() => {
      const w = document.querySelector('.memory-warning')?.getBoundingClientRect()
      return [...document.querySelectorAll('.buttons > *')].filter((e) => { const r = e.getBoundingClientRect(); return w && r.left < w.right && r.right > w.left && r.top < w.bottom && r.bottom > w.top }).map((e) => e.textContent.trim())
    })
    if (covered.length) this.overlays = { covered, width: this.cfg.width, height: this.cfg.height }
    await b.click({ timeout: 10000 }).catch(() => {})
  }

  async brakeToStop(wallSec = 40) {
    await this.page.keyboard.down('KeyS')
    try { return !!(await this.until(() => Math.abs(window.__qa.game().player.speed) < 0.2, undefined, { wallSec, everyMs: 80 })) } finally { await this.page.keyboard.up('KeyS') }
  }

  // ------------------------------------------------------------ 移動

  /** QA専用のジャンプ（ゲームの jumpTo。料金なし）。通常走行の計測とは別区間にする */
  async jump(target, { name = 'jump', settle = true, wallSec = 150 } = {}) {
    return this.segment('jump', name, async (seg) => {
      const t0 = Date.now()
      await this.ev((t) => {
        const g = window.__qa.game()
        window.__qa.expectTeleportUntil = Infinity
        g.autopilot?.cancel?.()
        // 前の走行の案内が残ると、移動先から引き直しが走って計測に混ざる
        g.clearNavigation?.()
        g.jumpTo({ edgeId: t.edgeId, s: t.s, x: t.x, z: t.z, name: 'QA', distance: 0 }, true)
      }, target)
      const ok = await this.until((t) => {
        const g = window.__qa.game()
        return !g.pendingJump && Math.hypot(g.player.position.x - t.x, g.player.position.z - t.z) < 60
      }, target, { wallSec })
      seg.movedMs = Date.now() - t0
      // 着いたあとの動きは異常として見る（停止中の車が流される等）
      if (ok) await this.ev(() => { window.__qa.expectTeleportUntil = performance.now() + 500 })
      const settled = ok && settle ? await this.settle() : null
      seg.settledMs = settled?.ok ? Date.now() - t0 : null
      seg.left = settled?.left ?? null
      if (seg.left) this.log(`  周囲の生成が終わらない: ${Object.entries(seg.left).map(([k, v]) => `${k} ${v}`).join('、')}`)
      await this.ev(() => { window.__qa.expectTeleportUntil = performance.now() + 500 })
      seg.ok = !!ok
      return { ok: !!ok, settled }
    })
  }

  /**
   * 周りの生成・取得が落ち着くまで待つ。残りが25秒変わらなければ、待っても無駄とみて打ち切る。
   * 戻り値の left は、終わらなかった系統と残り件数
   */
  async settle(wallSec = 90) {
    const read = () => this.ev(() => {
      const g = window.__qa.game()
      const left = {}
      const put = (k, v) => { if (v > 0) left[k] = v }
      for (const k of ['roads', 'terrain', 'buildings', 'props', 'env', 'railway', 'shops', 'parking', 'facilities', 'autoFacilities', 'poiProps', 'busStops', 'buildingSigns', 'rooftopBillboards', 'largeFacilities']) { try { put(k, g[k]?.pendingWork ?? 0) } catch { /* 無い版 */ } }
      put('道路タイルの取得', (g.regionStream?.fetchQueue?.length ?? 0) + (g.regionStream?.fetching?.size ?? 0))
      put('道路の統合', g.integrationJobs?.length ?? 0)
      return left
    })
    const end = Date.now() + wallSec * 1000
    let left = await read()
    let key = JSON.stringify(left)
    let changedAt = Date.now()
    while (Object.keys(left).length && Date.now() < end && Date.now() - changedAt < 25000) {
      await sleep(400)
      left = await read()
      const k = JSON.stringify(left)
      if (k !== key) { key = k; changedAt = Date.now() }
    }
    const ok = !Object.keys(left).length
    if (ok) await this.gameWait(1)
    return { ok, left: ok ? null : left }
  }

  /**
   * ゲームの自動運転で目的地まで走る。終わり方と、進めなくなった場所を返す。
   * 信号待ちがあるので、90秒（ゲーム内）進まないときだけ「スタック」とする。
   */
  async autopilotTo(route, { sec, stuckSec = 90 }) {
    const err = await this.ev((r) => {
      const g = window.__qa.game()
      return g.startAutopilot({ edgeId: r.end.edgeId, s: r.end.s, x: r.end.x, z: r.end.z, name: r.name, distance: 0 }, true)
    }, { end: route.end, name: route.name })
    if (err) return { result: 'refused', reason: err }
    if (!await this.until(() => window.__qa.game().autopilot?.active, undefined, { wallSec: 60 })) return { result: 'refused', reason: '自動運転が始まらない' }
    const read = () => this.ev(() => {
      const g = window.__qa.game()
      const p = g.player
      return { gt: g.time, x: p.position.x, z: p.position.z, kmh: p.speed * 3.6, active: g.autopilot.active, road: p.edge?.name || p.edge?.kind || null, end: document.querySelector('.autopilot-end')?.textContent?.trim() || null, crashed: p.crashed > 0 }
    })
    const first = await read()
    const wallEnd = Date.now() + sec * this.cfg.wallFactor * 1000
    let last = first
    let distance = 0
    let mark = { gt: first.gt, distance: 0 }
    let result = 'time'
    let reason = `${sec}秒の走行を完了`
    let impacts = 0
    let maxKmh = 0
    while (last.gt - first.gt < sec) {
      await sleep(500)
      const now = await read()
      distance += Math.hypot(now.x - last.x, now.z - last.z)
      maxKmh = Math.max(maxKmh, now.kmh)
      if (now.crashed && !last.crashed) impacts++
      last = now
      if (!now.active) {
        const arrived = Math.hypot(now.x - route.end.x, now.z - route.end.z) < 80 || /終了しました/.test(now.end ?? '')
        result = arrived ? 'arrived' : 'cancelled'
        reason = now.end || (arrived ? '目的地に到着' : '自動運転が解除された')
        break
      }
      if (distance - mark.distance > 5) mark = { gt: now.gt, distance }
      else if (now.gt - mark.gt > stuckSec) { result = 'stuck'; reason = `${stuckSec}秒進まない`; break }
      if (Date.now() > wallEnd) { result = 'wall-limit'; reason = '実時間の上限に達した（描画が遅く、ゲーム内の時間が進まない）'; break }
    }
    // 時間は過ぎたが進んでいない。走行を確かめられていないので、完了とは扱わない
    if (result === 'time' && barelyMoved(distance, last.gt - first.gt)) {
      const gap = await this.blocker(1, 10, 4).catch(() => null)
      result = 'no-move'
      reason = `${sec}秒で${Math.round(distance)}mしか進まなかった（${gap === null ? '前に車はいない。信号待ちなどの可能性' : `前か斜め前の車まで${gap}m。渋滞の可能性`}）`
    }
    return { result, reason, gameSec: r1(last.gt - first.gt), distanceM: Math.round(distance), maxKmh: Math.round(maxKmh), impacts, lastPos: { x: Math.round(last.x), z: Math.round(last.z), road: last.road } }
  }

  /** 前（1）か後ろ（-1）をふさぐ車までの隙間（m）。いなければ null。width は左右に見る幅（m） */
  blocker(side, within = 10, width = 2) {
    return this.ev(({ side, within, width }) => {
      const g = window.__qa.game()
      const p = g.player
      const fx = Math.cos(p.heading), fz = -Math.sin(p.heading)
      let best = null
      for (const o of g.traffic?.obstacles ?? []) {
        const dx = o.x - p.position.x, dz = o.z - p.position.z
        const along = (dx * fx + dz * fz) * side
        if (along <= 0 || Math.abs(dz * fx - dx * fz) > width || Math.abs(o.y - p.position.y) > 2) continue
        const gap = along - o.len / 2 - (p.geo?.length ?? 4) / 2
        if (gap < within && (best === null || gap < best)) best = gap
      }
      return best === null ? null : Math.max(0, Math.round(best * 10) / 10)
    }, { side, within, width })
  }

  async stopAutopilot() {
    // 人が操作するときと同じく、ブレーキで解除する
    if (await this.ev(() => !!window.__qa.game().autopilot?.active)) await this.brakeToStop()
  }

  // ------------------------------------------------------------ 条件の変更・撮影

  /** 時刻と天候を固定する。画像用に、混ざり具合も一気に目標へ寄せられる */
  async setConditions({ hour, weather, instant = false }) {
    const applied = await this.ev(({ hour, weather, instant }) => {
      const g = window.__qa.game()
      let ok = true
      if (hour !== undefined) {
        if (typeof g.clock?.setHour === 'function') g.clock.setHour(hour, 0)
        // 時刻を変える入口が無い版でも、起動時の設定で同じ時刻になっていれば続けられる
        else ok = window.__qa.opts.settings.offlineHour === hour
      }
      if (weather !== undefined) {
        // オフラインの天気は1秒ごとに書き戻されるため、受け口ごと止める
        if (g.conn) g.conn.onWeather = () => {}
        g.serverWeather = weather
        if (instant) {
          g.cloudBlend = weather === 'clear' ? 0 : weather === 'cloudy' ? 0.72 : 1
          g.rainBlend = g.wetBlend = weather === 'rain' ? 1 : 0
        }
      }
      return !ok ? 'unsupported' : typeof g.clock?.setHour === 'function' ? 'set' : 'as-is'
    }, { hour, weather, instant })
    if (applied === 'unsupported') throw new UnsupportedError('この版のゲームでは、走行中に時刻を変えられない')
    if (applied === 'set' && hour !== undefined) await this.until((h) => { const d = Math.abs(((window.__qa.game().displayHour - h + 36) % 24) - 12); return d < 0.03 }, hour, { wallSec: 90 })
  }

  async capture() {
    return this.page.screenshot({ type: 'png', timeout: 90000, animations: 'allow' })
  }

  /** 画像比較のための条件固定。性能測定の走行では使わない */
  async prepareForShots() {
    await this.page.addStyleTag({ content: '.play > *:not(.view){visibility:hidden!important}' })
    await this.ev(() => {
      const g = window.__qa.game()
      g.dynRes.update = () => false
      g.dynRes.scale = 1
      g.resize()
    })
  }

  /**
   * 決まった構図で2枚撮る。2枚の差は「動いて当然の部分（水・雨・点滅）」の印に使う。
   * ほかの車は消す（位置が毎回違うため）。
   */
  async shot(id, pose, meta = {}) {
    if (pose) {
      await this.ev((p) => {
        const g = window.__qa.game()
        window.__qa.expectTeleportUntil = performance.now() + 3000
        g.player.placeAt(p.x, p.y, p.z, p.h)
        g.camYaw = g.camPitch = 0
        g.camPos.set(p.x - Math.cos(p.h) * 8, p.y + 3, p.z + Math.sin(p.h) * 8)
      }, pose)
    }
    await this.ev(() => { const g = window.__qa.game(); g.traffic.root.visible = false; g.remotes.root.visible = false })
    await this.gameWait(2.5)
    const state = await this.sample()
    const car = await this.ev(() => {
      const g = window.__qa.game()
      const T = window.__THREE
      const v = g.player.position.clone()
      v.y += 0.7
      v.project(g.camera)
      const d = g.camera.position.distanceTo(g.player.position)
      const h = 1 / (d * Math.tan((g.camera.fov * Math.PI) / 360))
      return T && v.z < 1 ? { x: v.x * 0.5 + 0.5, y: 0.5 - v.y * 0.5, half: Math.min(0.2, h * 0.35) } : null
    }).catch(() => null)
    const a = await this.capture()
    await this.gameWait(0.5)
    const b = await this.capture()
    const file = `shots/${id}.png`
    writeFileSync(join(this.dir, file), a)
    writeFileSync(join(this.dir, `shots/${id}.2.png`), b)
    const shot = {
      id, file, second: `shots/${id}.2.png`, ...meta, t: state.t, scale: state.scale, memoryStage: state.memoryStage, hour: state.hour, wet: state.wet,
      buildings: state.buildings, x: state.x, z: state.z, road: state.road, nearWater: state.nearWater, roadDrawn: state.roadDrawn, groundGap: state.groundGap, integration: state.integration, waterPlanar: state.waterPlanar, tunnel: state.tunnel,
      carRegion: car, stats: luminanceStats(decodePng(a), car),
    }
    this.shots.push(shot)
    this.log(`撮影 ${id}`)
    return shot
  }

  /** 記録用の1枚（表示込み。比較には使わない） */
  async snapshot(id, meta = {}) {
    const file = `shots/${id}.png`
    writeFileSync(join(this.dir, file), await this.capture())
    this.shots.push({ id, file, compare: false, ...meta, t: Math.round(this.now()) })
  }

  /** GCを済ませてからの資源量。同じ地点で比べて漏れを見る */
  async visit(label) {
    await this.settle(60)
    const before = await this.sample()
    const hasGc = await this.ev(async () => {
      if (typeof window.gc !== 'function') return false
      for (let i = 0; i < 3; i++) { window.gc(); await new Promise((r) => setTimeout(r, 200)) }
      return true
    })
    const after = await this.sample()
    const gpu = await this.ev(estimateGpu)
    return {
      label, t: after.t, gc: hasGc, heapBeforeGcMb: mb(before.heap), heapMb: hasGc ? mb(after.heap) : null, geometries: after.geometries, textures: after.textures, programs: after.programs,
      workers: after.workers, audioLive: after.audioContexts ? after.audioLive : null, domNodes: after.domNodes, edges: after.edges, buildingTiles: after.buildingTiles,
      gpuMb: gpu ? r1((gpu.geometryBytes + gpu.textureBytes) / 1048576) : null, memoryStage: after.memoryStage, scale: after.scale,
    }
  }

  // ------------------------------------------------------------ 後片付け

  /** 正常終了として閉じる（いきなり落とすと、次回「異常終了」とみなされ省メモリ起動になる） */
  async close({ keepProfile = false } = {}) {
    clearInterval(this.drainTimer)
    clearInterval(this.memoryTimer)
    if (this.page && !this.crashed) {
      await this.drain().catch(() => {})
      await this.page.goto('about:blank', { timeout: 20000 }).catch(() => {})
    }
    await Promise.race([this.context?.close().catch(() => {}), sleep(20000)])
    if (!keepProfile && this.profile) removeProfile(this.profile)
  }
}

const mb = (v) => (typeof v === 'number' ? Math.round(v / 104857.6) / 10 : null)
const r0 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null)
const r1 = (v) => Math.round(v * 10) / 10
