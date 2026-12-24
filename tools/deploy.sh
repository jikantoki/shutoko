#!/usr/bin/env bash
# Shutoko Drive 高速デプロイ
#
# 従来の `docker compose -f docker-compose.yml -f docker-compose.account.yml
# --profile account up -d --build`（全サービス再構築＋再作成、構築完了から
# 復旧まで5分超）を、変更範囲ごとの最小手順に分けるためのスクリプト。
# 背景と設計は docs/r2-muse-deploy.md。
#
# 使い方:
#   tools/deploy.sh client        クライアントだけ反映（サーバー再起動なし。
#                                 dist を releases/ へ置き current symlink を
#                                 原子的に差し替える。失敗時は自動で戻す）
#   tools/deploy.sh server        ゲームサーバーだけ再構築・再作成
#                                 （account / mysql は触らない。health 失敗時は
#                                 前イメージへ自動ロールバック）
#   tools/deploy.sh account       アカウントAPIだけ再構築・再作成
#   tools/deploy.sh full          全部（従来手順の置き換え。構築は並行）
#   tools/deploy.sh blue-green    新サーバーを別ポートで起動し、ready 確認後に
#                                 Apache の転送先を切り替えて旧を止める（502ほぼゼロ）
#   tools/deploy.sh rollback-client  クライアントを1つ前の release へ戻す
#   tools/deploy.sh status        現在の release・health・イメージ容量
#   tools/deploy.sh measure       工程別所要時間の計測（構築・容量・起動ログ）
#   tools/deploy.sh cache-status  道路網キャッシュの状態（いまの地図・サーバーで使えるか）
#   tools/deploy.sh cache-build   道路網キャッシュを先に作る（あれば検査だけ。サーバーは止めない）
#   tools/deploy.sh cache-rebuild 道路網キャッシュを作り直す
#
# 共通オプション:
#   --dry-run   実行せず、実行するコマンドを表示する
#
# 主な環境変数:
#   SHUTOKO_PORT          ゲームサーバーの公開ポート（既定 8787）
#   ACCOUNT_PORT          アカウントAPIの公開ポート（既定 8788）
#   DEPLOY_STATIC_DIR     静的ファイル置き場（既定 <repo>/deploy-static）
#   HEALTH_TIMEOUT_SEC    ready 待ちの上限秒（既定 300）
#   KEEP_RELEASES         残すクライアント release 数（既定 5）
#   SHUTOKO_CACHE_VOLUME  道路網キャッシュのボリューム名（既定 shutoko-sim-cache）
#   APACHE_PROXY_CONF     blue-green で書き換える Apache 設定ファイル
#                         （127.0.0.1:8787 等の転送先を含むもの。未設定なら
#                         切替は行わず、手順を表示して両方起動したまま終わる）
#   APACHE_RELOAD_CMD     Apache 再読み込みコマンド（既定 "apachectl graceful"）
#   SHUTOKO_PUBLIC_HEALTH_URL  切替後の公開URL確認先（任意。例 https://shutoko.enoki.xyz/healthz/ready）
#   BLUEGREEN_DRAIN_SEC   切替後に旧を止めるまでの待ち秒（既定 5）
#   DEPLOY_CLIENT_BUILD   client のビルド方法。docker で強制 Docker ビルド
#                         （既定は node_modules と npm があればホスト、無ければ Docker）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DOCKER_BIN="${DOCKER_BIN:-docker}"
CURL_BIN="${CURL_BIN:-curl}"
SHUTOKO_PORT="${SHUTOKO_PORT:-8787}"
ACCOUNT_PORT="${ACCOUNT_PORT:-8788}"
DEPLOY_STATIC_DIR="${DEPLOY_STATIC_DIR:-$ROOT/deploy-static}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-300}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
DRY_RUN=0
MODE=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    client|server|account|full|blue-green|rollback-client|status|measure|cache-status|cache-build|cache-rebuild) MODE="$arg" ;;
    -h|--help) MODE="help" ;;
    *) echo "不明な引数: $arg（--help で使い方）" >&2; exit 64 ;;
  esac
done
[ -n "$MODE" ] || MODE="help"

