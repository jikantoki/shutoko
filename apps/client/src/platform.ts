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

/** ネイティブアプリとして動いているか（このときトップページは設定画面に転送する） */
export function isNativeApp(): boolean {
  return isCapacitor() || isElectron()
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

/** iOS / iPadOS の Safari 系か（iPad は Macintosh を名乗るのでタッチ点数で見る） */
export function isIOS(): boolean {
  return isIPhone() || /iPad/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}
