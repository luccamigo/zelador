// Fluxo genérico de confirmação: quando o core responde 202 a uma operação, `callOp` chama o
// handler registrado aqui, que mostra o diálogo "digite X para confirmar" e resolve a promessa
// original com a saída aprovada (ou rejeita com ConfirmationCancelledError).
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { LOCAL_HOST_ID, type ConfirmationRequest } from '@capataz/shared'
import {
  approveConfirmation,
  cancelConfirmation,
  ConfirmationCancelledError,
  errorMessage,
  HttpError,
  setConfirmationHandler,
} from '../lib/api'
import { toMs } from '../lib/format'
import { Dialog } from './Dialog'
import { useToast } from './Toast'

interface Pending {
  req: ConfirmationRequest
  /** Servidor onde a confirmação foi criada: aprovar/cancelar vai para ele. */
  hostId: string
  resolve: (out: unknown) => void
  reject: (err: unknown) => void
}

interface ConfirmationApi {
  /** Abre o diálogo para uma confirmação já criada pelo core (útil fora de `callOp`). */
  confirm: <T = unknown>(req: ConfirmationRequest, hostId?: string) => Promise<T>
  /** Há uma confirmação aberta agora. */
  open: boolean
}

const ConfirmationContext = createContext<ConfirmationApi | null>(null)

export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Pending[]>([])

  const confirm = useCallback(
    <T,>(req: ConfirmationRequest, hostId: string = LOCAL_HOST_ID) =>
      new Promise<T>((resolve, reject) => {
        setQueue((q) => [...q, { req, hostId, resolve: resolve as (out: unknown) => void, reject }])
      }),
    [],
  )

  useEffect(() => {
    setConfirmationHandler(confirm)
    return () => setConfirmationHandler(null)
  }, [confirm])

  const current = queue[0]
  const finish = useCallback((p: Pending) => setQueue((q) => q.filter((x) => x !== p)), [])
  const value = useMemo(() => ({ confirm, open: !!current }), [confirm, current])

  return (
    <ConfirmationContext.Provider value={value}>
      {children}
      {current && <ConfirmationDialog key={current.req.id} pending={current} onDone={() => finish(current)} />}
    </ConfirmationContext.Provider>
  )
}

export function useConfirmation(): ConfirmationApi {
  const ctx = useContext(ConfirmationContext)
  if (!ctx) throw new Error('useConfirmation fora do ConfirmationProvider')
  return ctx
}

export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(t)
  }, [intervalMs])
  return now
}

export function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function ConfirmationDialog({ pending, onDone }: { pending: Pending; onDone: () => void }) {
  const { req, hostId } = pending
  const toast = useToast()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = useNow(1000)

  const expiresAt = toMs(req.expiresAt)
  const left = expiresAt == null ? Number.POSITIVE_INFINITY : expiresAt - now
  const expired = left <= 0
  const matches = typed === req.typeToConfirm

  const cancel = () => {
    if (busy) return
    // Avisar o core é cortesia: a confirmação expira sozinha de qualquer jeito.
    if (!expired) void cancelConfirmation(req.id, hostId).catch(() => undefined)
    pending.reject(new ConfirmationCancelledError())
    onDone()
  }

  const approve = async () => {
    if (!matches || expired || busy) return
    setBusy(true)
    setError(null)
    try {
      const out = await approveConfirmation(req.id, typed, hostId)
      pending.resolve(out)
      onDone()
    } catch (err) {
      // 400 = texto errado: deixa tentar de novo. O resto (expirada, já usada, sem permissão,
      // falha da própria operação) encerra o diálogo e vai para quem chamou mostrar no toast.
      if (err instanceof HttpError && err.status === 400) {
        const msg = errorMessage(err)
        setError(msg)
        toast.push({ kind: 'err', text: msg })
        setBusy(false)
        return
      }
      pending.reject(err)
      onDone()
    }
  }

  return (
    <Dialog
      open
      size="lg"
      title={req.title}
      danger
      busy={busy}
      onClose={cancel}
      footer={
        <>
          <button className="btn" onClick={cancel} disabled={busy}>
            {expired ? 'Fechar' : 'Cancelar ação'}
          </button>
          <button className="btn btn-danger" onClick={() => void approve()} disabled={!matches || expired || busy}>
            {busy ? 'Executando…' : 'Confirmar'}
          </button>
        </>
      }
    >
      <ConfirmationFields
        req={req}
        hostLabel={hostId === LOCAL_HOST_ID ? null : hostId}
        typed={typed}
        onTyped={setTyped}
        onSubmit={() => void approve()}
        busy={busy}
        left={left}
        error={error}
      />
    </Dialog>
  )
}

