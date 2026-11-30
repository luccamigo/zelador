// Dicas de permissão para a UI. O servidor decide de verdade; aqui só escondemos/desabilitamos.
import {
  ALL_HOSTS,
  LOCAL_HOST_ID,
  ROLE_RANK,
  type ContainerSummary,
  type Me,
  type Permission,
  type Role,
  type RoleBinding,
} from '@capataz/shared'

export function hasPerm(me: Me | null | undefined, perm: Permission): boolean {
  return !!me && me.permissions.includes(perm)
}

/** Maior papel válido no servidor local (bindings `local` ou `*`). */
export function effectiveRole(roles: RoleBinding[], hostId = LOCAL_HOST_ID): Role | null {
  let best: Role | null = null
  for (const b of roles) {
    if (b.hostId !== hostId && b.hostId !== ALL_HOSTS) continue
    if (best === null || ROLE_RANK[b.role] > ROLE_RANK[best]) best = b.role
  }
  return best
}

export interface ActionHint {
  /** Mostrar o botão? (sem a permissão básica, nem aparece) */
  visible: boolean
  disabled: boolean
  /** Explicação curta para o tooltip quando desabilitado. */
  reason?: string
}

export interface ContainerActionHints {
  start: ActionHint
  stop: ActionHint
  restart: ActionHint
  logs: ActionHint
  terminal: ActionHint
  /** Remover (Admin, só parado e não protegido; aparece só quando faz sentido). */
  remove: ActionHint
}

export function isRunning(c: Pick<ContainerSummary, 'state'>): boolean {
  return c.state === 'running'
}

/** Estados em que o container está parado de fato (pode ser removido sem forçar). */
const STOPPED_STATES = new Set(['exited', 'created', 'dead'])

export function isStopped(c: Pick<ContainerSummary, 'state'>): boolean {
  return STOPPED_STATES.has(c.state)
}

/** `can`: permissão no servidor selecionado (useAuth().can). */
export function containerActionHints(c: ContainerSummary, can: (perm: Permission) => boolean): ContainerActionHints {
  const control = can('containers.control')
  const admin = can('users.manage')
  const running = isRunning(c)

  const ok: ActionHint = { visible: true, disabled: false }
  const off = (reason: string): ActionHint => ({ visible: true, disabled: true, reason })
  const hidden: ActionHint = { visible: false, disabled: true }

  const start = !control ? hidden : running ? off('Já está em execução') : ok
  const stop = !control
    ? hidden
    : c.protected
      ? off('Container protegido: não pode ser parado')
      : !running
        ? off('Não está em execução')
        : ok
  const restart = !control
    ? hidden
    : !running
      ? off('Não está em execução')
      : c.protected && !admin
        ? off('Container protegido: só Admin pode reiniciar')
        : ok
  const logs = can('logs.read') ? ok : hidden
  const terminal = !can('terminal.open')
    ? hidden
    : c.protected
      ? off('Container protegido: terminal bloqueado')
      : !running
        ? off('Terminal só com o container em execução')
        : ok

  const remove = can('system.write') && isStopped(c) && !c.protected ? ok : hidden

  return { start, stop, restart, logs, terminal, remove }
}
