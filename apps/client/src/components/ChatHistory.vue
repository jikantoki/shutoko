<script setup lang="ts">
/**
 * 過去30日のチャット履歴（/analysis の中。管理者向け）。
 * 新しい順に100件ずつ出し、本文・名前・ユーザーID・IPアドレスで絞り込める。
 * 認証は親の画面（管理画面と同じ Cookie）に任せる。
 * 上部の「管理者（admin）としてチャットを実行」から、全プレイヤーへ
 * インターバル・コイン消費なしで送れる（送信も同じ Cookie で認証）。
 */
import { onMounted, ref } from 'vue'
import { CHAT_MAX_LENGTH } from '@shutoko/shared'

interface ChatMessage {
  randId: string
  userId: string
  userName: string
  text: string
  ip: string
  sentAt: number
}
interface ChatResponse {
  ok: boolean
  error?: string
  messages?: ChatMessage[]
  hasMore?: boolean
  total?: number
  recording?: { problem: string | null; queued: number; dropped: number }
}

const messages = ref<ChatMessage[]>([])
const total = ref(0)
const hasMore = ref(false)
const dropped = ref(0)
const query = ref('')
/** 今の一覧に効いている絞り込み（入力途中の文字で続きを読まないため） */
const applied = ref('')
const error = ref('')
const loaded = ref(false)
/** 管理者（admin）として送る本文と送信状態（インターバル・コイン消費なし） */
const adminText = ref('')
const sending = ref(false)
const sendError = ref('')
const sendNotice = ref('')
let seq = 0
const busy = ref(false)

async function load(more: boolean) {
  const my = ++seq
  busy.value = true
  if (!more) applied.value = query.value.trim()
  const params = new URLSearchParams({ limit: '100' })
  if (applied.value) params.set('q', applied.value)
  const last = messages.value[messages.value.length - 1]
  if (more && last) {
    params.set('beforeAt', String(last.sentAt))
    params.set('beforeId', last.randId)
  }
  try {
    const res = await fetch(`/admin/api/chat?${params}`, { credentials: 'same-origin' })
    const json = (await res.json().catch(() => ({ ok: false }))) as ChatResponse
    if (my !== seq) return
    if (!json.ok) {
      error.value = json.error ?? 'チャット履歴を取得できませんでした'
      return
    }
    const list = json.messages ?? []
    messages.value = more ? messages.value.concat(list) : list
    total.value = json.total ?? 0
    hasMore.value = json.hasMore === true
    dropped.value = json.recording?.dropped ?? 0
    error.value = ''
    loaded.value = true
  } catch {
    if (my === seq) error.value = 'サーバーに接続できませんでした'
  } finally {
    if (my === seq) busy.value = false
  }
}

/**
 * 管理者（admin）として全プレイヤーへチャットを送る。
 * 認証は管理セッション Cookie（ADMIN_USERS のアカウントにだけ発行）。
 * 通常チャットの60秒クールダウンと5コイン消費は付かない。
 */
async function sendAdminChat() {
  const text = adminText.value.trim()
  if (!text || sending.value) return
  sending.value = true
  sendError.value = ''
  sendNotice.value = ''
  try {
    const res = await fetch('/admin/api/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    const json = (await res.json().catch(() => ({ ok: false }))) as {
      ok: boolean
      error?: string
      recipients?: number
      recording?: { problem: string | null }
    }
    if (!json.ok) {
      sendError.value = json.error ?? '送信できませんでした'
      return
    }
    adminText.value = ''
    sendNotice.value =
      `送信しました（プレイ中の ${json.recipients ?? 0} 人へ届きました）。` +
      (json.recording?.problem ? ' ただし履歴への記録はできません: ' + json.recording.problem : '')
    // 履歴への記録は数秒ごとにまとめて送るため、少し待ってから一覧を読み直す
    setTimeout(() => void load(false), 2600)
  } catch {
    sendError.value = 'サーバーに接続できませんでした'
  } finally {
    sending.value = false
  }
}

onMounted(() => void load(false))

const fmt = (ms: number) =>
  new Date(ms).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
</script>

