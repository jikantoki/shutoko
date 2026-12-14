/**
 * 低画質（スマホ向け）の前方優先表示。
 * 半径500m程度に絞ったうえで、後方・側方の遠いタイルは描かない。
 * 近く（nearAll 以内）は全方向出すので、振り向いたときに足元が欠けない。
 * 判定は緩め（前方±約120度）にして、急に消える・現れる感じを抑える。
 * ミニマップ・全体地図・渋滞・自動運転などのロジック側には影響しない。
 */
export interface FrontDir {
  x: number
  z: number
}

export function inFront(
  cx: number,
  cz: number,
  x: number,
  z: number,
  front: FrontDir | null | undefined,
  nearAll = 180,
): boolean {
  if (!front) return true
  const dx = cx - x
  const dz = cz - z
  const d = Math.hypot(dx, dz)
  if (d < nearAll) return true
  // cos が -0.5 より大きい = 前方±120度以内
  return (dx * front.x + dz * front.z) / d > -0.5
}

/**
 * タイル（中心 cx,cz・一辺 2*half の正方形）向けの前方判定。
 *
 * 中心だけで判定すると、1kmタイルの道路のようにタイルが大きい場合、
 * 自分が乗っているタイルでも中心が450m以上離れて後方・側方にあると
 * タイルごと消えてしまい、足元と目の前の路面が急に見えなくなる
 * （春日通り沿いで実際に発生）。矩形の最も近い点と四隅で判定し、
 * タイルの一部でも近く・前方にあれば描く。
 */
export function inFrontRect(
  cx: number,
  cz: number,
  half: number,
  x: number,
  z: number,
  front: FrontDir | null | undefined,
  nearAll = 180,
): boolean {
  if (!front) return true
  // 矩形への最短距離（中に入っていれば0）。近くにあれば全方向出す
  const qx = Math.max(cx - half, Math.min(cx + half, x))
  const qz = Math.max(cz - half, Math.min(cz + half, z))
  if (Math.hypot(qx - x, qz - z) < nearAll) return true
  // 角度の範囲は四隅で決まる。どれか1つでも前方±120度以内なら描く
  for (const [px, pz] of [
    [cx - half, cz - half],
    [cx + half, cz - half],
    [cx - half, cz + half],
    [cx + half, cz + half],
    [qx, qz],
  ] as const) {
    const dx = px - x
    const dz = pz - z
    const d = Math.hypot(dx, dz)
    if (d > 0 && (dx * front.x + dz * front.z) / d > -0.5) return true
  }
  return false
}

/** 点からタイル矩形（中心 cx,cz・一辺 2*half）までの最短距離。中なら0 */
export function rectDistance(cx: number, cz: number, half: number, x: number, z: number): number {
  const dx = Math.max(Math.abs(x - cx) - half, 0)
  const dz = Math.max(Math.abs(z - cz) - half, 0)
  return Math.hypot(dx, dz)
}

/**
 * タイルの表示・非表示を切り替え、非表示のタイルは親から外す。
 * three.js は visible=false の物も毎フレーム行列を計算し直す（updateMatrixWorld は子を全部たどる）ので、
 * 23区全域で数万個のタイル・メッシュをぶら下げたままだと、見えない物の行列計算だけで毎フレーム数十msかかる。
 * 外しておけば、見える範囲のタイルの分しか計算しない
 */
export function showTile(parent: { add(o: any): unknown; remove(o: any): unknown }, group: { visible: boolean; parent: unknown }, visible: boolean): void {
  group.visible = visible
  if (visible) {
    if (group.parent !== parent) parent.add(group)
  } else if (group.parent === parent) parent.remove(group)
}

const sortKeys: number[] = []
const sortIdx: number[] = []
/**
 * タイルを (x, z) から近い順に並べた新しい配列を返す。
 * 比較のたびに Math.hypot を2回呼ぶ並べ替えは、23区全域の数千タイルでは0.5秒ごとに数msかかるため、
 * 距離を1回だけ求めてから並べる
 */
export function sortByDistance<T extends { cx: number; cz: number }>(tiles: readonly T[], x: number, z: number): T[] {
  const n = tiles.length
  sortKeys.length = n
  sortIdx.length = n
  for (let i = 0; i < n; i++) {
    const dx = tiles[i].cx - x
    const dz = tiles[i].cz - z
    sortKeys[i] = dx * dx + dz * dz
    sortIdx[i] = i
  }
  sortIdx.sort((a, b) => sortKeys[a] - sortKeys[b])
  const out = new Array<T>(n)
  for (let i = 0; i < n; i++) out[i] = tiles[sortIdx[i]]
  return out
}
