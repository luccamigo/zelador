// Peças visuais dos stacks: problemas do compose, diff, saída do docker compose e commits.
import { useState, type CSSProperties } from 'react'
import type { Commit, ComposeIssue } from '@capataz/shared'
import { formatDateTime, relativeTime } from '../lib/format'

const LEVEL: Record<ComposeIssue['level'], { label: string; plural: string; cls: string }> = {
  danger: { label: 'perigo', plural: 'perigos', cls: 'bg-err-soft text-err' },
  warning: { label: 'aviso', plural: 'avisos', cls: 'bg-warn-soft text-warn' },
}

function issueText(i: ComposeIssue): string {
  return i.service ? `${i.service}: ${i.message}` : i.message
}

/** Contadores por nível (vermelho/âmbar) com tooltip; clicar abre a lista completa. */
export function IssueBadges({ issues, expandable = true }: { issues: ComposeIssue[]; expandable?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!issues.length) return null
  const levels = (['danger', 'warning'] as const).filter((l) => issues.some((i) => i.level === l))
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap gap-1">
        {levels.map((l) => {
          const items = issues.filter((i) => i.level === l)
          const cfg = LEVEL[l]
          const text = `${items.length} ${items.length === 1 ? cfg.label : cfg.plural}`
          const title = items.map(issueText).join('\n')
          return expandable ? (
            <button
              key={l}
              type="button"
              className={`badge ${cfg.cls} cursor-pointer`}
              title={title}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              {text} {open ? '▴' : '▾'}
            </button>
          ) : (
            <span key={l} className={`badge ${cfg.cls}`} title={title}>
              {text}
            </span>
          )
        })}
      </div>
      {open && <IssueList issues={issues} className="mt-2" />}
    </div>
  )
}

export function IssueList({ issues, className = '' }: { issues: ComposeIssue[]; className?: string }) {
  if (!issues.length) return null
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1))
  return (
    <ul className={`flex flex-col gap-1 text-xs ${className}`}>
      {sorted.map((i, idx) => (
        <li key={idx} className="flex items-start gap-2">
          <span className={`badge shrink-0 ${LEVEL[i.level].cls}`}>{LEVEL[i.level].label}</span>
          <span className="min-w-0 break-words">
            {i.service && <span className="font-mono font-semibold">{i.service}: </span>}
            {i.message}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Diff unificado com linhas adicionadas/removidas coloridas. */
export function DiffView({ diff }: { diff: string }) {
  const lines = diff.replace(/\n$/, '').split('\n')
  return (
    <div className="border-line overflow-x-auto rounded-md border">
      <pre className="min-w-fit py-1 font-mono text-xs leading-5">
        {lines.map((line, i) => {
          let style: CSSProperties | undefined
          let cls = 'text-muted'
          if (line.startsWith('+++') || line.startsWith('---')) cls = 'text-muted font-semibold'
          else if (line.startsWith('@@')) cls = 'text-info bg-info-soft'
          else if (line.startsWith('+')) style = { background: 'var(--diff-add-bg)', color: 'var(--diff-add-fg)' }
          else if (line.startsWith('-')) style = { background: 'var(--diff-del-bg)', color: 'var(--diff-del-fg)' }
          else cls = 'text-fg'
          return (
            <div key={i} className={`px-3 whitespace-pre ${style ? '' : cls}`} style={style}>
              {line || ' '}
            </div>
          )
        })}
      </pre>
    </div>
  )
}

/** Saída do docker compose (pull/up) num painel recolhível. */
export function OutputPanel({
  title = 'Saída',
  output,
  defaultOpen = true,
}: {
  title?: string
  output: string
  defaultOpen?: boolean
}) {
  return (
    <details className="card overflow-hidden" open={defaultOpen}>
      <summary className="bg-surface-2 border-line cursor-pointer border-b px-3 py-2 text-sm font-medium select-none">
        {title}
      </summary>
      <pre className="bg-code-bg text-code-fg max-h-96 overflow-auto p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words">
        {output.trim() || '(sem saída)'}
      </pre>
    </details>
  )
}

export function shortHash(hash: string): string {
  return hash.slice(0, 7)
}

/** Mensagem · autor · quando (compacto, para listas). */
export function CommitLine({ commit }: { commit: Commit }) {
  return (
    <div className="min-w-0 text-xs">
      <div className="truncate" title={commit.message}>
        <span className="text-muted font-mono">{shortHash(commit.hash)}</span> {commit.message}
      </div>
      <div className="text-muted">
        {commit.author} · <span title={formatDateTime(commit.at)}>{relativeTime(commit.at)}</span>
      </div>
    </div>
  )
}
