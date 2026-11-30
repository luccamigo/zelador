import { useState, type ReactNode } from 'react'
import { CountUp } from '../lib/motion'
import type { HostMetricsSample } from '@capataz/shared'
import { useHostMetrics, useOp, type MetricsRange } from '../lib/queries'
import { formatAxisTime, formatBytes, formatNumber, formatPercent } from '../lib/format'
import { Sparkline, TimeAxis, UsageBar } from '../components/Sparkline'
import { ErrorBox, Segmented, Spinner } from '../components/ui'
import { useAlerts } from './AlertsPage'

function MetricCard({
  title,
  value,
  sub,
  children,
}: {
  title: string
  value: string
  sub?: string
  children?: ReactNode
}) {
  return (
    <div className="card flex min-w-0 flex-col gap-2 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-muted text-xs font-semibold ">{title}</span>
        {sub && <span className="text-muted truncate text-xs">{sub}</span>}
      </div>
      <div className="text-xl font-semibold tabular-nums">
        <CountUp value={value} />
      </div>
      {children}
    </div>
  )
}

const RANGES: { id: MetricsRange; label: string; span: string; stepMs: number }[] = [
  { id: '1h', label: '1 h', span: 'última hora', stepMs: 10_000 },
  { id: '24h', label: '24 h', span: 'últimas 24 h', stepMs: 5 * 60_000 },
  { id: '7d', label: '7 dias', span: 'últimos 7 dias', stepMs: 30 * 60_000 },
  { id: '30d', label: '30 dias', span: 'últimos 30 dias', stepMs: 2 * 60 * 60_000 },
]
const RANGE_KEY = 'capataz.metricsRange'

/** Período escolhido vale para esta aba do navegador (sessionStorage; sem ele, só na memória). */
function readRange(): MetricsRange {
  try {
    const v = sessionStorage.getItem(RANGE_KEY)
    return RANGES.find((r) => r.id === v)?.id ?? '1h'
  } catch {
    return '1h'
  }
}

function formatStep(ms: number): string {
  if (ms >= 3_600_000) return `${formatNumber(ms / 3_600_000, 1)} h`
  if (ms >= 60_000) return `${formatNumber(ms / 60_000, 0)} min`
  return `${formatNumber(ms / 1000, 0)} s`
}

