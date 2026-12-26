<script setup lang="ts">
/**
 * サーバー管理者向け設定画面（/admin）。
 * 環境変数 ADMIN_USERS に載っているオンラインアカウントだけが入れる（adminSession.ts）。
 * MOB 台数・時刻・天気・信号優先・無人時サボりの切り替え、MOB の全削除＋再出現、
 * 抜き打ちイベントの手動開催・停止と、接続中プレイヤーの確認・切断・コイン増減ができる。
 * 一般プレイヤー向けのナビには出さず、ADMIN_USERS のアカウントでログイン中だけ
 * トップページに導線を出す。画面上部からトップページへ戻れる。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  account,
  fetchAdminAccounts,
  setAccountDisabled,
  type AdminAccountUser,
} from '../game/account.ts'
import { useAdminSession } from '../game/adminSession.ts'
import { MOB_COUNT_MAX, MOB_COUNT_DEFAULT, MOB_CAR_COUNT_MAX, MOB_TOTAL_COUNT_MAX, MOB_ENTITY_CAP } from '@shutoko/shared'
import AdminLogin from '../components/AdminLogin.vue'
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

const { authed, checking, busy, error, api, enter, leave } = useAdminSession()
const notice = ref('')
const settings = ref<AdminSettings | null>(null)
const players = ref<AdminPlayer[]>([])
/** 開催中の抜き打ちイベント（なければ null）と次回までの秒数 */
const eventInfo = ref<AdminEvent | null>(null)
const nextEventInSec = ref<number | null>(null)
/** プレイヤーごとのコイン増減額の入力（id → 金額） */
const coinAmounts = ref<Record<number, number>>({})
/** オンラインアカウント一覧（ADMIN_USERS の管理セッション経由で取得。role=admin は従来経路も予備） */
const accounts = ref<AdminAccountUser[]>([])
const accountsLoaded = ref(false)
const accountsError = ref('')
const includeDisabled = ref(false)
/** MOB全削除の確認表示と結果（設定の notice / error とは分ける） */
const mobResetConfirm = ref(false)
const mobResetNotice = ref('')
const mobResetError = ref('')

// 編集用（適用ボタンでまとめて送る）
interface AdminForm {
  expressCount: number
  groundCount: number
  bicycleCount: number
  hour: number
  dayMinutes: number
  weatherFixed: string
  signalPriority: boolean
  idleSaver: boolean
  farMobSaver: boolean
}
const form = ref<AdminForm>({
  expressCount: MOB_COUNT_DEFAULT.express,
  groundCount: MOB_COUNT_DEFAULT.ground,
  bicycleCount: MOB_COUNT_DEFAULT.bicycle,
  hour: 17,
  dayMinutes: 20,
  weatherFixed: 'auto',
  signalPriority: true,
  idleSaver: true,
  farMobSaver: true,
})
/** 最後にサーバーから受け取った設定の写し。自動更新で「編集中の項目」を見分けるために使う */
const serverForm = ref<AdminForm | null>(null)
/** 最後にデータを取り直した時刻（自動更新が動いているか画面で分かるように） */
const updatedAt = ref<Date | null>(null)
/** 自動更新の失敗表示（保存等の error とは分けて、入力や通知を上書きしない） */
const refreshError = ref('')
let refreshing = false
let autoTimer: ReturnType<typeof setInterval> | null = null
let autoTicks = 0

