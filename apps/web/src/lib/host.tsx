// Servidor selecionado (Fase 6): guardado em contexto + localStorage, sobrevive ao recarregar.
// Tudo que é "deste servidor" (operações, métricas, WebSockets) segue a escolha; o que é do painel
// (usuários, tokens, auditoria, servidores, confirmações do agente) fica sempre no servidor local.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LOCAL_HOST_ID, type HostSummary } from '@capataz/shared'
import { api, setCurrentHost, setHostStatusHandler } from './api'

const STORAGE_KEY = 'capataz.host'

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || LOCAL_HOST_ID
  } catch {
    return LOCAL_HOST_ID
  }
}

interface HostState {
  hostId: string
  isLocal: boolean
  setHostId: (id: string) => void
  /** Mensagem do último 409 "offline" do servidor selecionado; null se respondeu depois disso. */
  offline: string | null
  /** Esquece o aviso (para "Tentar de novo"). */
  clearOffline: () => void
}

const HostContext = createContext<HostState | null>(null)

export function HostProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [hostId, setState] = useState(() => {
    const id = readStored()
    // Síncrono: as primeiras queries já saem para o servidor certo.
    setCurrentHost(id)
    return id
  })
  const [offline, setOffline] = useState<Record<string, string>>({})

  const setHostId = useCallback(
    (id: string) => {
      setCurrentHost(id)
      try {
        localStorage.setItem(STORAGE_KEY, id)
      } catch {
        // sem armazenamento: só não lembra depois de recarregar
      }
      setState(id)
      // As chaves já levam o id do servidor (nada se mistura); invalidar só garante dados frescos ao voltar.
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' })
    },
    [qc],
  )

  useEffect(() => {
    setHostStatusHandler((id, message) => {
      setOffline((cur) => {
        if (message === null) {
          if (!(id in cur)) return cur
          const next = { ...cur }
          delete next[id]
          return next
        }
        return cur[id] === message ? cur : { ...cur, [id]: message }
      })
    })
    return () => setHostStatusHandler(null)
  }, [])

  const clearOffline = useCallback(() => {
    setOffline((cur) => {
      if (!(hostId in cur)) return cur
      const next = { ...cur }
      delete next[hostId]
      return next
    })
  }, [hostId])

  const value = useMemo<HostState>(
    () => ({ hostId, isLocal: hostId === LOCAL_HOST_ID, setHostId, offline: offline[hostId] ?? null, clearOffline }),
    [hostId, setHostId, offline, clearOffline],
  )
  return <HostContext.Provider value={value}>{children}</HostContext.Provider>
}

export function useHost(): HostState {
  const ctx = useContext(HostContext)
  if (!ctx) throw new Error('useHost fora do HostProvider')
  return ctx
}

export const HOSTS_KEY = ['hosts'] as const

/** GET /api/hosts: este servidor + os pareados em que o usuário tem papel. */
export function useHosts(enabled = true) {
  return useQuery({
    queryKey: HOSTS_KEY,
    queryFn: ({ signal }) => api<HostSummary[]>('/api/hosts', { signal }),
    refetchInterval: 30_000,
    staleTime: 10_000,
    enabled,
  })
}

/** O servidor selecionado quando ele NÃO é este (nome e endereço, para o aviso de fora do ar). */
export function useRemoteHost(): { id: string; name: string; url: string | null } | null {
  const { hostId, isLocal } = useHost()
  const hosts = useHosts(!isLocal)
  if (isLocal) return null
  const h = hosts.data?.find((x) => x.id === hostId)
  return { id: hostId, name: h?.name ?? hostId, url: h?.url ?? null }
}
