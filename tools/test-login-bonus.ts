/**
 * ログインボーナス（日本時間で1日1回500コイン・サーバーDBを正として
 * 二重付与防止・受け取り表示）の検証。
 * PHP/MySQL はこの環境で動かせないため、schema.sql と PHP 実装・
 * クライアント表示の対応関係を静的に確認する。
 * 使い方: node tools/test-login-bonus.ts
 */
import { readFileSync } from 'node:fs'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const schema = read('apps/account/database/schema.sql')
const economy = read('apps/account/src/EconomyTrait.php')
const index = read('apps/account/public/index.php')
const accountTs = read('apps/client/src/game/account.ts')
const appVue = read('apps/client/src/App.vue')
const devDoc = read('docs/development.md')

// 付与額と日付の決め方（サーバー時刻を日本時間に直す）
check('付与額は500コイン', economy.includes('LOGIN_BONUS_COINS = 500'))
check('日付はサーバー時刻の日本時間', economy.includes("gmdate('Y-m-d', time() + 9 * 3600)"))
check('claimLoginBonus がある', economy.includes('function claimLoginBonus'))

// 二重付与防止（台帳の冪等キー＝日本時間の日付）
check('冪等キーは login-bonus:日付', economy.includes("'login-bonus:' . $day"))
check('台帳経由で付与する', economy.includes('applyCoinDelta(') && economy.includes("'login-bonus',"))
check('台帳に一意キーがある', schema.includes('UNIQUE KEY uq_ledger_key (secretId, idempotencyKey)'))
check('schema.sql にログインボーナスの説明', schema.includes('login-bonus:YYYY-MM-DD'))
check('同時初回の一意キー競合は付与済み扱い', economy.includes("'23000'"))
check('付与済みのときは現在残高を返す', economy.includes("SELECT coins FROM player_state WHERE secretId = ?"))
check('累計獲得にも積む', economy.includes("'login-bonus:' . $day,\n                self::LOGIN_BONUS_COINS,"))

// API（要ログインの経路にあること）
check('POST /me/login-bonus がある', index.includes("'/me/login-bonus'") && index.includes('claimLoginBonus($secretId)'))
check(
  'ログイン必須の後ろにある',
  index.indexOf("'/me/login-bonus'") > index.indexOf('ログインが必要です'),
)

// クライアント（その日最初に開いたときに呼ぶ）
check('claimLoginBonus がある', accountTs.includes('export async function claimLoginBonus'))
check('API を呼ぶ', accountTs.includes("api('/me/login-bonus'"))
check('ログイン直後に呼ぶ', accountTs.includes('await initialSync()\n  startAutoSync()\n  void claimLoginBonus()\n}\n\nexport async function registerAccount'))
check('起動時のログイン復元でも呼ぶ', accountTs.split('void claimLoginBonus()').length >= 4)
check('開いたまま日付が変わっても呼ぶ', accountTs.includes('// 開いたまま日本時間の日付が変わったら'))
check('残高へ反映する', accountTs.includes('setCoins(Number(data.coins) + pendingCoinDelta)'))
check('失敗してもログインを止めず再試行する', accountTs.includes('loginBonusNextTry = Date.now() + 5 * 60_000'))

// 受け取り表示（全画面共通バナー・閉じられる・自動で消える）
check('バナーに付与額と残高', appVue.includes('ログインボーナス') && appVue.includes('account.loginBonus.coins') && appVue.includes('account.loginBonus.balance'))
check('バナーを閉じられる', appVue.includes('dismissLoginBonus'))
check('10秒で自動で消える', accountTs.includes('account.loginBonus = null\n      }, 10_000)'))
check('付与されたときだけ出す', accountTs.includes('data.granted === true'))

// ドキュメント
check('docs/development.md に仕様', devDoc.includes('**ログインボーナス（2026-12-18）**') && devDoc.includes('POST /me/login-bonus'))

console.log(fail === 0 ? '\n全項目OK' : `\n${fail}件NG`)
process.exit(fail === 0 ? 0 : 1)
