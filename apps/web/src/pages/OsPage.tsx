// Sistema operacional do servidor: atualizações do apt, reinício e serviços do systemd.
// Tudo que muda o servidor passa pela confirmação do core (texto montado lá, não aqui).
import { useMemo, useState, type ReactNode } from 'react'
import type { OsJob, OsStatus, SystemService } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { formatDateTime, formatDuration, relativeTime } from '../lib/format'
import { useOp, useOpMutation } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'
import { InlineSpinner } from './stacks/DataTab'

const OS_READS = ['os.status', 'os.job_log'] as const

export function OsPage() {
  const q = useOp('os.status', {}, { refetchInterval: (query) => (query.state.data?.job?.state === 'running' ? 5_000 : 60_000) })
  return (
    <>
      <PageHeader
        title="Sistema operacional"
        subtitle="Atualizações do sistema, reinício e serviços do servidor. As ações rodam como root no servidor e passam por confirmação."
      />
      <div className="flex flex-col gap-5">
        {q.isPending && <Spinner label="Lendo o sistema do servidor…" />}
        {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
        {q.data && (
          <>
            <Overview s={q.data} />
            {q.data.job && <JobCard job={q.data.job} />}
            <Updates s={q.data} />
          </>
        )}
        <Services />
      </div>
    </>
  )
}

function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Overview({ s }: { s: OsStatus }) {
  const { can } = useAuth()
  const [rebootAt, setRebootAt] = useState<number | null>(null)
  const reboot = useOpMutation('os.reboot', {
    success: () => 'Reinício agendado: o servidor reinicia em 15 s.',
    errorPrefix: () => 'Reiniciar',
    onSuccess: (out) => setRebootAt(out.at),
  })
  const running = s.job?.state === 'running'
  return (
    <Section id="os-overview" title="Máquina">
      <div className="card flex flex-wrap items-start gap-x-6 gap-y-3 p-3 text-sm">
        <Fact label="Sistema" value={s.os || '?'} />
        <Fact label="Nome" value={<span className="font-mono">{s.hostname}</span>} />
        <Fact label="Kernel" value={<span className="font-mono">{s.kernel}</span>} />
        <Fact label="Ligado há" value={formatDuration(s.uptimeSec * 1000)} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
          {s.rebootRequired ? (
            <span className="badge bg-warn-soft text-warn" title={s.rebootPackages.join(', ')}>
              pede reinício
            </span>
          ) : (
            <span className="badge">sem reinício pendente</span>
          )}
          {can('system.write') && (
            <button className="btn btn-sm" disabled={reboot.isPending || running || rebootAt !== null} onClick={() => reboot.mutate({})}>
              {reboot.isPending ? 'Agendando…' : 'Reiniciar o servidor'}
            </button>
          )}
        </div>
      </div>
      {rebootAt !== null && (
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs" role="status">
          O servidor reinicia às {formatDateTime(rebootAt)}. O painel cai e volta sozinho quando o servidor subir (normalmente 1 a 3 minutos); recarregue a página
          depois.
        </div>
      )}
      {s.rebootRequired && s.rebootPackages.length > 0 && (
        <p className="text-muted text-xs">
          Pediram o reinício: <span className="font-mono">{s.rebootPackages.slice(0, 8).join(', ')}</span>
          {s.rebootPackages.length > 8 && ` e mais ${s.rebootPackages.length - 8}`}.
        </p>
      )}
    </Section>
  )
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-faint text-xs">{label}</div>
      <div className="break-all">{value}</div>
    </div>
  )
}

const JOB_LABEL: Record<OsJob['state'], string> = {
  running: 'instalando…',
  ok: 'terminou bem',
  failed: 'terminou com erro',
  interrupted: 'foi interrompida',
}

