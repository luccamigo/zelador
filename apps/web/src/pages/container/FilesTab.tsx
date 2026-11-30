// Aba "Arquivos" do container: navegar pelas pastas de dentro dele, abrir texto (somente leitura) e baixar.
// Listar usa o shell do container (precisa dele rodando); ler e baixar usam a API archive (funcionam parado).
import { lazy, Suspense, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ContainerFsEntry } from '@capataz/shared'
import { callOp, HttpError } from '../../lib/api'
import { containerDownloadUrl, langFor } from '../../lib/files'
import { formatBytes, formatDateTime } from '../../lib/format'
import { useHost } from '../../lib/host'
import { opKey, useOp } from '../../lib/queries'
import { Dialog } from '../../components/Dialog'
import { Empty, ErrorBox, Spinner } from '../../components/ui'
import { FileIcon } from '../files/FolderTree'

const CodeEditor = lazy(() => import('../../components/CodeEditor'))

/** `/a/b` + `c` → `/a/b/c` */
export function joinAbs(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function parentAbs(path: string): string {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '/' : path.slice(0, i)
}

function baseAbs(path: string): string {
  return path === '/' ? '/' : path.slice(path.lastIndexOf('/') + 1)
}

/** `/a/b/c` → ['/a', '/a/b', '/a/b/c'] */
function ancestorsAbs(path: string): string[] {
  if (path === '/') return []
  const parts = path.split('/').filter(Boolean)
  return parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`)
}

/** Normaliza o que o usuário digitou: absoluto, sem barras repetidas nem no fim. null = inválido. */
export function normalizeTyped(raw: string): string | null {
  const t = raw.trim()
  if (!t) return null
  const parts = t.split('/').filter((p) => p && p !== '.')
  if (parts.includes('..') || t.includes('\0')) return null
  return `/${parts.join('/')}`
}

const ICON_TYPE: Record<ContainerFsEntry['type'], 'file' | 'dir' | 'symlink' | 'other'> = {
  file: 'file',
  dir: 'dir',
  link: 'symlink',
  other: 'other',
}

interface Props {
  containerRef: string
  running: boolean
  path: string
  onPath: (path: string) => void
}

export function FilesTab({ containerRef, running, path, onPath }: Props) {
  const { hostId } = useHost()
  const qc = useQueryClient()
  const list = useOp('container.fs_list', { ref: containerRef, path }, { refetchOnWindowFocus: false, retry: false })
  const [open, setOpen] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [typedError, setTypedError] = useState<string | null>(null)
  const [jumping, setJumping] = useState(false)
  const dl = (p: string) => containerDownloadUrl(hostId, containerRef, p)

  /** Pasta: entra; arquivo (ou link para arquivo): abre. */
  const go = async (target: string) => {
    try {
      await qc.fetchQuery({
        queryKey: opKey('container.fs_list', { ref: containerRef, path: target }, hostId),
        queryFn: () => callOp('container.fs_list', { ref: containerRef, path: target }, undefined, hostId),
        retry: false,
      })
      onPath(target)
    } catch (err) {
      // 404 = não é pasta: tenta como arquivo (o visualizador mostra o erro se também não for).
      if (err instanceof HttpError && err.status === 404) {
        onPath(parentAbs(target))
        setOpen(target)
        return
      }
      // Parado / sem shell: a lista mostra o motivo; ler arquivo ainda funciona pela API archive.
      onPath(target)
    }
  }

  const jump = async (e: FormEvent) => {
    e.preventDefault()
    const p = normalizeTyped(typed)
    if (!p) {
      setTypedError('Use um caminho absoluto, sem "..", como /config.')
      return
    }
    setTypedError(null)
    setJumping(true)
    try {
      await go(p)
      setTyped('')
    } finally {
      setJumping(false)
    }
  }

  const openEntry = (e: ContainerFsEntry) => {
    const p = joinAbs(path, e.name)
    if (e.type === 'dir') onPath(p)
    else if (e.type === 'file') setOpen(p)
    else if (e.type === 'link') void go(p)
  }

  const err = list.error
  const status = err instanceof HttpError ? err.status : 0

  return (
    <div className="flex flex-col gap-2">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => void jump(e)}>
        <input
          className="input min-w-0 flex-1 basis-48 font-mono"
          value={typed}
          placeholder="Ir para… ex.: /config"
          aria-label="Ir para o caminho"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            setTyped(e.target.value)
            setTypedError(null)
          }}
        />
        <button type="submit" className="btn" disabled={!typed.trim() || jumping}>
          {jumping ? 'Indo…' : 'Ir'}
        </button>
        {typedError && <div className="text-err w-full text-xs">{typedError}</div>}
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5 text-sm" aria-label="Caminho">
          <button
            className="btn btn-ghost btn-sm"
            disabled={path === '/'}
            onClick={() => onPath(parentAbs(path))}
            aria-label="Subir uma pasta"
          >
            ↑
          </button>
          <Crumb label="/" title="Raiz do container" current={path === '/'} onClick={() => onPath('/')} />
          {ancestorsAbs(path).map((p, i) => (
            <span key={p} className="flex min-w-0 items-center gap-0.5">
              {i > 0 && <span className="text-muted">/</span>}
              <Crumb label={baseAbs(p)} current={p === path} onClick={() => onPath(p)} />
            </span>
          ))}
        </nav>
        <button className="btn btn-sm" disabled={list.isFetching} onClick={() => void list.refetch()}>
          Atualizar
        </button>
        <a className="btn btn-sm" href={dl(path)} download title="A pasta vem como .tar">
          Baixar pasta
        </a>
      </div>

      {list.isPending && <Spinner label="Listando…" />}
      {list.isError && (
        <div className="flex flex-col gap-2">
          <ErrorBox error={err} onRetry={() => void list.refetch()} />
          {(status === 409 || status === 404) && (
            <div className="bg-surface-2 text-muted flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-xs">
              <span className="flex-1">
                {status === 404
                  ? 'Se for um arquivo, dá para abrir ou baixar direto.'
                  : !running
                    ? 'Com o container parado não dá para listar, mas abrir e baixar pelo caminho funcionam: digite o caminho acima.'
                    : 'Sem shell não dá para listar, mas abrir e baixar pelo caminho funcionam: digite o caminho acima.'}
              </span>
              {path !== '/' && (
                <>
                  <button className="btn btn-sm" onClick={() => setOpen(path)}>
                    Abrir {baseAbs(path)}
                  </button>
                  <a className="btn btn-sm" href={dl(path)} download>
                    Baixar {baseAbs(path)}
                  </a>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {list.data && <Listing entries={list.data.entries} path={path} dl={dl} onOpen={openEntry} />}

      {open && <FileViewer containerRef={containerRef} path={open} href={dl(open)} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Crumb({
  label,
  title,
  current,
  onClick,
}: {
  label: string
  title?: string
  current: boolean
  onClick: () => void
}) {
  return (
    <button
      className={`min-w-0 truncate rounded px-1.5 py-0.5 font-mono ${current ? 'text-fg font-semibold' : 'text-muted hover:text-fg hover:bg-surface-2'}`}
      aria-current={current ? 'page' : undefined}
      title={title ?? label}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

function Listing({
  entries,
  path,
  dl,
  onOpen,
}: {
  entries: ContainerFsEntry[]
  path: string
  dl: (p: string) => string
  onOpen: (e: ContainerFsEntry) => void
}) {
  if (!entries.length) return <Empty>Pasta vazia.</Empty>
  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Nome</th>
              <th scope="col" className="hidden text-right sm:table-cell">
                Tamanho
              </th>
              <th scope="col" className="hidden md:table-cell">
                Modificado
              </th>
              <th scope="col" className="hidden lg:table-cell">
                Modo
              </th>
              <th scope="col" className="hidden lg:table-cell">
                Dono
              </th>
              <th scope="col" className="w-10">
                <span className="sr-only">Ações</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const openable = e.type !== 'other'
              return (
                <tr key={e.name} className="hover:bg-surface-2">
                  <td className="max-w-0 min-w-[10rem]">
                    <div className="flex min-w-0 items-center gap-2">
                      <FileIcon type={ICON_TYPE[e.type]} />
                      {openable ? (
                        <button
                          className="min-w-0 truncate text-left hover:underline"
                          title={e.type === 'dir' ? `Abrir a pasta ${e.name}` : `Abrir ${e.name}`}
                          onClick={() => onOpen(e)}
                        >
                          {e.name}
                        </button>
                      ) : (
                        <span className="text-muted min-w-0 truncate" title={e.name}>
                          {e.name}
                        </span>
                      )}
                      {e.type === 'link' && <span className="badge shrink-0">link</span>}
                      {e.type === 'other' && <span className="badge shrink-0">especial</span>}
                    </div>
                    <div className="text-muted mt-0.5 truncate pl-6 text-[11px] sm:hidden">
                      {e.type === 'dir' ? 'pasta' : formatBytes(e.size)} · <span className="font-mono">{e.mode}</span> ·{' '}
                      {e.owner}
                    </div>
                  </td>
                  <td className="text-muted hidden text-right whitespace-nowrap tabular-nums sm:table-cell">
                    {e.type === 'dir' ? '—' : formatBytes(e.size)}
                  </td>
                  <td className="text-muted hidden whitespace-nowrap md:table-cell">
                    {e.mtime > 0 ? formatDateTime(e.mtime) : '—'}
                  </td>
                  <td className="text-muted hidden font-mono text-xs whitespace-nowrap lg:table-cell">{e.mode}</td>
                  <td className="text-muted hidden font-mono text-xs whitespace-nowrap lg:table-cell">{e.owner}</td>
                  <td className="text-right">
                    <a
                      className="btn btn-ghost btn-sm"
                      href={dl(joinAbs(path, e.name))}
                      download
                      aria-label={`Baixar ${e.name}`}
                      title={e.type === 'dir' ? 'Baixar (vem como .tar)' : 'Baixar'}
                    >
                      ↓
                    </a>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function FileViewer({
  containerRef,
  path,
  href,
  onClose,
}: {
  containerRef: string
  path: string
  href: string
  onClose: () => void
}) {
  const name = baseAbs(path)
  const q = useOp(
    'container.fs_read',
    { ref: containerRef, path },
    { staleTime: 0, gcTime: 0, refetchOnWindowFocus: false, refetchInterval: false, retry: false },
  )
  const f = q.data
  return (
    <Dialog open size="xl" title={name} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted min-w-0 flex-1 truncate font-mono" title={path}>
            {path}
          </span>
          {f && <span className="text-muted">{formatBytes(f.size)}</span>}
          <span className="badge">somente leitura</span>
          {f?.binary && <span className="badge bg-warn-soft text-warn">binário</span>}
          {f?.truncated && <span className="badge bg-warn-soft text-warn">truncado</span>}
          <a className="btn btn-sm" href={href} download>
            Baixar
          </a>
          <button className="btn btn-sm" onClick={onClose}>
            Fechar
          </button>
        </div>
        {q.isPending && <Spinner label="Abrindo arquivo…" />}
        {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
        {f && f.binary && (
          <div className="bg-surface-2 flex flex-col items-center gap-2 rounded-md px-4 py-10 text-center text-sm">
            <div className="font-medium">Arquivo binário: não dá para mostrar aqui.</div>
            <a className="btn btn-primary btn-sm" href={href} download>
              Baixar {name}
            </a>
          </div>
        )}
        {f && !f.binary && f.content !== null && (
          <>
            {f.truncated && (
              <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs" role="note">
                Arquivo truncado: mostrando só o primeiro 1 MB de {formatBytes(f.size)}. Baixe para ver tudo.
              </div>
            )}
            <Suspense fallback={<Spinner label="Carregando editor…" />}>
              <CodeEditor
                value={f.content}
                readOnly
                language={langFor(name)}
                label={`Conteúdo de ${name}`}
                className="h-[55vh] min-h-[260px]"
              />
            </Suspense>
          </>
        )}
      </div>
    </Dialog>
  )
}
