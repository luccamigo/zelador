import type { HostMetricsSample } from '@capataz/shared'
import { describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { MetricsHistory } from '../src/metrics-history.js'

const s = (ts: number, cpu: number): HostMetricsSample => ({
  ts,
  cpuPercent: cpu,
  memUsedBytes: 1000,
  memTotalBytes: 4000,
  load1: 1,
  disks: [{ label: 'Sistema', usedBytes: ts, totalBytes: 1e15 }],
})

describe('histórico de métricas', () => {
  it('grava a média de cada 5 min, agrupa por período e apaga o que passou de 30 dias', () => {
    const db = openDb(':memory:')
    const h = new MetricsHistory(db)
    const T = Date.UTC(2026, 10, 7, 12, 0)
    // 5 min a 10% e 5 min a 30%, amostras de 10 s
    for (let t = T; t < T + 10 * 60_000; t += 10_000) h.add(s(t, t < T + 5 * 60_000 ? 10 : 30))
    h.flush()
    const day = h.query('24h', T + 10 * 60_000)
    expect(day.intervalMs).toBe(5 * 60_000)
    expect(day.samples.map((x) => x.cpuPercent)).toEqual([10, 30])
    expect(day.samples[1]!.disks[0]!.usedBytes).toBe(T + 10 * 60_000 - 10_000) // disco: o último valor

    const week = h.query('7d', T + 10 * 60_000)
    expect(week.samples.map((x) => x.cpuPercent)).toEqual([20]) // 30 min: média dos dois

    // 31 dias depois, o antigo sai na próxima gravação
    const later = T + 31 * 86_400_000
    h.add(s(later, 50))
    h.add(s(later + 5 * 60_000, 50))
    expect(h.query('30d', later + 10 * 60_000).samples.map((x) => x.cpuPercent)).toEqual([50])
    expect(db.prepare('select count(*) n from metrics_history').get()).toEqual({ n: 1 })
  })
})
