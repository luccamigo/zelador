# Zelador — DESIGN.md (direção B2 · Farol)

Especificação de Design UX/UI · 09/11/2026 · `apps/web`.
Fontes: `proposta-redesign.md`, `b2-farol-preview.html` (prévia aprovada), skills `apple-design` e `emil-design-eng`, e a leitura do código atual (rotas em `App.tsx`, `Layout.tsx`, `index.css`, `components/*`, `pages/*`, `e2e/painel.spec.ts`).
Destino: a Hera implementa a partir deste arquivo, em branch de tarefa. Só interface: **API, operações, permissões e regras de negócio não mudam.**

Marcas de verificação usadas no texto: **[COD]** li no código; **[PRÉVIA]** vem da prévia aprovada; **[CALC]** contraste calculado por mim (script `node`, fórmula WCAG 2.x); **[DEC]** decisão minha, listada na seção 0.3.

---

## 0. Leia primeiro

### 0.1 O que este documento resolve

Tokens (escuro e claro), materiais, movimento com valores, 14 componentes, 7 telas com estados, mapa de rotas, acessibilidade, o que muda no celular, ordem de implementação e critérios de aceite. Onde a prévia não define algo, a decisão está escrita aqui. Quando escrevo "igual hoje", é para manter o comportamento atual do componente e trocar só a aparência.

### 0.2 O que NÃO muda (contrato)

- Chamadas de API, `callOp`, chaves de query, intervalos de polling, `useAuth().can/canPanel`, `RequirePerm`, `containerActionHints`.
- O fluxo de confirmação: operação responde 202, abre o diálogo "digite X para confirmar", aprova ou cancela (`components/Confirmation.tsx`). Nenhuma ação do ⌘K, do painel ou do celular pula essa confirmação.
- A URL `/confirmations/:id`: é o link que o agente (MCP) entrega ao Lucca, então continua exatamente igual.
- Nomes acessíveis usados pelo Playwright (lista na seção 11.2).
- Textos que o e2e confere (ex.: `2 imagem(ns) com versão nova.`, `app.conf salvo.`): só mudam junto com o teste, no mesmo commit.

### 0.3 Decisões de design fechadas para implementação

| # | Decisão | Por quê |
|---|---|---|
| D1 | **Tema padrão = escuro**, independente do sistema. Em Ajustes › Conta há "Aparência: Escuro · Claro · Automático" (guardado em `localStorage` `zelador.tema`). O claro é completo, não um extra. | "Escuro primeiro" e o âmbar só funciona como luz no escuro. Antes o tema seguia o sistema; agora o sistema só vale se a pessoa escolher "Automático". |
| D2 | A prévia mostra "Rede 3,2 MB/s". **A API não tem métrica de rede** (`HostMetricsSample`: CPU, memória, carga, discos) **[COD]**. No lugar entra **Carga (1 min)**. | Não inventar dado. |
| D3 | A prévia mostra "4% · 812 MB" em cada cartão de app. `containers.list` não traz CPU/memória; só `container.stats`, um container por vez **[COD]**. **O cartão não mostra recursos**; mostra "4 de 4 containers" e o estado. CPU/memória aparecem só no painel de detalhe, da app selecionada. | Evita N chamadas de stats por polling na lista. |
| D4 | Rótulo de origem do que não veio do painel: **"adotado"** (stack existente, sem app do painel com o mesmo nome) e **"avulso"** (container sem stack). | "adotado" identifica stacks já existentes; "avulso" é o análogo para container solto. |
| D5 | **As três páginas de detalhe (app, stack, container) continuam existindo** e ganham a pele nova dentro de "Apps". O que muda é a lista unificada, o painel lateral e a navegação. Unificar as páginas é a "Fase 2" opcional (11.1). | Compose editor e terminal precisam de largura que um painel de 360 px não dá, e o e2e depende dessas rotas. |
| D6 | Atualizações (`/updates`) viram a aba **Servidor › Atualizações**. Os cartões de Telegram, Backup, Imagens e Cópia dos stacks continuam na coluna lateral de **Atividade › Alertas**. | Mantém cada função onde a pessoa já a procura, só reagrupada. |
| D7 | **Atividade tem duas abas, Auditoria e Alertas**; não há linha do tempo unificada. | Não há API de feed global de deploys (só `lastDeployment` por app) e a auditoria é paginada por cursor, então misturar com alertas quebraria a paginação. Deploys aparecem na auditoria (`app.deploy`) e em cada app. |
| D8 | O **título grande que encolhe ao rolar** (proposta §2) **fica de fora**. | A barra superior flutua em pílulas; não há faixa onde o título pequeno caiba. |
| D9 | A ilha de navegação mostra **só ícones com tooltip**; o nome da página sempre aparece no título (h1). Marca (28 px, decorativa) no topo da ilha. | Fiel à prévia; wayfinding garantido pelo título. |
| D10 | **`backdrop-filter` só em camadas que sobrepõem conteúdo** (ilha, barra superior, painel, sheet, modal, ⌘K, popovers, toast). Cartões e grupos usam fundo translúcido **sem blur**. | Sobre o fundo plano o resultado é idêntico e custa bem menos com 30+ cartões. |
| D11 | Mobile: barra inferior com **5 itens** (Início, Apps, Arquivos, Servidor, Atividade). **Ajustes e Sair ficam no menu do avatar** (canto da barra superior). | 6 itens em 390 px ficam apertados; padrão iOS (avatar → ajustes). |
| D12 | O texto visível troca "Capataz" por "Zelador". **Identificadores técnicos não mudam**: `CAPATAZ_*`, `@capataz/*`, `capataz-core-1`, `capataz pair`, prefixo `cpz_`, e o comando `claude mcp add ... capataz` que o e2e confere. | Renomear isso mexe em API/infra, fora do pedido. Se o Lucca quiser, é outra tarefa. |
| D13 | O cinza secundário do escuro sobe de `#8E9BB5` (prévia) para **`#9AA7C0`**. | Sobre materiais grossos com preenchimento, `#8E9BB5` cai para 4,25:1 **[CALC]**; `#9AA7C0` fica ≥ 4,9:1. |

### 0.4 Onde este documento sai da prévia (resumo)

D2 (Rede → Carga), D3 (sem recursos no cartão), D13 (cinza), marca no topo da ilha (D9), avatar na barra superior (D11), categoria do app ("mídia", "fotos") **removida**: não existe no dado; no lugar vai a origem e o rótulo da fonte.

---

## 1. Princípios

1. **A luz é o sinal.** Âmbar é a única cor de marca e significa "olhe aqui": seleção, ação principal, foco, "Precisa de você", atenção. Escasso por regra (3.2.2).
2. **Calmo por padrão.** Quando está tudo bem, a tela diz isso em uma frase e fica quieta. Nada pisca nem gira em loop.
3. **Estado = palavra + forma + cor.** Nunca só cor, nunca só brilho.
4. **Resposta imediata, movimento com propósito.** Feedback no pointer-down (120 ms); movimento só quando muda estado ou lugar. Teclado e ⌘K não animam.
5. **Vidro onde há profundidade real.** Material translúcido só onde algo passa por baixo; o resto é superfície simples.
6. **Uma ação principal por tela**, as demais em segundo plano; destrutivas separadas e sempre confirmadas.
7. **O servidor decide.** A interface esconde ou desabilita; a autorização é do core.

---

## 2. Estrutura do produto

### 2.1 Seções, visibilidade e abas

Ordem na navegação: Início, Apps, Arquivos, Servidor, Atividade, | Ajustes. A visibilidade usa as **mesmas permissões de hoje** **[COD]**; a seção só aparece se pelo menos uma aba/conteúdo for permitido.

| Seção | Aparece se | Abas / conteúdo (visível se) |
|---|---|---|
| **Início** | sempre | Conteúdo por permissão: métricas (`metrics.read`), alertas e atualizações (`metrics.read`), confirmações (qualquer pessoa logada), apps (`stacks.read` ou `containers.read`) |
| **Apps** | `stacks.read` ou `containers.read` | Lista única. Importar projeto e Novo app só com `stacks.write` |
| **Arquivos** | `files.read` | Como hoje |
| **Servidor** | `system.read`, `metrics.read` ou `stacks.read` | Métricas (`metrics.read`) · Espaço (`system.read`) · Docker: Imagens, Volumes, Redes (`system.read`) · Endereços (`stacks.read`) · Atualizações (`metrics.read`) |
| **Atividade** | `metrics.read` ou painel `audit.read.own/all` | Auditoria (painel `audit.read.own/all`) · Alertas (`metrics.read`) |
| **Ajustes** | sempre | Conta · Tokens · Servidores (todos logados) · Usuários (painel `users.manage`) |

Escopo do servidor: Início, Apps, Arquivos, Servidor e **Atividade › Alertas** mostram dados do servidor selecionado (offline → `OfflineHost`, igual hoje). **Ajustes, Atividade › Auditoria e `/confirmations`** são do painel e continuam abertos com o servidor selecionado fora do ar. Regra de código: `isPanelRoute` passa a ser `pathname ∈ {/ajustes, /confirmations}` ou `(/atividade && tab=auditoria)`.

### 2.2 Mapa das rotas (redirecionar sem perder query)

Redirecionamento com `<Navigate replace>`, preservando os demais parâmetros. Rotas marcadas **fica** não redirecionam: são contrato externo ou do e2e.

| Rota antiga | Rota nova | Destaque na navegação |
|---|---|---|
| `/` | `/` (Início) | Início |
| `/containers/:ref` | **fica** (página do container, com a pele nova) | Apps |
| `/stacks` | `/apps` (a lista já contém os stacks) | Apps |
| `/stacks/:name` | **fica** (página do stack) | Apps |
| `/apps`, `/apps/new`, `/apps/:name` | **ficam** | Apps |
| `/files` | **fica** (exceção: único caminho em inglês, por causa do e2e) | Arquivos |
| `/system` (`?tab=images\|volumes\|networks`) | `/servidor?tab=docker&sub=imagens\|volumes\|redes` | Servidor |
| `/disk` | `/servidor?tab=espaco` | Servidor |
| `/routes` | `/servidor?tab=enderecos` | Servidor |
| `/updates` | `/servidor?tab=atualizacoes` | Servidor |
| `/servidor` (nova) | `?tab=metricas` é o padrão | Servidor |
| `/alerts` | `/atividade?tab=alertas` | Atividade |
| `/audit` | `/atividade?tab=auditoria` | Atividade |
| `/atividade` (nova) | padrão: `auditoria` se `canPanel(audit.read.*)`, senão `alertas` | Atividade |
| `/hosts` | `/ajustes?tab=servidores` | Ajustes |
| `/users` | `/ajustes?tab=usuarios` | Ajustes |
| `/tokens` | `/ajustes?tab=tokens` | Ajustes |
| `/account` | `/ajustes?tab=conta` | Ajustes |
| `/ajustes` (nova) | padrão: `conta` | Ajustes |
| `/confirmations` | **fica** (lista cheia, acessada por "Ver todas" no Início) | Início |
| `/confirmations/:id` | **fica** (link do agente) | Início |
| `/login`, `/setup`, `*` | ficam | — |

Os links internos que hoje apontam para rotas antigas devem ser atualizados para as novas, mas os redirecionamentos continuam por segurança (favoritos, mensagens do Telegram). Pontos conhecidos **[COD]**: `alertLink()` em `AlertsPage.tsx` (`/updates`, `/hosts`, `/`), `Layout.sectionRoot`, `ContainerPage` (`navigate('/')` ao remover → `/apps`), os `BackLink` de Apps/Stacks.

### 2.3 Estado na URL

| Parâmetro | Onde | Significado |
|---|---|---|
| `?sel=<nome>` | `/apps` | Painel aberto para o app/stack `<nome>` |
| `?ct=<nome>` | `/apps` | Painel aberto para um container avulso |
| `?filtro=` | `/apps` | `todos` (padrão) · `atencao` · `parados` · `atualizacao` |
| `?q=` | `/apps` | Busca por nome/imagem/stack |
| `?tab=`, `&sub=` | `/servidor`, `/atividade`, `/ajustes`, páginas de detalhe | Aba (já é o padrão do código atual) |

Fechar o painel remove `sel`/`ct` com `replace`. Abrir o painel usa `push` (o botão voltar do navegador fecha o painel antes de sair da lista).

### 2.4 Marca e nome

Produto: **Zelador**. `<title>`: "Zelador". Frase de apoio (login): "Quem cuida do seu servidor, sem fazer barulho."

Marca (símbolo "feixe"): ponto de luz com dois arcos que irradiam. Ladrilho de cantos contínuos.

```svg
<svg viewBox="0 0 32 32" aria-hidden="true">
  <rect width="32" height="32" rx="9" fill="#0B1220"/>
  <rect x=".5" y=".5" width="31" height="31" rx="8.5" fill="none" stroke="rgba(255,255,255,.10)"/>
  <circle cx="11" cy="21" r="3" fill="#FFB547"/>
  <path d="M11 13a8 8 0 0 1 8 8M11 8a13 13 0 0 1 13 13" fill="none" stroke="#FFB547" stroke-width="2.4" stroke-linecap="round"/>
</svg>
```

Usos: topo da ilha (28 px, decorativa), tela de login (56 px), favicon (`public/favicon.svg`, mesmo SVG), `theme-color`. Wordmark "Zelador" em 600, tracking −0.02em, ao lado da marca só no login e na tela de carregamento. O componente `Logo` de `Layout.tsx` é substituído por este.

---

## 3. Tokens

### 3.1 Como o tema é aplicado