function JobCard({ job }: { job: OsJob }) {
  const [open, setOpen] = useState(job.state === 'running' || job.state === 'failed')
  const log = useOp('os.job_log', { lines: 400 }, { enabled: open, refetchInterval: job.state === 'running' ? 3_000 : false })
  const tone = job.state === 'ok' ? 'bg-ok-soft text-ok' : job.state === 'running' ? 'bg-warn-soft text-warn' : 'bg-err-soft text-err'
  return (
    <Section id="os-job" title="Última atualização do sistema">
      <div className="card flex flex-col gap-2 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {job.state === 'running' && <InlineSpinner />}
          <span className={`badge ${tone}`}>{JOB_LABEL[job.state]}</span>
          <span className="text-muted text-xs">
            por {job.startedBy}, <span title={formatDateTime(job.startedAt)}>{relativeTime(job.startedAt)}</span>
            {job.finishedAt && ` · levou ${formatDuration(job.finishedAt - job.startedAt)}`}
            {job.exitCode !== null && job.exitCode !== 0 && ` · código ${job.exitCode}`}
          </span>
          <button className="btn btn-sm ml-auto" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? 'Esconder saída' : 'Ver saída'}
          </button>
        </div>
        {job.state === 'running' && (
          <p className="text-muted text-xs">
            Roda no servidor, fora do Docker: se o Docker for atualizado, os apps e este painel caem por alguns segundos e a instalação continua.
          </p>
        )}
        {job.state === 'interrupted' && (
          <p className="text-err text-xs">
            A instalação parou sem terminar (servidor desligado ou reiniciado no meio?). Rode de novo: o apt retoma o que faltou. Se ele reclamar do dpkg, use no
            terminal do servidor: <span className="font-mono">dpkg --configure -a</span>.
          </p>
        )}
        {open && (
          <LogBox lines={log.data?.lines} pending={log.isPending} error={log.error} label="Saída da atualização do sistema" />
        )}
      </div>
    </Section>
  )
}

function LogBox({ lines, pending, error, label }: { lines?: string[]; pending: boolean; error: unknown; label: string }) {
  if (pending) return <Spinner />
  if (error) return <ErrorBox error={error} />
  if (!lines?.length) return <Empty>Sem linhas.</Empty>
  return (
    <pre
      aria-label={label}
      className="reveal bg-code-bg text-code-fg max-h-80 overflow-auto rounded-md p-2 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all"
    >
      {lines.join('\n')}
    </pre>
  )
}

const DOCKER_PACKAGES = /^(docker-ce|docker-ce-cli|docker\.io|containerd\.io|containerd|runc|docker-buildx-plugin|docker-compose-plugin)$/

