/**
 * 動的シャドウの安定化（純粋関数、割り当てなし）。
 *
 * - Texel Snapping: 影カメラの中心（注視点）を光源座標系の
 *   シャドウマップ1テクセル格子へ丸める。プレイヤーが少し動くたびに
 *   影の縁がテクセル単位で泳ぐ（ちらつき）のを防ぐ。
 * - 更新要否: 太陽・月の角度変化と、丸めた注視点の移動量から決める。
 *   止まっていて太陽もほぼ動いていないフレームでは影マップを
 *   再描画せず、動いているときは間隔設定によらず追いつく。
 * - 低い太陽高度では影が長く伸びるぶん、影カメラの範囲を段階的に
 *   広げて範囲外で影が切れるのを和らげる（解像度は上げない）。
 */

export interface Vec3Like {
  x: number
  y: number
  z: number
}

/** 影マップ1テクセルが地面で占める大きさ（m） */
export function shadowTexelSize(radius: number, mapSize: number): number {
  return (radius * 2) / Math.max(1, mapSize)
}

/**
 * 太陽高度に応じた影カメラ半径の倍率（1〜1.5、0.1刻みに量子化）。
 * 連続に変えるとテクセル大きさが毎フレーム変わって影が泳ぐため、
 * 段階で切り替える。呼び出し側でヒステリシスを付けること。
 */
export function shadowRadiusScale(sunElevationDeg: number): number {
  const t = Math.min(1, Math.max(0, (25 - sunElevationDeg) / 20))
  const scale = 1 + 0.5 * t * t
  return Math.round(scale * 10) / 10
}

/**
 * 注視点を光源座標系のテクセル格子へ丸める。
 * lightDir は光源の方向（地面から太陽・月へ向かう単位ベクトル）。
 * 結果は outTarget（丸めた注視点）と outPosition（光源位置）へ書く。
 * distance は注視点から光源までの距離。
 */
export function snapShadowCamera(
  focus: Vec3Like,
  lightDir: Vec3Like,
  texel: number,
  distance: number,
  outTarget: Vec3Like,
  outPosition: Vec3Like,
): void {
  // 光源座標系の基底（right, up, lightDir）。lightDir がほぼ真上のときは
  // 参照軸を切り替えて基底が反転しないようにする
  const refX = Math.abs(lightDir.y) > 0.95 ? 1 : 0
  const refY = Math.abs(lightDir.y) > 0.95 ? 0 : 1
  // right = normalize(cross(ref, lightDir))
  let rx = refY * lightDir.z - 0 * lightDir.y
  let ry = 0 * lightDir.x - refX * lightDir.z
  let rz = refX * lightDir.y - refY * lightDir.x
  const rl = Math.hypot(rx, ry, rz) || 1
  rx /= rl
  ry /= rl
  rz /= rl
  // up = cross(lightDir, right)
  const ux = lightDir.y * rz - lightDir.z * ry
  const uy = lightDir.z * rx - lightDir.x * rz
  const uz = lightDir.x * ry - lightDir.y * rx

  const px = focus.x * rx + focus.y * ry + focus.z * rz
  const py = focus.x * ux + focus.y * uy + focus.z * uz
  const pz = focus.x * lightDir.x + focus.y * lightDir.y + focus.z * lightDir.z
  const snappedX = Math.round(px / texel) * texel
  const snappedY = Math.round(py / texel) * texel

  outTarget.x = rx * snappedX + ux * snappedY + lightDir.x * pz
  outTarget.y = ry * snappedX + uy * snappedY + lightDir.y * pz
  outTarget.z = rz * snappedX + uz * snappedY + lightDir.z * pz
  outPosition.x = outTarget.x + lightDir.x * distance
  outPosition.y = outTarget.y + lightDir.y * distance
  outPosition.z = outTarget.z + lightDir.z * distance
}

