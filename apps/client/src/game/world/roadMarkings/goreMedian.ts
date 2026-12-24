/**
 * 分岐・合流（ゴア部）と中央分離帯の共通断面ルール（純粋関数。Muse37）。
 *
 * 意図:
 * - ゴアのゼブラ（導流帯）は「自分の車線の外側線」と「相手（本線）の
 *   外側線」の間だけに描く。相手の中心が自分の車線側にある間（分岐前・
 *   合流後で中心線が重なっている間）は、2本の線の間が相手の走行車線
 *   そのものになるため、ゼブラを描くと走行車線の上に斜線が乗る。
 *   以前はこの判定が無く、分岐前の重なり区間に幅1.75mのゼブラが
 *   本線の車線の上へ出ていた（合成fixtureで確認）。
 * - ゼブラの区間は頂点ごとの判定のちらつき（1〜2頂点の欠け・孤立した
 *   切れ端・1頂点だけの飛び出し）をならしてから描く。タイル境界や
 *   piece境界で形が変わらないよう、整形はエッジ全体（RoadLayout）で
 *   1回だけ行い、描画側は結果をそのまま使う。
 * - クッションドラムはゼブラの鼻先（幅の広い側の端＝壁が始まる所）に
 *   置く。以前は60m格子の倍数位置に置いていたため、鼻先と一致する
 *   ことはほぼ無く、導流帯の途中にドラムが浮く・鼻先に何も無い、
 *   の両方が起きていた。
 * - 中央分離帯は区間種別（壁／開いた分離帯のガードレール／上下線が
 *   重なる区間のバリア・ガードレール）で形を決め、見た目と当たり判定
 *   （壁 wallL/wallR・中央バリア barrierL/barrierR）の位置を一致させる。
 */

/** ゼブラを描く最小幅（m）。markingRules.ts の ZEBRA_MIN_WIDTH_M と同じ */
export const GORE_ZEBRA_MIN_WIDTH_M = 0.6
/** クッションドラムを置くゼブラ最小幅（m）。これ未満は鼻先が細くドラムが車線にはみ出す */
export const GORE_DRUM_MIN_WIDTH_M = 1.4
/** 鼻先とみなすゼブラ区間の最小長（m）。短い切れ端にドラムを置かない */
export const GORE_NOSE_MIN_RUN_M = 10
/** ゼブラ区間の欠けを補間して埋める最大の長さ（m） */
export const GORE_GAP_FILL_MAX_M = 15
/** 孤立したゼブラの切れ端を消す上限（頂点数と長さの両方を満たすもの） */
export const GORE_FRAGMENT_MAX_VERTICES = 2
export const GORE_FRAGMENT_MAX_M = 10

/**
 * ゼブラ候補が本物のゴアか。
 * peerCenterLat: 相手道路の中心の横位置（自分の中心から、右がプラス）
 * ownLine: 自分の車線の外側線、peerLine: 相手の車線の外側線（どちらも自分の座標系）
 * 相手の中心が peerLine の向こう側（自分から遠い側）にあり、2本の線の
 * 間が最小幅以上あるときだけゴアになる。中心線が重なっている間は
 * peerCenterLat が ownLine 側に来るため false になる。
 */
export function goreZebraValid(peerCenterLat: number, ownLine: number, peerLine: number): boolean {
  if (!Number.isFinite(peerCenterLat) || !Number.isFinite(ownLine) || !Number.isFinite(peerLine)) return false
  if (Math.abs(peerLine - ownLine) < GORE_ZEBRA_MIN_WIDTH_M) return false
  // 相手の中心は、自分の線から見て相手の線と同じ向きの、さらに向こうにあること
  return (peerCenterLat - peerLine) * Math.sign(peerLine - ownLine) > 0
}

interface GoreRun {
  a: number
  b: number
}

function goreRuns(z0: ArrayLike<number>): GoreRun[] {
  const runs: GoreRun[] = []
  let i = 0
  while (i < z0.length) {
    if (Number.isNaN(z0[i])) {
      i++
      continue
    }
    let j = i
    while (j + 1 < z0.length && !Number.isNaN(z0[j + 1])) j++
    runs.push({ a: i, b: j })
    i = j + 1
  }
  return runs
}

