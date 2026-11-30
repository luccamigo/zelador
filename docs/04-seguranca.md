# 04 — Segurança e modelo de ameaças

> O Capataz controla o Docker e abre terminais em containers, o que equivale a **root nos servidores**. Trate cada decisão como se fosse do SSH.

## Ativos

| Ativo | Por que importa |
|---|---|
| Acesso ao Docker (via nós) | Equivale a root em cada servidor |
| Terminal web | Shell interativo dentro dos containers |
| Tokens MCP e de nó | Quem tem um token opera os servidores |
| Dados dos serviços (volumes) | Fotos, documentos, bancos |
| Segredos (`.env`, variáveis) | Acesso a outros sistemas |
| Repo de stacks | Define o que roda; alterar = backdoor persistente |
| Auditoria + transcripts | Única forma de saber o que aconteceu |

## Atores de ameaça

1. **Dispositivo comprometido na LAN** (IoT, TV, celular de visita) tentando chegar ao painel.
2. **Conteúdo malicioso lido pelo agente** (README da internet, arquivo do projeto, log) → *prompt injection*.
3. **O agente errando** (compose ruim, comando errado no `exec`).
4. **Imagem ou projeto comprometido** que você instala ou faz deploy.
5. **Token vazado** (ex.: token MCP commitado num dotfile público).
6. **Você mesmo**, com pressa, confirmando sem ler.

## Ameaças e mitigações

| Ameaça | Exemplo | Mitigação |
|---|---|---|
| **Spoofing** | Alguém na LAN tenta logar | Login obrigatório; argon2id; TOTP opcional; rate limit; sessão de 12h |
| **Tampering** | Alterar compose para injetar container | Mudanças só via operação; commit com autor; diff; compose perigoso ⇒ confirmação |
| **Repudiation** | "Não fui eu" | Auditoria append-only com canal e token; transcripts de terminal |
| **Info disclosure** | Segredo vazando para o LLM ou na tela | Redator; `.env` nunca exibido em claro; variáveis mascaradas por padrão |
| **DoS** | Agente em loop reiniciando container | Rate limit de operações `change` por token (ex.: 30/min) |
| **Elevation** | Token Leitor tentando terminal; container `privileged` via compose | RBAC no painel **e** política no nó; validação de compose; `protected` |

## Perfis de acesso (RBAC)

Três papéis fixos, atribuídos **por servidor** (ou `*` para todos).

| Permissão | Admin | Operador | Leitor |
|---|:-:|:-:|:-:|
| Ver containers, stacks, métricas | ✅ | ✅ | ✅ |
| Ver logs | ✅ | ✅ | ✅ |
| Start / stop / restart | ✅ | ✅ | ❌ |
| Terminal web e `container.exec` | ✅ | ✅ | ❌ |
| Explorador: ver e baixar arquivos (raízes permitidas) | ✅ | ✅ | ❌ |
| Explorador: enviar, editar, renomear, mover, mandar para a lixeira | ✅ | ✅ (exceto raiz Volumes) | ❌ |
| Explorador: esvaziar lixeira, escrever na raiz Volumes | ✅ (com confirmação) | ❌ | ❌ |
| Instalar app, deploy, editar stack, update, rollback | ✅ | ✅ | ❌ |
| Ações destrutivas (com confirmação) | ✅ | ❌ | ❌ |
| Confirmar solicitações pendentes | ✅ | ❌ | ❌ |
| Usuários, papéis, servidores, tokens de outros | ✅ | ❌ | ❌ |
| Criar os próprios tokens MCP | ✅ | ✅ | ✅ |
| Ver auditoria | Toda | A própria | ❌ |

Regras:
- **Token MCP** tem `role_cap`: o papel efetivo é o **menor** entre o do usuário e o do token. Recomendado: agente = **Operador**.
- Como Operador não executa ação destrutiva, um agente com token Operador **nem consegue gerar** uma confirmação de remoção: precisa ser você, como Admin, no painel.
- O último Admin não pode ser removido nem rebaixado.

