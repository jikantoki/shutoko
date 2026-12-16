/**
 * GTAO の乗算ブレンド方式（useDirectGtaoBlend）の検証。
 * 被写界深度がない画質（高など）で入力へ直接乗算すると、深度として
 * 読んだ深度ステンシルテクスチャが付いたままの描画先へ描く
 * フィードバック状態になり、路面だけ真っ黒になった（2026-12-17）。
 * 直接乗算は被写界深度がある最高画質だけに限ることを確認する。
 *
 * 使い方: node tools/test-gtao-blend.ts
 */
import { QUALITY, sanitizeQuality, useDirectGtaoBlend } from '../apps/client/src/game/quality.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// プリセット: 直接乗算は最高だけ（高はコピー＋別描画先へのブレンド）
assert(useDirectGtaoBlend(QUALITY.ultra) === true, '最高画質は直接乗算')
assert(useDirectGtaoBlend(QUALITY.high) === false, '高画質は直接乗算しない（路面が真っ黒になる不具合の再発防止）')
assert(useDirectGtaoBlend(QUALITY.mid) === false, '中画質は直接乗算しない（GTAO自体なし）')
assert(useDirectGtaoBlend(QUALITY.low) === false, '低画質は直接乗算しない（GTAO自体なし）')

// カスタム: GTAO＋ブルーム＋被写界深度（postFx 3）が揃ったときだけ直接乗算
const custom = (over: Record<string, unknown>) => sanitizeQuality({ ...QUALITY.high, ...over })
assert(useDirectGtaoBlend(custom({ postFx: 3 })) === true, 'カスタムでpostFx 3なら直接乗算')
assert(useDirectGtaoBlend(custom({ postFx: 2 })) === false, 'カスタムでpostFx 2なら直接乗算しない')
assert(useDirectGtaoBlend(custom({ postFx: 3, ao: false })) === false, 'GTAOなしでは直接乗算しない')
assert(useDirectGtaoBlend(custom({ postFx: 3, bloom: false })) === false, 'ブルームなし（軽量経路）では直接乗算しない')

console.log('全て合格')
