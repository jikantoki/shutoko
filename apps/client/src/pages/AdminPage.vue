<script setup lang="ts">
/**
 * サーバー管理者向け設定画面（/admin）。仮実装。
 * パスワード認証（サーバー側で照合し HttpOnly Cookie のセッションを発行）で入り、
 * MOB 台数・時刻・天気・信号優先・無人時サボりの切り替え、抜き打ちイベントの手動開催・停止と、接続中プレイヤーの確認・切断・コイン増減ができる。
 * 一般プレイヤー向けのナビには出さない（URL を直接開く）。
 * 将来 MySQL でアカウント管理するようになったら、ログインまわりを差し替える。
 */
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  account,
  fetchAdminAccounts,
  setAccountDisabled,
  type AdminAccountUser,
} from '../game/account.ts'
import PlayerName from '../components/PlayerName.vue'

interface AdminSettings {
  expressCount: number
  groundCount: number
  /** 自転車 MOB の台数（古いサーバーでは省略） */
  bicycleCount?: number
  hour: number
  time: string
  dayMinutes: number
  weather: string
  weatherFixed: string | null
  signalPriority: boolean
  idleSaver: boolean
  /** 遠方MOBの簡略化（古いサーバーでは省略） */
  farMobSaver?: boolean
}
interface AdminEvent {
  id: number
  name: string
  x: number
  z: number
  radius: number
  reward: number
  remainSec: number
  achievedCount: number
  jumpedCount: number
}
interface AdminPlayer {
  id: number
  name: string
  /** 表示ID（名前の付近に @xxxxx と薄く小さく出す。観覧・古いサーバーは null） */
  userId?: string | null
  viewer: boolean
  auto: boolean
  speedKmh: number
  /** コイン残高（クライアントの申告。未申告・古いクライアントは null） */
  coins: number | null
}

const authed = ref(false)
const password = ref('')
const error = ref('')
const notice = ref('')
const busy = ref(false)
const settings = ref<AdminSettings | null>(null)
const players = ref<AdminPlayer[]>([])
/** 開催中の抜き打ちイベント（なければ null）と次回までの秒数 */
const eventInfo = ref<AdminEvent | null>(null)
const nextEventInSec = ref<number | null>(null)
/** プレイヤーごとのコイン増減額の入力（id → 金額） */
const coinAmounts = ref<Record<number, number>>({})
/** オンラインアカウント一覧（アカウントAPI側。role=admin のアカウントでログイン中のみ取得できる） */
const accounts = ref<AdminAccountUser[]>([])
const accountsLoaded = ref(false)
const accountsError = ref('')
const includeDisabled = ref(false)

// 編集用（適用ボタンでまとめて送る）
const form = ref({
  expressCount: 4500,
  groundCount: 9500,
  bicycleCount: 7500,
  hour: 17,
  dayMinutes: 20,
  weatherFixed: 'auto',
  signalPriority: true,
  idleSaver: true,
  farMobSaver: true,
})

function applyState(data: { settings: AdminSettings; players: AdminPlayer[]; event?: AdminEvent | null; nextEventInSec?: number | null }) {
  settings.value = data.settings
  players.value = data.players
  eventInfo.value = data.event ?? null
  nextEventInSec.value = data.nextEventInSec ?? null
  form.value = {
    expressCount: data.settings.expressCount,
    groundCount: data.settings.groundCount,
    bicycleCount: data.settings.bicycleCount ?? 7500,
    hour: Math.round(data.settings.hour * 10) / 10,
    dayMinutes: Math.round(data.settings.dayMinutes),
    weatherFixed: data.settings.weatherFixed ?? 'auto',
    signalPriority: data.settings.signalPriority,
    idleSaver: data.settings.idleSaver,
    farMobSaver: data.settings.farMobSaver ?? true,
  }
}

async function api(path: string, body?: unknown): Promise<{ ok: boolean; [k: string]: unknown }> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  })
  const data = (await res.json().catch(() => ({}))) as { ok: boolean; [k: string]: unknown }
  if (res.status === 401 && path !== '/admin/api/login') authed.value = false
  return data
}