function applyState(
  data: { settings: AdminSettings; players: AdminPlayer[]; event?: AdminEvent | null; nextEventInSec?: number | null },
  preserveEdited = false,
) {
  settings.value = data.settings
  players.value = data.players
  eventInfo.value = data.event ?? null
  nextEventInSec.value = data.nextEventInSec ?? null
  const nextForm: AdminForm = {
    expressCount: data.settings.expressCount,
    groundCount: data.settings.groundCount,
    bicycleCount: data.settings.bicycleCount ?? MOB_COUNT_DEFAULT.bicycle,
    hour: Math.round(data.settings.hour * 10) / 10,
    dayMinutes: Math.round(data.settings.dayMinutes),
    weatherFixed: data.settings.weatherFixed ?? 'auto',
    signalPriority: data.settings.signalPriority,
    idleSaver: data.settings.idleSaver,
    farMobSaver: data.settings.farMobSaver ?? true,
  }
  if (preserveEdited && serverForm.value) {
    // 自動更新では、サーバーの値から変えた項目（編集中）だけ残し、触っていない項目は最新に追随させる。
    // 時刻のように勝手に進む値まで古いまま適用して巻き戻さないため、項目ごとに判定する。
    const merged = { ...nextForm }
    for (const key of Object.keys(nextForm) as (keyof AdminForm)[]) {
      if (form.value[key] !== serverForm.value[key]) {
        ;(merged as Record<keyof AdminForm, AdminForm[keyof AdminForm]>)[key] = form.value[key]
      }
    }
    form.value = merged
  } else {
    form.value = nextForm
  }
  serverForm.value = nextForm
  updatedAt.value = new Date()
  refreshError.value = ''
}

async function login() {
  const data = await enter()
  if (data) applyState(data as never)
  // 管理画面に入れている時点で ADMIN_USERS のアカウントなので、アカウント一覧も読んでおく
  // （role=admin でなくても見られる。2026-12-16）
  if (data) void loadAccounts()
}

async function logout() {
  await leave()
  settings.value = null
  serverForm.value = null
  updatedAt.value = null
  refreshError.value = ''
}

/**
 * サーバーの状態を取り直す。
 * preserveEdited=true（自動更新・操作後の取り直し）では編集中の項目を残す。
 * 手動の「再読み込み」は従来どおり全項目をサーバーの値に戻す。
 */
async function refresh(preserveEdited = false) {
  if (refreshing) return
  refreshing = true
  try {
    const data = await api('/admin/api/state')
    if (data.ok) {
      applyState(data as never, preserveEdited)
    } else if (preserveEdited) {
      refreshError.value = '自動更新できませんでした'
    } else {
      error.value = String(data.error ?? '再読み込みできませんでした')
    }
  } catch {
    if (preserveEdited) refreshError.value = '自動更新できませんでした（接続失敗）'
    else error.value = 'サーバーに接続できませんでした'
  } finally {
    refreshing = false
  }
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
    applyState(data as never, true)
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
    applyState(data as never, true)
    notice.value = action === 'start' ? '抜き打ちイベントを開催しました' : '抜き打ちイベントを終了しました'
  } catch {
    error.value = 'サーバーに接続できませんでした'
  } finally {
    busy.value = false
  }
}

/**
 * MOB の全削除＋新規出現。誤操作防止に、ボタンを押した後に注意を箇条書きで出し、
 * もう一度押して初めて実行する。実行中・完了・失敗はこの欄の中に表示する
 */
async function mobReset() {
  busy.value = true
  mobResetNotice.value = ''
  mobResetError.value = ''
  try {
    const data = await api('/admin/api/mob-reset', { confirm: true })
    if (!data.ok) {
      mobResetError.value = String(data.error ?? 'MOBを全削除できませんでした')
      return
    }
    applyState(data as never, true)
    const r = data.mobReset as { removed?: number; spawned?: number } | undefined
    mobResetNotice.value =
      typeof r?.removed === 'number' && typeof r?.spawned === 'number'
        ? `MOBを全削除して再出現させました（削除 ${r.removed.toLocaleString()} 台・再出現 ${r.spawned.toLocaleString()} 台）`
        : 'MOBを全削除して再出現させました'
    mobResetConfirm.value = false
  } catch {
    mobResetError.value = 'サーバーに接続できませんでした（MOBは削除されていません）'
  } finally {
    busy.value = false
  }
}

async function kick(p: AdminPlayer) {
  if (!window.confirm(`${playerLabel(p)}（#${p.id}）を切断しますか？`)) return
  await api('/admin/api/kick', { id: p.id })
  await refresh(true)
}

/** 平文（確認ダイアログ等）での表示名。名前の後に表示IDを添える */
const playerLabel = (p: AdminPlayer) => (p.userId ? `${p.name} @${p.userId}` : p.name)

