import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from '../src/db.js'
import { purgeOld } from '../src/retention.js'

const DAY = 86_400_000

describe('limpeza por idade', () => {
  it('apaga só o que passou do prazo, inclusive o arquivo da gravação; nunca fora da pasta de dados', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capataz-ret-'))
    mkdirSync(join(dir, 'terminal'))
    const db = openDb(':memory:')
    const now = 1_800_000_000_000
    const ev = db.prepare("insert into audit_events (ts, host_id, channel, operation, decision) values (?, 'local', 'ui', 'x', 'allow')")
    ev.run(now - 400 * DAY)
    ev.run(now - 10 * DAY)
    const term = db.prepare("insert into terminal_sessions (id, user_id, host_id, container, started_at, transcript_path) values (?, 1, 'local', 'c', ?, ?)")
    writeFileSync(join(dir, 'terminal', 'velha.cast'), 'x')
    writeFileSync(join(dir, 'terminal', 'nova.cast'), 'x')
    const fora = join(dir, '..', `fora-${Date.now()}.txt`)
    writeFileSync(fora, 'não apagar')
    term.run('velha', now - 100 * DAY, 'terminal/velha.cast')
    term.run('nova', now - 5 * DAY, 'terminal/nova.cast')
    term.run('maliciosa', now - 100 * DAY, `../${fora.split('/').at(-1)}`)

    const r = await purgeOld(db, dir, { auditDays: 365, terminalDays: 90 }, now)
    expect(r).toMatchObject({ audit: 1, terminal: 2 })
    expect(db.prepare('select count(*) n from audit_events').get()).toEqual({ n: 1 })
    expect(existsSync(join(dir, 'terminal', 'velha.cast'))).toBe(false)
    expect(existsSync(join(dir, 'terminal', 'nova.cast'))).toBe(true)
    expect(existsSync(fora)).toBe(true)
  })
})
