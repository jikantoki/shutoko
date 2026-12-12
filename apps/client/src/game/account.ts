/**
 * オンラインアカウント（PHP + MySQL、apps/account/）との連携。
 *
 * - ログインしなくても従来どおり localStorage で遊べる（初見のハードルを上げない）。
 *   ログインすると、コイン残高・購入済み車種・違反歴・免許証・配達履歴・
 *   クエスト進捗・プレイヤー名/ナンバー/車種などの設定をサーバーと同期する
 * - 同期の単位はスナップショット全体（settings の一部 + delivery + violations）。
 *   ログイン時にサーバー側にデータがあればそちらを端末へ反映し、なければ
 *   端末側をアップロードする（初回移行）。以後は変更を検知して定期的に送る
 * - 認証はアクセストークン（Bearer）。トークンはこの端末に保存する。
 *   サーバー側は SHA-256 ハッシュで保存され、有効期限つき
 * - API の場所は既定で同一オリジンの /account-api（ゲームサーバーが
 *   アカウントAPIへ中継する）。https の本番から平文 HTTP の 8788 番へ
 *   直接つなぐと TLS 不一致・ポート未公開で必ず失敗するため、直接はつながない。
 *   変える場合は localStorage shutoko.accountApiUrl か
 *   ビルド時の VITE_ACCOUNT_API_URL で指定する
 */
import { reactive } from 'vue'
import { settings } from './state.ts'
import { delivery } from './delivery.ts'
import { violationStore } from './violations.ts'

const TOKEN_KEY = 'shutoko.accountToken.v1'
const API_KEY = 'shutoko.accountApiUrl'

export interface AccountUser {
  userId: string
  playerName: string
  role: string
  isAdmin: boolean
  createdAt: number
}

export const account = reactive({
  /** ログイン中か（トークンを持ち、/me で確認できた） */
  loggedIn: false,
  user: null as AccountUser | null,
  /** 同期の状態表示（「同期済み」「同期中…」等） */
  syncStatus: '',
  /** API に届かない等でアカウント機能が使えないときの理由（空なら使える） */
  unavailable: '',
})

let token = ''
try {
  token = localStorage.getItem(TOKEN_KEY) ?? ''
} catch {
  token = ''
}
let stateVersion = 0
let lastSentHash = ''
let syncTimer: ReturnType<typeof setInterval> | null = null

export function accountApiBase(): string {
  try {
    const saved = localStorage.getItem(API_KEY)
    if (saved) return saved.replace(/\/$/, '')
  } catch {
    // 保存が読めなくても既定で進める
  }
  const fromEnv = (import.meta.env.VITE_ACCOUNT_API_URL as string | undefined) ?? ''
  if (fromEnv) return fromEnv.replace(/\/$/, '')
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return '/account-api'
  }
  // Electron / Capacitor 等、同一オリジンにゲームサーバーが無い環境
  return 'https://shutoko.enoki.xyz/account-api'
}

const API_TIMEOUT_MS = 15_000

async function api(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const base = accountApiBase()
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(API_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    })
  } catch (e) {
    // 届かない・タイムアウト等。無反応に見えないよう、理由を必ず言葉にする
    if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error(`アカウントサーバーから応答がありません（${base}）。アカウント側が起動しているか確認してください`)
    }
    throw new Error(`アカウントサーバーに接続できません（${base}）。アカウント側が起動しているか確認してください`)
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!data) {
    throw new Error(`アカウントサーバーが想定外の応答を返しました（HTTP ${res.status}、${base}${path}）`)
  }
  if (!res.ok || data.ok !== true) {
    throw new Error(typeof data.error === 'string' ? data.error : `アカウントサーバーエラー (${res.status})`)
  }
  return data
}

/** 同期する設定項目（画質など端末固有のものは同期しない） */
const SYNCED_SETTINGS = [
  'playerName',
  'carModel',
  'ownedCars',
  'plate',
  'carColor',
  'carOptions',
  'hornType',
  'hornCount',
  'hornFreqs',
  'deliveryEnabled',
  'firstPlayDate',
  'licenseNumber',
  'prefecture',
] as const

function collectState(): Record<string, unknown> {
  const synced: Record<string, unknown> = {}
  for (const key of SYNCED_SETTINGS) synced[key] = settings[key]
  return {
    settings: synced,
    delivery: {
      coins: delivery.coins,
      completed: delivery.completed,
      questProgress: delivery.questProgress,
      totalEarned: delivery.totalEarned,
      history: delivery.history,
    },
    violations: {
      counts: violationStore.counts,
      history: violationStore.history,
      accidentKinds: violationStore.accidentKinds,
    },
  }
}

