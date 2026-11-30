# Revisão de segurança — 2026-11-09

Quatro revisores independentes leram o código, sem saber das correções anteriores:
- autenticação e permissões;
- arquivos e deploy;
- agente (MCP) e vários servidores;
- operações no Docker.

Todos os achados abaixo foram conferidos no código antes da correção, e cada ataque relevante virou teste automatizado. Ao todo, o core passou de 150 para 175 testes, e a interface tem 17 testes de navegador.

## A raiz comum

1. **Arquivos de decisão editáveis:** o explorador escrevia nos arquivos que o próprio Capataz usa para decidir o que é seguro. Eram eles a config do git, o `compose.yaml`, o `capataz.json`, o `.env` e as cópias de dados.
2. **Análise de perigo fraca:** a checagem de "compose perigoso" era fácil de contornar. Lia o YAML cru, comparava caminhos sem normalizar e tinha uma lista curta.
3. **Aprovação pelo próprio pedinte:** a confirmação de algo perigoso podia ser aprovada pelo mesmo Operador que pediu.

Com isso, na prática, **Operador (ou o agente com token de Operador) era root no servidor**.

## O que foi corrigido

| Gravidade | Achado | Correção |
|---|---|---|
| Crítico | `.git/config` editável pelo explorador → comando executado pelo git → root | `.git`, `.gitattributes` e `.gitmodules` nunca abrem pelo explorador; git roda com `core.fsmonitor=false`, `core.hooksPath=/dev/null`, sem config do sistema |
| Crítico | Manifesto de cópia forjado → auxiliar root apaga e escreve em pasta escolhida | Pasta das cópias negada ao explorador; manifesto validado pelo schema e pela pasta; restauração só em pastas que o stack monta hoje com escrita; a volta automática usa a cópia em memória |
| Crítico | Compose sem confirmação dava root: `/var/run` montado, rede do Capataz (proxy do Docker), `volumes_from`, volume com bind | Analisador refeito sobre o compose **resolvido**: caminhos normalizados, pastas do sistema por prefixo, raiz dos stacks e pasta de outro stack, `container:`, `volumes_from`, `security_opt`, `userns`/`uts`/`cgroup`, volumes-bind, rede do Capataz, secrets/configs do host, build privilegiado, porta 3000/8080 até em 127.0.0.1 |
| Alto | Compose, `capataz.json`, lock e `.env` editáveis pelo explorador sem checagem | Esses arquivos só mudam pelo editor do stack (ou pelas variáveis do app); a pasta de um stack não se move nem se apaga |
| Alto | Qualquer caminho de `up` aplicava o que estivesse no disco | **Portão em todo `up`:** o compose resolvido não pode ter perigo que um Admin não aprovou (lista guardada no `capataz.json`, que o explorador não edita) |
| Alto | Operador aprovava a própria ação perigosa | Confirmações de compose perigoso, app perigoso, import com perigo, rollback que traz perigo e troca de imagem de serviço perigoso são **só de Admin**. Aprovar também exige a permissão da operação |
| Alto | Trocar a imagem de um serviço que já tem docker.sock/privileged | `stack.set_image` e `stack.update_images` pedem confirmação de Admin nesse caso (a atualização automática pula) |
| Alto | Limpeza das cópias apagava pelo `id` escrito no manifesto (`../../data`) | Apaga pelo nome da pasta, validado |
| Alto | Injeção no Caddy pelo `capataz.json` (expor a chave da CA) | Preferências validadas pelo schema em toda leitura; o arquivo do Caddy só recebe nome e porta no formato exato |
| Alto | Segredos vazando para o agente: máscara fraca, `stack.check` devolvendo valores do `.env`, compose cru, lista curta de arquivos de segredo | Máscara pega chave em qualquer posição (`DB_PASSWORD=`), JSON e tokens (`cpz_`, `cpn_`, `sk-`, `ghp_`, `Bearer`…); `stack.check` troca valores do `.env` por marcador; agente recebe compose mascarado; lista de segredos ampliada (`/run/secrets`, `.ssh`, `shadow`, `wg0.conf`, `acme.json`…) |
| Alto | Pareamento só num sentido: servidor falso que responde sozinho era aceito | Pareamento mútuo: nonce + HMAC nos dois sentidos; nem o código nem a prova trafegam |
| Alto | Nó comprometido rodava script no painel (tipo e CSP do arquivo vinham do nó) | O painel impõe o tipo (pela extensão), a CSP `sandbox` e `attachment` nos downloads |
| Alto | Painel caía quando um nó derrubava o WebSocket sem fechar (código 1006) | Códigos inválidos viram 1011, com proteção contra exceção |
| Médio | Segredos em texto puro na auditoria e nas confirmações | Valor de variável secreta nunca é gravado; conteúdo de arquivo e compose viram tamanho + hash; entrada da confirmação é mascarada depois de decidida |
| Médio | Tokens de API sobreviviam à troca de senha | Trocar a senha revoga os tokens do usuário |
| Médio | Terminal e logs abertos continuavam após rebaixar ou apagar o usuário | Reconferidos a cada minuto (sessão, usuário e política) |
| Médio | Limite de login contornável trocando o usuário; enxurrada de scrypt travava o core; `X-Forwarded-For` aceito de qualquer um | Limites por IP+usuário, por usuário e por IP; no máximo 2 scrypt ao mesmo tempo; `X-Forwarded-For` só vindo do IP do Caddy |
| Médio | Marcação `<untrusted>` podia ser fechada por um log | `<` escapado; erros e resumos de confirmação também vão marcados |
| Médio | Nó podia esgotar a memória do painel | Resposta de API de nó até 2 MB e prazo total; frames de WebSocket até 4 MB |
| Médio | Consulta ao registry: http, redirecionamentos e qualquer host (SSRF), sem limite de tamanho | Só HTTPS, sem redirecionar, só o mesmo dono do registry (ou os registries conhecidos), resposta até 5 MB; verificar agora exige Operador |
| Médio | Contexto de build com link simbólico levava o disco do core para a imagem | Caminhos reais conferidos (contexto, Dockerfile e `.dockerignore`) |
| Médio | Uploads nunca apagados; bomba de compressão; envio sem tamanho | Pacotes não usados expiram em 1 h; extração limitada a 4 GB; links (inclusive hard link) recusados; envio sem `Content-Length` recusado |
| Médio | Viewer via `app.read` via compose sem máscara | Mascarado para quem não edita e sempre para o agente |
| Baixo | Leitor cancelava confirmação alheia, sem rastro | Cancela quem pediu ou um Admin; cancelamento vai para a auditoria |
| Baixo | Download de FIFO/dispositivo; `tar` sem `--` | Só arquivo e pasta; `--` antes do nome |
| Baixo | Leituras de arquivo pela UI fora da auditoria | `files.read`, `container.fs_read`, `stack.read` e `app.read` são auditados |
| Baixo | Sessão renovada para sempre com a aba aberta; cookie sem prefixo | Máximo de 7 dias; em HTTPS o cookie é `__Host-` (um app num subdomínio não planta sessão) |
| Baixo | Auxiliar root sem endurecimento; imagem por tag | Sem rede, sistema de arquivos só leitura, `no-new-privileges`, só as capacidades de arquivo; `busybox` fixado pelo digest |
| Baixo | `projectDirectory`/`project` do `capataz.json` aceitos como vierem | Projeto `capataz` e pasta-base `/` recusados |
| Baixo | Conferência do `update.sh` ignorava containers com nome `capataz-*` | Agora pelo rótulo do projeto compose |
| Baixo | Ids de imagem curtos: remoção pelo painel nunca funcionaria e o "ponto de volta" sairia vazio | Id completo |