START_SEC=$(date +%s)
PHASE_SEC=$START_SEC
log() { echo "[deploy] $*"; }
phase() {
  local now; now=$(date +%s)
  log "$1（この工程 $((now - PHASE_SEC))秒 / 合計 $((now - START_SEC))秒）"
  PHASE_SEC=$now
}
run() {
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] $*"; else "$@"; fi
}
compose() { run "$DOCKER_BIN" compose "$@"; }
compose_account() {
  run "$DOCKER_BIN" compose -f docker-compose.yml -f docker-compose.account.yml --profile account "$@"
}

# ready になるまで待つ。$1=URL $2=表示名
wait_ready() {
  local url="$1" name="$2" waited=0
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] ready 待ち: $url（最大 ${HEALTH_TIMEOUT_SEC}秒）"; return 0; fi
  while [ "$waited" -lt "$HEALTH_TIMEOUT_SEC" ]; do
    if "$CURL_BIN" -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      log "$name ready（${waited}秒待ち）: $url"
      return 0
    fi
    sleep 2; waited=$((waited + 2))
    if [ $((waited % 20)) -eq 0 ]; then log "$name 起動待ち… ${waited}秒"; fi
  done
  echo "[deploy] エラー: $name が ${HEALTH_TIMEOUT_SEC}秒以内に ready になりませんでした: $url" >&2
  return 1
}
is_ready() { "$CURL_BIN" -fsS --max-time 5 "$1" >/dev/null 2>&1; }

game_ready_url() { echo "http://127.0.0.1:${1:-$SHUTOKO_PORT}/healthz/ready"; }
account_health_url() { echo "http://127.0.0.1:$ACCOUNT_PORT/health"; }

# symlink を原子的に差し替える（$1=リンクパス $2=相対ターゲット）
swap_symlink() {
  local link="$1" target="$2" tmp
  tmp="$(dirname "$link")/.$(basename "$link").tmp.$$"
  rm -f "$tmp"
  ln -s "$target" "$tmp"
  # rename(2) で差し替え。読み手は旧か新のどちらかだけを見る
  if ! mv -Tf "$tmp" "$link" 2>/dev/null; then
    rm -f "$tmp"
    ln -sfn "$target" "$link"
  fi
}

# ---- client ----
# npm ci は node_modules を再作成するので、成功記録もその中に置く。
# lockfile が変わらなくても手動削除・dev 省略による不足を検出する。
client_deps_ok() {
  [ -x node_modules/.bin/vite ] &&
    npm ls --depth=0 --include=dev -w apps/client -w packages/shared >/dev/null
}

ensure_client_deps() {
  local stamp=node_modules/.shutoko-deploy-deps fingerprint reason
  fingerprint=$(
    { node -p 'process.version + ":" + process.platform + ":" + process.arch'
      npm --version
      sha256sum package-lock.json package.json apps/*/package.json packages/*/package.json
    } | sha256sum
  )
  if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$fingerprint" ]; then
    reason="初回または依存定義・実行環境の変更"
  elif ! client_deps_ok 2>/dev/null; then
    reason="依存パッケージの不足またはバージョン不一致"
  else
    log "クライアント依存関係を確認済み（インストール省略）"
    return 0
  fi
  log "${reason}のため npm ci を実行します"
  run npm ci --include=dev --ignore-scripts --no-audit --no-fund
  if [ "$DRY_RUN" != "1" ]; then
    if ! client_deps_ok; then
      echo "[deploy] エラー: npm ci 後もクライアント依存関係が不足しています" >&2
      return 1
    fi
    printf '%s\n' "$fingerprint" > "$stamp"
  fi
}

