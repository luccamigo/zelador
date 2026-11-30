# 05 — Roadmap

Cada fase entrega algo **usável sozinho**. Se o projeto parar em qualquer fase, o que foi feito continua útil. Estimativas consideram tempo parcial.

> **Reordenado em 2026-11-06** ([ADR-019](06-decisoes.md#adr-019--deploy-pelo-painel-antes-do-mcp)): o **deploy pelo painel** virou a Fase 3, antes do explorador e do MCP. O agente (Fase 5) passa a ser uma camada fina sobre as mesmas operações de deploy.

```mermaid
gantt
  dateFormat  YYYY-MM-DD
  axisFormat  %d/%m
  section Base (feito)
  Fase 0 Spike                       :done, f0, 2026-11-06, 1d
  Fase B Backup local                :done, fb, 2026-11-06, 1d
  Fase 1 Painel + terminal           :done, f1, 2026-11-06, 1d
  Uma semana de uso real             :active, uso, 2026-11-07, 7d
  section Operar e publicar
  Fase 2 Stacks em git               :f2, after uso, 14d
  Fase 3 Deploy pelo painel          :f3, after f2, 21d
  section Ampliar
  Fase 4 Explorador de arquivos      :f4, after f3, 21d
  Fase 5 Agente via MCP              :f5, after f4, 14d
  Fase 6 Multi-servidor              :f6, after f5, 14d
  Fase 7 Alertas                     :f7, after f6, 10d
```

| Fase | Entrega | Situação |
|---|---|---|
| 0 | Spike técnico | ✅ (falta só o Codex) |
| B | Backup | ✅ cópia local · ⏳ fora de casa (B2) e Telegram |
| 1 | Painel, terminal, papéis, auditoria | ✅ instalado · ⏳ uma semana de uso |
| 2 | Stacks em git, editor de compose, update e rollback | ✅ instalado: 9 projetos importados sem recriar nada |
| 3 | **Deploy pelo painel** | ✅ instalado · ⏳ primeiro deploy real |
| 4 | Explorador de arquivos | ✅ instalado · container por dentro no backlog |
| 5 | Agente via MCP (Claude Code / Codex) | ✅ instalado · ⏳ ligar o Claude Code com um token |
| 6 | Vários servidores numa página | ✅ pronto · ⏳ falta um segundo servidor |
| 7 | Alertas no Telegram | ✅ instalado · ⏳ criar o bot e passar o chat id |

---

## Fase 0 — Spike (≈1 semana)

**Objetivo:** eliminar incertezas técnicas.

> Resultados em [spike/FINDINGS.md](../spike/FINDINGS.md). Validado no Mac **e no servidor** em 2026-11-06 (17/17 testes, Claude Code via MCP, ~98 MB de RAM).

- [x] `dockerode` via `docker-socket-proxy`: listar, logs em stream, stats.
- [x] Terminal: `docker exec` com TTY ↔ WebSocket ↔ xterm.js (resize funcionando), inclusive pelo proxy.
- [x] `docker compose build/up` através do proxy. **Atenção:** o BuildKit cria um container privilegiado escondido (achado 5).
- [x] MCP mínimo no **Claude Code**.
- [ ] MCP no **Codex**: bloqueado pelo modelo configurado no Codex.
- [x] HTTPS com Caddy `tls internal`.
- [x] **Inventário:** rodado no servidor (17 containers, nenhum guarda dados dentro de si). Ver [server/RECONHECIMENTO.md](../server/RECONHECIMENTO.md).

**Pronto quando:** você abriu um terminal num container pelo navegador e perguntou ao Claude Code "o que está rodando no servidor?" com resposta correta via MCP.

## Fase B — Backup dos volumes

**Objetivo:** ter como voltar atrás **antes** de mexer em qualquer container. Não envolve código do Capataz.

> 📋 **Roteiro: [backup/RUNBOOK.md](../backup/RUNBOOK.md).** Cópia local pronta e restore testado em 2026-11-06 (9.636/9.638 arquivos idênticos, SQLite íntegro).

- [x] Inventário de onde cada container guarda dados (nenhum guarda dentro de si).
- [x] **Backrest** com label `capataz.protected=true`, login ativo desde o primeiro start, só no Tailscale.
- [x] Repositório local no **HD** (disco diferente do SSD das configs).
- [x] Agendamento diário às 03:00, retenção 7/4/6, prune semanal, check mensal.
- [x] Restore testado de um app com banco SQLite.
- [ ] Senhas do Backrest e do repositório guardadas **fora do servidor** (gerenciador de senhas).
- [ ] Repositório 2 fora de casa: **Backblaze B2**.
- [ ] Alerta de falha no **Telegram** e "silêncio" no **healthchecks.io**.
- [ ] Decidir se as músicas (51 GB) entram.

**Pronto quando:** você **restaurou** os dados de um app e conferiu que estão íntegros. ✅ Feito para a cópia local; falta repetir a partir da cópia do B2.

> 🔒 **Bloqueia a Fase 2.** Com a cópia local testada, a Fase 2 já pode começar.

## Fase 1 — Painel + terminal (≈3 semanas)

**Objetivo:** substituir SSH para olhar e mexer no servidor.

> **Instalado no servidor em 2026-11-06**, em `https://100.64.0.10:9443` (Tailscale): 41 testes no core, 12/12 verificações de fora, ~87 MB de RAM. Ajustes de implementação: [ADR-018](06-decisoes.md#adr-018--ajustes-de-implementação-da-fase-1).

- [x] Monorepo (`apps/core`, `apps/web`, `packages/shared`), já com `host_id` em tudo.
- [x] Catálogo de operações + política (`allow`/`deny`) + auditoria.
- [x] Auth (scrypt, sessão deslizante de 12 h, limite de tentativas), **RBAC com 3 papéis** por servidor, gestão de usuários, primeiro Admin por código impresso no log.
- [x] UI: visão geral, containers (start/stop/restart), detalhe com logs ao vivo, stats, imagens/volumes/redes, auditoria, usuários.
- [x] **Terminal web** com gravação (só a saída), timeout e bloqueio em `protected`.
- [x] Métricas do host (1 h em memória).
- [x] Deploy via compose (socket-proxy + Caddy) e instalação no servidor.

**Pronto quando:**
- uma semana sem abrir SSH (⏳ em andamento);
- um usuário Leitor não consegue abrir terminal nem reiniciar (✅ testes automatizados);
- toda sessão de terminal aparece na auditoria com transcript (✅).

## Fase 2 — Organizar: stacks em git (≈2 semanas)

**Objetivo:** os 10 projetos compose, hoje espalhados em `/srv/docker/*`, `/opt/homeassistant-stack` e `/home/usuario`, juntos em `/opt/stacks`, versionados em git e editáveis pelo painel.

> O reconhecimento mostrou que **não há containers soltos com dados** (só um `hello-world` de teste). A "adoção" virou **consolidação**: mover o compose e apontar os bind mounts, sem recriar nada com risco de dados.

- [x] Repo git em `/opt/stacks` (`/opt/stacks/<projeto>/compose.yaml` + `.env` fora do git), com push para remoto privado. → ficou em **`/srv/docker`**, no lugar ([ADR-020](06-decisoes.md#adr-020--stacks-no-lugar-com-o-compose-da-mesma-versão-do-servidor)); o push para remoto fica para depois.
- [x] `stacks.list` / `stack.read` / `stack.history` no core; tela **Stacks** no painel.
- [x] Consolidação assistida: para cada projeto, prévia do que muda (caminho do compose, bind mounts relativos que viram absolutos), backup manual no Backrest e confirmação. → virou **import no lugar** (`capataz stacks import`), sem mover nada.
- [x] Editor de compose com diff, validação (`docker compose config` + regras de compose perigoso), commit com autor e `up -d`.
- [x] `stack.update_images` (pull + recriar, guardando o digest anterior) e `stack.rollback` (git revert ou imagem anterior).
- [x] **Confirmações** no painel (modelo, tela, expiração, `action_hash`), base para tudo que é destrutivo.
- [x] Tags fixas: avisar quando o compose usa `latest`.

**Pronto quando:**
- os 10 projetos em `/opt/stacks`, cada um com seu commit;
- nenhum app parou de funcionar (verificado um por um);
- uma atualização de imagem e um rollback feitos com um clique.

## Fase 3 — Deploy pelo painel (≈3 semanas)

**Objetivo:** fazer pelo painel **tudo que um deploy comum precisa**, do código ou da imagem até o app no ar, configurado, atualizável e com volta.

> Ideia sua de 2026-11-06. Escopo fechado na [rodada 4 da crítica](00-critica-do-plano.md#rodada-4--deploy-completo-pelo-painel). Todo deploy vira um stack da Fase 2: compose em `/opt/stacks/<app>`, commit com autor. Nada "mágico" fora do git.

**Origem do app** (assistente "Novo app"):
- [x] **Imagem** de um registry (ex.: `ghcr.io/…:1.2.3`), com aviso para `latest`.
- [x] **Modelo**: compose colado ou de uma lista de modelos seus (Uptime Kuma, Vaultwarden…). (compose colado; a lista de modelos ficou para depois)
- [x] **Repositório git** (público ou privado via *deploy key* gerada pelo Capataz, só leitura) + branch.
- [x] **Pasta enviada** (tar.gz por upload) ou pasta do servidor em raiz permitida.

**Build:**
- [x] A partir do `Dockerfile` do projeto, num **builder explícito** `capataz-builder` (protegido, visível no painel), nunca o container privilegiado escondido do achado 5. → builder **clássico** pela API do Docker, sem container de builder nenhum (nem privilegiado).
- [x] Log do build **ao vivo** na tela; imagem tagueada pelo commit.

**Configuração:**
- [x] Editor de **variáveis** com segredos gerados pelo servidor (`__generate__`), mascarados depois de salvos.
- [x] **Portas**: escolher, checar conflito com `ports.in_use`, padrão `127.0.0.1`/Tailscale. **Nunca 3000/8080 enquanto as rotas antigas do Cloudflare existirem.**
- [x] **Persistência**: volumes nomeados ou pastas dentro do stack; aviso se o app grava fora deles.
- [x] Limites de CPU/RAM e healthcheck opcionais.

**Ciclo de vida:**
- [x] Deploy, **redeploy** (puxar o commit novo e rebuildar), atualizar imagem, **rollback** para a versão anterior sem rebuild.
- [x] Saúde pós-deploy: espera o healthcheck/porta responder; se falhar, oferece rollback.
- [x] Remover app = ação destrutiva com confirmação; volumes só com opção explícita.

**Pronto quando:**
- um app de terceiro (imagem) e um projeto seu (repo git privado) no ar só pelo painel;
- um build quebrado mostra o erro na tela e não derruba a versão que estava rodando;
- um rollback de deploy feito com um clique;
- nenhum segredo aparece no git, nos logs de build ou na auditoria (teste automatizado).

## Fase 4 — Explorador de arquivos (≈3 semanas)

**Objetivo:** mexer em arquivos dos apps pelo navegador, como no Windows, sem SSH e sem medo de apagar o que não devia.

**Por que aqui:** depende de RBAC e auditoria (Fase 1), de confirmações e do git dos stacks (Fase 2). Vem antes do MCP para que as ferramentas de arquivo já nasçam junto com as outras na Fase 5.

- [x] Raízes por servidor (Stacks, Volumes, Dados, Container) com leitura/escrita por papel.
- [x] Núcleo: `realpath` + contenção na raiz, symlinks não seguidos, validação de nomes.
- [x] UI: árvore, lista/grade, breadcrumbs, multisseleção, arrastar e soltar, menu de contexto, atalhos (F2 renomear, Del lixeira, Ctrl+C/V).
- [x] Pré-visualização: texto com sintaxe, imagem, PDF, áudio/vídeo com *range requests*; HTML/SVG como texto.
- [x] Baixar arquivo e pasta (zip em streaming); enviar com limite e checagem de espaço. (pasta sai como tar.gz)
- [x] Lixeira com restauração e retenção de 7 dias; esvaziar com confirmação (Admin).
- [x] Editor de texto com diff e detecção de conflito; salvar na raiz Stacks = commit.
- [x] "Usado por": containers que montam a pasta, e aviso ao editar arquivo de app rodando.
- [x] Bloqueio de escrita em dados de banco; dono/grupo herdados.
- [ ] Filesystem de container via API `archive` (pelo proxy) + "abrir terminal aqui". → **backlog**
- [x] Auditoria de escrita, exclusão e download.

**Pronto quando:**
- você editou o config de um app, enviou uma pasta de mídia e restaurou um arquivo da lixeira, tudo pelo navegador;
- tentar sair da raiz (`../`, symlink para `/etc`) falha nos testes automatizados;
- um `.svg` com `<script>` aberto no explorador **não** executa;
- um arquivo enviado para a pasta de um app com PUID 1000 fica com dono 1000.

## Fase 5 — Agente via MCP (≈2 semanas)

**Objetivo:** operar pelo Claude Code/Codex: diagnosticar, instalar e fazer deploy pedindo em linguagem natural.

> Depois das Fases 2–4, o agente não ganha poder novo: ele chama **as mesmas operações** que o painel já tem (stacks, deploy, arquivos), com a mesma política.

- [x] Adaptador `ops → ferramentas MCP` (Zod → JSON Schema), com parâmetro `host`. → sem parâmetro `host`: o agente liga no MCP de cada servidor ([ADR-021](06-decisoes.md)).
- [x] Tokens MCP com `role_cap` e escopo de servidores (tela de criar/revogar/último uso).
- [x] `confirmation_required` + `operation.status`. (`confirmation_status`)
- [x] Redator com teste automatizado; marcação `<untrusted>`.
- [x] Resource `capataz://guia` com as convenções.
- [x] Fluxos do agente sobre as operações da Fase 3: "instala tal app" (`app.install` com `dry_run`) e "faz deploy da pasta X" (upload do Mac + build no servidor). (`app.preview` faz o papel do `dry_run`)
- [x] Rate limit por token.

**Pronto quando:**
- pelo Claude Code você diagnosticou um problema real e reiniciou o serviço;
- 3 apps instalados só pedindo ao agente; um projeto sem Dockerfile foi do Mac para o ar com um pedido;
- uma ação destrutiva pedida pelo agente só aconteceu depois da confirmação no painel.

## Fase 6 — Multi-servidor (≈2 semanas)

**Objetivo:** vários servidores na mesma página.

- [x] Modo nó vs painel (`CAPATAZ_HUB`). → sem modo: todo Capataz é nó e pode ser painel.
- [x] Pareamento por código; token de nó com hash. amarrado à CA raiz ([ADR-021](06-decisoes.md)).
- [x] Painel faz proxy das chamadas (REST, WebSocket de logs/terminal) para os nós.
- [x] Visão geral agregada; nó offline com cache marcado como antigo.
- [x] RBAC por servidor no painel + política reaplicada no nó.
- [x] Compatibilidade de versão painel ↔ nó.

**Pronto quando:** dois servidores aparecem na mesma página, o terminal funciona nos dois, e desligar um deles mostra *offline* sem quebrar o painel.

## Fase 7 — Alertas (≈1–2 semanas)

- [x] Regras: unhealthy, restart loop, disco > X%, RAM > Y%, nó offline, update de imagem disponível, **deploy que falhou** (as duas últimas que faltavam entraram em 2026-11-07).
- [ ] **Bot do Telegram** (criado pelo @BotFather): mensagens com servidor, recurso, motivo e link para o painel. → código pronto; falta você criar o bot.
- [x] Só envia para `chat_id`s autorizados; o bot ignora qualquer mensagem recebida (é só de saída na v1).
- [x] Agrupamento e silêncio: no máx. 1 alerta igual a cada 30 min; "resolvido" quando volta ao normal. (repete a cada 6 h enquanto ativo, em vez de 30 min)
- [x] Status do Backrest (último backup OK/falhou) no painel e no alerta, por ganchos do Backrest ([RUNBOOK](../backup/RUNBOOK.md#situação-do-backup-no-painel)).
- [x] Relatório semanal no Telegram: saúde, updates pendentes, ações executadas, último backup.

**Pronto quando:** um problema real foi notificado no celular antes de você perceber.

---

## Depois da v1: completar e endurecer

**Bloco 1 (2026-11-07):**

- [x] Backup do próprio Capataz: cópia consistente do banco a cada 6 h e a CA do Caddy no plano do Backrest, com restore testado ([RUNBOOK](../backup/RUNBOOK.md#banco-do-capataz)).
- [x] Atualização segura: `deploy/push.sh` (do Mac) e `deploy/update.sh` (no servidor). Fazem foto antes e depois e cópia do banco, e voltam sozinhos para a imagem anterior se o core não responder. A volta foi testada no servidor.
- [x] Testes de ponta a ponta no navegador (Playwright, `npm -w @capataz/web run e2e`): primeiro acesso, reiniciar e auditoria, remover com confirmação digitada, importar e editar stack, editar, excluir e restaurar arquivo, token do agente, 9 telas sem rolagem lateral no celular. Já acharam um bug: o caminho da raiz estourava a tela do celular em Arquivos.

**Bloco 2 (2026-11-07):**

- [x] Alertas novos: servidor pareado offline, backup que falhou, com avisos ou atrasado, imagem com versão nova no registry (informativo, vai no resumo semanal) e falha na cópia dos stacks.
- [x] Situação do backup sem senha nenhuma: ganchos do Backrest gravam ok/error/warning e o Capataz lê só leitura.
- [x] Cópia do repo de stacks num repositório privado (`CAPATAZ_STACKS_REMOTE`): push a cada commit novo, nunca `--force`, deploy key própria. ⏳ Falta você criar o repositório no GitHub.
- [x] Cartões de Backup, Imagens e Cópia dos stacks na tela de Alertas; o e2e ganhou o teste de alertas e pegou mais um estouro de largura no celular.

**Bloco 3 (2026-11-07):**

- [x] **Minha conta:** trocar a própria senha (antes só um Admin trocava a de outro) e ver as sessões abertas, com navegador, IP e último uso. Dá para encerrar uma ou todas as outras; Admin vê as de todos.
- [x] **Retenção:** auditoria por 365 dias, gravações do terminal por 90, alertas resolvidos por 90 e confirmações decididas por 30.
- [x] **Interface mais leve:** páginas carregadas sob demanda. O pacote principal caiu de 628 kB para 318 kB, e o terminal e o editor só baixam quando usados.
- [x] **Codex:** o comando `codex mcp add` aparece ao criar o token.
- [ ] **Codex:** ⏳ ainda bloqueado pelo modelo `gpt-6.1-sol` no `~/.codex/config.toml`, que a sua conta ChatGPT não aceita. Troque o modelo (ou apague a linha) e teste.
- [x] e2e com 9 testes, incluindo troca de senha e sessões em dois navegadores.

**Bloco 4 (2026-11-07):**

- [x] **Vários servidores sem restrição:** pré-visualizar (com Range), baixar e enviar arquivos, e o upload de pacote de app, também em servidor remoto. O painel repassa o stream e não guarda nada.
- [x] **Dentro dos containers:** navegar, ler texto e baixar arquivo ou pasta (`.tar`). Mesmo papel do terminal, protegido fica de fora e o agente não lê segredos. O download funciona com o container parado.
- [x] **Modelos de apps:** 8 apps de homelab com versão fixa, portas seguras e segredos gerados.
- [x] **Histórico de métricas:** 30 dias de médias de 5 min, com visão de 1 h, 24 h, 7 dias e 30 dias.

**Bloco 5 (2026-11-07):**

- [x] **Atualizar apps pelo painel:** versão nova de tag fixa (consulta ao registry: Docker Hub, GHCR, lscr) e build nova de `latest`/`stable`, por serviço. "Atualizar para X" troca a tag no compose; antes grava o ponto de volta e baixa a imagem. Depois espera a saúde e, se o app não subir, volta sozinho.
- [x] **Deploy automático a cada push** para apps de git, por consulta ao repositório (sem webhook, nada exposto).

**Bloco 6 (2026-11-09):**

- [x] **Cópia dos dados antes de atualizar**, com restauração. Se a versão nova não sobe, voltam as imagens e os dados.
- [x] **Atualização automática de madrugada**, por stack: só build nova, ou também versão menor. Versão maior nunca; com backup atrasado, nada.
- [x] **Assistente de espaço:** imagens (e pontos de volta), volumes (e protegidos), cache de build e tamanho das pastas. Remoção de um item por vez.
- [x] **Endereços HTTPS para os apps:** `https://<app>.<ip>.sslip.io`, pelo Caddy, com a CA do Capataz.

**Bloco 7 (2026-11-25): o servidor inteiro pelo painel**

- [x] **Raiz do servidor (/)** no explorador, leitura e escrita, só Admin (ADR-022).
- [x] **Terminal root do servidor**, gravado, só Admin (ADR-023).
- [x] **Sistema operacional:** versão, kernel, tempo ligado, atualizações do apt (as de segurança primeiro), instalar com confirmação e acompanhar a saída, reiniciar o servidor e serviços do systemd (iniciar, parar, reiniciar, ligar/desligar no boot, log). Alertas de segurança pendente, reinício pedido e atualização que falhou (ADR-024).
- [x] **Resolver problemas:** diagnóstico com um clique (com correções seguras), processos como um top (encerrar com confirmação), rede (portas e exposição, firewall, Tailscale, testes de conexão) e linha do tempo de incidentes (ADR-025).
- [ ] Configurações pela tela (Telegram, limites dos alertas).
- [ ] Atualizar o próprio Capataz pelo painel.
- [ ] Rede: portas abertas, firewall, Tailscale.

**Próximos (backlog):** banco como recurso, publicar na internet com um clique, restore guiado pelo Backrest.

## Backlog (pós-v1)

- **Deploy automático a cada push**: por *polling* do repositório (sem expor nada) ou webhook via rota pública dedicada.
- **Publicar na internet com um clique** (rota no Cloudflare Tunnel pela API), com confirmação reforçada e checagem de login no app.
- Detectar a linguagem do projeto e gerar o Dockerfile sozinho (por enquanto, quem faz isso é o agente na Fase 5).
- Banco de dados como recurso: "criar um Postgres para este app" com dump agendado automático.
- Explorador avançado: miniaturas, busca por conteúdo, upload retomável, extrair/compactar, `chmod/chown`, links de compartilhamento, versões de arquivo.
- Integração mais profunda com o Backrest (restore guiado pelo painel e ferramenta MCP `backup.status`).
- Comandos pelo Telegram (ex.: `/status`, reiniciar container), só depois de pensar a autenticação do bot.
- Triagem automática de alertas com `claude -p` (verificar termos e limites do plano).
- Histórico de métricas via Prometheus/Beszel.

## Riscos do projeto

| Risco | Prob. | Impacto | Mitigação |
|---|---|---|---|
| "Centralizar tudo" explodir o escopo | Alta | Alto | Lista fechada de módulos; backlog separado |
| **Deploy pelo painel virar um Coolify inteiro** | Alta | Alto | Escopo fechado da Fase 3; auto-deploy, publicação e detecção de linguagem no backlog |
| Deploy publicar algo na internet sem querer | Média | **Muito alto** | Portas padrão em `127.0.0.1`/Tailscale; nada de 3000/8080 com as rotas antigas; publicação só no backlog |
| Quebrar um app ao consolidar os stacks | Média | Alto | Backup manual antes; prévia do que muda; um projeto por vez; rollback |
| Disco do servidor morrer | Baixa/ano | **Muito alto** | Cópia local no HD ✅; falta a cópia fora de casa (B2) |
| Build privilegiado escondido (BuildKit) | Alta | Alto | Builder explícito `capataz-builder`, protegido e visível |
| Agente executar algo errado via MCP | Média | Alto | Prompt do cliente em "perguntar"; token Operador; destrutivo só no painel |
| Terminal virar porta dos fundos | Média | Alto | RBAC, gravação, `protected` |
| Explorador apagar ou expor o que não devia | Média | Alto | Raízes limitadas, lixeira, auditoria de downloads, bloqueio para o agente |
| Diferença arm64/amd64 | Alta | Médio | Build sempre no servidor |
| Codex com suporte MCP diferente do Claude Code | Média | Baixo | Ponte stdio como plano B |
