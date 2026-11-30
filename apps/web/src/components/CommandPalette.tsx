import { useEffect, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import type { AppSummary, ContainerSummary, HostSummary, StackSummary } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { HOSTS_KEY, useHost } from '../lib/host'
import { opKey } from '../lib/queries'
import { SECTIONS } from '../lib/navigation'
import { unifyApps } from '../lib/apps'
import { searchRank } from '../lib/search'
import { Dialog } from './Dialog'

interface Command {
  id: string
  label: string
  group: string
  /** Muted kind next to the label, so equal names (an app and its container) stay distinguishable. */
  hint?: string
  /** Top-level section: the only entries listed besides Recentes while the search is empty. */
  top?: boolean
  to?: string
  full?: string
  host?: string
  logout?: boolean
}

export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem('zelador.recentes') ?? '[]')
      return Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string').slice(0, 5) : []
    } catch {
      return []
    }
  })
  const { can, canPanel, logout } = useAuth()
  const { hostId, setHostId } = useHost()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const id = useId()
  const trigger = useRef<HTMLElement | null>(null)
  const close = () => setOpen(false)
  const show = () => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setIndex(0)
    setOpen(true)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.key.toLowerCase() !== 'k' ||
        (e.target as Element).closest('.cm-editor,.xterm')
      )
        return
      if (document.querySelector('dialog[open]:modal') && !open) return
      e.preventDefault()
      if (open) setOpen(false)
      else show()
    }
    const click = () => {
      if (!document.querySelector('dialog[open]:modal')) show()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('zelador:commands', click)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('zelador:commands', click)
    }
  }, [open])
  const commands: Command[] = SECTIONS.filter((s) => s.visible(can, canPanel)).map((s) => ({
    id: s.to,
    label: s.label,
    group: 'Ir para',
    to: s.to,
    top: true,
  }))
  const tabs = [
    ['Servidor › Métricas', '/servidor?tab=metricas', can('metrics.read')],
    ['Servidor › Espaço', '/servidor?tab=espaco', can('system.read')],
    ['Servidor › Docker', '/servidor?tab=docker', can('system.read')],
    ['Servidor › Endereços', '/servidor?tab=enderecos', can('stacks.read')],
    ['Servidor › Atualizações', '/servidor?tab=atualizacoes', can('metrics.read')],
    ['Atividade › Auditoria', '/atividade?tab=auditoria', canPanel('audit.read.own') || canPanel('audit.read.all')],
    ['Atividade › Alertas', '/atividade?tab=alertas', can('metrics.read')],
    ['Ajustes › Conta', '/ajustes?tab=conta', true],
    ['Ajustes › Tokens', '/ajustes?tab=tokens', true],
    ['Ajustes › Servidores', '/ajustes?tab=servidores', true],
    ['Ajustes › Usuários', '/ajustes?tab=usuarios', canPanel('users.manage')],
  ] as const
  for (const [label, to, allowed] of tabs) if (allowed) commands.push({ id: to, label, group: 'Ir para', to })
  if (open) {
    const apps = can('stacks.read') ? qc.getQueryData<AppSummary[]>(opKey('apps.list', {}, hostId)) : []
    const stacks = can('stacks.read') ? qc.getQueryData<StackSummary[]>(opKey('stacks.list', {}, hostId)) : []
    const containers = can('containers.read')
      ? qc.getQueryData<ContainerSummary[]>(opKey('containers.list', { all: true }, hostId))
      : []
    for (const item of unifyApps({ apps, stacks, containers }))
      commands.push({
        id: item.href,
        label: item.name,
        hint: item.kind === 'app' ? 'app' : item.kind === 'stack' ? 'projeto compose' : 'container',
        group: 'Apps e containers',
        to: item.href,
        full: item.fullHref,
      })
    for (const container of containers ?? [])
      if (container.stack)
        commands.push({
          id: `container:${container.id}`,
          label: container.name,
          hint: `container de ${container.stack}`,
          group: 'Apps e containers',
          to: `/containers/${encodeURIComponent(container.name)}`,
          full: `/containers/${encodeURIComponent(container.name)}`,
        })
    for (const host of qc.getQueryData<HostSummary[]>(HOSTS_KEY) ?? [])
      commands.push({
        id: `host:${host.id}`,
        label: `Trocar de servidor › ${host.name}`,
        group: 'Servidores',
        host: host.id,
      })
  }
  if (can('stacks.write'))
    commands.push(
      { id: 'new', label: 'Novo app', group: 'Ações', to: '/apps/new' },
      { id: 'import', label: 'Importar projeto', group: 'Ações', to: '/apps?importar=1' },
    )
  if (can('files.write'))
    commands.push({ id: 'upload', label: 'Enviar arquivos', group: 'Ações', to: '/files?enviar=1' })
  if (can('metrics.read'))
    commands.push({ id: 'alerts', label: 'Ver alertas', group: 'Ações', to: '/atividade?tab=alertas' })
  commands.push({ id: 'logout', label: 'Sair', group: 'Ações', logout: true })
  const candidates = query
    ? commands
        .map((c) => ({ c, rank: searchRank(c.label, query) }))
        .filter((x) => x.rank >= 0)
        .sort((a, b) => a.rank - b.rank || a.c.label.localeCompare(b.c.label))
        .map((x) => x.c)
        .reduce<Command[][]>((groups, c) => {
          // One heading per group: groups keep the order of their best match, results stay ranked inside each.
          const group = groups.find((g) => g[0]!.group === c.group)
          if (group) group.push(c)
          else groups.push([c])
          return groups
        }, [])
        .flat()
    : [
        ...recent
          .map((key) => commands.find((c) => c.id === key))
          .filter((c): c is Command => !!c)
          .map((c) => ({ ...c, group: 'Recentes' })),
        ...commands.filter((c) => c.top),
      ]
  const matches = candidates.filter((c, i) => candidates.findIndex((x) => x.id === c.id) === i)
  const selected = matches[Math.min(index, matches.length - 1)]
  const run = (command: Command, full = false) => {
    const next = [command.id, ...recent.filter((k) => k !== command.id)].slice(0, 5)
    setRecent(next)
    try {
      sessionStorage.setItem('zelador.recentes', JSON.stringify(next))
    } catch {
      /* storage is optional */
    }
    setOpen(false)
    if (command.host) {
      setHostId(command.host)
      navigate('/')
    } else if (command.logout) void logout()
    else if (command.to) navigate(full && command.full ? command.full : command.to)
  }
  return (
    <Dialog
      open={open}
      title="Buscar ou agir"
      onClose={close}
      className="command-palette"
      footer={<span className="text-muted text-xs">↑↓ navegar · ↵ abrir · Shift ↵ página completa · Esc fechar</span>}
    >
      <input
        className="command-input"
        role="combobox"
        aria-label="Buscar comandos"
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-expanded={open}
        aria-activedescendant={selected ? `${id}-${selected.id}` : undefined}
        placeholder="Nome de um app, seção ou ação…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % Math.max(1, matches.length))
          } else if (e.key === 'Home') {
            e.preventDefault()
            setIndex(0)
          } else if (e.key === 'End') {
            e.preventDefault()
            setIndex(matches.length - 1)
          } else if (e.key === 'Enter' && selected) {
            e.preventDefault()
            run(selected, e.shiftKey || e.altKey)
          }
        }}
      />
      <div role="listbox" id={`${id}-list`} aria-label="Resultados" className="command-results">
        {matches.map((c, i) => (
          <div key={`${c.group}-${c.id}`}>
            {(i === 0 || matches[i - 1]?.group !== c.group) && <h3 className="command-group">{c.group}</h3>}
            <div
              role="option"
              id={`${id}-${c.id}`}
              aria-selected={selected?.id === c.id}
              className="command-option"
              ref={(el) => {
                if (el && selected?.id === c.id) el.scrollIntoView({ block: 'nearest' })
              }}
              onPointerMove={() => setIndex(i)}
              onClick={() => run(c)}
            >
              <span className="command-label">
                {c.label}
                {c.hint && <small className="command-hint"> · {c.hint}</small>}
              </span>
              <span aria-hidden="true" className="command-enter">
                ↵
              </span>
            </div>
          </div>
        ))}
        {!matches.length && (
          <p className="text-muted p-4">Nada encontrado para “{query}”. Tente o nome de um app ou uma seção.</p>
        )}
      </div>
    </Dialog>
  )
}
