/**
 * 自動運転のカーブ速度と追い越し開始の計画。
 *
 * カーブ: 以前は横加速度2.4m/s²固定で、曲率は10m刻みの向きの変化から
 * 測っていた。OSMの道路は折れ線なので、滑らかなカーブでも頂点で向きが
 * 一気に変わり、曲率が実際より何倍も大きく出て速度を落としすぎていた
 * （半径200m・頂点間隔25mのカーブで、真の曲率0.005に対し最大0.0125と
 * なり、許容速度が時速79km/h相当のところ約50km/hまで落ちていた）。
 * ここでは曲率を速度に応じた窓（30〜64m）の向きの変化で平滑化し、
 * 横加速度も首都高・速度制限無視のときは実走に近い値まで上げる。
 *
 * 追い越し: 以前は前車との車間が最大65mを切ってから判定を始めていたが、
 * 判定の確認1秒＋ウィンカー3秒＋横移動で移り切るまで約8秒かかるため、
 * 速度差が大きいと必ず前車に追いついて減速してから追い越す形になっていた。
 * ここでは「移り切るまでの間に詰まる分」を速度差から見込んで開始距離を
 * 決め、減速する前にウィンカーを出して移り始められるようにする。
 */
import { followGapTarget } from './followGap.ts'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * カーブで許す横加速度（m/s²）。
 * 通常は快適寄り、首都高は流れに合わせて少し高く、
 * 速度制限を無視するときは実走の速いドライバー程度まで上げる
 * （タイヤの限界はこれよりずっと上なので、車両側が破綻する値ではない）。
 */
export function latAccelLimit(motorway: boolean, ignoreSpeedLimit: boolean): number {
  if (ignoreSpeedLimit) return motorway ? 4.8 : 3.8
  return motorway ? 3.6 : 3.0
}

/** 曲率を平滑化する窓の長さ（m）。速いほど長く取り、折れ線の頂点の跳ねを均す */
export function curveWindowM(speed: number): number {
  return clamp(24 + Math.abs(speed) * 0.9, 30, 64)
}

/** 窓の両端の向きの変化（rad）から平滑化した曲率（1/m）を求める */
export function smoothedCurvature(angleRad: number, windowM: number): number {
  return Math.abs(angleRad) / Math.max(1, windowM)
}

/** 曲率 kappa のカーブで横加速度 latAccel を超えない速度（m/s） */
export function curveSpeedLimit(kappa: number, latAccel: number): number {
  if (kappa <= 0) return Infinity
  return Math.sqrt(latAccel / kappa)
}

/**
 * 追い越し判定で「出したい速度」（m/s）。
 * 速度制限を無視するときは巡航速度+15km/hの頭打ちがないので、
 * 巡航速度に12m/s（約43km/h）上乗せした速度か、今出ている速度の
 * 高い方を基準にする（制限60km/hの首都高で時速90km/hの前車を
 * 「巡航より速いから」と追い越さずに追従し続けないため）。
 */
export function desiredCruiseSpeed(
  cruise: number,
  ignoreSpeedLimit: boolean,
  currentSpeed: number,
): number {
  if (!ignoreSpeedLimit) return cruise
  return Math.max(cruise + 12, clamp(currentSpeed, 0, 50))
}

/** 追い越しの判定が続くことを確認する時間（秒） */
export const OVERTAKE_CONFIRM_SEC = 0.3
/** ウィンカーを出してから移り始めるまでの時間（秒） */
export const OVERTAKE_INDICATOR_SEC = 3
/** 移り始めてから前車の横を抜けられる横位置までの時間の目安（秒） */
export const OVERTAKE_LATERAL_CLEAR_SEC = 2.2
/**
 * 開始距離の見込み時間（秒）。確認＋ウィンカー＋横移動に余裕を足したもので、
 * この間に速度差で詰まる分だけ手前から判定を始める。
 */
export const OVERTAKE_PLAN_SEC =
  OVERTAKE_CONFIRM_SEC + OVERTAKE_INDICATOR_SEC + OVERTAKE_LATERAL_CLEAR_SEC + 1.5

/**
 * 追い越し判定を始める車間（m）。
 * 移り切る頃にちょうど1秒車間＋余裕が残る距離で、前車が止まっている
 * 場合でも最低限の距離は取る。検出範囲（190m）を超えないよう頭打ちする。
 */
export function overtakeTriggerGap(egoSpeed: number, leadSpeed: number): number {
  const closing = Math.max(0, egoSpeed - Math.max(0, leadSpeed))
  const gap = followGapTarget(leadSpeed) + closing * OVERTAKE_PLAN_SEC + 10
  return clamp(gap, 32, 175)
}