const weatherLabel = (w: string) => (w === 'clear' ? '晴れ' : w === 'cloudy' ? '曇り' : w === 'rain' ? '雨' : w)

const fmtDate = (sec: number | null) =>
  sec === null ? '—' : new Date(sec * 1000).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * 有効アカウント一覧はアカウントAPI（PHP + MySQL）側にある。
 * 取得はゲームサーバーの /admin/api/accounts 経由で、管理セッション
 * （ADMIN_USERS のアカウントにだけ発行）を通れば role=admin でなくても見られる。
 * ACCOUNT_INTERNAL_KEY 未設定等で中継が使えない場合だけ、role=admin の
 * アカウントに限り従来のアカウントAPI直接取得へ落とす（既存経路を壊さない）。
 */
async function loadAccounts(silent = false) {
  // 自動更新（silent）では、失敗表示を一瞬消してちらつかせない
  if (!silent) accountsError.value = ''
  try {
    const data = await api(`/admin/api/accounts${includeDisabled.value ? '?includeDisabled=1' : ''}`)
    if (data.ok) {
      accounts.value = (Array.isArray(data.users) ? data.users : []) as AdminAccountUser[]
    } else if (account.user?.isAdmin) {
      accounts.value = await fetchAdminAccounts(includeDisabled.value)
    } else {
      throw new Error(String(data.error ?? 'アカウント一覧を取得できませんでした'))
    }
    accountsLoaded.value = true
    accountsError.value = ''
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
    const data = await api('/admin/api/accounts/status', { userId: u.userId, disabled: !u.disabled })
    if (!data.ok) {
      // 中継が使えない環境（ACCOUNT_INTERNAL_KEY 未設定等）では、role=admin のみ従来経路へ落とす。
      // 対象が管理者・自分自身等の理由で断られた場合は、従来経路でも同じく断られるため理由をそのまま出す
      const reason = String(data.error ?? `${action}できませんでした`)
      if (!account.user?.isAdmin || !reason.includes('ACCOUNT_INTERNAL_KEY')) throw new Error(reason)
      await setAccountDisabled(u.userId, !u.disabled)
    }
    notice.value = `${u.userId} を${action}しました`
    await loadAccounts()
  } catch (e) {
    accountsError.value = e instanceof Error ? e.message : `${action}できませんでした`
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await login()
  // /analysis と同じ5秒ごとに自動更新する（接続中一覧・イベント残り時間・現在時刻などを追うため）。
  // 編集中の項目とコイン増減額の入力は残し、操作中（busy）とタブが裏の間は取りに行かない。
  // アカウント一覧はアカウントAPI（PHP + MySQL）側で重いため、30秒ごと（6回に1回）だけ取り直す。
  autoTimer = setInterval(() => {
    if (!authed.value || busy.value || document.hidden) return
    autoTicks += 1
    void refresh(true)
    if (autoTicks % 6 === 0 && (accountsLoaded.value || accountsError.value)) {
      void loadAccounts(true)
    }
  }, 5000)
})
onBeforeUnmount(() => {
  if (autoTimer) clearInterval(autoTimer)
})
</script>

