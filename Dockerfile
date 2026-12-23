# 首都高ドライブ ゲームサーバー
#
# 先に `npm run data` で道路・建物データ（apps/client/public/data）を作っておくこと。
# サーバーはクライアント（ブラウザ版）とデータも配信するので、ブラウザで http://サーバー:8787 を開けば遊べる。

# ---- 1. クライアントをビルド ----
FROM node:24-alpine AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
RUN npm ci --ignore-scripts
COPY . .
RUN npm -w apps/client run build:web

# ---- 2. 実行用（サーバーと ws だけ） ----
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/shared ./packages/shared
COPY apps/client/package.json ./apps/client/package.json
COPY apps/server ./apps/server
RUN npm ci --omit=dev --workspace apps/server --ignore-scripts && npm cache clean --force
COPY --from=build /app/apps/client/dist ./apps/client/dist
ENV PORT=8787 \
    STATIC_DIR=/app/apps/client/dist \
    DATA_DIR=/app/apps/client/dist/data \
    TRAFFIC_COUNT=4500 \
    GROUND_TRAFFIC=9500 \
    START_HOUR=17 \
    DAY_MINUTES=20
# サーバーは道路ネットワークを全域構築する。一都三県規模では構築ヒープが
# 約2.9〜3.2GB・ピーク約3.6〜4.2GB級になり、Node既定のヒープ上限
# （環境依存で約2〜4GB）では起動時にOOMになる恐れがあるため、既定を明示する。
# 上限は確保量ではないので23区データでも余分なメモリは使わない。
# 変えたい場合は compose の NODE_OPTIONS（.env）で上書きする。
ENV NODE_OPTIONS=--max-old-space-size=6144
WORKDIR /app/apps/server
EXPOSE 8787
CMD ["node", "src/index.ts"]
