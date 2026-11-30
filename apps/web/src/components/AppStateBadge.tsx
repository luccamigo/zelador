import type { AppItem } from '../lib/apps'

export function AppStateBadge({ value }: { value: Pick<AppItem, 'state' | 'label'> }) {
  return (
    <span className={`app-state state-${value.state}`} aria-label={`Estado atual: ${value.label}`}>
      <i aria-hidden="true" />
      {value.label}
    </span>
  )
}
