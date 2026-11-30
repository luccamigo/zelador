# Fase B — Roteiro de backup do servidor

**Objetivo:** sair de "nenhum backup" para **3-2-1 com restore testado**: 3 cópias dos dados, em 2 mídias, 1 fora de casa.
**Tempo estimado:** ~2h de trabalho + o primeiro upload para a nuvem (pode levar horas).
**Pronto quando:** você **restaurou** os dados de um app, incluindo um banco, e conferiu que estão íntegros (passo 9).

> 🔒 Durante esta fase, **não rode** `docker volume prune`, `docker system prune` nem `docker rm -v` nos seus apps. Ainda não existe volta.

```text
              02:30 cron                 03:00                     04:00
 bancos ──► db-dump.sh ──► dumps/ ─┐
 volumes / binds ──────────────────┼──► Backrest ──► disco externo (restic, cifrado)
                                   └──► Backrest ──► Backblaze B2 (restic, cifrado)
                                              │
                                              └──► Telegram: erro ou aviso · healthchecks.io: silêncio
```

## Arquitetura sugerida

Este roteiro serve como modelo genérico de backup **3-2-1** (local + nuvem cifrada via Backrest/restic + dumps consistentes de bancos) integrável aos alertas do Zelador.

## O que já foi testado (no Mac, 2026-11-06)

| Teste | Resultado |
|---|---|
| `db-dump.sh` em Postgres 17 e MariaDB 11 de teste | ✅ dumps gerados, arquivos `600`, senha do banco não aparece no dump |
| Container que falha no dump | ✅ detectado, motivo registrado, exit 1 (o cron percebe) |
| Dump truncado, gzip quebrado ou vazio | ✅ rejeitados (6/6) |
| Restore dos dumps em bancos novos | ✅ Postgres: 500/500 linhas · MariaDB: 3/3 linhas |
| Backrest v1.14.1 sobe, interface responde, `restic` incluso | ✅ |
| restic: backup → restore → comparação → `check --read-data` | ✅ idênticos, sem erros; repositório cifrado; senha errada recusada |
| ⚠️ Arquivo ilegível durante o backup | O restic **salva o snapshot e só avisa** (`Warning`, exit 0). Por isso o passo 7 alerta também em **aviso**, não só em erro |

**Não testado** (depende do servidor): o disco externo, o Backblaze B2, o bot do Telegram, o agendamento e os seus bancos reais.

---

## 0. Antes de começar

- [ ] Acesso SSH com `sudo` ao servidor.
- [ ] **Inventário** rodado (mapeamento das pastas de dados dos seus containers) e salvo. Ele diz onde cada container guarda dados.
- [ ] **Disco externo** com pelo menos 2× o tamanho dos dados (ou um segundo disco interno).
- [ ] Conta no **Backblaze B2** (ou outro destino fora de casa: outro servidor, um amigo). O restic cifra tudo antes de enviar.
- [ ] **Gerenciador de senhas** (Bitwarden, 1Password…). Sem a senha do repositório, o backup não serve para nada.

Copie a pasta `backup/` deste repositório para o servidor em `/opt/backup`:

```bash
rsync -av --exclude .env backup/ usuario@servidor:/tmp/backup/
```
```bash
sudo mv /tmp/backup /opt/backup && sudo chown -R root:root /opt/backup && sudo chmod 700 /opt/backup
```

## 1. Decidir o que copiar (com o inventário em mãos)

1. **Containers 🔴** (dados dentro do container ou em volume anônimo): copie os dados para fora **agora**, antes de tudo. Isso só lê o container:
   ```bash
   sudo mkdir -p /srv/resgate/NOME && sudo docker cp NOME:/caminho/dos/dados /srv/resgate/NOME/
   ```
2. Anote as **pastas de bind mount** (ex.: `/srv/immich`, `/home/voce/jellyfin/config`). Elas precisam estar sob `/opt`, `/srv` ou `/home`, que o `compose.yaml` já monta. Se estiverem em outro lugar, adicione uma linha `- /outro/lugar:/sources/outro:ro`.
3. Apague do `compose.yaml` as linhas de pastas que **não existem** no servidor (senão o Docker cria pastas vazias).
4. Anote os **containers de banco** (Postgres, MySQL/MariaDB, MongoDB) e os apps que usam **SQLite** (ver "Apps com SQLite" no fim).

## 2. Disco externo

Identifique o disco com cuidado. Formatar o disco errado apaga dados.

```bash
lsblk -f
```

