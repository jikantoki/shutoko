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
      await navigator.share({ title: 'Kei Drive', text, url: inviteLink(info.value.inviteCode) })
      return
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
    }
  }
  await copyText(text, '招待文をコピーしました。貼り付けて送ってください')
}

async function redeem(): Promise<void> {
  if (busy.value) return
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
        <span>Kei Drive</span>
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
            <label class="redeem-label" for="invite-input">招待コード（8文字）</label>
            <input
              id="invite-input"
              v-model="inputCode"
              name="invite-code"
              autocomplete="off"
              maxlength="10"
              autocapitalize="characters"
              autocorrect="off"
              spellcheck="false"
              placeholder="8文字のコード"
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
              <div
                class="progress"
                role="progressbar"
                :aria-label="`${p.playerName || p.userId} の累計走行距離`"
                :aria-valuenow="Math.min(p.targetKm, Math.round(p.odometerKm * 10) / 10)"
                aria-valuemin="0"
                :aria-valuemax="p.targetKm"
              >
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
/* 招待コードは軽ナンバーの黄プレート、それ以外は罫線の台帳 */
.invite-page {
  max-width: 720px;
  margin: 0 auto;
  padding: 16px;
  box-sizing: border-box;
}
.bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.logo {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-height: var(--tap);
  color: var(--text);
  text-decoration: none;
  font-weight: 700;
}
h1 {
  background: var(--sign);
  color: var(--sign-text);
  box-shadow: inset 0 0 0 2px var(--sign), inset 0 0 0 4px rgba(255, 255, 255, 0.85);
  border-radius: var(--radius);
  font-size: 22px;
  line-height: 1.4;
  padding: 12px 16px;
  margin: 0 0 4px;
}
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 20px 0 4px;
  margin-top: 20px;
  display: grid;
  gap: 12px;
}
.card h2 {
  border-left: 6px solid var(--sign);
  padding-left: 10px;
  font-size: 17px;
  line-height: 1.4;
  margin: 0;
}
/* 軽自動車ナンバーの黄地に黒文字 */
.code {
  font-size: clamp(28px, 9vw, 36px);
  font-weight: 800;
  letter-spacing: 0.18em;
  text-align: center;
  padding: 14px 4px 14px calc(4px + 0.18em);
  background: var(--accent);
  color: var(--accent-ink);
  border: 2px solid var(--accent-ink);
  border-radius: var(--radius);
  user-select: all;
  overflow-wrap: anywhere;
  line-height: 1.3;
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
  line-height: 1.8;
}
.redeem {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: stretch;
}
.redeem-label {
  flex-basis: 100%;
  font-size: 14px;
  color: var(--sub);
}
.redeem input {
  flex: 1 1 180px;
  min-width: 0;
  box-sizing: border-box;
  min-height: var(--tap);
  background: var(--bg2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  padding: 10px;
  text-transform: uppercase;
  letter-spacing: 0.12em;
}
.invitees {
  list-style: none;
  margin: 0;
  padding: 0;
}
.invitees li {
  padding: 14px 2px;
  border-bottom: 1px solid var(--line);
}
.invitees li:first-child {
  border-top: 1px solid var(--line);
}
.who {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
  line-height: 1.6;
}
.who a {
  overflow-wrap: anywhere;
}
.progress {
  height: 10px;
  background: rgba(255, 255, 255, 0.1);
  overflow: hidden;
  margin: 8px 0 6px;
}
.progress .fill {
  height: 100%;
  background: var(--sign);
  border-right: 2px solid var(--accent);
  box-sizing: border-box;
}
.sub {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.8;
  margin: 0;
}
.ok {
  color: var(--text);
  border-left: 4px solid var(--sign);
  background: rgba(11, 92, 70, 0.25);
  padding: 10px 12px;
  margin-top: 16px;
}
.error {
  color: var(--text);
  border-left: 4px solid var(--danger);
  background: rgba(229, 72, 77, 0.12);
  padding: 10px 12px;
  margin-top: 16px;
}
</style>
