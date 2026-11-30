// Sessão do usuário: GET /api/setup → (setup | GET /api/auth/me) e o `Me` disponível via contexto.
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LOCAL_HOST_ID, ROLE_PERMISSIONS, type Me, type Permission, type Role } from '@capataz/shared'
import { api, HttpError, setUnauthorizedHandler } from '../lib/api'
import { useHost } from '../lib/host'
import { effectiveRole, hasPerm } from '../lib/permissions'

interface SetupStatus {
  needed: boolean
}

interface AuthState {
  /** `undefined` enquanto carrega; `null` sem sessão. */
  me: Me | null | undefined
  /** Papel no servidor selecionado. */
  role: Role | null
  /** Papel neste servidor (o do painel): vale para usuários, tokens, auditoria e servidores. */
  localRole: Role | null
  setupNeeded: boolean | undefined
  loading: boolean
  /** Falha ao falar com o core (rede, 5xx). */
  error: Error | null
  retry: () => void
  /** Permissão no servidor selecionado (operações, métricas, logs, terminal). */
  can: (perm: Permission) => boolean
  /** Permissão no painel (este servidor), independente do servidor selecionado. */
  canPanel: (perm: Permission) => boolean
  signedIn: (me: Me) => void
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export const ME_KEY = ['auth', 'me'] as const
export const SETUP_KEY = ['auth', 'setup'] as const

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const { hostId } = useHost()

  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: ({ signal }) => api<SetupStatus>('/api/setup', { signal, noAuthRedirect: true }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  })

  const meQ = useQuery({
    queryKey: ME_KEY,
    queryFn: async ({ signal }) => {
      try {
        return await api<Me>('/api/auth/me', { signal, noAuthRedirect: true })
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) return null
        throw err
      }
    },
    enabled: setup.data?.needed === false,
    staleTime: 5 * 60_000,
    retry: 1,
  })

  // Um 401 em qualquer chamada: limpa o cache e a sessão; as rotas protegidas mandam para /login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      qc.setQueryData(ME_KEY, null)
    })
    return () => setUnauthorizedHandler(null)
  }, [qc])

  const signedIn = useCallback(
    (me: Me) => {
      qc.setQueryData(SETUP_KEY, { needed: false })
      qc.setQueryData(ME_KEY, me)
    },
    [qc],
  )

  const logout = useCallback(async () => {
    try {
      await api<void>('/api/auth/logout', { method: 'POST', noAuthRedirect: true })
    } catch {
      // mesmo com erro, a sessão local é descartada
    }
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' })
    qc.setQueryData(ME_KEY, null)
  }, [qc])

  const me = setup.data?.needed ? null : meQ.data
  const value = useMemo<AuthState>(() => {
    // `Me.permissions` é o efetivo no servidor local; nos outros, deriva do papel (o painel checa igual).
    const role = me ? effectiveRole(me.roles, hostId) : null
    const hostPerms: readonly Permission[] =
      hostId === LOCAL_HOST_ID ? (me?.permissions ?? []) : role ? ROLE_PERMISSIONS[role] : []
    return {
      me,
      role,
      localRole: me ? effectiveRole(me.roles) : null,
      setupNeeded: setup.data?.needed,
      loading: setup.isPending || (setup.data?.needed === false && meQ.isPending),
      error: setup.error ?? meQ.error ?? null,
      retry: () => {
        void setup.refetch()
        void meQ.refetch()
      },
      can: (perm) => !!me && hostPerms.includes(perm),
      canPanel: (perm) => hasPerm(me, perm),
      signedIn,
      logout,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, hostId, setup.data, setup.isPending, setup.error, meQ.isPending, meQ.error, signedIn, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth fora do AuthProvider')
  return ctx
}

/** Para páginas dentro do layout protegido: `me` sempre presente. */
export function useMe(): Me {
  const { me } = useAuth()
  if (!me) throw new Error('useMe sem sessão')
  return me
}
