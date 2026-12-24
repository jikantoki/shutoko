/**
 * 検証するゲームのビルド。コミットごとに work/qa/builds へ置き、同じ中身なら使い回す。
 * 地図データ（約1.5GB）はビルドへ入れず、サーバーがリポジトリから直接配信する。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitInfo } from './environment.mjs'
import { REPO_ROOT, WORK_DIR } from './paths.mjs'

const BUILDS = join(WORK_DIR, 'builds')
const DATA = 'apps/client/public/data'
const git = (args, opt = {}) => execFileSync('git', ['-C', REPO_ROOT, ...args], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'], ...opt })
const envError = (m) => Object.assign(new Error(m), { environment: true })

export function resolveCommit(ref) {
  if (ref.startsWith('-')) return null
  try { return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' }).trim() } catch { return null }
}

/** 未コミットの変更まで含めた、作業中の中身の印 */
export function worktreeKey() {
  const sha = resolveCommit('HEAD')
  const h = createHash('sha256').update(git(['diff', 'HEAD', '--', 'apps', 'packages', 'package-lock.json', `:(exclude)${DATA}`]))
  const extra = git(['ls-files', '--others', '--exclude-standard', '--', 'apps', 'packages'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  for (const f of extra) { h.update(f); const p = join(REPO_ROOT, f); if (existsSync(p) && statSync(p).isFile()) h.update(readFileSync(p)) }
  const diff = h.digest('hex').slice(0, 10)
  const clean = createHash('sha256').update('').digest('hex').slice(0, 10)
  return diff === clean ? sha : `${sha}-${diff}`
}

const npm = (cwd, args, log) => {
  log(`npm ${args.join(' ')}`)
  // Windows の npm は .cmd なのでシェル経由。引数は固定文字列だけ
  const r = spawnSync('npm', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32', env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' }, windowsHide: true })
  if (r.status !== 0) throw envError(`npm ${args.join(' ')} に失敗しました\n${(r.stderr || r.stdout || r.error?.message || '').slice(-1500)}`)
}

function vite(root, out, log) {
  const bin = join(root, 'node_modules', 'vite', 'bin', 'vite.js')
  log('ゲームをビルド中…')
  const tmp = `${out}.tmp`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(out, '..'), { recursive: true })
  const r = spawnSync(process.execPath, [bin, 'build', '--outDir', tmp, '--emptyOutDir'], {
    cwd: join(root, 'apps', 'client'), encoding: 'utf8', env: { ...process.env, SHUTOKO_SKIP_PUBLIC_DATA: '1' }, windowsHide: true, maxBuffer: 1 << 28,
  })
  // ビルドできないのは環境ではなくコードの問題
  if (r.status !== 0) throw Object.assign(new Error(`ビルドに失敗しました\n${(r.stderr || r.stdout || '').slice(-3000)}`), { buildFailed: true })
  rmSync(out, { recursive: true, force: true })
  renameSync(tmp, out)
}

/** 依存関係の確認。足りないものだけ入れる */
export function ensureDeps(log) {
  if (!existsSync(join(REPO_ROOT, 'node_modules', 'vite')) || !existsSync(join(REPO_ROOT, 'node_modules', 'three'))) npm(REPO_ROOT, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], log)
  if (!process.env.QA_PLAYWRIGHT_CORE && !existsSync(join(REPO_ROOT, 'tools', 'qa', 'node_modules', 'playwright-core'))) npm(join(REPO_ROOT, 'tools', 'qa'), ['ci', '--no-audit', '--no-fund'], log)
}

/** 作業中のソースをビルドする */
export function buildCurrent({ noBuild = false, log }) {
  const key = worktreeKey()
  const out = join(BUILDS, key, 'dist')
  if (!existsSync(join(out, 'index.html'))) {
    if (noBuild) throw envError(`ビルド済みのファイルがありません（${out}）。--no-build を外してください`)
    vite(REPO_ROOT, out, log)
  }
  return { dist: out, key, git: gitInfo() }
}

/** 任意のコミットを別の場所へ取り出してビルドする。作業中のファイル・ブランチには触れない */
export function buildCommit(ref, { log }) {
  const sha = resolveCommit(ref)
  if (!sha) return null
  const dir = join(BUILDS, sha)
  const out = join(dir, 'dist')
  const info = {
    sha, branch: ref, dirty: false, subject: git(['log', '-1', '--format=%s', sha], { encoding: 'utf8' }).trim(), committedAt: git(['log', '-1', '--format=%cI', sha], { encoding: 'utf8' }).trim(),
  }
  if (!existsSync(join(out, 'index.html'))) {
    const src = join(dir, 'src')
    rmSync(src, { recursive: true, force: true })
    mkdirSync(src, { recursive: true })
    log(`${sha.slice(0, 9)} を取り出し中…`)
    const tar = join(dir, 'src.tar')
    writeFileSync(tar, git(['archive', '--format=tar', sha, '--', 'package.json', 'package-lock.json', 'tsconfig.base.json', 'packages', 'apps', `:(exclude)${DATA}`]))
    const r = spawnSync('tar', ['-xf', 'src.tar', '-C', 'src'], { cwd: dir, encoding: 'utf8', windowsHide: true })
    if (r.status !== 0) throw envError(`tar の展開に失敗しました: ${r.stderr ?? r.error?.message}`)
    rmSync(tar, { force: true })
    // 依存の版もそのコミットのものにする
    npm(src, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], log)
    vite(src, out, log)
    rmSync(src, { recursive: true, force: true, maxRetries: 5 })
  }
  const tree = (s) => { try { return git(['rev-parse', `${s}:${DATA}`], { encoding: 'utf8' }).trim() } catch { return null } }
  return { dist: out, key: sha, git: info, dataDiffers: tree(sha) !== tree('HEAD') }
}