/**
 * ゼブラ区間（z0〜z1、NaN = なし）をエッジ全体で整える。入力は書き換えず、
 * 整形後の新しい配列を返す。
 * - 1〜2頂点・15m以内の欠けは、前後の区間が同じ側（中心の符号が同じ）なら補間して埋める
 * - 2頂点以下・10m未満の孤立した切れ端は消す（切れ端の斜線が車線に浮くのを防ぐ）
 * - 外側の縁（相手の線）が1頂点だけ1.2m以上飛び出している所は前後の平均に戻す
 *   （相手エッジの端や判定の切り替わりでゼブラの縁がギザギザになるのを防ぐ）
 * 車線減少・左右分岐・合流（逆向き）・短区間・タイル境界のどれでも、
 * 頂点列と距離だけから決まるため同じ結果になる。
 */
export function cleanGoreZebra(
  z0in: ArrayLike<number>,
  z1in: ArrayLike<number>,
  cum: ArrayLike<number>,
): { z0: Float32Array; z1: Float32Array } {
  const n = z0in.length
  const z0 = Float32Array.from(z0in as ArrayLike<number>)
  const z1 = Float32Array.from(z1in as ArrayLike<number>)
  if (n < 2) return { z0, z1 }

  // 欠けを埋める（同じ側の区間どうしの短い欠けだけ。左右が入れ替わる所は埋めない）
  let runs = goreRuns(z0)
  for (let r = 0; r + 1 < runs.length; r++) {
    const left = runs[r]
    const right = runs[r + 1]
    const gapVerts = right.a - left.b - 1
    if (gapVerts <= 0 || gapVerts > 2) continue
    if (cum[right.a] - cum[left.b] > GORE_GAP_FILL_MAX_M) continue
    const cL = (z0[left.b] + z1[left.b]) / 2
    const cR = (z0[right.a] + z1[right.a]) / 2
    if (Math.sign(cL) !== Math.sign(cR)) continue
    for (let k = left.b + 1; k < right.a; k++) {
      const t = (cum[k] - cum[left.b]) / Math.max(cum[right.a] - cum[left.b], 1e-6)
      z0[k] = z0[left.b] + (z0[right.a] - z0[left.b]) * t
      z1[k] = z1[left.b] + (z1[right.a] - z1[left.b]) * t
    }
  }

  // 孤立した切れ端を消す
  runs = goreRuns(z0)
  for (const run of runs) {
    const verts = run.b - run.a + 1
    const len = cum[run.b] - cum[run.a]
    if (verts <= GORE_FRAGMENT_MAX_VERTICES && len < GORE_FRAGMENT_MAX_M) {
      for (let k = run.a; k <= run.b; k++) z0[k] = z1[k] = NaN
    }
  }

  // 1頂点だけの飛び出しをならす（自分の線に近い側の縁は車線の線そのものなので触らない）
  for (let i = 1; i + 1 < n; i++) {
    if (Number.isNaN(z0[i]) || Number.isNaN(z0[i - 1]) || Number.isNaN(z0[i + 1])) continue
    for (const arr of [z0, z1]) {
      const mid = (arr[i - 1] + arr[i + 1]) / 2
      if (Math.abs(arr[i] - mid) > 1.2 && Math.abs(arr[i - 1] - arr[i + 1]) < 1) arr[i] = mid
    }
  }
  return { z0, z1 }
}

export interface GoreNose {
  /** 鼻先の頂点（ゼブラ区間の広い側の端） */
  index: number
  /** 鼻先の距離（エッジ始点から m） */
  s: number
  /** 鼻先でのゼブラ中心の横位置 */
  centerLat: number
  /** 鼻先でのゼブラ幅（m） */
  width: number
  /** 分岐（下流へ広がる。鼻先は下流端）か合流（下流へ狭まる。鼻先は上流端）か */
  kind: 'fork' | 'merge'
}

/**
 * ゼブラ区間ごとの鼻先を取り出す。鼻先は幅の広い側の端で、そこから
 * 壁（分岐では下流側、合流では上流側）が始まる。幅がドラムを置ける
 * 大きさに満たない区間・短すぎる区間は返さない。
 * 両端の幅がほぼ同じ区間（並行する導流帯）は、壁にぶつかる側が
 * 決まらないため鼻先にしない。
 */
