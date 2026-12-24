/**
 * 自動運転の前車追従で目標にする車間。
 *
 * 以前は速度によらず前車の後ろ2.5mを目標にしていたため、60km/hでも
 * 車間は約0.15秒分しかなく、近すぎて見えた。ここでは前車の速度×1秒
 * （1秒車間）を目標にし、停車時は5mを空ける。最低車間を5mにしておくことで、
 * 前車が止まる直前に目標車間が跳ね上がらず、5m空けた位置で滑らかに止まれる
 * （止まってからでは後退しない自動運転は車間を開け直せないため）。
 *
 * 目標車間は自車ではなく前車の速度で決める。定常追従では自車と前車が
 * 同じ速度になるので車間はちょうど1秒分になり、割り込み等で詰まった
 * ときは目標速度が前車より下がって車間を開け直せる（自車速度で決めると、
 * 詰まったまま同じ速度で走り続けて開け直せない）。
 */

/** 目標にする車間時間（秒）。車間距離 = 前車の速度 × この秒数 */
export const FOLLOW_HEADWAY_SEC = 1.0
/** 停車時の車間（m）。前車の後端から自車の前端まで。低速時もこれを下回らない */
export const FOLLOW_MIN_GAP_M = 5.0

/** 前車の速度（m/s）に対する目標車間（m） */
export function followGapTarget(leadSpeed: number): number {
  return Math.max(FOLLOW_MIN_GAP_M, Math.max(0, leadSpeed) * FOLLOW_HEADWAY_SEC)
}

/**
 * 車間 gap（m）・前車速度 leadSpeed（m/s）のときに出してよい速度（m/s）。
 * 目標車間の位置で前車と同じ速度になるよう、快適な減速度 decel（m/s²）で
 * 手前から落とす速度プロファイル。車間が目標より狭いときは前車より
 * 遅い速度を返し、車間を開け直す。
 */
export function followSpeedLimit(gap: number, leadSpeed: number, decel: number): number {
  const vLead = Math.max(0, leadSpeed)
  const excess = gap - followGapTarget(vLead)
  return Math.sqrt(Math.max(0, vLead * vLead + 2 * decel * excess))
}

/** 止まる直前にブレーキを抜き始めるまでの時間の目安（秒。大きいほど手前から緩める） */
const STOP_EASE_SEC = 0.9

/**
 * 止まる位置までの残り dist（m）で出してよい速度（m/s）。
 *
 * 遠くでは一定の減速度 decel の式（√(2ad)）と同じで、止まる直前は残り距離に比例して
 * 落ちる形へなめらかにつながる。一定の減速度のまま止まると最後に「カックン」となり、
 * 以前は残り14mで別の式（残り距離×0.4）へ切り替えていたため、そこで目標が一段落ちて
 * 強いブレーキを踏んでいた
 */
export function stopSpeedLimit(dist: number, decel: number): number {
  if (dist <= 0) return 0
  const lead = decel * STOP_EASE_SEC
  return Math.sqrt(lead * lead + 2 * decel * dist) - lead
}
