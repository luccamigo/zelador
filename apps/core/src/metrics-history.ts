import type { HostMetrics, HostMetricsSample } from '@capataz/shared'
import type { Db } from './db.js'

const BUCKET_MS = 5 * 60_000
const KEEP_MS = 30 * 86_400_000

export type MetricsRange = '1h' | '24h' | '7d' | '30d'
export const METRICS_RANGES: Record<Exclude<MetricsRange, '1h'>, { spanMs: number; stepMs: number }> = {
  '24h': { spanMs: 86_400_000, stepMs: BUCKET_MS }, // 288 pontos
  '7d': { spanMs: 7 * 86_400_000, stepMs: 30 * 60_000 }, // 336
  '30d': { spanMs: 30 * 86_400_000, stepMs: 2 * 3_600_000 }, // 360
}

/**
 * Histórico das métricas do host: média de cada 5 min no SQLite, por 30 dias (~8.600 linhas).
 * A última hora continua vindo da memória, com amostras de 10 s.
 */
export class MetricsHistory {
  private bucket: number | null = null
  private acc: HostMetricsSample[] = []

  constructor(private readonly db: Db) {}

  add(s: HostMetricsSample) {
    const b = Math.floor(s.ts / BUCKET_MS) * BUCKET_MS
    if (this.bucket !== null && b !== this.bucket) this.flush()
    this.bucket = b
    this.acc.push(s)
  }

  flush() {
    if (this.bucket === null || !this.acc.length) return
    const n = this.acc.length
    const avg = (f: (x: HostMetricsSample) => number) => this.acc.reduce((t, x) => t + f(x), 0) / n
    const last = this.acc.at(-1)!
    this.db
      .prepare(
        `insert into metrics_history (ts, cpu, mem_used, mem_total, load1, disks_json) values (?, ?, ?, ?, ?, ?)
         on conflict(ts) do update set cpu = excluded.cpu, mem_used = excluded.mem_used, mem_total = excluded.mem_total,
           load1 = excluded.load1, disks_json = excluded.disks_json`,
      )
      .run(this.bucket, Math.round(avg((x) => x.cpuPercent) * 10) / 10, Math.round(avg((x) => x.memUsedBytes)), last.memTotalBytes, Math.round(avg((x) => x.load1) * 100) / 100, JSON.stringify(last.disks))
    this.db.prepare('delete from metrics_history where ts < ?').run(this.bucket - KEEP_MS)
    this.acc = []
  }

  /** Pontos do período, agrupados no passo do período (média; disco: o último do grupo). */
  query(range: Exclude<MetricsRange, '1h'>, now = Date.now()): HostMetrics {
    const { spanMs, stepMs } = METRICS_RANGES[range]
    const rows = this.db.prepare('select * from metrics_history where ts >= ? order by ts').all(now - spanMs) as {
      ts: number
      cpu: number
      mem_used: number
      mem_total: number
      load1: number
      disks_json: string
    }[]
    const groups = new Map<number, typeof rows>()
    for (const r of rows) {
      const g = Math.floor(r.ts / stepMs) * stepMs
      groups.set(g, [...(groups.get(g) ?? []), r])
    }
    const samples: HostMetricsSample[] = [...groups.entries()].map(([ts, rs]) => {
      const avg = (f: (r: (typeof rs)[number]) => number) => rs.reduce((t, r) => t + f(r), 0) / rs.length
      return {
        ts,
        cpuPercent: Math.round(avg((r) => r.cpu) * 10) / 10,
        memUsedBytes: Math.round(avg((r) => r.mem_used)),
        memTotalBytes: rs.at(-1)!.mem_total,
        load1: Math.round(avg((r) => r.load1) * 100) / 100,
        disks: JSON.parse(rs.at(-1)!.disks_json) as HostMetricsSample['disks'],
      }
    })
    return { intervalMs: stepMs, samples }
  }
}
