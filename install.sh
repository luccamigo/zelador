#!/usr/bin/env bash
# =============================================================================
# Zelador — Instalador interativo (Linux / macOS / Servidor)
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")"

BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

info()  { printf "${CYAN}[info]${NC} %s\n" "$1"; }
ok()    { printf "${GREEN}[ok]${NC} %s\n" "$1"; }
warn()  { printf "${YELLOW}[aviso]${NC} %s\n" "$1"; }
fail()  { printf "${RED}[erro]${NC} %s\n" "$1" >&2; exit 1; }

printf "\n${BOLD}=== Instalador do Zelador ===${NC}\n\n"

# 1. Verificar Docker e Docker Compose
if ! command -v docker >/dev/null 2>&1; then
  fail "Docker não encontrado. Instale o Docker primeiro: https://docs.docker.com/engine/install/"
fi
if ! docker compose version >/dev/null 2>&1; then
  fail "Docker Compose v2 não encontrado. Atualize o Docker para usar 'docker compose'."
fi
if ! docker info >/dev/null 2>&1; then
  fail "O daemon do Docker não está respondendo. Inicie o serviço do Docker e tente novamente."
fi
ok "Docker e Docker Compose prontos."

# 2. Backup de deploy/.env anterior, se existir
if [ -f deploy/.env ]; then
  warn "Já existe um arquivo deploy/.env."
  read -r -p "Deseja reconfigurar (o atual será salvo em deploy/.env.bak)? [s/N]: " OVERWRITE
  case "${OVERWRITE:-N}" in
    s|S|sim|SIM)
      cp deploy/.env deploy/.env.bak
      ok "Backup salvo em deploy/.env.bak"
      ;;
    *)
      info "Mantendo deploy/.env atual e subindo o Zelador..."
      docker compose -f deploy/compose.yaml up -d --build
      ok "Zelador atualizado e iniciado!"
      exit 0
      ;;
  esac
fi

# 3. Detectar IP do Tailscale (se disponível)
DETECTED_TS=""
if command -v tailscale >/dev/null 2>&1; then
  DETECTED_TS="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
fi

printf "\n${BOLD}Onde o painel do Zelador deve ficar acessível?${NC}\n"
printf "  1) Apenas nesta máquina (127.0.0.1 — ideal para testar localmente)\n"
if [ -n "$DETECTED_TS" ]; then
  printf "  2) Tailscale detectado (${DETECTED_TS} — recomendado para servidor)\n"
else
  printf "  2) IP específico da rede local ou Tailscale (recomendado para servidor)\n"
fi
read -r -p "Escolha [1/2] (padrão: 1): " NET_MODE
NET_MODE="${NET_MODE:-1}"

CAPATAZ_BIND="127.0.0.1"
CAPATAZ_HOST="127.0.0.1"
CAPATAZ_TAILSCALE_IP=""

if [ "$NET_MODE" = "2" ]; then
  DEFAULT_IP="${DETECTED_TS:-127.0.0.1}"
  read -r -p "IP do servidor (Tailscale ou LAN) [${DEFAULT_IP}]: " INPUT_IP
  CAPATAZ_BIND="${INPUT_IP:-$DEFAULT_IP}"
  CAPATAZ_HOST="$CAPATAZ_BIND"
  if printf "%s" "$CAPATAZ_BIND" | grep -qE '^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\.'; then
    CAPATAZ_TAILSCALE_IP="$CAPATAZ_BIND"
  fi
fi

read -r -p "Porta HTTPS do painel [9443]: " INPUT_HTTPS_PORT
CAPATAZ_HTTPS_PORT="${INPUT_HTTPS_PORT:-9443}"

read -r -p "Porta HTTPS para os apps publicados pelo Caddy [8443] (use 443 se estiver livre): " INPUT_APPS_PORT
CAPATAZ_APPS_HTTPS_PORT="${INPUT_APPS_PORT:-8443}"

# 4. Pastas de stacks e dados
DEFAULT_STACKS="$(pwd)/stacks"
DEFAULT_DATA="$(pwd)/data"
if [ -d /srv/docker ]; then DEFAULT_STACKS="/srv/docker"; fi
if [ -d /srv/storage ]; then DEFAULT_DATA="/srv/storage"; fi

printf "\n${BOLD}Pastas do servidor:${NC}\n"
read -r -p "Pasta dos stacks Docker Compose [${DEFAULT_STACKS}]: " INPUT_STACKS
CAPATAZ_STACKS_DIR="${INPUT_STACKS:-$DEFAULT_STACKS}"

read -r -p "Pasta raiz de dados do explorador [${DEFAULT_DATA}]: " INPUT_DATA
CAPATAZ_DATA_ROOT="${INPUT_DATA:-$DEFAULT_DATA}"

read -r -p "Fuso horário (TZ) [America/Sao_Paulo]: " INPUT_TZ
CAPATAZ_TIMEZONE="${INPUT_TZ:-America/Sao_Paulo}"

mkdir -p "$CAPATAZ_STACKS_DIR" "$CAPATAZ_DATA_ROOT"

CAPATAZ_PUBLIC_URL="https://${CAPATAZ_HOST}:${CAPATAZ_HTTPS_PORT}"

# 5. Gravar deploy/.env
cat > deploy/.env <<EOF
# Gerado por install.sh
CAPATAZ_HOST=${CAPATAZ_HOST}
CAPATAZ_BIND=${CAPATAZ_BIND}
CAPATAZ_HTTPS_PORT=${CAPATAZ_HTTPS_PORT}
CAPATAZ_APPS_HTTPS_PORT=${CAPATAZ_APPS_HTTPS_PORT}

CAPATAZ_STACKS_DIR=${CAPATAZ_STACKS_DIR}
CAPATAZ_TAILSCALE_IP=${CAPATAZ_TAILSCALE_IP}
CAPATAZ_DATA_ROOT=${CAPATAZ_DATA_ROOT}
CAPATAZ_FILE_ROOTS=Stacks=${CAPATAZ_STACKS_DIR}:rw,Dados=${CAPATAZ_DATA_ROOT}:rw
CAPATAZ_PUBLIC_URL=${CAPATAZ_PUBLIC_URL}
CAPATAZ_TIMEZONE=${CAPATAZ_TIMEZONE}
EOF

chmod 600 deploy/.env
ok "Arquivo deploy/.env criado com permissão restrita (600)."

# 6. Build e subida
info "Construindo a imagem do Zelador e subindo Caddy + socket-proxy + core..."
docker compose -f deploy/compose.yaml up -d --build

# 7. Aguardar saúde do core
info "Aguardando o Zelador responder..."
READY=0
for _ in $(seq 1 30); do
  if docker exec capataz-core-1 wget -qO- http://127.0.0.1:8080/api/setup >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 2
done

if [ "$READY" -eq 1 ]; then
  ok "Zelador está no ar!"
else
  warn "O serviço ainda está iniciando. Verifique com: docker compose -f deploy/compose.yaml logs -f core"
fi

printf "\n${BOLD}=== Próximos passos ===${NC}\n"
printf "  • Abra no navegador: ${GREEN}${CAPATAZ_PUBLIC_URL}${NC}\n"
printf "    (na 1ª vez o navegador pede para aceitar o certificado HTTPS interno do Caddy)\n"
printf "  • Pegue o código inicial de configuração (para criar sua conta Admin) nos logs:\n"
printf "    ${CYAN}docker logs capataz-core-1 | grep -i -E 'codigo|código|setup|config'${NC}\n"
printf "  • Para parar: ${CYAN}docker compose -f deploy/compose.yaml down${NC}\n\n"
