/**
 * 濡れ路面の平面反射（G3）の画質・対象・更新頻度の方針。
 *
 * three.js に依存しない純粋な判定だけを置く（tools/test-wet-road-reflection.ts
 * で合成シーンを使って検証する）。実際の描画・表示の付け外しは
 * WetRoadReflection.ts が行う。
 *
 * 方針:
 * - 建物・街路樹・空まで映す拡張反射は画質「高」「最高」だけ。
 *   低・中（wetReflectionSize 0）とカスタムの256では従来どおり車だけを
 *   映す（拡張だけを止め、既存の車の映り込みは落とさない）。
 * - 反射画像は従来の大きさのまま（高512×256・最高1024×512）。
 *   対象が増えた分は、更新間隔（高3フレームに1回・最高2フレームに1回。
 *   水面の平面反射と同じ配分）と近距離ゲート、追加描画命令の上限で吸収する。
 * - 粒子（雨粒・花びら）・歩行者・HUD・水面（反射の再帰）・道路・看板・
 *   小物・遠方のMOB本体は映さない。遠方のMOBは灯火だけ残す
 *   （TrafficRenderer が farBody 等に userData.wetReflect='exclude' を付ける）。
 */

/** 反射に映す／映さない物の分類。source の kind と userData.wetReflect の両方で使う */
export type WetReflectKind =
  | 'sky'
  | 'building'
  | 'tree'
  | 'hedge'
  | 'car'
  | 'particle'
  | 'pedestrian'
  | 'hud'
  | 'water'
  | 'road'
  | 'sign'
  | 'prop'
  | 'far-mob'
  | 'wet-road'
  | 'exclude'

export type WetReflectTier = 'off' | 'high' | 'max'

export interface WetReflectionPlan {
  tier: WetReflectTier
  /** 建物・樹木・空まで映す拡張反射が有効か（高・最高のみ） */
  extended: boolean
  /** 反射画像の横解像度（縦は半分） */
  width: number
  height: number
  /** 反射面（板）の広さ m 四方 */
  extent: number
  /** 反射画像を撮る最小間隔（フレーム） */
  intervalFrames: number
  /**
   * カメラがほぼ止まっていても撮り直す間隔（フレーム）。
   * 通り過ぎるMOBや空の時刻変化を拾うための上限で、これを超えたら
   * 移動量・回転量によらず撮る。
   */
  staleFrames: number
  /** 建物・樹木を映す近距離ゲート m（包み球の手前端がこの内側の物だけ） */
  nearRadius: number
  /** 鏡写しカメラの遠平面 m（これより先は視錐台で切れる） */
  farPlane: number
  /**
   * 拡張で増える描画命令（空・建物・樹木）の上限。
   * 車は従来から映している分なので数えない。超えたら遠い物から落とす。
   */
  maxAddedDrawCalls: number
  /** 1回の撮影で走査するオブジェクト数の上限（CPU側の上限） */
  maxVisitedNodes: number
  /** 撮り直しに必要なカメラ移動量 m（intervalFrames 経過が前提） */
  moveThresholdM: number
  /** 撮り直しに必要なカメラ回転量 rad */
  turnThresholdRad: number
}

/**
 * wetReflectionSize（画質プリセット: 低・中0 / 高512 / 最高1024、
 * カスタムは0・256・512・1024）から計画を決める。
 * 512未満は拡張なし（従来の車だけ）。大きさ自体は従来どおり尊重する。
 */
export function wetReflectionPlan(size: number): WetReflectionPlan {
  const s = Number.isFinite(size) ? Math.round(size) : 0
  if (s >= 1024) {
    return {
      tier: 'max', extended: true, width: 1024, height: 512, extent: 260,
      intervalFrames: 2, staleFrames: 12, nearRadius: 380, farPlane: 760,
      maxAddedDrawCalls: 160, maxVisitedNodes: 9000,
      moveThresholdM: 0.5, turnThresholdRad: 0.01,
    }
  }
  if (s >= 512) {
    return {
      tier: 'high', extended: true, width: 512, height: 256, extent: 170,
      intervalFrames: 3, staleFrames: 18, nearRadius: 260, farPlane: 520,
      maxAddedDrawCalls: 96, maxVisitedNodes: 6000,
      moveThresholdM: 0.5, turnThresholdRad: 0.01,
    }
  }
  const width = Math.max(64, s)
  return {
    tier: 'off', extended: false, width, height: Math.max(64, Math.floor(width / 2)),
    extent: 170, intervalFrames: 2, staleFrames: 12, nearRadius: 0,
    farPlane: 680, maxAddedDrawCalls: 0, maxVisitedNodes: 6000,
    moveThresholdM: 0.5, turnThresholdRad: 0.01,
  }
}

/** その分類をこの画質で映してよいか */
export function wetReflectKindIncluded(kind: WetReflectKind, plan: WetReflectionPlan): boolean {
  switch (kind) {
    case 'car':
      return true
    case 'sky':
    case 'building':
    case 'tree':
    case 'hedge':
      return plan.extended
    default:
      // particle / pedestrian / hud / water / road / sign / prop /
      // far-mob / wet-road / exclude はどの画質でも映さない
      return false
  }
}

/** 印の分類だけを見るための拡張有効な計画（画質の判定は kind 側で行う） */
const EXTENDED_PLAN = wetReflectionPlan(512)

