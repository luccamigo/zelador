// Cliente HTTP da UI: helper genérico `api()` + `callOp()` tipado pelo catálogo OPS.
import {
  ApiError,
  ConfirmationRequired,
  CSRF_HEADER,
  LOCAL_HOST_ID,
  type ConfirmationRequest,
  type ErrorCode,
  type OpInput,
  type OpName,
  type OpOutput,
} from '@capataz/shared'

export class HttpError extends Error {
  readonly status: number
  readonly code: ErrorCode | 'network'

  constructor(status: number, code: ErrorCode | 'network', message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

const STATUS_MESSAGES: Record<number, string> = {
  400: 'Dados inválidos.',
  401: 'Sessão expirada. Entre novamente.',
  403: 'Você não tem permissão para isso.',
  404: 'Não encontrado.',
  409: 'Conflito com o estado atual.',
  429: 'Muitas tentativas. Aguarde um pouco.',
}

let onUnauthorized: (() => void) | null = null

/** Registrado pelo AuthProvider: um 401 inesperado derruba a sessão e leva ao /login. */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  /** Não redirecionar para o login num 401 (login, /me, setup). */
  noAuthRedirect?: boolean
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  return (await request<T>(path, opts)).data
}

/** Igual a `api()`, mas devolve também o status HTTP (para distinguir 200 de 202). */
async function request<T>(path: string, opts: ApiOptions = {}): Promise<{ status: number; data: T }> {
  const method = opts.method ?? 'GET'
  const headers: Record<string, string> = { accept: 'application/json' }
  if (method !== 'GET') headers[CSRF_HEADER] = '1'
  if (opts.body !== undefined) headers['content-type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new HttpError(0, 'network', 'Sem conexão com o servidor.')
  }

  if (!res.ok) {
    let payload: unknown = null
    try {
      payload = await res.json()
    } catch {
      // corpo vazio ou não-JSON (ex.: proxy do Vite sem core)
    }
    const parsed = ApiError.safeParse(payload)
    const error = parsed.success
      ? new HttpError(res.status, parsed.data.code, parsed.data.error)
      : new HttpError(
          res.status,
          res.status === 401 ? 'unauthorized' : 'internal',
          // Sem corpo de erro do core num 5xx: quase sempre é o proxy sem o core rodando.
          res.status >= 500
            ? 'O core não respondeu (ele está rodando?).'
            : (STATUS_MESSAGES[res.status] ?? `Erro HTTP ${res.status}.`),
        )
    if (res.status === 401 && !opts.noAuthRedirect) onUnauthorized?.()
    throw error
  }

  if (res.status === 204) return { status: 204, data: undefined as T }
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T }
}

// --- Confirmações (202) ------------------------------------------------------------

/** O usuário fechou/cancelou a confirmação: nada foi feito. Não é erro para mostrar em toast. */
export class ConfirmationCancelledError extends Error {
  constructor() {
    super('Ação cancelada.')
    this.name = 'ConfirmationCancelledError'
  }
}

export function isCancelled(err: unknown): boolean {
  return err instanceof ConfirmationCancelledError
}

/** Mostra a confirmação e resolve com a saída da operação aprovada (ou rejeita se cancelada). */
type ConfirmationHandler = (req: ConfirmationRequest, hostId: string) => Promise<unknown>
let onConfirmation: ConfirmationHandler | null = null

/** Registrado pelo ConfirmationProvider. */
export function setConfirmationHandler(fn: ConfirmationHandler | null): void {
  onConfirmation = fn
}

// --- Servidor selecionado (Fase 6) -------------------------------------------------------
//
// O HostProvider guarda a escolha; aqui fica uma cópia síncrona para `callOp`, `opKey` e os
// WebSockets montarem o caminho certo sem precisar receber o id em cada chamada.

let currentHost: string = LOCAL_HOST_ID

export function getCurrentHost(): string {
  return currentHost
}

/** Só o HostProvider chama. */
export function setCurrentHost(id: string): void {
  currentHost = id
}

type HostStatusHandler = (hostId: string, offlineMessage: string | null) => void
let onHostStatus: HostStatusHandler | null = null

/** Registrado pelo HostProvider: um 409 "offline" vira o aviso de servidor fora do ar. */
export function setHostStatusHandler(fn: HostStatusHandler | null): void {
  onHostStatus = fn
}

