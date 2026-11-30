// Minha conta: trocar a própria senha e ver/encerrar as sessões abertas no painel.
import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ROLE_LABELS, type SessionInfo } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { api, errorMessage } from '../lib/api'
import { formatDateTime, relativeTime } from '../lib/format'
import { ConfirmDialog } from '../components/Dialog'
import { useToast } from '../components/Toast'
import { ErrorBox, PageHeader, Segmented, Spinner, TableWrap } from '../components/ui'

const SESSIONS_KEY = ['sessions'] as const
declare global {
  interface Window {
    aplicarTema: (v: string) => void
    aplicarMovimento?: (v?: string) => void
    sistemaPedeMenosMovimento?: () => boolean
  }
}

/** "Chrome no macOS", "Safari no iPhone"… a partir do User-Agent. Sem biblioteca: só o suficiente para reconhecer. */
export function describeAgent(ua: string | null): string {
  if (!ua) return 'navegador desconhecido'
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : null
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : /curl|python|node|undici/i.test(ua)
            ? 'script'
            : 'navegador'
  return os ? `${browser} no ${os}` : browser
}

export function AccountPage() {
  const { me, localRole, canPanel } = useAuth()
  return (
    <>
      <PageHeader
        title="Minha conta"
        subtitle={`${me?.username ?? ''} · ${localRole ? ROLE_LABELS[localRole] : 'sem papel'}`}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <Appearance />
          <PasswordCard />
        </div>
        <SessionsCard canSeeAll={canPanel('users.manage')} />
      </div>
    </>
  )
}

