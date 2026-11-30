import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Password, ROLE_LABELS, ROLES, Username, type Role, type User } from '@capataz/shared'
import { ME_KEY, useAuth, useMe } from '../auth/AuthContext'
import { api, errorMessage } from '../lib/api'
import { effectiveRole } from '../lib/permissions'
import { formatDateTime, relativeTime } from '../lib/format'
import { ConfirmDialog, Dialog } from '../components/Dialog'
import { useToast } from '../components/Toast'
import { Empty, ErrorBox, PageHeader, Spinner, TableWrap } from '../components/ui'

const USERS_KEY = ['users'] as const

export function UsersPage() {
  const { canPanel: can } = useAuth()
  const me = useMe()
  const qc = useQueryClient()
  const toast = useToast()
  const users = useQuery({
    queryKey: USERS_KEY,
    queryFn: ({ signal }) => api<User[]>('/api/users', { signal }),
    enabled: can('users.manage'),
  })

  const [creating, setCreating] = useState(false)
  const [resetting, setResetting] = useState<User | null>(null)
  const [deleting, setDeleting] = useState<User | null>(null)

  const invalidate = () => qc.invalidateQueries({ queryKey: USERS_KEY })

  const changeRole = useMutation({
    mutationFn: ({ user, role }: { user: User; role: Role }) =>
      api<User>(`/api/users/${user.id}`, { method: 'PATCH', body: { role } }),
    onSuccess: (u, { role }) => {
      toast.push({ kind: 'ok', text: `${u.username} agora é ${ROLE_LABELS[role]}.` })
      // Mudou o próprio papel: recarrega as permissões da sessão.
      if (u.id === me.id) void qc.invalidateQueries({ queryKey: ME_KEY })
    },
    onError: (err) => toast.push({ kind: 'err', text: errorMessage(err) }),
    onSettled: invalidate,
  })

  const remove = useMutation({
    mutationFn: (user: User) => api<void>(`/api/users/${user.id}`, { method: 'DELETE' }),
    onSuccess: (_d, user) => {
      toast.push({ kind: 'ok', text: `Usuário ${user.username} removido.` })
      setDeleting(null)
    },
    onError: (err) => toast.push({ kind: 'err', text: errorMessage(err) }),
    onSettled: invalidate,
  })

  if (!can('users.manage')) return <Empty>Apenas Admin pode gerenciar usuários.</Empty>

  return (
    <>
      <PageHeader
        title="Usuários"
        subtitle="Quem pode entrar no Zelador e com qual papel."
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            Novo usuário
          </button>
        }
      />
      <RoleLegend />
      {users.isPending && <Spinner />}
      {users.isError && <ErrorBox error={users.error} onRetry={() => void users.refetch()} />}
      {users.data && users.data.length === 0 && <Empty>Nenhum usuário.</Empty>}
      {users.data && users.data.length > 0 && (
        <TableWrap>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Usuário</th>
                <th scope="col">Papel</th>
                <th scope="col">Criado</th>
                <th scope="col">Último acesso</th>
                <th scope="col" className="text-right">
                  Ações
                </th>
              </tr>
            </thead>
            <tbody>
              {[...users.data]
                .sort((a, b) => a.username.localeCompare(b.username))
                .map((u) => {
                  const role = effectiveRole(u.roles)
                  const self = u.id === me.id
                  const pending = changeRole.isPending && changeRole.variables?.user.id === u.id
                  return (
                    <tr key={u.id}>
                      <td className="align-middle">
                        <span className="font-medium">{u.username}</span>
                        {self && <span className="badge bg-accent-soft text-fg ml-2">você</span>}
                      </td>
                      <td className="align-middle">
                        <select
                          className="select h-7 w-32 text-xs"
                          value={role ?? ''}
                          disabled={pending}
                          aria-label={`Papel de ${u.username}`}
                          onChange={(e) => changeRole.mutate({ user: u, role: e.target.value as Role })}
                        >
                          {role === null && <option value="">—</option>}
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="text-muted align-middle whitespace-nowrap" title={formatDateTime(u.createdAt)}>
                        {relativeTime(u.createdAt)}
                      </td>
                      <td className="text-muted align-middle whitespace-nowrap" title={formatDateTime(u.lastLoginAt)}>
                        {u.lastLoginAt ? relativeTime(u.lastLoginAt) : 'nunca'}
                      </td>
                      <td className="align-middle">
                        <div className="flex justify-end gap-1.5">
                          <button className="btn btn-sm" onClick={() => setResetting(u)}>
                            Redefinir senha
                          </button>
                          <button
                            className="btn btn-sm text-err"
                            onClick={() => setDeleting(u)}
                            disabled={self}
                            title={self ? 'Você não pode remover a si mesmo' : undefined}
                          >
                            Remover
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </TableWrap>
      )}

      <CreateUserDialog open={creating} onClose={() => setCreating(false)} onCreated={invalidate} />
      <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />
      <ConfirmDialog
        open={!!deleting}
        title="Remover usuário"
        message={
          <>
            Remover <strong>{deleting?.username}</strong>? A pessoa perde o acesso imediatamente. Os eventos de
            auditoria continuam.
          </>
        }
        confirmLabel="Remover"
        danger
        busy={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => setDeleting(null)}
      />
    </>
  )
}

function RoleLegend() {
  return (
    <div className="text-muted mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
      <span>
        <strong className="text-fg">{ROLE_LABELS.viewer}</strong>: vê containers, logs, sistema e métricas.
      </span>
      <span>
        <strong className="text-fg">{ROLE_LABELS.operator}</strong>: + controla containers e abre terminal.
      </span>
      <span>
        <strong className="text-fg">{ROLE_LABELS.admin}</strong>: + usuários e auditoria completa.
      </span>
    </div>
  )
}

function CreateUserDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const toast = useToast()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<Role>('viewer')
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reset = () => {
    setUsername('')
    setPassword('')
    setRole('viewer')
    setTouched(false)
    setError(null)
  }
  const close = () => {
    reset()
    onClose()
  }

  const create = useMutation({
    mutationFn: () => api<User>('/api/users', { method: 'POST', body: { username, password, role } }),
    onSuccess: (u) => {
      toast.push({ kind: 'ok', text: `Usuário ${u.username} criado.` })
      onCreated()
      close()
    },
    onError: (err) => setError(errorMessage(err)),
  })

  const userCheck = Username.safeParse(username)
  const passCheck = Password.safeParse(password)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (userCheck.success && passCheck.success) create.mutate()
  }

  return (
    <Dialog
      open={open}
      title="Novo usuário"
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancelar
          </button>
          <button className="btn btn-primary" type="submit" form="create-user" disabled={create.isPending}>
            {create.isPending ? 'Criando…' : 'Criar'}
          </button>
        </>
      }
    >
      <form id="create-user" className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <div>
          <label className="label" htmlFor="nu-username">
            Usuário
          </label>
          <input
            id="nu-username"
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase())}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          {touched && !userCheck.success && (
            <div className="text-err mt-1 text-xs">{userCheck.error.issues[0]?.message ?? 'Nome inválido.'}</div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="nu-password">
            Senha (mínimo 12 caracteres)
          </label>
          <input
            id="nu-password"
            type="password"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          {touched && !passCheck.success && (
            <div className="text-err mt-1 text-xs">A senha precisa ter pelo menos 12 caracteres.</div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="nu-role">
            Papel
          </label>
          <select id="nu-role" className="select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
      </form>
    </Dialog>
  )
}

function ResetPasswordDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const toast = useToast()
  const [password, setPassword] = useState('')
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    setPassword('')
    setTouched(false)
    setError(null)
    onClose()
  }

  const save = useMutation({
    mutationFn: (u: User) => api<User>(`/api/users/${u.id}`, { method: 'PATCH', body: { password } }),
    onSuccess: (u) => {
      toast.push({ kind: 'ok', text: `Senha de ${u.username} redefinida.` })
      close()
    },
    onError: (err) => setError(errorMessage(err)),
  })

  const check = Password.safeParse(password)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (user && check.success) save.mutate(user)
  }

  return (
    <Dialog
      open={!!user}
      title={`Redefinir senha de ${user?.username ?? ''}`}
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancelar
          </button>
          <button className="btn btn-primary" type="submit" form="reset-password" disabled={save.isPending}>
            {save.isPending ? 'Salvando…' : 'Salvar senha'}
          </button>
        </>
      }
    >
      <form id="reset-password" className="flex flex-col gap-2" onSubmit={submit} noValidate>
        <label className="label" htmlFor="rp-password">
          Nova senha (mínimo 12 caracteres)
        </label>
        <input
          id="rp-password"
          type="password"
          className="input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
        />
        {touched && !check.success && (
          <div className="text-err text-xs">A senha precisa ter pelo menos 12 caracteres.</div>
        )}
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
      </form>
    </Dialog>
  )
}
