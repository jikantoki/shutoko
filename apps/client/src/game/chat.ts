/**
 * 全プレイヤー向けテキストチャットの状態（入力欄の開閉と送信クールダウン）。
 *
 * - プレイ中に「/」キーで入力欄を開き、Enter で送信、Esc でキャンセルする
 * - 1回5コイン（delivery.ts の CHAT_FEE）で、送信後は60秒送れない
 *   （shared の CHAT_COOLDOWN_SEC。サーバー側でも同じ間隔で制限する）
 * - 入力中は運転入力を通さない（Input.ts と Game.ts が chat.open を見る）
 * - 届いたメッセージは違反チャットと同じ左下の場所に60秒出す
 *   （事故・違反が連発しても押し出されない。violations.ts）
 */
import { reactive } from 'vue'
import { CHAT_COOLDOWN_SEC } from '@shutoko/shared'

export const chat = reactive({
  /** テキスト入力欄を開いているか */
  open: false,
  /** チャット履歴ダイアログを開いているか（表示中は運転入力を通さない） */
  historyOpen: false,
  /** 次に送信できるまでの残り（秒。0 なら送信できる。表示用に整数で持つ） */
  cooldownRemainSec: 0,
})

let cooldownUntilMs = 0

/** 送信したのでクールダウンを始める */
export function startChatCooldown(): void {
  cooldownUntilMs = Date.now() + CHAT_COOLDOWN_SEC * 1000
  chat.cooldownRemainSec = CHAT_COOLDOWN_SEC
}

/** クールダウンの残り表示を更新する（Game のループから毎フレーム呼ぶ） */
export function updateChatCooldown(): void {
  const remain = Math.max(0, Math.ceil((cooldownUntilMs - Date.now()) / 1000))
  if (remain !== chat.cooldownRemainSec) chat.cooldownRemainSec = remain
}

/** クールダウン終了時刻（epoch ms。地域再読み込みをまたぐ保存用。0 = なし） */
export function chatCooldownUntilMs(): number {
  return cooldownUntilMs > Date.now() ? cooldownUntilMs : 0
}

/** 保存しておいたクールダウンを引き継ぐ（サーバー側でも同じ間隔で制限される） */
export function restoreChatCooldown(untilMs: number): void {
  if (!Number.isFinite(untilMs) || untilMs <= Date.now()) return
  // 壊れた保存で長時間送れなくならないよう、通常のクールダウン長で頭打ちにする
  cooldownUntilMs = Math.min(untilMs, Date.now() + CHAT_COOLDOWN_SEC * 1000)
  updateChatCooldown()
}
