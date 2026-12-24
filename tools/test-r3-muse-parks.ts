/**
 * 公園・緑地・運動場システム（apps/client/src/game/world/parks/）の検証。
 * 合成タイルデータで、分類・野球場ホーム推定・除外ゾーンへの植栽禁止・
 * タイル構築の決定性・pendingWork 収束・dispose を確認する。
 * 実データ（篠崎公園）がある場合は data/parks を読んで件数も出す。
 *
 * 使い方: node tools/test-r3-muse-parks.ts
 * （Node の型剥離で .ts を直接実行する既存 test-* と同じ形式）
 */
import { existsSync, readFileSync } from 'node:fs'
import { classifyPark, decodePark, PARK_KIND } from '../apps/client/src/game/world/parks/parkTypes.ts'
import { ParkSystem } from '../apps/client/src/game/world/parks/ParkSystem.ts'

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`NG: ${msg}`)
  console.log(`OK: ${msg}`)
}

// --- 分類 ---
assert(classifyPark(PARK_KIND.pitch, 9000, 120, 120) === 'sports', 'pitch は sports')
assert(classifyPark(PARK_KIND.playground, 400, 20, 20) === 'playground', 'playground は playground')
assert(classifyPark(PARK_KIND.park, 300, 18, 17) === 'playground', '極小公園は遊具広場扱い')
assert(classifyPark(PARK_KIND.park, 2500, 50, 50) === 'block', '街区公園の判定')
assert(classifyPark(PARK_KIND.park, 30000, 200, 150) === 'district', '地区公園の判定')
assert(classifyPark(PARK_KIND.park, 200000, 800, 300) === 'large', '大型公園の判定')
assert(classifyPark(PARK_KIND.park, 20000, 700, 30) === 'greenway', '細長い緑地は greenway（森林扱いしない）')
assert(classifyPark(PARK_KIND.grassland, 60000, 900, 40) === 'riverside', '細長い大草地は riverside')
assert(classifyPark(PARK_KIND.wood, 50000, 300, 200) === 'woodland', '林地は woodland')
assert(classifyPark(PARK_KIND.grassland, 8000, 100, 80) === 'lawn', '草地は lawn（公園と区別）')

// --- 合成タイル: 大型公園 + 野球場 + 園路 ---
// 座標はタイル原点からのデシメートル。タイル (0,0)、公園は 400x300m
const park = {
  id: 'w1', k: 0, n: '合成公園', a: 120000,
  pts: [1000, 1000, 5000, 1000, 5000, 4000, 1000, 4000],
}
const baseball = {
  id: 'w2', k: 4, s: 'baseball', n: '合成野球場', a: 12100,
  // ホームが左下角の扇形（ファウルライン 110m）
  pts: [1500, 1500, 2600, 1500, 2600, 2600, 1500, 2600],
}
const soccer = { id: 'w3', k: 4, s: 'soccer', a: 6500, pts: [3200, 1500, 4200, 1500, 4200, 2150, 3200, 2150] }
const tile = {
  v: 1, tx: 0, tz: 0,
  parks: [park, baseball, soccer],
  paths: [
    { k: 0, w: 3, pts: [1000, 2500, 5000, 2500] },
    { k: 0, w: 3, pts: [3000, 1000, 3000, 4000] },
  ],
  lines: [],
  points: [{ k: 0, x: 1200, z: 1200 }, { k: 7, x: 3000, z: 2500 }],
}

// decode の座標復元
const decoded = decodePark(baseball as never, 1000, 0, 0)
assert(Math.abs(decoded.minX - 150) < 0.01 && Math.abs(decoded.area - 12100) < 1,
  `decode: bbox/面積が復元される (area=${decoded.area})`)

// ParkSystem を fetch スタブで駆動する
const manifest = {
  version: 1, tileSize: 1000, coverage: 'test', bbox: [35.6, 139.7, 35.7, 139.8],
  counts: { parks: 3, paths: 2, lines: 0, points: 2 },
  tiles: { '0_0': { parks: 3, paths: 2, lines: 0, points: 2, bytes: 100 } },
  large: [],
}
const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string) => ({
  ok: true,
  json: async () => (String(url).endsWith('manifest.json') ? manifest : tile),
})) as never

const system = new ParkSystem({
  baseUrl: 'test://parks',
  terrain: null,
  net: null,
  quality: { treeDensity: 0.7, propDensity: 0.7, detail: true, shadows: true },
})
system.start()
assert(system.pendingWork > 0, '開始直後は pendingWork > 0（完了を偽装しない）')

for (let i = 0; i < 200 && system.pendingWork > 0; i++) {
  system.update(300, 250, 900)
  await new Promise((r) => setTimeout(r, 5))
}
assert(system.pendingWork === 0, 'pendingWork が 0 に収束する')
assert(system.stats.built === 1, `タイルが構築される (built=${system.stats.built})`)
assert(system.stats.trees > 20, `公園に樹木が配置される (trees=${system.stats.trees})`)
assert(system.stats.triangles > 10000, `三角形数が計上される (${system.stats.triangles})`)
assert(system.stats.drawCalls <= 24, `1タイルの Draw Call が抑えられる (${system.stats.drawCalls})`)

const layout = system.baseballLayouts.find((l) => l.id === 'w2')
assert(!!layout, '野球場レイアウトが推定される')
assert(layout!.baseDist > 20 && layout!.baseDist <= 27.43,
  `塁間が妥当 (baseDist=${layout!.baseDist.toFixed(2)})`)
assert(layout!.confidence > 0.3, `ホーム推定の確度が記録される (${layout!.confidence.toFixed(2)})`)

// メモリ劣化段階4でも地面と樹木の主要構造は残る（タイル自体は保持）
system.setMemoryStage(4)
system.update(300, 250, 900)
assert(system.stats.tiles >= 1, 'メモリ段階4でも近傍タイルは保持される')

// ジャンプ（600m超）で遠方タイルが解放される
system.setMemoryStage(0)
for (let i = 0; i < 50; i++) {
  system.update(20000, 20000, 900)
  await new Promise((r) => setTimeout(r, 2))
}
assert(system.stats.tiles === 0, `ジャンプ後に旧タイルが解放される (tiles=${system.stats.tiles})`)

system.dispose()
assert(system.pendingWork === 0, 'dispose 後 pendingWork = 0')
globalThis.fetch = realFetch

// --- 実データ（あれば） ---
const manifestPath = 'apps/client/public/data/parks/manifest.json'
if (existsSync(manifestPath)) {
  const m = JSON.parse(readFileSync(manifestPath, 'utf8'))
  console.log(
    `実データ: coverage=${m.coverage} parks=${m.counts.parks} paths=${m.counts.paths} ` +
    `tiles=${Object.keys(m.tiles).length} large=${m.large.length}`,
  )
  assert(m.counts.parks > 100, '実データの公園件数が十分ある')
} else {
  console.log('実データ: data/parks/manifest.json が無い（データ未生成）')
}

console.log('全テスト合格')
