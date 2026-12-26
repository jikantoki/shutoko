<script setup lang="ts">
/**
 * 全体チャットの履歴ダイアログ（プレイ画面の「チャットの履歴を見る」から開く）。
 * 管理画面用の ChatHistory.vue とは別物で、こちらはログイン中のプレイヤーが
 * 過去の全体チャットを遡って読むためのもの。
 *
 * - API（GET /me/chat/history）は新しい順に返すので、表示は反転して古い順にし、
 *   開いた直後は一番下（最新）までスクロールする
 * - 上へスクロールするか「もっと見る」を押すと、さらに古い100件を上に足す
 *   （足した分だけスクロール位置をずらして、読んでいた場所が飛ばないようにする）
 * - 表示中は chat.historyOpen を立てて運転入力を通さない（Input.ts が見る）。
 *   Esc・背景クリック・閉じるボタンで閉じる
 * - 他人の発言には「通報」ボタンを出し、理由を選んで通報できる
 *   （POST /me/chat/report。運営の通知先メールへ送られる）
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  account,
  CHAT_REPORT_REASONS,
  fetchChatHistory,
  reportChatMessage,
  type ChatHistoryMessage,
} from '../game/account.ts'
import { chat } from '../game/chat.ts'
import PlayerName from './PlayerName.vue'

const emit = defineEmits<{ close: [] }>()

/** 古い順に並べた表示中のメッセージ */
const messages = ref<ChatHistoryMessage[]>([])
const hasMore = ref(false)
const loading = ref(true)
const loadingMore = ref(false)
const error = ref('')
const listEl = ref<HTMLElement | null>(null)
const dialogEl = ref<HTMLElement | null>(null)
/** 通報フォームを開いている発言ID（空なら閉じている） */
const reportTarget = ref('')
const reportReason = ref<string>('harassment')
const reportDetail = ref('')
const reportBusy = ref(false)
const reportError = ref('')
/** 通報済みの発言ID */
const reportedIds = ref<Set<string>>(new Set())

function openReport(m: ChatHistoryMessage): void {
  reportTarget.value = reportTarget.value === m.randId ? '' : m.randId
  reportReason.value = 'harassment'
  reportDetail.value = ''
  reportError.value = ''
}

async function submitReport(m: ChatHistoryMessage): Promise<void> {
  reportBusy.value = true
  reportError.value = ''
  try {
    await reportChatMessage(m.randId, reportReason.value, reportDetail.value)
    reportedIds.value = new Set([...reportedIds.value, m.randId])
    reportTarget.value = ''
  } catch (e) {
    reportError.value = e instanceof Error ? e.message : '通報できませんでした'
  } finally {
    reportBusy.value = false
  }
}

let lastScrollTop = 0
let backdropDown = false
let backdropUp = false

