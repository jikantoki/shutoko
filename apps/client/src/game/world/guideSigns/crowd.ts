/**
 * 案内標識どうしの「重なり・過密」判定と、分岐の矢印方向の決め方。
 *
 * 従来の重なり判定は中心距離＋向きの近さだけだったため、
 *   - 板幅の広い門型看板どうしが横にずれていても重なる場合
 *   - 高架の緑看板とその下の一般道の青看板（中心は近いが上下に離れる）
 *   - 対向車線側の看板（中心は近いが向きが逆）
 * を区別できず、緑看板（分岐の予告・本標識）には判定自体が無かった。
 * 近い分岐が続く所では、下流の分岐の予告看板が上流の本標識のすぐ後ろに
 * 立って隠れたり、同じ場所に2枚重なったりしていた。
 *
 * ここでは進行方向と接続先（板の向き・位置・大きさ）を正解データとして、
 * 運転者が見える距離（手前180m）から見た投影矩形の重なりで判定する。
 * 判定は純粋関数で、Node のテスト（tools/test-r4-muse38-crowd.ts）で
 * 曲線・逆方向・高架上下・トンネル内小型看板の検証表を回す。
 */

/** 板1枚の配置（GuideSigns の Spec のうち判定に要る分） */
export interface CrowdBoard {
  x: number
  y: number
  z: number
  /** 進行方向に対する板の向き。進行ベクトルは (cos yaw, -sin yaw) */
  yaw: number
  w: number
  h: number
}

export type CrowdReason = 'physical' | 'occlusion' | 'spacing'

export interface CrowdVerdict {
  conflict: boolean
  reason?: CrowdReason
  /** 進行方向のずれ（m。正 = b が a より先） */
  along: number
  /** 横方向のずれ（m。正 = b が a より右） */
  lateral: number
  /** 投影矩形の重なりが小さい方の板に占める割合（0〜1） */
  overlapRatio: number
}

/** 運転者が板を読み始める距離の目安（m）。投影はここから見る */
export const CROWD_VIEW_DIST = 180
/**
 * これより進行方向に離れていれば、順に読めるので過密としない（m）。
 * 予告看板（200m・300m手前）と本標識の間隔はこれより十分大きい。
 * 逆に45m以内で投影が重なる2枚は、手前の板が奥の板を隠す時間が長く、
 * どちらを読むべきか迷う（実物の案内標識の最小間隔の目安より短い）
 */
export const CROWD_MAX_ALONG = 45
/** 投影矩形の重なりがこの割合を超えたら隠れているとみなす */
export const CROWD_OVERLAP_RATIO = 0.3
/** 向きの差がこれを超えたら別の進入方向の板として扱う（rad、約40°） */
export const CROWD_MAX_YAW_DIFF = 0.7

function angleDiff(from: number, to: number): number {
  let d = to - from
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/** 進行方向ベクトル（板の表が向く逆向き＝車が進む向き） */
export function boardForward(yaw: number): { x: number; z: number } {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) }
}

/** 運転者から見て右向きのベクトル（板の幅方向） */
export function boardRight(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: Math.cos(yaw) }
}

interface Rect {
  x0: number
  x1: number
  y0: number
  y1: number
}

/**
 * 板を視点から見た投影矩形。視点の前方 refDist の平面へ射影するので、
 * 基準の板は実寸どおり、奥の板は距離の分だけ小さく・中心寄りに映る。
 * 視点より後ろ（depth<=0）の角は投影できないので null。
 */
function projectedRect(
  board: CrowdBoard,
  eye: { x: number; y: number; z: number },
  fwd: { x: number; z: number },
  right: { x: number; z: number },
  refDist: number,
): Rect | null {
  const br = boardRight(board.yaw)
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const s of [-1, 1]) {
    const px = board.x + br.x * (board.w / 2) * s
    const pz = board.z + br.z * (board.w / 2) * s
    const dx = px - eye.x
    const dz = pz - eye.z
    const depth = dx * fwd.x + dz * fwd.z
    if (depth <= 1) return null
    const lat = dx * right.x + dz * right.z
    const sx = (lat / depth) * refDist
    x0 = Math.min(x0, sx)
    x1 = Math.max(x1, sx)
    for (const t of [-1, 1]) {
      const py = board.y + (board.h / 2) * t
      const sy = ((py - eye.y) / depth) * refDist
      y0 = Math.min(y0, sy)
      y1 = Math.max(y1, sy)
    }
  }
  return { x0, x1, y0, y1 }
}

