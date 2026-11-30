// Aba Endereços do stack: https://<nome>.<domínio> apontando para uma porta do servidor.
import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AppRoute, StackDetail } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { callOp, errorMessage, isCancelled } from '../../lib/api'
import { useAppRoutes, useOp } from '../../lib/queries'
import { useToast } from '../../components/Toast'
import { Empty, ErrorBox, Spinner } from '../../components/ui'

/** As mesmas regras do core: letras minúsculas, números e hífen; alguns nomes são do painel. */
export const ROUTE_LABEL = /^[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/
export const RESERVED_LABELS = ['capataz', 'painel', 'www', 'api', 'localhost']

export function routeNameProblem(name: string): string | null {
  if (!name) return null
  if (!ROUTE_LABEL.test(name)) return 'Use letras minúsculas, números e hífen (sem hífen no começo ou no fim).'
  if (RESERVED_LABELS.includes(name)) return `“${name}” é reservado para o painel.`
  return null
}

/** Nome sugerido a partir do stack: minúsculo, só letras/números/hífen. */
function suggestName(stack: string): string {
  return stack
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42)
}

export function RoutesTab({ d, canWrite }: { d: StackDetail; canWrite: boolean }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const q = useAppRoutes()
  const containers = useOp('containers.list', { all: true }, { enabled: can('containers.read'), staleTime: 10_000 })

  const mine = q.data?.routes.filter((r) => r.stack === d.name) ?? []
  const taken = new Set(q.data?.routes.map((r) => r.host) ?? [])
  const firstName = suggestName(d.name)
  const [name, setName] = useState<string | null>(null)
  const [port, setPort] = useState('')
  const host = name ?? (taken.has(firstName) || RESERVED_LABELS.includes(firstName) ? '' : firstName)

  // Portas publicadas pelos containers do stack (host network não lista: digite a porta à mão).
  const published = new Map<number, { container: string; ip: string; privatePort: number }>()
  for (const c of containers.data ?? []) {
    if (c.stack !== d.project) continue
    for (const p of c.ports)
      if (p.publicPort && !published.has(p.publicPort))
        published.set(p.publicPort, { container: c.name, ip: p.ip, privatePort: p.privatePort })
  }
  const suggestions = [...published].sort((a, b) => a[0] - b[0])

  const save = useMutation<
    AppRoute[],
    Error,
    { routes: { host: string; port: number }[]; added?: string; removed?: string }
  >({
    mutationFn: ({ routes }) => callOp('stack.set_routes', { name: d.name, routes }),
    onSuccess: (out, v) => {
      if (v.added) {
        const r = out.find((x) => x.host === v.added)
        toast.push({ kind: 'ok', text: `Endereço ${r?.url ?? v.added} pronto.` })
        setName(null)
        setPort('')
      } else if (v.removed) toast.push({ kind: 'ok', text: `Endereço ${v.removed} removido.` })
    },
    onSettled: (_out, err) => {
      if (!isCancelled(err)) void qc.invalidateQueries({ queryKey: ['op', 'routes.list'] })
      void qc.invalidateQueries({ queryKey: ['op', 'stack.read'] })
    },
  })

  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const { enabled, domain } = q.data

  const current = mine.map((r) => ({ host: r.host, port: r.port }))
  const portNum = Number(port)
  const portOk = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535
  const nameProblem =
    routeNameProblem(host) ??
    (mine.some((r) => r.host === host) || taken.has(host) ? `${host}.${domain} já está em uso.` : null)
  const canAdd = enabled && canWrite && !!host && !nameProblem && portOk && !save.isPending && mine.length < 10

  const add = () => {
    if (!canAdd) return
    save.mutate({ routes: [...current, { host, port: portNum }], added: host })
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted text-sm">
        Cada endereço vira <span className="font-mono">https://&lt;nome&gt;.{domain ?? '…'}</span>, com certificado da
        CA interna do Zelador.{' '}
        <Link to="/routes" className="text-fg underline underline-offset-2">
          Como confiar no certificado
        </Link>
        .
      </p>

      {!enabled && (
        <div className="card bg-warn-soft text-warn p-3 text-sm">
          Endereços HTTPS estão desligados neste servidor (falta o domínio dos apps ou a pasta do Caddy na configuração
          do Zelador).
        </div>
      )}

      <section aria-labelledby="routes-current" className="flex flex-col gap-2">
        <h2 id="routes-current" className="text-muted text-xs font-semibold ">
          Endereços de {d.name}
        </h2>
        {mine.length === 0 ? (
          <Empty>Nenhum endereço ainda.</Empty>
        ) : (
          <ul className="card divide-line divide-y overflow-hidden" aria-label={`Endereços de ${d.name}`}>
            {mine.map((r) => (
              <li key={r.host} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <a
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent min-w-0 flex-1 font-mono break-all hover:underline"
                >
                  {r.url}
                </a>
                <span className="text-muted shrink-0 text-xs">
                  → porta <span className="font-mono">{r.port}</span>
                </span>
                {canWrite && (
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={save.isPending}
                    onClick={() => save.mutate({ routes: current.filter((x) => x.host !== r.host), removed: r.url })}
                  >
                    Remover
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canWrite && enabled && (
        <section aria-labelledby="routes-add" className="card flex flex-col gap-3 p-3">
          <h2 id="routes-add" className="font-semibold">
            Novo endereço
          </h2>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault()
              add()
            }}
          >
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1 basis-48">
                <label className="label" htmlFor="route-name">
                  Nome
                </label>
                <input
                  id="route-name"
                  className="input font-mono"
                  value={host}
                  onChange={(e) => setName(e.target.value.trim().toLowerCase())}
                  maxLength={42}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={!!nameProblem}
                />
              </div>
              <div className="w-32">
                <label className="label" htmlFor="route-port">
                  Porta
                </label>
                <input
                  id="route-port"
                  className="input font-mono"
                  inputMode="numeric"
                  list="route-ports"
                  value={port}
                  onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  placeholder={suggestions[0] ? String(suggestions[0][0]) : '8080'}
                  autoComplete="off"
                />
                <datalist id="route-ports">
                  {suggestions.map(([p, s]) => (
                    <option key={p} value={p}>
                      {s.container}
                    </option>
                  ))}
                </datalist>
              </div>
              <button type="submit" className="btn btn-primary" disabled={!canAdd}>
                {save.isPending && save.variables?.added ? 'Testando a porta…' : 'Adicionar'}
              </button>
            </div>
            {suggestions.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">Portas publicadas do stack:</span>
                {suggestions.map(([p, s]) => (
                  <button
                    key={p}
                    type="button"
                    className={`btn btn-sm font-mono ${port === String(p) ? 'btn-primary' : ''}`}
                    onClick={() => setPort(String(p))}
                    title={`${s.container}: ${s.ip || '0.0.0.0'}:${p} → ${s.privatePort}`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
            <div className="text-muted text-xs">
              {host && !nameProblem ? (
                <>
                  Vai ficar{' '}
                  <span className="text-fg font-mono break-all">
                    https://{host}.{domain}
                  </span>
                  {portOk ? <> → porta {portNum} do servidor.</> : '.'}
                </>
              ) : (
                (nameProblem ?? 'Escolha um nome curto, como o do app.')
              )}{' '}
              Apps em rede do host não listam portas: digite a porta em que o app escuta. O Zelador testa se ela
              responde antes de gravar.
            </div>
            {save.isError && !isCancelled(save.error) && (
              <div
                className="border-err/40 bg-err-soft text-err rounded-md border px-3 py-2 text-sm break-words"
                role="alert"
              >
                {errorMessage(save.error)}
              </div>
            )}
          </form>
        </section>
      )}
    </div>
  )
}