Se o disco for **novo/vazio** (confira duas vezes o nome, ex.: `/dev/sdb1`):
```bash
sudo mkfs.ext4 -L backup /dev/sdb1
```

Monte por UUID, com `nofail` (o servidor liga mesmo sem o disco):
```bash
sudo mkdir -p /mnt/backup && sudo chattr +i /mnt/backup
```
```bash
echo "UUID=$(sudo blkid -s UUID -o value /dev/sdb1) /mnt/backup ext4 defaults,nofail,noatime 0 2" | sudo tee -a /etc/fstab
```
```bash
sudo mount -a && sudo mkdir -p /mnt/backup/restic && df -h /mnt/backup
```

> **Por que `chattr +i`?** Se o disco não estiver montado, `/mnt/backup` é só uma pasta no disco do sistema, e o backup iria **silenciosamente para o mesmo disco que você quer proteger**. Com a pasta imutável, a escrita falha, o Backrest dá erro e você recebe o alerta no Telegram.

## 3. Bot do Telegram

1. No Telegram, fale com **@BotFather** → `/newbot` → guarde o **token** no gerenciador de senhas.
2. Mande qualquer mensagem para o seu bot novo.
3. No navegador, abra `https://api.telegram.org/bot<TOKEN>/getUpdates` e anote o número em `"chat":{"id": ...}`. Esse é o seu **chat_id**.

Crie `/opt/backup/dump.env` (usado pelo script de dumps):
```bash
sudo install -m 600 /dev/null /opt/backup/dump.env && sudo nano /opt/backup/dump.env
```
```bash
TELEGRAM_BOT_TOKEN=cole-o-token
TELEGRAM_CHAT_ID=cole-o-chat-id
KEEP_DAYS=3
# SKIP="nome-de-container-que-nao-deve-ter-dump"
```

## 4. Dumps dos bancos

Rode uma vez à mão e leia a saída:
```bash
sudo /opt/backup/scripts/db-dump.sh
```

Esperado: uma linha `ok:` por banco e `0 falha(s)`. Se um banco falhar, o motivo aparece na linha `FALHOU` (comum: senha de root em variável com outro nome, ou banco sem `pg_dumpall`/`mysqldump` na imagem). Para forçar o tipo ou ignorar um container, use `SKIP` no `dump.env`.

Para testar o alerta, rode com `ONLY` apontando para um container que não é banco mas tem a label `backup.dump=postgres`, ou simplesmente confira a primeira falha real.

Agende para 02:30 (meia hora antes do backup):
```bash
echo '30 2 * * * root /opt/backup/scripts/db-dump.sh >> /var/log/db-dump.log 2>&1' | sudo tee /etc/cron.d/backup-db-dump
```

## 5. Subir o Backrest

```bash
cd /opt/backup && sudo cp .env.example .env && sudo nano .env
```
```bash
sudo mkdir -p backrest/{data,config,cache,tmp,rclone} dumps restore && sudo chmod 700 backrest
```
```bash
sudo docker compose up -d && sudo docker compose logs --tail 20
```

**Acesso à interface.** Com `BACKREST_BIND=127.0.0.1` (padrão, o mais seguro), use um túnel SSH a partir do Mac:
```bash
ssh -L 9898:127.0.0.1:9898 usuario@servidor
```
Depois abra `http://localhost:9898`. No primeiro acesso, o Backrest pede para **criar usuário e senha**; guarde no gerenciador.

## 6. Repositórios

Gere **uma senha para cada repositório** e salve no gerenciador **antes** de criar:
```bash
openssl rand -base64 32
```

