// Pré-visualização (imagem, PDF, áudio, vídeo, texto) e edição de arquivos de texto.
import { lazy, Suspense, useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { callOp, errorMessage, HttpError } from '../../lib/api'
import { baseName, downloadUrl, langFor, previewKind, rawUrl } from '../../lib/files'
import { formatBytes, formatDateTime } from '../../lib/format'
import { useOp } from '../../lib/queries'
import { useUnsavedGuard } from '../../lib/useUnsavedGuard'
import { Dialog } from '../../components/Dialog'
import { DiffView } from '../../components/stack'
import { useToast } from '../../components/Toast'
import { ErrorBox, Spinner } from '../../components/ui'
import { useHost } from '../../lib/host'

const CodeEditor = lazy(() => import('../../components/CodeEditor'))

interface Props {
  root: string
  path: string
  canWrite: boolean
  onClose: () => void
}

const UNSAVED = 'O arquivo tem alterações não salvas. Descartar?'

export function FilePreview({ root, path, canWrite, onClose }: Props) {
  const name = baseName(path)
  const kind = previewKind(name)
  const [dirty, setDirty] = useState(false)
  useUnsavedGuard(dirty, UNSAVED)

  const close = () => {
    if (dirty && !window.confirm(UNSAVED)) return
    onClose()
  }

  const { hostId } = useHost()
  const raw = rawUrl(hostId, root, path)
  return (
    <Dialog open size="xl" title={name} onClose={close}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted min-w-0 truncate font-mono" title={path}>
            /{path}
          </span>
          <span className="ml-auto flex items-center gap-2">
            {kind !== 'text' && (
              <a className="btn btn-sm" href={raw} target="_blank" rel="noopener noreferrer">
                Abrir em nova aba
              </a>
            )}
            <a className="btn btn-sm" href={downloadUrl(hostId, root, path)} download>
              Baixar
            </a>
            <button className="btn btn-sm" onClick={close}>
              Fechar
            </button>
          </span>
        </div>
        {kind === 'image' && (
          <div className="bg-surface-2 flex justify-center rounded-md p-2">
            <img src={raw} alt={name} className="max-h-[65dvh] max-w-full object-contain" />
          </div>
        )}
        {kind === 'pdf' && (
          // sandbox sem permissões: o PDF não roda scripts nem navega. Alguns navegadores recusam PDF em
          // iframe sandbox; nesse caso, "Abrir em nova aba" ou "Baixar".
          <iframe
            src={raw}
            sandbox=""
            title={name}
            className="border-line h-[65dvh] w-full rounded-md border bg-white"
          />
        )}
        {kind === 'audio' && <audio src={raw} controls preload="metadata" className="w-full" />}
        {kind === 'video' && (
          <video src={raw} controls preload="metadata" className="max-h-[65dvh] w-full rounded-md bg-black" />
        )}
        {kind === 'text' && <TextFile root={root} path={path} canWrite={canWrite} onDirty={setDirty} />}
      </div>
    </Dialog>
  )
}

function CannotPreview({ root, path, reason }: { root: string; path: string; reason: string }) {
  const { hostId } = useHost()
  return (
    <div className="bg-surface-2 flex flex-col items-center gap-2 rounded-md px-4 py-10 text-center text-sm">
      <div className="font-medium">Não dá para pré-visualizar este arquivo.</div>
      <div className="text-muted text-xs">{reason}</div>
      <a className="btn btn-primary btn-sm mt-1" href={downloadUrl(hostId, root, path)} download>
        Baixar
      </a>
    </div>
  )
}

function TextFile({
  root,
  path,
  canWrite,
  onDirty,
}: {
  root: string
  path: string
  canWrite: boolean
  onDirty: (d: boolean) => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  // Sem refetch automático: o conteúdo base só muda ao abrir, salvar ou "Recarregar".
  const q = useOp(
    'files.read',
    { root, path },
    { staleTime: Number.POSITIVE_INFINITY, gcTime: 0, refetchOnWindowFocus: false, refetchInterval: false },
  )
  const [base, setBase] = useState<{ content: string; etag: string } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [diff, setDiff] = useState<string | null>(null)
  const [diffBusy, setDiffBusy] = useState(false)

  useEffect(() => {
    if (!q.data) return
    setBase({ content: q.data.content, etag: q.data.etag })
    setDraft(null)
    setConflict(false)
    setDiff(null)
  }, [q.data, q.dataUpdatedAt])

  const value = draft ?? base?.content ?? ''
  const dirty = draft !== null && base !== null && draft !== base.content
  useEffect(() => onDirty(dirty), [dirty, onDirty])

  const save = useMutation({
    mutationFn: (input: { content: string; etag?: string }) => callOp('files.write', { root, path, ...input }),
    onSuccess: (out, input) => {
      setBase({ content: input.content, etag: out.etag })
      setDraft(null)
      setConflict(false)
      setDiff(null)
      toast.push({ kind: 'ok', text: `${baseName(path)} salvo.` })
      void qc.invalidateQueries({ queryKey: ['op', 'files.list'] })
    },
    onError: (err) => {
      if (err instanceof HttpError && err.status === 409) {
        setConflict(true)
        return
      }
      toast.push({ kind: 'err', text: `Salvar: ${errorMessage(err)}` })
    },
  })

  if (q.isPending) return <Spinner label="Abrindo arquivo…" />
  if (q.isError) return <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
  const f = q.data
  if (f.binary) return <CannotPreview root={root} path={path} reason="Parece ser um arquivo binário." />
  if (f.truncated)
    return (
      <CannotPreview
        root={root}
        path={path}
        reason={`Grande demais para abrir aqui (${formatBytes(f.size)}; o limite é 1 MB).`}
      />
    )

  const editable = canWrite
  const reload = () => {
    if (dirty && !window.confirm('Recarregar descarta suas alterações. Continuar?')) return
    void q.refetch()
  }
  const showDiff = async () => {
    setDiffBusy(true)
    try {
      const latest = await callOp('files.read', { root, path })
      const { createTwoFilesPatch } = await import('diff')
      // Sem os cabeçalhos ---/+++ (a legenda acima já diz quem é quem; o jsdiff escapa acentos neles).
      const patch = createTwoFilesPatch('servidor', 'editor', latest.content, value, undefined, undefined, {
        context: 3,
      })
      const lines = patch.split('\n')
      const firstHunk = lines.findIndex((l) => l.startsWith('@@'))
      setDiff(firstHunk < 0 ? '' : lines.slice(firstHunk).join('\n'))
    } catch (err) {
      toast.push({ kind: 'err', text: `Diferenças: ${errorMessage(err)}` })
    } finally {
      setDiffBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span>{formatBytes(f.size)}</span>
        <span>modificado {formatDateTime(f.mtime)}</span>
        {!editable && <span className="badge">somente leitura</span>}
        {dirty && <span className="badge bg-warn-soft text-warn">não salvo</span>}
      </div>
      {conflict && (
        <div
          className="bg-err-soft text-err flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-xs"
          role="alert"
        >
          <span className="flex-1 font-medium">
            O arquivo mudou desde que você abriu. Salvar agora apagaria a outra mudança.
          </span>
          <button className="btn btn-sm" onClick={reload}>
            Recarregar
          </button>
          <button className="btn btn-sm" disabled={diffBusy} onClick={() => void showDiff()}>
            {diffBusy ? 'Comparando…' : 'Ver diferenças'}
          </button>
          <button
            className="btn btn-sm btn-danger"
            disabled={save.isPending}
            onClick={() => {
              if (window.confirm('Sobrescrever a versão do servidor com a sua?')) save.mutate({ content: value })
            }}
          >
            Sobrescrever
          </button>
        </div>
      )}
      {diff !== null && (
        <div className="flex flex-col gap-1">
          <div className="text-muted flex items-center gap-2 text-xs">
            <span>
              <span className="text-err">−</span> no servidor · <span className="text-ok">+</span> suas alterações
            </span>
            <button className="btn btn-ghost btn-sm ml-auto" onClick={() => setDiff(null)}>
              Fechar diferenças
            </button>
          </div>
          <div className="max-h-[30vh] overflow-y-auto">
            {diff ? <DiffView diff={diff} /> : <div className="text-muted text-xs">Sem diferenças.</div>}
          </div>
        </div>
      )}
      <Suspense fallback={<Spinner label="Carregando editor…" />}>
        <CodeEditor
          value={value}
          onChange={(v) => setDraft(base && v === base.content ? null : v)}
          readOnly={!editable}
          language={langFor(path.split('/').pop() ?? path)}
          label={`Conteúdo de ${baseName(path)}`}
          className="h-[55vh] min-h-[260px]"
        />
      </Suspense>
      {editable && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {dirty && (
            <button className="btn btn-ghost" disabled={save.isPending} onClick={() => setDraft(null)}>
              Descartar alterações
            </button>
          )}
          <button
            className="btn btn-primary"
            disabled={!dirty || save.isPending || conflict}
            onClick={() => base && save.mutate({ content: value, etag: base.etag })}
          >
            {save.isPending ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      )}
    </div>
  )
}
