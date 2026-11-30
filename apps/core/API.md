# API HTTP do core (Fase 1)

Tipos em [`packages/shared/src/index.ts`](../../packages/shared/src/index.ts). Tudo em JSON, mensagens em português.

## Regras gerais

- **Sessão:** cookie `capataz_session` (`HttpOnly`, `SameSite=Strict`, `Secure` atrás de HTTPS), 12 h, renovada a cada uso.
- **CSRF:** toda requisição que não é `GET` precisa do cabeçalho `x-capataz-request: 1` (constante `CSRF_HEADER`). Sem ele, a resposta é `403 {code:"csrf"}`.
- **Erros:** sempre `{ error: string, code: ErrorCode }` com o status HTTP correspondente: `400 invalid_input`, `401 unauthorized`, `403 forbidden|csrf`, `404 not_found`, `409 conflict`, `429 rate_limited`, `500 internal`.

## Primeiro acesso

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| GET | `/api/setup` | — | `SetupStatus` (`needed: true` quando não existe nenhum usuário) |
| POST | `/api/setup` | `SetupInput` (código impresso no log do core na primeira inicialização) | `Me` + cookie de sessão |

## Autenticação

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| POST | `/api/auth/login` | `LoginInput` | `Me` + cookie · `401` · `429` após 5 falhas em 15 min |
| POST | `/api/auth/logout` | — | `204` |
| GET | `/api/auth/me` | — | `Me` · `401` |

## Minha conta e sessões

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| POST | `/api/auth/password` | `ChangePasswordInput` `{current, next}` | `204`. Exige a senha atual (mesmo limite de tentativas do login); encerra as outras sessões e renova esta. `403` se a atual não confere |
| GET | `/api/sessions` | — | `SessionInfo[]` suas (com `?all=1`, de todos, para quem gerencia usuários). `current` marca a deste navegador |
| POST | `/api/sessions/others/end` | — | `{ended}`: encerra as suas outras sessões |
| DELETE | `/api/sessions/:id` | — | `204`; só a sua (Admin: qualquer uma). `404` caso contrário |

## Retenção

De hora em hora o core apaga o que passou do prazo:

| O quê | Prazo |
|---|---|
| Auditoria | `CAPATAZ_AUDIT_RETENTION_DAYS` (365 dias, mínimo 7) |
| Gravações do terminal (registro e arquivo `.cast`) | `CAPATAZ_TERMINAL_RETENTION_DAYS` (90 dias) |
| Alertas resolvidos | 90 dias |
| Confirmações já decididas | 30 dias |

Alertas ativos e confirmações pendentes nunca são apagados.

## Operações

`POST /api/ops/:name`, com corpo = `OpInput<name>` (pode ser `{}`) e resposta = `OpOutput<name>`.

`:name` é uma chave de `OPS` (`containers.list`, `container.restart`, ...). Cada operação declara `risk` e `permission`; a UI usa `Me.permissions` para esconder ou desabilitar ações. A política no servidor decide de qualquer jeito, e toda chamada (inclusive negada) vai para a auditoria.

Regras extras de containers protegidos (label `capataz.protected=true`):
- `container.stop`: negado para todos;
- `container.restart`: só Admin;
- terminal: negado para todos.

## Confirmações (Fase 2)

Operações com `confirm` no catálogo, ou com `risk: destructive`, **não executam na primeira chamada**: `POST /api/ops/:name` responde **202** com `ConfirmationRequired` (`{ status: "confirmation_required", confirmation }`). O resumo é montado pelo core a partir do estado real.

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| POST | `/api/confirmations/:id/approve` | `{ typed }` (= `typeToConfirm`) | saída da operação original · `400` texto errado · `409` expirada/já usada · `403` vinda do MCP |
| POST | `/api/confirmations/:id/cancel` | — | `204` |
| GET | `/api/confirmations` | — | `ConfirmationRequest[]` pendentes (Admin) |

Regras: expira em 15 min, vale uma vez (marcada como usada antes de executar), amarrada por hash à entrada exata, e um token MCP nunca aprova. Destrutivo exige Admin.

## Apps e deploy (Fase 3)

Operações `apps.list`, `app.read`, `app.preview`, `app.create`, `app.deploy`, `app.update_env`, `app.remove`, `app.deploy_key`, `deployment.log` (ver `OPS`).