- Atributo `data-tema="escuro|claro"` no `<html>`, **resolvido antes da pintura** por um script inline em `index.html` (lê `localStorage['zelador.tema']`: `escuro` | `claro` | `auto`; ausente = `escuro`; `auto` usa `matchMedia('(prefers-color-scheme: light)')` e escuta mudanças). Sem JS, vale o escuro.
- `color-scheme: dark` / `light` junto do atributo, para controles nativos, barras de rolagem e popups de `<select>`.
- `<meta name="theme-color">`: `#070C17` (escuro) / `#EEF1F6` (claro); o script atualiza a meta ao resolver o tema.
- Ao trocar de tema pelo usuário, não animar (evita salto de brilho); `transition: none` por 1 quadro no `<html>`.

### 3.2 Cores

Os **nomes das variáveis atuais ficam** (a Hera só troca valores) e entram variáveis novas. Detalhes de migração em 3.13.

#### 3.2.1 Valores

| Token | Escuro | Claro | Uso |
|---|---|---|---|
| `--bg` | `#070C17` | `#EEF1F6` | Fundo da página |
| `--bg-glow-1` | `rgba(255,181,71,.13)` | `rgba(255,181,71,.20)` | Brilho âmbar (900×520, topo-esquerda 30% −8%) |
| `--bg-glow-2` | `rgba(90,209,232,.10)` | `rgba(90,209,232,.16)` | Brilho ciano (900×600, canto inferior direito 95% 110%) |
| `--fg` | `#EAF0FA` | `#0E1626` | Texto principal |
| `--muted` | `#9AA7C0` | `#4A5873` | Texto secundário (D13) |
| `--faint` | `#6B7894` | `#7A869D` | **Só ícones/inativos (≥ 3:1). Nunca texto.** |
| `--line` | `rgba(255,255,255,.08)` | `rgba(14,22,38,.10)` | Divisores e arestas |
| `--control` | `rgba(255,255,255,.40)` | `rgba(14,22,38,.50)` | Borda de campo e botão secundário (≥ 3:1) |
| `--fill-1` | `rgba(255,255,255,.06)` | `rgba(14,22,38,.05)` | Item dentro de material (linhas, campos) |
| `--fill-2` | `rgba(255,255,255,.09)` | `rgba(14,22,38,.08)` | Hover, selo neutro |
| `--fill-3` | `rgba(255,255,255,.13)` | `rgba(14,22,38,.12)` | Pílula do segmentado. **Só com `--fg`** |
| `--accent` | `#FFB547` | `#7A4800` | Âmbar como **texto/ícone/foco** |
| `--accent-fill` | `#FFB547` | `#FFB547` | Âmbar como **fundo** (botão principal) |
| `--accent-fg` | `#1A1205` | `#1A1205` | Texto sobre `--accent-fill` |
| `--accent-soft` | `rgba(255,181,71,.16)` | `rgba(255,181,71,.26)` | Seleção suave, "Ver" |
| `--info` | `#5AD1E8` | `#0B6E85` | Ciano (informação) texto/ícone |
| `--ok` | `#4ADE80` | `#11743A` | Verde (texto/ícone) |
| `--warn` | `#FFB547` | `#7A4800` | Atenção (texto/ícone); mesmo valor de `--accent` |
| `--err` | `#FF6B6B` | `#B3202A` | Erro (texto/ícone) |
| `--ok-fill` · `--info-fill` · `--warn-fill` · `--err-fill` | `#4ADE80` · `#5AD1E8` · `#FFB547` · `#FF6B6B` | `#22A653` · `#18A5C4` · `#FFB547` · `#D93A44` | Pontos, brilhos, botão perigo |
| `--ok-soft` · `--info-soft` · `--warn-soft` · `--err-soft` | cor-fill a **.14** | cor-fill a **.14** | Fundo de selo/aviso |
| `--on-err-fill` | `#1A0505` | `#FFFFFF` | Texto sobre botão perigo |
| `--code-bg` · `--code-fg` | `#0A0F1B` · `#D8DEE9` | `#0F1420` · `#D8DEE9` | Logs, terminal, compose (superfície escura nos dois temas) |
| `--chart-1` · `-2` · `-3` | `#FFB547` · `#5AD1E8` · `#A78BFA` | `#B36A00` · `#0B6E85` · `#6D4FD1` | Séries de gráfico. Não usar as cores de estado em séries |
| `--scrim` | `rgba(2,5,12,.55)` | `rgba(14,22,38,.38)` | Fundo atrás de modal/sheet |

Sintaxe e diff do editor (`--syn-*`, `--diff-*`): mantêm os valores atuais; no escuro, reutilizar `--code-bg` como fundo.

#### 3.2.2 Regra de escassez do âmbar e distinção entre "seleção" e "atenção"

Âmbar aparece **somente** em: item de navegação ativo, botão principal, anel de foco, ponto/contagem "Precisa de você", botões "Ver/Revisar/Atualizar" dessas notificações, estado "atenção" e o feixe do radar. Para não confundir seleção com alerta:

- **Seleção** = fundo `--accent-soft` + anel interno 1 px `rgba(255,181,71,.25)`. **Sem brilho.**
- **Atenção** = brilho externo (`--glow-warn`) + **palavra** ("atenção", "reiniciando"…). Só estado tem brilho.
- Cor nunca sozinha: todo estado exibe palavra; o ponto colorido é complemento.

#### 3.2.3 Estados do produto → cor

| Estado | Cor | Palavra | Quando |
|---|---|---|---|
| ok | `--ok` | "no ar" | todos os containers rodando (`running === total > 0`) |
| atenção | `--warn` | "atenção", "parcial 2/4", "reiniciando", "pausado" | alerta de atenção, saúde ruim, parcial, reiniciando |
| erro | `--err` | "parado com erro", "falhou", "com falha" | alerta crítico, deploy falhou |
| ocupado | `--info` | "na fila", "construindo", "iniciando" | deploy em andamento (`isDeployBusy`) |
| neutro | `--faint` | "parado" | parado **sem alerta** (parada intencional não acende vermelho) |

### 3.3 Contraste medido [CALC]

Superfícies calculadas por composição sobre o fundo: escuro regular `#101829` (com brilho âmbar `#1C202B`), grosso `#19233A`; claro regular `#FAFBFC`.

| Par | Razão | Resultado |
|---|---|---|
| `--fg` sobre material regular / com brilho / grosso / fill-1 (escuro) | 15,5 / 14,2 / 13,7 / 13,2 | ✓ |
| `--muted` `#9AA7C0` sobre regular / grosso / grosso+fill-1 / grosso+fill-2 (escuro) | 7,3 / 6,5 / 5,4 / 4,9 | ✓ |
| `--muted` sobre grosso+fill-3 (escuro) | 4,3 | ✗ por isso **fill-3 só leva `--fg`** |
| `#8E9BB5` (prévia) sobre grosso+fill-2 | 4,25 | ✗ motivo de D13 |
| `--faint` escuro sobre regular / fill-1 | 4,0 / 3,4 | só ícone (≥ 3:1) ✓ |
| Âmbar, ciano, verde sobre regular+brilho (escuro) | 9,3 / 9,1 / 9,3 | ✓ |
| Vermelho `#FF6B6B` sobre regular+brilho / grosso | 5,9 / 5,6 | ✓ |
| `--err` sobre `--err-soft` .14 grosso | 4,6 | ✓ (limite) |
| `--accent-fg` `#1A1205` sobre `--accent-fill` | 10,6 | ✓ |
| `--on-err-fill` `#1A0505` sobre `#FF6B6B` (escuro) | 7,1 | ✓ |
| Âmbar sobre `--accent-soft` (escuro) | 6,4–7,3 | ✓ |
| Borda de campo `--control` escuro (.40 sobre regular) | 3,8 | ✓ (≥ 3:1) |
| `--fg` / `--muted` sobre regular (claro) | 17,5 / 6,9 | ✓ |
| `--muted` claro sobre fill .05 / .08 / .12 | 6,3 / 5,9 / 5,4 | ✓ |
| `--accent` claro `#7A4800` sobre regular / fundo | 7,4 / 6,7 | ✓ |
| `--info` claro `#0B6E85`, `--ok` claro `#11743A` sobre regular | 5,7 / 5,7 | ✓ |
| `--err` claro `#B3202A` sobre regular / fundo | 6,4 / 5,9 | ✓ |
| `--ok`, `--info` claro sobre os `-soft` .12 | 4,8 / 4,8 | ✓ |
| Branco sobre botão perigo claro `#B3202A` | 6,7 | ✓ |
| Borda de campo claro (`--control` .50 sobre regular) | 3,4 | ✓ |
| Texto de código `#D8DEE9` sobre `#0A0F1B` | 14,2 | ✓ |
| Foco âmbar `#FFB547` sobre `#070C17` (escuro) | 11,1 | ✓ ≥ 3:1 |
| Foco claro `#7A4800` sobre regular | 7,4 | ✓ ≥ 3:1 |
| Fallback sólido escuro `#121B2E`: `--fg` / `--muted` | 15,0 / 7,1 | ✓ |
| Fallback sólido claro `#F7F9FC`: `--fg` / `--muted` | 17,1 / 6,8 | ✓ |
| Alto contraste: muted `#B4BFD4` sobre `#121B2E` · `#2E3A52` sobre `#F7F9FC` | 9,3 · 10,8 | ✓ |

**Não medi** o contraste de cada combinação sobre o brilho de fundo em todas as posições do gradiente; medi o pior caso (centro do brilho âmbar). Conferir visualmente no navegador (seção 11.3).

### 3.4 Materiais

Três pesos. **Vidro com blur** só nas camadas que sobrepõem conteúdo (D10); **superfície** (sem blur) nos cartões e grupos. Nunca empilhar dois materiais com blur; dentro de um material, itens usam `--fill-1/2` (sem blur).

| Material | Onde | Escuro | Claro |
|---|---|---|---|
| `--mat-surface` | cartões, grupos, tabelas | `rgba(22,31,52,.62)`, sem blur | `rgba(255,255,255,.72)`, sem blur |
| `--mat-thin` | pílulas da barra superior, segmentado, tooltip | `rgba(22,31,52,.50)` + `blur(16px) saturate(160%)` | `rgba(255,255,255,.60)` + `blur(16px) saturate(170%)` |
| `--mat-regular` | ilha de navegação, barra inferior, popovers | `rgba(22,31,52,.62)` + `blur(28px) saturate(160%)` | `rgba(255,255,255,.72)` + `blur(28px) saturate(170%)` |
| `--mat-thick` | painel de detalhe, sheet, modal, ⌘K, toast | `rgba(30,42,68,.78)` + `blur(40px) saturate(170%)` | `rgba(255,255,255,.86)` + `blur(40px) saturate(170%)` |
| `--mat-solid` | fallback (transparência reduzida) | `#121B2E` (grosso: `#162038`) | `#F7F9FC` (grosso: `#FFFFFF`) |

Aresta de luz (todos): `inset 0 1px 0 rgba(255,255,255,.08)` no escuro; no claro `inset 0 1px 0 rgba(255,255,255,.9)` mais `0 0 0 1px var(--line)`.

Texto sobre material: se for `--muted` com ≤ 12 px, usar peso 500 e `letter-spacing: .005em` (vibrância; apple-design §12).

Fundo da página (estático, **não animar**): elemento `position: fixed; inset: 0; z-index: -1; pointer-events: none` com

```css
background:
  radial-gradient(900px 520px at 30% -8%, var(--bg-glow-1), transparent 60%),
  radial-gradient(900px 600px at 95% 110%, var(--bg-glow-2), transparent 60%),
  var(--bg);
```

Não usar `background-attachment: fixed` no `body` (repinta ao rolar em alguns navegadores).

### 3.5 Raios

`--r-xs: 6px` (chip/origem) · `--r-sm: 10px` (item dentro de material) · `--r-md: 12px` (botão, campo, segmentado) · `--r-lg: 16px` (notificação, popover) · `--r-xl: 18px` (cartão de app) · `--r-2xl: 22px` (cartão grande, radar, modal) · `--r-dock: 24px` (ilha) · `--r-sheet: 26px` (painel, sheet) · `--r-pill: 999px`.

### 3.6 Sombras e brilhos

```css
--sh-1: inset 0 1px 0 rgba(255,255,255,.08), 0 14px 40px rgba(0,0,0,.40);   /* cartão (escuro) */
--sh-2: inset 0 1px 0 rgba(255,255,255,.08), 0 20px 50px rgba(0,0,0,.45);   /* flutuante: ilha, painel */
--sh-3: inset 0 1px 0 rgba(255,255,255,.10), 0 30px 80px rgba(0,0,0,.55);   /* modal, ⌘K */
/* claro: --sh-1: 0 0 0 1px var(--line), 0 10px 30px rgba(14,22,38,.08); --sh-2: …12/.12; --sh-3: …16/.18 */
--glow-ok:   0 0 0 1px rgba(74,222,128,.10);                                  /* repouso: quase nada */
--glow-warn: 0 0 0 1px rgba(255,181,71,.35), 0 0 32px rgba(255,181,71,.18);
--glow-err:  0 0 0 1px rgba(255,107,107,.40), 0 0 32px rgba(255,107,107,.18);
--glow-info: 0 0 0 1px rgba(90,209,232,.30), 0 0 28px rgba(90,209,232,.14);
```

No claro, os brilhos usam as cores `-fill` com metade da intensidade. Brilho só em **estado** (3.2.2). Cartão: `box-shadow: var(--sh-1), var(--glow-*)`.

### 3.7 Espaço, layout, alvos

- Base **4 px**: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 56. Entre grupos 24; dentro de cartão 16–20; entre cartões 12.
- Largura máxima do conteúdo: 1240 px, centrada na área à direita da ilha.
- Alvo de toque: **44 × 44 px** em `(pointer: coarse)`; no mouse, 36 px de altura é o mínimo (botões md) e 32 px para `sm` em tabelas densas. Se o visual for menor, aumentar a área clicável com padding ou pseudo-elemento.
- Pontos de quebra: **mobile < 768**, **tablet 768–1279**, **desktop ≥ 1280**.
- Densidade: uma só (confortável). Tabelas com linhas de 44 px.

