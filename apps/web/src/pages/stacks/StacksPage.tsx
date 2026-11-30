import { Link, useNavigate } from 'react-router'
import type { ImportCandidate, StackSummary } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { STACK_READS, useOp, useOpMutation } from '../../lib/queries'
import { CommitLine, IssueBadges } from '../../components/stack'
import { Empty, ErrorBox, PageHeader, Spinner } from '../../components/ui'

export function StacksPage() {
  const { can } = useAuth()
  return (
    <>
      <PageHeader title="Stacks" subtitle="Projetos docker compose versionados em git neste servidor." />
      <StackList />
      {can('stacks.write') && <ImportSection />}
    </>
  )
}

export function RunningBadge({ running, total }: { running: number; total: number }) {
  const cls =
    total === 0 || running === 0
      ? 'bg-surface-3 text-muted'
      : running < total
        ? 'bg-warn-soft text-warn'
        : 'bg-ok-soft text-ok'
  return (
    <span className={`badge tabular-nums ${cls}`} title={`${running} de ${total} containers em execução`}>
      {running}/{total} rodando
    </span>
  )
}

function StackList() {
  const q = useOp('stacks.list', {}, { refetchInterval: 10_000 })
  if (q.isPending) return <Spinner label="Carregando stacks…" />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const rows = [...q.data].sort((a, b) => a.name.localeCompare(b.name))
  if (!rows.length) return <Empty>Nenhum stack ainda. Importe um projeto compose abaixo para começar.</Empty>
  return (
    <section aria-label="Stacks" className="card overflow-hidden">
      <ul className="divide-line divide-y">
        {rows.map((s) => (
          <StackRow key={s.name} s={s} />
        ))}
      </ul>
    </section>
  )
}

function StackRow({ s }: { s: StackSummary }) {
  return (
    <li className="flex flex-col gap-2 px-3 py-3 lg:flex-row lg:items-start lg:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/stacks/${encodeURIComponent(s.name)}`}
            className="font-mono text-sm font-semibold hover:underline"
          >
            {s.name}
          </Link>
          {s.project !== s.name && (
            <span className="text-muted text-xs" title="Projeto compose">
              projeto <span className="font-mono">{s.project}</span>
            </span>
          )}
          <RunningBadge running={s.running} total={s.total} />
        </div>
        {s.services.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {s.services.map((svc) => (
              <span key={svc} className="badge bg-surface-2 text-fg font-mono font-normal">
                {svc}
              </span>
            ))}
          </div>
        )}
        {s.issues.length > 0 && (
          <div className="mt-2">
            <IssueBadges issues={s.issues} />
          </div>
        )}
      </div>
      <div className="min-w-0 lg:w-80 lg:shrink-0">
        {s.lastCommit ? <CommitLine commit={s.lastCommit} /> : <span className="text-muted text-xs">sem commits</span>}
      </div>
    </li>
  )
}

// --- Importação ---------------------------------------------------------------------

const KIND_LABEL: Record<ImportCandidate['kind'], { label: string; hint: string }> = {
  'in-place': { label: 'versionar no lugar', hint: 'O compose já está na raiz de stacks e só passa a ser versionado.' },
  copy: {
    label: 'copiar para a raiz',
    hint: 'O compose é copiado para a raiz de stacks; o projeto continua usando a pasta original.',
  },
}

export function ImportSection() {
  const q = useOp('stacks.import_candidates', {}, { refetchInterval: 30_000 })
  return (
    <section aria-label="Importar projetos" className="mt-6">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        <h2 className="text-base font-semibold">Importar projetos</h2>
        <span className="text-muted text-sm">Projetos compose rodando que ainda não são stacks.</span>
      </div>
      {q.isPending && <Spinner label="Procurando projetos…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && q.data.length === 0 && <Empty>Nenhum projeto para importar.</Empty>}
      {q.data && q.data.length > 0 && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {q.data.map((c) => (
            <CandidateCard key={c.project} c={c} />
          ))}
        </div>
      )}
    </section>
  )
}

function CandidateCard({ c }: { c: ImportCandidate }) {
  const navigate = useNavigate()
  const imp = useOpMutation('stack.import', {
    success: (out) => `Projeto ${c.project} importado como stack ${out.name}.`,
    errorPrefix: () => c.project,
    invalidate: STACK_READS,
    onSuccess: (out) => navigate(`/stacks/${encodeURIComponent(out.name)}`),
  })
  const kind = KIND_LABEL[c.kind]
  return (
    <div className="card flex min-w-0 flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold">{c.project}</span>
        <span className="badge bg-info-soft text-info" title={kind.hint}>
          {kind.label}
        </span>
        <span className="text-muted text-xs">{c.running} rodando</span>
        <button
          className="btn btn-primary btn-sm ml-auto"
          disabled={imp.isPending}
          onClick={() => imp.mutate({ project: c.project })}
        >
          {imp.isPending ? 'Importando…' : 'Importar'}
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-muted">Compose</dt>
        <dd className="font-mono break-all">{c.composeFile}</dd>
        <dt className="text-muted">Destino</dt>
        <dd className="font-mono break-all">{c.targetDir}</dd>
        <dt className="text-muted">Diretório do projeto</dt>
        <dd className="font-mono break-all">{c.projectDirectory}</dd>
        {c.services.length > 0 && (
          <>
            <dt className="text-muted">Serviços</dt>
            <dd className="font-mono break-all">{c.services.join(', ')}</dd>
          </>
        )}
      </dl>
      {c.note && <div className="bg-warn-soft text-warn rounded-md px-2.5 py-1.5 text-xs">{c.note}</div>}
    </div>
  )
}
