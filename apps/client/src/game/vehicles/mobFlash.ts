/**
 * MOB のパッシング（クラクションと同時のヘッドライト点滅）の判定。
 * pattern はクラクションと同じ [点灯秒, 消灯秒, 点灯秒, ...]。
 */

/** 開始から elapsed 秒の時点で点灯しているか。パターン終了後は false */
export function mobFlashLit(pattern: number[], elapsed: number): boolean {
  let t = elapsed
  for (let i = 0; i < pattern.length; i++) {
    if (t < pattern[i]) return i % 2 === 0
    t -= pattern[i]
  }
  return false
}

/** パターンが終わっているか（開始から elapsed 秒） */
export function mobFlashDone(pattern: number[], elapsed: number): boolean {
  let total = 0
  for (const d of pattern) total += d
  return elapsed >= total
}

/**
 * MOB ヘッドライトの InstancedMesh を表示するか。
 * 昼間ライト消灯時でも、パッシング中の車が1台でもいれば表示する
 * （点灯していない車の分は行列を潰して出さない）。
 * setNight は毎フレーム traffic.update の後に呼ばれるため、ここで
 * パッシングを考慮しないと昼間のパッシングが上書きされて消える。
 */
export function mobHeadsVisible(lightsOn: boolean, flashCount: number, count: number): boolean {
  return (lightsOn || flashCount > 0) && count > 0
}
