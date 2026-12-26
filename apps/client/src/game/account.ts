/**
 * オンラインアカウント（PHP + MySQL、apps/account/）との連携。
 *
 * - プレイにはアカウント登録・ログインが必須（未ログインでは /play に入れない）。
 *   トップページ・観覧（/view）・公開プロフィールは未ログインでも見られる
 * - 実績（コイン残高・購入済み車種・配達完了数・クエスト進捗・違反歴）は
 *   サーバーDBが正。localStorage / Cookie を書き換えても偽装できないよう、
 *   クライアント申告のスナップショットは送らず、増減はすべて取引API
 *   （料金・車両購入・仕事・違反記録）を通し、サーバーが返した絶対値で上書きする
 * - 設定（プレイヤー名・ナンバー・車種・色・装備・ホーン等）は変更のたびに
 *   即時同期する。画質・音量・メーター表示など端末固有の設定は同期しない
 * - オドメーター・燃料・最後の位置もサーバーDBに保存する
 * - 認証はアクセストークン（Bearer）。トークンはこの端末に保存する。
 *   サーバー側は SHA-256 ハッシュで保存され、有効期限つき
 * - API の場所は既定で同一オリジンの /account-api（ゲームサーバーが
 *   アカウントAPIへ中継する）。変える場合は localStorage shutoko.accountApiUrl か
 *   ビルド時の VITE_ACCOUNT_API_URL で指定する
 */
import { reactive, watch } from 'vue'
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { settings } from './state.ts'
import { delivery, setCoins } from './delivery.ts'
import { setViolationRecorder, violationStore } from './violations.ts'
import { maintenanceText, updateRequiredText } from './connectionStatus.ts'
import { platformKind } from '../platform.ts'

const TOKEN_KEY = 'shutoko.accountToken.v1'
const API_KEY = 'shutoko.accountApiUrl'
/** 未同期の設定変更がある印。同期前に閉じても、次回ログイン時のサーバー値で巻き戻さない */
const SETTINGS_DIRTY_KEY = 'shutoko.settingsDirty.v1'

export interface AccountUser {
  userId: string
  playerName: string
  role: string
  isAdmin: boolean
  createdAt: number
  /** 自分の招待コード（8文字。古いサーバーでは省略） */
  inviteCode?: string
}

export const account = reactive({
  /** ログイン中か（トークンを持ち、/me で確認できた） */
  loggedIn: false,
  user: null as AccountUser | null,
  /** 同期の状態表示（「同期済み」「同期中…」等） */
  syncStatus: '',
  /** API に届かない等でアカウント機能が使えないときの理由（空なら使える） */
  unavailable: '',
  /** ログインボーナスを受け取った直後の表示（App.vue のバナー。閉じるか10秒で消える） */
  loginBonus: null as { coins: number; balance: number; day: string } | null,
})

let token = ''
try {
  token = localStorage.getItem(TOKEN_KEY) ?? ''
} catch {
  token = ''
}
let lastSettingsHash = ''
let syncTimer: ReturnType<typeof setInterval> | null = null
let settingsTimer: ReturnType<typeof setTimeout> | null = null

/**
 * サーバーDBにある提示中・受注中の仕事（/me/state の delivery.currentJob）。
 * 報酬に直結する値（基本報酬・モード・集荷済みか・経過・違反/事故・
 * 自動運転使用）はこちらが正で、地域再読み込み・再ログイン後の
 * 仕事復元はこの値とクライアント保存の地点詳細を突き合わせて行う。
 * 古いサーバーでは省略される（その場合は null のまま）。
 */
export interface ServerCurrentJob {
  id: number
  kind: 'delivery' | 'taxi'
  status: 'offered' | 'accepted' | 'picked'
  mode: 'legal' | 'time' | null
  pickupName: string
  dropoffName: string
  pickupX: number
  pickupZ: number
  dropoffX: number
  dropoffZ: number
  routeM: number
  baseCoins: number
  estSec: number
  targetSec: number
  offeredAt: number
  expiresAt: number
  acceptedAt: number | null
  pickedUpAt: number | null
  autoUsed: boolean
  violations: number
  accidents: number
}

/** サーバーに保存されている走行進捗（オドメーター・燃料・最後の位置） */
export const accountProgress = reactive({
  odometerKm: 0,
  fuel: 0.82,
  position: null as { x: number; y: number; z: number; h: number } | null,
  currentJob: null as ServerCurrentJob | null,
  loaded: false,
})