function applyState(state: Record<string, unknown>): void {
  const synced = (state.settings ?? {}) as Record<string, unknown>
  for (const key of SYNCED_SETTINGS) {
    if (key in synced) {
      ;(settings as unknown as Record<string, unknown>)[key] = synced[key]
    }
  }
  const d = (state.delivery ?? {}) as Record<string, unknown>
  if (typeof d.coins === 'number') delivery.coins = Math.floor(d.coins)
  if (typeof d.completed === 'number') delivery.completed = Math.max(0, Math.floor(d.completed))
  if (typeof d.questProgress === 'number') delivery.questProgress = Math.max(0, Math.min(4, Math.floor(d.questProgress)))
  if (typeof d.totalEarned === 'number') delivery.totalEarned = Math.max(0, Math.floor(d.totalEarned))
  if (Array.isArray(d.history)) delivery.history = d.history as typeof delivery.history
  const v = (state.violations ?? {}) as Record<string, unknown>
  if (v.counts && typeof v.counts === 'object') violationStore.counts = v.counts as Record<string, number>
  if (Array.isArray(v.history)) violationStore.history = v.history as typeof violationStore.history
  if (Array.isArray(v.accidentKinds)) violationStore.accidentKinds = v.accidentKinds as string[]
  lastSentHash = JSON.stringify(collectState())
}

/** 端末側の現在状態をサーバーへ送る（変わっていなければ送らない） */
export async function pushState(force = false): Promise<void> {
  if (!account.loggedIn) return
  const state = collectState()
  const hash = JSON.stringify(state)
  if (!force && hash === lastSentHash) return
  account.syncStatus = '同期中…'
  try {
    const data = await api('/me/state', {
      method: 'PUT',
      body: JSON.stringify({ state, version: stateVersion }),
    })
    stateVersion = Number(data.version ?? stateVersion)
    lastSentHash = hash
    account.syncStatus = '同期済み'
  } catch (e) {
    account.syncStatus = e instanceof Error ? e.message : '同期に失敗しました'
  }
}

/** ログイン直後の同期。サーバーにデータがあれば反映、なければ端末側を送る */
async function initialSync(): Promise<void> {
  const data = await api('/me/state')
  stateVersion = Number(data.version ?? 0)
  if (data.state && typeof data.state === 'object') {
    applyState(data.state as Record<string, unknown>)
    account.syncStatus = '同期済み（サーバーのデータを反映）'
  } else {
    await pushState(true)
  }
}

function startAutoSync(): void {
  if (syncTimer) return
  syncTimer = setInterval(() => {
    void pushState()
  }, 30_000)
  window.addEventListener('beforeunload', () => {
    void pushState()
  })
}

async function afterLogin(newToken: string, user: AccountUser): Promise<void> {
  token = newToken
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // 保存できなくてもこのセッションでは使える
  }
  account.user = user
  account.loggedIn = true
  account.unavailable = ''
  await initialSync()
  startAutoSync()
}

export async function registerAccount(input: {
  userId: string
  password: string
  mailAddress?: string
  adminKey?: string
}): Promise<void> {
  const data = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ ...input, playerName: settings.playerName }),
  })
  await afterLogin(String(data.token), data.user as AccountUser)
}

/** ログイン第1段階の結果（まだ未ログイン。6桁コード入力へ進む） */
export interface LoginStep {
  otpRequired: boolean
  /** メール未登録の既存アカウント（先にメール登録が必要） */
  needsMailAddress: boolean
  /** 送信先の伏せ字表示（例: a***@example.com） */
  mailHint: string | null
  expiresInSec: number
  resendAfterSec: number
}

function toLoginStep(data: Record<string, unknown>): LoginStep {
  return {
    otpRequired: data.otpRequired === true,
    needsMailAddress: data.needsMailAddress === true,
    mailHint: typeof data.mailHint === 'string' ? data.mailHint : null,
    expiresInSec: Number(data.expiresInSec ?? 0),
    resendAfterSec: Number(data.resendAfterSec ?? 0),
  }
}

/**
 * ログイン第1段階。パスワードが合うと登録メールへ6桁コードが送られる
 * （再送もこれを呼ぶ。前回送信から60秒あける必要がある）。
 */