| Repositório | Configuração no Backrest (*Add Repo*) |
|---|---|
| **local** | URI: `/repos/local` · senha: a gerada |
| **nuvem** | URI: `s3:https://s3.<região>.backblazeb2.com/<bucket>/homelab` · variáveis: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` · senha: outra gerada |

No B2: crie um **bucket privado** e uma **application key restrita a esse bucket**. A região aparece no endpoint do bucket.

Em cada repositório, configure **prune semanal** e **check mensal**.

> O Backrest guarda as senhas em `backrest/config/config.json` (por isso o `chmod 700`). Se o servidor morrer, esse arquivo morre junto, e é o **gerenciador de senhas** que salva você.

## 7. Planos de backup

Crie dois planos com os mesmos caminhos:

| | `homelab-local` | `homelab-nuvem` |
|---|---|---|
| Repositório | local | nuvem |
| Agenda | todo dia 03:00 | todo dia 04:00 |
| Retenção | 7 diários · 4 semanais · 6 mensais | igual |

**Caminhos** (ajuste pelo passo 1): `/sources/dumps`, `/sources/docker-volumes`, `/sources/srv`, `/sources/opt`, `/sources/home`.

**Exclusões:**
```text
/sources/opt/backup/backrest
/sources/opt/backup/restore
**/.capataz-trash
**/node_modules
**/.cache
**/cache
**/transcodes
**/thumbs
```
Remova `**/cache` se algum app guardar dado importante numa pasta com esse nome.

**Hooks**, nos dois planos:

| Hook | Condições | Para quê |
|---|---|---|
| **Telegram** (token + chat_id do passo 3) | `ANY_ERROR`, `SNAPSHOT_ERROR`, **`SNAPSHOT_WARNING`**, `CHECK_ERROR`, `PRUNE_ERROR` | Avisar quando algo dá errado, **inclusive aviso** (o teste mostrou que arquivo ilegível vira só aviso) |
| **Healthchecks** (healthchecks.io, grátis) | `SNAPSHOT_SUCCESS` | Avisar quando **nada acontece**: se o Backrest parar, ninguém manda erro. No healthchecks.io, crie um check diário com tolerância de 2h e integração com o Telegram |

> **Silêncio não é sucesso.** O Telegram cobre "deu erro"; o healthchecks cobre "nem rodou".

## 8. Primeiro backup

1. *Backup now* no plano `homelab-local`.
2. Confira no snapshot o **número de arquivos e o tamanho**, comparando com:
   ```bash
   sudo du -sh /var/lib/docker/volumes /srv /opt /home /opt/backup/dumps
   ```
   Um snapshot muito menor que o esperado = pastas faltando ou ilegíveis.
3. *Backup now* no `homelab-nuvem` (o primeiro envio pode levar horas; deixe rodando).

## 9. Teste de restore (o "pronto quando")

**a) Arquivos de um app.** No Backrest, restaure a pasta de configuração de um app para `/restore` e compare:
```bash
sudo diff -r /opt/backup/restore/sources/srv/APP/config /srv/APP/config && echo idênticos
```

**b) Um banco.** Pegue o dump restaurado e carregue num container **descartável**, com a **mesma versão maior** do banco original:
```bash
sudo docker run -d --name restore-test-pg -e POSTGRES_PASSWORD=teste postgres:16-alpine
```
```bash
gzip -dc /opt/backup/restore/sources/dumps/NOME/NOME-DATA.sql.gz | sudo docker exec -i restore-test-pg psql -q -U postgres
```
Confira uma contagem que você conhece (ex.: número de usuários, fotos, entradas) contra o banco original. Depois apague **pelo nome**, com `-v` para levar o volume anônimo dele junto:
```bash
sudo docker rm -f -v restore-test-pg
```
Para MariaDB/MySQL é igual, com `mariadb:<versão>` e `mariadb -uroot` (use a senha do container **de teste**; o dump traz os usuários do original).

**c) Da nuvem.** Restaure um arquivo pequeno a partir do repositório `nuvem`.

**d) Desastre (recomendado).** No Mac, com `restic` instalado, abra o repositório da nuvem usando **só** o que está no gerenciador de senhas:
```bash
restic -r s3:https://s3.<região>.backblazeb2.com/<bucket>/homelab snapshots
```
Se funcionar, você consegue recuperar tudo mesmo que o servidor pegue fogo.

Anote a data do teste. **A Fase 2 só começa depois deste passo.**

## 10. Manutenção

| Quando | O quê |
|---|---|
| Ao instalar um app novo | Os dados dele estão sob um caminho copiado? Banco novo aparece no `db-dump.sh`? |
| Mensal | Olhar o Backrest: snapshots recentes, tamanho crescendo de forma razoável |
| Trimestral | Repetir o passo 9 com outro app |
| Antes da Fase 2 (adoção) | Backup manual daquele app antes de recriá-lo |

## Apps com SQLite

Vaultwarden, Home Assistant, Uptime Kuma, Jellyfin, Sonarr/Radarr e outros guardam dados em SQLite dentro do volume. Copiar o arquivo enquanto o app escreve pode gerar uma cópia inconsistente. Opções, da mais simples para a mais robusta:

1. **Aceitar o risco baixo:** às 3h quase ninguém escreve. Confira no teste de restore (passo 9) abrindo o app restaurado.
2. **Usar o backup do próprio app:** Home Assistant, Vaultwarden (`/admin` → backup) e Uptime Kuma têm export. Agende-o para gravar dentro de uma pasta copiada.
3. **Parar o container durante o backup:** exigiria dar o socket do Docker ao Backrest, o que **não recomendo**. Isso fica para o Capataz orquestrar no futuro.

## Banco do Capataz

O que vai para o backup (plano `essencial-local`):

- `capataz_capataz-data/_data/backups/capataz.db`: cópia **fechada** do banco do painel, feita pelo core ao iniciar e a cada 6 h (`VACUUM INTO`). Contém usuários, papéis, auditoria, tokens, servidores pareados e o histórico de deploys. O arquivo vivo (`capataz.db` e `-wal/-shm`) fica de fora, porque muda durante a cópia. Para gerar uma cópia na hora: `docker exec capataz-core-1 capataz backup`.
- `capataz_capataz-data/_data` (resto): as deploy keys dos apps.
- `capataz_caddy-data/_data`: a **CA raiz** do Caddy. Restaurada, os navegadores e os servidores pareados continuam confiando. Perdida, é preciso instalar a CA nova nos navegadores e parear de novo.
- Os stacks (`/srv/docker`, com o `.env` de cada app) já estavam no plano.

**Restaurar o banco do Capataz** (exige `sudo`):

1. No Backrest, restaure `…/capataz_capataz-data/_data/backups/capataz.db` do snapshot escolhido para `/restore`.
2. Pare o core:
   ```bash
   cd ~/capataz && docker compose -f deploy/compose.yaml stop core
   ```
3. Troque o banco pelo restaurado e apague o journal antigo:
   ```bash
   V=/var/lib/docker/volumes/capataz_capataz-data/_data
   sudo cp ~/backup/restore/<caminho>/capataz.db $V/capataz.db
   sudo rm -f $V/capataz.db-wal $V/capataz.db-shm
   sudo chown 1000:1000 $V/capataz.db && sudo chmod 600 $V/capataz.db
   ```
4. Suba de novo: `docker compose -f deploy/compose.yaml start core`, e entre no painel.

Atualizações do Capataz (`deploy/update.sh`) fazem essa cópia antes de começar. Se o core novo não responder em 60 s, o script volta sozinho para a imagem anterior. As migrações só acrescentam tabelas, então a imagem anterior funciona com o banco novo.

## Situação do backup no painel

O Capataz não tem a senha do Backrest e não precisa dela. Três **ganchos** no plano `essencial-local` gravam a hora do fim de cada backup num arquivo, e o Capataz lê esses arquivos (montagem só leitura):

| Condição do Backrest | Arquivo em `~/backup/backrest/data/capataz-status/` |
|---|---|
| `CONDITION_SNAPSHOT_SUCCESS` | `ok` |
| `CONDITION_SNAPSHOT_ERROR` | `error` |
| `CONDITION_SNAPSHOT_WARNING` | `warning` (ex.: arquivo ilegível; o restic salva e só avisa) |

O painel mostra o cartão **Backup** em *Alertas* e alerta quando o último backup **falhou** (crítico), **terminou com avisos** ou está **atrasado** (nenhum `ok` há mais de 26 h, ajustável em `CAPATAZ_BACKUP_MAX_AGE_HOURS`). No `.env` do Capataz:

```bash
CAPATAZ_BACKUP_STATUS_HOST_DIR=/home/usuario/backup/backrest/data/capataz-status
CAPATAZ_BACKUP_STATUS_DIR=/host/backup-status
```

Após o primeiro snapshot, os ganchos do Backrest passam a atualizar automaticamente os arquivos de status.

## Se algo der errado

| Sintoma | Causa provável |
|---|---|
| Backrest não sobe (`mkdir /mnt/backup/restic: operation not permitted`) ou erro de escrita no repo local | Disco externo não montado; o `chattr +i` funcionou como esperado. `sudo mount -a`, depois `sudo docker compose up -d`. O healthchecks avisa se isso acontecer de madrugada |
| Snapshot com `Warning` | Algum arquivo não pôde ser lido. Veja o log do snapshot no Backrest |
| `db-dump.sh`: `Access denied` | A senha de root do banco está em variável com outro nome. Use a label `backup.dump=none` e faça o dump desse banco pelo recurso do app, ou ajuste o script |
| Nenhum alerta do healthchecks, mas também nenhum snapshot | Hook de healthchecks sem a condição `SNAPSHOT_SUCCESS` |