/** /me/state の currentJob を検証して取り込む（形式が合わなければ null） */
function parseCurrentJob(v: unknown): ServerCurrentJob | null {
  if (!v || typeof v !== 'object') return null
  const j = v as Record<string, unknown>
  const num = (x: unknown): number | null =>
    typeof x === 'number' && Number.isFinite(x) ? x : null
  const id = num(j.id)
  const pickupX = num(j.pickupX)
  const pickupZ = num(j.pickupZ)
  const dropoffX = num(j.dropoffX)
  const dropoffZ = num(j.dropoffZ)
  if (id === null || id < 1 || pickupX === null || pickupZ === null || dropoffX === null || dropoffZ === null) {
    return null
  }
  if (j.status !== 'offered' && j.status !== 'accepted' && j.status !== 'picked') return null
  return {
    id: Math.floor(id),
    kind: j.kind === 'taxi' ? 'taxi' : 'delivery',
    status: j.status,
    mode: j.mode === 'legal' || j.mode === 'time' ? j.mode : null,
    pickupName: typeof j.pickupName === 'string' ? j.pickupName : '',
    dropoffName: typeof j.dropoffName === 'string' ? j.dropoffName : '',
    pickupX, pickupZ, dropoffX, dropoffZ,
    routeM: num(j.routeM) ?? 0,
    baseCoins: num(j.baseCoins) ?? 0,
    estSec: num(j.estSec) ?? 0,
    targetSec: num(j.targetSec) ?? 0,
    offeredAt: num(j.offeredAt) ?? 0,
    expiresAt: num(j.expiresAt) ?? 0,
    acceptedAt: num(j.acceptedAt),
    pickedUpAt: num(j.pickedUpAt),
    autoUsed: j.autoUsed === true,
    violations: Math.max(0, Math.floor(num(j.violations) ?? 0)),
    accidents: Math.max(0, Math.floor(num(j.accidents) ?? 0)),
  }
}

/** ゲームサーバー接続時に本人確認へ使うトークン（未ログインなら空） */
export function accountToken(): string {
  return account.loggedIn ? token : ''
}

export function accountApiBase(): string {
  try {
    const saved = localStorage.getItem(API_KEY)
    if (saved) {
      const trimmed = saved.replace(/\/$/, '')
      // スマホアプリでは相対パスはローカル配信に吸われるため絶対URLにする
      return Capacitor.isNativePlatform() && trimmed.startsWith('/')
        ? `https://api-kei.enoki.xyz${trimmed}`
        : trimmed
    }
  } catch {
    // 保存が読めなくても既定で進める
  }
  const fromEnv = (import.meta.env.VITE_ACCOUNT_API_URL as string | undefined) ?? ''
  if (fromEnv) return fromEnv.replace(/\/$/, '')
  if (Capacitor.isNativePlatform()) {
    // スマホアプリはオリジンが https://shutoko.enoki.xyz（保存データ互換のため据え置き）でも中身は同梱ファイルの
    // ローカル配信なので、相対パス /account-api は実サーバーへ届かない。
    // 絶対URLにして、下の api() が CapacitorHttp（ネイティブHTTP）で呼ぶ
    return 'https://api-kei.enoki.xyz/account-api'
  }
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return '/account-api'
  }
  // Electron 等、同一オリジンにゲームサーバーが無い環境
  return 'https://api-kei.enoki.xyz/account-api'
}

const API_TIMEOUT_MS = 15_000

async function api(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const base = accountApiBase()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  }
  let status: number
  let data: Record<string, unknown> | null
  try {
    if (Capacitor.isNativePlatform()) {
      // スマホアプリでは fetch だと同名ホストのローカル配信に吸われて実サーバーへ
      // 届かないため、ネイティブHTTPで呼ぶ（CORSも受けない）
      const res = await CapacitorHttp.request({
        url: `${base}${path}`,
        method: init.method ?? 'GET',
        headers,
        data: typeof init.body === 'string' ? init.body : undefined,
        connectTimeout: API_TIMEOUT_MS,
        readTimeout: API_TIMEOUT_MS,
        responseType: 'json',
      })
      status = res.status
      data =
        typeof res.data === 'string'
          ? (JSON.parse(res.data) as Record<string, unknown>)
          : (res.data as Record<string, unknown> | null)
    } else {
      const res = await fetch(`${base}${path}`, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(API_TIMEOUT_MS),
        headers,
      })
      status = res.status
      data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    }
  } catch (e) {
    // 届かない・タイムアウト等は「メンテナンス中」、形式が合わない場合は更新案内に分ける。
    // 無反応に見えないよう、理由を必ず言葉にする
    if (e instanceof SyntaxError) {
      throw new Error(`${updateRequiredText(platformKind())}（アカウントサーバーの応答の形式が合っていません: ${base}${path}）`)
    }
    if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
      throw new Error(maintenanceText(`アカウントサーバーから応答がありません: ${base}`))
    }
    throw new Error(maintenanceText(`アカウントサーバーに接続できません: ${base}`))
  }
  if (status === 426) {
    // 426 Upgrade Required: 通信はできているが規格が合わない
    throw new Error(updateRequiredText(platformKind()))
  }
  if (!data || typeof data !== 'object') {
    // HTTPエラーで本文が読めない場合はメンテナンス中、成功応答なのに形式が違う場合は更新案内
    if (status < 200 || status >= 300) {
      throw new Error(maintenanceText(`アカウントサーバーがエラー（HTTP ${status}）を返しました`))
    }
    throw new Error(`${updateRequiredText(platformKind())}（アカウントサーバーの応答の形式が合っていません: HTTP ${status}、${base}${path}）`)
  }
  if (status < 200 || status >= 300 || data.ok !== true) {
    const reason = typeof data.error === 'string' ? data.error : `アカウントサーバーエラー (${status})`
    // 中継先へ届かない 502 / 応答なし 504 はメンテナンス中として出す
    if (status === 502 || status === 504) throw new Error(maintenanceText(reason))
    throw new Error(reason)
  }
  return data
}

