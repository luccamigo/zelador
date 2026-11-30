import type { ConfirmationRequest, ConfirmationStatus } from '@capataz/shared'
import { ALL_HOSTS, OPS } from '@capataz/shared'
import { redact, redactValue } from './redact.js'
import { createHash, randomUUID } from 'node:crypto'
import type { Db } from './db.js'
import { ApiFailure } from './errors.js'
import type { Actor } from './ops/policy.js'
import { effectiveRole, permissionsFor } from './rbac.js'

export const CONFIRMATION_TTL_MS = 15 * 60 * 1000

type Row = {
  id: string
  host_id: string
  requested_by: number | null
  requested_by_name: string
  channel: string
  operation: string
  input_json: string
  action_hash: string
  target: string | null
  summary_json: string
  type_to_confirm: string
  status: string
  created_at: number
  expires_at: number
  admin_only?: number
}

/** O hash amarra a confirmação à entrada exata: se alguém trocar uma vírgula, a aprovação não vale. */
export function actionHash(operation: string, inputJson: string) {
  return createHash('sha256').update(`${operation}\n${inputJson}`).digest('hex')
}

export function createConfirmation(
  db: Db,
  args: {
    hostId: string
    actor: Actor
    operation: string
    input: unknown
    target: string | null
    summary: string[]
    typeToConfirm: string
    /** Só Admin aprova (ex.: compose que dá poder sobre o host). */
    adminOnly?: boolean
  },
  now = Date.now(),
): ConfirmationRequest {
  const id = randomUUID()
  const inputJson = JSON.stringify(args.input)
  const expiresAt = now + CONFIRMATION_TTL_MS
  db.prepare(
    `insert into confirmations (id, host_id, requested_by, requested_by_name, channel, operation, input_json,
       action_hash, target, summary_json, type_to_confirm, status, created_at, expires_at, admin_only)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  ).run(
    id,
    args.hostId,
    args.actor.userId || null,
    args.actor.username,
    args.actor.channel,
    args.operation,
    inputJson,
    actionHash(args.operation, inputJson),
    args.target,
    JSON.stringify(args.summary),
    args.typeToConfirm,
    now,
    expiresAt,
    args.adminOnly ? 1 : 0,
  )
  return toRequest({
    id,
    operation: args.operation,
    target: args.target,
    summary_json: JSON.stringify(args.summary),
    type_to_confirm: args.typeToConfirm,
    expires_at: expiresAt,
    admin_only: args.adminOnly ? 1 : 0,
  })
}

function toRequest(r: Pick<Row, 'id' | 'operation' | 'target' | 'summary_json' | 'type_to_confirm' | 'expires_at' | 'admin_only'>) {
  const meta = OPS[r.operation as keyof typeof OPS]
  return {
    id: r.id,
    operation: r.operation,
    title: meta?.title ?? r.operation,
    target: r.target,
    summary: JSON.parse(r.summary_json) as string[],
    typeToConfirm: r.type_to_confirm,
    expiresAt: r.expires_at,
    adminOnly: Boolean(r.admin_only),
  } satisfies ConfirmationRequest
}

/**
 * Valida uma aprovação e devolve a operação + entrada originais. Quem aprova precisa ser humano
 * (UI) ou a CLI; um token MCP nunca aprova a própria ação.
 */
export function claimConfirmation(
  db: Db,
  id: string,
  approver: Actor,
  typed: string,
  now = Date.now(),
): { operation: string; input: unknown } {
  if (approver.channel === 'mcp') throw new ApiFailure('forbidden', 'confirmações só podem ser aprovadas no painel')
  const row = db.prepare('select * from confirmations where id = ?').get(id) as Row | undefined
  if (!row) throw new ApiFailure('not_found', 'confirmação não encontrada')
  if (row.status !== 'pending') throw new ApiFailure('conflict', `esta confirmação já foi ${row.status === 'approved' ? 'usada' : 'encerrada'}`)
  if (row.expires_at <= now) {
    db.prepare("update confirmations set status = 'expired' where id = ?").run(id)
    throw new ApiFailure('conflict', 'a confirmação expirou; peça a ação de novo')
  }
  // Aprova quem tem a permissão da operação (a execução reaplica a política com o papel de quem aprova).
  const meta = OPS[row.operation as keyof typeof OPS]
  if (!meta || !permissionsFor(approver.bindings, row.host_id, approver.roleCap).includes(meta.permission)) {
    throw new ApiFailure('forbidden', 'seu papel não permite aprovar esta ação')
  }
  if (row.admin_only && effectiveRole(approver.bindings, row.host_id, approver.roleCap) !== 'admin') {
    throw new ApiFailure('forbidden', 'esta ação dá poder sobre o servidor: só um Admin aprova')
  }
  if (typed.trim() !== row.type_to_confirm) {
    throw new ApiFailure('invalid_input', `digite exatamente "${row.type_to_confirm}" para confirmar`)
  }
  if (actionHash(row.operation, row.input_json) !== row.action_hash) {
    throw new ApiFailure('conflict', 'a ação mudou depois de pedida; peça de novo')
  }
  // Marca como usada ANTES de executar: dois cliques simultâneos não executam duas vezes.
  const claimed = db
    .prepare("update confirmations set status = 'approved', decided_by = ?, decided_at = ? where id = ? and status = 'pending'")
    .run(approver.userId || null, now, id)
  if (claimed.changes !== 1) throw new ApiFailure('conflict', 'esta confirmação já foi usada')
  return { operation: row.operation, input: JSON.parse(row.input_json) }
}

/** Decidida a confirmação, a entrada completa (compose, conteúdo, variáveis) não precisa mais ficar guardada. */
function scrubInput(db: Db, id: string) {
  const row = db.prepare('select input_json from confirmations where id = ?').get(id) as { input_json: string } | undefined
  if (!row) return
  let parsed: unknown = null
  try {
    parsed = JSON.parse(row.input_json)
  } catch {
    // fica nulo
  }
  db.prepare('update confirmations set input_json = ? where id = ?').run(JSON.stringify(redactValue(parsed)), id)
}

export function completeConfirmation(db: Db, id: string, result: unknown) {
  db.prepare('update confirmations set result_json = ? where id = ?').run(JSON.stringify(redactValue(result ?? null)), id)
  scrubInput(db, id)
}

/** Situação de uma confirmação, para quem a pediu (o agente) acompanhar. */
export function confirmationStatus(db: Db, id: string, requestedBy?: string): ConfirmationStatus {
  const row = db.prepare('select * from confirmations where id = ?').get(id) as
    | (Row & { error: string | null; result_json: string | null })
    | undefined
  if (!row || (requestedBy !== undefined && row.requested_by_name !== requestedBy)) {
    throw new ApiFailure('not_found', 'confirmação não encontrada')
  }
  const expired = row.status === 'pending' && row.expires_at <= Date.now()
  return {
    id: row.id,
    operation: row.operation,
    status: expired ? 'expired' : (row.status as ConfirmationStatus['status']),
    error: row.error,
    result: row.result_json ? JSON.parse(row.result_json) : null,
  }
}

export function failConfirmation(db: Db, id: string, error: string) {
  db.prepare("update confirmations set status = 'failed', error = ? where id = ?").run(redact(error), id)
  scrubInput(db, id)
}

export function cancelConfirmation(db: Db, id: string, actor: Actor) {
  const row = db.prepare('select requested_by, status from confirmations where id = ?').get(id) as
    | { requested_by: number | null; status: string }
    | undefined
  if (!row) throw new ApiFailure('not_found', 'confirmação não encontrada')
  if (row.status !== 'pending') return
  // Cancela quem pediu ou um Admin; um Leitor que só soube do id não derruba o pedido de ninguém.
  if (!(actor.userId && row.requested_by === actor.userId) && effectiveRole(actor.bindings, ALL_HOSTS, actor.roleCap) !== 'admin') {
    throw new ApiFailure('forbidden', 'só quem pediu ou um Admin cancela esta confirmação')
  }
  scrubInput(db, id)
  db.prepare("update confirmations set status = 'cancelled', decided_by = ?, decided_at = ? where id = ?").run(
    actor.userId || null,
    Date.now(),
    id,
  )
}

/** Detalhe de uma confirmação para a tela de aprovação (inclusive as pedidas pelo agente). */
export function getConfirmation(db: Db, id: string) {
  const row = db.prepare('select * from confirmations where id = ?').get(id) as Row | undefined
  if (!row) throw new ApiFailure('not_found', 'confirmação não encontrada')
  const st = confirmationStatus(db, id)
  return {
    request: toRequest(row),
    status: st.status,
    requestedBy: row.requested_by_name,
    requestedById: row.requested_by,
    channel: row.channel,
    createdAt: row.created_at,
    result: st.result,
    error: st.error,
  }
}

export function listPendingConfirmations(db: Db, now = Date.now()) {
  return (db
    .prepare("select * from confirmations where status = 'pending' and expires_at > ? order by created_at desc")
    .all(now) as Row[]).map((r) => ({ ...toRequest(r), requestedBy: r.requested_by_name, requestedById: r.requested_by }))
}
