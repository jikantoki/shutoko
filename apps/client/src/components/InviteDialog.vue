<script setup lang="ts">
/**
 * 招待コードのダイアログ（トップページ・プレイ画面から開く）。
 * 自分の8文字コードの表示・コピー・共有と、登録から1ヶ月以内なら
 * 招待コードの後入力もここでできる。使ってくれた人の一覧は /invite ページ。
 * ダイアログは短く保ち、注意は箇条書きで出す（スマホ画面に収まる形）。
 */
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  account,
  fetchInviteInfo,
  inviteLink,
  inviteShareText,
  redeemInviteCode,
  type InviteInfo,
} from '../game/account.ts'

const emit = defineEmits<{ close: [] }>()

const info = ref<InviteInfo | null>(null)
const loading = ref(true)
const error = ref('')
const message = ref('')
const inputCode = ref('')
const busy = ref(false)

onMounted(async () => {
  try {
    info.value = await fetchInviteInfo()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '招待コードを取得できませんでした'
  } finally {
    loading.value = false
  }
})

async function copyText(text: string, done: string): Promise<void> {
  message.value = ''
  error.value = ''
  try {
    await navigator.clipboard.writeText(text)
    message.value = done
  } catch {
    error.value = 'コピーできませんでした。コードを長押し・選択してコピーしてください'
  }
}

/** 共有ボタン: 端末の共有シートがあればそれ、無ければ招待文をコピーする */
async function share(): Promise<void> {
  if (!info.value) return
  const text = inviteShareText(info.value.inviteCode)
  message.value = ''
  error.value = ''
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Kei Drive', text, url: inviteLink(info.value.inviteCode) })
      return
    } catch (e) {
      // 共有シートを閉じただけなら何も出さない
      if (e instanceof DOMException && e.name === 'AbortError') return
    }
  }
  await copyText(text, '招待文をコピーしました。貼り付けて送ってください')
}

async function redeem(): Promise<void> {
  const code = inputCode.value.replace(/[\s-]/g, '').toUpperCase()
  if (code.length !== 8) {
    error.value = '招待コードは8文字で入力してください'
    return
  }
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    info.value = await redeemInviteCode(code)
    inputCode.value = ''
    message.value = `招待コードを使いました。${info.value.inviteeBonusCoins.toLocaleString()}コインを受け取りました`
  } catch (e) {
    error.value = e instanceof Error ? e.message : '招待コードを使えませんでした'
  } finally {
    busy.value = false
  }
}

function deadlineText(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' })
}
</script>

<template>
  <div class="invite-backdrop" @click.self="emit('close')">
    <div class="invite-dialog" role="dialog" aria-modal="true" aria-label="招待コード">
      <div class="head">
        <h2>招待コード</h2>
        <button type="button" class="btn" @click="emit('close')">閉じる</button>
      </div>

      <p v-if="loading" class="sub">読み込み中…</p>
      <template v-else-if="info">
        <p class="sub">あなたの招待コード（{{ account.user?.userId }}）</p>
        <div class="code" aria-label="自分の招待コード">{{ info.inviteCode }}</div>
        <div class="actions">
          <button type="button" class="btn primary" @click="share">共有する</button>
          <button type="button" class="btn" @click="copyText(info.inviteCode, '招待コードをコピーしました')">
            コードをコピー
          </button>
          <RouterLink class="btn" to="/invite" @click="emit('close')">使ってくれた人を見る</RouterLink>
        </div>
        <ul class="notes">
          <li>友達が新規登録時にこのコードを入れると、友達に<strong>{{ info.inviteeBonusCoins.toLocaleString() }}コイン</strong>がすぐ入ります</li>
          <li>友達が累計{{ info.inviterTargetKm }}km走行した時点で、あなたに<strong>{{ info.inviterBonusCoins.toLocaleString() }}コイン</strong>が入ります</li>
          <li>使ってくれた人は {{ info.inviteeCount }} 人（特典受取済み {{ info.bonusPaidCount }} 人）</li>
        </ul>

        <div v-if="info.redeemed" class="sub">
          あなたは {{ info.redeemed.inviterName || info.redeemed.inviterUserId }} さんの招待コードを使っています
          （{{ info.redeemed.bonusCoins.toLocaleString() }}コイン受取済み）。
        </div>
        <form v-else-if="info.canRedeem" class="redeem" @submit.prevent="redeem">
          <label>
            招待コードを持っていますか？（{{ deadlineText(info.redeemDeadline) }}まで入力できます）
            <span class="redeem-row">
              <input
                v-model="inputCode"
                maxlength="10"
                autocapitalize="characters"
                autocorrect="off"
                spellcheck="false"
                placeholder="8文字のコード"
                aria-label="招待コード"
              />
              <button type="submit" class="btn primary" :disabled="busy" :aria-busy="busy">
                {{ busy ? '通信中…' : '使う' }}
              </button>
            </span>
          </label>
          <p class="sub">使うとその場で {{ info.inviteeBonusCoins.toLocaleString() }} コインが入ります（1回だけ）。</p>
        </form>
      </template>

      <p v-if="message" class="sub ok" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </div>
</template>

<style scoped>
.invite-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
    max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  box-sizing: border-box;
}
.invite-dialog {
  width: min(440px, 100%);
  max-height: calc(100dvh - 24px);
  overflow-y: auto;
  box-sizing: border-box;
  background: rgba(16, 18, 16, 0.98);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px;
  display: grid;
  gap: 10px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  border-bottom: 2px solid var(--sign);
  padding-bottom: 8px;
}
.head h2 {
  margin: 0;
  font-size: 18px;
}
/* 招待コードは軽自動車ナンバープレートそのもの: 黄地に黒文字 */
.code {
  font-size: 34px;
  font-weight: 800;
  letter-spacing: 0.18em;
  text-align: center;
  padding: 10px 4px 10px calc(4px + 0.18em);
  background: var(--accent);
  color: var(--accent-ink);
  border: 2px solid var(--accent-ink);
  border-radius: var(--radius);
  user-select: all;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.actions .btn {
  text-decoration: none;
}
.notes {
  margin: 0;
  padding-left: 1.2em;
  color: var(--sub);
  font-size: 13px;
  line-height: 1.7;
}
.redeem label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  color: var(--sub);
}
.redeem-row {
  display: flex;
  gap: 8px;
}
.redeem-row input {
  flex: 1;
  min-width: 0;
  background: var(--bg2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: inherit;
  min-height: var(--tap);
  box-sizing: border-box;
  font-size: 16px;
  letter-spacing: 0.12em;
  padding: 9px 10px;
  text-transform: uppercase;
}
.sub {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.6;
  margin: 0;
}
.ok {
  color: var(--ok);
  font-weight: 700;
}
.error {
  color: #ff8a7e;
  font-size: 13px;
  margin: 0;
}
</style>
