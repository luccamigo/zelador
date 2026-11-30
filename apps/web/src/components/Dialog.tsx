import { useEffect, useId, useRef, type ReactNode } from 'react'

interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size?: 'md' | 'lg' | 'xl'
  busy?: boolean
  className?: string
  danger?: boolean
}

/** Native top layer: modal focus, nested confirmations, and Escape stay consistent. */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  size = 'md',
  busy = false,
  className = '',
  danger = false,
}: DialogProps) {
  const panel = useRef<HTMLDialogElement>(null)
  const id = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open || !panel.current) return
    const dialog = panel.current
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    const first = dialog.querySelector<HTMLElement>(
      'input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[data-autofocus]',
    )
    ;(first ?? dialog.querySelector<HTMLElement>('button'))?.focus()
    return () => {
      dialog.close()
      if (!document.querySelector('dialog[open]')) document.body.style.overflow = overflow === 'hidden' ? '' : overflow
      const target =
        trigger?.isConnected && trigger !== document.body && !trigger.closest('[inert]')
          ? trigger
          : document.querySelector<HTMLElement>('main h1,main')
      target?.focus()
    }
  }, [open])
  return (
    <dialog
      ref={panel}
      className={`dialog-frame glass-thick dialog-${size} ${className}`}
      aria-modal="true"
      aria-labelledby={id}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (!busy) closeRef.current()
        }
        if (e.key === 'Tab') {
          const elements = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])',
            ),
          ].filter((el) => el.getClientRects().length > 0)
          const first = elements[0],
            last = elements.at(-1)
          if (!first) {
            e.preventDefault()
            e.currentTarget.focus()
          } else if (e.shiftKey && document.activeElement === first) {
            e.preventDefault()
            last?.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) closeRef.current()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          const r = e.currentTarget.getBoundingClientRect()
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeRef.current()
        }
      }}
    >
      <header className="dialog-heading">
        {danger && (
          <span className="danger-tile" aria-hidden="true">
            !
          </span>
        )}
        <h2 id={id}>{title}</h2>
        <button className="btn btn-ghost" aria-label="Fechar diálogo" disabled={busy} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="dialog-body">{open && children}</div>
      {footer && <footer className="dialog-footer">{footer}</footer>}
    </dialog>
  )
}

interface ConfirmProps {
  open: boolean
  title: string
  message: ReactNode
  confirmLabel: string
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onClose: () => void
}
export function ConfirmDialog({ open, title, message, confirmLabel, danger, busy, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      busy={busy}
      danger={danger}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy} data-autofocus={danger || undefined}>
            Cancelar
          </button>
          <button
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            data-autofocus={!danger || undefined}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Aguarde…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-sm">{message}</div>
    </Dialog>
  )
}
