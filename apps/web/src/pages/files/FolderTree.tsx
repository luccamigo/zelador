// Árvore de pastas carregada sob demanda: cada nó aberto faz o seu `files.list` (o mesmo cache da lista).
import type { FileEntry } from '@capataz/shared'
import { joinPath } from '../../lib/files'
import { useOp } from '../../lib/queries'

export const TRASH_DIR = '.capataz-trash'

/** Entradas visíveis: a lixeira interna nunca aparece na raiz. */
export function visibleEntries(path: string, entries: FileEntry[]): FileEntry[] {
  return path === '' ? entries.filter((e) => e.name !== TRASH_DIR) : entries
}

const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })
export const compareNames = (a: string, b: string) => collator.compare(a, b)

interface TreeProps {
  root: string
  rootLabel: string
  selected: string
  onSelect: (path: string) => void
  expanded: Set<string>
  onToggle: (path: string, open: boolean) => void
  /** Pastas que não podem ser escolhidas (ex.: destino de mover dentro de si mesma). */
  disabled?: (path: string) => boolean
}

export function FolderTree(props: TreeProps) {
  return (
    <div role="tree" aria-label="Pastas" className="text-sm">
      <TreeNode {...props} path="" name={props.rootLabel} depth={0} />
    </div>
  )
}

function TreeNode({
  root,
  path,
  name,
  depth,
  selected,
  onSelect,
  expanded,
  onToggle,
  disabled,
}: TreeProps & { path: string; name: string; depth: number }) {
  const open = expanded.has(path)
  const q = useOp('files.list', { root, path }, { enabled: open, staleTime: 10_000 })
  const dirs = q.data
    ? visibleEntries(path, q.data.entries)
        .filter((e) => e.type === 'dir')
        .sort((a, b) => compareNames(a.name, b.name))
    : []
  const isSel = selected === path
  const off = disabled?.(path) ?? false

  return (
    <div role="treeitem" aria-expanded={open} aria-selected={isSel}>
      <div
        className={`group flex items-center gap-0.5 rounded-md pr-1 ${isSel ? 'bg-accent-soft text-fg' : 'hover:bg-surface-2'} ${off ? 'opacity-40' : ''}`}
        style={{ paddingLeft: `${depth * 12}px` }}
      >
        <button
          type="button"
          className="text-muted hover:text-fg flex h-6 w-5 shrink-0 items-center justify-center"
          aria-label={open ? `Recolher ${name}` : `Expandir ${name}`}
          onClick={() => onToggle(path, !open)}
        >
          <span className={`inline-block text-[10px] transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
        </button>
        <button
          type="button"
          disabled={off}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left disabled:cursor-not-allowed"
          title={path || name}
          onClick={() => {
            onSelect(path)
            if (!open) onToggle(path, true)
          }}
        >
          <FolderIcon />
          <span className={`truncate ${depth === 0 ? 'font-semibold' : ''}`}>{name}</span>
        </button>
      </div>
      {open && (
        <div role="group">
          {q.isPending && (
            <div className="text-muted py-0.5 text-xs" style={{ paddingLeft: `${(depth + 1) * 12 + 20}px` }}>
              carregando…
            </div>
          )}
          {q.isError && (
            <div className="text-err py-0.5 text-xs" style={{ paddingLeft: `${(depth + 1) * 12 + 20}px` }}>
              erro ao listar
            </div>
          )}
          {dirs.map((d) => (
            <TreeNode
              key={d.name}
              root={root}
              rootLabel=""
              path={joinPath(path, d.name)}
              name={d.name}
              depth={depth + 1}
              selected={selected}
              onSelect={onSelect}
              expanded={expanded}
              onToggle={onToggle}
              disabled={disabled}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function FolderIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} text-accent shrink-0`} fill="currentColor" aria-hidden>
      <path
        d="M3 6.5A1.5 1.5 0 014.5 5h4.38a1.5 1.5 0 011.06.44L11.5 7h8A1.5 1.5 0 0121 8.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5v-11z"
        opacity="0.85"
      />
    </svg>
  )
}

export function FileIcon({ type, className = 'h-4 w-4' }: { type: FileEntry['type']; className?: string }) {
  if (type === 'dir') return <FolderIcon className={className} />
  return (
    <svg
      viewBox="0 0 24 24"
      className={`${className} text-muted shrink-0`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 3h8l5 5v12a1 1 0 01-1 1H6a1 1 0 01-1-1V4a1 1 0 011-1z" />
      <path d="M14 3v5h5" />
      {type === 'symlink' && <path d="M9 15h6m-2-2l2 2-2 2" strokeLinecap="round" />}
    </svg>
  )
}
