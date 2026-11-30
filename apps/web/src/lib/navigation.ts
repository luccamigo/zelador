import type { Permission } from '@capataz/shared'

type Check = (p: Permission) => boolean
export const SECTIONS = [
  {
    to: '/',
    label: 'Início',
    icon: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5',
    visible: () => true,
  },
  {
    to: '/apps',
    label: 'Apps',
    icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    visible: (can: Check) => can('stacks.read') || can('containers.read'),
  },
  {
    to: '/files',
    label: 'Arquivos',
    icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10H3z',
    visible: (can: Check) => can('files.read'),
  },
  {
    to: '/servidor',
    label: 'Servidor',
    icon: 'M4 3h16v7H4zM4 14h16v7H4zM7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6',
    visible: (can: Check) => can('system.read') || can('metrics.read') || can('stacks.read'),
  },
  {
    to: '/atividade',
    label: 'Atividade',
    icon: 'M2 12h4l3-8 6 16 3-8h4',
    visible: (can: Check, panel: Check) => can('metrics.read') || panel('audit.read.own') || panel('audit.read.all'),
  },
  {
    to: '/ajustes',
    label: 'Ajustes',
    icon: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    visible: () => true,
  },
]

/** Section that owns a path, or null for a route that does not exist (the island then highlights nothing). */
export function sectionFor(path: string): string | null {
  if (path === '/') return '/'
  if (/^\/(apps|stacks|containers)(\/|$)/.test(path)) return '/apps'
  if (/^\/confirmations(\/|$)/.test(path)) return '/'
  return SECTIONS.find((s) => s.to !== '/' && (path === s.to || path.startsWith(`${s.to}/`)))?.to ?? null
}

export type TabSection = 'servidor' | 'atividade' | 'ajustes'
/** Tabs of the three tabbed sections, in display order; `show` follows the permissions. */
export function sectionTabs(section: TabSection, can: Check, panel: Check) {
  const audit = panel('audit.read.own') || panel('audit.read.all')
  return {
    servidor: [
      { id: 'metricas', label: 'Métricas', show: can('metrics.read') },
      { id: 'diagnostico', label: 'Diagnóstico', show: can('system.read') },
      { id: 'processos', label: 'Processos', show: can('system.read') },
      { id: 'espaco', label: 'Espaço', show: can('system.read') },
      { id: 'sistema', label: 'Sistema', show: can('system.read') },
      { id: 'terminal', label: 'Terminal', show: can('system.write') },
      { id: 'rede', label: 'Rede', show: can('system.read') },
      { id: 'docker', label: 'Docker', show: can('system.read') },
      { id: 'enderecos', label: 'Endereços', show: can('stacks.read') },
      { id: 'atualizacoes', label: 'Atualizações', show: can('metrics.read') },
    ],
    atividade: [
      { id: 'auditoria', label: 'Auditoria', show: audit },
      { id: 'alertas', label: 'Alertas', show: can('metrics.read') },
      { id: 'linha-do-tempo', label: 'Linha do tempo', show: can('system.read') },
    ],
    ajustes: [
      { id: 'conta', label: 'Conta', show: true },
      { id: 'tokens', label: 'Tokens', show: true },
      { id: 'servidores', label: 'Servidores', show: true },
      { id: 'usuarios', label: 'Usuários', show: panel('users.manage') },
    ],
  }[section]
}

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Browser-tab title: the most specific page first, then its section, then the product name. */
export function pageTitle(path: string, search: string, can: Check, panel: Check) {
  const product = 'Zelador'
  if (path === '/login') return `Entrar · ${product}`
  if (path === '/setup') return `Configuração inicial · ${product}`
  const section = sectionFor(path)
  if (section === null) return `Página não encontrada · ${product}`
  const label = SECTIONS.find((s) => s.to === section)?.label ?? product
  if (/^\/confirmations(\/|$)/.test(path)) return `Confirmações · ${product}`
  const tabbed = path.slice(1) as TabSection
  if (path === '/servidor' || path === '/atividade' || path === '/ajustes') {
    const visible = sectionTabs(tabbed, can, panel).filter((t) => t.show)
    const id = new URLSearchParams(search).get('tab') ?? visible[0]?.id
    const tab = visible.find((t) => t.id === id)
    return tab ? `${tab.label} · ${label} · ${product}` : `${label} · ${product}`
  }
  if (path === '/apps/new') return `Novo app · ${label} · ${product}`
  const detail = /^\/(?:apps|stacks|containers)\/([^/]+)$/.exec(path)
  if (detail) return `${decode(detail[1]!)} · ${label} · ${product}`
  return `${label} · ${product}`
}
export function panelRoute(path: string, search: string, auditAllowed: boolean) {
  return (
    path === '/ajustes' ||
    path.startsWith('/confirmations') ||
    (path === '/atividade' &&
      (new URLSearchParams(search).get('tab') ?? (auditAllowed ? 'auditoria' : 'alertas')) === 'auditoria')
  )
}

export function legacyDestination(path: string, search: string) {
  const map: Record<string, [string, string?]> = {
    '/stacks': ['/apps'],
    '/disk': ['/servidor', 'espaco'],
    '/routes': ['/servidor', 'enderecos'],
    '/updates': ['/servidor', 'atualizacoes'],
    '/alerts': ['/atividade', 'alertas'],
    '/audit': ['/atividade', 'auditoria'],
    '/hosts': ['/ajustes', 'servidores'],
    '/users': ['/ajustes', 'usuarios'],
    '/tokens': ['/ajustes', 'tokens'],
    '/account': ['/ajustes', 'conta'],
    '/system': ['/servidor', 'docker'],
    '/os': ['/servidor', 'sistema'],
    '/host-terminal': ['/servidor', 'terminal'],
  }
  const entry = map[path]
  if (!entry) return null
  const params = new URLSearchParams(search)
  if (path === '/system') {
    const sub: Record<string, string> = { images: 'imagens', volumes: 'volumes', networks: 'redes' }
    params.set('sub', sub[params.get('tab') ?? 'images'] ?? 'imagens')
  }
  if (entry[1]) params.set('tab', entry[1])
  return entry[0] + (params.size ? `?${params}` : '')
}