- `app.create`/`app.deploy`/`app.update_env` devolvem `{ deploymentId }` na hora; o deploy roda numa **fila única** em segundo plano. Acompanhe com `deployment.log` (`offset` incremental, `done: true` no fim).
- Fontes: `image`, `git` (https público ou `git@github.com:` com deploy key de `app.deploy_key`), `upload` (tar.gz enviado antes) e `compose` (texto próprio).
- Build pela API com o builder clássico. Se o build ou a validação falha, **nada muda** no app que está rodando.
- Depois do `up`, o core espera até 90 s o container ficar de pé (e `healthy`, se houver healthcheck).
- Segredos (`generate`/`secret`) ficam só no `.env` do servidor e voltam como `••••••`. Mandar a máscara de volta mantém o valor atual.

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| POST | `/api/uploads` | tar.gz bruto (máx. 500 MB) | `201 { uploadId, sizeBytes }` · permissão `stacks.write` |

O upload é recusado no deploy se tiver links, caminhos absolutos ou `..`. Ele expira em 1 h se nenhum app o usar e, quando usado, fica guardado para redeploys.

## Explorador de arquivos (Fase 4)

Operações `files.roots`, `files.list`, `files.read`, `files.write`, `files.mkdir`, `files.move`, `files.copy`, `files.trash`, `files.trash_list`, `files.restore`, `files.trash_empty` (ver `OPS`). Permissões `files.read`/`files.write` (Operador e Admin; Leitor não vê arquivos). Raiz em modo `admin`: só Admin escreve.

- Caminhos são **relativos à raiz** (`""` = a própria raiz), sem `..`. O core resolve `realpath` e recusa o que sair da raiz; links para fora aparecem com `outside: true` e não são seguidos.
- `files.write` com `etag` (de `files.read`) falha com `409` se o arquivo mudou desde a leitura. Na raiz de stacks, salvar um compose vira commit.
- Escrita em arquivo de banco (`.db`, `.sqlite*`, `-wal`, `-shm`) montado por container rodando é recusada.
- Excluir = mover para `<raiz>/.capataz-trash` (7 dias). Esvaziar = destrutivo, Admin + confirmação.

| Método | Rota | Uso |
|---|---|---|
| GET | `/api/files/raw?root=&path=` | Pré-visualização inline (imagem, PDF, áudio, vídeo com `Range`). HTML, SVG e qualquer texto saem como `text/plain`; resposta com CSP `sandbox` e `nosniff` |
| GET | `/api/files/download?root=&path=` | Baixar: arquivo com `Content-Disposition: attachment`; pasta como `.tar.gz`. Toda baixa vai para a auditoria |
| POST | `/api/files/upload?root=&dir=&name=` | Corpo = conteúdo bruto do arquivo (máx. 2 GB por arquivo; checa espaço livre). `409` se o nome já existe. `201 { path }` |

## Tokens de API e MCP (Fase 5)

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| GET | `/api/tokens` | — | `ApiToken[]` (os próprios; Admin vê todos) |
| POST | `/api/tokens` | `CreateTokenInput` `{name, roleCap}` | `CreatedToken`: o valor `cpz_…` aparece **só aqui** |
| DELETE | `/api/tokens/:id` | — | `204` (revoga) |
| GET | `/api/confirmations` | — | pendentes que você pediu ou poderia aprovar (a aprovação reexecuta com o seu papel) |
| GET | `/api/confirmations/:id` | — | `{request, status, requestedBy, channel, createdAt, result, error}` (a tela `/confirmations/:id` usa); 404 para quem não pediu nem poderia aprovar. Também em `/api/hosts/:hostId/confirmations/:id` |

`POST /mcp` com `Authorization: Bearer cpz_…`: servidor MCP (Streamable HTTP, sem estado). Uma ferramenta por operação do catálogo (`container.restart` → `container_restart`), mais `confirmation_status` e o recurso `capataz://guia`. O agente age como o dono do token, limitado ao `roleCap` dele. Toda saída vem dentro de `<untrusted …>`, com segredos mascarados. `.env`, chaves e similares ficam bloqueados para o agente. Limite de 30 escritas e 300 leituras por minuto por token. Confirmações voltam como texto `confirmation_required` com o link; o MCP nunca aprova.

Para usar no Claude Code: `claude mcp add --transport http capataz https://<painel>/mcp --header "Authorization: Bearer cpz_…"`.

