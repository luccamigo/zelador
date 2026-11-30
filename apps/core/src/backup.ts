import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Db } from './db.js'

/**
 * Cópia consistente do banco do painel para o backup (Backrest) levar.
 * O arquivo vivo muda durante a cópia (WAL); `VACUUM INTO` gera um retrato fechado e íntegro.
 * Fica sempre um só arquivo: o histórico é do restic.
 */
export function snapshotDb(db: Db, dataDir: string): string {
  const dir = join(dataDir, 'backups')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const target = join(dir, 'capataz.db')
  const tmp = `${target}.tmp`
  rmSync(tmp, { force: true })
  db.exec(`vacuum into '${tmp.replace(/'/g, "''")}'`)
  chmodSync(tmp, 0o600)
  renameSync(tmp, target)
  return target
}

export function lastSnapshotAt(dataDir: string): number | null {
  const target = join(dataDir, 'backups', 'capataz.db')
  return existsSync(target) ? statSync(target).mtimeMs : null
}

/** A cada `intervalMs` (padrão 6 h) e logo ao iniciar. Falha só avisa no log: o painel não para por isso. */
export function scheduleSnapshots(db: Db, dataDir: string, intervalMs = 6 * 3_600_000) {
  const run = () => {
    try {
      snapshotDb(db, dataDir)
    } catch (err) {
      console.warn('cópia do banco para o backup falhou:', err instanceof Error ? err.message : err)
    }
  }
  run()
  const timer = setInterval(run, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
