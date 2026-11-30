// Pequenos componentes visuais compartilhados.
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type CSSProperties,
} from 'react'
import { Link } from 'react-router'
import type { ContainerSummary } from '@capataz/shared'
import { errorMessage } from '../lib/api'

const STATE_COLORS: Record<string, string> = {
  running: 'bg-ok',
  restarting: 'bg-warn',
  paused: 'bg-warn',
  created: 'bg-faint',
  exited: 'bg-faint',
  removing: 'bg-warn',
  dead: 'bg-err',
}

export const STATE_LABELS: Record<string, string> = {
  running: 'Em execução',
  restarting: 'Reiniciando',
  paused: 'Pausado',
  created: 'Criado',
  exited: 'Parado',
  removing: 'Removendo',
  dead: 'Morto',
}

export function StateDot({ state }: { state: string }) {
  const color = STATE_COLORS[state] ?? 'bg-faint'
  return (
    <span
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${color} ${state === 'running' ? 'shadow-[0_0_0_3px_var(--ok-soft)]' : ''}`}
      title={STATE_LABELS[state] ?? state}
      aria-label={STATE_LABELS[state] ?? state}
    />
  )
}

const HEALTH: Record<ContainerSummary['health'], { label: string; cls: string } | null> = {
  healthy: { label: 'saudável', cls: 'bg-ok-soft text-ok' },
  unhealthy: { label: 'com falha', cls: 'bg-err-soft text-err' },
  starting: { label: 'iniciando', cls: 'bg-warn-soft text-warn' },
  none: null,
}

export function HealthBadge({ health }: { health: ContainerSummary['health'] }) {
  const h = HEALTH[health]
  if (!h) return null
  return <span className={`badge ${h.cls}`}>{h.label}</span>
}

export function ProtectedMark() {
  return (
    <span title="Container protegido" aria-label="Container protegido" className="text-xs">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <rect x="5" y="10" width="14" height="11" rx="3" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
      </svg>
    </span>
  )
}

const DECISION: Record<string, { label: string; cls: string }> = {
  allow: { label: 'permitido', cls: 'bg-ok-soft text-ok' },
  deny: { label: 'negado', cls: 'bg-warn-soft text-warn' },
  error: { label: 'erro', cls: 'bg-err-soft text-err' },
}

export function DecisionBadge({ decision }: { decision: string }) {
  const d = DECISION[decision] ?? { label: decision, cls: '' }
  return <span className={`badge ${d.cls}`}>{d.label}</span>
}

export function Spinner({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="text-muted flex items-center gap-2 py-6 text-sm" role="status">
      <span className="ios-spinner" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <i key={i} style={{ transform: `rotate(${i * 30}deg)`, animationDelay: `${i / 12 - 1}s` }} />
        ))}
      </span>
      {label}
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div
      className="border-err/40 bg-err-soft text-err flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm"
      role="alert"
    >
      <span className="flex-1">{errorMessage(error)}</span>
      {onRetry && (
        <button className="btn btn-sm" onClick={onRetry}>
          Tentar de novo
        </button>
      )}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        ◇
      </span>
      <div>{children}</div>
    </div>
  )
}

export function NoPermission() {
  return (
    <Empty>
      <p className="font-semibold text-fg">Você não tem permissão para ver esta página.</p>
      <p>Peça acesso a um Admin deste servidor.</p>
      <Link className="btn mt-3" to="/">
        Voltar para o Início
      </Link>
    </Empty>
  )
}

export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Carregando…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden="true" />
      ))}
    </div>
  )
}

export function AppGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="app-grid" role="status" aria-label="Carregando apps">
      <span className="sr-only">Carregando…</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card app-card-skeleton" aria-hidden="true">
          <div className="skeleton-app-title">
            <i />
            <span />
          </div>
          <div className="skeleton-app-source" />
          <div className="skeleton-app-footer">
            <span />
            <span />
          </div>
        </div>
      ))}
    </div>
  )
}

export const EmbeddedPage = createContext(false)
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const embedded = useContext(EmbeddedPage)
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {embedded ? <h2 className="text-base font-semibold">{title}</h2> : <h1 tabIndex={-1}>{title}</h1>}
        {subtitle && <div className="text-muted text-sm">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export interface TabDef<T extends string> {
  id: T
  label: string
  disabled?: boolean
  hint?: string
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  children,
  label = 'Abas',
}: {
  tabs: TabDef<T>[]
  value: T
  onChange: (t: T) => void
  children?: ReactNode
  label?: string
}) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const enabled = tabs.filter((t) => !t.disabled)
  // Direção da troca de aba: o conteúdo novo entra do lado para onde você foi.
  const prev = useRef(value)
  const idx = (v: T) => tabs.findIndex((t) => t.id === v)
  const tabDir = idx(value) > idx(prev.current) ? 1 : idx(value) < idx(prev.current) ? -1 : 0
  useEffect(() => {
    prev.current = value
  }, [value])
  useLayoutEffect(() => {
    const current = ref.current?.querySelector<HTMLElement>('[aria-selected=true]')
    if (current && ref.current) {
      ref.current.style.setProperty('--tab-x', `${current.offsetLeft}px`)
      ref.current.style.setProperty('--tab-w', `${current.offsetWidth}px`)
    }
  }, [value])
  return (
    <>
      <div ref={ref} className="page-tabs" role="tablist" aria-label={label}>
        <span className="tab-indicator" aria-hidden="true" />
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`${id}-${t.id}`}
            aria-controls={children !== undefined ? `${id}-panel` : undefined}
            aria-selected={value === t.id}
            tabIndex={value === t.id ? 0 : -1}
            aria-disabled={t.disabled}
            disabled={t.disabled}
            title={t.disabled ? t.hint : undefined}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => {
              const i = enabled.findIndex((x) => x.id === t.id)
              const n =
                e.key === 'ArrowRight'
                  ? (i + 1) % enabled.length
                  : e.key === 'ArrowLeft'
                    ? (i - 1 + enabled.length) % enabled.length
                    : e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? enabled.length - 1
                        : -1
              if (n < 0) return
              e.preventDefault()
              onChange(enabled[n]!.id)
              const target = ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')[n]
              target?.focus()
              target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }}
            className="page-tab"
          >
            {t.label}
          </button>
        ))}
      </div>
      {children !== undefined && (
        <div key={value} role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`} className="tab-view" style={{ '--tab-dir': tabDir } as CSSProperties}>
          {children}
        </div>
      )}
    </>
  )
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { id: T; label: string }[]
  value: T
  onChange: (v: T) => void
  label: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const index = options.findIndex((x) => x.id === value)
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={label}
      ref={ref}
      style={{ '--i': Math.max(0, index), '--count': options.length } as CSSProperties}
    >
      <span className="segment-pill" aria-hidden="true" />
      {options.map((o, i) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={o.id === value}
          tabIndex={o.id === value ? 0 : -1}
          title={o.label}
          onClick={() => onChange(o.id)}
          onKeyDown={(e) => {
            const n =
              e.key === 'ArrowRight'
                ? (i + 1) % options.length
                : e.key === 'ArrowLeft'
                  ? (i - 1 + options.length) % options.length
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? options.length - 1
                      : -1
            if (n < 0) return
            e.preventDefault()
            onChange(options[n]!.id)
            ref.current?.querySelectorAll('button')[n]?.focus()
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Tabela com rolagem horizontal no celular. */
export function TableWrap({ children, label = 'Registros' }: { children: ReactNode; label?: string }) {
  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        {Children.map(children, (child) =>
          isValidElement<{ children?: ReactNode; role?: 'table' }>(child) && child.type === 'table'
            ? cloneElement(
                child,
                { role: 'table' },
                <>
                  <caption className="sr-only">{label}</caption>
                  {child.props.children}
                </>,
              )
            : child,
        )}
      </div>
    </div>
  )
}
