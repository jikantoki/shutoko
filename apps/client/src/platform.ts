/**
 * どこで動いているかの判定。
 *   - ネイティブアプリ（Android の Capacitor、Windows の Electron）
 *   - ブラウザ（Docker サーバーから配信、または開発サーバー）
 */
import { Capacitor } from '@capacitor/core'

export function isCapacitor(): boolean {
  return Capacitor.isNativePlatform()
}

export function isElectron(): boolean {
  return location.protocol === 'app:' || navigator.userAgent.includes('Electron')
}

/** ネイティブアプリとして動いているか */
export function isNativeApp(): boolean {
  return isCapacitor() || isElectron()
}

/**
 * リリース形態。トップ画面（開始画面）の出し分けに使う。
 *   - browser: ブラウザ版（スマホブラウザ・PWA を含む）
 *   - mobile-app: スマホアプリ版（Capacitor）
 *   - windows-app: Windows 版（Electron）
 */
export type PlatformKind = 'browser' | 'mobile-app' | 'windows-app'

export function platformKind(): PlatformKind {
  if (isCapacitor()) return 'mobile-app'
  if (isElectron()) return 'windows-app'
  return 'browser'
}

/** ホーム画面に追加した PWA として開かれているか */
export function isStandalonePwa(): boolean {
  return matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
}

/** 主な入力がタッチの端末か（タッチ対応のノートPCは除く） */
export function isTouchDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    !isElectron() &&
    (matchMedia('(pointer: coarse)').matches ||
      (navigator.maxTouchPoints > 0 && matchMedia('(hover: none)').matches))
  )
}

/** iPhone / iPod か（iPad は要素フルスクリーン対応・メモリも多いので分ける） */
export function isIPhone(): boolean {
  return /iPhone|iPod/.test(navigator.userAgent)
}

/**
 * スマホか（スマホアプリ版、iPhone、または画面の短辺が小さいタッチ端末）。
 * 初期画質を「低」にする判定に使う。タブレット（短辺が大きい）は含めない
 * （タッチ端末全般の初回既定は別途「低」。state.ts 参照）。
 */
export function isSmartphone(): boolean {
  if (isCapacitor() || isIPhone()) return true
  if (!isTouchDevice()) return false
  const shortSide = Math.min(window.screen.width, window.screen.height)
  return shortSide <= 500
}

/** iOS / iPadOS の Safari 系か（iPad は Macintosh を名乗るのでタッチ点数で見る） */
export function isIOS(): boolean {
  return isIPhone() || /iPad/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}
