// Confirmações pedidas pelo agente (MCP): lista de pendentes e a tela /confirmations/:id, que é o
// link que o agente entrega. Sempre deste servidor (o painel): o MCP roda aqui.
import { useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LOCAL_HOST_ID, type ConfirmationRequest, type ConfirmationStatus } from '@capataz/shared'
import { api, approveConfirmation, cancelConfirmation, errorMessage, HttpError } from '../lib/api'
import { formatDateTime, relativeTime, toMs } from '../lib/format'
import { ConfirmationFields, formatCountdown, useNow } from '../components/Confirmation'
import { useToast } from '../components/Toast'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'

export const CONFIRMATIONS_KEY = ['confirmations'] as const

/** Pendentes que você pediu ou pode aprovar (GET /api/confirmations). Também alimenta o contador da navegação. */
export function usePendingConfirmations() {
  return useQuery({
    queryKey: CONFIRMATIONS_KEY,
    queryFn: ({ signal }) => api<ConfirmationRequest[]>('/api/confirmations', { signal }),
    refetchInterval: 15_000,
  })
}

/** O que GET /api/confirmations/:id devolve de fato (não é só o ConfirmationRequest). */
interface ConfirmationDetail {
  request: ConfirmationRequest
  status: ConfirmationStatus['status']
  requestedBy: string
  channel: string
  createdAt: number
  result: unknown
  error: string | null
}

const CHANNEL_LABELS: Record<string, string> = { mcp: 'agente (MCP)', ui: 'painel', system: 'linha de comando' }

// --- Lista -----------------------------------------------------------------------

