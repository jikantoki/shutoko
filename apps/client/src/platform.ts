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