deploy_client() {
  local releases="$DEPLOY_STATIC_DIR/releases"
  run mkdir -p "$releases"
  local sha="unknown"
  sha=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
  local release_name
  release_name="$(date +%Y%m%d%H%M%S)-$sha-$$"
  local tmp_dist="$DEPLOY_STATIC_DIR/.tmp-dist.$$"
  run rm -rf "$tmp_dist"

  # 切替前にサーバーが生きていたか（生きていたのに切替後死んだら戻す）
  local was_ready=0
  if [ "$DRY_RUN" != "1" ] && is_ready "$(game_ready_url)"; then was_ready=1; fi

  if [ "${DEPLOY_CLIENT_BUILD:-}" != "docker" ] && [ -d "$ROOT/node_modules" ] &&
      command -v npm >/dev/null && command -v node >/dev/null; then
    ensure_client_deps
    log "クライアントをホストでビルドします（public/data はコピーしません）"
    run env SHUTOKO_SKIP_PUBLIC_DATA=1 npm -w apps/client run build:web
    run cp -a "$ROOT/apps/client/dist" "$tmp_dist"
  else
    log "クライアントを Docker でビルドします（client-dist ステージだけ取り出します）"
    run "$DOCKER_BIN" build --target client-dist --output "type=local,dest=$tmp_dist" .
  fi
  phase "クライアントビルド"

  if [ "$DRY_RUN" != "1" ] && [ ! -f "$tmp_dist/index.html" ]; then
    echo "[deploy] エラー: ビルド成果物に index.html がありません: $tmp_dist" >&2
    rm -rf "$tmp_dist"; return 1
  fi
  # index.html の mtime を確実に新しくする（サーバー側キャッシュの更新判定用）
  run touch "$tmp_dist/index.html"
  run mv "$tmp_dist" "$releases/$release_name"

  local old_target=""
  if [ -L "$DEPLOY_STATIC_DIR/current" ]; then
    old_target=$(readlink "$DEPLOY_STATIC_DIR/current" || true)
  fi
  if [ "$DRY_RUN" = "1" ]; then
    echo "[dry-run] current -> releases/$release_name へ原子的に差し替え（previous は $old_target）"
  else
    if [ -n "$old_target" ] && [ "$old_target" != "releases/$release_name" ]; then
      swap_symlink "$DEPLOY_STATIC_DIR/previous" "$old_target"
    fi
    swap_symlink "$DEPLOY_STATIC_DIR/current" "releases/$release_name"
  fi
  phase "静的ファイル差し替え（サーバー再起動なし）"

  # 確認: 切替前 ready だったのに今 ready でない／トップが取れないなら戻す
  if [ "$DRY_RUN" != "1" ] && [ "$was_ready" = "1" ]; then
    if ! is_ready "$(game_ready_url)" || ! "$CURL_BIN" -fsS --max-time 5 "http://127.0.0.1:$SHUTOKO_PORT/" >/dev/null; then
      echo "[deploy] エラー: 切替後の確認に失敗したため、前の release へ戻します" >&2
      if [ -n "$old_target" ]; then swap_symlink "$DEPLOY_STATIC_DIR/current" "$old_target"; fi
      return 1
    fi
    log "切替後の確認OK（/healthz/ready と / が応答）"
  fi

  # 古い release の掃除（current / previous の指す先は残す）
  if [ "$DRY_RUN" != "1" ]; then
    local keep_current keep_previous
    keep_current=$(readlink "$DEPLOY_STATIC_DIR/current" 2>/dev/null || true)
    keep_previous=$(readlink "$DEPLOY_STATIC_DIR/previous" 2>/dev/null || true)
    local count=0 d base
    # 新しい順に数え、KEEP_RELEASES を超えた古いものから消す
    for d in $(ls -1dt "$releases"/*/ 2>/dev/null); do
      base="releases/$(basename "$d")"
      count=$((count + 1))
      if [ "$count" -gt "$KEEP_RELEASES" ] && [ "$base" != "$keep_current" ] && [ "$base" != "$keep_previous" ]; then
        log "古い release を削除: $base"
        rm -rf "$d"
      fi
    done
  fi
  log "クライアント反映完了: releases/$release_name"
}

rollback_client() {
  local current previous
  current=$(readlink "$DEPLOY_STATIC_DIR/current" 2>/dev/null || true)
  previous=$(readlink "$DEPLOY_STATIC_DIR/previous" 2>/dev/null || true)
  if [ -z "$previous" ]; then
    echo "[deploy] エラー: previous が無いため戻せません" >&2; return 1
  fi
  log "クライアントを戻します: $current -> $previous"
  if [ "$DRY_RUN" = "1" ]; then
    echo "[dry-run] current と previous を入れ替え"
  else
    swap_symlink "$DEPLOY_STATIC_DIR/current" "$previous"
    if [ -n "$current" ]; then swap_symlink "$DEPLOY_STATIC_DIR/previous" "$current"; fi
  fi
  phase "クライアントロールバック"
}

# ---- server / account / full ----
tag_prev() {
  # $1=イメージ名。現在のイメージを :prev-deploy へ退避（ロールバック用）
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] $DOCKER_BIN tag $1 $1:prev-deploy（あれば）"; return 0; fi
  if "$DOCKER_BIN" image inspect "$1" >/dev/null 2>&1; then
    "$DOCKER_BIN" tag "$1" "$1:prev-deploy"
    log "現行イメージを退避: $1:prev-deploy"
  fi
}
rollback_image() {
  # $1=イメージ名。退避イメージへ戻す
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] $DOCKER_BIN tag $1:prev-deploy $1"; return 0; fi
  if "$DOCKER_BIN" image inspect "$1:prev-deploy" >/dev/null 2>&1; then
    "$DOCKER_BIN" tag "$1:prev-deploy" "$1"
    log "イメージを戻しました: $1"
    return 0
  fi
  echo "[deploy] 警告: 退避イメージ $1:prev-deploy が無いため戻せません" >&2
  return 1
}

# ---- 道路網キャッシュ ----
# 新しいイメージで、サーバーを起動せずにキャッシュの管理コマンドを動かす。$1=status|build|rebuild
sim_cache() {
  load_env_keys
  run "$DOCKER_BIN" run --rm --entrypoint node \
    -v "${SHUTOKO_DATA_PATH:-$ROOT/apps/client/public/data}:/app/data:ro" \
    -v "${SHUTOKO_CACHE_VOLUME:-shutoko-sim-cache}:/app/cache" \
    "${SHUTOKO_IMAGE:-shutoko-server}" src/simCacheCli.ts "$1"
}
# 旧サーバーを止める前に、新しいサーバー用のキャッシュを作っておく（停止時間から構築を外すため）。
# 失敗しても、新サーバーが起動時に自分で作るのでデプロイは続ける
prewarm_sim_cache() {
  log "道路網キャッシュを確認します（なければ作ります。稼働中のサーバーは止めません。一時的に約2GB使います）"
  if ! sim_cache build; then
    echo "[deploy] 警告: キャッシュを事前に作れませんでした。新サーバーが起動時に作ります（起動が1分前後長くなります）" >&2
  fi
  phase "道路網キャッシュの事前生成"
}

deploy_server() {
  tag_prev shutoko-server
  log "ゲームサーバーだけ再構築します（account / mysql は触りません）"
  compose build shutoko
  phase "shutoko イメージ構築"
  prewarm_sim_cache
  compose up -d --no-build shutoko
  if ! wait_ready "$(game_ready_url)" "ゲームサーバー"; then
    echo "[deploy] 自動ロールバックします" >&2
    rollback_image shutoko-server || true
    compose up -d --no-build --force-recreate shutoko
    wait_ready "$(game_ready_url)" "ゲームサーバー（ロールバック後）" || true
    return 1
  fi
  phase "ゲームサーバー再作成〜ready"
}

deploy_account() {
  tag_prev shutoko-account
  log "アカウントAPIだけ再構築します（ゲームサーバーは触りません）"
  compose_account build account
  phase "account イメージ構築"
  compose_account up -d --no-build account
  if ! wait_ready "$(account_health_url)" "アカウントAPI"; then
    echo "[deploy] 自動ロールバックします" >&2
    rollback_image shutoko-account || true
    compose_account up -d --no-build --force-recreate account
    wait_ready "$(account_health_url)" "アカウントAPI（ロールバック後）" || true
    return 1
  fi
  phase "アカウントAPI再作成〜ready"
}

deploy_full() {
  tag_prev shutoko-server
  tag_prev shutoko-account
  log "全サービスを再構築します（構築は BuildKit が並行実行）"
  compose_account build shutoko account
  phase "イメージ構築（shutoko + account）"
  prewarm_sim_cache
  compose_account up -d --no-build
  local ok=1
  wait_ready "$(game_ready_url)" "ゲームサーバー" || ok=0
  wait_ready "$(account_health_url)" "アカウントAPI" || ok=0
  if [ "$ok" != "1" ]; then
    echo "[deploy] 自動ロールバックします" >&2
    rollback_image shutoko-server || true
    rollback_image shutoko-account || true
    compose_account up -d --no-build --force-recreate shutoko account
    wait_ready "$(game_ready_url)" "ゲームサーバー（ロールバック後）" || true
    wait_ready "$(account_health_url)" "アカウントAPI（ロールバック後）" || true
    return 1
  fi
  phase "全サービス再作成〜ready"
}

# ---- blue-green ----
# .env から必要なキーだけを環境へ取り込む（値は表示しない）
load_env_keys() {
  [ -f "$ROOT/.env" ] || return 0
  local key value
  for key in ACCOUNT_INTERNAL_KEY ADMIN_USERS TRAFFIC_COUNT GROUND_TRAFFIC BICYCLE_TRAFFIC NODE_OPTIONS SHUTOKO_DATA_PATH SHUTOKO_CACHE_VOLUME; do
    if [ -z "${!key:-}" ]; then
      value=$(grep -E "^${key}=" "$ROOT/.env" | tail -1 | cut -d= -f2- || true)
      if [ -n "$value" ]; then export "$key=$value"; fi
    fi
  done
}

deploy_blue_green() {
  local state_file="$DEPLOY_STATIC_DIR/.bluegreen-state"
  run mkdir -p "$DEPLOY_STATIC_DIR"
  local active_port=8787 active_container=shutoko-server
  if [ -f "$state_file" ]; then
    # shellcheck disable=SC1090
    . "$state_file"
    active_port="${ACTIVE_PORT:-8787}"
    active_container="${ACTIVE_CONTAINER:-shutoko-server}"
  fi
  local next_port next_container
  if [ "$active_port" = "8787" ]; then next_port=8797; else next_port=8787; fi
  next_container="shutoko-server-$next_port"
  log "blue-green: 現行 $active_container(:$active_port) -> 新規 $next_container(:$next_port)"

  # 新旧同時起動のメモリ確認（キャッシュの生成で一時的に約2GB、新サーバーの常駐は約0.9GB）
  if command -v free >/dev/null 2>&1; then
    local avail_mb
    avail_mb=$(free -m | awk '/^Mem:/ {print $7}')
    log "空きメモリ（available）: ${avail_mb}MB（キャッシュ生成の目安 約2GB・新サーバー常駐 約0.9GB）"
    if [ -n "$avail_mb" ] && [ "$avail_mb" -lt 3072 ]; then
      echo "[deploy] 警告: 空きメモリが 3GB 未満です。新旧同時起動で逼迫する恐れがあります" >&2
    fi
  fi

  tag_prev shutoko-server
  compose build shutoko
  phase "shutoko イメージ構築（旧サーバーは稼働中）"
  prewarm_sim_cache

  # 既存の compose ネットワークへ相乗りさせる（account へ http://account:80 で
  # 届くため。別プロジェクトで起動するとネットワークが分かれて中継が壊れる）
  local network=""
  if [ "$DRY_RUN" != "1" ]; then
    network=$("$DOCKER_BIN" inspect "$active_container" \
      --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' 2>/dev/null || true)
    # 停止済みの同名コンテナが残っていたら片付ける（前回の旧）
    "$DOCKER_BIN" rm -f "$next_container" >/dev/null 2>&1 || true
  fi
  load_env_keys
  local -a run_args=(
    run -d --name "$next_container" --restart unless-stopped
    -p "127.0.0.1:$next_port:8787"
    -v "${SHUTOKO_DATA_PATH:-$ROOT/apps/client/public/data}:/app/data:ro"
    -v "$DEPLOY_STATIC_DIR:/app/static"
    -v "${SHUTOKO_CACHE_VOLUME:-shutoko-sim-cache}:/app/cache"
    -e ACCOUNT_API_URL=http://account:80
    -e "NODE_OPTIONS=${NODE_OPTIONS:---max-old-space-size=6144}"
    -e "TRAFFIC_COUNT=${TRAFFIC_COUNT:-54000}"
    -e "GROUND_TRAFFIC=${GROUND_TRAFFIC:-315000}"
    -e "BICYCLE_TRAFFIC=${BICYCLE_TRAFFIC:-15000}"
    -e START_HOUR=17 -e DAY_MINUTES=20 -e ADMIN_TOKEN=
  )
  if [ -n "$network" ]; then run_args+=(--network "$network"); fi
  if [ -n "${ACCOUNT_INTERNAL_KEY:-}" ]; then run_args+=(-e ACCOUNT_INTERNAL_KEY); fi
  if [ -n "${ADMIN_USERS:-}" ]; then run_args+=(-e ADMIN_USERS); fi
  run_args+=(shutoko-server)
  run "$DOCKER_BIN" "${run_args[@]}"
  phase "新サーバー起動（旧サーバーは稼働中）"

  if ! wait_ready "$(game_ready_url "$next_port")" "新ゲームサーバー"; then
    echo "[deploy] 新サーバーが ready にならないため、切替せずに片付けます（旧は無傷）" >&2
    run "$DOCKER_BIN" rm -f "$next_container"
    return 1
  fi
  phase "新サーバー ready（この間も旧が配信中＝502なし）"

  if [ -z "${APACHE_PROXY_CONF:-}" ]; then
    cat <<EOF
[deploy] APACHE_PROXY_CONF が未設定のため、転送先の切替は行っていません。
[deploy] 新サーバーは http://127.0.0.1:$next_port で ready です。切替は手動で:
[deploy]   1. Apache 設定の転送先 127.0.0.1:$active_port を 127.0.0.1:$next_port へ書き換える
[deploy]   2. apachectl graceful
[deploy]   3. 公開URLで確認してから旧を止める: docker stop $active_container
[deploy] 次回から自動化する場合は APACHE_PROXY_CONF=<設定ファイル> を付けて実行してください。
EOF
    return 3
  fi

  local backup="$APACHE_PROXY_CONF.bak-$(date +%Y%m%d%H%M%S)"
  run cp -a "$APACHE_PROXY_CONF" "$backup"
  log "Apache 転送先を切り替えます: $active_port -> $next_port（バックアップ: $backup）"
  if [ "$DRY_RUN" = "1" ]; then
    echo "[dry-run] sed -i 転送先ポート $active_port -> $next_port $APACHE_PROXY_CONF"
    echo "[dry-run] ${APACHE_RELOAD_CMD:-apachectl graceful}"
  else
    sed -i "s/127\.0\.0\.1:$active_port/127.0.0.1:$next_port/g; s/localhost:$active_port/localhost:$next_port/g" "$APACHE_PROXY_CONF"
    if ! grep -q ":$next_port" "$APACHE_PROXY_CONF"; then
      echo "[deploy] エラー: 設定内に転送先ポート $active_port が見つかりません。元に戻します" >&2
      cp -a "$backup" "$APACHE_PROXY_CONF"
      run "$DOCKER_BIN" rm -f "$next_container"
      return 1
    fi
    sh -c "${APACHE_RELOAD_CMD:-apachectl graceful}"
  fi
  phase "Apache 切替"

  # 公開経路の確認（指定があれば）。失敗したら転送先を戻す（旧はまだ生きている）
  if [ -n "${SHUTOKO_PUBLIC_HEALTH_URL:-}" ] && [ "$DRY_RUN" != "1" ]; then
    if ! wait_ready "$SHUTOKO_PUBLIC_HEALTH_URL" "公開URL"; then
      echo "[deploy] 公開URL確認に失敗したため、転送先を旧へ戻します" >&2
      cp -a "$backup" "$APACHE_PROXY_CONF"
      sh -c "${APACHE_RELOAD_CMD:-apachectl graceful}" || true
      run "$DOCKER_BIN" rm -f "$next_container"
      return 1
    fi
  fi

  # 既存 WebSocket は旧に残る。少し待ってから旧を止めると、切断（1012）を受けた
  # クライアントが自動再接続して新へ移る
  log "旧サーバーを止めるまで ${BLUEGREEN_DRAIN_SEC:-5}秒待ちます（既存接続の猶予）"
  [ "$DRY_RUN" = "1" ] || sleep "${BLUEGREEN_DRAIN_SEC:-5}"
  run "$DOCKER_BIN" stop "$active_container"
  if [ "$DRY_RUN" != "1" ]; then
    printf 'ACTIVE_PORT=%s\nACTIVE_CONTAINER=%s\n' "$next_port" "$next_container" > "$state_file"
  fi
  phase "旧サーバー停止・状態保存"
  log "blue-green 切替完了: $next_container(:$next_port) が現行です。旧 $active_container は停止済み（ロールバック用に残置）"
  log "ロールバックする場合は Apache 転送先を $active_port へ戻して graceful し、docker start $active_container してください"
}

# ---- status / measure ----
show_status() {
  log "静的ファイル: current=$(readlink "$DEPLOY_STATIC_DIR/current" 2>/dev/null || echo なし) previous=$(readlink "$DEPLOY_STATIC_DIR/previous" 2>/dev/null || echo なし)"
  if [ -d "$DEPLOY_STATIC_DIR/releases" ]; then
    log "releases:"; ls -1t "$DEPLOY_STATIC_DIR/releases" | head -10 | sed 's/^/  /'
  fi
  log "ゲームサーバー ready: $(game_ready_url)"
  "$CURL_BIN" -fsS --max-time 5 "$(game_ready_url)" || echo "  （応答なし）"
  echo
  log "アカウントAPI health: $(account_health_url)"
  "$CURL_BIN" -fsS --max-time 5 "$(account_health_url)" || echo "  （応答なし）"
  echo
  if [ "$DRY_RUN" != "1" ]; then
    "$DOCKER_BIN" images shutoko-server shutoko-account --format '  {{.Repository}}:{{.Tag}} {{.Size}}' 2>/dev/null || true
    "$DOCKER_BIN" ps --filter 'name=shutoko' --format '  {{.Names}} {{.Status}} {{.Ports}}' 2>/dev/null || true
  fi
}

measure() {
  log "ビルドコンテキストの規模"
  echo "  リポジトリ全ファイル: $(git ls-files | wc -l)"
  echo "  地図データ: $(git ls-files apps/client/public/data | wc -l) ファイル / $(du -sh apps/client/public/data 2>/dev/null | cut -f1)"
  echo "  コンテキスト対象（shared+client+server、data除く）: $(git ls-files packages/shared apps/client apps/server | grep -vc 'public/data' || true) ファイル"
  log "イメージ容量"
  if [ "$DRY_RUN" != "1" ]; then
    "$DOCKER_BIN" images shutoko-server shutoko-account --format '  {{.Repository}}:{{.Tag}} {{.Size}}' 2>/dev/null || echo "  （docker なし／未構築）"
  fi
  log "差分ビルド時間（キャッシュが効いた状態）"
  local t0; t0=$(date +%s)
  compose build shutoko
  echo "  shutoko build: $(( $(date +%s) - t0 ))秒"
  t0=$(date +%s)
  compose_account build account
  echo "  account build: $(( $(date +%s) - t0 ))秒"
  log "サーバー起動工程（直近の起動ログ）"
  if [ "$DRY_RUN" != "1" ]; then
    "$DOCKER_BIN" logs shutoko-server 2>/dev/null | grep -E '^\[起動\]|^\[メモリ\]|^\[キャッシュ\]' | tail -5 || echo "  （ログなし）"
  fi
}

case "$MODE" in
  client) deploy_client ;;
  server) deploy_server ;;
  account) deploy_account ;;
  full) deploy_full ;;
  blue-green) deploy_blue_green ;;
  rollback-client) rollback_client ;;
  status) show_status ;;
  measure) measure ;;
  cache-status) sim_cache status ;;
  cache-build) sim_cache build ;;
  cache-rebuild) sim_cache rebuild ;;
  help)
    sed -n '2,44p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
esac
phase "完了"