### 3.8 Tipografia

Fonte: `system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif` (sem fonte nova). Mono: `ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace`. Pesos: 400, 500, 600, 700. `font-optical-sizing: auto`. Números em métricas/tabelas: `font-variant-numeric: tabular-nums`. **Sem caixa alta** e sem `letter-spacing` fixo (corrige `uppercase tracking-wide` de hoje).

| Papel | Tamanho/entrelinha | Peso | Tracking | Uso |
|---|---|---|---|---|
| Display | 34/38 (mobile 28/32) | 700 | −0.03em | h1 do Início (a frase do farol) |
| Título grande | 28/34 (mobile 24/30) | 600 | −0.02em | h1 das demais páginas |
| Título | 20/25 | 600 | −0.015em | Título do painel/modal, seção grande |
| Subtítulo | 15/20 | 600 | −0.005em | Cabeçalho de cartão, título de seção |
| Corpo | 14/20 | 400 | 0 | Texto corrido, linhas de lista |
| Apoio | 13/18 | 400/500 | 0 | Rótulos de campo (500), descrições |
| Nota | 12/16 | 400/500 | +0.005em | Metadados, datas, legendas |
| Legenda | 11/14 | 500 | +0.01em | Selos, kbd, contagens. **Mínimo do sistema: 11 px** |
| Mono | 12.5/18 | 400 | 0 | Nomes de container, imagens, portas, caminhos, hashes |
| Métrica | 20/24 (grande: 30/34) | 600 | −0.02em | Números do radar, cartões de métrica |

Regras: nome de **app** em sans 600; **identificadores técnicos** (container, imagem, porta, caminho, commit) em mono. Tamanhos em `rem` (raiz 14 px = 1rem) para respeitar o tamanho de texto do navegador. Em tela < 768, campos de formulário **16 px** (evita zoom do iOS; hoje `.input` é 14 px **[COD]**).

### 3.9 Ícones

Traço, grade 24, `stroke-width: 1.7`, cantos e pontas redondos, `currentColor`. Tamanhos: 22 px (navegação), 18 px (botões e linhas), 16 px (inline em texto), 14 px (selos). Os 6 ícones de navegação são os da prévia (`b2-farol-preview.html`, `<nav class="dock">`): Início = círculo com raios (luz), Apps = 4 quadrados, Arquivos = pasta, Servidor = dois racks, Atividade = linha de pulso, Ajustes = engrenagem. Os demais ícones atuais de `Layout.tsx` (`NAV`) passam para `stroke-width 1.7`. Emoji não: o `🔒` de "protegido" vira o ícone de cadeado (18 px, `aria-label="Container protegido"`).

### 3.10 Movimento

```css
--ease-out:    cubic-bezier(0.23, 1, 0.32, 1);    /* entradas, feedback */
--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);   /* movimento em tela (varredura do radar) */
--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);    /* sheet, painel, pílula deslizante */
--dur-press: 120ms;  --dur-hover: 120ms;  --dur-pop: 180ms;
--dur-modal: 220ms;  --dur-sheet: 320ms;  --dur-page: 150ms;
```

**Matriz de decisão** (frequência → animação):

| Evento | Movimento | Duração / curva | Só anima |
|---|---|---|---|
| Pressionar botão, cartão, item da ilha | `scale(.97)` (cartão `.98`, ícone da ilha `.94`) | 120 ms `--ease-out`, **no pointer-down** | transform |
| Hover (só `(hover:hover) and (pointer:fine)`) | muda fundo/anel; **sem deslocar** | 120 ms `ease` | cor, opacidade |
| Popover/menu/seletor de servidor | nasce do gatilho: `scale(.96)→1` + `opacity`, `transform-origin` no gatilho | 180 ms `--ease-out`; saída 120 ms | transform, opacidade |
| Tooltip | `scale(.97)→1` + opacidade, atraso 400 ms; depois do primeiro aberto, os vizinhos abrem sem atraso e sem animação | 125 ms | transform, opacidade |
| Modal | `opacity 0→1` + `scale(.96→1)`, origem no centro; o conteúdo atrás recua `scale(.985)` + `--scrim` | entrada 220 ms `--ease-out`; **saída 150 ms** | transform, opacidade |
| Painel lateral (desktop) | entra por `translateX(24px)→0` + opacidade; **sai pelo mesmo caminho** | entrada 260 ms `--ease-drawer`; saída 200 ms | transform, opacidade |
| Sheet (celular) | sobe de baixo; sai por baixo; arrastável | 320 ms `--ease-drawer`; ver 5.8 | transform |
| Toast | entra por baixo (`translateY(12px)→0` + opacidade), sai por baixo | 280 ms `--ease-drawer`; saída 180 ms | transform, opacidade |
| Pílula do segmentado / sublinhado das abas / item ativo da ilha | desliza entre opções | 240 ms `--ease-drawer`, sem bounce | transform |
| Troca de página | View Transitions API: cross-fade, **sem slide** | 150 ms | opacidade |
| Lista na **primeira** carga | opacidade + `translateY(6px)→0`, **stagger 40 ms**, no máximo 8 itens (teto 320 ms) | 220 ms `--ease-out` | transform, opacidade |
| Mudança de estado de um app/container | cor do anel/brilho transiciona 400 ms; **um** anel que expande `scale(1→1.06)` e some, **uma vez** | 700 ms `--ease-out` | transform, opacidade (+ `box-shadow` por transição de cor, evento raro) |
| Varredura do radar | gira 360° **uma vez** quando surge alerta novo (aba visível) e volta a apontar para o servidor selecionado | 1400 ms `--ease-in-out` | transform |
| Barra de validade da confirmação | `scaleX` de 1 a 0 em tempo real, `linear` | restante até expirar | transform |
| **⌘K, setas, Esc, atalhos de teclado** | **nenhuma animação** (abre, fecha e move na hora) | 0 | — |
| Atualização por polling | **nenhuma** (nada pisca nem rola quando um número muda) | 0 | — |
| Spinner | 12 hastes com opacidade em degraus, 1 volta/s, 14 px. Nada de `animate-pulse` em loop; carregamento de lista usa **esqueleto estático** | `steps(12)` | opacidade |

Regras gerais (emil-design-eng + apple-design):

- Nada começa de `scale(0)`; mínimo `.95` com opacidade.
- Sem `ease-in` em UI. Entrada e saída pelo **mesmo caminho**.
- Gestos (sheet, toast): rastrear 1:1 com `pointer events` + `setPointerCapture`, guardar a posição do ponteiro ao pegar, e **continuar da posição viva** se o gesto for interrompido (5.8). Transições CSS para o que não é gesto.
- Nada de `transition: all`; listar propriedades.
- Animar só `transform` e `opacity`, salvo a exceção de cor de estado acima.
- Nenhum fundo em movimento, nenhuma oscilação lenta em loop (apple-design §14).

### 3.11 Camadas (`z-index`)

fundo −1 · conteúdo 0 · barra superior 20 · ilha e barra inferior 30 · painel lateral 40 · scrim de sheet 50 · modal/sheet 60 · toast 70 · ⌘K 80 · tooltip 90.

### 3.12 Preferências do usuário

Implementar **todas** no CSS global (blocos de referência):

```css
@media (prefers-reduced-motion: reduce) {
  * { scroll-behavior: auto !important; }
  /* nada de scale/translate/rotate/stagger/varredura; só opacidade e cor, curtas */
  .motion-transform { transform: none !important; }
  :root { --dur-pop: 120ms; --dur-modal: 150ms; --dur-sheet: 180ms; }
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation-duration: 120ms; }
}
@media (prefers-reduced-transparency: reduce) {
  :root { --mat-surface: var(--mat-solid); --mat-thin: var(--mat-solid); --mat-regular: var(--mat-solid); --mat-thick: var(--mat-solid-thick); }
  .glass { backdrop-filter: none !important; }
}
@media (prefers-contrast: more) {
  :root { --muted: #B4BFD4; --line: rgba(255,255,255,.35); --control: rgba(255,255,255,.65); }
  :root[data-tema="claro"] { --muted: #2E3A52; --line: rgba(14,22,38,.45); --control: rgba(14,22,38,.70); }
  /* materiais sólidos + borda definida; brilho vira borda sólida de 2px na cor do estado */
}
@media (forced-colors: active) {
  .glass, .card { border: 1px solid CanvasText; }
  /* foco por outline (já é), nunca por box-shadow */
}
```

Com movimento reduzido: a varredura do radar vira um pulso de opacidade (.28→.5→.28, 400 ms); o sheet aparece com fade (arrastar continua funcionando, que é movimento do usuário); o toast e o painel entram só com fade; o stagger some; o spinner continua (é progresso funcional).

### 3.13 Migração dos tokens atuais (para a Hera)

Os nomes de `index.css` **[COD]** ficam; os valores mudam conforme 3.2. Atenção às diferenças de semântica:

| Hoje | Passa a ser | Mudança de código |
|---|---|---|
| `--bg` | idem | |
| `--surface` | `--mat-surface` | classes `bg-surface` continuam, agora translúcidas |
| `--surface-2` / `--surface-3` | `--fill-1` / `--fill-2` | |
| `--border` (`line`) | `--line` | |
| `--accent` | âmbar **como texto** (`#FFB547` escuro / `#7A4800` claro) | `.btn-primary` e `bg-accent` usados como **fundo** passam a `--accent-fill` + `--accent-fg` |
| `--accent-soft` | idem (valores novos) | |
| `--ok/--warn/--err/--info` | cor **de texto** (ink) por tema | pontos, brilhos e fundos sólidos usam `--*-fill` |
| `--overlay` | `--scrim` | |
| `--shadow` | `--sh-1` | |
| — | novos: `--fill-*`, `--control`, `--mat-*`, `--glow-*`, `--sh-*`, `--chart-*`, `--r-*`, durações | |

Padrões a procurar e trocar: `uppercase tracking-wide` (títulos de seção), `animate-pulse`/`animate-spin`, `🔒`, `border-l-4` nos toasts, `bg-surface/90 border-b` no header, `<select>` do header, `Tabs` sem navegação por setas, `Dialog` sem retorno de foco.

---

## 4. Estrutura da página (shell)

### 4.1 Desktop (≥ 768)

```
┌ ilha ┐  [● meu-homelab ▾]                         [Buscar ou agir  ⌘K] (AV)
│ (marca)│
│  ◐ Início                                   ┌─ conteúdo (máx. 1240) ──────────┐ ┌ painel ┐
│  ▦ Apps                                     │ h1 · ações                      │ │ 360 px │
│  ▭ Arquivos                                 │ ...                             │ │ (≥1280 │
│  ▤ Servidor                                 └─────────────────────────────────┘ │  empurra)
│  ∿ Atividade
│  ─
│  ⚙ Ajustes
└────────┘
```

- **Ilha**: `position: fixed; left: 18px; top: 50%; transform: translateY(-50%)`; `max-height: calc(100dvh - 36px)`; rola se faltar altura.
- **Conteúdo**: `padding: 20px 20px 40px 104px` (18 + 68 da ilha + 18 de respiro). Com painel aberto em ≥ 1280: `padding-right: 20 + 360 + 20 = 400px` (reflow imediato; os cartões usam `auto-fill`, ver 6.2).
- **Barra superior** (dentro da coluna de conteúdo, `sticky; top: 0; z-index: 20`): à esquerda o seletor de servidor, à direita o gatilho do ⌘K e o avatar. Altura 36 + 18 de margem. **Efeito de borda de rolagem**: uma camada `::before` de 72 px com `backdrop-filter: blur(20px)` e `mask-image: linear-gradient(#000 40%, transparent)`, `opacity: 0` até a página rolar mais de 4 px (transição de opacidade 150 ms). Sem divisor de 1 px.
- **Avisos de servidor** (offline, último contato falhou): faixa tipo pílula logo abaixo da barra, `--err-soft`/`--warn-soft`, ícone + texto, `role="status"` (igual hoje, nova aparência).

### 4.2 Celular (< 768)

```
┌────────────────────────────┐ safe-area-top
│ (marca) [● meu-homelab ▾] 🔍 (AV)│  barra superior 56 px, material regular, sticky
├────────────────────────────┤
│ conteúdo (padding 16)      │
│                            │
├────────────────────────────┤
│ ◐Início ▦Apps ▭Arq ▤Serv ∿Ativ │  barra inferior flutuante
└────────────────────────────┘ safe-area-bottom
```

- Barra inferior: `position: fixed; left: 12px; right: 12px; bottom: calc(10px + env(safe-area-inset-bottom)); height: 64px; border-radius: 26px; material regular`. Itens com ícone 22 + rótulo 11 px/500, cada um com alvo ≥ 44 × 56 px. Ativo: ícone e rótulo em `--accent`, fundo `--accent-soft`. Ponto "precisa de você" no Início.
- Conteúdo: `padding-bottom: calc(64px + 10px + env(safe-area-inset-bottom) + 24px)`.
- Barra superior: `padding-top: env(safe-area-inset-top)`. Cabeçalho do avatar abre um menu (Ajustes · Sair).
- `index.html` hoje tem só `width=device-width, initial-scale=1.0` e `color-scheme` **[COD]**. **Acrescentar** `viewport-fit=cover, interactive-widget=resizes-content` ao viewport (sem `maximum-scale`/`user-scalable=no`), `<meta name="theme-color">` (3.1) e trocar `<title>` para "Zelador". Sem `viewport-fit=cover`, os valores de `env(safe-area-inset-*)` são 0.

