import { ALL_HOSTS, LOCAL_HOST_ID, type Role, type RoleBinding, type User } from '@capataz/shared'
import type { Db } from '../db.js'
import { ApiFailure } from '../errors.js'
import { hashPassword } from './password.js'
import { deleteUserSessions } from './sessions.js'

type UserRow = { id: number; username: string; password_hash: string; created_at: number; last_login_at: number | null }

function bindingsOf(db: Db, userId: number): RoleBinding[] {
  return (db.prepare('select host_id, role from role_bindings where user_id = ? order by host_id').all(userId) as {
    host_id: string
    role: Role
  }[]).map((r) => ({ hostId: r.host_id, role: r.role }))
}

function toUser(db: Db, row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    roles: bindingsOf(db, row.id),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  }
}

export function countUsers(db: Db): number {
  return (db.prepare('select count(*) as n from users').get() as { n: number }).n
}

export function listUsers(db: Db): User[] {
  return (db.prepare('select * from users order by username').all() as UserRow[]).map((r) => toUser(db, r))
}

export function getUser(db: Db, id: number): User | null {
  const row = db.prepare('select * from users where id = ?').get(id) as UserRow | undefined
  return row ? toUser(db, row) : null
}

export function findCredentials(db: Db, username: string): { id: number; passwordHash: string } | null {
  const row = db.prepare('select id, password_hash from users where username = ?').get(username) as
    | { id: number; password_hash: string }
    | undefined
  return row ? { id: row.id, passwordHash: row.password_hash } : null
}

export function markLogin(db: Db, id: number, now = Date.now()) {
  db.prepare('update users set last_login_at = ? where id = ?').run(now, id)
}

/** Admins que valem para o servidor local: o sistema nunca pode ficar sem nenhum. */
function adminIds(db: Db): number[] {
  return (db
    .prepare("select distinct user_id from role_bindings where role = 'admin' and host_id in (?, ?)")
    .all(ALL_HOSTS, LOCAL_HOST_ID) as { user_id: number }[]).map((r) => r.user_id)
}

export async function createUser(
  db: Db,
  input: { username: string; password: string; role: Role },
  now = Date.now(),
): Promise<User> {
  if (findCredentials(db, input.username)) throw new ApiFailure('conflict', `o usuário "${input.username}" já existe`)
  const hash = await hashPassword(input.password)
  db.exec('begin')
  try {
    const { lastInsertRowid } = db
      .prepare('insert into users (username, password_hash, created_at) values (?, ?, ?)')
      .run(input.username, hash, now)
    db.prepare('insert into role_bindings (user_id, host_id, role) values (?, ?, ?)').run(
      Number(lastInsertRowid),
      ALL_HOSTS,
      input.role,
    )
    db.exec('commit')
    return getUser(db, Number(lastInsertRowid))!
  } catch (err) {
    db.exec('rollback')
    throw err
  }
}

export async function updateUser(db: Db, id: number, input: { role?: Role; password?: string }): Promise<User> {
  const user = getUser(db, id)
  if (!user) throw new ApiFailure('not_found', 'usuário não encontrado')
  if (input.role && input.role !== 'admin') {
    const admins = adminIds(db)
    if (admins.length === 1 && admins[0] === id) {
      throw new ApiFailure('conflict', 'não é possível rebaixar o último Admin')
    }
  }
  const hash = input.password ? await hashPassword(input.password) : null
  db.exec('begin')
  try {
    if (input.role) {
      db.prepare('delete from role_bindings where user_id = ?').run(id)
      db.prepare('insert into role_bindings (user_id, host_id, role) values (?, ?, ?)').run(id, ALL_HOSTS, input.role)
    }
    if (hash) db.prepare('update users set password_hash = ? where id = ?').run(hash, id)
    db.exec('commit')
  } catch (err) {
    db.exec('rollback')
    throw err
  }
  // Senha ou papel novo: derruba as sessões abertas para valer na hora.
  if (input.role || hash) deleteUserSessions(db, id)
  // Senha nova: os tokens de API (agente) também caem. Quem roubou uma sessão e criou um token perde o acesso.
  if (hash) db.prepare('update api_tokens set revoked_at = ? where user_id = ? and revoked_at is null').run(Date.now(), id)
  return getUser(db, id)!
}

export function deleteUser(db: Db, id: number, actorId: number) {
  if (id === actorId) throw new ApiFailure('conflict', 'você não pode remover o próprio usuário')
  if (!getUser(db, id)) throw new ApiFailure('not_found', 'usuário não encontrado')
  const admins = adminIds(db)
  if (admins.length === 1 && admins[0] === id) throw new ApiFailure('conflict', 'não é possível remover o último Admin')
  db.prepare('delete from users where id = ?').run(id)
}
