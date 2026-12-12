/**
 * サーバー抜き打ちイベントの表示状態。
 * サーバーが30分に1回開催し、10分以内に半径100mへ一瞬でも入れば報酬コインが付く。
 * 期間中に地図ジャンプをしたプレイヤーは対象外（サーバー側でも判定する）。
 * オフラインでは開催されない。
 */
import { reactive } from 'vue'
import type { ServerEvent } from '@shutoko/shared'

export const serverEvent = reactive({
  /** 開催中のイベント（なければ null） */
  current: null as ServerEvent | null,
  /** 終了までの残り秒（Game.ts が毎フレーム更新する） */
  remainSec: 0,
  /** 現在地からイベント地点までの直線距離（m、表示用） */
  distM: 0,
  /** 自分が達成済みか */
  achieved: false,
  /** 期間中にジャンプして対象外になったか */
  jumped: false,
  /** イベント地点の住所（例: 東京都千代田区丸の内一丁目。引けなければ空） */
  address: '',
})

/** イベント通知を受けたとき（開催・途中参加） */
export function setServerEvent(event: ServerEvent, achieved = false, jumped = false): void {
  serverEvent.current = event
  serverEvent.remainSec = event.remainSec
  serverEvent.achieved = achieved
  serverEvent.jumped = jumped
  serverEvent.address = ''
}

export function clearServerEvent(): void {
  serverEvent.current = null
  serverEvent.remainSec = 0
  serverEvent.achieved = false
  serverEvent.jumped = false
  serverEvent.address = ''
}
