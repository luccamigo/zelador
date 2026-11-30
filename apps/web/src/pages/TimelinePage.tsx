// Linha do tempo de incidentes: o que aconteceu no servidor, no Docker e no painel, num só lugar.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { TimelineEvent } from '@capataz/shared'
import { formatTime } from '../lib/format'
import { useOp } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Segmented, Spinner } from '../components/ui'
import { InlineSpinner } from './stacks/DataTab'

const KINDS: Record<TimelineEvent['kind'], string> = {
  boot: 'Ligou',
  shutdown: 'Desligou',
  oom: 'Memória',
  kernel: 'Kernel',
  container: 'Containers',
  service: 'Serviços',
  update: 'Atualizações',
  action: 'Ações no painel',
  alert: 'Alertas',
  backup: 'Backup',
}

const SEVERITY_DOT: Record<TimelineEvent['severity'], string> = { crit: 'bg-err', warn: 'bg-warn', info: 'bg-muted/60' }

type Range = '6' | '24' | '72' | '168'

export function TimelinePage() {
  const [hours, setHours] = useState<Range>('24')
  const [only, setOnly] = useState<'todos' | 'problemas'>('todos')
  const [hidden, setHidden] = useState<Set<TimelineEvent['kind']>>(new Set())
  const q = useOp('timeline.list', { hours: Number(hours) }, { refetchInterval: 60_000 })
  const events = useMemo(
    () => (q.data?.events ?? []).filter((e) => !hidden.has(e.kind) && (only === 'todos' || e.severity !== 'info')),
    [q.data, hidden, only],
  )
  const days = useMemo(() => {
    const map = new Map<string, TimelineEvent[]>()
    for (const e of events) {
      const day = new Date(e.ts).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })
      map.set(day, [...(map.get(day) ?? []), e])
    }
    return [...map.entries()]
  }, [events])
  const present = new Set((q.data?.events ?? []).map((e) => e.kind))
  const failed = q.data?.sources.filter((s) => !s.ok) ?? []
  return (
    <>
      <PageHeader
        title="Linha do tempo"
        subtitle="Por que caiu? Quando o servidor ligou e desligou, falta de memória, containers que pararam, serviços que falharam, atualizações, alertas e ações no painel, em ordem."
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          label="Período"
          options={[
            { id: '6', label: '6 h' },
            { id: '24', label: '24 h' },
            { id: '72', label: '3 dias' },
            { id: '168', label: '7 dias' },
          ]}
          value={hours}
          onChange={setHours}
        />
        <Segmented
          label="Quais eventos"
          options={[
            { id: 'todos', label: 'Tudo' },
            { id: 'problemas', label: 'Só problemas' },
          ]}
          value={only}
          onChange={setOnly}
        />
        {q.isFetching && <InlineSpinner />}
      </div>
      {present.size > 1 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Tipos de evento">
          {(Object.keys(KINDS) as TimelineEvent['kind'][])
            .filter((k) => present.has(k))
            .map((k) => {
              const on = !hidden.has(k)
              return (
                <button
                  key={k}
                  className={`badge cursor-pointer ${on ? 'bg-accent-soft' : 'opacity-50'}`}
                  aria-pressed={on}
                  onClick={() => setHidden((h) => {
                    const n = new Set(h)
                    if (on) n.add(k)
                    else n.delete(k)
                    return n
                  })}
                >
                  {KINDS[k]}
                </button>
              )
            })}
        </div>
      )}
      {failed.length > 0 && (
        <p className="text-warn mb-3 text-xs" role="status">
          Não deu para ler: {failed.map((s) => `${s.name} (${s.error})`).join('; ')}. O resto aparece normalmente.
        </p>
      )}
      {q.isPending && <Spinner label="Juntando os registros…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data &&
        (days.length === 0 ? (
          <Empty>Nada registrado neste período.</Empty>
        ) : (
          <div className="flex flex-col gap-4">
            {days.map(([day, list]) => (
              <section key={day} aria-label={day} className="flex flex-col gap-1.5">
                <h2 className="text-muted text-xs font-semibold tracking-wide uppercase">{day}</h2>
                <ol className="card divide-line divide-y overflow-hidden">
                  {list.map((e, i) => (
                    <li key={`${e.ts}-${i}`} className="flex gap-3 px-3 py-2 text-sm">
                      <span className="text-muted w-11 shrink-0 pt-0.5 font-mono text-xs tabular-nums">{formatTime(e.ts)}</span>
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[e.severity]}`} aria-label={e.severity === 'crit' ? 'grave' : e.severity === 'warn' ? 'atenção' : 'informação'} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className={e.severity === 'crit' ? 'text-err font-semibold' : e.severity === 'warn' ? 'font-semibold' : ''}>{e.title}</span>
                          <span className="text-faint text-xs">{KINDS[e.kind]}</span>
                        </div>
                        {e.detail && <div className="text-muted text-xs break-words">{e.detail}</div>}
                      </div>
                      {e.link && (
                        <Link to={e.link} className="text-accent shrink-0 self-center text-xs hover:underline">
                          Abrir
                        </Link>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ))}
    </>
  )
}
