import { ROLE_RANK, type ApiToken, type CreatedToken, type Role } from '@capataz/shared'
import { createHash, randomBytes } from 'node:crypto'
import type { Db } from '../db.js'
import { ApiFailure } from '../errors.js'
import { effectiveRole } from '../rbac.js'
import { getUser } from './users.js'

const PREFIX = 'cpz_'
const hash = (token: string) => createHash('sha256').update(token).digest('hex')

type Row = {
  id: number
  user_id: number
  name: string
  role_cap: Role
  created_at: number
  last_used_at: number | null
  revoked_at: number | null
  username: string
}

const toToken = (r: Row): ApiToken => ({
  id: r.id,
  name: r.name,
  roleCap: r.role_cap,
  username: r.username,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
})

/** Cria um token para o próprio usuário. O teto nunca passa do papel dele. */
export function createToken(db: Db, userId: number, hostId: string, name: string, roleCap: Role, now = Date.now()): CreatedToken {
  const user = getUser(db, userId)
  if (!user) throw new ApiFailure('not_found', 'usuário não encontrado')
  const role = effectiveRole(user.roles, hostId)
  if (!role || ROLE_RANK[roleCap] > ROLE_RANK[role]) {
    throw new ApiFailure('forbidden', 'o token não pode ter mais poder que o seu usuário')
  }
  const token = PREFIX + randomBytes(32).toString('base64url')
  const { lastInsertRowid } = db
    .prepare('insert into api_tokens (user_id, name, token_hash, role_cap, created_at) values (?, ?, ?, ?, ?)')
    .run(userId, name, hash(token), roleCap, now)
  return { ...listTokens(db, { userId }).find((t) => t.id === Number(lastInsertRowid))!, token }
}

export function listTokens(db: Db, filter: { userId?: number } = {}): ApiToken[] {
  const where = filter.userId !== undefined ? 'where t.user_id = ?' : ''
  return (db
    .prepare(`select t.*, u.username from api_tokens t join users u on u.id = t.user_id ${where} order by t.created_at desc`)
    .all(...(filter.userId !== undefined ? [filter.userId] : [])) as Row[]).map(toToken)
}

/** Revoga. Usuário comum só revoga os próprios; quem gerencia usuários revoga qualquer um. */
export function revokeToken(db: Db, id: number, actorId: number, canManageAll: boolean, now = Date.now()) {
  const row = db.prepare('select user_id, revoked_at from api_tokens where id = ?').get(id) as
    | { user_id: number; revoked_at: number | null }
    | undefined
  if (!row || (row.user_id !== actorId && !canManageAll)) throw new ApiFailure('not_found', 'token não encontrado')
  if (row.revoked_at === null) db.prepare('update api_tokens set revoked_at = ? where id = ?').run(now, id)
}

/** Token → usuário e teto. Revogado, inválido ou de usuário apagado = null. */
export function resolveToken(db: Db, token: string, now = Date.now()) {
  if (!token.startsWith(PREFIX)) return null
  const row = db
    .prepare(
      'select t.id, t.user_id, t.role_cap, t.last_used_at from api_tokens t join users u on u.id = t.user_id where t.token_hash = ? and t.revoked_at is null',
    )
    .get(hash(token)) as { id: number; user_id: number; role_cap: Role; last_used_at: number | null } | undefined
  if (!row) return null
  // Grava o último uso no máximo uma vez por minuto (o agente chama muitas ferramentas seguidas).
  if (!row.last_used_at || now - row.last_used_at > 60_000) {
    db.prepare('update api_tokens set last_used_at = ? where id = ?').run(now, row.id)
  }
  return { tokenId: row.id, userId: row.user_id, roleCap: row.role_cap }
}
