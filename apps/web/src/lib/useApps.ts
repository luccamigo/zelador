import { useMemo } from 'react'
import { useAuth } from '../auth/AuthContext'
import { useOp, useAppRoutes } from './queries'
import { useAlerts } from '../pages/AlertsPage'
import { unifyApps } from './apps'

export function useApps() {
  const { can } = useAuth()
  const apps = useOp('apps.list', {}, { refetchInterval: 5_000, enabled: can('stacks.read') })
  const stacks = useOp('stacks.list', {}, { refetchInterval: 10_000, enabled: can('stacks.read') })
  const containers = useOp(
    'containers.list',
    { all: true },
    { refetchInterval: 5_000, enabled: can('containers.read') },
  )
  const routes = useAppRoutes(can('stacks.read'))
  const alerts = useAlerts(can('metrics.read'))
  const data = useMemo(
    () =>
      unifyApps({
        apps: can('stacks.read') ? apps.data : [],
        stacks: can('stacks.read') ? stacks.data : [],
        containers: can('containers.read') ? containers.data : [],
        alerts: can('metrics.read') ? alerts.data?.alerts : [],
        routes: can('stacks.read') ? routes.data?.routes : [],
        updates: can('metrics.read') ? alerts.data?.imageUpdates?.updates : [],
      }).map((i) => (!can('stacks.read') && i.kind === 'stack' ? { ...i, origin: 'compose' } : i)),
    [apps.data, stacks.data, containers.data, alerts.data, routes.data, can],
  )
  const error =
    (can('stacks.read') && (apps.error ?? stacks.error)) || (can('containers.read') && containers.error) || null
  return {
    data,
    error,
    loading:
      (can('stacks.read') && (apps.isPending || stacks.isPending)) || (can('containers.read') && containers.isPending),
    retry: () => {
      if (can('stacks.read')) {
        void apps.refetch()
        void stacks.refetch()
      }
      if (can('containers.read')) void containers.refetch()
    },
  }
}
