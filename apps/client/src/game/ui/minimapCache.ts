/**
 * ミニマップ静的レイヤーのキャッシュ判定（2026-12-24 軽量化）。
 *
 * 観覧画面（/view）の全体地図は静的レイヤー（土地利用・水面・道路・
 * 鉄道・地名）をオフスクリーンへキャッシュし、毎フレームは貼り付け＋
 * 動的要素だけを描く（WorldMap の cacheStatic）。プレイ画面の
 * ミニマップは進行方向が上のため同じ手がそのまま使えず、15回/秒
 * すべてを描き直していた。土地利用は一都三県で約20万ポリゴンあり、
 * 描くたびに全件の範囲判定が走る。鉄道も全線（約42万点）の Path2D を
 * 毎回 stroke していた。
 *
 * そこで静的レイヤーを「北が上」のオフスクリーン（表示の2倍の大きさ＝
 * 半径2Rぶん）へ描いておき、毎回は回転・平行移動して貼るだけにする。
 * 向きが変わっても貼り付けの回転で済むので描き直しは不要。描き直すのは
 * 余白を使い切るほど移動したとき・縮尺が変わって落ち着いたとき・
 * レイヤーの読み込み完了や詳細タイル追加で版数が変わったときだけ。
 * 駅名・JCT名などの文字は回転させると読めないため静的側へ入れず、
 * 動的側で描く（件数は少なく、範囲判定も軸方向の粗い落としで足りる）。
 */

/** 静的キャッシュの大きさ（表示キャンバスの何倍か）。半径はこの倍率ぶん入る */
export const MINIMAP_CACHE_FACTOR = 2

export interface MinimapCacheKey {
  /** キャッシュ中心（ゲーム内座標）。描画時に進行方向へ少し寄せる */
  cx: number
  cz: number
  /** 描画時の縮尺（px/m、dpr 込み） */
  k: number
  /** 描画時の表示半径（m） */
  range: number
  /** 表示キャンバスの大きさ（px） */
  size: number
  dpr: number
  /** 静的レイヤーの版数合計（読み込み完了・詳細タイル追加で変わる） */
  version: number
  /** 細い道を出すか（表示半径で切り替わる） */
  showMinor: boolean
  /** 地下鉄の線を出すか（表示半径で切り替わる） */
  showSubway: boolean
  /** 最後に描き直した時刻（performance.now()） */
  renderedAt: number
}

export interface MinimapCacheView {
  x: number
  z: number
  /** 現在の表示半径（m） */
  range: number
  /** 現在の縮尺（px/m、dpr 込み） */
  k: number
  size: number
  dpr: number
  version: number
  showMinor: boolean
  showSubway: boolean
  /** 現在時刻（performance.now()） */
  now: number
  /** 縮尺が最後に変わった時刻（加速中の表示範囲の伸縮が落ち着くまで待つ） */
  kChangedAt: number
}

/**
 * 静的キャッシュを描き直す必要があるか。
 * 版数だけの変化は、詳細タイルや水面タイルの到着が連続する間は
 * 400ms まとめてから1回だけ描き直す（到着のたびに描き直すと
 * ジャンプ直後に静的描画が何度も走る）。
 */
export function minimapCacheNeedsRender(
  key: MinimapCacheKey | null,
  view: MinimapCacheView,
): boolean {
  if (!key) return true
  if (key.size !== view.size || key.dpr !== view.dpr) return true
  if (key.showMinor !== view.showMinor || key.showSubway !== view.showSubway) return true
  // 余白（キャッシュ半径 2R - 表示半径）を使い切る前に描き直す。
  // 表示半径が伸びた（加速した）分も余白から引く
  const margin = MINIMAP_CACHE_FACTOR * key.range - view.range
  const moved = Math.hypot(view.x - key.cx, view.z - key.cz)
  if (moved > Math.max(0, margin) * 0.92) return true
  // 縮尺: 大きく外れたら即時、少し外れたら伸縮が落ち着いてから
  // （貼り付け時の拡縮で見せる間はわずかにぼやける。/view の全体地図と同じ）
  const ratio = view.k / key.k
  if (ratio < 0.6 || ratio > 1.67) return true
  if ((ratio < 0.92 || ratio > 1.08) && view.now - view.kChangedAt > 250) return true
  if (key.version !== view.version && view.now - key.renderedAt > 400) return true
  return false
}

/**
 * 静的キャッシュ（北が上、中心 key.cx/cz、縮尺 key.k）を、進行方向が上の
 * ミニマップへ貼るための変換行列。drawImage(canvas, 0, 0) の前に
 * setTransform(...この行列) する。
 * fx/fz は前方向の単位ベクトル、half は表示キャンバスの半分の大きさ（px）。
 */
export function minimapCacheMatrix(
  key: Pick<MinimapCacheKey, 'cx' | 'cz' | 'k'>,
  view: { x: number; z: number; fx: number; fz: number; k: number },
  half: number,
  cacheSize: number,
): [number, number, number, number, number, number] {
  const rx = -view.fz
  const rz = view.fx
  const s = view.k / key.k
  const a = s * rx
  const b = s * -view.fx
  const c = s * rz
  const d = s * -view.fz
  // キャッシュ中心が画面のどこに来るか
  const uc = ((key.cx - view.x) * rx + (key.cz - view.z) * rz) * view.k + half
  const vc = -((key.cx - view.x) * view.fx + (key.cz - view.z) * view.fz) * view.k + half
  const e = uc - (a + c) * (cacheSize / 2)
  const f = vc - (b + d) * (cacheSize / 2)
  return [a, b, c, d, e, f]
}
