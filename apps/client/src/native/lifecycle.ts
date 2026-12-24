/**
 * バックグラウンド遷移・メモリ圧迫・WebGL コンテキスト喪失の
 * 共通ハンドリング。プラットフォームごとの通知を1つの形に寄せる。
 *
 * - Electron: preload 経由のイベント（圧迫・サスペンド・GPU異常）
 * - Android: 既存 MainActivity が投げる `shutoko:trimMemory` イベント
 * - iOS / ブラウザ: visibilitychange・pagehide・freeze/resume
 *   （WKWebView の WebContent プロセス終了はページごと再読み込みになる
 *   ため、ここでは検出できず、再起動時の省メモリ判定で受ける）
 */
import { electronBridge } from './detect.ts'
import type { NativeEvent } from './types.ts'

export type LifecycleEvent =
  | { type: 'hidden' }
  | { type: 'visible' }
  | { type: 'pagehide' }
  | { type: 'pageshow' }
  | { type: 'freeze' }
  | { type: 'resume' }
  | { type: 'memory-pressure'; level: 'normal' | 'warning' | 'critical' }
  | { type: 'gpu-software-rendering' }
  | { type: 'child-process-gone'; processType: string; reason: string }

function fromNativeEvent(e: NativeEvent): LifecycleEvent | null {
  switch (e.type) {
    case 'memory-pressure':
      return { type: 'memory-pressure', level: e.level }
    case 'gpu-software-rendering':
      return { type: 'gpu-software-rendering' }
    case 'child-process-gone':
      return { type: 'child-process-gone', processType: e.processType, reason: e.reason }
    case 'suspend':
    case 'lock-screen':
      return { type: 'hidden' }
    case 'resume':
    case 'unlock-screen':
      return { type: 'resume' }
    default:
      return null
  }
}

/** ライフサイクルイベントを購読する。戻り値は解除関数 */
export function onNativeLifecycle(cb: (event: LifecycleEvent) => void): () => void {
  const disposers: (() => void)[] = []
  const emit = (e: LifecycleEvent) => {
    try {
      cb(e)
    } catch {
      // ハンドラ例外で他の購読を止めない
    }
  }

  if (typeof document !== 'undefined') {
    const onVis = () => emit({ type: document.hidden ? 'hidden' : 'visible' })
    document.addEventListener('visibilitychange', onVis)
    disposers.push(() => document.removeEventListener('visibilitychange', onVis))
  }
  if (typeof window !== 'undefined') {
    const onHide = () => emit({ type: 'pagehide' })
    const onShow = () => emit({ type: 'pageshow' })
    const onFreeze = () => emit({ type: 'freeze' })
    const onResume = () => emit({ type: 'resume' })
    // Android MainActivity（patch-android.mjs）が前景メモリ逼迫で投げる既存イベント
    const onTrim = () => emit({ type: 'memory-pressure', level: 'critical' })
    window.addEventListener('pagehide', onHide)
    window.addEventListener('pageshow', onShow)
    document.addEventListener('freeze', onFreeze)
    document.addEventListener('resume', onResume)
    window.addEventListener('shutoko:trimMemory', onTrim)
    disposers.push(() => {
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('pageshow', onShow)
      document.removeEventListener('freeze', onFreeze)
      document.removeEventListener('resume', onResume)
      window.removeEventListener('shutoko:trimMemory', onTrim)
    })
  }

  const bridge = electronBridge()
  if (bridge) {
    try {
      disposers.push(
        bridge.onEvent((e) => {
          const mapped = fromNativeEvent(e)
          if (mapped) emit(mapped)
        }),
      )
    } catch {
      // ブリッジ異常時は Web 標準イベントのみで継続
    }
  }

  return () => {
    for (const d of disposers) {
      try {
        d()
      } catch {
        // 解除失敗は無視
      }
    }
  }
}

export interface WebGLContextGuard {
  dispose(): void
  /** 現在コンテキスト喪失中か */
  isLost(): boolean
}

/**
 * WebGL コンテキスト喪失への対応。
 * preventDefault しないと復旧イベント（webglcontextrestored）が
 * 発火しないため、必ず止めた上でコールバックへ知らせる。
 * 復旧時は Three.js のリソース再生成（forceContextRestore 後の
 * 再初期化、またはページ再読み込み）が必要で、その判断は呼び出し側。
 */
export function attachWebGLContextGuard(
  canvas: HTMLCanvasElement,
  cb: (state: 'lost' | 'restored') => void,
): WebGLContextGuard {
  let lost = false
  const onLost = (e: Event) => {
    e.preventDefault()
    lost = true
    cb('lost')
  }
  const onRestored = () => {
    lost = false
    cb('restored')
  }
  canvas.addEventListener('webglcontextlost', onLost)
  canvas.addEventListener('webglcontextrestored', onRestored)
  return {
    dispose() {
      canvas.removeEventListener('webglcontextlost', onLost)
      canvas.removeEventListener('webglcontextrestored', onRestored)
    },
    isLost: () => lost,
  }
}
