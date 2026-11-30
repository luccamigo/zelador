// Espaço: para onde vai o disco deste servidor. Sem "remover tudo": cada remoção é um item, com confirmação digitada.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { DiskReport } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { formatBytes, formatDateTime, formatPercent, relativeTime, shortId } from '../lib/format'
import { DISK_READS, opKey, useHostMetrics, useOp, useOpMutation } from '../lib/queries'
import { UsageBar } from '../components/Sparkline'
import { Empty, ErrorBox, PageHeader, Spinner } from '../components/ui'
import { InlineSpinner } from './stacks/DataTab'

type Image = DiskReport['images'][number]
type Volume = DiskReport['volumes'][number]

const stackLink = (name: string) => (
  <Link key={name} to={`/stacks/${encodeURIComponent(name)}`} className="font-mono hover:underline">
    {name}
  </Link>
)

function join(nodes: ReactNode[]) {
  return nodes.flatMap((n, i) => (i === 0 ? [n] : [', ', n]))
}

export function DiskPage() {
  const q = useOp('disk.report', {}, { refetchInterval: 60_000 })
  return (
    <>
      <PageHeader
        title="Espaço"
        subtitle="Para onde vai o disco deste servidor: imagens, volumes, cache de build e as pastas dos apps. Nada sai em lote: cada remoção é um item, com confirmação."
      />
      <div className="flex flex-col gap-5">
        <DiskBars />
        {q.isPending && <Spinner label="Somando o uso do Docker…" />}
        {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
        {q.data && (
          <>
            <BuildCache r={q.data} />
            <Images images={q.data.images} />
            <Volumes volumes={q.data.volumes} />
            <Folders scan={q.data.scan} />
          </>
        )}
      </div>
    </>
  )
}

function Section({
  id,
  title,
  aside,
  children,
}: {
  id: string
  title: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

function DiskBars() {
  const { can } = useAuth()
  const m = useHostMetrics('1h', can('metrics.read'))
  if (!can('metrics.read')) return null
  const last = m.data?.samples.at(-1)
  return (
    <Section id="disk-usage" title="Discos">
      {m.isPending ? (
        <Spinner />
      ) : m.isError ? (
        <ErrorBox error={m.error} onRetry={() => void m.refetch()} />
      ) : !last?.disks.length ? (
        <Empty>Sem medida dos discos ainda.</Empty>
      ) : (
        <div className="card grid grid-cols-1 gap-3 p-3 md:grid-cols-2">
          {last.disks.map((d) => {
            const pct = d.totalBytes > 0 ? (d.usedBytes / d.totalBytes) * 100 : 0
            return (
              <div key={d.label} className="min-w-0">
                <div className="mb-1 flex justify-between gap-2 text-xs">
                  <span className="truncate font-mono" title={d.label}>
                    {d.label}
                  </span>
                  <span className="text-muted shrink-0 tabular-nums">
                    {formatBytes(d.usedBytes)} / {formatBytes(d.totalBytes)} · {formatPercent(pct, 0)}
                  </span>
                </div>
                <UsageBar used={d.usedBytes} total={d.totalBytes} />
                <div className="text-muted mt-0.5 text-xs">
                  {formatBytes(Math.max(0, d.totalBytes - d.usedBytes))} livres
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}

function BuildCache({ r }: { r: DiskReport }) {
  const { can } = useAuth()
  const prune = useOpMutation('build_cache.prune', {
    success: (out) => `Cache de build limpo: ${formatBytes(out.reclaimedBytes)} liberados.`,
    errorPrefix: () => 'Limpar o cache',
    invalidate: DISK_READS,
  })
  const reclaim = r.buildCacheReclaimableBytes ?? 0
  return (
    <Section id="disk-cache" title="Cache de build">
      <div className="card flex flex-wrap items-center gap-3 p-3 text-sm">
        <div className="min-w-0 flex-1">
          <div>
            <strong className="tabular-nums">{formatBytes(r.buildCacheBytes)}</strong>
            {r.buildCacheReclaimableBytes !== null && (
              <span className="text-muted"> · {formatBytes(reclaim)} podem sair</span>
            )}
          </div>
          <div className="text-muted text-xs">
            Camadas intermediárias de builds de apps. Limpar nunca toca em imagens, containers ou volumes; só o próximo
            build demora mais.
          </div>
        </div>
        {can('system.write') && (
          <button className="btn btn-sm" disabled={prune.isPending || reclaim <= 0} onClick={() => prune.mutate({})}>
            {prune.isPending ? 'Limpando…' : 'Limpar'}
          </button>
        )}
      </div>
    </Section>
  )
}

function Images({ images }: { images: Image[] }) {
  const { can } = useAuth()
  const canRemove = can('system.write')
  const remove = useOpMutation('image.remove', {
    success: (_out, input) => {
      const img = images.find((i) => i.id === input.id)
      return `Imagem ${img?.tags[0] ?? shortId(input.id)} removida.`
    },
    errorPrefix: () => 'Remover a imagem',
    invalidate: DISK_READS,
  })
  const rows = [...images].sort((a, b) => b.sizeBytes - a.sizeBytes)
  const total = rows.reduce((t, i) => t + i.sizeBytes, 0)
  const unused = rows.filter((i) => i.containers === 0)
  return (
    <Section
      id="disk-images"
      title="Imagens"
      aside={
        <span className="text-muted text-xs">
          {rows.length} · {formatBytes(total)} · {unused.length} sem uso (
          {formatBytes(unused.reduce((t, i) => t + i.sizeBytes, 0))})
        </span>
      }
    >
      {rows.length === 0 ? (
        <Empty>Nenhuma imagem.</Empty>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Imagens">
          {rows.map((img) => {
            const inUse = img.containers > 0
            const busy = remove.isPending && remove.variables?.id === img.id
            return (
              <li key={img.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-col font-mono text-xs">
                    {img.tags.length ? (
                      img.tags.map((t) => (
                        <span key={t} className="break-all">
                          {t}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted">&lt;sem tag&gt; {shortId(img.id)}</span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                    {inUse ? (
                      <span className="badge bg-ok-soft text-ok">em uso ({img.containers})</span>
                    ) : (
                      <span className="badge">sem uso</span>
                    )}
                    {img.rollbackFor.length > 0 && (
                      <span className="badge bg-warn-soft text-warn">
                        ponto de volta de {img.rollbackFor.join(', ')}
                      </span>
                    )}
                  </div>
                  {!inUse && img.rollbackFor.length > 0 && (
                    <div className="text-warn mt-1 text-xs">
                      Removê-la perde a volta de {join(img.rollbackFor.map(stackLink))} para esta versão: voltar só pelo
                      compose, baixando a imagem de novo.
                    </div>
                  )}
                </div>
                <span className="text-muted shrink-0 text-xs tabular-nums">{formatBytes(img.sizeBytes)}</span>
                {canRemove && !inUse && (
                  <button
                    className="btn btn-sm"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: img.id })}
                  >
                    {busy ? 'Removendo…' : 'Remover'}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function Volumes({ volumes }: { volumes: Volume[] }) {
  const { can } = useAuth()
  const canRemove = can('system.write')
  const remove = useOpMutation('volume.remove', {
    success: (_out, input) => `Volume ${input.name} apagado.`,
    errorPrefix: (input) => input.name,
    invalidate: DISK_READS,
  })
  const rows = [...volumes].sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))
  const orphans = rows.filter((v) => v.containers.length === 0 && !v.protected)
  return (
    <Section
      id="disk-volumes"
      title="Volumes"
      aside={
        <span className="text-muted text-xs">
          {rows.length} · {formatBytes(rows.reduce((t, v) => t + (v.sizeBytes ?? 0), 0))} · {orphans.length} sem uso
        </span>
      }
    >
      {rows.length === 0 ? (
        <Empty>Nenhum volume.</Empty>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Volumes">
          {rows.map((v) => {
            const inUse = v.containers.length > 0
            const busy = remove.isPending && remove.variables?.name === v.name
            return (
              <li key={v.name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {v.protected && (
                      <span title="Protegido" aria-label="Protegido" className="text-xs">
                        🔒
                      </span>
                    )}
                    <span className="font-mono text-xs break-all">{v.name}</span>
                  </div>
                  <div className="text-muted mt-0.5 text-xs">
                    {v.protected
                      ? 'Do Zelador ou marcado como protegido: não sai pelo painel.'
                      : inUse
                        ? `Em uso por ${v.containers.join(', ')}.`
                        : 'Nenhum container usa.'}
                    {v.stack && <> Stack: {stackLink(v.stack)}.</>}
                  </div>
                </div>
                <span className="text-muted shrink-0 text-xs tabular-nums">{formatBytes(v.sizeBytes)}</span>
                {canRemove && !inUse && !v.protected && (
                  <button
                    className="btn btn-sm"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ name: v.name })}
                  >
                    {busy ? 'Apagando…' : 'Apagar'}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function Folders({ scan }: { scan: DiskReport['scan'] }) {
  const { can } = useAuth()
  const qc = useQueryClient()
  const measure = useOpMutation('disk.scan', {
    success: (out) => `${out.scan?.items.length ?? 0} pasta(s) medida(s).`,
    errorPrefix: () => 'Medir as pastas',
    onSuccess: (out) => qc.setQueryData(opKey('disk.report', {}), out),
  })
  const items = scan ? [...scan.items].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)) : []
  return (
    <Section
      id="disk-folders"
      title="Pastas dos apps"
      aside={
        can('stacks.write') && (
          <button className="btn btn-sm" disabled={measure.isPending} onClick={() => measure.mutate({})}>
            {measure.isPending ? 'Medindo…' : 'Medir agora'}
          </button>
        )
      }
    >
      <p className="text-muted text-xs">
        Pastas do servidor montadas nos containers (mídia, configurações, downloads). Medir lê o disco todo dessas
        pastas, só leitura; em bibliotecas grandes pode levar alguns minutos.
        {scan && (
          <>
            {' '}
            Medido <span title={formatDateTime(scan.at)}>{relativeTime(scan.at)}</span>.
          </>
        )}
      </p>
      {measure.isPending && (
        <div className="card text-muted flex items-center gap-2 p-3 text-xs" role="status">
          <InlineSpinner />
          Medindo as pastas… pode levar alguns minutos em mídia grande.
        </div>
      )}
      {!scan ? (
        <Empty>Ainda não medido.</Empty>
      ) : items.length === 0 ? (
        <Empty>Nenhuma pasta montada nos containers.</Empty>
      ) : (
        <ul className="card divide-line divide-y overflow-hidden" aria-label="Pastas dos apps">
          {items.map((f) => (
            <li key={f.source} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-xs break-all">{f.source}</div>
                <div className="text-muted mt-0.5 text-xs">
                  {f.containers.length ? `Usada por ${f.containers.join(', ')}` : 'Sem container'}
                  {f.stacks.length > 0 && <> · stack {join(f.stacks.map(stackLink))}</>}
                </div>
              </div>
              <span className="text-muted shrink-0 text-xs tabular-nums">{formatBytes(f.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
