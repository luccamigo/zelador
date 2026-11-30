import { lazy, Suspense, type ComponentType } from 'react'
import { useSearchParams } from 'react-router'
import { AlertsPage as Alerts } from './AlertsPage'
import { useAuth } from '../auth/AuthContext'
import { useOp } from '../lib/queries'
import { sectionTabs, type TabSection } from '../lib/navigation'
import { EmbeddedPage, NoPermission, PageHeader, Spinner, Tabs } from '../components/ui'

const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, key: K) =>
  lazy(() => load().then((m) => ({ default: m[key] })))
const Metrics = page(() => import('./MetricsPage'), 'HostMetricsCards')
const Disk = page(() => import('./DiskPage'), 'DiskPage')
const Docker = page(() => import('./SystemPage'), 'SystemPage')
const Routes = page(() => import('./RoutesPage'), 'RoutesPage')
const Updates = page(() => import('./UpdatesPage'), 'UpdatesPage')
const Audit = page(() => import('./AuditPage'), 'AuditPage')
const Account = page(() => import('./AccountPage'), 'AccountPage')
const Tokens = page(() => import('./TokensPage'), 'TokensPage')
const Hosts = page(() => import('./HostsPage'), 'HostsPage')
const Users = page(() => import('./UsersPage'), 'UsersPage')
const Os = page(() => import('./OsPage'), 'OsPage')
const Diagnosis = page(() => import('./DiagnosisPage'), 'DiagnosisPage')
const Processes = page(() => import('./ProcessesPage'), 'ProcessesPage')
const Network = page(() => import('./NetworkPage'), 'NetworkPage')
const TimelineView = page(() => import('./TimelinePage'), 'TimelinePage')
const HostTerminal = page(() => import('./HostTerminalPage'), 'HostTerminalPage')

export function SectionsPage({ section }: { section: TabSection }) {
  const { can, canPanel } = useAuth()
  const [params, setParams] = useSearchParams()
  const host = useOp('host.info', {}, { staleTime: 60_000, enabled: section === 'servidor' && can('system.read') })
  const components: Record<string, ComponentType> = {
    metricas: Metrics,
    espaco: Disk,
    sistema: Os,
    diagnostico: Diagnosis,
    processos: Processes,
    rede: Network,
    'linha-do-tempo': TimelineView,
    terminal: HostTerminal,
    docker: Docker,
    enderecos: Routes,
    atualizacoes: Updates,
    auditoria: Audit,
    alertas: Alerts,
    conta: Account,
    tokens: Tokens,
    servidores: Hosts,
    usuarios: Users,
  }
  const tabs = sectionTabs(section, can, canPanel).map((t) => ({ ...t, component: components[t.id]! }))
  const visible = tabs.filter((t) => t.show)
  const tab = params.get('tab') ?? visible[0]?.id
  const current = visible.find((t) => t.id === tab)
  const Component = current?.component
  const title = { servidor: 'Servidor', atividade: 'Atividade', ajustes: 'Ajustes' }[section]
  return (
    <>
      <PageHeader
        title={title}
        subtitle={
          section === 'servidor' && host.data
            ? `${host.data.hostname} · ${host.data.cpus} CPUs · Docker ${host.data.dockerVersion} · ${host.data.os} ${host.data.arch}`
            : undefined
        }
      />
      <Tabs
        tabs={visible}
        value={tab ?? ''}
        label={title}
        onChange={(id) => {
          const p = new URLSearchParams(params)
          p.set('tab', id)
          p.delete('sub')
          setParams(p, { replace: true })
        }}
      >
        {Component ? (
          <EmbeddedPage.Provider value={true}>
            <div className="embedded-page">
              <Suspense fallback={<Spinner />}>
                <Component />
              </Suspense>
            </div>
          </EmbeddedPage.Provider>
        ) : (
          <NoPermission />
        )}
      </Tabs>
    </>
  )
}
