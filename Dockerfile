# Capataz: imagem única (core + UI). Publicar para o servidor com:
#   docker buildx build --platform linux/amd64 -t capataz:dev .
FROM node:22.23.4-alpine AS web
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/core/package.json apps/core/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm -w @capataz/web run build

FROM node:22.23.4-alpine
# git: repositório de stacks. docker compose: MESMA versão do servidor (5.1.3), senão o cálculo de
# "mudou ou não" pode divergir e um up recriaria containers que não mudaram.
ARG COMPOSE_VERSION=5.1.3
ARG COMPOSE_SHA256_X86_64=a0298760c9772d2c06888fc8703a487c94c3c3b0134adeef830742a2fc7647b4
ARG COMPOSE_SHA256_AARCH64=e8105a3e687ea7e0b0f81abe4bf9269c8a2801fb72c2b498b5ff2472bc54145f
RUN apk add --no-cache git openssh-client \
 && arch="$(uname -m)" \
 && case "$arch" in x86_64) sum="$COMPOSE_SHA256_X86_64" ;; aarch64) sum="$COMPOSE_SHA256_AARCH64" ;; *) echo "arquitetura $arch sem compose" && exit 1 ;; esac \
 && wget -qO /usr/local/bin/docker-compose "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-${arch}" \
 && echo "$sum  /usr/local/bin/docker-compose" | sha256sum -c - \
 && chmod +x /usr/local/bin/docker-compose \
 && printf '#!/bin/sh\ncd /app/apps/core && exec node --disable-warning=ExperimentalWarning --import tsx src/cli.ts "$@"\n' > /usr/local/bin/capataz \
 && chmod +x /usr/local/bin/capataz
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/core/package.json apps/core/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --no-audit --no-fund --workspace @capataz/core --workspace @capataz/shared \
 && npm cache clean --force
COPY packages/shared/src packages/shared/src
COPY apps/core/src apps/core/src
COPY --from=web /app/apps/web/dist apps/web/dist
# /caddy-apps: o volume que o Caddy importa nasce com o dono do core (o Docker copia o dono na 1ª montagem).
RUN mkdir -p /data /caddy-apps && chown node:node /data /caddy-apps
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    CAPATAZ_DATA_DIR=/data \
    CAPATAZ_WEB_DIST=/app/apps/web/dist \
    CAPATAZ_PROC=/host/proc \
    CAPATAZ_TRUST_PROXY=true
USER node
WORKDIR /app/apps/core
EXPOSE 8080
# node:sqlite ainda emite ExperimentalWarning no Node 22; o aviso não muda nada aqui.
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/index.ts"]
