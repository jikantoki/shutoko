/**
 * 路面標示・道路設備の判定ルール（純粋関数。RoadBuilder から使う）。
 *
 * 意図:
 * - 重要な標示（ゼブラ・停止線・横断歩道・方向矢印・シェブロン・反射板）は
 *   小物（マンホール・排水口等）と同じ detail LOD で消さない。
 *   marking 分類は中距離（FAR_R まで）簡略化せず維持し、遠景で道路が
 *   無地になる・交差点直前まで矢印が見えない問題を避ける。
 *   ジオメトリは既に生成済みで、増えるのはタイルあたり数個の描画命令だけ。
 * - LOD 境界にはヒステリシスを持たせ、境界付近で標示が点滅しないようにする。
 */

/** marking 分類（中距離まで維持する標示・誘導設備）のメッシュ名 */
export const MARKING_LOD_NAME = 'marking'

/** LOD 境界のヒステリシス幅（m） */
export const LOD_HYSTERESIS_M = 40

/**
 * タイル矩形までの距離から LOD を決める。
 * 0: 近距離（細部まで） / 1: 中距離（標示は維持、小物は消す） / 2: 遠距離（無地路面）
 * prevLod がある場合は境界 ±LOD_HYSTERESIS_M の帯で現在の LOD を維持し、
 * 高速走行・境界往復での一括点滅を防ぐ。
 */
export function roadLodForDistance(
  rectDist: number,
  detailR: number,
  farR: number,
  prevLod: number,
): 0 | 1 | 2 {
  const h = LOD_HYSTERESIS_M
  if (prevLod === 0 && rectDist <= detailR + h) return 0
  if (prevLod === 1 && rectDist > detailR - h && rectDist <= farR + h) return 1
  if (prevLod === 2 && rectDist > farR - h) return 2
  return rectDist > farR ? 2 : rectDist > detailR ? 1 : 0
}

/** そのメッシュ名が中距離まで維持すべき標示・誘導設備か */
export function isMarkingLodName(name: string): boolean {
  return name === MARKING_LOD_NAME
}

/** LOD ごとの表示可否（marking は LOD1 まで、detail/pools は LOD0 のみ） */
export function markingVisibleAtLod(name: string, lod: number): boolean {
  if (name === MARKING_LOD_NAME) return lod < 2
  if (name === 'detail' || name === 'pools') return lod === 0
  return true
}

/** ゼブラ（導流帯）を生成する最小幅（m）。これ未満は切れ端になるため出さない */
export const ZEBRA_MIN_WIDTH_M = 0.6

/**
 * ゼブラ斜線のテクスチャU座標。斜線の太さ・密度は道路座標基準で一定にし、
 * 左右のゴアで傾きが鏡像になるよう、中心線の左側ではUを反転する。
 * （従来は常に同じ向きで、片側では進行方向に対する傾きが逆だった）
 */
export function zebraStripeU(lat: number, centerLat: number): number {
  return (centerLat < 0 ? -lat : lat) / 3
}

/**
 * 視線誘導標・反射板の色規則。進行方向左側は白、右側は橙。
 * （従来は hash でランダム、または左右同色で規則と一致していなかった）
 */
export function reflectorColorForSide(side: number): 'white' | 'orange' {
  return side < 0 ? 'white' : 'orange'
}

/**
 * シェブロン（急カーブ矢印板）の設置間隔（m）。
 * 曲率が大きいほど密にし、緩いカーブと急カーブで同じ密度にしない。
 * dh は前後15mの方位差（rad）。閾値未満は null（設置しない）。
 */
export function chevronSpacingM(dhAbs: number): number | null {
  if (dhAbs >= 0.38) return 7
  if (dhAbs >= 0.3) return 14
  if (dhAbs >= 0.22) return 28
  return null
}

/** シェブロンの左右: 左カーブ（dh>0）は外側の右に左向き板、右カーブは逆 */
export function chevronSide(dh: number): { side: 1 | -1; dir: 'L' | 'R' } {
  return dh > 0 ? { side: 1, dir: 'L' } : { side: -1, dir: 'R' }
}

