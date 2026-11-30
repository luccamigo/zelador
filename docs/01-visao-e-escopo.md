# 01 — Visão e escopo

## Visão em uma frase

**Capataz** *(nome provisório)* é o painel único do seu homelab. Cada servidor roda um nó e uma página centraliza todos: containers, stacks, logs, terminal e métricas. Pelo **Claude Code ou Codex via MCP**, você manda instalar apps e fazer deploy de projetos, e cada ação respeita perfis de acesso, fica versionada em git e é auditada.

## Problema

Hoje os ~12 containers estão desorganizados (`docker run` solto, configuração espalhada). Para qualquer coisa é preciso abrir SSH, lembrar comandos, achar onde está cada config e torcer para não apagar dados. Instalar um app novo ou subir um projeto próprio é um ritual manual de Dockerfile, compose, portas, `.env` e `up -d`.

## Proposta de valor

| Para | Que | O Capataz |
|---|---|---|
| Quem tem um ou mais servidores com Docker em casa | perde tempo com SSH, comandos e configuração espalhada | centraliza tudo numa página e deixa você dizer ao Claude Code/Codex **"instala o Jellyfin"** ou **"faz deploy da pasta ~/projetos/x"**, com segurança e histórico |

**Diferencial:** não é "mais um Portainer". O painel é completo, mas a operação do dia a dia pode ser feita **em linguagem natural pelo agente que você já paga**, com guarda-corpos que impedem estrago.

## Personas e papéis

| Papel | Quem | Pode |
|---|---|---|
| **Admin** | Você | Tudo, inclusive usuários, servidores, tokens e ações destrutivas (com confirmação) |
| **Operador** | Futuro convidado de confiança; **padrão para tokens do agente** | Ver, logs, terminal, start/stop/restart, instalar, deploy, editar stacks |
| **Leitor** | Qualquer pessoa que só precisa olhar | Ver status, logs e métricas |

Papéis são atribuídos **por servidor** (ex.: Operador no `casa`, Leitor no `escritorio`). → matriz completa em [04-seguranca.md](04-seguranca.md#perfis-de-acesso-rbac)

O **agente** não é um usuário: é um **token MCP** de um usuário, com papel igual ou menor ao dele.

## Módulos da v1

Esta é a definição de "tudo". O que não estiver aqui vai para o backlog.

| Módulo | O que faz |
|---|---|
| **Servidores** | Lista de nós, status online/offline, versão, pareamento |
| **Visão geral** | Cards por servidor e por stack: rodando, parado, unhealthy, uso de recursos |
| **Containers** | Lista, detalhes, start/stop/restart, portas, variáveis (mascaradas) |
| **Stacks** | Compose em git: editar com diff, atualizar imagens, histórico, rollback |
| **Imagens / Volumes / Redes** | Listar, ver uso, limpar o que não é usado (com confirmação) |
| **Logs** | Ao vivo, com filtro e busca |
| **Terminal** | Terminal web nos containers (xterm.js), com sessão gravada |
| **Arquivos** | Explorador estilo Windows nas raízes permitidas (stacks, volumes, `/srv`, filesystem de container): navegar, pré-visualizar, baixar, enviar, renomear, mover, lixeira, editar texto |
| **Métricas** | CPU, RAM, disco e rede do host e por container (janela de 1h) |
| **Apps** | Instalar app e fazer deploy de pasta (usado pelo agente e pela UI) |
| **Adoção** | Transformar containers soltos em stacks compose |
| **Usuários e perfis** | Usuários, papéis por servidor, tokens MCP |
| **Auditoria** | Quem fez o quê, onde, por qual canal (UI/MCP), com qual resultado |
| **MCP** | Todas as operações acima como ferramentas para Claude Code/Codex |

## Casos de uso principais

| # | Caso de uso | Fase |
|---|---|---|
| UC1 | Ver todos os containers de um servidor: status, saúde, portas, recursos | 1 |
| UC2 | Logs ao vivo de um container | 1 |
| UC3 | Abrir terminal num container pelo navegador | 1 |
| UC4 | Métricas do host | 1 |
| UC5 | Juntar os composes espalhados em stacks versionados em git, sem perder dados | 2 |
| UC6 | Start/stop/restart, editar compose com diff, atualizar imagem, rollback | 2 |
| UC7 | Pelo Claude Code: "o que está rodando e o que está com problema?" | 5 |
| UC8 | Pelo Claude Code: "instala o Jellyfin no servidor casa" | 5 |
| UC9 | Pelo Claude Code: "faz deploy do projeto em ~/projetos/meu-app" | 5 |
| UC10 | Ver vários servidores na mesma página | 6 |
| UC11 | Ser notificado no **Telegram** quando algo cair, o disco encher ou o backup falhar | 7 |
| UC12 | Navegar pelos arquivos de um app, editar um config, enviar uma mídia e recuperar algo da lixeira, sem SSH | 4 |
| UC13 | Pelo painel: pôr no ar um app a partir de uma imagem, de um modelo ou de um repositório git, com variáveis, portas e volumes | 3 |
| UC14 | Pelo painel: ver o build ao vivo, redeployar, atualizar e voltar para a versão anterior | 3 |

## Não-objetivos

- ❌ Chat de IA embutido no painel e chave de API de LLM (o agente é o Claude Code/Codex via MCP).
- ❌ Agente rodando sozinho em segundo plano (sem comando seu).
- ❌ Kubernetes, Swarm, Podman, LXC, VMs.
- ❌ Shell no **host** pelo navegador (terminal só em containers na v1).
- ❌ Explorador do disco **inteiro** (`/`): o explorador vê só as raízes declaradas. Busca por conteúdo, miniaturas, upload retomável, extração de zip e links de compartilhamento ficam no backlog.
- ❌ Proxy reverso, certificados públicos e DNS (use Caddy/Traefik/NPM).
- ❌ Histórico longo de métricas (use Beszel/Prometheus).
- ❌ Fazer backup de volumes (quem faz é o Backrest/restic, configurado na Fase B; o Capataz só mostra o status).
- ❌ Catálogo/marketplace de apps (o agente monta o compose; templates ficam para depois).
- ❌ Editor de papéis customizados.
- ❌ Acesso pela internet.

## Métricas de sucesso

- **Zero SSH na rotina:** uma semana operando os servidores sem abrir SSH.
- **12 de 12 containers adotados** para compose em git, sem perder dados.
- **Instalar um app** pedindo ao agente em < 5 min, do pedido ao app no ar.
- **Deploy de um projeto** do Mac para o servidor em < 3 min com um pedido.
- **100% das mutações** aparecem na auditoria; 100% das mudanças estruturais aparecem no git.

## Glossário

| Termo | Significado |
|---|---|
| **Nó** | Instância do Capataz rodando num servidor; fala com o Docker local |
| **Painel** | Nó que também agrega outros nós; é onde ficam a UI, os usuários e o MCP |
| **Stack** | Diretório com `compose.yaml` em `/opt/stacks/<nome>`; unidade de deploy |
| **Operação** | Ação tipada do núcleo (ex.: `container.restart`) com nível de risco |
| **Risco** | `read`, `change`, `destructive` ou `forbidden`; define se precisa de confirmação |
| **Confirmação** | Aprovação no painel, de uso único, exigida para ações destrutivas |
| **Protegido** | Recurso com label `capataz.protected=true`, imune a ações destrutivas e terminal |
| **Adoção** | Converter um container solto em stack compose versionado |