## Riscos que continuam (aceitos ou para depois)

- **O proxy do Docker é equivalente a root.** Quem fala com ele (POST, EXEC, BUILD…) manda no servidor. Hoje só os containers do Capataz estão na rede dele, e o analisador barra stacks que tentem entrar. Uma melhoria futura seria um proxy que filtra o corpo das requisições (proibir `Privileged`/`Binds` fora do auxiliar).
- **Operador ainda lê segredos dos apps que ele administra.** Por exemplo, mudando o `command` para `env` e lendo o log. Isso não dá root, e a saída para o agente é mascarada, mas um Operador continua sendo alguém de confiança.
- **Corrida de link simbólico na escrita (TOCTOU).** Um container que escreve na pasta do stack pode trocar uma pasta por um link entre a checagem e a escrita do explorador. Isso exige montar o ataque com um app próprio e acertar o tempo. A correção completa (abrir por descritor e conferir em `/proc/self/fd`) fica para depois.
- **Token de nó não expira e vale "admin do nó"** quando o painel diz que o usuário é admin: o painel é de confiança por definição. Há revogação geral com `capataz pair revoke`.
- **Criar token de API não pede a senha de novo**, e tokens não expiram sozinhos (caem ao trocar a senha ou ao revogar).
- **A reconferência de terminal e logs abertos é a cada minuto**, não instantânea.
- **Hipóteses não confirmadas:**
  - chaves `COMPOSE_*`/`DOCKER_HOST` no `.env` de um app influenciando o próprio `docker compose`;
  - o escape de `$$` em `.env` com aspas duplas.

## Efeito no dia a dia

- **Atualizações de stacks com perigo já aprovado:** Home Assistant (rede do host, `/run/dbus`) e Jellyfin (mídia em `/srv/storage`, que não é perigo) continuam funcionando. Os perigos que já existiam ficaram registrados como aprovados no primeiro `up` depois da instalação.
- **Home Assistant:** atualizar a imagem dele agora pede a aprovação de um Admin, porque ele tem rede do host. A atualização automática pula esse stack e avisa.
- **Compose, `capataz.json` e `.env` de um stack:** só mudam pelo editor do stack. O explorador explica isso ao tentar.
