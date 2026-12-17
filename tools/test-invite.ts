/**
 * 招待コード（全アカウント8文字・新規即時10万・100kmで招待側20万・
 * 登録から1ヶ月以内の後入力・使ってくれた人の一覧）と
 * 車両価格30,000コイン、管理者登録の撤廃の検証。
 * PHP/MySQL はこの環境で動かせないため、schema.sql と PHP 実装・
 * クライアント表示の対応関係を静的に確認する。
 * 使い方: node tools/test-invite.ts
 */
import { readFileSync } from 'node:fs'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const schema = read('apps/account/database/schema.sql')
const invite = read('apps/account/src/InviteTrait.php')
const economy = read('apps/account/src/EconomyTrait.php')
const service = read('apps/account/src/AccountService.php')
const index = read('apps/account/public/index.php')
const accountTs = read('apps/client/src/game/account.ts')
const deliveryTs = read('apps/client/src/game/delivery.ts')
const accountPage = read('apps/client/src/pages/AccountPage.vue')
const homePage = read('apps/client/src/pages/HomePage.vue')
const playPage = read('apps/client/src/pages/PlayPage.vue')
const invitePage = read('apps/client/src/pages/InvitePage.vue')
const inviteDialog = read('apps/client/src/components/InviteDialog.vue')
const router = read('apps/client/src/router.ts')

// DB構造（schema.sql が最新構造の正）
check('schema.sql に inviteCode 列と一意キー', schema.includes('inviteCode VARCHAR(8)') && schema.includes('uq_user_invite_code'))
check('schema.sql に invite_redemptions', schema.includes('CREATE TABLE IF NOT EXISTS invite_redemptions'))
for (const col of ['inviteeSecretId', 'inviterSecretId', 'redeemedAt', 'inviteeBonusCoins', 'inviterBonusCoins', 'inviterBonusPaidAt']) {
  check(`schema.sql に ${col}`, schema.includes(col))
}
// 既存環境向けの自動追随＋既存アカウントへの発行
check('ensureEconomySchema が invite_redemptions を作る', economy.includes('CREATE TABLE IF NOT EXISTS invite_redemptions'))
check('ensureEconomySchema が inviteCode 列を足す', economy.includes('ALTER TABLE user_list ADD COLUMN inviteCode'))
check('既存アカウントへコードを発行する', economy.includes('generateInviteCode()') && economy.includes('inviteCode IS NULL'))

// コードの形と特典額
check('招待コードは8文字', invite.includes('INVITE_CODE_LENGTH = 8'))
check('紛らわしい文字を除く', invite.includes("'ABCDEFGHJKMNPQRSTUVWXYZ23456789'"))
check('新規側は即時10万コイン', invite.includes('INVITE_INVITEE_BONUS = 100000'))
check('招待側は20万コイン', invite.includes('INVITE_INVITER_BONUS = 200000'))
check('招待側の条件は累計100km', invite.includes('INVITE_INVITER_TARGET_KM = 100.0'))
check('走行進捗の更新で100km判定', economy.includes('payInviterBonusIfReached($secretId, $odo)'))
check('付与は台帳の冪等キーで1回だけ', invite.includes("'invite-inviter:' . $inviteeSecretId") && invite.includes("'invite-invitee:' . $secretId"))

// 登録時・後入力の規則
check('登録時に招待コードを受け取る', service.includes('string $inviteCode') && index.includes("$body['inviteCode']"))
check('登録前に招待コードを検証する', service.includes('$this->inviteOwner($inviteCode)'))
check('登録と同時に新規側へ付与する', service.includes('1000 + ($inviter !== null ? self::INVITE_INVITEE_BONUS : 0)'))
check('新規アカウントにも自分のコードを発行する', service.includes('$ownInviteCode = $this->generateInviteCode()'))
check('後入力は登録から1ヶ月以内', invite.includes('inviteRedeemDeadline') && invite.includes('登録から1ヶ月以内'))
check('自分のコードは使えない', invite.includes('自分の招待コードは使えません'))
check('使えるのは1回だけ', invite.includes('招待コードは既に使っています'))
check('既に100km走っていれば使用時に招待側も判定', invite.includes('payInviterBonusIfReached($secretId, (float)'))

// API と一覧（メール・内部IDを出さない）
check('GET /me/invite がある', index.includes("'/me/invite'"))
check('POST /me/invite/redeem がある', index.includes("'/me/invite/redeem'"))
check('一覧は所有者の分だけ', invite.includes('WHERE r.inviterSecretId = ?'))
const inviteInfoBody = invite.slice(invite.indexOf('function inviteInfo'), invite.indexOf('function redeemInvite'))
check('一覧にメール・secretId を出さない', !inviteInfoBody.includes('mailAddress') && !inviteInfoBody.includes("'secretId' =>"))

// 管理者登録の撤廃
for (const [name, text] of [
  ['AccountService', service], ['index.php', index], ['account.ts', accountTs], ['AccountPage', accountPage],
] as const) {
  check(`${name} に adminKey が無い`, !text.includes('adminKey'))
}
check('登録画面は招待コード欄', accountPage.includes('招待コード（任意') && !accountPage.includes('管理者登録キー'))
check('招待リンクで登録画面にコードが入る', accountPage.includes('route.query.invite') && accountTs.includes('mode=register&invite='))

// 画面（トップ・プレイのダイアログ、招待ページ、共有ボタン）
check('トップから招待ダイアログを開ける', homePage.includes('InviteDialog') && homePage.includes('inviteOpen = true'))
check('プレイ画面から招待ダイアログを開ける', playPage.includes('InviteDialog') && playPage.includes('>招待</button>'))
check('ダイアログに共有ボタン', inviteDialog.includes('共有する') && inviteDialog.includes('navigator.share'))
check('招待ページに共有ボタンと一覧', invitePage.includes('共有する') && invitePage.includes('あなたのコードを使ってくれた人'))
check('/invite はログイン必須', router.includes("path: '/invite'") && router.includes("'/invite']"))
check('ダイアログでも後入力できる', inviteDialog.includes('redeemInviteCode'))

// 車両価格（クライアントとサーバーで一致）
check('サーバーの車両価格は30,000', economy.includes('CAR_PRICE = 30000'))
check('クライアントの車両価格は30,000', deliveryTs.includes('CAR_PRICE = 30000'))
check('トップの説明も30,000', homePage.includes('1車種30,000コイン'))

console.log(fail === 0 ? '\n全項目OK' : `\n${fail}件NG`)
process.exit(fail === 0 ? 0 : 1)
