<script setup lang="ts">
/**
 * 招待ページ（/invite）。
 * 自分の招待コード（8文字）の表示・コピー・共有、登録から1ヶ月以内の
 * 招待コード後入力、自分のコードを使ってくれた人の一覧（走行距離と
 * 100km到達特典の支払い状況つき）を出す。ログイン必須。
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
import SiteFooter from '../components/SiteFooter.vue'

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
    error.value = e instanceof Error ? e.message : '招待情報を取得できませんでした'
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
      await navigator.share({ title: 'Shutoko Drive', text, url: inviteLink(info.value.inviteCode) })
      return
    } catch (e) {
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

function dateText(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' })
}
</script>

<template>
  <div class="invite-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Shutoko Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>招待コード</h1>
      <p v-if="loading" class="sub">読み込み中…</p>
      <template v-else-if="info">
        <section class="card">
          <h2>あなたの招待コード</h2>
          <p class="sub">{{ account.user?.playerName }}（@{{ account.user?.userId }}）のコードです</p>
          <div class="code" aria-label="自分の招待コード">{{ info.inviteCode }}</div>
          <div class="actions">
            <button type="button" class="btn primary" @click="share">共有する</button>
            <button type="button" class="btn" @click="copyText(info.inviteCode, '招待コードをコピーしました')">
              コードをコピー
            </button>
            <button
              type="button"
              class="btn"
              @click="copyText(inviteLink(info.inviteCode), '招待リンクをコピーしました')"
            >
              招待リンクをコピー
            </button>
          </div>
          <ul class="notes">
            <li>友達が新規登録時にこのコードを入れると、友達に<strong>{{ info.inviteeBonusCoins.toLocaleString() }}コイン</strong>がすぐ入ります</li>
            <li>友達が累計{{ info.inviterTargetKm }}km走行した時点で、あなたに<strong>{{ info.inviterBonusCoins.toLocaleString() }}コイン</strong>が入ります</li>
            <li>登録時に忘れても、友達は登録から1ヶ月以内なら後から入れられます</li>
          </ul>
        </section>

        <section v-if="info.redeemed" class="card">
          <h2>あなたが使った招待コード</h2>
          <p>
            {{ info.redeemed.inviterName || info.redeemed.inviterUserId }}（@{{ info.redeemed.inviterUserId }}）さんの
            コードを {{ dateText(info.redeemed.redeemedAt) }} に使い、
            {{ info.redeemed.bonusCoins.toLocaleString() }} コインを受け取りました。
          </p>
        </section>
        <section v-else-if="info.canRedeem" class="card">
          <h2>招待コードを使う</h2>
          <p class="sub">
            {{ dateText(info.redeemDeadline) }}まで入力できます。使うとその場で
            {{ info.inviteeBonusCoins.toLocaleString() }} コインが入ります（1回だけ）。
          </p>
          <form class="redeem" @submit.prevent="redeem">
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
          </form>
        </section>

        <section class="card">
          <h2>あなたのコードを使ってくれた人（{{ info.inviteeCount }}人）</h2>
          <p v-if="info.invitees.length === 0" class="sub">
            まだいません。上の「共有する」から友達に送ってみましょう。
          </p>
          <ul v-else class="invitees">
            <li v-for="p in info.invitees" :key="p.userId">
              <div class="who">
                <RouterLink :to="`/user/${p.userId}`">{{ p.playerName || p.userId }}</RouterLink>
                <span class="sub">@{{ p.userId }}</span>
              </div>
              <div class="sub">
                登録 {{ dateText(p.createdAt) }} ／ コード使用 {{ dateText(p.redeemedAt) }}
              </div>
              <div class="progress" aria-hidden="true">
                <div
                  class="fill"
                  :style="{ width: `${Math.min(100, (p.odometerKm / p.targetKm) * 100)}%` }"
                />
              </div>
              <div class="sub">
                累計走行 {{ p.odometerKm.toFixed(1) }} / {{ p.targetKm }} km
                <template v-if="p.bonusPaid">
                  ・特典 {{ p.bonusCoins.toLocaleString() }} コイン受取済み
                  <template v-if="p.bonusPaidAt">（{{ dateText(p.bonusPaidAt) }}）</template>
                </template>
                <template v-else>・{{ p.targetKm }}km到達で {{ p.bonusCoins.toLocaleString() }} コイン</template>
              </div>
            </li>
          </ul>
          <p v-if="info.invitees.length > 0" class="sub">
            特典受取済み {{ info.bonusPaidCount }} 人 ／ 合計
            {{ (info.bonusPaidCount * info.inviterBonusCoins).toLocaleString() }} コイン
          </p>
        </section>
      </template>
      <p v-if="message" class="sub ok" role="status">{{ message }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
.invite-page {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
}
.card {
  margin-top: 16px;
  display: grid;
  gap: 10px;
}
.card h2 {
  margin: 0;
  font-size: 17px;
}
.code {
  font-size: 36px;
  font-weight: 800;
  letter-spacing: 0.18em;
  text-align: center;
  padding: 12px 4px 12px calc(4px + 0.18em);
  border: 1px dashed var(--accent);
  border-radius: 10px;
  user-select: all;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.notes {
  margin: 0;
  padding-left: 1.2em;
  color: var(--sub);
  font-size: 13px;
  line-height: 1.7;
}
.redeem {
  display: flex;
  gap: 8px;
}
.redeem input {
  flex: 1;
  min-width: 0;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  padding: 10px;
  text-transform: uppercase;
}
.invitees {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 14px;
}
.who {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
}
.progress {
  height: 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
  margin: 6px 0 4px;
}
.progress .fill {
  height: 100%;
  background: linear-gradient(90deg, #2e9e5b, #7ee2a8);
}
.sub {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.6;
  margin: 0;
}
.ok {
  color: #7ee2a8;
  margin-top: 12px;
}
.error {
  color: #ff7a7a;
  margin-top: 12px;
}
</style>
