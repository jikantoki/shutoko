/**
 * Muse41（土地利用・鉄道の常駐削減、L3/L5）の回帰テスト。
 *
 * - タイル選択: 半径内のタイルだけを近い順に返し、存在しないセルは返さない
 * - キャッシュ上限: 件数・バイト上限で古い順に捨てる（L5）
 * - タイル境界の重複排除: 大きな面は1タイルだけが描き、所有タイルを
 *   捨てたら残ったタイルへ所有権が移って欠落しない
 * - 鉄道区間のセル境界切り分け: 合計長が元と一致し、小片は自分の
 *   セル内に収まる
 * - compact 化: id・bbox・点列が元と一致し、常駐バイト数が数えられる
 * - ジャンプ・復帰シミュレーション: 移動先で近傍が揃い、戻っても
 *   欠落・重複がない。常駐タイル数は上限を超えない
 * - manifest 検証と URL 導出（生成物なし＝旧形式フォールバック判定）
 *
 * 使い方: node --experimental-transform-types tools/test-r4-muse41-landuse-rail.ts
 */
import {
  BoundedLruCache,
  TileDedup,
  splitPolylineByCell,
  tileKeyAt,
  tilesInRadius,
} from '../apps/client/src/game/world/tileResident.ts'
import {
  compactLandUse,
  landUseBaseUrl,
  parseLandUseManifest,
} from '../apps/client/src/game/world/landuseData.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`ok: ${name}`)
  } else {
    failures++
    console.error(`NG: ${name} ${detail}`)
  }
}

// --- タイル選択 ---
{
  const all = new Set<string>()
  for (let tx = -5; tx <= 5; tx++) for (let tz = -5; tz <= 5; tz++) all.add(`${tx}_${tz}`)
  const near = tilesInRadius(2000, all, 0, 0, 3000)
  check('半径3kmのタイル数', near.length === 16, `got ${near.length}`)
  check('近い順に返る', near[0] === '-1_-1' || near[0] === '0_0' || near[0].startsWith('-1_') || near[0].startsWith('0_'))
  const sparse = new Set(['0_0', '5_5'])
  check('存在しないセルは返さない', tilesInRadius(2000, sparse, 0, 0, 6000).join() === '0_0')
  check('半径0でも自セルは入る', tilesInRadius(2000, all, 100, 100, 0).join() === '0_0')
}

// --- キャッシュ上限（L5） ---
{
  const cache = new BoundedLruCache<string>(3, 100)
  cache.set('a', 'A', 40)
  cache.set('b', 'B', 40)
  cache.set('c', 'C', 40) // バイト上限で a が捨てられる
  check('バイト上限で古い順に破棄', !cache.has('a') && cache.has('b') && cache.has('c'))
  check('破棄件数が数えられる', cache.evictions === 1)
  cache.get('b') // b を最近使用にする
  cache.set('d', 'D', 40)
  check('最近使ったものは守られる', cache.has('b') && !cache.has('c'))
  const byCount = new BoundedLruCache<number>(2, Number.MAX_SAFE_INTEGER)
  byCount.set('x', 1, 1)
  byCount.set('y', 2, 1)
  byCount.set('z', 3, 1)
  check('件数上限で破棄', byCount.size === 2 && !byCount.has('x'))
}

// --- タイル境界の重複排除 ---
{
  const dedup = new TileDedup()
  // 大きな面 id=10 は 0_0 と 1_0 の両方に入っている
  const mineA = dedup.claim('0_0', [1, 10])
  const mineB = dedup.claim('1_0', [2, 10])
  check('重複面は先のタイルだけ描く', mineA.includes(10) && !mineB.includes(10))
  const rebuild = dedup.release('0_0')
  check('所有タイル破棄で残タイルが再構築対象', rebuild.join() === '1_0')
  const mineB2 = dedup.claim('1_0', [2, 10])
  check('所有権移転後は残タイルが描く（欠落なし）', mineB2.includes(10) && mineB2.includes(2))
  dedup.release('1_0')
  check('全破棄で所有が空', dedup.ownedCount === 0)
}

// --- 鉄道区間のセル境界切り分け ---
{
  // セル境界（x=2000, 4000）をまたぐ斜めの区間
  const pts = [0, 10, 0, 3000, 20, 1000, 5000, 30, 3000]
  const pieces = splitPolylineByCell(pts, 2000)
  let total = 0
  let pieceTotal = 0
  for (let i = 0; i + 5 < pts.length; i += 3) {
    total += Math.hypot(pts[i + 3] - pts[i], pts[i + 5] - pts[i + 2])
  }
  let contained = true
  for (const [key, polys] of pieces) {
    for (const piece of polys) {
      for (let i = 0; i + 5 < piece.length; i += 3) {
        pieceTotal += Math.hypot(piece[i + 3] - piece[i], piece[i + 5] - piece[i + 2])
        const midX = (piece[i] + piece[i + 3]) / 2
        const midZ = (piece[i + 2] + piece[i + 5]) / 2
        if (tileKeyAt(midX, midZ, 2000) !== key) contained = false
      }
    }
  }
  check('小片合計長が元と一致', Math.abs(pieceTotal - total) < 1e-6, `${pieceTotal} vs ${total}`)
  check('小片は自分のセル内に収まる', contained)
  check('複数セルへ分かれる', pieces.size >= 3, `got ${pieces.size}`)
  // 境界ちょうどを通る区間でも無限ループ・欠落しない
  const onBorder = splitPolylineByCell([2000, 0, 0, 2000, 0, 5000], 2000)
  let borderLen = 0
  for (const polys of onBorder.values())
    for (const piece of polys)
      for (let i = 0; i + 5 < piece.length; i += 3)
        borderLen += Math.hypot(piece[i + 3] - piece[i], piece[i + 5] - piece[i + 2])
  check('境界上の区間も長さが保たれる', Math.abs(borderLen - 5000) < 1e-6, `got ${borderLen}`)
}

