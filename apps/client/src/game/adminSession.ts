/**
 * 管理画面（/admin・/analysis）のログイン。
 *
 * ログイン中のオンラインアカウントのトークンをゲームサーバーへ渡し、環境変数 ADMIN_USERS に
 * 載っているユーザーIDなら HttpOnly Cookie のセッション（Path=/admin）がもらえる。
 * 画面を開くたびに今のアカウントで取り直すので、アカウントを切り替えたり
 * ログアウトしたりしたあとに、前の人の権限のまま入れることはない。
 */
import { ref } from 'vue'
import { account, accountToken, restoreAccount } from './account.ts'

type Json = { ok: boolean; [k: string]: unknown }

/**
 * 今ログインしているアカウントが管理画面（/admin・/analysis）に入れるか
 * （ADMIN_USERS に載っているか）をサーバーへ確認する。トップページで
 * 管理画面への導線を出すかどうかの判定用で、セッションは発行しない。
 * アカウント側の role=admin（isAdmin）とは別の判定なので、そちらでは代用しない。
 * 未ログイン・接続失敗・アプリ版など同一アドレスでない場合は false（導線を出さない）。
 */
export async function checkAdminAccess(): Promise<boolean> {
  if (!account.loggedIn || !account.user) return false
  const userId = account.user.userId
  try {
    const res = await fetch('/admin/api/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: accountToken() }),
      credentials: 'same-origin',
    })
    if (!res.ok) return false
    const data = (await res.json().catch(() => null)) as { ok?: boolean; admin?: boolean } | null
    // 確認中にアカウントが切り替わっていたら、前の人の結果では出さない
    return data?.ok === true && data.admin === true && account.loggedIn && account.user?.userId === userId
  } catch {
    return false
  }
}

export function useAdminSession() {
  const authed = ref(false)
  /** 最初の確認中か（ログイン案内を一瞬出さないため） */
  const checking = ref(true)
  const busy = ref(false)
  const error = ref('')

  async function api(path: string, body?: unknown): Promise<Json> {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
    const data = (await res.json().catch(() => ({ ok: false }))) as Json
    if (res.status === 401 && path !== '/admin/api/login') authed.value = false
    return data
  }

  /** 今ログインしているアカウントで入る。入れたらサーバーの状態（/admin/api/state と同じ形）を返す */
  async function enter(): Promise<Json | null> {
    busy.value = true
    error.value = ''
    try {
      await restoreAccount()
      if (!account.loggedIn) {
        // 前のアカウントのセッションが残っていれば捨てる
        await api('/admin/api/logout', {}).catch(() => null)
        authed.value = false
        error.value = account.unavailable ? String(account.unavailable) : ''
        return null
      }
      const data = await api('/admin/api/login', { token: accountToken() })
      authed.value = data.ok === true
      if (!data.ok) error.value = String(data.error ?? '管理画面に入れませんでした')
      return data.ok ? data : null
    } catch {
      authed.value = false
      error.value = 'サーバーに接続できませんでした（この画面はゲームサーバーと同じアドレスで開いてください）'
      return null
    } finally {
      busy.value = false
      checking.value = false
    }
  }

  /** 管理画面から出る（オンラインアカウントのログインはそのまま） */
  async function leave(): Promise<void> {
    await api('/admin/api/logout', {}).catch(() => null)
    authed.value = false
  }

  return { authed, checking, busy, error, api, enter, leave }
}