<template>
  <section class="chat-card">
    <h2>チャット履歴（過去30日）</h2>
    <form class="admin-send" @submit.prevent="sendAdminChat">
      <label class="admin-send-label" for="admin-chat-text">管理者（admin）としてチャットを実行</label>
      <div class="tools">
        <input
          id="admin-chat-text"
          v-model="adminText"
          type="text"
          :maxlength="CHAT_MAX_LENGTH"
          placeholder="全プレイヤーへ送る本文"
          aria-label="管理者として送るチャット本文"
        />
        <button type="submit" :disabled="sending || !adminText.trim()">{{ sending ? '送信中…' : '送信' }}</button>
        <span class="hint">{{ adminText.length }}/{{ CHAT_MAX_LENGTH }}</span>
      </div>
      <p class="hint">インターバル（60秒クールダウン）なし・コイン消費なしで送れます。ゲーム内では「管理者」バッジ付きで表示され、この履歴にも残ります。</p>
      <p v-if="sendError" class="error">{{ sendError }}</p>
      <p v-if="sendNotice" class="send-notice">{{ sendNotice }}</p>
    </form>
    <form class="tools" @submit.prevent="load(false)">
      <input v-model="query" type="search" maxlength="100" placeholder="本文・名前・ユーザーID・IPで絞り込み" aria-label="チャット履歴の絞り込み" />
      <button type="submit" :disabled="busy">{{ query.trim() ? '検索' : '更新' }}</button>
      <span v-if="loaded" class="hint">{{ total.toLocaleString() }} 件</span>
    </form>
    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="loaded && messages.length === 0" class="hint">
      {{ applied ? '一致する発言はありません。' : 'まだ発言の記録がありません。' }}
    </p>
    <div v-if="messages.length" class="table-wrap">
      <table>
        <thead>
          <tr><th>送信日時</th><th>ユーザー名</th><th>ユーザーID</th><th>本文</th><th>IPアドレス</th><th>randid</th></tr>
        </thead>
        <tbody>
          <tr v-for="m in messages" :key="m.randId">
            <td>{{ fmt(m.sentAt) }}</td>
            <td>{{ m.userName }}</td>
            <td>{{ m.userId ? `@${m.userId}` : '—' }}</td>
            <td class="text">{{ m.text }}</td>
            <td>{{ m.ip || '—' }}</td>
            <td class="id" :title="m.randId">{{ m.randId.slice(0, 8) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <button v-if="hasMore" type="button" :disabled="busy" @click="load(true)">さらに読み込む</button>
    <p class="hint">
      日本時間・新しい順。画面には過去30日分だけ出します（30日を過ぎた発言もDBには残ります）。randid は触れると全体が出ます。<template v-if="dropped">
        DBへ送れずに捨てた発言が {{ dropped.toLocaleString() }} 件あります。</template
      >
    </p>
  </section>
</template>

<style scoped>
.chat-card {
  background: var(--panel, rgba(127, 127, 127, 0.12));
  border: 1px solid var(--border, rgba(127, 127, 127, 0.3));
  border-radius: 12px;
  padding: 18px;
  margin-bottom: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
h2 {
  font-size: 18px;
  margin: 0;
}
.admin-send {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid rgba(255, 199, 84, 0.55);
  border-radius: 10px;
  padding: 12px;
}
.admin-send-label {
  font-weight: 700;
  font-size: 15px;
}
.admin-send input {
  max-width: none;
}
.send-notice {
  color: #57c98a;
  margin: 0;
  font-size: 14px;
}
.tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
input {
  flex: 1;
  min-width: 200px;
  max-width: 360px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border, rgba(127, 127, 127, 0.4));
  background: transparent;
  color: inherit;
  font-size: 15px;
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
.error {
  color: #e5484d;
  margin: 0;
  font-size: 14px;
}
.hint {
  opacity: 0.7;
  font-size: 13px;
  margin: 0;
}
.table-wrap {
  overflow: auto;
  max-height: 520px;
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
  vertical-align: top;
}
.text {
  white-space: normal;
  min-width: 220px;
  overflow-wrap: anywhere;
}
.id {
  font-family: ui-monospace, monospace;
  opacity: 0.7;
}
</style>
