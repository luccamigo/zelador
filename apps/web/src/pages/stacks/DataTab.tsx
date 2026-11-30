// Aba Dados do stack: o que entra na cópia dos dados (antes de atualizar ou agora), as cópias guardadas e a restauração.
import { useState } from 'react'
import type { SnapshotInfo, SnapshotPlan, StackDetail } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { errorMessage } from '../../lib/api'
import { formatBytes, formatDateTime, relativeTime } from '../../lib/format'
import { SNAPSHOT_READS, STACK_READS, useOp, useOpMutation } from '../../lib/queries'
import { Empty, ErrorBox, Spinner } from '../../components/ui'

/** `path` está dentro de `dir` (ou é ele). */
function under(path: string, dir: string): boolean {
  const d = dir.replace(/\/+$/, '')
  return path === d || path.startsWith(`${d}/`)
}

/**
 * As pastas extras que já estão na cópia: incluídas que não ficam dentro da pasta do stack.
 * O core não devolve a lista gravada; ela é deduzida do plano (o que importa é o que está montado).
 */
export function extraIncludes(plan: SnapshotPlan, d: Pick<StackDetail, 'dir' | 'projectDirectory'>): string[] {
  // O core devolve a lista salva (inclusive pasta-mãe ou caminho que não está montado); a dedução é só para servidor antigo.
  if (plan.extraPaths?.length) return plan.extraPaths
  return plan.included
    .filter((i) => i.kind === 'bind' && !under(i.source, d.dir) && !under(i.source, d.projectDirectory))
    .map((i) => i.source)
}

/** Por que a cópia antes de atualizar não vai dar certo (o core recusaria e a atualização falharia). */
export function planProblem(plan: SnapshotPlan): string | null {
  if (!plan.included.length) return 'este stack não tem volumes nem pastas próprias, então não há dados para copiar'
  if (plan.totalBytes > plan.maxBytes)
    return `os dados (${formatBytes(plan.totalBytes)}) passam do limite por cópia (${formatBytes(plan.maxBytes)})`
  if (plan.freeBytes !== null && plan.totalBytes * 1.1 > plan.freeBytes)
    return `falta espaço: precisa de ~${formatBytes(plan.totalBytes)}, livre ${formatBytes(plan.freeBytes)}`
  return null
}

/** Escolha "copiar os dados antes" de uma atualização: ligada por padrão, desligada sozinha quando não dá para copiar. */
export function useSnapshotChoice(stack: string | null) {
  const plan = useOp('stack.snapshot_plan', { name: stack ?? '' }, { enabled: !!stack, staleTime: 60_000 })
  const [want, setWant] = useState(true)
  const blocked = plan.data ? planProblem(plan.data) : null
  return { plan, want, setWant, blocked, snapshot: want && !blocked }
}

export function SnapshotOption({ choice }: { choice: ReturnType<typeof useSnapshotChoice> }) {
  const { plan, want, setWant, blocked } = choice
  return (
    <div className="border-line flex flex-col gap-1 rounded-md border px-3 py-2">
      <label className="flex items-start gap-2 text-sm font-medium">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={want && !blocked}
          disabled={!!blocked}
          onChange={(e) => setWant(e.target.checked)}
        />
        Copiar os dados antes (recomendado)
      </label>
      <div className="text-muted pl-6 text-xs">
        {plan.isPending ? (
          <span className="inline-flex items-center gap-1.5">
            <InlineSpinner /> Calculando o tamanho da cópia…
          </span>
        ) : plan.isError ? (
          <span className="text-warn">Não deu para calcular o tamanho ({errorMessage(plan.error)}).</span>
        ) : blocked ? (
          <span className="text-warn">Sem cópia: {blocked}. A atualização segue só com a volta da imagem.</span>
        ) : (
          <>
            Cerca de <strong className="text-fg tabular-nums">{formatBytes(plan.data.totalBytes)}</strong> em{' '}
            {plan.data.included.length} {plan.data.included.length === 1 ? 'pasta/volume' : 'pastas/volumes'}. O app
            para enquanto copia e volta em seguida.{' '}
            {want
              ? 'Se a versão nova não ficar saudável, voltam a imagem e os dados de antes.'
              : 'Sem a cópia, uma falha volta só a imagem: o banco migrado fica.'}
          </>
        )}
      </div>
    </div>
  )
}

export const REASON_LABELS: Record<string, string> = { manual: 'manual (Copiar agora)' }

export function InlineSpinner() {
  return (
    <span
      className="border-line border-t-accent inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2"
      aria-hidden
    />
  )
}