/** 同期する設定項目（画質など端末固有のものは同期しない。ownedCars はサーバーが正で送らない） */
const SYNCED_SETTINGS = [
  'playerName',
  'carModel',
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
  'tutorialDone',
] as const

function collectSettings(): Record<string, unknown> {
  const synced: Record<string, unknown> = {}
  for (const key of SYNCED_SETTINGS) synced[key] = settings[key]
  return synced
}

/** 未同期の設定変更を端末に残す（どのアカウントの変更かも一緒に。別アカウントへは流さない） */
function markSettingsDirty(): void {
  try {
    localStorage.setItem(SETTINGS_DIRTY_KEY, JSON.stringify({ userId: account.user?.userId ?? '' }))
  } catch {
    // 保存できなくても、このセッション内の同期は通常どおり試みる
  }
}

function clearSettingsDirty(): void {
  try {
    localStorage.removeItem(SETTINGS_DIRTY_KEY)
  } catch {
    // 消せなくても進める（次回、同じ内容を送り直すだけ）
  }
}

/** このアカウント向けの未同期変更が端末に残っているか（ログイン復元前の変更は userId 空で残る） */
function hasLocalSettingsDirty(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_DIRTY_KEY) ?? 'null') as { userId?: unknown } | null
    if (!saved) return false
    const owner = typeof saved.userId === 'string' ? saved.userId : ''
    if (owner && account.user && owner !== account.user.userId) {
      clearSettingsDirty()
      return false
    }
    return true
  } catch {
    return false
  }
}

function applyState(state: Record<string, unknown>, applySettings = true): void {
  if (applySettings) {
    const synced = (state.settings ?? {}) as Record<string, unknown>
    for (const key of [...SYNCED_SETTINGS, 'ownedCars'] as const) {
      if (key in synced && synced[key] !== null) {
        ;(settings as unknown as Record<string, unknown>)[key] = synced[key]
      }
    }
    lastSettingsHash = JSON.stringify(collectSettings())
    if (account.user && typeof settings.playerName === 'string') account.user.playerName = settings.playerName
  }
  const d = (state.delivery ?? {}) as Record<string, unknown>
  if (typeof d.coins === 'number') delivery.coins = Math.floor(d.coins) + pendingCoinDelta
  if (typeof d.completed === 'number') delivery.completed = Math.max(0, Math.floor(d.completed))
  if (typeof d.questProgress === 'number') delivery.questProgress = Math.max(0, Math.min(4, Math.floor(d.questProgress)))
  if (typeof d.totalEarned === 'number') delivery.totalEarned = Math.max(0, Math.floor(d.totalEarned))
  if (Array.isArray(d.history)) delivery.history = d.history as typeof delivery.history
  // 提示中・受注中の仕事（古いサーバーではキー自体が無いので、その場合は触らない）
  if ('currentJob' in d) accountProgress.currentJob = parseCurrentJob(d.currentJob)
  const v = (state.violations ?? {}) as Record<string, unknown>
  if (v.counts && typeof v.counts === 'object') violationStore.counts = v.counts as Record<string, number>
  if (Array.isArray(v.history)) violationStore.history = v.history as typeof violationStore.history
  if (Array.isArray(v.accidentKinds)) violationStore.accidentKinds = v.accidentKinds as string[]
  const pr = (state.progress ?? {}) as Record<string, unknown>
  if (typeof pr.odometerKm === 'number') accountProgress.odometerKm = pr.odometerKm
  if (typeof pr.fuel === 'number') accountProgress.fuel = pr.fuel
  if (pr.position && typeof pr.position === 'object') {
    accountProgress.position = pr.position as typeof accountProgress.position
  }
  accountProgress.loaded = true
}