### 4.3 Rolagem e viewport

- Alturas de tela cheia em `dvh` (`100dvh`), nunca `100vh`.
- `html { overscroll-behavior: none; -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }`. Rolagens internas (painel, sheet, listas, logs): `overscroll-behavior: contain`.
- Controles (`button`, `[role=button]`, abas, chips): `user-select: none; -webkit-touch-callout: none; touch-action: manipulation`. Texto de conteúdo continua selecionável.
- O "recuo" do conteúdo atrás de modal/sheet (`scale(.985)`) vale para o **wrapper do conteúdo**, nunca para `#root` (um `transform` no ancestral quebraria o `position: fixed` da ilha e da barra).

---

## 5. Componentes

Padrão de cada item: anatomia, tamanhos, estados, movimento, acessibilidade, celular. Estados comuns: repouso, hover (só mouse), pressionado, foco visível, desabilitado, carregando, erro.

### 5.1 Ilha de navegação (desktop/tablet) e barra inferior (celular)

- **Ilha**: material regular, `--r-dock`, `padding: 10px`, `gap: 6px`, `--sh-2`. Itens 48 × 48, `--r-md`+2 (14 px). Marca decorativa de 28 px no topo, separada por 8 px; divisor `hr` de 1 px (`--line`) antes de Ajustes.
- **Item**: ícone 22 px `--muted`. **Ativo**: fundo `--accent-soft`, ícone `--accent`, anel interno `rgba(255,181,71,.25)`, `aria-current="page"`. O fundo ativo é uma pílula **única** que desliza (240 ms `--ease-drawer`) entre itens por `translateY`. Hover (mouse): `--fill-1` e ícone `--fg`. Pressionado: `scale(.94)`.
- **Ponto "precisa de você"** (só no Início): 10 px, anel de 2 px da cor do material, canto superior direito (6/6). Cor: vermelho se houver alerta crítico ou servidor offline; âmbar se houver atenção ou confirmação pendente; ausente se só houver informação (atualizações). `aria-label` composto só com as partes > 0, mantendo as frases atuais: `"2 alertas disparando"`, `"1 confirmações pendentes"` → usar singular/plural correto (`1 confirmação pendente`); o e2e confere `/alertas disparando/` **[COD]**.
- **Tooltip**: à direita do item, material fino, 12 px/500, `aria-hidden` (o nome vem do `aria-label` do link). Aparece no foco por teclado sem atraso.
- **Itens escondidos por permissão** somem (igual hoje). Se sobrar só Início e Ajustes, a ilha continua.
- **Barra inferior (celular)**: 5 itens, mesmas regras de ativo e ponto; sem tooltip; rótulo sempre visível. Ao abrir o teclado virtual a barra some (`interactive-widget` + esconder se a altura útil < 400 px).
- Teclado: Tab percorre; Enter ativa; sem atalhos numéricos (evita colisão com leitor de tela).

### 5.2 Barra superior

- **Pílulas** em material fino, altura 36 (44 em toque), `--r-pill`, `padding: 7px 12px`.
- **Gatilho do ⌘K**: texto "Buscar ou agir" (`--muted`, 12.5 px) + `<kbd>` (`--fill-2`, `--r-xs`, `⌘K` no Mac, `Ctrl K` nos demais; detectar por `navigator.userAgentData?.platform ?? navigator.platform`). É um `<button>` com `aria-keyshortcuts="Control+K Meta+K"`. No celular vira botão de ícone (lupa, 44 × 44).
- **Avatar**: círculo 36 px (44 em toque) com iniciais do usuário (`me.username`), `--fill-2`. Abre popover: nome, papel (`ROLE_LABELS`), "Minha conta" (→ `/ajustes?tab=conta`), "Ajustes" (só celular, → `/ajustes`), "Sair" (mantém o botão com nome acessível "Sair").

### 5.3 Seletor de servidor

- **Com 1 servidor** (`hosts.length ≤ 1`): pílula **não interativa** (`<div role="group" aria-label="Servidor">`, sem chevron): ponto de status + `host.data?.hostname ?? "servidor local"` (como hoje). Sem tooltip de ação.
- **Com 2+**: botão-pílula `● meu-homelab ▾` (`aria-haspopup="listbox"`, `aria-expanded`). Abre popover (celular: sheet) com a lista; cada linha: ponto de status (`--*-fill` + brilho de 8 px), nome, "(este)" se `local`, "offline" se `status==='offline'`, contagem de alertas `firingAlerts` se > 0 (selo âmbar "2 alertas"). Selecionada: `aria-selected`, fundo `--accent-soft`. Teclado: ↑/↓, Home/End, digitar para buscar, Enter seleciona, Esc fecha e devolve o foco.
- Ao selecionar: `switchHost` igual hoje (`setHostId`, e voltar à raiz da seção se estiver numa página de detalhe), conteúdo remontado por `key={hostId}` (nada de estado vaza entre servidores). O popover fecha na hora.
- Estados: **offline** → ponto vermelho + faixa de aviso; **carregando** (`hosts.isPending`) → pílula esqueleto; **erro** ao listar → mantém o servidor atual e mostra `ErroRegiao` compacto dentro do popover.

### 5.4 ⌘K (paleta de comandos)

- **Abre** com `⌘K`/`Ctrl+K` (também clicando no gatilho). Fecha com Esc, clique fora ou executando um item. **Sem animação** (3.10). Ignorado enquanto há modal aberto ou foco em campo de edição de código (CodeMirror/xterm: não capturar `Ctrl+K`).
- **Visual**: material grosso, `--r-2xl`, largura 560 (máx. `100vw − 32px`), posicionado a 15% do topo, `--sh-3`, scrim `--scrim`. Campo no topo (sem borda, 17 px, ícone de lupa), lista abaixo (máx. 8 linhas visíveis, rolável), rodapé com dicas (`↑↓ navegar · ↵ abrir · esc fechar`). No celular: sheet de altura total com o campo no topo.
- **Grupos e fontes** (somente o que a pessoa pode ver, mesma lógica de `visible`):
  1. **Ir para**: as 6 seções e as abas de Servidor/Atividade/Ajustes permitidas (ex.: "Servidor › Espaço").
  2. **Apps e containers**: nomes de `apps.list`, `stacks.list` e `containers.list` **já em cache** (nunca dispara requisição nova só por abrir). Enter abre `/apps?sel=<nome>`; ⌥Enter/Shift+Enter abre a página completa.
  3. **Ações** (só as que já existem como operação): "Novo app" (`stacks.write`), "Importar projeto" (`stacks.write`), "Enviar arquivos" (`files.write`), "Ver alertas", "Trocar de servidor › <nome>", "Sair". Qualquer ação perigosa **abre a confirmação padrão**; o ⌘K nunca executa direto.
  4. **Servidores**: trocar de servidor.
- **Busca**: por prefixo e subsequência no nome (sem acento, minúsculas); ordem: correspondência exata → prefixo → subsequência; vazio mostra "Recentes" (últimos 5 itens executados, só em memória, `sessionStorage`) e as seções.
- **Acessibilidade**: padrão combobox: `role="combobox"` no campo com `aria-controls`, `aria-expanded`, `aria-activedescendant`; lista `role="listbox"`, linhas `role="option"`; grupos com `role="group"` + `aria-labelledby`. Foco devolvido ao gatilho ao fechar.
- **Estados**: sem resultado → "Nada encontrado para “…”. Tente o nome de um app ou uma seção."; carregando só mostra o que está em cache (sem spinner); sem permissão → o grupo não aparece.

### 5.5 Farol (radar do Início)

Cartão grande (`--r-2xl`, material surface, `overflow: hidden`, altura 260; mobile 200, ver 9), grid 2 colunas com as notificações (5.6) em ≥ 1024.

**Anatomia (da prévia):**
- Título h1 (Display) + subtítulo (`--muted`) no canto superior esquerdo.
- Círculo de anéis: 420 × 420 px, posicionado `right: -60px; bottom: -140px`, aro de 1 px `rgba(255,255,255,.06)` e disco suave de 70 px `rgba(255,255,255,.015)` (claro: `rgba(14,22,38,…)`); centro **C = (largura − 150, altura − 70)**.
- **Feixe**: cunha cônica de 28° (`conic-gradient`, âmbar `.28` → 0) que **aponta para o servidor selecionado**. Estático.
- **Nós** (servidores): círculos de 12 px com halo, rótulo de 11 px à direita.
- **Estatísticas** na base à esquerda: Métrica (20 px) + legenda 11 px: **CPU**, **Memória**, **Disco** (maior uso entre as montagens), **Carga** (D2). Sem `metrics.read` → a linha some e o subtítulo não cita números.

**Frase (h1) e subtítulo** — por regra, em ordem:

| Condição | h1 | Subtítulo |
|---|---|---|
| servidor selecionado offline | "Servidor fora do ar" | "{nome} não responde desde {tempo relativo}" |
| ≥ 1 item crítico (alerta `critical` ou servidor offline) | "Precisa de atenção" | "{n} {coisa/coisas} {precisa/precisam} de você · {r} de {t} apps no ar" |
| ≥ 1 item não crítico (atenção ou confirmação) | "Quase tudo em ordem" | idem |
| nenhum item (informação não conta) | "Tudo em ordem" | "{r} de {t} apps no ar" (se `t = 0`: "Nenhum app ainda") |

Pluralização sempre por função (`plural(n, 'coisa', 'coisas')`), **nunca "(s)"**. "Apps no ar" = apps no estado ok (3.2.3) sobre o total da lista unificada.

**Nós e regra para 1 servidor:**
- **1 servidor** (o caso comum): um único nó de **16 px** no **centro C**, com um aro fino de 1 px a 28 px; rótulo = hostname; o feixe aponta para ele (ângulo −40°). Os anéis continuam como moldura. Não há mais nada: sem nós fantasmas, sem texto "só 1 servidor" no radar.
- **N ≥ 2**: o servidor selecionado ocupa o ponto de maior destaque; os demais distribuem-se nos **slots** abaixo, em ordem alfabética do nome. Ângulos medidos a partir da direita, anti-horário positivo; coordenadas `C + r·(cos θ, −sin θ)`.

| Slot | Raio (px) | Ângulo (°) |
|---|---|---|
| 1 | 66 | 90 |
| 2 | 70 | 12 |
| 3 | 93 | 172 |
| 4 | 118 | 125 |
| 5 | 118 | 55 |
| 6 | 135 | 160 |
| 7 | 100 | 30 |
| 8 | 128 | 100 |

  Mais de 8 → mostrar 8 e um chip "+N" (botão que abre o seletor de servidor). A posição **não significa distância**; só organiza.
- **Cor do nó** (dado de `HostSummary`): `online` e `firingAlerts == 0` → `--ok-fill`; `online` e `firingAlerts > 0` → `--warn-fill` com halo; `offline` → `--err-fill`; `unknown` → `--faint`. Rótulo: nome, mais ` · {n} alerta(s)` quando houver. O rótulo do servidor selecionado fica em `--fg`, os demais em `--muted`. **Não mostrar disco % nem outro dado de servidores não selecionados**: não existe em `HostSummary`.
- Cada nó é um `<button>` (alvo ≥ 44 px) que **seleciona o servidor** (mesma ação do seletor). Nome acessível: `"{nome}, {status}{, N alertas}"`.
- **Movimento**: varredura única de 1400 ms (3.10) quando o número de itens críticos/de atenção **aumenta** entre duas leituras com a aba visível (`document.visibilityState === 'visible'`); nunca em loop e nunca na primeira carga.

**Estados:** *carregando* → anéis e esqueletos estáticos (título 60%, subtítulo 40%, 4 blocos de métrica), sem feixe; *erro nas métricas* → o título continua pelos dados disponíveis e a linha de estatísticas é trocada por `ErroRegiao` compacto com "Tentar de novo"; *sem permissão* (`metrics.read` ausente) → sem estatísticas, sem alertas, frase por apps e confirmações; *offline* → ver `OfflineHost` (6.1).

**Acessibilidade:** o desenho é decorativo (`aria-hidden`) **exceto** os nós; um bloco `sr-only` repete a frase, o subtítulo e as estatísticas em texto.

### 5.6 Notificações "Precisa de você"

Cartão (`--r-2xl`, material surface) com título de seção "Precisa de você" (Subtítulo, `--muted`) e a lista. **É a única fonte de "pendências" do produto.**

**Fontes e ordem** (do mais urgente ao menos): 1) alertas `critical` e servidor offline; 2) **confirmações pendentes** (expiram em 15 min); 3) alertas `warning`; 4) informação (atualizações de imagem). Dentro do grupo, o mais antigo primeiro.

| Item | Fonte (hook atual) | Ícone/cor | Título | Subtítulo | Ação |
|---|---|---|---|---|---|
| Alerta | `alerts.list` (`firing`, exceto regra `image_update`) **[COD]** | `!` vermelho (crítico) ou âmbar (atenção) | `a.message` | `desde {relativeTime(firstSeen)}` · `RULE_LABELS[rule]` | `alertLink(a)`; rótulo "Ver" |
| Confirmação | `usePendingConfirmations` | `✓` âmbar | `c.title` | `c.target` · `c.summary[0]` · `expira em m:ss` (âmbar nos últimos 60 s) | "Revisar" → `/confirmations/:id` |
| Atualização | `alerts.imageUpdates.updates` com `stack` | `↑` ciano | "N atualizações disponíveis" (singular quando 1) | primeiras 2 imagens `a → b` em mono | "Atualizar" → `/servidor?tab=atualizacoes` |

