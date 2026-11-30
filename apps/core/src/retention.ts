import { rm } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { Db } from './db.js'

const DAY = 86_400_000

export type RetentionConfig = {
  /** Auditoria (padrão 365 dias). */
  auditDays: number
  /** Gravações do terminal (padrão 90 dias): costumam ter saída de comandos, às vezes sensível. */
  terminalDays: number
}

/**
 * Limpeza por idade, para o banco e o disco não crescerem para sempre.
 * Fica: tudo dentro do prazo, alertas ativos e confirmações pendentes.
 */
export async function purgeOld(db: Db, dataDir: string, cfg: RetentionConfig, now = Date.now()) {
  const audit = db.prepare('delete from audit_events where ts < ?').run(now - cfg.auditDays * DAY).changes as number

  const old = db.prepare('select id, transcript_path from terminal_sessions where started_at < ?').all(now - cfg.terminalDays * DAY) as {
    id: string
    transcript_path: string
  }[]
  for (const t of old) {
    const file = join(dataDir, t.transcript_path)
    // Só apaga dentro da pasta de dados (o caminho vem do banco, mas nunca se confia num caminho para rm).
    const rel = relative(dataDir, file)
    if (!rel.startsWith('..') && !isAbsolute(rel)) await rm(file, { force: true })
    db.prepare('delete from terminal_sessions where id = ?').run(t.id)
  }

  const alerts = db.prepare("delete from alerts where status = 'resolved' and resolved_at < ?").run(now - 90 * DAY).changes as number
  const confirmations = db.prepare("delete from confirmations where status != 'pending' and created_at < ?").run(now - 30 * DAY)
    .changes as number
  return { audit, terminal: old.length, alerts, confirmations }
}
