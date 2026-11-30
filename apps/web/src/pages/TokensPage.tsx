// Tokens de API (Fase 5): o agente (Claude Code via MCP) age como você, limitado ao teto do token.
import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CreateTokenInput,
  ROLE_LABELS,
  ROLE_RANK,
  ROLES,
  type ApiToken,
  type CreatedToken,
  type Role,
} from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { api, errorMessage } from '../lib/api'
import { formatDateTime, relativeTime } from '../lib/format'
import { CopyButton } from '../components/CopyButton'
import { ConfirmDialog, Dialog } from '../components/Dialog'
import { useToast } from '../components/Toast'
import { Empty, ErrorBox, PageHeader, Spinner, TableWrap } from '../components/ui'

const TOKENS_KEY = ['tokens'] as const

/** O que cada teto deixa o agente fazer (o efetivo é o menor entre o teto e o seu papel). */
const CAP_HINT: Record<Role, string> = {
  viewer: 'só lê: containers, logs, métricas, stacks e apps',
  operator: 'lê e muda: reinicia containers, faz deploy, edita arquivos',
  admin: 'tudo que um Admin faz; o que é destrutivo continua pedindo a sua confirmação no painel',
}

export function mcpCommand(token: string): string {
  return `claude mcp add --transport http capataz ${location.origin}/mcp --header "Authorization: Bearer ${token}"`
}

/** Codex: o token fica numa variável de ambiente (o Codex lê na hora de conectar), não no config.toml. */
export function codexCommand(token: string): string {
  return `export CAPATAZ_TOKEN=${token}\ncodex mcp add capataz --url ${location.origin}/mcp --bearer-token-env-var CAPATAZ_TOKEN`
}