- **Linha**: altura mín. 60, material `--fill-1` (sem blur), `--r-lg`, ícone em ladrilho 34 px (`--r-sm`, fundo `*-soft`, glifo na cor), título 13.5/600, subtítulo 12 `--muted` (uma linha, reticências), botão à direita ("pílula" `--accent-soft`, texto `--accent`, 12/600, **alvo ≥ 44 px** com padding invisível).
- **Mais de 3 itens**: mostra 3 e, sob o terceiro, o "efeito de pilha" da prévia (uma faixa de 20 px com `opacity .55; scale .96`, decorativa) mais o botão de texto "Ver todas (N)" que expande a lista no lugar. Confirmações: link adicional "Ver todas as confirmações" → `/confirmations`.
- **Vazio** (nenhum item): ícone de verificação (ok), "Nada precisa de você agora." e uma linha de apoio "Os alertas e pedidos do agente aparecem aqui." Sem botão.
- **Carregando**: 3 linhas-esqueleto. **Erro**: `ErroRegiao` ("Não consegui ler os alertas") com "Tentar de novo"; as confirmações pendentes continuam aparecendo se carregaram.
- **Sem permissão**: sem `metrics.read` → só confirmações; sem nada → estado vazio com a frase "Você ainda não tem alertas neste servidor."
- **Acessibilidade:** `<section aria-labelledby>`; lista `<ul>`; ícone `aria-hidden`; severidade dita no texto ("crítico", "atenção") em `sr-only` antes do título.

### 5.7 Cartão de app (brilho de estado)

Elemento `<a href="/apps?sel=<nome>">` (um só link por cartão; **sem links aninhados**), `--r-xl`, material surface, `--sh-1` + glow do estado, `padding: 14px`, alvo inteiro clicável.

```
┌──────────────────────────────┐
│ [I]  immich                    │  ladrilho 28 (inicial) + nome (15/600)
│ [compose]  fotos.lab           │  origem (selo) + fonte/endereço (mono 11, truncado)
│ 4 de 4 containers     ● no ar  │  tabular-nums · estado (ponto + palavra)
└──────────────────────────────┘
```

- **Ladrilho**: 28 px, `--r-sm`, fundo `--fill-2`, **inicial do nome** em maiúscula (sem ícones inventados; o dado não tem categoria).
- **Origem** (selo `--r-xs`, `--fill-2`, 11 px): `imagem`, `git`, `pasta`, `compose`, `adotado`, `avulso` (de `SOURCE_LABELS`; `compose` tem `title="compose próprio"`).
- **Segunda informação** (mono 11 px, `--muted`, 1 linha): `sourceLabel` do app; para adotado/avulso, a imagem ou o primeiro endereço.
- **Linha de baixo**: esquerda `{running} de {total} containers`; direita estado (ponto 8 px com halo + palavra 11.5/600 na cor do estado). Em deploy ocupado, o estado vira "construindo/iniciando/na fila" (ciano) e aparece uma **barra indeterminada de 2 px** na base do cartão (deslizando só com `transform`).
- **Estados** (precedência, aplicar a primeira que casar):
  1. alerta `critical` em andamento cujo alvo é o app ou um container dele **ou** `lastDeployment.status === 'failed'` → **erro** (`--glow-err`, "falhou" / "parado com erro")
  2. container `unhealthy`, alerta `warning`, container `restarting`/`paused`, ou `0 < running < total` → **atenção** (`--glow-warn`, "reiniciando", "parcial 2/4", "atenção")
  3. deploy `queued|building|starting` → **ocupado** (`--glow-info`)
  4. `running === total && total > 0` → **ok** (`--glow-ok`, "no ar")
  5. `running === 0` sem alerta → **neutro** (sem brilho, "parado")
- **Selecionado** (`?sel`): `outline: 2px solid rgba(255,181,71,.6); outline-offset: 2px` e `aria-current="true"` (a seleção usa anel simples e não brilha, 3.2.2).
- **Mudança de estado** entre dois polls: o anel/brilho transiciona 400 ms e dispara **um** anel de pulso (3.10). Respeita movimento reduzido (só a transição de cor).
- **Interação**: pressionado `scale(.98)`; hover (mouse) clareia o anel; sem elevar. Foco visível padrão (5.13). Enter/Espaço abrem o painel.
- **Lista de cartões**: `display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px`.
- **Acessibilidade**: nome acessível = `"{nome}, {origem}, {estado}, {running} de {total} containers"`.

### 5.8 Painel de detalhe lateral (desktop/tablet) e sheet (celular)

**Comportamento por largura**

| Largura | Forma | Fundo |
|---|---|---|
| ≥ 1280 | painel fixo à direita, **empurra** o conteúdo | sem scrim (fluxo paralelo) |
| 768–1279 | painel flutuante à direita, **sobrepõe** | sem scrim; fecha com Esc ou clicando fora |
| < 768 | **sheet** modal de baixo | scrim + o conteúdo recua (4.3) |

**Painel**: `position: fixed; top: 20px; right: 20px; bottom: 20px; width: clamp(340px, 28vw, 400px)`, material grosso, `--r-sheet`, `--sh-2`, `padding: 20px`, rola por dentro (`overflow: auto; overscroll-behavior: contain`). `role="dialog"` com `aria-modal="false"`, `aria-labelledby` no título. Abrir move o foco para o título (`tabindex="-1"`); Esc e o botão Fechar (36 px; 44 em toque) fecham e devolvem o foco ao cartão de origem.

**Conteúdo (ordem)**:
1. Cabeçalho: eyebrow 11 px `--muted` ("App · compose", "Stack adotado", "Container avulso"), título (Título 22/27, **sans**), selo de estado.
2. **Estado** (linha chave–valor): palavra + `{running} de {total}`.
3. **Containers**: uma linha por container (`<ul>`; mesma estrutura de hoje: ponto de estado, link com o **nome exato** do container, saúde, `ContainerActions` compacto com Iniciar/Parar/Reiniciar/Remover). Isso preserva o contrato do e2e (5.13).
4. **Endereços**: links (`withRoutes`), `target="_blank" rel="noreferrer noopener"`; copiar com `CopyButton`.
5. **Último deploy** (só app do painel): status, `DeploymentMeta`.
6. **Recursos** (só se `can('metrics.read')` ou a permissão que a aba Recursos já usa, e há container rodando): CPU e memória por container pela **mesma operação** de `ResourcesTab` (`container.stats`), no máximo 6 containers, com polling de 5 s **só com o painel aberto**; "—" enquanto carrega.
7. **Ações** (grade 2 × 2, botões 44 px): `Abrir app` (principal, âmbar; usa o primeiro endereço; desabilitado sem endereço) · `Logs` · `Terminal` · **4º botão**: `Reiniciar` se o app tem **exatamente 1 container** (`container.restart` com o `ConfirmDialog` atual); senão `Redeploy` se é app do painel e `stacks.write` (`app.deploy`, igual hoje); senão `Compose` (link para `/stacks/:name`). Logs e Terminal respeitam `containerActionHints` (somem se sem permissão, desabilitam com o motivo no tooltip); com mais de 1 container abrem um menu para escolher o container.
8. Rodapé: **"Abrir página completa →"** (botão secundário largura total). Destino: app do painel → `/apps/:name`; stack adotado → `/stacks/:name`; avulso → `/containers/:ref`.

**Estados do painel:** *carregando* → esqueleto (título + 4 linhas) enquanto `app.read`/`stack.read`/`container.inspect` carregam; *erro* → `ErroRegiao` com "Tentar de novo"; *404* (o app sumiu) → "Este app não existe mais neste servidor." + botão "Fechar"; *sem permissão* para uma seção → a seção some (ex.: sem `terminal.open`, não há botão Terminal).

**Sheet (celular)**
- `position: fixed; left: 0; right: 0; bottom: 0; max-height: calc(100dvh - env(safe-area-inset-top) - 12px)`; `--r-sheet` só nos cantos de cima; material grosso; `padding-bottom: env(safe-area-inset-bottom)`. Grabber 36 × 5 px, `--faint`, centrado, topo 8 px.
- **Detents**: `médio` (altura ≈ 56dvh) e `cheio`. Abre no médio.
- **Gesto** (Pointer Events + `setPointerCapture`; ~80 linhas):
  - só inicia o arrasto no grabber/cabeçalho, ou no conteúdo se `scrollTop === 0` e o movimento é para baixo; limiar de direção de 10 px antes de decidir;
  - acompanha o dedo **1:1**, respeitando o ponto em que foi pego;
  - ao soltar, projeta o destino com `projecao = (v/1000) × 0.998 / (1 − 0.998)` (v em px/s), escolhe o detent mais próximo da posição projetada; **fecha** se `|velocidade| > 0.11 px/ms` para baixo ou se o destino projetado passa do detent médio;
  - anima **a partir da posição viva** (lê a transformação atual; nunca do valor-alvo) com `--ease-drawer`, 320 ms; se o usuário pegar de novo no meio, segue o dedo sem esperar;
  - acima do detent cheio, resistência progressiva (rubber-band `(x·d·.55)/(d + .55·|x|)`).
  - Fechar por: arrastar, Esc, botão Fechar, toque no scrim.
- Movimento reduzido: entra/sai por fade; o arrasto continua; ao soltar, encaixa sem animar.
- É modal: foco preso (`inert` no resto), `aria-modal="true"`.

### 5.9 Modal (Dialog, ConfirmDialog, ConfirmationDialog)

- **Implementação**: preferir `<dialog>` nativo com `showModal()` (foco preso, Esc, `inert` no fundo, `::backdrop`, camada superior). Obrigatórios, venha de onde vier: `role="dialog"` + `aria-modal="true"` + `aria-labelledby` (título), **foco inicial** no primeiro campo ou em `[data-autofocus]` (igual hoje), **foco devolvido** ao elemento que abriu, rolagem do `body` travada, clique no fundo e Esc fecham (exceto durante `busy`).
- **Forma**: ≥ 640 px → centrado, larguras `sm 420 / md 480 / lg 640 / xl 960` (`xl` é o editor de arquivos e a prévia), `--r-2xl`, material grosso, `--sh-3`. Cabeçalho 56 px (Título 20/25) com botão Fechar 36/44; corpo rola (`max-height: 70dvh`; `xl` 80dvh); rodapé com ações à direita sobre `--fill-1`.
- **< 640 px** → **bottom sheet** ancorado embaixo (sem detents, sem arrastar: o diálogo pede digitação e não pode fechar sem querer), cantos superiores `--r-sheet`; botões do rodapé em coluna, **ação principal em cima** (`flex-direction: column-reverse`).
- **Variante perigo** (`danger`): ladrilho de 36 px com ícone `!` em `--err-soft` ao lado do título; botão de confirmar `--err-fill` com `--on-err-fill`; **nunca** o botão perigo é o foco inicial se há campo "digite X" (o foco vai no campo).
- **Movimento**: 3.10 (entrada 220 ms; saída 150 ms; scrim 200 ms).
- **ConfirmationDialog** (fluxo 202): ver 6.7.
- **Estados**: *carregando* (`busy`) → botão com texto "Aguarde…"/"Executando…" (igual hoje) + spinner 14 px, campos desabilitados, fechamento bloqueado; *erro* → `ErroRegiao` compacto no corpo (`role="alert"`) e o diálogo permanece aberto.

### 5.10 Toast

- Material grosso, `--r-lg`, `--sh-3`, largura `min(420px, 100vw − 32px)`, `padding: 12px 14px`, ícone de estado 18 px à esquerda (`--ok-fill`/`--err-fill`/`--info-fill`, **forma diferente por tipo**: círculo com ✓, triângulo `!`, círculo `i`), texto 13/500, botão fechar 44 px (alvo), ação opcional ("Ver").
- **Posição**: embaixo, centralizado; no celular acima da barra inferior (`bottom: calc(64px + 10px + env(safe-area-inset-bottom) + 12px)`); no desktop, `bottom: 24px`, centralizado na janela.
- **Pilha**: no máximo 3 visíveis; o mais novo embaixo; os mais antigos sobem e encolhem para `scale(.96)` com `opacity .8`. Mais de 3 → o mais antigo sai.
- **Tempo**: `ok`/`info` 4 s, `err` 7 s (igual hoje); **pausa** ao passar o mouse, ao focar e com a aba oculta (retoma o restante).
- **Movimento**: entrada e saída por baixo; no celular, **arrastar para baixo dispensa** (mesma regra de velocidade 0.11 px/ms).
- **Acessibilidade**: contêiner `aria-live="polite"`; erro `role="alert"`; foco **não** é roubado.

### 5.11 Controle segmentado

Para modos de visualização e filtros exclusivos: período das métricas (`1 h · 24 h · 7 dias · 30 dias`), Lista/Grade em Arquivos, Imagens/Volumes/Redes, filtro de Apps, tema.

- Contêiner material fino, `--r-md`, `padding: 3px`, altura 36 (44 em toque); opções de **largura igual** (`display: grid; grid-auto-flow: column; grid-auto-columns: 1fr`), 13/500.
- **Pílula selecionada**: `--fill-3`, texto `--fg`, aresta de luz; desliza com `transform: translateX(calc(var(--i) * 100%))` (240 ms `--ease-drawer`, sem bounce). Opções não selecionadas: `--muted`. Rótulos curtos (até ~10 caracteres); se não couberem em largura igual, usar abas (5.12), não segmentado.
- **Acessibilidade**: `role="radiogroup"` com `aria-label`; opções `role="radio"` + `aria-checked`; navegação por ←/→ (roving `tabindex`), Home/End; Espaço/Enter seleciona. (Hoje usam botões com `aria-pressed` **[COD]**; nenhum teste depende disso.)
- Estados: desabilitado (opacidade .45); carregando não se aplica.

### 5.12 Abas de página

