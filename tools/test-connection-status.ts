/**
 * 接続状態の切り分け（メンテナンス中／更新案内）の検証。
 *   node tools/test-connection-status.ts
 * サーバーへはつながず、判定関数だけをモック入力で確かめる。
 */
import { PROTOCOL_VERSION } from '../packages/shared/src/protocol.ts'
import {
  classifyClose,
  classifyHealth,
  maintenanceText,
  serverRequiresUpdate,
  updateGuidance,
  updateRequiredText,
} from '../apps/client/src/game/connectionStatus.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok: ${name}`)
  } else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

// /health: 稼働中（版数あり・なしの両方）
check('health 稼働中', classifyHealth(200, { ok: true, players: 3, vehicles: 21500, protocol: PROTOCOL_VERSION, minProtocol: 1 }).state === 'online')
check('health 旧サーバー（版数なし）も稼働中', classifyHealth(200, { ok: true, players: 0, vehicles: 21500 }).state === 'online')
// /health: HTTPエラーはメンテナンス中
check('health 502 はメンテナンス中', classifyHealth(502, { ok: false, error: 'x' }).state === 'maintenance')
check('health 503 はメンテナンス中', classifyHealth(503, { ok: false }).state === 'maintenance')
// /health: 規格が合わない場合は更新案内
check('health 426 は更新案内', classifyHealth(426, { protocol: 99, minProtocol: 99 }).state === 'update-required')
check(
  'health 最低対応版数が新しい場合は更新案内',
  classifyHealth(200, { ok: true, players: 0, vehicles: 0, protocol: PROTOCOL_VERSION + 1, minProtocol: PROTOCOL_VERSION + 1 }).state === 'update-required',
)
// /health: JSON でない本文は判定しない（開発サーバー等）
check('health 非JSONは判定しない', classifyHealth(200, null).state === 'unknown')

// welcome の版数判定
check('版数なし（旧サーバー）は更新不要', !serverRequiresUpdate(undefined, undefined))
check('最低対応版数が自分以下なら更新不要', !serverRequiresUpdate(PROTOCOL_VERSION, 1))
check('最低対応版数が自分より新しければ更新必要', serverRequiresUpdate(PROTOCOL_VERSION + 1, PROTOCOL_VERSION + 1))

// WebSocket 切断コードの切り分け
check('切断 1006（届かない）はメンテナンス中・再接続あり', classifyClose(1006, false).state === 'maintenance' && classifyClose(1006, false).retry)
check('切断 1001（サーバー再起動）はメンテナンス中・再接続あり', classifyClose(1001, true).state === 'maintenance' && classifyClose(1001, true).retry)
check('切断 4006 は更新案内・再接続なし', classifyClose(4006, false).state === 'update-required' && !classifyClose(4006, false).retry)
check('切断 4003 はログイン必須・再接続なし', classifyClose(4003, false).state === 'login-required' && !classifyClose(4003, false).retry)
check('切断 4001 は管理者切断・再接続なし', classifyClose(4001, true).state === 'kicked' && !classifyClose(4001, true).retry)

// 表示文: 形態ごとの更新方法
check('メンテナンス中文に理由と再接続が入る', maintenanceText('サーバーに接続できません').includes('メンテナンス中') && maintenanceText('x').includes('再接続'))
check('ブラウザ版の更新案内は再読み込み', updateGuidance('browser').includes('再読み込み'))
check('スマホアプリ版の更新案内はアプリ更新', updateGuidance('mobile-app').includes('アプリを最新版'))
check('Windows版の更新案内はインストーラー', updateGuidance('windows-app').includes('インストーラー'))
check('更新案内文に版数が入る', updateRequiredText('browser', 2, 2).includes('版数2'))

if (failures > 0) {
  console.error(`${failures} 件失敗`)
  process.exit(1)
}
console.log('すべて合格')
