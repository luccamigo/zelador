// Aviso de servidor remoto fora do ar.
import { LOCAL_HOST_ID } from '@capataz/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useHost, useRemoteHost, HOSTS_KEY } from '../lib/host'

/** Tela no lugar da página quando o servidor selecionado não responde. */
export function OfflineHost({ message }: { message: string }) {
  const { setHostId, clearOffline } = useHost()
  const remote = useRemoteHost()
  const qc = useQueryClient()
  const retry = () => {
    clearOffline()
    void qc.invalidateQueries({ queryKey: HOSTS_KEY })
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'op' || q.queryKey[0] === 'metrics' })
  }
  return (
    <div className="mx-auto mt-6 flex max-w-lg flex-col items-center gap-3 text-center">
      <div className="bg-err-soft text-err flex h-10 w-10 items-center justify-center rounded-full text-lg" aria-hidden>
        !
      </div>
      <h1 className="text-lg font-semibold">{remote?.name ?? 'O servidor'} está fora do ar</h1>
      <p className="text-muted text-sm">
        O painel não conseguiu falar com ele. Pode ser o servidor desligado, o Tailscale fora ou o Zelador de lá parado.
      </p>
      <code className="bg-surface-2 text-muted max-w-full rounded-md px-2.5 py-1.5 text-xs break-words">{message}</code>
      <div className="flex flex-wrap justify-center gap-2">
        <button className="btn btn-primary" onClick={retry}>
          Tentar de novo
        </button>
        <button className="btn" onClick={() => setHostId(LOCAL_HOST_ID)}>
          Voltar para este servidor
        </button>
      </div>
    </div>
  )
}