function fmt(at: number): string {
  const d = new Date(at)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

async function loadInitial(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const page = await fetchChatHistory()
    // API は新しい順。読む順（古い順）に反転する
    messages.value = [...page.messages].reverse()
    hasMore.value = page.hasMore
    await nextTick()
    const el = listEl.value
    if (el) {
      el.scrollTop = el.scrollHeight
      lastScrollTop = el.scrollTop
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'チャットの履歴を取得できませんでした'
  } finally {
    loading.value = false
  }
}

async function loadMore(): Promise<void> {
  const oldest = messages.value[0]
  if (!oldest || !hasMore.value || loadingMore.value || loading.value) return
  loadingMore.value = true
  error.value = ''
  const el = listEl.value
  const prevHeight = el?.scrollHeight ?? 0
  const prevTop = el?.scrollTop ?? 0
  try {
    const page = await fetchChatHistory(oldest.sentAt, oldest.randId)
    const known = new Set(messages.value.map((m) => m.randId))
    const older = [...page.messages].reverse().filter((m) => !known.has(m.randId))
    messages.value = [...older, ...messages.value]
    hasMore.value = page.hasMore
    await nextTick()
    if (el) {
      // 上に足した分だけ位置をずらして、読んでいた行が画面に残るようにする
      el.scrollTop = prevTop + (el.scrollHeight - prevHeight)
      lastScrollTop = el.scrollTop
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'チャットの履歴を取得できませんでした'
  } finally {
    loadingMore.value = false
  }
}

/** 再試行。まだ何も取れていなければ最初から、取れていれば続きから */
function retry(): void {
  if (messages.value.length === 0) void loadInitial()
  else void loadMore()
}

/** 上方向へスクロールして先頭付近に来たら、さらに古い分を読み込む */
function onScroll(): void {
  const el = listEl.value
  if (!el) return
  const goingUp = el.scrollTop < lastScrollTop
  lastScrollTop = el.scrollTop
  // 失敗直後の自動再試行で通信を連打しない（再試行はボタンから）
  if (goingUp && el.scrollTop < 80 && !error.value) void loadMore()
}

/** 背景で押して背景で離したときだけ閉じる（本文を選択して外で離しても閉じない） */
function onBackdropClick(): void {
  if (backdropDown && backdropUp) emit('close')
  backdropDown = false
  backdropUp = false
}

function onKey(e: KeyboardEvent): void {
  if (e.code === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  chat.historyOpen = true
  window.addEventListener('keydown', onKey, true)
  dialogEl.value?.focus()
  if (account.loggedIn) {
    void loadInitial()
  } else {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  chat.historyOpen = false
  window.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <div
    class="backdrop"
    @pointerdown.self="backdropDown = true"
    @pointerup.self="backdropUp = true"
    @click.self="onBackdropClick"
  >
    <div
      ref="dialogEl"
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-label="チャットの履歴"
      tabindex="-1"
    >
      <header>
        <h2>チャットの履歴</h2>
        <button type="button" class="close" aria-label="閉じる" @click="emit('close')">✕</button>
      </header>
      <p class="lead">新しいものが下に表示されます。上へスクロールすると古いチャットを読み込みます。</p>

      <p v-if="!account.loggedIn" class="empty" role="status">
        チャットの履歴を見るにはログインが必要です。
      </p>
      <template v-else>
        <div
          ref="listEl"
          class="list"
          :aria-busy="loading || loadingMore"
          @scroll="onScroll"
        >
          <div v-if="hasMore || loadingMore" class="more-row">
            <button
              type="button"
              class="more"
              :disabled="loadingMore"
              :aria-busy="loadingMore"
              @click="loadMore"
            >
              {{ loadingMore ? '読み込み中…' : 'もっと見る（さらに古いチャット）' }}
            </button>
          </div>
          <p v-if="error && messages.length" class="error" role="alert">
            {{ error }}
            <button type="button" class="retry" @click="retry">再試行</button>
          </p>
          <p v-if="loading" class="empty" role="status">読み込み中…</p>
          <p v-else-if="!messages.length && !error" class="empty">まだチャットの履歴はありません。</p>
          <ul v-if="messages.length" class="messages">
            <li
              v-for="m in messages"
              :key="m.randId"
              :class="{ mine: !!account.user && m.userId === account.user.userId }"
            >
              <div class="meta">
                <span class="name"><PlayerName :name="m.userName || m.userId" :user-id="m.userId" /></span>
                <span class="when">{{ fmt(m.sentAt) }}</span>
              </div>
              <div class="text">{{ m.text }}</div>
              <div
                v-if="!account.user || m.userId !== account.user.userId"
                class="report-row"
              >
                <span v-if="reportedIds.has(m.randId)" class="reported" role="status">通報済み</span>
                <button
                  v-else
                  type="button"
                  class="report-btn"
                  :aria-expanded="reportTarget === m.randId"
                  @click="openReport(m)"
                >
                  通報
                </button>
              </div>
              <form
                v-if="reportTarget === m.randId"
                class="report-form"
                @submit.prevent="submitReport(m)"
              >
                <label>
                  理由
                  <select v-model="reportReason">
                    <option v-for="r in CHAT_REPORT_REASONS" :key="r.value" :value="r.value">
                      {{ r.label }}
                    </option>
                  </select>
                </label>
                <label>
                  詳細（任意・500文字まで）
                  <textarea v-model="reportDetail" maxlength="500" rows="2" />
                </label>
                <p v-if="reportError" class="error" role="alert">{{ reportError }}</p>
                <div class="report-actions">
                  <button type="submit" class="report-submit" :disabled="reportBusy" :aria-busy="reportBusy">
                    {{ reportBusy ? '送信中…' : '通報する' }}
                  </button>
                  <button type="button" class="report-cancel" :disabled="reportBusy" @click="reportTarget = ''">
                    キャンセル
                  </button>
                </div>
              </form>
            </li>
          </ul>
          <p v-if="error && !messages.length" class="error" role="alert">
            {{ error }}
            <button type="button" class="retry" @click="retry">再試行</button>
          </p>
        </div>
        <p v-if="messages.length" class="count" role="status">
          {{ messages.length }} 件表示中<template v-if="!hasMore && !loading">（これが一番古いチャットです）</template>
        </p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.6);
  pointer-events: auto;
}
.dialog {
  width: min(680px, calc(100vw - 32px));
  height: min(720px, calc(100dvh - 48px));
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  background: rgba(16, 18, 16, 0.98);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px 20px 14px;
  color: var(--text);
  outline: none;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  border-bottom: 2px solid var(--sign);
  padding-bottom: 8px;
}
h2 {
  margin: 0;
  font-size: 20px;
}
.close {
  width: var(--tap);
  height: var(--tap);
  flex: none;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text);
  cursor: pointer;
  font-size: 15px;
}
.close:hover {
  background: var(--surface);
}
.lead {
  flex: none;
  color: var(--sub);
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.5;
}
.empty {
  color: var(--sub);
  margin: 16px 0 0;
  font-size: 14px;
}
.list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  margin-top: 10px;
  padding-right: 4px;
}
.more-row {
  display: flex;
  justify-content: center;
  padding: 2px 0 10px;
}
.more,
.retry {
  font-size: 13px;
  color: var(--text);
  background: transparent;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 6px 16px;
  cursor: pointer;
}
.more:hover:not(:disabled),
.retry:hover {
  background: var(--surface);
}
.more:disabled {
  opacity: 0.6;
  cursor: default;
}
.messages {
  list-style: none;
  margin: 0;
  padding: 0;
}
.messages li {
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
}
/* 自分の発言は案内標識の緑の左線で示す */
.messages li.mine {
  border-left: 3px solid var(--sign);
  background: rgba(11, 92, 70, 0.18);
}
.meta {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.name {
  color: var(--text);
  font-weight: 800;
  font-size: 13.5px;
  min-width: 0;
}
.when {
  flex: none;
  margin-left: auto;
  color: var(--sub);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.text {
  margin-top: 2px;
  font-size: 14px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.report-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}
.report-btn,
.report-cancel {
  font-size: 12.5px;
  color: var(--sub);
  background: transparent;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  min-height: var(--tap);
  min-width: 72px;
  padding: 4px 14px;
  cursor: pointer;
}
.report-btn:hover,
.report-cancel:hover:not(:disabled) {
  color: var(--text);
  background: var(--surface);
}
.reported {
  font-size: 12px;
  font-weight: 700;
  color: var(--ok);
  align-self: center;
}
.report-form {
  display: grid;
  gap: 8px;
  margin-top: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-top: 3px solid var(--danger);
  border-radius: var(--radius);
  background: var(--bg2);
}
.report-form label {
  display: grid;
  gap: 4px;
  font-size: 13px;
  color: var(--sub);
}
.report-form select,
.report-form textarea {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  min-height: var(--tap);
  box-sizing: border-box;
  padding: 8px 10px;
  font: inherit;
  font-size: 16px;
}
.report-actions {
  display: flex;
  gap: 8px;
}
.report-submit {
  font-size: 13.5px;
  font-weight: 800;
  color: #fff;
  background: var(--danger);
  border: 1px solid var(--danger);
  border-radius: var(--radius);
  min-height: var(--tap);
  padding: 6px 18px;
  cursor: pointer;
}
.report-submit:disabled,
.report-cancel:disabled {
  opacity: 0.6;
  cursor: default;
}
.error {
  color: #ff8a7e;
  font-size: 13.5px;
  line-height: 1.6;
  margin: 10px 0;
}
.error .retry {
  margin-left: 8px;
}
.count {
  flex: none;
  color: var(--sub);
  font-size: 12px;
  margin: 10px 0 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
/* スマホ横画面（高さが小さいタッチ端末）と狭い画面では全画面にする */
@media (pointer: coarse) and (max-height: 600px), (max-width: 700px) {
  .dialog {
    width: 100dvw;
    height: 100dvh;
    border: none;
    border-radius: 0;
    padding:
      max(10px, env(safe-area-inset-top))
      max(14px, env(safe-area-inset-right))
      max(10px, env(safe-area-inset-bottom))
      max(14px, env(safe-area-inset-left));
  }
  h2 {
    font-size: 17px;
  }
  .lead {
    font-size: 12px;
    margin-top: 4px;
  }
  .close {
    width: var(--tap);
    height: var(--tap);
  }
}
</style>
