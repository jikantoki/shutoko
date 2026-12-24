/** テスト専用ブラウザの起動。普段使いのプロファイルには触れない */
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT, WORK_DIR } from './paths.mjs'

export async function loadPlaywright() {
  const tried = []
  for (const c of [process.env.QA_PLAYWRIGHT_CORE, join(REPO_ROOT, 'tools', 'qa', 'node_modules', 'playwright-core', 'index.mjs'), 'playwright-core']) {
    if (!c) continue
    try {
      return await import(/^([/\\]|[a-zA-Z]:)/.test(c) ? pathToFileURL(c).href : c)
    } catch (e) { tried.push(`${c}: ${e.code ?? e.message}`) }
  }
  throw Object.assign(new Error(`playwright-core が見つかりません。\n  npm --prefix tools/qa ci\nを実行してください（${tried.join(' / ')}）`), { environment: true })
}

/** 使うブラウザを決める。実 Chrome → Edge → 環境変数・Playwright 付属の順 */
export function findBrowser(want = 'auto') {
  if (process.env.QA_CHROMIUM_PATH) return { name: 'custom', path: process.env.QA_CHROMIUM_PATH }
  const pf = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
  const list = process.platform === 'win32'
    ? { chrome: pf.map((p) => join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')), msedge: pf.map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')) }
    : process.platform === 'darwin'
      ? { chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'], msedge: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] }
      : { chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'], msedge: ['/usr/bin/microsoft-edge'] }
  for (const name of want === 'auto' ? ['chrome', 'msedge'] : [want]) {
    const path = (list[name] ?? []).find((p) => existsSync(p))
    if (path) return { name, path }
  }
  return null
}

export function launchArgs(cfg) {
  const args = [
    '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--enable-precise-memory-info', '--js-flags=--expose-gc',
    // 窓が裏に回っても測定を止めない
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion,Translate', '--no-first-run', '--no-default-browser-check', '--force_high_performance_gpu',
    `--window-size=${cfg.width},${cfg.height + 90}`,
  ]
  if (cfg.vsync === false) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit')
  if (cfg.gpu === 'software') args.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader')
  return args
}

let profileNo = 0

/**
 * 新しい（または渡された）専用プロファイルで開く。
 * cold は毎回新しいプロファイル、warm は同じプロファイルの2回目。
 */
export async function openBrowser(cfg, { profile = null } = {}) {
  const { chromium } = await loadPlaywright()
  const found = findBrowser(cfg.browser)
  if (!found) throw Object.assign(new Error('Chrome / Edge が見つかりません（QA_CHROMIUM_PATH で場所を指定できます）'), { environment: true })
  const dir = profile ?? join(WORK_DIR, 'profiles', `${process.pid}-${Date.now().toString(36)}-${++profileNo}`)
  mkdirSync(dir, { recursive: true })
  const context = await chromium.launchPersistentContext(dir, {
    executablePath: found.path, headless: cfg.headless, args: launchArgs(cfg),
    // Playwright の既定はソフトウェア描画への逃げ道を開く。実GPUで測るときは閉じておく
    ignoreDefaultArgs: cfg.gpu === 'hardware' ? ['--enable-unsafe-swiftshader'] : [],
    viewport: { width: cfg.width, height: cfg.height }, deviceScaleFactor: cfg.dpr, locale: 'ja-JP', timezoneId: 'Asia/Tokyo',
    serviceWorkers: 'allow', timeout: 90000,
  })
  return { context, dir, browserName: found.name, browserPath: found.path }
}

export function removeProfile(dir) {
  // Windows は終了直後にファイルを掴んでいることがある
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* 次回の起動時に片付ける */ }
}
