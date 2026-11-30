import { createHash, randomBytes } from 'node:crypto'
import type { Db } from '../db.js'

export const SESSION_MS = 12 * 60 * 60 * 1000
/** Mesmo com a aba aberta renovando, uma sessão não passa de 7 dias. */
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000
// Renovar a cada requisição gravaria no banco a cada poll da UI; renova só depois de 1 min.
const RENEW_AFTER_MS = 60 * 1000

// O banco guarda só o hash: quem ler o SQLite não consegue usar as sessões.
function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export function createSession(db: Db, userId: number, ip: string | null, now = Date.now(), userAgent: string | null = null): string {
  const token = randomBytes(32).toString('base64url')
  db.prepare('insert into sessions (id_hash, user_id, created_at, expires_at, ip, user_agent) values (?, ?, ?, ?, ?, ?)').run(
    hashToken(token),
    userId,
    now,
    now + SESSION_MS,
    ip,
    userAgent ? userAgent.slice(0, 300) : null,
  )
  return token
}

export function resolveSession(
  db: Db,
  token: string,
  now = Date.now(),
): { userId: number; renewed: boolean } | null {
  const id = hashToken(token)
  const row = db.prepare('select user_id, expires_at, created_at from sessions where id_hash = ?').get(id) as
    | { user_id: number; expires_at: number; created_at: number }
    | undefined
  if (!row) return null
  if (row.expires_at <= now || now - row.created_at > SESSION_MAX_MS) {
    db.prepare('delete from sessions where id_hash = ?').run(id)
    return null
  }
  const renewed = row.expires_at - now < SESSION_MS - RENEW_AFTER_MS
  if (renewed) db.prepare('update sessions set expires_at = ? where id_hash = ?').run(now + SESSION_MS, id)
  return { userId: row.user_id, renewed }
}

export function deleteSession(db: Db, token: string) {
  db.prepare('delete from sessions where id_hash = ?').run(hashToken(token))
}

export function deleteUserSessions(db: Db, userId: number) {
  db.prepare('delete from sessions where user_id = ?').run(userId)
}

export function purgeExpiredSessions(db: Db, now = Date.now()) {
  db.prepare('delete from sessions where expires_at <= ?').run(now)
}

export type SessionRow = {
  id: string
  userId: number
  username: string
  createdAt: number
  lastSeen: number
  expiresAt: number
  ip: string | null
  userAgent: string | null
  current: boolean
}

/** Sessões abertas (de um usuário, ou de todos). `lastSeen` vem da última renovação (precisão de ~1 min). */
export function listSessions(db: Db, opts: { userId?: number; currentToken?: string | null }, now = Date.now()): SessionRow[] {
  const cur = opts.currentToken ? hashToken(opts.currentToken) : null
  const rows = db
    .prepare(
      `select s.id_hash, s.user_id, u.username, s.created_at, s.expires_at, s.ip, s.user_agent
       from sessions s join users u on u.id = s.user_id
       where s.expires_at > ? ${opts.userId !== undefined ? 'and s.user_id = ?' : ''}
       order by s.expires_at desc`,
    )
    .all(...(opts.userId !== undefined ? [now, opts.userId] : [now])) as {
    id_hash: string
    user_id: number
    username: string
    created_at: number
    expires_at: number
    ip: string | null
    user_agent: string | null
  }[]
  return rows.map((r) => ({
    id: r.id_hash.slice(0, 16),
    userId: r.user_id,
    username: r.username,
    createdAt: r.created_at,
    lastSeen: Math.max(r.created_at, r.expires_at - SESSION_MS),
    expiresAt: r.expires_at,
    ip: r.ip,
    userAgent: r.user_agent,
    current: r.id_hash === cur,
  }))
}

/** Encerra uma sessão pelo id público. Com `userId`, só se for dele. Devolve o dono (ou null). */
export function deleteSessionById(db: Db, id: string, userId?: number): number | null {
  if (!/^[0-9a-f]{16}$/.test(id)) return null
  const row = db.prepare('select id_hash, user_id from sessions where substr(id_hash, 1, 16) = ?').get(id) as
    | { id_hash: string; user_id: number }
    | undefined
  if (!row || (userId !== undefined && row.user_id !== userId)) return null
  db.prepare('delete from sessions where id_hash = ?').run(row.id_hash)
  return row.user_id
}

/** Encerra todas as sessões do usuário menos a atual. Devolve quantas caíram. */
export function deleteOtherSessions(db: Db, userId: number, currentToken: string): number {
  return db.prepare('delete from sessions where user_id = ? and id_hash != ?').run(userId, hashToken(currentToken)).changes as number
}
