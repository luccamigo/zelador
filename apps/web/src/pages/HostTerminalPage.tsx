// Terminal root do próprio servidor: só Admin, gravado, como abrir um SSH pelo navegador.
import { lazy, Suspense } from 'react'
import { useAuth } from '../auth/AuthContext'
import { useHost } from '../lib/host'
import { Empty, PageHeader, Spinner } from '../components/ui'

const TerminalTab = lazy(() => import('./container/TerminalTab'))

export function HostTerminalPage() {
  const { can } = useAuth()
  const { hostId } = useHost()
  if (!can('system.write')) {
    return (
      <>
        <PageHeader title="Terminal do servidor" />
        <Empty>Só Admin abre o terminal do servidor.</Empty>
      </>
    )
  }
  return (
    <>
      <PageHeader title="Terminal do servidor" subtitle="Shell root no próprio servidor, como um SSH. Sessão gravada na auditoria; fecha sozinha após 15 min sem digitar." />
      <div className="bg-err-soft text-err mb-3 rounded-md px-3 py-2 text-xs" role="note">
        Você está como <strong>root</strong> no servidor. Comandos aqui não passam pelas confirmações do painel: um <span className="font-mono">rm</span> errado
        apaga de verdade. Para mexer em apps, prefira as telas do Capataz.
      </div>
      <Suspense fallback={<Spinner />}>
        <TerminalTab key={hostId} containerRef="servidor" kind="host-terminal" active />
      </Suspense>
    </>
  )
}
