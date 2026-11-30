// Explorador de arquivos "como no Windows": árvore à esquerda, lista/grade com seleção múltipla,
// menu de contexto, atalhos de teclado, arrastar e soltar para enviar, pré-visualização e lixeira.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { FileEntry, FileRoot } from '@capataz/shared'
import { useAuth } from '../../auth/AuthContext'
import { callOp, HttpError } from '../../lib/api'
import {
  ancestors,
  baseName,
  joinPath,
  parentPath,
  previewKind,
  rawUrl,
  suggestFreeName,
  triggerDownload,
} from '../../lib/files'
import { formatBytes, formatDateTime, relativeTime } from '../../lib/format'
import { FILE_READS, opKey, useOp, useOpMutation } from '../../lib/queries'
import { useToast } from '../../components/Toast'
import { useHost } from '../../lib/host'
import { Empty, ErrorBox, PageHeader, Segmented, Spinner } from '../../components/ui'
import { MoveCopyDialog, NameDialog } from './dialogs'
import { FilePreview } from './FilePreview'
import { compareNames, FileIcon, FolderTree, visibleEntries } from './FolderTree'
import { TrashView } from './TrashView'
import { UploadPanel, useUploads } from './uploads'

const MODE_BADGE: Record<FileRoot['mode'], { label: string; cls: string } | null> = {
  ro: { label: 'somente leitura', cls: 'bg-surface-3 text-muted' },
  admin: { label: 'só Admin escreve', cls: 'bg-warn-soft text-warn' },
  rw: null,
}

export function FilesPage() {
  const roots = useOp('files.roots', {}, { staleTime: 60_000 })
  const [params, setParams] = useSearchParams()
  const rootId = params.get('root')
  const path = params.get('path') ?? ''
  const trash = params.get('view') === 'trash'
  const root = roots.data?.find((r) => r.id === rootId)

  useEffect(() => {
    const first = roots.data?.[0]
    if (first && !root)
      setParams(
        (p) => {
          const n = new URLSearchParams(p)
          n.set('root', first.id)
          return n
        },
        { replace: true },
      )
  }, [roots.data, root, setParams])

  useEffect(() => {
    if (!root || params.get('enviar') !== '1') return
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('input[type=file]')?.click())
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        n.delete('enviar')
        return n
      },
      { replace: true },
    )
  }, [root, params, setParams])
  return (
    <>
      <PageHeader
        title="Arquivos"
        actions={
          roots.data && root ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                className="select h-8 w-auto"
                aria-label="Raiz"
                value={root.id}
                onChange={(e) => setParams({ root: e.target.value })}
              >
                {roots.data.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
              {MODE_BADGE[root.mode] && (
                <span className={`badge ${MODE_BADGE[root.mode]!.cls}`}>{MODE_BADGE[root.mode]!.label}</span>
              )}
              {root.mode !== 'ro' && !root.writable && <span className="badge">sem permissão de escrita</span>}
            </div>
          ) : undefined
        }
        subtitle={
          root ? (
            <span className="font-mono text-xs break-all">{root.path}</span>
          ) : (
            'Arquivos do servidor, dentro das pastas liberadas.'
          )
        }
      />
      {roots.data && (
        <div className="file-root-chips" role="group" aria-label="Raízes">
          {roots.data.map((r) => (
            <button
              key={r.id}
              className="btn"
              aria-pressed={root?.id === r.id}
              onClick={() => setParams({ root: r.id })}
            >
              {r.label}
            </button>
          ))}
        </div>
      )}
      {roots.isPending && <Spinner label="Carregando raízes…" />}
      {roots.isError && <ErrorBox error={roots.error} onRetry={() => void roots.refetch()} />}
      {roots.data && roots.data.length === 0 && (
        <Empty>Nenhuma pasta foi liberada para o explorador neste servidor.</Empty>
      )}
      {root && (
        <Explorer
          key={root.id}
          root={root}
          path={path}
          trash={trash}
          go={(p) => setParams(p ? { root: root.id, path: p } : { root: root.id })}
          showTrash={(on) =>
            setParams(on ? { root: root.id, view: 'trash' } : path ? { root: root.id, path } : { root: root.id })
          }
        />
      )}
    </>
  )
}

