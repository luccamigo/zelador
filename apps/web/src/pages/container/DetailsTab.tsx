import type { ReactNode } from 'react'
import type { ContainerDetail } from '@capataz/shared'
import { formatDateTime } from '../../lib/format'
import { Empty } from '../../components/ui'

function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card overflow-hidden">
      <div className="border-line bg-surface-2 flex items-center justify-between border-b px-3 py-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  )
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="border-line grid grid-cols-[9rem_1fr] gap-3 border-b px-3 py-1.5 text-sm last:border-b-0">
      <dt className="text-muted">{k}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

export function DetailsTab({ detail: d }: { detail: ContainerDetail }) {
  const labels = Object.entries(d.labels).sort(([a], [b]) => a.localeCompare(b))
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Section title="Configuração">
        <dl>
          <Row k="Comando">
            <code className="font-mono text-xs">{d.command || '—'}</code>
          </Row>
          <Row k="Imagem">
            <code className="font-mono text-xs">{d.image}</code>
          </Row>
          <Row k="Política de reinício">{d.restartPolicy || '—'}</Row>
          <Row k="Modo de rede">{d.networkMode || '—'}</Row>
          <Row k="Privilegiado">
            {d.privileged ? (
              <span className="badge bg-err-soft text-err">sim</span>
            ) : (
              <span className="text-muted">não</span>
            )}
          </Row>
          <Row k="Criado">{formatDateTime(d.createdAt)}</Row>
          <Row k="Iniciado">{formatDateTime(d.startedAt)}</Row>
          <Row k="ID">
            <code className="font-mono text-xs break-all">{d.id}</code>
          </Row>
        </dl>
      </Section>

      <Section title="Redes">
        {d.networks.length ? (
          <ul className="flex flex-wrap gap-1.5 p-3">
            {d.networks.map((n) => (
              <li key={n} className="badge bg-info-soft text-info font-mono">
                {n}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Nenhuma rede.</Empty>
        )}
      </Section>

      <Section title={`Montagens (${d.mounts.length})`}>
        {d.mounts.length ? (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Tipo</th>
                  <th scope="col">Origem</th>
                  <th scope="col">Destino</th>
                  <th scope="col">Modo</th>
                </tr>
              </thead>
              <tbody>
                {d.mounts.map((m, i) => (
                  <tr key={`${m.destination}-${i}`}>
                    <td>
                      <span className="badge">{m.type}</span>
                    </td>
                    <td className="font-mono text-xs break-all">{m.name ?? m.source}</td>
                    <td className="font-mono text-xs break-all">{m.destination}</td>
                    <td>
                      {m.rw ? (
                        <span className="badge bg-warn-soft text-warn">rw</span>
                      ) : (
                        <span className="badge">ro</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Sem montagens.</Empty>
        )}
      </Section>

      <Section
        title={`Variáveis de ambiente (${d.env.length})`}
        right={<span className="text-muted text-xs">valores mascarados</span>}
      >
        {d.env.length ? (
          <div className="max-h-96 overflow-auto">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Nome</th>
                  <th scope="col">Valor</th>
                </tr>
              </thead>
              <tbody>
                {d.env.map((e, i) => (
                  <tr key={`${e.key}-${i}`}>
                    <td className="font-mono text-xs break-all">{e.key}</td>
                    <td className="text-muted font-mono text-xs break-all">{e.value || '••••••'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Sem variáveis.</Empty>
        )}
      </Section>

      <section className="card overflow-hidden xl:col-span-2">
        <details>
          <summary className="bg-surface-2 cursor-pointer px-3 py-2 text-sm font-semibold select-none">
            Labels ({labels.length})
          </summary>
          {labels.length ? (
            <div className="overflow-x-auto">
              <table className="table">
                <tbody>
                  {labels.map(([k, v]) => (
                    <tr key={k}>
                      <td className="text-muted w-1/3 font-mono text-xs break-all">{k}</td>
                      <td className="font-mono text-xs break-all">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>Sem labels.</Empty>
          )}
        </details>
      </section>
    </div>
  )
}
