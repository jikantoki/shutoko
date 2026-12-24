/**
 * 屋外広告プレビューのスクリーンショット生成（開発用）。
 *
 *   node tools/advertising/render-preview.mjs [出力フォルダ]
 *
 * advertising/preview.ts を rolldown で束ね、公式アイコン（原本の base64）を
 * 埋め込んだ単体HTMLにして、ヘッドレス Chrome で各シーンを撮る。
 * Chrome は QA_CHROMIUM_PATH、Playwright のキャッシュ、PATH の順に探す。
 * 前提: リポジトリのルートで npm install 済み（rolldown は vite の依存）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const outDir = resolve(process.argv[2] ?? '/tmp/shutoko-ad-preview')
mkdirSync(outDir, { recursive: true })

let bundleCode
try {
  // vite 8 の依存 rolldown で束ねる（esbuild は入っていない）
  const { rolldown } = await import(join(root, 'node_modules/rolldown/dist/index.mjs'))
  const bundle = await rolldown({
    input: join(root, 'apps/client/src/game/advertising/preview.ts'),
    logLevel: 'silent',
  })
  const generated = await bundle.generate({ format: 'iife' })
  bundleCode = generated.output[0].code
  await bundle.close()
} catch (e) {
  console.error('rolldown が見つかりません。リポジトリのルートで npm install してください', e)
  process.exit(1)
}
const iconsB64 = {
  'enoki-icon-original': {
    b64: readFileSync(
      join(root, 'apps/client/public/assets/advertising/enoki-icon-original.png.b64'),
      'utf8',
    ).replace(/\s+/g, ''),
    mimeType: 'image/png',
  },
  'tokienoki-icon-original': {
    b64: readFileSync(
      join(root, 'apps/client/public/assets/advertising/tokienoki-icon-original.jpg.b64'),
      'utf8',
    ).replace(/\s+/g, ''),
    mimeType: 'image/jpeg',
  },
}
const html = `<!doctype html><html lang="ja"><head><meta charset="UTF-8">
<title>屋外広告プレビュー</title></head><body><div id="app"></div>
<script>window.__AD_PREVIEW_ICONS_B64__=${JSON.stringify(iconsB64)}</script>
<script>${bundleCode}</script></body></html>`
const htmlPath = join(outDir, 'ad-preview.html')
writeFileSync(htmlPath, html)

function findChrome() {
  if (process.env.QA_CHROMIUM_PATH && existsSync(process.env.QA_CHROMIUM_PATH)) {
    return process.env.QA_CHROMIUM_PATH
  }
  const cache = join(homedir(), '.cache/ms-playwright')
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      for (const rel of [
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/chrome',
      ]) {
        const candidate = join(cache, dir, rel)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim()
    } catch {
      // 次の候補へ
    }
  }
  return null
}

const chrome = findChrome()
if (!chrome) {
  console.error('ヘッドレス Chrome が見つかりません。QA_CHROMIUM_PATH で指定してください')
  process.exit(1)
}

const scenes = [
  ['all-day', 'scene=all&theme=day', 1500, 4700],
  ['rooftop-day', 'scene=rooftop&theme=day', 1240, 2200],
  ['rooftop-night', 'scene=rooftop&theme=night', 1240, 2200],
  ['wall-day', 'scene=wall&theme=day', 1240, 2600],
  ['wall-night', 'scene=wall&theme=night', 1240, 2600],
  ['vertical-day', 'scene=vertical&theme=day', 1240, 1100],
  ['distance-day', 'scene=distance&theme=day', 1240, 620],
  ['mixed-day', 'scene=mixed&theme=day', 1240, 1100],
  ['rooftop-low', 'scene=rooftop&theme=day&quality=low', 1240, 2200],
  ['rates', 'scene=rates', 900, 900],
]

for (const [name, query, width, height] of scenes) {
  const out = join(outDir, `${name}.png`)
  execFileSync(
    chrome,
    [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      `--window-size=${width},${height}`,
      '--virtual-time-budget=8000',
      `--screenshot=${out}`,
      `file://${htmlPath}?${query}`,
    ],
    { stdio: 'pipe' },
  )
  console.log(`${name}.png`)
}
console.log(`出力先: ${outDir}`)
