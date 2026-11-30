#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
source_dir="$1"
mode="$2"
export PORT="${3:-4810}"
sandbox="$HOME/.cache/zelador-b2-05223f6"
if [[ "$mode" == test || "$mode" == core ]]; then sandbox="$HOME/.cache/zelador-b2-tests"; fi
mkdir -p "$sandbox"
rsync -a --exclude node_modules --exclude .git --exclude '*.log' --exclude .env --exclude '*.env' --exclude '.env.*' --exclude .auth --exclude test-results --exclude playwright-report "$source_dir/" "$sandbox/"
cd "$sandbox"
mkdir -p "$sandbox/tmp"
export TMPDIR="$sandbox/tmp"
# Git for Windows may have checked these executable fixtures out with CRLF.
find apps/core/test -type f -name '*.mjs' -exec sed -i 's/\r$//' {} +
checksum="$(sha256sum package-lock.json | cut -d ' ' -f 1)"
if [ ! -f .installed-lock ] || [ "$(cat .installed-lock)" != "$checksum" ]; then
  npm ci
  printf '%s' "$checksum" > .installed-lock
fi
# The fake services use temporary files and loopback only; no Docker client or lab node is created.
case "$mode" in
  test) exec npm -w @capataz/core test ;;
  core) exec node --import tsx apps/core/test/e2e-server.ts ;;
  preview) CAPATAZ_LOCAL_PREVIEW=1 exec node --import tsx apps/core/test/e2e-server.ts ;;
  prepare) printf 'Local sandbox ready: %s\n' "$sandbox" ;;
esac
