import { useEffect, useRef, useState } from 'react'
import type { HostSummary } from '@capataz/shared'
import { Dialog } from './Dialog'
import { ErrorBox } from './ui'

export function HostPicker({
  hosts,
  hostId,
  name,
  onSelect,
  error,
  retry,
}: {
  hosts: HostSummary[]
  hostId: string
  name: string
  onSelect: (id: string) => void
  error?: Error | null
  retry: () => void
}) {
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const search = useRef('')
  const typedAt = useRef(0)
  useEffect(() => {
    const show = () => {
      if (hosts.length > 1) setOpen(true)
    }
    document.addEventListener('zelador:hosts', show)
    return () => document.removeEventListener('zelador:hosts', show)
  }, [hosts.length])
  const current = hosts.find((h) => h.id === hostId)
  const status = current?.status ?? 'online'
  const contents = (
    <>
      <span className={`status-dot status-${status}`} aria-hidden="true" />
      <span className="truncate">{name}</span>
    </>
  )
  if (hosts.length <= 1 && !error)
    return (
      <div className="host-pill glass" role="group" aria-label="Servidor">
        {contents}
      </div>
    )
  const select = (i: number) => {
    const host = hosts[i]
    if (host) {
      onSelect(host.id)
      setOpen(false)
    }
  }
  return (
    <>
      <button
        className="host-pill glass"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Servidor: ${name}`}
        onClick={() => {
          setIndex(
            Math.max(
              0,
              hosts.findIndex((h) => h.id === hostId),
            ),
          )
          setOpen(true)
        }}
      >
        {contents}
        <span aria-hidden="true">⌄</span>
      </button>
      <Dialog open={open} title="Escolher servidor" onClose={() => setOpen(false)} className="host-picker">
        {error && <ErrorBox error={error} onRetry={retry} />}
        <div
          role="listbox"
          aria-label="Servidores"
          tabIndex={0}
          data-autofocus
          aria-activedescendant={hosts[index] ? `host-${hosts[index].id}` : undefined}
          onKeyDown={(e) => {
            let next = index
            if (e.key === 'ArrowDown') next = (index + 1) % hosts.length
            else if (e.key === 'ArrowUp') next = (index - 1 + hosts.length) % hosts.length
            else if (e.key === 'Home') next = 0
            else if (e.key === 'End') next = hosts.length - 1
            else if (e.key === 'Enter') {
              e.preventDefault()
              select(index)
              return
            } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
              search.current = Date.now() - typedAt.current > 600 ? e.key : search.current + e.key
              typedAt.current = Date.now()
              const n = hosts.findIndex((h) => h.name.toLowerCase().startsWith(search.current.toLowerCase()))
              if (n >= 0) next = n
            } else return
            e.preventDefault()
            setIndex(next)
          }}
        >
          {hosts.map((h, i) => (
            <div
              id={`host-${h.id}`}
              key={h.id}
              role="option"
              aria-selected={h.id === hostId}
              className={`host-option ${index === i ? 'is-focused' : ''}`}
              onClick={() => select(i)}
            >
              <span className={`status-dot status-${h.status}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">
                {h.name}
                <small>{h.local ? 'Este servidor' : h.status === 'offline' ? 'Fora do ar' : 'Online'}</small>
              </span>
              {(h.firingAlerts ?? 0) > 0 && (
                <span className="badge bg-warn-soft text-warn">
                  {h.firingAlerts} {h.firingAlerts === 1 ? 'alerta' : 'alertas'}
                </span>
              )}
            </div>
          ))}
        </div>
      </Dialog>
    </>
  )
}
