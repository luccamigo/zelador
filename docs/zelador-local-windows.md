# Zelador local neste PC Windows

Ambiente de teste isolado, sem acessar `meu-homelab`, Tailscale, o socket Docker ou o compose de produção. O core Hono real serve o build React real. Docker, registry e compose são simulados pelas fixtures existentes do projeto. SQLite fica em memória; arquivos e repositórios git são descartáveis. Nunca use senhas reais aqui.

## Abrir o painel

No PowerShell:

```powershell
Set-Location .\zelador
npm ci
npm run dev:local
```

Abra [Zelador local](http://127.0.0.1:4810). Conta fictícia de teste: `admin-local`, senha fictícia `zelador-local-12345`. Há apps de exemplo, stacks adotados, um container avulso, métricas e arquivos editáveis. As imagens `exemplo/*` são nomes de teste; nada é baixado ou instalado. Reiniciar o comando gera um banco novo. Pare com Ctrl+C.

O frontend já está no mesmo processo HTTP do core; não precisa abrir outro terminal para o Vite. Para editar com atualização automática, mantenha o core local aberto e rode em outro PowerShell:

```powershell
Set-Location .\zelador
$env:CAPATAZ_CORE_URL = 'http://127.0.0.1:4810'
npm run dev:web -- --host 127.0.0.1
```

Abra [Vite local](http://127.0.0.1:5173). O nome `CAPATAZ_CORE_URL` permanece como contrato técnico.

## Pré-requisitos verificados

Windows: Node 24.14.0 e Git 2.55.0. Ubuntu-24.04 no WSL: Node 26.9.0, npm, Git, rsync, tar e du. O lançador usa os programas Linux em `~/.local/bin` ou `/usr/bin`. Docker não é necessário para este ambiente. Há um executável Docker no Windows, mas este procedimento não o chama e não precisa do daemon.

Os testes do core pressupõem caminhos, permissões e executáveis Unix. Executá-los diretamente no Windows falhava em 60 casos na base. `npm test` usa o Ubuntu WSL local para preservar esses contratos, sem enfraquecer os testes. A prévia usa `~/.cache/zelador-b2-05223f6`. Testes usam uma cópia separada em `~/.cache/zelador-b2-tests`; as pastas de dados são `tmp/capataz-e2e-*` dentro de cada ambiente. A cópia exclui `.git`, `node_modules`, credenciais de testes e logs. O instalador do sandbox usa o lockfile atual. Os finais de linha das fixtures executáveis são normalizados apenas nessa cópia.

Ao executar os testes diretamente no WSL, `TMPDIR` precisa ficar fora de `/tmp`: casos de `stacks.test.ts` usam diretórios temporários como dados de volumes, e a política de snapshots exclui caminhos de sistema como `/tmp`. O lançador Windows já define `TMPDIR` para a pasta `tmp` do sandbox. Para uma cópia Linux preparada, rode:

```bash
cd ~/.cache/zelador-b2-tests
mkdir -p "$PWD/tmp"
TMPDIR="$PWD/tmp" npm -w @capataz/core test
```

Isso preserva a proteção de snapshots; os testes não alteram a política de produção para aceitar `/tmp`.

## Verificar

```powershell
npm test
npm run typecheck
npm run build
npm exec -w @capataz/web -- playwright install chromium-headless-shell
npm -w @capataz/web run e2e
```

O Playwright inicia e encerra o seu próprio core na porta 4811, sem reaproveitar ou interromper a prévia 4810. `PW_PORT` permite escolher outra porta de testes. O core de teste recebe essa porta explicitamente também no WSL. Capturas e traces ficam em `apps/web/test-results`; a sessão fictícia fica em `apps/web/e2e/.auth`, ambos ignorados pelo Git. O teste inicial de setup usa o código fictício `E2E0-0000-0001`; o modo de prévia já cria a conta acima.

Execute `npm test` e o Playwright em sequência: ambos preparam `~/.cache/zelador-b2-tests`. Rodá-los ao mesmo tempo pode recopiar fixtures com CRLF enquanto o core as executa, causando `node\r: No such file or directory`.

Nenhuma mudança é enviada ao GitHub; iniciar esse comando não faz push, merge ou deploy. A API, as permissões e as regras de produção permanecem as da base.

## Decisões da implementação

- O tema é resolvido por `public/tema.js`, carregado de forma síncrona no cabeçalho antes da folha de estilos. O script inline proposto no DESIGN.md era bloqueado pela CSP do core. A política de segurança foi preservada.
- A tinta de erro no escuro é `#FF7070`: a medição real sobre vidro espesso + preenchimento encontrou 4,48:1 com o `#FF6B6B` proposto; o ajuste dá 4,62:1. O preenchimento vermelho e o tema claro mantêm os tokens propostos. O DESIGN.md original permanece idêntico, para registrar a diferença.
- Projetos compose existentes que ainda não foram importados também aparecem como `adotado`, com os containers em cache. A página completa leva ao primeiro container até o projeto ser importado. Eles não ganham ações de compose inexistentes.
- Os identificadores `CAPATAZ_*`, pacotes `@capataz/*`, prefixos `cpz_` e comandos técnicos conservam seus nomes.
- O link “Compose e histórico →” fica no cabeçalho do app carregado, com `stacks.read`. Na caixa de erro de `app.read` ele permanece ausente: sem os dados carregados não há confirmação de que o stack existe; “← Apps” e tentar novamente continuam disponíveis.
- A configuração do Prettier 3.6.2 está em `.prettierrc` (120 colunas, aspas simples, sem ponto e vírgula, vírgulas finais). Use essa configuração ao formatar `apps/web/src`; nenhum formatador foi adicionado às dependências do projeto.
- Safari, Firefox, NVDA e aparelho físico iOS/Android precisam de verificação independente. A emulação de Chromium não demonstra teclado virtual nem safe areas de um aparelho real.

## Atualizar a prévia que já está em uso

Depois de validar o build, copie apenas `apps/web/dist/` para `~/.cache/zelador-b2-05223f6/apps/web/dist/` com rsync, sem `--delete`. Isso publica somente os arquivos locais do frontend; mantém o processo, o SQLite em memória e os módulos antigos necessários às abas já abertas. A pessoa recarrega quando quiser ver as correções. Não rode `dev:local` de novo para atualizar uma prévia em uso: esse comando inicia outro banco de teste.
