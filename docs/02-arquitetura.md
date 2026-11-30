# 02 — Arquitetura

## Princípios

1. **Um núcleo, várias bocas, uma única política.** A UI e o MCP não falam com o Docker: chamam a mesma **camada de operações**, que passa pelo **motor de política** e grava na **auditoria**.
2. **Um nó por servidor, uma página para todos.** Cada servidor roda o mesmo nó; um deles também é o **painel** e agrega os demais.
3. **Compose em git é a fonte da verdade.** Mudança estrutural = diff → commit → `compose up -d`.
4. **O agente mora fora.** Claude Code/Codex são clientes MCP; o Capataz não chama nenhuma API de LLM.

## Visão geral

```mermaid
flowchart TB
  subgraph Mac["Seu computador"]
    BR[Navegador]
    CC[Claude Code / Codex<br/>cliente MCP]
    SRC["~/projetos/meu-app"]
  end

  subgraph S1["Servidor 'casa' (nó + painel)"]
    direction TB
    WEB[UI React]
    API[API REST + WebSocket]
    MCP[Servidor MCP]
    HUB[Agregador de nós]
    subgraph Core1["Núcleo do nó"]
      OPS[Operações]
      POL[Política + RBAC]
      AUD[(Auditoria / SQLite)]
      TERM[Gateway de terminal]
      BUILD[Builder / Deploy]
      GIT[Repo git de stacks]
      MON[Métricas + alertas]
    end
    PROXY1[docker-socket-proxy]
    D1[(Docker)]
  end

  subgraph S2["Servidor 'escritorio' (só nó)"]
    NODE2[API do nó + Núcleo]
    PROXY2[docker-socket-proxy]
    D2[(Docker)]
  end

  NT[Bot do Telegram]

  BR -->|HTTPS LAN| WEB
  BR -->|WebSocket| API
  CC -->|MCP HTTP + token| MCP
  CC -. "upload do contexto (tar)" .-> API
  CC --- SRC
  WEB --> API
  API --> OPS
  MCP --> OPS
  API --> HUB
  MCP --> HUB
  HUB -->|HTTPS + token de nó| NODE2
  OPS --> POL --> AUD
  OPS --> TERM --> PROXY1
  OPS --> BUILD --> PROXY1
  OPS --> GIT
  OPS --> PROXY1 --> D1
  NODE2 --> PROXY2 --> D2
  MON --> NT
```

## Nó e painel

Existe **um único binário/imagem**. A diferença está na configuração:

| | Nó | Painel (nó + `hub: true`) |
|---|---|---|
| Fala com o Docker local | ✅ | ✅ |
| API do nó (consumida pelo painel) | ✅ | ✅ |
| UI web | ❌ (ou só página "este nó é gerenciado por X") | ✅ |
| Usuários, papéis, tokens MCP | ❌ | ✅ |
| Servidor MCP | ❌ | ✅ (com parâmetro `host`) |
| Registro de outros nós | ❌ | ✅ |

**Pareamento:** no nó novo, `capataz pair` mostra um código de uso único. No painel, você cola URL + código e os dois trocam um **token de nó** (segredo longo, guardado com hash). A partir daí, o painel chama o nó com esse token mais o cabeçalho `X-Capataz-Actor` (usuário + papel efetivo).

**Defesa em profundidade:** o painel aplica o RBAC, e o nó **reaplica** a política de risco (`protected`, `forbidden`, confirmações). Um painel comprometido não consegue mandar um nó apagar um recurso protegido.

**Nó offline:** o painel mostra *offline desde HH:MM*, com os últimos dados em cache marcados como antigos. Operações retornam erro claro.

**Versões:** API do nó versionada (`/api/v1`). O painel aceita nós na mesma versão maior e avisa quando um nó estiver desatualizado.

**Começando com um servidor só:** você instala o painel nele e pronto. Ele é nó e painel ao mesmo tempo. O multi-servidor (Fase 6) só adiciona o registro de outros nós; o resto do código já trabalha com `host_id` desde o primeiro dia.

## Componentes do núcleo

### Operações (`ops`)
Cada operação é uma função tipada com:
- **nome** (`container.restart`), **entrada/saída** em Zod;
- **risco**: `read` | `change` | `destructive` | `forbidden`;
- **permissão RBAC** exigida (ex.: `containers.control`);
- **alvo** (para checar `protected`);
- **dry-run**, que descreve o efeito sem executar.

