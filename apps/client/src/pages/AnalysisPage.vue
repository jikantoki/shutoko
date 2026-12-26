<script setup lang="ts">
/**
 * アクセス統計画面（/analysis）。管理者向け。
 * 過去1ヶ月のアクセス数・上位の接続地域・平均プレイ時間・よくプレイされる
 * 時間帯と、リアルタイム接続数、過去30日のチャット履歴を表示する。
 * 入れるのは管理画面（/admin）と同じ ADMIN_USERS のアカウントだけで、APIは /admin/api/analysis
 * （Cookie の Path が /admin のため）。アクセス統計ではIPアドレスの生データを表示しない
 * （チャット履歴だけは発言ごとに表示する）。
 * 一般プレイヤー向けのナビには出さず、ADMIN_USERS のアカウントでログイン中だけ
 * トップページに導線を出す。画面上部からトップページへ戻れる。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { useAdminSession } from '../game/adminSession.ts'
import AdminLogin from '../components/AdminLogin.vue'
import ChatHistory from '../components/ChatHistory.vue'

interface Daily {
  date: string
  pageAccesses: number
  connections: number
  playSessions: number
  uniqueIps: number
}
interface Hourly {
  hour: number
  accesses: number
  playSessions: number
  playMinutes: number
}
interface Region {
  country: string
  region: string
  city: string
  sessions: number
  uniqueIps: number
}
interface AnalysisData {
  ok: boolean
  realtime: { players: number; viewers: number; pending: number; connections: number }
  recording: {
    enabled: boolean
    problem: string | null
    queued: number
    sent: number
    dropped: number
    failedBatches: number
    lastSentAt: number | null
    geoipRanges: number
  }
  summary: {
    days: number
    totals: {
      pageAccesses: number
      connections: number
      playSessions: number
      viewSessions: number
      uniqueIps: number
      uniqueUsers: number
    }
    daily: Daily[]
    hourly: Hourly[]
    regions: Region[]
    regionSources: { source: string; sessions: number }[]
    pages: { path: string; accesses: number }[]
    play: { completedSessions: number; averageSec: number; medianSec: number; totalSec: number }
  } | null
  summaryError: string | null
}

const { authed, checking, busy, error, api, enter, leave } = useAdminSession()
const data = ref<AnalysisData | null>(null)
const updatedAt = ref<Date | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

async function refresh() {
  try {
    const json = await api('/admin/api/analysis?days=30')
    if (json.ok) {
      authed.value = true
      data.value = json as unknown as AnalysisData
      updatedAt.value = new Date()
      error.value = ''
    }
  } catch {
    error.value = 'サーバーに接続できませんでした（この画面はゲームサーバーと同じアドレスで開いてください）'
  }
}

async function login() {
  if (await enter()) await refresh()
}

async function logout() {
  await leave()
  data.value = null
}

onMounted(async () => {
  await login()
  // リアルタイム接続数を追うため5秒ごとに更新する
  timer = setInterval(() => {
    if (authed.value) void refresh()
  }, 5000)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})

const summary = computed(() => data.value?.summary ?? null)
const dailyMax = computed(() =>
  Math.max(1, ...(summary.value?.daily.map((d) => d.pageAccesses + d.connections) ?? [1])),
)
const hourlyMax = computed(() =>
  Math.max(1, ...(summary.value?.hourly.map((h) => h.playMinutes) ?? [1])),
)
const regionMax = computed(() => Math.max(1, ...(summary.value?.regions.map((r) => r.sessions) ?? [1])))
const peakHour = computed(() => {
  const hourly = summary.value?.hourly ?? []
  let best: Hourly | null = null
  for (const h of hourly) if (!best || h.playMinutes > best.playMinutes) best = h
  return best && best.playMinutes > 0 ? best : null
})

const fmtDuration = (sec: number) => {
  if (sec < 60) return `${sec}秒`
  if (sec < 3600) return `${Math.floor(sec / 60)}分${sec % 60 ? `${sec % 60}秒` : ''}`
  return `${Math.floor(sec / 3600)}時間${Math.floor((sec % 3600) / 60)}分`
}
const regionLabel = (r: Region) =>
  [r.country, r.region, r.city].filter(Boolean).join(' / ') || '不明'
const sourceLabel = (s: string) =>
  s === 'proxy-header'
    ? '逆プロキシのヘッダ'
    : s === 'geoip-csv'
      ? 'ローカルGeoIP CSV'
      : s === 'private'
        ? 'ローカル（プライベートIP）'
        : '不明'
const shortDate = (date: string) => date.slice(5).replace('-', '/')
</script>

<template>
  <div class="analysis">
    <main>
      <div class="page-head">
        <h1>アクセス統計</h1>
        <RouterLink to="/" class="back-link">トップへ戻る</RouterLink>
      </div>

      <AdminLogin v-if="!authed" :checking="checking" :busy="busy" :error="error" @enter="login" />

      <template v-else-if="data">
        <div class="bar">
          <span class="hint">
            過去30日（日本時間）・5秒ごとに自動更新<template v-if="updatedAt">
              ・最終更新 {{ updatedAt.toLocaleTimeString('ja-JP') }}</template
            >
          </span>
          <span class="spacer" />
          <RouterLink class="bar-link" to="/admin">サーバー管理</RouterLink>
          <button type="button" @click="refresh">再読み込み</button>
          <button type="button" @click="logout">ログアウト</button>
        </div>

        <section class="cards">
          <div class="stat">
            <span class="label">リアルタイム接続</span>
            <strong>{{ data.realtime.connections.toLocaleString() }}</strong>
            <span class="hint">
              プレイ中 {{ data.realtime.players }} 人・観覧 {{ data.realtime.viewers }} 人・接続直後
              {{ data.realtime.pending }} 人
            </span>
          </div>
          <template v-if="summary">
            <div class="stat">
              <span class="label">過去30日のアクセス</span>
              <strong>{{ summary.totals.pageAccesses.toLocaleString() }}</strong>
              <span class="hint">ページ表示の回数</span>
            </div>
            <div class="stat">
              <span class="label">過去30日の接続</span>
              <strong>{{ summary.totals.connections.toLocaleString() }}</strong>
              <span class="hint">
                プレイ {{ summary.totals.playSessions.toLocaleString() }} 回・観覧
                {{ summary.totals.viewSessions.toLocaleString() }} 回
              </span>
            </div>
            <div class="stat">
              <span class="label">ユニークIP / ユーザー</span>
              <strong>
                {{ summary.totals.uniqueIps.toLocaleString() }} /
                {{ summary.totals.uniqueUsers.toLocaleString() }}
              </strong>
              <span class="hint">過去30日に現れた数</span>
            </div>
            <div class="stat">
              <span class="label">平均プレイ時間</span>
              <strong>{{ fmtDuration(summary.play.averageSec) }}</strong>
              <span class="hint">
                終了済み {{ summary.play.completedSessions.toLocaleString() }} 回・中央値
                {{ fmtDuration(summary.play.medianSec) }}・合計 {{ fmtDuration(summary.play.totalSec) }}
              </span>
            </div>
            <div class="stat">
              <span class="label">よくプレイされる時間帯</span>
              <strong v-if="peakHour">{{ peakHour.hour }}時台</strong>
              <strong v-else>—</strong>
              <span class="hint" v-if="peakHour">
                過去30日で {{ Math.round(peakHour.playMinutes).toLocaleString() }} 分プレイ
              </span>
              <span class="hint" v-else>まだ記録がありません</span>
            </div>
          </template>
        </section>

        <p v-if="data.summaryError" class="card error-card">
          過去30日の集計を表示できません: {{ data.summaryError }}<br />
          <span class="hint">
            記録状態: 送信済み {{ data.recording.sent.toLocaleString() }} 件・送信待ち
            {{ data.recording.queued.toLocaleString() }} 件・破棄
            {{ data.recording.dropped.toLocaleString() }} 件・GeoIP範囲
            {{ data.recording.geoipRanges.toLocaleString() }} 件
          </span>
        </p>

        <template v-if="summary">
          <section class="card">
            <h2>日別アクセス（過去30日）</h2>
            <div class="daily-chart" role="img" aria-label="日別アクセス数のグラフ">
              <div
                v-for="d in summary.daily"
                :key="d.date"
                class="day"
                :title="`${d.date} ページ ${d.pageAccesses}・接続 ${d.connections}・プレイ ${d.playSessions}・ユニークIP ${d.uniqueIps}`"
              >
                <div class="day-bars">
                  <div
                    class="bar-page"
                    :style="{ height: `${(d.pageAccesses / dailyMax) * 100}%` }"
                  />
                  <div
                    class="bar-conn"
                    :style="{ height: `${(d.connections / dailyMax) * 100}%` }"
                  />
                </div>
                <span class="day-label">{{ shortDate(d.date) }}</span>
              </div>
            </div>
            <p class="hint">緑＝ページ表示、黄＝接続（プレイ・観覧）。棒に触れると内訳が出ます。</p>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>日付</th><th>ページ表示</th><th>接続</th><th>プレイ</th><th>ユニークIP</th></tr>
                </thead>
                <tbody>
                  <tr v-for="d in [...summary.daily].reverse()" :key="d.date">
                    <td>{{ d.date }}</td>
                    <td>{{ d.pageAccesses.toLocaleString() }}</td>
                    <td>{{ d.connections.toLocaleString() }}</td>
                    <td>{{ d.playSessions.toLocaleString() }}</td>
                    <td>{{ d.uniqueIps.toLocaleString() }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="card">
            <h2>時間帯（日本時間）</h2>
            <div class="hourly-chart" role="img" aria-label="時間帯別プレイ時間のグラフ">
              <div
                v-for="h in summary.hourly"
                :key="h.hour"
                class="hour"
                :title="`${h.hour}時台 プレイ ${Math.round(h.playMinutes)}分・開始 ${h.playSessions}回・アクセス ${h.accesses}`"
              >
                <div class="hour-bar-wrap">
                  <div
                    class="hour-bar"
                    :class="{ peak: peakHour?.hour === h.hour }"
                    :style="{ height: `${(h.playMinutes / hourlyMax) * 100}%` }"
                  />
                </div>
                <span class="hour-label">{{ h.hour }}</span>
              </div>
            </div>
            <p class="hint">
              棒＝過去30日のプレイ時間の合計（時間帯を跨いだ分も配分）。濃い棒が最もプレイされる時間帯です。
            </p>
          </section>

          <section class="card">
            <h2>上位の接続地域（過去30日）</h2>
            <p v-if="summary.regions.length === 0" class="hint">まだ接続の記録がありません。</p>
            <div v-else class="table-wrap">
            <table>
              <thead>
                <tr><th>地域</th><th>接続</th><th>ユニークIP</th><th></th></tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in summary.regions" :key="i">
                  <td>{{ regionLabel(r) }}</td>
                  <td>{{ r.sessions.toLocaleString() }}</td>
                  <td>{{ r.uniqueIps.toLocaleString() }}</td>
                  <td class="region-bar-cell">
                    <div class="region-bar" :style="{ width: `${(r.sessions / regionMax) * 100}%` }" />
                  </td>
                </tr>
              </tbody>
            </table>
            </div>
            <p class="hint">
              地域の判定方法:
              <template v-for="(s, i) in summary.regionSources" :key="s.source">
                {{ i ? '・' : '' }}{{ sourceLabel(s.source) }} {{ s.sessions.toLocaleString() }} 件
              </template>
              。外部サービスへIPアドレスは送っていません（逆プロキシのヘッダか、サーバー内のGeoIP
              CSVだけで判定します）。「不明」が多い場合は、逆プロキシの地域ヘッダかGeoIP CSVの設定が必要です。
            </p>
          </section>

          <section class="card">
            <h2>ページ別アクセス（過去30日）</h2>
            <p v-if="summary.pages.length === 0" class="hint">まだページ表示の記録がありません。</p>
            <div v-else class="table-wrap">
            <table>
              <thead>
                <tr><th>ページ</th><th>表示回数</th></tr>
              </thead>
              <tbody>
                <tr v-for="p in summary.pages" :key="p.path">
                  <td>{{ p.path }}</td>
                  <td>{{ p.accesses.toLocaleString() }}</td>
                </tr>
              </tbody>
            </table>
            </div>
            <p class="hint">
              数え方: アクセス数は既知の画面のページ表示（静的ファイル・道路データ・管理画面・この画面は除く）、
              接続数はWebSocket接続の回数です。接続ごとにIPアドレス・地域・開始／終了時刻をDBに保管し、
              行は消さずに残します（この画面の集計は過去30日分だけです）。平均プレイ時間は終了済みセッションの平均で、
              異常切断は最後の生存確認（1分ごと）で閉じます。
            </p>
          </section>
        </template>

        <ChatHistory />
      </template>
    </main>
  </div>
</template>

<style scoped>
.analysis {
  min-height: 100vh;
  background: var(--bg);
  font-variant-numeric: tabular-nums;
}
main {
  max-width: 960px;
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
.bar {
  display: flex;
  align-items: center;
  gap: 8px 10px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  font-size: 14px;
}
.spacer {
  flex: 1;
}
/* 主要数値は均一カードにせず、罫線で区切った一覧にする */
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
  gap: 0 24px;
  margin-bottom: 20px;
  border-top: 2px solid var(--sign);
}
.stat {
  padding: 12px 2px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.stat .label {
  font-size: 13px;
  color: var(--sub);
}
.stat strong {
  font-size: 30px;
  line-height: 1.15;
  overflow-wrap: anywhere;
}
.error {
  color: var(--danger);
  margin: 0;
  font-size: 14px;
}
.error-card {
  color: var(--danger);
  font-size: 14px;
  padding-top: 16px;
}
.hint {
  color: var(--sub);
  font-size: 13px;
  margin: 0;
  line-height: 1.65;
}
.daily-chart {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 180px;
}
.day {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  height: 100%;
}
.day-bars {
  flex: 1;
  width: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 1px;
}
.bar-page,
.bar-conn {
  width: 45%;
  min-height: 1px;
}
.bar-page {
  background: #2f9e77;
}
.bar-conn {
  background: var(--accent);
}
.day-label {
  font-size: 9px;
  color: var(--sub);
  writing-mode: vertical-rl;
  height: 34px;
}
.hourly-chart {
  display: flex;
  align-items: flex-end;
  gap: 3px;
  height: 160px;
}
.hour {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  height: 100%;
}
.hour-bar-wrap {
  flex: 1;
  width: 100%;
  display: flex;
  align-items: flex-end;
}
.hour-bar {
  width: 100%;
  min-height: 1px;
  background: rgba(47, 158, 119, 0.55);
}
.hour-bar.peak {
  background: var(--accent);
}
.hour-label {
  font-size: 10px;
  color: var(--sub);
}
.table-wrap {
  overflow-x: auto;
  max-height: 320px;
  overflow-y: auto;
  max-width: 100%;
  -webkit-overflow-scrolling: touch;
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
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
}
th {
  background: var(--sign);
  color: var(--sign-text);
  font-size: 12px;
}
td:not(:first-child), th:not(:first-child) {
  text-align: right;
}
tbody tr:nth-child(even) td {
  background: rgba(240, 242, 235, 0.03);
}
.region-bar-cell {
  width: 35%;
}
.region-bar {
  height: 10px;
  min-width: 2px;
  background: #2f9e77;
}
@media (max-width: 600px) {
  .card { padding: 0 14px 16px; }
  .card > h2 { margin: 0 -14px 2px; padding: 9px 14px; }
  .stat strong { font-size: 26px; }
}
</style>
