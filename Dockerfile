# 首都高ドライブ ゲームサーバー
#
# 地図データ（apps/client/public/data、約1.3GB・6.5万ファイル）はイメージに
# 入れない。docker-compose.yml がホストのチェックアウトを読み取り専用で
# /app/data へマウントし、サーバーは DATA_DIR=/app/data から読む。
# クライアントの静的ファイルもイメージ内 dist を種付け用に持つだけで、
# 実際は /app/static/current（ホスト側 deploy-static/ の symlink 先）を配信する。
# これにより差分ビルドのコンテキストは数百ファイル、イメージは数十MB級になる。
# 詳細と移行手順は docs/r2-muse-deploy.md。
#
# 先に `npm run data` で道路・建物データ（apps/client/public/data）を
# ホスト側に作っておくこと（イメージには入らないため）。

# ---- 1. クライアントをビルド ----
FROM node:24-alpine AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
# SHUTOKO_SKIP_PUBLIC_DATA=1 で Vite が public/data を dist へコピーしない
# （apps/client/vite.config.ts。data 以外の public は従来どおりコピーされる）
ENV SHUTOKO_SKIP_PUBLIC_DATA=1
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
# クライアントのワークスペースだけ入れる（サーバー側の依存は下の別ステージ）。
# npm キャッシュは BuildKit のキャッシュマウントに残し、manifest が変わった
# ときの再取得を速くする（レイヤー自体は manifest 不変なら丸ごと再利用される）
RUN --mount=type=cache,target=/root/.npm \
    npm ci --ignore-scripts --no-audit --no-fund \
      --workspace @shutoko/client --include-workspace-root=false
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/client ./apps/client
RUN npm -w apps/client run build:web

# ---- 2. サーバーの実行時依存だけ（ws のみ）----
# クライアントビルドと並行に走る。実行ステージで npm ci し直さないための分離
FROM node:24-alpine AS server-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
      --workspace @shutoko/server --include-workspace-root=false

# ---- 3. クライアント dist の取り出し用（tools/deploy.sh client が使う）----
# docker build --target client-dist --output type=local,dest=<dir> で
# dist だけを取り出せる。サーバーイメージの再構築・再起動なしで
# 静的ファイルを差し替えるためのステージ
FROM scratch AS client-dist
COPY --from=build /app/apps/client/dist /

# ---- 4. 実行用（サーバーと ws と、種付け用クライアント dist だけ）----
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=server-deps /app/node_modules ./node_modules
COPY packages/shared ./packages/shared
COPY apps/server ./apps/server
# 種付け用。/app/static/current が無い初回起動時に entrypoint が
# ここから releases/ へ複製して symlink を張る（2回目以降は使わない）
COPY --from=build /app/apps/client/dist ./apps/client/dist
COPY docker/entrypoint.sh /usr/local/bin/shutoko-entrypoint.sh
RUN chmod +x /usr/local/bin/shutoko-entrypoint.sh
ENV PORT=8787 \
    STATIC_DIR=/app/static/current \
    STATIC_FALLBACK_DIR=/app/static/previous \
    STATIC_SEED_DIR=/app/apps/client/dist \
    DATA_DIR=/app/data \
    TRAFFIC_COUNT=50000 \
    GROUND_TRAFFIC=200000 \
    BICYCLE_TRAFFIC=30000 \
    START_HOUR=17 \
    DAY_MINUTES=20
# 道路網キャッシュ（起動を速くする派生データ。一都三県で約630MB）の置き場。
# 地図データ（/app/data）は読み取り専用なので別にする。compose が永続ボリュームを
# /app/cache へ付けるため、イメージの再構築・コンテナの作り直しでも消えない。
# ボリュームがなくても動く（コンテナの中に作り、作り直すたびに生成し直す）
ENV SIM_CACHE_DIR=/app/cache/sim
RUN mkdir -p /app/cache/sim
# 通常の起動はヒープ約0.1GBで足りる（道路網は型付き配列でヒープの外）。
# 直接構築が扱えないデータで従来の構築に切り替わったときだけ、ヒープ約3GB・
# ピーク約6GBが要るので、その保険として上限を明示しておく（上限は確保量ではない）。
# 変えたい場合は compose の NODE_OPTIONS（.env）で上書きする。
ENV NODE_OPTIONS=--max-old-space-size=6144
WORKDIR /app/apps/server
EXPOSE 8787
# /healthz/ready は道路網構築・交通初期化が終わって listen した後だけ 200。
# 構築中は接続自体できない（準備未完了を正常と偽装しない）。
# start-period は、キャッシュがない初回の構築（1分前後）を unhealthy 判定から外すための猶予
HEALTHCHECK --interval=10s --timeout=5s --start-period=180s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/shutoko-entrypoint.sh"]
CMD ["node", "src/index.ts"]