## Rede: somente LAN

- Caddy com `tls internal` (ou mkcert): **HTTPS mesmo na LAN**. Instale a CA raiz no Mac e no celular.
- **Nenhum port forward** no roteador. Se um dia precisar de acesso remoto: Tailscale.
- Se o roteador permitir: **VLAN/firewall** liberando a porta 443 dos servidores só para os seus dispositivos.
- Comunicação painel ↔ nós: HTTPS + token de nó (pareamento por código de uso único).
- Cookies `HttpOnly`/`Secure`/`SameSite=Strict`, CSRF em mutações, CSP estrita, `frame-ancestors 'none'`.

## Terminal web

| Medida | Detalhe |
|---|---|
| Permissão | `terminal.open` (Admin/Operador) no servidor específico |
| Proibido em | Containers `protected` (Capataz, socket-proxy, Caddy) |
| Gravação | **Só a saída** por padrão (`.cast` ligado ao evento de auditoria), porque gravar a entrada captura senhas digitadas em prompts sem eco. Entrada só se ativada. Arquivos tratados como segredo (600), retenção de 30 dias |
| Sessão | Timeout de 15 min por inatividade; máx. 4h |
| Shell | Usa o `sh`/`bash` do container; nunca shell no host na v1 |
| Aviso | Banner: "sessão gravada; você está em `<container>` no `<servidor>`" |

`container.exec` (agente): um comando por chamada, não interativo, timeout de 60s, saída truncada e redigida, registrado na auditoria com o comando completo.

## Explorador de arquivos

O Capataz lê volumes de outros apps, então roda como root. O explorador é a feature com **maior superfície de ataque** depois do terminal.

| Ameaça | Mitigação |
|---|---|
| Sair da raiz (`../`, symlink para `/etc`) | `realpath` em todo caminho; precisa continuar dentro da raiz; symlinks para fora não são seguidos |
| Ler `/etc/shadow`, chaves SSH | Só raízes declaradas; `/` não existe como raiz na v1 |
| Apagar dados sem volta | Excluir = lixeira (7 dias); esvaziar = destrutivo, só Admin, com confirmação |
| XSS por `.html`/`.svg` pré-visualizado | Nunca renderizados (texto puro); `nosniff`, `Content-Disposition: attachment`, CSP `sandbox` |
| Zip slip / nomes maliciosos no upload | Nome validado (sem `/`, `\0`, `..`); extração de zip fora do MVP |
| Encher o disco com upload | Limite por arquivo + checagem de espaço livre antes de aceitar |
| Arquivo como root quebrando app | Dono/grupo herdados da pasta-mãe |
| Corromper banco rodando | Escrita bloqueada em pasta de dados de banco e `.db/.sqlite` montados por container ativo |
| Exfiltração silenciosa | **Downloads também vão para a auditoria** |
| Agente lendo segredos | Lista de bloqueio (`.env*`, `*.pem`, `*.key`, `id_*`, `*.kdbx`), redator, `<untrusted>`, só texto até 256 KB |

## Validação de compose

Mudanças (via `app.install`, `stack.edit` ou adoção) que introduzam qualquer item abaixo exigem **confirmação no painel por Admin**:

- `privileged: true`
- `network_mode: host`, `pid: host`, `ipc: host`
- `cap_add` (qualquer)
- `devices` (ex.: `/dev/dri`)
- bind mount de `/`, `/etc`, `/root`, `/home`, `/var/run/docker.sock`, `/opt/stacks` (fora do próprio stack)
- remoção de volumes ou de limites de recurso existentes
- imagem com tag `latest` ou sem tag (aviso; bloqueio configurável)

Bloqueado sempre: compose que monte o socket do Docker **e** venha do canal MCP.

## Deploy de pastas e builds

