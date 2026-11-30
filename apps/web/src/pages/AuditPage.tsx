import { useInfiniteQuery } from '@tanstack/react-query'
import { OPS, type AuditEvent } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { api } from '../lib/api'
import { formatDateTime, formatDuration, relativeTime } from '../lib/format'
import { DecisionBadge, Empty, ErrorBox, PageHeader, Spinner, TableWrap } from '../components/ui'

const PAGE = 50

const CHANNEL_LABELS: Record<string, string> = { ui: 'UI', mcp: 'MCP', system: 'sistema' }

function opTitle(op: string): string {
  return Object.hasOwn(OPS, op) ? OPS[op as keyof typeof OPS].title : op
}

export function AuditPage() {
  const { canPanel: can } = useAuth()
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam, signal }) =>
      api<AuditEvent[]>(`/api/audit?limit=${PAGE}${pageParam != null ? `&before=${pageParam}` : ''}`, { signal }),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => (last.length < PAGE ? null : (last.at(-1)?.id ?? null)),
  })

  const events = q.data?.pages.flat() ?? []

  return (
    <>
      <PageHeader
        title="Auditoria"
        subtitle={can('audit.read.all') ? 'Todas as operações, de todos os usuários.' : 'Somente as suas operações.'}
        actions={
          <button className="btn btn-sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
            {q.isFetching && !q.isFetchingNextPage ? 'Atualizando…' : 'Atualizar'}
          </button>
        }
      />
      {q.isPending && <Spinner />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.isSuccess && events.length === 0 && <Empty>Nenhum evento registrado.</Empty>}
      {events.length > 0 && (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Quando</th>
                <th scope="col">Usuário</th>
                <th scope="col">Canal</th>
                <th scope="col">Operação</th>
                <th scope="col">Alvo</th>
                <th scope="col">Decisão</th>
                <th scope="col">Erro</th>
                <th scope="col" className="text-right">
                  Duração
                </th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap" title={formatDateTime(e.ts)}>
                    <div className="tabular-nums">{formatDateTime(e.ts)}</div>
                    <div className="text-muted text-[11px]">{relativeTime(e.ts)}</div>
                  </td>
                  <td className="font-medium">{e.username ?? <span className="text-muted">—</span>}</td>
                  <td>
                    <span className="badge">{CHANNEL_LABELS[e.channel] ?? e.channel}</span>
                  </td>
                  <td>
                    <div>{opTitle(e.operation)}</div>
                    <div className="text-muted font-mono text-[11px]">{e.operation}</div>
                  </td>
                  <td className="font-mono text-xs break-all">{e.target ?? <span className="text-muted">—</span>}</td>
                  <td>
                    <DecisionBadge decision={e.decision} />
                  </td>
                  <td className="text-err max-w-xs text-xs break-words">{e.error ?? ''}</td>
                  <td className="text-muted text-right whitespace-nowrap tabular-nums">
                    {formatDuration(e.durationMs)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {q.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <button className="btn" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
            {q.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}
          </button>
        </div>
      )}
    </>
  )
}