function PasswordCard() {
  const toast = useToast()
  const qc = useQueryClient()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const mismatch = repeat.length > 0 && next !== repeat
  const change = useMutation({
    mutationFn: () => api<void>('/api/auth/password', { method: 'POST', body: { current, next } }),
    onSuccess: () => {
      setCurrent('')
      setNext('')
      setRepeat('')
      void qc.invalidateQueries({ queryKey: SESSIONS_KEY })
      toast.push({ kind: 'ok', text: 'Senha trocada. As outras sessões foram encerradas.' })
    },
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (next.length < 12 || mismatch) return
    change.mutate()
  }
  return (
    <section className="card flex h-fit flex-col gap-3 p-4" aria-labelledby="pwd-title">
      <h2 id="pwd-title" className="font-semibold">
        Trocar senha
      </h2>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <label className="flex flex-col gap-1 text-sm">
          <span className="label">Senha atual</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="label">Nova senha (mínimo 12 caracteres)</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={12}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="label">Repita a nova senha</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
            required
          />
        </label>
        {mismatch && <p className="text-err text-xs">As senhas novas não são iguais.</p>}
        {change.isError && (
          <p className="text-err text-xs" role="alert">
            {errorMessage(change.error)}
          </p>
        )}
        <button
          className="btn btn-primary self-start"
          disabled={change.isPending || next.length < 12 || mismatch || !current}
        >
          {change.isPending ? 'Trocando…' : 'Trocar senha'}
        </button>
        <p className="text-muted text-xs">
          Ao trocar, todas as suas outras sessões são encerradas. Esta continua aberta.
        </p>
      </form>
    </section>
  )
}

function SessionsCard({ canSeeAll }: { canSeeAll: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [all, setAll] = useState(false)
  const [ending, setEnding] = useState<SessionInfo | 'others' | null>(null)
  const q = useQuery({
    queryKey: [...SESSIONS_KEY, all && canSeeAll],
    queryFn: ({ signal }) => api<SessionInfo[]>(`/api/sessions${all && canSeeAll ? '?all=1' : ''}`, { signal }),
    refetchInterval: 60_000,
  })
  const end = useMutation({
    mutationFn: async (target: SessionInfo | 'others'): Promise<number | null> => {
      if (target === 'others')
        return (await api<{ ended: number }>('/api/sessions/others/end', { method: 'POST' })).ended
      await api<void>(`/api/sessions/${target.id}`, { method: 'DELETE' })
      return null
    },
    onSuccess: (out) => {
      setEnding(null)
      void qc.invalidateQueries({ queryKey: SESSIONS_KEY })
      toast.push({ kind: 'ok', text: out === null ? 'Sessão encerrada.' : `${out} sessão(ões) encerrada(s).` })
    },
    onError: (err) => toast.push({ kind: 'err', text: errorMessage(err) }),
  })
  const others = (q.data ?? []).filter((s) => !s.current && !all).length

  return (
    <section className="card flex min-w-0 flex-col gap-3 p-4" aria-labelledby="sess-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="sess-title" className="font-semibold">
          Sessões abertas
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {canSeeAll && (
            <label className="flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
              De todos os usuários
            </label>
          )}
          <button className="btn btn-sm" disabled={others === 0 || end.isPending} onClick={() => setEnding('others')}>
            Encerrar as outras
          </button>
        </div>
      </div>
      <p className="text-muted text-xs">
        Cada login num navegador abre uma sessão, que vale 12 h desde o último uso. Não reconhece alguma? Encerre e
        troque a senha.
      </p>
      {q.isPending && <Spinner />}
      {q.isError && <ErrorBox error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                {all && <th scope="col">Usuário</th>}
                <th scope="col">Navegador</th>
                <th scope="col">IP</th>
                <th scope="col">Último uso</th>
                <th scope="col">Desde</th>
                <th scope="col" aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {q.data.map((s) => (
                <tr key={s.id}>
                  {all && <td className="font-medium">{s.username}</td>}
                  <td>
                    <span title={s.userAgent ?? undefined}>{describeAgent(s.userAgent)}</span>
                    {s.current && <span className="badge bg-ok-soft text-ok ml-2">esta</span>}
                  </td>
                  <td className="font-mono text-xs">{s.ip ?? '—'}</td>
                  <td title={formatDateTime(s.lastSeen)}>{relativeTime(s.lastSeen)}</td>
                  <td title={formatDateTime(s.createdAt)}>{relativeTime(s.createdAt)}</td>
                  <td className="text-right">
                    {!s.current && (
                      <button className="btn btn-sm" onClick={() => setEnding(s)}>
                        Encerrar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <ConfirmDialog
        open={ending !== null}
        title={ending === 'others' ? 'Encerrar as outras sessões' : 'Encerrar sessão'}
        message={
          ending === 'others'
            ? `Os outros ${others} navegador(es) onde você entrou vão pedir login de novo. Esta sessão continua.`
            : ending
              ? `${describeAgent(ending.userAgent)} de ${ending.username} (${ending.ip ?? 'IP desconhecido'}) vai pedir login de novo.`
              : ''
        }
        confirmLabel="Encerrar"
        danger
        busy={end.isPending}
        onConfirm={() => ending && end.mutate(ending)}
        onClose={() => setEnding(null)}
      />
    </section>
  )
}

function Appearance() {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem('zelador.tema') ?? 'escuro'
    } catch {
      return 'escuro'
    }
  })
  return (
    <section className="card p-4" aria-labelledby="appearance-title">
      <h2 id="appearance-title" className="font-semibold mb-3">
        Aparência
      </h2>
      <Segmented
        label="Aparência"
        options={[
          { id: 'escuro', label: 'Escuro' },
          { id: 'claro', label: 'Claro' },
          { id: 'auto', label: 'Automático' },
        ]}
        value={value}
        onChange={(v) => {
          setValue(v)
          window.aplicarTema(v)
        }}
      />
      <p className="text-muted text-xs mt-3">Automático acompanha a aparência do sistema.</p>
      <Motion />
    </section>
  )
}

function Motion() {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem('zelador.movimento') ?? 'sistema'
    } catch {
      return 'sistema'
    }
  })
  const systemReduces = window.sistemaPedeMenosMovimento?.() ?? false
  return (
    <div className="mt-5">
      <h3 id="motion-title" className="mb-2 text-sm font-semibold">
        Movimento
      </h3>
      <Segmented
        label="Movimento"
        options={[
          { id: 'sistema', label: 'Sistema' },
          { id: 'sempre', label: 'Sempre' },
          { id: 'reduzido', label: 'Reduzido' },
        ]}
        value={value}
        onChange={(v) => {
          setValue(v)
          window.aplicarMovimento?.(v)
        }}
      />
      <p className="text-muted mt-3 text-xs">
        {systemReduces ? (
          <>
            Seu sistema está pedindo menos movimento
            {value === 'sistema' ? ', então as animações do painel estão desligadas' : ''}. No Windows isso é Configurações → Acessibilidade → Efeitos
            visuais → Efeitos de animação; no Mac, Ajustes → Acessibilidade → Tela → Reduzir movimento. Escolha “Sempre” para ver as animações só aqui.
          </>
        ) : (
          'Sistema segue o pedido do seu computador; Sempre anima mesmo assim; Reduzido desliga. Vale só para este navegador.'
        )}
      </p>
    </div>
  )
}
