/**
 * プレイヤー履歴記録（走行距離・配送/タクシー受注）と
 * 統計・管理データ保持（アクセス統計・チャット履歴を消さない）の検証。
 * PHP/MySQL はこの環境で動かせないため、schema.sql と PHP 実装の
 * 対応関係・削除処理が無いこと・緯度経度変換が geo.ts と一致することを
 * 静的に確認する。
 * 使い方: node tools/test-player-history.ts
 */
import { readFileSync } from 'node:fs'
import { localToLonLat } from '../packages/shared/src/geo.ts'

let fail = 0
const check = (name: string, cond: boolean) => {
  console.log(`${cond ? 'ok' : 'NG'} ${name}`)
  if (!cond) fail++
}
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const schema = read('apps/account/database/schema.sql')
const economy = read('apps/account/src/EconomyTrait.php')
const access = read('apps/account/src/AccessTrait.php')
const chat = read('apps/account/src/ChatTrait.php')
const accountService = read('apps/account/src/AccountService.php')

// 緯度経度変換（PHP側の定数が geo.ts と同じ結果になる）
const phpLatLon = (x: number, z: number): [number, number] => [
  35.6795 - z / 110950,
  139.7625 + x / 90424.37455848884,
]
for (const [x, z] of [[0, 0], [1000, -2000], [-8500, 6400], [12345, -9876]] as const) {
  const [lon, lat] = localToLonLat(x, z)
  const [pLat, pLon] = phpLatLon(x, z)
  check(`緯度経度変換 x=${x} z=${z}`, Math.abs(lat - pLat) < 1e-9 && Math.abs(lon - pLon) < 1e-9)
}
check('PHPに変換定数がある', economy.includes('90424.37455848884') && economy.includes('localToLatLon'))

// schema.sql に新テーブル・新列がある（最新構造の正）
for (const name of [
  'player_distance_daily', 'isCompleted', 'pickupLat', 'pickupLon', 'dropoffLat', 'dropoffLon',
  'acceptedLat', 'acceptedLon', 'cancelledAt', 'finishedAt', 'jobId', 'acceptedAt',
]) {
  check(`schema.sql に ${name}`, schema.includes(name))
}
// 既存環境向けの自動追随（ensureEconomySchema）にも同じ列がある
for (const name of [
  'player_distance_daily', 'isCompleted', 'pickupLat', 'dropoffLon',
  'acceptedLat', 'cancelledAt', 'finishedAt',
]) {
  check(`EconomyTrait に ${name}`, economy.includes(name))
}

// 受注記録: 提示・受注・取消・完了で時刻と完了可否が残る
check('提示時に緯度経度を記録', economy.includes('pickupLat, pickupLon, dropoffLat, dropoffLon'))
check('受注時にプレイヤー位置の緯度経度を記録', economy.includes('acceptedLat = ?, acceptedLon = ?'))
check('取消時に cancelledAt / finishedAt', economy.includes("status = 'cancelled', cancelledAt = ?, finishedAt = ?"))
check('完了時に isCompleted / finishedAt', economy.includes("status = 'completed', isCompleted = 1"))
check('期限切れ時に finishedAt', economy.includes("status = 'expired', finishedAt = expiresAt"))
check('完了履歴にも緯度経度と jobId', economy.includes('INSERT INTO job_history (secretId, jobId'))

// 走行距離: 累計＋日別
check('日別走行距離へ積む', economy.includes('INSERT INTO player_distance_daily'))
check('日付は日本時間', economy.includes("gmdate('Y-m-d', $now + 9 * 3600)"))

// 統計・管理データは消さない（表示だけ従来期間に絞る）
check('アクセス統計の削除が無い', !access.includes('DELETE FROM access_sessions'))
check('チャット履歴の削除が無い', !chat.includes('DELETE FROM chat_messages') && !chat.includes('purgeChat'))
check('チャット表示は過去30日に絞る', chat.includes('CHAT_DISPLAY_DAYS = 30') && chat.includes('sentAt >= ?'))
check('アクセス集計は期間で絞る', access.includes('startedAt >= ?'))
check('schema.sql に保持期間削除の記述が無い', !schema.includes('保持期間（既定400日）を過ぎた行は'))
// 認証トークンの失効削除はセキュリティのため残す（統計・管理データではない）
check('トークン失効の削除は残る', accountService.includes('DELETE FROM user_accesstoken_list'))

// 管理一覧に走行距離と受注件数
check('管理一覧に odometerKm', accountService.includes('ps.odometerKm'))
check('管理一覧に受注/取消件数', accountService.includes('jobsAccepted') && accountService.includes('jobsCancelled'))

console.log(fail === 0 ? '全項目OK' : `${fail}件NG`)
process.exit(fail === 0 ? 0 : 1)