## Alertas (Fase 7)

Operações:
- `alerts.list`: alertas, regras, Telegram, backup, imagens e cópia dos stacks.
- `alerts.test`: manda uma mensagem de teste.
- `images.check_updates`: procura versões novas agora e já reavalia os alertas.
- `stacks.remote_key`: gera a deploy key do remoto (Admin).
- `stacks.remote_sync`: envia o repo de stacks agora (Admin).

Regras, avaliadas a cada 30 s:

| Regra | Severidade | Quando |
|---|---|---|
| `container_unhealthy`, `container_restarting`, `container_died` | crítico | container com healthcheck falhando, reiniciando em loop, ou morto sem ser parado |
| `disk_full` | atenção / crítico (≥ 95%) | disco ≥ `CAPATAZ_ALERT_DISK_PERCENT` (90) |
| `memory_high` | atenção | RAM ≥ `CAPATAZ_ALERT_MEMORY_PERCENT` (92) por ~1 min |
| `deploy_failed` | atenção | deploy falhou nas últimas 24 h e não houve um bom depois |
| `host_offline` | crítico | servidor pareado sem responder há mais de 2 min |
| `backup_failed` | crítico (erro) / atenção (avisos) | último backup do Backrest falhou ou terminou com avisos |
| `backup_late` | atenção | nenhum backup bem-sucedido há mais de `CAPATAZ_BACKUP_MAX_AGE_HOURS` (26) |
| `image_update` | info | a tag em uso aponta para outro digest no registry (checado a cada 6 h). Pega `latest` e rebuilds da mesma tag; não sugere versão nova de tag fixa |
| `stacks_push_failed` | atenção | o envio do repo de stacks para o remoto falhou (ex.: remoto mexido por fora; nunca usa `--force`) |

O Telegram só envia (`CAPATAZ_TELEGRAM_BOT_TOKEN_FILE` e `CAPATAZ_TELEGRAM_CHAT_IDS`) e redige segredos. Alertas **info** não vão na hora: entram no relatório semanal (domingo, a partir das 10 h), junto com a situação do backup.

## Vários servidores (Fase 6)

Cada servidor roda o seu Capataz. Qualquer um pode ser o painel dos outros.

**No servidor que vai ser adicionado** (o nó): `docker exec capataz-core-1 capataz pair` imprime um código de uso único que vale 10 min, amarrado à CA raiz deste servidor (o Caddy publica o certificado público em `/.well-known/capataz-ca.pem`). `capataz pair revoke` desconecta todos os painéis.

**No painel:**

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| GET | `/api/hosts` | — | `HostSummary[]` (este servidor + os pareados em que você tem papel) |
| POST | `/api/hosts` | `AddHostInput` `{name, url, code}` | `HostSummary` · `403` com código errado (`users.manage`) |
| DELETE | `/api/hosts/:id` | — | `204` |
| POST | `/api/hosts/:hostId/ops/:name` | entrada da operação | igual a `/api/ops/:name`, executado no nó |
| POST | `/api/hosts/:hostId/confirmations/:id/approve` · `cancel` | igual | igual |
| GET | `/api/hosts/:hostId/metrics?range=` | — | `HostMetrics` do nó |
| GET | `/api/hosts/:hostId/files/raw` · `files/download` | igual às locais (Range incluso) | stream do nó, sem guardar nada no painel |
| POST | `/api/hosts/:hostId/files/upload` · `/api/hosts/:hostId/uploads` | corpo binário | igual às locais |
| GET | `/api/hosts/:hostId/containers/:ref/fs/download?path=` | — | igual à local |
| WS | `/ws/hosts/:hostId/logs/:ref` · `/ws/hosts/:hostId/terminal/:ref` | — | igual a `/ws/logs` e `/ws/terminal` |

Como funciona: no pareamento o painel lê a **CA raiz** publicada pelo nó e manda só uma prova HMAC(código, CA vista), nunca o código; o nó só aceita se a CA for a dele ([ADR-021](../../docs/06-decisoes.md)). Daí em diante o painel só aceita essa cadeia (o token não vaza para outro servidor). O nó guarda só o hash do token `cpn_…`. Cada chamada leva o usuário e o papel dele no painel (`x-capataz-actor`). O painel checa o papel por servidor, e o nó **reaplica a política** (containers protegidos, confirmações, destrutivo só Admin) e audita como `usuario@painel`. Rotas do nó: `/api/node/pair`, `/api/node/info`, `/api/node/ops/:name`, `/api/node/confirmations/:id/*`, `/api/node/metrics`, `/ws/node/*` (token de nó obrigatório).

