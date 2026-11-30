import { ROLE_LABELS, type Permission, type Risk, type Role, type RoleBinding } from '@capataz/shared'
import type { ContainerTarget } from '../docker/host.js'
import { effectiveRole, permissionsFor } from '../rbac.js'

export type Actor = {
  userId: number
  username: string
  bindings: RoleBinding[]
  /** system = CLI dentro do container (quem tem `docker exec` já é root no host). */
  channel: 'ui' | 'mcp' | 'system'
  /** Teto de papel (tokens MCP na Fase 5). */
  roleCap?: Role
}

export type PolicyOp = { name: string; title: string; risk: Risk; permission: Permission }

export type Decision = { allow: true } | { allow: false; reason: string }

/**
 * Regras em código determinístico: nenhum texto (nem de um LLM) muda o resultado.
 * Ordem: acesso ao servidor → permissão do papel → risco proibido → container protegido → risco destrutivo.
 */
export function decide(actor: Actor, hostId: string, op: PolicyOp, target: ContainerTarget | null): Decision {
  const role = effectiveRole(actor.bindings, hostId, actor.roleCap)
  if (!role) return { allow: false, reason: 'você não tem acesso a este servidor' }

  if (!permissionsFor(actor.bindings, hostId, actor.roleCap).includes(op.permission)) {
    return { allow: false, reason: `o papel ${ROLE_LABELS[role]} não permite: ${op.title}` }
  }

  if (op.risk === 'forbidden') return { allow: false, reason: `${op.title} não é permitido` }

  if (target?.protected) {
    if (op.name === 'container.stop') {
      return { allow: false, reason: `${target.name} é protegido e não pode ser parado pelo painel` }
    }
    if (op.name === 'terminal.open') {
      return { allow: false, reason: `${target.name} é protegido; terminal não é permitido` }
    }
    if (op.name === 'container.fs_list' || op.name === 'container.fs_read') {
      return { allow: false, reason: `${target.name} é protegido; ver os arquivos de dentro dele não é permitido` }
    }
    if (op.name === 'container.restart' && role !== 'admin') {
      return { allow: false, reason: `${target.name} é protegido; só Admin pode reiniciar` }
    }
    if (op.risk === 'destructive') {
      return { allow: false, reason: `${target.name} é protegido contra ações destrutivas` }
    }
  }

  // Destrutivo: só Admin. A confirmação (digitar o nome do alvo) é cobrada depois, em execute.ts.
  if (op.risk === 'destructive' && role !== 'admin') {
    return { allow: false, reason: `${op.title} é destrutivo: só Admin` }
  }

  return { allow: true }
}

export const TERMINAL_OP: PolicyOp = {
  name: 'terminal.open',
  title: 'Abrir terminal',
  risk: 'change',
  permission: 'terminal.open',
}
