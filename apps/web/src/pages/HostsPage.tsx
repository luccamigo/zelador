// Servidores (Fase 6): todos os Zelador pareados num lugar só, e o pareamento de novos.
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AddHostInput, CAPATAZ_VERSION, LOCAL_HOST_ID, type HostSummary } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { api, errorMessage } from '../lib/api'
import { HOSTS_KEY, useHost, useHosts } from '../lib/host'
import { formatDateTime, relativeTime } from '../lib/format'
import { CopyButton } from '../components/CopyButton'
import { ConfirmDialog, Dialog } from '../components/Dialog'
import { useToast } from '../components/Toast'
import { ErrorBox, PageHeader, Spinner } from '../components/ui'

const PAIR_CMD = 'docker exec capataz-core-1 capataz pair'

const STATUS: Record<HostSummary['status'], { label: string; dot: string; badge: string }> = {
  online: { label: 'online', dot: 'bg-ok', badge: 'bg-ok-soft text-ok' },
  offline: { label: 'offline', dot: 'bg-err', badge: 'bg-err-soft text-err' },
  unknown: { label: 'desconhecido', dot: 'bg-faint', badge: '' },
}

export function HostsPage() {
  const { canPanel } = useAuth()
  const { hostId, setHostId } = useHost()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const toast = useToast()
  const hosts = useHosts()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<HostSummary | null>(null)
  const admin = canPanel('users.manage')

  const remove = useMutation({
    mutationFn: (h: HostSummary) => api<void>(`/api/hosts/${encodeURIComponent(h.id)}`, { method: 'DELETE' }),
    onSuccess: (_d, h) => {
      toast.push({ kind: 'ok', text: `${h.name} removido do painel.` })
      if (hostId === h.id) setHostId(LOCAL_HOST_ID)
      setRemoving(null)
    },
    onError: (err) => toast.push({ kind: 'err', text: errorMessage(err) }),
    onSettled: () => qc.invalidateQueries({ queryKey: HOSTS_KEY }),
  })

  const open = (h: HostSummary) => {
    setHostId(h.id)
    navigate('/')
  }

  const list = hosts.data ?? []
  const online = list.filter((h) => h.status === 'online').length
  const firing = list.reduce((n, h) => n + (h.firingAlerts ?? 0), 0)

  return (
    <>
      <PageHeader
        title="Servidores"
        subtitle={
          hosts.data
            ? `${list.length} ${list.length === 1 ? 'servidor' : 'servidores'} · ${online} online${firing ? ` · ${firing} ${firing === 1 ? 'alerta' : 'alertas'}` : ''}`
            : 'Cada servidor roda o seu Zelador; este painel mostra todos.'
        }
        actions={
          admin && (
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              Adicionar servidor
            </button>
          )
        }
      />
      {hosts.isPending && <Spinner />}
      {hosts.isError && <ErrorBox error={hosts.error} onRetry={() => void hosts.refetch()} />}
      {hosts.data && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.map((h) => (
            <HostCard
              key={h.id}
              h={h}
              selected={h.id === hostId}
              canRemove={admin && !h.local}
              onOpen={() => open(h)}
              onRemove={() => setRemoving(h)}
            />
          ))}
        </div>
      )}
      {hosts.data && list.length === 1 && (
        <div className="card text-muted mt-4 p-3 text-sm">
          <div className="text-fg font-medium">Só este servidor por enquanto.</div>
          <p className="mt-1 text-xs">
            Tem outra máquina com o Zelador? {admin ? 'Use “Adicionar servidor”' : 'Peça a um Admin para adicioná-la'} e
            acompanhe tudo daqui: containers, alertas, logs e terminal de cada uma.
          </p>
        </div>
      )}

      <AddHostDialog open={adding} onClose={() => setAdding(false)} />
      <ConfirmDialog
        open={!!removing}
        title="Remover servidor"
        message={
          <div className="flex flex-col gap-2">
            <p>
              Remover <strong>{removing?.name}</strong> deste painel? Nada muda no servidor em si: os apps continuam
              rodando.
            </p>
            <p className="text-muted text-xs">
              Para cortar o acesso também do lado de lá, rode nele{' '}
              <code className="font-mono">docker exec capataz-core-1 capataz pair revoke</code>.
            </p>
          </div>
        }
        confirmLabel="Remover"
        danger
        busy={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
        onClose={() => setRemoving(null)}
      />
    </>
  )
}