type SortKey = 'name' | 'size' | 'mtime' | 'owner' | 'mode'
type ViewMode = 'list' | 'grid'
type DialogState = { kind: 'rename'; name: string } | { kind: 'mkdir' } | { kind: 'move' } | { kind: 'copy' } | null

const VIEW_KEY = 'capataz.files.view'

function readViewMode(): ViewMode {
  try {
    return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

function isTyping(el: EventTarget | null): boolean {
  return (
    el instanceof HTMLElement &&
    (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  )
}

interface ExplorerProps {
  root: FileRoot
  path: string
  trash: boolean
  go: (path: string) => void
  showTrash: (on: boolean) => void
}

function Explorer({ root, path, trash, go, showTrash }: ExplorerProps) {
  /** Raiz "Servidor (/)": só Admin, sem lixeira (excluir apaga de vez, com confirmação). */
  const isHostRoot = root.id === 'servidor'
  const { can } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const canWrite = root.writable && can('files.write')
  const { hostId } = useHost()
  const canUpload = canWrite
  const listing = useOp('files.list', { root: root.id, path }, { refetchInterval: 15_000, enabled: !trash })

  // Árvore: abre os ancestrais da pasta atual.
  const [expanded, setExpanded] = useState(() => new Set(['', ...ancestors(path)]))
  useEffect(() => {
    setExpanded((s) => {
      const missing = ['', ...ancestors(path)].filter((p) => !s.has(p))
      return missing.length ? new Set([...s, ...missing]) : s
    })
  }, [path])
  const toggle = (p: string, open: boolean) =>
    setExpanded((s) => {
      const n = new Set(s)
      if (open) n.add(p)
      else n.delete(p)
      return n
    })

  const [viewMode, setViewModeState] = useState<ViewMode>(readViewMode)
  const setViewMode = (v: ViewMode) => {
    setViewModeState(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // armazenamento indisponível: só não lembra
    }
  }
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 })
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<Set<string>>(() => new Set())
  const anchor = useRef<number | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const uploads = useUploads()
  const fileInput = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const coarse = useMemo(() => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches, [])

  useEffect(() => {
    setSel(new Set())
    anchor.current = null
    setFilter('')
    setMenu(null)
  }, [path])

  const entries = useMemo(() => (listing.data ? visibleEntries(path, listing.data.entries) : []), [listing.data, path])
  const names = useMemo(() => new Set(entries.map((e) => e.name)), [entries])
  const items = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const xs = f ? entries.filter((e) => e.name.toLowerCase().includes(f)) : [...entries]
    const cmp = (a: FileEntry, b: FileEntry): number => {
      switch (sort.key) {
        case 'size':
          return a.size - b.size
        case 'mtime':
          return a.mtime - b.mtime
        case 'owner':
          return a.uid - b.uid || a.gid - b.gid
        case 'mode':
          return a.mode.localeCompare(b.mode)
        default:
          return compareNames(a.name, b.name)
      }
    }
    return xs.sort((a, b) => {
      const ad = a.type === 'dir' ? 0 : 1
      const bd = b.type === 'dir' ? 0 : 1
      if (ad !== bd) return ad - bd // pastas sempre primeiro
      return cmp(a, b) * sort.dir || compareNames(a.name, b.name)
    })
  }, [entries, filter, sort])
  const selected = items.filter((e) => sel.has(e.name))
  const single = selected.length === 1 ? selected[0]! : null

  // --- Mutações ---
  const mkdir = useOpMutation('files.mkdir', {
    success: (_o, input) => `Pasta ${baseName(input.path)} criada.`,
    errorPrefix: () => 'Nova pasta',
    invalidate: FILE_READS,
    onSuccess: () => setDialog(null),
  })
  const rename = useOpMutation('files.move', {
    success: (_o, input) => `Renomeado para ${baseName(input.to)}.`,
    errorPrefix: () => 'Renomear',
    invalidate: FILE_READS,
    onSuccess: (_o, input) => {
      setDialog(null)
      setSel(new Set([baseName(input.to)]))
    },
  })
  const trashOp = useOpMutation('files.trash', {
    success: (out) =>
      isHostRoot
        ? `${out.moved} ${out.moved === 1 ? 'item apagado' : 'itens apagados'} de vez.`
        : `${out.moved} ${out.moved === 1 ? 'item movido' : 'itens movidos'} para a lixeira.`,
    errorPrefix: () => 'Excluir',
    invalidate: FILE_READS,
    onSuccess: () => setSel(new Set()),
  })

  // --- Ações ---
  const open = async (e: FileEntry) => {
    const p = joinPath(path, e.name)
    if (e.type === 'dir') return go(p)
    if (e.type === 'symlink') {
      if (e.outside) {
        toast.push({ kind: 'info', text: `${e.name} aponta para fora da raiz e não é seguido.` })
        return
      }
      try {
        await qc.fetchQuery({
          queryKey: opKey('files.list', { root: root.id, path: p }),
          queryFn: () => callOp('files.list', { root: root.id, path: p }),
        })
        return go(p)
      } catch {
        // não é pasta: abre como arquivo
      }
    }
    setPreview(p)
  }
  const download = (xs: FileEntry[]) => {
    xs.forEach((e, i) => window.setTimeout(() => triggerDownload(hostId, root.id, joinPath(path, e.name)), i * 400))
  }
  const doTrash = (xs: FileEntry[]) => {
    if (!canWrite || !xs.length || trashOp.isPending) return
    trashOp.mutate({ root: root.id, paths: xs.map((e) => joinPath(path, e.name)) })
  }
  const goUp = () => {
    if (path) go(parentPath(path))
  }

  // --- Seleção ---
  const focusList = () => listRef.current?.focus({ preventScroll: true })
  const selectIndex = (idx: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const item = items[idx]
    if (!item) return
    const additive = e.ctrlKey || e.metaKey
    if (e.shiftKey && anchor.current !== null) {
      const a = Math.min(anchor.current, idx)
      const b = Math.max(anchor.current, idx)
      const range = items.slice(a, b + 1).map((x) => x.name)
      setSel((prev) => new Set([...(additive ? prev : []), ...range]))
      return
    }
    anchor.current = idx
    if (additive) {
      setSel((prev) => {
        const n = new Set(prev)
        if (n.has(item.name)) n.delete(item.name)
        else n.add(item.name)
        return n
      })
    } else setSel(new Set([item.name]))
  }
  const toggleCheck = (idx: number) => {
    const item = items[idx]
    if (!item) return
    anchor.current = idx
    setSel((prev) => {
      const n = new Set(prev)
      if (n.has(item.name)) n.delete(item.name)
      else n.add(item.name)
      return n
    })
  }
  const onItemClick = (e: MouseEvent, idx: number) => {
    focusList()
    // Toque: um toque abre (como no celular), a não ser que já esteja selecionando.
    if (coarse && !e.shiftKey && !e.ctrlKey && !e.metaKey && sel.size === 0) {
      const item = items[idx]
      if (item) void open(item)
      return
    }
    if (coarse && sel.size > 0 && !e.shiftKey) return toggleCheck(idx)
    selectIndex(idx, e)
  }
  const onItemContext = (e: MouseEvent, idx: number) => {
    e.preventDefault()
    e.stopPropagation()
    const item = items[idx]
    if (item && !sel.has(item.name)) {
      anchor.current = idx
      setSel(new Set([item.name]))
    }
    setMenu({ x: e.clientX, y: e.clientY })
  }

  useLayoutEffect(() => {
    if (anchor.current === null) return
    listRef.current?.querySelector(`[data-idx="${anchor.current}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isTyping(e.target)) return
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSel(new Set(items.map((x) => x.name)))
    } else if (e.key === 'Enter') {
      if (single) {
        e.preventDefault()
        void open(single)
      }
    } else if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) {
      e.preventDefault()
      doTrash(selected)
    } else if (e.key === 'Backspace') {
      e.preventDefault()
      goUp()
    } else if (e.key === 'F2') {
      e.preventDefault()
      if (canWrite && single) setDialog({ kind: 'rename', name: single.name })
    } else if (e.key === 'Escape') {
      setSel(new Set())
      setMenu(null)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!items.length) return
      const cur = anchor.current ?? -1
      const next = Math.max(0, Math.min(items.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)))
      if (e.shiftKey && anchor.current !== null) {
        setSel((prev) => new Set([...prev, items[next]!.name]))
        anchor.current = next
      } else selectIndex(next, { shiftKey: false, ctrlKey: false, metaKey: false })
    }
  }

  // --- Arrastar e soltar ---
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
  const onDragEnter = (e: DragEvent) => {
    if (!hasFiles(e) || !canUpload) return
    e.preventDefault()
    dragDepth.current++
    setDragging(true)
  }
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e) || !canUpload) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (e: DragEvent) => {
    if (!hasFiles(e) || !canUpload) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e) || !canUpload) return
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const files: File[] = []
    let skippedDirs = 0
    const list = Array.from(e.dataTransfer.items ?? [])
    if (list.length) {
      for (const it of list) {
        if (it.kind !== 'file') continue
        const entry = it.webkitGetAsEntry?.()
        if (entry?.isDirectory) {
          skippedDirs++
          continue
        }
        const f = it.getAsFile()
        if (f) files.push(f)
      }
    } else files.push(...Array.from(e.dataTransfer.files))
    if (skippedDirs)
      toast.push({ kind: 'info', text: 'Pastas não são enviadas: envie os arquivos de dentro delas (ou um .tar.gz).' })
    if (files.length) uploads.add(root.id, path, files)
  }

  if (trash)
    return <TrashView root={root.id} rootLabel={root.label} canWrite={canWrite} onBack={() => showTrash(false)} />

  const usedBy = listing.data?.usedBy ?? []
  const totalSel = selected.reduce((s, e) => s + (e.type === 'file' ? e.size : 0), 0)

  const menuItems: MenuEntry[] = selected.length
    ? [
        { label: 'Abrir', hint: 'Enter', disabled: !single, run: () => single && void open(single) },
        { label: 'Baixar', run: () => download(selected) },
        null,
        {
          label: 'Renomear',
          hint: 'F2',
          disabled: !canWrite || !single,
          run: () => single && setDialog({ kind: 'rename', name: single.name }),
        },
        { label: 'Mover para…', disabled: !canWrite, run: () => setDialog({ kind: 'move' }) },
        { label: 'Copiar para…', disabled: !canWrite, run: () => setDialog({ kind: 'copy' }) },
        null,
        {
          label: isHostRoot ? 'Apagar de vez' : 'Mandar para a lixeira',
          hint: 'Del',
          danger: true,
          disabled: !canWrite,
          run: () => doTrash(selected),
        },
      ]
    : [
        { label: 'Nova pasta', disabled: !canWrite, run: () => setDialog({ kind: 'mkdir' }) },
        { label: 'Enviar arquivos…', disabled: !canUpload, run: () => fileInput.current?.click() },
        null,
        { label: 'Atualizar', run: () => void listing.refetch() },
        {
          label: 'Selecionar tudo',
          hint: 'Ctrl+A',
          disabled: !items.length,
          run: () => setSel(new Set(items.map((x) => x.name))),
        },
      ]

  const noWrite = canWrite
    ? undefined
    : root.mode === 'ro'
      ? 'Esta raiz é somente leitura'
      : 'Você não pode escrever nesta raiz'

  return (
    <div className="file-explorer grid grid-cols-1 gap-3 md:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="card hidden h-fit max-h-[calc(100dvh-8rem)] overflow-auto p-1.5 md:sticky md:top-16 md:block">
        <FolderTree
          root={root.id}
          rootLabel={root.label}
          selected={path}
          onSelect={go}
          expanded={expanded}
          onToggle={toggle}
        />
      </aside>

      <section className="flex min-w-0 flex-col gap-2" aria-label="Conteúdo da pasta">
        {/* Barra de ferramentas */}
        <div className="file-tools flex flex-wrap items-center gap-1.5">
          <ToolButton label="Abrir" disabled={!single} onClick={() => single && void open(single)} />
          <ToolButton
            label="Baixar"
            disabled={!selected.length}
            onClick={() => download(selected)}
            title={single?.type === 'dir' ? 'Pastas vêm como .tar.gz' : undefined}
          />
          <ToolButton
            label="Renomear"
            disabled={!canWrite || !single}
            title={noWrite ?? 'F2'}
            onClick={() => single && setDialog({ kind: 'rename', name: single.name })}
          />
          <ToolButton
            label="Mover"
            disabled={!canWrite || !selected.length}
            title={noWrite}
            onClick={() => setDialog({ kind: 'move' })}
          />
          <ToolButton
            label="Copiar"
            disabled={!canWrite || !selected.length}
            title={noWrite}
            onClick={() => setDialog({ kind: 'copy' })}
          />
          <ToolButton
            label="Nova pasta"
            disabled={!canWrite}
            title={noWrite}
            onClick={() => setDialog({ kind: 'mkdir' })}
          />
          <ToolButton
            label="Enviar arquivos"
            disabled={!canUpload}
            title={noWrite ?? 'Ou arraste arquivos para a lista'}
            onClick={() => fileInput.current?.click()}
          />
          <ToolButton
            label="Excluir"
            danger
            disabled={!canWrite || !selected.length || trashOp.isPending}
            title={noWrite ?? (isHostRoot ? 'Apagar de vez, com confirmação (Del)' : 'Mandar para a lixeira (Del)')}
            onClick={() => doTrash(selected)}
          />
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length) uploads.add(root.id, path, files)
              e.target.value = ''
            }}
          />
          <div className="ml-auto flex items-center gap-1.5">
            <input
              className="input h-8 w-36 sm:w-48"
              placeholder="Filtrar nesta pasta"
              aria-label="Filtrar por nome"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <Segmented
              label="Modo de exibição"
              options={[
                { id: 'list', label: 'Lista' },
                { id: 'grid', label: 'Grade' },
              ]}
              value={viewMode}
              onChange={setViewMode}
            />
            {!isHostRoot && (
              <button className="btn h-8" onClick={() => showTrash(true)}>
                Ver lixeira
              </button>
            )}
          </div>
        </div>

        {/* Caminho */}
        <nav className="flex min-w-0 flex-wrap items-center gap-0.5 text-sm" aria-label="Caminho">
          <button
            className="btn btn-ghost btn-sm"
            disabled={!path}
            onClick={goUp}
            aria-label="Subir uma pasta"
            title="Subir (Backspace)"
          >
            ↑
          </button>
          <Crumb label={root.label} current={!path} onClick={() => go('')} />
          {ancestors(path).map((p) => (
            <span key={p} className="flex items-center gap-0.5">
              <span className="text-muted">/</span>
              <Crumb label={baseName(p)} current={p === path} onClick={() => go(p)} />
            </span>
          ))}
        </nav>

        {usedBy.length > 0 && (
          <div
            className={`rounded-md px-3 py-2 text-xs ${usedBy.some((u) => u.running) ? 'bg-warn-soft text-warn' : 'bg-info-soft text-info'}`}
            role="note"
          >
            <span className="font-semibold">Esta pasta é usada por: </span>
            {usedBy.map((u, i) => (
              <span key={`${u.container}-${u.destination}`}>
                {i > 0 && ', '}
                <span className="font-mono">{u.container}</span> ({u.running ? 'rodando' : 'parado'}) em{' '}
                <span className="font-mono">{u.destination}</span>
              </span>
            ))}
            .
            {usedBy.some((u) => u.running) && (
              <div className="mt-0.5">
                Editar arquivos de um app rodando pode corrompê-lo (principalmente bancos de dados). Pare o app antes,
                se puder.
              </div>
            )}
          </div>
        )}

        <UploadPanel u={uploads} />

        {/* Lista */}
        <div
          ref={listRef}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onDragEnter={onDragEnter}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onContextMenu={(e) => {
            e.preventDefault()
            setSel(new Set())
            setMenu({ x: e.clientX, y: e.clientY })
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSel(new Set())
          }}
          className={`card relative min-h-[16rem] focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${dragging ? 'ring-accent ring-2' : ''}`}
          aria-label="Arquivos"
        >
          {dragging && (
            <div className="bg-accent-soft/80 pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[10px] text-sm font-semibold">
              Solte para enviar para /{path}
            </div>
          )}
          {listing.isPending && <Spinner label="Carregando pasta…" />}
          {listing.isError && (
            <div className="flex flex-col gap-2 p-3">
              <ErrorBox
                error={
                  listing.error instanceof HttpError && listing.error.status === 404
                    ? new Error('Pasta não encontrada.')
                    : listing.error
                }
                onRetry={() => void listing.refetch()}
              />
              {path && (
                <button className="btn btn-sm self-start" onClick={() => go('')}>
                  Ir para a raiz
                </button>
              )}
            </div>
          )}
          {listing.data && !items.length && (
            <Empty>
              {filter
                ? 'Nada com esse nome nesta pasta.'
                : canWrite
                  ? 'Pasta vazia. Arraste arquivos para cá para enviar.'
                  : 'Pasta vazia.'}
            </Empty>
          )}
          {listing.data && items.length > 0 && viewMode === 'list' && (
            <ListView
              root={root.id}
              items={items}
              sel={sel}
              sort={sort}
              setSort={setSort}
              allSelected={sel.size > 0 && selected.length === items.length}
              onToggleAll={() =>
                setSel(selected.length === items.length ? new Set() : new Set(items.map((x) => x.name)))
              }
              onClick={onItemClick}
              onDoubleClick={(idx) => items[idx] && void open(items[idx])}
              onContext={onItemContext}
              onCheck={toggleCheck}
            />
          )}
          {listing.data && items.length > 0 && viewMode === 'grid' && (
            <GridView
              root={root.id}
              path={path}
              hostId={hostId}
              items={items}
              sel={sel}
              onClick={onItemClick}
              onDoubleClick={(idx) => items[idx] && void open(items[idx])}
              onContext={onItemContext}
            />
          )}
        </div>

        <div className="text-muted flex flex-wrap gap-x-3 px-1 text-xs">
          <span>
            {items.length} {items.length === 1 ? 'item' : 'itens'}
            {filter && entries.length !== items.length && ` (de ${entries.length})`}
          </span>
          {selected.length > 0 && (
            <span>
              {selected.length} selecionado(s){totalSel > 0 && ` · ${formatBytes(totalSel)}`}
            </span>
          )}
          {!canWrite && <span className="ml-auto">{noWrite}</span>}
        </div>
      </section>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />}

      {dialog?.kind === 'mkdir' && (
        <NameDialog
          title="Nova pasta"
          initial={names.has('Nova pasta') ? suggestFreeName('Nova pasta', names) : 'Nova pasta'}
          confirmLabel="Criar"
          taken={names}
          allowUnchanged
          busy={mkdir.isPending}
          onClose={() => setDialog(null)}
          onSubmit={(n) => mkdir.mutate({ root: root.id, path: joinPath(path, n) })}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          title={`Renomear ${dialog.name}`}
          initial={dialog.name}
          confirmLabel="Renomear"
          taken={new Set([...names].filter((n) => n !== dialog.name))}
          busy={rename.isPending}
          onClose={() => setDialog(null)}
          onSubmit={(n) => rename.mutate({ root: root.id, from: joinPath(path, dialog.name), to: joinPath(path, n) })}
        />
      )}
      {(dialog?.kind === 'move' || dialog?.kind === 'copy') && selected.length > 0 && (
        <MoveCopyDialog
          mode={dialog.kind}
          root={root.id}
          rootLabel={root.label}
          from={path}
          paths={selected.map((e) => joinPath(path, e.name))}
          dirs={new Set(selected.filter((e) => e.type === 'dir').map((e) => joinPath(path, e.name)))}
          onClose={() => {
            setDialog(null)
            setSel(new Set())
          }}
        />
      )}
      {preview && <FilePreview root={root.id} path={preview} canWrite={canWrite} onClose={() => setPreview(null)} />}
    </div>
  )
}

function ToolButton({
  label,
  onClick,
  disabled,
  title,
  danger,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  title?: string
  danger?: boolean
}) {
  return (
    <button
      className={`file-tool btn btn-sm ${danger ? 'btn-danger-soft' : ''}`}
      aria-label={label}
      disabled={disabled}
      title={title ?? label}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 24 24"
        width="18"
        height="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={TOOL_ICONS[label] ?? 'M5 12h14M12 5v14'} />
      </svg>
      <span className="tool-label">{label}</span>
    </button>
  )
}

const TOOL_ICONS: Record<string, string> = {
  Abrir: 'M3 8h7l2 2h9l-3 10H3zM3 8V4h7l2 2h6v4',
  Baixar: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
  Renomear: 'M4 17 17 4l3 3L7 20H4zM14 7l3 3',
  Mover: 'M4 6h7l2 2h7v12H4zM12 13h9m-3-3 3 3-3 3',
  Copiar: 'M8 8h13v13H8zM16 8V3H3v13h5',
  'Nova pasta': 'M3 7h7l2 2h9v11H3zM13 12v6m-3-3h6',
  'Enviar arquivos': 'M12 16V3m-5 5 5-5 5 5M4 17v4h16v-4',
  Excluir: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
}

function Crumb({ label, current, onClick }: { label: string; current: boolean; onClick: () => void }) {
  return (
    <button
      className={`max-w-[12rem] truncate rounded px-1.5 py-0.5 ${current ? 'font-semibold' : 'text-muted hover:bg-surface-2 hover:text-fg'}`}
      aria-current={current ? 'page' : undefined}
      onClick={onClick}
      title={label}
    >
      {label}
    </button>
  )
}

// --- Lista ---------------------------------------------------------------------------------

interface ItemHandlers {
  onClick: (e: MouseEvent, idx: number) => void
  onDoubleClick: (idx: number) => void
  onContext: (e: MouseEvent, idx: number) => void
}

function SortHeader({
  k,
  label,
  sort,
  setSort,
  className = '',
}: {
  k: SortKey
  label: string
  sort: { key: SortKey; dir: 1 | -1 }
  setSort: (s: { key: SortKey; dir: 1 | -1 }) => void
  className?: string
}) {
  const active = sort.key === k
  return (
    <th
      scope="col"
      className={className}
      aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
    >
      <button
        className="hover:text-fg inline-flex items-center gap-1"
        onClick={() => setSort({ key: k, dir: active ? (sort.dir === 1 ? -1 : 1) : 1 })}
      >
        {label}
        <span className={active ? '' : 'invisible'}>{sort.dir === 1 ? '▲' : '▼'}</span>
      </button>
    </th>
  )
}

function ListView({
  items,
  sel,
  sort,
  setSort,
  allSelected,
  onToggleAll,
  onClick,
  onDoubleClick,
  onContext,
  onCheck,
}: ItemHandlers & {
  root: string
  items: FileEntry[]
  sel: Set<string>
  sort: { key: SortKey; dir: 1 | -1 }
  setSort: (s: { key: SortKey; dir: 1 | -1 }) => void
  allSelected: boolean
  onToggleAll: () => void
  onCheck: (idx: number) => void
}) {
  return (
    <div className="overflow-x-auto">
      <table className="table select-none">
        <thead>
          <tr>
            <th scope="col" className="w-8">
              <input type="checkbox" aria-label="Selecionar tudo" checked={allSelected} onChange={onToggleAll} />
            </th>
            <SortHeader k="name" label="Nome" sort={sort} setSort={setSort} />
            <SortHeader
              k="size"
              label="Tamanho"
              sort={sort}
              setSort={setSort}
              className="hidden text-right sm:table-cell"
            />
            <SortHeader k="mtime" label="Modificado" sort={sort} setSort={setSort} className="hidden md:table-cell" />
            <SortHeader k="owner" label="Dono" sort={sort} setSort={setSort} className="hidden lg:table-cell" />
            <SortHeader k="mode" label="Modo" sort={sort} setSort={setSort} className="hidden lg:table-cell" />
          </tr>
        </thead>
        <tbody>
          {items.map((e, idx) => {
            const on = sel.has(e.name)
            return (
              <tr
                key={e.name}
                data-idx={idx}
                aria-selected={on}
                className={`cursor-default ${on ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
                onClick={(ev) => onClick(ev, idx)}
                onDoubleClick={() => onDoubleClick(idx)}
                onContextMenu={(ev) => onContext(ev, idx)}
              >
                <td onClick={(ev) => ev.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Selecionar ${e.name}`}
                    checked={on}
                    onChange={() => onCheck(idx)}
                  />
                </td>
                <td className="max-w-0 min-w-[10rem]">
                  <div className="flex min-w-0 items-center gap-2">
                    <FileIcon type={e.type} />
                    <span className="truncate" title={e.name}>
                      {e.name}
                    </span>
                    {e.type === 'symlink' && (
                      <span className="badge shrink-0">{e.outside ? 'link externo' : 'link'}</span>
                    )}
                  </div>
                  <div className="text-muted mt-0.5 pl-6 text-[11px] sm:hidden">
                    {e.type === 'dir' ? 'pasta' : formatBytes(e.size)} · {relativeTime(e.mtime)}
                  </div>
                </td>
                <td className="text-muted hidden text-right whitespace-nowrap tabular-nums sm:table-cell">
                  {e.type === 'dir' ? '—' : formatBytes(e.size)}
                </td>
                <td className="text-muted hidden whitespace-nowrap md:table-cell" title={formatDateTime(e.mtime)}>
                  {formatDateTime(e.mtime)}
                </td>
                <td className="text-muted hidden font-mono text-xs whitespace-nowrap lg:table-cell">
                  {e.uid}:{e.gid}
                </td>
                <td className="text-muted hidden font-mono text-xs whitespace-nowrap lg:table-cell">{e.mode}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const THUMB_MAX = 5 * 1024 * 1024

function GridView({
  root,
  path,
  items,
  sel,
  onClick,
  onDoubleClick,
  onContext,
  hostId,
}: ItemHandlers & { root: string; path: string; items: FileEntry[]; sel: Set<string>; hostId: string }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1 p-2 select-none">
      {items.map((e, idx) => {
        const on = sel.has(e.name)
        const thumb = e.type === 'file' && previewKind(e.name) === 'image' && e.size <= THUMB_MAX
        return (
          <li
            key={e.name}
            data-idx={idx}
            aria-selected={on}
            className={`flex cursor-default flex-col items-center gap-1 rounded-md p-2 text-center ${on ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
            onClick={(ev) => onClick(ev, idx)}
            onDoubleClick={() => onDoubleClick(idx)}
            onContextMenu={(ev) => onContext(ev, idx)}
            title={e.name}
          >
            {thumb ? (
              <img
                src={rawUrl(hostId, root, joinPath(path, e.name))}
                alt=""
                loading="lazy"
                className="h-12 w-12 rounded object-cover"
              />
            ) : (
              <FileIcon type={e.type} className="h-12 w-12" />
            )}
            <span className="line-clamp-2 w-full text-xs break-all">{e.name}</span>
          </li>
        )
      })}
    </ul>
  )
}

// --- Menu de contexto ----------------------------------------------------------------------

type MenuEntry = { label: string; hint?: string; disabled?: boolean; danger?: boolean; run: () => void } | null

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)),
    })
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [x, y])

  useEffect(() => {
    const onDown = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('touchstart', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('touchstart', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      role="menu"
      className="card fixed z-50 min-w-48 py-1 text-sm"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map(
        (it, i): ReactNode =>
          it === null ? (
            <div key={i} className="border-line my-1 border-t" role="separator" />
          ) : (
            <button
              key={i}
              role="menuitem"
              disabled={it.disabled}
              className={`flex w-full items-center gap-4 px-3 py-1.5 text-left disabled:opacity-40 ${it.danger ? 'text-err' : ''} hover:bg-surface-2 focus:bg-surface-2 focus:outline-none disabled:hover:bg-transparent`}
              onClick={() => {
                onClose()
                it.run()
              }}
            >
              <span className="flex-1">{it.label}</span>
              {it.hint && <span className="text-muted text-xs">{it.hint}</span>}
            </button>
          ),
      )}
    </div>
  )
}
