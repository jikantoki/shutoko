/**
 * Python スクリプトを、実際に動くインタプリタで実行する小さなラッパー。
 *
 * 使い方:
 *   node tools/run-python.mjs tools/osm/tile_points.py <引数...>
 *
 * 意図: Windows では `python3` が Microsoft Store のエイリアス（何もせず
 * 終了コード1で終わる、またはストアを開く）になっていることがあり、
 * npm スクリプトの後段で素の `python3` を呼ぶと、抽出が成功した後で
 * 失敗する（2026-12-26、data:street-lamps のタイル分割段で発生）。
 * run-data.mjs 経由の段はインタプリタ解決済みだが、run-data の外で
 * つなぐ段には効かないため、このラッパーを挟む。
 *
 * 解決順は run-data.mjs / aerial-tint.ts と同じ:
 *   環境変数 SHUTOKO_PYTHON（無ければ PYTHON）→
 *   Windows: py -3 → python → python3 / その他: python3 → python
 * 候補は実行前にバージョンを問い合わせて、実際に動くものだけを使う
 * （Store エイリアスはこの確認で落ちる）。標準入出力は継承し、
 * 終了コードはそのまま返す。
 */
import { spawn, spawnSync } from 'node:child_process'

const scriptArgs = process.argv.slice(2)
if (scriptArgs.length === 0) {
  console.error('[run-python] 実行する Python スクリプトを指定してください')
  process.exit(2)
}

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

const py = resolvePython()
if (!py.argv) {
  console.error(
    `[run-python] 使える Python 3 が見つかりません。試したもの: ${py.tried.join(' / ')}。` +
      'Windows で python3 が Microsoft Store のエイリアスのままだと何もせず終了します。' +
      'Python をインストールするか、環境変数 SHUTOKO_PYTHON に python.exe のパスを設定してください',
  )
  process.exit(1)
}
console.log(`[run-python] Python: ${py.executable}（${py.version}）`)

const child = spawn(py.argv[0], [...py.argv.slice(1), ...scriptArgs], {
  stdio: 'inherit',
  env: { ...process.env, PYTHONUNBUFFERED: '1' },
})
child.on('error', (err) => {
  console.error(`[run-python] コマンドを起動できませんでした: ${err.message}`)
  process.exit(1)
})
child.on('close', (code, signal) => {
  if (signal) {
    console.error(`[run-python] シグナル ${signal} で終了しました`)
    process.exit(1)
  }
  process.exit(code ?? 1)
})
