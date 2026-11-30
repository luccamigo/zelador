// Peças compartilhadas entre a lista de apps, o assistente e a página do app.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AppRoute, AppSummary, Deployment, DeploymentStatus, OpInput } from '@capataz/shared'
import { callOp, errorMessage, HttpError } from '../../lib/api'
import { formatDateTime, formatDuration, relativeTime, toMs } from '../../lib/format'
import { APP_READS } from '../../lib/queries'

// --- Status do deploy --------------------------------------------------------------

const STATUS: Record<DeploymentStatus, { label: string; cls: string; busy: boolean }> = {
  queued: { label: 'na fila', cls: 'bg-info-soft text-info', busy: true },
  building: { label: 'construindo', cls: 'bg-info-soft text-info', busy: true },
  starting: { label: 'iniciando', cls: 'bg-info-soft text-info', busy: true },
  healthy: { label: 'no ar', cls: 'bg-ok-soft text-ok', busy: false },
  failed: { label: 'falhou', cls: 'bg-err-soft text-err', busy: false },
}

export function isDeployBusy(status: DeploymentStatus): boolean {
  return STATUS[status].busy
}

export function DeploymentBadge({ status }: { status: DeploymentStatus }) {
  const s = STATUS[status]
  return (
    <span className={`badge ${s.cls}`}>
      {s.busy && <span className="inline-block h-1.5 w-1.5 rounded-full bg-current" aria-hidden />}
      {s.label}
    </span>
  )
}

const REASON: Record<Deployment['reason'], string> = {
  create: 'criação',
  redeploy: 'redeploy',
  env: 'variáveis',
  push: 'push (automático)',
}

export function reasonLabel(r: Deployment['reason']): string {
  return REASON[r]
}

/** "há 3 min · por ana" */
export function DeploymentMeta({ d }: { d: Deployment }) {
  const start = toMs(d.startedAt)
  const end = toMs(d.finishedAt)
  return (
    <span className="text-muted text-xs">
      <span title={formatDateTime(d.startedAt)}>{relativeTime(d.startedAt)}</span> · por {d.requestedBy}
      {start != null && end != null && <> · {formatDuration(end - start)}</>}
    </span>
  )
}

// --- Fonte -------------------------------------------------------------------------------

export const SOURCE_LABELS: Record<AppSummary['sourceType'], string> = {
  image: 'imagem',
  git: 'git',
  upload: 'pasta enviada',
  compose: 'compose próprio',
}

export function SourceBadge({ type, label }: { type: AppSummary['sourceType']; label?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="badge bg-surface-3 text-fg shrink-0">{SOURCE_LABELS[type]}</span>
      {label && (
        <span className="text-muted truncate font-mono text-xs" title={label}>
          {label}
        </span>
      )}
    </span>
  )
}

/** Os endereços do app mais os HTTPS do stack dele (o app e o stack têm o mesmo nome); HTTPS primeiro. */
export function withRoutes(urls: string[], routes: AppRoute[] | undefined, stack: string): string[] {
  const https = (routes ?? []).filter((r) => r.stack === stack).map((r) => r.url)
  return [...https, ...urls.filter((u) => !https.includes(u))]
}