export async function loginAccount(userId: string, password: string): Promise<LoginStep> {
  const data = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  })
  return toLoginStep(data)
}

/** メール未登録の既存アカウント向け。メールを登録して6桁コードを送る */
export async function registerMailForLogin(
  userId: string,
  password: string,
  mailAddress: string,
): Promise<LoginStep> {
  const data = await api('/auth/login/mail', {
    method: 'POST',
    body: JSON.stringify({ userId, password, mailAddress }),
  })
  return toLoginStep(data)
}

/** ログイン第2段階。6桁コードが合って初めてログイン完了する */
export async function verifyLoginCode(userId: string, password: string, code: string): Promise<void> {
  const data = await api('/auth/login/otp', {
    method: 'POST',
    body: JSON.stringify({ userId, password, code }),
  })
  await afterLogin(String(data.token), data.user as AccountUser)
}

/** パスワード再設定コードの送信（一致した場合だけ登録メールへ6桁コードが届く） */
export async function requestPasswordReset(userId: string, mailAddress: string): Promise<void> {
  await api('/auth/password/request', {
    method: 'POST',
    body: JSON.stringify({ userId, mailAddress }),
  })
}

/** パスワード再設定の実行（成功すると既存のログインはすべて失効する） */
export async function resetPassword(
  userId: string,
  mailAddress: string,
  code: string,
  newPassword: string,
): Promise<void> {
  await api('/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ userId, mailAddress, code, newPassword }),
  })
}

export async function logoutAccount(): Promise<void> {
  try {
    await pushState(true)
    await api('/auth/logout', { method: 'POST' })
  } catch {
    // サーバーに届かなくても端末側のトークンは消す
  }
  token = ''
  stateVersion = 0
  lastSentHash = ''
  account.loggedIn = false
  account.user = null
  account.syncStatus = ''
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // 消せなくても進める
  }
}

/** /user/{userId} の公開プロフィール（公開してよい項目だけ。メール・内部IDは無い） */
export interface PublicProfile {
  userId: string
  playerName: string
  createdAt: number
  coins: number
  jobsCompleted: number
  totalEarned: number
  questProgress: number
  violations: number
  accidents: number
  carModel: string | null
  carColor: string | null
  carOptions: Record<string, unknown> | null
  ownedCars: string[]
  plate: {
    kind: string
    region: string
    classNo: string
    kana: string
    number: string
    illuminated: boolean
  }
  licenseNumber: string | null
  firstPlayedOn: string | null
  prefecture: string | null
}

/** 公開プロフィールを取得する。存在しない・無効化されたユーザーは null */
export async function fetchPublicProfile(userId: string): Promise<PublicProfile | null> {
  try {
    const data = await api(`/users/${encodeURIComponent(userId)}`)
    return data.profile as PublicProfile
  } catch (e) {
    if (e instanceof Error && e.message === 'ユーザーが見つかりません') return null
    throw e
  }
}

/** 管理画面のアカウント一覧の1行 */
export interface AdminAccountUser {
  userId: string
  playerName: string
  role: string
  status: string
  disabled: boolean
  createdAt: number
  lastLoginAt: number | null
  coins: number | null
  jobsCompleted: number
  violations: number
  accidents: number
  carModel: string | null
}

/** 有効アカウント一覧（role=admin のアカウントでログイン中のみ。includeDisabled で無効も） */
export async function fetchAdminAccounts(includeDisabled: boolean): Promise<AdminAccountUser[]> {
  const data = await api(`/admin/users${includeDisabled ? '?includeDisabled=1' : ''}`)
  return (data.users ?? []) as AdminAccountUser[]
}

/** アカウントの無効化・有効化（role=admin のみ） */
export async function setAccountDisabled(userId: string, disabled: boolean): Promise<void> {
  await api(`/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'POST',
    body: JSON.stringify({ disabled }),
  })
}

/** 起動時に保存済みトークンがあればログイン状態を復元する */
export async function restoreAccount(): Promise<void> {
  if (!token) return
  try {
    const data = await api('/me')
    account.user = data.user as AccountUser
    account.loggedIn = true
    await initialSync()
    startAutoSync()
  } catch (e) {
    // トークン失効・サーバー未起動のどちらでも、未ログインとして遊べる
    account.loggedIn = false
    account.user = null
    account.unavailable = e instanceof Error ? e.message : 'アカウントサーバーに接続できません'
  }
}
