<script setup lang="ts">
/**
 * サーバー管理者向け設定画面（/admin）。仮実装。
 * パスワード認証（サーバー側で照合し HttpOnly Cookie のセッションを発行）で入り、
 * MOB 台数・時刻・天気・信号優先・無人時サボりの切り替えと、接続中プレイヤーの確認・切断ができる。
 * 一般プレイヤー向けのナビには出さない（URL を直接開く）。
 * 将来 MySQL でアカウント管理するようになったら、ログインまわりを差し替える。
 */
import { onMounted, ref } from 'vue'

interface AdminSettings {
  expressCount: number
  groundCount: number
  hour: number
  time: string
  dayMinutes: number
  weather: string
  weatherFixed: string | null
  signalPriority: boolean
  idleSaver: boolean
}
interface AdminPlayer {
  id: number
  name: string
  viewer: boolean
  auto: boolean
  speedKmh: number
}

const authed = ref(false)
const password = ref('')
const error = ref('')
const notice = ref('')
const busy = ref(false)
const settings = ref<AdminSettings | null>(null)
const players = ref<AdminPlayer[]>([])

// 編集用（適用ボタンでまとめて送る）
const form = ref({
  expressCount: 4500,
  groundCount: 9500,
  hour: 17,
  dayMinutes: 20,
  weatherFixed: 'auto',
  signalPriority: true,
  idleSaver: true,
})

function applyState(data: { settings: AdminSettings; players: AdminPlayer[] }) {
  settings.value = data.settings
  players.value = data.players
  form.value = {
    expressCount: data.settings.expressCount,
    groundCount: data.settings.groundCount,
    hour: Math.round(data.settings.hour * 10) / 10,
    dayMinutes: Math.round(data.settings.dayMinutes),
    weatherFixed: data.settings.weatherFixed ?? 'auto',
    signalPriority: data.settings.signalPriority,
    idleSaver: data.settings.idleSaver,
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
      hour: form.value.hour,
      dayMinutes: form.value.dayMinutes,
      weatherFixed: form.value.weatherFixed === 'auto' ? null : form.value.weatherFixed,
      signalPriority: form.value.signalPriority,
      idleSaver: form.value.idleSaver,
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

async function kick(p: AdminPlayer) {
  if (!window.confirm(`${p.name}（#${p.id}）を切断しますか？`)) return
  await api('/admin/api/kick', { id: p.id })
  await refresh()
}

const weatherLabel = (w: string) => (w === 'clear' ? '晴れ' : w === 'cloudy' ? '曇り' : w === 'rain' ? '雨' : w)

onMounted(async () => {
  // セッションが残っていればそのまま入る
  const data = await api('/admin/api/state').catch(() => null)
  if (data?.ok) {
    authed.value = true
    applyState(data as never)
  }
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
            MOB 首都高 {{ settings.expressCount }} 台・一般道 {{ settings.groundCount }} 台
          </span>
          <span class="spacer" />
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
          <button type="button" :disabled="busy" @click="save">適用する</button>
          <p v-if="notice" class="notice">{{ notice }}</p>
          <p v-if="error" class="error">{{ error }}</p>
          <p class="hint">変更は再起動なしでその場で反映されます。永続化はしないので、サーバーを再起動すると環境変数の既定に戻ります。</p>
        </section>

        <section class="card">
          <h2>接続中（{{ players.length }}）</h2>
          <p v-if="players.length === 0" class="hint">誰も接続していません。</p>
          <table v-else>
            <thead>
              <tr><th>#</th><th>名前</th><th>状態</th><th>速度</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="p in players" :key="p.id">
                <td>{{ p.id }}</td>
                <td>{{ p.name }}</td>
                <td>{{ p.viewer ? '観覧' : p.auto ? '自動運転' : '手動' }}</td>
                <td>{{ p.viewer ? '—' : `${p.speedKmh} km/h` }}</td>
                <td><button type="button" class="danger" @click="kick(p)">切断</button></td>
              </tr>
            </tbody>
          </table>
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
  max-width: 720px;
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
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 14px;
}
th,
td {
  text-align: left;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.25));
}
</style>