/**
 * 交差点入口の直進矢印を出してよいか。
 * 直進方向（進入方向との角度差 < 0.7rad）の流出があり、かつ常時禁止でない場合のみ。
 * T字路の突き当たりや直進禁止で直進矢印を出す誤誘導を防ぐ。
 * 流出が1つも分からない場合は false（根拠のない矢印を出さない）。
 */
export function straightArrowAllowed(
  exits: readonly { angle: number; bannedAlways: boolean }[],
): boolean {
  return exits.some((x) => Math.abs(x.angle) < 0.7 && !x.bannedAlways)
}


/** 路面反射鋲（キャッツアイ）の間隔（m）。過密にせず、夜の車線輪郭が読める密度 */
export const ROAD_STUD_STEP_M = 15

export interface RoadStudPosition {
  /** 道路中心からの横位置（左がマイナス） */
  lat: number
  color: 'white' | 'orange'
}

/**
 * 車線中心から反射鋲の横位置を作る。左外側線と車線境界は白、右外側線は橙。
 * 路面テクスチャに焼き込んだ点だけでは夜に光らないため、立体鋲の配置に使う。
 * 幅に収まらない位置は出さない（路肩・壁へはみ出させない）。
 */
export function roadStudPositions(
  laneCenters: readonly number[],
  laneWidth: number,
  roadWidth: number,
): RoadStudPosition[] {
  if (!laneCenters.length || !(laneWidth > 0) || !(roadWidth > 0)) return []
  const centers = [...laneCenters].sort((a, b) => a - b)
  const out: RoadStudPosition[] = []
  const push = (lat: number, color: RoadStudPosition['color']) => {
    if (Math.abs(lat) <= roadWidth / 2 - 0.15) out.push({ lat, color })
  }
  push(centers[0] - laneWidth / 2, 'white')
  for (let i = 0; i + 1 < centers.length; i++) push((centers[i] + centers[i + 1]) / 2, 'white')
  push(centers[centers.length - 1] + laneWidth / 2, 'orange')
  return out
}

/** 路面文字・分岐路面標示の明るさ。昼は沈め、夜は再帰反射で少し浮かせる */
export function guideMarkingBrightness(night: number): number {
  const n = Math.min(1, Math.max(0, night))
  return 0.82 + 0.38 * n
}

/** 交差点名板・歩行者信号の補助標識の夜間発光 */
export function signalSignGlow(night: number): number {
  const n = Math.min(1, Math.max(0, night))
  return 0.12 + 0.38 * n
}


export interface BusLaneBand {
  lat0: number
  lat1: number
  kind: 'dedicated' | 'priority'
}

/**
 * バス専用・優先レーンのカラー舗装帯。左端車線だけを塗り、対面通行では
 * 両方向の左端車線を塗る。片側1車線の対面通行では道路全体が色付いて
 * しまうため塗らない（路面文字だけにする）。幅に収まらない帯は出さない。
 */
export function busLaneBands(
  width: number,
  lanes: number,
  oneway: boolean,
  busLane: number,
): BusLaneBand[] {
  if (busLane !== 1 && busLane !== 2) return []
  const laneWidth = 3.25
  const perDir = oneway ? lanes : Math.max(1, Math.round(lanes / 2))
  if (perDir < 2) return []
  const laneHalf = ((oneway ? lanes : perDir * 2) * laneWidth) / 2
  const kind = busLane === 1 ? 'dedicated' : 'priority'
  const bands: BusLaneBand[] = [{ lat0: -laneHalf, lat1: -laneHalf + laneWidth, kind }]
  if (!oneway) bands.push({ lat0: laneHalf - laneWidth, lat1: laneHalf, kind })
  return bands.filter((b) => b.lat0 >= -width / 2 - 0.01 && b.lat1 <= width / 2 + 0.01)
}

/** 電光掲示板の一般的な注意喚起（渋滞・規制などの交通情報は作らない） */
export function vmsMessageForHash(hash: number): string {
  if (hash < 0.5) return '安全運転'
  if (hash < 0.75) return '車間距離'
  return '前方注意'
}