function Updates({ s }: { s: OsStatus }) {
  const { can } = useAuth()
  const [showAll, setShowAll] = useState(false)
  const check = useOpMutation('os.check_updates', {
    success: (out) => (out.packages.length ? `${out.packages.length} atualização(ões) disponível(is).` : 'O sistema está em dia.'),
    errorPrefix: () => 'Buscar atualizações',
    invalidate: [...OS_READS],
  })
  const upgrade = useOpMutation('os.upgrade', {
    success: () => 'Atualização do sistema iniciada. Acompanhe a saída aqui.',
    errorPrefix: () => 'Atualizar o sistema',
    invalidate: [...OS_READS],
  })
  const rows = [...s.packages].sort((a, b) => Number(b.security) - Number(a.security) || a.name.localeCompare(b.name))
  const visible = showAll ? rows : rows.slice(0, 15)
  const docker = rows.filter((p) => DOCKER_PACKAGES.test(p.name))
  const running = s.job?.state === 'running'
  return (
    <Section
      id="os-updates"
      title="Atualizações do sistema"
      aside={
        can('system.write') && (
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-sm" disabled={check.isPending || running} onClick={() => check.mutate({})}>
              {check.isPending ? 'Buscando…' : 'Buscar atualizações'}
            </button>
            <button className="btn btn-sm btn-primary" disabled={upgrade.isPending || running || s.busy || rows.length === 0} onClick={() => upgrade.mutate({})}>
              {upgrade.isPending ? 'Preparando…' : `Instalar ${rows.length || ''}`.trim()}
            </button>
          </div>
        )
      }
    >
      <p className="text-muted text-xs">
        Lista de pacotes baixada{' '}
        {s.listsUpdatedAt ? <span title={formatDateTime(s.listsUpdatedAt)}>{relativeTime(s.listsUpdatedAt)}</span> : 'em data desconhecida'}.{' '}
        {s.unattended
          ? 'As de segurança entram sozinhas todo dia (unattended-upgrades).'
          : 'A instalação automática das de segurança (unattended-upgrades) está desligada.'}{' '}
        Instalar não remove pacotes e mantém as configurações locais.
      </p>
      {s.busy && !running && (
        <div className="card text-muted flex items-center gap-2 p-3 text-xs" role="status">
          <InlineSpinner />O apt está rodando no servidor agora (provavelmente a atualização automática). Espere terminar para instalar.
        </div>
      )}
      {docker.length > 0 && (
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs" role="note">
          Inclui o Docker ({docker.map((p) => p.name).join(', ')}): durante a instalação ele reinicia, todos os apps param por alguns segundos e este painel cai até
          voltar.
        </div>
      )}
      {rows.length === 0 ? (
        <Empty>O sistema está em dia.</Empty>
      ) : (
        <>
          <ul className="card divide-line divide-y overflow-hidden" aria-label="Pacotes com atualização">
            {visible.map((p) => (
              <li key={p.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 font-mono text-xs break-all">{p.name}</span>
                {p.security && <span className="badge bg-warn-soft text-warn">segurança</span>}
                <span className="text-muted font-mono text-xs break-all">
                  {p.from} → {p.version}
                </span>
              </li>
            ))}
          </ul>
          <div className="text-muted flex flex-wrap items-center gap-2 text-xs">
            {rows.length} pacote(s){s.securityCount > 0 && `, ${s.securityCount} de segurança`}.
            {rows.length > 15 && (
              <button className="btn btn-sm" onClick={() => setShowAll((v) => !v)}>
                {showAll ? 'Mostrar menos' : `Mostrar todos (${rows.length})`}
              </button>
            )}
          </div>
        </>
      )}
    </Section>
  )
}

type Filter = 'problems' | 'running' | 'all'

function Services() {
  const { can } = useAuth()
  const q = useOp('services.list', {}, { refetchInterval: 30_000 })
  const [filter, setFilter] = useState<Filter>('running')
  const [text, setText] = useState('')
  const [logsOf, setLogsOf] = useState<string | null>(null)
  const list = useMemo(() => {
    const t = text.trim().toLowerCase()
    return (q.data?.services ?? []).filter((s) => {
      if (t && !s.unit.toLowerCase().includes(t) && !s.description.toLowerCase().includes(t)) return false
      if (filter === 'problems') return s.active === 'failed'
      if (filter === 'running') return s.active === 'active' || s.active === 'failed' || s.active === 'activating'
      return true
    })
  }, [q.data, filter, text])
  const failed = (q.data?.services ?? []).filter((s) => s.active === 'failed').length
  return (
    <Section
      id="os-services"
      title="Serviços"
      aside={
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="input h-8 w-44 text-xs"
            placeholder="Filtrar por nome"
            aria-label="Filtrar serviços"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <select className="input h-8 text-xs" aria-label="Quais serviços" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="running">Ativos e com falha</option>
            <option value="problems">Só com falha ({failed})</option>
            <option value="all">Todos</option>
          </select>
        </div>
      }
    >
      <p className="text-muted text-xs">
        Serviços do systemd no servidor (fora do Docker). Os marcados como essenciais mantêm o acesso ao servidor ou o painel no ar: dá para reiniciar, com
        confirmação, mas não parar nem desligar por aqui.
      </p>
      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      ) : list.length === 0 ? (
        <Empty>Nenhum serviço neste filtro.</Empty>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Serviços do sistema">
          {list.map((s) => (
            <ServiceRow
              key={s.unit}
              s={s}
              canWrite={can('system.write')}
              showLogs={logsOf === s.unit}
              onLogs={() => setLogsOf((v) => (v === s.unit ? null : s.unit))}
            />
          ))}
        </ul>
      )}
    </Section>
  )
}

