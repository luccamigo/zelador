import { lazy, Suspense, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { ContainerSummary, StackChangeResult, StackDetail } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { HttpError } from '../../lib/api'
import { formatDateTime, relativeTime } from '../../lib/format'
import { opKey, STACK_READS, useOp, useOpMutation } from '../../lib/queries'
import { useUnsavedGuard } from '../../lib/useUnsavedGuard'
import { CommitLine, DiffView, IssueBadges, IssueList, OutputPanel, shortHash } from '../../components/stack'
import { Empty, ErrorBox, Spinner, StateDot, Tabs, type TabDef } from '../../components/ui'
import { useApps } from '../../lib/useApps'
import { AppStateBadge } from '../../components/AppStateBadge'
import { RunningBadge } from './StacksPage'
import { DataTab, SnapshotOption, useSnapshotChoice } from './DataTab'
import { RoutesTab } from './RoutesTab'

// CodeMirror é pesado: só carrega quando a página de um stack é aberta.
const ComposeEditor = lazy(() => import('./ComposeEditor'))

type TabId = 'compose' | 'history' | 'data' | 'routes' | 'actions'
const TAB_IDS: TabId[] = ['compose', 'history', 'data', 'routes', 'actions']
const TABS: TabDef<TabId>[] = [
  { id: 'compose', label: 'Compose' },
  { id: 'history', label: 'Histórico' },
  { id: 'data', label: 'Dados' },
  { id: 'routes', label: 'Endereços' },
  { id: 'actions', label: 'Ações' },
]

const UNSAVED = 'O compose tem alterações não salvas. Sair e descartar?'

export function StackPage() {
  const name = useParams().name ?? ''
  // key: trocar de stack zera o rascunho e o estado das abas.
  return <StackView key={name} name={name} />
}

function StackView({ name }: { name: string }) {
  const { can } = useAuth()
  const canWrite = can('stacks.write')
  const [params, setParams] = useSearchParams()
  const detail = useOp('stack.read', { name }, { refetchInterval: 10_000 })

  const requested = params.get('tab') as TabId | null
  const tab: TabId = requested && TAB_IDS.includes(requested) ? requested : 'compose'
  const setTab = (t: TabId) => setParams({ tab: t }, { replace: true })

  // Rascunho do compose: null = igual ao salvo. Fica aqui para sobreviver à troca de abas.
  const [draft, setDraft] = useState<string | null>(null)
  const base = detail.data?.compose
  const dirty = draft !== null && base !== undefined && draft !== base
  useUnsavedGuard(dirty, UNSAVED)

  if (detail.isPending) return <Spinner label="Carregando stack…" />
  if (detail.isError) {
    return (
      <div className="flex flex-col gap-3">
        <BackLink />
        <ErrorBox
          error={
            detail.error instanceof HttpError && detail.error.status === 404
              ? new Error(`Stack “${name}” não encontrado.`)
              : detail.error
          }
          onRetry={() => void detail.refetch()}
        />
      </div>
    )
  }

  const d = detail.data
  const readOnly = d.composeRedacted || !canWrite

  return (
    <div className="flex flex-col">
      <BackLink />
      <StackHeader d={d} />
      <Tabs
        tabs={TABS.map((t) => (t.id === 'compose' && dirty ? { ...t, label: 'Compose •' } : t))}
        value={tab}
        onChange={setTab}
      >
        {/* Compose fica montado para não perder o histórico de desfazer do editor ao trocar de aba. */}
        <div hidden={tab !== 'compose'}>
          <ComposeTab
            d={d}
            readOnly={readOnly}
            draft={draft}
            setDraft={(v) => setDraft(v === null || v === d.compose ? null : v)}
            dirty={dirty}
          />
        </div>
        {tab === 'history' && (
          <HistoryTab d={d} canWrite={canWrite} dirty={dirty} onRolledBack={() => setDraft(null)} />
        )}
        {tab === 'data' && <DataTab d={d} canWrite={canWrite} />}
        {tab === 'routes' && <RoutesTab d={d} canWrite={canWrite} />}
        {tab === 'actions' && <ActionsTab d={d} canWrite={canWrite} />}
      </Tabs>
    </div>
  )
}

function BackLink() {
  return (
    <Link to="/apps" className="text-muted hover:text-fg mb-3 inline-flex w-fit items-center gap-1 text-sm">
      ← Apps
    </Link>
  )
}

// --- Cabeçalho ------------------------------------------------------------------------

function StackHeader({ d }: { d: StackDetail }) {
  const apps = useApps()
  const current = apps.data.find((item) => item.kind !== 'container' && item.name === d.name)
  return (
    <div className="card mb-4 p-3 md:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 tabIndex={-1} className="text-[1.75rem] font-semibold">
          {d.name}
        </h1>
        <RunningBadge running={d.running} total={d.total} />
        {!apps.loading && !apps.error && current && <AppStateBadge value={current} />}
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">Projeto</dt>
        <dd className="font-mono break-all">{d.project}</dd>
        <dt className="text-muted">Pasta</dt>
        <dd className="font-mono break-all">{d.dir}</dd>
        <dt className="text-muted">Arquivo</dt>
        <dd className="font-mono break-all">{d.composeFile}</dd>
        {d.projectDirectory !== d.dir && (
          <>
            <dt className="text-muted" title="Base dos caminhos relativos e do .env">
              Diretório do projeto
            </dt>
            <dd className="font-mono break-all">{d.projectDirectory}</dd>
          </>
        )}
        {d.lastCommit && (
          <>
            <dt className="text-muted">Último commit</dt>
            <dd className="min-w-0">
              <CommitLine commit={d.lastCommit} />
            </dd>
          </>
        )}
      </dl>
      {d.issues.length > 0 && (
        <div className="mt-3">
          <IssueBadges issues={d.issues} />
        </div>
      )}
      <ServiceContainers d={d} />
    </div>
  )
}

/** Containers do compose costumam se chamar `<projeto>-<serviço>-N` (ou com `_`). */
function belongsToService(c: ContainerSummary, project: string, service: string): boolean {
  if (c.name === service) return true
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${esc(project)}[-_]${esc(service)}[-_]\\d+$`).test(c.name)
}

function ContainerLink({ c }: { c: ContainerSummary }) {
  return (
    <Link
      to={`/containers/${encodeURIComponent(c.name)}`}
      className="inline-flex items-center gap-1.5 font-mono text-xs hover:underline"
      title={c.status}
    >
      <StateDot state={c.state} />
      {c.name}
    </Link>
  )
}

function ServiceContainers({ d }: { d: StackDetail }) {
  const { can } = useAuth()
  const containers = useOp(
    'containers.list',
    { all: true },
    { refetchInterval: 10_000, enabled: can('containers.read') },
  )
  if (!d.services.length) return null
  const mine = containers.data?.filter((c) => c.stack === d.project) ?? []
  const used = new Set<string>()
  const rows = d.services.map((svc) => {
    const cs = mine.filter((c) => belongsToService(c, d.project, svc))
    cs.forEach((c) => used.add(c.id))
    return { svc, cs }
  })
  const others = mine.filter((c) => !used.has(c.id))

  return (
    <div className="border-line mt-3 border-t pt-3">
      <div className="text-muted mb-1.5 text-xs font-semibold ">Serviços</div>
      <ul className="flex flex-col gap-1">
        {rows.map(({ svc, cs }) => (
          <li key={svc} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="min-w-28 font-mono font-semibold">{svc}</span>
            {cs.length ? (
              cs.map((c) => <ContainerLink key={c.id} c={c} />)
            ) : (
              <span className="text-muted">{containers.data ? 'sem container' : '…'}</span>
            )}
          </li>
        ))}
        {others.length > 0 && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="text-muted min-w-28">outros</span>
            {others.map((c) => (
              <ContainerLink key={c.id} c={c} />
            ))}
          </li>
        )}
      </ul>
    </div>
  )
}

// --- Compose ----------------------------------------------------------------------------

interface ComposeTabProps {
  d: StackDetail
  readOnly: boolean
  draft: string | null
  setDraft: (v: string | null) => void
  dirty: boolean
}

function ComposeTab({ d, readOnly, draft, setDraft, dirty }: ComposeTabProps) {
  const qc = useQueryClient()
  const value = draft ?? d.compose
  const [message, setMessage] = useState('')
  const [result, setResult] = useState<StackChangeResult | null>(null)

  const check = useOpMutation('stack.check', { errorPrefix: () => 'Validação' })
  const save = useOpMutation('stack.save', {
    success: (out, input) =>
      out.commit
        ? `Compose salvo (${shortHash(out.commit.hash)})${input.apply ? ' e aplicado' : ''}.`
        : 'Nada mudou no compose.',
    errorPrefix: () => 'Salvar',
    invalidate: STACK_READS,
    onSuccess: (out, input) => {
      // Atualiza o cache já com o texto salvo, para o editor não piscar a versão antiga até o refetch.
      qc.setQueryData<StackDetail>(opKey('stack.read', { name: d.name }), (old) =>
        old ? { ...old, compose: input.compose } : old,
      )
      setDraft(null)
      setMessage('')
      check.reset()
      setResult(out)
    },
  })

  const busy = save.isPending || check.isPending
  const checked = check.data
  const checkStale = checked !== undefined && check.variables?.compose !== value

  const doSave = (apply: boolean) =>
    save.mutate({ name: d.name, compose: value, apply, ...(message.trim() ? { message: message.trim() } : {}) })

  return (
    <div className="flex flex-col gap-3">
      {readOnly && (
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs">
          {d.composeRedacted
            ? 'Somente leitura: segredos mascarados. Seu papel não pode editar este stack.'
            : 'Somente leitura: você não tem permissão para editar stacks.'}
        </div>
      )}

      <Suspense fallback={<Spinner label="Carregando editor…" />}>
        <ComposeEditor value={value} onChange={setDraft} readOnly={readOnly} label={`Compose do stack ${d.name}`} />
      </Suspense>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <button className="btn" disabled={busy} onClick={() => check.mutate({ name: d.name, compose: value })}>
              {check.isPending ? 'Validando…' : 'Validar'}
            </button>
            {dirty && (
              <button
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setDraft(null)}
                title="Voltar ao compose salvo"
              >
                Descartar alterações
              </button>
            )}
          </div>
          <input
            className="input min-w-0 flex-1 basis-56 sm:max-w-sm md:ml-auto"
            placeholder="Mensagem do commit (opcional)"
            maxLength={200}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            aria-label="Mensagem do commit"
          />
          <div className="flex shrink-0 items-center gap-2">
            <button className="btn" disabled={!dirty || busy} onClick={() => doSave(false)}>
              Salvar sem aplicar
            </button>
            <button className="btn btn-primary" disabled={!dirty || busy} onClick={() => doSave(true)}>
              {save.isPending ? 'Salvando…' : 'Salvar e aplicar'}
            </button>
          </div>
        </div>
      )}

      {checked && (
        <div className="card flex flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${checked.valid ? 'bg-ok-soft text-ok' : 'bg-err-soft text-err'}`}>
              {checked.valid ? 'Compose válido' : 'Compose inválido'}
            </span>
            {checkStale && (
              <span className="text-warn text-xs">O texto mudou depois da validação; valide de novo.</span>
            )}
            <button className="btn btn-ghost btn-sm ml-auto" onClick={() => check.reset()}>
              Fechar
            </button>
          </div>
          {checked.errors.length > 0 && (
            <ul className="text-err flex list-disc flex-col gap-0.5 pl-5 font-mono text-xs">
              {checked.errors.map((e, i) => (
                <li key={i} className="break-words whitespace-pre-wrap">
                  {e}
                </li>
              ))}
            </ul>
          )}
          {checked.introducedDangers.length > 0 && (
            <div className="bg-err-soft text-err rounded-md px-3 py-2 text-xs">
              <div className="font-semibold">Esta mudança introduz itens perigosos; salvar vai pedir confirmação:</div>
              <ul className="mt-1 list-disc pl-5">
                {checked.introducedDangers.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          <IssueList issues={checked.issues} />
          <div>
            <div className="text-muted mb-1 text-xs font-semibold ">Diferenças</div>
            {checked.diff.trim() ? (
              <DiffView diff={checked.diff} />
            ) : (
              <div className="text-muted text-xs">Sem diferenças em relação à versão salva.</div>
            )}
          </div>
        </div>
      )}

      {result && (
        <OutputPanel
          title={result.commit ? `Saída · ${shortHash(result.commit.hash)} ${result.commit.message}` : 'Saída'}
          output={result.output}
        />
      )}
    </div>
  )
}

