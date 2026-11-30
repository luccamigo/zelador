// Fila de envio de arquivos (um por vez), com progresso e tratamento de nome repetido (409).
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { FileListing } from '@capataz/shared'
import { errorMessage, HttpError } from '../../lib/api'
import { joinPath, suggestFreeName, validEntryName } from '../../lib/files'
import { formatBytes } from '../../lib/format'
import { opKey } from '../../lib/queries'
import { isUploadAborted } from '../../lib/upload'
import { uploadFile } from '../../lib/files'
import { useHost } from '../../lib/host'

export interface UploadItem {
  id: number
  /** Servidor de destino, fixado ao entrar na fila (trocar de servidor não desvia o envio). */
  hostId: string
  root: string
  dir: string
  file: File
  name: string
  loaded: number
  status: 'queued' | 'uploading' | 'done' | 'error' | 'conflict' | 'cancelled'
  error?: string
  /** Nome livre sugerido quando o servidor responde 409. */
  suggestion?: string
}

let seq = 0

export function useUploads() {
  const qc = useQueryClient()
  const { hostId } = useHost()
  const [items, setItems] = useState<UploadItem[]>([])
  const active = useRef<{ id: number; abort: () => void } | null>(null)

  const update = useCallback(
    (id: number, patch: Partial<UploadItem>) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x))),
    [],
  )

  useEffect(() => {
    if (active.current) return
    const next = items.find((i) => i.status === 'queued')
    if (!next) return
    const h = uploadFile(next.hostId, next.root, next.dir, next.name, next.file, (p) =>
      update(next.id, { loaded: p.loaded }),
    )
    active.current = { id: next.id, abort: h.abort }
    update(next.id, { status: 'uploading', loaded: 0, error: undefined })
    h.promise.then(
      () => {
        active.current = null
        update(next.id, { status: 'done', loaded: next.file.size })
        void qc.invalidateQueries({ queryKey: opKey('files.list', { root: next.root, path: next.dir }, next.hostId) })
      },
      (err) => {
        active.current = null
        if (isUploadAborted(err)) {
          update(next.id, { status: 'cancelled' })
        } else if (err instanceof HttpError && err.status === 409) {
          const listing = qc.getQueryData<FileListing>(
            opKey('files.list', { root: next.root, path: next.dir }, next.hostId),
          )
          const taken = new Set(listing?.entries.map((e) => e.name) ?? [])
          taken.add(next.name)
          update(next.id, { status: 'conflict', suggestion: suggestFreeName(next.name, taken) })
        } else {
          update(next.id, { status: 'error', error: errorMessage(err) })
        }
      },
    )
  }, [items, qc, update])

  useEffect(() => () => active.current?.abort(), [])

  const add = useCallback(
    (root: string, dir: string, files: File[]) => {
      setItems((xs) => [
        ...xs,
        ...files.map(
          (file): UploadItem => ({ id: ++seq, hostId, root, dir, file, name: file.name, loaded: 0, status: 'queued' }),
        ),
      ])
    },
    [hostId],
  )

  const retryAs = useCallback(
    (id: number, name: string) => update(id, { name, status: 'queued', suggestion: undefined }),
    [update],
  )
  const cancel = useCallback(
    (id: number) => {
      if (active.current?.id === id) active.current.abort()
      else update(id, { status: 'cancelled' })
    },
    [update],
  )
  const clearFinished = useCallback(
    () =>
      setItems((xs) => xs.filter((x) => x.status === 'queued' || x.status === 'uploading' || x.status === 'conflict')),
    [],
  )

  return { items, add, retryAs, cancel, clearFinished }
}

export function UploadPanel({ u }: { u: ReturnType<typeof useUploads> }) {
  if (!u.items.length) return null
  const pending = u.items.filter((i) => i.status === 'queued' || i.status === 'uploading').length
  const conflicts = u.items.filter((i) => i.status === 'conflict').length
  return (
    <div className="card overflow-hidden" aria-label="Envios">
      <div className="bg-surface-2 border-line flex items-center gap-2 border-b px-3 py-1.5 text-xs">
        <span className="font-medium">Envios</span>
        <span className="text-muted">
          {pending ? `${pending} na fila` : conflicts ? `${conflicts} aguardando novo nome` : 'concluído'}
        </span>
        <button className="btn btn-ghost btn-sm ml-auto" onClick={u.clearFinished}>
          Limpar concluídos
        </button>
      </div>
      <ul className="divide-line max-h-56 divide-y overflow-y-auto">
        {u.items.map((i) => (
          <UploadRow key={i.id} i={i} u={u} />
        ))}
      </ul>
    </div>
  )
}

function UploadRow({ i, u }: { i: UploadItem; u: ReturnType<typeof useUploads> }) {
  const [rename, setRename] = useState(i.suggestion ?? i.name)
  useEffect(() => setRename(i.suggestion ?? i.name), [i.suggestion, i.name])
  const pct = i.file.size > 0 ? Math.min(100, Math.round((i.loaded / i.file.size) * 100)) : 100
  const nameErr = validEntryName(rename)
  return (
    <li className="flex flex-col gap-1 px-3 py-1.5 text-xs">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-mono" title={joinPath(i.dir, i.name)}>
          {i.name}
        </span>
        <span className="text-muted shrink-0">{formatBytes(i.file.size)}</span>
        {i.status === 'done' && <span className="badge bg-ok-soft text-ok">enviado</span>}
        {i.status === 'error' && <span className="badge bg-err-soft text-err">erro</span>}
        {i.status === 'cancelled' && <span className="badge">cancelado</span>}
        {i.status === 'queued' && <span className="badge">na fila</span>}
        {i.status === 'uploading' && <span className="text-muted tabular-nums">{pct}%</span>}
        {(i.status === 'queued' || i.status === 'uploading') && (
          <button className="btn btn-ghost btn-sm" aria-label={`Cancelar ${i.name}`} onClick={() => u.cancel(i.id)}>
            ✕
          </button>
        )}
      </div>
      {i.status === 'uploading' && (
        <div className="bg-surface-3 h-1 overflow-hidden rounded-full">
          <div className="bg-accent h-full transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      )}
      {i.status === 'error' && i.error && <div className="text-err">{i.error}</div>}
      {i.status === 'conflict' && (
        <form
          className="bg-warn-soft flex flex-wrap items-center gap-2 rounded-md px-2 py-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (!nameErr) u.retryAs(i.id, rename.trim())
          }}
        >
          <span className="text-warn">Já existe “{i.name}” aqui. Enviar como:</span>
          <input
            className="input h-7 min-w-0 flex-1 basis-40 font-mono text-xs"
            value={rename}
            onChange={(e) => setRename(e.target.value)}
            aria-label="Novo nome"
          />
          <button type="submit" className="btn btn-sm btn-primary" disabled={!!nameErr}>
            Enviar
          </button>
          <button type="button" className="btn btn-sm" onClick={() => u.cancel(i.id)}>
            Pular
          </button>
        </form>
      )}
    </li>
  )
}