async function login() {
  busy.value = true
  error.value = ''
  try {
    const data = await api('/admin/api/login', { password: password.value })
    if (!data.ok) {
      error.value = String(data.error ?? 'ログインできませんでした')
      return
    }
    password.value = ''
    authed.value = true
    applyState(data as never)
  } catch {
    error.value = 'サーバーに接続できませんでした（この画面はゲームサーバーと同じアドレスで開いてください）'
  } finally {
    busy.value = false
  }
}

async function logout() {
  await api('/admin/api/logout', {}).catch(() => null)
  authed.value = false
  settings.value = null
}

async function refresh() {
  const data = await api('/admin/api/state')
  if (data.ok) applyState(data as never)
}

async function save() {
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const data = await api('/admin/api/settings', {
      expressCount: form.value.expressCount,
      groundCount: form.value.groundCount,
      bicycleCount: form.value.bicycleCount,
      hour: form.value.hour,
      dayMinutes: form.value.dayMinutes,
      weatherFixed: form.value.weatherFixed === 'auto' ? null : form.value.weatherFixed,
      signalPriority: form.value.signalPriority,
      idleSaver: form.value.idleSaver,
      farMobSaver: form.value.farMobSaver,
    })
    if (!data.ok) {
      error.value = String(data.error ?? '保存できませんでした')
      return
    }
    applyState(data as never)
    notice.value = '適用しました（再起動なしで反映されます。サーバー再起動で既定に戻ります）'
  } catch {
    error.value = 'サーバーに接続できませんでした'
  } finally {
    busy.value = false
  }
}

async function adjustCoins(p: AdminPlayer, sign: 1 | -1) {
  const amount = Math.abs(Math.round(Number(coinAmounts.value[p.id]) || 0))
  if (!amount) {
    error.value = 'コインの増減額を入力してください'
    return
  }
  const delta = amount * sign
  if (!window.confirm(`${playerLabel(p)}（#${p.id}）のコインを${delta > 0 ? '+' : ''}${delta.toLocaleString()}しますか？`)) return
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const data = await api('/admin/api/coins', { id: p.id, delta })
    if (!data.ok) {
      error.value = String(data.error ?? 'コインを変更できませんでした')
      return
    }
    applyState(data as never)
    notice.value = `${playerLabel(p)} のコインを${delta > 0 ? '+' : ''}${delta.toLocaleString()}しました`
  } catch {
    error.value = 'サーバーに接続できませんでした'
  } finally {
    busy.value = false
  }
}

async function eventAction(action: 'start' | 'stop') {
  if (action === 'start' && !window.confirm('抜き打ちイベントを今すぐ開催しますか？（ランダムな下道・半径100m・10分間・報酬1000〜5000コイン）')) return
  if (action === 'stop' && !window.confirm('開催中の抜き打ちイベントを終了しますか？（達成済みの付与はそのままです）')) return
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    const data = await api('/admin/api/event', { action })
    if (!data.ok) {
      error.value = String(data.error ?? 'イベントを操作できませんでした')
      return
    }
    applyState(data as never)
    notice.value = action === 'start' ? '抜き打ちイベントを開催しました' : '抜き打ちイベントを終了しました'
  } catch {
    error.value = 'サーバーに接続できませんでした'
  } finally {
    busy.value = false
  }
}

async function kick(p: AdminPlayer) {
  if (!window.confirm(`${playerLabel(p)}（#${p.id}）を切断しますか？`)) return
  await api('/admin/api/kick', { id: p.id })
  await refresh()
}

/** 平文（確認ダイアログ等）での表示名。名前の後に表示IDを添える */
const playerLabel = (p: AdminPlayer) => (p.userId ? `${p.name} @${p.userId}` : p.name)

const weatherLabel = (w: string) => (w === 'clear' ? '晴れ' : w === 'cloudy' ? '曇り' : w === 'rain' ? '雨' : w)

