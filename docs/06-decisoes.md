# 06 — Registro de decisões (ADRs)

Formato curto: contexto → decisão → consequências.
**Aceita** = confirmada por você na rodada 2. **Proposta** = ainda depende da sua confirmação.

---

### ADR-001 — TypeScript no back e no front
- **Status:** Aceita
- **Contexto:** Projeto pessoal, com aprendizado como parte da motivação; você já trabalha com React/TS. Alternativa: Go (binário único, menos RAM).
- **Decisão:** TypeScript (Node 22+/Bun), Hono, dockerode, Zod, Drizzle.
- **Consequências:** + tipos compartilhados; + Zod gera os schemas das ferramentas MCP. − ~100–200 MB de RAM por nó.

### ADR-002 — Um núcleo de operações, várias bocas
- **Status:** Aceita
- **Decisão:** catálogo único de operações tipadas; REST e MCP são adaptadores finos; política obrigatória.
- **Consequências:** + nenhuma porta dos fundos; + cada nova ferramenta exige uma única definição.

### ADR-003 — Compose em git como fonte da verdade
- **Status:** Aceita
- **Decisão:** stacks em `/opt/stacks/<nome>`, versionados em git; mudança estrutural = diff → commit → `up -d`; `.env` fora do git.
- **Consequências:** + rollback e histórico com autor. − exige adotar os 12 containers soltos (Fase 2).

### ADR-004 — Um nó por servidor, painel agregador
- **Status:** Aceita *(substitui a ADR "single-host" da rodada 1)*
- **Contexto:** Um gerenciador por servidor, mas uma página para todos.
- **Decisão:** mesma imagem em todos os servidores; um deles roda com `CAPATAZ_HUB=true` e agrega os demais por pareamento. Navegador e MCP falam só com o painel.
- **Consequências:** + uma única tela, um login e um endpoint MCP. − o painel vira ponto único de falha da UI (os nós continuam funcionando e podem ser acessados diretamente se necessário).

### ADR-005 — O agente é um cliente MCP externo
- **Status:** Aceita *(substitui "MCP antes do chat" e "Claude via API")*
- **Contexto:** Você já paga Claude Code e Codex; um chat embutido seria caro de construir.
- **Decisão:** o Capataz expõe um servidor MCP; não há chat embutido nem chamadas a APIs de LLM.
- **Consequências:** + zero custo extra; + o agente enxerga o seu computador e o servidor. − não há agente em segundo plano (alertas sem diagnóstico automático).

### ADR-006 — Confirmação por risco, não por nível de autonomia
- **Status:** Aceita *(substitui "níveis L0–L3")*
- **Contexto:** "O agente faz o que eu mandar."
- **Decisão:** `read` livre; `change` confirmada pelo prompt de permissão do cliente MCP; `destructive` sempre confirmada no painel; `forbidden` negada.
- **Consequências:** + fluxo natural ("instala X" simplesmente funciona). − depende de você não colocar ferramentas de escrita em "sempre permitir".

### ADR-007 — Acesso somente pela LAN, com HTTPS e login
- **Status:** Aceita *(substitui "somente VPN")*
- **Decisão:** Caddy com `tls internal`; nenhum port forward; login obrigatório; acesso remoto futuro só por Tailscale.
- **Consequências:** + simples. − a LAN não é confiável por si só; recomendável VLAN/firewall.

### ADR-008 — RBAC com três papéis fixos, por servidor
- **Status:** Aceita
- **Decisão:** Admin, Operador e Leitor, com binding por servidor; token MCP com `role_cap`; sem editor de papéis.
- **Consequências:** + perfis prontos para quando houver outra pessoa; + agente limitado a Operador. − papéis customizados exigiriam outra ADR.

### ADR-009 — Terminal web para humanos; `exec` do agente comando a comando
- **Status:** Aceita
- **Decisão:** terminal interativo (xterm.js) só na UI, gravado; agente usa `container.exec` não interativo; nada de terminal em `protected`; sem shell no host na v1.
- **Consequências:** + centralização real. − socket-proxy com `EXEC=1` (superfície maior, mitigada por RBAC e gravação).

