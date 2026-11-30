// "O que está errado?": checagens do servidor num clique, com o caminho e a correção segura.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { DiagCheck, OpName } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { useToast } from '../components/Toast'
import { callOp, errorMessage, isCancelled } from '../lib/api'
import { formatDuration, relativeTime } from '../lib/format'
import { useOp } from '../lib/queries'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'
import { InlineSpinner } from './stacks/DataTab'

const STATUS: Record<DiagCheck['status'], { label: string; tone: string; mark: string }> = {
  crit: { label: 'Grave', tone: 'bg-err-soft text-err', mark: '!' },
  warn: { label: 'Atenção', tone: 'bg-warn-soft text-warn', mark: '⚠' },
  unknown: { label: 'Sem dados', tone: 'bg-info-soft text-info', mark: '?' },
  ok: { label: 'OK', tone: 'bg-ok-soft text-ok', mark: '✓' },
}

const AREA: Record<DiagCheck['area'], string> = {
  disco: 'Disco',
  memoria: 'Memória',
  cpu: 'Processador',
  kernel: 'Kernel',
  servicos: 'Serviços',
  containers: 'Containers',
  rede: 'Rede',
  tempo: 'Relógio',
  backup: 'Backup',
  sistema: 'Sistema',
}

export function DiagnosisPage() {
  const q = useOp('diag.run', {}, { staleTime: 30_000, refetchOnWindowFocus: false })
  const problems = q.data?.checks.filter((c) => c.status !== 'ok') ?? []
  const fine = q.data?.checks.filter((c) => c.status === 'ok') ?? []
  return (
    <>
      <PageHeader
        title="Diagnóstico"
        subtitle="Uma checagem completa do servidor: disco, memória, kernel, serviços, containers, rede, relógio e backup. Os problemas vêm explicados, com o caminho para resolver."
        actions={
          <button className="btn btn-primary btn-sm" disabled={q.isFetching} onClick={() => void q.refetch()}>
            {q.isFetching ? 'Verificando…' : 'Verificar de novo'}
          </button>
        }
      />
      {q.isPending && <Spinner label="Verificando o servidor…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <div className="flex flex-col gap-4">
          <div className="card flex flex-wrap items-center gap-3 p-3 text-sm" role="status">
            {q.data.summary.crit + q.data.summary.warn === 0 ? (
              <strong className="text-ok">Nada errado agora.</strong>
            ) : (
              <strong>
                {q.data.summary.crit > 0 && <span className="text-err">{q.data.summary.crit} grave(s)</span>}
                {q.data.summary.crit > 0 && q.data.summary.warn > 0 && ' · '}
                {q.data.summary.warn > 0 && <span className="text-warn">{q.data.summary.warn} para atenção</span>}
              </strong>
            )}
            <span className="text-muted text-xs">
              {q.data.summary.ok} ok · verificado {relativeTime(q.data.at)} em {formatDuration(q.data.durationMs)}
            </span>
            {q.isFetching && <InlineSpinner />}
          </div>
          {problems.length > 0 ? (
            <ul className="card divide-line divide-y overflow-hidden" aria-label="Problemas encontrados">
              {problems.map((c) => (
                <CheckRow key={c.id} c={c} />
              ))}
            </ul>
          ) : (
            <Empty>Nenhum problema encontrado.</Empty>
          )}
          {fine.length > 0 && (
            <details className="card overflow-hidden">
              <summary className="cursor-pointer px-3 py-2 text-sm font-semibold">Tudo certo ({fine.length})</summary>
              <ul className="divide-line divide-y" aria-label="Checagens sem problema">
                {fine.map((c) => (
                  <CheckRow key={c.id} c={c} />
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  )
}

function CheckRow({ c }: { c: DiagCheck }) {
  const s = STATUS[c.status]
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-2.5 text-sm">
      <span className={`badge ${s.tone} shrink-0`} title={s.label} aria-label={s.label}>
        {s.mark}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <strong>{c.title}</strong>
          <span className="text-faint text-xs">{AREA[c.area]}</span>
        </div>
        <div className="text-muted text-xs break-words">{c.detail}</div>
        {c.hint && <div className="mt-1 text-xs">{c.hint}</div>}
      </div>
      {(c.link || c.fix) && (
        <div className="flex flex-wrap gap-1.5">
          {c.fix && <FixButton fix={c.fix} />}
          {c.link && (
            <Link className="btn btn-sm" to={c.link}>
              Abrir
            </Link>
          )}
        </div>
      )}
    </li>
  )
}

function FixButton({ fix }: { fix: NonNullable<DiagCheck['fix']> }): ReactNode {
  const { can } = useAuth()
  const toast = useToast()
  const qc = useQueryClient()
  const [doneOnce, setDone] = useState(false)
  const m = useMutation({
    // A correção é uma operação comum do catálogo: mesma política e mesma confirmação do resto do painel.
    mutationFn: () => callOp(fix.op as OpName, fix.input as never),
    onSuccess: () => {
      setDone(true)
      toast.push({ kind: 'ok', text: `${fix.label}: feito.` })
      void qc.invalidateQueries({ queryKey: ['op', 'diag.run'] })
    },
    onError: (err) => {
      if (!isCancelled(err)) toast.push({ kind: 'err', text: `${fix.label}: ${errorMessage(err)}` })
    },
  })
  if (!can('system.write')) return null
  return (
    <button className="btn btn-sm btn-primary" disabled={m.isPending || doneOnce} onClick={() => m.mutate()}>
      {m.isPending ? 'Fazendo…' : doneOnce ? 'Feito' : fix.label}
    </button>
  )
}
