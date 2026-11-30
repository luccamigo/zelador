import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ContainerStats } from '@capataz/shared'
import { useOp } from '../../lib/queries'
import { formatBytes, formatNumber, formatPercent } from '../../lib/format'
import { Sparkline, UsageBar } from '../../components/Sparkline'
import { ErrorBox, Spinner } from '../../components/ui'

const HISTORY = 60 // 3 min a cada 3 s

interface Point {
  t: number
  s: ContainerStats
}

export function ResourcesTab({ containerRef, running }: { containerRef: string; running: boolean }) {
  const stats = useOp('container.stats', { ref: containerRef }, { refetchInterval: 3_000, enabled: running })
  const [history, setHistory] = useState<Point[]>([])
  const lastUpdated = useRef(0)

  useEffect(() => {
    if (!stats.data || stats.dataUpdatedAt === lastUpdated.current) return
    lastUpdated.current = stats.dataUpdatedAt
    const point = { t: stats.dataUpdatedAt, s: stats.data }
    setHistory((h) => [...h.slice(-(HISTORY - 1)), point])
  }, [stats.data, stats.dataUpdatedAt])

  if (!running)
    return (
      <div className="card text-muted p-4 text-sm">
        O container não está em execução; não há uso de recursos para mostrar.
      </div>
    )
  if (stats.isPending) return <Spinner label="Lendo estatísticas…" />
  if (stats.isError) return <ErrorBox error={stats.error} onRetry={() => void stats.refetch()} />

  const s = stats.data
  const memPct = s.memLimitBytes > 0 ? (s.memUsedBytes / s.memLimitBytes) * 100 : 0
  const [prev, cur] = history.slice(-2)
  const dt = prev && cur ? (cur.t - prev.t) / 1000 : 0
  const rxRate = prev && cur && dt > 0 ? Math.max(0, (cur.s.netRxBytes - prev.s.netRxBytes) / dt) : null
  const txRate = prev && cur && dt > 0 ? Math.max(0, (cur.s.netTxBytes - prev.s.netTxBytes) / dt) : null

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Card title="CPU" value={formatPercent(s.cpuPercent)} sub="pode passar de 100% com vários núcleos">
        <Sparkline values={history.map((p) => p.s.cpuPercent)} max={100} className="text-accent" label="CPU recente" />
      </Card>
      <Card
        title="Memória"
        value={formatBytes(s.memUsedBytes)}
        sub={s.memLimitBytes > 0 ? `limite ${formatBytes(s.memLimitBytes)} · ${formatPercent(memPct)}` : 'sem limite'}
      >
        <Sparkline
          values={history.map((p) => p.s.memUsedBytes)}
          max={s.memLimitBytes || undefined}
          className="text-info"
          label="Memória recente"
        />
        {s.memLimitBytes > 0 && <UsageBar used={s.memUsedBytes} total={s.memLimitBytes} className="mt-2" />}
      </Card>
      <Card title="Rede" value={`↓ ${formatBytes(s.netRxBytes)}`} sub={`↑ ${formatBytes(s.netTxBytes)} enviados`}>
        <div className="text-muted grid grid-cols-2 gap-2 text-xs tabular-nums">
          <div>
            <div className="text-muted">recebendo</div>
            {rxRate == null ? '—' : `${formatBytes(rxRate)}/s`}
          </div>
          <div>
            <div className="text-muted">enviando</div>
            {txRate == null ? '—' : `${formatBytes(txRate)}/s`}
          </div>
        </div>
      </Card>
      <Card title="Processos" value={formatNumber(s.pids, 0)} sub="PIDs">
        <Sparkline values={history.map((p) => p.s.pids)} className="text-warn" label="PIDs recentes" />
      </Card>
    </div>
  )
}

function Card({ title, value, sub, children }: { title: string; value: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col gap-2 p-3">
      <span className="text-muted text-xs font-semibold ">{title}</span>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-muted -mt-1 text-xs">{sub}</div>}
      {children}
    </div>
  )
}
