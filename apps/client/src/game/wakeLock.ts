/**
 * プレイ中に無操作でも画面がオフにならないようにする（Screen Wake Lock API）。
 *
 * - プレイ画面に入ったら取得し、離脱時に解除する
 * - タブが非表示になるとブラウザ側で自動的に解除されるため、
 *   表示に戻ったタイミング（visibilitychange）で再取得する
 * - 取得にユーザー操作が必要なブラウザもあるため、最初の操作でも再試行する
 * - API に対応していないブラウザ（iOS Safari の古い版など）では何もしない。
 *   取得に失敗してもエラーにはせず、従来どおり画面が消えるだけにする
 */

interface WakeLockSentinelLike {
  released: boolean
  release: () => Promise<void>
  addEventListener: (type: 'release', listener: () => void) => void
}

interface WakeLockNavigator {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>
  }
}

let sentinel: WakeLockSentinelLike | null = null
/** プレイ画面にいる間だけ true。解除後に再取得しないための目印 */
let wanted = false
/** 取得処理の多重実行を防ぐ */
let acquiring = false

async function acquire(): Promise<void> {
  if (!wanted || acquiring) return
  if (sentinel && !sentinel.released) return
  const wakeLock = (navigator as WakeLockNavigator).wakeLock
  if (!wakeLock) return
  if (document.visibilityState !== 'visible') return
  acquiring = true
  try {
    const next = await wakeLock.request('screen')
    if (!wanted) {
      // 取得を待っている間にプレイ画面を離れたら、その場で解除する
      await next.release().catch(() => {})
      return
    }
    sentinel = next
    next.addEventListener('release', () => {
      if (sentinel === next) sentinel = null
    })
  } catch {
    // 対応していない・許可されなかった場合は何もしない（エラーにしない）
    sentinel = null
  } finally {
    acquiring = false
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'visible') void acquire()
}

function onUserGesture(): void {
  void acquire()
}

/** プレイ画面に入ったときに呼ぶ。画面を消えないようにし続ける */
export function startScreenWakeLock(): void {
  if (wanted) return
  wanted = true
  document.addEventListener('visibilitychange', onVisibilityChange)
  // 取得にユーザー操作が必要なブラウザ向けに、最初の操作でも試す
  window.addEventListener('pointerdown', onUserGesture)
  window.addEventListener('keydown', onUserGesture)
  window.addEventListener('touchstart', onUserGesture, { passive: true })
  void acquire()
}

/** プレイ画面を離れたときに呼ぶ。取得していたロックを解除する */
export function stopScreenWakeLock(): void {
  wanted = false
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pointerdown', onUserGesture)
  window.removeEventListener('keydown', onUserGesture)
  window.removeEventListener('touchstart', onUserGesture)
  const current = sentinel
  sentinel = null
  if (current && !current.released) void current.release().catch(() => {})
}
