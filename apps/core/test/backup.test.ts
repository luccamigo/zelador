import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lastSnapshotAt, snapshotDb } from '../src/backup.js'
import { openDb } from '../src/db.js'

describe('cópia do banco para o backup', () => {
  it('gera um banco íntegro e legível, só pelo dono, e substitui a cópia anterior', () => {
    const dir = mkdtempSync(join(tmpdir(), 'capataz-bkp-'))
    const db = openDb(join(dir, 'capataz.db'))
    expect(statSync(join(dir, 'capataz.db')).mode & 0o777).toBe(0o600)
    db.prepare("insert into users (username, password_hash, created_at) values ('a', 'h', 1)").run()
    const first = snapshotDb(db, dir)
    db.prepare("insert into users (username, password_hash, created_at) values ('b', 'h', 2)").run()
    snapshotDb(db, dir)
    expect(statSync(first).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'backups')).mode & 0o777).toBe(0o700)
    expect(lastSnapshotAt(dir)).not.toBeNull()
    const copy = openDb(first)
    expect(copy.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(copy.prepare('select username from users order by id').all()).toEqual([{ username: 'a' }, { username: 'b' }])
  })
})