const fmtDate = (sec: number | null) =>
  sec === null ? '—' : new Date(sec * 1000).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * 有効アカウント一覧はアカウントAPI（PHP + MySQL）側にあるため、
 * ゲームサーバーの仮パスワードではなく、role=admin のオンラインアカウントで
 * ログインしている場合だけ取得できる。
 */
async function loadAccounts() {
  accountsError.value = ''
  try {
    accounts.value = await fetchAdminAccounts(includeDisabled.value)
    accountsLoaded.value = true
  } catch (e) {
    accountsError.value = e instanceof Error ? e.message : 'アカウント一覧を取得できませんでした'
  }
}

async function toggleDisabled(u: AdminAccountUser) {
  const action = u.disabled ? '有効化' : '無効化'
  if (
    !window.confirm(
      `${u.playerName || u.userId}（${u.userId}）を${action}しますか？` +
        (u.disabled ? '' : ' 無効化するとログインできなくなり、公開プロフィールも見えなくなります。'),
    )
  )
    return
  busy.value = true
  notice.value = ''
  accountsError.value = ''
  try {
    await setAccountDisabled(u.userId, !u.disabled)
    notice.value = `${u.userId} を${action}しました`
    await loadAccounts()
  } catch (e) {
    accountsError.value = e instanceof Error ? e.message : `${action}できませんでした`
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  // セッションが残っていればそのまま入る
  const data = await api('/admin/api/state').catch(() => null)
  if (data?.ok) {
    authed.value = true
    applyState(data as never)
  }
  // 管理者アカウントでログイン済みなら、アカウント一覧も先に読んでおく
  if (account.loggedIn && account.user?.isAdmin) void loadAccounts()
})
</script>

