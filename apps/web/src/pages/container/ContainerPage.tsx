import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useAuth } from '../../auth/AuthContext'
import { HttpError } from '../../lib/api'
import { relativeTime } from '../../lib/format'
import { containerActionHints } from '../../lib/permissions'
import { useOp } from '../../lib/queries'
import { ContainerActions } from '../../components/ContainerActions'
import {
  ErrorBox,
  HealthBadge,
  ProtectedMark,
  PageHeader,
  Spinner,
  StateDot,
  STATE_LABELS,
  Tabs,
  type TabDef,
} from '../../components/ui'
import { LogsTab } from './LogsTab'
import { ResourcesTab } from './ResourcesTab'
import { DetailsTab } from './DetailsTab'
import { FilesTab, normalizeTyped } from './FilesTab'

// xterm é pesado: só carrega quando a aba Terminal é aberta.
const TerminalTab = lazy(() => import('./TerminalTab'))

type TabId = 'logs' | 'terminal' | 'files' | 'resources' | 'details'
const TAB_IDS: TabId[] = ['logs', 'terminal', 'files', 'resources', 'details']

export function ContainerPage() {
  const ref = useParams().ref ?? ''
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const inspect = useOp('container.inspect', { ref }, { refetchInterval: 5_000 })
  // Para ligar o container ao stack dele (o container conhece o projeto compose, a rota usa o nome do stack).
  const stacks = useOp('stacks.list', {}, { staleTime: 30_000, enabled: can('stacks.read') && !!inspect.data?.stack })

  const requested = params.get('tab') as TabId | null
  const fallback: TabId = can('logs.read') ? 'logs' : 'resources'
  const tab: TabId = requested && TAB_IDS.includes(requested) ? requested : fallback
  const setTab = (t: TabId) => setParams({ tab: t }, { replace: true })
  // Pasta aberta na aba Arquivos fica na URL: recarregar e "voltar" do navegador funcionam.
  const fsPath = normalizeTyped(params.get('path') ?? '/') ?? '/'
  const setFsPath = (p: string) => setParams(p === '/' ? { tab: 'files' } : { tab: 'files', path: p })

  // Logs e terminal continuam montados depois de abertos, para a sessão não cair ao trocar de aba.
  const [visited, setVisited] = useState<Set<TabId>>(() => new Set([tab]))
  useEffect(() => {
    setVisited((v) => (v.has(tab) ? v : new Set(v).add(tab)))
  }, [tab])

  if (inspect.isPending) return <Spinner label="Carregando container…" />
  if (inspect.isError) {
    return (
      <div className="flex flex-col gap-3">
        <BackLink />
        <PageHeader
          title={
            inspect.error instanceof HttpError && inspect.error.status === 404
              ? 'Container não encontrado'
              : `Container: ${ref}`
          }
        />
        <ErrorBox
          error={
            inspect.error instanceof HttpError && inspect.error.status === 404
              ? new Error(`Container “${ref}” não encontrado.`)
              : inspect.error
          }
          onRetry={() => void inspect.refetch()}
        />
      </div>
    )
  }

  const c = inspect.data
  const hints = containerActionHints(c, can)
  const showFiles = can('terminal.open') && !c.protected
  const tabs: TabDef<TabId>[] = [
    ...(can('logs.read') ? [{ id: 'logs' as const, label: 'Logs' }] : []),
    ...(hints.terminal.visible
      ? [
          {
            id: 'terminal' as const,
            label: 'Terminal',
            disabled: hints.terminal.disabled && tab !== 'terminal',
            hint: hints.terminal.reason,
          },
        ]
      : []),
    // Ler arquivos de dentro do container vale o mesmo que o terminal (terminal.open); protegido fica de fora.
    ...(showFiles ? [{ id: 'files' as const, label: 'Arquivos' }] : []),
    { id: 'resources', label: 'Recursos' },
    { id: 'details', label: 'Detalhes' },
  ]
  const stackName = c.stack ? stacks.data?.find((s) => s.project === c.stack)?.name : undefined
  const ports = [
    ...new Set(c.ports.filter((p) => p.publicPort).map((p) => `${p.publicPort}→${p.privatePort}/${p.type}`)),
  ]

  return (
    <div className="flex flex-col">
      <BackLink />
      {c.stack && (
        <Link to={`/apps?sel=${encodeURIComponent(c.stack)}`} className="text-muted text-xs mb-3">
          Voltar ao app →
        </Link>
      )}
      <div className="card mb-4 p-3 md:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StateDot state={c.state} />
              <h1 tabIndex={-1} className="truncate font-mono text-[1.75rem] font-semibold">
                {c.name}
              </h1>
              {c.protected && <ProtectedMark />}
              <HealthBadge health={c.health} />
              <span className="badge">{STATE_LABELS[c.state] ?? c.state}</span>
            </div>
            <div className="text-muted mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <span className="font-mono" title="Imagem">
                {c.image}
              </span>
              <span>{c.status}</span>
              {c.stack && (
                <span>
                  stack{' '}
                  {stackName ? (
                    <Link
                      to={`/stacks/${encodeURIComponent(stackName)}`}
                      className="text-fg font-medium hover:underline"
                    >
                      {c.stack}
                    </Link>
                  ) : (
                    <strong className="text-fg font-medium">{c.stack}</strong>
                  )}
                </span>
              )}
              {c.startedAt && c.state === 'running' && <span>iniciado {relativeTime(c.startedAt)}</span>}
              {ports.length > 0 && <span className="font-mono">{ports.join(' · ')}</span>}
              <span className="text-muted font-mono" title={c.id}>
                {c.id.slice(0, 12)}
              </span>
            </div>
          </div>
          <ContainerActions
            container={c}
            showNav={false}
            size="md"
            onRemoved={() => navigate('/', { replace: true })}
          />
        </div>
        {c.protected && (
          <div className="bg-warn-soft text-warn mt-3 rounded-md px-3 py-1.5 text-xs">
            Container protegido: não pode ser parado, o terminal é bloqueado e só Admin pode reiniciar.
          </div>
        )}
      </div>

      <Tabs tabs={tabs} value={tab} onChange={setTab}>
        {visited.has('logs') && can('logs.read') && (
          <div hidden={tab !== 'logs'}>
            <LogsTab key={c.id} containerRef={ref} active={tab === 'logs'} />
          </div>
        )}
        {visited.has('terminal') && hints.terminal.visible && (
          <div hidden={tab !== 'terminal'}>
            <TerminalGate disabledReason={hints.terminal.disabled ? hints.terminal.reason : undefined}>
              <Suspense fallback={<Spinner label="Carregando terminal…" />}>
                <TerminalTab key={c.id} containerRef={ref} active={tab === 'terminal'} />
              </Suspense>
            </TerminalGate>
          </div>
        )}
        {tab === 'files' && showFiles && (
          <FilesTab key={c.id} containerRef={ref} running={c.state === 'running'} path={fsPath} onPath={setFsPath} />
        )}
        {tab === 'files' && !showFiles && (
          <div className="card text-muted p-4 text-sm">
            {c.protected
              ? 'Container protegido: os arquivos de dentro dele não podem ser abertos pelo painel.'
              : 'Você não tem permissão para ver os arquivos deste container.'}
          </div>
        )}
        {tab === 'resources' && <ResourcesTab containerRef={ref} running={c.state === 'running'} />}
        {tab === 'details' && <DetailsTab detail={c} />}
      </Tabs>
    </div>
  )
}

/** Não abre o WebSocket do terminal quando a regra já diz que vai ser negado. */
function TerminalGate({ disabledReason, children }: { disabledReason?: string; children: ReactNode }) {
  const [started, setStarted] = useState(!disabledReason)
  useEffect(() => {
    if (!disabledReason) setStarted(true)
  }, [disabledReason])
  if (!started) {
    return <div className="card text-muted p-4 text-sm">{disabledReason}</div>
  }
  return <>{children}</>
}

function BackLink() {
  return (
    <Link to="/apps" className="text-muted hover:text-fg mb-3 inline-flex w-fit items-center gap-1 text-sm">
      ← Apps
    </Link>
  )
}
