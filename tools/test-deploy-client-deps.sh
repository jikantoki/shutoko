#!/usr/bin/env bash
# 実際の npm とローカルパッケージだけでホストビルドの依存復旧を検証。
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture/tools"
cp "$(dirname "$0")/deploy.sh" "$fixture/tools"
cd "$fixture"
export npm_config_offline=true npm_config_cache="$fixture/cache" CURL_BIN=false
export DEPLOY_STATIC_DIR="$fixture/static" DEPLOY_CLIENT_BUILD=host
mkdir -p apps/client packages/shared vite plugin node_modules
echo '{"name":"fixture","private":true,"workspaces":["apps/*","packages/*"]}' > package.json
echo '{"name":"shared","version":"1.0.0"}' > packages/shared/package.json
echo '{"name":"vite","version":"1.0.0","bin":{"vite":"vite.js"}}' > vite/package.json
printf '#!/bin/sh\nexit 0\n' > vite/vite.js
chmod +x vite/vite.js
echo '{"name":"vite-plugin-pwa","version":"1.0.0","main":"index.js"}' > plugin/package.json
touch plugin/index.js
cat > apps/client/package.json <<'JSON'
{"name":"client","version":"1.0.0","devDependencies":{"vite":"file:../../vite","vite-plugin-pwa":"file:../../plugin"},
 "scripts":{"build:web":"node -e \"require('vite-plugin-pwa')\" && mkdir -p dist && touch dist/index.html"}}
JSON
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
deploy() { bash tools/deploy.sh client "$@" > log; }
stamp=node_modules/.shutoko-deploy-deps
deploy --dry-run
grep -q 'dry-run.*npm ci' log
test ! -e "$stamp"
test ! -e static/current
deploy
test -f "$stamp"
test -f static/current/index.html
deploy
grep -q 'インストール省略' log
rm node_modules/vite-plugin-pwa
deploy
grep -q '依存パッケージの不足' log
test -f node_modules/vite-plugin-pwa/index.js
echo >> package-lock.json
deploy
grep -q 'npm ci' log
echo >> apps/client/package.json
deploy
grep -q 'npm ci' log
old=$(readlink static/current)
echo 'broken' > package-lock.json
if deploy 2>err; then echo 'invalid lockfile was accepted' >&2; exit 1; fi
test "$(readlink static/current)" = "$old"
echo 'OK: dry-run / first install / skip / missing PWA / lockfile / manifest / failed install'
