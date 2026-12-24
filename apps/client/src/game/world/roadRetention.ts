/**
 * 道路タイルの保持・破棄と遠方路面（farSurface）の判定
 * （Android OOM 対策・Issue #1 項目4）。
 *
 * 背景: 道路タイル（1km四方）は表示半径＋タイル対角分（約710m）で
 * 生成・表示するが、破棄はそこからさらに +1,500m 離れるまで行われず、
 * 低画質（表示半径600m）では表示約5タイルに対し保持約25タイルと
 * 過大だった。保持タイルはジオメトリを GPU に持ち続けるため、
 * Android のメモリ上限に直接効く。
 *
 * 低画質では保持マージンを +300m に縮める（保持は
 * 中心距離 600+710+300=1,610m 以内 ≒ 約9タイル）。
 * 戻ってきたら作り直す（生成は近い順・上限付きで、表示範囲に入る
 * タイルは通常の移動では先行して作られる）。振り向き・往復での
 * 作り直し頻度は上がるが、表示範囲そのものは変えない。
 * 中画質以上は従来どおり +1,500m（広い表示半径では保持の
 * ヒステリシスが効いて作り直しを抑えるため）。
 *
 * 破棄上限は1回の update（0.5秒ごと）あたりの個数。従来は4個で、
 * ジャンプ直後や画質を下げた直後は余分なタイルが何秒も残った。
 * 低画質では16個に上げ、遠い順に捨てる（RoadBuilder.update 側）。
 * 破棄は traverse＋dispose だけで生成よりずっと安い。
 *
 * farSurface は「FAR_R（1,600m）より遠いタイルの模様なし路面」で、
 * 近い路面ジオメトリを1つに複製したもの。低画質の表示範囲
 * （中心距離 最大約1,310m、矩形距離はそれ以下）では LOD2
 * （farSurface を出す条件）に到達しないため、複製を作るだけ無駄になる。
 * ただしカスタムで lite のまま道路表示半径を大きくした場合は
 * LOD2 に到達しうるので、その場合だけ従来どおり作る。
 */

/** 表示範囲（半径＋タイル対角分）からさらに離れたら破棄するマージン（m） */
export function roadKeepMarginM(lite: boolean): number {
  return lite ? 300 : 1500
}

/** 1回の update で破棄するタイル数の上限 */
export function roadDisposeBudget(lite: boolean): number {
  return lite ? 16 : 4
}

/**
 * farSurface（遠方用の模様なし路面の複製）を作る必要があるか。
 * radius は道路表示半径（m）、tileSize はタイル一辺（m）、
 * farR は LOD2 に切り替わる矩形距離（m）。
 * タイル中心距離の上限は radius + tileSize*0.71 で、矩形距離は
 * 中心距離以下なので、この上限が farR 以下なら LOD2 には到達しない。
 * 中画質以上は従来どおり常に作る。
 */
export function farSurfaceNeeded(lite: boolean, radius: number, tileSize: number, farR: number): boolean {
  if (!lite) return true
  return radius + tileSize * 0.71 > farR
}

/**
 * 表示半径内でまだ生成できていない道路タイル数（最終処理の残作業用）。
 *
 * RoadBuilder.update の want と同じ条件で数える: 中心距離が
 * radius + tileSize*0.71 未満で、タイル索引にあり、未生成のもの。
 * want 件数と予算から差し引く方式だと、addStreamed / evictStreamed で
 * 生成済みタイルが捨てられた直後や、生成が途中で終わらなかった場合に
 * 実際の残数とずれる（残っているのに0と出る）ため、実状態から数え直す。
 * 走査は表示範囲の格子だけ（低画質で最大16セル程度）で軽い。
 */
export function roadPendingCount(
  x: number,
  z: number,
  radius: number,
  tileSize: number,
  hasTile: (key: string) => boolean,
  isBuilt: (key: string) => boolean,
): number {
  const r = radius + tileSize * 0.71
  const tx0 = Math.floor((x - r) / tileSize), tx1 = Math.floor((x + r) / tileSize)
  const tz0 = Math.floor((z - r) / tileSize), tz1 = Math.floor((z + r) / tileSize)
  let n = 0
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let tz = tz0; tz <= tz1; tz++) {
      const d = Math.hypot((tx + 0.5) * tileSize - x, (tz + 0.5) * tileSize - z)
      if (d >= r) continue
      const key = `${tx}_${tz}`
      if (hasTile(key) && !isBuilt(key)) n++
    }
  }
  return n
}

/**
 * 1回の update で生成する道路タイル数の上限。
 *
 * 初回、または未生成タイルの矩形が現在地から600m以内にあるときは
 * 足元まわり（中心1200m以内、最低4枚）を即時生成し、それ以外は
 * 近い順に2枚ずつ作ってフレーム落ちを避ける。
 * 判定をタイル中心距離ではなく矩形距離にするのは、タイルの角に
 * 立っていると中心が700m超でも足元のタイルが未生成（addStreamed の
 * 汚れ・破棄直後）で、中心基準だと2枚/回（更新は0.5秒ごと）しか
 * 作り直せず足元に穴が残るため。生成する総量と表示範囲は変えない。
 */
export function roadBuildBudget(primed: boolean, nearestRectDist: number | null, nearCount: number): number {
  if (!primed || (nearestRectDist !== null && nearestRectDist < 600)) return Math.max(4, nearCount)
  return 2
}

/**
 * 保持されるタイル数の目安（中心が保持半径内に入る1km格子の数）。
 * 密度1タイル/km²で円面積から見積もる。テストと docs の根拠用。
 */
export function estimatedKeptTiles(radius: number, tileSize: number, lite: boolean): number {
  const keepR = (radius + tileSize * 0.71 + roadKeepMarginM(lite)) / 1000
  return Math.PI * keepR * keepR * (1000 / tileSize) ** 2
}