export function DataTab({ d, canWrite }: { d: StackDetail; canWrite: boolean }) {
  const { role } = useAuth()
  const isAdmin = role === 'admin'
  const plan = useOp('stack.snapshot_plan', { name: d.name }, { staleTime: 60_000 })
  const snaps = useOp('stack.snapshots', { name: d.name })
  const invalidate = [...SNAPSHOT_READS, 'containers.list' as const, 'stack.read' as const]

  const create = useOpMutation('stack.snapshot_create', {
    success: (out) => `Dados de ${d.name} copiados (${formatBytes(out.totalBytes)}).`,
    errorPrefix: () => 'Copiar os dados',
    invalidate,
  })
  const restore = useOpMutation('stack.snapshot_restore', {
    success: (out) => `Dados de ${d.name} restaurados da cópia de ${formatDateTime(out.createdAt)}.`,
    errorPrefix: () => 'Restaurar',
    invalidate: [...invalidate, ...STACK_READS],
  })
  const remove = useOpMutation('stack.snapshot_delete', {
    success: () => 'Cópia apagada.',
    errorPrefix: () => 'Apagar a cópia',
    invalidate,
  })
  const include = useOpMutation('stack.snapshot_include', {
    success: () => 'Pastas da cópia atualizadas.',
    errorPrefix: () => 'Incluir na cópia',
    invalidate: [...SNAPSHOT_READS, 'stack.read'],
  })

  const busy = create.isPending || restore.isPending
  const noPerm = canWrite ? undefined : 'Você não tem permissão para editar stacks'

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted text-sm">
        Enquanto copia, o app fica parado (alguns segundos a minutos) e volta sozinho no fim: assim o banco de dados sai
        inteiro, sem uma escrita pela metade.
      </p>

      <section aria-labelledby="data-plan" className="flex flex-col gap-2">
        <h2 id="data-plan" className="text-muted text-xs font-semibold ">
          O que entra na cópia
        </h2>
        {plan.isPending && <Spinner label="Medindo as pastas do stack…" />}
        {plan.isError && <ErrorBox error={plan.error} onRetry={() => void plan.refetch()} />}
        {plan.data && (
          <PlanView
            plan={plan.data}
            d={d}
            canWrite={canWrite}
            including={include.isPending ? (include.variables?.paths ?? null) : null}
            onInclude={(paths) => include.mutate({ name: d.name, paths })}
          />
        )}
      </section>

      <section aria-labelledby="data-copies" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="data-copies" className="text-muted text-xs font-semibold ">
            Cópias guardadas
          </h2>
          <button
            className="btn btn-primary btn-sm"
            disabled={!canWrite || busy || (plan.data ? plan.data.included.length === 0 : false)}
            title={noPerm}
            onClick={() => create.mutate({ name: d.name })}
          >
            {create.isPending ? 'Copiando…' : 'Copiar agora'}
          </button>
        </div>
        {create.isPending && (
          <div className="card text-muted flex items-center gap-2 p-3 text-xs" role="status">
            <InlineSpinner />
            Parando {d.name}, copiando os dados e subindo de novo. Pode levar alguns minutos; não feche esta página.
          </div>
        )}
        {restore.isPending && (
          <div className="card text-muted flex items-center gap-2 p-3 text-xs" role="status">
            <InlineSpinner />
            Parando {d.name}, colocando os dados da cópia no lugar e subindo de novo…
          </div>
        )}
        {snaps.isPending && <Spinner />}
        {snaps.isError && <ErrorBox error={snaps.error} onRetry={() => void snaps.refetch()} />}
        {snaps.data && snaps.data.length === 0 && (
          <Empty>Nenhuma cópia ainda. Atualizar pelo painel copia antes; ou use “Copiar agora”.</Empty>
        )}
        {snaps.data && snaps.data.length > 0 && (
          <ul className="card divide-line divide-y overflow-hidden" aria-label="Cópias dos dados">
            {snaps.data.map((s) => (
              <SnapshotRow
                key={s.id}
                s={s}
                isAdmin={isAdmin}
                disabled={busy || remove.isPending}
                restoring={restore.isPending && restore.variables?.id === s.id}
                onRestore={() => restore.mutate({ name: d.name, id: s.id })}
                onDelete={() => remove.mutate({ name: d.name, id: s.id })}
              />
            ))}
          </ul>
        )}
        <p className="text-muted text-xs">
          O Zelador guarda as 3 cópias mais recentes de cada stack. Restaurar e apagar são só para Admin e pedem
          confirmação.
        </p>
      </section>
    </div>
  )
}

interface PlanProps {
  plan: SnapshotPlan
  d: StackDetail
  canWrite: boolean
  /** Lista sendo gravada agora (para marcar o checkbox enquanto salva). */
  including: string[] | null
  onInclude: (paths: string[]) => void
}

