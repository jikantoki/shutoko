/**
 * data:* スクリプト共通の実行ラッパー。
 *
 * 使い方:
 *   node tools/run-data.mjs --label data:parking \
 *     --out apps/client/public/data/parking/parking.json \
 *     -- python3 tools/osm/extract_parking.py apps/client/public/data/parking/parking.json
 *
 * やること:
 * - 開始（時刻・コマンド）、実行中（30秒ごとの経過）、完了／失敗（所要時間・
 *   終了コード）を必ずコンソールに出す。出力が空のまま終わる状態を作らない
 * - Python は実際に動くインタプリタを探して使う。Windows では python3 が
 *   Microsoft Store のエイリアス（何もせず終了する）になっていることがあり、
 *   そのまま使うと「出力なし・成功扱い」で終わってしまうため、実行前に
 *   バージョンを確認し、py -3 / python / python3 の順で使えるものを選ぶ。
 *   明示したいときは環境変数 SHUTOKO_PYTHON にパスを入れる
 * - 成功時は --out の生成ファイルのサイズと更新時刻を出し、ファイルが
 *   作られていない／更新されていない場合は失敗として終了コード1にする
 *   （--allow-unchanged を付けた場合は更新チェックをしない）
 * - --out-dir はフォルダのファイル数と合計サイズを出す（更新チェックなし）
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
let label = 'data'
const outs = []
const outDirs = []
let allowUnchanged = false
let cmd = []
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--') {
    cmd = args.slice(i + 1)
    break
  } else if (a === '--label') label = args[++i]
  else if (a === '--out') outs.push(args[++i])
  else if (a === '--out-dir') outDirs.push(args[++i])
  else if (a === '--allow-unchanged') allowUnchanged = true
  else {
    console.error(`[data] 不明なオプション: ${a}`)
    process.exit(2)
  }
}
if (cmd.length === 0) {
  console.error('[data] 実行するコマンドがありません（-- の後ろに書いてください）')
  process.exit(2)
}

const t0 = Date.now()
const elapsed = () => {
  const sec = (Date.now() - t0) / 1000
  return sec < 60 ? `${sec.toFixed(1)}秒` : `${Math.floor(sec / 60)}分${(sec % 60).toFixed(1).padStart(4, '0')}秒`
}
const log = (msg) => console.log(`[data:${label} +${elapsed()}] ${msg}`)
const fail = (msg, code = 1) => {
  console.error(`[data:${label} +${elapsed()}] 失敗: ${msg}（終了コード ${code}）`)
  process.exit(code)
}
const sizeText = (size) =>
  size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1024 / 1024).toFixed(2)} MB`

// Python インタプリタの解決（実際に動くものだけを使う）
function resolvePython() {
  const candidates = []
  const explicit = process.env.SHUTOKO_PYTHON || process.env.PYTHON
  if (explicit) candidates.push([explicit])
  else if (process.platform === 'win32') candidates.push(['py', '-3'], ['python'], ['python3'])
  else candidates.push(['python3'], ['python'])
  const tried = []
  for (const cand of candidates) {
    const probe = spawnSync(
      cand[0],
      [...cand.slice(1), '-c', 'import sys; print(sys.executable); print(".".join(map(str, sys.version_info[:3])))'],
      { encoding: 'utf8', timeout: 15000 },
    )
    const lines = (probe.stdout ?? '').trim().split(/\r?\n/)
    const version = lines[1] ?? ''
    if (probe.status === 0 && /^\d+\.\d+\.\d+$/.test(version)) {
      return { argv: cand, executable: lines[0], version }
    }
    tried.push(`${cand.join(' ')}（終了コード ${probe.status ?? '起動不可'}）`)
  }
  return { tried }
}

let argv = cmd
if (['python', 'python3', 'py'].includes(cmd[0])) {
  const py = resolvePython()
  if (!py.argv) {
    fail(
      `使える Python 3 が見つかりません。試したもの: ${py.tried.join(' / ')}。` +
        'Windows で python3 が Microsoft Store のエイリアスのままだと何もせず終了します。' +
        'Python をインストールするか、環境変数 SHUTOKO_PYTHON に python.exe のパスを設定してください',
    )
  }
  log(`Python: ${py.executable}（${py.version}）`)
  argv = [...py.argv, ...cmd.slice(1)]
} else if (cmd[0] === 'node') {
  argv = [process.execPath, ...cmd.slice(1)]
}

const before = new Map(outs.map((p) => [p, existsSync(p) ? statSync(p).mtimeMs : null]))
log(`開始: ${argv.join(' ')}`)
if (outs.length) log(`生成先: ${outs.join(', ')}`)
if (outDirs.length) log(`生成先フォルダ: ${outDirs.join(', ')}`)

const child = spawn(argv[0], argv.slice(1), {
  stdio: 'inherit',
  env: { ...process.env, PYTHONUNBUFFERED: '1' },
})
const heartbeat = setInterval(() => log('実行中です（出力がない間も処理は続いています）'), 30000)
heartbeat.unref()

child.on('error', (err) => {
  clearInterval(heartbeat)
  fail(`コマンドを起動できませんでした: ${err.message}`)
})
child.on('close', (code, signal) => {
  clearInterval(heartbeat)
  if (signal) fail(`シグナル ${signal} で終了しました`, 1)
  if (code !== 0) fail(`スクリプトがエラーで終了しました`, code ?? 1)
  let ok = true
  for (const p of outs) {
    if (!existsSync(p)) {
      console.error(`[data:${label} +${elapsed()}] 生成ファイルがありません: ${p}`)
      ok = false
      continue
    }
    const st = statSync(p)
    const updated = before.get(p) === null || st.mtimeMs > before.get(p)
    log(`生成: ${p}（${sizeText(st.size)}${updated ? '' : '、未更新'}）`)
    if (!updated && !allowUnchanged) {
      console.error(
        `[data:${label} +${elapsed()}] スクリプトは成功扱いで終わりましたが ${p} が更新されていません。` +
          '本当に実行されたか確認してください（Windows の python3 エイリアス等）',
      )
      ok = false
    }
  }
  for (const dir of outDirs) {
    if (!existsSync(dir)) {
      console.error(`[data:${label} +${elapsed()}] 生成先フォルダがありません: ${dir}`)
      ok = false
      continue
    }
    let files = 0
    let total = 0
    const walk = (d) => {
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (entry.isFile()) {
          files++
          total += statSync(p).size
        }
      }
    }
    walk(dir)
    log(`生成: ${dir}（${files} ファイル、合計 ${sizeText(total)}）`)
  }
  if (!ok) fail('生成物を確認できませんでした', 1)
  log('完了しました')
})
