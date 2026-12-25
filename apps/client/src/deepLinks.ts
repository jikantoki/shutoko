/**
 * Android App Links（https://kei.enoki.xyz/... および旧 https://shutoko.enoki.xyz/... を開くとアプリが開く）の受け口。
 *
 * - AndroidManifest.xml の intent-filter（autoVerify）と、サイト側の
 *   /.well-known/assetlinks.json でドメインとアプリを紐付ける
 *   （patch-android.mjs と apps/client/public/.well-known/assetlinks.json）
 * - アプリが開いたら @capacitor/app の appUrlOpen / getLaunchUrl で URL を受け取り、
 *   Web 版と同じパスとして Vue Router で開く（/play、/account、/user/{id} 等）
 * - データやAPIなどページでないパスは開かない（トップのままにする）
 */
import { App } from '@capacitor/app'
import type { Router } from 'vue-router'
import { isCapacitor } from './platform.ts'

// 正式URL kei.enoki.xyz と旧URL shutoko.enoki.xyz（リダイレクト前・旧リンク互換）の両方を受ける
const APP_LINK_HOSTS = new Set(['kei.enoki.xyz', 'shutoko.enoki.xyz'])

/** ページでないパス（開いても画面が無いもの） */
const NON_PAGE_PREFIXES = ['/data/', '/account-api/', '/.well-known/', '/assets/', '/icons/', '/images/']

/** App Links の URL をアプリ内のパスに変える。対象外なら null */
export function appLinkPath(rawUrl: string): string | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || !APP_LINK_HOSTS.has(url.hostname)) return null
  if (NON_PAGE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return null
  return `${url.pathname}${url.search}${url.hash}`
}

export function setupDeepLinks(router: Router): void {
  if (!isCapacitor()) return
  // 冷間起動では getLaunchUrl と appUrlOpen の両方に同じ URL が来ることがあるため、
  // 短時間の重複は1回だけ開く
  let lastUrl = ''
  let lastAt = 0
  const open = (rawUrl: string | undefined) => {
    if (!rawUrl) return
    const now = Date.now()
    if (rawUrl === lastUrl && now - lastAt < 3000) return
    lastUrl = rawUrl
    lastAt = now
    const path = appLinkPath(rawUrl)
    if (path && path !== router.currentRoute.value.fullPath) {
      void router.push(path)
    }
  }
  void App.addListener('appUrlOpen', (event) => open(event.url)).catch(() => {})
  void App.getLaunchUrl()
    .then((result) => open(result?.url))
    .catch(() => {})
}