export function HostMetricsCards() {
  const alerts = useAlerts()
  const [range, setRangeState] = useState<MetricsRange>(readRange)
  const setRange = (r: MetricsRange) => {
    setRangeState(r)
    try {
      sessionStorage.setItem(RANGE_KEY, r)
    } catch {
      // sem armazenamento: vale até recarregar
    }
  }
  // Os números grandes e os discos são sempre "agora" (memória, 10 s); o gráfico segue o período.
  const now = useHostMetrics('1h')
  const hist = useHostMetrics(range, range !== '1h')
  const series = range === '1h' ? now : hist
  const host = useOp('host.info', {}, { staleTime: 60_000 })
  const current: HostMetricsSample[] = now.data?.samples ?? []
  const last = current.at(-1)
  const meta = RANGES.find((r) => r.id === range)!

  if (now.isPending) return <Spinner label="Carregando métricas…" />
  if (now.isError)
    return (
      <div className="mb-4">
        <ErrorBox error={now.error} onRetry={() => void now.refetch()} />
      </div>
    )
  if (!last) return <div className="card text-muted mb-4 p-3 text-sm">Sem amostras de métricas ainda.</div>

  const samples: HostMetricsSample[] = series.data?.samples ?? []
  const times = samples.map((s) => s.ts)
  const from = times[0] ?? 0
  const to = times.at(-1) ?? 0
  const memPct = last.memTotalBytes > 0 ? (last.memUsedBytes / last.memTotalBytes) * 100 : 0
  const cpus = host.data?.cpus
  const historyEmpty = range !== '1h' && series.isSuccess && samples.length < 2
  const emptyText = series.isPending
    ? 'carregando…'
    : range === '1h'
      ? 'Aguardando mais amostras para traçar o gráfico.'
      : 'sem histórico ainda'
  const step = series.data?.intervalMs || meta.stepMs
  const spanText =
    range === '1h'
      ? samples.length < 2
        ? 'Amostra atual'
        : to - from < 60_000
          ? 'Menos de 1 min de histórico'
          : `últimos ${Math.round((to - from) / 60_000)} min`
      : samples.length >= 2 && to - from < rangeMs(range) * 0.9
        ? `desde ${formatAxisTime(from, range === '24h' ? '1h' : '7d')}`
        : meta.span

  const chart = (values: number[], max: number | undefined, color: string, what: string) => (
    <div className="flex flex-col gap-1">
      <Sparkline
        values={values}
        times={times}
        max={max}
        className={color}
        label={`${what}: ${meta.span}`}
        emptyText={emptyText}
      />
      {samples.length >= 2 && <TimeAxis from={from} to={to} format={(ts) => formatAxisTime(ts, range)} />}
    </div>
  )

  return (
    <section className="mb-5 flex flex-col gap-2" aria-label="Métricas do servidor">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted text-xs font-semibold">Período</span>
        <Segmented label="Período dos gráficos" options={RANGES} value={range} onChange={setRange} />
      </div>
      {range !== '1h' && series.isError && <ErrorBox error={series.error} onRetry={() => void series.refetch()} />}
      {historyEmpty && (
        <div className="bg-info-soft text-info rounded-md px-3 py-2 text-xs" role="note">
          {series.data?.intervalMs === 0
            ? 'Este servidor não está gravando histórico de métricas; só a última hora fica disponível.'
            : `O histórico ainda está vazio: o Zelador grava um ponto a cada ${formatStep(step)} e os gráficos vão se enchendo com o tempo. Até lá, veja a última hora.`}
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard title="CPU" value={formatPercent(last.cpuPercent)} sub={spanText}>
          {chart(
            samples.map((s) => s.cpuPercent),
            100,
            'text-[var(--chart-1)]',
            'CPU',
          )}
        </MetricCard>
        <MetricCard
          title="Memória"
          value={formatPercent(memPct)}
          sub={`${formatBytes(last.memUsedBytes)} de ${formatBytes(last.memTotalBytes)}`}
        >
          {chart(
            samples.map((s) => (s.memTotalBytes > 0 ? (s.memUsedBytes / s.memTotalBytes) * 100 : 0)),
            100,
            'text-[var(--chart-2)]',
            'Memória',
          )}
        </MetricCard>
        <MetricCard title="Carga (1 min)" value={formatNumber(last.load1)} sub={cpus ? `${cpus} CPUs` : undefined}>
          {chart(
            samples.map((s) => s.load1),
            cpus,
            'text-[var(--chart-3)]',
            'Carga',
          )}
        </MetricCard>
        <MetricCard
          title="Discos"
          value={
            last.disks.length
              ? formatPercent(
                  Math.max(...last.disks.map((d) => (d.totalBytes > 0 ? (d.usedBytes / d.totalBytes) * 100 : 0))),
                  0,
                )
              : '—'
          }
          sub={
            last.disks.length
              ? `maior uso · ${last.disks.length} ${last.disks.length === 1 ? 'montagem' : 'montagens'}`
              : undefined
          }
        >
          <div className="flex flex-col gap-2">
            {last.disks.map((d) => {
              const pct = d.totalBytes > 0 ? (d.usedBytes / d.totalBytes) * 100 : 0
              return (
                <div key={d.label} className="min-w-0">
                  <div className="mb-1 flex justify-between gap-2 text-xs">
                    <span className="truncate font-mono" title={d.label}>
                      {d.label}
                    </span>
                    <span className="text-muted shrink-0 tabular-nums">
                      {formatBytes(d.usedBytes)} / {formatBytes(d.totalBytes)} · {formatPercent(pct, 0)}
                    </span>
                  </div>
                  <UsageBar
                    used={d.usedBytes}
                    total={d.totalBytes}
                    warnAt={alerts.data?.thresholds.diskPercent ?? 90}
                  />
                </div>
              )
            })}
          </div>
        </MetricCard>
      </div>
    </section>
  )
}

function rangeMs(r: MetricsRange): number {
  return r === '1h' ? 3_600_000 : r === '24h' ? 86_400_000 : r === '7d' ? 7 * 86_400_000 : 30 * 86_400_000
}