function rectOverlapRatio(a: Rect, b: Rect): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
  if (ox <= 0 || oy <= 0) return 0
  const areaA = (a.x1 - a.x0) * (a.y1 - a.y0)
  const areaB = (b.x1 - b.x0) * (b.y1 - b.y0)
  const smaller = Math.min(areaA, areaB)
  return smaller > 0 ? (ox * oy) / smaller : 0
}

/** 平面上の2線分の最短距離（板の中心線どうしの物理的な交わり判定用） */
function segmentDistance(
  a0: { x: number; z: number },
  a1: { x: number; z: number },
  b0: { x: number; z: number },
  b1: { x: number; z: number },
): number {
  const pointSeg = (p: { x: number; z: number }, s0: { x: number; z: number }, s1: { x: number; z: number }) => {
    const vx = s1.x - s0.x
    const vz = s1.z - s0.z
    const l2 = vx * vx + vz * vz
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - s0.x) * vx + (p.z - s0.z) * vz) / l2)) : 0
    return Math.hypot(p.x - (s0.x + vx * t), p.z - (s0.z + vz * t))
  }
  // 交差していれば端点距離だけでは0にならないため、向きの符号も見る
  const cross = (o: { x: number; z: number }, p: { x: number; z: number }, q: { x: number; z: number }) =>
    (p.x - o.x) * (q.z - o.z) - (p.z - o.z) * (q.x - o.x)
  const d1 = cross(b0, b1, a0)
  const d2 = cross(b0, b1, a1)
  const d3 = cross(a0, a1, b0)
  const d4 = cross(a0, a1, b1)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  return Math.min(pointSeg(a0, b0, b1), pointSeg(a1, b0, b1), pointSeg(b0, a0, a1), pointSeg(b1, a0, a1))
}

function boardEnds(board: CrowdBoard): [{ x: number; z: number }, { x: number; z: number }] {
  const r = boardRight(board.yaw)
  return [
    { x: board.x - r.x * (board.w / 2), z: board.z - r.z * (board.w / 2) },
    { x: board.x + r.x * (board.w / 2), z: board.z + r.z * (board.w / 2) },
  ]
}

/**
 * 2枚の板が同じ進入方向から見て重なる・過密か。
 *
 * - physical: 板の中心線が平面で交わる／ほぼ接し、高さも重なる
 *   （向きが違っても、交差点の角で板どうしが刺さる形は防ぐ）
 * - occlusion: 手前180mから見た投影矩形が3割超重なり、進行方向の
 *   間隔が45m以内（奥の板が手前の板に隠れて読めない）
 * - spacing: 進行方向10m以内で横の区間と高さが重なる
 *   （同じ門型の位置に横並びで板の端が重なる形）
 *
 * 高架の上下（高さが離れる）、対向方向（向きが逆）、平行な隣の道路
 * （横に離れて投影が重ならない）は conflict にならない。
 */