export function UrlList({ urls }: { urls: string[] }) {
  if (!urls.length) return null
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
      {urls.map((u) => (
        <a
          key={u}
          href={u}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent truncate font-mono text-xs hover:underline"
        >
          {u.replace(/^https?:\/\//, '')} ↗
        </a>
      ))}
    </span>
  )
}

// --- Variáveis de ambiente ------------------------------------------------------------

export const SECRET_MASK = '••••••'
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

export type EnvInput = OpInput<'app.update_env'>['env'][number]

export interface EnvRow {
  id: number
  key: string
  value: string
  secret: boolean
  generate: boolean
  /** Valor atual guardado no servidor (veio mascarado); mandar a máscara mantém o valor. */
  masked: boolean
}

let envSeq = 0
export function newEnvRow(p: Partial<EnvRow> = {}): EnvRow {
  return { id: ++envSeq, key: '', value: '', secret: false, generate: false, masked: false, ...p }
}

export function envRowsFromSpec(env: EnvInput[]): EnvRow[] {
  return env.map((e) =>
    newEnvRow({
      key: e.key,
      value: e.value ?? '',
      secret: !!e.secret,
      generate: false,
      masked: e.value === SECRET_MASK || (!!e.generate && e.value === undefined),
    }),
  )
}

export function envRowsToSpec(rows: EnvRow[]): EnvInput[] {
  return rows
    .filter((r) => r.key.trim() !== '' || r.value !== '')
    .map((r) => {
      const key = r.key.trim()
      if (r.generate) return { key, generate: true, secret: r.secret }
      if (r.masked) return { key, value: SECRET_MASK, secret: r.secret }
      return { key, value: r.value, secret: r.secret }
    })
}

export function envErrors(rows: EnvRow[]): Map<number, string> {
  const errs = new Map<number, string>()
  const seen = new Map<string, number>()
  for (const r of rows) {
    const key = r.key.trim()
    if (!key && !r.value) continue
    if (!key) errs.set(r.id, 'Informe o nome.')
    else if (!ENV_KEY.test(key)) errs.set(r.id, 'Use letras, números e _ (sem começar com número).')
    else if (seen.has(key)) errs.set(r.id, 'Nome repetido.')
    else seen.set(key, r.id)
  }
  return errs
}

function Toggle({
  checked,
  onChange,
  label,
  disabled,
  title,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
  title?: string
}) {
  return (
    <label
      className={`flex items-center gap-1.5 text-xs whitespace-nowrap select-none ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
      title={title}
    >
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

export function EnvEditor({
  rows,
  onChange,
  readOnly = false,
}: {
  rows: EnvRow[]
  onChange: (rows: EnvRow[]) => void
  readOnly?: boolean
}) {
  const errs = envErrors(rows)
  const update = (id: number, patch: Partial<EnvRow>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const remove = (id: number) => onChange(rows.filter((r) => r.id !== id))

  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 && <div className="text-muted text-sm">Nenhuma variável.</div>}
      {rows.map((r) => {
        const err = errs.get(r.id)
        return (
          <div key={r.id} className="border-line flex flex-wrap items-start gap-2 rounded-md border p-2">
            <div className="w-full sm:w-48 sm:shrink-0">
              <input
                className="input font-mono"
                placeholder="NOME"
                value={r.key}
                disabled={readOnly}
                aria-label="Nome da variável"
                aria-invalid={!!err}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => update(r.id, { key: e.target.value })}
              />
              {err && <div className="text-err mt-0.5 text-xs">{err}</div>}
            </div>
            <div className="min-w-[12rem] flex-1">
              {r.generate ? (
                <div className="bg-surface-2 text-muted flex h-[2.1rem] items-center rounded-md px-2.5 text-xs italic">
                  {r.masked ? 'valor atual mantido' : 'gerado no servidor'}
                </div>
              ) : r.masked ? (
                <div className="bg-surface-2 flex h-[2.1rem] items-center gap-2 rounded-md px-2.5 text-xs">
                  <span className="font-mono">{SECRET_MASK}</span>
                  <span className="text-muted">valor atual mantido</span>
                  {!readOnly && (
                    <button
                      type="button"
                      className="btn btn-sm ml-auto"
                      onClick={() => update(r.id, { masked: false, value: '' })}
                    >
                      Substituir
                    </button>
                  )}
                </div>
              ) : (
                <input
                  className="input font-mono"
                  type={r.secret ? 'password' : 'text'}
                  placeholder="valor"
                  value={r.value}
                  disabled={readOnly}
                  aria-label={`Valor de ${r.key || 'variável'}`}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => update(r.id, { value: e.target.value })}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:h-[2.1rem]">
              <Toggle
                checked={r.secret}
                disabled={readOnly}
                label="segredo"
                title="Fica só no .env do servidor e volta mascarado"
                onChange={(v) => update(r.id, { secret: v })}
              />
              <Toggle
                checked={r.generate}
                disabled={readOnly}
                label="gerar automaticamente"
                title="O servidor gera um valor forte (senhas, chaves)"
                onChange={(v) =>
                  update(r.id, { generate: v, secret: v ? true : r.secret, masked: v ? false : r.masked })
                }
              />
              {!readOnly && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm ml-auto"
                  aria-label={`Remover ${r.key || 'variável'}`}
                  onClick={() => remove(r.id)}
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )
      })}
      {!readOnly && (
        <div>
          <button type="button" className="btn btn-sm" onClick={() => onChange([...rows, newEnvRow()])}>
            + Adicionar variável
          </button>
        </div>
      )}
    </div>
  )
}

// --- Log do deploy ----------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g

/** Acompanha um deploy: `deployment.log` a cada 1 s com o `offset` devolvido, até `done`. */
export function DeploymentLogViewer({ id }: { id: string }) {
  const qc = useQueryClient()
  const [log, setLog] = useState('')
  const [dep, setDep] = useState<Deployment | null>(null)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const box = useRef<HTMLPreElement>(null)
  const stick = useRef(true)

  useEffect(() => {
    let alive = true
    let offset = 0
    let timer: number | undefined
    const ctrl = new AbortController()
    setLog('')
    setDep(null)
    setDone(false)
    setError(null)
    stick.current = true

    const tick = async () => {
      try {
        const out = await callOp('deployment.log', { id, offset }, ctrl.signal)
        if (!alive) return
        offset = out.offset
        if (out.log) setLog((l) => l + out.log.replace(ANSI, ''))
        setDep(out.deployment)
        setError(null)
        if (out.done) {
          setDone(true)
          for (const op of APP_READS) void qc.invalidateQueries({ queryKey: ['op', op] })
          return
        }
      } catch (err) {
        if (!alive || ctrl.signal.aborted) return
        setError(err)
        if (err instanceof HttpError && (err.status === 404 || err.status === 403 || err.status === 400)) return
      }
      timer = window.setTimeout(() => void tick(), 1000)
    }
    void tick()
    return () => {
      alive = false
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [id, qc])

  useLayoutEffect(() => {
    const el = box.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [log])

  return (
    <div className="card flex min-w-0 flex-col overflow-hidden">
      <div className="bg-surface-2 border-line flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
        <span className="font-medium">Log do deploy</span>
        {dep && <DeploymentBadge status={dep.status} />}
        {dep && <DeploymentMeta d={dep} />}
        {dep?.imageTag && (
          <span className="text-muted truncate font-mono text-xs" title="Imagem gerada">
            {dep.imageTag}
          </span>
        )}
        {!done && !error && <span className="text-muted ml-auto text-xs">acompanhando…</span>}
      </div>
      {dep?.error && (
        <div
          className="bg-err-soft text-err border-line border-b px-3 py-2 text-xs break-words whitespace-pre-wrap"
          role="alert"
        >
          {dep.error}
        </div>
      )}
      {done && dep?.status === 'failed' && (
        <div className="text-muted border-line border-b px-3 py-1.5 text-xs">
          Se já existia uma versão no ar, ela continua rodando: um deploy que falha não muda nada.
        </div>
      )}
      {error != null && (
        <div className="bg-warn-soft text-warn border-line border-b px-3 py-1.5 text-xs">
          Não consegui ler o log: {errorMessage(error)}
        </div>
      )}
      <pre
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
        className="bg-code-bg text-code-fg h-[55vh] min-h-[240px] overflow-auto p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap"
        aria-live="off"
      >
        {log || (done ? '(sem saída)' : 'Aguardando saída…')}
      </pre>
    </div>
  )
}