## Atualizações de apps

**O que é verificado** (a cada 6 h e em `images.check_updates`), por serviço de cada stack:
- **build nova da mesma tag** (`digest`): a tag em uso (`latest`, `stable`…) aponta para outra imagem no registry;
- **versão nova** (`newTag`): para tag fixa, a versão mais nova **do mesmo jeito**. `10.10.7` só sugere `x.y.z`; `-alpine` continua `-alpine`; `-ls290` da linuxserver compara o número de build. Pré-lançamentos (`rc`, `beta`…) ficam de fora. `major` indica que o primeiro número muda.

**De onde vêm as tags:** a lista é consultada sem login. No Docker Hub, usa a API do Hub ordenada pela mais recente (repos como o do Jellyfin têm mais de 10 mil tags). No GHCR, `lscr.io`, Quay e similares, usa a API de distribuição. Registries que não respondem vão para `errors`.

**Como atualizar:**

| Operação | O que faz |
|---|---|
| `stack.set_image {name, service, image}` | Grava as imagens em uso e commita (ponto de volta). Baixa a nova **antes** de mexer: se o pull falhar, nada muda. Troca só o `image` do serviço no compose (o resto do arquivo fica igual), commita e aplica |
| `stack.update_images {name}` | Puxa a mesma tag de todos os serviços do stack e recria |

Nas duas, depois de aplicar, o core espera até 90 s os containers do stack ficarem rodando e saudáveis. `Exited (0)` conta como ok. Se não ficarem, **volta sozinho** para o compose e as imagens exatas de antes e responde 409 explicando. A volta manual continua no histórico do stack (`stack.rollback`).

## Cópia dos dados antes de atualizar

`stack.set_image` e `stack.update_images` copiam os dados do stack **antes** (`snapshot: true`, padrão). Se a versão nova não ficar saudável, voltam as imagens **e os dados**.

**O que entra:** volumes nomeados e pastas do próprio stack (ou da base de caminhos), mais as pastas de `stack.snapshot_include`.

**O que fica de fora:** mídia, downloads e montagens do sistema (`/etc`, `/run`…). `stack.snapshot_plan` mostra o motivo de cada uma, os tamanhos e o espaço livre.

**Como a cópia é feita:**
1. O stack para (o banco sai consistente).
2. Um container auxiliar `busybox:1.37.0`, **sem rede**, lê os dados como root e grava um `.tar.gz` por pasta em `CAPATAZ_SNAPSHOT_DIR/<stack>/<id>/`.
3. O stack sobe de novo, sempre, mesmo se a cópia falhar.

**Regras das cópias:**
- Ficam com dono root e permissão 600: o explorador do painel (uid 1000) não lê o conteúdo.
- Ficam as 3 últimas por stack.
- Cada cópia tem limite de `CAPATAZ_SNAPSHOT_MAX_GB` (20).

**Restaurar** (`stack.snapshot_restore`): destrutivo, só Admin, com confirmação digitada. Para o stack, apaga o conteúdo atual de cada pasta, extrai a cópia (dono e permissões iguais) e sobe. Testado no servidor com `busybox`: `root:600`, uid 911 e 1000 voltaram iguais.

## Atualização automática de madrugada

Configurada por stack em `stack.set_auto_update`, no `capataz.json`:

| Modo | O que atualiza sozinho |
|---|---|
| `off` | nada |
| `build` | build nova da mesma tag (`latest`, `stable`…) |
| `minor` | também versão nova sem mudar o primeiro número (usa `minorTag`: com `11.0` disponível, a `10.11.x` continua sendo a opção segura) |

**Como roda:**
- Uma vez por dia, a partir de `CAPATAZ_AUTO_UPDATE_HOUR`:30 no fuso `CAPATAZ_TIMEZONE` (padrão 04:30 de São Paulo, depois do backup das 03:00).
- Cada atualização passa pelas mesmas operações do painel, com política, auditoria (ator "atualização automática"), cópia dos dados, espera da saúde e volta sozinha.
- Versão maior **nunca** é automática: entra no relatório como "fica para você".
- **Com o backup falho ou atrasado, nada é atualizado** e o Telegram avisa.
- O relatório fica em `updates.auto` e vai para o Telegram. `updates.auto_run` roda na hora (Admin).

