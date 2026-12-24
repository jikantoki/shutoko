/**
 * Docker構築・デプロイ高速化（Muse 11 / docs/r2-muse-deploy.md）の検証。
 * 実データ・Docker なしで確認できる範囲:
 *  1. サーバー起動（合成ネットワーク）: /healthz/live・/healthz/ready・
 *     /health 互換、静的配信の previous フォールバック、symlink 差し替えの
 *     再起動なし反映、SIGTERM の正常終了
 *  2. tools/deploy.sh client / rollback-client（docker・curl はスタブ）:
 *     release 配置、current/previous の原子切替、ロールバック
 *  3. tools/deploy.sh blue-green（スタブ）: Apache 転送先の切替と状態保存、
 *     2回目で元ポートへ戻ること
 *  4. Dockerfile / .dockerignore / compose の静的検証
 *     （地図データがコンテキストとイメージに入らない形になっているか）
 *
 * 使い方: node tools/test-r2-muse-deploy.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync, chmodSync, readlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
function assert(cond, msg) {
  if (cond) console.log(`OK: ${msg}`)
  else { failures++; console.error(`NG: ${msg}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- 合成ネットワーク（一般道の格子＋首都高の環状路）----
function fixtureNetwork() {
  const edges = []
  let id = 0
  const nodeId = (gx, gz) => gz * 3 + gx
  const road = (from, to, fx, fz, tx, tz, kind, opts = {}) => {
    edges.push({
      id: id++, from, to,
      pts: [fx, 0, fz, (fx + tx) / 2, 0, (fz + tz) / 2, tx, 0, tz],
      lanes: 2, width: 7, limit: 30, kind, link: false, oneway: false,
      bridge: false, tunnel: false, next: [], ...opts,
    })
  }
  for (let gz = 0; gz < 3; gz++) {
    for (let gx = 0; gx < 3; gx++) {
      if (gx < 2) road(nodeId(gx, gz), nodeId(gx + 1, gz), gx * 200, gz * 200, (gx + 1) * 200, gz * 200, 'tertiary')
      if (gz < 2) road(nodeId(gx, gz), nodeId(gx, gz + 1), gx * 200, gz * 200, gx * 200, (gz + 1) * 200, 'tertiary')
    }
  }
  const mw = id
  const ring = [[-200, -200], [600, -200], [600, 600], [-200, 600]]
  for (let i = 0; i < 4; i++) {
    road(100 + i, 100 + ((i + 1) % 4), ring[i][0], ring[i][1], ring[(i + 1) % 4][0], ring[(i + 1) % 4][1],
      'motorway', { lanes: 2, width: 10, limit: 60, oneway: true, next: [mw + ((i + 1) % 4)] })
  }
  return { version: 1, origin: { lat: 35.68, lon: 139.76 }, edges, points: [], turns: [] }
}

async function testServer() {
  const dir = mkdtempSync(join(tmpdir(), 'shutoko-r2-deploy-'))
  const dataDir = join(dir, 'data')
  mkdirSync(join(dataDir, 'road'), { recursive: true })
  mkdirSync(join(dataDir, 'bldg'), { recursive: true })
  writeFileSync(join(dataDir, 'road', 'network.json'), JSON.stringify(fixtureNetwork()))
  writeFileSync(join(dataDir, 'bldg', 'index.json'), JSON.stringify({ tiles: [] }))

  const staticRoot = join(dir, 'static')
  const mkRelease = (name, marker, extraAsset) => {
    const rel = join(staticRoot, 'releases', name)
    mkdirSync(join(rel, 'assets'), { recursive: true })
    writeFileSync(join(rel, 'index.html'),
      `<!doctype html><title>Shutoko Drive</title><meta name="description" content="x"><!-- ${marker} -->`)
    writeFileSync(join(rel, 'assets', extraAsset), `// ${marker}`)
    return rel
  }
  mkRelease('v1', 'release-v1', 'old-abc.js')
  mkRelease('v2', 'release-v2', 'new-def.js')
  symlinkSync('releases/v1', join(staticRoot, 'current'))
  symlinkSync('releases/v1', join(staticRoot, 'previous'))

  const port = 18787
  const env = {
    ...process.env,
    PORT: String(port),
    STATIC_DIR: join(staticRoot, 'current'),
    STATIC_FALLBACK_DIR: join(staticRoot, 'previous'),
    DATA_DIR: dataDir,
    TRAFFIC_COUNT: '0', GROUND_TRAFFIC: '0', BICYCLE_TRAFFIC: '0',
    ACCOUNT_API_URL: 'http://127.0.0.1:9',
    GZ_CACHE_DIR: join(dir, 'gz'),
  }
  const proc = spawn(process.execPath, ['src/index.ts'], {
    cwd: join(ROOT, 'apps/server'), env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  proc.stdout.on('data', (d) => { out += d })
  proc.stderr.on('data', (d) => { out += d })
  const base = `http://127.0.0.1:${port}`
  try {
    let ready = null
    for (let i = 0; i < 100 && !ready; i++) {
      try {
        const r = await fetch(`${base}/healthz/ready`)
        if (r.ok) ready = await r.json()
      } catch { /* 起動中 */ }
      if (!ready) await sleep(200)
    }
    assert(!!ready, 'サーバーが ready になる（合成ネットワーク）')
    assert(ready?.ready === true && typeof ready?.protocol === 'number' && typeof ready?.bootMs === 'number',
      `/healthz/ready が ready/protocol/bootMs を返す (${JSON.stringify(ready)})`)

    const live = await (await fetch(`${base}/healthz/live`)).json()
    assert(live.ok === true && live.live === true, '/healthz/live が生存を返す')

    const health = await (await fetch(`${base}/health`)).json()
    assert(health.ok === true && health.ready === true && typeof health.players === 'number'
      && typeof health.time === 'string' && typeof health.protocol === 'number',
      '/health は従来項目＋ready/bootMs を返す（互換維持）')

    const top1 = await (await fetch(`${base}/`)).text()
    assert(top1.includes('release-v1'), 'トップは current（v1）を配信する')

    const oldAsset = await fetch(`${base}/assets/old-abc.js`)
    assert(oldAsset.ok, 'current にある旧 asset が取れる')

    const dataRes = await fetch(`${base}/data/road/network.json`)
    assert(dataRes.ok, '/data/ は DATA_DIR から配信される')

    // クライアント差し替え: previous=v1 のまま current を v2 へ（再起動なし）
    unlinkSync(join(staticRoot, 'current'))
    symlinkSync('releases/v2', join(staticRoot, 'current'))
    await sleep(50)
    const top2 = await (await fetch(`${base}/`)).text()
    assert(top2.includes('release-v2'), 'symlink 差し替えが再起動なしで反映される')
    const fallback = await fetch(`${base}/assets/old-abc.js`)
    assert(fallback.ok, '差し替え後も旧 asset は previous フォールバックで取れる（古いクライアント保護）')
    const newAsset = await fetch(`${base}/assets/new-def.js`)
    assert(newAsset.ok, '新 asset が取れる')

    assert(out.includes('[起動] 工程別:'), '起動ログに工程別所要時間が出る')
  } finally {
    const exited = new Promise((r) => proc.on('exit', (code) => r(code)))
    proc.kill('SIGTERM')
    const code = await Promise.race([exited, sleep(8000).then(() => 'timeout')])
    assert(code === 0, `SIGTERM で正常終了する (exit=${code})`)
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---- deploy.sh（スタブ docker / curl）----
function stubBin(dir) {
  const bin = join(dir, 'bin')
  mkdirSync(bin, { recursive: true })
  const docker = `#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$1" in
  build)
    # --output type=local,dest=<dir> を解釈して dist もどきを作る
    for a in "$@"; do case "$a" in type=local,dest=*) dest="\${a#type=local,dest=}";; esac; done
    if [ -n "\${dest:-}" ]; then mkdir -p "$dest/assets"; echo "<!-- $STUB_MARKER -->" > "$dest/index.html"; echo x > "$dest/assets/app.js"; fi
    ;;
  inspect) echo "shutoko_default" ;;
  image) exit 0 ;;
  *) exit 0 ;;
esac
`
  const curl = `#!/usr/bin/env bash
echo "curl $*" >> "$STUB_LOG"
exit 0
`
  writeFileSync(join(bin, 'docker'), docker)
  writeFileSync(join(bin, 'curl'), curl)
  chmodSync(join(bin, 'docker'), 0o755)
  chmodSync(join(bin, 'curl'), 0o755)
  return bin
}

function runDeploy(args, env) {
  return spawnSync('bash', [join(ROOT, 'tools/deploy.sh'), ...args], {
    cwd: ROOT, env, encoding: 'utf8',
  })
}

function testDeployScript() {
  const dir = mkdtempSync(join(tmpdir(), 'shutoko-r2-deploy-sh-'))
  const bin = stubBin(dir)
  const staticDir = join(dir, 'deploy-static')
  const log = join(dir, 'stub.log')
  const baseEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    DOCKER_BIN: join(bin, 'docker'),
    CURL_BIN: join(bin, 'curl'),
    DEPLOY_STATIC_DIR: staticDir,
    DEPLOY_CLIENT_BUILD: 'docker',
    STUB_LOG: log,
    BLUEGREEN_DRAIN_SEC: '0',
  }
  try {
    let r = runDeploy(['client'], { ...baseEnv, STUB_MARKER: 'client-v1' })
    assert(r.status === 0, `deploy.sh client 1回目が成功する (${r.stderr.trim().split('\n').pop()})`)
    const cur1 = readlinkSync(join(staticDir, 'current'))
    assert(readFileSync(join(staticDir, cur1, 'index.html'), 'utf8').includes('client-v1'),
      'current が新しい release を指す')

    r = runDeploy(['client'], { ...baseEnv, STUB_MARKER: 'client-v2' })
    assert(r.status === 0, 'deploy.sh client 2回目が成功する')
    const cur2 = readlinkSync(join(staticDir, 'current'))
    const prev2 = readlinkSync(join(staticDir, 'previous'))
    assert(cur2 !== cur1 && prev2 === cur1, 'previous に1つ前が残る')

    r = runDeploy(['rollback-client'], baseEnv)
    assert(r.status === 0 && readlinkSync(join(staticDir, 'current')) === cur1,
      'rollback-client で1つ前へ戻る')

    // blue-green: Apache 設定の転送先が切り替わり、状態が保存される
    const conf = join(dir, 'shutoko.conf')
    writeFileSync(conf, 'ProxyPass / http://127.0.0.1:8787/\nProxyPassReverse / http://127.0.0.1:8787/\n')
    const bgEnv = { ...baseEnv, APACHE_PROXY_CONF: conf, APACHE_RELOAD_CMD: 'true' }
    r = runDeploy(['blue-green'], bgEnv)
    assert(r.status === 0, `deploy.sh blue-green が成功する (${r.stderr.trim().split('\n').pop()})`)
    assert(readFileSync(conf, 'utf8').includes('127.0.0.1:8797'), 'Apache 転送先が 8797 へ切り替わる')
    assert(readFileSync(join(staticDir, '.bluegreen-state'), 'utf8').includes('ACTIVE_PORT=8797'),
      'blue-green 状態が保存される')
    const stubLog = readFileSync(log, 'utf8')
    assert(stubLog.includes('stop shutoko-server'), '切替後に旧サーバーを止める')
    const prewarmAt = stubLog.indexOf('src/simCacheCli.ts build')
    assert(prewarmAt >= 0 && prewarmAt < stubLog.indexOf('run -d --name'), '新サーバーの起動前に道路網キャッシュを作る')
    assert(/run -d .*-v shutoko-sim-cache:\/app\/cache/.test(stubLog), '新サーバーへ道路網キャッシュのボリュームを付ける')
    assert(stubLog.includes('--network shutoko_default'), '新サーバーは既存ネットワークへ相乗りする（account 中継維持）')

    r = runDeploy(['blue-green'], bgEnv)
    assert(r.status === 0 && readFileSync(conf, 'utf8').includes('127.0.0.1:8787'),
      'blue-green 2回目で 8787 へ戻る')

    r = runDeploy(['server', '--dry-run'], baseEnv)
    assert(r.status === 0 && r.stdout.includes('compose build shutoko')
      && !r.stdout.includes('build account'),
      'server モードは account を再構築しない（dry-run）')
    assert(r.stdout.indexOf('simCacheCli.ts build') > r.stdout.indexOf('compose build shutoko')
      && r.stdout.indexOf('simCacheCli.ts build') < r.stdout.indexOf('compose up -d --no-build shutoko'),
      'server モードは旧サーバーを止める前にキャッシュを作る（dry-run）')
    for (const mode of ['status', 'build', 'rebuild']) {
      r = runDeploy([`cache-${mode}`, '--dry-run'], baseEnv)
      assert(r.status === 0 && r.stdout.includes(`simCacheCli.ts ${mode}`) && r.stdout.includes('/app/data:ro'), `cache-${mode} が管理コマンドを呼ぶ（dry-run）`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---- 静的検証 ----
function testStaticFiles() {
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
  assert(!/^COPY \. \./m.test(dockerfile), 'Dockerfile に COPY . . が無い（全域コピー排除）')
  assert(dockerfile.includes('SHUTOKO_SKIP_PUBLIC_DATA=1'), 'Dockerfile が public/data コピーを止める')
  assert(dockerfile.includes('--mount=type=cache'), 'Dockerfile が BuildKit キャッシュマウントを使う')
  assert(dockerfile.includes('AS client-dist'), 'client-dist 取り出しステージがある')
  assert(dockerfile.includes('HEALTHCHECK') && dockerfile.includes('/healthz/ready'),
    'HEALTHCHECK が readiness を見る')

  const ignore = readFileSync(join(ROOT, 'Dockerfile.dockerignore'), 'utf8')
  assert(ignore.includes('apps/client/public/data'), 'Dockerfile.dockerignore が地図データを除外する')
  const accountIgnore = readFileSync(join(ROOT, 'docker/account/Dockerfile.dockerignore'), 'utf8')
  assert(accountIgnore.includes('!apps/account/**') && accountIgnore.includes('apps/account/env.php'),
    'account 側コンテキストは apps/account のみに絞られ env.php を除外する')

  const compose = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8')
  assert(compose.includes('/app/data:ro'), 'compose が地図データを読み取り専用マウントする')
  assert(compose.includes('/app/static'), 'compose が静的ファイル置き場をマウントする')
  assert(compose.includes('sim-cache:/app/cache') && compose.includes('shutoko-sim-cache')
    && dockerfile.includes('ENV SIM_CACHE_DIR=/app/cache/sim'), '道路網キャッシュを永続ボリュームへ置く')
  assert(compose.includes('SHUTOKO_PORT'), 'compose のポートが変数化されている（blue-green 用）')

  const vite = readFileSync(join(ROOT, 'apps/client/vite.config.ts'), 'utf8')
  assert(vite.includes('SHUTOKO_SKIP_PUBLIC_DATA') && vite.includes('copyPublicDir'),
    'Vite 設定が環境変数で public/data コピーを止められる（既定は従来どおり）')
  assert(existsSync(join(ROOT, 'docker/entrypoint.sh')), 'entrypoint（種付け・データ欠落チェック）がある')
}

await testServer()
testDeployScript()
testStaticFiles()
if (failures > 0) {
  console.error(`\n${failures} 件失敗`)
  process.exit(1)
}
console.log('\n全て成功')
