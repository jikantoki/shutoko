/**
 * MOB の描画 LOD 切り替えと接地影の判定（純粋関数。TrafficRenderer から使う）。
 *
 * 切り替えはすべてヒステリシス付き: 境界付近を行き来する車が毎フレーム
 * 詳細⇔簡略・ナンバー有⇔無を繰り返してちらつかないように、入る距離と
 * 出る距離を分ける。クロスフェードは詳細・簡略の両方を同時に描く必要が
 * あり、境界の車が多い繁華街では三角形と描画命令がその分増えるため
 * 採用しない（docs/r4-muse42.md）。
 */

/** これより遠い MOB は簡略モデル（LOD）でまとめて描く（m） */
export const FAR_LOD_M = 110
/** 簡略モデルとの切り替えの遊び（m）。105m 未満で詳細へ、115m 超で簡略へ */
export const FAR_LOD_SLACK_M = 5
/** ナンバーを付ける距離（m）。67m 未満で付け、73m 超で外す */
export const PLATE_DISTANCE = 70
export const PLATE_SLACK_M = 3

/** 簡略モデルかどうかを前フレームの状態から決める（d2 = 距離の2乗） */
export function nextFarState(prevFar: boolean, d2: number): boolean {
  const m = prevFar ? FAR_LOD_M - FAR_LOD_SLACK_M : FAR_LOD_M + FAR_LOD_SLACK_M
  return d2 > m * m
}

/** ナンバーを付けるかどうかを前フレームの状態から決める（d2 = 距離の2乗） */
export function nextPlateState(prevOn: boolean, d2: number): boolean {
  const m = prevOn ? PLATE_DISTANCE + PLATE_SLACK_M : PLATE_DISTANCE - PLATE_SLACK_M
  return d2 < m * m
}

/**
 * 接地影（車体の真下の楕円の暗がり）の濃さ。
 *
 * 低・中画質は太陽の影マップ自体が無効（quality.ts の shadows=false）で、
 * MOB が路面から浮いて見える。高・最高では影マップの影と重なるため、
 * 車体の真下だけに絞った薄い暗がりにして二重影に見せない。
 * 夜は街灯・ヘッドライトの光だまりの中で接地感だけを残すので少し薄く、
 * トンネル内は周囲が暗く影が目立たないのでさらに薄くする。
 * 遠くでは数ピクセル以下になるため 140m から 260m でフェードアウトし、
 * 描画とオーバードローを省く（0 なら描かない）。
 */
export function contactShadowAlpha(dist: number, night: number, tunnel: boolean, bicycle: boolean): number {
  if (dist >= 260) return 0
  const fade = dist <= 140 ? 1 : 1 - (dist - 140) / 120
  const base = 0.42 - 0.12 * Math.min(Math.max(night, 0), 1)
  return base * fade * (tunnel ? 0.55 : 1) * (bicycle ? 0.6 : 1)
}

/** 接地影の楕円の大きさ（車の全長・全幅に対する倍率）。真下に絞り、横だけ少し広げる */
export function contactShadowScale(length: number, width: number): { x: number; z: number } {
  return { x: length * 1.02, z: width * 1.25 }
}
