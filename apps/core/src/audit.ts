import type { AuditEvent } from '@capataz/shared'
import type { Db } from './db.js'
import { redactValue } from './redact.js'

export type AuditEntry = Omit<AuditEvent, 'id' | 'ts' | 'input' | 'error' | 'durationMs' | 'target'> & {
  target?: string | null
  error?: string | null
  durationMs?: number | null
  input?: unknown
}

export function recordAudit(db: Db, entry: AuditEntry, now = Date.now()) {
  db.prepare(
    `insert into audit_events
       (ts, host_id, user_id, username, channel, operation, target, decision, error, duration_ms, input_json)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now,
    entry.hostId,
    entry.userId,
    entry.username,
    entry.channel,
    entry.operation,
    entry.target ?? null,
    entry.decision,
    entry.error ?? null,
    entry.durationMs ?? null,
    entry.input === undefined ? null : JSON.stringify(redactValue(entry.input)),
  )
}

type Row = {
  id: number
  ts: number
  host_id: string
  user_id: number | null
  username: string | null
  channel: AuditEvent['channel']
  operation: string
  target: string | null
  decision: AuditEvent['decision']
  error: string | null
  duration_ms: number | null
  input_json: string | null
}

export function listAudit(db: Db, opts: { limit: number; before?: number; userId?: number }): AuditEvent[] {
  const where: string[] = []
  const params: (number | string)[] = []
  if (opts.before) {
    where.push('id < ?')
    params.push(opts.before)
  }
  if (opts.userId !== undefined) {
    where.push('user_id = ?')
    params.push(opts.userId)
  }
  const sql = `select * from audit_events ${where.length ? `where ${where.join(' and ')}` : ''} order by id desc limit ?`
  return (db.prepare(sql).all(...params, opts.limit) as Row[]).map((r) => ({
    id: r.id,
    ts: r.ts,
    hostId: r.host_id,
    userId: r.user_id,
    username: r.username,
    channel: r.channel,
    operation: r.operation,
    target: r.target,
    decision: r.decision,
    error: r.error,
    durationMs: r.duration_ms,
    input: r.input_json ? JSON.parse(r.input_json) : null,
  }))
}
