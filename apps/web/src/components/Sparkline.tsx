interface SparklineProps {
  values: number[]
  /** Teto fixo do eixo Y (ex.: 100 para %). Sem ele, usa o maior valor da série. */
  max?: number
  height?: number
  className?: string
  label?: string
  /** Instante de cada valor (ms). Com ele, o eixo X é proporcional ao tempo (buracos aparecem como tal). */
  times?: number[]
  /** Texto quando há menos de 2 pontos. */
  emptyText?: string
}

/** Sparkline em SVG puro: linha + área; a cor vem de `currentColor`. */
export function Sparkline({
  values,
  max,
  height = 36,
  className = '',
  label,
  times,
  emptyText = 'coletando…',
}: SparklineProps) {
  const W = 100
  const H = height
  if (values.length < 2) {
    return (
      <div className={`text-muted flex items-center text-xs ${className}`} style={{ height }}>
        {emptyText}
      </div>
    )
  }
  const top = Math.max(max ?? 0, ...values, 1e-9)
  const step = W / (values.length - 1)
  const t0 = times?.[0] ?? 0
  const span = times && times.length === values.length ? times.at(-1)! - t0 : 0
  const xAt = (i: number) => (span > 0 ? ((times![i]! - t0) / span) * W : i * step)
  const pts = values.map((v, i) => [xAt(i), H - 1 - (Math.max(0, v) / top) * (H - 2)] as const)
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
  const area = `${line} L${W},${H} L0,${H} Z`

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className={`block w-full ${className}`}
      style={{ height }}
      role="img"
      aria-label={label}
    >
      <path d={area} fill="currentColor" opacity={0.12} />
      <path
        d={line}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Rótulos de tempo embaixo de um gráfico: início, meio e fim. */
export function TimeAxis({ from, to, format }: { from: number; to: number; format: (ts: number) => string }) {
  if (!(to > from)) return null
  const labels = [from, (from + to) / 2, to].map(format)
  return (
    <div className="text-muted -mt-1 flex justify-between text-[10px] tabular-nums" aria-hidden>
      {labels.map((l, i) => (
        <span key={i}>{l}</span>
      ))}
    </div>
  )
}

interface UsageBarProps {
  used: number
  total: number
  className?: string
  warnAt?: number
}

/** Barra de uso; muda de cor perto do limite. */
export function UsageBar({ used, total, className = '', warnAt = 90 }: UsageBarProps) {
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0
  const color = pct >= warnAt + 10 ? 'bg-err' : pct >= warnAt ? 'bg-warn' : 'bg-muted/55'
  return (
    <div className={`bg-surface-3 h-1.5 w-full overflow-hidden rounded-full ${className}`}>
      <div className={`bar-fill h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  )
}
