<script setup lang="ts">
/**
 * オンラインアカウント（/account）。
 * プレイには登録・ログインが必須。コイン・購入済み車種・違反歴・免許証・
 * 配達履歴・クエスト進捗・名前/ナンバー/車種などはサーバーと自動同期され、
 * 別の端末でも続きから遊べる（実績はサーバー側が正で、端末側の書き換えでは変わらない）。
 */
import { onBeforeUnmount, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  account,
  accountApiBase,
  loginAccount,
  logoutAccount,
  pushState,
  registerAccount,
  registerMailForLogin,
  requestPasswordReset,
  resetPassword,
  verifyLoginCode,
} from '../game/account.ts'
import { delivery } from '../game/delivery.ts'
import { settings } from '../game/state.ts'
import SiteFooter from '../components/SiteFooter.vue'

const route = useRoute()
const router = useRouter()
/** ログイン後に戻る画面（プレイ画面などから来た場合） */
function afterAuth(): void {
  const redirect = route.query.redirect
  if (typeof redirect === 'string' && redirect.startsWith('/')) {
    void router.replace(redirect)
  }
}
const mode = ref<'login' | 'register' | 'reset'>(
  route.query.mode === 'register' || typeof route.query.invite === 'string' ? 'register' : 'login',
)
const userId = ref('')
const password = ref('')
const mailAddress = ref('')
const inviteCode = ref(typeof route.query.invite === 'string' ? route.query.invite.toUpperCase() : '')
const busy = ref(false)
const error = ref('')
/** ログインの段階: credentials=ID/パスワード、mail=メール未登録の既存アカウント、otp=6桁コード入力 */
const loginStep = ref<'credentials' | 'mail' | 'otp'>('credentials')
const code = ref('')
const newPassword = ref('')
const notice = ref('')
/** パスワード再設定の段階: request=コード送信、confirm=コード＋新パスワード入力 */
const resetStep = ref<'request' | 'confirm'>('request')
const mailHint = ref<string | null>(null)
/** コード再送までの残り秒数 */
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

function backToCredentials(): void {
  loginStep.value = 'credentials'
  code.value = ''
  error.value = ''
}

function validate(): string {
  if (!/^[A-Za-z0-9_.-]{3,64}$/.test(userId.value.trim())) {
    return 'ログインIDは半角英数字と _ . - の3〜64文字にしてください'
  }
  const needsPassword = mode.value === 'register' || loginStep.value !== 'otp'
  if (mode.value !== 'reset' && needsPassword && password.value.length < 8) {
    return 'パスワードは8文字以上にしてください'
  }
  const needsMail = mode.value === 'register' || mode.value === 'reset' || loginStep.value === 'mail'
  if (needsMail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailAddress.value.trim())) {
    return 'メールアドレスの形式が正しくありません'
  }
  const needsCode = (mode.value === 'login' && loginStep.value === 'otp') || (mode.value === 'reset' && resetStep.value === 'confirm')
  if (needsCode && code.value.replace(/[^0-9]/g, '').length !== 6) {
    return '確認コードは6桁で入力してください'
  }
  if (mode.value === 'reset' && resetStep.value === 'confirm' && newPassword.value.length < 8) {
    return '新しいパスワードは8文字以上にしてください'
  }
  return ''
}

