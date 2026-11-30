// Formatação em pt-BR: bytes, porcentagem, datas e tempo relativo.
const LOCALE = 'pt-BR'

const nf = (digits: number) =>
  new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 0, maximumFractionDigits: digits })
const NF0 = nf(0)
const NF1 = nf(1)
const NF2 = nf(2)

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${NF0.format(bytes)} B`
  let v = bytes
  let i = 0
  while (v >= 1024 && i < BYTE_UNITS.length - 1) {
    v /= 1024
    i++
  }
  const f = v >= 100 ? NF0 : v >= 10 ? NF1 : NF2
  return `${f.format(v)} ${BYTE_UNITS[i]}`
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${nf(digits).format(value)}%`
}

export function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return nf(digits).format(value)
}

/**
 * Normaliza timestamps para milissegundos. O contrato não diz a unidade de todos os campos
 * numéricos (`createdAt` do Docker costuma vir em segundos); valores < 1e12 são tratados como segundos.
 */
export function toMs(ts: number | string | null | undefined): number | null {
  if (ts == null) return null
  if (typeof ts === 'string') {
    const n = Date.parse(ts)
    return Number.isNaN(n) ? null : n
  }
  if (!Number.isFinite(ts) || ts <= 0) return null
  return ts < 1e12 ? ts * 1000 : ts
}

const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' })
const DIVS: [number, Intl.RelativeTimeFormatUnit][] = [
  [60, 'second'],
  [60, 'minute'],
  [24, 'hour'],
  [7, 'day'],
  [4.34524, 'week'],
  [12, 'month'],
  [Number.POSITIVE_INFINITY, 'year'],
]

export function relativeTime(ts: number | string | null | undefined, now = Date.now()): string {
  const ms = toMs(ts)
  if (ms == null) return '—'
  let delta = (ms - now) / 1000
  if (Math.abs(delta) < 10) return 'agora'
  for (const [amount, unit] of DIVS) {
    if (Math.abs(delta) < amount) return rtf.format(Math.round(delta), unit)
    delta /= amount
  }
  return '—'
}

const dtf = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'short', timeStyle: 'medium' })
const tf = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' })

export function formatDateTime(ts: number | string | null | undefined): string {
  const ms = toMs(ts)
  return ms == null ? '—' : dtf.format(ms)
}

export function formatTime(ts: number | string | null | undefined): string {
  const ms = toMs(ts)
  return ms == null ? '—' : tf.format(ms)
}

const hourF = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit' })
const dayF = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit' })

/** Rótulo do eixo de tempo de um gráfico: hora:min (1h), hora (24h) ou dia/mês (7d, 30d). */
export function formatAxisTime(ts: number, range: '1h' | '24h' | '7d' | '30d'): string {
  if (range === '1h') return tf.format(ts)
  if (range === '24h') return `${hourF.format(ts).replace(/\D/g, '')}h`
  return dayF.format(ts)
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${NF0.format(ms)} ms`
  if (ms < 60_000) return `${NF1.format(ms / 1000)} s`
  return `${NF1.format(ms / 60_000)} min`
}

export function shortId(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 12)
}
