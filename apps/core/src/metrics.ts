import type { HostMetrics, HostMetricsSample } from '@capataz/shared'
import { readFile, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { DiskConfig } from './config.js'

export const SAMPLE_INTERVAL_MS = 10_000
const MAX_SAMPLES = 360 // 1 h

type CpuTimes = { total: number; idle: number }

export function parseCpu(stat: string): CpuTimes {
  const line = stat.split('\n').find((l) => l.startsWith('cpu '))
  if (!line) throw new Error('linha "cpu" não encontrada em /proc/stat')
  const values = line.trim().split(/\s+/).slice(1).map(Number)
  // user nice system idle iowait irq softirq steal ...
  const idle = (values[3] ?? 0) + (values[4] ?? 0)
  return { total: values.slice(0, 8).reduce((a, b) => a + b, 0), idle }
}

export function parseMem(meminfo: string): { totalBytes: number; usedBytes: number } {
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(meminfo)?.[1] ?? 0) * 1024
  const total = kb('MemTotal')
  return { totalBytes: total, usedBytes: total - kb('MemAvailable') }
}

/** Amostra CPU, RAM, load e discos do host num buffer circular de 1 h. Sem banco de séries temporais (ADR-013). */
export class HostMetricsCollector {
  private samples: HostMetricsSample[] = []
  private prevCpu: CpuTimes | null = null
  private timer: NodeJS.Timeout | undefined

  constructor(
    private readonly procPath: string,
    private readonly disks: DiskConfig[],
    /** Cada amostra também vai para cá (histórico em disco). */
    private readonly onSample?: (s: HostMetricsSample) => void,
  ) {}

  async start() {
    this.prevCpu = await this.readCpu().catch(() => null)
    // Primeira amostra rápida para o painel não abrir vazio; depois, a cada 10 s.
    setTimeout(() => void this.sample(), 1000).unref()
    this.timer = setInterval(() => void this.sample(), SAMPLE_INTERVAL_MS)
    this.timer.unref()
  }

  stop() {
    clearInterval(this.timer)
  }

  snapshot(): HostMetrics {
    return { intervalMs: SAMPLE_INTERVAL_MS, samples: [...this.samples] }
  }

  private async readCpu() {
    return parseCpu(await readFile(join(this.procPath, 'stat'), 'utf8'))
  }

  private async sample() {
    try {
      const [cpu, meminfo, loadavg] = await Promise.all([
        this.readCpu(),
        readFile(join(this.procPath, 'meminfo'), 'utf8'),
        readFile(join(this.procPath, 'loadavg'), 'utf8'),
      ])
      const prev = this.prevCpu
      this.prevCpu = cpu
      const totalDelta = prev ? cpu.total - prev.total : 0
      const cpuPercent = totalDelta > 0 ? Math.round((1 - (cpu.idle - prev!.idle) / totalDelta) * 1000) / 10 : 0
      const mem = parseMem(meminfo)
      const disks = await Promise.all(
        this.disks.map(async (d) => {
          const s = await statfs(d.path)
          return { label: d.label, totalBytes: s.blocks * s.bsize, usedBytes: (s.blocks - s.bfree) * s.bsize }
        }),
      )
      const s: HostMetricsSample = {
        ts: Date.now(),
        cpuPercent,
        memUsedBytes: mem.usedBytes,
        memTotalBytes: mem.totalBytes,
        load1: Number(loadavg.split(' ')[0] ?? 0),
        disks,
      }
      this.samples.push(s)
      this.onSample?.(s)
      if (this.samples.length > MAX_SAMPLES) this.samples.shift()
    } catch (err) {
      // Sem /proc (ex.: rodando no macOS sem container): o painel mostra "sem dados" em vez de cair.
      console.warn('métricas do host indisponíveis:', err instanceof Error ? err.message : err)
    }
  }
}