## Espaço em disco

**`disk.report`** mostra:
- **imagens**, com quais stacks guardam cada uma como ponto de volta;
- **volumes**, com quem usa e quais são protegidos (os do Capataz e os com `capataz.protected`);
- **cache de build**, com quanto dá para liberar;
- a última medição das pastas.

**`disk.scan`** mede as pastas montadas com `du`, no auxiliar e só leitura. Pode levar minutos em mídia; exige Operador para cima.

**Remoção, sempre de um item por vez**, destrutiva, só Admin e com confirmação digitada: `image.remove {id}`, `volume.remove {name}` e `build_cache.prune`. Uma imagem ou um volume em uso é recusado, e volume protegido nunca sai. Não existe "limpar tudo".

O proxy passou a liberar `GET /system/df` (`SYSTEM=1`); em `/system` não há rota de escrita.

## Endereços HTTPS dos apps

`stack.set_routes {name, routes: [{host, port}]}` dá ao app o endereço `https://<host>.<domínio>`, sem porta. O domínio padrão é `<ip-com-traços>.sslip.io`, um DNS público que responde o IP escrito no nome. Por exemplo, `jellyfin.100-64-0-10.sslip.io` vira `100.64.0.10`, que só funciona dentro da tailnet. `CAPATAZ_APPS_DOMAIN` troca para um domínio seu.

**Como funciona:**
- O Caddy do Capataz atende em 443 no IP do Tailscale, com a CA interna, e encaminha para `IP-do-Tailscale:porta`.
- **Antes de salvar**, o core testa se a porta responde. Porta só em `127.0.0.1` não serve, e a mensagem explica.
- **Ao salvar**, o core grava `capataz-apps.caddy`, valida no Caddy e recarrega. Se o Caddy recusar, voltam o arquivo e o `capataz.json`.
- Os endereços ficam no `capataz.json` de cada stack, versionados, e o arquivo é regerado ao subir o core.

**Para o navegador confiar:** instale `/.well-known/capataz-ca.pem` (a CA raiz). Apps que precisam saber o próprio endereço precisam ser ajustados, como o `DOMAIN` do Vaultwarden e o `HOMEPAGE_ALLOWED_HOSTS` do Homepage.

## Deploy automático a cada push

Para apps de repositório git com `source.autoDeploy: true`, ligável em `app.set_auto_deploy {name, enabled}`:
- A cada 2 min, o core compara o commit da branch no remoto (`git ls-remote`, com a deploy key) com o último deploy.
- Commit novo entra na fila como deploy de motivo `push`.
- Um commit que falhou não é tentado de novo sozinho: o próximo push tenta.
- Nada fica exposto, porque não há webhook.

## Raiz do servidor (/)

Com `CAPATAZ_HOST_ROOT=true` (padrão no compose), o explorador ganha a raiz **"Servidor (/)"** (`root: "servidor"`). Ela usa as mesmas operações `files.*` e as mesmas rotas `/api/files/raw|download|upload`.

**Quem acessa:**
- **Só Admin** (`system.write`).
- **Nunca o agente:** pelo MCP ela não aparece e é recusada.
- **Nunca o core:** quem lê e grava é o container auxiliar (`busybox` fixado por digest, sem rede, só as capacidades de arquivo). O core continua sem root.
  - Para ler, o auxiliar monta `/` só leitura.
  - Para gravar, monta só a pasta que muda, e o dono e as permissões do arquivo são mantidos.

**Regras de escrita:**
- **Nunca se escreve** em `/proc`, `/sys`, `/dev` e `/run`, nem na raiz inteira.
- **Confirmação digitada, só Admin aprova:** salvar, criar, mover ou copiar em `/etc`, `/boot`, `/usr`, `/bin`, `/sbin`, `/lib*`, `/root`, `/var/lib/docker`, `/var/spool/cron` e qualquer `.ssh`.
- **Excluir apaga de vez** (não há lixeira aqui) e sempre pede confirmação.
- **Envio direto para pasta do sistema é recusado:** envie para outra pasta e mova, com confirmação.

**Outras regras:**
- Links simbólicos aparecem, mas não são seguidos.
- Tudo vai para a auditoria (inclusive leitura e download).

## Sistema operacional e serviços

