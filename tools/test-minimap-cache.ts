/**
 * プレイ画面マップ軽量化（2026-12-24）の回帰テスト。
 * 使い方: node tools/test-minimap-cache.ts
 *
 * - ミニマップ静的キャッシュの描き直し判定（移動・縮尺・版数・表示切替）
 * - キャッシュ貼り付け行列が従来の直接描画と同じ位置になること
 * - 土地利用の空間格子が全件走査と同じ候補・同じ並び順を返すこと
 * - 走行シミュレーションで静的描画の回数が15回/秒から激減すること
 */
import {
  minimapCacheMatrix,
  minimapCacheNeedsRender,
  type MinimapCacheKey,
  type MinimapCacheView,
} from '../apps/client/src/game/ui/minimapCache.ts'
import { BBoxGrid, type BBox } from '../apps/client/src/game/ui/bboxGrid.ts'

let failures = 0
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'OK ' : 'NG '} ${name}${detail ? `（${detail}）` : ''}`)
  if (!cond) failures++
}

const baseKey: MinimapCacheKey = {
  cx: 180, cz: 0, k: 0.475, range: 400, size: 380, dpr: 2,
  version: 3, showMinor: true, showSubway: true, renderedAt: 1000,
}
const baseView: MinimapCacheView = {
  x: 0, z: 0, range: 400, k: 0.475, size: 380, dpr: 2,
  version: 3, showMinor: true, showSubway: true, now: 2000, kChangedAt: 0,
}
check('キャッシュなしは描く', minimapCacheNeedsRender(null, baseView))
check('静止・同条件は描き直さない', !minimapCacheNeedsRender(baseKey, baseView))
check(
  '余白内（前方へ300m）の移動は描き直さない',
  !minimapCacheNeedsRender(baseKey, { ...baseView, x: 300 }),
)
check(
  '余白を使い切る移動は描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, x: 600 }),
)
check(
  '後方へ大きく戻ると描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, x: -300 }),
)
check(
  '表示半径が伸びて余白が減ると描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, range: 640, k: 0.475 * 400 / 640, kChangedAt: 2000 }),
)
check(
  '縮尺の小さい変化は伸縮中は待つ',
  !minimapCacheNeedsRender(baseKey, { ...baseView, k: 0.475 * 0.85, now: 2100, kChangedAt: 2050 }),
)
check(
  '縮尺の変化が落ち着いたら描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, k: 0.475 * 0.85, now: 2400, kChangedAt: 2050 }),
)
check(
  '縮尺が大きく外れたら即描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, k: 0.475 * 0.5, now: 2010, kChangedAt: 2005 }),
)
check(
  '版数の変化は400msまとめてから描き直す',
  !minimapCacheNeedsRender(baseKey, { ...baseView, version: 4, now: 1200 }) &&
    minimapCacheNeedsRender(baseKey, { ...baseView, version: 4, now: 1500 }),
)
check(
  '細い道・地下鉄の表示切替は描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, showMinor: false }) &&
    minimapCacheNeedsRender(baseKey, { ...baseView, showSubway: false }),
)
check(
  'キャンバス大きさ・dprの変化は描き直す',
  minimapCacheNeedsRender(baseKey, { ...baseView, size: 224 }) &&
    minimapCacheNeedsRender(baseKey, { ...baseView, dpr: 1 }),
)

// ---- 貼り付け行列 = 従来の直接変換 ----
{
  let ok = true
  let worst = 0
  for (const [fx, fz] of [[1, 0], [0, -1], [0.6, 0.8], [-0.28, -0.96]] as const) {
    const px = 1234, pz = -5678, half = 190, k = 0.4
    const key = { cx: px + fx * 180, cz: pz + fz * 180, k: 0.475 }
    const cacheSize = 760
    const [a, b, c, d, e, f] = minimapCacheMatrix(key, { x: px, z: pz, fx, fz, k }, half, cacheSize)
    const rx = -fz, rz = fx
    for (const [x, z] of [[px, pz], [px + 300, pz - 200], [px - 450, pz + 100]] as const) {
      // 従来: 直接画面座標へ
      const u0 = ((x - px) * rx + (z - pz) * rz) * k + half
      const v0 = -((x - px) * fx + (z - pz) * fz) * k + half
      // キャッシュ内座標（北が上）→ 貼り付け行列
      const su = (x - key.cx) * key.k + cacheSize / 2
      const sv = (z - key.cz) * key.k + cacheSize / 2
      const u1 = a * su + c * sv + e
      const v1 = b * su + d * sv + f
      worst = Math.max(worst, Math.abs(u0 - u1), Math.abs(v0 - v1))
      if (Math.abs(u0 - u1) > 1e-9 || Math.abs(v0 - v1) > 1e-9) ok = false
    }
  }
  check('貼り付け行列が従来変換と一致', ok, `最大誤差 ${worst.toExponential(1)}px`)
}

// ---- 土地利用の空間格子 = 全件走査 ----
{
  let seed = 987654321
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const boxes: BBox[] = []
  for (let i = 0; i < 20000; i++) {
    const x = (rnd() - 0.5) * 120000
    const z = (rnd() - 0.5) * 120000
    // たまに大きなポリゴン（海・大きな公園）を混ぜる
    const span = i % 997 === 0 ? 8000 + rnd() * 5000 : 20 + rnd() * 600
    boxes.push({ minX: x, maxX: x + span, minZ: z, maxZ: z + span * rnd() })
  }
  const grid = new BBoxGrid(boxes)
  let ok = true
  let hits = 0
  for (const [cx, cz, r] of [[0, 0, 400], [10000, -20000, 1600], [-30000, 30000, 3200], [500, 500, 800]] as const) {
    const brute = boxes
      .map((b, i) => [b, i] as const)
      .filter(([b]) => !(b.maxX < cx - r || b.minX > cx + r || b.maxZ < cz - r || b.minZ > cz + r))
      .map(([, i]) => i)
    const got = grid.query(cx, cz, r)
    hits += got.length
    if (got.length !== brute.length || got.some((v, i) => v !== brute[i])) ok = false
  }
  check('空間格子の候補が全件走査と一致（並び順含む）', ok, `候補合計 ${hits}件 / 全${boxes.length}件`)
}

// ---- 走行シミュレーション: 静的描画の回数 ----
// 15回/秒で60秒、時速60kmで直進（表示半径400m→加速で640mまで伸びる想定を
// 簡単のため半径400m固定）。従来は900回描いていた。
{
  let key: MinimapCacheKey | null = null
  let renders = 0
  const speed = 60 / 3.6
  for (let i = 0; i < 15 * 60; i++) {
    const t = i / 15
    const x = speed * t
    const view: MinimapCacheView = {
      x, z: 0, range: 400, k: 0.475, size: 380, dpr: 2,
      version: 3, showMinor: true, showSubway: true,
      now: t * 1000, kChangedAt: 0,
    }
    if (minimapCacheNeedsRender(key, view)) {
      renders++
      key = {
        cx: x + 400 * 0.45, cz: 0, k: 0.475, range: 400, size: 380, dpr: 2,
        version: 3, showMinor: true, showSubway: true, renderedAt: t * 1000,
      }
    }
  }
  check('時速60km・60秒の静的描画が従来900回から激減', renders <= 6, `${renders}回`)
}

if (failures) {
  console.error(`失敗 ${failures}件`)
  process.exit(1)
}
console.log('全件合格')
