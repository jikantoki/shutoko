/**
 * 公園システムの構築コスト計測（タイル構築時間・三角形数・Draw Call・保持数）。
 * data/parks の実データを使い、篠崎公園付近（x=12200, z=-3950）を中心に
 * 画質・メモリ段階ごとに近傍タイルを構築して測る。
 * 実機 GPU の fps は測れない（描画はブラウザ QA 側）。ここは CPU 構築と
 * シーン規模の計測に限る。
 *
 * 使い方: node tools/bench-r3-muse-parks.ts [dataDir]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ParkSystem } from '../apps/client/src/game/world/parks/ParkSystem.ts'

const dataDir = process.argv[2] ?? 'apps/client/public/data/parks'
if (!existsSync(join(dataDir, 'manifest.json'))) {
  console.error(`manifest が無い: ${dataDir}（先に npm run data:parks）`)
  process.exit(1)
}
const manifest = JSON.parse(readFileSync(join(dataDir, 'manifest.json'), 'utf8'))
console.log(
  `coverage=${manifest.coverage} parks=${manifest.counts.parks} paths=${manifest.counts.paths} ` +
  `tiles=${Object.keys(manifest.tiles).length}`,
)

const realFetch = globalThis.fetch
globalThis.fetch = (async (url: string) => {
  const path = join(dataDir, String(url).replace(/^bench:\/\//, ''))
  return { ok: existsSync(path), json: async () => JSON.parse(readFileSync(path, 'utf8')) }
}) as never

const QUALITIES = {
  low: { treeDensity: 0.1, propDensity: 0.05, detail: false, shadows: false },
  mid: { treeDensity: 0.4, propDensity: 0.35, detail: true, shadows: false },
  high: { treeDensity: 0.7, propDensity: 0.7, detail: true, shadows: true },
  ultra: { treeDensity: 1, propDensity: 1, detail: true, shadows: true },
} as const
const RADII = { low: 500, mid: 900, high: 1400, ultra: 2000 } as const

async function run(
  name: keyof typeof QUALITIES, stage: number, cx: number, cz: number,
): Promise<void> {
  const system = new ParkSystem({
    baseUrl: 'bench://', terrain: null, net: null, quality: QUALITIES[name],
  })
  system.setMemoryStage(stage)
  const started = performance.now()
  system.start()
  let maxFrameMs = 0
  for (let i = 0; i < 600 && (system.pendingWork > 0 || i < 3); i++) {
    const t0 = performance.now()
    system.update(cx, cz, RADII[name])
    maxFrameMs = Math.max(maxFrameMs, performance.now() - t0)
    await new Promise((r) => setTimeout(r, 1))
  }
  const totalMs = performance.now() - started
  const s = system.stats
  console.log(
    `${name.padEnd(5)} stage=${stage} tiles=${s.tiles} built=${s.built} trees=${s.trees} ` +
    `triangles=${s.triangles} drawCalls=${s.drawCalls} ` +
    `buildTotal=${totalMs.toFixed(0)}ms maxUpdate=${maxFrameMs.toFixed(1)}ms ` +
    `baseball=${system.baseballLayouts.length}`,
  )
  system.dispose()
}

// 篠崎公園中心
for (const q of ['low', 'mid', 'high', 'ultra'] as const) await run(q, 0, 12200, -3950)
await run('high', 4, 12200, -3950)
await run('low', 4, 12200, -3950)
// 都心の小公園密集地（新宿付近 x=-2600, z=-400 相当）
await run('high', 0, -2600, -400)
await run('mid', 0, -2600, -400)

globalThis.fetch = realFetch
