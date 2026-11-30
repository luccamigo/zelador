// Diálogos do explorador: nome (renomear / nova pasta) e mover/copiar para outra pasta.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { callOp, errorMessage, isCancelled } from '../../lib/api'
import { ancestors, baseName, isInside, joinPath, parentPath, validEntryName } from '../../lib/files'
import { FILE_READS } from '../../lib/queries'
import { Dialog } from '../../components/Dialog'
import { useToast } from '../../components/Toast'
import { FolderTree } from './FolderTree'

interface NameDialogProps {
  title: string
  initial: string
  confirmLabel: string
  /** Nomes já usados na pasta (exceto o próprio, ao renomear). */
  taken: Set<string>
  busy: boolean
  /** Nova pasta: o nome sugerido já serve. Renomear: precisa mudar. */
  allowUnchanged?: boolean
  onSubmit: (name: string) => void
  onClose: () => void
}

export function NameDialog({
  title,
  initial,
  confirmLabel,
  taken,
  busy,
  allowUnchanged = false,
  onSubmit,
  onClose,
}: NameDialogProps) {
  const [name, setName] = useState(initial)
  const trimmed = name.trim()
  const error = validEntryName(name) ?? (taken.has(trimmed) ? 'Já existe um item com esse nome aqui.' : null)
  const changed = allowUnchanged || trimmed !== initial
  const submit = () => {
    if (!error && changed && !busy) onSubmit(trimmed)
  }
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" disabled={!!error || !changed || busy} onClick={submit}>
            {busy ? 'Aguarde…' : confirmLabel}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label className="label" htmlFor="entry-name">
          Nome
        </label>
        <input
          id="entry-name"
          className="input font-mono"
          value={name}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onFocus={(e) => {
            // Como no Windows: seleciona o nome sem a extensão.
            const dot = initial.lastIndexOf('.')
            e.currentTarget.setSelectionRange(0, dot > 0 ? dot : initial.length)
          }}
        />
        {name && error && <div className="text-err mt-1 text-xs">{error}</div>}
      </form>
    </Dialog>
  )
}

interface MoveCopyProps {
  mode: 'move' | 'copy'
  root: string
  rootLabel: string
  /** Caminhos (relativos à raiz) dos itens selecionados. */
  paths: string[]
  /** Quais deles são pastas (não podem ir para dentro de si mesmas). */
  dirs: Set<string>
  from: string
  onClose: () => void
}

export function MoveCopyDialog({ mode, root, rootLabel, paths, dirs, from, onClose }: MoveCopyProps) {
  const qc = useQueryClient()
  const toast = useToast()
  const [dest, setDest] = useState(from)
  const [expanded, setExpanded] = useState(() => new Set(['', ...ancestors(from)]))
  const [busy, setBusy] = useState(false)

  const blocked = (p: string) => paths.some((src) => dirs.has(src) && isInside(p, src))
  const sameFolder = mode === 'move' && paths.every((p) => parentPath(p) === dest)
  const invalid = blocked(dest)
    ? 'Não dá para pôr uma pasta dentro dela mesma.'
    : sameFolder
      ? 'Os itens já estão nesta pasta.'
      : null
  const verb = mode === 'move' ? 'Mover' : 'Copiar'

  const run = async () => {
    setBusy(true)
    let ok = 0
    const errors: string[] = []
    for (const p of paths) {
      try {
        const input = { root, from: p, to: joinPath(dest, baseName(p)) }
        await (mode === 'move' ? callOp('files.move', input) : callOp('files.copy', input))
        ok++
      } catch (err) {
        if (isCancelled(err)) continue
        errors.push(`${baseName(p)}: ${errorMessage(err)}`)
      }
    }
    for (const op of FILE_READS) void qc.invalidateQueries({ queryKey: ['op', op] })
    setBusy(false)
    if (ok)
      toast.push({
        kind: 'ok',
        text: `${ok} ${ok === 1 ? 'item' : 'itens'} ${mode === 'move' ? 'movido(s)' : 'copiado(s)'} para /${dest}`,
      })
    for (const e of errors) toast.push({ kind: 'err', text: e })
    if (!errors.length) onClose()
  }

  return (
    <Dialog
      open
      size="lg"
      title={`${verb} ${paths.length === 1 ? baseName(paths[0]!) : `${paths.length} itens`}`}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" data-autofocus disabled={!!invalid || busy} onClick={() => void run()}>
            {busy ? 'Aguarde…' : `${verb} para cá`}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="text-muted text-xs">Escolha a pasta de destino em {rootLabel}.</div>
        <div className="border-line max-h-[45vh] overflow-y-auto rounded-md border p-1">
          <FolderTree
            root={root}
            rootLabel={rootLabel}
            selected={dest}
            onSelect={setDest}
            expanded={expanded}
            onToggle={(p, open) =>
              setExpanded((s) => {
                const n = new Set(s)
                if (open) n.add(p)
                else n.delete(p)
                return n
              })
            }
            disabled={blocked}
          />
        </div>
        <div className="text-xs">
          Destino: <span className="font-mono">/{dest}</span>
        </div>
        {invalid && <div className="text-warn text-xs">{invalid}</div>}
      </div>
    </Dialog>
  )
}