function HostCard({
  h,
  selected,
  canRemove,
  onOpen,
  onRemove,
}: {
  h: HostSummary
  selected: boolean
  canRemove: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const st = STATUS[h.status]
  const otherVersion = h.version && h.version !== CAPATAZ_VERSION
  return (
    <section className={`card flex flex-col gap-3 p-3 ${selected ? 'ring-accent ring-2' : ''}`} aria-label={h.name}>
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-mono font-semibold">{h.name}</span>
            {h.local && <span className="badge bg-accent-soft text-fg">este servidor</span>}
            {selected && <span className="badge bg-info-soft text-info">selecionado</span>}
          </div>
          {h.url && (
            <div className="text-muted truncate font-mono text-[11px]" title={h.url}>
              {h.url}
            </div>
          )}
        </div>
        <span className={`badge ${st.badge}`}>{st.label}</span>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="bg-surface-2 rounded-md px-1 py-1.5">
          <dt className="text-muted text-[11px]">Containers</dt>
          <dd className="font-semibold tabular-nums">
            {h.containersRunning ?? '—'}
            <span className="text-muted font-normal"> / {h.containersTotal ?? '—'}</span>
          </dd>
        </div>
        <div className={`rounded-md px-1 py-1.5 ${h.firingAlerts ? 'bg-err-soft text-err' : 'bg-surface-2'}`}>
          <dt className={`text-[11px] ${h.firingAlerts ? '' : 'text-muted'}`}>Alertas</dt>
          <dd className="font-semibold tabular-nums">{h.firingAlerts ?? '—'}</dd>
        </div>
        <div className="bg-surface-2 rounded-md px-1 py-1.5">
          <dt className="text-muted text-[11px]">Versão</dt>
          <dd
            className={`font-mono text-xs font-semibold ${otherVersion ? 'text-warn' : ''}`}
            title={otherVersion ? `O painel está na ${CAPATAZ_VERSION}` : undefined}
          >
            {h.version ?? '—'}
          </dd>
        </div>
      </dl>

      <div className="text-muted text-xs" title={formatDateTime(h.lastSeen)}>
        {h.local ? 'Respondendo agora' : h.lastSeen ? `Visto ${relativeTime(h.lastSeen)}` : 'Nunca respondeu'}
      </div>
      {h.lastError && (
        <div className="bg-err-soft text-err rounded-md px-2.5 py-1.5 text-xs break-words" role="note">
          {h.lastError}
        </div>
      )}

      <div className="mt-auto flex flex-wrap gap-2">
        <button className="btn btn-sm" onClick={onOpen} disabled={selected}>
          {selected ? 'Aberto' : 'Abrir'}
        </button>
        {canRemove && (
          <button className="btn btn-sm text-err ml-auto" onClick={onRemove}>
            Remover
          </button>
        )}
      </div>
    </section>
  )
}

function AddHostDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('https://')
  const [code, setCode] = useState('')
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setName('')
    setUrl('https://')
    setCode('')
    setTouched(false)
    setError(null)
    onClose()
  }

  const add = useMutation({
    mutationFn: () =>
      api<HostSummary>('/api/hosts', {
        method: 'POST',
        body: { name, url: url.trim().replace(/\/+$/, ''), code: code.trim() },
      }),
    onSuccess: (h) => {
      toast.push({ kind: 'ok', text: `${h.name} adicionado${h.status === 'online' ? ' e online' : ''}.` })
      void qc.invalidateQueries({ queryKey: HOSTS_KEY })
      close()
    },
    onError: (err) => setError(errorMessage(err)),
  })

  const check = AddHostInput.safeParse({ name, url: url.trim(), code: code.trim() })
  const issue = (field: string) =>
    check.success ? null : (check.error.issues.find((i) => i.path[0] === field)?.message ?? null)
  const httpsOk = /^https:\/\/[^/]+/i.test(url.trim())
  const nameErr = name === LOCAL_HOST_ID ? '“local” é reservado para este servidor' : issue('name')
  const urlErr = !httpsOk ? 'use o endereço https:// do outro servidor' : issue('url')
  const codeErr = issue('code') ? 'cole o código que o comando imprimiu' : null

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (!nameErr && !urlErr && !codeErr) add.mutate()
  }

  return (
    <Dialog
      open={open}
      size="lg"
      title="Adicionar servidor"
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancelar
          </button>
          <button className="btn btn-primary" type="submit" form="add-host" disabled={add.isPending}>
            {add.isPending ? 'Pareando…' : 'Adicionar'}
          </button>
        </>
      }
    >
      <form id="add-host" className="flex flex-col gap-3 text-sm" onSubmit={submit} noValidate>
        <ol className="bg-surface-2 border-line text-muted flex list-decimal flex-col gap-1.5 rounded-md border py-2 pr-3 pl-7 text-xs">
          <li>
            No <strong className="text-fg">outro servidor</strong>, rode:
            <div className="mt-1 flex items-center gap-2">
              <code className="bg-code-bg text-code-fg min-w-0 flex-1 rounded px-2 py-1 font-mono text-[11px] break-all">
                {PAIR_CMD}
              </code>
              <CopyButton text={PAIR_CMD} />
            </div>
          </li>
          <li>Ele imprime um código de uso único, que vale 10 minutos. Cole abaixo, com o endereço dele.</li>
        </ol>
        <div>
          <label className="label" htmlFor="ah-name">
            Nome
          </label>
          <input
            id="ah-name"
            className="input font-mono"
            value={name}
            placeholder="ex.: nas"
            onChange={(e) => setName(e.target.value.toLowerCase())}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          {touched && nameErr ? (
            <div className="text-err mt-1 text-xs">{nameErr}</div>
          ) : (
            <div className="text-muted mt-1 text-xs">
              Letras minúsculas, números e hífen. É como ele aparece no painel.
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="ah-url">
            Endereço
          </label>
          <input
            id="ah-url"
            className="input font-mono"
            value={url}
            placeholder="https://100.64.0.12:9443"
            onChange={(e) => setUrl(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
          />
          {touched && urlErr ? (
            <div className="text-err mt-1 text-xs">{urlErr}</div>
          ) : (
            <div className="text-muted mt-1 text-xs">
              O https:// do Zelador de lá (pelo IP do Tailscale, por exemplo).
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="ah-code">
            Código de pareamento
          </label>
          <input
            id="ah-code"
            className="input font-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
          {touched && codeErr && <div className="text-err mt-1 text-xs">{codeErr}</div>}
        </div>
        <p className="text-muted text-xs">
          No pareamento, o painel guarda o certificado que o servidor apresentou e, daí em diante, só confia nele.
        </p>
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
      </form>
    </Dialog>
  )
}
