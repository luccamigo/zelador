#!/usr/bin/env bash
# Do Mac: copia o código para o servidor e roda deploy/update.sh lá.
#   deploy/push.sh            (servidor "homelab" do ~/.ssh/config)
#   CAPATAZ_SSH=outro deploy/push.sh
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${CAPATAZ_SSH:-homelab}

if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  echo "aviso: há mudanças não commitadas; o servidor vai receber o que está no disco"
fi
rsync -az --delete \
  --exclude node_modules --exclude dist --exclude .vite \
  --exclude deploy/.env --exclude deploy/.caddyfile.sha \
  Dockerfile package.json package-lock.json tsconfig.base.json README.md apps packages deploy \
  "$HOST":capataz/
ssh "$HOST" 'cd ~/capataz && bash deploy/update.sh'