### ADR-010 — Deploy de pasta: upload do contexto + build no servidor
- **Status:** Aceita
- **Contexto:** As pastas ficam no Mac (arm64) ou no servidor, dependendo do projeto; os servidores são amd64.
- **Decisão:** o agente envia um tar.gz por upload de uso único; o servidor faz build, tagueia pelo commit e sobe. Pastas do servidor são aceitas em raízes permitidas.
- **Consequências:** + sem registry e sem cross-build. − builds consomem CPU do servidor; o código do projeto roda no servidor durante o build.
- **Confirmado:** os dois caminhos (upload do Mac e `server_path`) entram na Fase 3 (deploy pelo painel) e são usados pelo agente na Fase 5.

### ADR-011 — Segredos gerados pelo servidor
- **Status:** Proposta
- **Decisão:** o agente escreve `__generate__`; o Capataz gera, grava no `.env` (modo 600, fora do git) e nunca devolve o valor pelo MCP.
- **Consequências:** + nenhuma senha passa pelo LLM. − recuperar uma senha exige o painel (revelar, como Admin).

### ADR-012 — SQLite como banco
- **Status:** Proposta
- **Decisão:** SQLite (WAL) via Drizzle no painel e em cada nó.
- **Consequências:** + zero infra. − sem escrita concorrente entre processos (não é necessária).

### ADR-013 — Sem histórico longo de métricas
- **Status:** Proposta
- **Decisão:** buffer de 1h em memória; histórico longo via Beszel/Prometheus no futuro.
- **Consequências:** + escopo menor. − sem gráficos de tendência de semanas na v1.

### ADR-014 — Notificações pelo Telegram
- **Status:** Aceita
- **Decisão:** bot do Telegram, só de saída na v1, enviando para `chat_id`s autorizados; mensagens redigidas.
- **Consequências:** + chega no celular sem app extra. − conteúdo visível ao Telegram (sem E2E); comandos pelo bot ficam para depois.

### ADR-015 — Backup com Backrest (restic), fora do Capataz, antes da Fase 2
- **Status:** Aceita
- **Contexto:** Hoje não existe backup, e a Fase 2 recria os 12 containers.
- **Decisão:** Backrest como container separado (protegido), regra 3-2-1, dumps de banco agendados; o Capataz só lê o status. A Fase 2 depende de um restore testado.
- **Consequências:** + proteção imediata, mesmo que o Capataz nunca fique pronto. − mais um serviço para manter e um destino externo (custo baixo, se for nuvem).

### ADR-016 — Imagem do Capataz para `linux/amd64`
- **Status:** Aceita
- **Decisão:** desenvolvimento no Mac sem container; imagem publicada com `buildx --platform linux/amd64` (ou buildada no servidor); teste no servidor real ao fim de cada fase.
- **Consequências:** + sem surpresa de arquitetura. − métricas do host só são confiáveis no servidor.

### ADR-018 — Ajustes de implementação da Fase 1
- **Status:** Aceita (2026-11-06)
- **Contexto:** Ao implementar a Fase 1, três escolhas do plano custavam mais do que entregavam.
- **Decisões:**
  - **`node:sqlite` em vez de Drizzle:** o SQLite nativo do Node 22 dispensa dependência nativa na imagem Alpine. As migrações são SQL puro, versionadas em `apps/core/src/db.ts`. Revisitar se as consultas crescerem.
  - **`scrypt` em vez de argon2id:** o Node 22 não tem argon2 nativo, e a biblioteca exigiria compilação. `scrypt` (N=2¹⁵, r=8) é recomendado pela OWASP, e os parâmetros vão dentro do hash para permitir subir depois.
  - **npm workspaces em vez de pnpm:** é o que existe no Mac.
  - **Auditoria de leituras:** leituras bem-sucedidas pela **UI** não são gravadas, porque o painel faz poll a cada 5 s e isso enterraria os eventos importantes. Mudanças, negações, erros, logins, terminal e **tudo que vier pelo MCP** são gravados.
- **Consequências:** + imagem menor e build sem toolchain nativo. − sem ORM tipado (as consultas são poucas e testadas).

### ADR-017 — Explorador de arquivos nativo, com raízes limitadas
- **Status:** Aceita *(substitui o não-objetivo "gerenciador de arquivos")*
- **Contexto:** Você pediu um explorador "como no Windows". Existe o File Browser pronto, mas ele não conversa com perfis, auditoria, git dos stacks nem com o "usado por".
- **Decisão:** explorador próprio (Fase 4) restrito a raízes declaradas, com excluir = lixeira, escrita na raiz Stacks como commit, dono herdado, HTML/SVG nunca renderizados e downloads auditados. Disco inteiro (`/`) fora da v1.
- **Consequências:** + experiência integrada e segura. − ~3 semanas a mais antes do MCP; o Capataz precisa de montagens `rw` nas raízes com escrita. Plano B: File Browser como app comum, se a fase atrasar.

