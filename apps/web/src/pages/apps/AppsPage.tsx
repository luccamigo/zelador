import { useDeferredValue, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useAuth } from '../../auth/AuthContext'
import { filterApps } from '../../lib/apps'
import { useApps } from '../../lib/useApps'
import { AppCard } from '../../components/AppCard'
import { AppDetail } from '../../components/AppDetail'
import { Dialog } from '../../components/Dialog'
import { Empty, ErrorBox, PageHeader, Segmented, AppGridSkeleton } from '../../components/ui'
import { ImportSection } from '../stacks/StacksPage'

export function AppsPage() {
  const { can } = useAuth()
  const apps = useApps()
  const [params, setParams] = useSearchParams()
  const [importing, setImporting] = useState(params.get('importar') === '1')
  const filter = params.get('filtro') ?? 'todos'
  const query = params.get('q') ?? ''
  const deferred = useDeferredValue(query)
  const selected = apps.data.find((i) => params.get(i.kind === 'container' ? 'ct' : 'sel') === i.name)
  const rows = filterApps(apps.data, deferred, filter)
  const update = (key: string, value: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        if (value) n.set(key, value)
        else n.delete(key)
        return n
      },
      { replace: true },
    )
  const close = () =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.delete('sel')
        n.delete('ct')
        return n
      },
      { replace: true },
    )
  const options = [
    { id: 'todos', label: 'Todos' },
    { id: 'atencao', label: 'Atenção' },
    { id: 'parados', label: 'Parados' },
    { id: 'atualizacao', label: 'Atualização' },
  ].map((o) => {
    const n = apps.loading || apps.error ? 0 : filterApps(apps.data, '', o.id).length
    return { ...o, label: `${o.label}${o.id !== 'todos' && n ? ` ${n}` : ''}` }
  })
  return (
    <>
      <PageHeader
        title="Apps"
        subtitle={
          !apps.loading && !apps.error
            ? `${apps.data.length} ${apps.data.length === 1 ? 'app' : 'apps'} · ${apps.data.filter((a) => a.state === 'ok').length} no ar`
            : undefined
        }
        actions={
          can('stacks.write') && (
            <>
              <Link to="/apps/new" className="btn btn-primary">
                + Novo app
              </Link>
              <button className="btn" onClick={() => setImporting(true)}>
                Importar projeto
              </button>
            </>
          )
        }
      />
      <div className="apps-controls">
        <input
          className="input"
          type="search"
          placeholder="Buscar por nome, imagem ou stack…"
          aria-label="Buscar apps"
          value={query}
          onChange={(e) => update('q', e.target.value)}
        />
        <Segmented options={options} value={filter} onChange={(v) => update('filtro', v)} label="Filtrar apps" />
      </div>
      {apps.error ? (
        <ErrorBox error={apps.error} onRetry={apps.retry} />
      ) : apps.loading ? (
        <AppGridSkeleton />
      ) : rows.length ? (
        <div className="app-grid">
          {rows.map((i) => (
            <AppCard key={`${i.kind}-${i.name}`} item={i} selected={selected === i} />
          ))}
        </div>
      ) : (
        <Empty>
          <p>{apps.data.length ? 'Nenhum app corresponde.' : 'Nenhum app ainda'}</p>
          {apps.data.length ? (
            <button
              className="btn btn-ghost mt-3"
              onClick={() => {
                const n = new URLSearchParams(params)
                n.delete('q')
                n.delete('filtro')
                setParams(n, { replace: true })
              }}
            >
              Limpar filtros
            </button>
          ) : (
            can('stacks.write') && (
              <Link to="/apps/new" className="btn btn-primary mt-3">
                Criar o primeiro app
              </Link>
            )
          )}
        </Empty>
      )}
      {selected ? (
        <AppDetail key={`${selected.kind}-${selected.name}`} item={selected} onClose={close} />
      ) : !apps.loading && (params.has('sel') || params.has('ct')) ? (
        <div className="card p-4 mt-4" role="status">
          Este app não existe mais neste servidor.{' '}
          <button className="btn" onClick={close}>
            Fechar
          </button>
        </div>
      ) : null}
      {can('stacks.write') && (
        <Dialog
          open={importing}
          title="Importar projeto"
          size="lg"
          onClose={() => {
            setImporting(false)
            update('importar', '')
          }}
        >
          <ImportSection />
        </Dialog>
      )}
    </>
  )
}
