// Primeiro acesso (setup) e login.
import { useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { Password, Username, type Me } from '@capataz/shared'
import { useAuth } from '../auth/AuthContext'
import { api, errorMessage, HttpError } from '../lib/api'
import { Logo } from '../components/Layout'

function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth-screen flex min-h-[100dvh] items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-5 flex justify-center">
          <Logo />
        </div>
        <div className="auth-card glass-thick p-5">
          <h1 className="text-base font-semibold">{title}</h1>
          {subtitle && <div className="text-muted mt-1 text-sm">{subtitle}</div>}
          <div className="mt-4">{children}</div>
        </div>
      </div>
    </div>
  )
}

function FieldError({ text }: { text?: string | null }) {
  return text ? <div className="text-err mt-1 text-xs">{text}</div> : null
}

export function SetupPage() {
  const { setupNeeded, signedIn } = useAuth()
  const navigate = useNavigate()
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (setupNeeded === false) return <Navigate to="/login" replace />

  const userCheck = Username.safeParse(username)
  const passCheck = Password.safeParse(password)
  const userErr = touched && !userCheck.success ? (userCheck.error.issues[0]?.message ?? 'Nome inválido') : null
  const passErr = touched && !passCheck.success ? 'A senha precisa ter pelo menos 12 caracteres.' : null
  const confirmErr = touched && confirm !== password ? 'As senhas não conferem.' : null

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    setError(null)
    if (!code.trim() || !userCheck.success || !passCheck.success || confirm !== password) return
    setBusy(true)
    try {
      const me = await api<Me>('/api/setup', {
        method: 'POST',
        body: { code: code.trim(), username, password },
        noAuthRedirect: true,
      })
      signedIn(me)
      navigate('/', { replace: true })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title="Configuração inicial" subtitle="Crie o primeiro usuário Admin do Zelador.">
      <div className="bg-info-soft text-info mb-4 rounded-md px-3 py-2 text-xs leading-relaxed">
        O <strong>código de configuração</strong> é impresso no log do core na primeira inicialização. Veja, por
        exemplo, com <code className="font-mono">docker logs capataz</code> (ou no terminal onde o core está rodando).
      </div>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <div>
          <label className="label" htmlFor="code">
            Código de configuração
          </label>
          <input
            id="code"
            className="input font-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            autoFocus
          />
          <FieldError text={touched && !code.trim() ? 'Informe o código.' : null} />
        </div>
        <div>
          <label className="label" htmlFor="username">
            Usuário
          </label>
          <input
            id="username"
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase())}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
          />
          <FieldError text={userErr} />
        </div>
        <div>
          <label className="label" htmlFor="password">
            Senha (mínimo 12 caracteres)
          </label>
          <input
            id="password"
            type="password"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
          <FieldError text={passErr} />
        </div>
        <div>
          <label className="label" htmlFor="confirm">
            Repita a senha
          </label>
          <input
            id="confirm"
            type="password"
            className="input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
          />
          <FieldError text={confirmErr} />
        </div>
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary mt-1 h-9" disabled={busy}>
          {busy ? 'Criando…' : 'Criar Admin e entrar'}
        </button>
      </form>
    </AuthCard>
  )
}

export function LoginPage() {
  const { setupNeeded, me, signedIn } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const from = (location.state as { from?: string } | null)?.from ?? '/'
  if (setupNeeded) return <Navigate to="/setup" replace />
  if (me) return <Navigate to={from} replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!username || !password) return
    setBusy(true)
    setError(null)
    try {
      const me = await api<Me>('/api/auth/login', {
        method: 'POST',
        body: { username, password },
        noAuthRedirect: true,
      })
      signedIn(me)
      navigate(from, { replace: true })
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) setError('Usuário ou senha incorretos.')
      else if (err instanceof HttpError && err.status === 429)
        setError(err.message || 'Muitas tentativas. Aguarde alguns minutos.')
      else setError(errorMessage(err))
      setPassword('')
      document.getElementById('username')?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title="Entrar" subtitle="Quem cuida do seu servidor, sem fazer barulho.">
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <div>
          <label className="label" htmlFor="username">
            Usuário
          </label>
          <input
            id="username"
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
          />
        </div>
        <div>
          <label className="label" htmlFor="password">
            Senha
          </label>
          <input
            id="password"
            type="password"
            className="input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </div>
        {error && (
          <div className="bg-err-soft text-err rounded-md px-3 py-2 text-sm" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary mt-1 h-9" disabled={busy || !username || !password}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </AuthCard>
  )
}