interface FieldsProps {
  req: ConfirmationRequest
  /** Nome do servidor quando não é este (aparece ao lado do alvo). */
  hostLabel?: string | null
  typed: string
  onTyped: (v: string) => void
  onSubmit: () => void
  busy: boolean
  /** Milissegundos até expirar (Infinity se o core não informou). */
  left: number
  error: string | null
}

/** Alvo, resumo, "digite X" e contagem regressiva: usado no diálogo e na página /confirmations/:id. */
export function ConfirmationFields({ req, hostLabel, typed, onTyped, onSubmit, busy, left, error }: FieldsProps) {
  const expired = left <= 0
  const matches = typed === req.typeToConfirm
  return (
    <form
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      {(req.target || hostLabel) && (
        <div className="flex flex-wrap items-center gap-2">
          {hostLabel && (
            <>
              <span className="text-muted text-xs">Servidor</span>
              <span className="badge bg-info-soft text-info font-mono">{hostLabel}</span>
            </>
          )}
          {req.target && (
            <>
              <span className="text-muted text-xs">Alvo</span>
              <span className="badge bg-surface-3 text-fg font-mono break-all">{req.target}</span>
            </>
          )}
        </div>
      )}
      {Number.isFinite(left) && (
        <div className={`confirmation-life ${left < 60_000 ? 'almost-expired' : ''}`} aria-hidden="true">
          <span style={{ transform: `scaleX(${Math.max(0, Math.min(1, left / 900_000))})` }} />
        </div>
      )}
      {req.summary.length > 0 && (
        <ul className="bg-surface-2 border-line flex list-disc flex-col gap-1 rounded-md border py-2 pr-3 pl-7">
          {req.summary.map((line, i) => (
            <li key={i} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      )}
      {req.adminOnly && (
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs" role="note">
          Esta ação dá poder sobre o servidor: <strong>só um Admin aprova</strong>. Se você não é Admin, peça a um.
        </div>
      )}
      <div>
        <label className="label" htmlFor={`confirm-typed-${req.id}`}>
          Digite <strong className="text-fg font-mono">{req.typeToConfirm}</strong> para confirmar
        </label>
        <input
          id={`confirm-typed-${req.id}`}
          className="input font-mono"
          value={typed}
          onChange={(e) => onTyped(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy || expired}
          aria-invalid={typed.length > 0 && !matches}
        />
      </div>
      <div
        className={`text-xs ${expired ? 'text-err' : left < 30_000 ? 'text-warn' : 'text-muted'}`}
        aria-live="polite"
      >
        {expired
          ? 'Esta confirmação expirou. Nada foi feito; refaça a ação.'
          : Number.isFinite(left)
            ? `Expira em ${formatCountdown(left)}. Nada é feito até você confirmar.`
            : 'Nada é feito até você confirmar.'}
      </div>
      {busy && <div className="text-muted text-xs">Executando a operação, isso pode levar alguns minutos…</div>}
      {error && (
        <div className="bg-err-soft text-err rounded-md px-3 py-1.5 text-xs" role="alert">
          {error}
        </div>
      )}
      {/* Enter no campo envia o formulário. */}
      <button type="submit" hidden />
    </form>
  )
}