/** 設定をサーバーへ即時同期する（実績は送らない。サーバー側でも無視される） */
export async function pushSettings(force = false): Promise<void> {
  if (!account.loggedIn) return
  const synced = collectSettings()
  const hash = JSON.stringify(synced)
  if (!force && hash === lastSettingsHash) return
  account.syncStatus = '同期中…'
  try {
    const data = await api('/me/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: synced }),
    })
    if (data.state && typeof data.state === 'object') {
      // 免許証番号などサーバー確定値を取り込む（編集中の値を巻き戻さないよう設定は除く）
      applyState(data.state as Record<string, unknown>, false)
      const serverSettings = (data.state as Record<string, unknown>).settings as Record<string, unknown>
      if (typeof serverSettings?.licenseNumber === 'string') settings.licenseNumber = serverSettings.licenseNumber
      if (typeof serverSettings?.firstPlayDate === 'string') settings.firstPlayDate = serverSettings.firstPlayDate
      if (Array.isArray(serverSettings?.ownedCars)) {
        settings.ownedCars = serverSettings.ownedCars as typeof settings.ownedCars
      }
    }
    lastSettingsHash = JSON.stringify(collectSettings())
    // 送信中にさらに変更されていたら未同期の印は残し、次の同期で送る
    if (lastSettingsHash === hash) clearSettingsDirty()
    if (account.user) account.user.playerName = settings.playerName
    account.syncStatus = '同期済み'
  } catch (e) {
    account.syncStatus = e instanceof Error ? e.message : '同期に失敗しました'
  }
}

/** 設定変更のたびに少し待ってから同期する（連続変更をまとめる） */
export function pushSettingsSoon(): void {
  // サーバーから取り込んだ直後の変更は同期済み（hash 一致）なので印を付けない。
  // それ以外は、ログイン復元が終わる前・同期前に画面を閉じても失われないよう印を残す
  if (JSON.stringify(collectSettings()) === lastSettingsHash) return
  markSettingsDirty()
  if (!account.loggedIn) return
  if (settingsTimer) clearTimeout(settingsTimer)
  settingsTimer = setTimeout(() => void pushSettings(), 800)
}

watch(settings, () => pushSettingsSoon(), { deep: true })

/** 旧形式の互換（設定だけ送る） */
export async function pushState(force = false): Promise<void> {
  await pushSettings(force)
}

/**
 * ログイン直後の同期。サーバーの状態を正として反映する。
 * サーバーにまだ設定が無い（登録直後）場合は、身元・見た目の設定だけを
 * 端末から取り込む。実績（コイン・購入済み車種・完了数・違反歴）は
 * 偽装防止のため端末の localStorage からは取り込まない。
 */
async function initialSync(): Promise<void> {
  const data = await api('/me/state')
  const state = data.state as Record<string, unknown>
  const serverSettings = (state?.settings ?? {}) as Record<string, unknown>
  if (!serverSettings.playerName || Number(data.settingsUpdatedAt ?? 0) === 0 || hasLocalSettingsDirty()) {
    // 未同期の端末側変更（名前を変えてすぐ閉じた等）はサーバーの古い値で巻き戻さず、こちらを送る
    // 旧チュートリアル完了フラグも身元設定として取り込む
    try {
      if (localStorage.getItem('shutoko.coinTutorial.v1') === 'done') settings.tutorialDone = true
    } catch {
      // 読めなくても進める
    }
    const local = collectSettings()
    // 所有していない車種はサーバーで弾かれるため、軽自動車に寄せて送る
    const owned = Array.isArray(serverSettings.ownedCars) ? serverSettings.ownedCars : []
    if (!owned.includes(local.carModel as string)) local.carModel = 'kei'
    const res = await api('/me/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: local }),
    })
    applyState(res.state as Record<string, unknown>)
    clearSettingsDirty()
  } else {
    applyState(state)
  }
  account.syncStatus = '同期済み'
  void flushPendingOps()
}

/** サーバーの最新状態を取り直す（管理者増減・イベント付与・別端末の変更の反映） */
export async function pullState(): Promise<void> {
  if (!account.loggedIn) return
  try {
    const data = await api('/me/state')
    const settingsDirty = JSON.stringify(collectSettings()) !== lastSettingsHash
    applyState(data.state as Record<string, unknown>, !settingsDirty)
    account.syncStatus = '同期済み'
  } catch (e) {
    account.syncStatus = e instanceof Error ? e.message : '同期に失敗しました'
  }
}

function startAutoSync(): void {
  if (syncTimer) return
  syncTimer = setInterval(() => {
    void pushSettings()
    void pullState()
    void flushPendingOps()
    // 開いたまま日本時間の日付が変わったら、その日の分を受け取る（済んでいれば何もしない）
    void claimLoginBonus()
  }, 30_000)
  window.addEventListener('beforeunload', () => {
    void pushSettings()
  })
}

// ---------- 取引API（実績の増減はすべてここを通す） ----------