export function TokensPage() {
  const { canPanel, localRole } = useAuth()
  const qc = useQueryClient()
  const toast = useToast()
  const isAdmin = canPanel('users.manage')
  const [all, setAll] = useState(false)
  const [showRevoked, setShowRevoked] = useState(false)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreatedToken | null>(null)
  const [revoking, setRevoking] = useState<ApiToken | null>(null)

  const tokens = useQuery({
    queryKey: [...TOKENS_KEY, all && isAdmin],
    queryFn: ({ signal }) => api<ApiToken[]>(`/api/tokens${all && isAdmin ? '?all=1' : ''}`, { signal }),
  })

  const revoke = useMutation({
    mutationFn: (t: ApiToken) => api<void>(`/api/tokens/${t.id}`, { method: 'DELETE' }),
    onSuccess: (_d, t) => {
      toast.push({ kind: 'ok', text: `Token ${t.name} revogado. O agente que usava ele perde o acesso agora.` })
      setRevoking(null)
    },
    onError: (err) => toast.push({ kind: 'err', text: errorMessage(err) }),
    onSettled: () => qc.invalidateQueries({ queryKey: TOKENS_KEY }),
  })

  const rows = (tokens.data ?? []).filter((t) => showRevoked || t.revokedAt === null)
  const revokedCount = (tokens.data ?? []).filter((t) => t.revokedAt !== null).length

  return (
    <>
      <PageHeader
        title="Tokens de API"
        subtitle="Para conectar um agente (Claude Code via MCP) ao Zelador."
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)} disabled={!localRole}>
            Novo token
          </button>
        }
      />

      <div className="bg-info-soft text-info mb-3 rounded-md px-3 py-2 text-xs leading-relaxed">
        O agente age <strong>como você</strong>, limitado ao teto do token, e tudo vai para a auditoria. Ações
        destrutivas nunca rodam direto: o agente recebe um link e <strong>você aprova aqui no painel</strong>.
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {isAdmin && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Tokens de todos os usuários
          </label>
        )}
        {revokedCount > 0 && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} />
            Mostrar revogados ({revokedCount})
          </label>
        )}
      </div>

      {tokens.isPending && <Spinner />}
      {tokens.isError && <ErrorBox error={tokens.error} onRetry={() => void tokens.refetch()} />}
      {tokens.data && rows.length === 0 && (
        <Empty>{tokens.data.length ? 'Nenhum token ativo.' : 'Você ainda não criou nenhum token.'}</Empty>
      )}
      {rows.length > 0 && (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Nome</th>
                {all && isAdmin && <th scope="col">Dono</th>}
                <th scope="col">Teto</th>
                <th scope="col">Criado</th>
                <th scope="col">Último uso</th>
                <th scope="col" className="text-right">
                  Ações
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className={t.revokedAt ? 'opacity-60' : undefined}>
                  <td className="align-middle">
                    <span className="font-medium break-all">{t.name}</span>
                  </td>
                  {all && isAdmin && <td className="text-muted align-middle">{t.username}</td>}
                  <td className="align-middle">
                    <span className="badge" title={CAP_HINT[t.roleCap]}>
                      {ROLE_LABELS[t.roleCap]}
                    </span>
                  </td>
                  <td className="text-muted align-middle whitespace-nowrap" title={formatDateTime(t.createdAt)}>
                    {relativeTime(t.createdAt)}
                  </td>
                  <td className="text-muted align-middle whitespace-nowrap" title={formatDateTime(t.lastUsedAt)}>
                    {t.lastUsedAt ? relativeTime(t.lastUsedAt) : 'nunca'}
                  </td>
                  <td className="align-middle">
                    <div className="flex justify-end">
                      {t.revokedAt ? (
                        <span className="badge bg-err-soft text-err" title={formatDateTime(t.revokedAt)}>
                          revogado
                        </span>
                      ) : (
                        <button className="btn btn-sm text-err" onClick={() => setRevoking(t)}>
                          Revogar
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      <CreateTokenDialog
        open={creating}
        maxRole={localRole}
        onClose={() => setCreating(false)}
        onCreated={(t) => {
          setCreating(false)
          setCreated(t)
          void qc.invalidateQueries({ queryKey: TOKENS_KEY })
        }}
      />
      <CreatedTokenDialog token={created} onClose={() => setCreated(null)} />
      <ConfirmDialog
        open={!!revoking}
        title="Revogar token"
        message={
          <>
            Revogar <strong>{revoking?.name}</strong>? Qualquer agente usando este token perde o acesso na hora. Não dá
            para desfazer: se precisar de novo, crie outro token.
          </>
        }
        confirmLabel="Revogar"
        danger
        busy={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
        onClose={() => setRevoking(null)}
      />
    </>
  )
}

function CreateTokenDialog({
  open,
  maxRole,
  onClose,
  onCreated,
}: {
  open: boolean
  maxRole: Role | null
  onClose: () => void
  onCreated: (t: CreatedToken) => void
}) {
  // Só tetos até o seu próprio papel (o core recusa acima disso).
  const allowed = ROLES.filter((r) => maxRole !== null && ROLE_RANK[r] <= ROLE_RANK[maxRole]).sort(
    (a, b) => ROLE_RANK[a] - ROLE_RANK[b],
  )
  const defaultCap: Role = allowed.includes('operator') ? 'operator' : (allowed[0] ?? 'viewer')
  const [name, setName] = useState('')
  const [roleCap, setRoleCap] = useState<Role>(defaultCap)
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setName('')
    setRoleCap(defaultCap)
    setTouched(false)
    setError(null)
    onClose()
  }

  const create = useMutation({
    mutationFn: () => api<CreatedToken>('/api/tokens', { method: 'POST', body: { name: name.trim(), roleCap } }),
    onSuccess: (t) => {
      setName('')
      setTouched(false)
      setError(null)
      onCreated(t)
    },
    onError: (err) => setError(errorMessage(err)),
  })

  const check = CreateTokenInput.safeParse({ name: name.trim(), roleCap })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (check.success && allowed.includes(roleCap)) create.mutate()
  }

  return (
    <Dialog
      open={open}
      title="Novo token de API"
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancelar
          </button>
          <button className="btn btn-primary" type="submit" form="create-token" disabled={create.isPending}>
            {create.isPending ? 'Criando…' : 'Criar token'}
          </button>
        </>
      }
    >
      <form id="create-token" className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <div>
          <label className="label" htmlFor="tk-name">
            Nome
          </label>
          <input
            id="tk-name"
            className="input"
            value={name}
            maxLength={64}
            placeholder="ex.: claude-code-notebook"
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="text-muted mt-1 text-xs">Para você lembrar onde ele está sendo usado.</div>
          {touched && !check.success && (
            <div className="text-err mt-1 text-xs">Dê um nome ao token (até 64 caracteres).</div>
          )}
        </div>
        <fieldset>
          <legend className="label">Teto de papel</legend>
          <div className="flex flex-col gap-1.5">
            {allowed.map((r) => (
              <label
                key={r}
                className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 text-sm ${
                  roleCap === r ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2'
                }`}
              >
                <input
                  type="radio"
                  name="tk-role"
                  className="mt-0.5"
                  checked={roleCap === r}
                  onChange={() => setRoleCap(r)}
                />
                <span>
                  <span className="font-medium">{ROLE_LABELS[r]}</span>
                  <span className="text-muted block text-xs">{CAP_HINT[r]}</span>
                </span>
              </label>
            ))}
          </div>
          {maxRole && (
            <div className="text-muted mt-1.5 text-xs">
              Seu papel é {ROLE_LABELS[maxRole]}: o token não pode passar disso.
            </div>
          )}
        </fieldset>
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
      </form>
    </Dialog>
  )
}

function CreatedTokenDialog({ token, onClose }: { token: CreatedToken | null; onClose: () => void }) {
  if (!token) return null
  const cmd = mcpCommand(token.token)
  return (
    <Dialog
      open
      size="lg"
      title={`Token ${token.name} criado`}
      // Esc e clique fora não fecham: o valor não volta, então só o botão explícito encerra.
      onClose={() => undefined}
      footer={
        <button className="btn btn-primary" onClick={onClose}>
          Já copiei, fechar
        </button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="bg-warn-soft text-warn rounded-md px-3 py-2 text-xs" role="note">
          Copie agora: <strong>este valor aparece só uma vez</strong>. O Zelador guarda só um hash dele. Se perder,
          revogue e crie outro.
        </div>
        <div>
          <div className="label">Token</div>
          <div className="flex items-center gap-2">
            <code className="bg-code-bg text-code-fg min-w-0 flex-1 rounded-md px-2.5 py-1.5 font-mono text-xs break-all select-all">
              {token.token}
            </code>
            <CopyButton text={token.token} />
          </div>
        </div>
        <div>
          <div className="label">Para usar no Claude Code</div>
          <div className="flex items-start gap-2">
            <code className="bg-code-bg text-code-fg min-w-0 flex-1 rounded-md px-2.5 py-1.5 font-mono text-xs break-all select-all">
              {cmd}
            </code>
            <CopyButton text={cmd} />
          </div>
        </div>
        <div>
          <div className="label">Para usar no Codex</div>
          <div className="flex items-start gap-2">
            <code className="bg-code-bg text-code-fg min-w-0 flex-1 rounded-md px-2.5 py-1.5 font-mono text-xs break-all whitespace-pre-wrap select-all">
              {codexCommand(token.token)}
            </code>
            <CopyButton text={codexCommand(token.token)} />
          </div>
          <p className="text-muted mt-1 text-xs">Ponha o export no seu ~/.zshrc para valer em todo terminal.</p>
        </div>
        <p className="text-muted text-xs leading-relaxed">
          O agente age como <strong className="text-fg">{token.username}</strong>, limitado ao teto{' '}
          <strong className="text-fg">{ROLE_LABELS[token.roleCap]}</strong> (vale o menor entre o teto e o seu papel).
          Ações destrutivas voltam como um link de confirmação: só você aprova, aqui no painel.
        </p>
      </div>
    </Dialog>
  )
}