export function isOfflineError(err: unknown): boolean {
  return err instanceof HttpError && err.status === 409 && /offline/i.test(err.message)
}

/** Requisição para um recurso de um servidor: avisa o HostProvider se o servidor remoto caiu ou voltou. */
async function hostRequest<T>(hostId: string, path: string, opts: ApiOptions): Promise<{ status: number; data: T }> {
  try {
    const res = await request<T>(path, opts)
    if (hostId !== LOCAL_HOST_ID) onHostStatus?.(hostId, null)
    return res
  } catch (err) {
    if (hostId !== LOCAL_HOST_ID && isOfflineError(err)) onHostStatus?.(hostId, (err as HttpError).message)
    throw err
  }
}

const hostPrefix = (hostId: string) => (hostId === LOCAL_HOST_ID ? '/api' : `/api/hosts/${encodeURIComponent(hostId)}`)

export function approveConfirmation<T = unknown>(
  id: string,
  typed: string,
  hostId: string = LOCAL_HOST_ID,
): Promise<T> {
  const path = `${hostPrefix(hostId)}/confirmations/${encodeURIComponent(id)}/approve`
  return hostRequest<T>(hostId, path, { method: 'POST', body: { typed } }).then((r) => r.data)
}

export function cancelConfirmation(id: string, hostId: string = LOCAL_HOST_ID): Promise<void> {
  const path = `${hostPrefix(hostId)}/confirmations/${encodeURIComponent(id)}/cancel`
  return hostRequest<void>(hostId, path, { method: 'POST' }).then(() => undefined)
}

/**
 * Chama uma operação do catálogo no servidor selecionado: POST /api/ops/:name (local) ou
 * /api/hosts/:hostId/ops/:name (outro servidor).
 * Se o core responder 202 (confirmação necessária), abre o diálogo de confirmação e a promessa
 * só resolve depois de aprovada, com a saída da operação; rejeita com ConfirmationCancelledError se cancelada.
 */
export async function callOp<N extends OpName>(
  name: N,
  input: OpInput<N>,
  signal?: AbortSignal,
  hostId: string = currentHost,
): Promise<OpOutput<N>> {
  const path = `${hostPrefix(hostId)}/ops/${encodeURIComponent(name)}`
  const { status, data } = await hostRequest<unknown>(hostId, path, { method: 'POST', body: input ?? {}, signal })
  if (status !== 202) return data as OpOutput<N>
  const parsed = ConfirmationRequired.safeParse(data)
  if (!parsed.success) throw new HttpError(202, 'internal', 'Resposta de confirmação inválida do core.')
  if (!onConfirmation) throw new HttpError(202, 'internal', 'Esta ação precisa de confirmação, mas a tela não suporta.')
  // A confirmação nasceu neste servidor: aprovar/cancelar tem que ir para ele, mesmo que o usuário troque de servidor no meio.
  return (await onConfirmation(parsed.data.confirmation, hostId)) as OpOutput<N>
}

/** GET de um recurso do servidor selecionado (ex.: métricas), com o mesmo aviso de offline. */
export function hostGet<T>(
  localPath: string,
  remotePath: string,
  hostId: string = currentHost,
  signal?: AbortSignal,
): Promise<T> {
  const path = hostId === LOCAL_HOST_ID ? `/api${localPath}` : `${hostPrefix(hostId)}${remotePath}`
  return hostRequest<T>(hostId, path, { signal }).then((r) => r.data)
}

/** Caminho do WebSocket de logs/terminal no servidor selecionado. */
export function hostWsPath(
  kind: 'logs' | 'terminal' | 'host-terminal',
  ref: string,
  query: string,
  hostId: string = currentHost,
): string {
  const base = hostId === LOCAL_HOST_ID ? `/ws/${kind}` : `/ws/hosts/${encodeURIComponent(hostId)}/${kind}`
  return `${base}/${encodeURIComponent(ref)}${query ? `?${query}` : ''}`
}

/** URL absoluta de WebSocket no mesmo host da página (ws: ou wss:). */
export function wsUrl(path: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}${path}`
}

export function errorMessage(err: unknown): string {
  if (err instanceof HttpError) return err.message
  if (isCancelled(err)) return 'Ação cancelada.'
  if (err instanceof Error) return err.message
  return 'Erro desconhecido.'
}