export function ConfirmationsPage() {
  const q = usePendingConfirmations()
  const now = useNow(1000)

  return (
    <>
      <PageHeader
        title="Confirmações"
        subtitle="Ações pedidas pelo agente que esperam a sua aprovação. Expiram em 15 minutos."
      />
      {q.isPending && <Spinner />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && q.data.length === 0 && <Empty>Nada esperando aprovação.</Empty>}
      {q.data && q.data.length > 0 && (
        <ul className="flex flex-col gap-2">
          {q.data.map((c) => {
            const left = (toMs(c.expiresAt) ?? 0) - now
            return (
              <li key={c.id}>
                <Link
                  to={`/confirmations/${c.id}`}
                  className="card hover:bg-surface-2 flex flex-wrap items-center gap-3 p-3 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.title}</span>
                      {c.target && <span className="badge bg-surface-3 text-fg font-mono break-all">{c.target}</span>}
                    </div>
                    {c.summary[0] && <div className="text-muted mt-0.5 truncate text-xs">{c.summary[0]}</div>}
                  </div>
                  <span className={`text-xs tabular-nums ${left < 60_000 ? 'text-warn' : 'text-muted'}`}>
                    {left > 0 ? `expira em ${formatCountdown(left)}` : 'expirada'}
                  </span>
                  <span className="btn btn-sm">Revisar</span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

// --- Detalhe (/confirmations/:id) ---------------------------------------------------

type Outcome = { kind: 'done'; result: unknown } | { kind: 'error'; message: string } | { kind: 'cancelled' }

export function ConfirmationPage() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const toast = useToast()
  const now = useNow(1000)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const q = useQuery({
    queryKey: ['confirmation', id],
    queryFn: ({ signal }) => api<ConfirmationDetail>(`/api/confirmations/${encodeURIComponent(id)}`, { signal }),
    // Depois de decidida, não muda mais; enquanto pendente, confere de vez em quando (outra aba pode ter aprovado).
    refetchInterval: (query) => (query.state.data?.status === 'pending' && !outcome ? 15_000 : false),
    refetchOnWindowFocus: !outcome,
  })

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['confirmation', id] })
    void qc.invalidateQueries({ queryKey: CONFIRMATIONS_KEY })
  }

  const header = (
    <PageHeader
      title="Confirmação"
      subtitle={
        <Link to="/confirmations" className="hover:underline">
          ← Confirmações
        </Link>
      }
    />
  )

  if (q.isPending)
    return (
      <>
        {header}
        <Spinner />
      </>
    )
  if (q.isError) {
    if (q.error instanceof HttpError && q.error.status === 404) {
      return (
        <>
          {header}
          <StateCard tone="muted" title="Confirmação não encontrada">
            O link pode estar errado ou ser de outro painel. Peça a ação de novo ao agente.
          </StateCard>
        </>
      )
    }
    return (
      <>
        {header}
        <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
      </>
    )
  }

  const d = q.data
  const req = d.request
  const expiresAt = toMs(req.expiresAt)
  const left = expiresAt == null ? Number.POSITIVE_INFINITY : expiresAt - now
  const status = d.status === 'pending' && left <= 0 ? 'expired' : d.status
  const matches = typed === req.typeToConfirm

  const approve = async () => {
    if (!matches || left <= 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      // Sempre neste servidor: o link do agente é do painel onde ele está conectado.
      const result = await approveConfirmation(req.id, typed, LOCAL_HOST_ID)
      setOutcome({ kind: 'done', result })
      toast.push({ kind: 'ok', text: `${req.title}: feito.` })
    } catch (err) {
      if (err instanceof HttpError && err.status === 400) {
        setError(errorMessage(err))
      } else {
        setOutcome({ kind: 'error', message: errorMessage(err) })
      }
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const cancel = async () => {
    if (busy) return
    setBusy(true)
    try {
      await cancelConfirmation(req.id, LOCAL_HOST_ID)
      setOutcome({ kind: 'cancelled' })
      toast.push({ kind: 'ok', text: 'Ação cancelada. Nada foi feito.' })
    } catch (err) {
      toast.push({ kind: 'err', text: errorMessage(err) })
    } finally {
      setBusy(false)
      refresh()
    }
  }

  return (
    <>
      {header}
      <div className="flex max-w-2xl flex-col gap-3">
        <section className="card flex flex-col gap-3 p-3 md:p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-base font-semibold">{req.title}</h2>
              <div className="text-muted text-xs">
                Pedida por <span className="text-fg font-medium">{d.requestedBy}</span> via{' '}
                {CHANNEL_LABELS[d.channel] ?? d.channel},{' '}
                <span title={formatDateTime(d.createdAt)}>{relativeTime(d.createdAt)}</span>
              </div>
            </div>
            <StatusBadge
              status={
                outcome?.kind === 'done'
                  ? 'approved'
                  : outcome?.kind === 'cancelled'
                    ? 'cancelled'
                    : outcome?.kind === 'error'
                      ? 'failed'
                      : status
              }
            />
          </div>

          {outcome ? (
            <OutcomeView outcome={outcome} />
          ) : status === 'pending' ? (
            <>
              {d.channel === 'mcp' && (
                <div className="bg-info-soft text-info rounded-md px-3 py-2 text-xs">
                  O agente não consegue aprovar sozinho: confira o resumo, que foi montado pelo Zelador a partir do
                  estado real (não pelo agente).
                </div>
              )}
              <ConfirmationFields
                req={req}
                typed={typed}
                onTyped={setTyped}
                onSubmit={() => void approve()}
                busy={busy}
                left={left}
                error={error}
              />
              <div className="flex flex-wrap justify-end gap-2">
                <button className="btn" onClick={() => void cancel()} disabled={busy}>
                  Cancelar ação
                </button>
                <button
                  className="btn btn-danger"
                  onClick={() => void approve()}
                  disabled={!matches || left <= 0 || busy}
                >
                  {busy ? 'Executando…' : 'Aprovar'}
                </button>
              </div>
            </>
          ) : (
            <ClosedView req={req} status={status} result={d.result} error={d.error} />
          )}
        </section>
      </div>
    </>
  )
}

const STATUS_BADGE: Record<ConfirmationStatus['status'], { label: string; cls: string }> = {
  pending: { label: 'pendente', cls: 'bg-warn-soft text-warn' },
  approved: { label: 'aprovada', cls: 'bg-ok-soft text-ok' },
  cancelled: { label: 'cancelada', cls: '' },
  expired: { label: 'expirada', cls: '' },
  failed: { label: 'falhou', cls: 'bg-err-soft text-err' },
}

function StatusBadge({ status }: { status: ConfirmationStatus['status'] }) {
  const b = STATUS_BADGE[status]
  return <span className={`badge ${b.cls}`}>{b.label}</span>
}

function ClosedView({
  req,
  status,
  result,
  error,
}: {
  req: ConfirmationRequest
  status: ConfirmationStatus['status']
  result: unknown
  error: string | null
}) {
  const text: Record<
    Exclude<ConfirmationStatus['status'], 'pending'>,
    { title: string; body: string; tone: 'ok' | 'err' | 'muted' }
  > = {
    approved: { title: 'Esta confirmação já foi usada.', body: 'Ela vale uma vez só e já foi aprovada.', tone: 'ok' },
    cancelled: {
      title: 'Esta ação foi cancelada.',
      body: 'Nada foi feito. Se ainda precisar, peça a ação de novo.',
      tone: 'muted',
    },
    expired: {
      title: 'Esta confirmação expirou.',
      body: 'Nada foi feito. Confirmações valem 15 minutos: peça a ação de novo ao agente.',
      tone: 'muted',
    },
    failed: { title: 'A ação foi aprovada, mas falhou.', body: 'Peça a ação de novo se fizer sentido.', tone: 'err' },
  }
  const t = text[status as Exclude<ConfirmationStatus['status'], 'pending'>]
  return (
    <>
      {(req.target || req.summary.length > 0) && (
        <div className="text-muted text-xs">
          {req.target && <span className="font-mono">{req.target}</span>}
          {req.summary.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {req.summary.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <StateCard tone={t.tone} title={t.title}>
        {t.body}
      </StateCard>
      {status === 'approved' && result !== null && result !== undefined && <ResultView result={result} />}
      {status === 'failed' && error && (
        <pre className="bg-code-bg text-code-fg max-h-64 overflow-auto rounded-md p-2 text-xs whitespace-pre-wrap">
          {error}
        </pre>
      )}
    </>
  )
}

function OutcomeView({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === 'cancelled') {
    return (
      <StateCard tone="muted" title="Cancelada.">
        Nada foi feito. O agente vê o status como cancelado.
      </StateCard>
    )
  }
  if (outcome.kind === 'error') {
    return (
      <StateCard tone="err" title="Não deu certo.">
        {outcome.message}
      </StateCard>
    )
  }
  return (
    <StateCard tone="ok" title="Feito.">
      <ResultView result={outcome.result} />
    </StateCard>
  )
}

/** Saída da operação: objeto simples vira lista chave/valor; o resto, JSON. */
function ResultView({ result }: { result: unknown }) {
  if (result == null) return <>A operação terminou sem saída.</>
  if (typeof result === 'object' && !Array.isArray(result)) {
    const entries = Object.entries(result as Record<string, unknown>)
    if (entries.every(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))) {
      return (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          {entries.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted font-mono">{k}</dt>
              <dd className="font-mono break-all">{String(v)}</dd>
            </div>
          ))}
        </dl>
      )
    }
  }
  return (
    <pre className="bg-code-bg text-code-fg max-h-64 overflow-auto rounded-md p-2 text-xs">
      {JSON.stringify(result, null, 2)}
    </pre>
  )
}

function StateCard({ tone, title, children }: { tone: 'ok' | 'err' | 'muted'; title: string; children: ReactNode }) {
  const cls = tone === 'ok' ? 'bg-ok-soft text-ok' : tone === 'err' ? 'bg-err-soft text-err' : 'bg-surface-2 text-muted'
  return (
    <div className={`rounded-md px-3 py-2.5 text-sm ${cls}`} role={tone === 'err' ? 'alert' : 'status'}>
      <div className="font-semibold">{title}</div>
      <div className="mt-0.5 text-xs">{children}</div>
    </div>
  )
}
