#!/usr/bin/env bash
# Atualiza o Capataz no servidor, com volta automática se o core novo não responder.
#   cd ~/capataz && deploy/update.sh
# (do Mac, deploy/push.sh copia o código e chama este script)
#
# O que faz, nesta ordem:
#   1. foto dos containers e volumes (~/capataz-snapshots), para provar que só o Capataz mudou
#   2. cópia consistente do banco do painel (capataz backup)
#   3. guarda a imagem atual como capataz:anterior
#   4. build, mostra o que será recriado e sobe
#   5. espera a API responder; se não responder em 60 s, volta para capataz:anterior
#   6. compara a foto: se algum container que não é do Capataz mudou, avisa (exit 2)
set -euo pipefail
cd "$(dirname "$0")/.."

C=(docker compose -f deploy/compose.yaml)
SNAP="$HOME/capataz-snapshots"
TS=$(date +%Y%m%d-%H%M%S)
# Só para testar a volta: apontar a checagem para um endereço errado força o caminho de falha.
HEALTH_URL=${CAPATAZ_HEALTH_URL:-http://127.0.0.1:8080/api/setup}
mkdir -p "$SNAP"

# Pelo rótulo do projeto compose, não pelo nome: um container chamado "capataz-x" de outro stack não se esconde.
others() { docker ps -a --format '{{.ID}} {{.Names}} {{.Label "com.docker.compose.project"}}' | awk '$3 != "capataz" {print $1, $2}' | sort -k2 || true; }

echo "== 1. foto do estado ($TS)"
others > "$SNAP/outros-$TS.txt"
docker volume ls -q | sort > "$SNAP/volumes-$TS.txt"

echo "== 2. cópia do banco"
docker exec capataz-core-1 capataz backup 2>/dev/null || echo "aviso: core fora do ar; seguindo sem cópia nova"

echo "== 3. imagem atual → capataz:anterior"
if docker image inspect capataz:dev >/dev/null 2>&1; then docker tag capataz:dev capataz:anterior; fi

echo "== 4. build e subida"
"${C[@]}" build core
"${C[@]}" up -d --dry-run 2>&1 | grep -E ' (Recreate|Create) *$' || echo "(nada a recriar)"
"${C[@]}" up -d
# O Caddyfile é montado como arquivo: depois de trocado, só vale recriando o Caddy.
CADDY_SHA=$(sha256sum deploy/Caddyfile | cut -d' ' -f1)
if [ "$(cat deploy/.caddyfile.sha 2>/dev/null || true)" != "$CADDY_SHA" ]; then
  echo "Caddyfile mudou: recriando o Caddy"
  "${C[@]}" up -d --force-recreate --no-deps caddy
  echo "$CADDY_SHA" > deploy/.caddyfile.sha
fi

echo "== 5. saúde"
ok=0
for _ in $(seq 1 30); do
  if docker exec capataz-core-1 wget -qO- "$HEALTH_URL" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
if [ "$ok" -ne 1 ]; then
  echo "!! o core novo não respondeu em 60 s. Últimas linhas do log:"
  docker logs --tail 30 capataz-core-1 2>&1 || true
  if docker image inspect capataz:anterior >/dev/null 2>&1; then
    echo "!! voltando para capataz:anterior"
    docker tag capataz:anterior capataz:dev
    "${C[@]}" up -d --no-build --force-recreate core
    echo "!! As migrações do banco só acrescentam; se precisar do banco de antes, ver backup/RUNBOOK.md, "Banco do Capataz"."
  fi
  exit 1
fi
echo "core respondendo"

echo "== 6. conferência"
if diff "$SNAP/outros-$TS.txt" <(others) >/dev/null; then
  echo "ok: nenhum container fora do Capataz mudou; volumes: $(diff -q "$SNAP/volumes-$TS.txt" <(docker volume ls -q | sort) >/dev/null && echo iguais || echo DIFERENTES)"
else
  echo "!! ATENÇÃO: containers fora do Capataz mudaram:"
  diff "$SNAP/outros-$TS.txt" <(others) || true
  exit 2
fi
