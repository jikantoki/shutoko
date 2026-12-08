/**
 * PWA（ホーム画面に追加して、アプリのように使う）。
 *
 * - Service Worker でゲーム本体と道路・建物データを端末に保存し、2回目からすぐ起動できるようにする
 * - ブラウザが「インストールできます」と知らせてきたら、インストールボタンを出す
 * - Android（Capacitor）・Windows（Electron）のアプリでは使わない
 */
import { ref } from 'vue'
import { registerSW } from 'virtual:pwa-register'
import { isNativeApp, isStandalonePwa } from './platform.ts'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/** インストールできる状態か（インストールボタンを出すか） */
export const canInstall = ref(false)
let deferred: BeforeInstallPromptEvent | null = null

export function setupPwa(): void {
  if (isNativeApp() || !('serviceWorker' in navigator)) return
  // 開発サーバー（vite）では登録しない
  if (import.meta.env.DEV) return
  registerSW({ immediate: true })

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as BeforeInstallPromptEvent
    canInstall.value = !isStandalonePwa()
  })
  window.addEventListener('appinstalled', () => {
    canInstall.value = false
    deferred = null
  })
}

export async function install(): Promise<void> {
  if (!deferred) return
  await deferred.prompt()
  await deferred.userChoice
  deferred = null
  canInstall.value = false
}
