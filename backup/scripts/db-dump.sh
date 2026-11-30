#!/usr/bin/env bash
# Dump lógico dos bancos que rodam em containers, para o Backrest copiar.
# Copiar os arquivos de um banco em execução gera backup corrompido; o dump não.
#
# Só LÊ os bancos (pg_dumpall / mysqldump / mongodump) e escreve em $DUMP_DIR.
# Agende uns 30 min antes do backup do Backrest (RUNBOOK, passo 4).
#
# Detecta o tipo pela imagem (postgres, mysql, mariadb, mongo). Para forçar ou desligar,
# use a label backup.dump=postgres|mysql|mongo|none no container.
#
# Variáveis (também lidas de dump.env, ao lado da pasta scripts/):
#   DUMP_DIR             destino (padrão: <pasta do backup>/dumps)
#   KEEP_DAYS            dias de dumps mantidos localmente (padrão 3; o histórico longo fica no restic)
#   ONLY                 só estes containers (nomes separados por espaço)
#   SKIP                 ignora estes containers
#   TELEGRAM_BOT_TOKEN   + TELEGRAM_CHAT_ID: avisa no Telegram quando algo falhar
set -uo pipefail
umask 077   # dumps contêm todos os dados dos bancos

base_dir="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck disable=SC1091
[[ -f "$base_dir/dump.env" ]] && source "$base_dir/dump.env"

DUMP_DIR="${DUMP_DIR:-$base_dir/dumps}"
KEEP_DAYS="${KEEP_DAYS:-3}"
ONLY="${ONLY:-}"
SKIP="${SKIP:-}"
stamp="$(date +%Y-%m-%d_%H%M)"
host="$(hostname)"

ok=()
failed=()

log() { echo "[$(date '+%F %T')] $*"; }

notify() {
  if [[ -z "${TELEGRAM_BOT_TOKEN:-}" || -z "${TELEGRAM_CHAT_ID:-}" ]]; then
    log "telegram não configurado; aviso não enviado"
    return
  fi
  curl -fsS -m 15 -o /dev/null "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=$1" || log "falha ao enviar aviso no telegram"
}

in_list() { [[ " $2 " == *" $1 "* ]]; }

dump_kind() {
  local name="$1" label image
  label="$(docker inspect -f '{{index .Config.Labels "backup.dump"}}' "$name")"
  if [[ -n "$label" ]]; then echo "$label"; return; fi
  image="$(docker inspect -f '{{.Config.Image}}' "$name" | tr '[:upper:]' '[:lower:]')"
  case "$image" in
    # Ferramentas com nome de banco que não são bancos.
    *exporter*|*mongo-express*|*adminer*|*pgadmin*|*phpmyadmin*|*backup*) echo none ;;
    *postgres*|*postgis*|*timescale*|*pgvector*) echo postgres ;;
    *mariadb*|*mysql*|*percona*) echo mysql ;;
    *mongo*) echo mongo ;;
    *) echo none ;;
  esac
}

# Cada comando roda DENTRO do container e usa as variáveis que ele já tem,
# então nenhuma senha passa por este script nem aparece no host.
run_dump() {
  local name="$1" kind="$2"
  case "$kind" in
    postgres)
      docker exec "$name" sh -c 'exec pg_dumpall -U "${POSTGRES_USER:-postgres}"' ;;
    mysql)
      docker exec "$name" sh -c '
        pw="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"
        bin="$(command -v mariadb-dump || command -v mysqldump)"
        MYSQL_PWD="$pw" exec "$bin" -uroot --all-databases --single-transaction --routines --events' ;;
    mongo)
      docker exec "$name" sh -c '
        if [ -n "${MONGO_INITDB_ROOT_USERNAME:-}" ]; then
          exec mongodump --archive -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin
        fi
        exec mongodump --archive' ;;
    *) return 1 ;;
  esac
}

# Um dump truncado (banco caiu no meio, disco cheio) é pior que nenhum: parece válido.
# pg_dumpall e mysqldump escrevem uma linha final de conclusão; checamos ela.
looks_complete() {
  local file="$1" kind="$2" last
  [[ -s "$file" ]] || return 1
  gzip -t "$file" 2>/dev/null || return 1
  case "$kind" in
    postgres) last="$(gzip -dc "$file" | tail -n 3)"; [[ "$last" == *"dump complete"* ]] ;;
    mysql)    last="$(gzip -dc "$file" | tail -n 1)"; [[ "$last" == *"Dump completed"* ]] ;;
    mongo)    true ;;  # mongodump não tem marcador; vale o exit code
  esac
}

mkdir -p "$DUMP_DIR"
log "início · destino $DUMP_DIR"

for name in $(docker ps --format '{{.Names}}'); do
  [[ -n "$ONLY" ]] && ! in_list "$name" "$ONLY" && continue
  in_list "$name" "$SKIP" && continue
  kind="$(dump_kind "$name")"
  [[ "$kind" == "none" ]] && continue

  dir="$DUMP_DIR/$name"
  ext="sql.gz"; [[ "$kind" == "mongo" ]] && ext="archive.gz"
  final="$dir/$name-$stamp.$ext"
  tmp="$final.partial"
  mkdir -p "$dir"

  log "$name ($kind) → $(basename "$final")"
  # pipefail: se o dump falhar, o pipeline falha mesmo com o gzip dando certo.
  if run_dump "$name" "$kind" 2>"$tmp.err" | gzip -c > "$tmp" && looks_complete "$tmp" "$kind"; then
    mv "$tmp" "$final"
    rm -f "$tmp.err"
    ok+=("$name ($(du -h "$final" | cut -f1))")
  else
    err="$(head -c 300 "$tmp.err" 2>/dev/null | tr '\n' ' ')"
    rm -f "$tmp" "$tmp.err"
    failed+=("$name ($kind): ${err:-dump incompleto}")
    log "FALHOU $name: ${err:-dump incompleto}"
  fi

  # Rotação: só arquivos .gz deste container, dentro da pasta de dumps.
  find "$dir" -maxdepth 1 -type f -name "$name-*.gz" -mtime +"$KEEP_DAYS" -print -delete | sed 's/^/  removido (antigo): /'
done

{
  echo "host=$host"
  echo "finished=$(date -Iseconds)"
  echo "ok=${#ok[@]}"
  echo "failed=${#failed[@]}"
  for f in ${failed[@]+"${failed[@]}"}; do echo "error=$f"; done
} > "$DUMP_DIR/last-run.txt"

log "fim · ${#ok[@]} ok, ${#failed[@]} falha(s)"
for o in ${ok[@]+"${ok[@]}"}; do log "  ok: $o"; done

if (( ${#failed[@]} )); then
  msg="⚠️ Dump de banco falhou em $host"
  for f in "${failed[@]}"; do msg+=$'\n'"• $f"; done
  notify "$msg"
  exit 1
fi
