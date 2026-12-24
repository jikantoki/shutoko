/** 起動と最終読み込みの判定（純粋関数）。「読み込み表示が消えた」だけでは完了にしない */

export const LOADING_KINDS = {
  complete: '正常完了', timeout60: '60秒タイムアウト', 'init-failed': '初期化失敗', 'render-stalled': 'レンダリング停止',
  'blank-screen': '画面消失', 'network-error': '通信エラー', 'browser-crash': 'ブラウザクラッシュ',
  'login-failed': 'ログイン失敗', 'not-controllable': '操作できない', 'observation-limit': '観測上限まで結末が出ない',
}

/** 起動に必須の取得。これ以外の失敗（音・画像など）は「通信エラー」の主因にしない */
const ESSENTIAL = /\/data\/(road\/tiles\/(manifest|coarse)|terrain\/|bldg\/index)|\/assets\/.*\.js$|^\/play$/

/**
 * 証拠の強い順に見る。
 * rec: { crashed, contextLost, onAccountPage, loadingGone, failedLabel, startError, essentialFailures[], reportOutcome,
 *        consoleOutcome, framesBefore, framesAfter, frameWindowMs, blank, controllable, observationExpired }
 */
export function classifyLoading(rec) {
  const k = (kind, reason) => ({ kind, label: LOADING_KINDS[kind], reason })
  if (rec.crashed) return k('browser-crash', 'ページのプロセスが落ちた')
  if (rec.contextLost) return k('blank-screen', 'WebGL コンテキストを失った')
  if (rec.onAccountPage) return k('login-failed', 'ログイン画面から進めなかった')
  const essential = (rec.essentialFailures ?? []).filter((p) => ESSENTIAL.test(p))
  if (!rec.loadingGone) {
    if (essential.length) return k('network-error', `必須データを取得できない: ${essential.slice(0, 3).join(', ')}`)
    if (rec.failedLabel || rec.startError) return k('init-failed', rec.startError || rec.failedLabel)
    if (rec.framesAfter !== null && rec.framesAfter === 0) return k('render-stalled', '読み込み表示のまま1フレームも描かれない')
    return k('observation-limit', '読み込み表示が消えない')
  }
  // ここから先は「表示は消えた」。描画・画面・残作業・操作をそれぞれ確かめる
  if (rec.framesAfter !== null && rec.framesBefore !== null && rec.framesAfter <= rec.framesBefore) return k('render-stalled', '読み込み表示が消えたあと、フレームが進まない')
  if (rec.blank) return k('blank-screen', '画面がほぼ単色')
  const outcome = rec.reportOutcome ?? rec.consoleOutcome
  if (outcome === 'timeout') return k('timeout60', rec.remaining ? `残作業: ${rec.remaining}` : '残作業あり')
  if (outcome !== 'complete') return k('observation-limit', '最終処理の結末（完了・打ち切り）を確認できない')
  if (rec.controllable === false) return k('not-controllable', '最終処理は完了したが、アクセルに反応しない')
  return k('complete', rec.controllable === null ? '操作の確認は未実施' : '残作業0・描画継続・操作可能を確認')
}

/** コンソールの「[読み込み] 段階: 123ms」を段階の表にする */
export function parseStages(lines) {
  const out = {}
  for (const l of lines) {
    const m = /^\[読み込み\] (prepare|networkFetch|networkParse|terrain|networkBuild|environment|roads|propsRailway|buildings|finishing): (\d+)ms/.exec(l.text)
    if (m) out[m[1]] = { ms: Number(m[2]), endAt: l.t }
    const s = /シェーダー事前コンパイル: (\d+)ms(.*タイムアウト)?/.exec(l.text)
    if (s) out.shaderCompile = { ms: Number(s[1]), endAt: l.t, timedOut: !!s[2] }
  }
  return out
}

export function consoleOutcome(lines) {
  for (const l of lines) {
    if (l.text.includes('最終処理が完了しました')) return { outcome: 'complete', at: l.t }
    if (/最終処理は\d+秒で打ち切りました/.test(l.text)) return { outcome: 'timeout', at: l.t }
  }
  return null
}

/** 系統別の残作業: 最後の値・最大・最後に残っていた時刻。取れない系統は null */
export function workTimeline(samples) {
  const out = {}
  for (const s of samples) {
    for (const [k, v] of Object.entries(s.work ?? {})) {
      const o = (out[k] ??= { last: null, max: null, lastBusyAt: null })
      if (typeof v !== 'number') continue
      o.last = v
      o.max = Math.max(o.max ?? 0, v)
      if (v > 0) o.lastBusyAt = s.t
    }
  }
  return out
}
