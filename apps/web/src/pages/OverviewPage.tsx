import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { useHost, useHosts } from '../lib/host'
import { useHostMetrics, useOp } from '../lib/queries'
import { useApps } from '../lib/useApps'
import { lighthouseSentence } from '../lib/apps'
import { formatNumber, formatPercent, relativeTime, toMs } from '../lib/format'
import { CountUp } from '../lib/motion'
import { AppCard } from '../components/AppCard'
import { Empty, ErrorBox, Skeleton, AppGridSkeleton } from '../components/ui'
import { formatCountdown, useNow } from '../components/Confirmation'
import { usePendingConfirmations } from './ConfirmationsPage'
import { alertLink, RULE_LABELS, useAlerts } from './AlertsPage'

const SLOTS = [
  [66, 90],
  [70, 12],
  [93, 172],
  [118, 125],
  [118, 55],
  [135, 160],
  [100, 30],
  [128, 100],
] as const

export function OverviewPage() {
  const { can, me } = useAuth()
  const { hostId, setHostId } = useHost()
  const hosts = useHosts()
  const metrics = useHostMetrics('1h', can('metrics.read'))
  const host = useOp('host.info', {}, { staleTime: 60_000, enabled: can('system.read') })
  const alerts = useAlerts(can('metrics.read'))
  const pending = usePendingConfirmations()
  const apps = useApps()
  const [expanded, setExpanded] = useState(false)
  const now = useNow(1000)
  const active =
    alerts.data?.alerts.filter((a) => a.status === 'firing' && a.rule !== 'image_update' && a.severity !== 'info') ?? []
  const ready = !apps.loading && !apps.error
  const mappedTargets = new Set(apps.data.flatMap((item) => [item.name, ...item.containers.map((c) => c.name)]))
  const otherAlerts = ready ? active.filter((a) => !a.target || !mappedTargets.has(a.target)) : active
  const critical =
    otherAlerts.filter((a) => a.severity === 'critical').length +
    (ready ? apps.data.filter((a) => a.state === 'err').length : 0)
  const attention =
    otherAlerts.filter((a) => a.severity === 'warning').length +
    (ready ? apps.data.filter((a) => a.state === 'warn').length : 0) +
    (pending.data?.length ?? 0)
  const sentence = lighthouseSentence(
    critical,
    attention,
    apps.data.filter((a) => a.state === 'ok').length,
    apps.data.length,
  )
  const limited = !can('metrics.read') && !can('containers.read') && !can('stacks.read')
  const sample = metrics.data?.samples.at(-1)
  const current = hosts.data?.find((h) => h.id === hostId)
  const nodes = [...(hosts.data ?? [])].sort((a, b) =>
    a.id === hostId ? -1 : b.id === hostId ? 1 : a.name.localeCompare(b.name),
  )
  const previous = useRef<number | null>(null)
  const [sweep, setSweep] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    const count = critical + attention
    if (previous.current !== null && count > previous.current && document.visibilityState === 'visible') {
      setSweep(true)
      if (critical) setAnnouncement(`${critical} ${critical === 1 ? 'alerta crítico' : 'alertas críticos'}`)
      const timer = setTimeout(() => setSweep(false), 1400)
      previous.current = count
      return () => clearTimeout(timer)
    }
    previous.current = count
  }, [critical, attention])
  const updates = alerts.data?.imageUpdates?.updates.filter((u) => u.stack) ?? []
  const notes = [
    ...active.map((a) => ({
      id: a.key,
      priority: a.severity === 'critical' ? 0 : 2,
      time: toMs(a.firstSeen) ?? 0,
      title: a.message,
      sub: `desde ${relativeTime(a.firstSeen)} · ${RULE_LABELS[a.rule]}`,
      to: alertLink(a)?.to ?? '/atividade?tab=alertas',
      action: 'Ver',
      symbol: '!',
      tone: a.severity === 'critical' ? 'err' : 'warn',
      severity: a.severity === 'critical' ? 'crítico' : 'atenção',
    })),
    ...(pending.data ?? []).map((c) => ({
      id: c.id,
      priority: 1,
      time: 0,
      title: c.title,
      sub: `${c.target ?? ''} · expira em ${formatCountdown(Math.max(0, (toMs(c.expiresAt) ?? now) - now))}`,
      to: `/confirmations/${c.id}`,
      action: 'Revisar',
      symbol: '✓',
      tone: 'warn',
      severity: 'confirmação pendente',
    })),
    ...(updates.length
      ? [
          {
            id: 'updates',
            priority: 3,
            time: 0,
            title: `${updates.length} ${updates.length === 1 ? 'atualização disponível' : 'atualizações disponíveis'}`,
            sub: updates
              .slice(0, 2)
              .map((u) => u.image)
              .join(' · '),
            to: '/servidor?tab=atualizacoes',
            action: 'Atualizar',
            symbol: '↑',
            tone: 'info',
            severity: 'informação',
          },
        ]
      : []),
  ].sort((a, b) => a.priority - b.priority || a.time - b.time)
  const stats = sample
    ? [
        { label: 'CPU', value: formatPercent(sample.cpuPercent) },
        {
          label: 'Memória',
          value: formatPercent(sample.memTotalBytes ? (100 * sample.memUsedBytes) / sample.memTotalBytes : 0),
        },
        {
          label: 'Disco',
          value: sample.disks.length
            ? formatPercent(
                Math.max(...sample.disks.map((d) => (d.totalBytes ? (100 * d.usedBytes) / d.totalBytes : 0))),
              )
            : '—',
        },
        { label: 'Carga (1 min)', value: formatNumber(sample.load1) },
      ]
    : []
  return (
    <>
      <div className="home-hero">
        <section className={`lighthouse card ${sweep ? 'sweep' : ''}`} aria-labelledby="farol-title">
          <div className="lighthouse-copy">
            <h1 id="farol-title" tabIndex={-1}>
              {limited
                ? `Olá, ${me?.username}`
                : apps.error
                  ? 'Não foi possível verificar os apps'
                  : apps.loading
                    ? 'Verificando o servidor'
                    : sentence.title}
            </h1>
            <p>
              {limited
                ? 'Seu acesso a este servidor é limitado.'
                : apps.error
                  ? 'Tente carregar os apps novamente.'
                  : apps.loading
                    ? 'Carregando apps…'
                    : sentence.subtitle}
            </p>
          </div>
          <div className="radar-rings" aria-hidden="true" />
          {!apps.loading && <div className="radar-beam" aria-hidden="true" />}
          <div className="radar-nodes">
            {nodes.slice(0, 8).map((h, i) => {
              const slot = SLOTS[i] ?? SLOTS[0]
              const r = nodes.length === 1 ? 0 : slot[0]
              const angle = (slot[1] * Math.PI) / 180
              return (
                <button
                  key={h.id}
                  className={`radar-node ${nodes.length === 1 ? 'single' : ''} ${h.status === 'offline' ? 'node-offline' : h.firingAlerts ? 'node-warn' : ''}`}
                  style={{ '--x': `${r * Math.cos(angle)}px`, '--y': `${-r * Math.sin(angle)}px` } as CSSProperties}
                  aria-label={`${h.name}, ${h.status === 'online' ? 'online' : h.status === 'offline' ? 'fora do ar' : 'desconhecido'}${h.firingAlerts ? `, ${h.firingAlerts} alertas` : ''}`}
                  onClick={() => setHostId(h.id)}
                >
                  <i aria-hidden="true" />
                  <span className={h.id === hostId ? 'selected' : ''}>
                    {h.local ? (host.data?.hostname ?? h.name) : h.name}
                  </span>
                </button>
              )
            })}
            {nodes.length > 8 && (
              <button
                className="radar-more btn btn-sm"
                onClick={() => document.dispatchEvent(new Event('zelador:hosts'))}
              >
                +{nodes.length - 8}
                <span className="sr-only"> servidores</span>
              </button>
            )}
          </div>
          {can('metrics.read') &&
            (metrics.isPending ? (
              <div className="lighthouse-stats">
                <Skeleton rows={1} />
              </div>
            ) : metrics.isError ? (
              <div className="lighthouse-stats">
                <ErrorBox error={metrics.error} onRetry={() => void metrics.refetch()} />
              </div>
            ) : (
              <div className="lighthouse-stats">
                {stats.map((s) => (
                  <div key={s.label}>
                    <b>
                      <CountUp value={s.value} />
                    </b>
                    <span>{s.label}</span>
                  </div>
                ))}
              </div>
            ))}
          <span className="sr-only">Servidor selecionado: {host.data?.hostname ?? current?.name ?? 'local'}</span>
        </section>
        <section className="need-you card" aria-labelledby="need-title">
          <h2 id="need-title">Precisa de você</h2>
          {alerts.error && can('metrics.read') && (
            <ErrorBox error={alerts.error} onRetry={() => void alerts.refetch()} />
          )}
          {pending.error && <ErrorBox error={pending.error} onRetry={() => void pending.refetch()} />}
          {pending.isPending || (can('metrics.read') && alerts.isPending) ? (
            <Skeleton rows={3} />
          ) : notes.length ? (
            <>
              <ul className="notification-list">
                {(expanded ? notes : notes.slice(0, 3)).map((n) => (
                  <li key={n.id} className={`notification note-${n.tone}`}>
                    <span className="notification-icon" aria-hidden="true">
                      {n.symbol}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="sr-only">{n.severity}: </span>
                      <b>{n.title}</b>
                      <small title={n.sub}>{n.sub}</small>
                    </div>
                    <Link className="notification-action" to={n.to}>
                      {n.action}
                    </Link>
                  </li>
                ))}
              </ul>
              {notes.length > 3 && !expanded && (
                <>
                  <div className="notification-stack" aria-hidden="true" />
                  <button className="btn btn-ghost" onClick={() => setExpanded(true)}>
                    Ver todas ({notes.length})
                  </button>
                </>
              )}
            </>
          ) : (
            <div className="need-empty">
              <span aria-hidden="true">✓</span>
              <p>Nada precisa de você agora.</p>
              <small>Os alertas e pedidos do agente aparecem aqui.</small>
            </div>
          )}
          {(pending.data?.length ?? 0) > 0 && (
            <Link className="text-muted text-xs mt-2" to="/confirmations">
              Ver todas as confirmações →
            </Link>
          )}
        </section>
      </div>
      {can('metrics.read') && (
        <section className="home-mobile-stats card" aria-label="Métricas do servidor">
          {metrics.isError ? (
            <ErrorBox error={metrics.error} onRetry={() => void metrics.refetch()} />
          ) : metrics.isPending ? (
            <Skeleton rows={2} />
          ) : (
            stats.map((s) => (
              <div key={s.label}>
                <b>
                      <CountUp value={s.value} />
                    </b>
                <span>{s.label}</span>
              </div>
            ))
          )}
        </section>
      )}
      <div role="status" className="sr-only">
        {announcement}
      </div>
      {(can('stacks.read') || can('containers.read')) && (
        <section aria-labelledby="home-apps">
          <div className="section-heading">
            <h2 id="home-apps">Apps</h2>
            <Link to="/apps" className="btn btn-ghost btn-sm">
              Ver todos →
            </Link>
          </div>
          {apps.error ? (
            <ErrorBox error={apps.error} onRetry={apps.retry} />
          ) : apps.loading ? (
            <AppGridSkeleton count={4} />
          ) : apps.data.length ? (
            <div className="app-grid">
              {apps.data.slice(0, 8).map((a) => (
                <AppCard key={`${a.kind}-${a.name}`} item={a} />
              ))}
            </div>
          ) : (
            <Empty>
              <p>Nenhum app ainda</p>
              {can('stacks.write') && (
                <Link to="/apps/new" className="btn btn-primary mt-3">
                  Criar o primeiro app
                </Link>
              )}
            </Empty>
          )}
        </section>
      )}
    </>
  )
}
