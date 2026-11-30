# Zelador

> **O painel único do seu homelab — para humanos no navegador e agentes de IA (Claude Code / Codex) via MCP.**

![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-Vite_%2B_Tailwind-61DAFB?logo=react&logoColor=white)
![Hono](https://img.shields.io/badge/API-Hono_%2B_SQLite-E36002)
![Docker](https://img.shields.io/badge/Docker-Caddy_%2B_Socket_Proxy-2496ED?logo=docker&logoColor=white)
![MCP](https://img.shields.io/badge/AI_Ready-MCP_Nativo-8A2BE2)
![Licença MIT](https://img.shields.io/badge/Licen%C3%A7a-MIT-green)

O **Zelador** centraliza todos os seus servidores e serviços Docker em uma única interface limpa, rápida e segura: containers, stacks versionados em Git, logs, **terminal web**, **explorador de arquivos**, métricas, rotas HTTPS automáticas, alertas no Telegram e **integração nativa via MCP** para que o seu Claude Code ou Codex consiga instalar apps, investigar falhas ou fazer deploy de pastas locais com controle de permissões e auditoria completa.

---

## Principais recursos

- **Painel único, vários servidores** — gerencie containers, imagens, volumes, rede e métricas de um ou mais nós em uma única página.
- **Stacks versionados em Git** — cada projeto Docker Compose fica versionado com histórico, validação prévia, snapshots de dados e rollback seguro.
- **Deploy direto de projetos** — publique apps do catálogo ou faça upload/deploy de uma pasta do seu computador direto pelo painel ou pelo agente de IA.
- **Agente de IA nativo (MCP)** — conecte o **Claude Code** ou **Codex** que você já usa, sem precisar pagar chave de API de LLM extra nem manter chat embutido.
- **Segurança por níveis de risco + RBAC** — leitura, mudança e ação destrutiva seguem a mesma política tanto na UI quanto no MCP (ações destrutivas exigem confirmação explícita no painel).
- **Terminal web e explorador de arquivos** — acesse shells de containers com gravação de *transcripts* de auditoria e navegue por raízes de arquivos autorizadas.
- **HTTPS e isolamento por padrão** — sobe atrás do **Caddy** (TLS com CA interna) e do **Docker Socket Proxy** (a aplicação nunca recebe o `/var/run/docker.sock` cru).
- **Alertas e monitoramento** — notificações de saúde, disco, atualizações automáticas programáveis e integração com Telegram e status de backup (Backrest/restic).

---

## Instalação rápida

### Linux / macOS / Servidor (Docker Compose — recomendado)

Pré-requisitos: **Docker** e **Docker Compose v2**.

```bash
git clone https://github.com/luccamigo/zelador.git
cd zelador
chmod +x install.sh
./install.sh
```

O assistente detecta automaticamente seu IP do **Tailscale** (se instalado), cria as pastas de stacks e dados, gera o arquivo `deploy/.env` com permissão restrita e sobe `socket-proxy`, `core` (API + UI) e `caddy` (HTTPS).

### Windows (PowerShell)

No Windows, o instalador oferece dois modos: **Preview local (sem Docker, com dados de demonstração)** para testar a interface imediatamente, ou **Docker Desktop**.

```powershell
git clone https://github.com/luccamigo/zelador.git
cd zelador
.\install.ps1
```

### Instalação manual com Docker Compose

```bash
cp deploy/.env.example deploy/.env
# Ajuste CAPATAZ_HOST, CAPATAZ_BIND, CAPATAZ_STACKS_DIR e CAPATAZ_DATA_ROOT no deploy/.env
docker compose -f deploy/compose.yaml up -d --build
```

### Primeiro acesso

1. Pegue o **código inicial de configuração** impresso nos logs do container:
   ```bash
   docker logs capataz-core-1
   ```
2. Abra o endereço HTTPS exibido pelo instalador (por padrão `https://127.0.0.1:9443` ou `https://<IP-TAILSCALE>:9443`) e crie sua conta **Admin** com esse código.

---

## Arquitetura

```mermaid
flowchart LR
    User["Navegador (UI Web)"] --> Caddy["Caddy (HTTPS / TLS)"]
    Agent["Claude Code / Codex (MCP)"] --> Caddy
    Caddy --> Core["Zelador Core (Hono + SQLite + Política RBAC)"]
    Core --> Proxy["Docker Socket Proxy"]
    Proxy --> Docker["Docker Engine"]
    Core --> Git["Stacks em Git + Auditoria"]
    Core -.-> Remote["Outros Nós Zelador"]
```

### Estrutura do monorepo

```text
packages/shared   Contrato compartilhado: papéis, permissões, catálogo de operações (OPS) e tipos
apps/core         Backend (Hono), política, RBAC, auditoria, Docker, terminal, MCP e SQLite
apps/web          Frontend (React + Vite + Tailwind CSS)
deploy/           Docker Compose de produção (Caddy + core + socket-proxy) e scripts de atualização
backup/           Roteiro e modelo opcional de backup 3-2-1 com Backrest/restic e dumps de bancos
docs/             Arquitetura, modelo de segurança, decisões (ADRs) e roadmap
```

---

## Conectando seu agente de IA (MCP)

1. No painel do Zelador, abra **Tokens** e gere um token (recomendado limitar ao papel **Operador**).
2. Copie o comando `claude mcp add ...` exibido na tela e execute no seu terminal.
3. Pronto: você pode pedir ao seu agente para checar containers, ler logs, instalar um serviço ou preparar um deploy — sempre dentro das permissões do token e com trilha de auditoria.

---

## Desenvolvimento local

Requer **Node.js 22+**.

```bash
# Instalar dependências
npm ci

# Preview completo com sandbox isolado (Windows/Linux/macOS, sem precisar de Docker)
npm run dev:local
# Acesse http://127.0.0.1:4810

# Ou rodar core e web separados em modo watch (Linux/macOS com Docker local):
CAPATAZ_DATA_DIR=./data npm run dev:core
npm run dev:web
```

Testes e checagem de tipos:

```bash
npm run typecheck && npm test
```

Mais detalhes para ambiente local no Windows em [docs/zelador-local-windows.md](docs/zelador-local-windows.md).

---

## Segurança por padrão

- **Projetado para rede privada (LAN / Tailscale):** nunca faça *port forward* direto da porta do painel no roteador.
- **Menor privilégio:** o `core` roda como usuário não-root (`node`) e acessa o Docker somente através do `socket-proxy` com endpoints estritamente liberados.
- **Segredos fora do Git:** tokens externos (como o bot do Telegram) ficam em arquivos protegidos dentro do volume `/data`, nunca no repositório.
- Consulte o modelo de ameaças completo em [docs/04-seguranca.md](docs/04-seguranca.md) e [docs/07-revisao-de-seguranca.md](docs/07-revisao-de-seguranca.md).

---

## Documentação

| # | Documento | Conteúdo |
|---|---|---|
| 00 | [Crítica do plano](docs/00-critica-do-plano.md) | Pontos críticos levantados durante a concepção e como foram resolvidos |
| 01 | [Visão e escopo](docs/01-visao-e-escopo.md) | Módulos, papéis, casos de uso e não-objetivos |
| 02 | [Arquitetura](docs/02-arquitetura.md) | Nós, componentes, stack, fluxo de deploy e implantação |
| 03 | [Agente de IA (MCP)](docs/03-agente-ia.md) | Ferramentas MCP, níveis de risco e fluxos de confirmação |
| 04 | [Segurança](docs/04-seguranca.md) | RBAC, LAN/Tailscale, terminal, validação de compose e segredos |
| 05 | [Roadmap](docs/05-roadmap.md) | Fases 0 a 7 e critérios de entrega |
| 06 | [Decisões (ADRs)](docs/06-decisoes.md) | Registro das decisões arquiteturais do projeto |
| 07 | [Revisão de segurança](docs/07-revisao-de-seguranca.md) | Achados das revisões independentes, correções e riscos residuais |
| — | [Roteiro de Backup 3-2-1](backup/RUNBOOK.md) | Modelo opcional de backup cifrado com Backrest/restic integrado aos alertas |

---

## Licença

Distribuído sob a licença **MIT**. Veja [LICENSE](LICENSE) para mais detalhes.
