#!/bin/sh
# ゲームサーバー起動前の下ごしらえ。
# 1. 静的ファイル置き場（STATIC_DIR=.../current）が空なら、イメージ内の
#    種付け用 dist から releases/ へ複製して current symlink を張る。
#    2回目以降（tools/deploy.sh client で差し替え済み）は何もしない。
# 2. 地図データ（DATA_DIR、読み取り専用マウント）が無ければ、
#    何をすればよいか分かる文面で止める（黙って 404 を配らない）。
set -eu

STATIC_DIR="${STATIC_DIR:-/app/static/current}"
STATIC_SEED_DIR="${STATIC_SEED_DIR:-/app/apps/client/dist}"
DATA_DIR="${DATA_DIR:-/app/data}"

if [ ! -f "$STATIC_DIR/index.html" ] && [ -f "$STATIC_SEED_DIR/index.html" ]; then
  static_root=$(dirname "$STATIC_DIR")
  if mkdir -p "$static_root/releases" 2>/dev/null; then
    seed_release="$static_root/releases/seed-$(date +%Y%m%d%H%M%S)"
    mkdir -p "$seed_release"
    cp -a "$STATIC_SEED_DIR/." "$seed_release/"
    # symlink の差し替えは rename で原子的に行う（配信中の読み手が
    # 中途半端な状態を見ないため）
    ln -s "releases/$(basename "$seed_release")" "$static_root/.current.tmp.$$"
    mv -Tf "$static_root/.current.tmp.$$" "$STATIC_DIR" 2>/dev/null \
      || { rm -f "$static_root/.current.tmp.$$"; ln -sfn "releases/$(basename "$seed_release")" "$STATIC_DIR"; }
    # ホスト側の tools/deploy.sh（一般ユーザー）が後から release を追加・
    # symlink 差し替えできるよう、置き場だけ全員書ける形にしておく
    # （コンテナは root で動くため、そのままだとホスト側が書けない）
    chmod 777 "$static_root" "$static_root/releases" 2>/dev/null || true
    echo "[entrypoint] 静的ファイルを種付けしました: $seed_release"
  else
    echo "[entrypoint] 警告: $static_root へ書けないため種付けできません。STATIC_DIR=$STATIC_DIR を確認してください" >&2
  fi
fi

if [ "${SHUTOKO_SKIP_PREFLIGHT:-}" != "1" ]; then
  if [ ! -f "$DATA_DIR/road/network.bin" ] && [ ! -f "$DATA_DIR/road/network.json" ]; then
    echo "[entrypoint] 地図データがありません: $DATA_DIR/road/network.bin" >&2
    echo "[entrypoint] 地図データはイメージに入っていません。ホストのチェックアウトで" >&2
    echo "[entrypoint]   npm run data   （または既存の apps/client/public/data を用意）" >&2
    echo "[entrypoint] してから docker compose up -d --build してください。" >&2
    echo "[entrypoint] データの場所を変える場合は .env の SHUTOKO_DATA_PATH で指定できます。" >&2
    exit 1
  fi
fi

exec "$@"
