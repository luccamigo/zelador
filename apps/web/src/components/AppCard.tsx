import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import type { AppItem } from '../lib/apps'
import { AppStateBadge } from './AppStateBadge'

export function AppCard({ item, selected = false }: { item: AppItem; selected?: boolean }) {
  const location = useLocation()
  const params = new URLSearchParams(location.pathname === '/apps' ? location.search : '')
  params.delete('sel')
  params.delete('ct')
  params.set(item.kind === 'container' ? 'ct' : 'sel', item.name)
  const previous = useRef(item.state)
  const [pulse, setPulse] = useState(false)
  useEffect(() => {
    if (previous.current === item.state) return
    previous.current = item.state
    setPulse(true)
    const timer = setTimeout(() => setPulse(false), 700)
    return () => clearTimeout(timer)
  }, [item.state])
  return (
    <Link
      to={`/apps?${params}`}
      className={`app-card card app-${item.state} ${pulse ? 'state-pulse' : ''}`}
      aria-label={`${item.name}, ${item.origin}, ${item.label}, ${item.running} de ${item.total} containers`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={(e) => {
        if (e.key === ' ') {
          e.preventDefault()
          e.currentTarget.click()
        }
      }}
    >
      <div className="app-card-title">
        <span className="app-initial" aria-hidden="true">
          {item.name.charAt(0).toLocaleUpperCase('pt-BR')}
        </span>
        <span className="truncate">{item.name}</span>
        {item.update && (
          <span className="text-info ml-auto" title="Atualização disponível" aria-label="Atualização disponível">
            ↑
          </span>
        )}
      </div>
      <div className="app-card-source">
        <span className="badge origin">{item.origin}</span>
        <span className="truncate font-mono" title={item.source}>
          {item.source || 'Sem fonte registrada'}
        </span>
      </div>
      <div className="app-card-footer">
        <span>
          {item.running} de {item.total} {item.total === 1 ? 'container' : 'containers'}
        </span>
        <AppStateBadge value={item} />
      </div>
      {item.state === 'info' && <span className="app-busy" aria-hidden="true" />}
    </Link>
  )
}