- Upload: token de uso único, 10 min, limite de tamanho (ex.: 500 MB), só tar.gz, extração sem path traversal (`../`) e sem symlinks para fora.
- `server_path`: só dentro das raízes configuradas (ex.: `/srv/projetos`).
- **Build roda código do projeto** (`RUN` do Dockerfile) no servidor. Faça deploy só de projetos em que você confia.
- `.env` do projeto local **não** é enviado (excluído do tar); segredos vão por `__generate__` ou pelo painel.

## Notificações no Telegram

- Token do bot guardado como segredo (arquivo, modo 600), **nunca** no compose versionado.
- Envio só para `chat_id`s cadastrados no painel; o bot **não aceita comandos** na v1.
- Mensagens passam pelo redator: nada de variável, trecho de log com segredo ou IP público.
- Lembre-se de que o Telegram não tem criptografia de ponta a ponta em chats de bot, então trate o conteúdo como "visível ao Telegram".

## Redação de segredos

Aplicada a tudo que sai pelo MCP (e pela UI quando a variável não foi revelada explicitamente):

1. **Variáveis:** valor vira `«redacted:KEY»` quando a chave casa com `/(PASS|SECRET|TOKEN|KEY|PRIVATE|CREDENTIAL|DSN|DATABASE_URL)/i`. Pelo MCP, **todas** as variáveis vêm mascaradas por padrão.
2. **Texto:** JWT, chaves AWS, chaves de API (Anthropic/OpenAI/GitHub), URLs `user:pass@`, blocos `PRIVATE KEY`.
3. **Valores conhecidos:** todo valor presente em `.env` de stacks é procurado literalmente nos logs.
4. **Teste automatizado** com segredos falsos: nenhum pode aparecer na saída MCP.

## Recursos protegidos

Label `capataz.protected=true` no Capataz, no socket-proxy e no Caddy (e no que você quiser, como o banco do Home Assistant). Sobre eles: nada de ação destrutiva, terminal ou `exec`; stop/restart só pela UI, por Admin.

## Backups e recuperação

- **Painel:** backup diário do SQLite (`.backup`), retenção de 14 dias.
- **Stacks:** repo git com push para um remoto privado (Gitea local ou GitHub privado). O `.env` fica fora do git, então faça backup dele separadamente (cifrado).
- **Volumes: hoje não existe backup.** Esse é o maior risco atual do homelab, independentemente do Capataz. Solução: **Backrest (restic)**, com regra 3-2-1 (disco externo + cópia fora de casa), dumps de banco agendados e senha do repositório fora do servidor. Detalhes na [Fase B](05-roadmap.md#fase-b--backup-dos-volumes). **Bloqueia a adoção dos 12 containers.**
- **Se o Capataz quebrar:** os servidores continuam rodando. Os composes estão em `/opt/stacks` e sobem com `docker compose up -d` manual.

## Checklist por fase

- [ ] **Fase B:** backup 3-2-1 com restore testado; senha do restic fora do servidor
- [ ] **Fase 1:** login + sessão, RBAC (3 papéis), HTTPS na LAN, socket-proxy, auditoria, terminal gravado, `protected`, CSP/CSRF
- [ ] **Fase 2:** confirmações no painel, validação de compose, commit git com autor, adoção com relatório de risco
- [ ] **Fase 3:** builder explícito protegido, *deploy keys* só leitura (nunca expostas pelo MCP), upload seguro (tamanho, traversal, expiração), `__generate__`, segredos fora do git e dos logs de build, portas padrão fora de 3000/8080
- [ ] **Fase 4:** raízes + `realpath`, lixeira, bloqueio em dados de banco, HTML/SVG como texto, auditoria de downloads, dono herdado
- [ ] **Fase 5:** tokens MCP com `role_cap` e escopo, redator testado, rate limit, `<untrusted>`
- [ ] **Fase 6:** pareamento de nós, token de nó com hash, política reaplicada no nó
- [ ] **Fase 7:** token do bot como segredo, `chat_id` autorizados, mensagens redigidas
