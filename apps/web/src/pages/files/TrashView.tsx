import { useAuth } from '../../auth/AuthContext'
import { formatBytes, formatDateTime, relativeTime } from '../../lib/format'
import { FILE_READS, useOp, useOpMutation } from '../../lib/queries'
import { Empty, ErrorBox, Spinner, TableWrap } from '../../components/ui'

export function TrashView({
  root,
  rootLabel,
  canWrite,
  onBack,
}: {
  root: string
  rootLabel: string
  canWrite: boolean
  onBack: () => void
}) {
  const { can } = useAuth()
  const q = useOp('files.trash_list', { root }, { refetchInterval: 30_000 })
  const restore = useOpMutation('files.restore', {
    success: () => 'Item restaurado.',
    errorPrefix: () => 'Restaurar',
    invalidate: FILE_READS,
  })
  const empty = useOpMutation('files.trash_empty', {
    success: (out) =>
      `Lixeira esvaziada: ${out.removed} ${out.removed === 1 ? 'item' : 'itens'}, ${formatBytes(out.freedBytes)} liberados.`,
    errorPrefix: () => 'Esvaziar lixeira',
    invalidate: FILE_READS,
  })
  const items = q.data ? [...q.data].sort((a, b) => b.deletedAt - a.deletedAt) : []
  const total = items.reduce((s, i) => s + i.sizeBytes, 0)

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-sm" onClick={onBack}>
          ← Voltar aos arquivos
        </button>
        <h2 className="text-base font-semibold">Lixeira de {rootLabel}</h2>
        {items.length > 0 && (
          <span className="text-muted text-xs">
            {items.length} {items.length === 1 ? 'item' : 'itens'} · {formatBytes(total)}
          </span>
        )}
        {can('system.write') && (
          <button
            className="btn btn-danger btn-sm ml-auto"
            disabled={!items.length || empty.isPending}
            onClick={() => empty.mutate({ root })}
          >
            {empty.isPending ? 'Esvaziando…' : 'Esvaziar lixeira'}
          </button>
        )}
      </div>
      <div className="text-muted text-xs">Itens ficam 7 dias na lixeira e depois são apagados de vez.</div>
      {q.isPending && <Spinner label="Carregando lixeira…" />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && !items.length && <Empty>A lixeira está vazia.</Empty>}
      {items.length > 0 && (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Caminho original</th>
                <th scope="col" className="text-right">
                  Tamanho
                </th>
                <th scope="col" className="hidden md:table-cell">
                  Apagado por
                </th>
                <th scope="col">Quando</th>
                <th scope="col" className="hidden sm:table-cell">
                  Expira
                </th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="font-mono text-xs break-all">/{i.originalPath}</td>
                  <td className="text-right whitespace-nowrap tabular-nums">{formatBytes(i.sizeBytes)}</td>
                  <td className="hidden md:table-cell">{i.deletedBy}</td>
                  <td className="whitespace-nowrap" title={formatDateTime(i.deletedAt)}>
                    {relativeTime(i.deletedAt)}
                  </td>
                  <td className="hidden whitespace-nowrap sm:table-cell" title={formatDateTime(i.expiresAt)}>
                    {relativeTime(i.expiresAt)}
                  </td>
                  <td className="text-right">
                    <button
                      className="btn btn-sm"
                      disabled={!canWrite || restore.isPending}
                      title={canWrite ? undefined : 'Sem permissão de escrita nesta raiz'}
                      onClick={() => restore.mutate({ id: i.id })}
                    >
                      {restore.isPending && restore.variables?.id === i.id ? 'Restaurando…' : 'Restaurar'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  )
}
