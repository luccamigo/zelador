// Processos do servidor, como um top: quem está usando CPU e RAM agora e de quem é cada processo.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { ProcessInfo } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { formatBytes, formatDateTime, relativeTime } from '../lib/format'
import { useOp, useOpMutation } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Segmented, Spinner } from '../components/ui'
import { InlineSpinner } from './stacks/DataTab'

type Sort = 'cpu' | 'mem'

export function ProcessesPage() {
  const [paused, setPaused] = useState(false)
  const [sort, setSort] = useState<Sort>('cpu')
  const [text, setText] = useState('')
  const q = useOp('procs.list', {}, { refetchInterval: paused ? false : 5_000, refetchOnWindowFocus: false })
  const list = useMemo(() => {
    const t = text.trim().toLowerCase()
    const rows = (q.data?.processes ?? []).filter(
      (p) => !t || p.name.toLowerCase().includes(t) || p.owner.name.toLowerCase().includes(t) || String(p.pid) === t || (p.args ?? '').toLowerCase().includes(t),
    )
    return [...rows].sort((a, b) => (sort === 'cpu' ? b.cpu - a.cpu || b.rssBytes - a.rssBytes : b.rssBytes - a.rssBytes))
  }, [q.data, sort, text])
  const cpuSum = (q.data?.processes ?? []).reduce((t, p) => t + p.cpu, 0)
  const memSum = (q.data?.processes ?? []).reduce((t, p) => t + p.rssBytes, 0)
  return (
    <>
      <PageHeader
        title="Processos"
        subtitle="O que está rodando no servidor agora (medido no último segundo), de qual app ou serviço é cada processo, e encerrar o que travou."
      />
      {q.isPending && <Spinner label="Medindo os processos…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <div className="flex flex-col gap-3">
          <div className="card flex flex-wrap items-center gap-x-5 gap-y-2 p-3 text-sm">
            <span>
              <strong className="tabular-nums">{q.data.total}</strong> <span className="text-muted">processos</span>
            </span>
            <span>
              <strong className="tabular-nums">{Math.round(cpuSum / q.data.cpus)}%</strong> <span className="text-muted">da CPU ({q.data.cpus} núcleos)</span>
            </span>
            <span>
              <strong className="tabular-nums">{formatBytes(memSum)}</strong> <span className="text-muted">de {formatBytes(q.data.memTotalBytes)} nos mostrados</span>
            </span>
            <span className="text-muted ml-auto flex items-center gap-2 text-xs">
              {q.isFetching && <InlineSpinner />}
              {paused ? 'pausado' : 'atualiza a cada 5 s'}
              <button className="btn btn-sm" onClick={() => setPaused((v) => !v)}>
                {paused ? 'Continuar' : 'Pausar'}
              </button>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="input h-8 min-w-0 flex-1 text-xs sm:max-w-64"
              placeholder="Filtrar por nome, app, serviço ou pid"
              aria-label="Filtrar processos"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Segmented
              label="Ordenar"
              options={[
                { id: 'cpu', label: 'CPU' },
                { id: 'mem', label: 'RAM' },
              ]}
              value={sort}
              onChange={setSort}
            />
          </div>
          {list.length === 0 ? (
            <Empty>Nenhum processo neste filtro.</Empty>
          ) : (
            <ul className="card no-enter divide-line divide-y overflow-hidden" aria-label="Processos">
              {list.slice(0, 80).map((p) => (
                <ProcessRow key={`${p.pid}-${p.start}`} p={p} cpus={q.data.cpus} />
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  )
}

const OWNER_LABEL: Record<ProcessInfo['owner']['kind'], string> = { container: 'app', service: 'serviço', kernel: 'kernel', other: 'outro' }

function ProcessRow({ p, cpus }: { p: ProcessInfo; cpus: number }) {
  const { can } = useAuth()
  const kill = useOpMutation('proc.kill', {
    success: (out, input) => (out.gone ? `${p.name} (${input.pid}) encerrado.` : `${p.name} recebeu o pedido mas ainda está rodando: tente Forçar.`),
    errorPrefix: () => p.name,
    invalidate: ['procs.list'],
  })
  const ownerLink = p.owner.kind === 'container' ? `/containers/${encodeURIComponent(p.owner.name)}` : p.owner.kind === 'service' ? '/servidor?tab=sistema' : null
  const cpuPct = Math.min(100, p.cpu / cpus)
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <strong className="break-all">{p.name}</strong>
          <span className="text-faint font-mono text-xs">{p.pid}</span>
          {p.owner.kind !== 'other' && (
            <span className="badge" title={OWNER_LABEL[p.owner.kind]}>
              {ownerLink ? (
                <Link to={ownerLink} className="hover:underline">
                  {p.owner.name}
                </Link>
              ) : (
                p.owner.name
              )}
            </span>
          )}
          {p.protected && (
            <span className="badge" title="Mantém o servidor, o acesso ou o painel no ar: não se encerra por aqui">
              essencial
            </span>
          )}
        </div>
        {p.args && <div className="text-muted truncate font-mono text-[11px]" title={p.args}>{p.args}</div>}
        <div className="text-faint text-xs">
          {p.user} · desde <span title={formatDateTime(p.startedAt)}>{relativeTime(p.startedAt)}</span>
        </div>
      </div>
      <div className="w-28 shrink-0 text-right text-xs tabular-nums">
        <div className={p.cpu >= 90 ? 'text-warn font-semibold' : ''}>{p.cpu.toFixed(1)}% CPU</div>
        <div className="bg-surface-3 mt-1 h-1 overflow-hidden rounded-full">
          <div className={`h-full rounded-full transition-[width] duration-500 ${p.cpu >= 90 ? 'bg-warn' : 'bg-muted/55'}`} style={{ width: `${cpuPct}%` }} />
        </div>
        <div className="text-muted mt-1">
          {formatBytes(p.rssBytes)} · {p.mem.toFixed(1)}%
        </div>
      </div>
      {can('system.write') && !p.protected && (
        <div className="flex gap-1.5">
          <button className="btn btn-sm" disabled={kill.isPending} onClick={() => kill.mutate({ pid: p.pid, start: p.start, signal: 'TERM' })}>
            Encerrar
          </button>
          <button className="btn btn-sm btn-danger-soft" disabled={kill.isPending} onClick={() => kill.mutate({ pid: p.pid, start: p.start, signal: 'KILL' })}>
            Forçar
          </button>
        </div>
      )}
    </li>
  )
}