const ACTIVE_TONE: Record<string, string> = {
  active: 'bg-ok-soft text-ok',
  failed: 'bg-err-soft text-err',
  activating: 'bg-warn-soft text-warn',
  deactivating: 'bg-warn-soft text-warn',
}

function ServiceRow({ s, canWrite, showLogs, onLogs }: { s: SystemService; canWrite: boolean; showLogs: boolean; onLogs: () => void }) {
  const act = useOpMutation('service.action', {
    success: (out, input) =>
      out.active === 'reiniciando'
        ? `${input.unit}: o Docker reinicia em 3 s; o painel volta em seguida.`
        : `${input.unit}: ${out.active}${out.enabled ? ` · ${out.enabled}` : ''}.`,
    errorPrefix: (input) => input.unit,
    invalidate: ['services.list'],
  })
  const busy = act.isPending
  const run = (action: 'start' | 'stop' | 'restart' | 'enable' | 'disable') => act.mutate({ unit: s.unit, action })
  const isActive = s.active === 'active' || s.active === 'activating'
  const static_ = s.enabled === 'static' || s.enabled === 'masked' || s.enabled === 'indirect' || s.enabled === 'generated' || s.enabled === 'alias'
  return (
    <li className="flex flex-col gap-2 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs break-all">{s.unit}</span>
            <span className={`badge ${ACTIVE_TONE[s.active] ?? ''}`}>
              {s.active}
              {s.sub && s.sub !== s.active ? ` (${s.sub})` : ''}
            </span>
            {s.enabled && <span className="badge">{s.enabled}</span>}
            {s.lifeline ? (
              <span className="badge bg-warn-soft text-warn" title="Mantém o acesso ao servidor ou o painel no ar">
                essencial
              </span>
            ) : (
              s.critical && (
                <span className="badge" title="Mexer pede confirmação">
                  sistema
                </span>
              )
            )}
          </div>
          {s.description && <div className="text-muted mt-0.5 text-xs">{s.description}</div>}
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-1.5">
            {busy && <InlineSpinner />}
            {isActive ? (
              <>
                <button className="btn btn-sm" disabled={busy} onClick={() => run('restart')}>
                  Reiniciar
                </button>
                {!s.lifeline && (
                  <button className="btn btn-sm" disabled={busy} onClick={() => run('stop')}>
                    Parar
                  </button>
                )}
              </>
            ) : (
              <button className="btn btn-sm" disabled={busy} onClick={() => run('start')}>
                Iniciar
              </button>
            )}
            {!static_ &&
              (s.enabled === 'enabled'
                ? !s.lifeline && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => run('disable')} title="Não sobe mais sozinho quando o servidor ligar">
                      Desligar do boot
                    </button>
                  )
                : (
                    <button className="btn btn-sm" disabled={busy} onClick={() => run('enable')} title="Sobe sozinho quando o servidor ligar">
                      Ligar no boot
                    </button>
                  ))}
            <button className="btn btn-sm" onClick={onLogs} aria-expanded={showLogs}>
              {showLogs ? 'Fechar log' : 'Log'}
            </button>
          </div>
        )}
      </div>
      {showLogs && <ServiceLogs unit={s.unit} />}
    </li>
  )
}

function ServiceLogs({ unit }: { unit: string }) {
  const q = useOp('service.logs', { unit, lines: 200 }, { refetchInterval: 10_000 })
  return <LogBox lines={q.data?.lines} pending={q.isPending} error={q.error} label={`Log de ${unit}`} />
}