### ADR-019 — Deploy pelo painel antes do MCP
- **Status:** Aceita (2026-11-06)
- **Contexto:** Você quer fazer pelo painel tudo que um deploy comum precisa. O plano anterior punha "instalar app e deploy" depois do MCP, como coisa do agente.
- **Decisão:** nova **Fase 3 — Deploy pelo painel**, logo depois da Fase 2 (stacks em git). Origens: imagem, modelo, repositório git (deploy key só leitura) e pasta. Build num builder explícito. Configuração com segredos gerados no servidor. Redeploy, update, rollback e saúde. Todo deploy é um stack versionado. O explorador vira a Fase 4, o MCP a Fase 5 (o agente reaproveita as operações de deploy), multi-servidor a 6 e alertas a 7. Ficam no backlog: auto-deploy a cada push, publicar na internet, detectar linguagem e gerar Dockerfile.
- **Consequências:** + o valor principal chega antes e sem depender de LLM; + o MCP fica fino. − o agente chega umas 6 semanas mais tarde.

### ADR-020 — Stacks no lugar, com o compose da mesma versão do servidor
- **Status:** Aceita (2026-11-06)
- **Contexto:** O plano era juntar tudo em `/opt/stacks`. No `meu-homelab`, `/opt` e `/srv` são do root, 8 dos 10 projetos já moram em `/srv/docker/<nome>` (pasta do `lucca`) e só `byparr` e `homeassistant-stack` usam caminhos relativos.
- **Decisão:**
  - A **raiz de stacks é `/srv/docker`** (configurável em `CAPATAZ_STACKS_DIR`), montada no mesmo caminho no core. Ela vira um repo git que versiona **só** `compose*.y*ml`, `capataz.json` e `capataz.lock.json` (o `.gitignore` deixa dados e `.env` de fora).
  - **Importar não move dados nem recria container:** projetos na raiz são versionados no lugar; os de fora (Home Assistant, Jellyseerr) têm o compose copiado e o `capataz.json` guarda a pasta-base original (`projectDirectory`).
  - O core roda `docker compose` **5.1.3, a mesma versão do servidor**, com `-p`, `-f` e `--project-directory` explícitos. Validado no servidor com `--dry-run`: os 9 projetos ficaram "Running", sem recriação.
  - **Confirmações** no core: expiram em 15 min, valem uma vez, são amarradas por hash à entrada e o MCP nunca aprova. Destrutivo exige Admin.
  - **CLI administrativa** (`docker exec … capataz`) com as mesmas operações, política e auditoria (ator `cli`), para automação e para operar sem a senha de ninguém.
  - Rollback de imagem: o `capataz.lock.json` guarda o id exato de cada imagem; o rollback devolve a tag para ela. Um `images.prune` remove essas imagens antigas, e a tela de confirmação avisa disso.
- **Consequências:** + zero migração de dados, zero downtime no import. − o compose do Home Assistant continua existindo em `/opt` (do root): rode uma vez `sudo mv /opt/homeassistant-stack/compose.yaml /opt/homeassistant-stack/compose.yaml.capataz-movido` para ninguém editar o arquivo errado.

### ADR-021 — Pareamento entre servidores: CA fixada, código amarrado a ela
- **Status:** Aceita (2026-11-06; revisada no mesmo dia após revisão de segurança)
- **Contexto:** Cada Capataz usa o certificado `tls internal` do próprio Caddy, que nenhum outro servidor conhece. O plano original falava em mTLS. Manter uma CA própria para emitir certificados de cliente seria mais uma peça para girar e perder. Dois cuidados:
  - O Caddy **não envia a raiz** no TLS, só a intermediária, que ele troca a cada ~7 dias. Fixar o que aparece na conexão quebraria o pareamento em uma semana.
  - Mandar o código "em claro" no primeiro contato (aceitando qualquer certificado) deixaria um intermediário na rede pegar o código e se parear no lugar do painel.
