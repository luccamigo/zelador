import { useSearchParams } from 'react-router'
import { useAuth } from '../auth/AuthContext'
import { useOp, useOpMutation } from '../lib/queries'
import { formatBytes, formatDateTime, relativeTime, shortId } from '../lib/format'
import { Empty, ErrorBox, PageHeader, Spinner, TableWrap, Tabs, type TabDef } from '../components/ui'

type TabId = 'images' | 'volumes' | 'networks'
const TABS: TabDef<TabId>[] = [
  { id: 'images', label: 'Imagens' },
  { id: 'volumes', label: 'Volumes' },
  { id: 'networks', label: 'Redes' },
]

export function SystemPage() {
  const [params, setParams] = useSearchParams()
  const embedded = params.get('tab') === 'docker'
  const raw = embedded
    ? { imagens: 'images', volumes: 'volumes', redes: 'networks' }[params.get('sub') ?? 'imagens']
    : params.get('tab')
  const tab: TabId = raw === 'volumes' || raw === 'networks' ? raw : 'images'
  return (
    <>
      <PageHeader title="Sistema" subtitle="Imagens, volumes e redes do Docker neste servidor." />
      <Tabs
        tabs={TABS}
        value={tab}
        onChange={(t) =>
          setParams(
            (p) => {
              const n = new URLSearchParams(p)
              n.set(
                embedded ? 'sub' : 'tab',
                embedded ? { images: 'imagens', volumes: 'volumes', networks: 'redes' }[t] : t,
              )
              return n
            },
            { replace: true },
          )
        }
      />
      {tab === 'images' && <ImagesTable />}
      {tab === 'volumes' && <VolumesTable />}
      {tab === 'networks' && <NetworksTable />}
    </>
  )
}

function PruneImagesButton() {
  const prune = useOpMutation('images.prune', {
    success: (out) =>
      `${out.removed} ${out.removed === 1 ? 'imagem removida' : 'imagens removidas'}, ${formatBytes(out.reclaimedBytes)} liberados.`,
    invalidate: ['images.list', 'host.info'],
  })
  return (
    <button
      className="btn btn-sm"
      disabled={prune.isPending}
      onClick={() => prune.mutate({})}
      title="Remove imagens sem tag e sem container (dangling)"
    >
      {prune.isPending ? 'Limpando…' : 'Limpar imagens sem uso'}
    </button>
  )
}

function ImagesTable() {
  const { can } = useAuth()
  const q = useOp('images.list', {}, { refetchInterval: 30_000 })
  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const rows = [...q.data].sort((a, b) => b.sizeBytes - a.sizeBytes)
  const total = rows.reduce((acc, i) => acc + i.sizeBytes, 0)
  if (!rows.length) return <Empty>Nenhuma imagem.</Empty>
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-muted text-xs">
          {rows.length} imagens · {formatBytes(total)} · {rows.filter((i) => i.containers === 0).length} sem uso
        </div>
        {can('system.write') && <PruneImagesButton />}
      </div>
      <TableWrap>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Tags</th>
              <th scope="col">ID</th>
              <th scope="col" className="text-right">
                Tamanho
              </th>
              <th scope="col">Criada</th>
              <th scope="col" className="text-right">
                Em uso por
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((img) => (
              <tr key={img.id}>
                <td className="font-mono text-xs">
                  {img.tags.length ? (
                    <div className="flex flex-col gap-0.5">
                      {img.tags.map((t) => (
                        <span key={t} className="break-all">
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">&lt;sem tag&gt;</span>
                  )}
                </td>
                <td className="text-muted font-mono text-xs">{shortId(img.id)}</td>
                <td className="text-right tabular-nums">{formatBytes(img.sizeBytes)}</td>
                <td className="whitespace-nowrap" title={formatDateTime(img.createdAt)}>
                  {relativeTime(img.createdAt)}
                </td>
                <td className="text-right">
                  {img.containers > 0 ? (
                    <span className="badge bg-ok-soft text-ok">
                      {img.containers} {img.containers === 1 ? 'container' : 'containers'}
                    </span>
                  ) : (
                    <span className="text-muted text-xs">sem uso</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </>
  )
}

function VolumesTable() {
  const q = useOp('volumes.list', {}, { refetchInterval: 30_000 })
  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const rows = [...q.data].sort((a, b) => Number(a.anonymous) - Number(b.anonymous) || a.name.localeCompare(b.name))
  if (!rows.length) return <Empty>Nenhum volume.</Empty>
  return (
    <TableWrap>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Nome</th>
            <th scope="col">Driver</th>
            <th scope="col">Criado</th>
            <th scope="col">Usado por</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((v) => (
            <tr key={v.name}>
              <td>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs break-all" title={v.mountpoint}>
                    {v.anonymous ? shortId(v.name) : v.name}
                  </span>
                  {v.anonymous && <span className="badge">anônimo</span>}
                </div>
              </td>
              <td className="text-muted">{v.driver}</td>
              <td className="whitespace-nowrap" title={formatDateTime(v.createdAt)}>
                {relativeTime(v.createdAt)}
              </td>
              <td>
                {v.usedBy.length ? (
                  <div className="flex flex-wrap gap-1">
                    {v.usedBy.map((c) => (
                      <span key={c} className="badge bg-surface-3 text-fg font-mono">
                        {c}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-muted text-xs">sem uso</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

function NetworksTable() {
  const q = useOp('networks.list', {}, { refetchInterval: 30_000 })
  if (q.isPending) return <Spinner />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const rows = [...q.data].sort((a, b) => a.name.localeCompare(b.name))
  if (!rows.length) return <Empty>Nenhuma rede.</Empty>
  return (
    <TableWrap>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Nome</th>
            <th scope="col">Driver</th>
            <th scope="col">Escopo</th>
            <th scope="col">Containers</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((n) => (
            <tr key={n.id}>
              <td>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs">{n.name}</span>
                  {n.internal && <span className="badge bg-info-soft text-info">interna</span>}
                </div>
                <div className="text-muted font-mono text-[11px]">{shortId(n.id)}</div>
              </td>
              <td className="text-muted">{n.driver}</td>
              <td className="text-muted">{n.scope}</td>
              <td>
                {n.containers.length ? (
                  <div className="flex flex-wrap gap-1">
                    {n.containers.map((c) => (
                      <span key={c} className="badge bg-surface-3 text-fg font-mono">
                        {c}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-muted text-xs">nenhum</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}