Texto sobre uma linha de 1 px (`--line`); **sublinhado âmbar de 2 px** que desliza (240 ms `--ease-drawer`); aba ativa `--fg` 600, inativas `--muted`; altura 44; em telas estreitas rolam na horizontal com máscara de gradiente nas pontas (`mask-image`), e a aba ativa entra na vista ao montar (`scrollIntoView({inline:'center'})`).

Acessibilidade: `role="tablist"`/`tab`/`tabpanel`, `aria-selected`, `aria-controls`, **←/→, Home/End** (roving `tabindex`; hoje só botões **[COD]**); aba desabilitada tem `aria-disabled` e `title` com o motivo (já existe). Nomes das abas atuais ficam (o e2e usa "Histórico" e "Arquivos").

### 5.13 Tabela

- Cabeçalho sem caixa alta: Nota 12/16 600 `--muted`, `position: sticky; top: 0` dentro do contêiner de rolagem, material fino. Linhas de 44 px; divisor `--line`; **sem zebra**; hover (mouse) `--fill-1`; selecionada `--accent-soft`. Colunas numéricas à direita com `tabular-nums`; identificadores em mono.
- Contêiner (`TableWrap`): material surface, `--r-xl`, rolagem horizontal com máscara de gradiente nas bordas quando há overflow.
- **Celular (< 640)**: tabelas com **mais de 4 colunas** (Auditoria, Alertas resolvidos, Usuários) viram **linhas empilhadas**: linha 1 = informação principal (Subtítulo/Corpo), linha 2 = metadados em Nota separados por `·`; ação à direita. As com até 4 colunas mantêm a tabela com rolagem.
- Acessibilidade: `<table>` real, `<th scope>`, `<caption class="sr-only">`; versão empilhada mantém a semântica de lista (`<ul>`) e o mesmo texto lido.
- Estados: vazio → `EstadoVazio` dentro do contêiner; carregando → 6 linhas-esqueleto; erro → `ErroRegiao` acima da tabela; paginação "Carregar mais" (Auditoria) → botão secundário com "Carregando…" (igual hoje).

### 5.14 Botões, campos, selos e demais primitivos

**Botões** (`.btn`): altura `md` 36 / `sm` 32 / `lg` 44 (toque: todos 44), `--r-md`, `padding: 0 14px`, 13/600, gap 8.
| Variante | Visual |
|---|---|
| Principal | fundo `--accent-fill`, texto `--accent-fg`. **Um por tela/modal.** |
| Secundário (padrão) | `--fill-1`, borda 1 px `--control`, texto `--fg` |
| Fantasma | transparente, texto `--fg`; hover `--fill-1` |
| Perigo | fundo `--err-fill`, texto `--on-err-fill` (ação final do diálogo de confirmação) |
| Perigo suave | transparente, borda `--err`, texto `--err` (iniciar uma ação destrutiva, ex.: "Remover") |
Estados: pressionado `scale(.97)` 120 ms; foco 5.15; desabilitado `opacity .45`, `cursor: not-allowed` e `title` com o motivo; carregando → rótulo de progresso ("Salvando…") + spinner 14 px à esquerda, `aria-busy="true"`, largura estável.

**Campos** (`.input/.select/textarea`): altura 40 (44 em toque; textarea `min-height: 88px`), `--r-md`, fundo `--fill-1`, borda 1 px `--control`, texto 14 (16 em toque/mobile), placeholder `--muted` (≥ 4,5:1). Foco: borda `--accent` + anel de 3 px `rgba(255,181,71,.25)` + outline 2 px (5.15). Inválido: borda `--err`, ícone `!` e mensagem logo abaixo (`aria-invalid="true"` + `aria-describedby`), nunca só cor. Rótulo **acima**, 13/500, `--muted`; texto de ajuda em Nota. `select`: nativo com `appearance: none` e chevron em SVG (o popup nativo é o mais acessível). Checkbox/rádio: `accent-color: var(--accent-fill)`, 18 px (22 em toque), rótulo clicável com área de 44 px.

**Selos** (`.badge`): altura 20, `--r-pill`, Legenda 11/500; neutro (`--fill-2`/`--muted`), `ok/warn/err/info` (`*-soft` + cor de texto do tema). Selo de **origem**: `--r-xs`. Sempre com palavra.

**Esqueleto**: blocos `--fill-1` com `--r-sm`, **estáticos** (sem brilho animado), `aria-hidden`; a região tem `role="status"` com texto `sr-only` "Carregando…".

**Código/terminal/logs**: `--code-bg`, `--r-lg`, mono 12.5/18; seleção `rgba(255,181,71,.30)`; tema do xterm montado a partir dos tokens.

**Estados de página** (usar sempre estes, nunca texto solto):
- `EstadoVazio`: ladrilho 44 px (`--fill-1`, ícone 24 `--faint`), título (Subtítulo), uma frase de apoio (`--muted`, até 2 linhas, máx. 440 px), CTA opcional. Centralizado na própria região, **sem cartão dentro de cartão**.
- `ErroRegiao`: `--err-soft`, ícone `!`, `errorMessage(error)`, botão "Tentar de novo"; `role="alert"`; `min-height` da região preservada (sem salto de layout).
- `SemPermissao`: ícone de cadeado, "Você não tem permissão para ver esta página.", apoio "Peça acesso a um Admin deste servidor.", link "Voltar para o Início". (Texto mínimo igual ao atual.)
- `OfflineHost`: nome do servidor, a causa (`message`), "Tentar de novo" e "Voltar ao servidor local".

### 5.15 Foco, ponteiro e teclado (vale para tudo)

- **Foco visível**: `outline: 2px solid var(--accent); outline-offset: 2px` (`:focus-visible`), em **todos** os elementos interativos, inclusive dentro de material translúcido. Nunca `outline: none` sem substituto. Por `outline` (não `box-shadow`), para sobreviver a modo de alto contraste.
- Ordem de tab = ordem visual. Painel/sheet/modal gerenciam o foco (5.8, 5.9). `Esc` fecha o que está por cima.
- Skip link "Pular para o conteúdo" como primeiro elemento focável.
- `:hover` só dentro de `@media (hover: hover) and (pointer: fine)`; o feedback de toque é `:active`.
- Atalhos globais: apenas ⌘K/Ctrl+K. Em arquivos continuam os atuais (F2, Del, Ctrl+A, Enter, Backspace). Nenhum atalho de uma tecla só em outras telas.

---

## 6. Telas

Convenção de cada tela: **objetivo**, **layout** (desktop → celular), **conteúdo e fontes de dados**, **estados** (vazio, carregando, erro, sem permissão) e **o que muda no celular**.

### 6.1 Início (`/`)

**Objetivo:** responder "está tudo bem?" em um olhar e levar à pendência mais urgente.

**Layout (desktop):**
1. Barra superior (5.2).
2. Linha herói: **Farol** (5.5, 1.1fr) + **Precisa de você** (5.6, 1fr), `gap: 16px`.
3. **Apps** (Subtítulo "Apps" + "Ver todos →"): grade de cartões (5.7). Mostra até **8** cartões, ordenados por estado (erro, atenção, ocupado, ok, neutro) e depois por nome; "Ver todos" → `/apps`.

Fontes: `host.info`, `useHostMetrics('1h')` (só o último ponto), `alerts.list`, `usePendingConfirmations`, `hosts.list`, `apps.list`, `stacks.list`, `containers.list`. **Nenhum gráfico no Início** (vão para Servidor › Métricas).

**Estados:**
- *Carregando*: esqueleto do herói (anéis estáticos + blocos), 3 linhas de notificação e 4 cartões. Sem spinner de página.
- *Erro*: por região (5.5 e 5.6); os cartões de apps usam `ErroRegiao` próprio. Uma região com erro não derruba as outras.
- *Vazio de apps*: no lugar da grade, `EstadoVazio` "Nenhum app ainda" + (se `stacks.write`) botão principal "Criar o primeiro app" → `/apps/new`; sem permissão de escrita só o texto.
- *Sem permissão* (sem `containers.read` nem `stacks.read`): a seção Apps some; se também não há `metrics.read`, o herói mostra "Olá, {username}" no h1 e o subtítulo "Seu acesso a este servidor é limitado."; as confirmações continuam.
- *Servidor selecionado offline*: o conteúdo é `OfflineHost` (igual hoje), o radar não aparece.

**Celular:** ordem = h1/subtítulo e radar compacto (200 px) → **Precisa de você** → 4 estatísticas em grade 2 × 2 → cartões de apps (1 coluna; 2 colunas a partir de 480) → "Ver todos". O radar vira cabeçalho decorativo (anéis menores, nós de 14 px, alvo ≥ 44 px mantido por padding).

### 6.2 Apps — lista (`/apps`)

**Objetivo:** uma lista para tudo o que roda; abrir o painel de detalhe sem sair da lista.

**Layout:**
- `PageHeader`: h1 "Apps" (Título grande), subtítulo `{n} apps · {r} no ar`, à direita **"+ Novo app"** (principal; só `stacks.write`) e **"Importar projeto"** (secundário; só `stacks.write`; o nome acessível contém "Importar" para o e2e; abre o `ImportSection` atual num modal `lg`).
- Linha de controle: busca (campo com lupa, `aria-label="Buscar apps"`, `Buscar por nome, imagem ou stack…`) + **segmentado** `Todos · Atenção · Parados · Atualização`. A contagem do filtro aparece no rótulo só se > 0 ("Atenção 2").
- Grade de **cartões** (5.7).
- Painel de detalhe à direita quando `?sel=` ou `?ct=` (5.8).

**Composição da lista unificada** (só com o que a permissão libera; sem chamada nova):

| Item | Existe quando | Origem exibida |
|---|---|---|
| App do painel | `apps.list` | `SOURCE_LABELS` (`imagem`, `git`, `pasta`, `compose`) |
| Stack **adotado** | está em `stacks.list` e **não** há app com o mesmo `name` | `adotado` |
| Container **avulso** | está em `containers.list` com `stack === null` | `avulso` |

Containers de compose (com `c.stack`) **não** viram cartões: pertencem ao cartão do stack/app. Sem `stacks.read` mas com `containers.read`: os cartões vêm de `containers.list` agrupados por `c.stack` (rótulo `compose`) mais os avulsos, sem links para compose/deploys. Sem `containers.read`: contagens `running/total` e brilho de estado vêm só de `apps.list`/`stacks.list`.

**Ordenação:** por estado (erro → atenção → ocupado → ok → neutro), depois nome. Muda de posição só quando a lista recarrega, **sem animação** de reordenação por polling.

**Estados:**
- *Carregando*: 6 cartões-esqueleto.
- *Erro*: `ErroRegiao` ("Não consegui carregar os apps") + "Tentar de novo".
- *Vazio total*: "Nenhum app ainda" + CTA como no Início. *Busca/filtro sem resultado*: "Nenhum app corresponde. Limpar filtros" (botão fantasma).
- *Sem permissão*: `SemPermissao` (5.14).
- *Servidor offline*: `OfflineHost`.

**Celular:** controles em duas linhas (busca, depois segmentado com rolagem horizontal se necessário); cartões de 1 coluna; o painel vira sheet (5.8); "Novo app" e "Importar projeto" passam para um botão "+" fixo no cabeçalho com menu.

### 6.3 Apps — detalhe (`/apps/:name`, `/stacks/:name`, `/containers/:ref`)

**Objetivo:** trabalho profundo (deploys, variáveis, compose, logs, terminal), com a pele nova. **A estrutura e os componentes internos das três páginas não mudam (D5).**

- **Cabeçalho**: link "← Apps" (pílula fantasma 36/44) e migalha `Apps › {nome}`; o cartão de cabeçalho atual vira material surface com h1 (nome do app em sans 600 28; nome de container em mono), selo de estado (palavra), origem, endereços (`UrlList`) e, na página do container, `ContainerActions`.
- **Abas** (5.12), as mesmas de hoje: app → Deploys · Variáveis · Configuração · Remover (`system.write`); stack → Compose · Histórico · Dados · Endereços · Ações; container → Logs · Terminal · Arquivos · Recursos · Detalhes. O contador "Compose •" de alterações não salvas continua.
- **Ligação entre as páginas** (nova, só links): na página do app, link "Compose e histórico →" para `/stacks/:name` se `stacks.read` e o stack existe; na página do stack, link "App do painel →" se há app com o mesmo nome; na do container, o link do stack (já existe) e "Voltar ao app".
- **Compose, terminal, logs**: ocupam a largura toda; superfície `--code-bg`; editor e terminal com altura `calc(100dvh − 280px)`, mín. 360. O foco de teclado nunca é capturado de forma permanente pelo editor/terminal (Esc então Tab sai).
- **Proteção de edição**: o aviso "alterações não salvas" (`useUnsavedGuard`) continua.
- **Estados** (cada aba): carregando (esqueleto da aba), erro (`ErroRegiao` por aba), 404 ("App “x” não encontrado." + voltar), sem permissão (aba ausente; texto de `FilesTab` já existente para "protegido").
- **Celular:** abas rolam na horizontal; ações do cabeçalho passam para um menu "Ações ▾" (sheet) salvo as que já são primárias; logs/terminal em tela cheia (`100dvh`) com barra de ferramentas fixa; Compose editor com rolagem própria e botão "Salvar" fixo no rodapé do cartão. Terminal em celular continua disponível; o teclado virtual reduz a área (`interactive-widget=resizes-content`).

### 6.4 Arquivos (`/files`)

**Objetivo:** navegar e editar arquivos do servidor com segurança. **Comportamento atual preservado integralmente**; muda a pele e o layout responsivo.