async function submit(): Promise<void> {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  const problem = validate()
  if (problem) {
    error.value = problem
    return
  }
  busy.value = true
  try {
    if (mode.value === 'reset') {
      if (resetStep.value === 'request') {
        await requestPasswordReset(userId.value, mailAddress.value)
        resetStep.value = 'confirm'
        notice.value = '表示IDとメールアドレスが一致していれば、確認コードを送りました（10分間・1回のみ有効）。'
      } else {
        await resetPassword(userId.value, mailAddress.value, code.value, newPassword.value)
        mode.value = 'login'
        resetStep.value = 'request'
        loginStep.value = 'credentials'
        code.value = ''
        newPassword.value = ''
        password.value = ''
        notice.value = 'パスワードを変更しました。新しいパスワードでログインしてください。'
      }
    } else if (mode.value === 'register') {
      await registerAccount({
        userId: userId.value,
        password: password.value,
        mailAddress: mailAddress.value,
        inviteCode: inviteCode.value.trim() || undefined,
      })
      password.value = ''
      inviteCode.value = ''
      afterAuth()
    } else if (loginStep.value === 'credentials') {
      // 第1段階: パスワードが合うと登録メールへ6桁コードが送られる
      // （審査用アカウントだけはコードなしでここでログイン完了する）
      const step = await loginAccount(userId.value, password.value)
      if (step.loggedIn) {
        afterAuth()
        password.value = ''
        loginStep.value = 'credentials'
      } else if (step.needsMailAddress) {
        loginStep.value = 'mail'
      } else {
        mailHint.value = step.mailHint
        loginStep.value = 'otp'
        startResendCountdown(step.resendAfterSec)
      }
    } else if (loginStep.value === 'mail') {
      const step = await registerMailForLogin(userId.value, password.value, mailAddress.value)
      if (step.loggedIn) {
        afterAuth()
        password.value = ''
        loginStep.value = 'credentials'
      } else {
        mailHint.value = step.mailHint
        loginStep.value = 'otp'
        startResendCountdown(step.resendAfterSec)
      }
    } else {
      // 第2段階: 6桁コードが合って初めてログイン完了
      await verifyLoginCode(userId.value, password.value, code.value)
      afterAuth()
      password.value = ''
      code.value = ''
      loginStep.value = 'credentials'
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '失敗しました'
  } finally {
    busy.value = false
  }
}

async function resendCode(): Promise<void> {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    const step = await loginAccount(userId.value, password.value)
    mailHint.value = step.mailHint
    startResendCountdown(step.resendAfterSec)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'コードを再送できませんでした'
  } finally {
    busy.value = false
  }
}