- **Decisão:**
  - **CA publicada:** o Caddy publica só o certificado público da raiz em `/.well-known/capataz-ca.pem`. O core lê a mesma raiz pela rede interna (`http://caddy:8081`, porta não publicada).
  - **Código amarrado à CA:** `capataz pair` gera um código de 80 bits que vale 10 min e uma vez. O nó guarda só o hash de `HMAC(código, impressão SHA-256 da raiz dele)`.
  - **Pareamento:** o painel lê a CA publicada sem verificar (primeiro uso). Calcula a mesma prova sobre a CA **que ele viu** e manda só a prova, nunca o código. Essa chamada já exige que a cadeia apresentada termine naquela CA. O nó aceita a prova e devolve um token `cpn_…`, guardado por ele como hash.
  - **Intermediário:** quem trocasse a CA veria uma prova calculada sobre a CA dele, que o nó recusa. Descobrir o código por força bruta a partir da prova (2⁸⁰) não cabe nos 10 minutos. Há teste automatizado com uma cadeia igual à do Caddy e com um intermediário.
  - **Depois do pareamento:** toda conexão exige a raiz fixada (`rejectUnauthorized`). A intermediária pode girar à vontade.
  - **Quem age:** vai no cabeçalho `x-capataz-actor`. O painel decide o papel por servidor, e o nó reaplica a política e audita como `usuario@painel`.
  - **MCP:** fala com o servidor em que está ligado. Para o agente agir em outro servidor, ele se conecta ao MCP daquele servidor.
- **Consequências:**
  - \+ Nada novo para administrar e nenhum segredo trafega.
  - \− Se a CA raiz do Caddy for recriada (volume `caddy-data` apagado), é preciso parear de novo.
  - \− O token do nó vale "admin do nó" quando o painel diz que o usuário é admin: quem controla o painel controla os nós.

### ADR-022 — Raiz do servidor (/) no explorador, só para Admin, pelo auxiliar
- **Status:** Aceita (2026-11-25; substitui o "disco inteiro fora da v1" do ADR-017)
- **Contexto:** Você quis mexer em qualquer arquivo do servidor pelo painel, como Admin, para leitura e escrita. O core roda sem root de propósito, e a revisão de segurança separou "Admin = poder de root" de "Operador ≠ root".
- **Decisão:**
  - A raiz "Servidor (/)" aparece só para Admin, nunca para Operador nem para o agente (MCP).
  - Leitura e escrita passam pelo container auxiliar, com montagens mínimas: `/` só leitura para ler, e só a pasta que muda para gravar.
  - Kernel e runtime (`/proc`, `/sys`, `/dev`, `/run`) nunca são escritos.
  - Pastas do sistema e acessos (`/etc`, `.ssh`, `/var/lib/docker`…) pedem confirmação digitada de Admin.
  - Excluir é definitivo e sempre confirmado.
  - Tudo é auditado.
- **Consequências:**
  - \+ Dá para resolver pelo navegador o que hoje exige SSH, e o core continua sem root.
  - \− Cada ação cria um container auxiliar (~0,5 s).
  - \− Uma conta Admin roubada passa a dar root também pelo painel. Proteja a senha do Admin como a senha do root.

### ADR-023 — Terminal root do servidor no painel
- **Status:** Aceita (2026-11-25)
- **Contexto:** Para administrar o servidor 100% pelo painel faltava o que hoje exige SSH: `apt`, `systemctl`, `journalctl`, rede, firewall. Já decidimos que Admin equivale a root (ADR-022).
- **Decisão:**
  - **Como funciona:** um auxiliar `busybox` (fixado por digest) roda privilegiado com `pid: host` e usa `nsenter -t 1 -m -u -i -n -p` para abrir `bash -l` como root no próprio servidor.
  - **Quem abre:** só Admin, nunca o agente, e o recurso pode ser desligado junto com a raiz de arquivos (`CAPATAZ_HOST_ROOT`).
  - **Controles:**
    - a sessão é gravada e auditada;
    - fecha após 15 min sem digitar;
    - o acesso é reconferido a cada minuto;
    - o auxiliar é removido ao fechar, e os que sobrarem de uma queda do core saem na subida seguinte.
  - **A tela avisa** que ali não há confirmações.
- **Consequências:**
  - \+ O SSH vira porta de emergência (quando o Docker ou o próprio painel caem), não rotina.
  - \− Uma conta Admin roubada é um shell root pelo navegador, então a senha do Admin vale tanto quanto a do root.