export interface ShadowUpdateState {
  /** 前回影マップを描いたときの光源方向 */
  dirX: number
  dirY: number
  dirZ: number
  /** 前回描いたときの丸めた注視点 */
  targetX: number
  targetY: number
  targetZ: number
  /** 前回描いたときの影の強さ */
  strength: number
  /** 前回描いたフレーム番号（-1 = まだ描いていない） */
  frame: number
}

export function createShadowUpdateState(): ShadowUpdateState {
  return { dirX: 0, dirY: 1, dirZ: 0, targetX: 0, targetY: 0, targetZ: 0, strength: -1, frame: -1 }
}

/**
 * 影マップを描き直すべきか。
 * - 光源方向が「半径の端で影が半テクセル動く角度」以上変わった
 * - 丸めた注視点が半テクセル以上動いた（高速走行・ジャンプ）
 * - 影の強さが大きく変わった（日没・曇り始め。濃さ自体は光量で変わるが、
 *   影が消える/現れる境目では描き直して古い影を残さない）
 * - maxInterval フレーム以上描いていない（動く物体の影の追従保証）
 * minInterval は画質設定の更新間隔で、これより頻繁には描かない。
 * ただし注視点が大きく跳んだ場合（ジャンプ・スポーン）は即座に描く。
 */
export function shadowUpdateDue(
  state: ShadowUpdateState,
  lightDir: Vec3Like,
  snappedTarget: Vec3Like,
  strength: number,
  radius: number,
  texel: number,
  frame: number,
  minInterval: number,
  maxInterval = 30,
): boolean {
  if (state.frame < 0) return true
  const since = frame - state.frame
  const dx = snappedTarget.x - state.targetX
  const dy = snappedTarget.y - state.targetY
  const dz = snappedTarget.z - state.targetZ
  // 光源方向に沿った移動は影の絵を変えないので、垂直成分だけで判定する
  const along = dx * lightDir.x + dy * lightDir.y + dz * lightDir.z
  const moved = Math.hypot(dx - along * lightDir.x, dy - along * lightDir.y, dz - along * lightDir.z)
  if (moved > radius * 0.5) return true
  if (since < Math.max(1, minInterval)) return false
  if (since >= maxInterval) return true
  if (moved >= texel * 0.5) return true
  const dot = Math.min(
    1,
    Math.max(-1, lightDir.x * state.dirX + lightDir.y * state.dirY + lightDir.z * state.dirZ),
  )
  const angle = Math.acos(dot)
  if (angle >= (texel * 0.5) / Math.max(1, radius)) return true
  if (Math.abs(strength - state.strength) >= 0.25) return true
  return false
}

export function recordShadowUpdate(
  state: ShadowUpdateState,
  lightDir: Vec3Like,
  snappedTarget: Vec3Like,
  strength: number,
  frame: number,
): void {
  state.dirX = lightDir.x
  state.dirY = lightDir.y
  state.dirZ = lightDir.z
  state.targetX = snappedTarget.x
  state.targetY = snappedTarget.y
  state.targetZ = snappedTarget.z
  state.strength = strength
  state.frame = frame
}

/**
 * 影のぼかし半径（PCF の shadow.radius）。テクセルが粗いほど広げる。
 * PCFSoft では three.js が無視するが、PCF の画質では効く。
 */
export function shadowBlurRadius(texel: number): number {
  return Math.min(4, Math.max(1, texel * 2))
}

/**
 * 法線バイアス（m）。テクセル比例が基本で、太陽が低いほど
 * 斜入射のアクネが増えるため少し増やす。増やしすぎると影が
 * 足元から離れる（ピーターパン）ので上限を付ける。
 */
export function shadowNormalBias(texel: number, lightElevationDeg: number): number {
  const lowSun = Math.min(1, Math.max(0, (30 - lightElevationDeg) / 30))
  return Math.min(1.6, Math.max(0.12, texel * (1.15 + 0.85 * lowSun)))
}

/** 深度バイアス。テクセル比例の小さな値 */
export function shadowDepthBias(texel: number): number {
  return -0.00015 - texel * 0.00035
}