Ligado junto com a raiz do servidor (`CAPATAZ_HOST_ROOT`). Os comandos rodam no host por um auxiliar privilegiado (`nsenter`), sempre com scripts fixos do core (ADR-024).

| Operação | Quem | O que faz |
|---|---|---|
| `os.status {refresh?}` | Viewer | Sistema, kernel, tempo ligado, reinício pedido, pacotes com versão nova (`security` marca os do repositório `-security`), `unattended-upgrades`, apt ocupado e a última atualização (`job`). Cache de 10 min; `refresh: true` relê. |
| `os.check_updates` | Admin | `apt-get update` (só baixa a lista). |
| `os.upgrade` | Admin, confirmação digitando o nome do servidor | Inicia `apt-get --with-new-pkgs upgrade` numa unidade `capataz-upgrade-<epoch>.service` do systemd. Recusa com o apt ocupado ou outra atualização rodando. |
| `os.job_log {lines?}` | Viewer | Situação da última atualização (`running`, `ok`, `failed`, `interrupted`) e a saída dela pelo journal. |
| `os.reboot` | Admin, destrutivo, digitando o nome do servidor | Agenda `systemctl reboot` para daqui a 15 s. Recusa durante uma atualização. |
| `services.list` | Viewer | Serviços do systemd (carregados + instalados), com `critical` e `lifeline`. |
| `service.logs {unit, lines?}` | Admin | `journalctl -u` do serviço. |
| `service.action {unit, action}` | Admin | `start`, `stop`, `restart`, `enable`, `disable`. Serviço do sistema pede confirmação; pelo agente, sempre. Parar/desligar um `lifeline` é recusado. Docker e containerd são reiniciados 3 s depois (`active: "reiniciando"`). |

Alertas: `os_security_updates`, `os_reboot_required`, `os_upgrade_failed`. O status é relido a cada 6 h e, com atualização rodando, a cada minuto.

## Resolver problemas do servidor

Mesma chave do sistema operacional (`CAPATAZ_HOST_ROOT`), mesmos scripts fixos no host (ADR-025).

| Operação | Quem | O que faz |
|---|---|---|
| `diag.run` | Viewer | Checagens com `status` (`ok`, `warn`, `crit`, `unknown`), explicação, `link` e `fix` (uma operação do catálogo, com a política de sempre). Cobre: disco e inodes, RAM e swap, carga, OOM (24 h), erros de disco no kernel (7 dias), SMART, serviços com falha, containers, erros do Docker, DNS, internet, Tailscale, relógio, backup, atualizações, reinício e tamanho dos logs. |
| `procs.list` | Viewer | Processos com CPU do último segundo (lida duas vezes do `/proc`), RAM, usuário, dono (container pelo cgroup ou unidade do systemd) e `protected`. A linha de comando (`args`) só vai para quem tem `system.write`. |
| `proc.kill {pid, start, signal}` | Admin, destrutivo, digitando o nome | `TERM` ou `KILL`. `start` (marca de início do kernel) garante que o pid ainda é o mesmo processo. Kernel, init, Docker, SSH, Tailscale, rede e o próprio Capataz são recusados. |
| `net.status` | Viewer | Portas abertas (`ss`) com processo, container (pela porta publicada), exposição (`local`, `tailscale`, `lan`, `all`) e aviso; firewall (UFW ou nftables); Tailscale (aparelhos e quem está online); interfaces e rota padrão. |
| `net.test {kind, target, port?}` | Admin | `ping`, `dns`, `http` ou `tcp` a partir do servidor. O alvo é validado (sem espaço, sem `-` no início) e vai como argumento. |
| `os.cleanup {kind}` | Admin, confirmação | `journal`: mantém os 500 MB mais recentes; `apt`: `apt-get clean`. Devolve quanto liberou. |
| `timeline.list {hours}` | Viewer | Eventos de 1 h a 30 dias: ligou/desligou (com "parou de repente" quando o log não tem desligamento normal), OOM e erros de hardware do kernel, serviços que falharam, apt, eventos do Docker (morreu com erro, OOM, unhealthy, reiniciou), alertas, backup e, para quem lê a auditoria toda, as ações feitas no painel. Cada fonte é independente (`sources`). |

## Dentro dos containers