**Layout (desktop):** duas colunas: **árvore de pastas** (14 rem, material surface, `--r-xl`, `position: sticky; top: 76px`, rola por dentro) + área principal:
- **Barra de ferramentas** (linha de botões `sm`): Abrir · Baixar · Renomear · Mover · Copiar · Nova pasta · Enviar arquivos · **Excluir** (perigo suave) · à direita: filtro ("Filtrar nesta pasta"), segmentado **Lista · Grade** e "Ver lixeira". **Os nomes acessíveis são exatamente estes** (e2e).
- **Caminho** (migalha): `↑` + `raiz / pasta / subpasta` (botões fantasma; atual `aria-current`).
- **Aviso "usado por"** (`usedBy`): pílula `--info-soft`, ou `--warn-soft` se há container rodando, com o texto atual.
- **Lista** (tabela 5.13 ou grade): linhas 44 px; ícone de tipo, nome, tamanho, modificado; seleção por clique/shift/ctrl (como hoje), `aria-selected`; menu de contexto (botão direito e tecla de menu) com os itens atuais. **Grade**: cartões de 120 px com ícone/prévia e nome.
- **Arrastar e soltar**: ao arrastar arquivos sobre a lista, contorno tracejado de 2 px `--accent` e texto central "Solte para enviar"; `UploadPanel` (progresso por arquivo) no canto inferior direito, material grosso; progresso com barra de 4 px.
- **Prévia/Editor**: abrir arquivo de texto → modal `xl` (CodeMirror) com `Salvar` (o nome acessível começa com "Salvar", e2e) e o aviso de "somente leitura" quando for; imagem/PDF → modal `lg` com a prévia. **A confirmação de saída com alterações não salvas continua.**
- **Lixeira**: a mesma tela com título "Lixeira", botão "Voltar", "Restaurar" por linha (nome `Restaurar…`, e2e), "Esvaziar lixeira" perigo suave com confirmação padrão.

**Estados:** *carregando* → 8 linhas-esqueleto + árvore com 3; *pasta vazia* → `EstadoVazio` "Esta pasta está vazia" + "Arraste arquivos para cá ou use Enviar arquivos" (se pode enviar); *erro de listagem* → `ErroRegiao` com "Tentar de novo"; *sem permissão de escrita* → botões de escrita **desabilitados** com `title` ("Esta raiz é somente leitura" / "Você não pode escrever nesta raiz"), e a raiz marcada com o selo `somente leitura` / `só Admin escreve` (igual hoje); *sem `files.read`* → seção ausente / `SemPermissao`; *upload com falha* → linha em erro no `UploadPanel` com "Tentar de novo".

**Celular:** a árvore some; no topo ficam **chips das raízes** (rolagem horizontal) + a migalha. A barra de ferramentas vira duas linhas de ícones com `aria-label` iguais aos nomes acima (visível só o ícone; alvos 44); **"Enviar arquivos"** e **"Nova pasta"** como botões principais fixos no rodapé da lista. Com seleção, aparece uma **barra de ação** inferior ("2 selecionados · Baixar · Mover · Excluir · ⋯"), acima da barra de navegação. A grade vira 2 colunas. Arrastar e soltar não existe em toque. Editor em tela cheia.

### 6.5 Servidor (`/servidor`)

**Objetivo:** tudo sobre a máquina do servidor selecionado.

**Layout:** `PageHeader` h1 "Servidor" + subtítulo (hostname, `{cpus} CPUs · Docker {versão} · {os} {arch}` de `host.info`) + **abas** (5.12): Métricas · Espaço · Docker · Endereços · Atualizações (só as permitidas).

- **Métricas** (`metrics.read`): conteúdo atual do Overview (`HostMetricsCards`) com 4 cartões (**CPU, Memória, Carga (1 min), Discos**) em grade `1 → 2 → 4` colunas; sparkline em cor de série (`--chart-1/2/3`), eixo de tempo em Nota; **segmentado de período** `1 h · 24 h · 7 dias · 30 dias` (lembra em `sessionStorage` como hoje). Número grande em Métrica 30/34 `tabular-nums`. Barras de uso dos discos: preenchimento neutro (`--muted` 55%) abaixo do limite de alerta de disco (`alerts.thresholds.diskPercent`), **âmbar** ≥ limite e **vermelho** ≥ limite + 10 pontos, com a porcentagem em texto. Avisos informativos (histórico vazio) em `--info-soft` com texto atual.
- **Espaço** (`system.read`): `DiskPage` atual (medição, imagens, volumes, pastas dos apps) em cartões surface; listas com selo "Protegido" (cadeado, sem emoji).
- **Docker** (`system.read`): segmentado **Imagens · Volumes · Redes** (`&sub=`), tabelas 5.13; botões de limpeza (prune) como perigo suave com confirmação padrão.
- **Endereços** (`stacks.read`): `RoutesPage` atual em lista surface; "Abrir" em nova aba; vazio com a explicação atual.
- **Atualizações** (`metrics.read`): `UpdatesPage` atual; botão "Atualizar agora"/"Atualizar para X" principal por linha, "Verificar agora" secundário; estados e textos atuais.

**Estados:** cada aba tem os seus (carregando com esqueleto, erro `ErroRegiao`, vazio `EstadoVazio` com as frases atuais: "Nenhuma imagem.", "Nenhum volume.", "Nenhuma rede.", "Sem medida dos discos ainda."). *Sem permissão para a aba pedida por URL* → `SemPermissao`. *Offline* → `OfflineHost`.

**Celular:** abas rolam na horizontal; cartões de métrica em 1 coluna (sparkline 100% da largura, 64 px de altura); tabelas do Docker com mais de 4 colunas viram linhas empilhadas (5.13).

### 6.6 Atividade (`/atividade`)

**Objetivo:** o que aconteceu, quem fez, e o estado dos alertas.

- **Auditoria** (painel `audit.read.own/all`): tabela atual (Quando, Usuário, Canal, Operação, Alvo, Decisão, Erro, Duração), `DecisionBadge` (permitido/negado/erro) com palavra; linha com erro ganha detalhe expansível; alvo `app.deploy`/`container.*` vira link para o app/container; botão "Atualizar" (secundário `sm`) e "Carregar mais". Subtítulo: "Todas as operações, de todos os usuários." ou "Somente as suas operações."
- **Alertas** (`metrics.read`): coluna principal = **Disparando agora** (cartões com faixa de estado: ícone + selo "crítico"/"atenção"/"info" + mensagem + "desde … · visto …" + ação `alertLink`) e **Resolvidos** (tabela: Alerta, Começou, Durou). Coluna lateral (≥ 1024, 20 rem) = **Notificações** (Telegram: ligado/desligado, "Enviar teste", limites), **Backup**, **Imagens**, **Cópia dos stacks**, como cartões surface (textos e botões atuais; os blocos `pre` de exemplo em `--code-bg`).
- Vazio de "Disparando agora": cartão `--ok-soft` com ícone ✓ e "Tudo certo: nenhum alerta disparando." (texto atual).

**Estados:** *carregando* → esqueleto; *erro* → `ErroRegiao`; *vazio* auditoria "Nenhum evento registrado."; *sem permissão* → aba ausente (`SemPermissao` se a URL força). O e2e confere `Imagem com versão nova`, `Verificar agora`, `Ver atualizações` (link) e o título "Backup" **[COD]**: manter.

**Celular:** abas no topo; a coluna lateral desce para depois da lista; tabela de auditoria em linhas empilhadas (5.13); "Carregar mais" como botão de largura total.

### 6.7 Confirmação (`/confirmations/:id`, diálogo 202 e `/confirmations`)

**Objetivo:** aprovar ou cancelar, com consciência, uma ação perigosa. **Fluxo e regras idênticos aos de hoje.**

**Conteúdo comum** (`ConfirmationFields`):
- Selos de **Servidor** (se não for o local, `--info-soft`) e **Alvo** (mono, `--fill-2`, quebra de linha permitida).
- **Resumo**: lista `<ul>` em `--fill-1`, `--r-md`, uma frase por item (montada pelo core, não pelo agente).
- Campo **"Digite {typeToConfirm} para confirmar"** (mono, 16 px no celular, `autocomplete="off"`, `autocapitalize="off"`, `spellcheck="false"`, `aria-invalid` quando diverge). Enter envia.
- **Validade**: texto "Expira em m:ss. Nada é feito até você confirmar." + **barra fina de 2 px** que esvazia (`scaleX`, linear). Últimos 30 s em `--warn`; vencida em `--err` ("Esta confirmação expirou. Nada foi feito; refaça a ação.").
- Botões: **Cancelar ação** (secundário) e **Aprovar/Confirmar** (perigo), este desabilitado até o texto casar e enquanto vencida/`busy`.

**Superfícies:**
1. **Diálogo** (`ConfirmationDialog`, aberto pelo 202): modal `lg` perigo (5.9). Fechar = cancelar (avisa o core, rejeita a promessa) como hoje.
2. **Página `/confirmations/:id`**: um cartão centrado (máx. 672 px) em material surface; cabeçalho com título (Título 20), "Pedida por **{usuário}** via {canal}, {tempo}", selo de status (`pendente` âmbar · `aprovada` verde · `cancelada`/`expirada` neutro · `falhou` vermelho). Para canal `mcp`, aviso `--info-soft`: "O agente não consegue aprovar sozinho: confira o resumo, que foi montado pelo Zelador a partir do estado real (não pelo agente)."
3. **Lista `/confirmations`** (alcançada por "Ver todas as confirmações"): linhas surface (`--r-lg`), cada uma com título, alvo (mono), primeiro item do resumo, "expira em m:ss" (âmbar < 60 s) e botão "Revisar".

**Estados da página:** *carregando* → esqueleto do cartão; *404* → `EstadoVazio` "Confirmação não encontrada" com "O link pode estar errado ou ser de outro painel. Peça a ação de novo ao agente."; *erro* → `ErroRegiao`; *encerradas* (aprovada/cancelada/expirada/falhou) → cartão de estado (`ok`/`muted`/`err`) com os textos atuais e, se aprovada, o resultado (`dl` chave–valor mono ou bloco `--code-bg`); *resultado de erro* mostra o `pre` do erro. **Sem permissão:** o core responde; mostrar `SemPermissao`.

**Celular:** o diálogo vira bottom sheet (5.9); a página usa a largura toda; botões em coluna, "Aprovar" em cima.

### 6.8 Ajustes (`/ajustes`)

**Objetivo:** o que se mexe pouco.

- **Conta** (todos): nome de usuário e papel (`ROLE_LABELS`), alterar senha e sessões (conteúdo atual de `AccountPage`), **Aparência** (segmentado `Escuro · Claro · Automático`, D1) e "Sair" (botão secundário; nome acessível "Sair").
- **Tokens** (todos): `TokensPage` atual: lista, "Novo token" (modal), o segredo `cpz_…` mostrado **uma única vez** com `CopyButton` e o comando `claude mcp add --transport http capataz …` (D12), "Revogar" (perigo suave + confirmação) e o selo "revogado". O e2e depende dos nomes `Novo token`, `criar`, `fechar|já copiei|pronto|ok`, `revogar` **[COD]**.
- **Servidores** (todos; `Adicionar`/remover só `users.manage` do painel): `HostsPage` atual em cartões de servidor (ponto de status, versão, último contato, alertas, `containersRunning/Total`), "Abrir" (seleciona e vai ao Início), "Adicionar servidor" (principal; modal com código de pareamento e `CopyButton` do comando), "Remover" (perigo suave + `ConfirmDialog` com os textos atuais). Estado "Só este servidor por enquanto." com o texto atual.
- **Usuários** (painel `users.manage`): `UsersPage` atual: tabela (usuário, papéis por servidor), modais de criar/editar/remover, selos de papel.

**Estados:** cada aba com carregando/erro/vazio nos moldes anteriores ("Nenhum usuário.", "Nenhum token ativo.", "Você ainda não criou nenhum token."); sem `users.manage` a aba Usuários não aparece (e `SemPermissao`: "Apenas Admin pode gerenciar usuários." se a URL força).

**Celular:** abas com rolagem; tabelas de Usuários em linhas empilhadas; modais viram bottom sheet.

### 6.9 Telas fora das seis seções

- **Entrada** (`/login`, `/setup`): cartão único (largura 400, material grosso, `--r-2xl`, `--sh-3`) centralizado sobre o fundo com os dois brilhos; marca de 56 px, wordmark "Zelador" e a frase de apoio; campos (usuário, senha), botão principal "Entrar" (no setup, "Criar conta de administrador"); erro de credencial em `ErroRegiao` compacto com `role="alert"` e foco no campo; `autocomplete="username"`/`current-password`/`new-password`.
- **Conexão** (`Gate`/`PublicGate`): marca + esqueleto e o texto "Conectando ao Zelador…" (`role="status"`); falha de conexão → `ErroRegiao` com "Tentar de novo".
- **404** (`NotFound`): `EstadoVazio` "Página não encontrada" + link "Voltar para o Início".

---

## 7. Matriz de estados (verificação rápida)

| Tela/região | Vazio | Carregando | Erro | Sem permissão | Offline |
|---|---|---|---|---|---|
| Início · Farol | "Tudo em ordem / Nenhum app ainda" | anéis + blocos estáticos | estatísticas viram `ErroRegiao` | sem estatísticas | `OfflineHost` |
| Início · Precisa de você | "Nada precisa de você agora." | 3 linhas-esqueleto | `ErroRegiao` | só confirmações | — |
| Apps · lista | "Nenhum app ainda" (+CTA) | 6 cartões-esqueleto | `ErroRegiao` | `SemPermissao` | `OfflineHost` |
| Apps · painel | — | esqueleto | `ErroRegiao` / "não existe mais" | seção some | — |
| Arquivos | "Esta pasta está vazia" | 8 linhas | `ErroRegiao` | botões desabilitados + selo | `OfflineHost` |
| Servidor · cada aba | frases atuais | esqueleto da aba | `ErroRegiao` | aba ausente / `SemPermissao` | `OfflineHost` |
| Atividade · Auditoria | "Nenhum evento registrado." | 6 linhas | `ErroRegiao` | aba ausente | (painel: abre mesmo offline) |
| Atividade · Alertas | "Tudo certo…" | esqueleto | `ErroRegiao` | aba ausente | `OfflineHost` |
| Ajustes | frases atuais | esqueleto | `ErroRegiao` | aba ausente | (painel: abre mesmo offline) |
| Confirmação | 404 | esqueleto | `ErroRegiao` | `SemPermissao` | — |

