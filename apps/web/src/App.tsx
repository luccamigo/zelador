import { useEffect, lazy, type ComponentType, type ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router'
import type { Permission } from '@capataz/shared'
import { useAuth } from './auth/AuthContext'
import { Layout, Logo } from './components/Layout'
import { ErrorBox, Spinner, NoPermission } from './components/ui'
import { LoginPage, SetupPage } from './pages/AuthPages'
import { OverviewPage } from './pages/OverviewPage'
import { ConfirmationPage, ConfirmationsPage } from './pages/ConfirmationsPage'
import { SectionsPage } from './pages/SectionsPage'
import { legacyDestination, pageTitle } from './lib/navigation'

// Páginas carregadas sob demanda: o terminal (xterm), o editor (CodeMirror) e o explorador não pesam na visão geral.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })))
const ContainerPage = page(() => import('./pages/container/ContainerPage'), 'ContainerPage')
const StackPage = page(() => import('./pages/stacks/StackPage'), 'StackPage')
const AppsPage = page(() => import('./pages/apps/AppsPage'), 'AppsPage')
const NewAppPage = page(() => import('./pages/apps/NewAppPage'), 'NewAppPage')
const AppPage = page(() => import('./pages/apps/AppPage'), 'AppPage')
const FilesPage = page(() => import('./pages/files/FilesPage'), 'FilesPage')

function FullScreen({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
      <Logo />
      <div className="w-full max-w-md">{children}</div>
    </div>
  )
}

/** Decide entre setup, login e o app; também cobre o core fora do ar. */
function Gate({ children }: { children: ReactNode }) {
  const { loading, error, retry, setupNeeded, me } = useAuth()
  const location = useLocation()

  if (loading) {
    return (
      <FullScreen>
        <div className="flex justify-center">
          <Spinner label="Conectando ao Zelador…" />
        </div>
      </FullScreen>
    )
  }
  if (error && me === undefined) {
    return (
      <FullScreen>
        <ErrorBox error={error} onRetry={retry} />
      </FullScreen>
    )
  }
  if (setupNeeded) return <Navigate to="/setup" replace />
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return <>{children}</>
}

/** `panel`: permissão neste servidor (o painel), não no servidor selecionado. */
function RequirePerm({ anyOf, panel, children }: { anyOf: Permission[]; panel?: boolean; children: ReactNode }) {
  const { can, canPanel } = useAuth()
  if (!anyOf.some((p) => (panel ? canPanel(p) : can(p)))) return <NoPermission />
  return <>{children}</>
}

function PublicGate({ children }: { children: ReactNode }) {
  const { loading, error, retry } = useAuth()
  if (loading) {
    return (
      <FullScreen>
        <div className="flex justify-center">
          <Spinner label="Conectando ao Zelador…" />
        </div>
      </FullScreen>
    )
  }
  if (error) {
    return (
      <FullScreen>
        <ErrorBox error={error} onRetry={retry} />
      </FullScreen>
    )
  }
  return <>{children}</>
}

function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 tabIndex={-1}>Página não encontrada</h1>
      <Link to="/" className="text-accent mt-2 inline-block text-sm hover:underline">
        Voltar para a visão geral
      </Link>
    </div>
  )
}

function LegacyRoute() {
  const location = useLocation()
  return <Navigate to={legacyDestination(location.pathname, location.search) ?? '/'} replace />
}

export function App() {
  const location = useLocation()
  const { can, canPanel } = useAuth()
  useEffect(() => {
    document.title = pageTitle(location.pathname, location.search, can, canPanel)
  }, [location.pathname, location.search, can, canPanel])
  return (
    <Routes>
      <Route
        path="/setup"
        element={
          <PublicGate>
            <SetupPage />
          </PublicGate>
        }
      />
      <Route
        path="/login"
        element={
          <PublicGate>
            <LoginPage />
          </PublicGate>
        }
      />
      <Route
        element={
          <Gate>
            <Layout />
          </Gate>
        }
      >
        <Route index element={<OverviewPage />} />
        <Route path="containers/:ref" element={<ContainerPage />} />
        <Route
          path="stacks/:name"
          element={
            <RequirePerm anyOf={['stacks.read']}>
              <StackPage />
            </RequirePerm>
          }
        />
        <Route
          path="apps"
          element={
            <RequirePerm anyOf={['stacks.read', 'containers.read']}>
              <AppsPage />
            </RequirePerm>
          }
        />
        <Route
          path="apps/new"
          element={
            <RequirePerm anyOf={['stacks.write']}>
              <NewAppPage />
            </RequirePerm>
          }
        />
        <Route
          path="apps/:name"
          element={
            <RequirePerm anyOf={['stacks.read']}>
              <AppPage />
            </RequirePerm>
          }
        />
        <Route
          path="files"
          element={
            <RequirePerm anyOf={['files.read']}>
              <FilesPage />
            </RequirePerm>
          }
        />
        {[
          'stacks',
          'system',
          'disk',
          'routes',
          'audit',
          'users',
          'alerts',
          'updates',
          'hosts',
          'tokens',
          'account',
          'os',
          'host-terminal',
        ].map((path) => (
          <Route key={path} path={path} element={<LegacyRoute />} />
        ))}
        <Route path="servidor" element={<SectionsPage section="servidor" />} />
        <Route path="atividade" element={<SectionsPage section="atividade" />} />
        <Route path="ajustes" element={<SectionsPage section="ajustes" />} />
        <Route path="confirmations" element={<ConfirmationsPage />} />
        <Route path="confirmations/:id" element={<ConfirmationPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
