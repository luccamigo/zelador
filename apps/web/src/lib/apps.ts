import type { Alert, AppRoute, AppSummary, ContainerSummary, StackSummary } from '@capataz/shared'

export type AppState = 'err' | 'warn' | 'info' | 'ok' | 'neutral'
export interface AppItem {
  name: string
  kind: 'app' | 'stack' | 'container'
  origin: string
  source: string
  running: number
  total: number
  containers: ContainerSummary[]
  state: AppState
  label: string
  app?: AppSummary
  stack?: StackSummary
  urls: string[]
  update: boolean
  href: string
  fullHref: string
}
const ORIGINS = { image: 'imagem', git: 'git', upload: 'pasta', compose: 'compose' }
export const STATE_ORDER: Record<AppState, number> = { err: 0, warn: 1, info: 2, ok: 3, neutral: 4 }

export function appState(
  item: Pick<AppItem, 'name' | 'containers' | 'app' | 'running' | 'total'>,
  alerts: Alert[],
): { state: AppState; label: string } {
  const active = alerts.filter(
    (a) => a.status === 'firing' && (a.target === item.name || item.containers.some((c) => c.name === a.target)),
  )
  if (item.app?.lastDeployment?.status === 'failed') return { state: 'err', label: 'falhou' }
  if (active.some((a) => a.severity === 'critical'))
    return { state: 'err', label: item.running > 0 ? 'com falha' : 'parado com erro' }
  if (item.containers.some((c) => c.state === 'restarting')) return { state: 'warn', label: 'reiniciando' }
  if (item.containers.some((c) => c.state === 'paused')) return { state: 'warn', label: 'pausado' }
  if (item.containers.some((c) => c.health === 'unhealthy')) return { state: 'warn', label: 'com falha' }
  if (active.some((a) => a.severity === 'warning')) return { state: 'warn', label: 'atenção' }
  if (item.running > 0 && item.running < item.total)
    return { state: 'warn', label: `parcial ${item.running}/${item.total}` }
  const deploy = item.app?.lastDeployment?.status
  if (deploy === 'queued' || deploy === 'building' || deploy === 'starting')
    return { state: 'info', label: { queued: 'na fila', building: 'construindo', starting: 'iniciando' }[deploy] }
  return item.running === item.total && item.total > 0
    ? { state: 'ok', label: 'no ar' }
    : { state: 'neutral', label: 'parado' }
}

export function unifyApps({
  apps = [],
  stacks = [],
  containers = [],
  alerts = [],
  routes = [],
  updates = [],
}: {
  apps?: AppSummary[]
  stacks?: StackSummary[]
  containers?: ContainerSummary[]
  alerts?: Alert[]
  routes?: AppRoute[]
  updates?: { stack?: string | null }[]
}): AppItem[] {
  const items: AppItem[] = []
  const append = (
    name: string,
    kind: AppItem['kind'],
    app?: AppSummary,
    stack?: StackSummary,
    group?: ContainerSummary[],
  ) => {
    const members = group ?? containers.filter((c) => c.stack === (stack?.project ?? name))
    const item: AppItem = {
      name,
      kind,
      origin: app ? ORIGINS[app.sourceType] : kind === 'container' ? 'avulso' : 'adotado',
      source: app?.sourceLabel ?? members[0]?.image ?? stack?.composeFile ?? '',
      running: app?.running ?? stack?.running ?? members.filter((c) => c.state === 'running').length,
      total: app?.total ?? stack?.total ?? members.length,
      containers: members,
      app,
      stack,
      urls: [...new Set([...routes.filter((r) => r.stack === name).map((r) => r.url), ...(app?.urls ?? [])])],
      state: 'neutral',
      label: 'parado',
      update: updates.some((u) => u.stack === name),
      href: `/apps?${kind === 'container' ? 'ct' : 'sel'}=${encodeURIComponent(name)}`,
      fullHref: app
        ? `/apps/${encodeURIComponent(name)}`
        : stack
          ? `/stacks/${encodeURIComponent(name)}`
          : `/containers/${encodeURIComponent(members[0]?.name ?? name)}`,
    }
    Object.assign(item, appState(item, alerts))
    items.push(item)
  }
  for (const a of apps)
    append(
      a.name,
      'app',
      a,
      stacks.find((s) => s.name === a.name),
    )
  for (const s of stacks) if (!apps.some((a) => a.name === s.name)) append(s.name, 'stack', undefined, s)
  // Existing compose projects can precede import/versioning; do not hide their containers.
  const groups = new Map<string, ContainerSummary[]>()
  for (const c of containers) {
    if (!c.stack) {
      append(c.name, 'container', undefined, undefined, [c])
      continue
    }
    if (items.some((i) => (i.stack?.project ?? i.name) === c.stack && i.kind !== 'container')) continue
    const group = groups.get(c.stack) ?? []
    group.push(c)
    groups.set(c.stack, group)
  }
  for (const [name, members] of groups) append(name, 'stack', undefined, undefined, members)
  return items.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name))
}

export function filterApps(items: AppItem[], query: string, filter: string) {
  const q = query.trim().toLocaleLowerCase('pt-BR')
  return items.filter(
    (i) =>
      (!q ||
        [i.name, i.source, ...i.containers.map((c) => c.image)].some((s) =>
          s.toLocaleLowerCase('pt-BR').includes(q),
        )) &&
      (filter === 'atencao'
        ? i.state === 'err' || i.state === 'warn'
        : filter === 'parados'
          ? i.running === 0
          : filter === 'atualizacao'
            ? i.update
            : true),
  )
}

export function lighthouseSentence(critical: number, attention: number, running: number, total: number) {
  const n = critical + attention
  return {
    title: critical ? 'Precisa de atenção' : attention ? 'Quase tudo em ordem' : 'Tudo em ordem',
    subtitle: n
      ? `${n} ${n === 1 ? 'coisa precisa' : 'coisas precisam'} de você · ${running} de ${total} apps no ar`
      : total
        ? `${running} de ${total} apps no ar`
        : 'Nenhum app ainda',
  }
}