export function crowdConflict(a: CrowdBoard, b: CrowdBoard): CrowdVerdict {
  const fwdA = boardForward(a.yaw)
  const rightA = boardRight(a.yaw)
  const dx = b.x - a.x
  const dz = b.z - a.z
  const along = dx * fwdA.x + dz * fwdA.z
  const lateral = dx * rightA.x + dz * rightA.z
  const yOverlap = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2)

  // 物理的な交わりは向きによらず見る（板の厚み0.12m＋余裕）。
  // ただし背中合わせの対向看板（同じ場所で逆向き）は両方向の案内として
  // 両方残す。実物でも1基の支柱に背中合わせで付く形で、間引くと
  // 片方向の案内が丸ごと消える方が誤案内になる
  const yawDiff = Math.abs(angleDiff(a.yaw, b.yaw))
  if (yOverlap > 0 && yawDiff < Math.PI - 0.35) {
    const [a0, a1] = boardEnds(a)
    const [b0, b1] = boardEnds(b)
    if (segmentDistance(a0, a1, b0, b1) < 0.3) {
      return { conflict: true, reason: 'physical', along, lateral, overlapRatio: 1 }
    }
  }

  // 向きが大きく違う板は別の進入方向用。背中合わせ・交差方向の板が
  // 視界で重なっても、読むべき板は自分の向きのものだけなので数えない
  if (yawDiff > CROWD_MAX_YAW_DIFF) {
    return { conflict: false, along, lateral, overlapRatio: 0 }
  }
  if (Math.abs(along) > CROWD_MAX_ALONG) {
    return { conflict: false, along, lateral, overlapRatio: 0 }
  }

  // 平均の向きで投影する（曲線上で少し向きが違う2枚でも安定する）
  const yawMid = a.yaw + angleDiff(a.yaw, b.yaw) / 2
  const fwd = boardForward(yawMid)
  const right = boardRight(yawMid)
  const near = along >= 0 ? a : b
  const eye = {
    x: near.x - fwd.x * CROWD_VIEW_DIST,
    // 運転者の目は路面から約1.2m。板の下端は路面から約5mなので、
    // 板中心より約5m下から見上げる形で投影する
    y: near.y - near.h / 2 - 3.8,
    z: near.z - fwd.z * CROWD_VIEW_DIST,
  }
  const rectA = projectedRect(a, eye, fwd, right, CROWD_VIEW_DIST)
  const rectB = projectedRect(b, eye, fwd, right, CROWD_VIEW_DIST)
  const overlapRatio = rectA && rectB ? rectOverlapRatio(rectA, rectB) : 0
  if (overlapRatio > CROWD_OVERLAP_RATIO) {
    return { conflict: true, reason: 'occlusion', along, lateral, overlapRatio }
  }

  // 同じ位置に横並びで端が重なる形は、投影が小さくても間引く
  if (Math.abs(along) < 10 && yOverlap > 0) {
    const latOverlap = (a.w + b.w) / 2 - Math.abs(lateral)
    if (latOverlap > 0) {
      return { conflict: true, reason: 'spacing', along, lateral, overlapRatio }
    }
  }
  return { conflict: false, along, lateral, overlapRatio }
}

/**
 * 分岐先の矢印方向。side は分岐点から60m先の、本線右方向へのずれ（m）。
 *
 * 従来は板の並び順（左の板=左矢印、右の板=右矢印）で決めていたため、
 * 本線が右へ曲がり出口も左へ分かれる分岐（両方とも左側）では、
 * 右の板の出口に右矢印が出る誤案内になっていた。実際のずれで決める。
 * ずれが小さい（ほぼ直進）分岐は up とし、板の並びで誤魔化さない。
 */
export function forkArrow(side: number): 'up' | 'left' | 'right' {
  if (side < -1.5) return 'left'
  if (side > 1.5) return 'right'
  return 'up'
}

/**
 * 青看板の流出方向の振り分け。1つの流出は直進・左折・右折のどれか1つにだけ入れる。
 *
 * 従来は直進 |angle|<0.7、左折 angle<-0.5、右折 angle>0.5 と範囲が重なっていたため、
 * 斜め左（-0.6rad）の流出が直進と左折の両方に同じ行き先で出ることがあった。
 * 境界は入口案内（guideSignEntrance の entranceArrow）と同じ ±0.5rad にそろえる。
 */
export function blueExitBucket(angle: number): 'straight' | 'left' | 'right' | null {
  if (!Number.isFinite(angle) || Math.abs(angle) > 2.6) return null
  if (angle < -0.5) return 'left'
  if (angle > 0.5) return 'right'
  return 'straight'
}