interface PendingOp {
  path: string
  body: Record<string, unknown>
  userId?: string
}
const PENDING_KEY = 'shutoko.pendingOps.v1'
let pendingOps: PendingOp[] = []
try {
  const saved = JSON.parse(localStorage.getItem(PENDING_KEY) ?? '[]')
  if (Array.isArray(saved)) pendingOps = saved.filter((o) => o && typeof o.path === 'string')
} catch {
  pendingOps = []
}
/** 送信待ちの楽観的なコイン増減（サーバー残高に足して表示する） */
let pendingCoinDelta = pendingOps.reduce((a, o) => a + Number(o.body.__delta ?? 0), 0)
let flushing = false

function savePendingOps(): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(pendingOps.slice(-100)))
  } catch {
    // 保存できなくてもこのセッションでは再送する
  }
}

function newKey(prefix: string): string {
  return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
}

/** 通信失敗した取引を冪等キーつきで再送する（サーバー側で二重計上されない） */
export async function flushPendingOps(): Promise<void> {
  if (!account.loggedIn || flushing || pendingOps.length === 0) return
  flushing = true
  try {
    while (pendingOps.length > 0) {
      const op = pendingOps[0]
      // 別アカウントの送信待ちは送らない（取り違え防止）
      if (op.userId && op.userId !== account.user?.userId) {
        pendingOps.shift()
        pendingCoinDelta -= Number(op.body.__delta ?? 0)
        savePendingOps()
        continue
      }
      const data = await api(op.path, { method: 'POST', body: JSON.stringify(op.body) })
      pendingOps.shift()
      savePendingOps()
      if (typeof data.coins === 'number') {
        pendingCoinDelta -= Number(op.body.__delta ?? 0)
        setCoins(Number(data.coins) + pendingCoinDelta)
      }
    }
  } catch {
    // 次回の定期同期で再送する
  } finally {
    flushing = false
  }
}

function queueOp(path: string, body: Record<string, unknown>, optimisticDelta = 0): void {
  pendingCoinDelta += optimisticDelta
  pendingOps.push({ path, body: { ...body, __delta: optimisticDelta }, userId: account.user?.userId })
  savePendingOps()
  void flushPendingOps()
}

/** 料金の徴収（ホーン・チャット・ジャンプ・高速料金。額はサーバーが決める） */
export function chargeServer(
  kind: 'horn' | 'chat' | 'jump' | 'highway' | 'highway-other',
  amount: number,
  distanceM = 0,
): void {
  queueOp('/me/coins/charge', { kind, distanceM, idempotencyKey: newKey(`charge-${kind}`) }, -amount)
}

/** 運転コイン（サーバー時刻で1分に1回まで） */
export function drivingCoinServer(): void {
  queueOp('/me/coins/driving', { idempotencyKey: newKey('driving') }, 1)
}

/**
 * ログインボーナス（日本時間で1日1回500コイン）。
 * トークンは30日有効で毎日ログインし直すとは限らないため、ログイン直後と
 * 起動時のログイン復元、その後の定期同期（開いたまま日付が変わったとき）で呼ぶ。
 * 付与するかどうか・日付の判定はサーバー側（台帳の冪等キー）が正で、
 * ここでの日付チェックは無駄な通信を減らすためだけのもの。
 */
let loginBonusDay = ''
let loginBonusNextTry = 0
let loginBonusTimer: ReturnType<typeof setTimeout> | null = null

export async function claimLoginBonus(): Promise<void> {
  if (!account.loggedIn) return
  const jstDay = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
  if (loginBonusDay && loginBonusDay >= jstDay) return
  if (Date.now() < loginBonusNextTry) return
  try {
    const data = await api('/me/login-bonus', { method: 'POST', body: '{}' })
    loginBonusDay = typeof data.day === 'string' ? data.day : jstDay
    if (typeof data.coins === 'number') setCoins(Number(data.coins) + pendingCoinDelta)
    if (data.granted === true) {
      account.loginBonus = {
        coins: Number(data.bonusCoins ?? 500),
        balance: Number(data.coins ?? 0) + pendingCoinDelta,
        day: loginBonusDay,
      }
      if (loginBonusTimer) clearTimeout(loginBonusTimer)
      loginBonusTimer = setTimeout(() => {
        account.loginBonus = null
      }, 10_000)
    }
  } catch (e) {
    // 受け取りに失敗してもログイン自体は止めない。理由は同期状態に出し、5分後に再試行する
    loginBonusNextTry = Date.now() + 5 * 60_000
    account.syncStatus = e instanceof Error ? e.message : 'ログインボーナスの受け取りに失敗しました'
  }
}

/** ログインボーナスのバナーを閉じる */
export function dismissLoginBonus(): void {
  account.loginBonus = null
  if (loginBonusTimer) clearTimeout(loginBonusTimer)
}

