import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { AppDetail } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { HttpError } from '../../lib/api'
import { APP_READS, opKey, useAppRoutes, useOp, useOpMutation } from '../../lib/queries'
import { useUnsavedGuard } from '../../lib/useUnsavedGuard'
import { CopyButton } from '../../components/CopyButton'
import { Dialog } from '../../components/Dialog'
import { Empty, ErrorBox, Spinner, Tabs, type TabDef } from '../../components/ui'
import { useApps } from '../../lib/useApps'
import { AppStateBadge } from '../../components/AppStateBadge'
import { RunningBadge } from '../stacks/StacksPage'
import {
  DeploymentBadge,
  DeploymentLogViewer,
  DeploymentMeta,
  EnvEditor,
  envErrors,
  envRowsFromSpec,
  envRowsToSpec,
  isDeployBusy,
  reasonLabel,
  SourceBadge,
  UrlList,
  withRoutes,
  type EnvRow,
} from './common'

type TabId = 'deploys' | 'env' | 'config' | 'remove'

export function AppPage() {
  const name = useParams().name ?? ''
  return <AppView key={name} name={name} />
}

function AppView({ name }: { name: string }) {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const detail = useOp('app.read', { name }, { refetchInterval: 5_000 })

  const tabs: TabDef<TabId>[] = [
    { id: 'deploys', label: 'Deploys' },
    { id: 'env', label: 'Variáveis' },
    { id: 'config', label: 'Configuração' },
    ...(can('system.write') ? [{ id: 'remove' as const, label: 'Remover' }] : []),
  ]
  const requested = params.get('tab') as TabId | null
  const tab: TabId = requested && tabs.some((t) => t.id === requested) ? requested : 'deploys'
  const setTab = (t: TabId) => setParams({ tab: t }, { replace: true })
  const showDeployment = (id: string) => setParams({ tab: 'deploys', deployment: id }, { replace: true })

  if (detail.isPending) return <Spinner label="Carregando app…" />
  if (detail.isError) {
    return (
      <div className="flex flex-col gap-3">
        <BackLink />
        <ErrorBox
          error={
            detail.error instanceof HttpError && detail.error.status === 404
              ? new Error(`App “${name}” não encontrado.`)
              : detail.error
          }
          onRetry={() => void detail.refetch()}
        />
      </div>
    )
  }
  const d = detail.data

  return (
    <div className="flex flex-col">
      <BackLink />
      <AppHeader d={d} />
      <Tabs tabs={tabs} value={tab} onChange={setTab}>
        {tab === 'deploys' && <DeploysTab d={d} selected={params.get('deployment')} onSelect={showDeployment} />}
        {tab === 'env' && <EnvTab d={d} onDeployed={showDeployment} />}
        {tab === 'config' && <ConfigTab d={d} />}
        {tab === 'remove' && <RemoveTab d={d} />}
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

function AppHeader({ d }: { d: AppDetail }) {
  const { can } = useAuth()
  const routes = useAppRoutes()
  const last = d.lastDeployment
  const apps = useApps()
  const current = apps.data.find((item) => item.kind === 'app' && item.name === d.name)
  return (
    <div className="card mb-4 flex flex-col gap-2 p-3 md:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 tabIndex={-1} className="text-[1.75rem] font-semibold">
          {d.name}
        </h1>
        <RunningBadge running={d.running} total={d.total} />
        {!apps.loading && !apps.error && current && <AppStateBadge value={current} />}
        {last && <DeploymentMeta d={last} />}
      </div>
      <SourceBadge type={d.sourceType} label={d.sourceLabel} />
      <UrlList urls={withRoutes(d.urls, routes.data?.routes, d.name)} />
      {can('stacks.read') && (
        <Link to={`/stacks/${encodeURIComponent(d.name)}`} className="btn btn-ghost self-start">
          Compose e histórico →
        </Link>
      )}
    </div>
  )
}

// --- Deploys -------------------------------------------------------------------------------

function DeploysTab({
  d,
  selected,
  onSelect,
}: {
  d: AppDetail
  selected: string | null
  onSelect: (id: string) => void
}) {
  const { can } = useAuth()
  const canWrite = can('stacks.write')
  const deploy = useOpMutation('app.deploy', {
    success: () => `Redeploy de ${d.name} iniciado.`,
    errorPrefix: () => 'Redeploy',
    invalidate: APP_READS,
    onSuccess: (out) => onSelect(out.deploymentId),
  })
  const sorted = [...d.deployments].sort((a, b) => b.startedAt - a.startedAt)
  const latest = sorted[0] ?? null
  const current = selected ?? latest?.id ?? null
  const busy = !!latest && isDeployBusy(latest.status)
  const unhealthy = latest?.status === 'failed' || (latest?.status === 'healthy' && d.total > 0 && d.running < d.total)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className="btn btn-primary"
          disabled={!canWrite || deploy.isPending || busy}
          title={
            !canWrite ? 'Você não tem permissão para editar stacks' : busy ? 'Já há um deploy em andamento' : undefined
          }
          onClick={() => deploy.mutate({ name: d.name })}
        >
          {deploy.isPending ? 'Iniciando…' : 'Redeploy'}
        </button>
        <span className="text-muted text-xs">
          {d.sourceType === 'git'
            ? 'Busca o último commit do branch, constrói e sobe de novo.'
            : d.sourceType === 'image'
              ? 'Baixa a imagem de novo e recria os containers.'
              : 'Constrói e sobe de novo.'}
        </span>
      </div>
      {d.spec.source.type === 'git' && <AutoDeployToggle d={d} canWrite={canWrite} />}
      {unhealthy && (
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs">
          {latest?.status === 'failed' ? 'O último deploy falhou.' : 'Nem todos os containers estão rodando.'} Para
          voltar a uma versão anterior do compose, use o{' '}
          <Link to={`/stacks/${encodeURIComponent(d.name)}?tab=history`} className="font-semibold underline">
            histórico do stack
          </Link>
          .
        </div>
      )}
      {!sorted.length ? (
        <Empty>Nenhum deploy ainda.</Empty>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <div className="card h-fit overflow-hidden">
            <ul className="divide-line max-h-[60vh] divide-y overflow-y-auto">
              {sorted.map((dep) => (
                <li key={dep.id}>
                  <button
                    className={`flex w-full flex-col gap-1 px-3 py-2 text-left ${dep.id === current ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
                    aria-current={dep.id === current}
                    onClick={() => onSelect(dep.id)}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <DeploymentBadge status={dep.status} />
                      <span className="text-xs font-medium">{reasonLabel(dep.reason)}</span>
                      {dep.sourceRef && (
                        <span className="text-muted truncate font-mono text-xs" title={dep.sourceRef}>
                          {dep.sourceRef.slice(0, 12)}
                        </span>
                      )}
                    </span>
                    <DeploymentMeta d={dep} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {current && <DeploymentLogViewer key={current} id={current} />}
        </div>
      )}
    </div>
  )
}

function AutoDeployToggle({ d, canWrite }: { d: AppDetail; canWrite: boolean }) {
  const qc = useQueryClient()
  const src = d.spec.source
  const set = useOpMutation('app.set_auto_deploy', {
    success: (_out, input) =>
      input.enabled ? `Deploy automático de ${d.name} ligado.` : `Deploy automático de ${d.name} desligado.`,
    errorPrefix: () => 'Deploy automático',
    invalidate: ['apps.list', 'app.read'],
    // Já grava no cache, para o interruptor não voltar à posição antiga até o refetch.
    onSuccess: (_out, input) =>
      qc.setQueryData<AppDetail>(opKey('app.read', { name: d.name }), (old) =>
        old && old.spec.source.type === 'git'
          ? { ...old, spec: { ...old.spec, source: { ...old.spec.source, autoDeploy: input.enabled } } }
          : old,
      ),
  })
  if (src.type !== 'git') return null
  // Enquanto salva, mostra o valor pedido (o app.read só volta no próximo refetch).
  const on = set.isPending && set.variables ? set.variables.enabled : src.autoDeploy
  return (
    <div className="card flex flex-col gap-0.5 px-3 py-2">
      <label
        className={`flex items-center gap-2 text-sm font-medium select-none ${!canWrite || set.isPending ? 'opacity-60' : 'cursor-pointer'}`}
      >
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={!canWrite || set.isPending}
          title={canWrite ? undefined : 'Você não tem permissão para editar stacks'}
          onChange={(e) => set.mutate({ name: d.name, enabled: e.target.checked })}
        />
        Deploy automático a cada push
      </label>
      <p className="text-muted text-xs">
        O servidor confere o branch <span className="font-mono">{src.branch}</span> a cada 2 min e faz o deploy sozinho
        quando chega commit novo.
      </p>
    </div>
  )
}

// --- Variáveis -------------------------------------------------------------------------------

function EnvTab({ d, onDeployed }: { d: AppDetail; onDeployed: (id: string) => void }) {
  const { can } = useAuth()
  const canWrite = can('stacks.write')
  const [rows, setRows] = useState<EnvRow[]>(() => envRowsFromSpec(d.spec.env))
  const [base, setBase] = useState(() => JSON.stringify(envRowsToSpec(envRowsFromSpec(d.spec.env))))
  const current = JSON.stringify(envRowsToSpec(rows))
  const dirty = current !== base
  useUnsavedGuard(dirty, 'As variáveis têm alterações não salvas. Sair e descartar?')

  const save = useOpMutation('app.update_env', {
    success: () => `Variáveis de ${d.name} salvas. Reiniciando…`,
    errorPrefix: () => 'Salvar variáveis',
    invalidate: APP_READS,
    onSuccess: (out) => {
      setBase(current)
      onDeployed(out.deploymentId)
    },
  })
  const hasErrors = envErrors(rows).size > 0

  return (
    <div className="flex flex-col gap-3">
      <div className="card flex flex-col gap-3 p-3 md:p-4">
        <p className="text-muted text-sm">
          Segredos aparecem como <span className="font-mono">••••••</span>: o valor atual é mantido a menos que você
          clique em “Substituir”. Salvar reinicia o app com as novas variáveis.
        </p>
        <EnvEditor rows={rows} onChange={setRows} readOnly={!canWrite} />
      </div>
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          {dirty && (
            <button
              className="btn btn-ghost"
              disabled={save.isPending}
              onClick={() => {
                setRows(envRowsFromSpec(d.spec.env))
                setBase(JSON.stringify(envRowsToSpec(envRowsFromSpec(d.spec.env))))
              }}
            >
              Descartar alterações
            </button>
          )}
          {hasErrors && <span className="text-warn text-xs">Corrija as variáveis destacadas.</span>}
          <button
            className="btn btn-primary ml-auto"
            disabled={!dirty || hasErrors || save.isPending}
            onClick={() => save.mutate({ name: d.name, env: envRowsToSpec(rows) })}
          >
            {save.isPending ? 'Salvando…' : 'Salvar e reiniciar'}
          </button>
        </div>
      )}
    </div>
  )
}

// --- Configuração ---------------------------------------------------------------------------

const BIND_LABEL = { tailscale: 'Tailscale', local: 'só no servidor', all: 'todas as interfaces' } as const

function ConfigTab({ d }: { d: AppDetail }) {
  const s = d.spec
  const src = s.source
  return (
    <div className="flex flex-col gap-3">
      <div className="card p-3 md:p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">Especificação</h2>
          <Link to={`/stacks/${encodeURIComponent(d.name)}`} className="btn btn-sm ml-auto">
            Editar compose avançado
          </Link>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Origem</dt>
          <dd className="min-w-0">
            <SourceBadge type={src.type} />
          </dd>
          {src.type === 'image' && (
            <>
              <dt className="text-muted">Imagem</dt>
              <dd className="font-mono break-all">{src.image}</dd>
            </>
          )}
          {src.type === 'git' && (
            <>
              <dt className="text-muted">Repositório</dt>
              <dd className="font-mono break-all">{src.url}</dd>
              <dt className="text-muted">Branch</dt>
              <dd className="font-mono">{src.branch}</dd>
              <dt className="text-muted">Deploy automático</dt>
              <dd>{src.autoDeploy ? 'ligado (a cada push)' : 'desligado'}</dd>
            </>
          )}
          {(src.type === 'git' || src.type === 'upload') && (
            <>
              <dt className="text-muted">Contexto</dt>
              <dd className="font-mono break-all">{src.context}</dd>
              <dt className="text-muted">Dockerfile</dt>
              <dd className="font-mono break-all">{src.dockerfile}</dd>
            </>
          )}
          {src.type === 'upload' && (
            <>
              <dt className="text-muted">Pacote</dt>
              <dd className="font-mono break-all">{src.uploadId}</dd>
            </>
          )}
          {src.type !== 'compose' && (
            <>
              <dt className="text-muted">Portas</dt>
              <dd className="font-mono">
                {s.ports.length
                  ? s.ports.map((p, i) => (
                      <div key={i}>
                        {p.host} → {p.container}/{p.protocol}{' '}
                        <span className="text-muted font-sans text-xs">({BIND_LABEL[p.bind]})</span>
                      </div>
                    ))
                  : '—'}
              </dd>
              <dt className="text-muted">Volumes</dt>
              <dd className="font-mono">
                {s.volumes.length
                  ? s.volumes.map((v, i) => (
                      <div key={i}>
                        {v.target}{' '}
                        <span className="text-muted font-sans text-xs">
                          ({v.kind === 'dir' ? 'pasta no stack' : 'volume do Docker'})
                        </span>
                      </div>
                    ))
                  : '—'}
              </dd>
              <dt className="text-muted">Memória</dt>
              <dd>{s.memoryMb ? `${s.memoryMb} MB` : 'sem limite'}</dd>
              <dt className="text-muted">CPUs</dt>
              <dd>{s.cpus ?? 'sem limite'}</dd>
            </>
          )}
          <dt className="text-muted">Variáveis</dt>
          <dd className="font-mono">{s.env.length ? s.env.map((e) => e.key).join(', ') : '—'}</dd>
        </dl>
        {src.type === 'compose' && (
          <p className="text-muted mt-2 text-xs">
            Compose próprio: portas, volumes e limites estão no próprio compose.
          </p>
        )}
      </div>
      {d.deployKey && (
        <div className="card flex flex-col gap-2 p-3 md:p-4">
          <h2 className="text-base font-semibold">Deploy key</h2>
          <p className="text-muted text-xs">
            Cadastrada em <strong>GitHub → repositório → Settings → Deploy keys → Add</strong> (somente leitura).
          </p>
          <pre className="bg-code-bg text-code-fg overflow-x-auto rounded-md p-2 font-mono text-xs break-all whitespace-pre-wrap">
            {d.deployKey}
          </pre>
          <div>
            <CopyButton text={d.deployKey} label="Copiar chave pública" />
          </div>
        </div>
      )}
    </div>
  )
}

// --- Remover ------------------------------------------------------------------------------

function RemoveTab({ d }: { d: AppDetail }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [removeData, setRemoveData] = useState(false)
  const remove = useOpMutation('app.remove', {
    success: () => `App ${d.name} removido.`,
    errorPrefix: () => 'Remover app',
    invalidate: APP_READS,
    onSuccess: () => navigate('/apps'),
  })
  return (
    <div className="card flex flex-col gap-2 p-3 md:p-4">
      <h2 className="text-base font-semibold">Remover app</h2>
      <p className="text-muted text-sm">
        Para os containers e apaga o stack. Por padrão, volumes e a pasta de dados são mantidos.
      </p>
      <div>
        <button className="btn btn-danger" onClick={() => setOpen(true)}>
          Remover {d.name}…
        </button>
      </div>
      <Dialog
        open={open}
        title={`Remover ${d.name}`}
        onClose={() => setOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setOpen(false)}>
              Cancelar
            </button>
            <button
              className="btn btn-danger"
              data-autofocus
              disabled={remove.isPending}
              onClick={() => {
                setOpen(false)
                remove.mutate({ name: d.name, removeData })
              }}
            >
              Continuar
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>Os containers de {d.name} serão parados e removidos. Você ainda vai confirmar digitando o nome.</p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={removeData}
              onChange={(e) => setRemoveData(e.target.checked)}
            />
            <span>
              Apagar também os dados (volumes e pasta)
              {removeData && (
                <span className="text-err block text-xs">Isso não tem volta: os dados do app somem de vez.</span>
              )}
            </span>
          </label>
        </div>
      </Dialog>
    </div>
  )
}