/**
 * オブジェクト側の印（userData.wetReflect）による判定。
 * - 'exclude' 等の除外分類の印が付いていたら、どの source の下でも映さない
 *   （遠方MOB本体・接地影・ヘッドライトの光だまり・水面・反射面自身）。
 * - filterByTag の source（Props.group のように樹木と小物が混ざる物）では、
 *   kind と一致する印（tree なら 'tree' / 'hedge'）が付いた物だけを映す。
 *   印の無い自販機・電柱・駐車車両・電線は映らない。
 */
export function wetReflectTagIncluded(
  tag: unknown,
  kind: WetReflectKind,
  filterByTag: boolean,
): boolean {
  if (typeof tag === 'string' && tag !== '') {
    if (!wetReflectKindIncluded(tag as WetReflectKind, EXTENDED_PLAN)) return false
    if (filterByTag) return tag === kind || (kind === 'tree' && tag === 'hedge')
    return true
  }
  return !filterByTag
}


/**
 * 距離ゲート。centerDistance / radius は描画物の包み球の中心距離と半径。
 * 建物・樹木は手前端（centerDistance - radius）が nearRadius 以内の物だけ。
 * 空と車はゲートしない（空は鏡写しカメラの遠平面内に縮めて描き、車は
 * 詳細モデルが近距離分だけ・遠方は灯火だけに絞ってある）。
 * 包み球が分からない物（NaN）は、費用を bounded にするため建物・樹木では落とす。
 */
export function wetReflectDistanceIncluded(
  kind: WetReflectKind,
  centerDistance: number,
  radius: number,
  plan: WetReflectionPlan,
): boolean {
  if (kind === 'sky' || kind === 'car') return true
  if (kind !== 'building' && kind !== 'tree' && kind !== 'hedge') return false
  if (!Number.isFinite(centerDistance)) return false
  const r = Number.isFinite(radius) ? Math.max(0, radius) : 0
  return centerDistance - r <= plan.nearRadius
}

export interface WetCaptureState {
  /** 今のフレーム番号（渡されなければ時刻で間隔を見る） */
  frameNo?: number
  /** 前回撮ったフレーム番号（-1 = まだ撮っていない） */
  lastFrameNo: number
  /** 今の時刻 秒 */
  time: number
  /** 前回撮った時刻 秒（-1 = まだ撮っていない） */
  lastTime: number
  /** 前回撮影時からのカメラ移動量 m */
  movedM: number
  /** 前回撮影時からのカメラ回転量 rad */
  turnedRad: number
}

/**
 * 今フレームで反射画像を撮り直すか。
 * - 最小間隔（intervalFrames。フレーム番号が無ければ 60fps 換算の秒数）を守る。
 * - 間隔が来ても、カメラがほぼ止まっていれば staleFrames まで待つ
 *   （止まっている間の無駄な再描画を止める。stale で必ず撮り直すので
 *   通り過ぎる車や空の変化は最大でも staleFrames 遅れで映る）。
 */
export function shouldCaptureWetReflection(plan: WetReflectionPlan, s: WetCaptureState): boolean {
  if (s.lastTime < 0) return true
  let framesSince: number
  if (s.frameNo !== undefined && s.lastFrameNo >= 0) {
    framesSince = s.frameNo - s.lastFrameNo
  } else {
    framesSince = (s.time - s.lastTime) * 60
  }
  if (framesSince < plan.intervalFrames) return false
  if (framesSince >= plan.staleFrames) return true
  return s.movedM >= plan.moveThresholdM || s.turnedRad >= plan.turnThresholdRad
}

export interface WetReflectCandidate<T> {
  object: T
  kind: WetReflectKind
  /** 包み球中心までの距離 m（近い順の優先に使う） */
  distance: number
  /** この物が出す描画命令の数（マテリアル配列ならその数） */
  drawCalls: number
}

export interface WetReflectSelection<T> {
  kept: WetReflectCandidate<T>[]
  dropped: WetReflectCandidate<T>[]
  /** kept の描画命令の合計 */
  drawCalls: number
  /** kept のうち拡張分（空・建物・樹木）の描画命令の合計 */
  addedDrawCalls: number
}

/**
 * 候補から実際に映す物を選ぶ。空と車は常に入れ（従来分）、
 * 建物・樹木は近い順に maxAddedDrawCalls まで入れる。
 * 候補は呼び出し側で kind / 印 / 距離の判定を通したものだけを渡すこと。
 */
export function selectWetReflectCandidates<T>(
  candidates: readonly WetReflectCandidate<T>[],
  plan: WetReflectionPlan,
): WetReflectSelection<T> {
  const kept: WetReflectCandidate<T>[] = []
  const dropped: WetReflectCandidate<T>[] = []
  let drawCalls = 0
  let addedDrawCalls = 0
  const added: WetReflectCandidate<T>[] = []
  for (const c of candidates) {
    if (c.kind === 'sky' || c.kind === 'car') {
      kept.push(c)
      drawCalls += c.drawCalls
    } else {
      added.push(c)
    }
  }
  added.sort((a, b) => a.distance - b.distance)
  for (const c of added) {
    if (addedDrawCalls + c.drawCalls <= plan.maxAddedDrawCalls) {
      kept.push(c)
      drawCalls += c.drawCalls
      addedDrawCalls += c.drawCalls
    } else {
      dropped.push(c)
    }
  }
  return { kept, dropped, drawCalls, addedDrawCalls }
}

/** 反射画像のメモリ量の目安（HalfFloat RGBA + 深度24bit相当）。合成検証用 */
export function wetReflectionTargetBytes(plan: WetReflectionPlan): number {
  return plan.width * plan.height * (8 + 4)
}