async function logout(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await logoutAccount()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="account-page">
    <header class="bar">
      <RouterLink to="/" class="logo">
        <img src="/icons/icon-192.png" alt="" width="28" height="28" />
        <span>Kei Drive</span>
      </RouterLink>
      <RouterLink to="/play" class="btn primary">走りに行く</RouterLink>
    </header>

    <main>
      <h1>オンラインアカウント</h1>
      <p class="lead">
        プレイにはアカウント登録・ログインが必要です。コイン残高・購入済み車種・違反歴・
        免許証・配達履歴・クエスト進捗・プレイヤー名やナンバーがサーバーに保存され、
        別の端末でも続きから遊べます。
      </p>

      <section v-if="account.loggedIn && account.user" class="card">
        <h2>ログイン中</h2>
        <dl class="ledger">
          <div>
            <dt>ログインID</dt>
            <dd>
              <strong>{{ account.user.userId }}</strong>
              <span v-if="account.user.isAdmin" class="admin-badge">管理者</span>
            </dd>
          </div>
          <div><dt>プレイヤー名</dt><dd>{{ settings.playerName }}</dd></div>
          <div><dt>所持コイン</dt><dd>{{ delivery.coins.toLocaleString() }} コイン</dd></div>
          <div v-if="account.syncStatus"><dt>同期</dt><dd>{{ account.syncStatus }}</dd></div>
        </dl>
        <div class="actions">
          <RouterLink class="btn" :to="`/user/${account.user.userId}`">公開プロフィールを見る</RouterLink>
          <RouterLink class="btn" to="/invite">招待コード{{ account.user.inviteCode ? `（${account.user.inviteCode}）` : '' }}</RouterLink>
          <button type="button" class="btn" :disabled="busy" @click="pushState(true)">今すぐ同期</button>
          <button type="button" class="btn" :disabled="busy" @click="logout">ログアウト</button>
        </div>
        <p class="sub">
          公開プロフィール（/user/{{ account.user.userId }}）では、プレイヤー名・車・ナンバー・
          コイン・配達完了数・違反/事故件数などが誰でも見られます。メールアドレスは出ません。
        </p>
      </section>

      <section v-else class="card">
        <div class="tabs">
          <button type="button" :class="{ active: mode === 'login' }" :aria-pressed="mode === 'login'" @click="mode = 'login'">ログイン</button>
          <button type="button" :class="{ active: mode === 'register' }" :aria-pressed="mode === 'register'" @click="mode = 'register'">新規登録</button>
          <button type="button" :class="{ active: mode === 'reset' }" :aria-pressed="mode === 'reset'" @click="mode = 'reset'; resetStep = 'request'">パスワード再設定</button>
        </div>
        <form name="account" method="post" novalidate @submit.prevent="submit">
          <template v-if="mode === 'reset'">
            <label>
              ログインID
              <input v-model="userId" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
            <label>
              登録メールアドレス
              <input v-model="mailAddress" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
            <template v-if="resetStep === 'confirm'">
              <label>
                確認コード（6桁）
                <input v-model="code" name="one-time-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 -]{6,7}" maxlength="7" placeholder="123-456" required />
              </label>
              <label>
                新しいパスワード（8文字以上）
                <input v-model="newPassword" name="new-password" type="password" autocomplete="new-password" required />
              </label>
            </template>
          </template>

          <template v-else-if="mode === 'register' || loginStep === 'credentials'">
            <label>
              ログインID（半角英数字と _ . - の3〜64文字）
              <input v-model="userId" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
            <label>
              パスワード（8文字以上）
              <input v-model="password" name="password" type="password" :autocomplete="mode === 'register' ? 'new-password' : 'current-password'" required />
            </label>
            <label v-if="mode === 'register'">
              メールアドレス（必須。ログイン時に6桁コードを送ります）
              <input v-model="mailAddress" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
            <label v-if="mode === 'register'">
              招待コード（任意。入れると即時100,000コイン。登録から1ヶ月以内なら後からでも入れられます）
              <input
                v-model="inviteCode"
                name="invite-code"
                autocomplete="off"
                maxlength="10"
                autocapitalize="characters"
                autocorrect="off"
                spellcheck="false"
                placeholder="8文字のコード"
              />
            </label>
          </template>

          <template v-else-if="loginStep === 'mail'">
            <p class="sub">
              このアカウントにはメールアドレスが登録されていません。
              ログイン用の確認コードを送るため、メールアドレスを登録してください。
            </p>
            <label>
              メールアドレス
              <input v-model="mailAddress" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" required />
            </label>
          </template>

          <template v-else>
            <p class="sub">
              {{ mailHint ?? '登録メールアドレス' }} へ6桁の確認コードを送りました。
              メールに届いたコードを入力してください（10分間・1回のみ有効）。
            </p>
            <label>
              確認コード（6桁）
              <input
                v-model="code"
                inputmode="numeric"
                name="one-time-code"
                autocomplete="one-time-code"
                pattern="[0-9 -]{6,7}"
                maxlength="7"
                placeholder="123-456"
                required
              />
            </label>
          </template>

          <p v-if="mode === 'register'" class="sub">
            登録することで、<a href="https://enoki.xyz/terms" target="_blank" rel="noopener">利用規約</a>と
            <a href="https://enoki.xyz/privacy" target="_blank" rel="noopener">プライバシーポリシー</a>に同意したものとみなします。
          </p>
          <p v-if="notice" class="notice" role="status">{{ notice }}</p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="account.unavailable && loginStep === 'credentials'" class="sub">前回の接続: {{ account.unavailable }}</p>
          <button class="btn primary" type="submit" :disabled="busy" :aria-busy="busy">
            {{
              busy
                ? '通信中…'
                :
              mode === 'reset'
                ? resetStep === 'request'
                  ? '確認コードを送る'
                  : 'パスワードを変更する'
                : mode === 'register'
                  ? '登録してログイン'
                : loginStep === 'credentials'
                  ? '確認コードを送る'
                  : loginStep === 'mail'
                    ? 'メールを登録してコードを送る'
                    : 'ログイン'
            }}
          </button>
          <div v-if="mode === 'login' && loginStep !== 'credentials'" class="actions">
            <button
              v-if="loginStep === 'otp'"
              class="btn"
              type="button"
              :disabled="busy || resendIn > 0"
              @click="resendCode"
            >
              {{ resendIn > 0 ? `コードを再送（あと${resendIn}秒）` : 'コードを再送' }}
            </button>
            <button class="btn" type="button" :disabled="busy" @click="backToCredentials">戻る</button>
          </div>
        </form>
        <p class="sub">
          登録にメール認証はありませんが、ログイン時はパスワード入力後に登録メールへ
          6桁コードが送られ、入力が合って初めてログインできます。
          登録すると、この端末のデータ（コイン・車種・違反歴など）がアカウントへ移行されます。
          既にアカウントにデータがある場合は、ログイン時にサーバー側のデータがこの端末へ反映されます。
        </p>
      </section>

      <section class="procedures">
        <h2>手続き</h2>
        <RouterLink to="/account-deletion" class="signpost">
          <span>アカウントを削除する</span>
          <span class="signpost-sub">ログインしなくても手続きできます</span>
        </RouterLink>
        <p class="sub">アカウントAPI: {{ accountApiBase() }}</p>
      </section>
    </main>

    <SiteFooter />
  </div>
</template>

<style scoped>
/* 案内標識の階層: 見出しは緑の標識板、区切りは罫線、主操作だけ黄。
   均一な丸カードと影は使わない */
.account-page {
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
.card {
  background: transparent;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0;
  padding: 20px 0 4px;
  margin-top: 20px;
}
.card h2,
.procedures h2 {
  border-left: 6px solid var(--sign);
  padding-left: 10px;
  font-size: 17px;
  line-height: 1.4;
  margin: 0 0 14px;
}
/* 免許証の記載欄のような台帳行 */
.ledger {
  margin: 0;
  border-top: 1px solid var(--line);
}
.ledger > div {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
  padding: 10px 2px;
  border-bottom: 1px solid var(--line);
}
.ledger dt {
  color: var(--sub);
  font-size: 13px;
  flex: none;
}
.ledger dd {
  margin: 0;
  text-align: right;
  overflow-wrap: anywhere;
}
/* 標識の行き先切り替え: 選択中は緑地に白文字 */
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}
.tabs button {
  flex: 1 1 auto;
  min-height: var(--tap);
  background: transparent;
  color: var(--sub);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 8px 14px;
  cursor: pointer;
  line-height: 1.3;
}
.tabs button.active {
  background: var(--sign);
  border-color: var(--sign);
  color: var(--sign-text);
  font-weight: 700;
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
  margin-top: 16px;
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
.sub {
  color: var(--sub);
  font-size: 13px;
  line-height: 1.8;
}
.admin-badge {
  background: var(--accent);
  color: var(--accent-ink);
  border-radius: 2px;
  padding: 1px 8px;
  font-size: 12px;
  font-weight: 700;
  margin-left: 8px;
  white-space: nowrap;
}
/* 削除は目立たせすぎず、罫線の行き先表示として常時見つけられる場所に */
.procedures {
  border-top: 1px solid var(--line);
  padding-top: 20px;
  margin-top: 24px;
}
.signpost {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-height: var(--tap);
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text);
  text-decoration: none;
  line-height: 1.5;
}
.signpost:hover {
  border-color: var(--danger);
}
.signpost-sub {
  color: var(--sub);
  font-size: 13px;
}
</style>