O mesmo catálogo gera as rotas REST e as ferramentas MCP. → catálogo em [03-agente-ia.md](03-agente-ia.md#catálogo-de-ferramentas)

### Política (`policy`)
Decide `allow` | `require_confirmation` | `deny` a partir de `(ator, papel no host, operação, alvo)`:
1. Papel não tem a permissão ⇒ `deny`.
2. Alvo `protected` e risco `destructive` (ou terminal) ⇒ `deny`.
3. Risco `forbidden` ⇒ `deny`.
4. Risco `destructive` ⇒ `require_confirmation` (sempre, para qualquer canal).
5. Compose com opção perigosa ⇒ `require_confirmation` reforçada.
6. Caso contrário ⇒ `allow`.

### Confirmações (`confirm`)
Solicitação com descrição estruturada da ação, `action_hash`, validade de 15 min e uso único. Pela UI, a confirmação acontece no mesmo fluxo (modal com o nome digitado). Pelo MCP, a ferramenta devolve `confirmation_required` + link. Você confirma no painel, o painel executa e o agente consulta o resultado com `operation.status`.

### Adaptador de Docker (`docker`)
`dockerode` para leitura, stats, logs e exec. **CLI `docker compose`** (plugin embutido na imagem) para `build`/`up`/`down`, sempre apontando para o socket-proxy (`DOCKER_HOST`).

### Repo de stacks (`stacks`)
- `/opt/stacks/<nome>/compose.yaml` + `.env` (fora do git, com permissão 600) + `src/` (quando há build).
- Repo git em `/opt/stacks`; commits com autor `usuario` ou `usuario via mcp:<token>`.
- Validação com `docker compose config` + regras de compose perigoso.
- Rollback = `git revert` + `up -d`.

### Gateway de terminal (`terminal`)
WebSocket ↔ `docker exec` com TTY. O front usa xterm.js. Grava a **saída** da sessão em `/data/terminal/<id>.cast` (formato asciinema; entrada só se ativada, ver achado 6 do spike) e registra início, fim e duração na auditoria. Timeout por inatividade de 15 min.

### Explorador de arquivos (`files`)
Explorador estilo Windows: árvore à esquerda, lista/grade, breadcrumbs, multisseleção, arrastar e soltar, menu de contexto, painel de pré-visualização.

**Raízes** (configuradas por servidor; nada fora delas é visível):

| Raiz | Origem | Leitura | Escrita |
|---|---|---|---|
| **Stacks** | `/opt/stacks` | Admin, Operador | Admin, Operador. **Salvar vira commit git**, igual ao `stack.edit` |
| **Volumes** | `/var/lib/docker/volumes` | Admin, Operador | Admin |
| **Dados** | `/srv` (e outras que você declarar, ex.: `/mnt/midia`) | Admin, Operador | Admin, Operador |
| **Container** | Filesystem de um container, via API `archive` do Docker (passa pelo proxy) | Admin, Operador | Admin, Operador (só envio de arquivo) |
| ~~Host inteiro~~ | `/` | — | Não existe na v1 |

As raízes do host são montadas no container do Capataz **somente leitura por padrão**; escrita é opt-in por raiz no compose.

**MVP:** navegar, ordenar, filtrar por nome na pasta · pré-visualizar texto (com destaque de sintaxe), imagem, PDF, áudio/vídeo (streaming com *range requests*) · baixar arquivo e pasta (zip em streaming) · enviar arquivos (arrastar e soltar, com limite de tamanho e checagem de espaço livre) · criar pasta, renomear, mover, copiar (dentro da mesma raiz) · **excluir = lixeira** · editar texto (CodeMirror) com diff antes de salvar e detecção de conflito (`mtime`/ETag) · dono, grupo, permissões, tamanho e data visíveis · **"usado por"**: quais containers montam aquela pasta e se estão rodando · "abrir terminal aqui" na raiz de container.

**Regras do núcleo:**
- Todo caminho passa por `realpath` e precisa continuar dentro da raiz. Symlinks que apontam para fora aparecem, mas não são seguidos.
- **Lixeira:** `rename` para `<raiz>/.capataz-trash/<data>/<caminho original>` (atômico, mesmo filesystem), com retenção de 7 dias. Restaurar volta ao caminho original. Esvaziar = `destructive`.
- Arquivo novo **herda dono/grupo da pasta-mãe** (respeita PUID/PGID dos apps).
- Escrita bloqueada em pastas de dados de banco e em `.db/.sqlite` montados por container rodando.
- HTML/SVG nunca renderizados; respostas com `nosniff`, `Content-Disposition` e CSP `sandbox`.
- Toda escrita, exclusão e **download** vai para a auditoria (com hash SHA-256 nos envios).
- Multi-servidor: o painel repassa os streams para o nó (inclusive *range requests*).

**Backlog:** miniaturas, busca por conteúdo, upload retomável, extrair/compactar, editor de permissões (`chmod/chown`), links de compartilhamento, histórico de versões de arquivo.

### Builder / Deploy (`deploy`)
- Recebe o contexto de build (tar.gz) por **upload com token de uso único**, ou lê de uma pasta do servidor dentro de raízes permitidas.
- Extrai em `/opt/stacks/<nome>/src`, faz commit, `docker compose build`, tagueia a imagem com o hash do commit e roda `up -d`.
- Guarda o log do build; o rollback volta para a imagem do commit anterior (sem rebuild).

### Métricas e alertas (`monitor`)
Stats via Docker API, host via `/proc` (montado read-only), buffer de 1h em memória. Regras simples (unhealthy, restart loop, disco, RAM) disparam notificações pelo **bot do Telegram**. Também lê o status do Backrest (último backup) para exibir e alertar.

### Auditoria (`audit`)
Append-only. Toda operação (inclusive negadas e dry-runs) registra: ator, canal (`ui`/`mcp`), host, operação, entrada redigida, decisão, resultado e duração.

## Stack tecnológica

| Camada | Escolha | Por quê |
|---|---|---|
| Linguagem | **TypeScript** (Node 22+ ou Bun) | Mesmo idioma no front e no back |
| HTTP/WS | **Hono** | Leve, tipado, WebSocket simples |
| Docker | **dockerode** + CLI **docker compose** | API para leitura/exec, CLI para build/up confiáveis |
| Validação | **Zod** | Gera validação, tipos e JSON Schema das ferramentas MCP |
| Banco | **SQLite** (WAL) + **Drizzle** | Zero infra, backup = copiar arquivo |
| Git | `git` CLI | Simples e confiável |
| Front | **React + Vite + Tailwind + shadcn/ui** + TanStack Query | Stack que você já domina |
| Terminal | **xterm.js** | Padrão de terminal no navegador |
| MCP | **@modelcontextprotocol/sdk** (Streamable HTTP) | Funciona com Claude Code e Codex |
| Socket proxy | **tecnativa/docker-socket-proxy** | Corta endpoints não usados (swarm, plugins, secrets) |
| HTTPS na LAN | **Caddy** com `tls internal` (ou mkcert) | Certificado local sem expor nada |
| Notificações | **Bot do Telegram** (Bot API via `fetch`, sem SDK) | Você já usa Telegram; API simples |
| Backup | **Backrest** (restic) — fora do Capataz | Interface web, cifrado, deduplicado; o Capataz só lê o status |

## Modelo de dados (SQLite, no painel)

```text
users              (id, username, password_hash, totp_secret?, is_admin, created_at)
role_bindings      (user_id, host_id | '*', role)            -- admin | operator | viewer
api_tokens         (id, user_id, name, token_hash, role_cap, host_scope,
                    created_at, last_used_at, revoked_at)     -- tokens MCP
sessions           (id, user_id, expires_at, ip, created_at)
hosts              (id, name, url, node_token_hash, version, status, last_seen_at)
confirmations      (id, host_id, requested_by, channel, action_json, action_hash,
                    status, decided_by?, decided_at?, expires_at, operation_id?)
audit_events       (id, ts, host_id, actor_user_id, channel, token_id?, operation,
                    target, input_redacted_json, decision, result, error, duration_ms)
```

```text
-- em cada nó
stacks             (id, name, path, last_commit, adopted_from_container?, created_at)
deployments        (id, stack_id, source, commit, image_tag, status, build_log_path,
                    started_at, finished_at)
uploads            (id, token_hash, stack_name, expires_at, used_at, size_bytes)
terminal_sessions  (id, user_id, container, started_at, ended_at, transcript_path)
file_roots         (id, name, kind, host_path | container_id, read_roles, write_roles)
trash_items        (id, root_id, original_path, trash_path, size_bytes, deleted_by,
                    deleted_at, expires_at, restored_at?)
local_audit        (... espelho mínimo para defesa em profundidade)
```

## Fluxo: deploy de uma pasta do Mac

```mermaid
sequenceDiagram
  autonumber
  actor U as Você
  participant CC as Claude Code (Mac)
  participant P as Painel (MCP)
  participant N as Nó "casa"
  participant D as Docker

  U->>CC: "faz deploy de ~/projetos/meu-app no casa"
  CC->>CC: lê a pasta; cria Dockerfile/compose se faltar (você vê o diff)
  CC->>P: app.deploy_prepare(host=casa, name=meu-app)
  P->>N: cria upload (token único, 10 min)
  P-->>CC: upload_url
  CC->>N: tar (respeita .dockerignore) | curl PUT upload_url
  CC->>P: app.deploy(host=casa, name=meu-app, upload_id)
  P->>N: política: change ⇒ allow
  N->>N: extrai em /opt/stacks/meu-app/src + git commit
  N->>D: compose build (tag = commit) + up -d
  N-->>P: status, porta, resumo do log de build
  P-->>CC: "no ar em http://casa.lan:8085"
```

## Implantação (por servidor)

```yaml
# deploy/compose.yaml (esboço)
services:
  socket-proxy:
    image: tecnativa/docker-socket-proxy
    environment:
      CONTAINERS: 1
      IMAGES: 1
      NETWORKS: 1
      VOLUMES: 1
      INFO: 1
      EVENTS: 1
      EXEC: 1        # terminal e container.exec
      BUILD: 1       # deploy de pasta
      POST: 1        # start/stop/restart/create
      SWARM: 0
      SECRETS: 0
      PLUGINS: 0
      SYSTEM: 0
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    labels: { capataz.protected: "true" }
    networks: [internal]

  capataz:
    image: capataz:latest
    environment:
      DOCKER_HOST: tcp://socket-proxy:2375
      CAPATAZ_HUB: "true"           # false nos servidores que são só nó
    volumes:
      - ./data:/data                # SQLite, transcripts, logs de build
      - /opt/stacks:/opt/stacks     # mesmo caminho dentro e fora (bind mounts relativos funcionam)
      - /proc:/host/proc:ro
      # Raízes do explorador (Fase 4): leitura por padrão; troque para rw só onde quiser escrever
      - /var/lib/docker/volumes:/roots/volumes:ro
      - /srv:/roots/srv:rw
    labels: { capataz.protected: "true" }
    networks: [internal, web]

  caddy:
    image: caddy:2
    ports: ["443:443"]              # só LAN; nenhum port forward no roteador
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile", "./caddy:/data"]
    labels: { capataz.protected: "true" }
    networks: [web]

networks:
  internal: { internal: true }
  web: {}
```

> ⚠️ **Honestidade sobre o proxy:** com `EXEC`, `BUILD` e `POST` liberados, quem fala com o proxy ainda consegue virar root no host. O proxy corta a superfície que não usamos e tira o socket cru do processo web, mas a proteção real é **RBAC + política + confirmação + auditoria**. Ver [04-seguranca.md](04-seguranca.md).

> 🔬 **Validado no spike da Fase 0:** exec/terminal passa pelo proxy. No `build`, o buildx cria por conta própria um container privilegiado `moby/buildkit` quando fala por TCP. Decisão: o Capataz cria **explicitamente** um builder próprio e protegido (`capataz-builder`). O container do Capataz precisa de rede com saída para a internet; o proxy fica só na rede interna. Ver [spike/FINDINGS.md](../spike/FINDINGS.md).

> 📌 `/opt/stacks` é montado **no mesmo caminho** dentro do container para que bind mounts relativos dos composes (`./data`) resolvam corretamente no host.

## Desenvolvimento no Mac, execução no servidor

| | Mac (desenvolvimento) | Servidor (produção) |
|---|---|---|
| Arquitetura | arm64 | **amd64** |
| Docker | Docker Desktop / OrbStack (VM) | Docker Engine nativo |
| Métricas do host | Mostra a VM, não o Mac (esperado) | Reais |
| Imagem do Capataz | `pnpm dev` (sem container) | `docker buildx build --platform linux/amd64` ou build no próprio servidor |

Regra: **ao fim de cada fase, rodar no servidor real.** Bugs de caminho, permissão (UID/GID) e `/proc` só aparecem lá.

## Estrutura do repositório

```text
capataz/
├── apps/
│   ├── core/              # nó + painel (mesmo binário)
│   │   └── src/
│   │       ├── ops/           # catálogo de operações por domínio
│   │       ├── policy/        # risco, RBAC, protected, confirmações
│   │       ├── docker/        # dockerode + compose CLI
│   │       ├── stacks/        # git, validação de compose, adoção
│   │       ├── deploy/        # upload, build, rollback
│   │       ├── terminal/      # exec ↔ WebSocket + gravação
│   │       ├── files/         # raízes, realpath, lixeira, streams, "usado por"
│   │       ├── hub/           # registro de nós, pareamento, proxy
│   │       ├── mcp/           # ops → ferramentas MCP
│   │       ├── api/           # Hono, auth, sessões
│   │       ├── monitor/       # métricas + alertas + notificações
│   │       ├── redact/
│   │       └── db/            # Drizzle schema + migrations
│   └── web/               # React + Vite
├── packages/shared/       # schemas Zod e tipos
├── deploy/                # compose.yaml, Caddyfile
└── docs/
```