- `container.fs_list {ref, path='/'}`: lista uma pasta com o `sh`/`stat` do próprio container. O caminho vai como argumento, sem montar comando. Pastas vêm primeiro; o limite é 5.000 itens.
- `container.fs_read {ref, path}`: lê até 1 MB de texto pela API `archive`. Binário volta como `binary: true`.
- `GET /api/containers/:ref/fs/download?path=`: um arquivo sai inteiro; uma pasta sai como `.tar`. Funciona com o container parado e vai para a auditoria (`container.fs_download`).

Regras:
- Exigem `terminal.open` (Operador e Admin): ler os arquivos de um app é o mesmo poder que abrir o terminal dele. Containers protegidos ficam de fora.
- O agente (MCP) não lê `.env` nem chaves de dentro dos containers.
- Imagem sem shell: a listagem explica o motivo; o download pelo caminho continua funcionando.

## Modelos de apps

`apps.templates` devolve modelos prontos para o assistente de novo app: Uptime Kuma, Vaultwarden, FreshRSS, Gitea, Syncthing, Homepage, changedetection.io e Stirling PDF.
- Versões fixas, conferidas no registry em 2026-11-07.
- Portas presas ao Tailscale, nunca 3000/8080.
- Segredos gerados no servidor.
- `{{host}}` é trocado pelo IP do Tailscale.

Um teste garante que todos passam no schema, sem `latest` e sem conflito de porta entre eles.

## CLI administrativa

Dentro do container (`docker exec -it capataz-core-1 capataz help`): as mesmas operações, com a mesma política e auditoria, como o ator `cli` (canal `system`). Confirmações pedem `--yes` e mostram o resumo antes.

Esqueceu a senha: `docker exec -it capataz-core-1 capataz usuario senha <nome>` pede a senha nova no terminal, sem mostrar, duas vezes. Encerra as sessões e os tokens de API do usuário e vai para a auditoria (`user.password_reset`). `capataz usuarios` lista os nomes.

## Métricas

| Método | Rota | Resposta |
|---|---|---|
| GET | `/api/metrics/host?range=1h\|24h\|7d\|30d` | `HostMetrics`. `1h` (padrão): amostras de 10 s, em memória. `24h`/`7d`/`30d`: histórico em disco, guardado por 30 dias como médias de 5 min, com pontos de 5 min / 30 min / 2 h; `intervalMs` diz o passo |

## Usuários (permissão `users.manage`)

| Método | Rota | Corpo | Resposta |
|---|---|---|---|
| GET | `/api/users` | — | `User[]` |
| POST | `/api/users` | `CreateUserInput` | `User` · `409` se o nome já existe |
| PATCH | `/api/users/:id` | `UpdateUserInput` | `User` · `409` ao rebaixar o último Admin |
| DELETE | `/api/users/:id` | — | `204` · `409` ao remover o último Admin ou a si mesmo |

## Auditoria

`GET /api/audit?limit=100&before=<id>` → `AuditEvent[]`, mais recentes primeiro. Admin vê tudo; Operador vê só os próprios eventos.

## WebSockets

O navegador manda o cookie e o `Origin`, e o servidor recusa `Origin` de outro host.

| Rota | Permissão | Protocolo |
|---|---|---|
| `/ws/logs/:ref?tail=200` | `logs.read` | Servidor envia texto (pedaços do log, com timestamps). Fecha com `1011` se o container não existir |
| `/ws/terminal/:ref?cols=80&rows=24` | `terminal.open` | Servidor envia texto (saída do TTY). Cliente envia JSON `{"type":"input","data":"..."}` ou `{"type":"resize","cols":N,"rows":N}`. Fecha com `1008` se negado (a mensagem do motivo vem antes, como texto) |
| `/ws/host-terminal/servidor?cols=80&rows=24` | `system.write` (Admin), nunca o agente | Shell **root no próprio servidor**: um auxiliar `busybox` privilegiado, com `pid: host`, entra nos namespaces do PID 1 (`nsenter`) e abre `bash -l`. Mesmo protocolo do terminal de container; gravado (`terminal_sessions.container = '(servidor)'`), auditado (`host.terminal`), fecha após 15 min sem digitar e é reconferido a cada minuto. Ao fechar, o auxiliar é removido; os que sobrarem de uma queda do core saem na próxima subida (pelo rótulo `capataz.task`). Em outro servidor: `/ws/hosts/:hostId/host-terminal/servidor`. Desligado com `CAPATAZ_HOST_ROOT=false` |