Todos os estados de erro e vazio têm **texto** e uma ação de saída (tentar de novo, voltar, criar).

---

## 8. Acessibilidade

- **Teclado**: tudo operável sem mouse. Ilha e barra inferior = lista de links; abas com setas (5.12); segmentado com setas (5.11); ⌘K como combobox (5.4); painel/sheet/modal com gestão de foco (5.8, 5.9); cartões e linhas de tabela navegáveis por Tab; Arquivos mantém os atalhos atuais.
- **Foco visível** em tudo: outline âmbar 2 px com offset 2 (5.15); no tema claro `#7A4800` (7,4:1). Nunca removido.
- **Contraste**: texto ≥ 4,5:1 e componentes/ícones ≥ 3:1 em ambos os temas (3.3). `--faint` nunca em texto. Texto sobre `--fill-3` só `--fg`.
- **Cor nunca sozinha**: estados têm palavra e ícone/forma; erros de campo têm ícone e mensagem; o ponto do radar acompanha rótulo e `sr-only`.
- **Nomes acessíveis**: botões só de ícone têm `aria-label`; tooltips são `aria-hidden` (o nome vem do elemento); regiões com `aria-labelledby`. Os nomes que o e2e usa são contrato (11.2).
- **Leitores de tela**: anúncios `aria-live="polite"` para toasts e para mudança de estado de app **apenas quando disparada por ação da pessoa** (não por polling); alertas novos do Início não anunciam em voz alta (o ponto da ilha e o texto bastam), exceto crítico novo, que usa `role="status"` uma vez.
- **`prefers-reduced-motion`**, **`prefers-reduced-transparency`**, **`prefers-contrast`** e **`forced-colors`**: 3.12.
- **Tamanho de texto**: tipografia em `rem`; o layout deve funcionar com zoom de 200% e texto aumentado sem perder funções nem sobrepor (testar em 1280 e 390).
- **Alvos de toque** ≥ 44 px (3.7); distância mínima de 8 px entre alvos adjacentes.
- **Idioma e estrutura**: `<html lang="pt-BR">`; um h1 por página (no Início, a frase do farol); hierarquia h1 → h2 → h3 sem saltos; `<main>` com `tabindex="-1"` para foco após navegação (mover o foco para o h1 ao trocar de seção); skip link.
- **Temporizadores**: validade da confirmação é informada em texto; não há timeouts que roubem contexto (toasts pausam no foco).
- **Não verificado ainda**: nada disto foi testado rodando; ver 12.

---

## 9. O que muda no celular (consolidado)

| Tema | Desktop/tablet | Celular (< 768) |
|---|---|---|
| Navegação | Ilha vertical flutuante com tooltips | Barra inferior flutuante, 5 itens com rótulo; Ajustes/Sair no menu do avatar |
| Barra superior | Pílulas (servidor, ⌘K, avatar) | 56 px: marca, servidor, lupa, avatar; `padding-top: env(safe-area-inset-top)` |
| ⌘K | Modal central | Sheet de altura total; abre pela lupa |
| Seletor de servidor | Popover | Sheet |
| Detalhe de app | Painel lateral (empurra ≥ 1280) | Sheet com detents e gesto |
| Modais | Centrados | Bottom sheet sem arrastar; ação principal em cima |
| Toast | Embaixo, centro | Acima da barra inferior; arrastar para baixo dispensa |
| Farol | 260 px, estatísticas sobre o radar | 200 px, estatísticas em grade 2 × 2 abaixo |
| Cartões de apps | grade `auto-fill` 220 | 1 coluna (2 a partir de 480) |
| Tabelas > 4 colunas | Tabela | Linhas empilhadas |
| Arquivos | Árvore + lista | Chips de raiz + migalha; barra de ação inferior com seleção |
| Campos | 14 px, 40 px | **16 px**, 44 px (evita zoom do iOS) |
| Hover | Só `(hover:hover) and (pointer:fine)` | Nunca; feedback = `:active` |
| Viewport | — | `100dvh`, `viewport-fit=cover`, `env(safe-area-inset-*)`, `interactive-widget=resizes-content`, `overscroll-behavior: none` na raiz |
| Seleção de texto | Normal | `user-select: none` só em controles |
| Terminal/logs | Dentro do cartão | Tela cheia, barra de ferramentas fixa |

Teste obrigatório em **aparelho real** (iOS e Android): sheet com gesto, teclado virtual com sheet/modal, safe areas, `dvh`, toque sem atraso e sem flash cinza, rolagem aninhada, rodar como PWA se um dia for alvo. Emulação não reproduz isso (mobile-native).

---

## 10. Texto da interface (pt-BR)

- Tom: calmo, direto, sem jargão. Frases curtas, voz ativa, sem pontos de exclamação.
- **Nunca "(s)"** para plural: usar `plural(n, 'app', 'apps')`. Exceção temporária: strings que o e2e confere (`imagem(ns)`), até o teste ser atualizado junto.
- Estados de app: `no ar`, `parcial 2/4`, `reiniciando`, `pausado`, `parado`, `parado com erro`, `falhou`, `na fila`, `construindo`, `iniciando`, `atenção`. Estados de container: os de `STATE_LABELS` (Em execução, Reiniciando, Pausado, Criado, Parado, Removendo, Morto).
- Seções: **Início, Apps, Arquivos, Servidor, Atividade, Ajustes**. Abas: Métricas, Espaço, Docker, Endereços, Atualizações · Auditoria, Alertas · Conta, Tokens, Servidores, Usuários.
- Botões: verbo no infinitivo ("Reiniciar", "Enviar arquivos", "Novo app"); destrutivos dizem o objeto ("Remover servidor"). "Cancelar ação" quando cancela uma confirmação.
- Tempo: relativo ("há 2 h") com data completa no `title`.
- "Capataz" nunca aparece em texto visível (D12).

---

## 11. Implementação

### 11.1 Ordem sugerida (uma por commit; branch de tarefa; sem merge/push/deploy)

1. **Tokens e fundação**: `index.css` (3.2–3.12), script de tema e metas em `index.html`, fundo estático, tipografia, foco, `prefers-*`, favicon e marca; `Logo`. Nada visual quebra: os nomes de variável se mantêm.
2. **Primitivos**: botões, campos, selos, esqueleto, estados de página (5.14), `Tabs` com setas, `Segmentado`, `Dialog` nativo com retorno de foco, `Toast` novo.
3. **Shell**: ilha, barra inferior, barra superior com seletor de servidor e avatar, mapa de rotas e redirecionamentos (2.2), `isPanelRoute`, `index.html`.
4. **Início**: Farol, notificações, cartões de apps (5.5–5.7), regra da frase.
5. **Apps**: lista unificada, filtros, painel/sheet (5.8), "Importar projeto".
6. **Servidor** e **Atividade** e **Ajustes**: reagrupar as páginas atuais em abas, com a pele nova.
7. **Arquivos** e as **páginas de detalhe** (re-skin e responsividade).
8. **⌘K** (5.4) e **Confirmação** (6.7).
9. **Acabamento**: movimento (3.10), `View Transitions`, gestos do sheet/toast, revisão de acessibilidade.
10. *Fase 2 (opcional, só se o Lucca quiser)*: unir app, stack e container numa página única.

### 11.2 Contratos que o e2e usa (não mudar nome/papel sem atualizar o teste no mesmo commit) **[COD]**

- `/`: hoje lista de containers com `listitem` + `link` de nome exato (`capataz`, `jellyfin`, `parado`) e botões **Parar / Reiniciar / Remover**, diálogo `dialog` com botão `Reiniciar` e campo `textbox` "digite o nome". **Os três testes dependentes terão de ir para `/apps?sel=<app>`**, onde as linhas do painel (5.8 item 3) mantêm a mesma estrutura; é trabalho de teste, não de interface.
- `/audit` → agora `/atividade?tab=auditoria`: `row` com `container.restart`/`jellyfin`.
- `/stacks`: botão "Importar"; `/stacks/jellyfin`: `heading` h1 `jellyfin`, `textbox` "Compose do stack jellyfin", `textbox` "Mensagem do commit", botão "Salvar sem aplicar", `tab` "Histórico". (Rota do stack **fica**; `/stacks` passa a redirecionar → atualizar o teste para `/apps` + botão "Importar projeto".)
- `/files`: `button` `config` (exato), `getByText('app.conf')`, `.cm-content`, botões `Excluir`, `Ver lixeira`, `/^Salvar/`, `/Restaurar/`, texto `app.conf salvo.`.
- `/tokens` → `/ajustes?tab=tokens`: `Novo token`, `dialog` com `textbox`, `/criar/i`, texto `cpz_…`, texto `claude mcp add --transport http capataz`, `/fechar|já copiei|pronto|ok/i`, `/revogar/i`, texto `/revogado/i`.
- `/alerts` → `/atividade?tab=alertas`: heading "Backup", botão "Verificar agora", texto `2 imagem(ns) com versão nova.`, `jellyfin/jellyfin:10.10.7`, `capataz:latest`, link "Ver atualizações", texto "Imagem com versão nova", e `getByLabel(/alertas disparando/)` (5.1).
- `/containers/jellyfin`: `tab` "Arquivos" e, dentro, o `dialog` com `.cm-content` e o texto `somente leitura`.

### 11.3 Critérios de aceite

1. **Tokens**: nenhum valor de cor/raio/sombra/duração fora dos tokens de 3.x; sem `transition: all`; sem `uppercase` nem `tracking-wide`.
2. **Contraste**: medir no navegador, nos dois temas, texto sobre material em **cantos com e sem brilho** (3.3 mediu só o pior caso calculado); nenhum texto < 4,5:1; ícones/bordas de controle ≥ 3:1.
3. **Teclado**: Tab/Shift+Tab percorrem a ordem visual; ilha, abas, segmentado, ⌘K, seletor, painel/sheet, modal, menu do avatar e toasts operáveis; foco devolvido ao fechar; nenhum foco perdido.
4. **Foco visível** em todos os elementos interativos, inclusive sobre vidro, e em `forced-colors`.
5. **`prefers-reduced-motion`**: sem scale/slide/varredura/stagger; só fades curtos; arrastar do sheet continua.
6. **`prefers-reduced-transparency`**: todo material vira sólido, sem blur, e continua legível.
7. **`prefers-contrast: more`**: bordas definidas, brilhos viram bordas sólidas.
8. **Estados**: cada linha da matriz (7) existe e tem texto e saída.
9. **Cartão de app**: cada estado (ok, atenção, erro, ocupado, neutro) reproduzível e com palavra; nada pisca em loop; mudança de estado dispara **um** pulso.
10. **Farol**: 1 servidor (nó central), 2 e 9 servidores (chip "+N"); frase correta nos quatro níveis; singular/plural corretos.
11. **Celular (emulação + aparelho real)**: 390 × 844 e 360 × 740, retrato e paisagem; sem rolagem horizontal; alvos ≥ 44; campos 16 px sem zoom; safe areas; sheet com gesto; teclado virtual não cobre campo nem botão.
12. **Zoom 200%** e texto aumentado em 1280 e 390: sem sobreposição nem perda de função.
13. **Desempenho**: lista de 40 cartões rola a 60 fps (sem `backdrop-filter` nos cartões); abrir o painel não recarrega a lista.
14. **Rotas**: todas as rotas antigas redirecionam preservando query; `/confirmations/:id` e as rotas marcadas **fica** respondem igual; a ilha destaca a seção certa.
15. **Permissões**: com cada papel (Leitor, Operador, Admin), seções e abas aparecem só quando `visible` permite; nenhuma ação do ⌘K/painel contorna confirmação ou `containerActionHints`.
16. **Testes**: `typecheck`, `build`, unitários e e2e (com os testes atualizados conforme 11.2) passando; evidência anexada.

---

## 12. Não verificado / limites

- **Nada deste documento foi testado rodando.** Contraste foi **calculado** (script `node`), não medido no navegador; animações, foco, gestos, `backdrop-filter` e comportamento em Safari/Firefox não foram vistos.
- Cinza secundário (D13), cores do tema claro e as intensidades dos brilhos são propostas minhas: devem ser conferidas no navegador e eu ajusto se o resultado visual ficar fraco.
- Não li o corpo de `ComposeEditor`, `DataTab`, `RoutesTab`, `UpdatesPage`, `DiskPage`, `FilesTab`, `AuthPages`, `UsersPage` nem `TokensPage`; o que escrevo sobre eles vem de títulos, rótulos e do e2e. Se algum tiver estrutura que contradiga o texto, vale a estrutura atual (D5: re-skin sem mudar a função).
- O mapeamento de alerta → app (5.7) usa `alert.target` (nome de container ou de app), conforme `alertLink()`; alertas sem `target` não acendem cartão (só aparecem em Precisa de você).
- Número de slots e ângulos do radar (5.5) saem da leitura geométrica da prévia; ajustar ao vivo se algum rótulo colidir.
- "Rede" (prévia) e CPU/memória por cartão não existem como dado em lista (D2, D3). Se o Lucca quiser, é mudança de API, fora do escopo.
- Disponibilidade do nome "Zelador" (domínio/marca) não foi verificada.
