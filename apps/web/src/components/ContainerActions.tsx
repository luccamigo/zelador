import { useState } from 'react'
import { Link } from 'react-router'
import type { ContainerSummary } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { containerActionHints, type ActionHint } from '../lib/permissions'
import { useContainerAction, useOpMutation, type ContainerActionOp } from '../lib/queries'
import { ConfirmDialog } from './Dialog'

interface Props {
  container: ContainerSummary
  /** Mostrar Logs/Terminal (links para a página do container). */
  showNav?: boolean
  size?: 'sm' | 'md'
  /** Chamado depois que o container foi removido (ex.: sair da página dele). */
  onRemoved?: () => void
}

const CONFIRM: Partial<Record<ContainerActionOp, { title: string; verb: string; label: string }>> = {
  'container.stop': { title: 'Parar container', verb: 'parar', label: 'Parar' },
  'container.restart': { title: 'Reiniciar container', verb: 'reiniciar', label: 'Reiniciar' },
}

export function ContainerActions({ container: c, showNav = true, size = 'sm', onRemoved }: Props) {
  const { can } = useAuth()
  const hints = containerActionHints(c, can)
  const action = useContainerAction()
  const [confirm, setConfirm] = useState<ContainerActionOp | null>(null)
  // O core sempre pede confirmação (202) para remover; o diálogo genérico cuida disso.
  const remove = useOpMutation('container.remove', {
    success: () => `${c.name} removido.`,
    errorPrefix: () => c.name,
    invalidate: [
      'containers.list',
      'host.info',
      'images.list',
      'volumes.list',
      'networks.list',
      'stacks.list',
      'stack.read',
    ],
    onSuccess: () => onRemoved?.(),
  })

  const busy = (action.isPending && action.variables?.container.id === c.id) || remove.isPending
  const btn = `btn ${size === 'sm' ? 'btn-sm' : ''}`
  const run = (op: ContainerActionOp) => action.mutate({ op, container: c }, { onSettled: () => setConfirm(null) })

  // Funções de render (não componentes) para não remontar os botões a cada polling.
  const actionButton = (hint: ActionHint, op: ContainerActionOp, label: string) =>
    hint.visible ? (
      <button
        key={op}
        className={btn}
        disabled={hint.disabled || busy}
        title={hint.reason}
        onClick={() => (CONFIRM[op] ? setConfirm(op) : run(op))}
      >
        {label}
      </button>
    ) : null

  const navLink = (hint: ActionHint, tab: string, label: string) => {
    if (!hint.visible) return null
    if (hint.disabled)
      return (
        <button key={tab} className={btn} disabled title={hint.reason}>
          {label}
        </button>
      )
    return (
      <Link key={tab} className={btn} to={`/containers/${encodeURIComponent(c.name)}?tab=${tab}`}>
        {label}
      </Link>
    )
  }

  const cfg = confirm ? CONFIRM[confirm] : undefined
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {actionButton(hints.start, 'container.start', 'Iniciar')}
      {actionButton(hints.stop, 'container.stop', 'Parar')}
      {actionButton(hints.restart, 'container.restart', 'Reiniciar')}
      {showNav && navLink(hints.logs, 'logs', 'Logs')}
      {showNav && navLink(hints.terminal, 'terminal', 'Terminal')}
      {hints.remove.visible && (
        <button
          className={`${btn} text-err`}
          disabled={busy}
          onClick={() => remove.mutate({ ref: c.id })}
          title="Remover este container parado"
        >
          Remover
        </button>
      )}
      {busy && <span className="text-muted text-xs">aguarde…</span>}
      <ConfirmDialog
        open={!!cfg}
        title={cfg?.title ?? ''}
        message={
          <>
            Tem certeza que deseja {cfg?.verb} <strong className="font-mono">{c.name}</strong>?
            {c.stack && <div className="text-muted mt-1 text-xs">Stack: {c.stack}</div>}
          </>
        }
        confirmLabel={cfg?.label ?? 'Confirmar'}
        danger={confirm === 'container.stop'}
        busy={busy}
        onConfirm={() => confirm && run(confirm)}
        onClose={() => setConfirm(null)}
      />
    </div>
  )
}