<template>
  <div class="admin">
    <main>
      <h1>サーバー管理</h1>

      <form v-if="!authed" class="card login" @submit.prevent="login">
        <p>管理者パスワードを入力してください。</p>
        <input v-model="password" type="password" autocomplete="current-password" placeholder="パスワード" />
        <button type="submit" :disabled="busy || !password">入る</button>
        <p v-if="error" class="error">{{ error }}</p>
      </form>

      <template v-else>
        <div class="bar">
          <span v-if="settings">
            現在: {{ settings.time }} / {{ weatherLabel(settings.weather) }}{{ settings.weatherFixed ? '（固定）' : '' }} /
            MOB 首都高 {{ settings.expressCount }} 台・一般道 {{ settings.groundCount }} 台・自転車 {{ settings.bicycleCount ?? 0 }} 台
          </span>
          <span class="spacer" />
          <RouterLink to="/analysis">アクセス統計</RouterLink>
          <button type="button" @click="refresh">再読み込み</button>
          <button type="button" @click="logout">ログアウト</button>
        </div>

        <section class="card">
          <h2>設定</h2>
          <label>
            首都高の MOB 台数
            <input v-model.number="form.expressCount" type="number" min="0" max="20000" step="100" />
          </label>
          <label>
            一般道の MOB 台数
            <input v-model.number="form.groundCount" type="number" min="0" max="30000" step="100" />
          </label>
          <label>
            自転車 MOB の台数
            <input v-model.number="form.bicycleCount" type="number" min="0" max="10000" step="100" />
          </label>
          <label>
            ゲーム内の時刻（0〜24）
            <input v-model.number="form.hour" type="number" min="0" max="24" step="0.5" />
          </label>
          <label>
            1日の長さ（分。0 で時刻を止める）
            <input v-model.number="form.dayMinutes" type="number" min="0" max="1440" step="1" />
          </label>
          <label>
            天気
            <select v-model="form.weatherFixed">
              <option value="auto">気まぐれ（自動）</option>
              <option value="clear">晴れに固定</option>
              <option value="cloudy">曇りに固定</option>
              <option value="rain">雨に固定</option>
            </select>
          </label>
          <label class="check">
            <input v-model="form.signalPriority" type="checkbox" />
            自動運転の信号優先制御
          </label>
          <label class="check">
            <input v-model="form.idleSaver" type="checkbox" />
            無人時のサボり（誰もいない間は交通シミュレーションを止める）
          </label>
          <label class="check">
            <input v-model="form.farMobSaver" type="checkbox" />
            遠方MOBの簡略化（どのプレイヤーからも4500mより遠いMOBは1秒ごとにまとめて進める）
          </label>
          <button type="button" :disabled="busy" @click="save">適用する</button>
          <p v-if="notice" class="notice">{{ notice }}</p>
          <p v-if="error" class="error">{{ error }}</p>
          <p class="hint">変更は再起動なしでその場で反映されます。永続化はしないので、サーバーを再起動すると環境変数の既定に戻ります。</p>
        </section>

        <section class="card">
          <h2>抜き打ちイベント</h2>
          <p v-if="eventInfo" class="hint">
            開催中: {{ eventInfo.name }} 付近（半径{{ eventInfo.radius }}m）・報酬{{ eventInfo.reward.toLocaleString() }}コイン・
            残り約{{ Math.floor(eventInfo.remainSec / 60) }}分{{ eventInfo.remainSec % 60 }}秒・達成{{ eventInfo.achievedCount }}人・ジャンプ対象外{{ eventInfo.jumpedCount }}人
          </p>
          <p v-else class="hint">
            開催中ではありません。30分に1回、自動で開催されます<template v-if="nextEventInSec !== null">（次回まで約{{ Math.ceil(nextEventInSec / 60) }}分）</template>。
            場所は到達できる下道からランダム、10分以内に半径100mへ入れば1000〜5000コイン（500刻み）、期間中のジャンプは対象外です。
          </p>
          <button v-if="!eventInfo" type="button" :disabled="busy" @click="eventAction('start')">今すぐ開催する</button>
          <button v-else type="button" :disabled="busy" @click="eventAction('stop')">今すぐ終了する</button>
          <button type="button" :disabled="busy" @click="refresh">状態を更新</button>
        </section>

        <section class="card">
          <h2>接続中（{{ players.length }}）</h2>
          <p v-if="players.length === 0" class="hint">誰も接続していません。</p>
          <table v-else>
            <thead>
              <tr><th>#</th><th>名前</th><th>状態</th><th>速度</th><th>コイン</th><th>増減</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="p in players" :key="p.id">
                <td>{{ p.id }}</td>
                <td><PlayerName :name="p.name" :user-id="p.userId" /></td>
                <td>{{ p.viewer ? '観覧' : p.auto ? '自動運転' : '手動' }}</td>
                <td>{{ p.viewer ? '—' : `${p.speedKmh} km/h` }}</td>
                <td>{{ p.viewer ? '—' : p.coins === null ? '不明' : p.coins.toLocaleString() }}</td>
                <td>
                  <span v-if="!p.viewer" class="coin-adjust">
                    <input v-model.number="coinAmounts[p.id]" type="number" min="1" step="100" placeholder="金額" :aria-label="`${p.name} のコイン増減額`" />
                    <button type="button" :disabled="busy" @click="adjustCoins(p, 1)">増やす</button>
                    <button type="button" :disabled="busy" @click="adjustCoins(p, -1)">減らす</button>
                  </span>
                </td>
                <td><button type="button" class="danger" @click="kick(p)">切断</button></td>
              </tr>
            </tbody>
          </table>
          <p class="hint">コイン残高はアカウントDBの値です。増減はDBへ直接反映され、接続中のプレイヤー本人へ表示用に通知されます（ACCOUNT_INTERNAL_KEY 未設定では反映できません）。</p>
        </section>

        <section class="card">
          <h2>オンラインアカウント（有効アカウント一覧）</h2>
          <p v-if="!account.loggedIn" class="hint">
            アカウント一覧はアカウントAPI（MySQL）側にあるため、この画面の仮パスワードだけでは見られません。
            <RouterLink to="/account">オンラインアカウント</RouterLink>で管理者アカウント（role=admin）にログインしてから開いてください。
          </p>
          <p v-else-if="!account.user?.isAdmin" class="hint">
            ログイン中のアカウント（{{ account.user?.userId }}）は管理者ではないため、一覧は見られません。
          </p>
          <template v-else>
            <div class="bar">
              <label class="check">
                <input v-model="includeDisabled" type="checkbox" @change="loadAccounts" />
                無効化されたアカウントも表示する
              </label>
              <span class="spacer" />
              <button type="button" :disabled="busy" @click="loadAccounts">再読み込み</button>
            </div>
            <p v-if="accountsError" class="error">{{ accountsError }}</p>
            <p v-else-if="!accountsLoaded" class="hint">読み込み中…</p>
            <p v-else-if="accounts.length === 0" class="hint">有効なアカウントはありません。</p>
            <div v-else class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>表示ID</th><th>プレイヤー名</th><th>role</th><th>登録日</th><th>最終ログイン</th>
                    <th>コイン</th><th>配達完了</th><th>違反/事故</th><th>状態</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="u in accounts" :key="u.userId" :class="{ disabled: u.disabled }">
                    <td><RouterLink :to="`/user/${u.userId}`">{{ u.userId }}</RouterLink></td>
                    <td>{{ u.playerName || '—' }}</td>
                    <td>{{ u.role }}</td>
                    <td>{{ fmtDate(u.createdAt) }}</td>
                    <td>{{ fmtDate(u.lastLoginAt) }}</td>
                    <td>{{ u.coins === null ? '—' : u.coins.toLocaleString() }}</td>
                    <td>{{ u.jobsCompleted.toLocaleString() }}</td>
                    <td>{{ u.violations }} / {{ u.accidents }}</td>
                    <td>{{ u.disabled ? '無効' : '有効' }}</td>
                    <td>
                      <button
                        v-if="u.role !== 'admin'"
                        type="button"
                        :class="{ danger: !u.disabled }"
                        :disabled="busy"
                        @click="toggleDisabled(u)"
                      >
                        {{ u.disabled ? '有効化' : '無効化' }}
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="hint">
              既定では有効アカウントのみ表示します。無効化するとログインできなくなり、既存のログインも失効し、
              公開プロフィール（/user/表示ID）も見えなくなります。管理者アカウントは無効化できません。
            </p>
          </template>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.admin {
  min-height: 100vh;
}
main {
  max-width: 920px;
  margin: 0 auto;
  padding: max(24px, env(safe-area-inset-top)) clamp(16px, 4vw, 32px) 64px;
}
h1 {
  font-size: clamp(24px, 4vw, 34px);
  margin: 0 0 16px;
}
h2 {
  font-size: 18px;
  margin: 0 0 12px;
}
.card {
  background: var(--panel, rgba(127, 127, 127, 0.12));
  border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
  border-radius: 12px;
  padding: 18px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.login input {
  max-width: 320px;
}
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  font-size: 14px;
}
label.check {
  justify-content: flex-start;
}
input[type='number'],
input[type='password'],
select {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
  background: transparent;
  color: inherit;
  font-size: 15px;
  width: 180px;
}
button {
  align-self: flex-start;
  padding: 9px 18px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
  background: transparent;
  color: inherit;
  font-size: 14px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button.danger {
  padding: 4px 12px;
}
.coin-adjust {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.coin-adjust input {
  width: 110px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
  background: transparent;
  color: inherit;
  font-size: 14px;
}
.coin-adjust button {
  padding: 5px 10px;
  white-space: nowrap;
}
.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  font-size: 14px;
}
.spacer {
  flex: 1;
}
.error {
  color: #e5484d;
  margin: 0;
  font-size: 14px;
}
.notice {
  color: #30a46c;
  margin: 0;
  font-size: 14px;
}
.hint {
  opacity: 0.7;
  font-size: 13px;
  margin: 0;
}
.table-wrap {
  overflow-x: auto;
}
tr.disabled {
  opacity: 0.55;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 14px;
  white-space: nowrap;
}
th,
td {
  text-align: left;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.25));
}
</style>
