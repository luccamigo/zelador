import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { ContainerSummary } from '@capataz/shared'
import type { AppItem } from '../lib/apps'
import { useAuth } from '../auth/AuthContext'
import { containerActionHints } from '../lib/permissions'
import { APP_READS, useOp, useOpMutation } from '../lib/queries'
import { formatBytes, formatPercent } from '../lib/format'
import { ContainerActions } from './ContainerActions'
import { ConfirmDialog } from './Dialog'
import { AppStateBadge } from './AppStateBadge'
import { CopyButton } from './CopyButton'
import { ErrorBox, HealthBadge, StateDot } from './ui'
import { DeploymentBadge, DeploymentMeta } from '../pages/apps/common'
import { useSheetGesture } from '../lib/useSheetGesture'

export function AppDetail({ item, onClose }: { item: AppItem; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  const { can } = useAuth()
  const [mobile, setMobile] = useState(() => matchMedia('(max-width:767px)').matches)
  const [leaving, setLeaving] = useState(false)
  const requestClose = useCallback(() => {
    if (
      document.documentElement.dataset.input === 'keyboard' ||
      matchMedia('(prefers-reduced-motion:reduce)').matches
    ) {
      close.current()
      return
    }
    ref.current?.style.removeProperty('transition')
    setLeaving(true)
  }, [])
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => close.current(), mobile ? 320 : 200)
    return () => window.clearTimeout(timer)
  }, [leaving, mobile])
  const interrupt = useCallback(() => setLeaving(false), [])
  useSheetGesture(ref, mobile, requestClose, interrupt)
  useEffect(() => {
    const m = matchMedia('(max-width:767px)')
    const update = () => setMobile(m.matches)
    m.addEventListener('change', update)
    return () => m.removeEventListener('change', update)
  }, [])
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (mobile) dialog.showModal()
    else dialog.show()
    dialog.querySelector<HTMLElement>('h2')?.focus()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]:modal:not(.app-detail)')) {
        e.preventDefault()
        close.current()
      }
    }
    const outside = (e: PointerEvent) => {
      if (mobile || window.innerWidth >= 1280 || document.querySelector('dialog[open]:modal')) return
      if (!dialog.contains(e.target as Node) && !(e.target as Element).closest('.app-card')) close.current()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    const overflow = document.body.style.overflow
    if (mobile) document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside)
      if (mobile) document.body.style.overflow = overflow
      ;(trigger?.isConnected && trigger !== document.body
        ? trigger
        : document.querySelector<HTMLElement>('main h1')
      )?.focus()
    }
  }, [item.name, mobile])
  const detail = useOp('app.read', { name: item.name }, { enabled: item.kind === 'app' && can('stacks.read') })
  const stack = useOp('stack.read', { name: item.name }, { enabled: !!item.stack && can('stacks.read') })
  const error = detail.error ?? stack.error
  return (
    <dialog
      ref={ref}
      className={`app-detail glass-thick app-${item.state}`}
      data-leaving={leaving || undefined}
      aria-modal={mobile}
      aria-labelledby="app-detail-title"
      onCancel={(e) => {
        e.preventDefault()
        requestClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientY < r.top) requestClose()
        }
      }}
    >
      <button
        type="button"
        className="sheet-handle"
        data-sheet-handle
        aria-label="Expandir painel"
        aria-expanded={false}
      >
        <span aria-hidden="true" />
      </button>
      <div className="detail-header">
        <div>
          <p className="text-muted text-xs">
            {item.kind === 'app'
              ? `App · ${item.origin}`
              : item.kind === 'stack'
                ? 'Stack adotado'
                : 'Container avulso'}
          </p>
          <h2 id="app-detail-title" tabIndex={-1}>
            {item.name}
          </h2>
        </div>
        <button className="btn btn-ghost" aria-label="Fechar painel" onClick={requestClose}>
          ×
        </button>
      </div>
      <div className="detail-scroll">
        {error && (
          <ErrorBox
            error={error}
            onRetry={() => {
              void detail.refetch()
              if (item.stack) void stack.refetch()
            }}
          />
        )}
        <div className="detail-state">
          <span className="text-muted">Estado</span>
          <AppStateBadge value={item} />
          <span>
            {item.running} de {item.total}
          </span>
        </div>
        {can('containers.read') && (
          <section aria-label="Containers" className="detail-section">
            <h3>Containers</h3>
            <ul className="detail-containers">
              {item.containers.map((c) => (
                <li key={c.id}>
                  <div className="flex items-center gap-2">
                    <StateDot state={c.state} />
                    <Link
                      to={`/containers/${encodeURIComponent(c.name)}`}
                      className="font-mono text-sm break-all font-medium"
                    >
                      {c.name}
                    </Link>
                    <HealthBadge health={c.health} />
                  </div>
                  <ContainerActions container={c} showNav={false} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {!!item.urls.length && (
          <section className="detail-section">
            <h3>Endereços</h3>
            {item.urls.map((url) => (
              <div key={url} className="flex gap-2 items-center">
                <a className="text-info text-xs break-all flex-1" href={url} target="_blank" rel="noreferrer noopener">
                  {url}
                </a>
                <CopyButton text={url} />
              </div>
            ))}
          </section>
        )}
        {item.app?.lastDeployment && (
          <section className="detail-section">
            <h3>Último deploy</h3>
            <DeploymentBadge status={item.app.lastDeployment.status} />
            <DeploymentMeta d={item.app.lastDeployment} />
          </section>
        )}
        {can('metrics.read') && item.containers.some((c) => c.state === 'running') && (
          <section className="detail-section">
            <h3>Recursos</h3>
            {item.containers
              .filter((c) => c.state === 'running')
              .slice(0, 6)
              .map((c) => (
                <QuickStats key={c.id} container={c} />
              ))}
          </section>
        )}
        <DetailActions item={item} />
        <Link to={item.fullHref} className="btn w-full mt-4">
          Abrir página completa →
        </Link>
      </div>
    </dialog>
  )
}

function QuickStats({ container: c }: { container: ContainerSummary }) {
  const stats = useOp('container.stats', { ref: c.id }, { refetchInterval: 5_000 })
  return (
    <div className="quick-stats">
      <span className="font-mono truncate">{c.name}</span>
      <span>CPU {stats.data ? formatPercent(stats.data.cpuPercent) : '—'}</span>
      <span>{stats.data ? formatBytes(stats.data.memUsedBytes) : '—'}</span>
      {stats.error && <span className="text-err">Não foi possível ler os recursos.</span>}
    </div>
  )
}

function DetailActions({ item }: { item: AppItem }) {
  const addressHint = useId()
  const { can } = useAuth()
  const [restart, setRestart] = useState(false)
  const [choose, setChoose] = useState<'logs' | 'terminal' | null>(null)
  const first = item.containers[0]
  const hints = first ? containerActionHints(first, can) : null
  const deploy = useOpMutation('app.deploy', { success: () => `${item.name}: deploy iniciado.`, invalidate: APP_READS })
  const action = useOpMutation('container.restart', {
    success: () => `${item.name} reiniciado.`,
    invalidate: ['containers.list', 'container.inspect', 'host.info'],
    onSuccess: () => setRestart(false),
  })
  const nav = (kind: 'logs' | 'terminal', label: string) => {
    const available = item.containers.filter((c) => containerActionHints(c, can)[kind].visible)
    if (!available.length) return null
    const c = available[0]!
    const hint = containerActionHints(c, can)[kind]
    if (available.length > 1)
      return (
        <button className="btn" onClick={() => setChoose(kind)}>
          {label}
        </button>
      )
    return hint.disabled ? (
      <button className="btn" disabled title={hint.reason}>
        {label}
      </button>
    ) : (
      <Link className="btn" to={`/containers/${encodeURIComponent(c.name)}?tab=${kind}`}>
        {label}
      </Link>
    )
  }
  return (
    <>
      <div className="detail-actions">
        {item.urls[0] ? (
          <a className="btn btn-primary" href={item.urls[0]} target="_blank" rel="noreferrer noopener">
            Abrir app
          </a>
        ) : (
          <button className="btn btn-primary" disabled title="Nenhum endereço publicado" aria-describedby={addressHint}>
            Abrir app
          </button>
        )}
        {nav('logs', 'Logs')}
        {nav('terminal', 'Terminal')}
        {item.containers.length === 1 && hints?.restart.visible ? (
          <button
            className="btn"
            disabled={hints.restart.disabled}
            title={hints.restart.reason}
            onClick={() => setRestart(true)}
          >
            Reiniciar
          </button>
        ) : item.app && can('stacks.write') ? (
          <button className="btn" onClick={() => deploy.mutate({ name: item.name })} disabled={deploy.isPending}>
            Redeploy
          </button>
        ) : item.stack && can('stacks.read') ? (
          <Link className="btn" to={`/stacks/${encodeURIComponent(item.name)}`}>
            Compose
          </Link>
        ) : null}
      </div>
      {!item.urls.length && (
        <p id={addressHint} className="text-muted text-xs mt-2">
          Nenhum endereço publicado para este app.
        </p>
      )}
      {choose && (
        <div className="card p-3 mt-3" aria-label="Escolher container">
          <h3>Escolher container</h3>
          {item.containers
            .filter((c) => containerActionHints(c, can)[choose].visible)
            .map((c) => {
              const hint = containerActionHints(c, can)[choose]
              return hint.disabled ? (
                <button key={c.id} className="btn w-full mt-2" disabled title={hint.reason}>
                  {c.name}
                </button>
              ) : (
                <Link
                  key={c.id}
                  className="btn w-full mt-2"
                  to={`/containers/${encodeURIComponent(c.name)}?tab=${choose}`}
                >
                  {c.name}
                </Link>
              )
            })}
        </div>
      )}
      <ConfirmDialog
        open={restart}
        title="Reiniciar container"
        message={
          <>
            Tem certeza que deseja reiniciar <strong>{first?.name}</strong>?
          </>
        }
        confirmLabel="Reiniciar"
        busy={action.isPending}
        onConfirm={() => first && action.mutate({ ref: first.id })}
        onClose={() => setRestart(false)}
      />
    </>
  )
}