// --- Histórico ---------------------------------------------------------------------------

function HistoryTab({
  d,
  canWrite,
  dirty,
  onRolledBack,
}: {
  d: StackDetail
  canWrite: boolean
  dirty: boolean
  onRolledBack: () => void
}) {
  const [result, setResult] = useState<StackChangeResult | null>(null)
  const rollback = useOpMutation('stack.rollback', {
    success: (_out, input) => `${d.name} voltou para a versão ${shortHash(input.commit)}.`,
    errorPrefix: () => 'Voltar versão',
    invalidate: STACK_READS,
    onSuccess: (out) => {
      onRolledBack()
      setResult(out)
    },
  })

  if (!d.history.length) return <Empty>Sem histórico ainda.</Empty>
  const head = d.lastCommit?.hash ?? d.history[0]?.hash

  const run = (hash: string) => {
    if (dirty && !window.confirm('O compose tem alterações não salvas que serão descartadas. Continuar?')) return
    rollback.mutate({ name: d.name, commit: hash })
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="card overflow-hidden">
        <ul className="divide-line divide-y">
          {d.history.map((c) => {
            const current = c.hash === head
            const busy = rollback.isPending && rollback.variables?.commit === c.hash
            return (
              <li key={c.hash} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted font-mono text-xs" title={c.hash}>
                      {shortHash(c.hash)}
                    </span>
                    <span className="min-w-0 text-sm break-words">{c.message}</span>
                    {current && <span className="badge bg-accent-soft text-fg">atual</span>}
                  </div>
                  <div className="text-muted text-xs">
                    {c.author} · <span title={formatDateTime(c.at)}>{relativeTime(c.at)}</span>
                  </div>
                </div>
                {!current && (
                  <button
                    className="btn btn-sm self-start sm:self-auto"
                    disabled={!canWrite || rollback.isPending}
                    title={canWrite ? undefined : 'Você não tem permissão para editar stacks'}
                    onClick={() => run(c.hash)}
                  >
                    {busy ? 'Voltando…' : 'Voltar para esta versão'}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      </div>
      {result && <OutputPanel title="Saída do rollback" output={result.output} />}
    </div>
  )
}

// --- Ações --------------------------------------------------------------------------------

function ActionsTab({ d, canWrite }: { d: StackDetail; canWrite: boolean }) {
  const [result, setResult] = useState<{ title: string; out: StackChangeResult } | null>(null)
  const up = useOpMutation('stack.up', {
    success: () => `${d.name} aplicado.`,
    errorPrefix: () => 'Aplicar',
    invalidate: STACK_READS,
    onSuccess: (out) => setResult({ title: 'Saída do up -d', out }),
  })
  const pull = useOpMutation('stack.update_images', {
    success: () => `Imagens de ${d.name} atualizadas.`,
    errorPrefix: () => 'Atualizar imagens',
    invalidate: [...STACK_READS, 'images.list', 'stack.snapshots'],
    onSuccess: (out) => setResult({ title: 'Saída da atualização de imagens', out }),
  })
  const choice = useSnapshotChoice(canWrite ? d.name : null)
  const busy = up.isPending || pull.isPending
  const noPerm = canWrite ? undefined : 'Você não tem permissão para editar stacks'

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="card flex flex-col gap-2 p-3">
          <div className="font-semibold">Aplicar (up -d)</div>
          <p className="text-muted flex-1 text-sm">
            Roda <code className="font-mono text-xs">docker compose up -d</code> com o compose salvo: cria ou recria só
            o que mudou.
          </p>
          <button
            className="btn btn-primary self-start"
            disabled={!canWrite || busy}
            title={noPerm}
            onClick={() => up.mutate({ name: d.name })}
          >
            {up.isPending ? 'Aplicando…' : 'Aplicar (up -d)'}
          </button>
        </div>
        <div className="card flex flex-col gap-2 p-3">
          <div className="font-semibold">Atualizar imagens</div>
          <p className="text-muted flex-1 text-sm">
            Baixa as versões mais novas das imagens (<code className="font-mono text-xs">pull</code>) e recria os
            containers que mudaram. Se não ficarem saudáveis, volta sozinho para as imagens de antes.
          </p>
          {canWrite && <SnapshotOption choice={choice} />}
          <button
            className="btn self-start"
            disabled={!canWrite || busy}
            title={noPerm}
            onClick={() => pull.mutate({ name: d.name, snapshot: choice.snapshot })}
          >
            {pull.isPending ? 'Atualizando…' : 'Atualizar imagens'}
          </button>
        </div>
      </div>
      {busy && <div className="text-muted text-xs">Executando, isso pode levar alguns minutos…</div>}
      {result && <OutputPanel title={result.title} output={result.out.output} />}
    </div>
  )
}