function PlanView({ plan, d, canWrite, including, onInclude }: PlanProps) {
  const extras = extraIncludes(plan, d)
  const current = including ?? extras
  const tooBig = plan.totalBytes > plan.maxBytes
  const noRoom = plan.freeBytes !== null && plan.totalBytes * 1.1 > plan.freeBytes

  return (
    <div className="flex flex-col gap-3">
      {plan.included.length === 0 ? (
        <div className="card bg-warn-soft text-warn p-3 text-sm">
          Nenhum volume ou pasta do stack para copiar. Se os dados ficam em outra pasta, marque “incluir na cópia”
          abaixo.
        </div>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Entram na cópia">
          {plan.included.map((i) => (
            <li key={i.source} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="bg-ok inline-block h-2 w-2 shrink-0 rounded-full" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="font-mono text-xs break-all">{i.source}</span>
                <span className="text-muted mx-1.5">→</span>
                <span className="font-mono text-xs break-all">{i.destination}</span>
                <span className="text-muted ml-1.5 text-xs">
                  ({i.kind === 'volume' ? 'volume' : 'pasta'} em {i.container})
                </span>
              </span>
              <span className="text-muted shrink-0 text-xs tabular-nums">{formatBytes(i.bytes)}</span>
              {canWrite && extras.includes(i.source) && (
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={including !== null}
                  onClick={() => onInclude(current.filter((p) => p !== i.source))}
                >
                  Tirar da cópia
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Tamanho da cópia">
        <span>
          Estimado: <strong className="tabular-nums">{formatBytes(plan.totalBytes)}</strong>
        </span>
        <span className="text-muted">
          Livre no disco das cópias: <span className="tabular-nums">{formatBytes(plan.freeBytes)}</span>
        </span>
        <span className="text-muted">
          Limite por cópia: <span className="tabular-nums">{formatBytes(plan.maxBytes)}</span>
        </span>
      </div>
      {(tooBig || noRoom) && (
        <div className="bg-err-soft text-err rounded-md px-3 py-2 text-xs" role="alert">
          {tooBig
            ? 'Os dados passam do limite por cópia: a cópia antes de atualizar vai falhar. Tire pastas grandes da cópia ou atualize sem copiar (com backup em dia).'
            : 'Não há espaço livre para esta cópia. Libere espaço (veja a página Espaço) antes de atualizar com cópia.'}
        </div>
      )}

      {plan.excluded.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-muted text-xs font-semibold">Ficam de fora</div>
          <ul className="card divide-line divide-y overflow-hidden" aria-label="Ficam de fora da cópia">
            {plan.excluded.map((e) => {
              const system = e.why === 'sistema'
              const checked = current.includes(e.source)
              return (
                <li key={e.source} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <span className="bg-faint inline-block h-2 w-2 shrink-0 rounded-full" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="font-mono text-xs break-all">{e.source}</span>
                    <span className="text-muted mx-1.5">→</span>
                    <span className="font-mono text-xs break-all">{e.destination}</span>
                    <span className="text-muted block text-xs">
                      {system ? 'arquivo do sistema: nunca entra' : e.why}
                    </span>
                  </span>
                  {!system && canWrite && (
                    <label className="flex shrink-0 items-center gap-1.5 text-xs">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={including !== null}
                        onChange={(ev) =>
                          onInclude(ev.target.checked ? [...current, e.source] : current.filter((p) => p !== e.source))
                        }
                      />
                      incluir na cópia
                    </label>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

interface RowProps {
  s: SnapshotInfo
  isAdmin: boolean
  disabled: boolean
  restoring: boolean
  onRestore: () => void
  onDelete: () => void
}

function SnapshotRow({ s, isAdmin, disabled, restoring, onRestore, onDelete }: RowProps) {
  const [open, setOpen] = useState(false)
  const adminOnly = isAdmin ? undefined : 'Só Admin restaura ou apaga cópias'
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="font-medium" title={formatDateTime(s.createdAt)}>
            {formatDateTime(s.createdAt)}
          </span>
          <span className="text-muted text-xs">({relativeTime(s.createdAt)})</span>
          <span className="badge font-mono tabular-nums">{formatBytes(s.totalBytes)}</span>
        </div>
        <div className="text-muted text-xs break-words">
          {REASON_LABELS[s.reason] ?? s.reason} · por {s.by} ·{' '}
          <button
            className="hover:text-fg underline underline-offset-2"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
          >
            {s.items.length} {s.items.length === 1 ? 'item' : 'itens'}
          </button>
        </div>
        {open && (
          <ul className="text-muted mt-1 flex flex-col gap-0.5 font-mono text-xs">
            {s.items.map((i) => (
              <li key={i.file} className="break-all">
                {i.source} → {i.destination} ({formatBytes(i.bytes)})
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          className="btn btn-sm"
          disabled={!isAdmin || disabled}
          title={adminOnly ?? 'Apaga os dados atuais e põe esta cópia no lugar'}
          onClick={onRestore}
        >
          {restoring ? 'Restaurando…' : 'Restaurar'}
        </button>
        <button className="btn btn-ghost btn-sm" disabled={!isAdmin || disabled} title={adminOnly} onClick={onDelete}>
          Apagar
        </button>
      </div>
    </li>
  )
}