### ADR-024 — Sistema operacional e serviços pelo painel
- **Status:** Aceita (2026-11-25)
- **Contexto:** Com o terminal root (ADR-023) já dá para fazer tudo, mas sem nenhuma rede de proteção. Atualizar o sistema e mexer em serviços são as tarefas de rotina mais comuns, e as que mais podem derrubar o acesso (Docker, SSH, Tailscale).
- **Decisão:**
  - **Como roda:** o mesmo auxiliar privilegiado com `nsenter` no host, mas só com **scripts fixos do core**; nome do serviço, ação e número de linhas vão como argumentos (`$1`, `$2`), validados pelo schema, nunca colados no texto.
  - **Atualização do sistema** (`apt-get --with-new-pkgs upgrade`): nunca remove pacotes, mantém configs locais, espera a trava do apt. Roda numa **unidade transitória do systemd** (`systemd-run`), fora do Docker: se o pacote do Docker for atualizado, os containers caem, mas a instalação continua. O fim fica marcado no journal (`CAPATAZ-FIM <código>`); sem a marca, a atualização conta como interrompida.
  - **Confirmações:** instalar e reiniciar o servidor pedem o nome do servidor digitado, só Admin aprova; a confirmação avisa quando o Docker está na lista. Reiniciar é agendado para 15 s depois, para a resposta voltar.
  - **Serviços:** serviço comum, Admin age direto pela tela. Serviços do sistema (rede, Docker, SSH, `systemd-*`, cron, firewall) pedem confirmação. **Parar ou desligar do boot** o que mantém o acesso (Docker, containerd, Tailscale, SSH, rede, DNS, dbus, journald) é **recusado**: para isso, só o SSH. Reiniciar o Docker é adiado 3 s, numa unidade própria, porque mataria o auxiliar no meio.
  - **Quem:** ler o status, Viewer; o journal e qualquer mudança, só Admin. O agente (MCP) lê o status e a lista e pode pedir ações, mas toda ação dele vira confirmação para um Admin.
  - **Alertas:** atualização de segurança pendente (aviso, ou só relatório se o `unattended-upgrades` estiver ligado), reinício pedido (relatório) e atualização que falhou ou foi interrompida (aviso).
- **Consequências:**
  - \+ Atualizar o servidor e cuidar de serviços sem SSH, com proteção contra se trancar fora.
  - \− Cada leitura cria um auxiliar privilegiado (~1 s); o status fica em cache por 10 min.
  - \− Pacotes que perguntam algo na instalação seguem a resposta padrão (`--force-confdef`/`--force-confold`); o `needrestart` só lista, não reinicia serviços sozinho.

### ADR-025 — Ferramentas para resolver problemas do servidor
- **Status:** Aceita (2026-11-25)
- **Contexto:** Quando algo dá errado, a primeira pergunta é "o que está errado e por quê", e responder exigia SSH e vários comandos (`df`, `top`, `ss`, `journalctl`, `docker events`).
- **Decisão:**
  - **Diagnóstico, processos, rede e linha do tempo** usam o mesmo auxiliar no host do ADR-024, com scripts fixos e argumentos validados.
  - **Ler é para todos com `system.read`.** Mudar alguma coisa (encerrar processo, limpar logs, testar conexão a partir do servidor) é só Admin.
  - **As correções do diagnóstico são operações comuns do catálogo:** um botão "Reiniciar smbd.service" passa pela mesma política e confirmação que o botão da tela de serviços. O diagnóstico só sugere; não muda nada sozinho.
  - **Processos:** a CPU é medida lendo o `/proc` duas vezes com 1 s de intervalo, e o dono vem do cgroup, sem `ps` nem colunas frágeis. Para encerrar, o pid precisa ter a mesma marca de início, pois pode ter sido reaproveitado. Processos que mantêm o acesso ou o painel no ar são recusados. A linha de comando, que pode ter senha, só aparece para Admin.
  - **Rede:** a exposição vem do endereço em que o processo escuta. "Todas as interfaces" gera aviso, exceto os esperados (Tailscale, DNS local, DHCP, hora); as portas 3000 e 8080 lembram da rota antiga do Cloudflare. A tela lembra que portas do Docker passam por fora do UFW.
  - **Linha do tempo:** junta o journal (boots, kernel, systemd), o histórico do apt, os eventos do Docker, os alertas, o backup e a auditoria. Uma fonte que falha não derruba as outras.
- **Consequências:**
  - \+ "Por que caiu?" e "quem está comendo a RAM?" se respondem pelo painel, e o agente (MCP) também consegue responder.
  - \− Os eventos do Docker só existem desde que o Docker subiu; antes disso, a linha do tempo depende do journal.
  - \− A lista de processos leva ~1 s (é o tempo da medida da CPU).