/** 車両購入（残高・所有はサーバー判定。失敗したら理由を投げる） */
export async function purchaseCarServer(model: string): Promise<void> {
  const data = await api('/me/cars/purchase', { method: 'POST', body: JSON.stringify({ model }) })
  if (typeof data.coins === 'number') setCoins(Number(data.coins) + pendingCoinDelta)
  if (Array.isArray(data.ownedCars)) settings.ownedCars = data.ownedCars as typeof settings.ownedCars
}

/** オドメーター・燃料・現在位置をサーバーへ保存する */
export function sendProgress(input: {
  odometerKm: number
  fuel: number
  position: { x: number; y: number; z: number; h: number } | null
}): void {
  if (!account.loggedIn) return
  accountProgress.odometerKm = input.odometerKm
  accountProgress.fuel = input.fuel
  if (input.position) accountProgress.position = input.position
  void api('/me/progress', { method: 'POST', body: JSON.stringify(input) }).catch(() => {
    // 次回の定期保存で送り直す（位置・距離は最新値だけが意味を持つ）
  })
}

// 違反・事故は発生のたびにサーバーへ1件ずつ記録する（追加のみ）
setViolationRecorder((kind, road, accident) => {
  queueOp('/me/violations', { kind, place: road, accident })
})

// ---------- 仕事（配達・タクシー）API ----------

export interface JobOfferInput {
  kind: string
  pickupName: string
  dropoffName: string
  pickupX: number
  pickupZ: number
  dropoffX: number
  dropoffZ: number
  routeM: number
  estSec: number
}

export async function createJobOfferServer(input: JobOfferInput): Promise<{ jobId: number; baseCoins: number }> {
  const data = await api('/me/jobs/offer', { method: 'POST', body: JSON.stringify(input) })
  return { jobId: Number(data.jobId), baseCoins: Number(data.baseCoins) }
}

export async function acceptJobServer(
  jobId: number,
  mode: string,
  targetSec: number,
  playerX: number,
  playerZ: number,
): Promise<void> {
  await api(`/me/jobs/${jobId}/accept`, {
    method: 'POST',
    body: JSON.stringify({ mode, targetSec, playerX, playerZ }),
  })
}

export async function pickupJobServer(jobId: number): Promise<void> {
  await api(`/me/jobs/${jobId}/pickup`, { method: 'POST', body: '{}' })
}

