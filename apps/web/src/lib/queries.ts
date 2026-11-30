// Hooks de dados sobre TanStack Query.
import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query'
import type { ContainerSummary, HostMetrics, OpInput, OpName, OpOutput } from '@capataz/shared'
import { callOp, errorMessage, getCurrentHost, hostGet, isCancelled } from './api'
import { useHost } from './host'
import { useToast } from '../components/Toast'

/**
 * Chave de cache de uma operação. Com entrada, inclui o servidor (padrão: o selecionado), para que
 * dados de dois servidores nunca se misturem. Sem entrada, é o prefixo usado para invalidar (todos os servidores).
 */
export const opKey = <N extends OpName>(name: N, input?: OpInput<N>, hostId: string = getCurrentHost()) =>
  input === undefined ? (['op', name] as const) : (['op', name, input, hostId] as const)

type OpQueryOptions<N extends OpName> = Omit<UseQueryOptions<OpOutput<N>, Error>, 'queryKey' | 'queryFn'>

export function useOp<N extends OpName>(name: N, input: OpInput<N>, options: OpQueryOptions<N> = {}) {
  const { hostId } = useHost()
  return useQuery<OpOutput<N>, Error>({
    queryKey: opKey(name, input, hostId),
    queryFn: ({ signal }) => callOp(name, input, signal, hostId),
    ...options,
  })
}

export type MetricsRange = '1h' | '24h' | '7d' | '30d'

/** Passo de atualização de cada período: 1h é memória (10 s); os outros vêm do histórico em disco. */
const METRICS_REFRESH: Record<MetricsRange, number> = {
  '1h': 10_000,
  '24h': 60_000,
  '7d': 5 * 60_000,
  '30d': 10 * 60_000,
}

/** GET /api/metrics/host?range= (este servidor) ou /api/hosts/:id/metrics?range= (outro). */
export function useHostMetrics(range: MetricsRange = '1h', enabled = true) {
  const { hostId } = useHost()
  const q = `?range=${range}`
  return useQuery({
    queryKey: ['metrics', 'host', hostId, range],
    queryFn: ({ signal }) => hostGet<HostMetrics>(`/metrics/host${q}`, `/metrics${q}`, hostId, signal),
    refetchInterval: METRICS_REFRESH[range],
    enabled,
  })
}

export type ContainerActionOp = 'container.start' | 'container.stop' | 'container.restart'

const ACTION_DONE: Record<ContainerActionOp, string> = {
  'container.start': 'iniciado',
  'container.stop': 'parado',
  'container.restart': 'reiniciado',
}

/** Iniciar/parar/reiniciar com toast e invalidação das listas. */
export function useContainerAction() {
  const qc = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: ({ op, container }: { op: ContainerActionOp; container: Pick<ContainerSummary, 'id' | 'name'> }) =>
      callOp(op, { ref: container.id }),
    onSuccess: (_data, { op, container }) => {
      toast.push({ kind: 'ok', text: `${container.name} ${ACTION_DONE[op]}.` })
    },
    onError: (err, { container }) => {
      if (isCancelled(err)) return
      toast.push({ kind: 'err', text: `${container.name}: ${errorMessage(err)}` })
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['op', 'containers.list'] })
      void qc.invalidateQueries({ queryKey: ['op', 'container.inspect'] })
      void qc.invalidateQueries({ queryKey: ['op', 'host.info'] })
    },
  })
}

export interface OpMutationOptions<N extends OpName> {
  /** Texto do toast de sucesso (null/undefined = sem toast). */
  success?: (out: OpOutput<N>, input: OpInput<N>) => string | null | undefined
  /** Prefixo do toast de erro, ex.: nome do alvo. */
  errorPrefix?: (input: OpInput<N>) => string | null | undefined
  /** Operações de leitura cujo cache fica velho depois desta mudança. */
  invalidate?: OpName[]
  onSuccess?: (out: OpOutput<N>, input: OpInput<N>) => void
}

/**
 * Mutação genérica sobre o catálogo. Passa por `callOp`, então uma resposta 202 abre o diálogo de
 * confirmação; cancelar rejeita sem toast. Erros do servidor vão para o toast.
 */
export function useOpMutation<N extends OpName>(name: N, opts: OpMutationOptions<N> = {}) {
  const qc = useQueryClient()
  const toast = useToast()
  return useMutation<OpOutput<N>, Error, OpInput<N>>({
    mutationFn: (input) => callOp(name, input),
    onSuccess: (out, input) => {
      const text = opts.success?.(out, input)
      if (text) toast.push({ kind: 'ok', text })
      opts.onSuccess?.(out, input)
    },
    onError: (err, input) => {
      if (isCancelled(err)) return
      const prefix = opts.errorPrefix?.(input)
      toast.push({ kind: 'err', text: prefix ? `${prefix}: ${errorMessage(err)}` : errorMessage(err) })
    },
    onSettled: (_out, err) => {
      if (isCancelled(err)) return
      for (const op of opts.invalidate ?? []) void qc.invalidateQueries({ queryKey: ['op', op] })
    },
  })
}

/** Leituras afetadas por qualquer mudança em stacks. */
export const STACK_READS: OpName[] = [
  'stacks.list',
  'stack.read',
  'stacks.import_candidates',
  'containers.list',
  'container.inspect',
  'host.info',
]

/** Leituras afetadas por mudanças em apps (um app é também um stack). */
export const APP_READS: OpName[] = ['apps.list', 'app.read', ...STACK_READS]

/** Leituras afetadas por mudanças no explorador de arquivos. */
export const FILE_READS: OpName[] = ['files.list', 'files.read', 'files.trash_list']

/** Endereços HTTPS dos apps (todos os stacks): a página de endereços, a aba do stack e os apps usam a mesma chave. */
export function useAppRoutes(enabled = true) {
  return useOp('routes.list', {}, { staleTime: 30_000, enabled })
}

/** Leituras afetadas pela cópia dos dados de um stack. */
export const SNAPSHOT_READS: OpName[] = ['stack.snapshots', 'stack.snapshot_plan']

/** Leituras afetadas por remoções no assistente de espaço. */
export const DISK_READS: OpName[] = ['disk.report', 'images.list', 'volumes.list', 'host.info']