// --- compact 化 ---
{
  const compact = compactLandUse({
    polygons: [
      { k: 0, id: 42, pts: [0, 0, 100, 0, 100, 50] },
      { k: 2, pts: [-10, -20, 30, -20, 30, 40, -10, 40] },
    ],
  })
  check('compact 件数', compact.count === 2)
  check('compact id 保持・旧形式は通し番号', compact.ids[0] === 42 && compact.ids[1] === 1)
  check(
    'compact bbox',
    compact.bbox[0] === 0 && compact.bbox[1] === 100 && compact.bbox[6] === -20 && compact.bbox[7] === 40,
  )
  check('compact 点列', compact.pts[2] === 100 && compact.offsets[2] === 7)
  check('compact バイト数が正', compact.bytes > 0)
}

// --- manifest / URL ---
{
  check(
    'manifest 検証 ok',
    parseLandUseManifest({ version: 1, cell: 2000, tiles: ['0_0'] })?.cell === 2000,
  )
  check('manifest 検証 NG は null（旧形式へ）', parseLandUseManifest({ version: 2 }) === null)
  check('manifest 無しは null', parseLandUseManifest(null) === null)
  check(
    'base URL 導出',
    landUseBaseUrl('data/landuse/landuse.json') === 'data/landuse' &&
      landUseBaseUrl('/data/rail/rail.json?v=1') === '/data/rail',
  )
}

// --- ジャンプ・復帰シミュレーション（合成グリッド） ---
{
  // 各タイルに面10件、隣と共有する大きな面1件を持つ合成データ
  const cell = 2000
  const tileSet = new Set<string>()
  const tileIds = new Map<string, number[]>()
  for (let tx = -10; tx <= 10; tx++) {
    for (let tz = -10; tz <= 10; tz++) {
      const key = `${tx}_${tz}`
      tileSet.add(key)
      const ids: number[] = []
      for (let i = 0; i < 10; i++) ids.push((tx + 20) * 10000 + (tz + 20) * 100 + i)
      ids.push(999999) // 全タイル共有の大きな面
      tileIds.set(key, ids)
    }
  }
  const MAX_RESIDENT = 64
  const resident = new Set<string>()
  const dedup = new TileDedup()
  const move = (cx: number, cz: number, radius: number): number => {
    const wanted = tilesInRadius(cell, tileSet, cx, cz, radius)
    const wantedSet = new Set(wanted)
    // 遠方破棄＋上限
    for (const key of [...resident]) {
      const [tx, tz] = key.split('_').map(Number)
      const d = Math.hypot((tx + 0.5) * cell - cx, (tz + 0.5) * cell - cz)
      if (d > radius + cell * 1.5 || (resident.size >= MAX_RESIDENT && !wantedSet.has(key))) {
        resident.delete(key)
        for (const rebuildKey of dedup.release(key)) {
          if (resident.has(rebuildKey)) dedup.claim(rebuildKey, tileIds.get(rebuildKey)!)
        }
      }
    }
    for (const key of wanted) {
      if (!resident.has(key)) {
        resident.add(key)
        dedup.claim(key, tileIds.get(key)!)
      }
    }
    return wanted.length
  }
  const wantedA = move(0, 0, 6000)
  check('近傍タイルが揃う', resident.size === wantedA, `${resident.size} vs ${wantedA}`)
  check('常駐上限以下', resident.size <= MAX_RESIDENT)
  const ownedA = dedup.ownedCount
  check('共有面は1回だけ所有', ownedA === wantedA * 10 + 1, `got ${ownedA}`)
  // 遠くへジャンプ
  const wantedB = move(18000, -18000, 6000)
  check('ジャンプ先が揃う', [...resident].every((k) => tilesInRadius(cell, tileSet, 18000, -18000, 9000).includes(k)))
  check('ジャンプ後も上限以下', resident.size <= MAX_RESIDENT && resident.size >= wantedB - 0)
  check('ジャンプ後も共有面は1回だけ', dedup.ownedCount === resident.size * 10 + 1)
  // 戻る（復帰）
  move(0, 0, 6000)
  check('復帰後も欠落・重複なし', dedup.ownedCount === resident.size * 10 + 1)
  // 地図拡縮: 広域（coarse 相当）から狭域（detail）へ
  move(0, 0, 1000)
  check('縮小表示でも自セル周辺が残る', resident.size > 0 && dedup.ownedCount === resident.size * 10 + 1)
}

if (failures > 0) {
  console.error(`${failures} 件失敗`)
  process.exit(1)
}
console.log('全テスト合格')