export function goreNoses(
  z0: ArrayLike<number>,
  z1: ArrayLike<number>,
  cum: ArrayLike<number>,
): GoreNose[] {
  const out: GoreNose[] = []
  for (const run of goreRuns(z0)) {
    if (cum[run.b] - cum[run.a] < GORE_NOSE_MIN_RUN_M) continue
    const wA = Math.abs(z1[run.a] - z0[run.a])
    const wB = Math.abs(z1[run.b] - z0[run.b])
    if (Math.max(wA, wB) < GORE_DRUM_MIN_WIDTH_M) continue
    if (Math.abs(wB - wA) < 0.3) continue
    const fork = wB > wA
    const index = fork ? run.b : run.a
    out.push({
      index,
      s: cum[index],
      centerLat: (z0[index] + z1[index]) / 2,
      width: fork ? wB : wA,
      kind: fork ? 'fork' : 'merge',
    })
  }
  return out
}

/** 中央分離帯の区間種別。形と当たり判定の対応は docs/roads-traffic.md 参照 */
export type MedianKind =
  /** 通常の中央分離帯（コンクリート壁。壁そのものが当たり判定） */
  | 'wall'
  /** 壁で仕切られていない分離帯（低い縁石＋白いガードレール＋上面。壁位置が当たり判定） */
  | 'open-guardrail'
  /** 上下線が重なり壁が消えた区間（バリア位置のガードレール＋低い縁石。中心越え禁止が当たり判定） */
  | 'barrier-guardrail'
  /** 分離帯なし（分岐・合流の開口部など） */
  | 'none'

/**
 * 上下線の路面の端どうしのすき間（m、重なれば負）と壁の有無から
 * 中央分離帯の種別を決める。閾値は RoadLayout の OPEN_MEDIAN_GAP /
 * BARRIER_MAX_GAP と同じ値を渡すこと（ここでは判定の形だけを持つ）。
 */
export function medianKind(
  gap: number,
  wallPresent: boolean,
  tunnel: boolean,
  openMedianGap: number,
  barrierMaxGap: number,
): MedianKind {
  if (!Number.isFinite(gap)) return 'none'
  if (wallPresent) {
    return gap < openMedianGap && !tunnel ? 'open-guardrail' : 'wall'
  }
  return gap < barrierMaxGap ? 'barrier-guardrail' : 'none'
}

/**
 * 壁・ガードレールの終端キャップを置く位置か。
 * piece（150m区切り）の境界頂点は前後の piece で共有されるため、
 * 終端の距離 s が自分の piece の範囲 [pieceStartS, pieceEndS) に
 * 入る piece だけがキャップを作る（タイル境界・piece境界で二重に
 * ならない。エッジ末尾だけは最後の piece が受け持つ）。
 */
export function endCapOwnedByPiece(
  s: number,
  pieceStartS: number,
  pieceEndS: number,
  isEdgeEnd: boolean,
): boolean {
  if (s < pieceStartS - 1e-6) return false
  if (s < pieceEndS - 1e-6) return true
  return isEdgeEnd && Math.abs(s - pieceEndS) <= 1e-6
}

/**
 * 反射鋲・エスコートライト等の小物を置いてよい横位置か。
 * ゼブラ（導流帯）の中とその縁から margin 以内、路面の端（extL〜extR。
 * 車線減少のテーパーで動く端を含む）の外には置かない。
 * ゴアの輪郭を誤って示す鋲・灯具を防ぐための共通判定。
 */
export function roadsideFixtureAllowed(
  lat: number,
  extL: number,
  extR: number,
  zebra0: number,
  zebra1: number,
  margin = 0.3,
): boolean {
  if (!Number.isFinite(lat)) return false
  if (lat < extL + 0.1 || lat > extR - 0.1) return false
  if (Number.isFinite(zebra0) && Number.isFinite(zebra1)) {
    const lo = Math.min(zebra0, zebra1) - margin
    const hi = Math.max(zebra0, zebra1) + margin
    if (lat >= lo && lat <= hi) return false
  }
  return true
}