export async function completeJobServer(jobId: number, autoUsed: boolean): Promise<Record<string, unknown>> {
  const data = await api(`/me/jobs/${jobId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ autoUsed }),
  })
  if (typeof data.coins === 'number') setCoins(Number(data.coins) + pendingCoinDelta)
  return data
}

export function cancelJobServer(jobId: number): void {
  queueOp(`/me/jobs/${jobId}/cancel`, {})
}

/**
 * 受注中に自動運転を使ったことの申告（サーバー側で単調に記録され、
 * 地域再読み込み・再ログイン後も完了時の70%減額が効く）。
 * 送信待ちキュー（localStorage）を通すので、直後に再読み込みしても
 * 次回起動時に再送される。
 */
export function reportJobAutoServer(jobId: number): void {
  queueOp(`/me/jobs/${jobId}/auto`, {})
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
  void claimLoginBonus()
}

export async function registerAccount(input: {
  userId: string
  password: string
  mailAddress?: string
  /** 招待コード（任意。入れると即時10万コイン） */
  inviteCode?: string
}): Promise<void> {
  const data = await api('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ ...input, playerName: settings.playerName }),
  })
  await afterLogin(String(data.token), data.user as AccountUser)
}

/** 自分の招待コードを使ってくれた人（招待ページの一覧用） */
export interface InviteInvitee {
  userId: string
  playerName: string
  createdAt: number
  redeemedAt: number
  odometerKm: number
  targetKm: number
  bonusCoins: number
  bonusPaid: boolean
  bonusPaidAt: number | null
}

/** 自分の招待まわりの情報（GET /me/invite） */
export interface InviteInfo {
  inviteCode: string
  inviteeBonusCoins: number
  inviterBonusCoins: number
  inviterTargetKm: number
  /** 登録から1ヶ月以内・未使用なら後から招待コードを入れられる */
  canRedeem: boolean
  redeemDeadline: number
  redeemed: {
    inviteCode: string
    inviterUserId: string
    inviterName: string
    redeemedAt: number
    bonusCoins: number
  } | null
  invitees: InviteInvitee[]
  inviteeCount: number
  bonusPaidCount: number
}

/** 自分の招待コード・入力可否・使ってくれた人の一覧を取得する */
export async function fetchInviteInfo(): Promise<InviteInfo> {
  const data = await api('/me/invite')
  const info = data as unknown as InviteInfo
  if (account.user && info.inviteCode) account.user.inviteCode = info.inviteCode
  return info
}

/** 全体チャット履歴の1件（GET /me/chat/history。IP等の管理用情報は含まれない） */
export interface ChatHistoryMessage {
  randId: string
  userId: string
  userName: string
  text: string
  /** 送信時刻（epoch ミリ秒） */
  sentAt: number
}

/** 全体チャット履歴の1ページ分（新しい順） */
export interface ChatHistoryPage {
  messages: ChatHistoryMessage[]
  /** さらに古い履歴があるか */
  hasMore: boolean
}

/**
 * 全体チャットの履歴を取得する（要ログイン。新しい順に最大100件）。
 * 続き（さらに古い分）は、取得済みで最も古い1件の sentAt / randId を
 * beforeAt / beforeId に渡して取る。
 */
export async function fetchChatHistory(beforeAt?: number, beforeId?: string): Promise<ChatHistoryPage> {
  const params = new URLSearchParams({ limit: '100' })
  if (beforeAt !== undefined) params.set('beforeAt', String(beforeAt))
  if (beforeId) params.set('beforeId', beforeId)
  const data = await api(`/me/chat/history?${params.toString()}`)
  const raw = Array.isArray(data.messages) ? data.messages : []
  const messages = raw.flatMap((m) => {
    if (!m || typeof m !== 'object') return []
    const r = m as Record<string, unknown>
    return [
      {
        randId: String(r.randId ?? ''),
        userId: String(r.userId ?? ''),
        userName: String(r.userName ?? ''),
        text: String(r.text ?? ''),
        sentAt: Number(r.sentAt ?? 0),
      },
    ]
  })
  return { messages, hasMore: data.hasMore === true }
}

/** チャット通報の理由（サーバー側 ModerationTrait::REPORT_REASONS と合わせる） */
export const CHAT_REPORT_REASONS = [
  { value: 'spam', label: 'スパム・宣伝' },
  { value: 'harassment', label: '誹謗中傷・嫌がらせ' },
  { value: 'sexual', label: '性的・不適切な内容' },
  { value: 'violence', label: '暴力・脅迫' },
  { value: 'personal_info', label: '個人情報の公開' },
  { value: 'other', label: 'その他' },
] as const

/**
 * チャット発言を通報する（要ログイン）。通報内容はサーバーから運営の
 * 通知先メールへ送られる。通知先が未設定のサーバーではエラーになる
 * （黙って成功にはならない）。
 */
export async function reportChatMessage(randId: string, reason: string, detail = ''): Promise<void> {
  await api('/me/chat/report', {
    method: 'POST',
    body: JSON.stringify({ randId, reason, detail }),
  })
}

/** アカウント削除の第1段階の結果 */
export interface AccountDeletionStep {
  /** 登録メールへ6桁コードを送ったか（審査用・メール未登録は false） */
  otpRequired: boolean
  mailHint: string | null
  expiresInSec: number
  resendAfterSec: number
}

/**
 * アカウント削除の第1段階（ログイン不要。/account-deletion から使う）。
 * パスワードと登録メールアドレスが合えば、登録メールへ6桁コードが送られる。
 */
export async function requestAccountDeletion(
  userId: string,
  password: string,
  mailAddress: string,
): Promise<AccountDeletionStep> {
  const data = await api('/auth/account-deletion/request', {
    method: 'POST',
    body: JSON.stringify({ userId: userId.trim(), password, mailAddress: mailAddress.trim() }),
  })
  return {
    otpRequired: data.otpRequired === true,
    mailHint: typeof data.mailHint === 'string' ? data.mailHint : null,
    expiresInSec: Number(data.expiresInSec ?? 0),
    resendAfterSec: Number(data.resendAfterSec ?? 0),
  }
}

/**
 * アカウント削除の実行（ログイン不要）。成功したらこの端末のログイン情報も消す。
 * アカウントと関連データはサーバー側で実際に削除され、元に戻せない
 * （アクセスログだけは運営方針により保持される）。
 */
export async function deleteAccount(
  userId: string,
  password: string,
  mailAddress: string,
  code: string,
): Promise<void> {
  await api('/auth/account-deletion', {
    method: 'POST',
    body: JSON.stringify({
      userId: userId.trim(),
      password,
      mailAddress: mailAddress.trim(),
      code,
    }),
  })
  token = ''
  lastSettingsHash = ''
  account.loggedIn = false
  account.user = null
  account.syncStatus = ''
  account.loginBonus = null
  clearSettingsDirty()
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // 消せなくても進める（サーバー側のトークンは削除済み）
  }
}

/** 招待コードを後から使う（登録から1ヶ月以内・1回だけ。即時10万コイン） */
export async function redeemInviteCode(inviteCode: string): Promise<InviteInfo> {
  const data = await api('/me/invite/redeem', {
    method: 'POST',
    body: JSON.stringify({ inviteCode }),
  })
  if (typeof data.coins === 'number') setCoins(Number(data.coins) + pendingCoinDelta)
  return data as unknown as InviteInfo
}

/** 招待リンク（開くと新規登録画面に招待コードが入った状態になる） */
export function inviteLink(code: string): string {
  return `https://kei.enoki.xyz/account?mode=register&invite=${encodeURIComponent(code)}`
}

/** 共有用の文面（招待コードとリンク） */
export function inviteShareText(code: string): string {
  return `Kei Drive で一緒に走ろう！招待コード ${code} を新規登録時に入れると10万コインもらえます。${inviteLink(code)}`
}

/** ログイン第1段階の結果（通常はまだ未ログインで、6桁コード入力へ進む） */
export interface LoginStep {
  otpRequired: boolean
  /** メール未登録の既存アカウント（先にメール登録が必要） */
  needsMailAddress: boolean
  /** 送信先の伏せ字表示（例: a***@example.com） */
  mailHint: string | null
  expiresInSec: number
  resendAfterSec: number
  /** 審査用アカウント等でコードなしにログイン完了した場合 true（トークン保存済み） */
  loggedIn: boolean
}

function toLoginStep(data: Record<string, unknown>): LoginStep {
  return {
    otpRequired: data.otpRequired === true,
    needsMailAddress: data.needsMailAddress === true,
    mailHint: typeof data.mailHint === 'string' ? data.mailHint : null,
    expiresInSec: Number(data.expiresInSec ?? 0),
    resendAfterSec: Number(data.resendAfterSec ?? 0),
    loggedIn: false,
  }
}

/**
 * ログイン第1段階。パスワードが合うと登録メールへ6桁コードが送られる
 * （再送もこれを呼ぶ。前回送信から60秒あける必要がある）。
 * 審査用アカウント（サーバー側 status='review'）だけは応答にトークンが
 * 入って即ログイン完了になるため、その場合はここで保存まで済ませる。
 */
export async function loginAccount(userId: string, password: string): Promise<LoginStep> {
  const data = await api('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  })
  const step = toLoginStep(data)
  if (typeof data.token === 'string' && data.token !== '' && data.user) {
    await afterLogin(data.token, data.user as AccountUser)
    step.loggedIn = true
  }
  return step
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
  const step = toLoginStep(data)
  if (typeof data.token === 'string' && data.token !== '' && data.user) {
    await afterLogin(data.token, data.user as AccountUser)
    step.loggedIn = true
  }
  return step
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
    await pushSettings(true)
    await api('/auth/logout', { method: 'POST' })
  } catch {
    // サーバーに届かなくても端末側のトークンは消す
  }
  token = ''
  lastSettingsHash = ''
  loginBonusDay = ''
  loginBonusNextTry = 0
  account.loggedIn = false
  account.user = null
  account.syncStatus = ''
  account.loginBonus = null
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
  odometerKm: number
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
  /** 受注した案件数（配送＋タクシー。古いサーバーでは省略） */
  jobsAccepted?: number
  /** 取消した案件数（古いサーバーでは省略） */
  jobsCancelled?: number
  /** 累計走行距離km（古いサーバーでは省略） */
  odometerKm?: number | null
  violations: number
  accidents: number
  carModel: string | null
}

/** 有効アカウント一覧の従来経路（role=admin のみ。通常は管理画面が ADMIN_USERS 認証の中継を使う） */
export async function fetchAdminAccounts(includeDisabled: boolean): Promise<AdminAccountUser[]> {
  const data = await api(`/admin/users${includeDisabled ? '?includeDisabled=1' : ''}`)
  return (data.users ?? []) as AdminAccountUser[]
}

/** アカウントの無効化・有効化の従来経路（role=admin のみ。通常は管理画面の中継を使う） */
export async function setAccountDisabled(userId: string, disabled: boolean): Promise<void> {
  await api(`/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'POST',
    body: JSON.stringify({ disabled }),
  })
}

let restorePromise: Promise<void> | null = null

/** 起動時に保存済みトークンがあればログイン状態を復元する（何度呼んでも1回だけ） */
export function restoreAccount(): Promise<void> {
  restorePromise ??= doRestoreAccount()
  return restorePromise
}

async function doRestoreAccount(): Promise<void> {
  if (!token) return
  try {
    const data = await api('/me')
    account.user = data.user as AccountUser
    account.loggedIn = true
    await initialSync()
    startAutoSync()
    void claimLoginBonus()
  } catch (e) {
    // トークン失効・サーバー未起動のどちらでも未ログイン扱い（プレイには再ログインが必要）
    account.loggedIn = false
    account.user = null
    account.unavailable = e instanceof Error ? e.message : 'アカウントサーバーに接続できません'
  }
}
