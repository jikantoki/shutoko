#!/usr/bin/env bash
# shutoko 自動ゲームQA（Linux・macOS用の入口）。使い方は Windows の run.ps1 と同じ
#   tools/qa/run.sh --preset standard --cloud
#   tools/qa/run.sh compare --base origin/main --head current
set -u
cd "$(dirname "$0")/../.." || exit 3
if ! command -v node >/dev/null; then
  echo '環境の不足: Node.js 22.18 以上が必要です' >&2
  exit 3
fi
script=tools/qa/r3/run.mjs
if [ "${1:-}" = compare ]; then
  script=tools/qa/r3/compare.mjs
  shift
fi
exec node "$script" "$@"
