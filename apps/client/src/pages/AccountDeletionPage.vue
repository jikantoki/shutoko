<script setup lang="ts">
/**
 * アカウント削除（/account-deletion）。
 *
 * Google Play のアカウント削除要件対応で、プレイ画面やアプリを開かなくても
 * ウェブから削除できる導線。Play Console のデータセーフティには
 * https://kei.enoki.xyz/account-deletion を登録する。
 * ログインは不要で、ログインID・パスワード・登録メールアドレスの確認と、
 * 登録メールへ送る6桁コードで本人確認してから削除する。
 */
import { onBeforeUnmount, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { account, deleteAccount, requestAccountDeletion } from '../game/account.ts'
import SiteFooter from '../components/SiteFooter.vue'

const userId = ref(account.user?.userId ?? '')
const password = ref('')
const mailAddress = ref('')
const code = ref('')
/** credentials=本人確認入力、otp=6桁コード入力、done=削除完了 */
const step = ref<'credentials' | 'otp' | 'done'>('credentials')
const otpRequired = ref(true)
const mailHint = ref<string | null>(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const resendIn = ref(0)
let resendTimer: ReturnType<typeof setInterval> | null = null

function startResendCountdown(sec: number): void {
  resendIn.value = sec
  if (resendTimer) clearInterval(resendTimer)
  resendTimer = setInterval(() => {
    resendIn.value = Math.max(0, resendIn.value - 1)
    if (resendIn.value === 0 && resendTimer) clearInterval(resendTimer)
  }, 1000)
}
onBeforeUnmount(() => {
  if (resendTimer) clearInterval(resendTimer)
})

function validateCredentials(): string {
  if (!/^[A-Za-z0-9_.-]{3,64}$/.test(userId.value.trim())) {
    return 'ログインIDは半角英数字と _ . - の3〜64文字で入力してください'
  }
  if (password.value.length < 8) return 'パスワードは8文字以上で入力してください'
  if (mailAddress.value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailAddress.value.trim())) {
    return 'メールアドレスの形式が正しくありません'
  }
  return ''
}

async function requestCode(): Promise<void> {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  const problem = validateCredentials()
  if (problem) {
    error.value = problem
    return
  }
  busy.value = true
  try {
    const result = await requestAccountDeletion(userId.value, password.value, mailAddress.value)
    otpRequired.value = result.otpRequired
    mailHint.value = result.mailHint
    step.value = 'otp'
    startResendCountdown(result.resendAfterSec)
    notice.value = result.otpRequired
      ? `${result.mailHint ?? '登録メールアドレス'} へ6桁の確認コードを送りました（10分間・1回のみ有効）。`
      : '本人確認ができました。内容を確認して削除を実行してください。'
  } catch (e) {
    error.value = e instanceof Error ? e.message : '確認コードを送れませんでした'
  } finally {
    busy.value = false
  }
}

async function executeDeletion(): Promise<void> {
  if (busy.value) return
  error.value = ''
  if (otpRequired.value && code.value.replace(/[^0-9]/g, '').length !== 6) {
    error.value = '確認コードは6桁で入力してください'
    return
  }
  busy.value = true
  try {
    await deleteAccount(userId.value, password.value, mailAddress.value, code.value)
    step.value = 'done'
    password.value = ''
    code.value = ''
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'アカウントを削除できませんでした'
  } finally {
    busy.value = false
  }
}

function back(): void {
  step.value = 'credentials'
  code.value = ''
  error.value = ''
  notice.value = ''
}
</script>

<template>
  <div class="deletion-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/account" class="btn">アカウント</RouterLink>
    </header>

    <main>
      <h1>アカウント削除</h1>
      <p class="lead">
        Kei Driveのアカウントと関連データを削除できます。アプリやプレイ画面を
        開かなくても、このページから手続きできます。ログインは不要です。
      </p>

      <ol class="steps" aria-label="手続きの手順">
        <li :class="{ current: step === 'credentials' }" :aria-current="step === 'credentials' ? 'step' : undefined">1. 本人確認</li>
        <li :class="{ current: step === 'otp' }" :aria-current="step === 'otp' ? 'step' : undefined">2. 削除の実行</li>
        <li :class="{ current: step === 'done' }" :aria-current="step === 'done' ? 'step' : undefined">3. 完了</li>
      </ol>

      <section class="card">
        <h2>削除されるもの</h2>
        <ul>
          <li>アカウント（ログインID・パスワード・登録メールアドレス・プロフィール）</li>
          <li>コイン残高・所有車・設定・走行/配達/違反などの履歴</li>
          <li>自分のチャット発言と、自分の通報・自分への通報</li>
          <li>ログイン中のトークン（全端末でログアウトされます）</li>
        </ul>
        <h2>保持されるもの</h2>
        <ul>
          <li>
            アクセスログ（登録・ログイン・アカウント削除等の日時、IPアドレス、
            ログインIDの記録）。不正利用調査のため運営方針により保持します。
          </li>
        </ul>
        <p class="warn">削除すると元に戻せません。同じログインIDで再登録はできますが、データは引き継がれません。</p>
      </section>

      <section v-if="step === 'done'" class="card" role="status">
        <h2>削除が完了しました</h2>
        <p>アカウントと関連データの削除が完了しました。ご利用ありがとうございました。</p>
        <div class="actions">
          <RouterLink class="btn primary" to="/">トップへ戻る</RouterLink>
        </div>
      </section>

      <section v-else class="card">
        <h2>{{ step === 'credentials' ? '本人確認' : '削除の実行' }}</h2>
        <form name="account-deletion" method="post" novalidate @submit.prevent="step === 'credentials' ? requestCode() : executeDeletion()">
          <template v-if="step === 'credentials'">
            <label>
              ログインID
              <input v-model="userId" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
            <label>
              パスワード
              <input v-model="password" name="password" type="password" autocomplete="current-password" required />
            </label>
            <label>
              登録メールアドレス（登録していない場合は空欄）
              <input v-model="mailAddress" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" />
            </label>
            <p class="sub">
              パスワードと登録メールアドレスが合えば、登録メールへ6桁の確認コードを送ります。
              メールアドレスを登録していない既存アカウントは、空欄のまま進めてください。
            </p>
          </template>
          <template v-else>
            <p v-if="notice" class="notice" role="status">{{ notice }}</p>
            <label v-if="otpRequired">
              確認コード（6桁）
              <input
                v-model="code"
                name="one-time-code"
                inputmode="numeric"
                autocomplete="one-time-code"
                pattern="[0-9 -]{6,7}"
                maxlength="7"
                placeholder="123-456"
                required
              />
            </label>
            <p class="warn">
              「アカウントを削除する」を押すと、ログインID「{{ userId }}」のアカウントと
              関連データがすぐに削除され、元に戻せません。
            </p>
          </template>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <button
            class="btn"
            :class="{ primary: step === 'credentials', danger: step === 'otp' }"
            type="submit"
            :disabled="busy"
            :aria-busy="busy"
          >
            {{ busy ? '通信中…' : step === 'credentials' ? '確認コードを送る' : 'アカウントを削除する' }}
          </button>
          <div v-if="step === 'otp'" class="actions">
            <button
              v-if="otpRequired"
              class="btn"
              type="button"
              :disabled="busy || resendIn > 0"
              @click="requestCode"
            >
              {{ resendIn > 0 ? `コードを再送（あと${resendIn}秒）` : 'コードを再送' }}
            </button>
            <button class="btn" type="button" :disabled="busy" @click="back">戻る</button>
          </div>
        </form>
      </section>

      <p class="sub">
        パスワードが分からない場合は、先に
        <RouterLink to="/account">アカウント画面</RouterLink>
        でパスワード再設定をしてから、このページで削除してください。
        手続きできない場合は <a href="mailto:info@enoki.xyz">info@enoki.xyz</a> へ連絡してください。
      </p>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 案内標識の階層。削除実行だけ赤で、他は緑の標識板と罫線で示す */
.deletion-page {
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
  margin: 0 0 12px;
}
.lead {
  color: var(--sub);
  line-height: 1.8;
  margin: 0;
}
/* 手順は標識の行き先表示のように、現在地だけ緑地 */
.steps {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  list-style: none;
  margin: 20px 0 0;
  padding: 0;
}
.steps li {
  flex: 1 1 auto;
  text-align: center;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--sub);
  padding: 8px 10px;
  line-height: 1.4;
  font-size: 14px;
}
.steps li.current {
  background: var(--sign);
  border-color: var(--sign);
  color: var(--sign-text);
  font-weight: 700;
}
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 20px 0 4px;
  margin-top: 20px;
}
.card h2 {
  border-left: 6px solid var(--sign);
  padding-left: 10px;
  font-size: 17px;
  line-height: 1.4;
  margin: 0 0 12px;
}
.card h2:not(:first-child) {
  margin-top: 20px;
}
.card ul {
  color: var(--sub);
  line-height: 1.8;
  padding-left: 1.4em;
  margin: 0;
}
form {
  display: grid;
  gap: 14px;
}
label {
  margin: 0; /* 共通.card labelの余白と二重にしない */
  display: grid;
  gap: 6px;
  font-size: 14px;
  color: var(--sub);
  line-height: 1.6;
}
input {
  width: 100%;
  box-sizing: border-box;
  min-height: var(--tap);
  background: var(--bg2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  padding: 10px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.error {
  color: var(--text);
  border-left: 4px solid var(--danger);
  background: rgba(229, 72, 77, 0.12);
  padding: 10px 12px;
  margin: 0;
  line-height: 1.7;
}
.notice {
  color: var(--text);
  border-left: 4px solid var(--sign);
  background: rgba(11, 92, 70, 0.25);
  padding: 10px 12px;
  margin: 0;
  line-height: 1.7;
}
.warn {
  color: var(--text);
  border-left: 4px solid var(--danger);
  background: rgba(229, 72, 77, 0.12);
  padding: 10px 12px;
  line-height: 1.8;
}
.sub {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.8;
}
.btn.danger {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
  font-weight: 700;
}
</style>