<template>
  <div class="admin">
    <main>
      <div class="page-head">
        <h1>サーバー管理</h1>
        <RouterLink to="/" class="back-link">トップへ戻る</RouterLink>
      </div>

      <AdminLogin v-if="!authed" :checking="checking" :busy="busy" :error="error" @enter="login" />

      <template v-else>
        <div class="bar">
          <span v-if="settings">
            現在: {{ settings.time }} / {{ weatherLabel(settings.weather) }}{{ settings.weatherFixed ? '（固定）' : '' }} /
            MOB 首都高 {{ settings.expressCount }} 台・一般道 {{ settings.groundCount }} 台・自転車 {{ settings.bicycleCount ?? 0 }} 台
          </span>
          <span class="spacer" />
          <span v-if="updatedAt" class="updated">
            最終更新 {{ updatedAt.toLocaleTimeString('ja-JP') }}（5秒ごとに自動更新）
          </span>
          <span v-if="refreshError" class="refresh-error">{{ refreshError }}</span>
          <RouterLink class="bar-link" to="/analysis">アクセス統計</RouterLink>
          <button type="button" @click="refresh()">再読み込み</button>
          <button type="button" @click="logout">ログアウト</button>
        </div>

        <section class="card">
          <h2>設定</h2>
          <label>
            <span class="field-label">首都高の MOB 台数</span>
            <input v-model.number="form.expressCount" type="number" min="0" :max="MOB_COUNT_MAX.express" step="100" />
          </label>
          <label>
            <span class="field-label">一般道の MOB 台数</span>
            <input v-model.number="form.groundCount" type="number" min="0" :max="MOB_COUNT_MAX.ground" step="100" />
          </label>
          <label>
            <span class="field-label">自転車 MOB の台数</span>
            <input v-model.number="form.bicycleCount" type="number" min="0" :max="MOB_COUNT_MAX.bicycle" step="100" />
          </label>
          <p class="hint">
            MOB 台数は見た目台数（実体＋遠方の密度）で、上限は首都高 {{ MOB_COUNT_MAX.express.toLocaleString() }} 台・一般道
            {{ MOB_COUNT_MAX.ground.toLocaleString() }} 台（車合計 {{ MOB_CAR_COUNT_MAX.toLocaleString() }} 台）・自転車
            {{ MOB_COUNT_MAX.bicycle.toLocaleString() }} 台（全体 {{ MOB_TOTAL_COUNT_MAX.toLocaleString() }} 台）です。
            1台ずつ動かす実体は首都高 {{ MOB_ENTITY_CAP.express.toLocaleString() }} 台・一般道
            {{ MOB_ENTITY_CAP.ground.toLocaleString() }} 台・自転車 {{ MOB_ENTITY_CAP.bicycle.toLocaleString() }} 台までで、
            プレイヤー近傍だけを実体にし、遠方は密度で持ちます。
            上限まで上げると全線が重い渋滞になるため、現実の密度感は一般道22万〜44万台＋首都高1.4万〜3.5万台が目安です。
            既定は首都高 {{ MOB_COUNT_DEFAULT.express.toLocaleString() }} 台・一般道
            {{ MOB_COUNT_DEFAULT.ground.toLocaleString() }} 台・自転車 {{ MOB_COUNT_DEFAULT.bicycle.toLocaleString() }} 台で、
            ここで変えた値は永続化されず、サーバー再起動で既定（環境変数があればその値）に戻ります。
          </p>
          <label>
            <span class="field-label">ゲーム内の時刻（0〜24）</span>
            <input v-model.number="form.hour" type="number" min="0" max="24" step="0.5" />
          </label>
          <label>
            <span class="field-label">1日の長さ（分。0 で時刻を止める）</span>
            <input v-model.number="form.dayMinutes" type="number" min="0" max="1440" step="1" />
          </label>
          <label>
            <span class="field-label">天気</span>
            <select v-model="form.weatherFixed">
              <option value="auto">気まぐれ（自動）</option>
              <option value="clear">晴れに固定</option>
              <option value="cloudy">曇りに固定</option>
              <option value="rain">雨に固定</option>
            </select>
          </label>
          <label class="check">
            <input v-model="form.signalPriority" type="checkbox" />
            <span class="check-text">自動運転の信号優先制御</span>
          </label>
          <label class="check">
            <input v-model="form.idleSaver" type="checkbox" />
            <span class="check-text">無人時のサボり（誰もいない間は交通シミュレーションを止める）</span>
          </label>
          <label class="check">
            <input v-model="form.farMobSaver" type="checkbox" />
            <span class="check-text">遠方MOBの簡略化（遠いMOBは密度で持ち、近づいたら実体に戻す。切ると遠方も実体のまま1秒ごとにまとめて進める）</span>
          </label>
          <button type="button" :disabled="busy" @click="save">適用する</button>
          <p v-if="notice" class="notice">{{ notice }}</p>
          <p v-if="error" class="error">{{ error }}</p>
          <p class="hint">変更は再起動なしでその場で反映されます。永続化はしないので、サーバーを再起動すると環境変数の既定に戻ります。</p>
        </section>

        <section class="card danger-card">
          <h2>MOBの全削除</h2>
          <p class="hint">何かあったときに、全MOBを消して新規に出現させ直します。</p>
          <button v-if="!mobResetConfirm" type="button" class="danger-outline" :disabled="busy" @click="mobResetConfirm = true">
            MOBを全削除して再出現させる
          </button>
          <div v-else class="confirm-box">
            <p class="confirm-title">本当に全削除しますか？</p>
            <ul class="confirm-list">
              <li>首都高・一般道・自転車の全MOB（実体＋遠方の密度）が即座に消えます</li>
              <li>プレイヤーの目の前でも消え、新しいMOBが全体にばらまかれて出現します</li>
              <li>台数設定は変わりません。渋滞表示も作り直されます</li>
              <li>元に戻せません</li>
            </ul>
            <div class="confirm-actions">
              <button type="button" :disabled="busy" @click="mobResetConfirm = false">キャンセル</button>
              <button type="button" class="danger-outline" :disabled="busy" @click="mobReset">
                {{ busy ? '実行中…' : '全削除して再出現させる' }}
              </button>
            </div>
          </div>
          <p v-if="mobResetNotice" class="notice">{{ mobResetNotice }}</p>
          <p v-if="mobResetError" class="error">{{ mobResetError }}</p>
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
          <button type="button" :disabled="busy" @click="refresh()">状態を更新</button>
        </section>

        <section class="card">
          <h2>接続中（{{ players.length }}）</h2>
          <p v-if="players.length === 0" class="hint">誰も接続していません。</p>
          <div v-else class="table-wrap">
            <table>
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
          </div>
          <p class="hint">コイン残高はアカウントDBの値です。増減はDBへ直接反映され、接続中のプレイヤー本人へ表示用に通知されます（ACCOUNT_INTERNAL_KEY 未設定では反映できません）。</p>
        </section>

        <section class="card">
          <h2>オンラインアカウント（有効アカウント一覧）</h2>
          <template>
            <div class="bar">
              <label class="check">
                <input v-model="includeDisabled" type="checkbox" @change="loadAccounts()" />
                <span class="check-text">無効化されたアカウントも表示する</span>
              </label>
              <span class="spacer" />
              <button type="button" :disabled="busy" @click="loadAccounts()">再読み込み</button>
            </div>
            <p v-if="accountsError" class="error">{{ accountsError }}</p>
            <p v-else-if="!accountsLoaded" class="hint">読み込み中…</p>
            <p v-else-if="accounts.length === 0" class="hint">有効なアカウントはありません。</p>
            <div v-else class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>表示ID</th><th>プレイヤー名</th><th>role</th><th>登録日</th><th>最終ログイン</th>
                    <th>コイン</th><th>走行距離</th><th>受注/完了/取消</th><th>違反/事故</th><th>状態</th><th></th>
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
                    <td>{{ u.odometerKm == null ? '—' : `${Math.floor(u.odometerKm).toLocaleString()} km` }}</td>
                    <td>{{ (u.jobsAccepted ?? u.jobsCompleted).toLocaleString() }} / {{ u.jobsCompleted.toLocaleString() }} / {{ (u.jobsCancelled ?? 0).toLocaleString() }}</td>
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
              管理画面に入れるアカウント（ADMIN_USERS）なら、role=admin でなくてもこの一覧を見られます。
              既定では有効アカウントのみ表示します。無効化するとログインできなくなり、既存のログインも失効し、
              公開プロフィール（/user/表示ID）も見えなくなります。管理者アカウントと
              管理画面に入れるアカウントは無効化できません。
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
  background: var(--bg);
  font-variant-numeric: tabular-nums;
}
main {
  max-width: 920px;
  margin: 0 auto;
  padding: max(24px, env(safe-area-inset-top)) clamp(12px, 4vw, 32px) 64px;
  box-sizing: border-box;
}
h1 {
  font-size: clamp(24px, 4vw, 34px);
  margin: 0 0 16px;
}
.page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.page-head h1 {
  margin: 0;
}
.back-link, .bar-link {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 8px 16px;
  box-sizing: border-box;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.bar-link {
  border: none;
  padding: 8px 6px;
  color: var(--accent);
}
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 0 18px 18px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  min-width: 0;
}
.card > h2 {
  margin: 0 -18px 2px;
  padding: 9px 18px;
  background: var(--sign);
  color: var(--sign-text);
  border-radius: var(--radius) var(--radius) 0 0;
  font-size: 17px;
  line-height: 1.4;
}
/* 破壊的操作の区画は通常の設定と色で分ける */
.danger-card {
  border-color: var(--danger);
  border-left-width: 4px;
}
.danger-card > h2 {
  background: var(--danger);
  color: #fff;
}
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  font-size: 14px;
}
.card > label {
  margin: 0;
  color: var(--text);
}
.field-label {
  flex: 1;
  min-width: 0;
  line-height: 1.5;
}
label.check {
  justify-content: flex-start;
  align-items: center;
  gap: 10px;
  min-height: var(--tap);
  margin: 0;
  cursor: pointer;
}
label.check input[type='checkbox'] {
  width: 20px;
  height: 20px;
  flex: 0 0 auto;
  margin: 0;
  padding: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
.check-text {
  flex: 1;
  min-width: 0;
  line-height: 1.5;
  overflow-wrap: break-word;
}
input[type='number'],
select {
  min-height: var(--tap);
  padding: 8px 10px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--bg2);
  color: var(--text);
  font-size: 15px;
  width: 180px;
  flex: 0 1 180px;
  min-width: 0;
  box-sizing: border-box;
  font-variant-numeric: tabular-nums;
}
.updated {
  color: var(--sub);
  font-size: 13px;
}
.refresh-error {
  color: var(--danger);
  font-size: 13px;
}
@media (max-width: 600px) {
  .card > label:not(.check) {
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }
  .card > label:not(.check) input[type='number'],
  .card > label:not(.check) select {
    width: 100%;
    flex: none;
  }
  .card { padding: 0 14px 16px; }
  .card > h2 { margin: 0 -14px 2px; padding: 9px 14px; }
}
button {
  align-self: flex-start;
  min-height: var(--tap);
  padding: 8px 18px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-size: 14px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button.danger {
  color: var(--danger);
  border-color: var(--danger);
  background: transparent;
  padding: 8px 12px;
  white-space: nowrap;
}
button.danger-outline {
  border-color: var(--danger);
  color: var(--danger);
  background: transparent;
  font-weight: 700;
}
.confirm-box {
  border: 1px solid var(--danger);
  border-left-width: 4px;
  border-radius: var(--radius);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-sizing: border-box;
  max-width: 100%;
}
.confirm-title {
  margin: 0;
  font-weight: 700;
  font-size: 15px;
}
.confirm-list {
  margin: 0;
  padding-left: 1.2em;
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: break-word;
}
.confirm-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.coin-adjust {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.coin-adjust input {
  width: 110px;
  min-height: var(--tap);
  padding: 8px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--bg2);
  color: var(--text);
  font-size: 14px;
  box-sizing: border-box;
}
.coin-adjust button {
  padding: 8px 10px;
  white-space: nowrap;
}
.bar {
  display: flex;
  align-items: center;
  gap: 8px 10px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  font-size: 14px;
}
.card .bar { margin-bottom: 0; }
.spacer {
  flex: 1;
}
.error {
  color: var(--danger);
  margin: 0;
  font-size: 14px;
}
.notice {
  color: var(--ok);
  margin: 0;
  font-size: 14px;
}
.hint {
  color: var(--sub);
  font-size: 13px;
  margin: 0;
  line-height: 1.65;
}
/* 広い表だけは表の内側で横スクロールさせ、ページ自体は横に動かさない */
.table-wrap {
  overflow-x: auto;
  max-width: 100%;
  -webkit-overflow-scrolling: touch;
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
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}
th {
  background: var(--sign);
  color: var(--sign-text);
  font-size: 12px;
}
tbody tr:nth-child(even) td {
  background: rgba(240, 242, 235, 0.03);
}
</style>
